import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiDesktopTask, ApiEmployee, ApiUser } from '../api/client';
import { api } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { DesktopRoster } from './DesktopRoster';
import { launchApp } from './launcher';
import { deriveRoster } from './rosterModel';

vi.mock('../api/client', () => ({
  api: {
    employees: vi.fn(),
    desktopTasks: vi.fn(),
  },
  ApiError: class ApiError extends Error {
    status: number;

    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
}));

vi.mock('./launcher', () => ({
  launchApp: vi.fn(),
}));

const user: ApiUser = {
  id: 'user-1',
  orgId: 'org-1',
  email: 'demo@deos.local',
  displayName: 'Demo Owner',
  roles: ['owner'],
};

const now = new Date('2026-12-05T09:00:00+08:00');

function at(offsetMs: number): string {
  return new Date(now.getTime() + offsetMs).toISOString();
}

function employee(overrides: Partial<ApiEmployee> = {}): ApiEmployee {
  return {
    id: 'employee-1',
    orgId: 'org-1',
    name: '标讯监控员',
    roleTitle: '标讯监控员',
    description: '',
    model: 'deos-fast',
    systemPrompt: '',
    instruction: '',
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

function task(overrides: Partial<ApiDesktopTask> = {}): ApiDesktopTask {
  return {
    id: 'task-1',
    userId: 'user-1',
    employeeId: 'employee-1',
    employeeName: '标讯监控员',
    title: '整理今日标讯',
    input: '',
    model: 'deos-fast',
    status: 'succeeded',
    output: '',
    promptTokens: 0,
    completionTokens: 0,
    costMicros: 0,
    steps: [],
    traceId: 'trace-1',
    source: 'desktop',
    createdAt: at(-60_000),
    updatedAt: at(-60_000),
    ...overrides,
  };
}

function timeOfDay(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(value));
}

beforeEach(() => {
  useSessionStore.setState({ status: 'signedIn', token: 'token-1', user, apps: [] });
  vi.mocked(api.employees).mockReset();
  vi.mocked(api.desktopTasks).mockReset();
  vi.mocked(launchApp).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('deriveRoster', () => {
  it('maps run statuses to busy, wait and failed rows', () => {
    const employees = [
      employee({ id: 'employee-1', name: '标讯监控员', roleTitle: '标讯监控员' }),
      employee({ id: 'employee-2', name: '周报助理', roleTitle: '周报助理' }),
      employee({ id: 'employee-3', name: '合同审阅', roleTitle: '合同审阅' }),
      employee({ id: 'employee-4', name: '投标助手', roleTitle: '投标助手' }),
    ];
    const tasks = [
      task({ id: 'task-running', employeeId: 'employee-1', status: 'running', title: '扫描标讯' }),
      task({
        id: 'task-wait',
        employeeId: 'employee-2',
        status: 'awaiting_confirmation',
        title: '发送周报',
      }),
      task({ id: 'task-failed', employeeId: 'employee-3', status: 'failed', title: '审阅合同' }),
      task({ id: 'task-queued', employeeId: 'employee-4', status: 'queued', title: '整理报价' }),
    ];

    const rows = deriveRoster(employees, tasks, now);

    expect(rows).toEqual([
      {
        id: 'employee-2',
        name: '周报助理',
        roleTitle: '周报助理',
        state: 'wait',
        detail: '等你确认：发送周报',
      },
      {
        id: 'employee-1',
        name: '标讯监控员',
        roleTitle: '标讯监控员',
        state: 'busy',
        detail: '正在执行：扫描标讯',
      },
      {
        id: 'employee-4',
        name: '投标助手',
        roleTitle: '投标助手',
        state: 'busy',
        detail: '正在执行：整理报价',
      },
      {
        id: 'employee-3',
        name: '合同审阅',
        roleTitle: '合同审阅',
        state: 'failed',
        detail: '上次运行失败',
      },
    ]);
  });

  it('skips disabled employees', () => {
    const employees = [
      employee({ id: 'employee-1', enabled: true }),
      employee({ id: 'employee-2', enabled: false, name: '停用的员工' }),
    ];
    const tasks = [task({ employeeId: 'employee-2', status: 'running' })];

    const rows = deriveRoster(employees, tasks, now);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe('employee-1');
  });

  it('uses the newest task for each employee', () => {
    const employees = [employee({ id: 'employee-1' })];
    const tasks = [
      task({ id: 'older', status: 'running', createdAt: at(-120_000) }),
      task({ id: 'newer', status: 'succeeded', createdAt: at(-60_000) }),
    ];

    const rows = deriveRoster(employees, tasks, now);

    expect(rows[0]).toMatchObject({ state: 'idle', detail: '待命' });
  });

  it('captions an idle employee with the next run inside 24 hours', () => {
    const nextRunAt = at(3 * 60 * 60 * 1000);
    const rows = deriveRoster([employee({ nextRunAt })], [], now);

    expect(rows[0]).toMatchObject({
      state: 'idle',
      detail: '待命 · 下次',
      nextRunClock: timeOfDay(nextRunAt),
    });
  });

  it('shows plain idle when the next run is more than 24 hours away', () => {
    const rows = deriveRoster([employee({ nextRunAt: at(25 * 60 * 60 * 1000) })], [], now);

    expect(rows[0]).toMatchObject({ state: 'idle', detail: '待命' });
  });

  it('caps the roster at six rows', () => {
    const employees = Array.from({ length: 8 }, (_, index) =>
      employee({ id: `employee-${index + 1}`, name: `员工 ${index + 1}` }),
    );

    const rows = deriveRoster(employees, [], now);

    expect(rows).toHaveLength(6);
    expect(rows.map((row) => row.id)).toEqual([
      'employee-1',
      'employee-2',
      'employee-3',
      'employee-4',
      'employee-5',
      'employee-6',
    ]);
  });
});

describe('DesktopRoster', () => {
  it('lists on-duty employees with a status summary', async () => {
    vi.mocked(api.employees).mockResolvedValue({
      items: [
        employee({ id: 'employee-1', name: '标讯监控员', nextRunAt: at(12 * 60 * 60 * 1000) }),
        employee({ id: 'employee-2', name: '周报助理', nextRunAt: at(12 * 60 * 60 * 1000) }),
        employee({ id: 'employee-3', name: '合同审阅', nextRunAt: at(12 * 60 * 60 * 1000) }),
      ],
    });
    vi.mocked(api.desktopTasks).mockResolvedValue({
      items: [
        task({ employeeId: 'employee-1', status: 'awaiting_confirmation', title: '发送周报' }),
        task({ employeeId: 'employee-2', status: 'running', title: '扫描标讯' }),
      ],
    });

    render(<DesktopRoster />);

    const region = await screen.findByRole('region', { name: '在岗数字员工' });
    expect(within(region).getByText('1 位在忙 · 1 位待命 · 1 位等你确认')).toBeInTheDocument();
    expect(within(region).getAllByRole('button')).toHaveLength(3);
    expect(within(region).getByText('标讯监控员')).toBeInTheDocument();
    expect(within(region).getByText('周报助理')).toBeInTheDocument();
    expect(within(region).getByText('合同审阅')).toBeInTheDocument();
    expect(within(region).getByText('确认')).toBeInTheDocument();
  });

  it('opens the agent when a row is clicked', async () => {
    vi.mocked(api.employees).mockResolvedValue({ items: [employee()] });
    vi.mocked(api.desktopTasks).mockResolvedValue({ items: [] });

    render(<DesktopRoster />);

    const region = await screen.findByRole('region', { name: '在岗数字员工' });
    fireEvent.click(within(region).getByRole('button', { name: /标讯监控员/ }));

    expect(launchApp).toHaveBeenCalledWith('system-xunxing');
  });

  it('renders nothing when the request fails', async () => {
    vi.mocked(api.employees).mockRejectedValue(new Error('offline'));
    vi.mocked(api.desktopTasks).mockRejectedValue(new Error('offline'));

    render(<DesktopRoster />);
    await waitFor(() => expect(api.employees).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByRole('region', { name: '在岗数字员工' })).toBeNull();
  });

  it('renders nothing for an empty roster', async () => {
    vi.mocked(api.employees).mockResolvedValue({ items: [] });
    vi.mocked(api.desktopTasks).mockResolvedValue({ items: [] });

    render(<DesktopRoster />);
    await waitFor(() => expect(api.desktopTasks).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByRole('region', { name: '在岗数字员工' })).toBeNull();
  });

  it('clears the roster when a later refresh fails', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    vi.mocked(api.employees)
      .mockResolvedValueOnce({ items: [employee()] })
      .mockRejectedValueOnce(new Error('offline'));
    vi.mocked(api.desktopTasks)
      .mockResolvedValueOnce({ items: [] })
      .mockRejectedValueOnce(new Error('offline'));

    render(<DesktopRoster />);
    const region = await screen.findByRole('region', { name: '在岗数字员工' });
    expect(region).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(30_000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByRole('region', { name: '在岗数字员工' })).toBeNull();
  });

  it('does not paint rows from the previous account after a switch', async () => {
    vi.mocked(api.employees)
      .mockResolvedValueOnce({ items: [employee()] })
      .mockImplementation(() => new Promise(() => {}));
    vi.mocked(api.desktopTasks)
      .mockResolvedValueOnce({ items: [] })
      .mockImplementation(() => new Promise(() => {}));

    render(<DesktopRoster />);
    await screen.findByRole('region', { name: '在岗数字员工' });

    await act(async () => {
      useSessionStore.setState({
        status: 'signedIn',
        token: 'token-2',
        user: { ...user, id: 'user-2' },
        apps: [],
      });
    });

    expect(screen.queryByRole('region', { name: '在岗数字员工' })).toBeNull();
  });
});
