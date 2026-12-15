import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveShortcutSpots } from './shortcutLayout';
import { switchDesktopAccount, switchDesktopWorkspace, useDesktopStore } from './desktopStore';

function desktopKey(orgId: string, id: string): string {
  return `deos.desktop.v2:${encodeURIComponent(orgId)}:${encodeURIComponent(id)}`;
}

function storedShortcuts(key: string): unknown {
  const raw = window.localStorage.getItem(key);
  if (!raw) return null;
  return (JSON.parse(raw) as { shortcuts?: unknown }).shortcuts;
}

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  // Drop the cached account so each test hydrates from its own storage key.
  switchDesktopAccount(null);
  useDesktopStore.setState({
    windows: [],
    activeId: null,
    shortcutSpots: {},
    hiddenShortcuts: [],
  });
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('desktop wallpaper persistence', () => {
  it('restores the selected wallpaper and a later cycle without waiting for a layout save', () => {
    const account = { orgId: 'org-wallpaper', id: 'user-pick' };
    switchDesktopAccount(account);
    useDesktopStore.getState().setWallpaper(3);
    switchDesktopAccount(null);
    expect(useDesktopStore.getState().wallpaperIndex).toBe(0);
    switchDesktopAccount(account);
    expect(useDesktopStore.getState().wallpaperIndex).toBe(3);

    useDesktopStore.getState().cycleWallpaper();
    switchDesktopAccount(null);
    switchDesktopAccount(account);
    expect(useDesktopStore.getState().wallpaperIndex).toBe(4);
  });

  it('keeps the wallpaper across workspaces and changes to other preferences', () => {
    const account = { orgId: 'org-wallpaper', id: 'user-workspace' };
    switchDesktopAccount(account);
    switchDesktopWorkspace('personal');
    const store = useDesktopStore.getState();
    store.setWallpaper(2);
    store.setTheme('light');
    store.toggleLowPerf();

    switchDesktopAccount(null);
    switchDesktopAccount(account);
    expect(useDesktopStore.getState()).toMatchObject({
      theme: 'light',
      lowPerf: true,
      wallpaperIndex: 2,
    });
  });

  it('recovers legacy wallpaper from the layout when old or invalid preferences omit it', () => {
    const account = { orgId: 'org-wallpaper', id: 'user-legacy' };
    const key = desktopKey(account.orgId, account.id);
    window.localStorage.setItem(key, JSON.stringify({ version: 1, wallpaperIndex: 5 }));
    window.localStorage.setItem(
      `${key}:preferences`,
      JSON.stringify({ version: 1, theme: 'light', lowPerf: true }),
    );

    switchDesktopAccount(account);
    expect(useDesktopStore.getState()).toMatchObject({
      theme: 'light',
      lowPerf: true,
      wallpaperIndex: 5,
    });

    switchDesktopAccount(null);
    window.localStorage.setItem(
      `${key}:preferences`,
      JSON.stringify({ version: 1, theme: 'light', wallpaperIndex: 2.5 }),
    );
    switchDesktopAccount(account);
    expect(useDesktopStore.getState().wallpaperIndex).toBe(5);
  });
});

