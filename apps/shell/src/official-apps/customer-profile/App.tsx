import {
  AlertTriangle,
  Download,
  MessageSquare,
  Plus,
  Quote,
  RotateCcw,
  Save,
  Trash2,
  Upload,
  UserSearch,
} from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { newId } from '../../shell/id';
import { bodyLimit, sourceLimit, sourceLines } from '../text-evidence/source';
import { useOfficialAppState } from '../useOfficialAppState';
import { MAX_FILE_BYTES, parseConversationFile, type ImportedConversation } from './files';
import { customerProfileAppId } from './manifest';
import {
  decodeProfile,
  evidenceAt,
  MAX_ANNOTATIONS,
  MAX_CONFLICT_NOTE,
  MAX_CUSTOMER,
  MAX_FOLLOW_UP,
  MAX_NOTE,
  MAX_RISK,
  MAX_SUMMARY,
  MAX_TITLE,
  reviewProfile,
  segmentLabels,
  segmentOrder,
  type Annotation,
  type Conversation,
  type Profile,
  type Segment,
} from './profile';
import { profileDocument, profileFileName } from './profileDocument';
import './customer-profile.css';

type ProfileState = ReturnType<typeof useOfficialAppState<Profile>>;

const segmentHints: Record<Segment, string> = {
  need: '客户明确表达的目标或问题',
  signal: '预算、时间、决策人等推进迹象',
  unknown: '尚未确认、需追问或核实',
};

export default function App() {
  const state = useOfficialAppState(customerProfileAppId, decodeProfile);
  return (
    <div className="customer-profile">
      {state.data && state.scopeKey !== null ? (
        <Workbench key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <StatePlaceholder state={state} />
      )}
    </div>
  );
}

function StatePlaceholder({ state }: { state: ProfileState }) {
  return (
    <div className="cp-start">
      <UserSearch size={27} aria-hidden="true" />
      <h1>客户画像分析器</h1>
      {state.error ? (
        <>
          <p role="alert">{state.error.message}</p>
          <button type="button" onClick={() => void state.reload()}>
            <RotateCcw size={15} aria-hidden="true" /> 重新加载
          </button>
        </>
      ) : (
        <p role="status">
          {state.status === 'unavailable' ? '当前账号无法访问客户画像。' : '正在加载已保存的画像。'}
        </p>
      )}
    </div>
  );
}

