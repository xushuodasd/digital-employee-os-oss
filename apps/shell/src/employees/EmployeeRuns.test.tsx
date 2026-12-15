import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ApiEmployee, ApiEmployeeRun } from '../api/client';
import { formatCostMicros, formatDateTime, formatDuration } from './employeeModel';
import EmployeeRuns from './EmployeeRuns';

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
    todayRuns: 4,
    todaySucceeded: 3,
    successRate: 75,
    todayCostMicros: 120_000,
    lastRunStatus: 'succeeded',
    ...overrides,
  };
}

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
    steps: [
      {
        at: '2026-12-07T01:00:01.000Z',
        kind: 'tool',
        tool: 'bids.search',
        status: 'executed',
        detail: '检索到 3 条标讯',
      },
    ],
    traceId: 'trace-1',
    startedAt: '2026-12-07T01:00:00.000Z',
    finishedAt: '2026-12-07T01:00:02.000Z',
    createdAt: '2026-12-07T01:00:00.000Z',
    ...overrides,
  };
}

type RunsProps = Parameters<typeof EmployeeRuns>[0];

function runsProps(overrides: Partial<RunsProps> = {}): RunsProps {
  return {
    employee: employee(),
    items: [run()],
    state: 'ready',
    loadError: null,
    actionError: null,
    canManage: true,
    running: false,
    onBack: vi.fn(),
    onRefresh: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  };
}

function renderRuns(overrides: Partial<RunsProps> = {}) {
  const props = runsProps(overrides);
  return { props, ...render(<EmployeeRuns {...props} />) };
}

