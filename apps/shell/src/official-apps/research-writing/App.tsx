import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Download,
  History,
  LibraryBig,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import { researchWritingAppId } from './manifest';
import {
  MAX_ABSTRACT,
  MAX_AUTHOR,
  MAX_CITE_KEY,
  MAX_HEADING,
  MAX_KEYWORDS,
  MAX_PLAN,
  MAX_REVISION_LABEL,
  MAX_REVISIONS,
  MAX_SECTION_BODY,
  MAX_SECTIONS,
  MAX_SOURCE_AUTHORS,
  MAX_SOURCE_NOTE,
  MAX_SOURCE_TITLE,
  MAX_SOURCE_URL,
  MAX_SOURCE_VENUE,
  MAX_SOURCES,
  MAX_TITLE,
  MAX_YEAR_TEXT,
  addRevision,
  bodyCharacterCount,
  citedKeys,
  decodePaper,
  draftFromPaper,
  formatRevisionTime,
  newSection,
  newSource,
  normalizeSource,
  removeRevision,
  restoreRevision,
  reviewPaper,
  stripCitation,
  validateNewSource,
  type Paper,
  type PaperSection,
  type PaperSource,
} from './paper';
import { paperDocument, paperFileName } from './paperDocument';
import './research-writing.css';

type PaperState = ReturnType<typeof useOfficialAppState<Paper>>;
type PaperTextField = 'title' | 'author' | 'abstract' | 'keywords';
type SectionTextField = Pick<PaperSection, 'heading' | 'plan' | 'content'>;
type SourceTextField = Exclude<keyof PaperSource, 'id'>;

