import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useSessionStore } from '../session/sessionStore';
import { personalSystemApps } from './appRegistry';
import { DesktopRoster } from './DesktopRoster';
import { FirstRunPicks } from './FirstRunPicks';
import { launchApp, useInstalledDesktopApps } from './launcher';
import { useDesktopStore } from './desktopStore';
import type { ShortcutId } from './types';
import type { DesktopShortcut } from './releasedPersonalApps';
import {
  SHORTCUT_CELL_H,
  SHORTCUT_CELL_W,
  nearestFreeSpot,
  resolveShortcutSpots,
  spotFromPoint,
  type ShortcutGrid,
  type ShortcutSpot,
} from './shortcutLayout';

const DRAG_THRESHOLD = 4.5;
const DOUBLE_CLICK_GUARD_MS = 350;

export type ShortcutMenuRequest = {
  appId: ShortcutId;
  appName: string;
  x: number;
  y: number;
};

type DesktopSurfaceProps = {
  releasedApps?: DesktopShortcut[];
  onShortcutMenu?: (request: ShortcutMenuRequest) => void;
};

type PointerDrag = {
  id: string;
  pointerId: number;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  dragging: boolean;
};

type DragPosition = { id: string; left: number; top: number };

function salutation(hour: number): string {
  if (hour < 6) {
    return '夜深了';
  }
  if (hour < 11) {
    return '早上好';
  }
  if (hour < 13) {
    return '中午好';
  }
  if (hour < 18) {
    return '下午好';
  }
  return '晚上好';
}

