import {
  Component,
  Suspense,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { LoaderCircle, Minus, X } from 'lucide-react';
import { getApp } from './appRegistry';
import { RemoteAppHost } from './RemoteAppHost';
import {
  availableSystemSnapLayouts,
  clampFloatingBounds,
  isCompactSystemDesktop,
  useDesktopStore,
} from './desktopStore';
import type { Bounds, SnapPreview, WindowState } from './types';
import { useSystemWindowMotion } from './useSystemWindowMotion';
import { WindowMaximizeButton } from './WindowMaximizeButton';

const SNAP_EDGE = 12;
const DRAG_THRESHOLD = 4;
const KEYBOARD_RESIZE_STEP = 24;
// Desktop chrome that owns focus while it is open. An explicit desktop opener
// (shortcut, first-run pick, taskbar button) is not in this list: once it has
// opened a window, a keyboard user should continue inside that window.
const FOCUS_OWNING_OVERLAYS = [
  '.launchpad',
  '.command-backdrop',
  '.notification-panel',
  '.account-menu',
  '.popover-backdrop',
  '[role="menu"]',
  '[role="listbox"]',
].join(', ');
const ARROW_DIRECTIONS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

type DragState = {
  pointerId: number;
  startX: number;
  startY: number;
  startBounds: Bounds;
  restore: Bounds | null;
  latest: Bounds;
  preview: SnapPreview;
  moved: boolean;
  frame: number;
};

type ResizeState = {
  pointerId: number;
  dir: ResizeDir;
  startX: number;
  startY: number;
  startBounds: Bounds;
  latest: Bounds;
  frame: number;
};

type Props = {
  win: WindowState;
  active: boolean;
  system?: boolean;
  motionEnabled?: boolean;
  animateEntrance?: boolean;
  exiting?: boolean;
  onExit?: (id: string) => void;
  onClose?: (id: string) => void;
  onMinimize?: (id: string) => void;
};

class AppErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  override state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  override render() {
    if (this.state.hasError) {
      return <div className="app-error">应用加载失败，请关闭后重试。</div>;
    }
    return this.props.children;
  }
}

function viewport(): { w: number; h: number } {
  if (typeof window === 'undefined') {
    return { w: 1280, h: 800 };
  }
  return { w: window.innerWidth, h: window.innerHeight };
}

function snapZone(x: number, y: number, appId: WindowState['appId']): SnapPreview {
  const { w } = viewport();
  if (y <= SNAP_EDGE) {
    return 'top';
  }
  const side = x <= SNAP_EDGE ? 'left' : x >= w - SNAP_EDGE ? 'right' : null;
  return side && availableSystemSnapLayouts(appId).includes(side) ? side : null;
}

function writeBounds(element: HTMLElement, { x, y, w, h }: Bounds) {
  element.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  element.style.width = `${w}px`;
  element.style.height = `${h}px`;
}

/**
 * The Market's installed-builtin action is the only shell chrome allowed to
 * hand focus out of its own window. The target id comes from the exact grant
 * used to launch, so a focused button for another app never matches.
 */
function trustedOpenTarget(target: Element | null): string | null {
  return (
    target?.closest('button[data-open-app-target]')?.getAttribute('data-open-app-target') ?? null
  );
}

/**
 * True when entry focus may safely move into this window. Body/lost focus, an
 * unchanged desktop opener, and the trusted launch button for this exact app
 * qualify; app focus, another window, and any open shell overlay keep focus.
 */
function canMoveEntryFocus(
  target: Element | null,
  frame: HTMLElement,
  appId: WindowState['appId'],
): boolean {
  if (
    !target ||
    target === target.ownerDocument.body ||
    target === target.ownerDocument.documentElement
  ) {
    return true;
  }
  if (frame.contains(target)) {
    return false;
  }
  if (target.closest(FOCUS_OWNING_OVERLAYS)) {
    return false;
  }
  if (target.closest('.window')) {
    return trustedOpenTarget(target) === appId;
  }
  return true;
}

