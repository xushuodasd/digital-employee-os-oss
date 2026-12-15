import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { Check, ChevronLeft, X } from 'lucide-react';
import {
  api,
  ApiError,
  type ApiCloudAgentRun,
  type ApiCloudAgentRunStatus,
  type ApiNotificationCloudAgentRunRef,
  type ApiUserNotification,
} from '../api/client';
import { isCurrentAccountSession, useSessionStore } from '../session/sessionStore';
import { countUnread } from '../notifications/inbox';
import { useNotificationInbox } from '../notifications/useNotificationInbox';
import { useDesktopStore } from './desktopStore';
import { saveBlobDownload } from './documentPreview';
import './notification-center.css';

type InboxItem = {
  id: string;
  title: string;
  body: string;
  time: string;
  read: boolean;
  serverId?: string;
  runRef?: ApiNotificationCloudAgentRunRef | null;
};

type RunDetail = {
  notificationId: string;
  accountKey: string;
  account: { id: string; orgId: string };
  ref: ApiNotificationCloudAgentRunRef;
};

type RunView =
  | { status: 'loading'; selectionKey: string | null }
  | { status: 'ready'; selectionKey: string; run: ApiCloudAgentRun }
  | { status: 'notFound'; selectionKey: string }
  | { status: 'error'; selectionKey: string };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RUN_STATUS_LABELS: Record<ApiCloudAgentRunStatus, string> = {
  queued: '排队中',
  running: '运行中',
  succeeded: '已完成',
  failed: '失败',
  canceled: '已取消',
  needs_review: '需核对',
};

// Keep this query identical to the full-screen rule in notification-center.css.
// matchMedia (not innerWidth) makes the runtime decision agree with the style
// that is actually applied, including while a resize is still being laid out.
const FULL_SCREEN_DRAWER_QUERY = '(max-width: 420px)';
const FOCUSABLE_SELECTOR = 'a[href], button, input, select, textarea, summary, [tabindex]';

function isFullScreenDrawer(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(FULL_SCREEN_DRAWER_QUERY).matches
  );
}

function isVisible(element: HTMLElement): boolean {
  let current: HTMLElement | null = element;
  while (current) {
    if (current.hidden) {
      return false;
    }
    const style = window.getComputedStyle(current);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse'
    ) {
      return false;
    }
    current = current.parentElement;
  }
  return true;
}

/**
 * Tabbable controls inside the drawer. The header and list are marked inert
 * while a run detail is open, so filtering inert subtrees here naturally
 * leaves only the active view as the keyboard scope.
 */
function focusableControls(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) =>
      !element.closest('[inert]') &&
      !element.closest('[aria-hidden="true"]') &&
      !element.hasAttribute('disabled') &&
      (element as HTMLInputElement).type !== 'hidden' &&
      element.tabIndex >= 0 &&
      isVisible(element),
  );
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

