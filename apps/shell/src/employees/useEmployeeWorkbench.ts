import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  api,
  type ApiEmployee,
  type ApiEmployeeInput,
  type ApiEmployeeRun,
  type ApiEmployeeSummary,
} from '../api/client';
import { isCurrentAccountSession } from '../session/sessionStore';
import { employeeActionError, employeeToInput } from './employeeModel';

export const EMPLOYEE_REFRESH_MS = 10_000;

export type EmployeeWorkbenchOptions = {
  token: string | null;
  orgId: string | null;
  userId: string | null;
  active: boolean;
};

export type EmployeeWorkbench = {
  employees: ApiEmployee[];
  summary: ApiEmployeeSummary | null;
  modelOptions: { id: string; label: string }[];
  state: 'idle' | 'loading' | 'ready' | 'error';
  loadError: 'expired' | 'unauthorized' | 'failed' | null;
  busy: boolean;
  actionError: string | null;
  runningEmployeeId: string | null;
  reload: () => void;
  clearActionError: () => void;
  create: (input: ApiEmployeeInput) => Promise<ApiEmployee | null>;
  update: (id: string, input: ApiEmployeeInput) => Promise<ApiEmployee | null>;
  remove: (id: string) => Promise<boolean>;
  toggle: (employee: ApiEmployee, enabled: boolean) => Promise<boolean>;
  run: (employeeId: string, input: string) => Promise<ApiEmployeeRun | null>;
};

type Session = {
  token: string;
  orgId: string;
  account: { id: string; orgId: string };
  key: string;
};

const EMPTY_EMPLOYEES: ApiEmployee[] = [];
const EMPTY_MODEL_OPTIONS: { id: string; label: string }[] = [];

function authStatus(error: unknown): 401 | 403 | null {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 401) return 401;
  if (error.status === 403) return 403;
  return null;
}