describe('EmployeeRuns', () => {
  it('renders run rows with status, trigger, duration, tokens and cost', () => {
    const succeeded = run();
    const failed = run({
      id: 'run-2',
      status: 'failed',
      trigger: 'schedule',
      startedAt: undefined,
      finishedAt: undefined,
      promptTokens: 5,
      completionTokens: 7,
      costMicros: 1_234,
    });

    renderRuns({ items: [succeeded, failed] });

    const succeededCard = screen.getByRole('article', { name: '运行 run-1' });
    expect(within(succeededCard).getByText('状态')).toBeInTheDocument();
    expect(within(succeededCard).getByText('成功')).toBeInTheDocument();
    expect(within(succeededCard).getByText('触发')).toBeInTheDocument();
    expect(within(succeededCard).getByText('手动')).toBeInTheDocument();
    expect(within(succeededCard).getByText('开始')).toBeInTheDocument();
    expect(
      within(succeededCard).getByText(formatDateTime(succeeded.startedAt)),
    ).toBeInTheDocument();
    expect(within(succeededCard).getByText('耗时')).toBeInTheDocument();
    expect(
      within(succeededCard).getByText(formatDuration(succeeded.startedAt, succeeded.finishedAt)),
    ).toBeInTheDocument();
    expect(within(succeededCard).getByText('Token')).toBeInTheDocument();
    expect(within(succeededCard).getByText('120 / 340')).toBeInTheDocument();
    expect(within(succeededCard).getByText('成本')).toBeInTheDocument();
    expect(
      within(succeededCard).getByText(formatCostMicros(succeeded.costMicros)),
    ).toBeInTheDocument();

    const failedCard = screen.getByRole('article', { name: '运行 run-2' });
    expect(within(failedCard).getByText('失败')).toBeInTheDocument();
    expect(within(failedCard).getByText('定时')).toBeInTheDocument();
    expect(within(failedCard).getAllByText('—')).toHaveLength(2);
    expect(within(failedCard).getByText('5 / 7')).toBeInTheDocument();
    expect(within(failedCard).getByText(formatCostMicros(failed.costMicros))).toBeInTheDocument();
  });

  it('expands one run to show input, output, error and steps', () => {
    const longOutput = `${'汇总结果'.repeat(600)}（完）`;
    const expandedRun = run({
      status: 'failed',
      input: '检查今天的标讯',
      output: longOutput,
      errorMessage: '工具调用超时',
      steps: [
        {
          at: '2026-12-07T01:00:01.000Z',
          kind: 'tool',
          tool: 'bids.search',
          status: 'executed',
          detail: '检索到 3 条标讯',
        },
        {
          at: '2026-12-07T01:00:02.000Z',
          kind: 'note',
          status: 'awaiting_confirmation',
          detail: '等待人工确认汇总',
        },
      ],
    });
    const collapsedRun = run({
      id: 'run-2',
      input: '不应显示的输入',
      output: '不应显示的输出',
    });

    renderRuns({ items: [expandedRun, collapsedRun] });

    const expandedCard = screen.getByRole('article', { name: '运行 run-1' });
    const toggle = within(expandedCard).getByRole('button', { name: '详情' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(expandedCard).queryByText('输入')).not.toBeInTheDocument();

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(expandedCard).getByText('输入')).toBeInTheDocument();
    const inputBlock = within(expandedCard).getByText(expandedRun.input);
    expect(inputBlock.tagName).toBe('PRE');
    expect(within(expandedCard).getByText('输出')).toBeInTheDocument();
    const outputBlock = within(expandedCard).getByText(longOutput);
    expect(outputBlock.tagName).toBe('PRE');
    expect(outputBlock).toHaveTextContent('（完）');
    expect(within(expandedCard).getByText('错误')).toBeInTheDocument();
    expect(within(expandedCard).getByText('工具调用超时')).toBeInTheDocument();
    expect(within(expandedCard).getByText('工具步骤')).toBeInTheDocument();
    expect(within(expandedCard).getByText('bids.search')).toBeInTheDocument();
    expect(within(expandedCard).getByText('已执行')).toBeInTheDocument();
    expect(within(expandedCard).getByText('检索到 3 条标讯')).toBeInTheDocument();
    expect(within(expandedCard).getByText('说明')).toBeInTheDocument();
    expect(within(expandedCard).getByText('待确认')).toBeInTheDocument();
    expect(within(expandedCard).getByText('等待人工确认汇总')).toBeInTheDocument();

    const collapsedCard = screen.getByRole('article', { name: '运行 run-2' });
    expect(within(collapsedCard).queryByText('不应显示的输入')).not.toBeInTheDocument();
    expect(within(collapsedCard).getByRole('button', { name: '详情' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );

    fireEvent.click(toggle);
    expect(within(expandedCard).queryByText('输入')).not.toBeInTheDocument();
  });

  it('shows loading, empty and error states', () => {
    const { rerender } = render(<EmployeeRuns {...runsProps({ items: [], state: 'loading' })} />);

    expect(screen.getByText('正在加载运行记录…')).toBeInTheDocument();
    expect(screen.queryByText('暂无运行记录')).not.toBeInTheDocument();

    rerender(<EmployeeRuns {...runsProps({ items: [], state: 'ready' })} />);

    expect(screen.getByText('暂无运行记录')).toBeInTheDocument();
    expect(screen.queryByText('正在加载运行记录…')).not.toBeInTheDocument();

    rerender(<EmployeeRuns {...runsProps({ items: [], state: 'error' })} />);

    expect(screen.getByRole('alert')).toHaveTextContent('运行记录加载失败，请稍后重试。');
    expect(screen.queryByText('暂无运行记录')).not.toBeInTheDocument();
  });

  it('shows an action error raised by a retry', () => {
    renderRuns({ actionError: '操作失败，请稍后重试。' });

    expect(screen.getByRole('alert')).toHaveTextContent('操作失败，请稍后重试。');
  });

  it('falls back to the raw status label for unknown statuses', () => {
    renderRuns({ items: [run({ status: 'paused' as ApiEmployeeRun['status'] })] });

    expect(screen.getByText('paused')).toBeInTheDocument();
  });

  it('shows the expiry message when the session expired', () => {
    const { rerender } = render(
      <EmployeeRuns {...runsProps({ items: [], state: 'error', loadError: 'expired' })} />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('登录已过期，请重新登录。');

    rerender(
      <EmployeeRuns {...runsProps({ items: [], state: 'error', loadError: 'unauthorized' })} />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('运行记录加载失败，请稍后重试。');
  });

  it('retries a failed run only for managers', () => {
    const failed = run({
      id: 'run-failed',
      status: 'failed',
      errorMessage: '工具调用超时',
    });
    const props = runsProps({ items: [failed], canManage: true });
    const { rerender } = render(<EmployeeRuns {...props} />);

    fireEvent.click(screen.getByRole('button', { name: '详情' }));

    const retry = screen.getByRole('button', { name: '重试' });
    expect(retry).toBeEnabled();
    fireEvent.click(retry);
    expect(props.onRetry).toHaveBeenCalledWith(failed);

    rerender(<EmployeeRuns {...props} running />);
    expect(screen.getByRole('button', { name: '重试' })).toBeDisabled();

    rerender(<EmployeeRuns {...props} running={false} canManage={false} />);
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
  });

  it('returns to the employee list', () => {
    const { props } = renderRuns();

    expect(screen.getByRole('heading', { name: '标讯监控员' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(props.onBack).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    expect(props.onRefresh).toHaveBeenCalledTimes(1);
  });
});
