import { isPersonalShortcut } from './types';
import { create } from 'zustand';
import type { ApiApp } from '../api/client';
import {
  apps,
  getApp,
  hiddenApps,
  isOfficialAppId,
  officialAppGrant,
  personalSystemApps,
  systemAppsForWorkspace,
} from './appRegistry';
import { WALLPAPERS } from './wallpapers';
import { newId } from './id';
import {
  SHORTCUT_MAX_INDEX,
  sanitizeShortcutSpots,
  type ShortcutSpot,
  type ShortcutSpots,
} from './shortcutLayout';
import type {
  AppId,
  Bounds,
  DesktopToast,
  DesktopWorkspaceId,
  Notification,
  OfficialAppId,
  PersonalProgramWindow,
  RemoteAppWindow,
  SnapPreview,
  SnapLayout,
  SystemWorkspaceId,
  Theme,
  WindowState,
} from './types';

const LEGACY_STORAGE_KEY = 'deos.desktop.v1';
const MENU_BAR_HEIGHT = 48;
const DOCK_INSET = 92;
const MARGIN = 12;
// Mirrors .windows-layer's bottom inset in fluent.css: the 64px floating
// taskbar, its 18px bottom margin and a 2px gap.
const TASKBAR_STRIP = 84;
const MAX_TIMER_DELAY = 2_147_483_647;
const snapLayouts: SnapLayout[] = [
  'left',
  'right',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
];

type PersistedState = {
  version: 1;
  windows: WindowState[];
  nextZ: number;
  theme: Theme;
  lowPerf: boolean;
  wallpaperIndex: number;
  notifyEnabled?: boolean;
  dndEnabled?: boolean;
  reducedMotion?: boolean;
  shortcuts?: ShortcutSpots;
  hiddenShortcuts?: string[];
  firstRunDismissed?: boolean;
  welcomeSeen?: boolean;
};

export type PersonalAppLaunch = {
  appId: string;
  versionId: string;
  versionNumber: number;
  title: string;
  preview: boolean;
};

type DesktopWorkspace = {
  workspaceId: DesktopWorkspaceId;
  windows: WindowState[];
  pendingOfficialWindows: WindowState[];
  activeId: string | null;
  nextZ: number;
  theme: Theme;
  lowPerf: boolean;
  notifyEnabled: boolean;
  dndEnabled: boolean;
  reducedMotion: boolean;
  toasts: DesktopToast[];
  wallpaperIndex: number;
  shortcutSpots: ShortcutSpots;
  hiddenShortcuts: string[];
  launchpadOpen: boolean;
  commandOpen: boolean;
  notificationsOpen: boolean;
  accountOpen: boolean;
  overviewOpen: boolean;
  snapPreview: SnapPreview;
  workspaceFileTarget: { path: string } | null;
  notifications: Notification[];
  /** One-shot request for the app store to open a specific catalog entry. */
  appStoreTarget: AppId | null;
  xunxingBuildRequested: boolean;
  /** Built-in demo text only. Never carries imported data or persists across sessions. */
  xunxingExample: { text: string; build: boolean } | null;
  personalAppDeletion: { appId: string; title: string } | null;
  personalAppLaunch: (PersonalAppLaunch & { requestId: string }) | null;
  /**
   * Transient one-shot marker for the exact window that a local explicit open
   * created. It is never persisted and is consumed by that window's mount.
   */
  entryFocusWindowId: string | null;
  /** First-use purpose picks stay dismissed per account. */
  firstRunDismissed: boolean;
  /** The one-time welcome notice was already delivered for this account. */
  welcomeSeen: boolean;
};

type DesktopState = DesktopWorkspace & {
  openApp: (appId: AppId, personalProgram?: PersonalProgramWindow) => void;
  openRemoteApp: (remote: RemoteAppWindow) => void;
  closeWindow: (id: string) => void;
  focusWindow: (id: string) => void;
  minimizeWindow: (id: string) => void;
  toggleMaximize: (id: string) => void;
  snapWindow: (id: string, layout: SnapLayout | null) => void;
  updateBounds: (id: string, bounds: Bounds) => void;

  setLaunchpadOpen: (open: boolean) => void;
  setCommandOpen: (open: boolean) => void;
  setNotificationsOpen: (open: boolean) => void;
  setAccountOpen: (open: boolean) => void;
  setOverviewOpen: (open: boolean) => void;
  setSnapPreview: (preview: SnapPreview) => void;
  openXunxingBuilder: () => void;
  openAppStoreDetail: (appId: AppId) => void;
  requestPersonalAppDeletion: (target: { appId: string; title: string }) => void;
  openPersonalAppFromCatalog: (target: PersonalAppLaunch) => void;
  clearAppStoreTarget: () => void;
  consumeEntryFocus: (id: string) => void;
  dismissFirstRun: () => void;

  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  toggleLowPerf: () => void;
  setNotifyEnabled: (enabled: boolean) => void;
  setDndEnabled: (enabled: boolean) => void;
  setReducedMotion: (enabled: boolean) => void;
  dismissToast: (id: string) => void;
  setWallpaper: (index: number) => void;
  cycleWallpaper: () => void;
  moveShortcut: (appId: string, spot: ShortcutSpot) => void;
  hideShortcut: (appId: string) => void;
  restoreShortcuts: () => void;

  markAllRead: () => void;
  pushNotification: (title: string, body: string) => void;
  closeAll: () => void;
  resetDesktop: () => void;
};

