import { describe, expect, it } from 'vitest';
import { ApiError, type ApiEmployee, type ApiEmployeeInput } from '../api/client';
import {
  EMPLOYEE_TOOL_OPTIONS,
  RUN_STATUS_LABELS,
  SCHEDULE_PRESETS,
  TRIGGER_LABELS,
  canManageEmployees,
  employeeActionError,
  employeeToInput,
  formatCostMicros,
  formatDateTime,
  formatDuration,
  formatPercent,
  formatSchedule,
  scheduleError,
  stepStatusLabel,
  validateEmployeeDraft,
} from './employeeModel';

function validDraft(): ApiEmployeeInput {
  return {
    name: '标讯助理',
    roleTitle: '投标专员',
    description: '',
    model: 'deos-fast',
    systemPrompt: '',
    instruction: '每天早上汇总新增标讯。',
    tools: [],
    schedule: '0 9 * * 1-5',
    timezone: 'Asia/Shanghai',
    enabled: true,
  };
}

function employeeFixture(): ApiEmployee {
  return {
    ...validDraft(),
    id: 'employee-1',
    orgId: 'org-1',
    ownerId: 'user-1',
    nextRunAt: '2026-12-08T01:00:00Z',
    lastRunAt: '2026-12-07T01:00:00Z',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-07T00:00:00Z',
    todayRuns: 3,
    todaySucceeded: 2,
    successRate: 66.7,
    todayCostMicros: 1_234,
    lastRunStatus: 'succeeded',
  };
}