describe('desktopStore shortcut persistence', () => {
  it('updates shortcuts in memory immediately and flushes after 400ms', () => {
    switchDesktopAccount({ orgId: 'org-write', id: 'user-write' });
    const key = desktopKey('org-write', 'user-write');
    window.localStorage.removeItem(key);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');

    useDesktopStore.getState().moveShortcut('app-store', { col: 2, row: 3 });

    expect(useDesktopStore.getState().shortcutSpots['app-store']).toEqual({
      col: 2,
      row: 3,
    });
    expect(window.localStorage.getItem(key)).toBeNull();
    expect(setItem).not.toHaveBeenCalled();

    vi.advanceTimersByTime(399);
    expect(window.localStorage.getItem(key)).toBeNull();

    vi.advanceTimersByTime(1);
    expect(setItem).toHaveBeenCalledTimes(1);
    const raw = window.localStorage.getItem(key);
    expect(raw).not.toBeNull();
    const payload = JSON.parse(raw as string) as {
      version: number;
      shortcuts: Record<string, unknown>;
    };
    expect(payload.version).toBe(1);
    expect(payload.shortcuts['app-store']).toEqual({ col: 2, row: 3 });
  });

  it('coalesces rapid moves into one debounced write with the final value', () => {
    switchDesktopAccount({ orgId: 'org-coalesce', id: 'user-coalesce' });
    const key = desktopKey('org-coalesce', 'user-coalesce');
    window.localStorage.removeItem(key);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');

    useDesktopStore.getState().moveShortcut('app-store', { col: 1, row: 1 });
    vi.advanceTimersByTime(200);
    useDesktopStore.getState().moveShortcut('app-store', { col: 2, row: 2 });

    expect(useDesktopStore.getState().shortcutSpots['app-store']).toEqual({
      col: 2,
      row: 2,
    });
    expect(window.localStorage.getItem(key)).toBeNull();

    vi.advanceTimersByTime(400);

    expect(setItem).toHaveBeenCalledTimes(1);
    expect(storedShortcuts(key)).toEqual({ 'app-store': { col: 2, row: 2 } });
  });

  it('persists hidden shortcuts per account and clears them on restore', () => {
    const account = { orgId: 'org-hidden', id: 'user-hidden' };
    switchDesktopAccount(account);
    const key = desktopKey(account.orgId, account.id);
    window.localStorage.removeItem(key);

    useDesktopStore.getState().hideShortcut('system-files');
    useDesktopStore.getState().hideShortcut('system-files');
    expect(useDesktopStore.getState().hiddenShortcuts).toEqual(['system-files']);

    vi.advanceTimersByTime(400);
    const payload = JSON.parse(window.localStorage.getItem(key) as string) as {
      hiddenShortcuts?: string[];
    };
    expect(payload.hiddenShortcuts).toEqual(['system-files']);

    switchDesktopAccount(null);
    expect(useDesktopStore.getState().hiddenShortcuts).toEqual([]);

    switchDesktopAccount(account);
    expect(useDesktopStore.getState().hiddenShortcuts).toEqual(['system-files']);
    useDesktopStore.getState().restoreShortcuts();
    expect(useDesktopStore.getState().hiddenShortcuts).toEqual([]);
  });

  it('restores valid spots and drops invalid ones for the account', () => {
    const orgId = 'org-restore';
    const id = 'user-restore';
    const key = desktopKey(orgId, id);
    window.localStorage.setItem(
      key,
      JSON.stringify({
        version: 1,
        windows: [],
        nextZ: 1,
        theme: 'dark',
        lowPerf: false,
        wallpaperIndex: 0,
        shortcuts: {
          'app-store': { col: 1, row: 2 },
          'system-files': { col: 0, row: 0 },
          negative: { col: -1, row: 0 },
          fraction: { col: 1.5, row: 0 },
          string: { col: '2', row: 0 },
          over: { col: 101, row: 0 },
          nullEntry: null,
        },
      }),
    );

    switchDesktopAccount({ orgId, id });

    expect(useDesktopStore.getState().shortcutSpots).toEqual({
      'app-store': { col: 1, row: 2 },
      'system-files': { col: 0, row: 0 },
    });
  });

  it('restores an empty map from wrong versions, corrupt JSON and bad shapes', () => {
    const orgId = 'org-bad-storage';
    const cases: Array<[string, string]> = [
      ['user-corrupt', '{not json'],
      ['user-wrong-version', JSON.stringify({ version: 2, shortcuts: { a: { col: 0, row: 0 } } })],
      ['user-array', JSON.stringify({ version: 1, shortcuts: [{ col: 0, row: 0 }] })],
      ['user-string', JSON.stringify({ version: 1, shortcuts: 'nope' })],
      ['user-null', JSON.stringify({ version: 1, shortcuts: null })],
      ['user-missing', JSON.stringify({ version: 1 })],
    ];

    for (const [id, raw] of cases) {
      window.localStorage.setItem(desktopKey(orgId, id), raw);
      switchDesktopAccount({ orgId, id });
      expect(useDesktopStore.getState().shortcutSpots).toEqual({});
    }
  });

  it('keeps persisted spots intact when the grid shrinks', () => {
    const orgId = 'org-shrink';
    const id = 'user-shrink';
    const key = desktopKey(orgId, id);
    const persisted = { 'app-store': { col: 3, row: 3 } };
    window.localStorage.setItem(
      key,
      JSON.stringify({
        version: 1,
        windows: [],
        nextZ: 1,
        theme: 'dark',
        lowPerf: false,
        wallpaperIndex: 0,
        shortcuts: persisted,
      }),
    );

    switchDesktopAccount({ orgId, id });
    expect(useDesktopStore.getState().shortcutSpots).toEqual(persisted);

    const saved = { 'app-store': { col: 3, row: 3 } };
    const resolved = resolveShortcutSpots(['app-store'], saved, { columns: 2, rows: 2 });
    expect(resolved).toEqual({ 'app-store': { col: 0, row: 0 } });
    expect(saved).toEqual({ 'app-store': { col: 3, row: 3 } });

    vi.advanceTimersByTime(400);
    expect(storedShortcuts(key)).toEqual({ 'app-store': { col: 3, row: 3 } });
  });
});

