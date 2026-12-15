import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  api,
  type ApiEmployee,
  type ApiEmployeeInput,
  type ApiEmployeeRun,
  type ApiEmployeeSummary,
  type ApiModelAdapter,
  type ApiModelAdapters,
  type ApiUser,
} from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { employeeToInput } from './employeeModel';
import {
  EMPLOYEE_REFRESH_MS,
  useEmployeeWorkbench,
  type EmployeeWorkbenchOptions,
} from './useEmployeeWorkbench';

vi.mock('../api/client', () => ({
  api: {
    employees: vi.fn(),
    employeeSummary: vi.fn(),
    modelAdapters: vi.fn(),
    createEmployee: vi.fn(),
    updateEmployee: vi.fn(),
    deleteEmployee: vi.fn(),
    runEmployee: vi.fn(),
  },
  ApiError: class ApiError extends Error {
    readonly status: number;
    readonly code: string;
    readonly traceId?: string;

    constructor(status: number, code: string, message: string, traceId?: string) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.code = code;
      this.traceId = traceId;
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

const options: EmployeeWorkbenchOptions = {
  token: 'token-1',
  orgId: 'org-1',
  userId: 'user-1',
  active: true,
};

const input: ApiEmployeeInput = {
  name: '标讯监控员',
  roleTitle: '标讯监控员',
  description: '',
  model: 'deos-fast',
  systemPrompt: '',
  instruction: '每天检索新标讯',
  tools: [],
  schedule: '',
  timezone: 'Asia/Shanghai',
  enabled: true,
};

function employee(overrides: Partial<ApiEmployee> = {}): ApiEmployee {
  return {
    id: 'employee-1',
    orgId: 'org-1',
    name: '标讯监控员',
    roleTitle: '标讯监控员',
    description: '',
    model: 'deos-fast',
    systemPrompt: '',
    instruction: '每天检索新标讯',
    tools: [],
    schedule: '',
    timezone: 'Asia/Shanghai',
    enabled: true,
    ownerId: 'user-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    todayRuns: 0,
    todaySucceeded: 0,
    successRate: 0,
    todayCostMicros: 0,
    ...overrides,
  };
}

function summary(overrides: Partial<ApiEmployeeSummary> = {}): ApiEmployeeSummary {
  return {
    todayRuns: 3,
    todaySucceeded: 2,
    successRate: 66.7,
    todayCostMicros: 1_500,
    activeEmployees: 1,
    totalEmployees: 2,
    ...overrides,
  };
}

function adapter(id: string): ApiModelAdapter {
  return {
    id,
    displayName: id,
    providerId: 'deos',
    upstreamModel: id,
    maxOutputTokens: 1_024,
    maxTokensField: 'max_tokens',
    temperatureMode: 'default',
    inputMicrosPer1K: 0,
    outputMicrosPer1K: 0,
    upstreamInputMicrosPer1K: 0,
    upstreamOutputMicrosPer1K: 0,
  };
}

function adapters(): ApiModelAdapters {
  return { providers: [{ id: 'deos' }], models: [adapter('deos-fast')] };
}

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
  vi.mocked(api.employees).mockReset();
  vi.mocked(api.employeeSummary).mockReset();
  vi.mocked(api.modelAdapters).mockReset();
  vi.mocked(api.createEmployee).mockReset();
  vi.mocked(api.updateEmployee).mockReset();
  vi.mocked(api.deleteEmployee).mockReset();
  vi.mocked(api.runEmployee).mockReset();

  vi.mocked(api.employees).mockResolvedValue({ items: [employee()] });
  vi.mocked(api.employeeSummary).mockResolvedValue(summary());
  vi.mocked(api.modelAdapters).mockResolvedValue(adapters());
});

afterEach(() => {
  vi.useRealTimers();
  delete (document as unknown as { visibilityState?: DocumentVisibilityState }).visibilityState;
  vi.restoreAllMocks();
});

describe('useEmployeeWorkbench', () => {
  it('loads employees, the summary and model options', async () => {
    const { result } = renderHook(() => useEmployeeWorkbench(options));

    await waitFor(() => expect(result.current.state).toBe('ready'));

    expect(api.employees).toHaveBeenCalledWith('token-1', 'org-1');
    expect(api.employeeSummary).toHaveBeenCalledWith('token-1', 'org-1');
    expect(api.modelAdapters).toHaveBeenCalledWith('token-1');
    expect(result.current.employees.map((item) => item.id)).toEqual(['employee-1']);
    expect(result.current.summary).toEqual(summary());
    expect(result.current.modelOptions).toEqual([{ id: 'deos-fast', label: 'deos-fast' }]);
    expect(result.current.loadError).toBeNull();
  });

  it('keeps the list when only the summary fails', async () => {
    vi.mocked(api.employeeSummary).mockRejectedValue(new ApiError(500, 'INTERNAL', 'boom'));

    const { result } = renderHook(() => useEmployeeWorkbench(options));

    await waitFor(() => expect(result.current.state).toBe('ready'));

    expect(result.current.employees.map((item) => item.id)).toEqual(['employee-1']);
    expect(result.current.summary).toBeNull();
    expect(result.current.loadError).toBeNull();
  });

  it('reports unauthorized when the list is forbidden', async () => {
    vi.mocked(api.employees).mockRejectedValue(new ApiError(403, 'FORBIDDEN', '没有权限'));

    const { result } = renderHook(() => useEmployeeWorkbench(options));

    await waitFor(() => expect(result.current.state).toBe('error'));

    expect(result.current.loadError).toBe('unauthorized');
    expect(result.current.employees).toEqual([]);
  });

  it('marks an expired session on 401 and stops polling', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    vi.mocked(api.employees).mockRejectedValue(new ApiError(401, 'UNAUTHORIZED', '登录已过期'));

    const { result } = renderHook(() => useEmployeeWorkbench(options));
    await flush();

    expect(result.current.state).toBe('error');
    expect(result.current.loadError).toBe('expired');

    await act(async () => {
      vi.advanceTimersByTime(EMPLOYEE_REFRESH_MS);
    });
    await flush();

    expect(api.employees).toHaveBeenCalledTimes(1);
  });

  it('keeps the last good summary and model options through a partial silent refresh', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });

    const { result } = renderHook(() => useEmployeeWorkbench(options));
    await flush();
    expect(result.current.state).toBe('ready');
    expect(result.current.summary).toEqual(summary());
    expect(result.current.modelOptions).toEqual([{ id: 'deos-fast', label: 'deos-fast' }]);

    vi.mocked(api.employeeSummary).mockRejectedValue(new ApiError(500, 'INTERNAL', 'boom'));
    vi.mocked(api.modelAdapters).mockRejectedValue(new ApiError(500, 'INTERNAL', 'boom'));

    await act(async () => {
      vi.advanceTimersByTime(EMPLOYEE_REFRESH_MS);
    });
    await flush();

    expect(result.current.state).toBe('ready');
    expect(result.current.summary).toEqual(summary());
    expect(result.current.modelOptions).toEqual([{ id: 'deos-fast', label: 'deos-fast' }]);
  });

  it('stays idle until active', async () => {
    const { result, rerender } = renderHook(
      (props: EmployeeWorkbenchOptions) => useEmployeeWorkbench(props),
      { initialProps: { ...options, active: false } },
    );

    await flush();

    expect(result.current.state).toBe('idle');
    expect(api.employees).not.toHaveBeenCalled();

    rerender({ ...options, active: true });

    await waitFor(() => expect(result.current.state).toBe('ready'));
    expect(api.employees).toHaveBeenCalledTimes(1);
  });

  it('creates, refreshes and returns the employee', async () => {
    const created = employee({ id: 'employee-2', name: '新员工' });
    vi.mocked(api.employees)
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ items: [created] });
    vi.mocked(api.createEmployee).mockResolvedValue(created);

    const { result } = renderHook(() => useEmployeeWorkbench(options));
    await waitFor(() => expect(result.current.state).toBe('ready'));

    let returned: ApiEmployee | null = null;
    await act(async () => {
      returned = await result.current.create(input);
    });

    expect(returned).toEqual(created);
    expect(api.createEmployee).toHaveBeenCalledWith('token-1', 'org-1', input);
    expect(api.employees).toHaveBeenCalledTimes(2);
    expect(result.current.busy).toBe(false);
    expect(result.current.state).toBe('ready');
    expect(result.current.actionError).toBeNull();
  });

  it('surfaces a server validation message', async () => {
    vi.mocked(api.createEmployee).mockRejectedValue(
      new ApiError(400, 'VALIDATION_ERROR', 'name 需为 1-40 字'),
    );

    const { result } = renderHook(() => useEmployeeWorkbench(options));
    await waitFor(() => expect(result.current.state).toBe('ready'));

    let returned: ApiEmployee | null = employee();
    await act(async () => {
      returned = await result.current.create(input);
    });

    expect(returned).toBeNull();
    expect(result.current.actionError).toBe('name 需为 1-40 字');
    expect(result.current.employees.map((item) => item.id)).toEqual(['employee-1']);
    expect(api.employees).toHaveBeenCalledTimes(1);
    expect(result.current.busy).toBe(false);
  });

  it('toggles with the full employee body', async () => {
    const target = employee();
    vi.mocked(api.updateEmployee).mockResolvedValue({ ...target, enabled: false });

    const { result } = renderHook(() => useEmployeeWorkbench(options));
    await waitFor(() => expect(result.current.state).toBe('ready'));

    await act(async () => {
      expect(await result.current.toggle(target, false)).toBe(true);
    });

    expect(api.updateEmployee).toHaveBeenCalledWith('token-1', 'org-1', 'employee-1', {
      ...employeeToInput(target),
      enabled: false,
    });
    expect(result.current.busy).toBe(false);
  });

  it('deletes and refreshes', async () => {
    vi.mocked(api.deleteEmployee).mockResolvedValue(undefined);

    const { result } = renderHook(() => useEmployeeWorkbench(options));
    await waitFor(() => expect(result.current.state).toBe('ready'));

    await act(async () => {
      expect(await result.current.remove('employee-1')).toBe(true);
    });

    expect(api.deleteEmployee).toHaveBeenCalledWith('token-1', 'org-1', 'employee-1');
    expect(api.employees).toHaveBeenCalledTimes(2);
    expect(result.current.busy).toBe(false);
  });

  it('marks the employee as running while the request is in flight', async () => {
    let finish!: (value: ApiEmployeeRun) => void;
    const pending = new Promise<ApiEmployeeRun>((resolve) => {
      finish = resolve;
    });
    vi.mocked(api.runEmployee).mockReturnValue(pending);

    const { result } = renderHook(() => useEmployeeWorkbench(options));
    await waitFor(() => expect(result.current.state).toBe('ready'));

    let outcome!: Promise<ApiEmployeeRun | null>;
    act(() => {
      outcome = result.current.run('employee-1', '开始');
    });

    expect(result.current.runningEmployeeId).toBe('employee-1');
    expect(result.current.busy).toBe(false);

    const finished = run();
    await act(async () => {
      finish(finished);
    });

    await expect(outcome).resolves.toEqual(finished);
    expect(result.current.runningEmployeeId).toBeNull();
    expect(api.runEmployee).toHaveBeenCalledWith('token-1', 'org-1', 'employee-1', '开始');
  });

  it('refreshes every 10 seconds while active', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });

    const { result } = renderHook(() => useEmployeeWorkbench(options));
    await flush();
    expect(result.current.state).toBe('ready');
    expect(api.employees).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(EMPLOYEE_REFRESH_MS);
    });

    expect(api.employees).toHaveBeenCalledTimes(2);
  });

  it('pauses polling while the document is hidden', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });

    const { result } = renderHook(() => useEmployeeWorkbench(options));
    await flush();
    expect(result.current.state).toBe('ready');
    expect(api.employees).toHaveBeenCalledTimes(1);

    setVisibility('hidden');
    await act(async () => {
      vi.advanceTimersByTime(EMPLOYEE_REFRESH_MS);
    });
    expect(api.employees).toHaveBeenCalledTimes(1);

    setVisibility('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flush();

    expect(api.employees).toHaveBeenCalledTimes(2);
  });

  it('ignores a response from the previous account', async () => {
    let finishOld!: (value: { items: ApiEmployee[] }) => void;
    const old = new Promise<{ items: ApiEmployee[] }>((resolve) => {
      finishOld = resolve;
    });
    vi.mocked(api.employees)
      .mockReturnValueOnce(old)
      .mockResolvedValueOnce({ items: [employee({ id: 'employee-2', name: '新账号员工' })] });

    const { result, rerender } = renderHook(
      (props: EmployeeWorkbenchOptions) => useEmployeeWorkbench(props),
      { initialProps: options },
    );

    act(() => {
      useSessionStore.setState({
        status: 'signedIn',
        token: 'token-2',
        expiresAt: null,
        user: { ...user, id: 'user-2', orgId: 'org-2' },
        apps: [],
      });
      rerender({ token: 'token-2', orgId: 'org-2', userId: 'user-2', active: true });
    });

    await waitFor(() =>
      expect(result.current.employees.map((item) => item.id)).toEqual(['employee-2']),
    );

    await act(async () => {
      finishOld({ items: [employee({ id: 'employee-1', name: '旧账号员工' })] });
      await Promise.resolve();
    });

    expect(result.current.employees.map((item) => item.id)).toEqual(['employee-2']);
    expect(result.current.summary).toEqual(summary());
  });
});
