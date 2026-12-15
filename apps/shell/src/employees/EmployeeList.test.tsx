import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ApiEmployee, ApiEmployeeSummary } from '../api/client';
import { formatDateTime } from './employeeModel';
import EmployeeList from './EmployeeList';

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
    nextRunAt: '2026-12-08T01:00:00.000Z',
    lastRunAt: '2026-12-07T01:00:00.000Z',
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

const summary: ApiEmployeeSummary = {
  todayRuns: 12,
  todaySucceeded: 11,
  successRate: 91.7,
  todayCostMicros: 420_000,
  activeEmployees: 3,
  totalEmployees: 5,
};

type ListProps = Parameters<typeof EmployeeList>[0];

function listProps(overrides: Partial<ListProps> = {}): ListProps {
  return {
    employees: [employee()],
    summary,
    canManage: true,
    busy: false,
    runningEmployeeId: null,
    actionError: null,
    onCreate: vi.fn(),
    onEdit: vi.fn(),
    onOpenRuns: vi.fn(),
    onRun: vi.fn(),
    onToggle: vi.fn(),
    onDelete: vi.fn(),
    ...overrides,
  };
}

function renderList(overrides: Partial<ListProps> = {}) {
  const props = listProps(overrides);
  return { props, ...render(<EmployeeList {...props} />) };
}

describe('EmployeeList', () => {
  it('shows the summary and employee cards', () => {
    const target = employee();
    renderList({ employees: [target] });

    const summaryList = screen.getByText('今日运行').closest('dl');
    expect(summaryList).not.toBeNull();
    const summaryView = within(summaryList as HTMLElement);
    expect(summaryView.getByText('12')).toBeInTheDocument();
    expect(summaryView.getByText('成功率')).toBeInTheDocument();
    expect(summaryView.getByText('91.7%')).toBeInTheDocument();
    expect(summaryView.getByText('成本')).toBeInTheDocument();
    expect(summaryView.getByText('¥0.42')).toBeInTheDocument();
    expect(summaryView.getByText('启用')).toBeInTheDocument();
    expect(summaryView.getByText('3/5')).toBeInTheDocument();

    const card = screen.getByRole('article', { name: '标讯监控员' });
    expect(within(card).getByText('标讯监控员')).toBeInTheDocument();
    expect(within(card).getByText('监控专员')).toBeInTheDocument();
    expect(within(card).getByText('班次')).toBeInTheDocument();
    expect(within(card).getByText('定时 0 9 * * *')).toBeInTheDocument();
    expect(within(card).getByText('下次运行')).toBeInTheDocument();
    expect(within(card).getByText(formatDateTime(target.nextRunAt))).toBeInTheDocument();
    expect(within(card).getByText('最近状态')).toBeInTheDocument();
    expect(within(card).getByText('成功')).toBeInTheDocument();
  });

  it('guides an empty organization', () => {
    const { props } = renderList({ employees: [], summary: null });

    expect(screen.getByText('还没有数字员工')).toBeInTheDocument();
    expect(screen.getByText('创建第一个数字员工，让它按班次自动运行。')).toBeInTheDocument();
    expect(screen.queryByText('今日运行')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '创建第一个数字员工' }));
    expect(props.onCreate).toHaveBeenCalledTimes(1);
  });

  it('hides writes for read-only members', () => {
    renderList({ canManage: false });

    expect(screen.queryByRole('button', { name: '编辑' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '启用' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '立即运行' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '运行记录' })).toBeInTheDocument();
  });

  it('submits an immediate run with optional input', () => {
    const target = employee();
    const props = listProps({ employees: [target] });
    render(<EmployeeList {...props} />);

    fireEvent.click(screen.getByRole('button', { name: '立即运行' }));
    const textarea = screen.getByLabelText('本次输入');
    expect(textarea).toHaveAttribute('maxLength', '4000');
    expect(textarea).toHaveAttribute('placeholder', '检索新标讯并汇总');

    fireEvent.click(screen.getByRole('button', { name: '开始运行' }));
    expect(props.onRun).toHaveBeenCalledWith(target, '');
    expect(screen.queryByLabelText('本次输入')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '立即运行' }));
    fireEvent.change(screen.getByLabelText('本次输入'), { target: { value: '  检查新标讯  ' } });
    fireEvent.click(screen.getByRole('button', { name: '开始运行' }));

    expect(props.onRun).toHaveBeenLastCalledWith(target, '检查新标讯');
  });

  it('requires a second click to delete', () => {
    const { props } = renderList();

    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(screen.getByRole('button', { name: '确认删除' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.getByRole('button', { name: '删除' })).toBeInTheDocument();
    expect(props.onDelete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));

    expect(props.onDelete).toHaveBeenCalledWith(expect.objectContaining({ id: 'employee-1' }));
  });

  it('disables the running employee', () => {
    renderList({ runningEmployeeId: 'employee-1' });

    expect(screen.getByRole('button', { name: '正在提交…' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '立即运行' })).not.toBeInTheDocument();
  });

  it('toggles enabled state', () => {
    const enabled = employee({ enabled: true });
    const first = listProps({ employees: [enabled] });
    const view = render(<EmployeeList {...first} />);

    fireEvent.click(screen.getByRole('button', { name: '启用' }));
    expect(first.onToggle).toHaveBeenCalledWith(enabled, false);

    view.unmount();

    const disabled = employee({ id: 'employee-2', name: '合同审阅员', enabled: false });
    const second = listProps({ employees: [disabled] });
    render(<EmployeeList {...second} />);

    fireEvent.click(screen.getByRole('button', { name: '启用' }));
    expect(second.onToggle).toHaveBeenCalledWith(disabled, true);
  });

  it('shows an action error', () => {
    renderList({ actionError: '没有管理数字员工的权限。' });

    expect(screen.getByRole('alert')).toHaveTextContent('没有管理数字员工的权限。');
  });
});
