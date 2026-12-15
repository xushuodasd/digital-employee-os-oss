import { useEffect, useState } from 'react';
import { Bell, ChevronLeft } from 'lucide-react';
import { followPortalLink } from '../portal/routes';
import { useSessionStore } from '../session/sessionStore';
import { getApp } from './appRegistry';
import { useDesktopStore } from './desktopStore';

export function MenuBar() {
  const windows = useDesktopStore((state) => state.windows);
  const activeId = useDesktopStore((state) => state.activeId);
  const launchpadOpen = useDesktopStore((state) => state.launchpadOpen);
  const overviewOpen = useDesktopStore((state) => state.overviewOpen);
  const notificationsOpen = useDesktopStore((state) => state.notificationsOpen);
  const accountOpen = useDesktopStore((state) => state.accountOpen);
  const setLaunchpadOpen = useDesktopStore((state) => state.setLaunchpadOpen);
  const setOverviewOpen = useDesktopStore((state) => state.setOverviewOpen);
  const setNotificationsOpen = useDesktopStore((state) => state.setNotificationsOpen);
  const setAccountOpen = useDesktopStore((state) => state.setAccountOpen);
  const notifications = useDesktopStore((state) => state.notifications);
  const dndEnabled = useDesktopStore((state) => state.dndEnabled);
  const serverUnread = useSessionStore((state) => state.serverUnread);
  const user = useSessionStore((state) => state.user);

  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const activeWindow = windows.find((win) => win.id === activeId && !win.minimized);
  const activeName = activeWindow ? getApp(activeWindow.appId).name : '桌面';
  const unread = notifications.filter((notification) => !notification.read).length + serverUnread;
  const initial = user?.displayName.trim().slice(0, 1).toUpperCase() || 'D';
  const time = new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now);
  const date = new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric',
    day: 'numeric',
  }).format(now);
  const weekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'short' }).format(now);
  const fullDate = new Intl.DateTimeFormat('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(now);

  return (
    <header className="menu-bar" aria-label="菜单栏">
      <div className="menu-bar-left">
        <button
          type="button"
          className="menu-bar-brand"
          aria-label="DEOS 菜单"
          aria-pressed={launchpadOpen}
          onClick={() => setLaunchpadOpen(!launchpadOpen)}
        >
          DEOS
        </button>
        <span className="menu-bar-separator" aria-hidden="true" />
        <span className="menu-bar-app">{activeName}</span>
      </div>

      <div className="menu-bar-right">
        <a className="menu-bar-return" href="/console" onClick={followPortalLink}>
          <ChevronLeft size={14} aria-hidden="true" />
          控制台
        </a>
        <button
          type="button"
          className={`menu-bar-button ${notificationsOpen ? 'is-active' : ''}`}
          aria-label="通知"
          aria-pressed={notificationsOpen}
          onClick={() => setNotificationsOpen(!notificationsOpen)}
        >
          <Bell size={14} />
          {unread > 0 && !dndEnabled ? (
            <span className="menu-bar-count" aria-hidden="true">
              {unread > 99 ? '99+' : unread}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          className={`menu-bar-avatar ${accountOpen ? 'is-active' : ''}`}
          aria-label="账户菜单"
          aria-pressed={accountOpen}
          title={user ? `${user.displayName}（${user.email}）` : '账户'}
          onClick={() => setAccountOpen(!accountOpen)}
        >
          {initial}
        </button>
        <button
          type="button"
          className={`menu-bar-clock ${overviewOpen ? 'is-active' : ''}`}
          aria-label={`${fullDate} ${time}`}
          title="概览"
          onClick={() => setOverviewOpen(!overviewOpen)}
        >
          <span>
            {date} {weekday}
          </span>
          <span>{time}</span>
        </button>
      </div>
    </header>
  );
}
