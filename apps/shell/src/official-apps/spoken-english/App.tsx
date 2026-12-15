import {
  AudioLines,
  Gauge,
  History,
  Mic,
  RotateCcw,
  Save,
  Square,
  Timer,
  Trash2,
  Volume2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useOfficialAppState } from '../useOfficialAppState';
import { createAudioUrl, releaseAudioUrl } from './audioUrls';
import { spokenEnglishId } from './manifest';
import {
  analyzePace,
  analyzeVolume,
  createAttempt,
  decodePracticeState,
  formatSeconds,
  formatTimestamp,
  MAX_NOTE,
  MAX_RECORDS,
  MAX_SECONDS,
  MAX_TRANSCRIPT,
  reviewAttempt,
  secondsFromDuration,
  TARGET_WPM_MAX,
  TARGET_WPM_MIN,
  type PracticeAttempt,
  type PracticeState,
  type VolumeSummary,
} from './practice';
import { startRecording, type ActiveRecording } from './recording';
import { defaultTopic, topics, topicById, type TopicId } from './topics';
import './spoken-english.css';

type PracticeStore = ReturnType<typeof useOfficialAppState<PracticeState>>;
type Phase = 'pick' | 'recording' | 'review';
type ActiveSession = { mode: 'microphone' | 'timer'; startedAt: number };

export default function App() {
  const state = useOfficialAppState(spokenEnglishId, decodePracticeState);
  return (
    <div className="spoken-english">
      {state.data && state.scopeKey !== null ? (
        <PracticeStudio key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <Placeholder state={state} />
      )}
    </div>
  );
}

function Placeholder({ state }: { state: PracticeStore }) {
  return (
    <section className="speak-placeholder">
      <AudioLines size={29} aria-hidden="true" />
      <h1>天天口语</h1>
      {state.error ? (
        <>
          <p role="alert">{state.error.message}</p>
          <button type="button" onClick={() => void state.reload()}>
            <RotateCcw size={15} aria-hidden="true" /> 重新加载
          </button>
        </>
      ) : (
        <p role="status">
          {state.status === 'unavailable' ? '当前账号无法访问口语练习记录。' : '正在读取练习记录…'}
        </p>
      )}
    </section>
  );
}