function Workbench({ initial, state }: { initial: Profile; state: ProfileState }) {
  const [draft, setDraft] = useState<Profile>(initial);
  const [selectedId, setSelectedId] = useState<string | null>(initial.conversations[0]?.id ?? null);
  const [selectedLine, setSelectedLine] = useState<number | null>(null);
  const [segment, setSegment] = useState<Segment>('need');
  const [note, setNote] = useState('');
  const [conflict, setConflict] = useState(false);
  const [conflictNote, setConflictNote] = useState('');
  const [annotationError, setAnnotationError] = useState('');
  const [conversationTitle, setConversationTitle] = useState('');
  const [conversationBody, setConversationBody] = useState('');
  const [conversationError, setConversationError] = useState('');
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const [importStatus, setImportStatus] = useState('');
  const [filter, setFilter] = useState<'all' | Segment>('all');
  const [attempted, setAttempted] = useState(false);
  const [reloaded, setReloaded] = useState(false);
  const [saveGuardError, setSaveGuardError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const validationId = useId();

  const { profile, errors, valid } = reviewProfile(draft);
  const source = draft.conversations.find((item) => item.id === selectedId) ?? null;
  const bodyLines = source ? source.body.split(/\r\n|\r|\n/) : [];
  const selectedText =
    source && selectedLine !== null
      ? (sourceLines(source).find((item) => item.line === selectedLine)?.text ?? null)
      : null;

  const annotationsByLine = new Map<string, Annotation[]>();
  const annotationCounts = new Map<string, number>();
  for (const item of draft.annotations) {
    const key = `${item.sourceId}:${item.line}`;
    const lineItems = annotationsByLine.get(key);
    if (lineItems) lineItems.push(item);
    else annotationsByLine.set(key, [item]);
    annotationCounts.set(item.sourceId, (annotationCounts.get(item.sourceId) ?? 0) + 1);
  }

  const evidence = draft.annotations.filter((item) => !item.conflict);
  const conflicts = draft.annotations.filter((item) => item.conflict);
  const counts: Record<Segment, number> = { need: 0, signal: 0, unknown: 0 };
  for (const item of evidence) {
    counts[item.segment] = (counts[item.segment] ?? 0) + 1;
  }
  const filtered = filter === 'all' ? evidence : evidence.filter((item) => item.segment === filter);
  const messages = Object.values(errors).filter((message): message is string => Boolean(message));
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const dirty = Boolean(state.data) && JSON.stringify(profile) !== JSON.stringify(state.data);
  const currentSaved = Boolean(state.data) && valid && !dirty;
  const showValidation = attempted && !valid;

  function resetAnnotationForm() {
    setNote('');
    setConflict(false);
    setConflictNote('');
    setAnnotationError('');
  }

  function selectConversation(id: string) {
    setSelectedId(id);
    setSelectedLine(null);
    resetAnnotationForm();
    setAnnouncement('');
  }

  function selectLine(line: number) {
    if (line === selectedLine) return;
    setSelectedLine(line);
    resetAnnotationForm();
  }

  function addConversation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft.conversations.length >= sourceLimit) {
      setConversationError(`最多保留 ${sourceLimit} 段会话。`);
      return;
    }
    const title = conversationTitle.trim();
    const body = conversationBody;
    if (!title) {
      setConversationError('请填写会话标题。');
      return;
    }
    if (title.length > MAX_TITLE) {
      setConversationError(`会话标题最多 ${MAX_TITLE} 字。`);
      return;
    }
    if (!body.trim()) {
      setConversationError('请粘贴会话正文。');
      return;
    }
    if (body.length > bodyLimit) {
      setConversationError(`会话正文最多 ${bodyLimit} 字符。`);
      return;
    }

    const conversation: Conversation = { id: newId(), title, body };
    setDraft((previous) => ({
      ...previous,
      conversations: [...previous.conversations, conversation],
    }));
    setSelectedId(conversation.id);
    setSelectedLine(null);
    resetAnnotationForm();
    setConversationTitle('');
    setConversationBody('');
    setConversationError('');
    setImportErrors([]);
    setImportStatus('');
    setAnnouncement(`已添加会话「${title}」。`);
  }

  function removeConversation(id: string) {
    const removed = draft.conversations.find((item) => item.id === id);
    setDraft((previous) => ({
      ...previous,
      conversations: previous.conversations.filter((item) => item.id !== id),
      annotations: previous.annotations.filter((item) => item.sourceId !== id),
    }));
    if (selectedId === id) {
      setSelectedId(null);
      setSelectedLine(null);
      resetAnnotationForm();
    }
    setAnnouncement(removed ? `已移除会话「${removed.title}」及其标注。` : '已移除会话。');
  }

  function addAnnotation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!source || selectedLine === null || !selectedText) {
      setAnnotationError('请先在原文中选择一行。');
      return;
    }
    const trimmed = note.trim();
    if (!trimmed) {
      setAnnotationError('请填写依据说明，说明这行原文支持什么判断。');
      return;
    }
    if (conflict && !conflictNote.trim()) {
      setAnnotationError('请说明冲突点，便于后续核对。');
      return;
    }
    if (draft.annotations.length >= MAX_ANNOTATIONS) {
      setAnnotationError(`最多保存 ${MAX_ANNOTATIONS} 条标注。`);
      return;
    }

    const annotation: Annotation = {
      id: newId(),
      sourceId: source.id,
      line: selectedLine,
      segment,
      note: trimmed,
      conflict,
      conflictNote: conflict ? conflictNote.trim() : '',
    };
    setDraft((previous) => ({
      ...previous,
      annotations: [...previous.annotations, annotation],
    }));
    setNote('');
    setConflict(false);
    setConflictNote('');
    setAnnotationError('');
    setAnnouncement(`已添加${segmentLabels[segment]}标注（第 ${selectedLine} 行）。`);
  }

  function removeAnnotation(id: string) {
    setDraft((previous) => ({
      ...previous,
      annotations: previous.annotations.filter((item) => item.id !== id),
    }));
    setAnnouncement('已移除标注。');
  }

  async function importFiles(files: FileList | null) {
    if (!files?.length) return;
    const parsed: ImportedConversation[] = [];
    const failures: string[] = [];

    for (const file of Array.from(files)) {
      if (file.size > MAX_FILE_BYTES) {
        failures.push(`${file.name}：文件超过 64 KiB，请精简后导入。`);
        continue;
      }
      let text: string;
      try {
        text = await readFileText(file);
      } catch {
        failures.push(`${file.name}：读取失败，请重试。`);
        continue;
      }
      const result = parseConversationFile(file.name, text);
      if (result.error) {
        failures.push(`${file.name}：${result.error}`);
        continue;
      }
      parsed.push(...result.conversations);
    }

    const room = Math.max(0, sourceLimit - draft.conversations.length);
    const accepted = parsed.slice(0, room);
    if (accepted.length < parsed.length) {
      failures.push(
        `最多保留 ${sourceLimit} 段会话，已跳过 ${parsed.length - accepted.length} 段。`,
      );
    }
    const added: Conversation[] = accepted.map((item) => ({ id: newId(), ...item }));
    if (added.length) {
      setDraft((previous) => ({
        ...previous,
        conversations: [...previous.conversations, ...added],
      }));
      setSelectedId(added[0]?.id ?? null);
      setSelectedLine(null);
      resetAnnotationForm();
    }
    setImportErrors(failures);
    setImportStatus(
      added.length
        ? `已导入 ${added.length} 段会话${failures.length ? `，${failures.length} 项未导入` : ''}。`
        : '没有导入新会话。',
    );
    if (fileInput.current) fileInput.current.value = '';
  }

  function saveProfile() {
    setAttempted(true);
    setSaveGuardError('');
    setAnnouncement('');
    if (!valid) return;
    let payload: Profile;
    try {
      payload = decodeProfile({ ...profile });
    } catch (error) {
      setSaveGuardError(
        error instanceof Error ? error.message : '画像数据校验失败，请检查后重试。',
      );
      return;
    }
    setReloaded(false);
    void state.save(payload);
  }

  function exportProfile() {
    setAttempted(true);
    setSaveGuardError('');
    if (!valid) return;
    try {
      const checked = decodeProfile({ ...profile });
      saveBlobDownload(
        new Blob([profileDocument(checked)], { type: 'text/html;charset=utf-8' }),
        profileFileName(checked.customer),
      );
      setAnnouncement('已导出 HTML 文件。');
    } catch (error) {
      setSaveGuardError(error instanceof Error ? error.message : '导出失败，请检查画像数据。');
    }
  }

  async function reloadVersion() {
    const latest = await state.reload();
    setReloaded(latest !== null);
  }

  function adoptSaved() {
    if (!state.data) return;
    const next: Profile = {
      ...state.data,
      conversations: state.data.conversations.map((item) => ({ ...item })),
      annotations: state.data.annotations.map((item) => ({ ...item })),
    };
    setDraft(next);
    setSelectedId(next.conversations[0]?.id ?? null);
    setSelectedLine(null);
    resetAnnotationForm();
    setAttempted(false);
    setReloaded(false);
    setAnnouncement('已采用服务器上保存的画像。');
  }

  return (
    <>
      <header className="cp-toolbar">
        <div className="cp-brand">
          <UserSearch size={24} aria-hidden="true" />
          <div>
            <h1>客户画像分析器</h1>
            <p role="status">
              {state.status === 'saving'
                ? '正在保存…'
                : state.status === 'loading'
                  ? '正在加载…'
                  : currentSaved
                    ? '画像已保存'
                    : dirty
                      ? '有未保存的编辑'
                      : '尚未填写画像'}
            </p>
          </div>
        </div>
        <div className="cp-actions">
          <button type="button" onClick={exportProfile}>
            <Download size={15} aria-hidden="true" /> 导出 HTML
          </button>
          <button
            type="button"
            className="cp-save"
            disabled={busy || needsReload || currentSaved}
            onClick={saveProfile}
          >
            <Save size={15} aria-hidden="true" /> 保存画像
          </button>
        </div>
      </header>

      {announcement && (
        <p className="cp-announcement" role="status">
          {announcement}
        </p>
      )}

      {(state.error || reloaded || saveGuardError || showValidation) && (
        <div className="cp-banners">
          {state.error && (
            <div className="cp-banner cp-banner-error" role="alert">
              <AlertTriangle size={16} aria-hidden="true" />
              <div>
                <p>{state.error.message}</p>
                {needsReload && (
                  <button type="button" onClick={() => void reloadVersion()}>
                    <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
                  </button>
                )}
              </div>
            </div>
          )}
          {reloaded && (
            <div className="cp-banner cp-banner-info">
              <p role="status">已加载最新版本，当前编辑已保留。</p>
              <button type="button" onClick={adoptSaved}>
                采用已保存的画像
              </button>
            </div>
          )}
          {saveGuardError && (
            <div className="cp-banner cp-banner-error" role="alert">
              <AlertTriangle size={16} aria-hidden="true" />
              <p>{saveGuardError}</p>
            </div>
          )}
          {showValidation && (
            <div className="cp-banner cp-banner-error" role="alert" id={validationId}>
              <AlertTriangle size={16} aria-hidden="true" />
              <ul className="cp-validation">
                {messages.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      <div className="cp-body">
        <section className="cp-panel cp-sources" aria-labelledby="cp-sources-heading">
          <h2 id="cp-sources-heading">
            <MessageSquare size={17} aria-hidden="true" /> 会话材料
          </h2>
          <form className="cp-add" onSubmit={addConversation}>
            <label>
              会话标题
              <input
                value={conversationTitle}
                onChange={(event) => setConversationTitle(event.currentTarget.value)}
                placeholder="例如：9 月试点沟通"
              />
            </label>
            <label>
              会话正文
              <textarea
                value={conversationBody}
                rows={5}
                onChange={(event) => setConversationBody(event.currentTarget.value)}
                placeholder={'按行粘贴客户会话。\n一行一句话便于核对原文。'}
              />
            </label>
            <p className="cp-hint">
              原文按行保留；最多 {sourceLimit} 段、每段 {bodyLimit} 字符。
            </p>
            {conversationError && (
              <p className="cp-field-error" role="alert">
                {conversationError}
              </p>
            )}
            <button
              type="submit"
              className="cp-add-button"
              disabled={draft.conversations.length >= sourceLimit}
            >
              <Plus size={15} aria-hidden="true" /> 添加会话
            </button>
          </form>

          <div className="cp-import">
            <label className="cp-file">
              <Upload size={15} aria-hidden="true" /> 导入文件
              <input
                ref={fileInput}
                type="file"
                multiple
                accept=".txt,.md,.markdown,.csv,.log,.json,text/plain,application/json"
                aria-label="导入会话文件"
                onChange={(event) => void importFiles(event.currentTarget.files)}
              />
            </label>
            <p className="cp-hint">支持 .txt、.md、.csv、.log 或 .json，单个文件不超过 64 KiB。</p>
            {importStatus && (
              <p className="cp-import-status" role="status">
                {importStatus}
              </p>
            )}
            {importErrors.length > 0 && (
              <ul className="cp-error-list" role="alert">
                {importErrors.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            )}
          </div>

          <ul className="cp-conversations" aria-label="已添加的会话">
            {draft.conversations.map((conversation) => {
              const active = conversation.id === selectedId;
              return (
                <li key={conversation.id} data-active={active || undefined}>
                  <button
                    type="button"
                    className="cp-conversation"
                    aria-current={active ? 'true' : undefined}
                    onClick={() => selectConversation(conversation.id)}
                  >
                    <span className="cp-conversation-title">{conversation.title}</span>
                    <span className="cp-conversation-meta">
                      {annotationCounts.get(conversation.id) ?? 0} 条标注 ·{' '}
                      {conversation.body.split(/\r\n|\r|\n/).length} 行
                    </span>
                  </button>
                  <button
                    type="button"
                    className="cp-icon-button"
                    aria-label={`移除会话「${conversation.title}」`}
                    title="移除会话"
                    onClick={() => removeConversation(conversation.id)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
          {!draft.conversations.length && (
            <p className="cp-empty">还没有会话。粘贴一段会话或导入文本文件后再开始标注。</p>
          )}
        </section>

        <section className="cp-panel cp-reader" aria-labelledby="cp-reader-heading">
          <h2 id="cp-reader-heading">
            <Quote size={17} aria-hidden="true" /> 原文核对
          </h2>
          {source ? (
            <>
              <div className="cp-reader-head">
                <h3>{source.title}</h3>
                <p>
                  点击任意原文行添加标注；
                  {selectedLine === null ? '尚未选择行。' : `当前第 ${selectedLine} 行。`}
                </p>
              </div>
              <div className="cp-lines" role="group" aria-label={`${source.title} 原文行`}>
                {bodyLines.map((text, index) => {
                  const lineNumber = index + 1;
                  if (!text.trim()) {
                    return (
                      <div className="cp-line cp-line-blank" key={lineNumber} aria-hidden="true">
                        <span className="cp-line-no">{lineNumber}</span>
                      </div>
                    );
                  }
                  const marks = annotationsByLine.get(`${source.id}:${lineNumber}`) ?? [];
                  return (
                    <button
                      type="button"
                      key={lineNumber}
                      className="cp-line"
                      aria-pressed={selectedLine === lineNumber}
                      aria-label={`第 ${lineNumber} 行${marks.length ? `，已有 ${marks.length} 条标注` : ''}：${text.trim()}`}
                      onClick={() => selectLine(lineNumber)}
                    >
                      <span className="cp-line-no" aria-hidden="true">
                        {lineNumber}
                      </span>
                      <span className="cp-line-text">{text}</span>
                      {marks.length > 0 && (
                        <span className="cp-line-marks" aria-hidden="true">
                          {marks.map((mark) => (
                            <i
                              key={mark.id}
                              data-segment={mark.segment}
                              data-conflict={mark.conflict || undefined}
                            />
                          ))}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="cp-composer">
                <h3>添加标注</h3>
                {selectedLine !== null && selectedText ? (
                  <form onSubmit={addAnnotation}>
                    <blockquote className="cp-selected-quote">
                      <p>{selectedText}</p>
                      <footer>
                        {source.title} · 第 {selectedLine} 行
                      </footer>
                    </blockquote>
                    <fieldset className="cp-segments">
                      <legend>标注类型</legend>
                      {segmentOrder.map((value) => (
                        <label key={value} className="cp-segment-option">
                          <input
                            type="radio"
                            name="cp-segment"
                            value={value}
                            checked={segment === value}
                            onChange={() => setSegment(value)}
                          />
                          <span>{segmentLabels[value]}</span>
                          <small>{segmentHints[value]}</small>
                        </label>
                      ))}
                    </fieldset>
                    <label>
                      依据说明
                      <textarea
                        rows={3}
                        maxLength={MAX_NOTE}
                        value={note}
                        onChange={(event) => setNote(event.currentTarget.value)}
                        placeholder="用一句话说明这行原文支持什么判断。"
                      />
                    </label>
                    <label className="cp-check">
                      <input
                        type="checkbox"
                        checked={conflict}
                        onChange={(event) => setConflict(event.currentTarget.checked)}
                      />
                      与其他信息存在冲突
                    </label>
                    {conflict && (
                      <label>
                        冲突点
                        <textarea
                          rows={2}
                          maxLength={MAX_CONFLICT_NOTE}
                          value={conflictNote}
                          onChange={(event) => setConflictNote(event.currentTarget.value)}
                          placeholder="说明与哪条信息不一致，需向谁核对。"
                        />
                      </label>
                    )}
                    {annotationError && (
                      <p className="cp-field-error" role="alert">
                        {annotationError}
                      </p>
                    )}
                    <button type="submit" className="cp-primary">
                      <Plus size={15} aria-hidden="true" /> 添加标注
                    </button>
                  </form>
                ) : (
                  <p className="cp-empty">在原文中点击一行，再标注需求、购买信号或待确认项。</p>
                )}
              </div>
            </>
          ) : (
            <div className="cp-empty-state">
              <Quote size={22} aria-hidden="true" />
              <p>
                {draft.conversations.length
                  ? '从「会话材料」选择一段会话。'
                  : '先添加一段客户会话，再选择原文行标注依据。'}
              </p>
            </div>
          )}
        </section>

        <section className="cp-panel cp-profile" aria-labelledby="cp-profile-heading">
          <h2 id="cp-profile-heading">
            <UserSearch size={17} aria-hidden="true" /> 画像与依据
          </h2>
          <p className="cp-notice">画像只整理原文可核对的信息，不对客户个人作评价或决定。</p>

          <label className="cp-customer-field">
            客户或项目
            <input
              value={draft.customer}
              maxLength={MAX_CUSTOMER}
              aria-invalid={showValidation && errors.customer ? true : undefined}
              aria-describedby={showValidation && errors.customer ? validationId : undefined}
              placeholder="例如：华东试点项目"
              onChange={(event) => {
                const customer = event.currentTarget.value;
                setDraft((previous) => ({ ...previous, customer }));
              }}
            />
          </label>

          <div className="cp-evidence">
            <div className="cp-evidence-head">
              <h3>证据标注</h3>
              <p>
                {evidence.length} 条依据 · {conflicts.length} 条冲突待核对
              </p>
            </div>
            <div className="cp-filters" role="group" aria-label="按类型筛选证据">
              <button
                type="button"
                aria-pressed={filter === 'all'}
                aria-label={`筛选全部证据（${evidence.length} 条）`}
                onClick={() => setFilter('all')}
              >
                全部
              </button>
              {segmentOrder.map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={filter === value}
                  aria-label={`筛选${segmentLabels[value]}（${counts[value]} 条）`}
                  onClick={() => setFilter(value)}
                >
                  {segmentLabels[value]}
                </button>
              ))}
            </div>
            {filtered.length ? (
              <ul className="cp-evidence-list">
                {filtered.map((item) => (
                  <EvidenceCard
                    key={item.id}
                    annotation={item}
                    conversations={draft.conversations}
                    onRemove={() => removeAnnotation(item.id)}
                  />
                ))}
              </ul>
            ) : (
              <p className="cp-empty">
                {evidence.length
                  ? `暂无${filter === 'all' ? '' : segmentLabels[filter]}类标注。`
                  : '还没有证据标注。在原文中选择一行并添加标注。'}
              </p>
            )}
          </div>

          <div className="cp-conflicts">
            <h3>冲突与矛盾（待核对）</h3>
            {conflicts.length ? (
              <ul className="cp-evidence-list">
                {conflicts.map((item) => (
                  <EvidenceCard
                    key={item.id}
                    annotation={item}
                    conversations={draft.conversations}
                    onRemove={() => removeAnnotation(item.id)}
                    conflict
                  />
                ))}
              </ul>
            ) : (
              <p className="cp-empty">暂未标记冲突。</p>
            )}
          </div>

          <div className="cp-summary">
            <label>
              画像摘要
              <textarea
                rows={4}
                maxLength={MAX_SUMMARY}
                value={draft.summary}
                aria-invalid={showValidation && errors.summary ? true : undefined}
                aria-describedby={showValidation && errors.summary ? validationId : undefined}
                placeholder="只写标注能支持的结论，例如已明确的需求、预算和待确认事项。"
                onChange={(event) => {
                  const summary = event.currentTarget.value;
                  setDraft((previous) => ({ ...previous, summary }));
                }}
              />
            </label>
            <label>
              风险与不确定
              <textarea
                rows={3}
                maxLength={MAX_RISK}
                value={draft.risk}
                placeholder="尚未确认、可能变化或需要核对的信息。"
                onChange={(event) => {
                  const risk = event.currentTarget.value;
                  setDraft((previous) => ({ ...previous, risk }));
                }}
              />
            </label>
            <label>
              下一步跟进
              <textarea
                rows={3}
                maxLength={MAX_FOLLOW_UP}
                value={draft.followUp}
                placeholder="下一步联系谁、确认什么、何时跟进。"
                onChange={(event) => {
                  const followUp = event.currentTarget.value;
                  setDraft((previous) => ({ ...previous, followUp }));
                }}
              />
            </label>
            <p className="cp-hint">摘要、风险与跟进均由你填写；导出会附上每条标注的原文行号。</p>
          </div>
        </section>
      </div>
    </>
  );
}

function readFileText(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('Unable to read file'));
    reader.readAsText(file);
  });
}

function EvidenceCard({
  annotation,
  conversations,
  onRemove,
  conflict = false,
}: {
  annotation: Annotation;
  conversations: Conversation[];
  onRemove: () => void;
  conflict?: boolean;
}) {
  const source = evidenceAt(conversations, annotation.sourceId, annotation.line);
  return (
    <li
      className="cp-evidence-card"
      data-segment={annotation.segment}
      data-conflict={conflict || undefined}
    >
      <header>
        <span className="cp-segment-label">
          {conflict
            ? `冲突 · ${segmentLabels[annotation.segment]}`
            : segmentLabels[annotation.segment]}
        </span>
        <button
          type="button"
          className="cp-icon-button"
          aria-label={`移除标注：${annotation.note}`}
          title="移除标注"
          onClick={onRemove}
        >
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </header>
      <p className="cp-claim">{annotation.note}</p>
      {conflict && annotation.conflictNote && (
        <p className="cp-conflict-note">冲突点：{annotation.conflictNote}</p>
      )}
      <blockquote>
        <p>{source?.text ?? '原文已移除'}</p>
        <footer>
          {source?.title ?? '原文已移除'} · 第 {annotation.line} 行
        </footer>
      </blockquote>
    </li>
  );
}