function viewport(): { w: number; h: number } {
  if (typeof window === 'undefined') {
    return { w: 1280, h: 800 };
  }
  return { w: window.innerWidth, h: window.innerHeight };
}

export function isCompactSystemDesktop() {
  return viewport().w <= 600;
}

function maximizedBounds(): Bounds {
  const { w, h } = viewport();
  return {
    x: 0,
    y: 0,
    w: Math.max(1, w),
    h: Math.max(1, h - TASKBAR_STRIP),
  };
}

function isLeftLayout(layout: SnapLayout) {
  return layout === 'left' || layout === 'top-left' || layout === 'bottom-left';
}

function snappedBounds(layout: SnapLayout): Bounds {
  const bounds = maximizedBounds();
  const w = Math.max(1, Math.floor((bounds.w - MARGIN) / 2));
  const x = isLeftLayout(layout) ? bounds.x : bounds.x + bounds.w - w;
  if (layout === 'left' || layout === 'right') return { ...bounds, x, w };

  const h = Math.max(1, Math.floor((bounds.h - MARGIN) / 2));
  const y =
    layout === 'bottom-left' || layout === 'bottom-right' ? bounds.y + bounds.h - h : bounds.y;
  return { x, y, w, h };
}

function fitsLayout(bounds: Bounds, minimum: { w: number; h: number }) {
  return bounds.w >= minimum.w && bounds.h >= minimum.h;
}

export function availableSystemSnapLayouts(appId: AppId) {
  if (isCompactSystemDesktop()) return [];
  const { minSize } = getApp(appId);
  return snapLayouts.filter((layout) => fitsLayout(snappedBounds(layout), minSize));
}

function fitSnappedWindow(win: WindowState, layout: SnapLayout) {
  const snapped = snappedBounds(layout);
  if (layout === 'left' || layout === 'right') return snapped;

  const { minSize } = getApp(win.appId);
  if (fitsLayout(snapped, minSize)) return snapped;
  // Keep the selected corner so it can resume when the viewport grows.
  const half = snappedBounds(isLeftLayout(layout) ? 'left' : 'right');
  return fitsLayout(half, minSize) ? half : maximizedBounds();
}

export function clampFloatingBounds(bounds: Bounds, minW: number, minH: number): Bounds {
  const { w: viewportW, h: viewportH } = viewport();
  const maxW = Math.max(1, viewportW - MARGIN * 2);
  const w = Math.min(Math.max(bounds.w, minW), maxW);
  const x = Math.min(Math.max(bounds.x, MARGIN), Math.max(MARGIN, viewportW - w - MARGIN));
  const y = Math.min(Math.max(bounds.y, MENU_BAR_HEIGHT), viewportH - DOCK_INSET - 48);
  const maxH = Math.max(minH, viewportH - DOCK_INSET - y - 6);
  const h = Math.min(Math.max(bounds.h, minH), maxH);
  return { x, y, w, h };
}

export function fitWindowToViewport(win: WindowState): WindowState {
  let bounds: Bounds;
  if (win.maximized) {
    bounds = maximizedBounds();
  } else if (win.snap) {
    const snapped = fitSnappedWindow(win, win.snap);
    bounds = fitsLayout(snapped, getApp(win.appId).minSize) ? snapped : maximizedBounds();
  } else {
    const { w: viewportW, h: viewportH } = viewport();
    const app = getApp(win.appId);
    const w = Math.min(Math.max(win.w, app.minSize.w), viewportW - MARGIN * 2);
    const bottom = viewportH - DOCK_INSET - 6;
    const h = Math.min(Math.max(win.h, app.minSize.h), Math.max(1, bottom - MENU_BAR_HEIGHT));
    bounds = {
      x: Math.min(Math.max(win.x, MARGIN), viewportW - w - MARGIN),
      y: Math.min(Math.max(win.y, MENU_BAR_HEIGHT), Math.max(MENU_BAR_HEIGHT, bottom - h)),
      w,
      h,
    };
  }
  return bounds.x === win.x && bounds.y === win.y && bounds.w === win.w && bounds.h === win.h
    ? win
    : { ...win, ...bounds };
}

function fitSystemWindow(win: WindowState): WindowState {
  return isCompactSystemDesktop() ? win : fitWindowToViewport(win);
}

function rememberFloatingBounds(win: WindowState): Bounds {
  return (win.maximized || win.snap) && win.restore
    ? win.restore
    : { x: win.x, y: win.y, w: win.w, h: win.h };
}