function PracticeStudio({ initial, state }: { initial: PracticeState; state: PracticeStore }) {
  const [draft, setDraft] = useState<PracticeState>(initial);
  const [topicId, setTopicId] = useState<TopicId>(defaultTopic.id);
  const [phase, setPhase] = useState<Phase>('pick');
  const [attempt, setAttempt] = useState<PracticeAttempt | null>(null);
  const [activeSession, setActiveSession] = useState<ActiveSession | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [liveLevel, setLiveLevel] = useState(0);
  const [micStarting, setMicStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [micError, setMicError] = useState('');
  const [saveErrors, setSaveErrors] = useState<string[]>([]);
  const [reloaded, setReloaded] = useState(false);
  const [clipUrl, setClipUrl] = useState<string | null>(null);
  const clipUrlRef = useRef<string | null>(null);
  const sessionRef = useRef<ActiveRecording | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionRef.current?.cancel();
      sessionRef.current = null;
      releaseAudioUrl(clipUrlRef.current);
      clipUrlRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (phase !== 'recording' || !activeSession) return;
    const update = () =>
      setElapsed(Math.max(0, Math.floor((Date.now() - activeSession.startedAt) / 1000)));
    update();
    const timer = window.setInterval(update, 250);
    return () => window.clearInterval(timer);
  }, [phase, activeSession]);

  const stopActiveRef = useRef<() => void>(() => undefined);
  stopActiveRef.current = () => {
    if (!activeSession) return;
    if (activeSession.mode === 'microphone') void stopMicrophone();
    else finishTimer();
  };

  useEffect(() => {
    if (phase !== 'recording' || !activeSession) return;
    const timer = window.setTimeout(() => stopActiveRef.current(), MAX_SECONDS * 1000);
    return () => window.clearTimeout(timer);
  }, [phase, activeSession]);

  const topic = topicById(topicId);
  const attemptTopic = attempt ? topicById(attempt.topicId) : null;
  const saved = state.data ?? initial;
  const { record } = attempt ? reviewAttempt(attempt) : { record: null };
  const persistedRecord = record ? saved.records.find((item) => item.id === record.id) : undefined;
  const currentSaved = Boolean(
    record && persistedRecord && JSON.stringify(record) === JSON.stringify(persistedRecord),
  );
  const inDraft = attempt ? draft.records.some((item) => item.id === attempt.id) : false;
  const historyFull = Boolean(attempt) && !inDraft && draft.records.length >= MAX_RECORDS;
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const busy = state.status === 'saving' || state.status === 'loading' || stopping;
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const pace = attempt ? analyzePace(attempt.transcript, attempt.durationSec) : null;
  const volume = analyzeVolume(attempt?.audio ?? null);
  const saveStatus =
    state.status === 'saving'
      ? '正在保存…'
      : state.status === 'loading'
        ? '正在加载…'
        : dirty
          ? '有未保存的更改'
          : state.revision
            ? '练习历史已保存'
            : '练习准备就绪';

  function releaseClip() {
    const url = clipUrlRef.current;
    clipUrlRef.current = null;
    setClipUrl(null);
    releaseAudioUrl(url);
  }

  async function startMicrophone() {
    if (phase !== 'pick' || micStarting) return;
    setMicStarting(true);
    setMicError('');
    setSaveErrors([]);
    try {
      const session = await startRecording((level) => {
        if (mountedRef.current) setLiveLevel(level);
      });
      if (!mountedRef.current) {
        session.cancel();
        return;
      }
      sessionRef.current = session;
      releaseClip();
      setAttempt(null);
      setActiveSession({ mode: 'microphone', startedAt: Date.now() });
      setElapsed(0);
      setLiveLevel(0);
      setPhase('recording');
    } catch (error) {
      if (!mountedRef.current) return;
      setMicError(error instanceof Error ? error.message : '无法开始录音，请改用计时练习。');
    } finally {
      if (mountedRef.current) setMicStarting(false);
    }
  }

  function startTimer() {
    if (phase !== 'pick' || micStarting) return;
    releaseClip();
    setAttempt(null);
    setSaveErrors([]);
    setMicError('');
    setActiveSession({ mode: 'timer', startedAt: Date.now() });
    setElapsed(0);
    setLiveLevel(0);
    setPhase('recording');
  }

  function cancelRecording() {
    sessionRef.current?.cancel();
    sessionRef.current = null;
    setActiveSession(null);
    setPhase('pick');
    setElapsed(0);
    setLiveLevel(0);
    setStopping(false);
  }

  async function stopMicrophone() {
    const session = sessionRef.current;
    if (!session || stopping) return;
    sessionRef.current = null;
    setStopping(true);
    try {
      const result = await session.stop();
      if (!mountedRef.current) return;
      const captured = Boolean(result.blob);
      const audio: VolumeSummary | null = result.volume
        ? { captured, ...result.volume }
        : captured
          ? { captured: true, average: 0, peak: 0, samples: 0 }
          : null;
      releaseClip();
      if (result.blob) {
        const url = createAudioUrl(result.blob);
        if (url) {
          clipUrlRef.current = url;
          setClipUrl(url);
        }
      }
      const next = createAttempt(topicId, secondsFromDuration(result.durationMs), audio);
      setAttempt(next);
      setActiveSession(null);
      setPhase('review');
      setElapsed(next.durationSec);
      setLiveLevel(0);
      setSaveErrors([]);
    } catch {
      if (mountedRef.current) {
        setMicError('录音结束失败，请重试，或改用计时练习。');
        setActiveSession(null);
        setPhase('pick');
        setLiveLevel(0);
      }
    } finally {
      if (mountedRef.current) setStopping(false);
    }
  }

  function finishTimer() {
    if (!activeSession || activeSession.mode !== 'timer' || stopping) return;
    const durationSec = secondsFromDuration(Date.now() - activeSession.startedAt);
    releaseClip();
    const next = createAttempt(topicId, durationSec, null);
    setAttempt(next);
    setActiveSession(null);
    setPhase('review');
    setElapsed(durationSec);
    setLiveLevel(0);
    setSaveErrors([]);
  }

  function restartPractice() {
    releaseClip();
    setAttempt(null);
    setSaveErrors([]);
    setPhase('pick');
    setElapsed(0);
    setLiveLevel(0);
  }

  function updateAttempt(patch: Partial<PracticeAttempt>) {
    setAttempt((current) => (current ? { ...current, ...patch } : current));
    setSaveErrors([]);
  }

  function fillSampleTranscript() {
    if (!attempt) return;
    updateAttempt({
      transcript: topicById(attempt.topicId).sampleTranscript,
      transcriptSource: 'sample',
    });
  }

  async function saveAttempt() {
    if (!attempt || busy || needsReload) return;
    const reviewed = reviewAttempt(attempt);
    if (!reviewed.record) {
      setSaveErrors(reviewed.errors);
      return;
    }
    const exists = draft.records.some((item) => item.id === reviewed.record!.id);
    if (!exists && draft.records.length >= MAX_RECORDS) {
      setSaveErrors([`练习历史最多保留 ${MAX_RECORDS} 条，请先删除一条旧记录。`]);
      return;
    }
    const records = exists
      ? draft.records.map((item) => (item.id === reviewed.record!.id ? reviewed.record! : item))
      : [reviewed.record, ...draft.records];
    let next: PracticeState;
    try {
      next = decodePracticeState({ version: 1, records });
    } catch (error) {
      setSaveErrors([error instanceof Error ? error.message : '练习内容无法保存。']);
      return;
    }
    setDraft(next);
    setSaveErrors([]);
    setReloaded(false);
    await state.save(next);
  }

  async function saveHistory() {
    if (busy || needsReload || !dirty) return;
    let next: PracticeState;
    try {
      next = decodePracticeState({ version: 1, records: draft.records });
    } catch (error) {
      setSaveErrors([error instanceof Error ? error.message : '练习历史无法保存。']);
      return;
    }
    setDraft(next);
    setSaveErrors([]);
    setReloaded(false);
    await state.save(next);
  }

  async function reloadVersion() {
    const latest = await state.reload();
    if (latest && mountedRef.current) setReloaded(true);
  }

  function adoptSaved() {
    if (state.data) setDraft(state.data);
    setReloaded(false);
    setSaveErrors([]);
  }

  function removeRecord(id: string) {
    setDraft((current) => ({
      ...current,
      records: current.records.filter((item) => item.id !== id),
    }));
    setReloaded(false);
  }

  return (
    <>
      <header className="speak-header">
        <div className="speak-brand">
          <span className="speak-mark" aria-hidden="true">
            <Mic size={22} />
          </span>
          <div>
            <h1>天天口语</h1>
            <p>选一个题目开口说，回听录音，再用语速和自评复盘。</p>
          </div>
        </div>
        <div className="speak-header-actions">
          <p role="status" className="speak-save-status">
            {saveStatus}
          </p>
          <button
            type="button"
            className="speak-secondary"
            disabled={busy || needsReload || !dirty}
            onClick={() => void saveHistory()}
          >
            <Save size={15} aria-hidden="true" /> 保存历史
          </button>
        </div>
      </header>

      {state.error && (
        <div role="alert" className="speak-alert">
          <p>{state.error.message}</p>
          {needsReload && (
            <button type="button" onClick={() => void reloadVersion()}>
              <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
            </button>
          )}
        </div>
      )}
      {reloaded && (
        <div className="speak-notice">
          <p role="status">已加载最新版本，当前编辑与本次练习已保留。</p>
          <button type="button" onClick={adoptSaved}>
            采用已保存记录
          </button>
        </div>
      )}

      <div className="speak-layout">
        <main className="speak-main">
          {phase === 'pick' && (
            <>
              <section className="speak-topics" aria-labelledby="speak-topic-heading">
                <div className="speak-section-head">
                  <h2 id="speak-topic-heading">选择主题</h2>
                  <p>{topics.length} 个不同场景，选一个开始。</p>
                </div>
                <div className="speak-topic-grid">
                  {topics.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="speak-topic"
                      aria-pressed={item.id === topicId}
                      data-selected={item.id === topicId ? '' : undefined}
                      onClick={() => {
                        setTopicId(item.id);
                        setMicError('');
                      }}
                    >
                      <span className="speak-topic-level">{item.level}</span>
                      <strong>{item.name}</strong>
                      <span className="speak-topic-en" lang="en">
                        {item.nameEn}
                      </span>
                      <span className="speak-topic-time">目标 {item.targetSeconds} 秒</span>
                    </button>
                  ))}
                </div>
              </section>

              <section className="speak-prompt" aria-labelledby="speak-prompt-heading">
                <div className="speak-section-head">
                  <h2 id="speak-prompt-heading">题目 · {topic.name}</h2>
                  <span>{topic.targetSeconds} 秒目标</span>
                </div>
                <p className="speak-prompt-text" lang="en">
                  {topic.prompt}
                </p>
                <ul className="speak-focus" aria-label="表达要点">
                  {topic.focus.map((point) => (
                    <li key={point}>{point}</li>
                  ))}
                </ul>
                <div className="speak-start-actions">
                  <button
                    type="button"
                    className="speak-primary"
                    onClick={() => void startMicrophone()}
                    disabled={micStarting}
                  >
                    <Mic size={18} aria-hidden="true" />
                    {micStarting ? '正在请求麦克风…' : '开始录音'}
                  </button>
                  <button
                    type="button"
                    className="speak-secondary"
                    onClick={startTimer}
                    disabled={micStarting}
                  >
                    <Timer size={17} aria-hidden="true" /> 不用麦克风，计时练习
                  </button>
                </div>
                <p className="speak-hint">
                  录音只在本机处理，不会上传，也不进行语音识别。停止后请回听并填写口述文本。
                </p>
                {micError && (
                  <div role="alert" className="speak-inline-alert">
                    <p>{micError}</p>
                    <p>选择“计时练习”仍可完成练习并保存时长、文本和自评。</p>
                  </div>
                )}
              </section>
            </>
          )}

          {phase === 'recording' && activeSession && (
            <section className="speak-record-panel" aria-labelledby="speak-record-heading">
              <div className="speak-record-head">
                <div>
                  <h2 id="speak-record-heading">
                    {activeSession.mode === 'microphone' ? '正在录音' : '正在计时'}
                  </h2>
                  <p>
                    {topic.name} · <span lang="en">{topic.nameEn}</span>
                  </p>
                </div>
                <strong className="speak-elapsed" aria-label={`已用时间 ${formatSeconds(elapsed)}`}>
                  {formatSeconds(elapsed)}
                </strong>
              </div>
              <p className="speak-prompt-text speak-record-prompt" lang="en">
                {topic.prompt}
              </p>
              {activeSession.mode === 'microphone' ? (
                <div className="speak-meter-block">
                  <div
                    className="speak-meter"
                    role="meter"
                    aria-label="实时输入电平"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.min(100, Math.round(liveLevel * 100))}
                  >
                    <span style={{ width: `${Math.min(100, Math.round(liveLevel * 100))}%` }} />
                  </div>
                  <p>
                    实时输入电平 {Math.min(100, Math.round(liveLevel * 100))}% ·
                    仅表示麦克风是否收到声音，不代表发音评分。
                  </p>
                </div>
              ) : (
                <p className="speak-hint">
                  计时模式不访问麦克风，也不会生成录音回放。请大声朗读，结束后填写口述文本。
                </p>
              )}
              <div className="speak-record-actions">
                <button
                  type="button"
                  className="speak-primary"
                  onClick={() =>
                    activeSession.mode === 'microphone' ? void stopMicrophone() : finishTimer()
                  }
                  disabled={stopping}
                >
                  <Square size={16} fill="currentColor" aria-hidden="true" />
                  {stopping
                    ? '正在结束…'
                    : activeSession.mode === 'microphone'
                      ? '停止录音并回听'
                      : '结束计时'}
                </button>
                <button
                  type="button"
                  className="speak-secondary"
                  onClick={cancelRecording}
                  disabled={stopping}
                >
                  取消本次练习
                </button>
              </div>
              {activeSession.mode === 'microphone' && elapsed >= MAX_SECONDS - 1 && (
                <p role="status">已达到 10 分钟上限，录音将自动结束。</p>
              )}
            </section>
          )}

          {phase === 'review' && attempt && attemptTopic && pace && (
            <section className="speak-review" aria-labelledby="speak-review-heading">
              <div className="speak-review-head">
                <div>
                  <h2 id="speak-review-heading">本次练习</h2>
                  <p>
                    {attemptTopic.name} · {formatSeconds(attempt.durationSec)} ·{' '}
                    {formatTimestamp(attempt.createdAt)}
                  </p>
                </div>
                <p role="status" className="speak-inline-status">
                  {state.status === 'saving'
                    ? '正在保存…'
                    : currentSaved
                      ? '本次练习已保存'
                      : '本次练习尚未保存'}
                </p>
              </div>

              <section className="speak-playback" aria-labelledby="speak-playback-heading">
                <h3 id="speak-playback-heading">
                  <Volume2 size={17} aria-hidden="true" /> 回听录音
                </h3>
                {clipUrl ? (
                  <audio controls src={clipUrl} aria-label="练习录音回放" preload="metadata" />
                ) : (
                  <p>
                    {attempt.audio?.captured
                      ? '录音已生成，但浏览器没有提供可回放的地址。'
                      : '本次没有音频回放（计时模式或浏览器不支持录音）。'}
                  </p>
                )}
              </section>

              <div className="speak-metrics" aria-label="本次练习数据">
                <div>
                  <span>时长</span>
                  <strong>{formatSeconds(attempt.durationSec)}</strong>
                </div>
                <div>
                  <span>英文词数</span>
                  <strong>{pace.words}</strong>
                </div>
                <div>
                  <span>语速</span>
                  <strong>{pace.wpm} 词/分</strong>
                </div>
                <div>
                  <span>输入电平</span>
                  <strong>{volume.hasData ? `${volume.averagePercent}%` : '—'}</strong>
                </div>
              </div>

              <div className="speak-feedback">
                <p>
                  <strong>{pace.label}</strong> · 语速 {pace.wpm} 词/分钟。{pace.detail}
                </p>
                <p>
                  <strong>{volume.label}</strong>
                  {volume.hasData
                    ? ` · 平均 ${volume.averagePercent}% / 峰值 ${volume.peakPercent}%。`
                    : '。'}
                  {volume.detail}
                </p>
                {volume.silent && (
                  <p role="status" className="speak-silent">
                    这次录音几乎没有检测到声音。你仍可回听、填写文本和自评后保存，或重新录一次。
                  </p>
                )}
                <p className="speak-hint">
                  语速按实际时长与英文词数计算，练习目标 {TARGET_WPM_MIN}–{TARGET_WPM_MAX}{' '}
                  词/分钟；音量是输入电平，不是发音评分。
                </p>
              </div>

              <div className="speak-transcript">
                <label className="speak-field">
                  <span>你的口述文本（英文）</span>
                  <textarea
                    lang="en"
                    rows={5}
                    maxLength={MAX_TRANSCRIPT}
                    value={attempt.transcript}
                    onChange={(event) =>
                      updateAttempt({
                        transcript: event.currentTarget.value,
                        transcriptSource: 'manual',
                      })
                    }
                  />
                </label>
                <div className="speak-transcript-tools">
                  <button
                    type="button"
                    className="speak-secondary"
                    onClick={fillSampleTranscript}
                    disabled={
                      attempt.transcript === topicById(attempt.topicId).sampleTranscript &&
                      attempt.transcriptSource === 'sample'
                    }
                  >
                    {attempt.transcriptSource === 'sample'
                      ? '重新填入示例转写'
                      : '填入示例转写（非语音识别）'}
                  </button>
                  <span>本应用不会把录音发送给语音识别。</span>
                </div>
                {attempt.transcriptSource === 'sample' && (
                  <p role="status" className="speak-sample-note">
                    当前文本为预设示例，没有经过语音识别。可直接改写为你的真实表达；保存后会标记为“示例转写”。
                  </p>
                )}
              </div>

              <div className="speak-assessment">
                <h3>
                  <Gauge size={17} aria-hidden="true" /> 自评
                </h3>
                <div className="speak-rating-row">
                  <RatingGroup
                    legend="流利度（1–5）"
                    prefix="流利度"
                    name={`fluency-${attempt.id}`}
                    value={attempt.fluency}
                    onChange={(score) => updateAttempt({ fluency: score })}
                  />
                  <RatingGroup
                    legend="发音清晰度（1–5）"
                    prefix="清晰度"
                    name={`clarity-${attempt.id}`}
                    value={attempt.clarity}
                    onChange={(score) => updateAttempt({ clarity: score })}
                  />
                </div>
                <label className="speak-field">
                  <span>自我观察（选填）</span>
                  <textarea
                    rows={3}
                    maxLength={MAX_NOTE}
                    value={attempt.note}
                    onChange={(event) => updateAttempt({ note: event.currentTarget.value })}
                  />
                </label>
              </div>

              {saveErrors.length > 0 && (
                <ul role="alert" className="speak-validation">
                  {saveErrors.map((message) => (
                    <li key={message}>{message}</li>
                  ))}
                </ul>
              )}
              {historyFull && (
                <p className="speak-warning" role="status">
                  练习历史已满 {MAX_RECORDS} 条，保存前请先删除一条旧记录。
                </p>
              )}
              <div className="speak-review-actions">
                <button
                  type="button"
                  className="speak-primary"
                  onClick={() => void saveAttempt()}
                  disabled={busy || needsReload || (currentSaved && !dirty)}
                >
                  <Save size={15} aria-hidden="true" /> 保存本次练习
                </button>
                <button type="button" className="speak-secondary" onClick={restartPractice}>
                  重新练习
                </button>
              </div>
              <p className="speak-hint">
                重新练习会清空本次回放和未保存的文本；已保存记录会保留在右侧历史。
              </p>
            </section>
          )}
        </main>

        <aside className="speak-history" aria-labelledby="speak-history-heading">
          <div className="speak-section-head">
            <h2 id="speak-history-heading">
              <History size={18} aria-hidden="true" /> 练习记录
            </h2>
            <span>
              {draft.records.length}/{MAX_RECORDS}
            </span>
          </div>
          {draft.records.length ? (
            <ol className="speak-history-list">
              {draft.records.map((item) => {
                const itemTopic = topicById(item.topicId);
                const itemPace = analyzePace(item.transcript, item.durationSec);
                const itemVolume = analyzeVolume(item.audio);
                return (
                  <li key={item.id}>
                    <article className="speak-history-item">
                      <header>
                        <div>
                          <h3>{itemTopic.name}</h3>
                          <p>
                            {formatTimestamp(item.createdAt)} · {formatSeconds(item.durationSec)} ·{' '}
                            {itemPace.wpm} 词/分
                          </p>
                        </div>
                        <button
                          type="button"
                          className="speak-delete"
                          aria-label={`删除 ${itemTopic.name} ${formatTimestamp(item.createdAt)} 的练习记录`}
                          title="删除记录"
                          disabled={busy}
                          onClick={() => removeRecord(item.id)}
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      </header>
                      <p className="speak-history-meta">
                        {item.transcriptSource === 'sample' ? '示例转写' : '手动文本'} · 自评{' '}
                        {item.selfAssessment.fluency}/{item.selfAssessment.clarity}
                        {item.audio?.samples
                          ? ` · 电平 ${Math.round(item.audio.average * 100)}%`
                          : ''}
                      </p>
                      <details>
                        <summary>查看文本与反馈</summary>
                        <p className="speak-history-transcript" lang="en">
                          {item.transcript}
                        </p>
                        <p>
                          {itemPace.label}：{itemPace.detail}
                        </p>
                        {itemVolume.silent && <p>本次录音几乎无声。</p>}
                        {item.selfAssessment.note && <p>自评：{item.selfAssessment.note}</p>}
                      </details>
                    </article>
                  </li>
                );
              })}
            </ol>
          ) : (
            <div className="speak-empty-history">
              <History size={23} aria-hidden="true" />
              <p>还没有练习记录。</p>
              <p>
                选一个主题，录一段音或使用计时练习，填写文本和自评后保存，这里会保留每次的语速、音量与自评。
              </p>
            </div>
          )}
        </aside>
      </div>
    </>
  );
}

function RatingGroup({
  legend,
  prefix,
  name,
  value,
  onChange,
}: {
  legend: string;
  prefix: string;
  name: string;
  value: number | null;
  onChange: (score: number) => void;
}) {
  return (
    <fieldset className="speak-rating">
      <legend>{legend}</legend>
      <div className="speak-rating-options">
        {[1, 2, 3, 4, 5].map((score) => (
          <label key={score} className="speak-rating-option">
            <input
              type="radio"
              name={name}
              value={score}
              checked={value === score}
              aria-label={`${prefix} ${score} 分`}
              onChange={() => onChange(score)}
            />
            <span>{score}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
