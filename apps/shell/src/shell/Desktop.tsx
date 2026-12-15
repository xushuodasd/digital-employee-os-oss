import { useEffect, useLayoutEffect, useReducer, useState, type MouseEvent } from 'react';
import {
  AppWindow,
  EyeOff,
  Image as ImageIcon,
  LayoutGrid,
  Maximize2,
  Minus,
  Palette,
  PanelRightClose,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { useSessionStore } from '../session/sessionStore';
import { AccountMenu } from './AccountMenu';
import { CommandPalette } from './CommandPalette';
import { DesktopContextMenu, type DesktopMenuAction } from './DesktopContextMenu';
import { fitWindowToViewport, switchDesktopWorkspace, useDesktopStore } from './desktopStore';
import { FluentTaskbar, type WindowMenuRequest } from './FluentTaskbar';
import { DesktopSurface, type ShortcutMenuRequest } from './DesktopSurface';
import { DesktopToasts } from './DesktopToasts';
import { launchApp } from './launcher';
import { Launchpad } from './Launchpad';
import { NotificationCenter } from './NotificationCenter';
import { WindowFrame } from './WindowFrame';
import { wallpaperAt } from './wallpapers';
import { isPersonalShortcut, type ShortcutId } from './types';
import { PersonalAppDeleteDialog } from './PersonalAppDeleteDialog';
import { useReleasedPersonalApps } from './releasedPersonalApps';
import './fluent.css';
import './system-workspace.css';

type DesktopMenuState =
  | { kind: 'desktop'; x: number; y: number }
  | { kind: 'icon'; x: number; y: number; appId: ShortcutId; appName: string }
  | {
      kind: 'window';
      x: number;
      y: number;
      windowId: string;
      appName: string;
      minimized: boolean;
    };

export function Desktop() {
  const accountKey = useSessionStore(({ status, token, user }) =>
    status === 'signedIn' && token && user ? JSON.stringify([user.orgId, user.id]) : null,
  );

  return accountKey ? <DesktopWorkspace key={accountKey} /> : null;
}

function DesktopWorkspace() {
  const releasedApps = useReleasedPersonalApps();
  const token = useSessionStore((state) => state.token);
  const deletion = useDesktopStore((state) => state.personalAppDeletion);
  const windows = useDesktopStore((state) => state.windows);
  const activeId = useDesktopStore((state) => state.activeId);
  const theme = useDesktopStore((state) => state.theme);
  const lowPerf = useDesktopStore((state) => state.lowPerf);
  const reducedMotion = useDesktopStore((state) => state.reducedMotion);
  const snapPreview = useDesktopStore((state) => state.snapPreview);
  const workspaceId = useDesktopStore((state) => state.workspaceId);
  const wallpaperIndex = useDesktopStore((state) => state.wallpaperIndex);
  const cycleWallpaper = useDesktopStore((state) => state.cycleWallpaper);
  const closeAll = useDesktopStore((state) => state.closeAll);
  const resetDesktop = useDesktopStore((state) => state.resetDesktop);
  const openApp = useDesktopStore((state) => state.openApp);
  const hiddenShortcuts = useDesktopStore((state) => state.hiddenShortcuts);
  const hideShortcut = useDesktopStore((state) => state.hideShortcut);
  const restoreShortcuts = useDesktopStore((state) => state.restoreShortcuts);
  const minimizeWindow = useDesktopStore((state) => state.minimizeWindow);
  const closeWindow = useDesktopStore((state) => state.closeWindow);
  const focusWindow = useDesktopStore((state) => state.focusWindow);
  const wallpaper = wallpaperAt(wallpaperIndex);
  const [, refreshViewport] = useReducer((revision: number) => revision + 1, 0);
  const [menu, setMenu] = useState<DesktopMenuState | null>(null);

  useLayoutEffect(() => switchDesktopWorkspace('internal'), []);

  useEffect(() => {
    window.addEventListener('resize', refreshViewport);
    return () => window.removeEventListener('resize', refreshViewport);
  }, []);

  useEffect(() => {
    const session = useSessionStore.getState();
    if (token && !session.apps.length && !session.appsLoading) {
      void session.loadApps();
    }
  }, [token]);

  useEffect(() => {
    void useSessionStore.getState().refreshServerUnread();
    let lastRefresh = Date.now();
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastRefresh < 30_000) return;
      lastRefresh = Date.now();
      void useSessionStore.getState().refreshServerUnread();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'OS 工作台｜七曜';
    return () => {
      document.title = previousTitle;
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    return () => {
      delete document.documentElement.dataset.theme;
    };
  }, [theme]);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        const state = useDesktopStore.getState();
        state.setCommandOpen(!state.commandOpen);
        return;
      }
      if (event.key === 'Escape') {
        const state = useDesktopStore.getState();
        if (state.commandOpen) {
          state.setCommandOpen(false);
        } else if (state.launchpadOpen) {
          state.setLaunchpadOpen(false);
        } else if (state.notificationsOpen) {
          state.setNotificationsOpen(false);
        } else if (state.accountOpen) {
          state.setAccountOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!menu) return;
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Element && event.target.closest('.system-context-menu')) return;
      setMenu(null);
    }
    function dismissWithEscape(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') setMenu(null);
    }
    document.addEventListener('pointerdown', dismiss);
    window.addEventListener('keydown', dismissWithEscape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('keydown', dismissWithEscape);
    };
  }, [menu]);

  if (workspaceId !== 'internal') return null;

  const targetWindow =
    menu?.kind === 'window' ? windows.find((win) => win.id === menu.windowId) : undefined;
  const restoreShortcutAction: DesktopMenuAction = {
    label: '还原桌面图标',
    icon: LayoutGrid,
    run: restoreShortcuts,
  };
  const desktopActions: DesktopMenuAction[] = [
    {
      label: '下一张壁纸',
      icon: ImageIcon,
      run: cycleWallpaper,
    },
    {
      label: '个性化…',
      icon: Palette,
      run: () => openApp('system-settings'),
    },
    {
      label: '关闭全部窗口',
      icon: PanelRightClose,
      separatorBefore: true,
      disabled: windows.length === 0,
      run: closeAll,
    },
    ...(hiddenShortcuts.length > 0 ? [restoreShortcutAction] : []),
    {
      label: '重置桌面',
      icon: RotateCcw,
      danger: true,
      separatorBefore: true,
      run: () => {
        if (window.confirm('重置桌面？当前窗口会关闭，窗口位置与桌面图标会恢复默认。')) {
          resetDesktop();
        }
      },
    },
  ];
  const iconActions: DesktopMenuAction[] =
    menu?.kind === 'icon'
      ? [
          {
            label: '打开',
            icon: AppWindow,
            run: () => void launchApp(menu.appId),
          },
          {
            label: '从桌面移除',
            icon: EyeOff,
            separatorBefore: true,
            run: () => hideShortcut(menu.appId),
          },
          ...(isPersonalShortcut(menu.appId)
            ? [
                {
                  label: '删除应用…',
                  icon: Trash2,
                  danger: true,
                  run: () =>
                    useDesktopStore.getState().requestPersonalAppDeletion({
                      appId: menu.appId.slice('personal-app:'.length),
                      title: menu.appName,
                    }),
                },
              ]
            : []),
        ]
      : [];
  const windowActions: DesktopMenuAction[] =
    menu?.kind === 'window' && targetWindow
      ? [
          {
            label: targetWindow.minimized ? '还原' : '最小化',
            icon: targetWindow.minimized ? Maximize2 : Minus,
            run: () => {
              if (targetWindow.minimized) {
                focusWindow(targetWindow.id);
              } else {
                minimizeWindow(targetWindow.id);
              }
            },
          },
          {
            label: '关闭窗口',
            icon: X,
            danger: true,
            separatorBefore: true,
            run: () => closeWindow(targetWindow.id),
          },
        ]
      : [];
  const actions: DesktopMenuAction[] =
    menu?.kind === 'desktop' ? desktopActions : menu?.kind === 'icon' ? iconActions : windowActions;
  const menuLabel =
    menu?.kind === 'desktop'
      ? '桌面菜单'
      : menu?.kind === 'icon'
        ? `${menu.appName}菜单`
        : menu?.kind === 'window'
          ? `${menu.appName}任务栏菜单`
          : '';

  return (
    <div
      className="desktop"
      data-theme={theme}
      data-perf={lowPerf ? 'low' : 'normal'}
      data-motion={reducedMotion ? 'reduce' : 'full'}
    >
      <button
        type="button"
        className={`wallpaper ${wallpaper.id === 'obsidian' ? 'wallpaper--obsidian' : 'wallpaper--photo'}`}
        aria-label={`切换壁纸（当前 ${wallpaper.name}）`}
        title={`切换壁纸（当前：${wallpaper.name}）`}
        style={wallpaper.url ? { backgroundImage: `url("${wallpaper.url}")` } : undefined}
        onDoubleClick={cycleWallpaper}
        onKeyDown={(event) => {
          if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) {
            return;
          }
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          setMenu({
            kind: 'desktop',
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          });
        }}
        onContextMenu={(event: MouseEvent<HTMLButtonElement>) => {
          event.preventDefault();
          setMenu({ kind: 'desktop', x: event.clientX, y: event.clientY });
        }}
      />
      <DesktopSurface
        releasedApps={releasedApps}
        onShortcutMenu={({ appId, appName, x, y }: ShortcutMenuRequest) =>
          setMenu({ kind: 'icon', appId, appName, x, y })
        }
      />

      <div className="windows-layer">
        {windows.map((win) => (
          <WindowFrame key={win.id} win={fitWindowToViewport(win)} active={win.id === activeId} />
        ))}
      </div>

      {snapPreview ? (
        <div className={`snap-preview snap-preview--${snapPreview}`} aria-hidden="true" />
      ) : null}

      <FluentTaskbar
        onWindowMenu={({ windowId, appName, minimized, x, y }: WindowMenuRequest) =>
          setMenu({ kind: 'window', windowId, appName, minimized, x, y })
        }
      />
      <DesktopToasts />
      <Launchpad releasedApps={releasedApps} />
      <CommandPalette releasedApps={releasedApps} />
      <NotificationCenter />
      <AccountMenu />
      {deletion && <PersonalAppDeleteDialog key={deletion.appId} target={deletion} />}
      {menu && !(menu.kind === 'window' && !targetWindow) ? (
        <DesktopContextMenu
          className="desktop-context-menu"
          placement={menu.kind === 'window' ? 'above' : 'below'}
          label={menuLabel}
          x={menu.x}
          y={menu.y}
          actions={actions}
          onDismiss={() => setMenu(null)}
          onSelect={({ run }) => {
            setMenu(null);
            run();
          }}
        />
      ) : null}
    </div>
  );
}