function restoreWindowBounds(win: WindowState, bounds: Bounds, workspaceId: DesktopWorkspaceId) {
  const restored = { ...win, ...bounds, maximized: false, snap: null, restore: undefined };
  if (workspaceId !== 'internal') return fitSystemWindow(restored);
  const { minSize } = getApp(win.appId);
  return { ...restored, ...clampFloatingBounds(bounds, minSize.w, minSize.h) };
}

function loadPersisted(storageKey: string | null): Partial<PersistedState> {
  if (!storageKey || typeof window === 'undefined') {
    return {};
  }
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as PersistedState;
    if (parsed.version !== 1) {
      return {};
    }
    return parsed;
  } catch {
    return {};
  }
}

const internalAppIds = new Set([...apps, ...personalSystemApps, ...hiddenApps].map(({ id }) => id));
const systemAppIds = {
  personal: new Set(systemAppsForWorkspace('personal').map(({ id }) => id)),
  team: new Set(systemAppsForWorkspace('team').map(({ id }) => id)),
};
let accountKey: string | null = null;
let officialAppAccess: Map<OfficialAppId, number> | null = null;
let officialAppExpiryTimer: number | undefined;
let currentStorageKey: string | null = null;
let accountGeneration = 0;
let saveTimer: number | undefined;

function permittedAppIds(workspaceId: DesktopWorkspaceId) {
  return workspaceId === 'internal' ? internalAppIds : systemAppIds[workspaceId];
}

function hasOfficialAppAccess(appId: AppId, now = Date.now()) {
  return !isOfficialAppId(appId) || (officialAppAccess?.get(appId) ?? -Infinity) > now;
}

function foremostWindowId(windows: WindowState[]) {
  return (
    windows
      .filter((win) => !win.minimized)
      .sort((a, b) => b.z - a.z)
      .at(0)?.id ?? null
  );
}

function isRemoteAppWindow(value: unknown): value is RemoteAppWindow {
  if (!value || typeof value !== 'object') return false;
  const remote = value as RemoteAppWindow;
  return (
    typeof remote.appId === 'string' &&
    remote.appId.length > 0 &&
    typeof remote.name === 'string' &&
    typeof remote.entryUrl === 'string' &&
    typeof remote.origin === 'string' &&
    Array.isArray(remote.permissions) &&
    remote.permissions.every((permission) => typeof permission === 'string')
  );
}

function isPersonalProgramWindow(value: unknown): value is PersonalProgramWindow {
  if (!value || typeof value !== 'object') return false;
  const program = value as PersonalProgramWindow;
  return (
    typeof program.appId === 'string' &&
    program.appId.length > 0 &&
    typeof program.versionId === 'string' &&
    program.versionId.length > 0 &&
    typeof program.name === 'string' &&
    program.name.length > 0 &&
    typeof program.preview === 'boolean'
  );
}

function restoreWorkspace(
  storageKey: string | null,
  workspaceId: DesktopWorkspaceId,
  preferences: Partial<PersistedState> = {},
): DesktopWorkspace {
  const persisted = loadPersisted(storageKey);
  const welcomeUnseen =
    workspaceId === 'internal' && !!storageKey && persisted.welcomeSeen !== true;
  if (welcomeUnseen && storageKey) {
    writeWorkspace(storageKey, { ...persisted, version: 1, welcomeSeen: true });
  }
  const savedWindows = Array.isArray(persisted.windows) ? persisted.windows : [];
  const permittedIds = permittedAppIds(workspaceId);
  const permitsShortcut = (id: string) =>
    permittedIds.has(id as AppId) || (workspaceId === 'internal' && isPersonalShortcut(id));
  // Drop shortcut positions for apps that are no longer in this scope so a
  // retired app cannot leave a reserved or restored cell behind.
  const shortcutSpots: ShortcutSpots = {};
  for (const [id, spot] of Object.entries(sanitizeShortcutSpots(persisted.shortcuts))) {
    if (permitsShortcut(id)) {
      shortcutSpots[id] = spot;
    }
  }
  const hiddenShortcuts = Array.isArray(persisted.hiddenShortcuts)
    ? [
        ...new Set(persisted.hiddenShortcuts.filter((id): id is string => typeof id === 'string')),
      ].filter(permitsShortcut)
    : [];
  const restoredWindows = savedWindows
    .filter(
      (win) =>
        permittedIds.has(win?.appId) &&
        (win.appId !== 'remote-app' || isRemoteAppWindow(win.remoteApp)) &&
        (win.appId !== 'personal-program' ||
          (!win.remoteApp && isPersonalProgramWindow(win.personalProgram))),
    )
    .map((win) => {
      if (workspaceId !== 'internal')
        return fitSystemWindow({ ...win, minimized: Boolean(win.minimized) });
      const app = getApp(win.appId);
      return {
        ...win,
        ...clampFloatingBounds(win, app.minSize.w, app.minSize.h),
        minimized: Boolean(win.minimized),
      };
    });
  const windows = restoredWindows.filter((win) => hasOfficialAppAccess(win.appId));

  return {
    workspaceId,
    windows,
    // Keep the previous layout while waiting for the current account's catalog.
    pendingOfficialWindows: officialAppAccess
      ? []
      : restoredWindows.filter((win) => isOfficialAppId(win.appId)),
    activeId: foremostWindowId(windows),
    nextZ: Math.max(persisted.nextZ ?? 1, ...restoredWindows.map((win) => win.z + 1), 1),
    theme: (preferences.theme ?? persisted.theme) === 'light' ? 'light' : 'dark',
    lowPerf: (preferences.lowPerf ?? persisted.lowPerf) === true,
    notifyEnabled: (preferences.notifyEnabled ?? persisted.notifyEnabled) !== false,
    dndEnabled: (preferences.dndEnabled ?? persisted.dndEnabled) === true,
    reducedMotion: (preferences.reducedMotion ?? persisted.reducedMotion) === true,
    toasts: [],
    wallpaperIndex:
      [preferences.wallpaperIndex, persisted.wallpaperIndex].find(
        (index) => typeof index === 'number' && Number.isInteger(index) && WALLPAPERS[index],
      ) ?? 0,
    shortcutSpots,
    hiddenShortcuts,
    launchpadOpen: false,
    commandOpen: false,
    notificationsOpen: false,
    accountOpen: false,
    overviewOpen: false,
    snapPreview: null,
    workspaceFileTarget: null,
    appStoreTarget: null,
    personalAppLaunch: null,
    personalAppDeletion: null,
    xunxingBuildRequested: false,
    xunxingExample: null,
    entryFocusWindowId: null,
    firstRunDismissed: persisted.firstRunDismissed === true,
    welcomeSeen: persisted.welcomeSeen === true || welcomeUnseen,
    notifications: welcomeUnseen
      ? [
          {
            id: newId(),
            title: '数字员工 OS',
            body: '工作台已就绪：双击桌面图标可安装并打开应用，⌘K 可搜索全部应用。',
            time: '刚刚',
            read: false,
          },
        ]
      : [],
  };
}