describe('desktop layout hydration', () => {
  it('drops windows and shortcut spots for an app removed from the registry', () => {
    const orgId = 'org-stale-layout';
    const id = 'user-stale-layout';
    window.localStorage.setItem(
      desktopKey(orgId, id),
      JSON.stringify({
        version: 1,
        windows: [
          {
            id: 'window-tasks',
            appId: 'system-tasks',
            x: 120,
            y: 80,
            w: 900,
            h: 600,
            z: 2,
            minimized: false,
            maximized: false,
            snap: null,
          },
          {
            id: 'window-settings',
            appId: 'system-settings',
            x: 60,
            y: 60,
            w: 700,
            h: 500,
            z: 1,
            minimized: false,
            maximized: false,
            snap: null,
          },
        ],
        nextZ: 3,
        theme: 'dark',
        lowPerf: false,
        wallpaperIndex: 0,
        shortcuts: {
          'system-tasks': { col: 1, row: 1 },
          'system-settings': { col: 0, row: 2 },
        },
      }),
    );

    switchDesktopAccount({ orgId, id });

    const state = useDesktopStore.getState();
    expect(state.windows.map(({ appId }) => appId)).toEqual(['system-settings']);
    expect(state.shortcutSpots).toEqual({ 'system-settings': { col: 0, row: 2 } });
  });
});

