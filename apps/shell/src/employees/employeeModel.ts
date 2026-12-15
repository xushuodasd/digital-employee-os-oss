import {
  ApiError,
  type ApiEmployee,
  type ApiEmployeeInput,
  type ApiEmployeeRun,
  type ApiUser,
} from '../api/client';

// Mirrors the low-risk tools in apps/control-plane/internal/httpapi/copilot_tools.go.
export const EMPLOYEE_TOOL_OPTIONS = [
  { name: 'bids.search', label: '检索标讯' },
  { name: 'approvals.list', label: '查看审批' },
] as const;

export const SCHEDULE_PRESETS = [
  { id: 'manual', label: '仅手动', cron: '' },
  { id: 'daily', label: '每天 9:00', cron: '0 9 * * *' },
  { id: 'weekdays', label: '工作日 9:00', cron: '0 9 * * 1-5' },
  { id: 'hourly', label: '每小时', cron: '0 * * * *' },
] as const;

export const RUN_STATUS_LABELS: Record<ApiEmployeeRun['status'], string> = {
  queued: '排队中',
  running: '运行中',
  succeeded: '成功',
  failed: '失败',
  skipped: '已跳过',
};

export const TRIGGER_LABELS: Record<'manual' | 'schedule', string> = {
  manual: '手动',
  schedule: '定时',
};

const STEP_STATUS_LABELS: Record<string, string> = {
  executed: '已执行',
  failed: '失败',
  skipped: '已跳过',
  awaiting_confirmation: '待确认',
};

const EMPLOYEE_NAME_MAX = 40;
const EMPLOYEE_ROLE_TITLE_MAX = 40;
const EMPLOYEE_INSTRUCTION_MAX = 4_000;
const EMPLOYEE_TOOLS_MAX = 8;
const EMPLOYEE_DESCRIPTION_MAX = 500;
const EMPLOYEE_PROMPT_MAX = 4_000;
const GENERIC_ACTION_ERROR = '操作失败，请稍后重试。';

const costFormatter = new Intl.NumberFormat('zh-CN', {
  style: 'currency',
  currency: 'CNY',
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

const percentFormatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

const dateTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function runeLength(value: string): number {
  return Array.from(value).length;
}

export function formatCostMicros(micros: number): string {
  return costFormatter.format(micros / 1_000_000);
}

export function formatPercent(value: number): string {
  return `${percentFormatter.format(value)}%`;
}

export function formatDateTime(value?: string): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return dateTimeFormatter.format(date);
}

export function formatDuration(startedAt?: string, finishedAt?: string): string {
  if (!startedAt || !finishedAt) return '—';
  const start = Date.parse(startedAt);
  const end = Date.parse(finishedAt);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return '—';
  const seconds = Math.round((end - start) / 100) / 10;
  if (seconds < 60) return `${seconds.toFixed(1)} 秒`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} 分 ${Math.floor(seconds % 60)} 秒`;
}

export function formatSchedule(schedule: string): string {
  const trimmed = schedule.trim();
  return trimmed ? `定时 ${trimmed}` : '仅手动';
}

export function scheduleError(schedule: string): string | null {
  const trimmed = schedule.trim();
  if (!trimmed) return null;
  if (trimmed.split(/\s+/).length !== 5) return '班次需为 5 段 cron 表达式';
  return null;
}

export function validateEmployeeDraft(input: ApiEmployeeInput): string | null {
  const name = input.name.trim();
  if (!name) return '请填写名称';
  if (runeLength(name) > EMPLOYEE_NAME_MAX) return `名称最多 ${EMPLOYEE_NAME_MAX} 字`;

  if (runeLength(input.roleTitle.trim()) > EMPLOYEE_ROLE_TITLE_MAX) {
    return `岗位最多 ${EMPLOYEE_ROLE_TITLE_MAX} 字`;
  }

  if (!input.model.trim()) return '请选择模型';

  const instruction = input.instruction.trim();
  if (!instruction) return '请填写任务指令';
  if (runeLength(instruction) > EMPLOYEE_INSTRUCTION_MAX) {
    return `任务指令最多 ${EMPLOYEE_INSTRUCTION_MAX} 字`;
  }

  if (runeLength(input.description.trim()) > EMPLOYEE_DESCRIPTION_MAX) {
    return `描述最多 ${EMPLOYEE_DESCRIPTION_MAX} 字`;
  }
  if (runeLength(input.systemPrompt.trim()) > EMPLOYEE_PROMPT_MAX) {
    return `系统提示词最多 ${EMPLOYEE_PROMPT_MAX} 字`;
  }
  if (input.tools.length > EMPLOYEE_TOOLS_MAX) return `最多选择 ${EMPLOYEE_TOOLS_MAX} 个工具`;

  return scheduleError(input.schedule);
}

export function employeeToInput(employee: ApiEmployee): ApiEmployeeInput {
  return {
    name: employee.name,
    roleTitle: employee.roleTitle,
    description: employee.description,
    model: employee.model,
    systemPrompt: employee.systemPrompt,
    instruction: employee.instruction,
    tools: [...employee.tools],
    schedule: employee.schedule,
    timezone: employee.timezone,
    enabled: employee.enabled,
  };
}

export function canManageEmployees(user: Pick<ApiUser, 'roles' | 'permissions'> | null): boolean {
  if (!user) return false;
  if (user.permissions?.includes('employee.manage')) return true;
  if (user.permissions) return false;
  return user.roles.some((role) => role === 'owner' || role === 'admin');
}

export function employeeActionError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return '没有管理数字员工的权限。';
    if (error.status === 400) return error.message.trim() || GENERIC_ACTION_ERROR;
    if (error.status === 404) return '数字员工不存在或已被删除。';
  }
  return GENERIC_ACTION_ERROR;
}

export function stepStatusLabel(status: string): string {
  return STEP_STATUS_LABELS[status] ?? status;
}
