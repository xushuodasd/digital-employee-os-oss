import { Download, FileUp, Gavel, RotateCcw, Save, Trash2 } from 'lucide-react';
import { useId, useState, type ChangeEvent } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import { checklistCsv, checklistFileName } from './checklistDocument';
import { tenderAppId } from './manifest';
import {
  categoryLabels,
  createTenderItem,
  decodeTender,
  evidenceLabels,
  MAX_CITATION,
  MAX_CRITERION,
  MAX_IMPORT_FILE_BYTES,
  MAX_ITEMS,
  MAX_NOTE,
  MAX_OWNER,
  MAX_PAYLOAD_BYTES,
  MAX_RESPONSE,
  MAX_SOURCE_CHARS,
  MAX_SOURCE_TITLE,
  MAX_SOURCES,
  MAX_TITLE,
  readTenderMaterial,
  reviewTender,
  splitSourceLines,
  tenderPayloadBytes,
  type EvidenceStatus,
  type Tender,
  type TenderCategory,
  type TenderItem,
  type TenderSource,
} from './tender';
import './tender.css';

type TenderState = ReturnType<typeof useOfficialAppState<Tender>>;
type EditableItem = Pick<
  TenderItem,
  'category' | 'criterion' | 'evidenceStatus' | 'response' | 'owner' | 'dueDate' | 'note'
>;

const categories: TenderCategory[] = ['qualification', 'scoring'];
const evidenceStatuses: EvidenceStatus[] = ['evidenced', 'missing', 'unknown'];

const sampleMaterial = [
  '园区运维服务采购项目招标文件',
  '',
  '第一章 投标人资格要求',
  '1. 投标人须具有独立法人资格，并随投标文件提供营业执照副本。',
  '2. 近三年须具有同类园区运维项目业绩，并提供合同关键页复印件。',
  '3. 投标人须提供有效期内的安全生产许可证。',
  '',
  '第二章 评审办法',
  '4. 技术方案评分：满分 40 分，实施方案完整、可操作得 30 分以上。',
  '5. 服务承诺每增加一年加 2 分，最多加 6 分。',
  '6. 报价得分按最低评标价法计算，价格分满分 30 分。',
  '',
  '第三章 投标文件编制',
  '7. 投标文件应密封并在截止时间前送达指定地点。',
].join('\n');

export default function App() {
  const state = useOfficialAppState(tenderAppId, decodeTender);
  return (
    <div className="tender-app">
      {state.data && state.scopeKey !== null ? (
        <TenderWorkspace key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <TenderBoot state={state} />
      )}
    </div>
  );
}

function TenderBoot({ state }: { state: TenderState }) {
  return (
    <section className="tender-boot">
      <Gavel size={28} aria-hidden="true" />
      <h1>招标助手</h1>
      {state.error ? (
        <>
          <p role="alert">{state.error.message}</p>
          <button type="button" onClick={() => void state.reload()}>
            <RotateCcw size={15} aria-hidden="true" /> 重新加载
          </button>
        </>
      ) : (
        <p role="status">
          {state.status === 'unavailable' ? '当前账号无法访问招标清单。' : '正在加载招标清单…'}
        </p>
      )}
    </section>
  );
}