describe('remote app windows', () => {
  const remote = {
    appId: 'remote-demo',
    name: '远程演示',
    entryUrl: 'https://apps.example.com/demo/',
    origin: 'https://apps.example.com',
    permissions: ['host.notify'],
  };

  it('reuses one window per remote app and persists its payload', () => {
    const orgId = 'org-remote';
    const id = 'user-remote';
    const key = desktopKey(orgId, id);
    switchDesktopAccount({ orgId, id });
    useDesktopStore.setState({ workspaceId: 'internal', windows: [], activeId: null, nextZ: 1 });

    useDesktopStore.getState().openRemoteApp(remote);
    const opened = useDesktopStore.getState().windows;
    expect(opened).toHaveLength(1);
    expect(opened[0]?.appId).toBe('remote-app');
    expect(opened[0]?.remoteApp).toEqual(remote);

    useDesktopStore.getState().openRemoteApp({ ...remote, name: '远程演示（再次打开）' });
    const reused = useDesktopStore.getState().windows;
    expect(reused).toHaveLength(1);
    expect(reused[0]?.id).toBe(opened[0]?.id);

    vi.advanceTimersByTime(400);
    const raw = window.localStorage.getItem(key);
    expect(raw).not.toBeNull();
    const payload = JSON.parse(raw as string) as {
      windows: Array<{ remoteApp?: unknown }>;
    };
    expect(payload.windows[0]?.remoteApp).toEqual(remote);

    switchDesktopAccount(null);
    switchDesktopAccount({ orgId, id });
    expect(useDesktopStore.getState().windows[0]?.remoteApp).toEqual(remote);
  });

  it('drops remote windows that lost their payload on restore', () => {
    const orgId = 'org-remote-bad';
    const id = 'user-remote-bad';
    window.localStorage.setItem(
      desktopKey(orgId, id),
      JSON.stringify({
        version: 1,
        windows: [
          {
            id: 'window-bad',
            appId: 'remote-app',
            x: 10,
            y: 10,
            w: 500,
            h: 400,
            z: 1,
            minimized: false,
            maximized: false,
            snap: null,
          },
        ],
        nextZ: 2,
        theme: 'dark',
        lowPerf: false,
        wallpaperIndex: 0,
      }),
    );

    switchDesktopAccount(null);
    switchDesktopAccount({ orgId, id });
    expect(useDesktopStore.getState().windows).toEqual([]);
  });

  it('never requests generic entry focus for a remote window', () => {
    switchDesktopAccount({ orgId: 'org-remote-entry', id: 'user-remote-entry' });
    useDesktopStore.setState({ windows: [], activeId: null, nextZ: 1, entryFocusWindowId: null });

    useDesktopStore.getState().openRemoteApp(remote);

    expect(useDesktopStore.getState().windows).toHaveLength(1);
    expect(useDesktopStore.getState().entryFocusWindowId).toBeNull();
  });
});

describe('maximized windows', () => {
  it('fills the work area above the taskbar and restores the floating bounds', () => {
    switchDesktopAccount({ orgId: 'org-maximize', id: 'user-maximize' });
    switchDesktopWorkspace('internal');
    useDesktopStore.setState({ windows: [], activeId: null, nextZ: 1, entryFocusWindowId: null });

    useDesktopStore.getState().openApp('system-files');
    const opened = useDesktopStore.getState().windows[0]!;
    const floating = { x: opened.x, y: opened.y, w: opened.w, h: opened.h };

    useDesktopStore.getState().toggleMaximize(opened.id);
    expect(useDesktopStore.getState().windows[0]).toMatchObject({
      ...floating,
      x: 0,
      y: 0,
      w: window.innerWidth,
      h: window.innerHeight - 84,
      maximized: true,
    });

    useDesktopStore.getState().toggleMaximize(opened.id);
    expect(useDesktopStore.getState().windows[0]).toMatchObject({ ...floating, maximized: false });
  });
});

