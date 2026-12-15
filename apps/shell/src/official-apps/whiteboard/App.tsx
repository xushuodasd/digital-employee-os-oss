import {
  CircleAlert,
  Download,
  Link2,
  MousePointer2,
  Pencil,
  PenTool,
  Redo2,
  RefreshCw,
  RotateCcw,
  Save,
  Square,
  StickyNote,
  Trash2,
  Undo2,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { api, ApiError, type ApiCollaborationRoom } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useOfficialAppState } from '../useOfficialAppState';
import BoardCanvas, { type WhiteboardTool } from './BoardCanvas';
import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  BOARD_VERSION,
  decodeBoard,
  decodePreferences,
  decodeRoomBoard,
  elementLabel,
  HISTORY_LIMIT,
  MAX_BOARD_TITLE,
  MAX_CONNECTIONS,
  MAX_ELEMENT_TEXT,
  MAX_ELEMENTS,
  MAX_TOTAL_POINTS,
  newBoardElement,
  newConnection,
  newStroke,
  NOTE_SWATCHES,
  NODE_SWATCHES,
  prepareBoardForSave,
  STROKE_SWATCHES,
  boardToSvg,
  clamp,
  compareBoards,
  type Board,
  type BoardConnection,
  type PaletteColor,
  type WhiteboardPreferences,
  whiteboardFileName,
  type Point,
} from './board';
import { whiteboardAppId } from './manifest';
import './whiteboard.css';

type RoomBoardPayload = { revision: number; data: Record<string, unknown> };

/**
 * The room whiteboard methods are landing with the collaboration backend.
 * Calling through this alias keeps this app type-checkable on the current base
 * without changing the shared API client. At integration the methods resolve
 * on the same client object.
 */
type RoomWhiteboardApi = {
  getRoomWhiteboard(
    token: string,
    orgId: string,
    roomId: string,
    signal?: AbortSignal,
  ): Promise<RoomBoardPayload>;
  saveRoomWhiteboard(
    token: string,
    orgId: string,
    roomId: string,
    input: { revision: number; data: Record<string, unknown> },
    signal?: AbortSignal,
  ): Promise<RoomBoardPayload>;
};

const roomApi = api as typeof api & RoomWhiteboardApi;
const POLL_INTERVAL_MS = 5_000;

type Notice = { tone: 'success' | 'error' | 'info'; text: string };
type ConflictSnapshot = { revision: number; board: Board };
type Phase = 'loading' | 'ready' | 'conflict' | 'error';

const TOOLS: Array<{
  id: WhiteboardTool;
  label: string;
  icon: LucideIcon;
  title: string;
}> = [
  { id: 'select', label: '选择', icon: MousePointer2, title: '选择并移动内容' },
  { id: 'pen', label: '画笔', icon: Pencil, title: '自由绘制' },
  { id: 'note', label: '便签', icon: StickyNote, title: '添加便签' },
  { id: 'node', label: '节点', icon: Square, title: '添加节点' },
  { id: 'connect', label: '连线', icon: Link2, title: '连接两个便签或节点' },
];

export default function App() {
  // Board documents are room-shared and use the collaboration-room API below.
  // Personal state only remembers the last opened room for this account.
  const preferencesState = useOfficialAppState(whiteboardAppId, decodePreferences);
  const sessionStatus = useSessionStore((state) => state.status);
  const token = useSessionStore((state) => state.token);
  const user = useSessionStore((state) => state.user);
  // scopeSequence starts at 1. Using 1 while preferences load avoids a needless
  // remount of an in-progress board; later personal scopes still reset the editor.
  const scopeKey = preferencesState.scopeKey ?? 1;

  return (
    <main className="wb-app">
      <header className="wb-masthead">
        <div className="wb-brand">
          <span className="wb-brand-mark" aria-hidden="true">
            <PenTool size={21} strokeWidth={1.6} />
          </span>
          <div>
            <h1>共享白板</h1>
            <p>每个协作房间一块团队白板</p>
          </div>
        </div>
        <p className="wb-masthead-note">保存到所属房间，房间成员共同可见</p>
      </header>
      {sessionStatus === 'signedIn' && token && user ? (
        <Workspace
          key={`${user.orgId}:${user.id}:${scopeKey}`}
          token={token}
          orgId={user.orgId}
          preferences={preferencesState.data}
          canSavePreferences={
            preferencesState.status === 'ready' || preferencesState.status === 'saving'
          }
          savePreferences={preferencesState.save}
        />
      ) : (
        <div className="wb-gate" role="status">
          <Users size={30} strokeWidth={1.4} aria-hidden="true" />
          <h2>登录后打开房间白板</h2>
          <p>
            {sessionStatus === 'checking'
              ? '正在核对登录状态…'
              : '共享白板按协作房间授权，登录并加入房间后即可查看和编辑。'}
          </p>
        </div>
      )}
    </main>
  );
}

