import { Download, RotateCcw, Save, Table2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import { FieldPanel } from './FieldPanel';
import { TableGrid } from './TableGrid';
import { ViewBar } from './ViewBar';
import { evaluateTable } from './formula';
import { csvFileName, tableCsv } from './csv';
import { tableAppId } from './manifest';
import {
  MAX_DOC_NAME,
  MAX_ROWS,
  MAX_VIEWS,
  createRow,
  decodeTable,
  filterRows,
  newView,
  normalizeTable,
  removeRow,
  sampleRows,
  tableSaveProblems,
  updateCell,
  viewOf,
  type Table,
  type TableView,
} from './table';
import './multidimensional-table.css';

type TableState = ReturnType<typeof useOfficialAppState<Table>>;

export default function App() {
  const state = useOfficialAppState(tableAppId, decodeTable);
  return (
    <div className="mt-app">
      {state.data && state.scopeKey !== null ? (
        <TableWorkspace key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <StartPanel state={state} />
      )}
    </div>
  );
}

function StartPanel({ state }: { state: TableState }) {
  return (
    <div className="mt-start">
      <Table2 size={28} aria-hidden="true" />
      <h1>AI 多维表格</h1>
      {state.error ? (
        <>
          <p role="alert">{state.error.message}</p>
          <button type="button" onClick={() => void state.reload()}>
            <RotateCcw size={15} aria-hidden="true" /> 重新加载
          </button>
        </>
      ) : (
        <p role="status">
          {state.status === 'unavailable' ? '当前账号无法访问多维表格。' : '正在加载已保存的表格…'}
        </p>
      )}
    </div>
  );
}

function TableWorkspace({ initial, state }: { initial: Table; state: TableState }) {
  const [draft, setDraft] = useState<Table>(initial);
  const [problems, setProblems] = useState<string[]>([]);
  const [reloaded, setReloaded] = useState<Table | null>(null);
  const [notice, setNotice] = useState('');

  const evaluation = useMemo(() => evaluateTable(draft), [draft]);
  const normalized = useMemo(() => normalizeTable(draft), [draft]);
  const dirty = useMemo(
    () => JSON.stringify(normalized) !== JSON.stringify(state.data),
    [normalized, state.data],
  );
  const activeView = viewOf(draft);
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';

  const statusText =
    state.status === 'saving'
      ? '正在保存…'
      : state.status === 'loading'
        ? '正在加载…'
        : state.status === 'conflict'
          ? '版本冲突，请重新加载'
          : state.status === 'error'
            ? state.error?.phase === 'load'
              ? '加载失败'
              : '保存失败，编辑已保留'
            : dirty
              ? '有未保存的编辑'
              : state.revision
                ? '已保存'
                : '尚未保存';

  function change(next: Table) {
    setDraft(next);
    setProblems([]);
    setNotice('');
  }

  function addRecord() {
    if (draft.rows.length >= MAX_ROWS) {
      setNotice(`最多支持 ${MAX_ROWS} 条记录。`);
      return;
    }
    change({ ...draft, rows: [...draft.rows, createRow(draft)] });
    setNotice(
      activeView.filter ? '已添加记录。当前视图有筛选条件，新记录可能不会显示。' : '已添加记录。',
    );
  }

  function deleteRecord(rowId: string) {
    change(removeRow(draft, rowId));
    setNotice('已删除记录，保存表格后生效。');
  }

  function loadSamples() {
    const room = Math.max(0, MAX_ROWS - draft.rows.length);
    const samples = sampleRows(draft).slice(0, room);
    if (!samples.length) {
      setNotice('记录数量已达上限，无法载入示例。');
      return;
    }
    change({ ...draft, rows: [...draft.rows, ...samples] });
    setNotice(`已载入 ${samples.length} 条示例记录，可直接修改或删除。`);
  }

  function addView() {
    if (draft.views.length >= MAX_VIEWS) {
      setNotice(`最多支持 ${MAX_VIEWS} 个视图。`);
      return;
    }
    const view = newView(draft);
    change({ ...draft, views: [...draft.views, view], activeViewId: view.id });
    setNotice(`已新建「${view.name}」，可按需设置筛选与分组。`);
  }

  function updateView(view: TableView) {
    change({
      ...draft,
      views: draft.views.map((candidate) => (candidate.id === view.id ? view : candidate)),
    });
  }

  function deleteView() {
    if (draft.views.length <= 1) return;
    const index = draft.views.findIndex((view) => view.id === activeView.id);
    const views = draft.views.filter((view) => view.id !== activeView.id);
    const nextActive = views[Math.min(Math.max(index, 0), views.length - 1)] ?? views[0];
    if (!nextActive) return;
    change({ ...draft, views, activeViewId: nextActive.id });
    setNotice(`已删除视图「${activeView.name}」。`);
  }

  function clearFilter() {
    change({
      ...draft,
      views: draft.views.map((view) =>
        view.id === activeView.id ? { ...view, filter: null } : view,
      ),
    });
    setNotice('已清除当前视图的筛选条件。');
  }

  async function save() {
    const payload = normalizeTable(draft);
    const payloadEvaluation = evaluateTable(payload);
    const issues = tableSaveProblems(payload, payloadEvaluation);
    if (issues.length) {
      setProblems(issues);
      setNotice('');
      return;
    }
    try {
      // The persisted payload must pass the same decoder used on reopen.
      decodeTable(payload);
    } catch (error) {
      setProblems([error instanceof Error ? error.message : '保存前的数据校验未通过。']);
      setNotice('');
      return;
    }

    setProblems([]);
    setNotice('');
    const accepted = await state.save(payload);
    if (accepted) {
      setDraft(payload);
      setNotice('表格已保存。');
    }
  }

  function exportCsv() {
    if (!draft.fields.length) {
      setNotice('请先添加字段再导出。');
      return;
    }
    const payload = normalizeTable(draft);
    const exportView = viewOf(payload);
    const exportEvaluation = evaluateTable(payload);
    const rows = filterRows(payload, exportView, exportEvaluation);
    const csv = tableCsv(payload, rows, exportEvaluation);
    saveBlobDownload(
      new Blob([csv], { type: 'text/csv;charset=utf-8' }),
      csvFileName(payload.name, exportView.name),
    );
    setNotice(`已导出当前视图的 ${rows.length} 条记录为 CSV。`);
  }

  async function reloadVersion() {
    const latest = await state.reload();
    if (!latest) return;
    setReloaded(latest);
    setProblems([]);
    setNotice('已重新读取最新版本，当前编辑仍保留。');
  }

  function adoptReloaded() {
    if (!reloaded) return;
    setDraft(reloaded);
    setReloaded(null);
    setProblems([]);
    setNotice('已采用最新保存的数据。');
  }

  return (
    <>
      <header className="mt-header">
        <div className="mt-identity">
          <span className="mt-app-icon">
            <Table2 size={24} aria-hidden="true" />
          </span>
          <div>
            <h1>AI 多维表格</h1>
            <label className="mt-doc-name">
              <span className="mt-visually-hidden">表格名称</span>
              <input
                aria-label="表格名称"
                value={draft.name}
                maxLength={MAX_DOC_NAME}
                onChange={(event) => change({ ...draft, name: event.currentTarget.value })}
              />
            </label>
          </div>
        </div>
        <div className="mt-header-actions">
          <p role="status" aria-label="保存状态" className="mt-save-state">
            {statusText}
          </p>
          <button
            type="button"
            onClick={exportCsv}
            disabled={!draft.fields.length}
            title="导出当前视图；公式列写入计算结果，计算错误的单元格留空"
          >
            <Download size={15} aria-hidden="true" /> 导出 CSV
          </button>
          <button
            type="button"
            className="mt-save"
            onClick={() => void save()}
            disabled={busy || needsReload || (!dirty && !!state.revision)}
          >
            <Save size={15} aria-hidden="true" /> 保存表格
          </button>
        </div>
      </header>

      {state.error && (
        <div role="alert" className="mt-alert">
          <p>{state.error.message}</p>
          {needsReload && (
            <button type="button" onClick={() => void reloadVersion()} disabled={busy}>
              <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
            </button>
          )}
        </div>
      )}

      {problems.length > 0 && (
        <div role="alert" className="mt-alert">
          <p>保存前请修正以下问题：</p>
          <ul>
            {problems.map((problem, index) => (
              <li key={index}>{problem}</li>
            ))}
          </ul>
        </div>
      )}

      {reloaded && (
        <div className="mt-reloaded" role="status">
          <p>已重新读取最新版本，当前编辑仍然保留。</p>
          <div>
            <button type="button" onClick={adoptReloaded}>
              采用已保存的数据
            </button>
            <button type="button" onClick={() => setReloaded(null)}>
              继续编辑当前版本
            </button>
          </div>
        </div>
      )}

      {notice && (
        <p className="mt-notice" role="status">
          {notice}
        </p>
      )}

      <ViewBar
        table={draft}
        view={activeView}
        onSelect={(viewId) => change({ ...draft, activeViewId: viewId })}
        onAdd={addView}
        onChange={updateView}
        onDelete={deleteView}
      />

      <div className="mt-workspace">
        <main className="mt-main">
          <TableGrid
            table={draft}
            view={activeView}
            evaluation={evaluation}
            onAddRow={addRecord}
            onDeleteRow={deleteRecord}
            onCellChange={(rowId, fieldId, value) =>
              change(updateCell(draft, rowId, fieldId, value))
            }
            onClearFilter={clearFilter}
            onLoadSample={loadSamples}
          />
        </main>
        <FieldPanel table={draft} evaluation={evaluation} onChange={change} onNotice={setNotice} />
      </div>
    </>
  );
}