function notificationsForAccount(generation: number): DesktopState['pushNotification'] {
  return (title, body) => {
    if (!currentStorageKey || generation !== accountGeneration) return;
    const notification: Notification = { id: newId(), title, body, time: '刚刚', read: false };
    useDesktopStore.setState((state) => {
      if (state.workspaceId !== 'internal') {
        return { notifications: [notification, ...state.notifications].slice(0, 20) };
      }
      const toast: DesktopToast = { id: newId(), title, body };
      return {
        notifications: [notification, ...state.notifications].slice(0, 20),
        toasts:
          state.notifyEnabled && !state.dndEnabled
            ? [toast, ...state.toasts].slice(0, 3)
            : state.toasts,
      };
    });
  };
}

export const useDesktopStore = create<DesktopState>((set, get) => ({
  ...restoreWorkspace(null, 'internal'),

  openApp: (appId, personalProgram) => {
    const state = get();
    if (!permittedAppIds(state.workspaceId).has(appId) || !hasOfficialAppAccess(appId)) return;
    if (appId === 'personal-program' && (!accountKey || !isPersonalProgramWindow(personalProgram)))
      return;
    const app = getApp(appId);
    const program = appId === 'personal-program' ? personalProgram : undefined;
    const existing = state.windows.find((win) => {
      if (win.appId !== appId) return false;
      if (!program) return app.singleton;
      return (
        win.personalProgram?.appId === program.appId &&
        win.personalProgram.preview === program.preview &&
        (!program.preview || win.personalProgram.versionId === program.versionId)
      );
    });

    if (existing) {
      set({
        windows: state.windows.map((win) =>
          win.id === existing.id
            ? {
                ...win,
                ...(program ? { personalProgram: program } : {}),
                minimized: false,
                z: state.nextZ + 1,
              }
            : win,
        ),
        activeId: existing.id,
        nextZ: state.nextZ + 1,
        launchpadOpen: false,
        commandOpen: false,
        notificationsOpen: false,
        accountOpen: false,
        overviewOpen: false,
      });
      return;
    }

    const { w: viewportW, h: viewportH } = viewport();
    const offset = state.windows.length % 6;
    const width = Math.min(app.defaultSize.w, viewportW - MARGIN * 2);
    const height = Math.min(app.defaultSize.h, viewportH - MENU_BAR_HEIGHT - DOCK_INSET - MARGIN);
    const bounds = clampFloatingBounds(
      {
        x: Math.max(MARGIN, Math.round((viewportW - width) / 2) + offset * 26),
        y: Math.max(MENU_BAR_HEIGHT + 10, MENU_BAR_HEIGHT + 18 + offset * 22),
        w: width,
        h: height,
      },
      app.minSize.w,
      app.minSize.h,
    );

    const win: WindowState = {
      id: newId(),
      appId,
      ...(program ? { personalProgram: program } : {}),
      ...bounds,
      z: state.nextZ + 1,
      minimized: false,
      maximized: false,
      snap: null,
    };

    set({
      windows: [...state.windows, win],
      activeId: win.id,
      nextZ: state.nextZ + 1,
      launchpadOpen: false,
      commandOpen: false,
      notificationsOpen: false,
      accountOpen: false,
      overviewOpen: false,
      snapPreview: null,
      entryFocusWindowId: win.id,
    });
  },

  openRemoteApp: (remote) => {
    const state = get();
    if (!permittedAppIds(state.workspaceId).has('remote-app')) return;
    const existing = state.windows.find((win) => win.remoteApp?.appId === remote.appId);
    if (existing) {
      set({
        windows: state.windows.map((win) =>
          win.id === existing.id ? { ...win, minimized: false, z: state.nextZ + 1 } : win,
        ),
        activeId: existing.id,
        nextZ: state.nextZ + 1,
        launchpadOpen: false,
        commandOpen: false,
        notificationsOpen: false,
        accountOpen: false,
        overviewOpen: false,
      });
      return;
    }

    const app = getApp('remote-app');
    const { w: viewportW, h: viewportH } = viewport();
    const offset = state.windows.length % 6;
    const width = Math.min(app.defaultSize.w, viewportW - MARGIN * 2);
    const height = Math.min(app.defaultSize.h, viewportH - MENU_BAR_HEIGHT - DOCK_INSET - MARGIN);
    const bounds = clampFloatingBounds(
      {
        x: Math.max(MARGIN, Math.round((viewportW - width) / 2) + offset * 26),
        y: Math.max(MENU_BAR_HEIGHT + 10, MENU_BAR_HEIGHT + 18 + offset * 22),
        w: width,
        h: height,
      },
      app.minSize.w,
      app.minSize.h,
    );

    const win: WindowState = {
      id: newId(),
      appId: 'remote-app',
      remoteApp: remote,
      ...bounds,
      z: state.nextZ + 1,
      minimized: false,
      maximized: false,
      snap: null,
    };

    set({
      windows: [...state.windows, win],
      activeId: win.id,
      nextZ: state.nextZ + 1,
      launchpadOpen: false,
      commandOpen: false,
      notificationsOpen: false,
      accountOpen: false,
      overviewOpen: false,
      snapPreview: null,
    });
  },

  closeWindow: (id) => {
    const state = get();
    const windows = state.windows.filter((win) => win.id !== id);
    const activeId = state.activeId === id ? foremostWindowId(windows) : state.activeId;
    const workspaceFileTarget = windows.some((win) => win.appId === 'system-files')
      ? state.workspaceFileTarget
      : null;
    set({
      windows,
      activeId,
      workspaceFileTarget,
      personalAppLaunch: windows.some((win) => win.appId === 'system-personal-apps')
        ? state.personalAppLaunch
        : null,
      xunxingBuildRequested:
        state.xunxingBuildRequested && windows.some((win) => win.appId === 'system-xunxing'),
      xunxingExample: windows.some((win) => win.appId === 'system-xunxing')
        ? state.xunxingExample
        : null,
      // A window can close before its entry frame runs; never leave its marker
      // behind for a later lookup.
      entryFocusWindowId: state.entryFocusWindowId === id ? null : state.entryFocusWindowId,
    });
  },

  focusWindow: (id) => {
    const state = get();
    if (!state.windows.some((win) => win.id === id)) {
      return;
    }
    set({
      windows: state.windows.map((win) =>
        win.id === id ? { ...win, minimized: false, z: state.nextZ + 1 } : win,
      ),
      activeId: id,
      nextZ: state.nextZ + 1,
    });
  },

  minimizeWindow: (id) => {
    const state = get();
    const windows = state.windows.map((win) => (win.id === id ? { ...win, minimized: true } : win));
    const activeId = foremostWindowId(windows);
    set({ windows, activeId });
  },

  toggleMaximize: (id) => {
    const state = get();
    const { w: viewportW, h: viewportH } = viewport();
    const windows = state.windows.map((win) => {
      if (win.id !== id) {
        return win;
      }
      if (win.maximized) {
        const restore = win.restore ?? {
          x: MARGIN * 4,
          y: MENU_BAR_HEIGHT + 18,
          w: Math.min(960, viewportW - MARGIN * 2),
          h: Math.min(640, viewportH - MENU_BAR_HEIGHT - DOCK_INSET),
        };
        return restoreWindowBounds(win, restore, state.workspaceId);
      }
      return {
        ...win,
        restore: rememberFloatingBounds(win),
        ...maximizedBounds(),
        maximized: true,
        snap: null,
      };
    });
    set({ windows, activeId: id });
  },

  snapWindow: (id, layout) => {
    const state = get();
    const windows = state.windows.map((win) => {
      if (win.id !== id) {
        return win;
      }
      if (layout === null) {
        const restore = win.restore ?? {
          x: MARGIN * 4,
          y: MENU_BAR_HEIGHT + 18,
          w: 960,
          h: 640,
        };
        return restoreWindowBounds(win, restore, state.workspaceId);
      }
      return {
        ...win,
        restore: rememberFloatingBounds(win),
        ...(state.workspaceId === 'internal'
          ? snappedBounds(layout)
          : fitSnappedWindow(win, layout)),
        snap: layout,
        maximized: false,
      };
    });
    set({ windows, activeId: id });
  },

  updateBounds: (id, bounds) => {
    const state = get();
    const windows = state.windows.map((win) => {
      if (win.id !== id) {
        return win;
      }
      const app = getApp(win.appId);
      return {
        ...win,
        ...clampFloatingBounds(bounds, app.minSize.w, app.minSize.h),
        maximized: false,
        snap: null,
        restore: undefined,
      };
    });
    set({ windows });
  },

  setLaunchpadOpen: (open) =>
    set({
      launchpadOpen: open,
      commandOpen: false,
      notificationsOpen: false,
      accountOpen: false,
      overviewOpen: false,
    }),
  setCommandOpen: (open) =>
    set({
      commandOpen: open,
      launchpadOpen: false,
      notificationsOpen: false,
      accountOpen: false,
      overviewOpen: false,
    }),
  setNotificationsOpen: (open) =>
    set({
      notificationsOpen: open,
      launchpadOpen: false,
      commandOpen: false,
      accountOpen: false,
      overviewOpen: false,
    }),
  setAccountOpen: (open) =>
    set({
      accountOpen: open,
      launchpadOpen: false,
      commandOpen: false,
      notificationsOpen: false,
      overviewOpen: false,
    }),
  setOverviewOpen: (open) =>
    set({
      overviewOpen: open,
      launchpadOpen: false,
      commandOpen: false,
      notificationsOpen: false,
      accountOpen: false,
    }),
  setSnapPreview: (preview) => {
    if (get().snapPreview !== preview) {
      set({ snapPreview: preview });
    }
  },

  openXunxingBuilder: () => {
    set({ xunxingBuildRequested: true, xunxingExample: null });
    get().openApp('system-xunxing');
  },

  requestPersonalAppDeletion: (target) => {
    if (!get().personalAppDeletion && isPersonalShortcut(`personal-app:${target.appId}`)) {
      set({ personalAppDeletion: target });
    }
  },

  openPersonalAppFromCatalog: (target) => {
    get().openApp('system-personal-apps');
    const { activeId, windows } = get();
    if (windows.some((win) => win.id === activeId && win.appId === 'system-personal-apps')) {
      set({ personalAppLaunch: { ...target, requestId: newId() } });
    }
  },

  openAppStoreDetail: (appId) => {
    set({ appStoreTarget: appId });
    get().openApp('app-store');
  },
  clearAppStoreTarget: () => set({ appStoreTarget: null }),
  consumeEntryFocus: (id) => {
    // Only the instance named by the current marker may clear it, so a late
    // consumer can never swallow a newer window's pending entry request.
    if (get().entryFocusWindowId === id) {
      set({ entryFocusWindowId: null });
    }
  },
  dismissFirstRun: () => {
    if (!get().firstRunDismissed) {
      set({ firstRunDismissed: true });
    }
  },

  setTheme: (theme) => set({ theme }),
  toggleTheme: () => set({ theme: get().theme === 'light' ? 'dark' : 'light' }),
  toggleLowPerf: () => set({ lowPerf: !get().lowPerf }),
  setNotifyEnabled: (enabled) =>
    set({ notifyEnabled: enabled, ...(enabled ? {} : { toasts: [] }) }),
  setDndEnabled: (enabled) => set({ dndEnabled: enabled, ...(enabled ? { toasts: [] } : {}) }),
  setReducedMotion: (enabled) => set({ reducedMotion: enabled }),
  dismissToast: (id) => set({ toasts: get().toasts.filter((toast) => toast.id !== id) }),
  setWallpaper: (index) => {
    if (!Number.isInteger(index)) return;
    set({
      wallpaperIndex: ((index % WALLPAPERS.length) + WALLPAPERS.length) % WALLPAPERS.length,
    });
  },
  cycleWallpaper: () => set({ wallpaperIndex: (get().wallpaperIndex + 1) % WALLPAPERS.length }),

  moveShortcut: (appId, spot) => {
    if (
      !appId ||
      !Number.isInteger(spot.col) ||
      !Number.isInteger(spot.row) ||
      spot.col < 0 ||
      spot.row < 0
    ) {
      return;
    }
    const col = Math.min(SHORTCUT_MAX_INDEX, spot.col);
    const row = Math.min(SHORTCUT_MAX_INDEX, spot.row);
    const shortcutSpots = get().shortcutSpots;
    const existing = shortcutSpots[appId];
    if (existing && existing.col === col && existing.row === row) {
      return;
    }
    set({ shortcutSpots: { ...shortcutSpots, [appId]: { col, row } } });
  },

  hideShortcut: (appId) => {
    if (!appId || get().hiddenShortcuts.includes(appId)) return;
    set({ hiddenShortcuts: [...get().hiddenShortcuts, appId] });
  },

  restoreShortcuts: () => {
    if (get().hiddenShortcuts.length > 0) {
      set({ hiddenShortcuts: [] });
    }
  },

  markAllRead: () =>
    set({
      notifications: get().notifications.map((notification) => ({
        ...notification,
        read: true,
      })),
    }),

  pushNotification: notificationsForAccount(accountGeneration),

  closeAll: () =>
    set({
      windows: [],
      pendingOfficialWindows: [],
      activeId: null,
      snapPreview: null,
      workspaceFileTarget: null,
      personalAppLaunch: null,
      personalAppDeletion: null,
      entryFocusWindowId: null,
    }),

  resetDesktop: () =>
    set({
      windows: [],
      pendingOfficialWindows: [],
      activeId: null,
      nextZ: 1,
      launchpadOpen: false,
      commandOpen: false,
      notificationsOpen: false,
      accountOpen: false,
      overviewOpen: false,
      snapPreview: null,
      workspaceFileTarget: null,
      personalAppLaunch: null,
      personalAppDeletion: null,
      entryFocusWindowId: null,
      toasts: [],
      hiddenShortcuts: [],
      shortcutSpots: {},
    }),
}));

