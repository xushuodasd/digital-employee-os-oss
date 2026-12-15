import {
  Boxes,
  CircleAlert,
  Download,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Save,
  Scan,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import { animationFileName, pickAnimationFormat, stillFileName } from './export';
import { fitViewToModel } from './framing';
import { product3dAppId } from './manifest';
import { clamp } from './math3d';
import { frameAt } from './motion';
import { MAX_OBJ_CHARS, MAX_OBJ_GROUPS, ObjError, parseObj, type ObjModel } from './obj';
import { createStageRenderer, type StageRenderer } from './renderer';
import {
  DEFAULT_VIEW,
  MAX_DISTANCE,
  MAX_DURATION,
  MAX_KEYFRAMES,
  MAX_MODEL_NAME,
  MAX_PITCH,
  MAX_TITLE,
  MIN_DISTANCE,
  MIN_DURATION,
  MIN_PITCH,
  SAMPLE_MODEL_NAME,
  SAMPLE_OBJ,
  decodeScene,
  encodeScene,
  scenesEqual,
  upsertKeyframe,
  type Scene,
} from './scene';
import './product3d.css';

type SceneState = ReturnType<typeof useOfficialAppState<Scene>>;
type StageState = 'checking' | 'ready' | 'unsupported';

type Recording = {
  recorder: MediaRecorder;
  stream: MediaStream;
  chunks: BlobPart[];
  cancelled: boolean;
};

/**
 * Keeps an orbit camera inside the editable range. Yaw is normalised to the
 * half-turn the horizontal slider exposes, while pitch and distance use the
 * same limits the persisted scene decoder accepts.
 */
function clampView(view: Scene['view']): Scene['view'] {
  return {
    yaw: ((((view.yaw + 180) % 360) + 360) % 360) - 180,
    pitch: clamp(view.pitch, MIN_PITCH, MAX_PITCH),
    distance: clamp(view.distance, MIN_DISTANCE, MAX_DISTANCE),
  };
}

export default function App() {
  const state = useOfficialAppState(product3dAppId, decodeScene);
  return (
    <div className="pd-app">
      {state.data && state.scopeKey !== null ? (
        <SceneEditor key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <div className="pd-start">
          <Boxes size={30} aria-hidden="true" />
          <h1>3D 产品动画</h1>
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
                ? '当前账号无法访问 3D 产品动画。'
                : '正在加载已保存的场景。'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function SceneEditor({ initial, state }: { initial: Scene; state: SceneState }) {
  const [draft, setDraft] = useState<Scene>(initial);
  const [attempted, setAttempted] = useState(false);
  const [validationError, setValidationError] = useState('');
  const [importError, setImportError] = useState('');
  const [importNotice, setImportNotice] = useState('');
  const [modelBusy, setModelBusy] = useState(false);
  const [reloaded, setReloaded] = useState(false);
  const [stageState, setStageState] = useState<StageState>('checking');
  const [previewing, setPreviewing] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const [captureTime, setCaptureTime] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [animationFormat] = useState(() => pickAnimationFormat());

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<StageRenderer | null>(null);
  const recordingRef = useRef<Recording | null>(null);
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const lockedRef = useRef(true);

  const parsed = useMemo<{ model: ObjModel | null; error: string }>(() => {
    if (!draft.modelSource) return { model: null, error: '' };
    try {
      return { model: parseObj(draft.modelSource), error: '' };
    } catch (error) {
      return {
        model: null,
        error: error instanceof Error ? error.message : '模型无法解析。',
      };
    }
  }, [draft.modelSource]);
  const model = parsed.model;

  const dirty = state.revision !== null && !!state.data && !scenesEqual(draft, state.data);
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const stageBlocked = previewing || exporting;

  const previewFrame = useMemo(
    () => (previewing ? frameAt(draft.keyframes, playhead) : null),
    [previewing, draft.keyframes, playhead],
  );
  const displayView = previewFrame?.view ?? draft.view;
  const displayExplode = previewFrame?.explode ?? draft.explode;
  const visiblePlayhead = Math.min(playhead, draft.duration);
  const visibleCaptureTime = Math.min(captureTime, draft.duration);
  const lastKeyframeTime = draft.keyframes.at(-1)?.time ?? 0;
  const minDuration = Math.max(MIN_DURATION, Math.ceil(lastKeyframeTime * 10) / 10);
  const captureSlot = Math.round(captureTime * 10) / 10;
  const replacesKeyframe = draft.keyframes.some(
    (frame) => Math.abs(frame.time - captureSlot) <= 0.049,
  );
  const canAddKeyframe =
    !stageBlocked &&
    !busy &&
    !needsReload &&
    (draft.keyframes.length < MAX_KEYFRAMES || replacesKeyframe);

  const statusText = exporting
    ? '正在录制序列…'
    : playing
      ? '正在播放序列'
      : state.status === 'saving'
        ? '正在保存…'
        : state.status === 'loading'
          ? '正在加载…'
          : needsReload
            ? '需要重新加载最新版本'
            : dirty
              ? '有未保存的编辑'
              : '场景已保存';

  useEffect(() => {
    lockedRef.current = previewing || exporting || stageState !== 'ready';
  }, [previewing, exporting, stageState]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = createStageRenderer(canvas);
    rendererRef.current = renderer;
    setStageState(renderer ? 'ready' : 'unsupported');
    if (!renderer) return;

    const host = canvas.parentElement;
    const resize = () => {
      const width = Math.max(220, Math.round(host?.clientWidth ?? canvas.clientWidth ?? 640));
      const height = Math.max(200, Math.round(host?.clientHeight ?? canvas.clientHeight ?? 420));
      renderer.resize(width, height);
    };
    resize();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
    if (observer && host) observer.observe(host);
    window.addEventListener('resize', resize);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', resize);
      renderer.dispose();
      rendererRef.current = null;
    };
  }, []);

  const displayYaw = displayView.yaw;
  const displayPitch = displayView.pitch;
  const displayDistance = displayView.distance;

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !model) return;
    renderer.render(model, {
      view: { yaw: displayYaw, pitch: displayPitch, distance: displayDistance },
      explode: displayExplode,
    });
  }, [model, displayYaw, displayPitch, displayDistance, displayExplode]);

  useEffect(() => {
    const host = canvasRef.current?.parentElement;
    if (!host) return;
    const handleWheel = (event: WheelEvent) => {
      if (lockedRef.current) return;
      event.preventDefault();
      const factor = Math.exp(event.deltaY * 0.0012);
      setDraft((current) => ({
        ...current,
        view: clampView({ ...current.view, distance: current.view.distance * factor }),
      }));
    };
    host.addEventListener('wheel', handleWheel, { passive: false });
    return () => host.removeEventListener('wheel', handleWheel);
  }, []);

  useEffect(() => {
    setPlayhead((current) => Math.min(current, draft.duration));
    setCaptureTime((current) => Math.min(current, draft.duration));
  }, [draft.duration]);

  useEffect(() => {
    if (!playing) return;
    let frameId = 0;
    let previous = performance.now();
    const tick = (now: number) => {
      const delta = Math.max(0, Math.min(0.2, (now - previous) / 1000));
      previous = now;
      setPlayhead((current) => Math.min(draft.duration, current + delta));
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [playing, draft.duration]);

  useEffect(() => {
    if (playing && playhead >= draft.duration - 1e-6) setPlaying(false);
  }, [playing, playhead, draft.duration]);

  const finishRecording = useCallback(() => {
    const recording = recordingRef.current;
    if (!recording) return;
    if (recording.recorder.state !== 'inactive') recording.recorder.stop();
  }, []);

  useEffect(() => {
    if (!exporting || playing || playhead < draft.duration - 1e-6) return;
    const timer = window.setTimeout(() => finishRecording(), 180);
    return () => window.clearTimeout(timer);
  }, [exporting, playing, playhead, draft.duration, finishRecording]);

  useEffect(() => {
    return () => {
      const recording = recordingRef.current;
      if (!recording) return;
      recording.cancelled = true;
      try {
        if (recording.recorder.state !== 'inactive') recording.recorder.stop();
      } catch {
        // The recorder may already be tearing down with the window.
      }
      recording.stream.getTracks().forEach((track) => track.stop());
      recordingRef.current = null;
    };
  }, []);

  function updateView(patch: Partial<Scene['view']>) {
    setDraft((current) => ({ ...current, view: clampView({ ...current.view, ...patch }) }));
  }

  function resetView() {
    setDraft((current) => ({ ...current, view: { ...DEFAULT_VIEW } }));
  }

  /**
   * Frames every exploded part using the renderer's real aspect and FOV. Yaw
   * and pitch are untouched, so a fit only adjusts the existing zoom value and
   * can be saved, animated and exported like any other camera edit.
   */
  function fitStage() {
    const renderer = rendererRef.current;
    if (!renderer || !model || stageBlocked || stageState !== 'ready') return;
    const fitted = fitViewToModel(model, draft.view, draft.explode, renderer.aspect());
    setDraft((current) => ({ ...current, view: clampView(fitted.view) }));
  }

  function changeDuration(value: number) {
    setPlaying(false);
    setDraft((current) => ({ ...current, duration: value }));
  }

  function seek(value: number) {
    if (exporting || !draft.keyframes.length) return;
    setPreviewing(true);
    setPlaying(false);
    setPlayhead(Math.min(draft.duration, Math.max(0, value)));
  }

  function togglePlay() {
    if (draft.keyframes.length < 2 || exporting) return;
    setPreviewing(true);
    setExportError('');
    if (playing) {
      setPlaying(false);
      return;
    }
    if (playhead >= draft.duration - 1e-6) setPlayhead(0);
    setPlaying(true);
  }

  function returnToEdit() {
    setPlaying(false);
    setPreviewing(false);
  }

  function adoptPreviewFrame() {
    const frame = frameAt(draft.keyframes, playhead);
    if (!frame) return;
    setDraft((current) => ({
      ...current,
      explode: frame.explode,
      view: clampView(frame.view),
    }));
    setPreviewing(false);
    setPlaying(false);
  }

  function addKeyframe() {
    if (!canAddKeyframe) return;
    const time = Math.round(captureTime * 10) / 10;
    const next = upsertKeyframe(draft.keyframes, {
      time,
      explode: draft.explode,
      ...draft.view,
    });
    if (next === draft.keyframes) {
      setValidationError(`最多保留 ${MAX_KEYFRAMES} 个关键帧，可在同一时间更新已有帧。`);
      return;
    }
    setValidationError('');
    setDraft({ ...draft, keyframes: next });
    setCaptureTime(time);
  }

  function removeKeyframe(time: number) {
    const remaining = draft.keyframes.filter((frame) => Math.abs(frame.time - time) > 0.001);
    setDraft({ ...draft, keyframes: remaining });
    if (remaining.length < 2) setPlaying(false);
    if (!remaining.length) setPreviewing(false);
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file || stageBlocked || busy || needsReload) return;
    setImportError('');
    setImportNotice('');
    if (file.size > MAX_OBJ_CHARS) {
      setImportError(`OBJ 文件不能超过 ${Math.floor(MAX_OBJ_CHARS / 1024)} KB。`);
      return;
    }
    setModelBusy(true);
    try {
      const source = await file.text();
      if (source.length > MAX_OBJ_CHARS) {
        throw new ObjError(`OBJ 文本不能超过 ${Math.floor(MAX_OBJ_CHARS / 1024)} KB。`);
      }
      const imported = parseObj(source);
      setDraft((current) => ({
        ...current,
        modelName: (file.name || '导入模型').slice(0, MAX_MODEL_NAME),
        modelSource: source,
      }));
      setImportNotice(
        `已导入 ${imported.groups.length} 个分组、${imported.triangleCount.toLocaleString('zh-CN')} 个三角形。`,
      );
    } catch (error) {
      setImportError(error instanceof Error ? error.message : '无法读取 OBJ 文件，请重试。');
    } finally {
      setModelBusy(false);
    }
  }

  function loadSample() {
    setDraft((current) => ({
      ...current,
      modelName: SAMPLE_MODEL_NAME,
      modelSource: SAMPLE_OBJ,
    }));
    setImportError('');
    setImportNotice('已载入内建样例模型。');
  }

  function removeModel() {
    setDraft((current) => ({ ...current, modelName: '', modelSource: '' }));
    setImportError('');
    setImportNotice('已移除模型，可重新导入 OBJ 或载入内建样例。');
  }

  function submit() {
    setAttempted(true);
    setValidationError('');
    if (busy || needsReload || exporting) return;
    if (!draft.title.trim()) {
      setValidationError('请输入作品名称。');
      return;
    }
    try {
      const preparedDraft = { ...draft, title: draft.title.trim() };
      const prepared = decodeScene(encodeScene(preparedDraft));
      setReloaded(false);
      setDraft(preparedDraft);
      void state.save(prepared);
    } catch (error) {
      setValidationError(error instanceof Error ? error.message : '场景数据有误，无法保存。');
    }
  }

  async function reloadVersion() {
    setReloaded((await state.reload()) !== null);
  }

  function applySaved() {
    if (!state.data) return;
    setDraft(state.data);
    setPreviewing(false);
    setPlaying(false);
    setAttempted(false);
    setValidationError('');
    setReloaded(false);
  }

  function exportStill() {
    const canvas = canvasRef.current;
    const renderer = rendererRef.current;
    if (!canvas || !renderer || !model) {
      setExportError('3D 舞台尚未就绪，无法导出静帧。');
      return;
    }
    renderer.render(model, { view: displayView, explode: displayExplode });
    if (typeof canvas.toBlob !== 'function') {
      setExportError('当前浏览器无法生成 PNG 图片。');
      return;
    }
    canvas.toBlob((blob) => {
      if (blob) {
        setExportError('');
        saveBlobDownload(blob, stillFileName(draft.title));
      } else {
        setExportError('无法生成 PNG 静帧，请重试。');
      }
    }, 'image/png');
  }

  function exportVideo() {
    if (!animationFormat) {
      setExportError('当前浏览器不支持画布视频录制，可导出 PNG 静帧。');
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas || !model || stageState !== 'ready') {
      setExportError('3D 舞台尚未就绪，无法导出动画。');
      return;
    }
    if (draft.keyframes.length < 2) {
      setExportError('至少需要 2 个关键帧才能导出动画。');
      return;
    }
    if (typeof MediaRecorder === 'undefined' || typeof canvas.captureStream !== 'function') {
      setExportError('当前浏览器不支持从画布录制动画，可导出 PNG 静帧。');
      return;
    }

    const format = animationFormat;
    let stream: MediaStream | null = null;
    try {
      const capture = canvas.captureStream(30);
      stream = capture;
      const recorder = new MediaRecorder(capture, {
        mimeType: format.mimeType,
        videoBitsPerSecond: 5_000_000,
      });
      const recording: Recording = {
        recorder,
        stream: capture,
        chunks: [],
        cancelled: false,
      };
      recordingRef.current = recording;
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) recording.chunks.push(event.data);
      };
      recorder.onstop = () => {
        capture.getTracks().forEach((track) => track.stop());
        if (recordingRef.current === recording) recordingRef.current = null;
        if (recording.cancelled) {
          setExporting(false);
          setPlaying(false);
          return;
        }
        setExporting(false);
        setPlaying(false);
        const blob = new Blob(recording.chunks, { type: format.mimeType });
        if (!blob.size) {
          setExportError('录制没有生成可播放数据，请重试。');
          return;
        }
        setExportError('');
        saveBlobDownload(blob, animationFileName(draft.title, format.extension));
      };
      recorder.start(200);
      setExporting(true);
      setExportError('');
      setPreviewing(true);
      setPlayhead(0);
      setPlaying(true);
    } catch {
      stream?.getTracks().forEach((track) => track.stop());
      recordingRef.current = null;
      setExporting(false);
      setPlaying(false);
      setExportError('无法开始录制动画，请确认浏览器允许画布捕获后重试。');
    }
  }

  function cancelRecording() {
    const recording = recordingRef.current;
    if (!recording) return;
    recording.cancelled = true;
    if (recording.recorder.state !== 'inactive') {
      recording.recorder.stop();
      return;
    }
    recording.stream.getTracks().forEach((track) => track.stop());
    recordingRef.current = null;
    setExporting(false);
    setPlaying(false);
  }

  function beginOrbit(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (previewing || exporting || stageState !== 'ready' || !model) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = { x: event.clientX, y: event.clientY };
  }

  function moveOrbit(event: ReactPointerEvent<HTMLCanvasElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const deltaX = event.clientX - drag.x;
    const deltaY = event.clientY - drag.y;
    dragRef.current = { x: event.clientX, y: event.clientY };
    setDraft((current) => ({
      ...current,
      view: clampView({
        yaw: current.view.yaw - deltaX * 0.45,
        pitch: current.view.pitch + deltaY * 0.3,
        distance: current.view.distance,
      }),
    }));
  }

  function endOrbit(event: ReactPointerEvent<HTMLCanvasElement>) {
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function handleStageKey(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (previewing || exporting || stageState !== 'ready') return;
    switch (event.key) {
      case 'ArrowLeft':
        updateView({ yaw: draft.view.yaw - 5 });
        break;
      case 'ArrowRight':
        updateView({ yaw: draft.view.yaw + 5 });
        break;
      case 'ArrowUp':
        updateView({ pitch: draft.view.pitch + 4 });
        break;
      case 'ArrowDown':
        updateView({ pitch: draft.view.pitch - 4 });
        break;
      case '+':
      case '=':
        updateView({ distance: draft.view.distance * 0.92 });
        break;
      case '-':
      case '_':
        updateView({ distance: draft.view.distance * 1.08 });
        break;
      case '0':
        resetView();
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  const stillDisabled = stageState !== 'ready' || !model || exporting;
  const videoDisabled =
    stageState !== 'ready' || !model || exporting || !animationFormat || draft.keyframes.length < 2;
  const fitDisabled = stageState !== 'ready' || !model || stageBlocked;
  const fitTitle =
    stageState !== 'ready'
      ? '3D 舞台尚未就绪'
      : !model
        ? '尚未载入模型'
        : stageBlocked
          ? '预览或录制中无法调整镜头'
          : '保留环绕与俯仰，让全部爆炸零件进入画面';

  return (
    <>
      <header className="pd-header">
        <div className="pd-brand">
          <Boxes size={24} aria-hidden="true" />
          <div>
            <h1>3D 产品动画</h1>
            <p role="status">{statusText}</p>
          </div>
        </div>
        <div className="pd-actions">
          <button
            type="button"
            onClick={exportStill}
            disabled={stillDisabled}
            title={
              stageState !== 'ready' ? 'WebGL 舞台不可用' : !model ? '尚未载入模型' : undefined
            }
          >
            <Download size={15} aria-hidden="true" /> 导出静帧
          </button>
          <button
            type="button"
            onClick={exportVideo}
            disabled={videoDisabled}
            title={
              !animationFormat
                ? '当前浏览器不支持画布视频录制'
                : draft.keyframes.length < 2
                  ? '至少需要 2 个关键帧'
                  : undefined
            }
          >
            <Download size={15} aria-hidden="true" /> 导出动画
          </button>
          {exporting && (
            <button type="button" onClick={cancelRecording}>
              取消录制
            </button>
          )}
          <button
            type="button"
            className="pd-save"
            onClick={submit}
            disabled={busy || needsReload || !dirty || exporting}
          >
            <Save size={15} aria-hidden="true" /> 保存场景
          </button>
        </div>
      </header>

      {state.error && (
        <div className="pd-alert" role="alert">
          <p>{state.error.message}</p>
          {needsReload && (
            <button type="button" onClick={() => void reloadVersion()}>
              <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
            </button>
          )}
        </div>
      )}
      {validationError && (
        <div className="pd-alert" role="alert">
          <p>{validationError}</p>
        </div>
      )}
      {exportError && (
        <div className="pd-alert" role="alert">
          <p>{exportError}</p>
        </div>
      )}
      {reloaded && (
        <div className="pd-reloaded" role="status">
          <p>已加载最新版本，当前编辑已保留。</p>
          <button type="button" onClick={applySaved}>
            采用已保存的场景
          </button>
        </div>
      )}

      <div className="pd-layout">
        <aside className="pd-side">
          <section className="pd-panel">
            <label className="pd-field">
              <span>作品名称</span>
              <input
                aria-label="作品名称"
                maxLength={MAX_TITLE}
                value={draft.title}
                aria-invalid={attempted && !draft.title.trim() ? true : undefined}
                onChange={(event) => {
                  const title = event.currentTarget.value;
                  setDraft((current) => ({ ...current, title }));
                }}
              />
            </label>
          </section>

          <section className="pd-panel">
            <div className="pd-panel-heading">
              <h2>模型</h2>
              <span>{model ? `${model.groups.length} 组` : '未载入'}</span>
            </div>
            <p className="pd-model-name">{draft.modelName || '未载入模型'}</p>
            {model && (
              <dl className="pd-stats">
                <div>
                  <dt>分组</dt>
                  <dd>{model.groups.length}</dd>
                </div>
                <div>
                  <dt>三角形</dt>
                  <dd>{model.triangleCount.toLocaleString('zh-CN')}</dd>
                </div>
                <div>
                  <dt>顶点</dt>
                  <dd>{model.vertexCount.toLocaleString('zh-CN')}</dd>
                </div>
              </dl>
            )}
            <div className="pd-model-actions">
              <label className="pd-file">
                <Upload size={15} aria-hidden="true" />
                <span>{modelBusy ? '读取中…' : '导入 OBJ'}</span>
                <input
                  type="file"
                  accept=".obj,text/plain"
                  aria-label="导入 OBJ 模型"
                  onChange={(event) => void importFile(event)}
                  disabled={modelBusy || busy || stageBlocked || needsReload}
                />
              </label>
              <button
                type="button"
                onClick={loadSample}
                disabled={modelBusy || busy || stageBlocked || needsReload}
              >
                内建样例
              </button>
              {model && (
                <button
                  type="button"
                  onClick={removeModel}
                  disabled={modelBusy || busy || stageBlocked || needsReload}
                >
                  移除模型
                </button>
              )}
            </div>
            {importError && (
              <p className="pd-error" role="alert">
                {importError}
              </p>
            )}
            {importNotice && (
              <p className="pd-notice" role="status">
                {importNotice}
              </p>
            )}
            <p className="pd-hint">
              本地解析 OBJ 文本，最大 {Math.floor(MAX_OBJ_CHARS / 1024)} KB、{MAX_OBJ_GROUPS} 个 o/g
              分组。源文件内容会随场景原样保存。
            </p>
          </section>

          <section className="pd-panel pd-primary-panel">
            <div className="pd-primary-explode">
              <div className="pd-panel-heading">
                <h2>爆炸与镜头</h2>
                {previewing && <span>预览已锁定</span>}
              </div>
              {previewing && (
                <div className="pd-lock">
                  <p>正在查看序列帧，镜头与爆炸控件暂时锁定。</p>
                  <div className="pd-lock-actions">
                    <button
                      type="button"
                      onClick={adoptPreviewFrame}
                      disabled={!draft.keyframes.length || exporting}
                    >
                      以当前帧继续编辑
                    </button>
                    <button type="button" onClick={returnToEdit} disabled={exporting}>
                      返回编辑
                    </button>
                  </div>
                </div>
              )}
              <label className="pd-range pd-explode-range">
                <span>爆炸程度</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round(draft.explode * 100)}
                  aria-label="爆炸程度"
                  disabled={stageBlocked}
                  onChange={(event) => {
                    const explode = Number(event.currentTarget.value) / 100;
                    setDraft((current) => ({ ...current, explode }));
                  }}
                />
                <output>{Math.round(draft.explode * 100)}%</output>
              </label>
            </div>
            <div className="pd-camera-settings">
              <p className="pd-subheading">镜头视角</p>
              <label className="pd-range">
                <span>水平环绕</span>
                <input
                  type="range"
                  min={-180}
                  max={180}
                  step={1}
                  value={Math.round(draft.view.yaw)}
                  aria-label="水平环绕"
                  disabled={stageBlocked}
                  onChange={(event) => updateView({ yaw: Number(event.currentTarget.value) })}
                />
                <output>{Math.round(draft.view.yaw)}°</output>
              </label>
              <label className="pd-range">
                <span>俯仰角度</span>
                <input
                  type="range"
                  min={MIN_PITCH}
                  max={MAX_PITCH}
                  step={1}
                  value={Math.round(draft.view.pitch)}
                  aria-label="俯仰角度"
                  disabled={stageBlocked}
                  onChange={(event) => updateView({ pitch: Number(event.currentTarget.value) })}
                />
                <output>{Math.round(draft.view.pitch)}°</output>
              </label>
              <label className="pd-range">
                <span>镜头距离</span>
                <input
                  type="range"
                  min={MIN_DISTANCE}
                  max={MAX_DISTANCE}
                  step={0.1}
                  value={Number(draft.view.distance.toFixed(1))}
                  aria-label="镜头距离"
                  disabled={stageBlocked}
                  onChange={(event) => updateView({ distance: Number(event.currentTarget.value) })}
                />
                <output>{draft.view.distance.toFixed(1)}×</output>
              </label>
              <button
                type="button"
                className="pd-reset"
                onClick={resetView}
                disabled={stageBlocked}
              >
                <RotateCcw size={14} aria-hidden="true" /> 重置镜头
              </button>
            </div>
          </section>
        </aside>

        <section className="pd-stage-block" aria-label="3D 舞台">
          <div
            className="pd-stage"
            role="group"
            tabIndex={0}
            onKeyDown={handleStageKey}
            aria-label="3D 舞台，可拖动旋转，方向键环绕，加减号缩放"
          >
            <canvas
              ref={canvasRef}
              className="pd-canvas"
              aria-label="产品 3D 预览"
              onPointerDown={beginOrbit}
              onPointerMove={moveOrbit}
              onPointerUp={endOrbit}
              onPointerCancel={endOrbit}
            />
            {stageState === 'checking' && (
              <p className="pd-stage-note" role="status">
                正在准备 3D 舞台…
              </p>
            )}
            {stageState === 'unsupported' && (
              <div className="pd-stage-message" role="alert">
                <CircleAlert size={28} aria-hidden="true" />
                <h2>无法启动 3D 舞台</h2>
                <p>
                  当前浏览器没有提供 WebGL。3D
                  预览、静帧和动画导出暂不可用，但导入的模型数据仍会保存在场景中。请换用支持 WebGL
                  的浏览器打开。
                </p>
              </div>
            )}
            {stageState === 'ready' && parsed.error && (
              <div className="pd-stage-message" role="alert">
                <CircleAlert size={28} aria-hidden="true" />
                <h2>模型无法显示</h2>
                <p>{parsed.error}</p>
              </div>
            )}
            {stageState === 'ready' && !parsed.error && !model && (
              <div className="pd-stage-message pd-stage-empty">
                <Boxes size={30} aria-hidden="true" />
                <h2>舞台还没有模型</h2>
                <p>导入本地 OBJ，或先载入内建样例体验爆炸视图和关键帧。</p>
                <button type="button" onClick={loadSample}>
                  载入内建样例
                </button>
              </div>
            )}
            {stageState === 'ready' && model && (
              <div className="pd-stage-readout" aria-hidden="true">
                <span>{previewing ? `序列 ${visiblePlayhead.toFixed(1)}s` : '编辑视图'}</span>
                <span>爆炸 {Math.round(displayExplode * 100)}%</span>
              </div>
            )}
          </div>
          <div className="pd-stage-bar">
            <p className="pd-stage-help">拖动环绕 · 滚轮缩放 · 方向键微调 · 加减号缩放</p>
            <button
              type="button"
              className="pd-fit"
              onClick={fitStage}
              disabled={fitDisabled}
              title={fitTitle}
            >
              <Scan size={15} aria-hidden="true" /> 适应画面
            </button>
          </div>
        </section>

        <section className="pd-timeline" aria-label="动画序列">
          <div className="pd-timeline-head">
            <div>
              <h2>动画序列</h2>
              <p role="status">
                {draft.keyframes.length
                  ? `已记录 ${draft.keyframes.length} / ${MAX_KEYFRAMES} 个关键帧`
                  : '尚未添加关键帧'}
              </p>
            </div>
            <div className="pd-playback">
              <button
                type="button"
                className="pd-play"
                onClick={togglePlay}
                disabled={draft.keyframes.length < 2 || exporting}
              >
                {playing ? (
                  <Pause size={15} aria-hidden="true" />
                ) : (
                  <Play size={15} aria-hidden="true" />
                )}
                {playing ? '暂停' : previewing ? '继续播放' : '播放序列'}
              </button>
              {previewing && !exporting && (
                <button type="button" onClick={returnToEdit}>
                  返回编辑
                </button>
              )}
            </div>
          </div>

          <div className="pd-timeline-controls">
            <label className="pd-range pd-range-wide">
              <span>预览时间</span>
              <input
                type="range"
                min={0}
                max={draft.duration}
                step={0.05}
                value={visiblePlayhead}
                aria-label="预览时间"
                disabled={!draft.keyframes.length || exporting}
                onChange={(event) => seek(Number(event.currentTarget.value))}
              />
              <output>{visiblePlayhead.toFixed(1)} 秒</output>
            </label>
            <label className="pd-range pd-range-wide">
              <span>序列时长</span>
              <input
                type="range"
                min={minDuration}
                max={MAX_DURATION}
                step={0.5}
                value={draft.duration}
                aria-label="序列时长"
                disabled={exporting}
                onChange={(event) => changeDuration(Number(event.currentTarget.value))}
              />
              <output>{draft.duration.toFixed(1)} 秒</output>
            </label>
          </div>

          <div className="pd-capture">
            <label className="pd-range pd-range-wide">
              <span>记录位置</span>
              <input
                type="range"
                min={0}
                max={draft.duration}
                step={0.1}
                value={visibleCaptureTime}
                aria-label="关键帧时间"
                disabled={stageBlocked}
                onChange={(event) => setCaptureTime(Number(event.currentTarget.value))}
              />
              <output>{visibleCaptureTime.toFixed(1)} 秒</output>
            </label>
            <button type="button" onClick={addKeyframe} disabled={!canAddKeyframe}>
              <Plus size={15} aria-hidden="true" /> 添加关键帧
            </button>
          </div>

          {!draft.keyframes.length ? (
            <div className="pd-empty">
              <p>还没有关键帧。调整爆炸程度和镜头后，在记录位置添加第一帧。</p>
            </div>
          ) : (
            <ol className="pd-keys">
              {draft.keyframes.map((frame) => {
                const current = previewing && Math.abs(playhead - frame.time) < 0.05;
                return (
                  <li key={frame.time} className={current ? 'is-current' : undefined}>
                    <button
                      type="button"
                      className="pd-key-seek"
                      aria-label={`跳转到 ${frame.time.toFixed(1)} 秒关键帧`}
                      onClick={() => seek(frame.time)}
                      disabled={exporting}
                    >
                      <strong>{frame.time.toFixed(1)}s</strong>
                      <span>
                        爆炸 {Math.round(frame.explode * 100)}% · 方位 {Math.round(frame.yaw)}° ·
                        距离 {frame.distance.toFixed(1)}×
                      </span>
                    </button>
                    <button
                      type="button"
                      className="pd-key-delete"
                      aria-label={`删除 ${frame.time.toFixed(1)} 秒关键帧`}
                      onClick={() => removeKeyframe(frame.time)}
                      disabled={exporting}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ol>
          )}

          {draft.keyframes.length === 1 && (
            <p className="pd-hint">再添加 1 个关键帧即可播放或导出动画。</p>
          )}
          {!animationFormat && (
            <p className="pd-hint">当前浏览器不支持画布视频录制，仍可播放序列与导出 PNG 静帧。</p>
          )}
          {exporting && (
            <p className="pd-notice" role="status">
              正在录制动画，请保持窗口可见；序列结束时会自动保存文件。
            </p>
          )}
        </section>
      </div>
    </>
  );
}
