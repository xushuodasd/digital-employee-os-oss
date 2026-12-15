import {
  Camera,
  CameraOff,
  Download,
  Hand,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  TreePine,
} from 'lucide-react';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import { DwellDetector, locateHand, type GesturePoint } from './gesture';
import { gestureTreeAppId } from './manifest';
import {
  baubleColor,
  clampCursor,
  clampPoint,
  decorationAt,
  DECORATION_KINDS,
  DECORATION_LABELS,
  decodeTreeLayout,
  frameToTree,
  INITIAL_CURSOR,
  insideTree,
  MAX_DECORATIONS,
  MAX_LAYOUT_NAME,
  newDecoration,
  reviewLayout,
  TREE_HEIGHT,
  TREE_TIERS,
  TREE_WIDTH,
  treeTierPoints,
  type Decoration,
  type DecorationKind,
  type LayoutDraft,
  type NormalizedPoint,
  type TreeLayout,
} from './tree';
import { treeDocument, treeFileName } from './treeDocument';
import './gesture-tree.css';

type TreeState = ReturnType<typeof useOfficialAppState<TreeLayout>>;
type CameraStatus = 'off' | 'requesting' | 'live';

const CAMERA_INTERVAL_MS = 140;
const FRAME_WIDTH = 48;
const FRAME_HEIGHT = 36;
const DWELL_RING = 2 * Math.PI * 21;

function cameraFailureText(error: unknown) {
  const name =
    error && typeof error === 'object' && 'name' in error ? String(error.name) : 'UnknownError';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return '相机权限被拒绝。可继续用键盘和鼠标装饰。';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '未找到可用相机。可继续用键盘和鼠标装饰。';
  }
  return '无法开启相机。可继续用键盘和鼠标装饰。';
}