function writeWorkspace(storageKey: string, payload: Partial<PersistedState>) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(payload));
  } catch {
    // The in-memory preference still applies when storage is unavailable.
  }
}

function saveWorkspace(storageKey: string, state: DesktopState) {
  writeWorkspace(storageKey, {
    version: 1,
    windows: [...state.windows, ...state.pendingOfficialWindows],
    nextZ: state.nextZ,
    theme: state.theme,
    lowPerf: state.lowPerf,
    notifyEnabled: state.notifyEnabled,
    dndEnabled: state.dndEnabled,
    reducedMotion: state.reducedMotion,
    wallpaperIndex: state.wallpaperIndex,
    shortcuts: state.shortcutSpots,
    hiddenShortcuts: state.hiddenShortcuts,
    firstRunDismissed: state.firstRunDismissed,
    welcomeSeen: state.welcomeSeen,
  });
}

function flushWorkspace() {
  if (saveTimer === undefined || !currentStorageKey) {
    return;
  }
  window.clearTimeout(saveTimer);
  saveTimer = undefined;
  saveWorkspace(currentStorageKey, useDesktopStore.getState());
}

function removeUnavailableOfficialWindows(storageKey: string, now: number) {
  const persisted = loadPersisted(storageKey);
  if (!Array.isArray(persisted.windows)) return;
  const windows = persisted.windows.filter(
    (win) => typeof win?.appId !== 'string' || hasOfficialAppAccess(win.appId, now),
  );
  if (windows.length < persisted.windows.length) {
    writeWorkspace(storageKey, { ...persisted, windows });
  }
}

