import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, type ApiEmployeeRun } from '../api/client';
import { isCurrentAccountSession } from '../session/sessionStore';

export const EMPLOYEE_RUNS_REFRESH_MS = 10_000;

const EMPTY_RUNS: ApiEmployeeRun[] = [];

export type EmployeeRunsOptions = {
  token: string | null;
  orgId: string | null;
  userId: string | null;
  employeeId: string | null;
  active: boolean;
};

export type EmployeeRunsState = {
  items: ApiEmployeeRun[];
  scope: string | null;
  state: 'idle' | 'loading' | 'ready' | 'error';
  loadError: 'expired' | 'unauthorized' | 'failed' | null;
  refresh: () => void;
};

type StoredRuns = {
  scope: string | null;
  items: ApiEmployeeRun[];
};

export function useEmployeeRuns({
  token,
  orgId,
  userId,
  employeeId,
  active,
}: EmployeeRunsOptions): EmployeeRunsState {
  const sessionKey = token && orgId && userId ? `${orgId}:${userId}:${token}` : null;
  const scope = sessionKey && employeeId ? `${sessionKey}:${employeeId}` : null;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const sessionKeyRef = useRef(sessionKey);
  sessionKeyRef.current = sessionKey;

  const [stored, setStored] = useState<StoredRuns>({ scope: null, items: EMPTY_RUNS });
  const [state, setState] = useState<EmployeeRunsState['state']>('idle');
  const [loadError, setLoadError] = useState<EmployeeRunsState['loadError']>(null);
  const refreshRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    let disposed = false;
    let requestId = 0;
    let timer: number | null = null;
    let authFailed = false;
    let refresh: (() => void) | null = null;
    let onVisibilityChange: (() => void) | null = null;

    if (!active || !token || !orgId || !userId || !employeeId || !sessionKey || !scope) {
      setState('idle');
      setLoadError(null);
      setStored({ scope: null, items: EMPTY_RUNS });
      return () => {
        disposed = true;
        requestId += 1;
      };
    }

    const account = { id: userId, orgId };
    const key = sessionKey;
    const currentScope = scope;
    let hasData = false;
    const isCurrent = () =>
      !disposed &&
      sessionKeyRef.current === key &&
      scopeRef.current === currentScope &&
      isCurrentAccountSession(token, account);

    const load = async (mode: 'initial' | 'silent') => {
      const current = ++requestId;
      if (mode === 'initial') {
        setState('loading');
      }
      try {
        const result = await api.employeeRuns(token, orgId, employeeId, 30);
        if (!isCurrent() || current !== requestId) {
          return;
        }
        hasData = true;
        setStored({ scope: currentScope, items: result.items });
        setState('ready');
        setLoadError(null);
      } catch (error) {
        if (!isCurrent() || current !== requestId) {
          return;
        }
        const auth =
          error instanceof ApiError && error.status === 401
            ? 'expired'
            : error instanceof ApiError && error.status === 403
              ? 'unauthorized'
              : null;
        if (auth !== null) {
          // 登录过期或没有权限时停止轮询，避免每 10 秒重复发送必然失败的请求。
          authFailed = true;
          if (timer !== null) {
            window.clearInterval(timer);
            timer = null;
          }
          setStored({ scope: currentScope, items: EMPTY_RUNS });
          setState('error');
          setLoadError(auth);
          return;
        }
        if (mode === 'initial' || !hasData) {
          setStored({ scope: currentScope, items: EMPTY_RUNS });
          setState('error');
          setLoadError('failed');
        }
        // A silent refresh that fails keeps the last good run history on screen.
      }
    };

    refresh = () => {
      void load('silent');
    };
    refreshRef.current = refresh;

    setLoadError(null);
    void load('initial');

    timer = window.setInterval(() => {
      if (authFailed || document.visibilityState === 'hidden') {
        return;
      }
      void load('silent');
    }, EMPLOYEE_RUNS_REFRESH_MS);

    onVisibilityChange = () => {
      if (authFailed || document.visibilityState === 'hidden') {
        return;
      }
      void load('silent');
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      disposed = true;
      requestId += 1;
      if (timer !== null) {
        window.clearInterval(timer);
      }
      if (onVisibilityChange) {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (refresh && refreshRef.current === refresh) {
        refreshRef.current = null;
      }
    };
  }, [active, token, orgId, userId, employeeId, sessionKey, scope]);

  const refresh = useCallback(() => {
    refreshRef.current?.();
  }, []);

  return {
    items: scope !== null && stored.scope === scope ? stored.items : EMPTY_RUNS,
    scope,
    state,
    loadError,
    refresh,
  };
}
