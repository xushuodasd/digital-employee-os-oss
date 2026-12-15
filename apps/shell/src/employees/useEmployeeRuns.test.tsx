import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, type ApiEmployeeRun, type ApiUser } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import {
  EMPLOYEE_RUNS_REFRESH_MS,
  useEmployeeRuns,
  type EmployeeRunsOptions,
} from './useEmployeeRuns';

vi.mock('../api/client', () => ({
  api: {
    employeeRuns: vi.fn(),
  },
  ApiError: class ApiError extends Error {
    readonly status: number;
    readonly code: string;

    constructor(status: number, code: string, message: string) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.code = code;
    }
  },
}));

const user: ApiUser = {
  id: 'user-1',
  orgId: 'org-1',
  email: 'demo@deos.local',
  displayName: 'Demo Owner',
  roles: ['owner'],
};

const options: EmployeeRunsOptions = {
  token: 'token-1',
  orgId: 'org-1',
  userId: 'user-1',
  employeeId: 'employee-1',
  active: true,
};

function run(overrides: Partial<ApiEmployeeRun> = {}): ApiEmployeeRun {
  return {
    id: 'run-1',
    employeeId: 'employee-1',
    employeeName: '标讯监控员',
    trigger: 'manual',
    status: 'succeeded',
    input: '开始',
    output: '完成',
    promptTokens: 10,
    completionTokens: 5,
    costMicros: 100,
    steps: [],
    traceId: 'trace-1',
    createdAt: '2026-12-07T00:00:00.000Z',
    ...overrides,
  };
}

function setVisibility(value: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => value,
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  useSessionStore.setState({
    status: 'signedIn',
    token: 'token-1',
    expiresAt: null,
    user,
    apps: [],
  });
  vi.mocked(api.employeeRuns).mockReset();
  vi.mocked(api.employeeRuns).mockResolvedValue({ items: [run()] });
});

afterEach(() => {
  vi.useRealTimers();
  delete (document as unknown as { visibilityState?: DocumentVisibilityState }).visibilityState;
  vi.restoreAllMocks();
});

describe('useEmployeeRuns', () => {
  it('loads the latest 30 runs for one employee', async () => {
    const { result } = renderHook(() => useEmployeeRuns(options));

    await waitFor(() => expect(result.current.state).toBe('ready'));

    expect(api.employeeRuns).toHaveBeenCalledWith('token-1', 'org-1', 'employee-1', 30);
    expect(result.current.items.map((item) => item.id)).toEqual(['run-1']);
  });

  it('clears when no employee is selected', async () => {
    const { result } = renderHook(() => useEmployeeRuns({ ...options, employeeId: null }));

    await flush();

    expect(result.current.state).toBe('idle');
    expect(result.current.items).toEqual([]);
    expect(result.current.scope).toBeNull();
    expect(api.employeeRuns).not.toHaveBeenCalled();
  });

  it('reports a failed load', async () => {
    vi.mocked(api.employeeRuns).mockRejectedValue(new ApiError(500, 'INTERNAL', 'boom'));

    const { result } = renderHook(() => useEmployeeRuns(options));

    await waitFor(() => expect(result.current.state).toBe('error'));

    expect(result.current.items).toEqual([]);
  });

  it('marks an expired session on 401 and stops polling', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    vi.mocked(api.employeeRuns).mockRejectedValue(new ApiError(401, 'UNAUTHORIZED', '登录已过期'));

    const { result } = renderHook(() => useEmployeeRuns(options));
    await flush();

    expect(result.current.state).toBe('error');
    expect(result.current.loadError).toBe('expired');

    await act(async () => {
      vi.advanceTimersByTime(EMPLOYEE_RUNS_REFRESH_MS);
    });
    await flush();

    expect(api.employeeRuns).toHaveBeenCalledTimes(1);
  });

  it('reports forbidden access without calling it expired', async () => {
    vi.mocked(api.employeeRuns).mockRejectedValue(new ApiError(403, 'FORBIDDEN', '没有权限'));

    const { result } = renderHook(() => useEmployeeRuns(options));

    await waitFor(() => expect(result.current.state).toBe('error'));

    expect(result.current.loadError).toBe('unauthorized');
  });

  it('polls while the employee stays selected', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });

    const { result } = renderHook(() => useEmployeeRuns(options));
    await flush();
    expect(result.current.state).toBe('ready');
    expect(api.employeeRuns).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(EMPLOYEE_RUNS_REFRESH_MS);
    });

    expect(api.employeeRuns).toHaveBeenCalledTimes(2);
  });

  it('pauses while the document is hidden', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });

    const { result } = renderHook(() => useEmployeeRuns(options));
    await flush();
    expect(result.current.state).toBe('ready');
    expect(api.employeeRuns).toHaveBeenCalledTimes(1);

    setVisibility('hidden');
    await act(async () => {
      vi.advanceTimersByTime(EMPLOYEE_RUNS_REFRESH_MS);
    });
    expect(api.employeeRuns).toHaveBeenCalledTimes(1);

    setVisibility('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flush();

    expect(api.employeeRuns).toHaveBeenCalledTimes(2);
  });

  it('ignores runs from the previous employee', async () => {
    let finishOld!: (value: { items: ApiEmployeeRun[] }) => void;
    const old = new Promise<{ items: ApiEmployeeRun[] }>((resolve) => {
      finishOld = resolve;
    });
    vi.mocked(api.employeeRuns)
      .mockReturnValueOnce(old)
      .mockResolvedValueOnce({ items: [run({ id: 'run-b', employeeId: 'employee-2' })] });

    const { result, rerender } = renderHook(
      (props: EmployeeRunsOptions) => useEmployeeRuns(props),
      { initialProps: options },
    );

    rerender({ ...options, employeeId: 'employee-2' });

    await waitFor(() => expect(result.current.items.map((item) => item.id)).toEqual(['run-b']));

    await act(async () => {
      finishOld({ items: [run({ id: 'run-a', employeeId: 'employee-1' })] });
      await Promise.resolve();
    });

    expect(result.current.items.map((item) => item.id)).toEqual(['run-b']);
    expect(result.current.state).toBe('ready');
  });

  it('ignores runs after the account token changes', async () => {
    let finishOld!: (value: { items: ApiEmployeeRun[] }) => void;
    const old = new Promise<{ items: ApiEmployeeRun[] }>((resolve) => {
      finishOld = resolve;
    });
    vi.mocked(api.employeeRuns)
      .mockReturnValueOnce(old)
      .mockResolvedValueOnce({ items: [run({ id: 'run-new' })] });

    const { result, rerender } = renderHook(
      (props: EmployeeRunsOptions) => useEmployeeRuns(props),
      { initialProps: options },
    );

    act(() => {
      useSessionStore.setState({
        status: 'signedIn',
        token: 'token-2',
        expiresAt: null,
        user,
        apps: [],
      });
      rerender({ ...options, token: 'token-2' });
    });

    await waitFor(() => expect(result.current.items.map((item) => item.id)).toEqual(['run-new']));

    await act(async () => {
      finishOld({ items: [run({ id: 'run-old' })] });
      await Promise.resolve();
    });

    expect(result.current.items.map((item) => item.id)).toEqual(['run-new']);
    expect(result.current.state).toBe('ready');
  });
});
