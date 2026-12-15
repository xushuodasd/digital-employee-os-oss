import { useEffect, useState } from 'react';
import { Bell, LayoutGrid, Monitor } from 'lucide-react';
import { useSessionStore } from '../session/sessionStore';
import { replacePortalLocation } from '../portal/routes';
import { launchApp, useInstalledDesktopApps } from './launcher';
import { useDesktopStore } from './desktopStore';

export type WindowMenuRequest = {
  windowId: string;
  appName: string;
  minimized: boolean;
  x: number;
  y: number;
};

type FluentTaskbarProps = {
  onWindowMenu?: (request: WindowMenuRequest) => void;
};

export function FluentTaskbar({ onWindowMenu }: FluentTaskbarProps = {}) {
  const dockApps = useInstalledDesktopApps();
  const user = useSessionStore((state) => state.user);
  const windows = useDesktopStore((state) => state.windows);
  const activeId = useDesktopStore((state) => state.activeId);
  const focusWindow = useDesktopStore((state) => state.focusWindow);
  const launchpadOpen = useDesktopStore((state) => state.launchpadOpen);
  const accountOpen = useDesktopStore((state) => state.accountOpen);
  const notificationsOpen = useDesktopStore((state) => state.notificationsOpen);
  const setLaunchpadOpen = useDesktopStore((state) => state.setLaunchpadOpen);
  const setAccountOpen = useDesktopStore((state) => state.setAccountOpen);
  const setNotificationsOpen = useDesktopStore((state) => state.setNotificationsOpen);
  const markAllRead = useDesktopStore((state) => state.markAllRead);
  const notifications = useDesktopStore((state) => state.notifications);
  const dndEnabled = useDesktopStore((state) => state.dndEnabled);
  const serverUnread = useSessionStore((state) => state.serverUnread);

  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const running = new Set(windows.map((win) => win.appId));
  const activeWindow = windows.find((win) => win.id === activeId && !win.minimized);
  // The dock only shows the group separators when the centre group has content;
  // otherwise the two hairlines would bracket an empty gap.
  const hasCenterItems =
    dockApps.some((app) => running.has(app.id)) || windows.some((win) => win.personalProgram);
  const unread = notifications.filter((notification) => !notification.read).length + serverUnread;
  const initial = user?.displayName.trim().slice(0, 1).toUpperCase() || 'D';

  const time = new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now);
  const date = new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const fullDate = new Intl.DateTimeFormat('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(now);

  return (
    <nav className="taskbar dock" aria-label="任务栏">
      <div className="taskbar-left">
        {/* 开始按钮（启动台）— `.dock-launchpad` 保留 E2E 兼容 */}
        <button
          type="button"
          className={`taskbar-btn taskbar-start dock-launchpad ${launchpadOpen ? 'active' : ''}`}
          aria-label="启动台"
          aria-pressed={launchpadOpen}
          onClick={() => setLaunchpadOpen(!launchpadOpen)}
        >
          <span className="taskbar-start-tile" aria-hidden="true">
            <LayoutGrid size={22} strokeWidth={1.8} className="icon-stroke" aria-hidden="true" />
          </span>
          <span className="taskbar-tip">启动台</span>
        </button>
        <button
          type="button"
          className="taskbar-btn"
          aria-label="返回控制台"
          title="返回控制台"
          onClick={() => replacePortalLocation('/console')}
        >
          <Monitor size={22} strokeWidth={1.6} aria-hidden="true" />
          <span className="taskbar-tip">返回控制台</span>
        </button>
        {hasCenterItems ? <span className="taskbar-sep" aria-hidden="true" /> : null}
      </div>

      <div className="taskbar-center">
        {dockApps
          .filter((app) => running.has(app.id))
          .map((app) => {
            const Icon = app.icon;
            const isActive = activeWindow?.appId === app.id;
            const isRunning = running.has(app.id);
            const appWindow = windows
              .filter((win) => win.appId === app.id)
              .sort((a, b) => b.z - a.z)
              .at(0);
            const openMenu = (x: number, y: number) => {
              if (!appWindow) return;
              onWindowMenu?.({
                windowId: appWindow.id,
                appName: app.name,
                minimized: appWindow.minimized,
                x,
                y,
              });
            };
            return (
              <button
                key={app.id}
                type="button"
                className={`taskbar-btn taskbar-app ${isRunning ? 'running' : ''} ${
                  isActive ? 'taskbar-app-active' : ''
                }`}
                aria-label={app.name}
                style={{ ['--fluent-app-accent' as string]: app.accent }}
                onClick={() => void launchApp(app.id)}
                onContextMenu={(event) => {
                  if (!appWindow) return;
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  openMenu(event.clientX, rect.top);
                }}
                onKeyDown={(event) => {
                  if (
                    !appWindow ||
                    (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))
                  ) {
                    return;
                  }
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  openMenu(rect.left + rect.width / 2, rect.top);
                }}
              >
                <span className="taskbar-app-icon">
                  <Icon size={26} />
                </span>
                <span className="taskbar-tip">{app.name}</span>
              </button>
            );
          })}
        {windows
          .filter((win) => win.personalProgram)
          .map((win) => {
            const program = win.personalProgram!;
            const openMenu = (x: number, y: number) =>
              onWindowMenu?.({
                windowId: win.id,
                appName: program.name,
                minimized: win.minimized,
                x,
                y,
              });
            return (
              <button
                key={win.id}
                type="button"
                className={`taskbar-btn taskbar-app running ${activeWindow?.id === win.id ? 'taskbar-app-active' : ''}`}
                aria-label={`${program.name}${program.preview ? '（预览）' : ''}`}
                onClick={() => focusWindow(win.id)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  openMenu(event.clientX, rect.top);
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) {
                    return;
                  }
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  openMenu(rect.left + rect.width / 2, rect.top);
                }}
              >
                <span className="taskbar-app-icon">
                  <LayoutGrid size={26} aria-hidden="true" />
                </span>
                <span className="taskbar-tip">{program.name}</span>
              </button>
            );
          })}
      </div>

      {hasCenterItems ? <span className="taskbar-sep" aria-hidden="true" /> : null}

      <div className="taskbar-right">
        <button
          type="button"
          className={`taskbar-btn ${notificationsOpen ? 'active' : ''}`}
          aria-label="通知"
          aria-pressed={notificationsOpen}
          onClick={() => setNotificationsOpen(!notificationsOpen)}
        >
          <Bell size={22} strokeWidth={1.6} aria-hidden="true" />
          {unread > 0 && !dndEnabled ? (
            <span className="notification-count" aria-hidden="true">
              {unread > 99 ? '99+' : unread}
            </span>
          ) : null}
          <span className="taskbar-tip">通知</span>
        </button>
        <button
          type="button"
          className={`taskbar-btn ${accountOpen ? 'active' : ''}`}
          aria-label="账户菜单"
          aria-pressed={accountOpen}
          title={user ? `${user.displayName}（${user.email}）` : '账户'}
          onClick={() => setAccountOpen(!accountOpen)}
        >
          <span className="taskbar-avatar">{initial}</span>
          <span className="taskbar-tip">账户菜单</span>
        </button>
        <button
          type="button"
          className={`taskbar-btn taskbar-clock ${notificationsOpen ? 'active' : ''}`}
          aria-label={`${fullDate} ${time}`}
          onClick={() => {
            setNotificationsOpen(true);
            markAllRead();
          }}
        >
          <span>{time}</span>
          <span>{date}</span>
        </button>
      </div>
    </nav>
  );
}