describe('desktop entry focus marker', () => {
  it('marks only a newly created local window and only that instance consumes it', () => {
    const account = { orgId: 'org-entry', id: 'user-entry' };
    switchDesktopAccount(account);
    useDesktopStore.setState({ windows: [], activeId: null, nextZ: 1, entryFocusWindowId: null });
    const key = desktopKey(account.orgId, account.id);

    useDesktopStore.getState().openApp('system-files');
    const opened = useDesktopStore.getState().windows[0]!;
    expect(useDesktopStore.getState().entryFocusWindowId).toBe(opened.id);

    useDesktopStore.getState().consumeEntryFocus('stale-window');
    expect(useDesktopStore.getState().entryFocusWindowId).toBe(opened.id);
    useDesktopStore.getState().consumeEntryFocus(opened.id);
    expect(useDesktopStore.getState().entryFocusWindowId).toBeNull();

    // Reopening an already-open window uses the trusted activation path.
    useDesktopStore.getState().openApp('system-files');
    expect(useDesktopStore.getState().windows).toHaveLength(1);
    expect(useDesktopStore.getState().entryFocusWindowId).toBeNull();

    vi.advanceTimersByTime(400);
    const saved = JSON.parse(window.localStorage.getItem(key) as string) as Record<string, unknown>;
    expect(saved).not.toHaveProperty('entryFocusWindowId');
  });

  it('never inherits a marker from hydration, workspace switches or resets', () => {
    const account = { orgId: 'org-entry-reset', id: 'user-entry-reset' };
    switchDesktopAccount(account);
    useDesktopStore.setState({ windows: [], activeId: null, nextZ: 1, entryFocusWindowId: null });

    useDesktopStore.getState().openApp('system-files');
    expect(useDesktopStore.getState().entryFocusWindowId).not.toBeNull();

    switchDesktopWorkspace('personal');
    expect(useDesktopStore.getState().entryFocusWindowId).toBeNull();

    useDesktopStore.getState().openApp('system-files');
    expect(useDesktopStore.getState().entryFocusWindowId).not.toBeNull();
    switchDesktopAccount({ orgId: 'org-entry-reset', id: 'user-other' });
    expect(useDesktopStore.getState().entryFocusWindowId).toBeNull();

    useDesktopStore.getState().openApp('system-settings');
    expect(useDesktopStore.getState().entryFocusWindowId).not.toBeNull();
    useDesktopStore.getState().closeAll();
    expect(useDesktopStore.getState().entryFocusWindowId).toBeNull();

    useDesktopStore.getState().openApp('system-settings');
    expect(useDesktopStore.getState().entryFocusWindowId).not.toBeNull();
    useDesktopStore.getState().resetDesktop();
    expect(useDesktopStore.getState().entryFocusWindowId).toBeNull();
  });
});

describe('desktop welcome notice', () => {
  it('delivers the welcome notice once per account instead of on every hydration', () => {
    const account = { orgId: 'org-welcome', id: 'user-welcome' };
    switchDesktopAccount(account);
    expect(useDesktopStore.getState().notifications.map((item) => item.title)).toEqual([
      '数字员工 OS',
    ]);

    switchDesktopAccount(null);
    switchDesktopAccount(account);
    expect(useDesktopStore.getState().notifications).toEqual([]);
  });

  it('keeps the welcome notice for a different account on the same org', () => {
    switchDesktopAccount({ orgId: 'org-welcome', id: 'user-a' });
    switchDesktopAccount({ orgId: 'org-welcome', id: 'user-b' });
    expect(useDesktopStore.getState().notifications).toHaveLength(1);
  });
});

describe('first-run picks state', () => {
  it('keeps dismissal scoped to the account and writes it without waiting for a timer', () => {
    const accountA = { orgId: 'org-first-run', id: 'user-a' };
    const accountB = { orgId: 'org-first-run', id: 'user-b' };
    const key = desktopKey(accountA.orgId, accountA.id);

    switchDesktopAccount(accountA);
    expect(useDesktopStore.getState().firstRunDismissed).toBe(false);

    useDesktopStore.getState().dismissFirstRun();

    expect(useDesktopStore.getState().firstRunDismissed).toBe(true);
    const raw = window.localStorage.getItem(key);
    expect(raw).not.toBeNull();
    expect((JSON.parse(raw as string) as { firstRunDismissed?: boolean }).firstRunDismissed).toBe(
      true,
    );

    switchDesktopAccount(accountB);
    expect(useDesktopStore.getState().firstRunDismissed).toBe(false);

    switchDesktopAccount(accountA);
    expect(useDesktopStore.getState().firstRunDismissed).toBe(true);
  });

  it('clears a pending app-store target when the account changes', () => {
    switchDesktopAccount({ orgId: 'org-first-target', id: 'user-target' });
    useDesktopStore.getState().openAppStoreDetail('official-quote');
    expect(useDesktopStore.getState().appStoreTarget).toBe('official-quote');

    switchDesktopAccount({ orgId: 'org-first-target', id: 'user-other' });
    expect(useDesktopStore.getState().appStoreTarget).toBeNull();
  });
});
