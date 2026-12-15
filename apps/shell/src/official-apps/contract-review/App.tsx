import { Download, FileText, RotateCcw, Save, Scale, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import {
  checklistFileName,
  compareVersions,
  contextLines,
  decodeContract,
  draftFromReview,
  findingPosition,
  findingTitle,
  kindLabels,
  lineRange,
  MAX_ACTION,
  MAX_BODY,
  MAX_TITLE,
  openEntry,
  reviewChecklist,
  reviewFromDraft,
  riskLabels,
  sampleDraft,
  statusLabels,
  type Clause,
  type ContractReview,
  type ContractVersion,
  type DiffSpan,
  type Finding,
  type ReviewDraft,
  type ReviewEntry,
  type ReviewStatus,
} from './contract';
import { contractReviewAppId } from './manifest';
import './contract-review.css';

type ReviewState = ReturnType<typeof useOfficialAppState<ContractReview>>;
type Side = 'base' | 'revised';
type LocateTarget = { base?: Clause; revised?: Clause };
type StatusFilter = 'all' | ReviewStatus;

const sideLabels: Record<Side, string> = { base: '原版', revised: '修订版' };

export default function App() {
  const state = useOfficialAppState(contractReviewAppId, decodeContract);
  return (
    <div className="cr-app">
      {state.data && state.scopeKey !== null ? (
        <ReviewDesk key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <section className="cr-gate" aria-label="法务与合同审阅助手">
          <span className="cr-gate-icon" aria-hidden="true">
            <Scale size={30} />
          </span>
          <h1>法务与合同审阅助手</h1>
          {state.error ? (
            <div role="alert" className="cr-gate-error">
              <p>{state.error.message}</p>
              <button type="button" className="cr-button" onClick={() => void state.reload()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载
              </button>
            </div>
          ) : (
            <p role="status">
              {state.status === 'unavailable'
                ? '当前账号无法访问合同审阅记录。'
                : '正在读取合同审阅记录…'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function ReviewDesk({ initial, state }: { initial: ContractReview; state: ReviewState }) {
  const [draft, setDraft] = useState<ReviewDraft>(() => draftFromReview(initial));
  const [showVersions, setShowVersions] = useState(
    () => !initial.base.body.trim() && !initial.revised.body.trim(),
  );
  const [showAll, setShowAll] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [focus, setFocus] = useState<LocateTarget | null>(null);
  const [importErrors, setImportErrors] = useState<Partial<Record<Side, string>>>({});
  const [importNotices, setImportNotices] = useState<Partial<Record<Side, string>>>({});
  const [reloaded, setReloaded] = useState(false);
  const [localError, setLocalError] = useState('');
  const locatorRef = useRef<HTMLElement>(null);

  const comparison = useMemo(
    () => compareVersions(draft.base.body, draft.revised.body),
    [draft.base.body, draft.revised.body],
  );
  const findings = comparison.findings;
  const diffs = findings.filter((finding) => finding.kind !== 'same');
  const sameCount = findings.length - diffs.length;
  const changedCount = diffs.filter((finding) => finding.kind === 'changed').length;
  const addedCount = diffs.filter((finding) => finding.kind === 'added').length;
  const removedCount = diffs.filter((finding) => finding.kind === 'removed').length;
  const counts: Record<ReviewStatus, number> = { open: 0, confirmed: 0, skipped: 0 };
  for (const finding of diffs) counts[draft.entries[finding.key]?.status ?? 'open'] += 1;

  const payload = useMemo(() => reviewFromDraft(draft, findings), [draft, findings]);
  const saved = state.data;
  const dirty = !saved || JSON.stringify(payload) !== JSON.stringify(saved);
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const hasSavedContent = Boolean(
    saved && (saved.base.body.trim() || saved.revised.body.trim() || saved.entries.length),
  );
  const bothEmpty = !draft.base.body.trim() && !draft.revised.body.trim();
  const canExport = Boolean(
    draft.base.body.trim() && draft.revised.body.trim() && !comparison.error,
  );

  const visible = findings.filter((finding) => {
    if (!showAll && finding.kind === 'same') return false;
    if (statusFilter !== 'all') {
      if (finding.kind === 'same') return false;
      if ((draft.entries[finding.key]?.status ?? 'open') !== statusFilter) return false;
    }
    return true;
  });

  let saveText = '尚未保存';
  if (busy) saveText = state.status === 'saving' ? '正在保存…' : '正在加载…';
  else if (needsReload) saveText = '需要重新加载后才能继续保存。';
  else if (dirty) saveText = '有未保存的审阅修改';
  else if (hasSavedContent) saveText = '审阅记录已保存';

  const locateParts: string[] = [];
  if (focus?.base) locateParts.push(`原版第 ${lineRange(focus.base)} 行`);
  if (focus?.revised) locateParts.push(`修订版第 ${lineRange(focus.revised)} 行`);

  useEffect(() => {
    if (!focus) return;
    const node = locatorRef.current;
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [focus]);

  function setImportErrorFor(side: Side, message: string) {
    setImportErrors((previous) => ({
      ...previous,
      base: side === 'base' ? message : previous.base,
      revised: side === 'revised' ? message : previous.revised,
    }));
  }

  function setImportNoticeFor(side: Side, message: string) {
    setImportNotices((previous) => ({
      ...previous,
      base: side === 'base' ? message : previous.base,
      revised: side === 'revised' ? message : previous.revised,
    }));
  }

  function clearImportMessage(side: Side) {
    setImportErrorFor(side, '');
    setImportNoticeFor(side, '');
  }

  function editVersion(side: Side, patch: Partial<ContractVersion>) {
    setDraft((previous) => ({
      ...previous,
      base: side === 'base' ? { ...previous.base, ...patch } : previous.base,
      revised: side === 'revised' ? { ...previous.revised, ...patch } : previous.revised,
    }));
    setFocus(null);
    setReloaded(false);
    setLocalError('');
    clearImportMessage(side);
  }

  function updateEntry(
    key: string,
    patch: Partial<Pick<ReviewEntry, 'risk' | 'status' | 'action'>>,
  ) {
    setDraft((previous) => ({
      ...previous,
      entries: {
        ...previous.entries,
        [key]: { ...(previous.entries[key] ?? openEntry(key)), ...patch },
      },
    }));
  }

  function saveReview() {
    if (comparison.error) {
      setLocalError(comparison.error);
      return;
    }
    const next = reviewFromDraft(draft, findings);
    try {
      decodeContract({ ...next } as Record<string, unknown>);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : '当前审阅记录无法保存。');
      return;
    }
    setLocalError('');
    setReloaded(false);
    void state.save(next);
  }

  function exportReview() {
    if (!canExport) return;
    const latest = reviewFromDraft(draft, findings);
    saveBlobDownload(
      new Blob([reviewChecklist(latest, findings)], { type: 'text/markdown;charset=utf-8' }),
      checklistFileName(latest),
    );
  }

  async function reloadVersion() {
    setReloaded((await state.reload()) !== null);
  }

  function adoptSaved() {
    if (!state.data) return;
    setDraft(draftFromReview(state.data));
    setFocus(null);
    setShowAll(false);
    setStatusFilter('all');
    setReloaded(false);
    setLocalError('');
    setImportErrors({});
    setImportNotices({});
  }

  function loadSample() {
    setDraft(sampleDraft());
    setShowVersions(true);
    setShowAll(false);
    setStatusFilter('all');
    setFocus(null);
    setReloaded(false);
    setLocalError('');
    setImportErrors({});
    setImportNotices({});
  }

  async function importText(side: Side, event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    clearImportMessage(side);
    if (!file) return;
    if (!/\.txt$/i.test(file.name) && file.type !== 'text/plain') {
      setImportErrorFor(side, '请选择 .txt 纯文本文件。');
      return;
    }
    if (file.size > MAX_BODY * 4) {
      setImportErrorFor(side, `文件超过 ${MAX_BODY} 字，请精简后再导入。`);
      return;
    }
    let text: string;
    try {
      text = await readFile(file);
    } catch {
      setImportErrorFor(side, '无法读取文件，请重试或直接粘贴正文。');
      return;
    }
    if (!text.trim()) {
      setImportErrorFor(side, '文件没有可用的正文。');
      return;
    }
    if (text.length > MAX_BODY) {
      setImportErrorFor(side, `文件超过 ${MAX_BODY} 字，请精简后再导入。`);
      return;
    }
    const fallbackTitle = file.name
      .replace(/\.txt$/i, '')
      .trim()
      .slice(0, MAX_TITLE);
    setDraft((previous) => ({
      ...previous,
      base:
        side === 'base'
          ? { title: previous.base.title.trim() || fallbackTitle, body: text }
          : previous.base,
      revised:
        side === 'revised'
          ? { title: previous.revised.title.trim() || fallbackTitle, body: text }
          : previous.revised,
    }));
    setFocus(null);
    setReloaded(false);
    setLocalError('');
    setImportNoticeFor(side, `已导入 ${file.name}，共 ${text.length} 字。`);
  }

  return (
    <>
      <header className="cr-header">
        <div className="cr-brand">
          <span className="cr-brand-icon" aria-hidden="true">
            <Scale size={22} />
          </span>
          <div>
            <h1>法务与合同审阅助手</h1>
            <p>逐条对照两个纯文本版本，人工记录风险与处理动作。</p>
          </div>
        </div>
        <div className="cr-actions">
          <button
            type="button"
            className="cr-button"
            onClick={exportReview}
            disabled={!canExport}
            title="导出全部差异条款、原文与审阅记录"
          >
            <Download size={15} aria-hidden="true" /> 导出审阅清单
          </button>
          <button
            type="button"
            className="cr-button cr-primary"
            onClick={saveReview}
            disabled={busy || needsReload || Boolean(comparison.error) || !dirty}
          >
            <Save size={15} aria-hidden="true" /> 保存审阅记录
          </button>
        </div>
      </header>

      <div className="cr-status-bar">
        <p role="status">{saveText}</p>
        {state.error && (
          <div role="alert" className="cr-alert">
            <p>{state.error.message}</p>
            {needsReload && (
              <button type="button" className="cr-link-button" onClick={() => void reloadVersion()}>
                <RotateCcw size={14} aria-hidden="true" /> 重新加载版本
              </button>
            )}
          </div>
        )}
        {localError && (
          <div role="alert" className="cr-alert">
            <p>{localError}</p>
          </div>
        )}
      </div>

      <main className="cr-main">
        <p className="cr-notice">
          风险等级、处理状态与处理动作由审阅人填写。本工具只呈现文本差异，不判断条款的合法性、合规性或有效性，也不构成法律意见。
        </p>

        {reloaded && (
          <div className="cr-reloaded" role="status">
            <p>已载入最新保存版本，当前编辑仍保留。</p>
            <button
              type="button"
              className="cr-link-button"
              onClick={adoptSaved}
              disabled={!state.data}
            >
              采用已保存记录
            </button>
          </div>
        )}

        <section className="cr-versions" aria-labelledby="cr-versions-title">
          <header className="cr-versions-head">
            <div>
              <h2 id="cr-versions-title">版本原文</h2>
              <p>
                {draft.base.title || '原版'} · {comparison.base.length} 条；{' '}
                {draft.revised.title || '修订版'} · {comparison.revised.length} 条
              </p>
            </div>
            <button
              type="button"
              className="cr-button cr-quiet"
              aria-expanded={showVersions}
              aria-controls="cr-version-fields"
              onClick={() => setShowVersions((value) => !value)}
            >
              {showVersions ? '收起版本原文' : '展开版本原文'}
            </button>
          </header>
          <div id="cr-version-fields" className="cr-version-fields" hidden={!showVersions}>
            <div className="cr-versions-grid">
              <VersionPanel
                side="base"
                version={draft.base}
                importError={importErrors.base}
                importNotice={importNotices.base}
                onChange={(patch) => editVersion('base', patch)}
                onImport={(event) => void importText('base', event)}
              />
              <VersionPanel
                side="revised"
                version={draft.revised}
                importError={importErrors.revised}
                importNotice={importNotices.revised}
                onChange={(patch) => editVersion('revised', patch)}
                onImport={(event) => void importText('revised', event)}
              />
            </div>
          </div>
        </section>

        {focus && (
          <section className="cr-locator" aria-label="原文定位" ref={locatorRef}>
            <header className="cr-locator-head">
              <div>
                <h2>原文定位</h2>
                <p role="status">当前定位：{locateParts.join(' / ')}</p>
              </div>
              <button type="button" className="cr-link-button" onClick={() => setFocus(null)}>
                关闭定位
              </button>
            </header>
            <div className="cr-locator-grid">
              {focus.base ? (
                <SourceContext side="原版" body={draft.base.body} clause={focus.base} />
              ) : (
                <p className="cr-absent">原版无对应条款。</p>
              )}
              {focus.revised ? (
                <SourceContext side="修订版" body={draft.revised.body} clause={focus.revised} />
              ) : (
                <p className="cr-absent">修订版无对应条款。</p>
              )}
            </div>
          </section>
        )}

        <section className="cr-summary" aria-label="对照摘要">
          <div className="cr-summary-counts">
            <p>
              原版 <strong>{comparison.base.length}</strong> 条 · 修订版{' '}
              <strong>{comparison.revised.length}</strong> 条 · 差异 <strong>{diffs.length}</strong>{' '}
              处
            </p>
            <p className="cr-summary-detail">
              文字调整 {changedCount} · 条款新增 {addedCount} · 条款删除 {removedCount}
              {sameCount ? ` · 无差异 ${sameCount}` : ''}
            </p>
          </div>
          <p className="cr-summary-status">
            待复核 {counts.open} · 已确认 {counts.confirmed} · 暂不处理 {counts.skipped}
          </p>
          <div className="cr-filters">
            <label className="cr-check">
              <input
                type="checkbox"
                checked={showAll}
                onChange={(event) => setShowAll(event.currentTarget.checked)}
              />{' '}
              同时显示无差异条款
            </label>
            <label className="cr-filter">
              处理状态
              <select
                aria-label="按处理状态筛选"
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.currentTarget.value as StatusFilter)}
              >
                <option value="all">全部状态</option>
                <option value="open">待复核</option>
                <option value="confirmed">已确认</option>
                <option value="skipped">暂不处理</option>
              </select>
            </label>
          </div>
        </section>

        <p className="cr-legend">
          对照忽略空格、全半角与标点差异。删除的文字以
          <mark data-kind="removed">红色删除线</mark>
          标出，新增的文字以
          <mark data-kind="added">绿色下划线</mark>
          标出。
        </p>

        <section className="cr-results" aria-label="差异条款">
          <header className="cr-results-head">
            <h2>差异条款</h2>
            <p>{visible.length} 条显示</p>
          </header>
          {comparison.error ? (
            <p className="cr-empty" role="alert">
              {comparison.error}
            </p>
          ) : bothEmpty ? (
            <div className="cr-empty cr-empty-block">
              <FileText size={27} aria-hidden="true" />
              <h3>还没有可对照的两个版本</h3>
              <p>在上方粘贴或导入原版和修订版的 .txt 纯文本，系统会按条号或段落分段对照。</p>
              <button type="button" className="cr-button" onClick={loadSample}>
                载入示例合同
              </button>
            </div>
          ) : !draft.base.body.trim() || !draft.revised.body.trim() ? (
            <p className="cr-empty">请补齐另一个版本的正文，系统才能开始对照。</p>
          ) : !findings.length ? (
            <p className="cr-empty">没有识别到可对照的条款，请检查文本内容。</p>
          ) : !visible.length ? (
            <p className="cr-empty">
              {!diffs.length
                ? '两个版本没有文字差异。可勾选「同时显示无差异条款」查看逐条对照。'
                : '当前筛选下没有条款。'}
            </p>
          ) : (
            <div className="cr-findings">
              {visible.map((finding) => (
                <FindingCard
                  key={finding.key}
                  finding={finding}
                  entry={draft.entries[finding.key] ?? openEntry(finding.key)}
                  onEntryChange={(patch) => updateEntry(finding.key, patch)}
                  onLocate={() => setFocus({ base: finding.base, revised: finding.revised })}
                />
              ))}
            </div>
          )}
        </section>
      </main>
    </>
  );
}

function VersionPanel({
  side,
  version,
  importError,
  importNotice,
  onChange,
  onImport,
}: {
  side: Side;
  version: ContractVersion;
  importError?: string;
  importNotice?: string;
  onChange: (patch: Partial<ContractVersion>) => void;
  onImport: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  const label = sideLabels[side];
  return (
    <div className="cr-version" data-side={side}>
      <div className="cr-version-head">
        <h3>{label}</h3>
        <label className="cr-import">
          <Upload size={14} aria-hidden="true" /> 导入 .txt
          <input
            type="file"
            accept=".txt,text/plain"
            aria-label={`导入${label}文本文件`}
            onChange={onImport}
          />
        </label>
      </div>
      <label className="cr-field">
        <span>{label}名称</span>
        <input
          aria-label={`${label}名称`}
          value={version.title}
          maxLength={MAX_TITLE}
          placeholder={side === 'base' ? '例如：原版服务合同' : '例如：修订版服务合同'}
          onChange={(event) => onChange({ title: event.currentTarget.value })}
        />
      </label>
      <label className="cr-field">
        <span>{label}正文</span>
        <textarea
          aria-label={`${label}正文`}
          value={version.body}
          maxLength={MAX_BODY}
          rows={9}
          placeholder="粘贴纯文本。可用「第一条」「一、」「1.」或空行分段。"
          onChange={(event) => onChange({ body: event.currentTarget.value })}
        />
        <span className="cr-count">
          {version.body.length} / {MAX_BODY} 字
        </span>
      </label>
      {importError && (
        <p role="alert" className="cr-import-error">
          {importError}
        </p>
      )}
      {importNotice && <p className="cr-import-note">{importNotice}</p>}
    </div>
  );
}

function FindingCard({
  finding,
  entry,
  onEntryChange,
  onLocate,
}: {
  finding: Finding;
  entry: ReviewEntry;
  onEntryChange: (patch: Partial<Pick<ReviewEntry, 'risk' | 'status' | 'action'>>) => void;
  onLocate: () => void;
}) {
  const title = findingTitle(finding);
  const position = findingPosition(finding);
  const headingId = `cr-finding-${finding.key.replace(/[^a-zA-Z0-9-]/g, '-')}`;
  const controlsSuffix = `${title}（${position}）`;

  return (
    <article className="cr-finding" data-kind={finding.kind} aria-labelledby={headingId}>
      <header className="cr-finding-head">
        <span className="cr-finding-kind">{kindLabels[finding.kind]}</span>
        <h3 id={headingId}>{title}</h3>
        <p className="cr-finding-meta">{position}</p>
      </header>
      <div className="cr-compare">
        <ClausePane
          side="原版"
          clause={finding.base}
          spans={finding.baseSpans}
          onLocate={onLocate}
        />
        <ClausePane
          side="修订版"
          clause={finding.revised}
          spans={finding.revisedSpans}
          onLocate={onLocate}
        />
      </div>
      {finding.kind !== 'same' ? (
        <div className="cr-review">
          <label>
            <span>处理状态</span>
            <select
              aria-label={`处理状态：${controlsSuffix}`}
              value={entry.status}
              onChange={(event) =>
                onEntryChange({ status: event.currentTarget.value as ReviewStatus })
              }
            >
              {(Object.keys(statusLabels) as ReviewStatus[]).map((status) => (
                <option key={status} value={status}>
                  {statusLabels[status]}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>风险等级（审阅人填写）</span>
            <select
              aria-label={`风险等级：${controlsSuffix}`}
              value={entry.risk}
              onChange={(event) =>
                onEntryChange({ risk: event.currentTarget.value as ReviewEntry['risk'] })
              }
            >
              {(Object.keys(riskLabels) as ReviewEntry['risk'][]).map((risk) => (
                <option key={risk} value={risk}>
                  {riskLabels[risk]}
                </option>
              ))}
            </select>
          </label>
          <label className="cr-action">
            <span>处理动作 / 复审意见</span>
            <textarea
              aria-label={`处理动作：${controlsSuffix}`}
              rows={2}
              maxLength={MAX_ACTION}
              value={entry.action}
              placeholder="记录与对方确认、修改条款或后续核对的动作（选填）"
              onChange={(event) => onEntryChange({ action: event.currentTarget.value })}
            />
          </label>
        </div>
      ) : (
        <p className="cr-same-note">该条款文字一致，无需记录处理动作。</p>
      )}
    </article>
  );
}

function ClausePane({
  side,
  clause,
  spans,
  onLocate,
}: {
  side: '原版' | '修订版';
  clause?: Clause;
  spans: DiffSpan[];
  onLocate: () => void;
}) {
  return (
    <section className="cr-side" aria-label={`${side}条款 ${clause?.label ?? '无对应条款'}`}>
      <header className="cr-side-head">
        <span className="cr-side-name">{side}</span>
        {clause ? (
          <button type="button" className="cr-locate" onClick={onLocate}>
            {side} · {clause.label} · 第 {lineRange(clause)} 行
          </button>
        ) : (
          <span className="cr-side-name">无对应条款</span>
        )}
      </header>
      {clause ? (
        <p className="cr-clause">
          {spans.map((span, index) =>
            span.kind === 'same' ? (
              <span key={index}>{span.text}</span>
            ) : (
              <mark key={index} data-kind={span.kind}>
                {span.text}
              </mark>
            ),
          )}
        </p>
      ) : (
        <p className="cr-absent">
          {side === '原版' ? '原版中没有对应条款。' : '修订版中已无该条款。'}
        </p>
      )}
    </section>
  );
}

function SourceContext({
  side,
  body,
  clause,
}: {
  side: '原版' | '修订版';
  body: string;
  clause: Clause;
}) {
  const view = contextLines(body, clause.startLine, clause.endLine);
  return (
    <section className="cr-source" aria-label={`${side}原文第 ${view.start} 至 ${view.end} 行`}>
      <div className="cr-source-head">
        <h3>
          {side} · {clause.label}
        </h3>
        <p>
          第 {view.start}–{view.end} 行（条款：第 {lineRange(clause)} 行）
        </p>
      </div>
      <div className="cr-source-lines">
        {view.lines.map((line) => {
          const inClause = line.number >= clause.startLine && line.number <= clause.endLine;
          return (
            <div
              key={line.number}
              className="cr-source-line"
              data-clause={inClause ? 'true' : undefined}
            >
              <span className="cr-line-number" aria-hidden="true">
                {line.number}
              </span>
              <span className="cr-line-text">{line.text || ' '}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('read failed'));
    reader.readAsText(file);
  });
}