export function useEmployeeWorkbench({
  token,
  orgId,
  userId,
  active,
}: EmployeeWorkbenchOptions): EmployeeWorkbench {
  const [employees, setEmployees] = useState<ApiEmployee[]>(EMPTY_EMPLOYEES);
  const [summary, setSummary] = useState<ApiEmployeeSummary | null>(null);
  const [modelOptions, setModelOptions] =
    useState<{ id: string; label: string }[]>(EMPTY_MODEL_OPTIONS);
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [loadError, setLoadError] = useState<'expired' | 'unauthorized' | 'failed' | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [runningEmployeeId, setRunningEmployeeId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const sessionKey = token && orgId && userId ? `${orgId}:${userId}:${token}` : null;
  const sessionKeyRef = useRef(sessionKey);
  sessionKeyRef.current = sessionKey;
  const refreshRef = useRef<(() => void) | null>(null);

  const session = useMemo<Session | null>(
    () =>
      token && orgId && userId && sessionKey
        ? { token, orgId, account: { id: userId, orgId }, key: sessionKey }
        : null,
    [token, orgId, userId, sessionKey],
  );

  useEffect(() => {
    let disposed = false;
    let requestId = 0;
    let timer: number | null = null;
    let authFailed = false;
    let refresh: (() => void) | null = null;
    let onVisibilityChange: (() => void) | null = null;

    setEmployees(EMPTY_EMPLOYEES);
    setSummary(null);
    setModelOptions(EMPTY_MODEL_OPTIONS);
    setBusy(false);
    setRunningEmployeeId(null);
    setActionError(null);

    if (!active || !token || !orgId || !userId || !sessionKey) {
      setState('idle');
      setLoadError(null);
    } else {
      const account = { id: userId, orgId };
      const key = sessionKey;
      const isCurrent = () =>
        !disposed && sessionKeyRef.current === key && isCurrentAccountSession(token, account);

      const load = async (mode: 'initial' | 'silent') => {
        const current = ++requestId;
        if (mode === 'initial') {
          setState('loading');
          setLoadError(null);
        }
        try {
          const [listResult, summaryResult, modelsResult] = await Promise.all([
            api.employees(token, orgId),
            api.employeeSummary(token, orgId).catch(() => null),
            api.modelAdapters(token).catch(() => null),
          ]);
          if (!isCurrent() || current !== requestId) {
            return;
          }
          setEmployees(listResult.items);
          // 静默刷新时子请求失败保留上一次的汇总和模型目录，避免卡片闪空。
          setSummary((previous) => summaryResult ?? (mode === 'silent' ? previous : null));
          setModelOptions((previous) =>
            modelsResult
              ? modelsResult.models.map((model) => ({ id: model.id, label: model.displayName }))
              : mode === 'silent'
                ? previous
                : EMPTY_MODEL_OPTIONS,
          );
          setState('ready');
          setLoadError(null);
        } catch (error) {
          if (!isCurrent() || current !== requestId) {
            return;
          }
          const auth = authStatus(error);
          if (auth !== null) {
            // 登录过期或没有权限时停止轮询，避免每 10 秒重复发送必然失败的请求。
            authFailed = true;
            if (timer !== null) {
              window.clearInterval(timer);
              timer = null;
            }
            setEmployees(EMPTY_EMPLOYEES);
            setSummary(null);
            setModelOptions(EMPTY_MODEL_OPTIONS);
            setLoadError(auth === 401 ? 'expired' : 'unauthorized');
            setState('error');
            return;
          }
          if (mode === 'initial') {
            setEmployees(EMPTY_EMPLOYEES);
            setSummary(null);
            setModelOptions(EMPTY_MODEL_OPTIONS);
            setLoadError('failed');
            setState('error');
          }
          // A silent refresh that fails keeps the last good data on screen.
        }
      };

      refresh = () => {
        void load('silent');
      };
      refreshRef.current = refresh;

      void load('initial');

      timer = window.setInterval(() => {
        if (authFailed || document.visibilityState === 'hidden') {
          return;
        }
        void load('silent');
      }, EMPLOYEE_REFRESH_MS);

      onVisibilityChange = () => {
        if (authFailed || document.visibilityState === 'hidden') {
          return;
        }
        void load('silent');
      };
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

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
  }, [active, token, orgId, userId, sessionKey, reloadKey]);

  const reload = useCallback(() => {
    setReloadKey((value) => value + 1);
  }, []);

  const clearActionError = useCallback(() => {
    setActionError(null);
  }, []);

  const isSessionCurrent = useCallback(
    (target: Session) =>
      sessionKeyRef.current === target.key && isCurrentAccountSession(target.token, target.account),
    [],
  );

  const create = useCallback(
    async (input: ApiEmployeeInput): Promise<ApiEmployee | null> => {
      if (!session) {
        return null;
      }
      const target = session;
      setBusy(true);
      setActionError(null);
      try {
        const created = await api.createEmployee(target.token, target.orgId, input);
        if (!isSessionCurrent(target)) {
          return null;
        }
        refreshRef.current?.();
        return created;
      } catch (error) {
        if (isSessionCurrent(target)) {
          setActionError(employeeActionError(error));
        }
        return null;
      } finally {
        if (isSessionCurrent(target)) {
          setBusy(false);
        }
      }
    },
    [session, isSessionCurrent],
  );

  const update = useCallback(
    async (id: string, input: ApiEmployeeInput): Promise<ApiEmployee | null> => {
      if (!session) {
        return null;
      }
      const target = session;
      setBusy(true);
      setActionError(null);
      try {
        const updated = await api.updateEmployee(target.token, target.orgId, id, input);
        if (!isSessionCurrent(target)) {
          return null;
        }
        refreshRef.current?.();
        return updated;
      } catch (error) {
        if (isSessionCurrent(target)) {
          setActionError(employeeActionError(error));
        }
        return null;
      } finally {
        if (isSessionCurrent(target)) {
          setBusy(false);
        }
      }
    },
    [session, isSessionCurrent],
  );

  const remove = useCallback(
    async (id: string): Promise<boolean> => {
      if (!session) {
        return false;
      }
      const target = session;
      setBusy(true);
      setActionError(null);
      try {
        await api.deleteEmployee(target.token, target.orgId, id);
        if (!isSessionCurrent(target)) {
          return false;
        }
        refreshRef.current?.();
        return true;
      } catch (error) {
        if (isSessionCurrent(target)) {
          setActionError(employeeActionError(error));
        }
        return false;
      } finally {
        if (isSessionCurrent(target)) {
          setBusy(false);
        }
      }
    },
    [session, isSessionCurrent],
  );

  const toggle = useCallback(
    async (employee: ApiEmployee, enabled: boolean): Promise<boolean> => {
      if (!session) {
        return false;
      }
      const target = session;
      const body: ApiEmployeeInput = { ...employeeToInput(employee), enabled };
      setBusy(true);
      setActionError(null);
      try {
        await api.updateEmployee(target.token, target.orgId, employee.id, body);
        if (!isSessionCurrent(target)) {
          return false;
        }
        refreshRef.current?.();
        return true;
      } catch (error) {
        if (isSessionCurrent(target)) {
          setActionError(employeeActionError(error));
        }
        return false;
      } finally {
        if (isSessionCurrent(target)) {
          setBusy(false);
        }
      }
    },
    [session, isSessionCurrent],
  );

  const run = useCallback(
    async (employeeId: string, input: string): Promise<ApiEmployeeRun | null> => {
      if (!session) {
        return null;
      }
      const target = session;
      setRunningEmployeeId(employeeId);
      setActionError(null);
      try {
        const result = await api.runEmployee(target.token, target.orgId, employeeId, input);
        if (!isSessionCurrent(target)) {
          return null;
        }
        refreshRef.current?.();
        return result;
      } catch (error) {
        if (isSessionCurrent(target)) {
          setActionError(employeeActionError(error));
        }
        return null;
      } finally {
        if (isSessionCurrent(target)) {
          setRunningEmployeeId(null);
        }
      }
    },
    [session, isSessionCurrent],
  );

  return {
    employees,
    summary,
    modelOptions,
    state,
    loadError,
    busy,
    actionError,
    runningEmployeeId,
    reload,
    clearActionError,
    create,
    update,
    remove,
    toggle,
    run,
  };
}
