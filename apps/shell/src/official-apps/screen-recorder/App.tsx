import {
  AudioLines,
  CircleAlert,
  Download,
  Monitor,
  Pause,
  Play,
  RotateCcw,
  Save,
  Settings,
  Square,
  Trash2,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import { screenRecorderAppId } from './manifest';
import {
  CAPTURE_FORMATS,
  captureIssue,
  captureSupport,
  chooseMimeType,
  decodeSettings,
  DEFAULT_NAME,
  describeSource,
  extensionForMime,
  FORMAT_HINTS,
  FORMAT_LABELS,
  formatBytes,
  formatDuration,
  mediaRecorderPauseSupported,
  MAX_NAME,
  recordingFileName,
  reviewSettings,
  supportIssue,
  type CaptureIssue,
  type CaptureSource,
  type RecorderSettings,
  type RecordingFormatInfo,
} from './recorder';
import './screen-recorder.css';

type ScreenRecorderState = ReturnType<typeof useOfficialAppState<RecorderSettings>>;
type Phase = 'idle' | 'requesting' | 'recording' | 'paused' | 'stopping' | 'ready';

type Recording = {
  blob: Blob;
  url: string;
  fileName: string;
  duration: number;
  size: number;
  source: CaptureSource;
  hasAudio: boolean;
};

type PendingCapture = {
  name: string;
  source: CaptureSource;
  extension: 'webm' | 'mp4';
  mimeType: string;
  hasAudio: boolean;
  stoppedByBrowser: boolean;
};

export default function App() {
  const state = useOfficialAppState(screenRecorderAppId, decodeSettings);
  return (
    <div className="recorder-app">
      {state.data && state.scopeKey !== null ? (
        <RecorderEditor key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <section className="recorder-start">
          <Monitor size={30} aria-hidden="true" />
          <h1>画板录屏</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error.message}</p>
              <button type="button" onClick={() => void state.reload()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载
              </button>
            </>
          ) : (
            <p role="status">
              {state.status === 'unavailable' ? '当前账号无法访问录屏设置。' : '正在读取录制设置…'}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function RecorderEditor({
  initial,
  state,
}: {
  initial: RecorderSettings;
  state: ScreenRecorderState;
}) {
  const [draft, setDraft] = useState<RecorderSettings>(() => ({ ...initial }));
  const [attempted, setAttempted] = useState(false);
  const [reloaded, setReloaded] = useState(false);
  const [formError, setFormError] = useState('');
  const [issue, setIssue] = useState<CaptureIssue | null>(null);
  const [notice, setNotice] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');
  const [liveStream, setLiveStream] = useState<MediaStream | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [recording, setRecording] = useState<Recording | null>(null);

  const nameId = useId();
  const nameErrorId = useId();
  const liveVideoRef = useRef<HTMLVideoElement | null>(null);

  const mountedRef = useRef(true);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const pendingRef = useRef<PendingCapture | null>(null);
  const trackWatchersRef = useRef<Array<{ track: MediaStreamTrack; handler: () => void }>>([]);
  const accumulatedRef = useRef(0);
  const segmentStartRef = useRef<number | null>(null);
  const tickerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordingUrlRef = useRef<string | null>(null);

  const reviewed = reviewSettings(draft);
  const support = captureSupport();
  const supportProblem = support === 'ready' ? null : supportIssue(support);
  const pauseSupported = mediaRecorderPauseSupported();
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const dirty = JSON.stringify(reviewed.settings) !== JSON.stringify(state.data);
  const currentSaved = state.revision !== null && reviewed.valid && !dirty;
  const showValidation = attempted && !reviewed.valid;
  const source = liveStream ? describeSource(liveStream.getVideoTracks()[0]) : recording?.source;
  const hasAudio = liveStream ? liveStream.getAudioTracks().length > 0 : recording?.hasAudio;
  const statusText =
    state.status === 'unavailable'
      ? '当前账号无法访问录屏设置。'
      : state.status === 'loading'
        ? '正在读取设置…'
        : state.status === 'saving'
          ? '正在保存设置…'
          : state.status === 'conflict'
            ? '设置已在其他窗口更新。'
            : state.status === 'error'
              ? '设置保存失败，编辑已保留。'
              : currentSaved
                ? '设置已保存'
                : '有未保存的设置';

  function clearTicker() {
    if (tickerRef.current !== null) {
      clearInterval(tickerRef.current);
      tickerRef.current = null;
    }
  }

  function beginSegment() {
    segmentStartRef.current = Date.now();
    clearTicker();
    tickerRef.current = setInterval(() => {
      if (segmentStartRef.current !== null) {
        setElapsed(accumulatedRef.current + (Date.now() - segmentStartRef.current));
      }
    }, 250);
  }

  function pauseClock() {
    if (segmentStartRef.current !== null) {
      accumulatedRef.current += Date.now() - segmentStartRef.current;
      segmentStartRef.current = null;
    }
    clearTicker();
    setElapsed(accumulatedRef.current);
  }

  function stopClock() {
    if (segmentStartRef.current !== null) {
      accumulatedRef.current += Date.now() - segmentStartRef.current;
      segmentStartRef.current = null;
    }
    clearTicker();
  }

  function stopTracks() {
    for (const { track, handler } of trackWatchersRef.current) {
      track.removeEventListener('ended', handler);
    }
    trackWatchersRef.current = [];
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
    }
  }

  function releaseStream() {
    stopTracks();
    setLiveStream(null);
  }

  function clearRecording() {
    if (recordingUrlRef.current) {
      URL.revokeObjectURL(recordingUrlRef.current);
      recordingUrlRef.current = null;
    }
    setRecording(null);
  }

  function restorePreviousRecording() {
    setPhase(recordingUrlRef.current ? 'ready' : 'idle');
  }

  function finalizeRecording(mimeType: string) {
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;
    stopClock();
    const duration = accumulatedRef.current;
    setElapsed(duration);
    releaseStream();
    recorderRef.current = null;
    const chunks = chunksRef.current;
    chunksRef.current = [];
    if (!mountedRef.current) return;
    if (!chunks.length) {
      restorePreviousRecording();
      setIssue({
        title: '没有生成录像',
        message: '共享画面没有产生可播放的数据，请重新录制。',
        retry: true,
      });
      return;
    }

    const type = mimeType || pending.mimeType || 'video/webm';
    const extension = extensionForMime(type, pending.extension);
    const blob = new Blob(chunks, { type });
    const url = URL.createObjectURL(blob);
    if (recordingUrlRef.current) URL.revokeObjectURL(recordingUrlRef.current);
    recordingUrlRef.current = url;
    setRecording({
      blob,
      url,
      fileName: recordingFileName(pending.name, extension),
      duration,
      size: blob.size,
      source: pending.source,
      hasAudio: pending.hasAudio,
    });
    setPhase('ready');
    setNotice(
      pending.stoppedByBrowser ? '浏览器已停止共享，录像已生成。' : '录像已生成，可预览或下载。',
    );
  }

  async function startRecording() {
    if (
      phase === 'requesting' ||
      phase === 'recording' ||
      phase === 'paused' ||
      phase === 'stopping'
    ) {
      return;
    }
    const supportNow = captureSupport();
    if (supportNow !== 'ready') {
      setIssue(supportIssue(supportNow));
      return;
    }
    const snapshot = reviewSettings(draft).settings;

    setIssue(null);
    setNotice('');
    setElapsed(0);
    accumulatedRef.current = 0;
    segmentStartRef.current = null;
    chunksRef.current = [];
    setPhase('requesting');

    const constraints: DisplayMediaStreamOptions = { video: { frameRate: 30 } };
    if (snapshot.audio) constraints.audio = true;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia(constraints);
    } catch (error) {
      if (!mountedRef.current) return;
      restorePreviousRecording();
      setIssue(captureIssue(error));
      return;
    }

    if (!mountedRef.current) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack) {
      for (const track of stream.getTracks()) track.stop();
      restorePreviousRecording();
      setIssue({
        title: '没有可用的画面',
        message: '浏览器没有返回视频轨道，请重新选择屏幕或窗口。',
        retry: true,
      });
      return;
    }

    let format: RecordingFormatInfo | null;
    if (typeof MediaRecorder.isTypeSupported === 'function') {
      format = chooseMimeType(snapshot.format, (mimeType) =>
        MediaRecorder.isTypeSupported(mimeType),
      );
    } else {
      format = { mimeType: '', extension: snapshot.format === 'mp4' ? 'mp4' : 'webm' };
    }
    if (!format) {
      for (const track of stream.getTracks()) track.stop();
      restorePreviousRecording();
      setIssue({
        title: '当前浏览器不支持所选格式',
        message: '请将录制格式改为自动或 WebM，然后重新开始录制。',
        retry: true,
      });
      return;
    }
    const chosenFormat: RecordingFormatInfo = format;

    const options: MediaRecorderOptions = { videoBitsPerSecond: 4_000_000 };
    if (chosenFormat.mimeType) options.mimeType = chosenFormat.mimeType;

    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, options);
    } catch {
      for (const track of stream.getTracks()) track.stop();
      restorePreviousRecording();
      setIssue({
        title: '无法初始化录制器',
        message: '浏览器拒绝了所选录制格式，请将格式改为自动后重试。',
        retry: true,
      });
      return;
    }

    const sourceInfo = describeSource(videoTrack);
    const hasAudioTrack = stream.getAudioTracks().length > 0;
    pendingRef.current = {
      name: snapshot.name || DEFAULT_NAME,
      source: sourceInfo,
      extension: chosenFormat.extension,
      mimeType: chosenFormat.mimeType,
      hasAudio: hasAudioTrack,
      stoppedByBrowser: false,
    };

    recorderRef.current = recorder;
    streamRef.current = stream;
    chunksRef.current = [];
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
    };
    recorder.onstop = () => finalizeRecording(recorder.mimeType || chosenFormat.mimeType);
    recorder.onerror = () => {
      if (!pendingRef.current) return;
      pendingRef.current = null;
      stopClock();
      releaseStream();
      const active = recorderRef.current;
      recorderRef.current = null;
      if (active && active.state !== 'inactive') {
        try {
          active.stop();
        } catch {
          // The recorder is already unusable; its tracks were released above.
        }
      }
      if (!mountedRef.current) return;
      restorePreviousRecording();
      setIssue({
        title: '录制已中断',
        message: '浏览器停止了录制，没有生成可用的录像。请重新开始录制。',
        retry: true,
      });
    };

    const handleEnded = () => {
      if (!pendingRef.current) return;
      pendingRef.current.stoppedByBrowser = true;
      stopClock();
      const active = recorderRef.current;
      if (active && active.state !== 'inactive') {
        try {
          active.stop();
        } catch {
          finalizeRecording(active.mimeType);
        }
      }
    };
    trackWatchersRef.current = stream.getVideoTracks().map((track) => {
      track.addEventListener('ended', handleEnded);
      return { track, handler: handleEnded };
    });

    try {
      if (chosenFormat.extension === 'mp4') {
        recorder.start(1000);
      } else {
        // Chromium can finalize duration and seek metadata when WebM is not sliced.
        recorder.start();
      }
    } catch (error) {
      pendingRef.current = null;
      releaseStream();
      recorderRef.current = null;
      restorePreviousRecording();
      setIssue(captureIssue(error));
      return;
    }

    beginSegment();
    setElapsed(0);
    setLiveStream(stream);
    setPhase('recording');
    if (snapshot.audio && !hasAudioTrack) {
      setNotice('浏览器未提供系统音频，录像只包含画面。');
    }
  }

  function pauseRecording() {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== 'recording' || typeof recorder.pause !== 'function') return;
    try {
      recorder.pause();
      pauseClock();
      setPhase('paused');
      setNotice('');
    } catch {
      setNotice('浏览器暂时无法暂停，录制仍在继续。');
    }
  }

  function resumeRecording() {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== 'paused' || typeof recorder.resume !== 'function') return;
    try {
      recorder.resume();
      beginSegment();
      setPhase('recording');
    } catch {
      setNotice('浏览器暂时无法继续，请停止后重新录制。');
    }
  }

  function stopRecording() {
    const recorder = recorderRef.current;
    if (!recorder) return;
    stopClock();
    if (recorder.state === 'inactive') {
      finalizeRecording(recorder.mimeType);
      return;
    }
    setPhase('stopping');
    try {
      recorder.stop();
    } catch {
      finalizeRecording(recorder.mimeType);
    }
  }

  function downloadRecording() {
    if (!recording) return;
    saveBlobDownload(recording.blob, recording.fileName);
    setNotice('已开始下载录像。');
  }

  function discardRecording() {
    clearRecording();
    setPhase('idle');
    setNotice('');
  }

  function submitSettings() {
    setAttempted(true);
    setFormError('');
    const review = reviewSettings(draft);
    if (!review.valid) return;

    let payload: RecorderSettings;
    try {
      // The shared hook decodes every saved response, so validate the exact
      // payload here first instead of waiting for a round trip to fail.
      payload = decodeSettings({ ...review.settings });
    } catch (error) {
      setFormError(error instanceof Error ? error.message : '设置校验失败，请重试。');
      return;
    }

    setReloaded(false);
    void state.save(payload);
  }

  async function reloadVersion() {
    setReloaded((await state.reload()) !== null);
  }

  function adoptSaved() {
    if (state.data) setDraft({ ...state.data });
    setAttempted(false);
    setReloaded(false);
    setFormError('');
  }

  useEffect(() => {
    const video = liveVideoRef.current;
    if (!video) return;
    video.srcObject = liveStream;
    return () => {
      video.srcObject = null;
    };
  }, [liveStream]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTicker();
      pendingRef.current = null;
      const recorder = recorderRef.current;
      recorderRef.current = null;
      if (recorder && recorder.state !== 'inactive') {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.onerror = null;
        try {
          recorder.stop();
        } catch {
          // The component is unmounting; releasing the tracks is what matters.
        }
      }
      stopTracks();
      if (recordingUrlRef.current) URL.revokeObjectURL(recordingUrlRef.current);
      recordingUrlRef.current = null;
    };
  }, []);

  return (
    <>
      <header className="recorder-header">
        <div className="recorder-title">
          <span className="recorder-icon">
            <Monitor size={20} aria-hidden="true" />
          </span>
          <div>
            <h1>画板录屏</h1>
            <p>共享屏幕或窗口，预览并下载本地录像。</p>
          </div>
        </div>
      </header>

      <div className="recorder-layout">
        <section className="recorder-stage" aria-label="录制工作台">
          <div className="recorder-viewport" data-phase={phase}>
            {liveStream && (
              <video
                ref={liveVideoRef}
                className="recorder-video"
                muted
                autoPlay
                playsInline
                aria-label="实时共享画面"
              />
            )}
            {!liveStream && recording && (
              <video
                className="recorder-video"
                src={recording.url}
                controls
                playsInline
                aria-label="录像预览"
              />
            )}
            {!liveStream && !recording && (
              <div className="recorder-empty">
                <Monitor size={42} aria-hidden="true" />
                <p>尚未开始录制</p>
                <span>
                  {support === 'ready'
                    ? '点击「开始录制」，在浏览器提示中选择屏幕、窗口或标签页。'
                    : '当前环境无法使用屏幕共享，请先处理下方提示。'}
                </span>
              </div>
            )}
            {(phase === 'recording' || phase === 'paused' || phase === 'stopping') && (
              <div className="recorder-hud">
                <span
                  className="recorder-signal"
                  data-state={phase === 'paused' ? 'paused' : 'recording'}
                  aria-hidden="true"
                />
                <span>
                  {phase === 'paused' ? '已暂停' : phase === 'stopping' ? '正在结束…' : '录制中'}
                </span>
                <time role="timer" aria-label="录制时长">
                  {formatDuration(elapsed)}
                </time>
              </div>
            )}
            {phase === 'ready' && recording && (
              <div className="recorder-hud recorder-hud-saved">
                <span>已生成录像</span>
                <time>{formatDuration(recording.duration)}</time>
              </div>
            )}
          </div>

          {source && (
            <p className="recorder-source">
              <Monitor size={15} aria-hidden="true" />
              <span>画面来源</span>
              <strong>{source.label}</strong>
              <span className="recorder-surface">{source.surface}</span>
              {liveStream && hasAudio === false && draft.audio && (
                <span className="recorder-audio-warning">
                  <AudioLines size={14} aria-hidden="true" /> 未接收到系统音频
                </span>
              )}
            </p>
          )}

          <div className="recorder-controls">
            {phase === 'idle' || phase === 'ready' ? (
              <button
                type="button"
                className="recorder-primary"
                disabled={support !== 'ready'}
                onClick={() => void startRecording()}
              >
                <Play size={17} aria-hidden="true" /> {recording ? '重新录制' : '开始录制'}
              </button>
            ) : phase === 'requesting' ? (
              <button type="button" className="recorder-primary" disabled>
                <Monitor size={17} aria-hidden="true" /> 正在请求共享…
              </button>
            ) : (
              <>
                {phase !== 'stopping' && pauseSupported && (
                  <button
                    type="button"
                    onClick={phase === 'recording' ? pauseRecording : resumeRecording}
                  >
                    {phase === 'recording' ? (
                      <>
                        <Pause size={16} aria-hidden="true" /> 暂停
                      </>
                    ) : (
                      <>
                        <Play size={16} aria-hidden="true" /> 继续
                      </>
                    )}
                  </button>
                )}
                <button
                  type="button"
                  className="recorder-stop"
                  disabled={phase === 'stopping'}
                  onClick={stopRecording}
                >
                  <Square size={15} aria-hidden="true" />{' '}
                  {phase === 'stopping' ? '正在结束…' : '停止并生成'}
                </button>
              </>
            )}
          </div>

          {pauseSupported === false && phase === 'recording' && (
            <p className="recorder-hint">当前浏览器不支持暂停录制，可直接停止生成录像。</p>
          )}
          {notice && (
            <p role="status" className="recorder-notice">
              {notice}
            </p>
          )}
          {issue && (
            <div role="alert" className="recorder-alert">
              <CircleAlert size={16} aria-hidden="true" />
              <div>
                <strong>{issue.title}</strong>
                <p>{issue.message}</p>
                {issue.retry && support === 'ready' && (phase === 'idle' || phase === 'ready') && (
                  <button type="button" onClick={() => void startRecording()}>
                    重新尝试
                  </button>
                )}
              </div>
            </div>
          )}
          {supportProblem && (
            <div role="alert" className="recorder-alert">
              <CircleAlert size={16} aria-hidden="true" />
              <div>
                <strong>{supportProblem.title}</strong>
                <p>{supportProblem.message}</p>
              </div>
            </div>
          )}

          {recording && phase === 'ready' && (
            <section className="recorder-result" aria-label="最近一次录像">
              <div className="recorder-result-copy">
                <h2>最近一次录像</h2>
                <p className="recorder-file">{recording.fileName}</p>
                <p>
                  {formatDuration(recording.duration)} · {formatBytes(recording.size)} ·{' '}
                  {recording.source.surface} · {recording.hasAudio ? '含音频' : '仅画面'}
                </p>
              </div>
              <div className="recorder-result-actions">
                <button type="button" className="recorder-primary" onClick={downloadRecording}>
                  <Download size={15} aria-hidden="true" /> 下载录像
                </button>
                <button type="button" onClick={discardRecording}>
                  <Trash2 size={15} aria-hidden="true" /> 丢弃
                </button>
              </div>
            </section>
          )}
        </section>

        <aside className="recorder-settings" aria-label="录制设置">
          <div className="recorder-settings-heading">
            <h2>
              <Settings size={17} aria-hidden="true" /> 录制设置
            </h2>
            <p role="status">{statusText}</p>
          </div>

          <form
            className="recorder-form"
            onSubmit={(event) => {
              event.preventDefault();
              submitSettings();
            }}
          >
            {state.error && (
              <div role="alert" className="recorder-alert">
                <CircleAlert size={16} aria-hidden="true" />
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
              <div className="recorder-reloaded">
                <p role="status">已加载最新版本，当前设置已保留。</p>
                <button type="button" onClick={adoptSaved}>
                  采用已保存的设置
                </button>
              </div>
            )}
            {showValidation && (
              <p role="alert" className="recorder-field-error" id={nameErrorId}>
                {reviewed.errors.name ?? reviewed.errors.format ?? '请检查设置。'}
              </p>
            )}
            {formError && (
              <p role="alert" className="recorder-field-error">
                {formError}
              </p>
            )}

            <label className="recorder-field" htmlFor={nameId}>
              <span>录像名称</span>
              <input
                id={nameId}
                type="text"
                value={draft.name}
                maxLength={MAX_NAME}
                aria-invalid={showValidation && reviewed.errors.name ? true : undefined}
                aria-describedby={showValidation && reviewed.errors.name ? nameErrorId : undefined}
                onChange={(event) => {
                  const name = event.currentTarget.value;
                  setDraft((previous) => ({ ...previous, name }));
                }}
              />
            </label>

            <fieldset className="recorder-formats">
              <legend>录制格式</legend>
              <div className="recorder-options">
                {CAPTURE_FORMATS.map((format) => (
                  <label key={format} className="recorder-option">
                    <input
                      type="radio"
                      name="recorder-format"
                      value={format}
                      checked={draft.format === format}
                      onChange={() => setDraft((previous) => ({ ...previous, format }))}
                    />
                    <span>
                      <strong>{FORMAT_LABELS[format]}</strong>
                      <small>{FORMAT_HINTS[format]}</small>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <label className="recorder-check">
              <input
                type="checkbox"
                checked={draft.audio}
                onChange={(event) => {
                  const audio = event.currentTarget.checked;
                  setDraft((previous) => ({ ...previous, audio }));
                }}
              />
              <span>
                <strong>
                  <AudioLines size={14} aria-hidden="true" /> 同时采集系统音频
                </strong>
                <small>仅当浏览器和所选来源允许时生效。</small>
              </span>
            </label>

            <p className="recorder-hint">
              录像只在当前窗口内处理，不会上传；刷新或关闭窗口后录像不会保留，请先下载。保存设置只记录下方选项。
            </p>

            <button
              type="submit"
              className="recorder-save"
              disabled={busy || needsReload || !dirty}
            >
              <Save size={15} aria-hidden="true" /> 保存设置
            </button>
          </form>
        </aside>
      </div>
    </>
  );
}
