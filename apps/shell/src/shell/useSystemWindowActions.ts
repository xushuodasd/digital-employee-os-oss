import { useLayoutEffect, useState, type RefObject } from 'react';
import { useDesktopStore } from './desktopStore';
import type { AppId } from './types';

type WindowFocusTarget = { windowId: string | null; fallbackApp?: AppId };

export function isWindowOverviewShortcut(event: KeyboardEvent) {
  return (
    !event.defaultPrevented &&
    !event.repeat &&
    !event.isComposing &&
    event.code === 'KeyW' &&
    event.altKey &&
    event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey
  );
}

export function useSystemWindowActions(desktop: RefObject<HTMLDivElement | null>) {
  const [focusTarget, setFocusTarget] = useState<WindowFocusTarget | null>(null);

  useLayoutEffect(() => {
    const root = desktop.current;
    if (!root || !focusTarget) return;
    const titleBar = Array.from(
      root.querySelectorAll<HTMLElement>('[data-system-window-menu]'),
    ).find((element) => element.dataset.systemWindowMenu === focusTarget.windowId);
    const taskbarButton = focusTarget.fallbackApp
      ? root.querySelector<HTMLButtonElement>(
          `.system-taskbar [data-system-app-menu="${focusTarget.fallbackApp}"]`,
        )
      : null;
    const target =
      titleBar ?? taskbarButton ?? root.querySelector<HTMLElement>('[data-system-desktop-menu]');
    target?.focus({ preventScroll: true });
  }, [desktop, focusTarget]);

  function requestActiveFocus(fallbackApp?: AppId) {
    setFocusTarget({ windowId: useDesktopStore.getState().activeId, fallbackApp });
  }

  function openApp(appId: AppId) {
    useDesktopStore.getState().openApp(appId);
    requestActiveFocus(appId);
  }

  function selectWindow(id: string) {
    useDesktopStore.getState().focusWindow(id);
    requestActiveFocus();
  }

  function removeWindowFromView(id: string, operation: 'closeWindow' | 'minimizeWindow') {
    const state = useDesktopStore.getState();
    const window = state.windows.find((candidate) => candidate.id === id);
    if (!window) return;
    state[operation](id);
    requestActiveFocus(window.appId);
  }

  return {
    openApp,
    selectWindow,
    closeWindow: (id: string) => removeWindowFromView(id, 'closeWindow'),
    minimizeWindow: (id: string) => removeWindowFromView(id, 'minimizeWindow'),
  };
}