function TenderWorkspace({ initial, state }: { initial: Tender; state: TenderState }) {
  const [draft, setDraft] = useState<Tender>(initial);
  const [attempted, setAttempted] = useState(false);
  const [failure, setFailure] = useState('');
  const [notice, setNotice] = useState('');
  const [reloaded, setReloaded] = useState(false);
  const [focusedAnchor, setFocusedAnchor] = useState<string>();
  const [importOpen, setImportOpen] = useState(initial.sources.length === 0);
  const [importTitle, setImportTitle] = useState('');
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const validationId = useId();

  const { tender, errors, valid } = reviewTender(draft);
  const busy = state.status === 'loading' || state.status === 'saving' || importBusy;
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const currentSaved =
    state.revision !== null && valid && JSON.stringify(tender) === JSON.stringify(state.data);
  const showValidation = attempted && !valid;
  const globalErrors = Object.entries(errors).filter(
    ([key]) => !draft.items.some((item) => key.startsWith(item.id + ':')),
  );
  const statusText =
    state.status === 'saving'
      ? '正在保存…'
      : state.status === 'loading'
        ? '正在加载…'
        : !draft.sources.length
          ? '尚未导入材料'
          : currentSaved
            ? '清单已保存'
            : '有未保存的编辑';

  const counts: Record<TenderCategory, number> = { qualification: 0, scoring: 0 };
  for (const item of draft.items) counts[item.category] += 1;
  const evidenceOutstanding = draft.items.filter(
    (item) => item.evidenceStatus !== 'evidenced',
  ).length;
  const cited = new Map<string, TenderItem>(
    draft.items.map((item): [string, TenderItem] => [
      `${item.citation.sourceId}:${item.citation.line}`,
      item,
    ]),
  );

  function patchItem(id: string, patch: Partial<EditableItem>) {
    setDraft((current) => ({
      ...current,
      items: current.items.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    }));
  }

  function removeItem(id: string) {
    setDraft((current) => ({
      ...current,
      items: current.items.filter((item) => item.id !== id),
    }));
  }

  function addLine(source: TenderSource, line: number, category: TenderCategory) {
    const raw = splitSourceLines(source.body)[line - 1];
    if (raw === undefined || !raw.trim()) return;
    const anchor = `${source.id}:${line}`;
    if (cited.has(anchor)) {
      setFocusedAnchor(anchor);
      setNotice('该行已在响应清单中。');
      return;
    }
    if (draft.items.length >= MAX_ITEMS) {
      setFailure(`响应清单最多 ${MAX_ITEMS} 条，请先移除不再处理的条款。`);
      return;
    }
    if (raw.length > MAX_CITATION) {
      setFailure(
        `第 ${line} 行超过 ${MAX_CITATION.toLocaleString('zh-CN')} 字，无法作为单条证据。请拆分原文后重新导入。`,
      );
      return;
    }
    setFailure('');
    setNotice(
      `已将第 ${line} 行列为${categoryLabels[category]}条款，请补充证据、负责人和截止日期。`,
    );
    setFocusedAnchor(anchor);
    setDraft((current) => ({
      ...current,
      items: [...current.items, createTenderItem(category, source.id, line, raw)],
    }));
  }

  function removeSource(source: TenderSource) {
    const removed = draft.items.filter((item) => item.citation.sourceId === source.id).length;
    setDraft((current) => ({
      ...current,
      sources: current.sources.filter((entry) => entry.id !== source.id),
      items: current.items.filter((item) => item.citation.sourceId !== source.id),
    }));
    setFocusedAnchor(undefined);
    setFailure('');
    setNotice(`已移除《${source.title}》${removed ? `，同时移除 ${removed} 条引用条款` : ''}。`);
    setImportOpen(true);
  }

  function importMaterial() {
    setImportError('');
    setFailure('');
    if (draft.sources.length >= MAX_SOURCES) {
      setImportError(`最多导入 ${MAX_SOURCES} 份材料。`);
      return;
    }
    try {
      const result = readTenderMaterial({
        text: importText,
        title: importTitle,
        remainingItems: MAX_ITEMS - draft.items.length,
      });
      const qualification = result.items.filter((item) => item.category === 'qualification').length;
      const scoring = result.items.length - qualification;
      setDraft((current) => ({
        ...current,
        title: current.title.trim() || result.source.title,
        sources: [...current.sources, result.source],
        items: [...current.items, ...result.items],
      }));
      setImportTitle('');
      setImportText('');
      setImportOpen(false);
      setAttempted(false);
      setNotice(
        [
          `已导入《${result.source.title}》。`,
          result.items.length
            ? `自动识别资格 ${qualification} 项、评分 ${scoring} 项。`
            : '未自动识别到资格或评分条款，请在原文中逐条标明类别。',
          result.skippedLongLines
            ? `${result.skippedLongLines} 行超过 ${MAX_CITATION} 字，未自动加入清单。`
            : '',
          result.skippedItemLimit ? `${result.skippedItemLimit} 条因清单已满未加入。` : '',
        ]
          .filter(Boolean)
          .join(''),
      );
    } catch (error) {
      setImportError(error instanceof Error ? error.message : '材料读取失败，请重试。');
    }
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setImportError('');
    setFailure('');
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      setImportError(
        `文件不能超过 ${Math.round(MAX_IMPORT_FILE_BYTES / 1024)} KiB，请精简后重试。`,
      );
      return;
    }
    setImportBusy(true);
    try {
      const text = await file.text();
      setImportText(text);
      setImportTitle((current) =>
        current.trim() ? current : file.name.replace(/\.[^.]+$/, '').slice(0, MAX_SOURCE_TITLE),
      );
      setImportOpen(true);
      setNotice('已读取文件，请核对原文后点击「导入并整理」。');
    } catch {
      setImportError('无法读取文件。请另存为 UTF-8 文本后重试。');
    } finally {
      setImportBusy(false);
    }
  }

  function loadSample() {
    setImportTitle('园区运维服务采购项目');
    setImportText(sampleMaterial);
    setImportError('');
    setNotice('已填入示例材料，点击「导入并整理」后查看识别结果。');
  }

  function validatePayload() {
    const result = reviewTender(draft);
    if (!result.valid) return null;
    if (tenderPayloadBytes(result.tender) > MAX_PAYLOAD_BYTES) {
      setFailure(
        `清单体积超过 ${Math.round(MAX_PAYLOAD_BYTES / 1024)} KiB，请删减条款或缩短说明后再保存。`,
      );
      return null;
    }
    try {
      return decodeTender(result.tender);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : '清单校验失败，请重新加载。');
      return null;
    }
  }

  function submit() {
    setAttempted(true);
    setFailure('');
    setNotice('');
    if (!valid) return;
    const payload = validatePayload();
    if (!payload) return;
    setReloaded(false);
    void state.save(payload);
  }

  function exportChecklist() {
    setAttempted(true);
    setFailure('');
    setNotice('');
    if (!valid) return;
    const payload = validatePayload();
    if (!payload) return;
    saveBlobDownload(
      new Blob([checklistCsv(payload)], { type: 'text/csv;charset=utf-8' }),
      checklistFileName(payload.title),
    );
    setNotice(`已导出 ${payload.items.length} 条响应条款的 CSV 清单。`);
  }

  async function reloadVersion() {
    setReloaded((await state.reload()) !== null);
  }

  function adoptSaved() {
    if (state.data) setDraft(state.data);
    setAttempted(false);
    setReloaded(false);
    setFailure('');
    setNotice('已采用服务器上保存的清单。');
  }

  const importer = (
    <form
      className="tender-importer"
      onSubmit={(event) => {
        event.preventDefault();
        importMaterial();
      }}
    >
      <div className="tender-import-heading">
        <h3>导入招标材料</h3>
        <button
          type="button"
          className="tender-text-button"
          onClick={loadSample}
          disabled={importBusy}
        >
          载入示例材料
        </button>
      </div>
      <label>
        <span>材料标题（选填）</span>
        <input
          value={importTitle}
          maxLength={MAX_SOURCE_TITLE}
          onChange={(event) => setImportTitle(event.currentTarget.value)}
          placeholder="例如：园区运维服务采购项目"
        />
      </label>
      <label>
        <span>招标原文</span>
        <textarea
          value={importText}
          maxLength={MAX_SOURCE_CHARS}
          rows={9}
          onChange={(event) => setImportText(event.currentTarget.value)}
          placeholder={
            '按原文分行粘贴，例如：\n1. 投标人须具有独立法人资格，并提供营业执照副本。\n2. 技术方案评分：满分 40 分。'
          }
          aria-describedby={importError ? 'tender-import-error' : undefined}
          aria-invalid={importError ? true : undefined}
        />
      </label>
      <p className="tender-import-hint">
        单份材料最多 {MAX_SOURCE_CHARS.toLocaleString('zh-CN')} 字，最多 {MAX_SOURCES}{' '}
        份。原文按行保留，作为条款证据。
      </p>
      {importError && (
        <p role="alert" id="tender-import-error" className="tender-error">
          {importError}
        </p>
      )}
      <div className="tender-import-actions">
        <button type="submit" className="tender-primary" disabled={importBusy}>
          <FileUp size={15} aria-hidden="true" /> {importBusy ? '正在读取…' : '导入并整理'}
        </button>
        <label className="tender-file">
          <FileUp size={15} aria-hidden="true" /> 从文件读取
          <input
            type="file"
            accept=".txt,.md,text/plain,text/markdown"
            onChange={(event) => void importFile(event)}
            disabled={importBusy}
          />
        </label>
      </div>
    </form>
  );

  return (
    <>
      <header className="tender-toolbar">
        <div className="tender-brand">
          <Gavel size={25} aria-hidden="true" />
          <div>
            <h1>招标助手</h1>
            <p role="status" className="tender-status">
              {statusText}
            </p>
          </div>
        </div>
        <div className="tender-actions">
          {draft.sources.length > 0 && (
            <a className="tender-jump" href="#tender-checklist">
              响应清单
            </a>
          )}
          <button
            type="button"
            onClick={exportChecklist}
            disabled={!draft.sources.length || importBusy}
          >
            <Download size={15} aria-hidden="true" /> 导出 CSV
          </button>
          <button
            type="button"
            className="tender-save"
            onClick={submit}
            disabled={busy || needsReload || currentSaved}
          >
            <Save size={15} aria-hidden="true" /> 保存清单
          </button>
        </div>
      </header>
      <div className="tender-body">
        {state.error && (
          <div role="alert" className="tender-alert">
            <p>{state.error.message}</p>
            {needsReload && (
              <button type="button" onClick={() => void reloadVersion()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
              </button>
            )}
          </div>
        )}
        {reloaded && (
          <div className="tender-reloaded">
            <p role="status">已加载最新版本，当前编辑已保留。</p>
            <button type="button" onClick={adoptSaved}>
              采用已保存的清单
            </button>
          </div>
        )}
        {failure && (
          <p role="alert" className="tender-alert">
            {failure}
          </p>
        )}
        {showValidation && globalErrors.length > 0 && (
          <ul role="alert" className="tender-alert tender-validation" id={validationId}>
            {globalErrors.map(([key, message]) => (
              <li key={key}>{message}</li>
            ))}
          </ul>
        )}
        {notice && (
          <p role="status" className="tender-notice">
            {notice}
          </p>
        )}

        {draft.sources.length === 0 ? (
          <section className="tender-empty" aria-labelledby="tender-empty-title">
            <Gavel size={28} aria-hidden="true" />
            <h2 id="tender-empty-title">还没有导入招标材料</h2>
            <p>
              粘贴招标原文或选择 UTF-8
              文本文件。导入后会自动标出含「资格」「评分」等字样的条款，再由你逐条核对类别、补证据、定负责人和截止日期。
            </p>
            {importer}
          </section>
        ) : (
          <div className="tender-layout">
            <section className="tender-materials" aria-labelledby="tender-materials-title">
              <div className="tender-pane-heading">
                <div>
                  <h2 id="tender-materials-title">材料原文</h2>
                  <p>行尾选择「资格」或「评分」，把普通条款加入响应清单。</p>
                </div>
                {draft.sources.length < MAX_SOURCES && (
                  <button
                    type="button"
                    onClick={() => setImportOpen((open) => !open)}
                    aria-expanded={importOpen}
                  >
                    {importOpen ? '收起导入' : '导入材料'}
                  </button>
                )}
              </div>
              {importOpen && importer}
              {draft.sources.length >= MAX_SOURCES && (
                <p className="tender-limit">已导入 {MAX_SOURCES} 份材料。</p>
              )}
              <div className="tender-source-list">
                {draft.sources.map((source) => {
                  const lines = splitSourceLines(source.body)
                    .map((text, index) => ({ text, line: index + 1 }))
                    .filter(({ text }) => text.trim());
                  return (
                    <article key={source.id} className="tender-source">
                      <header>
                        <div>
                          <h3>{source.title}</h3>
                          <p>
                            {lines.length} 条非空条款 · {source.body.length.toLocaleString('zh-CN')}{' '}
                            字
                          </p>
                        </div>
                        <button
                          type="button"
                          className="tender-icon-button"
                          aria-label={`移除材料 ${source.title}`}
                          title="移除材料"
                          onClick={() => removeSource(source)}
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      </header>
                      <ol className="tender-lines">
                        {lines.map(({ text: raw, line }) => {
                          const anchor = `${source.id}:${line}`;
                          const item = cited.get(anchor);
                          return (
                            <li
                              key={line}
                              id={lineAnchor(source.id, line)}
                              className={[
                                'tender-line',
                                focusedAnchor === anchor ? 'is-focused' : '',
                                item ? 'is-cited' : '',
                              ]
                                .filter(Boolean)
                                .join(' ')}
                            >
                              <span className="tender-line-number" aria-hidden="true">
                                {line}
                              </span>
                              <span className="tender-line-text">{raw}</span>
                              {item ? (
                                <span className="tender-cited">
                                  {categoryLabels[item.category]}条款已列入
                                </span>
                              ) : (
                                <span className="tender-line-actions">
                                  <button
                                    type="button"
                                    onClick={() => addLine(source, line, 'qualification')}
                                    aria-label={`将第 ${line} 行标为资格条款`}
                                  >
                                    资格
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => addLine(source, line, 'scoring')}
                                    aria-label={`将第 ${line} 行标为评分条款`}
                                  >
                                    评分
                                  </button>
                                </span>
                              )}
                            </li>
                          );
                        })}
                      </ol>
                    </article>
                  );
                })}
              </div>
            </section>

            <section
              className="tender-checklist"
              id="tender-checklist"
              aria-labelledby="tender-checklist-title"
            >
              <div className="tender-pane-heading tender-checklist-heading">
                <div>
                  <h2 id="tender-checklist-title">响应清单</h2>
                  <p>
                    资格 {counts.qualification} 项 · 评分 {counts.scoring} 项 · 待取证{' '}
                    {evidenceOutstanding} 项
                  </p>
                </div>
                <label className="tender-title-field">
                  <span>清单标题</span>
                  <input
                    aria-label="清单标题"
                    value={draft.title}
                    maxLength={MAX_TITLE}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        title: event.currentTarget.value,
                      }))
                    }
                  />
                </label>
              </div>

              {draft.items.length === 0 ? (
                <div className="tender-checklist-empty">
                  <p>
                    清单还是空的。从左侧原文行尾选择「资格」或「评分」，即可建立带原文出处的响应条款。
                  </p>
                </div>
              ) : (
                <ol className="tender-items">
                  {draft.items.map((item, index) => {
                    const number = index + 1;
                    const itemErrors = Object.entries(errors).filter(([key]) =>
                      key.startsWith(item.id + ':'),
                    );
                    const itemErrorId = item.id + '-errors';
                    const anchor = `${item.citation.sourceId}:${item.citation.line}`;
                    return (
                      <li key={item.id} className="tender-item" data-category={item.category}>
                        <div className="tender-item-head">
                          <span className="tender-item-index" aria-hidden="true">
                            {number}
                          </span>
                          <label className="tender-inline-field">
                            <span>类别</span>
                            <select
                              aria-label={`类别 ${number}`}
                              value={item.category}
                              onChange={(event) =>
                                patchItem(item.id, {
                                  category: event.currentTarget.value as TenderCategory,
                                })
                              }
                            >
                              {categories.map((category) => (
                                <option key={category} value={category}>
                                  {categoryLabels[category]}
                                </option>
                              ))}
                            </select>
                          </label>
                          <button
                            type="button"
                            className="tender-icon-button"
                            aria-label={`移除条款 ${number}`}
                            title="移除条款"
                            onClick={() => removeItem(item.id)}
                          >
                            <Trash2 size={15} aria-hidden="true" />
                          </button>
                        </div>
                        <label>
                          <span>响应事项</span>
                          <textarea
                            aria-label={`响应事项 ${number}`}
                            value={item.criterion}
                            maxLength={MAX_CRITERION}
                            rows={2}
                            aria-invalid={
                              showValidation && errors[item.id + ':criterion'] ? true : undefined
                            }
                            aria-describedby={
                              showValidation && itemErrors.length ? itemErrorId : undefined
                            }
                            onChange={(event) =>
                              patchItem(item.id, { criterion: event.currentTarget.value })
                            }
                          />
                        </label>
                        <p className="tender-citation">
                          <span className="tender-citation-label">原文</span>
                          <q>{item.citation.text}</q>
                          <a
                            href={'#' + lineAnchor(item.citation.sourceId, item.citation.line)}
                            onClick={() => setFocusedAnchor(anchor)}
                          >
                            材料 · 第 {item.citation.line} 行
                          </a>
                        </p>
                        <div className="tender-item-grid">
                          <label>
                            <span>证据状态</span>
                            <select
                              aria-label={`证据状态 ${number}`}
                              value={item.evidenceStatus}
                              onChange={(event) =>
                                patchItem(item.id, {
                                  evidenceStatus: event.currentTarget.value as EvidenceStatus,
                                })
                              }
                            >
                              {evidenceStatuses.map((status) => (
                                <option key={status} value={status}>
                                  {evidenceLabels[status]}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label>
                            <span>负责人</span>
                            <input
                              aria-label={`负责人 ${number}`}
                              value={item.owner}
                              maxLength={MAX_OWNER}
                              placeholder="姓名或岗位"
                              aria-invalid={
                                showValidation && errors[item.id + ':owner'] ? true : undefined
                              }
                              aria-describedby={
                                showValidation && errors[item.id + ':owner']
                                  ? itemErrorId
                                  : undefined
                              }
                              onChange={(event) =>
                                patchItem(item.id, { owner: event.currentTarget.value })
                              }
                            />
                          </label>
                          <label>
                            <span>截止日期</span>
                            <input
                              type="date"
                              aria-label={`截止日期 ${number}`}
                              value={item.dueDate}
                              aria-invalid={
                                showValidation && errors[item.id + ':dueDate'] ? true : undefined
                              }
                              aria-describedby={
                                showValidation && errors[item.id + ':dueDate']
                                  ? itemErrorId
                                  : undefined
                              }
                              onChange={(event) =>
                                patchItem(item.id, { dueDate: event.currentTarget.value })
                              }
                            />
                          </label>
                        </div>
                        <label>
                          <span>证据说明</span>
                          <textarea
                            aria-label={`证据说明 ${number}`}
                            value={item.response}
                            maxLength={MAX_RESPONSE}
                            rows={2}
                            placeholder={
                              item.evidenceStatus === 'evidenced'
                                ? '填写证书编号、合同名称等可核对的信息'
                                : '记录补充计划或无法确认的原因'
                            }
                            aria-invalid={
                              showValidation && errors[item.id + ':response'] ? true : undefined
                            }
                            aria-describedby={
                              showValidation && errors[item.id + ':response']
                                ? itemErrorId
                                : undefined
                            }
                            onChange={(event) =>
                              patchItem(item.id, { response: event.currentTarget.value })
                            }
                          />
                        </label>
                        <label>
                          <span>备注（选填）</span>
                          <input
                            aria-label={`备注 ${number}`}
                            value={item.note}
                            maxLength={MAX_NOTE}
                            onChange={(event) =>
                              patchItem(item.id, { note: event.currentTarget.value })
                            }
                          />
                        </label>
                        {showValidation && itemErrors.length > 0 && (
                          <ul role="alert" className="tender-item-errors" id={itemErrorId}>
                            {itemErrors.map(([key, message]) => (
                              <li key={key}>{message}</li>
                            ))}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          </div>
        )}
      </div>
    </>
  );
}

function lineAnchor(sourceId: string, line: number) {
  return `tender-line-${sourceId.replace(/[^a-zA-Z0-9_-]/g, '-')}-${line}`;
}
