import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type ApiUserNotification } from '../api/client';
import { markNotificationsReadIn, mergeNotificationPages } from './inbox';

const PAGE_SIZE = 30;
const EMPTY: ApiUserNotification[] = [];

type Options = {
  open: boolean;
  token: string | null;
  accountId: string | null;
  orgId: string | null;
  sessionKey: string | null;
};

export type InboxLoadState = 'idle' | 'loading' | 'ready' | 'error';
export type InboxLoadError = 'unauthorized' | 'failed' | null;

export type NotificationInbox = {
  items: ApiUserNotification[];
  scope: string | null;
  state: InboxLoadState;
  loadError: InboxLoadError;
  nextCursor: string | null;
  loadingMore: boolean;
  loadMoreError: 'failed' | null;
  markingRead: boolean;
  markFailed: boolean;
  reload: () => void;
  loadMore: () => void;
  markRead: (ids: readonly string[]) => Promise<boolean>;
};

export function useNotificationInbox({
  open,
  token,
  accountId,
  orgId,
  sessionKey,
}: Options): NotificationInbox {
  const [items, setItems] = useState<ApiUserNotification[]>(EMPTY);
  const [scope, setScope] = useState<string | null>(null);
  const [state, setState] = useState<InboxLoadState>('idle');
  const [loadError, setLoadError] = useState<InboxLoadError>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<'failed' | null>(null);
  const [markingRead, setMarkingRead] = useState(false);
  const [markFailed, setMarkFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const firstRequestId = useRef(0);
  const moreRequestId = useRef(0);
  const markRequestId = useRef(0);
  const moreController = useRef<AbortController | null>(null);
  const sessionKeyRef = useRef(sessionKey);
  sessionKeyRef.current = sessionKey;

  useEffect(() => {
    const request = ++firstRequestId.current;
    ++moreRequestId.current;
    ++markRequestId.current;
    moreController.current?.abort();
    moreController.current = null;
    setItems(EMPTY);
    setScope(null);
    setNextCursor(null);
    setLoadingMore(false);
    setLoadMoreError(null);
    setMarkingRead(false);
    setMarkFailed(false);

    if (!open || !token || !accountId || !orgId || !sessionKey) {
      setState('idle');
      setLoadError(null);
      return;
    }

    const controller = new AbortController();
    setState('loading');
    setLoadError(null);

    void (async () => {
      try {
        const page = await api.notifications(token, orgId, { limit: PAGE_SIZE }, controller.signal);
        if (controller.signal.aborted || request !== firstRequestId.current) {
          return;
        }
        if (sessionKeyRef.current !== sessionKey) {
          return;
        }
        setItems(page.items);
        setScope(sessionKey);
        setNextCursor(page.nextCursor ?? null);
        setState('ready');
      } catch (error) {
        if (controller.signal.aborted || request !== firstRequestId.current) {
          return;
        }
        setItems(EMPTY);
        setScope(null);
        setNextCursor(null);
        setLoadError(error instanceof ApiError && error.status === 401 ? 'unauthorized' : 'failed');
        setState('error');
      }
    })();

    return () => {
      controller.abort();
      moreController.current?.abort();
    };
  }, [open, token, accountId, orgId, sessionKey, reloadKey]);

  const reload = useCallback(() => {
    setReloadKey((value) => value + 1);
  }, []);

  const loadMore = useCallback(() => {
    if (!open || !token || !orgId || !nextCursor || loadingMore || state !== 'ready') {
      return;
    }
    const request = ++moreRequestId.current;
    const scopeKey = sessionKey;
    const cursor = nextCursor;
    const controller = new AbortController();
    moreController.current?.abort();
    moreController.current = controller;
    setLoadingMore(true);
    setLoadMoreError(null);

    void (async () => {
      try {
        const page = await api.notifications(
          token,
          orgId,
          { cursor, limit: PAGE_SIZE },
          controller.signal,
        );
        if (request !== moreRequestId.current || sessionKeyRef.current !== scopeKey) {
          return;
        }
        setItems((existing) => mergeNotificationPages(existing, page.items));
        setNextCursor(page.nextCursor ?? null);
      } catch {
        if (request !== moreRequestId.current || sessionKeyRef.current !== scopeKey) {
          return;
        }
        setLoadMoreError('failed');
      } finally {
        if (moreController.current === controller) {
          moreController.current = null;
        }
        if (request === moreRequestId.current) {
          setLoadingMore(false);
        }
      }
    })();
  }, [open, token, orgId, nextCursor, loadingMore, state, sessionKey]);

  const markRead = useCallback(
    async (ids: readonly string[]): Promise<boolean> => {
      if (!token || !orgId || ids.length === 0) {
        return false;
      }
      const request = ++markRequestId.current;
      const scopeKey = sessionKey;
      const unreadBefore = new Set(items.filter((item) => !item.read).map((item) => item.id));
      const targets = new Set(ids);

      setItems((existing) => markNotificationsReadIn(existing, ids));
      setMarkingRead(true);
      setMarkFailed(false);

      try {
        await api.markNotificationsRead(token, orgId, [...ids]);
        if (request !== markRequestId.current || sessionKeyRef.current !== scopeKey) {
          return false;
        }
        return true;
      } catch {
        if (request === markRequestId.current && sessionKeyRef.current === scopeKey) {
          setItems((existing) =>
            existing.map((item) =>
              unreadBefore.has(item.id) && targets.has(item.id) ? { ...item, read: false } : item,
            ),
          );
          setMarkFailed(true);
        }
        return false;
      } finally {
        if (request === markRequestId.current) {
          setMarkingRead(false);
        }
      }
    },
    [token, orgId, sessionKey, items],
  );

  const visible = scope === sessionKey ? items : EMPTY;
  const visibleCursor = scope === sessionKey ? nextCursor : null;
  const visibleLoadingMore = scope === sessionKey ? loadingMore : false;

  return {
    items: visible,
    scope,
    state,
    loadError,
    nextCursor: visibleCursor,
    loadingMore: visibleLoadingMore,
    loadMoreError,
    markingRead,
    markFailed,
    reload,
    loadMore,
    markRead,
  };
}