function desktopAccountKey(account: { orgId: string; id: string }) {
  return `deos.desktop.v2:${encodeURIComponent(account.orgId)}:${encodeURIComponent(account.id)}`;
}

function hydrateWorkspace(
  nextStorageKey: string | null,
  workspaceId: DesktopWorkspaceId,
  preferences: Partial<PersistedState>,
) {
  flushWorkspace();

  // Hydration must not save the new workspace under the previous scope's key.
  currentStorageKey = null;
  const generation = ++accountGeneration;
  useDesktopStore.setState({
    ...restoreWorkspace(nextStorageKey, workspaceId, preferences),
    pushNotification: notificationsForAccount(generation),
  });
  currentStorageKey = nextStorageKey;
}

export function switchDesktopAccount(account: { orgId: string; id: string } | null) {
  const nextKey = account ? desktopAccountKey(account) : null;
  if (nextKey === accountKey) return;
  accountKey = nextKey;
  officialAppAccess = null;
  scheduleOfficialAppExpiry(Infinity);
  if (nextKey && typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {
      // The unowned legacy state is never restored.
    }
  }
  const preferences = nextKey ? loadPersisted(`${nextKey}:preferences`) : {};
  hydrateWorkspace(nextKey, 'internal', preferences);
}

export function syncDesktopOfficialApps(catalog: ApiApp[] | null) {
  if (catalog) {
    const access = new Map<OfficialAppId, number>();
    for (const app of catalog) {
      const grant = officialAppGrant(app);
      if (grant) access.set(grant.id, grant.expiresAt);
    }
    officialAppAccess = access;
  } else {
    officialAppAccess = null;
  }
  reconcileOfficialAppWindows();
}