// 桌面只放少量真实可用的内容：问候与已安装应用快捷方式，其余入口在任务栏与启动台。
export function DesktopSurface({ onShortcutMenu, releasedApps = [] }: DesktopSurfaceProps = {}) {
  const user = useSessionStore((state) => state.user);
  const installedApps = useInstalledDesktopApps();
  const shortcutSpots = useDesktopStore((state) => state.shortcutSpots);
  const hiddenShortcuts = useDesktopStore((state) => state.hiddenShortcuts);
  const moveShortcut = useDesktopStore((state) => state.moveShortcut);
  const systemIds = new Set(personalSystemApps.map(({ id }) => id));
  const hidden = new Set(hiddenShortcuts);
  const shortcuts = [
    ...installedApps.filter((app) => !systemIds.has(app.id) && !hidden.has(app.id)).slice(0, 12),
    ...installedApps.filter(
      (app) => app.id !== 'system-personal-apps' && systemIds.has(app.id) && !hidden.has(app.id),
    ),
    ...releasedApps.filter((app) => !hidden.has(app.id)),
  ];
  const [selected, setSelected] = useState<string | null>(null);
  const [grid, setGrid] = useState<ShortcutGrid>({ columns: 1, rows: 1 });
  const [dragPosition, setDragPosition] = useState<DragPosition | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const pointerDrag = useRef<PointerDrag | null>(null);
  const lastDragAt = useRef(0);

  const spots = resolveShortcutSpots(
    shortcuts.map((app) => app.id),
    shortcutSpots,
    grid,
  );

  useLayoutEffect(() => {
    const element = gridRef.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const columns = Math.max(1, Math.floor(rect.width / SHORTCUT_CELL_W));
      const rows = Math.max(1, Math.floor(rect.height / SHORTCUT_CELL_H));
      setGrid((previous) =>
        previous.columns === columns && previous.rows === rows ? previous : { columns, rows },
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [shortcuts.length]);

  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const monthDay = new Intl.DateTimeFormat('zh-CN', {
    month: 'long',
    day: 'numeric',
  }).format(now);
  const weekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'long' }).format(now);
  const clock = new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now);

  const handlePointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
    appId: string,
    spot: ShortcutSpot,
  ) => {
    if (event.button !== 0) return;
    setSelected(appId);
    const element = gridRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    pointerDrag.current = {
      id: appId,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - rect.left - (grid.columns - 1 - spot.col) * SHORTCUT_CELL_W,
      offsetY: event.clientY - rect.top - spot.row * SHORTCUT_CELL_H,
      dragging: false,
    };
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Pointer capture is best effort; the drag still tracks this element.
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>, appId: string) => {
    const drag = pointerDrag.current;
    if (!drag || drag.id !== appId || drag.pointerId !== event.pointerId) return;
    if (!drag.dragging) {
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      drag.dragging = true;
    }
    const element = gridRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    setDragPosition({
      id: appId,
      left: event.clientX - rect.left - drag.offsetX,
      top: event.clientY - rect.top - drag.offsetY,
    });
  };

  const finishPointerDrag = (event: ReactPointerEvent<HTMLButtonElement>, appId: string) => {
    const drag = pointerDrag.current;
    if (!drag || drag.id !== appId || drag.pointerId !== event.pointerId) return;
    pointerDrag.current = null;
    if (drag.dragging) {
      lastDragAt.current = Date.now();
      const element = gridRef.current;
      if (element) {
        const rect = element.getBoundingClientRect();
        const left = event.clientX - rect.left - drag.offsetX;
        const top = event.clientY - rect.top - drag.offsetY;
        const target = spotFromPoint(
          grid.columns * SHORTCUT_CELL_W - (left + SHORTCUT_CELL_W / 2),
          top + SHORTCUT_CELL_H / 2,
          grid,
        );
        const occupied = Object.entries(spots)
          .filter(([id]) => id !== appId)
          .map(([, spot]) => spot);
        moveShortcut(appId, nearestFreeSpot(target, occupied, grid));
      }
    }
    setDragPosition(null);
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch {
      // The browser may have released the capture already.
    }
  };

  const cancelPointerDrag = (event: ReactPointerEvent<HTMLButtonElement>, appId: string) => {
    const drag = pointerDrag.current;
    if (!drag || drag.id !== appId || drag.pointerId !== event.pointerId) return;
    pointerDrag.current = null;
    setDragPosition(null);
  };

  return (
    <div className="desktop-surface">
      <main className="desktop-workspace">
        <div className="desktop-now">
          <div className="desktop-greeting">
            <span className="desktop-greeting-copy">
              <span className="desktop-date">
                {monthDay} {weekday}
              </span>
              <time className="desktop-clock">{clock}</time>
              <strong>
                {salutation(now.getHours())}，{user?.displayName ?? '欢迎回来'}
              </strong>
            </span>
          </div>

          <DesktopRoster />

          <FirstRunPicks />
        </div>

        {shortcuts.length > 0 ? (
          <nav className="desktop-shortcuts" aria-label="桌面快捷方式">
            <div className="desktop-shortcuts-grid" ref={gridRef}>
              {shortcuts.map((app) => {
                const AppIcon = app.icon;
                const spot = spots[app.id] ?? { col: 0, row: 0 };
                const drag = dragPosition?.id === app.id ? dragPosition : null;
                return (
                  <button
                    key={app.id}
                    type="button"
                    className={`desktop-shortcut ${selected === app.id ? 'is-selected' : ''} ${
                      drag ? 'is-dragging' : ''
                    }`}
                    title={`${app.description}。双击打开`}
                    aria-label={`打开${app.name}`}
                    style={{
                      left: `${(drag?.left ?? (grid.columns - 1 - spot.col) * SHORTCUT_CELL_W).toFixed(1)}px`,
                      top: `${(drag?.top ?? spot.row * SHORTCUT_CELL_H).toFixed(1)}px`,
                    }}
                    onPointerDown={(event) => handlePointerDown(event, app.id, spot)}
                    onPointerMove={(event) => handlePointerMove(event, app.id)}
                    onPointerUp={(event) => finishPointerDrag(event, app.id)}
                    onPointerCancel={(event) => cancelPointerDrag(event, app.id)}
                    onClick={() => setSelected(app.id)}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setSelected(app.id);
                      const rect = event.currentTarget.getBoundingClientRect();
                      onShortcutMenu?.({
                        appId: app.id,
                        appName: app.name,
                        x: rect.left - 8,
                        y: event.clientY,
                      });
                    }}
                    onDoubleClick={() => {
                      if (Date.now() - lastDragAt.current < DOUBLE_CLICK_GUARD_MS) return;
                      void launchApp(app.id);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                        event.preventDefault();
                        const rect = event.currentTarget.getBoundingClientRect();
                        onShortcutMenu?.({
                          appId: app.id,
                          appName: app.name,
                          x: rect.left - 8,
                          y: rect.top + rect.height / 2,
                        });
                        return;
                      }
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        void launchApp(app.id);
                      }
                    }}
                  >
                    <span
                      className="desktop-shortcut-icon"
                      style={{ ['--fluent-app-accent' as string]: app.accent }}
                    >
                      <AppIcon size={26} />
                    </span>
                    <span className="desktop-shortcut-label">{app.name}</span>
                  </button>
                );
              })}
            </div>
          </nav>
        ) : null}
      </main>
    </div>
  );
}