/**
 * Re-check, after the scheduled frame, that the same opener still owns focus
 * and that the window is still the current, mounted, visible target.
 */
function entryFocusReady(element: HTMLElement, target: Element | null, winId: string): boolean {
  if (!target || !target.isConnected || document.activeElement !== target) {
    return false;
  }
  const state = useDesktopStore.getState();
  const current = state.windows.find((candidate) => candidate.id === winId);
  if (
    !current ||
    current.minimized ||
    state.activeId !== winId ||
    state.launchpadOpen ||
    state.commandOpen ||
    state.notificationsOpen ||
    state.accountOpen ||
    state.overviewOpen ||
    document.visibilityState === 'hidden' ||
    element.style.display === 'none' ||
    element.hasAttribute('inert')
  ) {
    return false;
  }
  return canMoveEntryFocus(target, element, current.appId);
}

export function WindowFrame({
  win,
  active,
  system = false,
  motionEnabled = false,
  animateEntrance = false,
  exiting = false,
  onExit,
  onClose,
  onMinimize,
}: Props) {
  const app = getApp(win.appId);
  const AppComponent = app.component;
  const displayName = win.personalProgram?.name ?? win.remoteApp?.name ?? app.name;

  const focusWindow = useDesktopStore((state) => state.focusWindow);
  const minimizeWindow = useDesktopStore((state) => state.minimizeWindow);
  const toggleMaximize = useDesktopStore((state) => state.toggleMaximize);
  const snapWindow = useDesktopStore((state) => state.snapWindow);
  const updateBounds = useDesktopStore((state) => state.updateBounds);
  const setSnapPreview = useDesktopStore((state) => state.setSnapPreview);
  const consumeEntryFocus = useDesktopStore((state) => state.consumeEntryFocus);

  const elementRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const motion = useSystemWindowMotion(elementRef, {
    id: win.id,
    appId: win.appId,
    minimized: win.minimized,
    enabled: motionEnabled,
    animateEntrance,
    exiting,
    onExit,
  });
  const unavailable = system && (win.minimized || exiting);
  const dragRef = useRef<DragState | null>(null);
  const resizeRef = useRef<ResizeState | null>(null);
  const [dragging, setDragging] = useState(false);
  const [resizing, setResizing] = useState(false);
  const hasCompactLayout = system || win.appId === 'system-xunxing';

  useEffect(
    () => () => {
      if (dragRef.current) {
        cancelAnimationFrame(dragRef.current.frame);
        document.body.classList.remove('is-dragging');
        setSnapPreview(null);
      }
      if (resizeRef.current) {
        cancelAnimationFrame(resizeRef.current.frame);
        document.body.classList.remove('is-resizing');
      }
    },
    [setSnapPreview],
  );

  // One-shot keyboard entry for a newly opened local window. Mount alone is not
  // enough: only the exact window named by the transient store marker may take
  // entry focus, so restored/hydrated windows leave focus where the desktop put
  // it. The frame check still requires a safe opener and that this window is
  // the current, visible target. The marker is consumed for this instance only,
  // so a late frame can never swallow a newer window's pending request.
  useEffect(() => {
    if (useDesktopStore.getState().entryFocusWindowId !== win.id) return;
    const entryFocus = document.activeElement;
    const frame = requestAnimationFrame(() => {
      const element = elementRef.current;
      const content = contentRef.current;
      if (!element || !content) return;
      const store = useDesktopStore.getState();
      if (store.entryFocusWindowId !== win.id) return;
      store.consumeEntryFocus(win.id);
      if (!entryFocusReady(element, entryFocus, win.id)) return;
      content.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [win.id, consumeEntryFocus]);

  // Launching an app that is already open does not remount its window, so the
  // one-shot entry effect above cannot see the Market button. Only the trusted
  // button for this exact app may hand off on activation; taskbar restores and
  // all other focused windows keep their focus.
  const wasActiveRef = useRef(active);
  useEffect(() => {
    const becameActive = active && !wasActiveRef.current;
    wasActiveRef.current = active;
    if (!becameActive) return;

    const opener = document.activeElement;
    if (trustedOpenTarget(opener) !== win.appId) return;
    const frame = requestAnimationFrame(() => {
      const element = elementRef.current;
      const content = contentRef.current;
      if (!element || !content || !entryFocusReady(element, opener, win.id)) return;
      content.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [active, win.id, win.appId]);

  const handleTitleKeys = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (
      event.defaultPrevented ||
      !event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.nativeEvent.isComposing ||
      event.target !== event.currentTarget ||
      event.currentTarget.ownerDocument.activeElement !== event.currentTarget ||
      (hasCompactLayout && isCompactSystemDesktop())
    ) {
      return;
    }
    const direction = ARROW_DIRECTIONS[event.key];
    if (!direction) return;

    const current = useDesktopStore.getState().windows.find(({ id }) => id === win.id);
    if (!current) return;
    let apply: (() => void) | undefined;
    if (event.shiftKey) {
      if (current.maximized || current.snap) return;
      const [horizontal, vertical] = direction;
      const bounds = clampFloatingBounds(
        {
          ...current,
          w: current.w + horizontal * KEYBOARD_RESIZE_STEP,
          h: current.h + vertical * KEYBOARD_RESIZE_STEP,
        },
        app.minSize.w,
        app.minSize.h,
      );
      if (bounds.w !== current.w || bounds.h !== current.h) {
        apply = () => updateBounds(win.id, bounds);
      }
    } else if (event.key === 'ArrowUp' && !current.maximized) {
      apply = () => toggleMaximize(win.id);
    } else if (event.key === 'ArrowDown' && current.maximized) {
      apply = () => toggleMaximize(win.id);
    } else if (event.key === 'ArrowDown' && current.snap) {
      apply = () => snapWindow(win.id, null);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const side = event.key === 'ArrowLeft' ? 'left' : 'right';
      if (!availableSystemSnapLayouts(win.appId).includes(side)) return;
      if (side === current.snap) {
        event.preventDefault();
        return;
      }
      apply = () => snapWindow(win.id, side);
    }
    if (apply) {
      event.preventDefault();
      motion.settleForGesture();
      apply();
    }
  };

  const beginDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || dragRef.current || (hasCompactLayout && isCompactSystemDesktop())) {
      return;
    }
    const element = elementRef.current;
    if (!element) {
      return;
    }
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    motion.settleForGesture();

    const startBounds = { x: win.x, y: win.y, w: win.w, h: win.h };
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startBounds,
      restore: win.maximized || win.snap ? (win.restore ?? { x: 64, y: 48, w: 960, h: 640 }) : null,
      latest: startBounds,
      preview: null,
      moved: false,
      frame: 0,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    const pointerX = event.clientX;
    const pointerY = event.clientY;
    const dx = pointerX - drag.startX;
    const dy = pointerY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      drag.moved = true;
      document.body.classList.add('is-dragging');
      setDragging(true);
      if (elementRef.current) elementRef.current.style.willChange = 'width, height, transform';
    }
    const { x, y, w, h } = drag.startBounds;
    const horizontalAnchor = Math.max(0, Math.min((drag.startX - x) / w, 1));
    drag.latest = clampFloatingBounds(
      drag.restore
        ? {
            x: pointerX - drag.restore.w * horizontalAnchor,
            y: pointerY - 18,
            w: drag.restore.w,
            h: drag.restore.h,
          }
        : { x: x + dx, y: y + dy, w, h },
      app.minSize.w,
      app.minSize.h,
    );
    drag.preview = snapZone(pointerX, pointerY, win.appId);

    if (!drag.frame) {
      drag.frame = requestAnimationFrame(() => {
        const current = dragRef.current;
        const element = elementRef.current;
        if (!current || !element) return;
        writeBounds(element, current.latest);
        setSnapPreview(current.preview);
        current.frame = 0;
      });
    }
  };

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    dragRef.current = null;
    if (!drag.moved) return;
    if (drag.frame) {
      cancelAnimationFrame(drag.frame);
    }
    const element = elementRef.current;
    if (element) {
      element.style.willChange = '';
    }
    document.body.classList.remove('is-dragging');
    setDragging(false);

    setSnapPreview(null);
    if (event.type !== 'pointerup') {
      if (element) writeBounds(element, drag.startBounds);
      return;
    }
    const preview = snapZone(event.clientX, event.clientY, win.appId);
    if (element) writeBounds(element, preview ? drag.startBounds : drag.latest);
    if (preview === 'left' || preview === 'right') {
      snapWindow(win.id, preview);
    } else if (preview === 'top') {
      if (!win.maximized) toggleMaximize(win.id);
    } else {
      updateBounds(win.id, drag.latest);
    }
  };

  const beginResize = (event: ReactPointerEvent<HTMLElement>, dir: ResizeDir) => {
    if (event.button !== 0 || resizeRef.current || win.maximized || win.snap) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    focusWindow(win.id);
    const element = elementRef.current;
    if (!element) {
      return;
    }
    motion.settleForGesture();
    const startBounds = { x: win.x, y: win.y, w: win.w, h: win.h };
    resizeRef.current = {
      pointerId: event.pointerId,
      dir,
      startX: event.clientX,
      startY: event.clientY,
      startBounds,
      latest: startBounds,
      frame: 0,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    element.style.willChange = 'width, height, transform';
    document.body.classList.add('is-resizing');
    setResizing(true);
  };

  const moveResize = (event: ReactPointerEvent<HTMLElement>) => {
    const resize = resizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) {
      return;
    }
    const dx = event.clientX - resize.startX;
    const dy = event.clientY - resize.startY;
    let { x, y, w, h } = resize.startBounds;

    if (resize.dir.includes('e')) {
      w += dx;
    }
    if (resize.dir.includes('s')) {
      h += dy;
    }
    if (resize.dir.includes('w')) {
      w -= dx;
      x += dx;
    }
    if (resize.dir.includes('n')) {
      h -= dy;
      y += dy;
    }

    if (w < app.minSize.w) {
      if (resize.dir.includes('w')) {
        x -= app.minSize.w - w;
      }
      w = app.minSize.w;
    }
    if (h < app.minSize.h) {
      if (resize.dir.includes('n')) {
        y -= app.minSize.h - h;
      }
      h = app.minSize.h;
    }

    resize.latest = clampFloatingBounds({ x, y, w, h }, app.minSize.w, app.minSize.h);

    if (!resize.frame) {
      resize.frame = requestAnimationFrame(() => {
        const current = resizeRef.current;
        const element = elementRef.current;
        if (!current || !element) return;
        writeBounds(element, current.latest);
        current.frame = 0;
      });
    }
  };

  const endResize = (event: ReactPointerEvent<HTMLElement>) => {
    const resize = resizeRef.current;
    if (!resize || resize.pointerId !== event.pointerId) {
      return;
    }
    resizeRef.current = null;
    if (resize.frame) {
      cancelAnimationFrame(resize.frame);
    }
    const element = elementRef.current;
    if (element) {
      element.style.willChange = '';
    }
    document.body.classList.remove('is-resizing');
    setResizing(false);
    const bounds = event.type === 'pointerup' ? resize.latest : resize.startBounds;
    if (element) writeBounds(element, bounds);
    if (event.type === 'pointerup') updateBounds(win.id, bounds);
  };

  const closeButton = (
    <button
      type="button"
      aria-label="关闭"
      className="traffic-light traffic-light--close"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => (onClose ?? useDesktopStore.getState().closeWindow)(win.id)}
    >
      <X size={14} aria-hidden="true" />
    </button>
  );
  const minimizeButton = (
    <button
      type="button"
      aria-label="最小化"
      className="traffic-light traffic-light--minimize"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => (onMinimize ?? minimizeWindow)(win.id)}
    >
      <Minus size={14} aria-hidden="true" />
    </button>
  );
  const maximizeButton = (
    <WindowMaximizeButton
      key={unavailable ? 'inactive' : 'controls'}
      appId={win.appId}
      maximized={win.maximized}
      onMaximize={() => {
        motion.settleForGesture();
        toggleMaximize(win.id);
      }}
      onLayout={
        system && !unavailable
          ? (layout) => {
              motion.settleForGesture();
              snapWindow(win.id, layout);
            }
          : undefined
      }
    />
  );
  const windowControls = (
    <div className={`window-controls app-window-actions${system ? ' window-controls--win' : ''}`}>
      {minimizeButton}
      {maximizeButton}
      {closeButton}
    </div>
  );
  const AppIcon = app.icon;
  const content = (
    <>
      <header
        className="window-titlebar app-window-tools"
        data-system-window-menu={system && !unavailable ? win.id : undefined}
        tabIndex={unavailable ? undefined : 0}
        aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown Alt+Shift+ArrowLeft Alt+Shift+ArrowRight Alt+Shift+ArrowUp Alt+Shift+ArrowDown"
        onKeyDown={handleTitleKeys}
        onPointerDown={beginDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onDoubleClick={(event) => {
          if (
            !(hasCompactLayout && isCompactSystemDesktop()) &&
            !(event.target instanceof Element && event.target.closest('button'))
          ) {
            motion.settleForGesture();
            toggleMaximize(win.id);
          }
        }}
      >
        <div className="window-title">
          <AppIcon size={14} aria-hidden="true" />
          <span>{displayName}</span>
        </div>
        {windowControls}
      </header>

      <div ref={contentRef} className="window-content" tabIndex={unavailable ? undefined : -1}>
        <Suspense
          fallback={
            <div className="app-loading">
              <LoaderCircle size={18} className="spin" />
              正在加载应用
            </div>
          }
        >
          <AppErrorBoundary>
            {win.remoteApp ? (
              <RemoteAppHost remote={win.remoteApp} windowId={win.id} />
            ) : (
              <AppComponent personalProgram={win.personalProgram} active={active} />
            )}
          </AppErrorBoundary>
        </Suspense>
      </div>
    </>
  );

  return (
    <div
      ref={elementRef}
      className={[
        'window',
        system ? 'system-window' : '',
        active ? 'window--active' : '',
        dragging ? 'window--dragging' : '',
        resizing ? 'window--resizing' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={{
        transform: `translate3d(${win.x}px, ${win.y}px, 0)`,
        width: win.w,
        height: win.h,
        zIndex: win.z,
        display: (system ? motion.hidden : win.minimized) ? 'none' : undefined,
      }}
      role="dialog"
      aria-label={displayName}
      aria-hidden={unavailable || undefined}
      inert={unavailable || undefined}
      data-maximized={win.maximized}
      data-snapped={win.snap || undefined}
      onPointerDown={() => {
        if (useDesktopStore.getState().activeId !== win.id) focusWindow(win.id);
      }}
      onFocus={() => {
        if (useDesktopStore.getState().activeId !== win.id) focusWindow(win.id);
      }}
    >
      {system ? (
        <div ref={motion.surface} className="system-window-surface">
          {content}
        </div>
      ) : (
        content
      )}

      {!win.maximized &&
        !win.snap &&
        (['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const).map((dir) => (
          <div
            key={dir}
            className={`resize-handle resize-handle--${dir}`}
            onPointerDown={(event) => beginResize(event, dir)}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onLostPointerCapture={endResize}
          />
        ))}
    </div>
  );
}
