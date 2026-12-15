import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Check,
  ClipboardList,
  Download,
  FileSearch,
  Globe,
  Plus,
  RotateCcw,
  Save,
  Trash2,
} from 'lucide-react';
import { evidenceText, sourceLines } from '../text-evidence/source';
import { newId } from '../../shell/id';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import { geoAppId } from './manifest';
import {
  analyzeAudit,
  createSampleAudit,
  decodeGeo,
  emptyAudit,
  findingStatusLabels,
  kindLabels,
  maxActions,
  maxActionLength,
  maxKeywords,
  maxNote,
  maxQuestionLength,
  maxQuestions,
  maxSourceBody,
  maxSourceTitle,
  maxSourceUrl,
  maxSources,
  reviewAudit,
  reviewItems,
  sourceLineCount,
  stableStringify,
  statusLabels,
  type FindingRecord,
  type FindingStatus,
  type GeoAudit,
  type GeoQuestion,
  type GeoQuestionAudit,
  type GeoReviewItem,
  type GeoSource,
  type GeoSourceKind,
} from './geo';
import { geoFileName, geoReportDocument } from './geoDocument';
import './geo.css';

type GeoState = ReturnType<typeof useOfficialAppState<GeoAudit>>;

type SourceForm = {
  kind: GeoSourceKind;
  title: string;
  url: string;
  body: string;
};

type QuestionForm = {
  text: string;
  keywords: string;
};

const emptySourceForm: SourceForm = { kind: 'material', title: '', url: '', body: '' };
const emptyQuestionForm: QuestionForm = { text: '', keywords: '' };
const pageUrl = /^(?:https?:\/\/[^\s]+|\/[^\s]*)$/;

