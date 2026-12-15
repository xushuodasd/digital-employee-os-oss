import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  api,
  type ApiEmployee,
  type ApiEmployeeRun,
  type ApiEmployeeSummary,
  type ApiModelAdapter,
  type ApiModelAdapters,
  type ApiUser,
} from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import EmployeeApp from './EmployeeApp';

vi.mock('../api/client', () => ({
  api: {
    employees: vi.fn(),
    employeeSummary: vi.fn(),
    employeeRuns: vi.fn(),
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

const owner: ApiUser = {
  id: 'user-1',
  orgId: 'org-1',
  email: 'demo@deos.local',
  displayName: 'Demo Owner',
  roles: ['owner'],
};

const viewer: ApiUser = { ...owner, displayName: 'Demo Viewer', roles: ['viewer'] };

function employee(overrides: Partial<ApiEmployee> = {}): ApiEmployee {
  return {
    id: 'employee-1',
    orgId: 'org-1',
    name: '标讯监控员',
    roleTitle: '监控专员',
    description: '每日关注新标讯',
    model: 'deos-fast',
    systemPrompt: '你是标讯监控员',
    instruction: '检索新标讯并汇总',
    tools: ['bids.search'],
    schedule: '0 9 * * *',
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

const summary: ApiEmployeeSummary = {
  todayRuns: 12,
  todaySucceeded: 11,
  successRate: 91.7,
  todayCostMicros: 420_000,
  activeEmployees: 3,
  totalEmployees: 5,
};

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

const adapters: ApiModelAdapters = {
  providers: [{ id: 'deos' }],
  models: [adapter('deos-fast')],
};

function run(overrides: Partial<ApiEmployeeRun> = {}): ApiEmployeeRun {
  return {
    id: 'run-1',
    employeeId: 'employee-1',
    employeeName: '标讯监控员',
    trigger: 'manual',
    status: 'succeeded',
    input: '检查今天的标讯',
    output: '今日新增 3 条标讯，已汇总。',
    promptTokens: 120,
    completionTokens: 340,
    costMicros: 120_000,
    steps: [],
    traceId: 'trace-1',
    startedAt: '2026-12-07T01:00:00.000Z',
    finishedAt: '2026-12-07T01:00:02.000Z',
    createdAt: '2026-12-07T01:00:00.000Z',
    ...overrides,
  };
}

function setUser(user: ApiUser): void {
  useSessionStore.setState({
    status: 'signedIn',
    token: 'token-1',
    expiresAt: null,
    user,
    apps: [],
  });
}

beforeEach(() => {
  setUser(owner);
  vi.mocked(api.employees).mockReset();
  vi.mocked(api.employeeSummary).mockReset();
  vi.mocked(api.employeeRuns).mockReset();
  vi.mocked(api.modelAdapters).mockReset();
  vi.mocked(api.createEmployee).mockReset();
  vi.mocked(api.updateEmployee).mockReset();
  vi.mocked(api.deleteEmployee).mockReset();
  vi.mocked(api.runEmployee).mockReset();

  vi.mocked(api.employees).mockResolvedValue({ items: [employee()] });
  vi.mocked(api.employeeSummary).mockResolvedValue(summary);
  vi.mocked(api.employeeRuns).mockResolvedValue({ items: [] });
  vi.mocked(api.modelAdapters).mockResolvedValue(adapters);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('EmployeeApp', () => {
  it('shows a permission message on 403', async () => {
    vi.mocked(api.employees).mockRejectedValue(new ApiError(403, 'FORBIDDEN', '没有权限'));

    render(<EmployeeApp />);

    expect(await screen.findByText('没有查看数字员工的权限。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '新建员工' })).not.toBeInTheDocument();
  });

  it('shows a re-login message on 401', async () => {
    vi.mocked(api.employees).mockRejectedValue(new ApiError(401, 'UNAUTHORIZED', '登录已过期'));

    render(<EmployeeApp />);

    expect(await screen.findByText('登录已过期，请重新登录。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
  });

  it('shows a retry failure in the run history', async () => {
    const failed = run({ id: 'run-failed', status: 'failed', errorMessage: '工具调用超时' });
    vi.mocked(api.employeeRuns).mockResolvedValue({ items: [failed] });
    vi.mocked(api.runEmployee).mockRejectedValue(new ApiError(500, 'INTERNAL', 'boom'));

    render(<EmployeeApp />);

    await screen.findByRole('article', { name: '标讯监控员' });
    fireEvent.click(screen.getByRole('button', { name: '运行记录' }));
    const row = await screen.findByRole('article', { name: '运行 run-failed' });
    fireEvent.click(within(row).getByRole('button', { name: '详情' }));
    fireEvent.click(within(row).getByRole('button', { name: '重试' }));

    expect(await screen.findByText('操作失败，请稍后重试。')).toBeInTheDocument();
  });

  it('shows the run notice after a successful retry', async () => {
    const failed = run({ id: 'run-failed', status: 'failed', input: '重试输入' });
    const retried = run({ id: 'run-retried', status: 'queued', input: '重试输入' });
    vi.mocked(api.employeeRuns).mockResolvedValue({ items: [failed] });
    vi.mocked(api.runEmployee).mockResolvedValue(retried);

    render(<EmployeeApp />);

    await screen.findByRole('article', { name: '标讯监控员' });
    fireEvent.click(screen.getByRole('button', { name: '运行记录' }));
    const row = await screen.findByRole('article', { name: '运行 run-failed' });
    fireEvent.click(within(row).getByRole('button', { name: '详情' }));
    fireEvent.click(within(row).getByRole('button', { name: '重试' }));

    expect(api.runEmployee).toHaveBeenCalledWith('token-1', 'org-1', 'employee-1', '重试输入');
    expect(await screen.findByText('已提交运行，状态会自动刷新。')).toBeInTheDocument();
  });

  it('returns to the list when the edited employee disappears on refresh', async () => {
    vi.mocked(api.employees)
      .mockResolvedValueOnce({ items: [employee()] })
      .mockResolvedValueOnce({ items: [] });

    render(<EmployeeApp />);

    const card = await screen.findByRole('article', { name: '标讯监控员' });
    fireEvent.click(within(card).getByRole('button', { name: '编辑' }));
    expect(await screen.findByRole('button', { name: '保存' })).toBeInTheDocument();

    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '保存' })).not.toBeInTheDocument(),
    );
    expect(await screen.findByText('还没有数字员工')).toBeInTheDocument();
  });

  it('creates an employee and returns to the list', async () => {
    const created = employee({ id: 'employee-2', name: '新员工' });
    vi.mocked(api.employees)
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ items: [created] });
    vi.mocked(api.createEmployee).mockResolvedValue(created);

    render(<EmployeeApp />);

    await screen.findByRole('button', { name: '创建第一个数字员工' });
    fireEvent.click(screen.getByRole('button', { name: '新建员工' }));

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '新员工' } });
    fireEvent.change(screen.getByLabelText('任务指令'), { target: { value: '整理每日日报' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(api.createEmployee).toHaveBeenCalledTimes(1);
    expect(api.createEmployee).toHaveBeenCalledWith(
      'token-1',
      'org-1',
      expect.objectContaining({ name: '新员工', instruction: '整理每日日报' }),
    );

    expect(await screen.findByRole('article', { name: '新员工' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '保存' })).not.toBeInTheDocument();
  });

  it('edits an employee', async () => {
    const updated = employee({ name: '改后的员工' });
    vi.mocked(api.updateEmployee).mockResolvedValue(updated);
    vi.mocked(api.employees)
      .mockResolvedValueOnce({ items: [employee()] })
      .mockResolvedValueOnce({ items: [updated] });

    render(<EmployeeApp />);

    const card = await screen.findByRole('article', { name: '标讯监控员' });
    fireEvent.click(within(card).getByRole('button', { name: '编辑' }));

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '改后的员工' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(api.updateEmployee).toHaveBeenCalledTimes(1);
    expect(api.updateEmployee).toHaveBeenCalledWith(
      'token-1',
      'org-1',
      'employee-1',
      expect.objectContaining({ name: '改后的员工' }),
    );

    expect(await screen.findByRole('article', { name: '改后的员工' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '保存' })).not.toBeInTheDocument();
  });

  it('runs and opens the run history', async () => {
    const finished = run();
    vi.mocked(api.runEmployee).mockResolvedValue(finished);
    vi.mocked(api.employeeRuns).mockResolvedValue({ items: [finished] });

    render(<EmployeeApp />);

    await screen.findByRole('article', { name: '标讯监控员' });
    fireEvent.click(screen.getByRole('button', { name: '立即运行' }));
    fireEvent.click(screen.getByRole('button', { name: '开始运行' }));

    expect(api.runEmployee).toHaveBeenCalledTimes(1);
    expect(api.runEmployee).toHaveBeenCalledWith('token-1', 'org-1', 'employee-1', '');
    expect(await screen.findByText('已提交运行，状态会自动刷新。')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '运行记录' }));

    const row = await screen.findByRole('article', { name: `运行 ${finished.id}` });
    fireEvent.click(within(row).getByRole('button', { name: '详情' }));

    expect(within(row).getByText('今日新增 3 条标讯，已汇总。')).toBeInTheDocument();
  });

  it('deletes an employee', async () => {
    vi.mocked(api.deleteEmployee).mockResolvedValue(undefined);
    vi.mocked(api.employees)
      .mockResolvedValueOnce({ items: [employee()] })
      .mockResolvedValueOnce({ items: [] });

    render(<EmployeeApp />);

    const card = await screen.findByRole('article', { name: '标讯监控员' });
    fireEvent.click(within(card).getByRole('button', { name: '删除' }));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));

    expect(api.deleteEmployee).toHaveBeenCalledTimes(1);
    expect(api.deleteEmployee).toHaveBeenCalledWith('token-1', 'org-1', 'employee-1');

    await screen.findByText('还没有数字员工');
    expect(screen.queryByRole('article', { name: '标讯监控员' })).not.toBeInTheDocument();
  });

  it('hides write actions for viewers', async () => {
    setUser(viewer);

    render(<EmployeeApp />);

    await screen.findByRole('article', { name: '标讯监控员' });
    expect(screen.queryByRole('button', { name: '新建员工' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '编辑' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '运行记录' })).toBeInTheDocument();
  });
});