describe('employeeModel', () => {
  it('formats micros as CNY with 2–4 decimals', () => {
    expect(formatCostMicros(0)).toBe('¥0.00');
    expect(formatCostMicros(1_234)).toBe('¥0.0012');
  });

  it('renders percentages without trailing zeroes', () => {
    expect(formatPercent(100)).toBe('100%');
    expect(formatPercent(66.7)).toBe('66.7%');
  });

  it('accepts only empty or five-field schedules', () => {
    expect(scheduleError('')).toBeNull();
    expect(scheduleError('0 9 * * 1-5')).toBeNull();
    expect(scheduleError('0 9 * *')).toBe('班次需为 5 段 cron 表达式');
  });

  it('validates required fields and limits', () => {
    expect(validateEmployeeDraft(validDraft())).toBeNull();
    expect(validateEmployeeDraft({ ...validDraft(), name: '' })).toBe('请填写名称');
    expect(validateEmployeeDraft({ ...validDraft(), model: '' })).toBe('请选择模型');
    expect(validateEmployeeDraft({ ...validDraft(), instruction: '' })).toBe('请填写任务指令');
    expect(validateEmployeeDraft({ ...validDraft(), name: '字'.repeat(41) })).toBe(
      '名称最多 40 字',
    );
    expect(validateEmployeeDraft({ ...validDraft(), roleTitle: '岗'.repeat(41) })).toBe(
      '岗位最多 40 字',
    );
    expect(validateEmployeeDraft({ ...validDraft(), instruction: '字'.repeat(4_001) })).toBe(
      '任务指令最多 4000 字',
    );
    expect(validateEmployeeDraft({ ...validDraft(), description: '字'.repeat(501) })).toBe(
      '描述最多 500 字',
    );
    expect(validateEmployeeDraft({ ...validDraft(), systemPrompt: '字'.repeat(4_001) })).toBe(
      '系统提示词最多 4000 字',
    );
    expect(
      validateEmployeeDraft({
        ...validDraft(),
        tools: ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9'],
      }),
    ).toBe('最多选择 8 个工具');
    expect(validateEmployeeDraft({ ...validDraft(), schedule: 'bad' })).toBe(
      '班次需为 5 段 cron 表达式',
    );
  });

  it('gates writes on employee.manage with an owner/admin fallback', () => {
    expect(canManageEmployees({ roles: ['owner'] })).toBe(true);
    expect(canManageEmployees({ roles: ['admin'] })).toBe(true);
    expect(canManageEmployees({ roles: ['viewer'] })).toBe(false);
    expect(canManageEmployees({ roles: ['viewer'], permissions: ['employee.manage'] })).toBe(true);
    expect(canManageEmployees({ roles: ['owner'], permissions: ['employee.read'] })).toBe(false);
    expect(canManageEmployees({ roles: ['admin'], permissions: [] })).toBe(false);
    expect(canManageEmployees(null)).toBe(false);
  });

  it('maps API failures to safe messages', () => {
    expect(employeeActionError(new ApiError(403, 'FORBIDDEN', 'x'))).toBe(
      '没有管理数字员工的权限。',
    );
    expect(employeeActionError(new ApiError(400, 'VALIDATION_ERROR', 'name 需为 1-40 字'))).toBe(
      'name 需为 1-40 字',
    );
    expect(employeeActionError(new ApiError(404, 'EMPLOYEE_NOT_FOUND', 'not found'))).toBe(
      '数字员工不存在或已被删除。',
    );
    expect(employeeActionError(new ApiError(500, 'INTERNAL', 'secret trace'))).toBe(
      '操作失败，请稍后重试。',
    );
    expect(employeeActionError(new Error('boom'))).toBe('操作失败，请稍后重试。');
  });

  it('formats schedules for display', () => {
    expect(formatSchedule('')).toBe('仅手动');
    expect(formatSchedule('0 9 * * *')).toBe('定时 0 9 * * *');
  });

  it('copies exactly the ten input fields and drops stats and id', () => {
    const input = employeeToInput(employeeFixture());
    expect(input).toEqual(validDraft());
    expect(Object.keys(input).sort()).toEqual([
      'description',
      'enabled',
      'instruction',
      'model',
      'name',
      'roleTitle',
      'schedule',
      'systemPrompt',
      'timezone',
      'tools',
    ]);
  });

  it('formats durations in seconds or minutes', () => {
    expect(formatDuration('2026-12-07T00:00:00Z', '2026-12-07T00:00:03.200Z')).toBe('3.2 秒');
    expect(formatDuration('2026-12-07T00:00:00Z', '2026-12-07T00:02:05Z')).toBe('2 分 5 秒');
    expect(formatDuration(undefined, '2026-12-07T00:02:05Z')).toBe('—');
    expect(formatDuration('2026-12-07T00:00:00Z', undefined)).toBe('—');
  });

  it('formats timestamps and hides missing or invalid values', () => {
    expect(formatDateTime(undefined)).toBe('—');
    expect(formatDateTime('not-a-date')).toBe('—');
    expect(formatDateTime('2026-12-07T09:05:00Z')).toMatch(/2026/);
  });

  it('labels triggers, run statuses and step statuses', () => {
    expect(TRIGGER_LABELS).toEqual({ manual: '手动', schedule: '定时' });
    expect(RUN_STATUS_LABELS).toEqual({
      queued: '排队中',
      running: '运行中',
      succeeded: '成功',
      failed: '失败',
      skipped: '已跳过',
    });
    expect(stepStatusLabel('executed')).toBe('已执行');
    expect(stepStatusLabel('failed')).toBe('失败');
    expect(stepStatusLabel('skipped')).toBe('已跳过');
    expect(stepStatusLabel('awaiting_confirmation')).toBe('待确认');
    expect(stepStatusLabel('mystery')).toBe('mystery');
  });

  it('exposes only low-risk tools and the four schedule presets', () => {
    expect(EMPLOYEE_TOOL_OPTIONS).toEqual([
      { name: 'bids.search', label: '检索标讯' },
      { name: 'approvals.list', label: '查看审批' },
    ]);
    expect(SCHEDULE_PRESETS.map((preset) => [preset.id, preset.label, preset.cron])).toEqual([
      ['manual', '仅手动', ''],
      ['daily', '每天 9:00', '0 9 * * *'],
      ['weekdays', '工作日 9:00', '0 9 * * 1-5'],
      ['hourly', '每小时', '0 * * * *'],
    ]);
  });
});