export default function App() {
  const state = useOfficialAppState(geoAppId, decodeGeo);
  return (
    <div className="geo-app">
      {state.data && state.scopeKey !== null ? (
        <GeoWorkspace key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <div className="geo-start">
          <Globe size={30} aria-hidden="true" />
          <h1>GEO 员工</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable'
                ? '当前账号无法访问 GEO 审计。'
                : '正在加载已保存的审计…'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function GeoWorkspace({ initial, state }: { initial: GeoAudit; state: GeoState }) {
  const [draft, setDraft] = useState<GeoAudit>(initial);
  const [sourceMode, setSourceMode] = useState<'list' | 'new'>('list');
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [highlightLine, setHighlightLine] = useState<number | undefined>();
  const [editingSource, setEditingSource] = useState(false);
  const [sourceForm, setSourceForm] = useState<SourceForm>(emptySourceForm);
  const [sourceError, setSourceError] = useState('');
  const [questionForm, setQuestionForm] = useState<QuestionForm>(emptyQuestionForm);
  const [questionError, setQuestionError] = useState('');
  const [expandedQuestion, setExpandedQuestion] = useState<string | null>(
    initial.questions[0]?.id ?? null,
  );
  const [actionText, setActionText] = useState('');
  const [actionError, setActionError] = useState('');
  const [actionNotice, setActionNotice] = useState('');
  const [saveErrors, setSaveErrors] = useState<string[]>([]);
  const [reloaded, setReloaded] = useState(false);
  const sourcePanelRef = useRef<HTMLElement>(null);

  const analysis = useMemo(() => analyzeAudit(draft), [draft]);
  const reviewed = useMemo(() => reviewAudit(draft), [draft]);
  const saved = useMemo(
    () => (state.data ? reviewAudit(state.data).audit : emptyAudit()),
    [state.data],
  );
  const queue = useMemo(() => reviewItems(draft, analysis), [draft, analysis]);
  const openReviews = queue.filter(({ status }) => status === 'open');
  const closedReviews = queue.filter(({ status }) => status !== 'open');
  const dirty = stableStringify(reviewed.audit) !== stableStringify(saved);
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const currentSaved = state.revision !== null && reviewed.valid && !dirty;
  const doneActions = draft.actions.filter(({ done }) => done).length;
  const readingSource = selectedSourceId
    ? draft.sources.find(({ id }) => id === selectedSourceId)
    : undefined;

  useEffect(() => {
    if (reviewed.valid) setSaveErrors([]);
  }, [reviewed.valid]);

  const saveStatus =
    state.status === 'saving'
      ? '正在保存…'
      : state.status === 'loading'
        ? '正在加载…'
        : currentSaved
          ? state.revision
            ? '审计已保存'
            : '没有未保存的更改'
          : '有未保存的更改';

  function openSource(id: string, line?: number) {
    setSelectedSourceId(id);
    setSourceMode('list');
    setHighlightLine(line);
    setEditingSource(false);
    if (line !== undefined) {
      globalThis.requestAnimationFrame?.(() =>
        sourcePanelRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }),
      );
    }
  }

  function closeSource() {
    setSelectedSourceId(null);
    setHighlightLine(undefined);
    setEditingSource(false);
  }

  function startSourceForm() {
    setSourceForm(emptySourceForm);
    setSourceError('');
    setSourceMode('new');
    setSelectedSourceId(null);
    setEditingSource(false);
  }

  function cancelSourceForm() {
    setSourceForm(emptySourceForm);
    setSourceError('');
    setSourceMode('list');
  }

  function addSource(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = sourceForm.title.trim();
    const url = sourceForm.kind === 'page' ? sourceForm.url.trim() : '';
    if (!title) {
      setSourceError('请填写材料标题。');
      return;
    }
    if (!sourceForm.body.trim()) {
      setSourceError('请粘贴材料或页面正文。');
      return;
    }
    if (sourceForm.body.length > maxSourceBody) {
      setSourceError(`正文最多 ${maxSourceBody} 字。`);
      return;
    }
    if (url && !pageUrl.test(url)) {
      setSourceError('页面地址需以 http(s):// 或 / 开头，也可以留空。');
      return;
    }
    if (draft.sources.length >= maxSources) {
      setSourceError(`来源材料最多 ${maxSources} 份。`);
      return;
    }
    const source: GeoSource = {
      id: newId(),
      kind: sourceForm.kind,
      title,
      url,
      body: sourceForm.body,
    };
    setDraft((current) => ({ ...current, sources: [...current.sources, source] }));
    setSourceForm(emptySourceForm);
    setSourceError('');
    setSourceMode('list');
    setSelectedSourceId(source.id);
    setHighlightLine(undefined);
    setEditingSource(false);
  }

  function updateSource(id: string, patch: Partial<Omit<GeoSource, 'id'>>) {
    setDraft((current) => ({
      ...current,
      sources: current.sources.map((source) =>
        source.id === id ? { ...source, ...patch } : source,
      ),
    }));
  }

  function removeSource(id: string) {
    setDraft((current) => ({
      ...current,
      sources: current.sources.filter((source) => source.id !== id),
    }));
    if (selectedSourceId === id) closeSource();
  }

  function addQuestion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = questionForm.text.trim();
    const keywords = questionForm.keywords.trim();
    if (!text) {
      setQuestionError('请填写买家可能提出的问题。');
      return;
    }
    if (text.length > maxQuestionLength) {
      setQuestionError(`问题最多 ${maxQuestionLength} 字。`);
      return;
    }
    if (keywords.length > maxKeywords) {
      setQuestionError(`关键词最多 ${maxKeywords} 字。`);
      return;
    }
    if (draft.questions.length >= maxQuestions) {
      setQuestionError(`问题最多 ${maxQuestions} 个。`);
      return;
    }
    if (draft.questions.some((question) => evidenceText(question.text) === evidenceText(text))) {
      setQuestionError('已存在相同的问题。');
      return;
    }
    const question: GeoQuestion = { id: newId(), text, keywords };
    setDraft((current) => ({ ...current, questions: [...current.questions, question] }));
    setQuestionForm(emptyQuestionForm);
    setQuestionError('');
    setExpandedQuestion(question.id);
  }

  function updateQuestion(id: string, patch: Partial<Omit<GeoQuestion, 'id'>>) {
    setDraft((current) => ({
      ...current,
      questions: current.questions.map((question) =>
        question.id === id ? { ...question, ...patch } : question,
      ),
    }));
  }

  function removeQuestion(id: string) {
    setDraft((current) => ({
      ...current,
      questions: current.questions.filter((question) => question.id !== id),
    }));
    if (expandedQuestion === id) setExpandedQuestion(null);
  }

  function updateFinding(key: string, patch: Partial<FindingRecord>) {
    setDraft((current) => ({
      ...current,
      findings: {
        ...current.findings,
        [key]: {
          ...(current.findings[key] ?? { status: 'open', note: '' }),
          ...patch,
        },
      },
    }));
  }

  function clearFinding(key: string) {
    setDraft((current) => {
      const findings = { ...current.findings };
      delete findings[key];
      return { ...current, findings };
    });
  }

  function addAction(value: string) {
    const text = value.trim();
    if (!text) {
      setActionError('行动项内容不能为空。');
      return false;
    }
    if (text.length > maxActionLength) {
      setActionError(`行动项最多 ${maxActionLength} 字。`);
      return false;
    }
    if (draft.actions.length >= maxActions) {
      setActionError(`行动清单最多 ${maxActions} 项。`);
      return false;
    }
    if (draft.actions.some((action) => evidenceText(action.text) === evidenceText(text))) {
      setActionNotice('行动清单中已有相同内容。');
      setActionError('');
      return false;
    }
    setDraft((current) => ({
      ...current,
      actions: [...current.actions, { id: newId(), text, done: false }],
    }));
    setActionError('');
    setActionNotice('已加入行动清单。');
    return true;
  }

  function submitAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (addAction(actionText)) setActionText('');
  }

  function addOpenReviews() {
    const existing = new Set(draft.actions.map((action) => evidenceText(action.text)));
    const additions = openReviews
      .map(({ suggestedAction }) => suggestedAction)
      .filter((text) => !existing.has(evidenceText(text)));
    if (!additions.length) {
      setActionNotice('待复核事项都已加入行动清单。');
      setActionError('');
      return;
    }
    const room = maxActions - draft.actions.length;
    if (room <= 0) {
      setActionError(`行动清单最多 ${maxActions} 项。`);
      return;
    }
    const accepted = additions.slice(0, room);
    setDraft((current) => ({
      ...current,
      actions: [
        ...current.actions,
        ...accepted.map((text) => ({ id: newId(), text, done: false })),
      ],
    }));
    setActionError('');
    setActionNotice(
      `已加入 ${accepted.length} 项${additions.length > accepted.length ? '，达到上限' : ''}。`,
    );
  }

  function updateAction(id: string, patch: Partial<{ text: string; done: boolean }>) {
    setDraft((current) => ({
      ...current,
      actions: current.actions.map((action) =>
        action.id === id ? { ...action, ...patch } : action,
      ),
    }));
  }

  function removeAction(id: string) {
    setDraft((current) => ({
      ...current,
      actions: current.actions.filter((action) => action.id !== id),
    }));
  }

  function loadSample() {
    const sample = createSampleAudit();
    setDraft(sample);
    setExpandedQuestion(sample.questions[0]?.id ?? null);
    setSaveErrors([]);
    setReloaded(false);
    setActionNotice('已载入示例审计，可直接编辑或保存。');
  }

  async function reloadVersion() {
    const latest = await state.reload();
    if (latest) setReloaded(true);
  }

  function adoptSaved() {
    if (!state.data) return;
    setDraft(state.data);
    setSaveErrors([]);
    setReloaded(false);
    setActionNotice('');
  }

  function saveAudit() {
    const result = reviewAudit(draft);
    if (!result.valid) {
      setSaveErrors(result.errors);
      return;
    }
    setSaveErrors([]);
    setReloaded(false);
    void state.save(result.audit);
  }

  function exportReport() {
    const result = reviewAudit(draft);
    if (!result.valid) {
      setSaveErrors(result.errors);
      return;
    }
    setSaveErrors([]);
    saveBlobDownload(
      new Blob([geoReportDocument(result.audit)], { type: 'text/html;charset=utf-8' }),
      geoFileName(result.audit),
    );
  }

  return (
    <>
      <header className="geo-toolbar">
        <div className="geo-brand">
          <Globe size={26} aria-hidden="true" />
          <div>
            <h1>GEO 员工</h1>
            <p>只读取你粘贴的产品材料与页面原文，不联网检索。</p>
          </div>
        </div>
        <div className="geo-toolbar-actions">
          <button type="button" onClick={exportReport}>
            <Download size={15} aria-hidden="true" /> 导出审核报告
          </button>
          <button
            type="button"
            className="geo-primary"
            disabled={busy || needsReload || currentSaved}
            onClick={saveAudit}
          >
            <Save size={15} aria-hidden="true" /> 保存审计
          </button>
        </div>
        <p role="status" className="geo-save-status">
          {saveStatus}
        </p>
      </header>
      <div className="geo-body">
        {saveErrors.length > 0 && (
          <ul role="alert" className="geo-alert geo-validation">
            {saveErrors.map((message, index) => (
              <li key={index}>{message}</li>
            ))}
          </ul>
        )}
        {state.error && (
          <div role="alert" className="geo-alert">
            <p>{state.error.message}</p>
            {needsReload && (
              <button type="button" onClick={() => void reloadVersion()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
              </button>
            )}
          </div>
        )}
        {reloaded && (
          <div className="geo-reloaded">
            <p role="status">已加载最新版本，当前编辑已保留。</p>
            <button type="button" onClick={adoptSaved}>
              采用已保存版本
            </button>
          </div>
        )}
        <div className="geo-grid">
          <section className="geo-panel geo-sources" aria-label="来源材料" ref={sourcePanelRef}>
            {sourceMode === 'new' ? (
              <form className="geo-source-form" onSubmit={addSource}>
                <div className="geo-form-head">
                  <h2>添加来源材料</h2>
                  <button type="button" className="geo-text-button" onClick={cancelSourceForm}>
                    <ArrowLeft size={14} aria-hidden="true" /> 返回
                  </button>
                </div>
                <label>
                  材料类型
                  <select
                    value={sourceForm.kind}
                    onChange={(event) =>
                      setSourceForm({
                        ...sourceForm,
                        kind: event.currentTarget.value as GeoSourceKind,
                      })
                    }
                  >
                    <option value="material">产品材料</option>
                    <option value="page">页面原文</option>
                  </select>
                </label>
                <label>
                  材料标题
                  <input
                    value={sourceForm.title}
                    maxLength={maxSourceTitle}
                    onChange={(event) =>
                      setSourceForm({ ...sourceForm, title: event.currentTarget.value })
                    }
                    placeholder="例如：产品资料 · 星图 CRM"
                    required
                  />
                </label>
                {sourceForm.kind === 'page' && (
                  <label>
                    页面地址（选填）
                    <input
                      value={sourceForm.url}
                      maxLength={maxSourceUrl}
                      onChange={(event) =>
                        setSourceForm({ ...sourceForm, url: event.currentTarget.value })
                      }
                      placeholder="https://example.com/faq"
                    />
                  </label>
                )}
                <label>
                  材料正文
                  <textarea
                    value={sourceForm.body}
                    rows={10}
                    onChange={(event) =>
                      setSourceForm({ ...sourceForm, body: event.currentTarget.value })
                    }
                    placeholder="粘贴产品资料、说明文档或官网页面原文"
                    required
                  />
                </label>
                <p className="geo-hint">
                  分析只读取这里的文字，不访问网络，也不会生成材料中没有的引用。
                </p>
                <p className="geo-char-count">
                  {sourceForm.body.length} / {maxSourceBody} 字
                </p>
                {sourceError && (
                  <p role="alert" className="geo-inline-error">
                    {sourceError}
                  </p>
                )}
                <div className="geo-form-actions">
                  <button type="submit" className="geo-primary">
                    <Plus size={15} aria-hidden="true" /> 添加材料
                  </button>
                  <button type="button" onClick={cancelSourceForm}>
                    取消
                  </button>
                </div>
              </form>
            ) : readingSource ? (
              <>
                <div className="geo-form-head">
                  <button type="button" className="geo-text-button" onClick={closeSource}>
                    <ArrowLeft size={14} aria-hidden="true" /> 返回来源
                  </button>
                  <span className="geo-panel-count">{kindLabels[readingSource.kind]}</span>
                </div>
                {editingSource ? (
                  <div className="geo-source-edit">
                    <label>
                      材料类型
                      <select
                        value={readingSource.kind}
                        onChange={(event) => {
                          const kind = event.currentTarget.value as GeoSourceKind;
                          updateSource(readingSource.id, {
                            kind,
                            url: kind === 'material' ? '' : readingSource.url,
                          });
                        }}
                      >
                        <option value="material">产品材料</option>
                        <option value="page">页面原文</option>
                      </select>
                    </label>
                    <label>
                      材料标题
                      <input
                        value={readingSource.title}
                        maxLength={maxSourceTitle}
                        onChange={(event) =>
                          updateSource(readingSource.id, { title: event.currentTarget.value })
                        }
                      />
                    </label>
                    {readingSource.kind === 'page' && (
                      <label>
                        页面地址（选填）
                        <input
                          value={readingSource.url}
                          maxLength={maxSourceUrl}
                          onChange={(event) =>
                            updateSource(readingSource.id, { url: event.currentTarget.value })
                          }
                        />
                      </label>
                    )}
                    <label>
                      材料正文
                      <textarea
                        value={readingSource.body}
                        rows={12}
                        onChange={(event) =>
                          updateSource(readingSource.id, { body: event.currentTarget.value })
                        }
                      />
                    </label>
                    <p className="geo-char-count">
                      {readingSource.body.length} / {maxSourceBody} 字
                    </p>
                    <div className="geo-form-actions">
                      <button
                        type="button"
                        className="geo-primary"
                        onClick={() => setEditingSource(false)}
                      >
                        完成编辑
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <h2 className="geo-source-heading">{readingSource.title || '未命名材料'}</h2>
                    <p className="geo-reading-meta">
                      {readingSource.url || '未填写页面地址'} · {sourceLineCount(readingSource)} 行
                    </p>
                    <div className="geo-source-actions">
                      <button type="button" onClick={() => setEditingSource(true)}>
                        编辑材料
                      </button>
                      <button
                        type="button"
                        className="geo-danger"
                        onClick={() => removeSource(readingSource.id)}
                      >
                        <Trash2 size={14} aria-hidden="true" /> 删除材料
                      </button>
                    </div>
                    {sourceLines(readingSource).length ? (
                      <ol className="geo-reader">
                        {sourceLines(readingSource).map((line) => (
                          <li
                            key={line.anchor}
                            data-highlight={highlightLine === line.line || undefined}
                          >
                            <span className="geo-line-no">{line.line}</span>
                            <span>{line.text}</span>
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p className="geo-empty-line">正文为空。</p>
                    )}
                  </>
                )}
              </>
            ) : (
              <>
                <div className="geo-panel-head">
                  <h2>
                    <BookOpen size={18} aria-hidden="true" /> 来源材料
                  </h2>
                  <span className="geo-panel-count">
                    {draft.sources.length}/{maxSources}
                  </span>
                </div>
                {draft.sources.length ? (
                  <ul className="geo-source-list">
                    {draft.sources.map((source) => (
                      <li key={source.id}>
                        <button
                          type="button"
                          className="geo-source-row"
                          onClick={() => openSource(source.id)}
                        >
                          <span className="geo-source-title">{source.title}</span>
                          <span className="geo-source-meta">
                            {kindLabels[source.kind]} · {sourceLineCount(source)} 行
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="geo-empty">
                    <p>尚未添加材料。先粘贴产品资料或官网页面原文。</p>
                  </div>
                )}
                {draft.sources.length < maxSources ? (
                  <button
                    type="button"
                    className="geo-secondary geo-add-source"
                    onClick={startSourceForm}
                  >
                    <Plus size={15} aria-hidden="true" /> 添加材料
                  </button>
                ) : (
                  <p className="geo-hint">已达到 {maxSources} 份上限。</p>
                )}
              </>
            )}
          </section>

          <section className="geo-panel geo-questions" aria-labelledby="geo-questions-heading">
            <div className="geo-panel-head">
              <h2 id="geo-questions-heading">
                <FileSearch size={18} aria-hidden="true" /> 问题地图
              </h2>
              <span className="geo-panel-count">
                {draft.questions.length}/{maxQuestions}
              </span>
            </div>
            {draft.questions.length > 0 && (
              <div className="geo-coverage" role="status">
                <p>
                  {draft.questions.length} 个问题 · {analysis.counts.supported} 有据可引 ·{' '}
                  {analysis.counts.ambiguous} 表述含糊 · {analysis.counts.missing} 缺少答案
                </p>
                <p>
                  {analysis.conflicts.length
                    ? `${analysis.conflicts.length} 组来源数字口径不一致`
                    : '未发现数字口径不一致'}
                </p>
              </div>
            )}
            <form className="geo-add-question" onSubmit={addQuestion}>
              <div className="geo-field-row">
                <label>
                  添加问题
                  <input
                    value={questionForm.text}
                    maxLength={maxQuestionLength}
                    onChange={(event) =>
                      setQuestionForm({ ...questionForm, text: event.currentTarget.value })
                    }
                    placeholder="例如：部署需要多长时间？"
                    required
                  />
                </label>
                <label>
                  关键词（选填）
                  <input
                    value={questionForm.keywords}
                    maxLength={maxKeywords}
                    onChange={(event) =>
                      setQuestionForm({ ...questionForm, keywords: event.currentTarget.value })
                    }
                    placeholder="部署, 工作日"
                  />
                </label>
                <button type="submit" className="geo-secondary">
                  <Plus size={15} aria-hidden="true" /> 添加问题
                </button>
              </div>
              {questionError && (
                <p role="alert" className="geo-inline-error">
                  {questionError}
                </p>
              )}
              <p className="geo-hint">
                关键词用材料里的原词，以逗号分隔；不填时会自动拆分中文问题。
              </p>
            </form>
            {analysis.questions.length ? (
              <ol className="geo-question-list">
                {analysis.questions.map((item, index) => {
                  const question = draft.questions.find(({ id }) => id === item.questionId);
                  if (!question) return null;
                  const isOpen = expandedQuestion === item.questionId;
                  const stored = draft.findings[item.key];
                  return (
                    <li key={item.questionId}>
                      <button
                        type="button"
                        className="geo-question-row"
                        aria-expanded={isOpen}
                        aria-controls={`geo-question-${item.questionId}`}
                        onClick={() => setExpandedQuestion(isOpen ? null : item.questionId)}
                      >
                        <span className="geo-question-index">
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        <span className="geo-question-text">{item.text}</span>
                        <span className="geo-status" data-status={item.status}>
                          {statusLabels[item.status]}
                        </span>
                        <span className="geo-question-count">{item.citations.length} 处引用</span>
                      </button>
                      {isOpen && (
                        <div className="geo-question-detail" id={`geo-question-${item.questionId}`}>
                          <p className="geo-reason">{item.reason}</p>
                          {item.citations.length ? (
                            <div className="geo-citations">
                              {item.citations.map((citation) => (
                                <article key={citation.anchor} className="geo-citation">
                                  <header>
                                    <span>
                                      {citation.sourceTitle} · 第 {citation.line} 行
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => openSource(citation.sourceId, citation.line)}
                                    >
                                      查看原文
                                    </button>
                                  </header>
                                  <p>{citation.text}</p>
                                </article>
                              ))}
                            </div>
                          ) : (
                            <p className="geo-empty-line">没有可引用的原文行。</p>
                          )}
                          {item.conflicts.length > 0 && (
                            <div className="geo-conflict-note">
                              <p>引用原文存在 {item.conflicts.length} 组口径不一致：</p>
                              <ul>
                                {item.conflicts.map((conflict) => (
                                  <li key={conflict.key}>
                                    <b>{conflict.topic}</b>
                                    <span>{conflict.values.join(' / ')}</span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                          <div className="geo-question-actions">
                            {item.status !== 'supported' && (
                              <button
                                type="button"
                                onClick={() => addAction(questionSuggestion(item))}
                              >
                                加入行动清单
                              </button>
                            )}
                            {item.status === 'supported' &&
                              (stored ? (
                                <button type="button" onClick={() => clearFinding(item.key)}>
                                  清除复核记录
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => updateFinding(item.key, { status: 'open' })}
                                >
                                  标记复核
                                </button>
                              ))}
                          </div>
                          <details className="geo-question-edit">
                            <summary>调整问题</summary>
                            <label>
                              问题内容
                              <input
                                value={question.text}
                                maxLength={maxQuestionLength}
                                onChange={(event) =>
                                  updateQuestion(question.id, {
                                    text: event.currentTarget.value,
                                  })
                                }
                              />
                            </label>
                            <label>
                              关键词
                              <input
                                value={question.keywords}
                                maxLength={maxKeywords}
                                onChange={(event) =>
                                  updateQuestion(question.id, {
                                    keywords: event.currentTarget.value,
                                  })
                                }
                                placeholder="部署, 工作日"
                              />
                            </label>
                            <button
                              type="button"
                              className="geo-danger"
                              onClick={() => removeQuestion(question.id)}
                            >
                              <Trash2 size={14} aria-hidden="true" /> 删除问题
                            </button>
                          </details>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            ) : (
              <div className="geo-empty">
                <p>还没有问题。列出买家会问的问题，例如「能否按季度付费」。</p>
                {draft.sources.length === 0 &&
                  draft.actions.length === 0 &&
                  Object.keys(draft.findings).length === 0 && (
                    <button type="button" onClick={loadSample}>
                      载入示例审计
                    </button>
                  )}
              </div>
            )}
          </section>

          <aside className="geo-panel geo-review" aria-labelledby="geo-review-heading">
            <div className="geo-panel-head">
              <h2 id="geo-review-heading">
                <ClipboardList size={18} aria-hidden="true" /> 待复核
              </h2>
              <span className="geo-panel-count">{openReviews.length} 项待处理</span>
            </div>
            {openReviews.length ? (
              <div className="geo-review-list">
                {openReviews.map((item) => (
                  <ReviewCard
                    key={item.key}
                    item={item}
                    onChange={updateFinding}
                    onOpenSource={openSource}
                    onAddAction={addAction}
                  />
                ))}
              </div>
            ) : (
              <p className="geo-empty-line">
                没有待复核事项。缺失答案、含糊表述和口径冲突会出现在这里。
              </p>
            )}
            {closedReviews.length > 0 && (
              <details className="geo-closed">
                <summary>已处理或忽略 {closedReviews.length} 项</summary>
                <div className="geo-review-list">
                  {closedReviews.map((item) => (
                    <ReviewCard
                      key={item.key}
                      item={item}
                      onChange={updateFinding}
                      onOpenSource={openSource}
                      onAddAction={addAction}
                    />
                  ))}
                </div>
              </details>
            )}

            <section className="geo-actions" aria-labelledby="geo-actions-heading">
              <div className="geo-panel-head">
                <h2 id="geo-actions-heading">
                  <Check size={18} aria-hidden="true" /> 行动清单
                </h2>
                <span className="geo-panel-count">
                  {doneActions}/{draft.actions.length} 已完成
                </span>
              </div>
              {openReviews.length > 0 && (
                <button
                  type="button"
                  className="geo-secondary geo-add-all"
                  onClick={addOpenReviews}
                >
                  加入全部待复核
                </button>
              )}
              {draft.actions.length > 0 && (
                <progress
                  className="geo-progress"
                  aria-label="行动清单完成进度"
                  max={Math.max(draft.actions.length, 1)}
                  value={doneActions}
                />
              )}
              <form className="geo-action-form" onSubmit={submitAction}>
                <label>
                  添加行动
                  <input
                    value={actionText}
                    maxLength={maxActionLength}
                    onChange={(event) => setActionText(event.currentTarget.value)}
                    placeholder="例如：补充季度付费说明"
                  />
                </label>
                <button type="submit" className="geo-secondary">
                  <Plus size={15} aria-hidden="true" /> 添加
                </button>
              </form>
              {actionError && (
                <p role="alert" className="geo-inline-error">
                  {actionError}
                </p>
              )}
              {actionNotice && (
                <p role="status" className="geo-inline-note">
                  {actionNotice}
                </p>
              )}
              {draft.actions.length ? (
                <ul className="geo-action-list">
                  {draft.actions.map((action, index) => (
                    <li key={action.id} data-done={action.done ? 'true' : undefined}>
                      <input
                        type="checkbox"
                        checked={action.done}
                        aria-label={`完成行动 ${index + 1}`}
                        onChange={(event) =>
                          updateAction(action.id, { done: event.currentTarget.checked })
                        }
                      />
                      <input
                        className="geo-action-input"
                        aria-label={`行动内容 ${index + 1}`}
                        aria-invalid={!action.text.trim() || undefined}
                        value={action.text}
                        maxLength={maxActionLength}
                        onChange={(event) =>
                          updateAction(action.id, { text: event.currentTarget.value })
                        }
                      />
                      <button
                        type="button"
                        className="geo-icon-button"
                        aria-label={`删除行动 ${index + 1}`}
                        onClick={() => removeAction(action.id)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="geo-empty-line">还没有行动项。可从待复核事项加入，或手动填写。</p>
              )}
              {draft.actions.length >= maxActions && (
                <p className="geo-hint">已达到 {maxActions} 项上限。</p>
              )}
            </section>
          </aside>
        </div>
      </div>
    </>
  );
}

function questionSuggestion(item: GeoQuestionAudit) {
  return item.status === 'missing'
    ? `补充「${item.text}」的可引用答案，并标注来源。`
    : `明确「${item.text}」的确定说法，删除条件性或待定措辞。`;
}

function ReviewCard({
  item,
  onChange,
  onOpenSource,
  onAddAction,
}: {
  item: GeoReviewItem;
  onChange: (key: string, patch: Partial<FindingRecord>) => void;
  onOpenSource: (id: string, line?: number) => void;
  onAddAction: (text: string) => void;
}) {
  return (
    <article className="geo-review-item">
      <header>
        <span className="geo-review-kind">{item.kind === 'question' ? '问题' : '口径'}</span>
        <h3>{item.title}</h3>
      </header>
      <p className="geo-review-summary">{item.summary}</p>
      {item.refs.length > 0 && (
        <ul className="geo-review-refs">
          {item.refs.map((ref, index) => (
            <li key={`${ref.anchor}:${index}`}>
              <button type="button" onClick={() => onOpenSource(ref.sourceId, ref.line)}>
                {ref.sourceTitle} · 第 {ref.line} 行
              </button>
              <span>{ref.text}</span>
            </li>
          ))}
        </ul>
      )}
      <label className="geo-review-status">
        处理状态
        <select
          aria-label={`处理状态：${item.title}`}
          value={item.status}
          onChange={(event) =>
            onChange(item.key, { status: event.currentTarget.value as FindingStatus })
          }
        >
          {(Object.keys(findingStatusLabels) as FindingStatus[]).map((status) => (
            <option key={status} value={status}>
              {findingStatusLabels[status]}
            </option>
          ))}
        </select>
      </label>
      <label>
        复核备注
        <textarea
          aria-label={`复核备注：${item.title}`}
          value={item.note}
          maxLength={maxNote}
          rows={2}
          onChange={(event) => onChange(item.key, { note: event.currentTarget.value })}
          placeholder="例如：已通知产品团队更新官网"
        />
      </label>
      <button type="button" onClick={() => onAddAction(item.suggestedAction)}>
        加入行动清单
      </button>
    </article>
  );
}