export default function App() {
  const state = useOfficialAppState(gestureTreeAppId, decodeTreeLayout);
  return (
    <div className="tree-app">
      {state.data && state.scopeKey !== null ? (
        <TreeEditor key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <div className="tree-start">
          <TreePine size={30} aria-hidden="true" />
          <h1>手势交互圣诞树</h1>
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
                ? '当前账号无法访问圣诞树布局。'
                : '正在加载已保存的布局。'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function TreeEditor({ initial, state }: { initial: TreeLayout; state: TreeState }) {
  const [draft, setDraft] = useState<LayoutDraft>(() => ({
    name: initial.name,
    items: initial.items,
  }));
  const [selectedKind, setSelectedKind] = useState<DecorationKind>('bauble');
  const [cursor, setCursor] = useState<NormalizedPoint>(INITIAL_CURSOR);
  const [notice, setNotice] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [reloaded, setReloaded] = useState(false);
  const [cameraStatus, setCameraStatus] = useState<CameraStatus>('off');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [gestureNotice, setGestureNotice] = useState<string | null>(null);
  const [dwellProgress, setDwellProgress] = useState(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mountedRef = useRef(true);
  const placeAtRef = useRef<(point: NormalizedPoint) => boolean>(() => false);
  const helpId = useId();
  const validationId = useId();

  const review = reviewLayout(draft);
  const busy = state.status === 'loading' || state.status === 'saving';
  const showValidation = attempted && !!review.error;
  const currentSaved =
    !!state.revision &&
    !review.error &&
    JSON.stringify(review.layout) === JSON.stringify(state.data);
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const cursorOnTree = insideTree(cursor);
  const empty = draft.items.length === 0;
  const stageNote = notice
    ? notice
    : !cursorOnTree
      ? '光标在树冠外，请先移动到树冠范围内再放置。'
      : empty
        ? '圣诞树还是空的。选择一种挂饰，点击树冠或按 Enter 挂上第一件装饰。'
        : '方向键移动光标，Enter 放置，Delete 移除；也可以直接点击树冠和挂饰。';

  function placeAt(point: NormalizedPoint): boolean {
    const target = clampPoint(point);
    if (draft.items.length >= MAX_DECORATIONS) {
      setNotice(`最多可放置 ${MAX_DECORATIONS} 件挂饰。`);
      return false;
    }
    if (!insideTree(target)) {
      setNotice('光标不在树冠上，请移到树冠范围内再放置。');
      return false;
    }
    setDraft((previous) => ({
      ...previous,
      items: [...previous.items, newDecoration(selectedKind, target)],
    }));
    setNotice(`已放置${DECORATION_LABELS[selectedKind]}。`);
    return true;
  }

  useLayoutEffect(() => {
    placeAtRef.current = placeAt;
  });

  function removeDecoration(item: Decoration) {
    setDraft((previous) => ({
      ...previous,
      items: previous.items.filter((entry) => entry.id !== item.id),
    }));
    setNotice(`已移除${DECORATION_LABELS[item.kind]}。`);
  }

  function removeAtCursor() {
    const hit = decorationAt(draft.items, cursor);
    if (!hit) {
      setNotice('光标附近没有可移除的挂饰。');
      return;
    }
    removeDecoration(hit);
  }

  function handleStageClick(event: MouseEvent<HTMLDivElement>) {
    event.currentTarget.focus();
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const point = clampPoint({
      x: (event.clientX - bounds.left) / bounds.width,
      y: (event.clientY - bounds.top) / bounds.height,
    });
    setCursor(point);
    const hit = decorationAt(draft.items, point);
    if (hit) {
      removeDecoration(hit);
      return;
    }
    placeAt(point);
  }

  function handleStageKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 0.06 : 0.025;
    let moved: NormalizedPoint | null = null;
    if (event.key === 'ArrowLeft') moved = { x: cursor.x - step, y: cursor.y };
    else if (event.key === 'ArrowRight') moved = { x: cursor.x + step, y: cursor.y };
    else if (event.key === 'ArrowUp') moved = { x: cursor.x, y: cursor.y - step };
    else if (event.key === 'ArrowDown') moved = { x: cursor.x, y: cursor.y + step };
    else if (event.key === 'Home') moved = INITIAL_CURSOR;
    if (moved) {
      event.preventDefault();
      setCursor(clampCursor(moved));
      setNotice(null);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      placeAt(cursor);
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      removeAtCursor();
    }
  }

  function submit() {
    setAttempted(true);
    if (review.error) return;
    setReloaded(false);
    void state.save(review.layout);
  }

  function exportTree() {
    setAttempted(true);
    if (review.error) return;
    saveBlobDownload(
      new Blob([treeDocument(review.layout)], { type: 'image/svg+xml;charset=utf-8' }),
      treeFileName(review.layout.name),
    );
  }

  async function reloadVersion() {
    setReloaded((await state.reload()) !== null);
  }

  function adoptSaved() {
    if (state.data) setDraft({ name: state.data.name, items: state.data.items });
    setAttempted(false);
    setReloaded(false);
    setNotice('已采用服务器上的布局。');
  }

  function stopCamera() {
    const stream = streamRef.current;
    streamRef.current = null;
    stream?.getTracks().forEach((track) => track.stop());
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraStatus('off');
    setDwellProgress(0);
    setGestureNotice(null);
  }

  function handleTrackEnded() {
    setCameraError('相机画面已结束。可继续用键盘和鼠标装饰。');
    stopCamera();
  }

  async function startCamera() {
    if (cameraStatus !== 'off') return;
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('当前环境不支持相机手势。可继续用键盘和鼠标装饰。');
      setGestureNotice(null);
      return;
    }
    setCameraStatus('requesting');
    setGestureNotice('正在请求相机权限…');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      if (!mountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      for (const track of stream.getTracks()) {
        track.addEventListener('ended', handleTrackEnded);
      }
      setCameraStatus('live');
      setGestureNotice('将手放在画面中央并保持光线充足；光标会跟随手掌，保持不动约 1 秒即可放置。');
    } catch (error) {
      if (!mountedRef.current) return;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      setCameraStatus('off');
      setCameraError(cameraFailureText(error));
      setGestureNotice(null);
    }
  }

  useEffect(() => {
    if (cameraStatus !== 'live') return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const stream = streamRef.current;
    if (!video || !canvas || !stream) return;
    video.srcObject = stream;
    try {
      const playback = video.play();
      if (playback) void playback.catch(() => undefined);
    } catch {
      // The live preview may be blocked; analysis simply waits for frames.
    }
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const dwell = new DwellDetector();
    let sawHand = false;
    let armed = true;
    let stopped = false;
    const timer = window.setInterval(() => {
      if (stopped || !context || video.readyState < 2) return;
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const frame = context.getImageData(0, 0, canvas.width, canvas.height);
      const hand = locateHand(frame);
      if (!hand) {
        setDwellProgress(0);
        if (sawHand) {
          sawHand = false;
          armed = true;
          dwell.reset();
          setGestureNotice('未检测到手部，请将手放在画面中央。');
        }
        return;
      }
      sawHand = true;
      const mirrored: GesturePoint = { ...hand, x: 1 - hand.x };
      const point = frameToTree(mirrored);
      setCursor(point);
      const fired = dwell.sample(mirrored, performance.now());
      setDwellProgress(dwell.progress);
      if (fired) {
        if (!armed) return;
        const placed = placeAtRef.current(point);
        if (placed) armed = false;
        setGestureNotice(
          placed
            ? '已通过手势放置挂饰，移开手后可继续。'
            : '手势光标不在树冠上，请移动手掌到树冠后再停留。',
        );
      }
    }, CAMERA_INTERVAL_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [cameraStatus]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };
  }, []);

  return (
    <>
      <header className="tree-toolbar">
        <div className="tree-toolbar-title">
          <TreePine size={25} aria-hidden="true" />
          <div>
            <h1>手势交互圣诞树</h1>
            <p role="status">
              {state.status === 'saving'
                ? '正在保存…'
                : state.status === 'loading'
                  ? '正在加载…'
                  : currentSaved
                    ? '布局已保存'
                    : '有未保存的编辑'}
            </p>
          </div>
        </div>
        <div className="tree-toolbar-actions">
          <button type="button" onClick={exportTree}>
            <Download size={15} aria-hidden="true" /> 导出 SVG
          </button>
          <button
            type="button"
            className="tree-save"
            disabled={busy || needsReload || currentSaved}
            onClick={submit}
          >
            <Save size={15} aria-hidden="true" /> 保存布局
          </button>
        </div>
      </header>

      <div className="tree-layout">
        <aside className="tree-panel tree-primary" aria-label="装饰工具">
          {state.error && (
            <div role="alert" className="tree-alert">
              <p>{state.error.message}</p>
              {needsReload && (
                <button type="button" onClick={() => void reloadVersion()}>
                  <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
                </button>
              )}
            </div>
          )}
          {reloaded && (
            <div className="tree-reloaded">
              <p role="status">已加载最新版本，当前编辑已保留。</p>
              <button type="button" onClick={adoptSaved}>
                采用已保存的布局
              </button>
            </div>
          )}
          {showValidation && review.error && (
            <p role="alert" className="tree-alert" id={validationId}>
              {review.error}
            </p>
          )}

          <div className="tree-controls">
            <section className="tree-card">
              <div className="tree-card-heading">
                <h2>选择挂饰</h2>
                <span>{DECORATION_LABELS[selectedKind]}</span>
              </div>
              <div className="tree-palette" role="group" aria-label="选择挂饰">
                {DECORATION_KINDS.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={selectedKind === kind}
                    onClick={() => setSelectedKind(kind)}
                  >
                    <DecorationGlyph kind={kind} />
                    <span>{DECORATION_LABELS[kind]}</span>
                  </button>
                ))}
              </div>
            </section>

            <section className="tree-card tree-camera">
              <div className="tree-card-heading">
                <h2>
                  <Hand size={16} aria-hidden="true" /> 相机手势
                </h2>
                <span className="tree-privacy">
                  <ShieldCheck size={13} aria-hidden="true" /> 仅本机处理
                </span>
              </div>
              {cameraStatus === 'live' ? (
                <div className="tree-camera-live">
                  <video
                    ref={videoRef}
                    className="tree-camera-video"
                    aria-label="相机预览（仅本机处理）"
                    muted
                    playsInline
                    autoPlay
                  />
                  <canvas
                    ref={canvasRef}
                    className="tree-camera-canvas"
                    width={FRAME_WIDTH}
                    height={FRAME_HEIGHT}
                    aria-hidden="true"
                  />
                  <div
                    className="tree-dwell"
                    role="progressbar"
                    aria-label="手势停留进度"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(dwellProgress * 100)}
                  >
                    <span style={{ width: `${Math.round(dwellProgress * 100)}%` }} />
                  </div>
                  <p className="tree-gesture-status" role="status">
                    {gestureNotice ?? '正在等待手部画面…'}
                  </p>
                  <button type="button" onClick={stopCamera}>
                    <CameraOff size={15} aria-hidden="true" /> 停止相机
                  </button>
                </div>
              ) : (
                <>
                  <p className="tree-camera-intro">
                    开启后浏览器会请求相机权限。画面只在本机分析，不会上传、截图或保存。
                  </p>
                  <button
                    type="button"
                    className="tree-camera-start"
                    disabled={cameraStatus === 'requesting'}
                    onClick={() => void startCamera()}
                  >
                    <Camera size={15} aria-hidden="true" />
                    {cameraStatus === 'requesting' ? '正在请求相机权限…' : '开启相机手势'}
                  </button>
                  {cameraError && (
                    <p className="tree-camera-error" role="alert">
                      {cameraError}
                    </p>
                  )}
                </>
              )}
            </section>
          </div>
        </aside>

        <section className="tree-stage-panel" aria-label="装饰画布">
          <div className="tree-stage-heading">
            <h2>装饰画布</h2>
            <p>
              {draft.items.length}/{MAX_DECORATIONS} 件挂饰
            </p>
          </div>
          <div
            className="tree-stage"
            role="application"
            aria-label="圣诞树画布"
            aria-describedby={helpId}
            tabIndex={0}
            onClick={handleStageClick}
            onKeyDown={handleStageKeyDown}
          >
            <svg
              className="tree-svg"
              viewBox={`0 0 ${TREE_WIDTH} ${TREE_HEIGHT}`}
              aria-hidden="true"
              focusable="false"
            >
              <defs>
                <linearGradient id="tree-canopy-live" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="#2f8a66" />
                  <stop offset="1" stopColor="#0c3a2c" />
                </linearGradient>
                <radialGradient id="tree-sky-live" cx="0.5" cy="0.35" r="0.75">
                  <stop offset="0" stopColor="#17453a" />
                  <stop offset="1" stopColor="#071714" />
                </radialGradient>
                <linearGradient id="tree-trunk-live" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0" stopColor="#543a23" />
                  <stop offset="1" stopColor="#7a5735" />
                </linearGradient>
              </defs>
              <rect width={TREE_WIDTH} height={TREE_HEIGHT} fill="url(#tree-sky-live)" />
              {Array.from({ length: 26 }, (_, index) => (
                <circle
                  key={index}
                  cx={((index * 67) % 400) + 10}
                  cy={((index * 89) % 510) + 16}
                  r={index % 3 === 0 ? 1.5 : 0.9}
                  fill="#e9f6ef"
                  opacity={0.12 + (index % 4) * 0.04}
                />
              ))}
              <ellipse cx="210" cy="500" rx="168" ry="27" fill="#d9efe4" opacity="0.07" />
              <rect x="192" y="436" width="36" height="62" rx="8" fill="url(#tree-trunk-live)" />
              {[...TREE_TIERS].reverse().map((tier, index) => (
                <polygon
                  key={index}
                  points={treeTierPoints(tier)}
                  fill="url(#tree-canopy-live)"
                  stroke="#8fcbb0"
                  strokeOpacity="0.35"
                  strokeWidth="1.4"
                />
              ))}
              <path
                d="M210 76 C160 120 260 160 210 205 C150 260 270 300 210 355 C145 410 275 430 210 465"
                fill="none"
                stroke="#f0cf7b"
                strokeOpacity="0.45"
                strokeWidth="2"
                strokeDasharray="1 12"
                strokeLinecap="round"
              />
              {draft.items.map((item) => (
                <g
                  key={item.id}
                  className="tree-decoration"
                  transform={`translate(${(item.x / 1000) * TREE_WIDTH} ${(item.y / 1000) * TREE_HEIGHT})`}
                  data-kind={item.kind}
                >
                  <DecorationShape kind={item.kind} color={baubleColor(item)} />
                </g>
              ))}
              <g
                className={cursorOnTree ? 'tree-cursor' : 'tree-cursor tree-cursor-outside'}
                transform={`translate(${cursor.x * TREE_WIDTH} ${cursor.y * TREE_HEIGHT})`}
              >
                <circle
                  className="tree-cursor-dwell"
                  r="21"
                  fill="none"
                  stroke="#f0cf7b"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeDasharray={DWELL_RING}
                  strokeDashoffset={DWELL_RING * (1 - dwellProgress)}
                  transform="rotate(-90)"
                  opacity={dwellProgress > 0 ? 0.95 : 0}
                />
                <circle
                  r="13"
                  fill="#071714"
                  fillOpacity="0.35"
                  stroke="#f6e7c8"
                  strokeWidth="1.5"
                  strokeDasharray="4 4"
                />
                <circle r="2.6" fill="#f6e7c8" />
                <path
                  d="M-23 0 H-17 M17 0 H23 M0 -23 V-17 M0 17 V23"
                  stroke="#f6e7c8"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </g>
            </svg>
          </div>
          <p className="tree-stage-note" id={helpId} role="status">
            {stageNote}
          </p>
        </section>

        <aside className="tree-panel tree-secondary" aria-label="布局与已挂饰品">
          <section className="tree-card">
            <label className="tree-name">
              <span>布局名称</span>
              <input
                value={draft.name}
                maxLength={MAX_LAYOUT_NAME}
                autoComplete="off"
                aria-invalid={showValidation || undefined}
                aria-describedby={showValidation ? validationId : undefined}
                onChange={(event) => {
                  const name = event.currentTarget.value;
                  setDraft((previous) => ({ ...previous, name }));
                  setNotice(null);
                }}
              />
            </label>
          </section>

          <section className="tree-card">
            <h2>键盘与鼠标</h2>
            <ul className="tree-keys">
              <li>
                <kbd>方向键</kbd>
                <span>移动画布光标，Shift 加速</span>
              </li>
              <li>
                <kbd>Enter</kbd>
                <span>在光标处放置所选挂饰</span>
              </li>
              <li>
                <kbd>Delete</kbd>
                <span>移除光标附近的挂饰</span>
              </li>
              <li>
                <kbd>点击</kbd>
                <span>点击树冠放置，点击挂饰移除</span>
              </li>
            </ul>
          </section>

          <section className="tree-card">
            <div className="tree-card-heading">
              <h2>已挂挂饰</h2>
              <span>
                {draft.items.length}/{MAX_DECORATIONS}
              </span>
            </div>
            {empty ? (
              <p className="tree-placed-empty">
                还没有挂饰。选择一种挂饰后点击树冠，让这棵树亮起来。
              </p>
            ) : (
              <ul className="tree-placed">
                {draft.items.map((item) => (
                  <li key={item.id}>
                    <DecorationGlyph kind={item.kind} />
                    <span>{DECORATION_LABELS[item.kind]}</span>
                    <button
                      type="button"
                      aria-label={`移除${DECORATION_LABELS[item.kind]}`}
                      title="移除"
                      onClick={() => removeDecoration(item)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </>
  );
}

function DecorationGlyph({ kind }: { kind: DecorationKind }) {
  return (
    <svg className="tree-glyph" viewBox="-20 -20 40 40" aria-hidden="true" focusable="false">
      <DecorationShape kind={kind} color={kind === 'bauble' ? '#d9646d' : undefined} />
    </svg>
  );
}

function DecorationShape({ kind, color }: { kind: DecorationKind; color?: string }) {
  switch (kind) {
    case 'bauble':
      return (
        <g>
          <circle r="11" fill={color ?? '#d9646d'} stroke="#f6e7c8" strokeWidth="1.4" />
          <path
            d="M-4 -13 Q0 -16 4 -13"
            fill="none"
            stroke="#d9c089"
            strokeWidth="3"
            strokeLinecap="round"
          />
          <circle cx="-4" cy="-4" r="2.6" fill="#ffffff" opacity="0.55" />
        </g>
      );
    case 'bell':
      return (
        <g>
          <path
            d="M-10 8 L-7 -2 Q0 -13 7 -2 L10 8 Z"
            fill="#e3b957"
            stroke="#8a5a14"
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
          <rect x="-3" y="-13" width="6" height="4" rx="2" fill="#8a5a14" />
          <circle cy="11" r="2.4" fill="#8a5a14" />
        </g>
      );
    case 'candy':
      return (
        <g fill="none" strokeLinecap="round">
          <path d="M-7 13 Q-7 -8 8 -8" stroke="#c73f4d" strokeWidth="7" />
          <path d="M-7 13 Q-7 -8 8 -8" stroke="#fff4e4" strokeWidth="3" strokeDasharray="3 4" />
        </g>
      );
    case 'snowflake':
      return (
        <g fill="none" stroke="#bfe6f5" strokeWidth="2.2" strokeLinecap="round">
          <path d="M0 -14 V14 M-12 -7 L12 7 M-12 7 L12 -7" />
          <path d="M-3 -9 L0 -12 L3 -9 M-3 9 L0 12 L3 9" />
          <path d="M-9 -3 L-12 0 L-9 3 M9 -3 L12 0 L9 3" />
        </g>
      );
    case 'star':
      return (
        <polygon
          points="0,-14 4,-4 15,-3 6,4 9,15 0,8 -9,15 -6,4 -15,-3 -4,-4"
          fill="#f1c65a"
          stroke="#8a5a14"
          strokeWidth="1"
          strokeLinejoin="round"
        />
      );
    case 'gift':
      return (
        <g>
          <path d="M0 -6 Q-10 -12 -6 -16 Q-1 -17 0 -6 Q1 -17 6 -16 Q10 -12 0 -6" fill="#e3b957" />
          <rect
            x="-10"
            y="-6"
            width="20"
            height="17"
            rx="2"
            fill="#c94f59"
            stroke="#f6e7c8"
            strokeWidth="1"
          />
          <rect x="-2.4" y="-6" width="4.8" height="17" fill="#e3b957" />
          <rect x="-10" y="-2" width="20" height="4.5" fill="#e3b957" />
        </g>
      );
    case 'light':
      return (
        <g>
          <circle r="11" fill="#ffd98a" opacity="0.24" />
          <path
            d="M0 -14 Q7 -9 4 -1 Q2 4 0 5 Q-2 4 -4 -1 Q-7 -9 0 -14 Z"
            fill="#ffd98a"
            stroke="#c8942f"
            strokeWidth="1"
          />
          <rect x="-3" y="5" width="6" height="4" rx="1" fill="#6f5a2a" />
          <path d="M0 9 V14" stroke="#6f5a2a" strokeWidth="1.4" strokeLinecap="round" />
        </g>
      );
  }
}