function scheduleOfficialAppExpiry(at: number) {
  if (typeof window === 'undefined') return;
  window.clearTimeout(officialAppExpiryTimer);
  officialAppExpiryTimer = undefined;
  if (Number.isFinite(at)) {
    officialAppExpiryTimer = window.setTimeout(
      reconcileOfficialAppWindows,
      Math.min(Math.max(0, at - Date.now()), MAX_TIMER_DELAY),
    );
  }
}

function reconcileOfficialAppWindows() {
  const now = Date.now();
  let nextExpiry = Infinity;
  if (officialAppAccess) {
    for (const [id, end] of officialAppAccess) {
      if (end <= now) officialAppAccess.delete(id);
      else nextExpiry = Math.min(nextExpiry, end);
    }
  }
  scheduleOfficialAppExpiry(nextExpiry);

  const state = useDesktopStore.getState();
  if (officialAppAccess && accountKey && state.workspaceId !== 'internal') {
    removeUnavailableOfficialWindows(accountKey, now);
  }
  const keptWindows = state.windows.filter((win) => hasOfficialAppAccess(win.appId, now));
  const restoredWindows = state.pendingOfficialWindows.filter((win) =>
    hasOfficialAppAccess(win.appId, now),
  );
  const pendingOfficialWindows = officialAppAccess
    ? []
    : [
        ...state.pendingOfficialWindows,
        ...state.windows.filter((win) => isOfficialAppId(win.appId)),
      ];

  const visibleChanged = keptWindows.length !== state.windows.length || restoredWindows.length > 0;
  if (visibleChanged) {
    const windows = [...keptWindows, ...restoredWindows];
    const activeId =
      restoredWindows.length === 0 && keptWindows.some((win) => win.id === state.activeId)
        ? state.activeId
        : foremostWindowId(windows);
    useDesktopStore.setState({ windows, activeId, pendingOfficialWindows });
  } else if (pendingOfficialWindows.length !== state.pendingOfficialWindows.length) {
    useDesktopStore.setState({ pendingOfficialWindows });
  }
}

