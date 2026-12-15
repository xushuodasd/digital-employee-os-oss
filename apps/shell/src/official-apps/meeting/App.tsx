import { Download, FileText, FileUp, Mic, Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { newId } from '../../shell/id';
import { useOfficialAppState } from '../useOfficialAppState';
import { MeetingTranscription } from './MeetingTranscription';
import { meetingAppId } from './manifest';
import {
  MAX_ACTIONS,
  MAX_ACTION_TITLE,
  MAX_AUDIO_BYTES,
  MAX_DECISION,
  MAX_DECISIONS,
  MAX_DUE,
  MAX_IMPORT_BYTES,
  MAX_OWNER,
  MAX_TITLE,
  MAX_TOPICS,
  MAX_TOPIC_TITLE,
  decodeMeeting,
  parseTranscript,
  reviewMeeting,
  sampleTranscript,
  sourceLabel,
  suggestNote,
  transcriptIssue,
  type ActionItem,
  type MeetingNote,
  type ParsedLine,
} from './meeting';
import { meetingDocument, meetingFileName } from './meetingDocument';
import './meeting.css';

type MeetingState = ReturnType<typeof useOfficialAppState<MeetingNote>>;
/** Optional title/date suggestion that accompanies imported transcript text. */
type TranscriptMeta = { title?: string; date?: string };
type TranscriptInput = TranscriptMeta & { text: string };
type AudioTrack = { url: string; file: File };

const sampleMeta = { title: '示例 · 十二月版本上线会', date: '2026-12-02' };

export default function App() {
  const state = useOfficialAppState(meetingAppId, decodeMeeting);
  return (
    <div className="meeting-app">
      {state.data && state.scopeKey !== null ? (
        <MeetingEditor key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <section className="meeting-placeholder">
          <Mic size={28} aria-hidden="true" />
          <h1>AI 会议纪要</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable' ? '当前账号无法访问会议纪要。' : '正在读取会议纪要…'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function MeetingEditor({ initial, state }: { initial: MeetingNote; state: MeetingState }) {
  const [draft, setDraft] = useState<MeetingNote>(initial);
  const [attempted, setAttempted] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(!initial.transcript);
  const [pasteText, setPasteText] = useState('');
  const [pendingTranscript, setPendingTranscript] = useState<TranscriptInput | null>(null);
  const [importError, setImportError] = useState('');
  const [importNotice, setImportNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [reloaded, setReloaded] = useState(false);
  const [exported, setExported] = useState(false);
  const [activeLine, setActiveLine] = useState<number | null>(null);
  const [audio, setAudio] = useState<AudioTrack | null>(null);
  const [audioError, setAudioError] = useState('');
  const transcriptFile = useRef<HTMLInputElement>(null);
  const audioFile = useRef<HTMLInputElement>(null);
  const validationId = useId();

  const parsed = useMemo(() => parseTranscript(draft.transcript), [draft.transcript]);
  const linesByNumber = useMemo(
    () => new Map(parsed.map((line) => [line.line, line] as const)),
    [parsed],
  );
  const speakerCount = useMemo(
    () => new Set(parsed.flatMap((line) => (line.speaker ? [line.speaker] : []))).size,
    [parsed],
  );
  const review = useMemo(() => reviewMeeting(draft), [draft]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.data);
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' ||
    (state.error !== null && (state.error.phase === 'load' || state.error.kind !== 'request'));
  const showValidation = attempted && !review.valid;
  const validationMessages = Array.from(new Set(Object.values(review.errors)));
  const incompleteActions = draft.actions.filter(
    (action) => !action.owner.trim() || !action.due.trim(),
  ).length;
  const statusText = busy
    ? state.status === 'saving'
      ? '正在保存…'
      : '正在读取…'
    : dirty
      ? '有未保存的修改'
      : state.revision
        ? '纪要已保存'
        : '';

  useEffect(() => {
    const url = audio?.url;
    return () => {
      if (url && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
    };
  }, [audio]);

  function edited(next: MeetingNote) {
    setDraft(next);
    setActionError('');
    setExported(false);
    setReloaded(false);
    setImportNotice('');
  }

  function showSource(line: number) {
    setActiveLine(line);
    const element = document.getElementById(`meeting-source-line-${line}`);
    element?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    element?.focus?.({ preventScroll: true });
  }

  function requestTranscript(text: string, meta: TranscriptMeta = {}) {
    const issue = transcriptIssue(text);
    if (issue) {
      setImportNotice('');
      setImportError(issue);
      setPasteOpen(true);
      return;
    }
    setImportError('');
    if (draft.transcript) {
      setPendingTranscript({ ...meta, text });
      return;
    }
    applyTranscript(text, meta);
  }

  function applyTranscript(text: string, meta: TranscriptMeta = {}) {
    const withoutBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    const normalized = withoutBom.replace(/\r\n?/g, '\n');
    const suggestion = suggestNote(normalized);
    const counts: string[] = [];
    if (suggestion.topics.length) counts.push(`${suggestion.topics.length} 个议题`);
    if (suggestion.decisions.length) counts.push(`${suggestion.decisions.length} 项决定`);
    if (suggestion.actions.length) counts.push(`${suggestion.actions.length} 项行动项`);

    setDraft((current) => ({
      ...current,
      title: !current.title.trim() && meta.title ? meta.title.slice(0, MAX_TITLE) : current.title,
      date: !current.date && meta.date ? meta.date : current.date,
      transcript: normalized,
      topics: suggestion.topics,
      decisions: suggestion.decisions,
      actions: suggestion.actions,
    }));
    setPendingTranscript(null);
    setPasteOpen(false);
    setPasteText('');
    setActiveLine(null);
    setAttempted(false);
    setActionError('');
    setExported(false);
    setReloaded(false);
    setImportError('');
    setImportNotice(
      counts.length
        ? `已从文字稿整理出 ${counts.join('、')}。请对照原文核对，再保存纪要。${
            suggestion.truncated ? '超出上限的部分未列出。' : ''
          }`
        : '文字稿已导入，但未识别到议题、决定或行动项。可用「议题：」「决定：」「待办：」标注，或手动添加。',
    );
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setImportError('');
    setImportNotice('');
    if (file.size > MAX_IMPORT_BYTES) {
      setImportError('文字稿文件不能超过 64 KiB。');
      return;
    }
    try {
      const text = await file.text();
      const issue = transcriptIssue(text);
      if (issue) {
        setImportError(issue);
        setPasteOpen(true);
        return;
      }
      const name = file.name
        .replace(/\.[^.]+$/, '')
        .trim()
        .slice(0, MAX_TITLE);
      requestTranscript(text, name ? { title: name } : {});
    } catch {
      setImportError('无法读取文件。请另存为 UTF-8 文本后重试。');
    }
  }

  function chooseAudio(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setAudioError('');
    if (file.size > MAX_AUDIO_BYTES) {
      setAudioError('音频文件不能超过 100 MiB。');
      return;
    }
    if (file.type && !file.type.startsWith('audio/')) {
      setAudioError('请选择浏览器可播放的音频文件。');
      return;
    }
    if (typeof URL.createObjectURL !== 'function') {
      setAudioError('当前环境无法播放本地音频。');
      return;
    }
    setAudio({ url: URL.createObjectURL(file), file });
  }

  function updateTopic(id: string, title: string) {
    edited({
      ...draft,
      topics: draft.topics.map((item) => (item.id === id ? { ...item, title } : item)),
    });
  }

  function updateDecision(id: string, text: string) {
    edited({
      ...draft,
      decisions: draft.decisions.map((item) => (item.id === id ? { ...item, text } : item)),
    });
  }

  function updateAction(id: string, field: 'title' | 'owner' | 'due', value: string) {
    edited({
      ...draft,
      actions: draft.actions.map((item) => (item.id === id ? { ...item, [field]: value } : item)),
    });
  }

  function addTopic() {
    if (draft.topics.length >= MAX_TOPICS) return;
    edited({
      ...draft,
      topics: [...draft.topics, { id: newId(), title: '', line: 0 }],
    });
  }

  function addDecision() {
    if (draft.decisions.length >= MAX_DECISIONS) return;
    edited({
      ...draft,
      decisions: [...draft.decisions, { id: newId(), text: '', line: 0 }],
    });
  }

  function addAction() {
    if (draft.actions.length >= MAX_ACTIONS) return;
    const action: ActionItem = {
      id: newId(),
      title: '',
      owner: '',
      due: '',
      line: 0,
    };
    edited({ ...draft, actions: [...draft.actions, action] });
  }

  function removeTopic(id: string) {
    edited({ ...draft, topics: draft.topics.filter((item) => item.id !== id) });
  }

  function removeDecision(id: string) {
    edited({ ...draft, decisions: draft.decisions.filter((item) => item.id !== id) });
  }

  function removeAction(id: string) {
    edited({ ...draft, actions: draft.actions.filter((item) => item.id !== id) });
  }

  async function saveMeeting() {
    setAttempted(true);
    setActionError('');
    setExported(false);
    if (!review.valid) {
      if (review.errors.transcript) setPasteOpen(true);
      return;
    }
    let payload: MeetingNote;
    try {
      payload = decodeMeeting(review.note as unknown as Record<string, unknown>);
    } catch {
      setActionError('纪要数据未通过保存校验，请检查各字段后重试。');
      return;
    }
    const saved = await state.save(payload);
    if (saved) {
      setDraft((current) => (current === draft ? payload : current));
      setImportNotice('');
    }
  }

  function exportNote() {
    setAttempted(true);
    setActionError('');
    setExported(false);
    if (!review.valid) {
      if (review.errors.transcript) setPasteOpen(true);
      return;
    }
    const note = review.note;
    if (!note.topics.length && !note.decisions.length && !note.actions.length) {
      setActionError('请至少保留一项议题、决定或行动项，再导出分享稿。');
      return;
    }
    let payload: MeetingNote;
    try {
      payload = decodeMeeting(note as unknown as Record<string, unknown>);
    } catch {
      setActionError('纪要数据未通过导出校验，请检查各字段后重试。');
      return;
    }
    saveBlobDownload(
      new Blob([meetingDocument(payload, parseTranscript(payload.transcript))], {
        type: 'text/html;charset=utf-8',
      }),
      meetingFileName(payload.title),
    );
    setExported(true);
  }

  async function reloadVersion() {
    const latest = await state.reload();
    if (latest) {
      setReloaded(true);
      setActionError('');
    }
  }

  function adoptSaved() {
    if (!state.data) return;
    setDraft(state.data);
    setAttempted(false);
    setReloaded(false);
    setActionError('');
    setExported(false);
    setImportNotice('');
  }

  function invalidField(key: string) {
    return showValidation && Boolean(review.errors[key]) ? true : undefined;
  }

  function describedBy(key: string) {
    return showValidation && review.errors[key] ? validationId : undefined;
  }

  return (
    <>
      <header className="meeting-header">
        <div className="meeting-brand">
          <span className="meeting-brand-mark">
            <Mic size={22} aria-hidden="true" />
          </span>
          <div>
            <h1>AI 会议纪要</h1>
            <p>导入文字稿，核对议题、决定和行动项。</p>
          </div>
        </div>
        <div className="meeting-header-actions">
          {statusText && (
            <p className="meeting-save-status" role="status">
              {statusText}
            </p>
          )}
          {exported && (
            <span className="meeting-exported" role="status">
              已导出分享稿
            </span>
          )}
          <button
            type="button"
            className="meeting-export"
            onClick={exportNote}
            disabled={busy || needsReload}
          >
            <Download size={15} aria-hidden="true" /> 导出分享稿
          </button>
          <button
            type="button"
            className="meeting-save"
            onClick={() => void saveMeeting()}
            disabled={busy || needsReload || !dirty}
          >
            <Save size={15} aria-hidden="true" /> 保存纪要
          </button>
        </div>
      </header>

      {state.error && (
        <div className="meeting-alert" role="alert">
          <p>{state.error.message}</p>
          {needsReload && (
            <button type="button" onClick={() => void reloadVersion()} disabled={busy}>
              <RotateCcw size={14} aria-hidden="true" /> 重新加载版本
            </button>
          )}
        </div>
      )}

      {reloaded && (
        <div className="meeting-notice">
          <p role="status">已加载最新版本，当前编辑已保留。</p>
          <button type="button" onClick={adoptSaved}>
            采用已保存的纪要
          </button>
        </div>
      )}

      <div className="meeting-titlebar">
        <label className="meeting-title-field">
          会议标题
          <input
            value={draft.title}
            maxLength={MAX_TITLE}
            placeholder="例如：十二月版本上线会"
            aria-invalid={invalidField('title')}
            aria-describedby={describedBy('title')}
            onChange={(event) => edited({ ...draft, title: event.currentTarget.value })}
          />
        </label>
        <label className="meeting-date-field">
          会议日期
          <input
            type="date"
            value={draft.date}
            aria-invalid={invalidField('date')}
            aria-describedby={describedBy('date')}
            onChange={(event) => edited({ ...draft, date: event.currentTarget.value })}
          />
        </label>
        <p className="meeting-local">保存后，文字稿和核对结果可在当前账号中查看。</p>
      </div>

      <section className="meeting-import" aria-label="导入文字稿和音频">
        <div className="meeting-import-head">
          <div>
            <h2>文字稿</h2>
            <p>
              {draft.transcript
                ? `已导入 ${parsed.length} 行${
                    speakerCount ? ` · ${speakerCount} 位发言人` : ' · 未标注发言人'
                  }`
                : '支持普通文本，或带时间与发言人的行。'}
            </p>
          </div>
          <div className="meeting-import-actions">
            <button type="button" onClick={() => setPasteOpen((open) => !open)}>
              {pasteOpen ? '收起粘贴框' : '粘贴文字稿'}
            </button>
            <button type="button" onClick={() => transcriptFile.current?.click()}>
              <FileUp size={15} aria-hidden="true" /> 从文件导入
            </button>
            <button type="button" onClick={() => requestTranscript(sampleTranscript, sampleMeta)}>
              <FileText size={15} aria-hidden="true" /> 载入示例文字稿
            </button>
            <input
              ref={transcriptFile}
              type="file"
              hidden
              aria-label="导入文字稿文件"
              accept=".txt,.md,.markdown,.srt,text/plain,text/markdown"
              onChange={(event) => void importFile(event)}
            />
            <span className="meeting-fixture-note">示例为本地固定文字稿，不是音频转写。</span>
          </div>
        </div>

        {pasteOpen && (
          <form
            className="meeting-paste"
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              requestTranscript(pasteText);
            }}
          >
            <label>
              文字稿内容
              <textarea
                rows={6}
                value={pasteText}
                aria-invalid={invalidField('transcript')}
                aria-describedby={describedBy('transcript')}
                placeholder={
                  '[00:01:05] 林岚：今天过一下上线准备。\n议题：上线范围\n决定：先开放给试点客户。\n待办：整理名单｜周启｜12月8日'
                }
                onChange={(event) => setPasteText(event.currentTarget.value)}
              />
            </label>
            <p>
              每行可从时间开始，后接「姓名：内容」。没有标注的行按普通文本保留；待办可用「｜」补充负责人和期限。
            </p>
            <div className="meeting-paste-actions">
              <button type="submit" className="meeting-primary">
                整理文字稿
              </button>
              <button
                type="button"
                onClick={() => {
                  setPasteOpen(false);
                  setPasteText('');
                  setImportError('');
                }}
              >
                取消
              </button>
            </div>
          </form>
        )}

        {pendingTranscript && (
          <div className="meeting-confirm" role="group" aria-label="确认替换文字稿">
            <p>
              替换文字稿会换掉当前原文，并重新整理议题、决定和行动项；当前这些核对内容不会保留。
            </p>
            <div>
              <button
                type="button"
                className="meeting-primary"
                onClick={() => applyTranscript(pendingTranscript.text, pendingTranscript)}
              >
                替换并重新整理
              </button>
              <button type="button" onClick={() => setPendingTranscript(null)}>
                取消
              </button>
            </div>
          </div>
        )}

        {importError && (
          <p className="meeting-import-error" role="alert">
            {importError}
          </p>
        )}
        {importNotice && (
          <p className="meeting-import-notice" role="status">
            {importNotice}
          </p>
        )}

        <section className="meeting-audio" aria-label="本机音频">
          <div className="meeting-audio-head">
            <h2>
              <Mic size={15} aria-hidden="true" /> 本机音频（可选）
            </h2>
          </div>
          <div className="meeting-audio-actions">
            <button type="button" onClick={() => audioFile.current?.click()}>
              {audio ? '更换本地音频' : '选择本地音频'}
            </button>
            {audio && (
              <button type="button" onClick={() => setAudio(null)}>
                移除音频
              </button>
            )}
            <input
              ref={audioFile}
              type="file"
              hidden
              aria-label="选择本机音频"
              accept="audio/*"
              onChange={chooseAudio}
            />
          </div>
          {audio ? (
            <>
              <p className="meeting-audio-name">{audio.file.name}</p>
              <audio controls preload="metadata" src={audio.url} aria-label="播放本机音频" />
            </>
          ) : (
            <p>选择音频后可试听，或提交 WAV 文件生成待核对的文字稿。</p>
          )}
          <MeetingTranscription
            file={audio?.file ?? null}
            hasDraft={Boolean(
              draft.transcript ||
              draft.topics.length ||
              draft.decisions.length ||
              draft.actions.length,
            )}
            onUse={applyTranscript}
          />
          {audioError && (
            <p className="meeting-import-error" role="alert">
              {audioError}
            </p>
          )}
        </section>
      </section>

      {showValidation && (
        <ul className="meeting-validation" id={validationId} role="alert">
          {validationMessages.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}
      {actionError && (
        <p className="meeting-inline-error" role="alert">
          {actionError}
        </p>
      )}

      <div className="meeting-main">
        <section className="meeting-source" aria-label="会议文字稿原文">
          <header className="meeting-source-head">
            <div>
              <h2>原文</h2>
              <p>
                {draft.transcript
                  ? `共 ${parsed.length} 行${
                      speakerCount ? ` · ${speakerCount} 位发言人` : ' · 未标注发言人'
                    }`
                  : '尚未导入文字稿'}
              </p>
            </div>
            {draft.transcript && (
              <button type="button" onClick={() => setPasteOpen(true)}>
                更换文字稿
              </button>
            )}
          </header>
          {parsed.length ? (
            <ol className="meeting-lines">
              {parsed.map((line) => (
                <li
                  key={line.line}
                  id={`meeting-source-line-${line.line}`}
                  className="meeting-line"
                  data-active={activeLine === line.line ? 'true' : undefined}
                  tabIndex={-1}
                >
                  <span className="meeting-line-number">{line.line}</span>
                  <span className="meeting-line-time">{line.time}</span>
                  <p className="meeting-line-text">
                    {line.speaker && <strong className="meeting-speaker">{line.speaker}：</strong>}
                    {line.text}
                  </p>
                </li>
              ))}
            </ol>
          ) : (
            <p className="meeting-source-empty">
              导入文字稿后，这里会显示时间、发言人和原文行，供逐条核对。
            </p>
          )}
        </section>

        <section className="meeting-note" aria-label="会议纪要核对">
          <header className="meeting-note-head">
            <h2>纪要核对</h2>
            <p>请对照文字稿核对自动整理和手动添加的内容。</p>
          </header>
          <div className="meeting-note-body">
            {!draft.transcript &&
              !draft.topics.length &&
              !draft.decisions.length &&
              !draft.actions.length && (
                <p className="meeting-note-empty">
                  导入或采用文字稿后，可以核对和编辑议题、决定及行动项。
                </p>
              )}

            <section className="meeting-section" aria-label="议题">
              <div className="meeting-section-head">
                <h3>
                  议题
                  {draft.topics.length > 0 && (
                    <span className="meeting-count">{draft.topics.length} 项</span>
                  )}
                </h3>
                <button
                  type="button"
                  onClick={addTopic}
                  disabled={draft.topics.length >= MAX_TOPICS}
                >
                  <Plus size={14} aria-hidden="true" /> 添加议题
                </button>
              </div>
              {draft.topics.length === 0 && (
                <p className="meeting-empty">
                  在文字稿中用「议题：」开头标记讨论主题，或手动添加。
                </p>
              )}
              {draft.topics.map((topic, index) => (
                <article className="meeting-item" key={topic.id}>
                  <div className="meeting-item-head">
                    <SourceReference line={topic.line} lines={linesByNumber} onShow={showSource} />
                    <button
                      type="button"
                      className="meeting-remove"
                      aria-label={`移除议题 ${index + 1}`}
                      onClick={() => removeTopic(topic.id)}
                    >
                      <Trash2 size={13} aria-hidden="true" /> 移除
                    </button>
                  </div>
                  <label>
                    议题 {index + 1} 标题
                    <input
                      value={topic.title}
                      maxLength={MAX_TOPIC_TITLE}
                      aria-invalid={invalidField(`topic:${topic.id}`)}
                      aria-describedby={describedBy(`topic:${topic.id}`)}
                      onChange={(event) => updateTopic(topic.id, event.currentTarget.value)}
                    />
                  </label>
                </article>
              ))}
              {draft.topics.length >= MAX_TOPICS && (
                <p className="meeting-hint">议题最多 {MAX_TOPICS} 项，请先移除不需要的条目。</p>
              )}
            </section>

            <section className="meeting-section" aria-label="决定">
              <div className="meeting-section-head">
                <h3>
                  决定
                  {draft.decisions.length > 0 && (
                    <span className="meeting-count">{draft.decisions.length} 项</span>
                  )}
                </h3>
                <button
                  type="button"
                  onClick={addDecision}
                  disabled={draft.decisions.length >= MAX_DECISIONS}
                >
                  <Plus size={14} aria-hidden="true" /> 添加决定
                </button>
              </div>
              {draft.decisions.length === 0 && (
                <p className="meeting-empty">
                  含「决定：」「结论：」或「确定」等表述的行会列在这里。
                </p>
              )}
              {draft.decisions.map((decision, index) => (
                <article className="meeting-item" key={decision.id}>
                  <div className="meeting-item-head">
                    <SourceReference
                      line={decision.line}
                      lines={linesByNumber}
                      onShow={showSource}
                    />
                    <button
                      type="button"
                      className="meeting-remove"
                      aria-label={`移除决定 ${index + 1}`}
                      onClick={() => removeDecision(decision.id)}
                    >
                      <Trash2 size={13} aria-hidden="true" /> 移除
                    </button>
                  </div>
                  <label>
                    决定 {index + 1} 内容
                    <textarea
                      rows={2}
                      value={decision.text}
                      maxLength={MAX_DECISION}
                      aria-invalid={invalidField(`decision:${decision.id}`)}
                      aria-describedby={describedBy(`decision:${decision.id}`)}
                      onChange={(event) => updateDecision(decision.id, event.currentTarget.value)}
                    />
                  </label>
                </article>
              ))}
              {draft.decisions.length >= MAX_DECISIONS && (
                <p className="meeting-hint">决定最多 {MAX_DECISIONS} 项，请先移除不需要的条目。</p>
              )}
            </section>

            <section className="meeting-section" aria-label="行动项">
              <div className="meeting-section-head">
                <h3>
                  行动项
                  {draft.actions.length > 0 && (
                    <span className="meeting-count">{draft.actions.length} 项</span>
                  )}
                </h3>
                <button
                  type="button"
                  onClick={addAction}
                  disabled={draft.actions.length >= MAX_ACTIONS}
                >
                  <Plus size={14} aria-hidden="true" /> 添加行动项
                </button>
              </div>
              {draft.actions.length === 0 && (
                <p className="meeting-empty">
                  含「待办：」「负责」「跟进」「提交」等表述的行会列在这里。
                </p>
              )}
              {incompleteActions > 0 && (
                <p className="meeting-hint">{incompleteActions} 项行动项的负责人或期限尚未填写。</p>
              )}
              {draft.actions.map((action, index) => (
                <article className="meeting-item" key={action.id}>
                  <div className="meeting-item-head">
                    <SourceReference line={action.line} lines={linesByNumber} onShow={showSource} />
                    <button
                      type="button"
                      className="meeting-remove"
                      aria-label={`移除行动项 ${index + 1}`}
                      onClick={() => removeAction(action.id)}
                    >
                      <Trash2 size={13} aria-hidden="true" /> 移除
                    </button>
                  </div>
                  <label>
                    行动项 {index + 1}
                    <input
                      value={action.title}
                      maxLength={MAX_ACTION_TITLE}
                      aria-invalid={invalidField(`action:${action.id}:title`)}
                      aria-describedby={describedBy(`action:${action.id}:title`)}
                      onChange={(event) =>
                        updateAction(action.id, 'title', event.currentTarget.value)
                      }
                    />
                  </label>
                  <div className="meeting-item-grid">
                    <label>
                      负责人 {index + 1}
                      <input
                        value={action.owner}
                        maxLength={MAX_OWNER}
                        placeholder="待分配"
                        aria-invalid={invalidField(`action:${action.id}:owner`)}
                        aria-describedby={describedBy(`action:${action.id}:owner`)}
                        onChange={(event) =>
                          updateAction(action.id, 'owner', event.currentTarget.value)
                        }
                      />
                    </label>
                    <label>
                      期限 {index + 1}
                      <input
                        value={action.due}
                        maxLength={MAX_DUE}
                        placeholder="如 12月8日 / 本周五"
                        aria-invalid={invalidField(`action:${action.id}:due`)}
                        aria-describedby={describedBy(`action:${action.id}:due`)}
                        onChange={(event) =>
                          updateAction(action.id, 'due', event.currentTarget.value)
                        }
                      />
                    </label>
                  </div>
                </article>
              ))}
              {draft.actions.length >= MAX_ACTIONS && (
                <p className="meeting-hint">行动项最多 {MAX_ACTIONS} 项，请先移除不需要的条目。</p>
              )}
            </section>
          </div>
        </section>
      </div>
    </>
  );
}

function SourceReference({
  line,
  lines,
  onShow,
}: {
  line: number;
  lines: Map<number, ParsedLine>;
  onShow: (line: number) => void;
}) {
  const source = line > 0 ? lines.get(line) : undefined;
  if (!source) return <span className="meeting-manual">手动添加</span>;
  return (
    <button type="button" className="meeting-source-link" onClick={() => onShow(source.line)}>
      来源：{sourceLabel(source)}
    </button>
  );
}