function fromApi(notification: ApiUserNotification): InboxItem {
  return {
    id: `api:${notification.id}`,
    serverId: notification.id,
    title: notification.title,
    body: notification.body ?? '',
    time: formatTime(notification.createdAt),
    read: notification.read,
  };
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/**
 * Only the notification's own cloudAgentRun reference may open a run. Titles,
 * artifact paths, local notices and references belonging to another account are
 * never treated as navigable state.
 */
function notificationRunRef(
  notification: ApiUserNotification,
  account: { id: string; orgId: string },
): ApiNotificationCloudAgentRunRef | null {
  if (notification.orgId !== account.orgId || notification.userId !== account.id) {
    return null;
  }
  const ref = notification.cloudAgentRun;
  if (!ref || !isUuid(ref.workspaceId) || !isUuid(ref.runId)) {
    return null;
  }
  return { workspaceId: ref.workspaceId, runId: ref.runId };
}

/**
 * The server must return the exact run named by the notification, owned by the
 * active account, in the referenced workspace, for the scheduled daily brief.
 * Anything else is treated as unavailable rather than falling back to another
 * run or to the notification text.
 */
function isVerifiedRun(
  value: unknown,
  ref: ApiNotificationCloudAgentRunRef,
  account: { id: string; orgId: string },
): value is ApiCloudAgentRun {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const run = value as Partial<ApiCloudAgentRun>;
  return (
    run.id === ref.runId &&
    run.orgId === account.orgId &&
    run.ownerId === account.id &&
    run.workspaceId === ref.workspaceId &&
    run.skill === 'daily-brief' &&
    run.trigger === 'schedule'
  );
}

/**
 * A brief is downloadable only when the verified scheduled run succeeded and its
 * own result names exactly the generated file for that same run. Notification
 * text, artifact paths, traversal and any other workspace path are never used.
 */
function briefDownloadPath(run: ApiCloudAgentRun): string | null {
  if (
    run.status !== 'succeeded' ||
    !isUuid(run.id) ||
    !run.result ||
    typeof run.result !== 'object'
  ) {
    return null;
  }
  const path = (run.result as { path?: unknown }).path;
  return path === `agent-runs/${run.id}.md` ? path : null;
}

/**
 * A run view only belongs to the exact selection that requested it. The key
 * includes the account, the selected notice and the referenced run so a loaded
 * view from a previous selection can never be reused for another one.
 */
function runSelectionKey(detail: RunDetail): string {
  return [detail.accountKey, detail.notificationId, detail.ref.workspaceId, detail.ref.runId].join(
    '\u0000',
  );
}

export function NotificationCenter() {
  const notificationsOpen = useDesktopStore((state) => state.notificationsOpen);
  const setNotificationsOpen = useDesktopStore((state) => state.setNotificationsOpen);
  const localNotifications = useDesktopStore((state) => state.notifications);
  const markAllRead = useDesktopStore((state) => state.markAllRead);

  const sessionStatus = useSessionStore((state) => state.status);
  const token = useSessionStore((state) => state.token);
  const userId = useSessionStore((state) => state.user?.id);
  const orgId = useSessionStore((state) => state.user?.orgId);
  const sessionKey =
    sessionStatus === 'signedIn' && token && userId && orgId ? `${orgId}:${userId}:${token}` : null;

  const inbox = useNotificationInbox({
    open: notificationsOpen,
    token: token ?? null,
    accountId: userId ?? null,
    orgId: orgId ?? null,
    sessionKey,
  });
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [runView, setRunView] = useState<RunView>({ status: 'loading', selectionKey: null });
  const [runRetryKey, setRunRetryKey] = useState(0);
  const [downloadStatus, setDownloadStatus] = useState<'idle' | 'downloading'>('idle');
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [restoreFocusId, setRestoreFocusId] = useState<string | null>(null);
  const runRequestId = useRef(0);
  const downloadRequestId = useRef(0);
  const downloadController = useRef<AbortController | null>(null);
  const activeDetailRef = useRef<RunDetail | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const runDetailRef = useRef<HTMLDivElement | null>(null);
  const triggerButtons = useRef(new Map<string, HTMLButtonElement>());

  const visibleApiNotifications = inbox.items;
  const loadState = inbox.state;
  const loadError =
    inbox.loadError === 'unauthorized'
      ? '登录已过期，请重新登录。'
      : inbox.loadError === 'failed'
        ? '通知加载失败，请稍后重试。'
        : null;
  const markError = inbox.markFailed ? '已读状态同步失败，请稍后重试。' : null;
  const markingRead = inbox.markingRead;
  const activeAccount =
    sessionStatus === 'signedIn' && userId && orgId ? { id: userId, orgId } : null;

  // The pane is active only while its account, session and selected notice still
  // match what is on screen right now. `detail` and `runView` are cleared by an
  // effect, which runs after paint, so deriving from them directly would leave a
  // frame showing the previous account's run. The memo keeps the identity stable
  // for the fetch effect while re-evaluating synchronously with the session.
  const activeDetail = useMemo(() => {
    if (!detail || !sessionKey || detail.accountKey !== sessionKey) {
      return null;
    }
    const stillSelected =
      visibleApiNotifications.some(
        (notification) => `api:${notification.id}` === detail.notificationId,
      ) ||
      localNotifications.some(
        (notification) => `local:${notification.id}` === detail.notificationId,
      );
    return stillSelected ? detail : null;
  }, [detail, sessionKey, visibleApiNotifications, localNotifications]);
  const activeSelectionKey = activeDetail ? runSelectionKey(activeDetail) : null;
  // The ref mirrors the synchronously derived selection so a response that lands
  // between render and effect cleanup can still be rejected before a save.
  activeDetailRef.current = activeDetail;
  const visibleRunView: RunView =
    activeDetail && runView.selectionKey === activeSelectionKey
      ? runView
      : { status: 'loading', selectionKey: activeSelectionKey };

  // Abort any in-flight brief download when the panel, account or selected run
  // changes. A stale completion is additionally fenced by the request id, the
  // live session and the active detail before anything reaches the disk.
  useEffect(() => {
    return () => {
      downloadRequestId.current += 1;
      downloadController.current?.abort();
      downloadController.current = null;
    };
  }, [activeSelectionKey, notificationsOpen, sessionKey]);

  useEffect(() => {
    setDownloadStatus('idle');
    setDownloadError(null);
  }, [activeSelectionKey, notificationsOpen, sessionKey]);

  // Keep the taskbar badge in step with the inbox the server reported. It
  // recomputes from the same items the drawer shows, so an optimistic read and
  // its rollback after a failed request are reflected without a refetch.
  useEffect(() => {
    if (
      !notificationsOpen ||
      !sessionKey ||
      inbox.state !== 'ready' ||
      inbox.scope !== sessionKey
    ) {
      return;
    }
    useSessionStore.getState().setServerUnread(countUnread(inbox.items));
  }, [notificationsOpen, sessionKey, inbox.state, inbox.scope, inbox.items]);

  // Closing the panel or switching accounts invalidates the selected run. The
  // derived active detail already hides it during that frame; this merely clears
  // the stored state once the effect can run.
  useEffect(() => {
    setDetail(null);
    setRunView({ status: 'loading', selectionKey: null });
    setRestoreFocusId(null);
  }, [notificationsOpen, sessionKey]);

  // Fetch exactly the run named by the active selection. Aborting here fences
  // close, account switches and rapid selections; the request id and account
  // check discard responses that were already in flight.
  useEffect(() => {
    if (!notificationsOpen || !activeDetail || !token) {
      return;
    }
    const account = activeDetail.account;
    const selectionKey = runSelectionKey(activeDetail);
    const controller = new AbortController();
    const currentRequest = ++runRequestId.current;
    setRunView({ status: 'loading', selectionKey });

    void (async () => {
      try {
        const run = await api.getCloudAgentRun(
          token,
          account.orgId,
          activeDetail.ref.workspaceId,
          activeDetail.ref.runId,
          controller.signal,
        );
        if (
          controller.signal.aborted ||
          currentRequest !== runRequestId.current ||
          !isCurrentAccountSession(token, account)
        ) {
          return;
        }
        setRunView(
          isVerifiedRun(run, activeDetail.ref, account)
            ? { status: 'ready', selectionKey, run }
            : { status: 'notFound', selectionKey },
        );
      } catch (error) {
        if (
          controller.signal.aborted ||
          currentRequest !== runRequestId.current ||
          !isCurrentAccountSession(token, account)
        ) {
          return;
        }
        if (error instanceof ApiError && error.status === 404) {
          setRunView({ status: 'notFound', selectionKey });
        } else {
          setRunView({ status: 'error', selectionKey });
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [activeDetail, notificationsOpen, runRetryKey, token, sessionKey]);

  // Move focus into the panel when it opens and restore the trigger on close.
  useEffect(() => {
    if (!notificationsOpen) {
      return;
    }
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus();
    return () => {
      previous?.focus();
    };
  }, [notificationsOpen]);

  // Move focus into the run view when it opens or retries.
  useEffect(() => {
    if (activeDetail && visibleRunView.status === 'loading') {
      runDetailRef.current?.focus();
    }
  }, [activeDetail, visibleRunView.status]);

  // Return to the exact action that opened the run view.
  useEffect(() => {
    if (activeDetail || !restoreFocusId) {
      return;
    }
    const trigger = triggerButtons.current.get(restoreFocusId);
    setRestoreFocusId(null);
    trigger?.focus();
  }, [activeDetail, restoreFocusId]);

  const unreadApi = visibleApiNotifications.filter((notification) => !notification.read);
  const hasUnread =
    unreadApi.length > 0 || localNotifications.some((notification) => !notification.read);
  const items: InboxItem[] = [
    ...visibleApiNotifications.map((notification) => ({
      ...fromApi(notification),
      runRef: activeAccount ? notificationRunRef(notification, activeAccount) : null,
    })),
    ...localNotifications.map((notification) => ({
      id: `local:${notification.id}`,
      title: notification.title,
      body: notification.body,
      time: notification.time,
      read: notification.read,
      runRef: null,
    })),
  ];

  if (!notificationsOpen) {
    return null;
  }

  // Both inbox actions below replace their own button while it may own
  // keyboard focus (optimistic mark-read, retry loading). Moving focus to the
  // stable panel synchronously, before React removes the control, keeps the
  // next Tab or Shift+Tab inside the drawer instead of letting it fall to
  // <body> and escape to the obscured desktop. Only the button that really had
  // focus is recovered; deliberate focus elsewhere is left untouched.
  const keepFocusInPanelBeforeRemoval = (button: HTMLButtonElement) => {
    if (document.activeElement === button) {
      panelRef.current?.focus();
    }
  };

  // The download action is likewise replaced by its disabled pending state.
  // Chromium blurs a disabled control to <body>, where the desktop-wide Escape
  // would close the whole drawer; hand focus to the stable detail region first.
  const keepFocusInRunDetailBeforeRemoval = (button: HTMLButtonElement) => {
    if (document.activeElement === button) {
      runDetailRef.current?.focus();
    }
  };

  const handleMarkAllRead = (button: HTMLButtonElement) => {
    if (!hasUnread) {
      return;
    }
    keepFocusInPanelBeforeRemoval(button);
    markAllRead();
    if (unreadApi.length > 0) {
      void inbox.markRead(unreadApi.map((notification) => notification.id));
    }
  };

  const openRunDetail = (notificationId: string, ref: ApiNotificationCloudAgentRunRef) => {
    if (!sessionKey || !userId || !orgId) {
      return;
    }
    const nextDetail: RunDetail = {
      notificationId,
      accountKey: sessionKey,
      account: { id: userId, orgId },
      ref,
    };
    setRunView({ status: 'loading', selectionKey: runSelectionKey(nextDetail) });
    setDetail(nextDetail);
  };

  const closeRunDetail = () => {
    if (!activeDetail) {
      return;
    }
    setRestoreFocusId(activeDetail.notificationId);
    setRunView({ status: 'loading', selectionKey: null });
    setDetail(null);
  };

  const downloadBrief = (button: HTMLButtonElement) => {
    if (!activeDetail || !token || visibleRunView.status !== 'ready') {
      return;
    }
    const path = briefDownloadPath(visibleRunView.run);
    if (!path || downloadController.current) {
      return;
    }
    const detail = activeDetail;
    const run = visibleRunView.run;
    const account = detail.account;
    const controller = new AbortController();
    const currentRequest = ++downloadRequestId.current;
    const isCurrentDownload = () =>
      !controller.signal.aborted &&
      currentRequest === downloadRequestId.current &&
      isCurrentAccountSession(token, account) &&
      useDesktopStore.getState().notificationsOpen &&
      activeDetailRef.current === detail;

    if (!isCurrentDownload()) {
      return;
    }
    downloadController.current = controller;
    keepFocusInRunDetailBeforeRemoval(button);
    setDownloadStatus('downloading');
    setDownloadError(null);

    void (async () => {
      try {
        const blob = await api.downloadWorkspaceFile(
          token,
          account.orgId,
          detail.ref.workspaceId,
          path,
          controller.signal,
        );
        if (!isCurrentDownload()) {
          return;
        }
        saveBlobDownload(blob, `${run.id}.md`);
        setDownloadStatus('idle');
      } catch (error) {
        if (!isCurrentDownload()) {
          return;
        }
        setDownloadStatus('idle');
        setDownloadError(
          error instanceof ApiError && (error.status === 403 || error.status === 404)
            ? '简报文件不存在或无权下载。'
            : '简报下载失败，请稍后重试。',
        );
      } finally {
        if (downloadController.current === controller) {
          downloadController.current = null;
        }
      }
    })();
  };

  // At the full-screen breakpoint the drawer obscures the desktop, so Tab must
  // not walk into the controls hidden behind it. Only the edges wrap; ordinary
  // Tab moves stay with the browser so DOM order remains authoritative.
  const containDrawerFocus = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Tab' || event.defaultPrevented || !isFullScreenDrawer()) {
      return;
    }
    const panel = panelRef.current;
    if (!panel) {
      return;
    }
    const focusables = focusableControls(panel);
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (!first || !last) {
      // Loading and empty states can leave nothing focusable; keep the panel
      // itself focused rather than letting focus fall behind the drawer.
      event.preventDefault();
      panel.focus();
      return;
    }
    const active = document.activeElement;
    const index = active instanceof HTMLElement ? focusables.indexOf(active) : -1;
    if (event.shiftKey ? index <= 0 : index === -1 || index === focusables.length - 1) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  };

  return (
    <>
      <div className="popover-backdrop" onPointerDown={() => setNotificationsOpen(false)} />
      {/*
       * The panel stays a named region rather than a dialog: the desktop behind
       * it is outside this component and is not inert, so full modal semantics
       * (dialog role plus aria-modal) cannot be claimed here.
       */}
      <section
        ref={panelRef}
        tabIndex={-1}
        className="notification-panel fluent-notification-panel"
        aria-label="通知中心"
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && activeDetail) {
            event.stopPropagation();
            closeRunDetail();
            return;
          }
          containDrawerFocus(event);
        }}
      >
        <header className="notification-header" inert={activeDetail ? true : undefined}>
          <strong>通知</strong>
          <div className="notification-header-actions">
            {hasUnread ? (
              <button
                type="button"
                onClick={(event) => handleMarkAllRead(event.currentTarget)}
                aria-label="全部已读"
                title="全部已读"
                disabled={markingRead}
              >
                <Check size={14} />
              </button>
            ) : null}
            <button
              type="button"
              className="notification-close"
              aria-label="关闭通知中心"
              title="关闭通知中心"
              onClick={() => setNotificationsOpen(false)}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div
          className="notification-list fluent-notification-list"
          aria-busy={loadState === 'loading'}
          inert={activeDetail ? true : undefined}
        >
          {loadState === 'loading' ? (
            <p className="notification-status" role="status">
              正在加载通知…
            </p>
          ) : null}
          {loadState === 'error' ? (
            <div className="notification-status" role="alert">
              <p>{loadError ?? '通知加载失败，请稍后重试。'}</p>
              <button
                type="button"
                className="notification-retry"
                onClick={(event) => {
                  keepFocusInPanelBeforeRemoval(event.currentTarget);
                  inbox.reload();
                }}
              >
                重试
              </button>
            </div>
          ) : null}
          {markError ? (
            <p className="notification-status" role="alert">
              {markError}
            </p>
          ) : null}
          {loadState === 'ready' && items.length === 0 ? (
            <p className="notification-empty fluent-notification-empty">暂无通知</p>
          ) : null}
          {items.map((notification) => {
            const runRef = notification.runRef ?? null;
            return (
              <article
                key={notification.id}
                className={`notification-item fluent-notification-item ${notification.read ? '' : 'is-unread'}`}
              >
                <span className="notification-dot" />
                <div>
                  <strong>{notification.title}</strong>
                  <p>{notification.body}</p>
                  <small>{notification.time}</small>
                  {runRef || (notification.serverId && !notification.read) ? (
                    <div className="notification-item-actions">
                      {runRef ? (
                        <button
                          type="button"
                          className="notification-run-action"
                          ref={(element) => {
                            if (element) {
                              triggerButtons.current.set(notification.id, element);
                            } else {
                              triggerButtons.current.delete(notification.id);
                            }
                          }}
                          onClick={() => openRunDetail(notification.id, runRef)}
                        >
                          查看运行
                        </button>
                      ) : null}
                      {notification.serverId && !notification.read ? (
                        <button
                          type="button"
                          className="notification-item-read"
                          aria-label={`标为已读：${notification.title}`}
                          title="标为已读"
                          disabled={markingRead}
                          onClick={(event) => {
                            keepFocusInPanelBeforeRemoval(event.currentTarget);
                            const serverId = notification.serverId;
                            if (serverId) {
                              void inbox.markRead([serverId]);
                            }
                          }}
                        >
                          <Check size={13} aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </article>
            );
          })}
          {loadState === 'ready' && inbox.nextCursor ? (
            <div className="notification-load-more">
              {inbox.loadMoreError ? (
                <p className="notification-status" role="alert">
                  加载更多失败，请稍后重试。
                </p>
              ) : null}
              <button
                type="button"
                className="notification-retry"
                aria-label={inbox.loadMoreError ? '重试加载更多' : undefined}
                disabled={inbox.loadingMore}
                onClick={(event) => {
                  keepFocusInPanelBeforeRemoval(event.currentTarget);
                  inbox.loadMore();
                }}
              >
                {inbox.loadingMore ? '正在加载…' : inbox.loadMoreError ? '重试' : '加载更多'}
              </button>
            </div>
          ) : null}
        </div>

        {activeDetail ? (
          <div
            ref={runDetailRef}
            className="notification-run-detail"
            role="region"
            aria-label="运行详情"
            tabIndex={-1}
          >
            <header className="notification-run-header">
              <button type="button" className="notification-run-back" onClick={closeRunDetail}>
                <ChevronLeft size={16} aria-hidden="true" />
                返回
              </button>
              <strong>运行详情</strong>
            </header>
            <div className="notification-run-body">
              {visibleRunView.status === 'loading' ? (
                <p className="notification-status" role="status">
                  正在加载运行…
                </p>
              ) : null}
              {visibleRunView.status === 'notFound' ? (
                <div className="notification-status" role="alert">
                  <p>运行不存在或无权查看。</p>
                </div>
              ) : null}
              {visibleRunView.status === 'error' ? (
                <div className="notification-status" role="alert">
                  <p>运行加载失败，请稍后重试。</p>
                  <button
                    type="button"
                    className="notification-retry"
                    onClick={() => setRunRetryKey((value) => value + 1)}
                  >
                    重试
                  </button>
                </div>
              ) : null}
              {visibleRunView.status === 'ready' ? (
                <>
                  <p className="notification-run-status">
                    {RUN_STATUS_LABELS[visibleRunView.run.status] ?? '状态未知'}
                  </p>
                  <dl className="notification-run-meta">
                    <div>
                      <dt>触发方式</dt>
                      <dd>定时</dd>
                    </div>
                    <div>
                      <dt>创建时间</dt>
                      <dd>{formatTime(visibleRunView.run.createdAt)}</dd>
                    </div>
                    {visibleRunView.run.finishedAt ? (
                      <div>
                        <dt>完成时间</dt>
                        <dd>{formatTime(visibleRunView.run.finishedAt)}</dd>
                      </div>
                    ) : null}
                    <div>
                      <dt>尝试次数</dt>
                      <dd>{visibleRunView.run.attempts}</dd>
                    </div>
                  </dl>
                  {visibleRunView.run.error ? (
                    <div className="notification-run-error">
                      <strong>错误</strong>
                      <p>{visibleRunView.run.error}</p>
                    </div>
                  ) : null}
                  {briefDownloadPath(visibleRunView.run) ? (
                    <button
                      type="button"
                      className="notification-run-action"
                      onClick={(event) => downloadBrief(event.currentTarget)}
                      disabled={downloadStatus === 'downloading'}
                    >
                      {downloadStatus === 'downloading' ? '正在下载…' : '下载简报'}
                    </button>
                  ) : null}
                  {downloadError ? (
                    <div className="notification-status" role="alert">
                      <p>{downloadError}</p>
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>
          </div>
        ) : null}
      </section>
    </>
  );
}