export function switchDesktopWorkspace(workspaceId: DesktopWorkspaceId) {
  const state = useDesktopStore.getState();
  if (state.workspaceId === workspaceId || !accountKey) return;
  const storageKey = workspaceId === 'internal' ? accountKey : `${accountKey}:${workspaceId}`;
  hydrateWorkspace(storageKey, workspaceId, state);
  if (workspaceId !== 'internal') {
    try {
      window.localStorage.setItem(`${accountKey}:selected`, workspaceId);
    } catch {
      // The in-memory workspace still applies when storage is unavailable.
    }
  }
}

export function systemWorkspaceOf(workspaceId: DesktopWorkspaceId): SystemWorkspaceId {
  return workspaceId === 'team' ? 'team' : 'personal';
}

export function openWorkspaceArtifact(path: string) {
  const state = useDesktopStore.getState();
  if (
    systemWorkspaceOf(state.workspaceId) !== 'personal' ||
    path
      .split('/')
      .some((part) => !part || part === '.' || part === '..' || /[\\:\u0000]/.test(part))
  ) {
    return;
  }
  state.openApp('system-files');
  useDesktopStore.setState({ workspaceFileTarget: { path } });
}

if (typeof window !== 'undefined') {
  useDesktopStore.subscribe((state, previous) => {
    const storageKey = currentStorageKey;
    const preferencesChanged =
      state.theme !== previous.theme ||
      state.lowPerf !== previous.lowPerf ||
      state.notifyEnabled !== previous.notifyEnabled ||
      state.dndEnabled !== previous.dndEnabled ||
      state.reducedMotion !== previous.reducedMotion ||
      state.wallpaperIndex !== previous.wallpaperIndex;
    // Dismissal must survive an immediate sign-out, so write it synchronously
    // instead of waiting for the debounced layout save.
    const firstRunChanged = state.firstRunDismissed !== previous.firstRunDismissed;
    if (
      !storageKey ||
      (state.windows === previous.windows &&
        state.pendingOfficialWindows === previous.pendingOfficialWindows &&
        state.nextZ === previous.nextZ &&
        !preferencesChanged &&
        !firstRunChanged &&
        state.shortcutSpots === previous.shortcutSpots &&
        state.hiddenShortcuts === previous.hiddenShortcuts)
    ) {
      return;
    }

    window.clearTimeout(saveTimer);
    saveTimer = undefined;
    if (preferencesChanged || firstRunChanged) {
      saveWorkspace(storageKey, state);
      if (preferencesChanged) {
        try {
          window.localStorage.setItem(
            `${accountKey}:preferences`,
            JSON.stringify({
              version: 1,
              theme: state.theme,
              lowPerf: state.lowPerf,
              notifyEnabled: state.notifyEnabled,
              dndEnabled: state.dndEnabled,
              reducedMotion: state.reducedMotion,
              wallpaperIndex: state.wallpaperIndex,
            }),
          );
        } catch {
          // The in-memory preferences still apply when storage is unavailable.
        }
      }
    } else {
      saveTimer = window.setTimeout(() => {
        saveTimer = undefined;
        saveWorkspace(storageKey, state);
      }, 400);
    }
  });

  // A debounced layout change must survive tab close, navigation and mobile
  // backgrounding instead of waiting for the 400ms window to elapse.
  window.addEventListener('pagehide', flushWorkspace);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushWorkspace();
    }
  });
}
