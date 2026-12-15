import type { ApiDesktopTask, ApiEmployee } from '../api/client';

const NEXT_RUN_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_ROWS = 6;

export type RosterRow = {
  id: string;
  name: string;
  roleTitle: string;
  state: 'wait' | 'busy' | 'failed' | 'idle';
  detail: string;
  nextRunClock?: string;
};

const STATE_ORDER: Record<RosterRow['state'], number> = {
  wait: 0,
  busy: 1,
  failed: 2,
  idle: 3,
};

function clockOf(value: Date): string {
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(value);
}

type IdleDetail = { detail: string; nextRunClock?: string };

function idleDetail(employee: ApiEmployee, now: Date): IdleDetail {
  if (!employee.nextRunAt) {
    return { detail: '待命' };
  }
  const next = new Date(employee.nextRunAt);
  const delta = next.getTime() - now.getTime();
  if (Number.isNaN(delta) || delta < 0 || delta > NEXT_RUN_WINDOW_MS) {
    return { detail: '待命' };
  }
  return { detail: '待命 · 下次', nextRunClock: clockOf(next) };
}

function latestTasks(tasks: readonly ApiDesktopTask[]): Map<string, ApiDesktopTask> {
  const latest = new Map<string, ApiDesktopTask>();
  for (const task of tasks) {
    if (!task.employeeId) continue;
    const previous = latest.get(task.employeeId);
    if (!previous || new Date(task.createdAt).getTime() > new Date(previous.createdAt).getTime()) {
      latest.set(task.employeeId, task);
    }
  }
  return latest;
}

/**
 * Turns the raw employee and task lists into the compact roster shown on the
 * desktop. Only enabled employees are listed, each employee is represented by
 * its newest task, and waiting rows lead so the one action a person can take
 * right now is always visible.
 */
export function deriveRoster(
  employees: readonly ApiEmployee[],
  tasks: readonly ApiDesktopTask[],
  now: Date,
): RosterRow[] {
  const latest = latestTasks(tasks);
  const rows: (RosterRow & { index: number })[] = [];

  for (const employee of employees) {
    if (!employee.enabled) continue;
    const task = latest.get(employee.id);
    let state: RosterRow['state'];
    let detail: string;
    let nextRunClock: string | undefined;
    if (task) {
      switch (task.status) {
        case 'running':
        case 'queued':
          state = 'busy';
          detail = `正在执行：${task.title}`;
          break;
        case 'awaiting_confirmation':
          state = 'wait';
          detail = `等你确认：${task.title}`;
          break;
        case 'failed':
          state = 'failed';
          detail = '上次运行失败';
          break;
        default: {
          const idle = idleDetail(employee, now);
          state = 'idle';
          detail = idle.detail;
          nextRunClock = idle.nextRunClock;
        }
      }
    } else {
      const idle = idleDetail(employee, now);
      state = 'idle';
      detail = idle.detail;
      nextRunClock = idle.nextRunClock;
    }
    const row: RosterRow & { index: number } = {
      id: employee.id,
      name: employee.name,
      roleTitle: employee.roleTitle,
      state,
      detail,
      index: rows.length,
    };
    if (nextRunClock) {
      row.nextRunClock = nextRunClock;
    }
    rows.push(row);
  }

  rows.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.index - b.index);

  return rows.slice(0, MAX_ROWS).map(({ index: _index, ...row }) => row);
}
