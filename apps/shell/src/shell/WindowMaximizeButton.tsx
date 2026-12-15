import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2 } from 'lucide-react';
import { availableSystemSnapLayouts } from './desktopStore';
import type { AppId, SnapLayout } from './types';

const layoutLabels: Record<SnapLayout, string> = {
  left: '左半屏',
  right: '右半屏',
  'top-left': '左上角',
  'top-right': '右上角',
  'bottom-left': '左下角',
  'bottom-right': '右下角',
};
const layoutKeySteps: Record<string, number> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -2,
  ArrowDown: 2,
};

type OpenPicker = { desktop: HTMLElement; layouts: SnapLayout[] };

function placePicker(desktop: HTMLElement, anchor: HTMLElement, panel: HTMLElement) {
  const area = desktop.getBoundingClientRect();
  const header = desktop.querySelector('.system-workspace-bar')?.getBoundingClientRect();
  const taskbar = desktop.querySelector('.system-taskbar')?.getBoundingClientRect();
  const left = area.left + 8;
  const right = area.right - 8;
  const top = (header?.bottom ?? area.top) + 8;
  const bottom = (taskbar?.top ?? area.bottom) - 8;
  const button = anchor.getBoundingClientRect();

  panel.style.maxHeight = '';
  const size = panel.getBoundingClientRect();
  const above = button.top - top;
  const below = bottom - button.bottom;
  const flip = size.height > below && above > below;
  const capacity = Math.max(1, Math.min(bottom - top, flip ? above : below));
  const height = Math.min(size.height, capacity);
  const y = flip ? button.top - height : button.bottom;
  panel.style.left = Math.max(left, Math.min(button.right - size.width, right - size.width)) + 'px';
  panel.style.top = Math.max(top, Math.min(y, bottom - height)) + 'px';
  panel.style.maxHeight = capacity + 'px';
}

type Props = {
  appId: AppId;
  maximized: boolean;
  onMaximize: () => void;
  onLayout?: (layout: SnapLayout) => void;
};

export function WindowMaximizeButton({ appId, maximized, onMaximize, onLayout }: Props) {
  const menuId = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const focusOnOpen = useRef(false);
  const [picker, setPicker] = useState<OpenPicker | null>(null);
  const desktop = picker?.desktop;

  const ownsTarget = useCallback(
    (target: EventTarget | null) =>
      target instanceof Node &&
      (wrapper.current?.contains(target) || menu.current?.contains(target)),
    [],
  );

  const cancelTimer = useCallback(() => window.clearTimeout(timer.current), []);
  const dismiss = useCallback(() => {
    cancelTimer();
    setPicker(null);
  }, [cancelTimer]);

  useEffect(() => cancelTimer, [cancelTimer]);

  useEffect(() => {
    if (!desktop) return;
    function dismissOutside(event: PointerEvent) {
      if (!ownsTarget(event.target)) dismiss();
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented) dismiss();
    }
    function resize() {
      const layouts = availableSystemSnapLayouts(appId);
      if (layouts.length === 0 || !desktop) {
        dismiss();
        return;
      }
      const focused = document.activeElement;
      if (focused instanceof HTMLButtonElement && menu.current?.contains(focused)) {
        focusOnOpen.current = !layouts.some((layout) => layout === focused.dataset.layout);
      }
      setPicker({ desktop, layouts });
    }
    window.addEventListener('pointerdown', dismissOutside, true);
    window.addEventListener('keydown', dismissOnEscape);
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('pointerdown', dismissOutside, true);
      window.removeEventListener('keydown', dismissOnEscape);
      window.removeEventListener('resize', resize);
    };
  }, [appId, desktop, dismiss, ownsTarget]);

  useLayoutEffect(() => {
    if (!picker || !trigger.current || !menu.current) return;
    placePicker(picker.desktop, trigger.current, menu.current);
    if (focusOnOpen.current) {
      focusOnOpen.current = false;
      menu.current.querySelector('button')?.focus({ preventScroll: true });
    }
  }, [picker]);

  function show(focus: boolean) {
    if (!onLayout) return false;
    const desktop = wrapper.current?.closest<HTMLElement>('.system-workspace');
    const layouts = availableSystemSnapLayouts(appId);
    if (!desktop || layouts.length === 0) return false;
    cancelTimer();
    focusOnOpen.current = focus;
    setPicker({ desktop, layouts });
    return true;
  }

  function dismissAndFocus() {
    dismiss();
    trigger.current?.focus({ preventScroll: true });
  }

  function leavePicker(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType !== 'mouse' || ownsTarget(event.relatedTarget)) return;
    cancelTimer();
    if (picker && !menu.current?.contains(document.activeElement)) {
      timer.current = window.setTimeout(dismiss, 150);
    }
  }

  const button = (
    <button
      ref={trigger}
      type="button"
      aria-label={maximized ? '还原' : '最大化'}
      aria-expanded={onLayout ? Boolean(picker) : undefined}
      aria-controls={picker ? menuId : undefined}
      aria-keyshortcuts={onLayout ? 'ArrowDown' : undefined}
      className="traffic-light traffic-light--zoom"
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' && show(true)) event.preventDefault();
      }}
      onClick={() => {
        if (onLayout) dismiss();
        onMaximize();
      }}
    >
      {maximized ? (
        <Minimize2 size={13} aria-hidden="true" />
      ) : (
        <Maximize2 size={13} aria-hidden="true" />
      )}
    </button>
  );
  if (!onLayout) return button;

  return (
    <div
      ref={wrapper}
      className="system-snap-control"
      onPointerEnter={(event) => {
        if (event.pointerType !== 'mouse') return;
        cancelTimer();
        if (!picker) timer.current = window.setTimeout(() => show(false), 300);
      }}
      onPointerLeave={leavePicker}
      onBlur={(event) => {
        if (!ownsTarget(event.relatedTarget)) dismiss();
      }}
      onKeyDown={(event) => {
        if (!picker || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        dismissAndFocus();
      }}
    >
      {button}
      {picker &&
        createPortal(
          <div
            ref={menu}
            id={menuId}
            className="system-popover system-snap-layouts"
            aria-labelledby={menuId + '-title'}
            role="group"
            onPointerEnter={cancelTimer}
            onPointerLeave={leavePicker}
            onPointerDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              const step = layoutKeySteps[event.key];
              if (step === undefined) return;
              const options = Array.from(event.currentTarget.querySelectorAll('button'));
              const index = options.findIndex((option) => option === event.target);
              if (index < 0) return;
              event.preventDefault();
              options[(index + step + options.length) % options.length]?.focus();
            }}
          >
            <p id={menuId + '-title'}>窗口布局</p>
            {picker.layouts.map((layout) => (
              <button
                className="system-snap-option"
                data-layout={layout}
                key={layout}
                type="button"
                onClick={() => {
                  dismissAndFocus();
                  if (availableSystemSnapLayouts(appId).includes(layout)) onLayout(layout);
                }}
              >
                <span className="system-snap-diagram" data-layout={layout} aria-hidden="true" />
                {layoutLabels[layout]}
              </button>
            ))}
          </div>,
          picker.desktop,
        )}
    </div>
  );
}