export default function App() {
  const state = useOfficialAppState(researchWritingAppId, decodePaper);
  return (
    <div className="rw-app">
      {state.data && state.scopeKey !== null ? (
        <PaperWorkspace key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <div className="rw-start">
          <BookOpen size={31} aria-hidden="true" />
          <h1>一站式论文写作平台</h1>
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
                ? '当前账号无法访问论文数据。'
                : '正在加载已保存的论文。'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function PaperWorkspace({ initial, state }: { initial: Paper; state: PaperState }) {
  const [draft, setDraft] = useState<Paper>(() => draftFromPaper(initial));
  const [selectedSectionId, setSelectedSectionId] = useState(() => initial.sections[0]?.id ?? '');
  const [exportAttempted, setExportAttempted] = useState(false);
  const [exportNote, setExportNote] = useState('');
  const [saveProblem, setSaveProblem] = useState('');
  const [reloaded, setReloaded] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [snapshotLabel, setSnapshotLabel] = useState('');
  const [historyNote, setHistoryNote] = useState('');
  // Restoring a snapshot is an explicit edit action: even when the restored fields
  // coincidentally match the saved record, the user asked for that version to be
  // persisted as a new revision. Force the save path until the write is confirmed.
  const [restorePending, setRestorePending] = useState(false);
  const [addingSource, setAddingSource] = useState(false);
  const [sourceDraft, setSourceDraft] = useState<PaperSource>(() => newSource());
  const [sourceErrors, setSourceErrors] = useState<string[]>([]);
  const [sourceNotice, setSourceNotice] = useState('');
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const historyId = useId();

  const review = reviewPaper(draft);
  const activeSection =
    draft.sections.find((section) => section.id === selectedSectionId) ?? draft.sections[0] ?? null;
  const activeIndex = activeSection
    ? draft.sections.findIndex((section) => section.id === activeSection.id)
    : -1;
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const currentSaved =
    !restorePending &&
    state.data !== null &&
    JSON.stringify(review.paper) === JSON.stringify(state.data);
  const sourceKeys = new Set(draft.sources.map((source) => source.citeKey).filter(Boolean));
  const citedSourceCount = review.citedKeys.filter((key) => sourceKeys.has(key)).length;
  const snapshotLimitReached = draft.revisions.length >= MAX_REVISIONS;
  const canSnapshot =
    Boolean(draft.title.trim()) ||
    draft.sections.some((section) => section.heading.trim() || section.content.trim());
  const untouched =
    !review.paper.title &&
    !review.paper.sections.length &&
    !review.paper.sources.length &&
    !review.paper.revisions.length;

  const statusText = state.error
    ? state.error.phase === 'save'
      ? '最近一次保存失败'
      : '数据加载失败'
    : state.status === 'saving'
      ? '正在保存…'
      : state.status === 'loading'
        ? '正在加载…'
        : currentSaved
          ? untouched
            ? '尚未写入内容'
            : '所有更改已保存'
          : '有未保存的编辑';

  function editPaperField(field: PaperTextField, value: string) {
    setDraft((previous) => ({ ...previous, [field]: value }));
  }

  function editSection(id: string, patch: Partial<SectionTextField>) {
    setDraft((previous) => ({
      ...previous,
      sections: previous.sections.map((section) =>
        section.id === id ? { ...section, ...patch } : section,
      ),
    }));
  }

  function addSection() {
    if (draft.sections.length >= MAX_SECTIONS) return;
    const section = newSection();
    setDraft({ ...draft, sections: [...draft.sections, section] });
    setSelectedSectionId(section.id);
  }

  function removeSection(id: string) {
    const sections = draft.sections.filter((section) => section.id !== id);
    setDraft({ ...draft, sections });
    setSelectedSectionId((current) => (current === id ? (sections[0]?.id ?? '') : current));
  }

  function moveSection(id: string, direction: -1 | 1) {
    const index = draft.sections.findIndex((section) => section.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= draft.sections.length) return;
    const sections = [...draft.sections];
    const [moved] = sections.splice(index, 1);
    if (!moved) return;
    sections.splice(target, 0, moved);
    setDraft({ ...draft, sections });
  }

  function editSourceField(field: SourceTextField, value: string) {
    setSourceDraft((previous) => ({ ...previous, [field]: value }));
  }

  function openSourceForm(citeKey = '') {
    setSourceDraft({ ...newSource(), citeKey });
    setSourceErrors([]);
    setSourceNotice('');
    setAddingSource(true);
  }

  function addSource(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = normalizeSource(sourceDraft);
    const problems = validateNewSource(candidate, draft.sources.map(normalizeSource));
    setSourceErrors(problems);
    if (problems.length) return;
    setDraft({ ...draft, sources: [...draft.sources, candidate] });
    setSourceDraft(newSource());
    setSourceErrors([]);
    setAddingSource(false);
    setSourceNotice(`已添加文献「${candidate.citeKey}」。`);
  }

  function deleteSource(id: string) {
    const source = draft.sources.find((entry) => entry.id === id);
    const refs = source?.citeKey ? (review.usage.get(source.citeKey)?.refs ?? 0) : 0;
    setDraft({ ...draft, sources: draft.sources.filter((entry) => entry.id !== id) });
    setSourceNotice(
      source?.citeKey
        ? refs
          ? `已移除文献「${source.citeKey}」。正文中的 ${refs} 处引用现在需要修复。`
          : `已移除文献「${source.citeKey}」。`
        : '已移除文献。',
    );
  }

  function insertCitation(key: string) {
    if (!activeSection) {
      setSourceNotice('请先添加并选择一个章节，再插入引用。');
      return;
    }
    const marker = `[@${key}]`;
    const textarea = bodyRef.current;
    let start = activeSection.content.length;
    let end = start;
    if (textarea && document.activeElement === textarea) {
      start = textarea.selectionStart ?? start;
      end = textarea.selectionEnd ?? start;
    }
    const content =
      activeSection.content.slice(0, start) + marker + activeSection.content.slice(end);
    editSection(activeSection.id, { content });
    setSourceNotice(`已插入引用 [@${key}]。`);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        const editor = bodyRef.current;
        if (!editor) return;
        editor.focus();
        const position = start + marker.length;
        editor.setSelectionRange(position, position);
      });
    }
  }

  function removeCitationFrom(sectionId: string, key: string) {
    setDraft((previous) => ({
      ...previous,
      sections: previous.sections.map((section) =>
        section.id === sectionId
          ? { ...section, content: stripCitation(section.content, key) }
          : section,
      ),
    }));
    setSourceNotice(`已移除引用 [@${key}]。`);
  }

  function createSnapshot() {
    if (!canSnapshot || snapshotLimitReached) return;
    const next = addRevision(draft, snapshotLabel);
    if (!next) return;
    setDraft(next);
    setSnapshotLabel('');
    setHistoryNote('快照已加入草稿，保存后写入版本记录。');
  }

  function restoreSnapshot(id: string) {
    const revision = draft.revisions.find((entry) => entry.id === id);
    const next = restoreRevision(draft, id);
    if (!revision || !next) return;
    setDraft(next);
    setRestorePending(true);
    setSelectedSectionId(revision.sections[0]?.id ?? '');
    setHistoryNote(`已恢复版本「${revision.label}」，文献库保持不变；保存后生效。`);
  }

  function deleteSnapshot(id: string) {
    setDraft(removeRevision(draft, id));
    setHistoryNote('已删除快照。');
  }

  async function savePaper() {
    setSaveProblem('');
    const reviewed = reviewPaper(draft);
    let payload: Paper;
    try {
      payload = decodePaper(reviewed.paper as unknown as Record<string, unknown>);
    } catch (error) {
      setSaveProblem(error instanceof Error ? error.message : '论文数据无法保存，请检查内容。');
      return;
    }
    const saved = await state.save(payload);
    if (saved) setRestorePending(false);
  }

  function exportPaper() {
    setExportAttempted(true);
    setExportNote('');
    const reviewed = reviewPaper(draft);
    if (!reviewed.canExport) return;
    saveBlobDownload(
      new Blob([paperDocument(reviewed.paper)], { type: 'text/html;charset=utf-8' }),
      paperFileName(reviewed.paper.title),
    );
    setExportNote(`已导出论文 HTML，共 ${reviewed.citedKeys.length} 条参考文献。`);
  }

  async function reloadVersion() {
    setReloaded((await state.reload()) !== null);
  }

  function adoptSaved() {
    if (!state.data) return;
    const next = draftFromPaper(state.data);
    setDraft(next);
    setSelectedSectionId(next.sections[0]?.id ?? '');
    setExportAttempted(false);
    setSaveProblem('');
    setRestorePending(false);
    setReloaded(false);
    setHistoryNote('');
  }

  return (
    <>
      <header className="rw-toolbar">
        <div className="rw-brand">
          <BookOpen size={25} aria-hidden="true" />
          <div>
            <h1>一站式论文写作平台</h1>
            <p role="status">{statusText}</p>
          </div>
        </div>
        <div className="rw-toolbar-actions">
          <button
            type="button"
            aria-expanded={historyOpen}
            aria-controls={historyId}
            onClick={() => setHistoryOpen((open) => !open)}
          >
            <History size={15} aria-hidden="true" /> 版本记录
            {draft.revisions.length ? ` (${draft.revisions.length})` : ''}
          </button>
          <button type="button" onClick={exportPaper}>
            <Download size={15} aria-hidden="true" /> 导出论文 HTML
          </button>
          <button
            type="button"
            className="rw-save"
            disabled={busy || needsReload || currentSaved}
            onClick={() => void savePaper()}
          >
            <Save size={15} aria-hidden="true" /> 保存论文
          </button>
        </div>
      </header>

      {(state.error ||
        saveProblem ||
        (exportAttempted && !review.canExport) ||
        reloaded ||
        exportNote) && (
        <div className="rw-notices">
          {state.error && (
            <div role="alert" className="rw-alert">
              <p>{state.error.message}</p>
              <div className="rw-alert-actions">
                {needsReload && (
                  <button type="button" onClick={() => void reloadVersion()}>
                    <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
                  </button>
                )}
                {state.error.phase === 'save' && (
                  <button type="button" onClick={() => void savePaper()}>
                    重试保存
                  </button>
                )}
              </div>
            </div>
          )}
          {saveProblem && (
            <div role="alert" className="rw-alert">
              <p>{saveProblem}</p>
            </div>
          )}
          {exportAttempted && !review.canExport && (
            <ul role="alert" className="rw-alert rw-checklist" aria-label="导出前需要处理">
              {review.errors.map((message, index) => (
                <li key={index}>{message}</li>
              ))}
            </ul>
          )}
          {reloaded && (
            <div className="rw-notice-box">
              <p role="status">已加载最新版本，当前编辑已保留。</p>
              <button type="button" onClick={adoptSaved}>
                采用已保存的论文
              </button>
            </div>
          )}
          {exportNote && (
            <p role="status" className="rw-note">
              {exportNote}
            </p>
          )}
        </div>
      )}

      {historyOpen && (
        <section className="rw-history" id={historyId} aria-label="版本记录">
          <div className="rw-panel-head">
            <div>
              <h2>版本记录</h2>
              <p className="rw-hint">
                快照只保存题目、作者、摘要、关键词和章节正文，不包含文献库；恢复后仍需保存。
              </p>
            </div>
            <button type="button" onClick={() => setHistoryOpen(false)}>
              收起
            </button>
          </div>
          <div className="rw-snapshot-bar">
            <label>
              <span>快照说明</span>
              <input
                aria-label="快照说明"
                maxLength={MAX_REVISION_LABEL}
                value={snapshotLabel}
                placeholder="例如 完成初稿"
                onChange={(event) => setSnapshotLabel(event.currentTarget.value)}
              />
            </label>
            <button
              type="button"
              onClick={createSnapshot}
              disabled={!canSnapshot || snapshotLimitReached}
            >
              <History size={15} aria-hidden="true" /> 创建版本快照
            </button>
          </div>
          {!canSnapshot && <p className="rw-hint">写入题目或正文后即可创建快照。</p>}
          {snapshotLimitReached && (
            <p className="rw-warning">最多保留 {MAX_REVISIONS} 个快照，删除旧快照后可继续创建。</p>
          )}
          {historyNote && (
            <p role="status" className="rw-history-note">
              {historyNote}
            </p>
          )}
          {draft.revisions.length ? (
            <ol className="rw-revision-list">
              {draft.revisions.map((revision) => (
                <li key={revision.id}>
                  <div className="rw-revision-copy">
                    <strong>{revision.label}</strong>
                    <span>
                      {formatRevisionTime(revision.savedAt)} ·{' '}
                      {bodyCharacterCount(revision.sections)} 字
                    </span>
                  </div>
                  <div className="rw-revision-actions">
                    <button
                      type="button"
                      aria-label={`恢复版本 ${revision.label}`}
                      onClick={() => restoreSnapshot(revision.id)}
                    >
                      恢复
                    </button>
                    <button
                      type="button"
                      aria-label={`删除快照 ${revision.label}`}
                      onClick={() => deleteSnapshot(revision.id)}
                    >
                      删除
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="rw-empty-line">还没有版本快照。</p>
          )}
        </section>
      )}

      <div className="rw-layout">
        <nav className="rw-outline" aria-label="章节大纲">
          <div className="rw-panel-head">
            <div>
              <h2>提纲</h2>
              <p className="rw-hint">
                {draft.sections.length} / {MAX_SECTIONS} 章
              </p>
            </div>
          </div>
          {draft.sections.length ? (
            <div className="rw-outline-list">
              {draft.sections.map((section, index) => {
                const brokenCount = review.brokenCitations.filter(
                  (issue) => issue.sectionId === section.id,
                ).length;
                return (
                  <button
                    key={section.id}
                    type="button"
                    className="rw-outline-item"
                    aria-current={section.id === activeSection?.id ? 'true' : undefined}
                    onClick={() => setSelectedSectionId(section.id)}
                  >
                    <span className="rw-outline-index">{String(index + 1).padStart(2, '0')}</span>
                    <span className="rw-outline-label">{section.heading || '未命名章节'}</span>
                    <span className="rw-outline-sub rw-outline-plan">
                      {section.plan || '尚未填写写作要点'}
                    </span>
                    <span className="rw-outline-sub rw-outline-stat">
                      {bodyCharacterCount([section])} 字
                      {brokenCount ? ` · ${brokenCount} 处引用待修复` : ''}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="rw-empty rw-outline-empty">
              <h3>提纲还是空的</h3>
              <p>先添加一个章节，再把论文拆成可逐章起草的标题。</p>
              <button type="button" onClick={addSection}>
                <Plus size={15} aria-hidden="true" /> 添加章节
              </button>
            </div>
          )}
          {draft.sections.length > 0 && (
            <button
              type="button"
              className="rw-add-section"
              onClick={addSection}
              disabled={draft.sections.length >= MAX_SECTIONS}
            >
              <Plus size={15} aria-hidden="true" /> 添加章节
            </button>
          )}
          {draft.sections.length >= MAX_SECTIONS && (
            <p className="rw-hint">每篇论文最多 {MAX_SECTIONS} 章。</p>
          )}
          <div className="rw-outline-foot">
            <span>正文 {review.characterCount} 字</span>
            <span>
              {draft.sources.length} 篇文献 · {citedSourceCount} 篇已引用
            </span>
          </div>
        </nav>

        <section className="rw-editor" aria-label="论文编辑区">
          <section className="rw-meta">
            <div className="rw-panel-head">
              <div>
                <h2>论文信息</h2>
                <p className="rw-hint">题目、摘要与关键词会进入导出稿。</p>
              </div>
              <span className="rw-count">{review.characterCount} 字正文</span>
            </div>
            <div className="rw-fields-grid">
              <label className="rw-wide">
                <span>论文题目</span>
                <input
                  aria-label="论文题目"
                  className="rw-title-input"
                  maxLength={MAX_TITLE}
                  value={draft.title}
                  placeholder="为这篇论文定一个明确的题目"
                  onChange={(event) => editPaperField('title', event.currentTarget.value)}
                />
              </label>
              <label>
                <span>作者</span>
                <input
                  aria-label="作者"
                  maxLength={MAX_AUTHOR}
                  value={draft.author}
                  onChange={(event) => editPaperField('author', event.currentTarget.value)}
                />
              </label>
              <label>
                <span>关键词</span>
                <input
                  aria-label="关键词"
                  maxLength={MAX_KEYWORDS}
                  value={draft.keywords}
                  placeholder="用逗号或分号分隔"
                  onChange={(event) => editPaperField('keywords', event.currentTarget.value)}
                />
              </label>
              <label className="rw-wide">
                <span>摘要</span>
                <textarea
                  aria-label="摘要"
                  rows={4}
                  maxLength={MAX_ABSTRACT}
                  value={draft.abstract}
                  placeholder="用自己的语言概括研究问题、方法和主要发现"
                  onChange={(event) => editPaperField('abstract', event.currentTarget.value)}
                />
              </label>
            </div>
          </section>

          {activeSection ? (
            <section className="rw-section-editor" aria-label={`章节编辑 ${activeIndex + 1}`}>
              <div className="rw-panel-head">
                <div>
                  <h2>{activeSection.heading || '未命名章节'}</h2>
                  <p className="rw-hint">
                    第 {activeIndex + 1} 章 / 共 {draft.sections.length} 章
                  </p>
                </div>
                <div className="rw-section-tools">
                  <button
                    type="button"
                    aria-label="上移章节"
                    title="上移章节"
                    disabled={activeIndex === 0}
                    onClick={() => moveSection(activeSection.id, -1)}
                  >
                    <ArrowUp size={15} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label="下移章节"
                    title="下移章节"
                    disabled={activeIndex === draft.sections.length - 1}
                    onClick={() => moveSection(activeSection.id, 1)}
                  >
                    <ArrowDown size={15} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label="删除章节"
                    title="删除章节"
                    onClick={() => removeSection(activeSection.id)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </div>
              </div>
              <label>
                <span>章节标题</span>
                <input
                  aria-label="章节标题"
                  maxLength={MAX_HEADING}
                  value={activeSection.heading}
                  placeholder="例如 引言"
                  onChange={(event) =>
                    editSection(activeSection.id, { heading: event.currentTarget.value })
                  }
                />
              </label>
              <label>
                <span>写作要点（不会导出）</span>
                <textarea
                  aria-label="写作要点"
                  rows={2}
                  maxLength={MAX_PLAN}
                  value={activeSection.plan}
                  placeholder="这一章要回答什么问题、使用哪些材料"
                  onChange={(event) =>
                    editSection(activeSection.id, { plan: event.currentTarget.value })
                  }
                />
              </label>
              <label>
                <span>章节正文</span>
                <textarea
                  ref={bodyRef}
                  aria-label="章节正文"
                  className="rw-section-body"
                  rows={14}
                  maxLength={MAX_SECTION_BODY}
                  value={activeSection.content}
                  placeholder="在此写作。引用文献时，可从右侧文献卡片插入 [@文献标记]。"
                  onChange={(event) =>
                    editSection(activeSection.id, { content: event.currentTarget.value })
                  }
                />
              </label>
              <div className="rw-body-stats">
                <span>{bodyCharacterCount([activeSection])} 字</span>
                <span>{citedKeys(activeSection.content).length} 处引用标记</span>
                {review.brokenCitations.some((issue) => issue.sectionId === activeSection.id) && (
                  <span className="rw-danger-text">
                    {
                      review.brokenCitations.filter((issue) => issue.sectionId === activeSection.id)
                        .length
                    }{' '}
                    处引用待修复
                  </span>
                )}
              </div>
            </section>
          ) : (
            <section className="rw-empty rw-editor-empty">
              <BookOpen size={27} aria-hidden="true" />
              <h2>从一个章节开始</h2>
              <p>
                先在左侧提纲添加章节，再逐章起草。正文中的 [@标记] 会对应右侧文献库中的引用标记。
              </p>
            </section>
          )}
        </section>

        <aside className="rw-evidence" aria-label="证据与文献">
          <div className="rw-panel-head">
            <div>
              <h2>证据与文献</h2>
              <p className="rw-hint">
                {draft.sources.length} / {MAX_SOURCES} 篇 · {citedSourceCount} 篇已引用
              </p>
            </div>
            <LibraryBig size={19} aria-hidden="true" />
          </div>

          {review.brokenCitations.length > 0 && (
            <section className="rw-broken" aria-label="待修复引用">
              <h3>待修复引用 · {review.brokenCitations.length}</h3>
              <p>导出前需要补录对应文献，或从正文移除标记。</p>
              <ul>
                {review.brokenCitations.map((issue) => (
                  <li key={`${issue.sectionId}:${issue.key}`}>
                    <span>
                      {issue.sectionHeading || '未命名章节'}：<code>[@{issue.key}]</code>
                    </span>
                    <div className="rw-broken-actions">
                      <button type="button" onClick={() => openSourceForm(issue.key)}>
                        补录文献 {issue.key}
                      </button>
                      <button
                        type="button"
                        aria-label={`移除引用 ${issue.key}（${issue.sectionHeading || '未命名章节'}）`}
                        onClick={() => removeCitationFrom(issue.sectionId, issue.key)}
                      >
                        移除引用
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {sourceNotice && (
            <p role="status" className="rw-source-notice">
              {sourceNotice}
            </p>
          )}

          {addingSource ? (
            <form className="rw-source-form" onSubmit={addSource}>
              <div className="rw-source-form-head">
                <h3>录入文献</h3>
                <button
                  type="button"
                  className="rw-icon-button"
                  aria-label="关闭文献表单"
                  title="关闭文献表单"
                  onClick={() => {
                    setAddingSource(false);
                    setSourceErrors([]);
                  }}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </div>
              <p className="rw-hint">只录入实际查阅的来源。引用标记需与正文中的 [@标记] 一致。</p>
              <div className="rw-source-fields">
                <label>
                  <span>引用标记</span>
                  <input
                    aria-label="引用标记"
                    maxLength={MAX_CITE_KEY}
                    value={sourceDraft.citeKey}
                    placeholder="例如 zhang2024"
                    onChange={(event) => editSourceField('citeKey', event.currentTarget.value)}
                  />
                </label>
                <label>
                  <span>年份</span>
                  <input
                    aria-label="年份"
                    inputMode="numeric"
                    maxLength={MAX_YEAR_TEXT}
                    value={sourceDraft.year}
                    placeholder="2024"
                    onChange={(event) => editSourceField('year', event.currentTarget.value)}
                  />
                </label>
                <label className="rw-wide">
                  <span>文献作者</span>
                  <input
                    aria-label="文献作者"
                    maxLength={MAX_SOURCE_AUTHORS}
                    value={sourceDraft.authors}
                    placeholder="多位作者可用逗号分隔"
                    onChange={(event) => editSourceField('authors', event.currentTarget.value)}
                  />
                </label>
                <label className="rw-wide">
                  <span>文献标题</span>
                  <input
                    aria-label="文献标题"
                    maxLength={MAX_SOURCE_TITLE}
                    value={sourceDraft.title}
                    onChange={(event) => editSourceField('title', event.currentTarget.value)}
                  />
                </label>
                <label className="rw-wide">
                  <span>期刊或出版方（选填）</span>
                  <input
                    aria-label="期刊或出版方"
                    maxLength={MAX_SOURCE_VENUE}
                    value={sourceDraft.venue}
                    onChange={(event) => editSourceField('venue', event.currentTarget.value)}
                  />
                </label>
                <label className="rw-wide">
                  <span>链接（选填）</span>
                  <input
                    aria-label="链接"
                    maxLength={MAX_SOURCE_URL}
                    value={sourceDraft.url}
                    placeholder="https://…"
                    onChange={(event) => editSourceField('url', event.currentTarget.value)}
                  />
                </label>
                <label className="rw-wide">
                  <span>证据摘录（选填）</span>
                  <textarea
                    aria-label="证据摘录"
                    rows={2}
                    maxLength={MAX_SOURCE_NOTE}
                    value={sourceDraft.note}
                    placeholder="记录你从该来源中实际使用的观点或数据"
                    onChange={(event) => editSourceField('note', event.currentTarget.value)}
                  />
                </label>
              </div>
              {sourceErrors.length > 0 && (
                <ul role="alert" className="rw-source-errors">
                  {sourceErrors.map((message, index) => (
                    <li key={index}>{message}</li>
                  ))}
                </ul>
              )}
              <button
                type="submit"
                className="rw-source-submit"
                disabled={draft.sources.length >= MAX_SOURCES}
              >
                <Plus size={15} aria-hidden="true" /> 确认添加文献
              </button>
            </form>
          ) : (
            <>
              <button
                type="button"
                className="rw-add-source"
                aria-expanded={false}
                disabled={draft.sources.length >= MAX_SOURCES}
                onClick={() => openSourceForm()}
              >
                <Plus size={15} aria-hidden="true" /> 录入文献
              </button>
              {draft.sources.length >= MAX_SOURCES && (
                <p className="rw-hint">文献库已满（{MAX_SOURCES} 篇）。</p>
              )}
            </>
          )}

          {draft.sources.length > 0 ? (
            <ul className="rw-source-list">
              {draft.sources.map((source, index) => {
                const usage = review.usage.get(source.citeKey) ?? { refs: 0, sections: 0 };
                return (
                  <li className="rw-source" key={source.id}>
                    <div className="rw-source-head">
                      <div className="rw-source-meta">
                        <strong>{source.authors || '未填写作者'}</strong>
                        <span className="rw-source-year">{source.year || '年份待补'}</span>
                      </div>
                      <button
                        type="button"
                        className="rw-icon-button"
                        aria-label={`删除文献 ${source.citeKey || index + 1}`}
                        title="删除文献"
                        onClick={() => deleteSource(source.id)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </div>
                    <p className="rw-source-title">{source.title || '未填写文献标题'}</p>
                    {source.venue && <p className="rw-source-venue">{source.venue}</p>}
                    {source.note && <p className="rw-source-note">{source.note}</p>}
                    <div className="rw-source-cite-row">
                      <code>{source.citeKey ? `[@${source.citeKey}]` : '未设置引用标记'}</code>
                      <span className={usage.refs ? undefined : 'rw-warning-text'}>
                        {usage.refs ? `正文 ${usage.refs} 处` : '未引用'}
                      </span>
                    </div>
                    {source.url && (
                      <p className="rw-source-url" title={source.url}>
                        {source.url}
                      </p>
                    )}
                    <button
                      type="button"
                      className="rw-insert-cite"
                      aria-label={`插入引用 ${source.citeKey || index + 1}`}
                      disabled={!source.citeKey || !activeSection}
                      title={activeSection ? undefined : '先添加并选择一个章节'}
                      onClick={() => insertCitation(source.citeKey)}
                    >
                      <Plus size={13} aria-hidden="true" /> 插入引用
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            !addingSource && (
              <div className="rw-empty rw-evidence-empty">
                <LibraryBig size={24} aria-hidden="true" />
                <h3>还没有文献</h3>
                <p>只录入你实际查阅过的来源；平台不会自动生成文献或分析。</p>
              </div>
            )
          )}

          {review.unusedSources.length > 0 && (
            <p className="rw-hint">
              未引用文献不会进入参考文献：
              {review.unusedSources.map((source) => source.citeKey).join('、')}。
            </p>
          )}
        </aside>
      </div>
    </>
  );
}
