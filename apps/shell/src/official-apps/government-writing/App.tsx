import {
  CircleAlert,
  CircleCheck,
  Download,
  FilePenLine,
  Plus,
  RotateCcw,
  Save,
  Trash2,
} from 'lucide-react';
import { useId, useState } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { newId } from '../../shell/id';
import { useOfficialAppState } from '../useOfficialAppState';
import {
  composeDraft,
  decodeGovernment,
  genreLabels,
  genreOptions,
  MAX_ANNOTATION_NOTE,
  MAX_ANNOTATION_QUOTE,
  MAX_ANNOTATIONS,
  MAX_BODY,
  MAX_REVIEW_NOTE,
  MAX_REVISION_NOTE,
  MAX_REVISIONS,
  MAX_SOURCE,
  MAX_TITLE,
  MAX_UNIT,
  prepareDocument,
  restoreRevision,
  reviewChecks,
  withRevision,
  type Annotation,
  type GovernmentDocument,
} from './government';
import { governmentDocument, governmentFileName } from './governmentDocument';
import { governmentWritingId } from './manifest';
import './government.css';

type WritingState = ReturnType<typeof useOfficialAppState<GovernmentDocument>>;

function formatSavedAt(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf())) return value;
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export default function App() {
  const state = useOfficialAppState(governmentWritingId, decodeGovernment);
  return (
    <div className="gw-app">
      {state.data && state.scopeKey !== null ? (
        <WritingStudio key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <section className="gw-loading">
          <FilePenLine size={30} aria-hidden="true" />
          <h1>AI 公文协作助手</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" className="gw-button" onClick={() => void state.reload()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable'
                ? '当前账号无法访问公文数据。'
                : '正在加载已保存的公文…'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function WritingStudio({ initial, state }: { initial: GovernmentDocument; state: WritingState }) {
  const [draft, setDraft] = useState<GovernmentDocument>(initial);
  const [revisionNote, setRevisionNote] = useState('');
  const [annotationDraft, setAnnotationDraft] = useState({ quote: '', note: '' });
  const [annotationError, setAnnotationError] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [generateAttempted, setGenerateAttempted] = useState(false);
  const [rewritePending, setRewritePending] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<number | null>(null);
  const [reloaded, setReloaded] = useState(false);
  const [notice, setNotice] = useState('');
  const [payloadError, setPayloadError] = useState('');
  const validationId = useId();

  const { document: normalized, errors, valid } = prepareDocument(draft);
  const checks = reviewChecks(normalized);
  const preview = valid ? governmentDocument(normalized) : '';
  const busy = state.status === 'saving' || state.status === 'loading';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const currentSaved =
    state.revision !== null &&
    state.data !== null &&
    valid &&
    JSON.stringify(normalized) === JSON.stringify(state.data);
  const savedRevisions = state.data?.revisions;
  const latestRevision = savedRevisions ? savedRevisions[savedRevisions.length - 1] : undefined;
  const visibleErrors: Record<string, string> = attempted
    ? errors
    : generateAttempted
      ? Object.fromEntries(
          Object.entries(errors).filter(([field]) =>
            ['title', 'unit', 'issueDate', 'source'].includes(field),
          ),
        )
      : {};
  const showValidation = Object.keys(visibleErrors).length > 0;

  function statusText() {
    if (state.status === 'saving') return '正在保存…';
    if (state.status === 'loading') return '正在加载…';
    if (state.error) return state.error.phase === 'save' ? '保存未完成' : '读取未完成';
    if (currentSaved) {
      return latestRevision ? `已保存 · 第 ${latestRevision.number} 版` : '已保存';
    }
    if (!draft.title.trim() && !draft.body.trim()) return '尚未保存';
    return '有未保存的编辑';
  }

  function update(patch: Partial<GovernmentDocument>) {
    setDraft((previous) => ({ ...previous, ...patch }));
    setNotice('');
    setPayloadError('');
  }

  function applyRewrite() {
    setDraft((previous) => ({
      ...previous,
      body: composeDraft(previous.genre, previous.source),
    }));
    setRewritePending(false);
    setGenerateAttempted(false);
    setNotice('已按正文来源生成模板初稿，请结合实际情况人工修订。');
  }

  function generateDraft() {
    setGenerateAttempted(true);
    setAttempted(false);
    setNotice('');
    if (errors.title || errors.unit || errors.issueDate || errors.source) return;
    if (draft.body.trim()) {
      setRewritePending(true);
      return;
    }
    applyRewrite();
  }

  function addAnnotation() {
    const note = annotationDraft.note.trim();
    if (!note) {
      setAnnotationError('请填写核稿意见内容。');
      return;
    }
    if (draft.annotations.length >= MAX_ANNOTATIONS) {
      setAnnotationError(`核稿意见最多保留 ${MAX_ANNOTATIONS} 条。`);
      return;
    }
    const annotation: Annotation = {
      id: newId(),
      quote: annotationDraft.quote.trim().slice(0, MAX_ANNOTATION_QUOTE),
      note: note.slice(0, MAX_ANNOTATION_NOTE),
      resolved: false,
    };
    setDraft((previous) => ({
      ...previous,
      annotations: [...previous.annotations, annotation],
    }));
    setAnnotationDraft({ quote: '', note: '' });
    setAnnotationError('');
    setNotice('');
  }

  function toggleAnnotation(id: string, resolved: boolean) {
    setDraft((previous) => ({
      ...previous,
      annotations: previous.annotations.map((annotation) =>
        annotation.id === id ? { ...annotation, resolved } : annotation,
      ),
    }));
    setNotice('');
  }

  function removeAnnotation(id: string) {
    setDraft((previous) => ({
      ...previous,
      annotations: previous.annotations.filter((annotation) => annotation.id !== id),
    }));
    setNotice('');
  }

  async function saveDocument() {
    setAttempted(true);
    setNotice('');
    setPayloadError('');
    if (!valid) return;

    let payload: GovernmentDocument;
    try {
      payload = decodeGovernment(withRevision(normalized, revisionNote));
    } catch {
      setPayloadError('保存内容未通过校验，请检查要素与长度。');
      return;
    }

    setReloaded(false);
    const saved = await state.save(payload);
    if (!saved) return;

    const revision = payload.revisions[payload.revisions.length - 1];
    setDraft(payload);
    setRevisionNote('');
    setAttempted(false);
    setNotice(revision ? `已保存并记录第 ${revision.number} 版。` : '已保存。');
  }

  function exportDocument() {
    setAttempted(true);
    setNotice('');
    if (!valid) return;
    saveBlobDownload(
      new Blob([governmentDocument(normalized)], { type: 'text/html;charset=utf-8' }),
      governmentFileName(normalized),
    );
  }

  async function reloadVersion() {
    setReloaded((await state.reload()) !== null);
  }

  function adoptSaved() {
    if (state.data) setDraft(state.data);
    setAttempted(false);
    setGenerateAttempted(false);
    setReloaded(false);
    setNotice('');
  }

  function confirmRestore() {
    const revision = draft.revisions.find((entry) => entry.number === pendingRestore);
    if (!revision) return;
    setDraft((current) => restoreRevision(current, revision));
    setPendingRestore(null);
    setAttempted(false);
    setGenerateAttempted(false);
    setNotice(`已恢复第 ${revision.number} 版到编辑区，保存后生效。`);
  }

  return (
    <>
      <header className="gw-toolbar">
        <div className="gw-brand">
          <span className="gw-brand-mark">
            <FilePenLine size={24} aria-hidden="true" />
          </span>
          <div>
            <h1>AI 公文协作助手</h1>
            <p role="status">{statusText()}</p>
          </div>
        </div>
        <div className="gw-actions">
          <button type="button" className="gw-button" onClick={exportDocument}>
            <Download size={15} aria-hidden="true" /> 导出清稿 HTML
          </button>
          <button
            type="button"
            className="gw-button gw-primary"
            disabled={busy || needsReload || currentSaved}
            onClick={() => void saveDocument()}
          >
            <Save size={15} aria-hidden="true" /> 保存并记录版本
          </button>
        </div>
      </header>

      <div className="gw-alert-stack">
        {state.error && (
          <div role="alert" className="gw-alert">
            <p>{state.error.message}</p>
            {needsReload && (
              <button type="button" className="gw-button" onClick={() => void reloadVersion()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
              </button>
            )}
          </div>
        )}
        {reloaded && (
          <div className="gw-notice">
            <p role="status">已加载最新版本，当前编辑已保留。</p>
            <button type="button" onClick={adoptSaved}>
              采用已保存内容
            </button>
          </div>
        )}
        {showValidation && (
          <ul role="alert" className="gw-alert gw-error-list" id={validationId}>
            {Object.entries(visibleErrors).map(([field, message]) => (
              <li key={field}>{message}</li>
            ))}
          </ul>
        )}
        {payloadError && (
          <div role="alert" className="gw-alert">
            <p>{payloadError}</p>
          </div>
        )}
        {notice && (
          <p role="status" className="gw-notice-text">
            {notice}
          </p>
        )}
      </div>

      <div className="gw-layout">
        <div className="gw-workbench">
          <section className="gw-panel" aria-labelledby="gw-elements-heading">
            <div className="gw-panel-head">
              <h2 id="gw-elements-heading">
                <span className="gw-step">01</span>拟稿要素
              </h2>
              <p>先确定文种与依据</p>
            </div>
            <fieldset className="gw-genres">
              <legend>文种</legend>
              <div className="gw-genre-grid">
                {genreOptions.map((option) => (
                  <label key={option.id} className="gw-genre">
                    <input
                      type="radio"
                      name="gw-genre"
                      checked={draft.genre === option.id}
                      onChange={() => update({ genre: option.id })}
                    />
                    <span>
                      <strong>{option.label}</strong>
                      <small>{option.hint}</small>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="gw-fields">
              <label className="gw-field gw-field-full">
                <span>公文标题</span>
                <input
                  value={draft.title}
                  maxLength={MAX_TITLE}
                  aria-invalid={showValidation && visibleErrors.title ? true : undefined}
                  aria-describedby={visibleErrors.title ? validationId : undefined}
                  onChange={(event) => update({ title: event.currentTarget.value })}
                  placeholder="例如：关于开展年度档案检查的通知"
                />
              </label>
              <label className="gw-field">
                <span>责任单位</span>
                <input
                  value={draft.unit}
                  maxLength={MAX_UNIT}
                  aria-invalid={showValidation && visibleErrors.unit ? true : undefined}
                  aria-describedby={visibleErrors.unit ? validationId : undefined}
                  onChange={(event) => update({ unit: event.currentTarget.value })}
                  placeholder="例如：综合办公室"
                />
              </label>
              <label className="gw-field">
                <span>成文日期</span>
                <input
                  type="date"
                  value={draft.issueDate}
                  aria-invalid={showValidation && visibleErrors.issueDate ? true : undefined}
                  aria-describedby={visibleErrors.issueDate ? validationId : undefined}
                  onChange={(event) => update({ issueDate: event.currentTarget.value })}
                />
              </label>
              <label className="gw-field gw-field-full">
                <span>正文来源与素材</span>
                <textarea
                  rows={5}
                  maxLength={MAX_SOURCE}
                  aria-invalid={showValidation && visibleErrors.source ? true : undefined}
                  aria-describedby={visibleErrors.source ? validationId : undefined}
                  value={draft.source}
                  onChange={(event) => update({ source: event.currentTarget.value })}
                  placeholder="粘贴依据文件、领导要求或调研记录；初稿只使用这里填写的材料。"
                />
              </label>
            </div>

            <div className="gw-generate-row">
              <button type="button" className="gw-button" onClick={generateDraft}>
                <FilePenLine size={15} aria-hidden="true" />
                {draft.body.trim() ? '按来源重写正文' : '生成初稿'}
              </button>
              <span>
                {draft.source.trim()
                  ? `来源 ${draft.source.trim().length} 字`
                  : '正文只使用你填写的来源材料'}
              </span>
            </div>
            {rewritePending && (
              <div className="gw-confirm" role="status">
                <p>重写会替换当前正文，核稿意见和修订版本会保留。</p>
                <div>
                  <button type="button" onClick={applyRewrite}>
                    确认重写
                  </button>
                  <button type="button" onClick={() => setRewritePending(false)}>
                    取消
                  </button>
                </div>
              </div>
            )}
          </section>

          <section className="gw-panel" aria-labelledby="gw-body-heading">
            <div className="gw-panel-head">
              <h2 id="gw-body-heading">
                <span className="gw-step">02</span>正文清稿
              </h2>
              <p>
                {draft.body.length} / {MAX_BODY} 字
              </p>
            </div>
            <label className="gw-field">
              <span>公文正文</span>
              <textarea
                className="gw-body-input"
                rows={14}
                maxLength={MAX_BODY}
                aria-invalid={showValidation && visibleErrors.body ? true : undefined}
                aria-describedby={visibleErrors.body ? validationId : undefined}
                value={draft.body}
                onChange={(event) => update({ body: event.currentTarget.value })}
                placeholder="填写来源后生成模板初稿，再按实际情况修改正文。"
              />
            </label>
            <p className="gw-help">
              清稿导出只包含标题、正文与落款；正文来源和核稿意见不会写入导出文件。
            </p>
          </section>

          <section className="gw-panel" aria-labelledby="gw-review-heading">
            <div className="gw-panel-head">
              <h2 id="gw-review-heading">
                <span className="gw-step">03</span>核稿与意见
              </h2>
              <p>本地格式自查</p>
            </div>
            <p className="gw-help">只检查格式与要素，不代表审批结论，也不会生成公章。</p>
            <ul className="gw-checks">
              {checks.map((check) => (
                <li key={check.id} className={`gw-check gw-check-${check.status}`}>
                  {check.status === 'ready' ? (
                    <CircleCheck size={16} aria-hidden="true" />
                  ) : (
                    <CircleAlert size={16} aria-hidden="true" />
                  )}
                  <div>
                    <strong>{check.label}</strong>
                    <p>{check.detail}</p>
                  </div>
                </li>
              ))}
            </ul>

            <label className="gw-field">
              <span>审阅反馈</span>
              <textarea
                rows={3}
                maxLength={MAX_REVIEW_NOTE}
                value={draft.reviewNote}
                onChange={(event) => update({ reviewNote: event.currentTarget.value })}
                placeholder="记录审阅人反馈、需补充的材料或处理要求（非审批结论）"
              />
            </label>

            <div className="gw-annotations">
              <div className="gw-subhead">
                <h3>核稿意见</h3>
                <span>
                  {draft.annotations.length} / {MAX_ANNOTATIONS}
                </span>
              </div>
              {draft.annotations.length ? (
                <ul className="gw-annotation-list">
                  {draft.annotations.map((annotation, index) => (
                    <li
                      key={annotation.id}
                      className={
                        annotation.resolved ? 'gw-annotation is-resolved' : 'gw-annotation'
                      }
                    >
                      <div>
                        {annotation.quote && <blockquote>{annotation.quote}</blockquote>}
                        <p>{annotation.note}</p>
                      </div>
                      <div className="gw-annotation-actions">
                        <label className="gw-inline-check">
                          <input
                            type="checkbox"
                            checked={annotation.resolved}
                            onChange={(event) =>
                              toggleAnnotation(annotation.id, event.currentTarget.checked)
                            }
                          />
                          已处理
                        </label>
                        <button
                          type="button"
                          className="gw-icon-button"
                          aria-label={`删除核稿意见 ${index + 1}`}
                          title="删除核稿意见"
                          onClick={() => removeAnnotation(annotation.id)}
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="gw-empty">
                  还没有核稿意见。引用正文片段并写下修改要求，保存时会一并保留。
                </p>
              )}

              <div className="gw-annotation-form">
                <label className="gw-field">
                  <span>引用片段（选填）</span>
                  <input
                    maxLength={MAX_ANNOTATION_QUOTE}
                    value={annotationDraft.quote}
                    onChange={(event) => {
                      setAnnotationDraft({ ...annotationDraft, quote: event.currentTarget.value });
                      setAnnotationError('');
                    }}
                    placeholder="例如：检查范围"
                  />
                </label>
                <label className="gw-field">
                  <span>核稿意见</span>
                  <textarea
                    rows={2}
                    maxLength={MAX_ANNOTATION_NOTE}
                    value={annotationDraft.note}
                    onChange={(event) => {
                      setAnnotationDraft({ ...annotationDraft, note: event.currentTarget.value });
                      setAnnotationError('');
                    }}
                    placeholder="例如：补充检查时限和责任科室"
                  />
                </label>
                <div className="gw-inline-actions">
                  <button
                    type="button"
                    className="gw-button"
                    disabled={draft.annotations.length >= MAX_ANNOTATIONS}
                    onClick={addAnnotation}
                  >
                    <Plus size={15} aria-hidden="true" /> 添加核稿意见
                  </button>
                  {annotationError && (
                    <p role="alert" className="gw-inline-error">
                      {annotationError}
                    </p>
                  )}
                </div>
              </div>
            </div>
          </section>
        </div>

        <aside className="gw-side">
          <section className="gw-panel gw-preview" aria-labelledby="gw-preview-heading">
            <div className="gw-panel-head">
              <h2 id="gw-preview-heading">清稿预览</h2>
              <p>{genreLabels[draft.genre]} · 可打印</p>
            </div>
            {valid ? (
              <iframe title="公文清稿预览" className="gw-paper" sandbox="" srcDoc={preview} />
            ) : (
              <div className="gw-paper-empty">
                <FilePenLine size={26} aria-hidden="true" />
                <p>填写完整的标题、责任单位、成文日期、正文来源和正文后，这里会显示可打印清稿。</p>
              </div>
            )}
          </section>

          <section className="gw-panel" aria-labelledby="gw-revisions-heading">
            <div className="gw-panel-head">
              <h2 id="gw-revisions-heading">修订版本</h2>
              <p>
                {draft.revisions.length} / {MAX_REVISIONS} 版
              </p>
            </div>
            <label className="gw-field">
              <span>本次修订说明</span>
              <input
                maxLength={MAX_REVISION_NOTE}
                value={revisionNote}
                onChange={(event) => setRevisionNote(event.currentTarget.value)}
                placeholder="例如：补充检查时限"
              />
            </label>
            <p className="gw-help">保存时写入版本快照；留空也可以保存。</p>
            {draft.revisions.length ? (
              <ol className="gw-revisions">
                {draft.revisions.map((revision) => (
                  <li key={revision.id}>
                    <div className="gw-revision-head">
                      <strong>第 {revision.number} 版</strong>
                      <time dateTime={revision.savedAt}>{formatSavedAt(revision.savedAt)}</time>
                    </div>
                    <p className="gw-revision-title">
                      {genreLabels[revision.genre]} · {revision.title}
                    </p>
                    {revision.note && <p className="gw-help">说明：{revision.note}</p>}
                    {pendingRestore === revision.number ? (
                      <div className="gw-confirm">
                        <p role="status">
                          将第 {revision.number} 版载入编辑区，当前未保存的要素与正文会被替换。
                        </p>
                        <div>
                          <button type="button" onClick={confirmRestore}>
                            确认恢复
                          </button>
                          <button type="button" onClick={() => setPendingRestore(null)}>
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="gw-link-button"
                        onClick={() => setPendingRestore(revision.number)}
                      >
                        恢复此版
                      </button>
                    )}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="gw-empty">首次保存后会在此保留版本快照，最多 {MAX_REVISIONS} 版。</p>
            )}
          </section>
        </aside>
      </div>
    </>
  );
}