function Workspace({
  token,
  orgId,
  preferences,
  canSavePreferences,
  savePreferences,
}: {
  token: string;
  orgId: string;
  preferences: WhiteboardPreferences | null;
  canSavePreferences: boolean;
  savePreferences: (next: WhiteboardPreferences) => Promise<boolean>;
}) {
  const [rooms, setRooms] = useState<ApiCollaborationRoom[] | null>(null);
  const [roomsError, setRoomsError] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [notice, setNotice] = useState('');
  const [attempt, setAttempt] = useState(0);
  const revokedRooms = useRef(new Set<string>());
  const choseRoom = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    setRoomsError('');
    void api
      .listCollaborationRooms(token, orgId, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setRooms(result.rooms.filter((room) => !revokedRooms.current.has(room.id)));
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setRoomsError(roomsErrorText(error));
      });
    return () => controller.abort();
  }, [token, orgId, attempt]);

  useEffect(() => {
    if (!rooms) return;
    setSelectedId((current) => {
      const currentIsAvailable = Boolean(current) && rooms.some((room) => room.id === current);
      if (choseRoom.current && currentIsAvailable) return current;
      const preferred = preferences?.lastRoomId;
      if (preferred && rooms.some((room) => room.id === preferred)) return preferred;
      if (currentIsAvailable) return current;
      return rooms[0]?.id ?? '';
    });
  }, [rooms, preferences]);

  const handleRevoked = useCallback((roomId: string, message: string) => {
    revokedRooms.current.add(roomId);
    setRooms((current) => current?.filter((room) => room.id !== roomId) ?? null);
    setSelectedId((current) => (current === roomId ? '' : current));
    setNotice(message);
    setAttempt((value) => value + 1);
  }, []);

  const selected = rooms?.find((room) => room.id === selectedId) ?? null;

  function chooseRoom(roomId: string) {
    choseRoom.current = true;
    setSelectedId(roomId);
    setNotice('');
    if (!canSavePreferences || !preferences) return;
    const next = decodePreferences({ version: BOARD_VERSION, lastRoomId: roomId });
    void savePreferences(next);
  }

  function refreshRooms() {
    revokedRooms.current.clear();
    setNotice('');
    setRooms(null);
    setAttempt((value) => value + 1);
  }

  return (
    <div className="wb-workspace">
      <aside className="wb-rooms" aria-label="协作房间">
        <div className="wb-rooms-head">
          <h2>协作房间</h2>
          <button
            type="button"
            className="wb-icon-button"
            aria-label="刷新房间列表"
            title="刷新房间列表"
            onClick={refreshRooms}
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
        </div>
        {roomsError && (
          <p className="wb-inline-error" role="alert">
            {roomsError}
            <button type="button" className="wb-link-button" onClick={refreshRooms}>
              重试
            </button>
          </p>
        )}
        {!rooms && !roomsError && (
          <p className="wb-muted" role="status">
            正在读取协作房间…
          </p>
        )}
        {rooms && rooms.length === 0 && (
          <p className="wb-muted">还没有协作房间。请先在“人机协作室”创建或加入房间。</p>
        )}
        {rooms && rooms.length > 0 && (
          <ul className="wb-room-list">
            {rooms.map((room) => (
              <li key={room.id}>
                <button
                  type="button"
                  className={selected?.id === room.id ? 'is-current' : undefined}
                  aria-current={selected?.id === room.id ? 'true' : undefined}
                  onClick={() => chooseRoom(room.id)}
                >
                  <PenTool size={15} aria-hidden="true" />
                  <span>{room.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="wb-rooms-foot">白板只保存在所选房间内。成员被移出房间后，内容会立即隐藏。</p>
      </aside>

      <section className="wb-board" aria-label="房间白板">
        {notice && (
          <p className="wb-banner is-error" role="alert">
            {notice}
          </p>
        )}
        {selected ? (
          <BoardEditor
            key={selected.id}
            room={selected}
            token={token}
            orgId={orgId}
            onRevoked={handleRevoked}
          />
        ) : rooms && rooms.length > 0 ? (
          <div className="wb-placeholder">
            <PenTool size={30} strokeWidth={1.4} aria-hidden="true" />
            <h2>选择一个协作房间</h2>
            <p>每个房间有一块独立白板，只有房间成员可以查看和保存。</p>
          </div>
        ) : rooms && rooms.length === 0 ? (
          <div className="wb-placeholder">
            <Users size={30} strokeWidth={1.4} aria-hidden="true" />
            <h2>还没有可用的白板</h2>
            <p>请先在“人机协作室”创建房间或加入一个房间，再回来共同编辑。</p>
          </div>
        ) : (
          <div className="wb-placeholder" role="status">
            <p>正在准备房间白板…</p>
          </div>
        )}
      </section>
    </div>
  );
}

function BoardEditor({
  room,
  token,
  orgId,
  onRevoked,
}: {
  room: ApiCollaborationRoom;
  token: string;
  orgId: string;
  onRevoked: (roomId: string, message: string) => void;
}) {
  const roomId = room.id;
  const conflictHeadingId = useId();
  const [board, setBoard] = useState<Board | null>(null);
  const [savedBoard, setSavedBoard] = useState<Board | null>(null);
  const [baseRevision, setBaseRevision] = useState(0);
  const [phase, setPhase] = useState<Phase>('loading');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<Notice | null>(null);
  const [conflict, setConflict] = useState<ConflictSnapshot | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tool, setTool] = useState<WhiteboardTool>('select');
  const [penColor, setPenColor] = useState<PaletteColor>(STROKE_SWATCHES[0]!.value);
  const [penWidth, setPenWidth] = useState(3);
  const [attempt, setAttempt] = useState(0);
  const [historyCount, setHistoryCount] = useState(0);
  const [futureCount, setFutureCount] = useState(0);

  const boardRef = useRef<Board | null>(null);
  const savedRef = useRef<Board | null>(null);
  const baseRef = useRef(0);
  const phaseRef = useRef<Phase>('loading');
  const savingRef = useRef(false);
  const conflictRef = useRef<ConflictSnapshot | null>(null);
  const historyRef = useRef<Board[]>([]);
  const futureRef = useRef<Board[]>([]);
  const textHistoryId = useRef<string | null>(null);
  const revokedRef = useRef(false);
  const checkingRef = useRef(false);
  const syncController = useRef<AbortController | null>(null);
  const saveController = useRef<AbortController | null>(null);
  const conflictController = useRef<AbortController | null>(null);

  function applyPhase(next: Phase) {
    phaseRef.current = next;
    setPhase(next);
  }

  function applySaving(next: boolean) {
    savingRef.current = next;
    setSaving(next);
  }

  function applyConflict(next: ConflictSnapshot | null) {
    conflictRef.current = next;
    setConflict(next);
  }

  function clearHistory() {
    historyRef.current = [];
    futureRef.current = [];
    textHistoryId.current = null;
    setHistoryCount(0);
    setFutureCount(0);
  }

  function pushHistory(snapshot: Board) {
    historyRef.current = [...historyRef.current.slice(-(HISTORY_LIMIT - 1)), snapshot];
    futureRef.current = [];
    setHistoryCount(historyRef.current.length);
    setFutureCount(0);
  }

  function updateBoard(next: Board, options?: { history?: boolean }) {
    const record = options?.history !== false;
    if (record && boardRef.current) pushHistory(boardRef.current);
    boardRef.current = next;
    setBoard(next);
    setMessage((current) => (current?.tone === 'success' ? null : current));
  }

  function revokeFor(accessMessage: string) {
    if (revokedRef.current) return;
    revokedRef.current = true;
    syncController.current?.abort();
    saveController.current?.abort();
    conflictController.current?.abort();
    boardRef.current = null;
    savedRef.current = null;
    conflictRef.current = null;
    setBoard(null);
    setSavedBoard(null);
    setConflict(null);
    setSelectedId(null);
    setShowDiff(false);
    clearHistory();
    applySaving(false);
    applyPhase('error');
    setMessage(null);
    onRevoked(roomId, accessMessage);
  }

  useEffect(() => {
    const controller = new AbortController();
    revokedRef.current = false;
    applyPhase('loading');
    setMessage(null);
    void (async () => {
      try {
        const value = await roomApi.getRoomWhiteboard(token, orgId, roomId, controller.signal);
        if (controller.signal.aborted) return;
        const loaded = decodeRoomBoard(value);
        boardRef.current = loaded.board;
        savedRef.current = loaded.board;
        baseRef.current = loaded.revision;
        setBoard(loaded.board);
        setSavedBoard(loaded.board);
        setBaseRevision(loaded.revision);
        applyConflict(null);
        setShowDiff(false);
        setSelectedId(null);
        clearHistory();
        applyPhase('ready');
      } catch (error) {
        if (controller.signal.aborted) return;
        const access = revokedMessage(error);
        if (access) {
          revokeFor(access);
          return;
        }
        applyPhase('error');
        setMessage({ tone: 'error', text: readErrorText(error) });
      }
    })();
    return () => controller.abort();
    // The editor is keyed by room; token and org changes deliberately restart the read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, orgId, roomId, attempt]);

  useEffect(
    () => () => {
      syncController.current?.abort();
      saveController.current?.abort();
      conflictController.current?.abort();
    },
    [],
  );

  async function fetchConflictSnapshot() {
    conflictController.current?.abort();
    const controller = new AbortController();
    conflictController.current = controller;
    try {
      const value = await roomApi.getRoomWhiteboard(token, orgId, roomId, controller.signal);
      if (controller.signal.aborted || revokedRef.current) return;
      const snapshot = decodeRoomBoard(value);
      applyConflict(snapshot);
      setShowDiff(false);
      applyPhase('conflict');
      setMessage({
        tone: 'error',
        text: `其他成员已保存修订 ${snapshot.revision}。你的本地修改仍保留；保存已暂停，请先对比或重新载入。`,
      });
    } catch (error) {
      if (controller.signal.aborted || revokedRef.current) return;
      const access = revokedMessage(error);
      if (access) {
        revokeFor(access);
        return;
      }
      applyConflict(null);
      applyPhase('conflict');
      setMessage({
        tone: 'error',
        text: `共享白板已被更新，但无法读取最新版本。你的本地修改仍保留。${readErrorText(error)}`,
      });
    } finally {
      if (conflictController.current === controller) conflictController.current = null;
    }
  }

  async function checkForUpdates(manual: boolean) {
    if (
      revokedRef.current ||
      savingRef.current ||
      checkingRef.current ||
      !boardRef.current ||
      phaseRef.current === 'loading' ||
      phaseRef.current === 'error'
    ) {
      return;
    }
    checkingRef.current = true;
    const controller = new AbortController();
    syncController.current = controller;
    try {
      const value = await roomApi.getRoomWhiteboard(token, orgId, roomId, controller.signal);
      if (controller.signal.aborted || revokedRef.current) return;
      const snapshot = decodeRoomBoard(value);
      if (snapshot.revision === baseRef.current) {
        if (manual) setMessage({ tone: 'info', text: '已是最新修订。' });
        return;
      }
      const clean = boardRef.current === savedRef.current && !conflictRef.current;
      if (clean) {
        boardRef.current = snapshot.board;
        savedRef.current = snapshot.board;
        baseRef.current = snapshot.revision;
        setBoard(snapshot.board);
        setSavedBoard(snapshot.board);
        setBaseRevision(snapshot.revision);
        clearHistory();
        setSelectedId(null);
        applyConflict(null);
        setShowDiff(false);
        applyPhase('ready');
        setMessage({ tone: 'info', text: '已同步其他成员的更新。' });
        return;
      }
      const prior = conflictRef.current;
      applyConflict(snapshot);
      applyPhase('conflict');
      if (!prior || prior.revision !== snapshot.revision) {
        setMessage({
          tone: 'error',
          text: `其他成员已保存修订 ${snapshot.revision}。你的本地修改仍保留；保存已暂停，请先对比或重新载入。`,
        });
      }
    } catch (error) {
      if (controller.signal.aborted || revokedRef.current) return;
      const access = revokedMessage(error);
      if (access) {
        revokeFor(access);
        return;
      }
      if (manual) {
        setMessage({
          tone: 'error',
          text: `${readErrorText(error)} 你的本地修改仍保留。`,
        });
      }
    } finally {
      checkingRef.current = false;
      if (syncController.current === controller) syncController.current = null;
    }
  }

  const checkRef = useRef(checkForUpdates);
  useEffect(() => {
    checkRef.current = checkForUpdates;
  });

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (phaseRef.current === 'loading' || phaseRef.current === 'error') return;
      void checkRef.current(false);
    }, POLL_INTERVAL_MS);
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      if (phaseRef.current === 'loading' || phaseRef.current === 'error') return;
      void checkRef.current(false);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  async function saveBoard() {
    const current = boardRef.current;
    if (!current || savingRef.current || revokedRef.current) return;
    if (phaseRef.current === 'conflict' || conflictRef.current) {
      setShowDiff(Boolean(conflictRef.current));
      setMessage({
        tone: 'error',
        text: conflictRef.current
          ? '请先对比或重新载入其他成员的新版本，再保存。'
          : '请先重新读取共享版本，再保存。',
      });
      return;
    }
    let prepared: ReturnType<typeof prepareBoardForSave>;
    try {
      prepared = prepareBoardForSave(current);
    } catch (error) {
      setMessage({
        tone: 'error',
        text: error instanceof Error ? error.message : '白板数据无法保存。',
      });
      return;
    }
    const revision = baseRef.current;
    applySaving(true);
    setMessage(null);
    const controller = new AbortController();
    saveController.current = controller;
    try {
      const value = await roomApi.saveRoomWhiteboard(
        token,
        orgId,
        roomId,
        { revision, data: prepared.data },
        controller.signal,
      );
      if (controller.signal.aborted || revokedRef.current) return;
      const result = decodeRoomBoard(value);
      baseRef.current = result.revision;
      setBaseRevision(result.revision);
      savedRef.current = result.board;
      setSavedBoard(result.board);
      if (boardRef.current === current) {
        boardRef.current = result.board;
        setBoard(result.board);
        setMessage({ tone: 'success', text: '已保存到协作房间。' });
      } else {
        setMessage({
          tone: 'success',
          text: '已保存到协作房间；保存期间的新修改还未保存。',
        });
      }
      applyConflict(null);
      setShowDiff(false);
      applyPhase('ready');
    } catch (error) {
      if (controller.signal.aborted || revokedRef.current) return;
      const access = revokedMessage(error);
      if (access) {
        revokeFor(access);
        return;
      }
      if (error instanceof ApiError && error.status === 409) {
        applyPhase('conflict');
        applyConflict(null);
        setShowDiff(false);
        setMessage({
          tone: 'error',
          text: '其他成员已保存新版本。你的本地修改仍保留；保存已暂停，请先对比或重新载入。',
        });
        await fetchConflictSnapshot();
      } else {
        applyPhase('ready');
        setMessage({
          tone: 'error',
          text: `${saveErrorText(error)} 你的修改仍保留。`,
        });
      }
    } finally {
      if (!controller.signal.aborted) applySaving(false);
      if (saveController.current === controller) saveController.current = null;
    }
  }

  function adoptShared() {
    const snapshot = conflictRef.current;
    if (!snapshot) return;
    boardRef.current = snapshot.board;
    savedRef.current = snapshot.board;
    baseRef.current = snapshot.revision;
    setBoard(snapshot.board);
    setSavedBoard(snapshot.board);
    setBaseRevision(snapshot.revision);
    applyConflict(null);
    setShowDiff(false);
    applyPhase('ready');
    setSelectedId(null);
    clearHistory();
    setMessage({ tone: 'info', text: '已重新载入共享版本，本地修改已放弃。' });
  }

  function keepLocal() {
    const snapshot = conflictRef.current;
    if (!snapshot) return;
    baseRef.current = snapshot.revision;
    setBaseRevision(snapshot.revision);
    applyConflict(null);
    setShowDiff(false);
    applyPhase('ready');
    setMessage({
      tone: 'info',
      text: '已采用最新修订作为保存基线。之后保存会以你的本地版本覆盖共享白板。',
    });
  }

  function undo() {
    if (!boardRef.current || historyRef.current.length === 0) return;
    const previous = historyRef.current[historyRef.current.length - 1]!;
    historyRef.current = historyRef.current.slice(0, -1);
    futureRef.current = [boardRef.current, ...futureRef.current].slice(0, HISTORY_LIMIT);
    boardRef.current = previous;
    setBoard(previous);
    setHistoryCount(historyRef.current.length);
    setFutureCount(futureRef.current.length);
    setMessage(null);
  }

  function redo() {
    if (!boardRef.current || futureRef.current.length === 0) return;
    const next = futureRef.current[0]!;
    futureRef.current = futureRef.current.slice(1);
    historyRef.current = [...historyRef.current.slice(-(HISTORY_LIMIT - 1)), boardRef.current];
    boardRef.current = next;
    setBoard(next);
    setHistoryCount(historyRef.current.length);
    setFutureCount(futureRef.current.length);
    setMessage(null);
  }

  function addElement(kind: 'note' | 'node', point: Point) {
    const current = boardRef.current;
    if (!current) return;
    if (current.elements.length >= MAX_ELEMENTS) {
      setMessage({ tone: 'error', text: `白板最多容纳 ${MAX_ELEMENTS} 个内容。` });
      return;
    }
    const element = newBoardElement(kind, point, current.elements.length);
    updateBoard({ ...current, elements: [...current.elements, element] });
    setSelectedId(element.id);
    setTool('select');
  }

  function commitStroke(points: Point[]) {
    const current = boardRef.current;
    if (!current) return;
    if (current.elements.length >= MAX_ELEMENTS) {
      setMessage({ tone: 'error', text: `白板最多容纳 ${MAX_ELEMENTS} 个内容。` });
      return;
    }
    const pointsUsed = current.elements.reduce(
      (total, element) => total + (element.kind === 'stroke' ? element.points.length : 0),
      0,
    );
    if (pointsUsed + points.length > MAX_TOTAL_POINTS) {
      setMessage({
        tone: 'error',
        text: `白板笔画轨迹最多 ${MAX_TOTAL_POINTS} 个点，请撤销部分笔画后再绘制。`,
      });
      return;
    }
    const stroke = newStroke(points, penColor, penWidth);
    updateBoard({ ...current, elements: [...current.elements, stroke] });
    setSelectedId(stroke.id);
  }

  function moveElement(id: string, x: number, y: number, options?: { history?: boolean }) {
    const current = boardRef.current;
    if (!current) return;
    const element = current.elements.find((candidate) => candidate.id === id);
    if (!element || element.kind === 'stroke') return;
    const nextX = clamp(x, 0, BOARD_WIDTH - element.w);
    const nextY = clamp(y, 0, BOARD_HEIGHT - element.h);
    if (nextX === element.x && nextY === element.y) return;
    updateBoard(
      {
        ...current,
        elements: current.elements.map((candidate) =>
          candidate.id === id ? { ...element, x: nextX, y: nextY } : candidate,
        ),
      },
      options,
    );
  }

  function connectElements(from: string, to: string): boolean {
    const current = boardRef.current;
    if (!current || from === to) return false;
    const elements = current.elements;
    const fromElement = elements.find((element) => element.id === from);
    const toElement = elements.find((element) => element.id === to);
    if (
      !fromElement ||
      !toElement ||
      fromElement.kind === 'stroke' ||
      toElement.kind === 'stroke'
    ) {
      setMessage({ tone: 'error', text: '只能连接便签或节点。' });
      return false;
    }
    if (current.connections.length >= MAX_CONNECTIONS) {
      setMessage({ tone: 'error', text: `白板最多容纳 ${MAX_CONNECTIONS} 条连线。` });
      return false;
    }
    const duplicate = current.connections.some(
      (connection) =>
        (connection.from === from && connection.to === to) ||
        (connection.from === to && connection.to === from),
    );
    if (duplicate) {
      setMessage({ tone: 'info', text: '这两个内容已经连接。' });
      return false;
    }
    const connection = newConnection(from, to);
    updateBoard({ ...current, connections: [...current.connections, connection] });
    setSelectedId(connection.id);
    setTool('select');
    return true;
  }

  function deleteSelected(id: string | null = selectedId) {
    const current = boardRef.current;
    if (!current || !id) return;
    const isElement = current.elements.some((element) => element.id === id);
    const next: Board = isElement
      ? {
          ...current,
          elements: current.elements.filter((element) => element.id !== id),
          connections: current.connections.filter(
            (connection) => connection.from !== id && connection.to !== id,
          ),
        }
      : {
          ...current,
          connections: current.connections.filter((connection) => connection.id !== id),
        };
    updateBoard(next);
    setSelectedId(null);
  }

  function beginTextHistory(id: string) {
    if (textHistoryId.current === id) return;
    if (boardRef.current) pushHistory(boardRef.current);
    textHistoryId.current = id;
  }

  function endTextHistory(id: string) {
    if (textHistoryId.current === id) textHistoryId.current = null;
  }

  function changeTitle(value: string) {
    const current = boardRef.current;
    if (!current) return;
    updateBoard({ ...current, title: value.slice(0, MAX_BOARD_TITLE) }, { history: false });
  }

  function changeText(id: string, value: string) {
    const current = boardRef.current;
    if (!current) return;
    updateBoard(
      {
        ...current,
        elements: current.elements.map((element) => {
          if (element.id !== id) return element;
          if (element.kind === 'note') {
            return { ...element, text: value.slice(0, MAX_ELEMENT_TEXT) };
          }
          if (element.kind === 'node') {
            return { ...element, label: value.slice(0, MAX_ELEMENT_TEXT) };
          }
          return element;
        }),
      },
      { history: false },
    );
  }

  function changeColor(id: string, color: string) {
    const current = boardRef.current;
    if (!current) return;
    updateBoard({
      ...current,
      elements: current.elements.map((element) =>
        element.id === id && element.kind !== 'stroke' ? { ...element, color } : element,
      ),
    });
  }

  function changeStrokeColor(id: string, color: string) {
    const current = boardRef.current;
    if (!current) return;
    updateBoard({
      ...current,
      elements: current.elements.map((element) =>
        element.id === id && element.kind === 'stroke' ? { ...element, color } : element,
      ),
    });
  }

  function changeStrokeWidth(id: string, width: number) {
    const current = boardRef.current;
    if (!current) return;
    updateBoard({
      ...current,
      elements: current.elements.map((element) =>
        element.id === id && element.kind === 'stroke' ? { ...element, width } : element,
      ),
    });
  }

  function exportSvg() {
    const current = boardRef.current;
    if (!current) return;
    try {
      const normalized = decodeBoard(current as unknown as Record<string, unknown>);
      const svg = boardToSvg(normalized);
      saveBlobDownload(
        new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }),
        whiteboardFileName(room.name),
      );
      setMessage({ tone: 'info', text: '已导出当前画布的 SVG 文件。' });
    } catch (error) {
      setMessage({
        tone: 'error',
        text: error instanceof Error ? error.message : '无法导出当前画布。',
      });
    }
  }

  const dirty = !!board && !!savedBoard && board !== savedBoard;
  const selectedElement = board?.elements.find((element) => element.id === selectedId) ?? null;
  const selectedConnection =
    board?.connections.find((connection) => connection.id === selectedId) ?? null;
  const differences = useMemo(
    () => (board && conflict ? compareBoards(board, conflict.board) : []),
    [board, conflict],
  );

  useEffect(() => {
    if (!board || !selectedId) return;
    const exists =
      board.elements.some((element) => element.id === selectedId) ||
      board.connections.some((connection) => connection.id === selectedId);
    if (!exists) setSelectedId(null);
  }, [board, selectedId]);

  if (revokedRef.current) return null;

  if (!board) {
    return (
      <section className="wb-board-editor" aria-label={`${room.name} 白板`}>
        <header className="wb-room-bar">
          <div>
            <span className="wb-eyebrow">协作房间</span>
            <h2>{room.name}</h2>
          </div>
        </header>
        {phase === 'loading' ? (
          <div className="wb-placeholder" role="status">
            <p>正在读取共享白板…</p>
          </div>
        ) : (
          <div className="wb-load-error" role="alert">
            <CircleAlert size={26} strokeWidth={1.5} aria-hidden="true" />
            <h3>白板未能载入</h3>
            <p>{message?.text ?? '无法读取共享白板，请重试。'}</p>
            <button
              type="button"
              className="wb-primary"
              onClick={() => setAttempt((value) => value + 1)}
            >
              <RotateCcw size={15} aria-hidden="true" />
              重新加载
            </button>
          </div>
        )}
      </section>
    );
  }

  const statusText =
    phase === 'loading'
      ? '正在读取共享白板…'
      : saving
        ? '正在保存…'
        : phase === 'conflict'
          ? '保存已暂停'
          : phase === 'error'
            ? '未连接'
            : dirty
              ? '有未保存的修改'
              : `修订 ${baseRevision} · 已同步`;
  const saveDisabled =
    saving || phase === 'loading' || phase === 'error' || phase === 'conflict' || !dirty;
  const blocked = phase === 'loading' || phase === 'error';

  const swatches: ReadonlyArray<{ value: string; name: string }> =
    selectedElement?.kind === 'note'
      ? NOTE_SWATCHES
      : selectedElement?.kind === 'node'
        ? NODE_SWATCHES
        : STROKE_SWATCHES;
  const selectedColor =
    selectedElement?.kind === 'stroke' ? selectedElement.color : (selectedElement?.color ?? '');
  const selectedText =
    selectedElement?.kind === 'note'
      ? selectedElement.text
      : selectedElement?.kind === 'node'
        ? selectedElement.label
        : '';

  return (
    <section className="wb-board-editor" aria-label={`${room.name} 白板`}>
      <header className="wb-room-bar">
        <div className="wb-room-title">
          <span className="wb-eyebrow">协作房间</span>
          <h2>{room.name}</h2>
        </div>
        <p className="wb-room-status" aria-live="polite">
          {statusText}
        </p>
        <button
          type="button"
          className="wb-secondary"
          aria-label="立即同步共享白板"
          disabled={saving || blocked}
          onClick={() => void checkForUpdates(true)}
        >
          <RefreshCw size={15} aria-hidden="true" />
          同步
        </button>
      </header>

      <div className="wb-toolbar">
        <label className="wb-title-field">
          <span>白板标题</span>
          <input
            value={board.title}
            aria-label="白板标题"
            maxLength={MAX_BOARD_TITLE}
            onFocus={() => beginTextHistory('title')}
            onBlur={() => endTextHistory('title')}
            onChange={(event) => changeTitle(event.target.value)}
          />
        </label>
        <div className="wb-tool-group" role="group" aria-label="绘图工具">
          {TOOLS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className="wb-tool"
                aria-pressed={tool === item.id}
                title={item.title}
                onClick={() => setTool(item.id)}
              >
                <Icon size={16} aria-hidden="true" />
                {item.label}
              </button>
            );
          })}
        </div>
        <div className="wb-command-group">
          <button
            type="button"
            className="wb-icon-button"
            aria-label="撤销"
            title="撤销 (Ctrl+Z)"
            disabled={historyCount === 0 || blocked}
            onClick={undo}
          >
            <Undo2 size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="wb-icon-button"
            aria-label="重做"
            title="重做 (Ctrl+Shift+Z)"
            disabled={futureCount === 0 || blocked}
            onClick={redo}
          >
            <Redo2 size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="wb-primary"
            disabled={saveDisabled}
            onClick={() => void saveBoard()}
          >
            <Save size={15} aria-hidden="true" />
            保存到房间
          </button>
          <button type="button" className="wb-secondary" disabled={blocked} onClick={exportSvg}>
            <Download size={15} aria-hidden="true" />
            导出 SVG
          </button>
        </div>
      </div>

      {message && (
        <p
          className={`wb-message is-${message.tone}`}
          role={message.tone === 'error' ? 'alert' : 'status'}
        >
          {message.text}
        </p>
      )}

      {phase === 'conflict' && (
        <section className="wb-conflict" role="alert" aria-labelledby={conflictHeadingId}>
          <CircleAlert size={21} strokeWidth={1.6} aria-hidden="true" />
          <div>
            <h3 id={conflictHeadingId}>其他成员已保存新版本</h3>
            <p>
              {conflict
                ? `共享白板现为修订 ${conflict.revision}。你的本地修改仍保留，保存已暂停。`
                : '你的本地修改仍保留。请重新读取共享版本后，再决定如何继续。'}
            </p>
            <div className="wb-conflict-actions">
              {conflict ? (
                <>
                  <button
                    type="button"
                    className="wb-secondary"
                    aria-expanded={showDiff}
                    onClick={() => setShowDiff((value) => !value)}
                  >
                    {showDiff ? '收起对比' : '对比共享版本'}
                  </button>
                  <button type="button" className="wb-secondary" onClick={adoptShared}>
                    放弃本地修改并载入共享版本
                  </button>
                  <button type="button" className="wb-primary" onClick={keepLocal}>
                    保留我的版本继续编辑
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="wb-secondary"
                  onClick={() => void fetchConflictSnapshot()}
                >
                  重新读取共享版本
                </button>
              )}
            </div>
            {conflict && (
              <p className="wb-conflict-warning">
                “保留我的版本”会以修订 {conflict.revision}{' '}
                为保存基线；之后保存会用你的本地版本覆盖共享白板。
              </p>
            )}
            {showDiff && conflict && (
              <div className="wb-diff">
                <h4>本地版本与共享版本的差异</h4>
                <ul>
                  {differences.map((difference) => (
                    <li key={difference.key}>{difference.text}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </section>
      )}

      <div className="wb-board-main">
        <BoardCanvas
          board={board}
          tool={tool}
          selectedId={selectedId}
          penColor={penColor}
          penWidth={penWidth}
          onSelect={setSelectedId}
          onAdd={addElement}
          onCommitStroke={commitStroke}
          onMove={moveElement}
          onConnect={connectElements}
          onDelete={deleteSelected}
          onUndo={undo}
          onRedo={redo}
        />

        <aside className="wb-inspector" aria-label="所选内容与画布信息">
          {selectedElement ? (
            <>
              <div className="wb-inspector-head">
                <h3>
                  {selectedElement.kind === 'note'
                    ? '便签'
                    : selectedElement.kind === 'node'
                      ? '节点'
                      : '笔画'}
                </h3>
                <button
                  type="button"
                  className="wb-icon-button wb-danger"
                  aria-label="删除所选内容"
                  title="删除所选内容"
                  onClick={() => deleteSelected(selectedElement.id)}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </div>
              {selectedElement.kind === 'note' && (
                <label className="wb-field">
                  <span>便签文字</span>
                  <textarea
                    rows={5}
                    maxLength={MAX_ELEMENT_TEXT}
                    value={selectedText}
                    aria-label="便签文字"
                    onFocus={() => beginTextHistory(selectedElement.id)}
                    onBlur={() => endTextHistory(selectedElement.id)}
                    onChange={(event) => changeText(selectedElement.id, event.target.value)}
                  />
                </label>
              )}
              {selectedElement.kind === 'node' && (
                <label className="wb-field">
                  <span>节点名称</span>
                  <input
                    maxLength={MAX_ELEMENT_TEXT}
                    value={selectedText}
                    aria-label="节点名称"
                    onFocus={() => beginTextHistory(selectedElement.id)}
                    onBlur={() => endTextHistory(selectedElement.id)}
                    onChange={(event) => changeText(selectedElement.id, event.target.value)}
                  />
                </label>
              )}
              {selectedElement.kind !== 'stroke' ? (
                <div className="wb-field">
                  <span>{selectedElement.kind === 'note' ? '便签颜色' : '节点颜色'}</span>
                  <div
                    className="wb-swatches"
                    role="group"
                    aria-label={selectedElement.kind === 'note' ? '便签颜色' : '节点颜色'}
                  >
                    {swatches.map((swatch) => (
                      <button
                        key={swatch.value}
                        type="button"
                        className={selectedColor === swatch.value ? 'is-active' : undefined}
                        style={{ backgroundColor: swatch.value }}
                        aria-label={swatch.name}
                        aria-pressed={selectedColor === swatch.value}
                        title={swatch.name}
                        onClick={() => changeColor(selectedElement.id, swatch.value)}
                      />
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  <div className="wb-field">
                    <span>笔画颜色</span>
                    <div className="wb-swatches" role="group" aria-label="笔画颜色">
                      {STROKE_SWATCHES.map((swatch) => (
                        <button
                          key={swatch.value}
                          type="button"
                          className={selectedColor === swatch.value ? 'is-active' : undefined}
                          style={{ backgroundColor: swatch.value }}
                          aria-label={swatch.name}
                          aria-pressed={selectedColor === swatch.value}
                          title={swatch.name}
                          onClick={() => changeStrokeColor(selectedElement.id, swatch.value)}
                        />
                      ))}
                    </div>
                  </div>
                  <label className="wb-field">
                    <span>笔画粗细</span>
                    <select
                      value={selectedElement.width}
                      aria-label="笔画粗细"
                      onChange={(event) =>
                        changeStrokeWidth(selectedElement.id, Number(event.target.value))
                      }
                    >
                      <option value={2}>细</option>
                      <option value={4}>中</option>
                      <option value={7}>粗</option>
                    </select>
                  </label>
                </>
              )}
              <p className="wb-help">方向键可微移便签或节点；拖动内容可自由调整位置。</p>
            </>
          ) : selectedConnection ? (
            <>
              <div className="wb-inspector-head">
                <h3>连线</h3>
                <button
                  type="button"
                  className="wb-icon-button wb-danger"
                  aria-label="删除连线"
                  title="删除连线"
                  onClick={() => deleteSelected(selectedConnection.id)}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </div>
              <p className="wb-connection-summary">{connectionLabel(board, selectedConnection)}</p>
              <p className="wb-help">删除端点内容时，相关连线也会一并移除。</p>
            </>
          ) : (
            <>
              <h3>画布概况</h3>
              <p>
                {board.elements.length} 个内容 · {board.connections.length} 条连线
              </p>
              <p>{dirty ? '有未保存的修改' : `修订 ${baseRevision} 已同步`}</p>
              <p className="wb-help">
                选择便签、节点或笔画后可编辑文字和颜色。修改只在本机暂存，保存后会写入当前房间。
              </p>
            </>
          )}

          {tool === 'pen' && (
            <div className="wb-pen-settings">
              <div className="wb-field">
                <span>画笔颜色</span>
                <div className="wb-swatches" role="group" aria-label="画笔颜色">
                  {STROKE_SWATCHES.map((swatch) => (
                    <button
                      key={swatch.value}
                      type="button"
                      className={penColor === swatch.value ? 'is-active' : undefined}
                      style={{ backgroundColor: swatch.value }}
                      aria-label={swatch.name}
                      aria-pressed={penColor === swatch.value}
                      title={swatch.name}
                      onClick={() => setPenColor(swatch.value)}
                    />
                  ))}
                </div>
              </div>
              <label className="wb-field">
                <span>画笔粗细</span>
                <select
                  value={penWidth}
                  aria-label="画笔粗细"
                  onChange={(event) => setPenWidth(Number(event.target.value))}
                >
                  <option value={2}>细</option>
                  <option value={4}>中</option>
                  <option value={7}>粗</option>
                </select>
              </label>
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}

function connectionLabel(board: Board, connection: BoardConnection) {
  const from = board.elements.find((element) => element.id === connection.from);
  const to = board.elements.find((element) => element.id === connection.to);
  return `${from ? elementLabel(from) : '内容'} → ${to ? elementLabel(to) : '内容'}`;
}

function revokedMessage(error: unknown) {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 401) return '登录已过期，白板内容已隐藏。请重新登录。';
  if (error.status === 403 || error.status === 404) {
    return '你已无法访问该房间，白板内容已隐藏。';
  }
  return null;
}

function readErrorText(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 0) return '无法连接控制面，请检查网络后重试。';
    if (error.status >= 500) return '服务暂时不可用，请稍后重试。';
    return '无法读取共享白板，请重试。';
  }
  return error instanceof Error ? error.message : '无法读取共享白板，请重试。';
}

function saveErrorText(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 0) return '无法连接控制面，保存没有完成。';
    if (error.status === 413) return '白板数据超过 256 KiB，请删除部分内容后再保存。';
    if (error.status === 507) return '房间存储空间不足，保存没有完成。';
    if (error.status >= 500) return '服务暂时不可用，保存没有完成。';
  }
  if (error instanceof Error && error.message) return error.message;
  return '保存失败。';
}

function roomsErrorText(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401) return '登录已过期，请重新登录。';
    if (error.status === 0) return '无法连接控制面，请检查网络后重试。';
  }
  return '无法读取协作房间，请重试。';
}
