import {
  ArrowUpRight,
  CalendarClock,
  Download,
  FileText,
  LoaderCircle,
  Play,
  Radar,
  RefreshCw,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  createManualRunIntent,
  trimServerSpace,
  type ManualRunIntent,
  type ManualRunIntentPlan,
} from '../../agents/manualRunIntent';
import {
  api,
  ApiError,
  type ApiCloudAgentPlan,
  type ApiCloudAgentPlanInput,
  type ApiCloudAgentRun,
} from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { loadPreview, PreviewError, saveBlobDownload } from '../../shell/documentPreview';
import XunxingMarkdown from '../../shell/XunxingMarkdown';
import { createRoomArtifactSharer, type RoomArtifactSharer } from '../collaboration/shareArtifact';
import BriefShare from './BriefShare';
import './policy-intelligence.css';

const SKILL = 'daily-brief';
const RUN_LIMIT = 20;
export const BACKGROUND_POLL_MS = 5_000;
const BACKGROUND_POLL_LIMIT = 120;
const DEFAULT_TIMEZONE = 'Asia/Shanghai';
const WEEKDAY_OPTIONS = [
  { value: 1, label: '周一' },
  { value: 2, label: '周二' },
  { value: 3, label: '周三' },
  { value: 4, label: '周四' },
  { value: 5, label: '周五' },
  { value: 6, label: '周六' },
  { value: 7, label: '周日' },
] as const;
const RUN_STATUS: Record<ApiCloudAgentRun['status'], string> = {
  queued: '等待执行',
  running: '执行中',
  succeeded: '已完成',
  failed: '运行失败',
  canceled: '已取消',
  needs_review: '待核查',
};

type Identity = { token: string; orgId: string; userId: string };
type Workspace = Identity & { workspaceId: string };
type Briefings = { plan?: ApiCloudAgentPlan; runs: ApiCloudAgentRun[] };
type WorkspaceLoad = (Workspace & Briefings) | { error: string };
type Frequency = 'daily' | 'weekly';
type Draft = {
  topic: string;
  time: string;
  timezone: string;
  enabled: boolean;
  frequency: Frequency;
  weekdays: number[];
};
type Notice = { text: string; error?: boolean };
type PendingManual = {
  intent: ManualRunIntent;
  plan: 'checking' | 'same' | 'changed' | 'conflict';
  /** A fresh plan read differed from the plan shown at the last confirmation. */
  reconfirm?: boolean;
};

const MANUAL_RESUME_NOTE =
  '检测到上次手动运行的结果尚未确认。使用「恢复上次运行」会沿用同一请求标识，服务端不会创建重复运行。';
const MANUAL_CHECKING_NOTE = '正在核对上次手动运行…';
const MANUAL_UNCERTAIN_NOTE =
  '未在最近 20 条运行记录中找到上次提交的运行，它可能仍在执行、稍后入队，或已超出该范围。上次运行可能继续执行并计费；确认后会按当前已保存的计划创建一次新的运行。';
const MANUAL_UNCERTAIN_DETAIL =
  '「恢复上次运行」会沿用同一请求标识，不会创建重复运行；下方的「确认并新建运行」是单独操作，不会取消上次运行。若核对时计划已变化，会先更新计划并要求再次确认。';
const MANUAL_CHANGED_NOTE =
  '上次手动运行仍在等待结果，但当前已保存计划与提交时不同。系统不会自动重发，也不会改用新的请求标识。';
const MANUAL_CONFIRM_DETAIL =
  '上次运行可能继续执行并计费；确认后会按当前已保存的计划创建一次新的运行。核对时若发现计划已变化，会先更新计划并要求再次确认；旧提交不会被取消。';
const MANUAL_NEW_RUN_ACTION = '确认并新建运行';
const MANUAL_NEW_RUN_SUCCESS =
  '已按当前已保存的计划提交一次新的运行。上次运行不会被取消，仍可能继续执行并计费。';
const MANUAL_PLAN_CHANGED_AGAIN_NOTE =
  '已保存计划与确认时不同，已更新为最新计划。请核对后再次确认；上次运行的请求标识仍保留。';
const MANUAL_PLAN_RESTORED_NOTE =
  '已保存计划与确认时不同，已更新；该计划与上次运行一致，可安全恢复上次运行，不会创建重复运行。';
const MANUAL_PLAN_REFRESHED_NOTE = '已读取服务端最新计划，请核对后再次确认。';
const MANUAL_PLAN_READ_FAILED_NOTE =
  '无法读取当前已保存的计划，未提交新的运行；上次运行的请求标识仍保留。请重试。';
const MANUAL_HISTORY_READ_FAILED_NOTE =
  '无法核对最近运行记录，未提交新的运行；上次运行的请求标识仍保留。请重试。';
const MANUAL_NO_PLAN_NOTE = '当前没有已保存的计划，未提交新的运行。请先保存计划。';
const MANUAL_LOST_KEY_NOTE = '上次运行标识已不在本标签页中，请刷新运行记录后再试。';
const MANUAL_RECEIPT_MISMATCH_NOTE =
  '服务端回执与当前请求不一致，未确认提交；上次运行标识仍保留。请刷新运行记录后核对。';
const PLAN_GUARD_CODES = ['PLAN_CHANGED', 'CLOUD_AGENT_PLAN_CHANGED'];

const CANCEL_ASK_ACTION = '取消这次运行';
const CANCEL_CONFIRM_ACTION = '确认取消';
const CANCEL_BACK_ACTION = '返回';
const CANCEL_PENDING_ACTION = '正在取消…';
const CANCEL_SCOPE_NOTE =
  '取消只影响这一次运行，不会取消订阅计划或后续运行。若这次运行已开始对外投递，结果可能仍需人工核查；已产生的工作或费用不会因此自动退回。';
const CANCELED_NOTE = '这次运行已取消；订阅计划保持不变。';
const CANCELED_REVIEW_NOTE =
  '这次运行已停止，但外部投递可能已经发生，结果需要人工核查；订阅计划保持不变。';
const CANCEL_RECEIPT_MISMATCH_NOTE =
  '服务端回执与当前运行不一致，未确认取消。请刷新运行记录后核对。';
const CANCEL_NOT_CONFIRMED_NOTE = '服务端未确认取消这次运行，已按返回的状态刷新；请核对运行记录。';
const CANCEL_TERMINAL_REFRESHED_NOTE = '这次运行已结束，已刷新最新状态。';
const CANCEL_REFRESH_FAILED_NOTE = '这次运行已结束，但无法刷新最新状态，请手动刷新运行记录。';

const DELIVERY_IN_APP_LABEL = '站内通知';
const DELIVERY_KEEP_IN_APP_LABEL = '保存后只保留站内通知';
const DELIVERY_UNSAVED_NOTE =
  '已选择只保留站内通知，尚未保存；保存前不会发起新的运行。现有已保存计划在保存前仍按原配置执行，可能继续邮件投递。请保存计划或取消勾选后继续。';
const DELIVERY_UNSAVED_RUN_NOTE =
  '投递更改尚未保存。请先保存计划，或取消勾选「保存后只保留站内通知」后再发起运行。';

type PendingAction = 'save' | 'run' | 'refresh' | 'cancel';

function isPlanGuardError(error: unknown) {
  return error instanceof ApiError && PLAN_GUARD_CODES.includes(error.code);
}

function intentPlan(plan: ApiCloudAgentPlan): ManualRunIntentPlan {
  return { enabled: plan.enabled, spec: plan.spec };
}

function findIntentRun(items: ApiCloudAgentRun[], intent: ManualRunIntent, workspace: Workspace) {
  return items.find(
    (item) => item.clientKey === intent.idempotencyKey && matchesScope(item, workspace),
  );
}

function normalizeWeekdays(value?: number[] | null): number[] {
  if (!Array.isArray(value)) return [];
  const valid = value.filter((day) => Number.isInteger(day) && day >= 1 && day <= 7);
  return Array.from(new Set(valid)).sort((a, b) => a - b);
}

function draftFrom(plan?: ApiCloudAgentPlan): Draft {
  const weekdays = normalizeWeekdays(plan?.weekdays);
  return {
    topic: plan?.spec.topic ?? '',
    time: plan?.time ?? '08:00',
    timezone: plan?.timezone ?? DEFAULT_TIMEZONE,
    enabled: plan?.enabled ?? true,
    frequency: weekdays.length > 0 ? 'weekly' : 'daily',
    weekdays,
  };
}

function validateDraft({ topic, time, timezone, frequency, weekdays }: Draft): string | null {
  if (!topic || Array.from(topic).length > 120 || /\p{Cc}/u.test(topic)) {
    return '请输入 1 至 120 个字符的单行主题。';
  }
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    return '请输入 24 小时制的时间，例如 08:30。';
  }
  const invalidTimezone = '请输入有效的时区，例如 Asia/Shanghai。';
  if (!/^[a-z][a-z\d_+./-]{0,79}$/i.test(timezone) || timezone === 'Local') return invalidTimezone;
  try {
    new Intl.DateTimeFormat('zh-CN', { timeZone: timezone });
  } catch {
    return invalidTimezone;
  }
  if (frequency === 'weekly' && weekdays.length === 0) {
    return '每周计划至少需要选择一天。';
  }
  return null;
}

/** Masks the saved mailbox so the indicator never renders the raw address. */
function maskedRecipient(value: string) {
  const at = value.lastIndexOf('@');
  if (at <= 0 || at === value.length - 1) return '地址已隐藏';
  const local = Array.from(value.slice(0, at));
  return `${local[0] ?? '?'}***@${value.slice(at + 1)}`;
}

function accessError(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 401) return '登录已过期，请重新登录。';
  if (error.status === 403 || error.code === 'WORKSPACE_NOT_FOUND') {
    return '无法访问当前个人工作区。请核对账号和组织权限。';
  }
  return null;
}

function errorMessage(error: unknown, fallback: string): string {
  const denied = accessError(error);
  if (denied) return denied;
  if (error instanceof ApiError) {
    if (error.status === 0) return '无法连接控制面，请检查网络后重试。';
    if (error.status === 429) return '请求过于频繁，请稍后再试。';
    if (error.code === 'CLOUD_AGENT_UNAVAILABLE') return '简报服务尚未启用，请联系组织管理员。';
    if (error.code === 'CLOUD_AGENT_QUEUE_FULL') return '运行队列已满，请稍后重试。';
    if (error.code === 'CLOUD_AGENT_RUN_ACTIVE') {
      return '已有一次运行正在进行，请等待当前运行结束。';
    }
    if (error.code === 'CLOUD_AGENT_PLAN_REQUIRED') return '请重新加载并保存计划后再运行。';
  }
  return fallback;
}

function matchesScope(
  item: ApiCloudAgentPlan | ApiCloudAgentRun,
  { orgId, workspaceId, userId }: Workspace,
) {
  return (
    item.skill === SKILL &&
    item.orgId === orgId &&
    item.workspaceId === workspaceId &&
    item.ownerId === userId
  );
}

/** A success receipt must describe the exact manual request this tab accepted. */
function isAcceptedManualReceipt(
  run: ApiCloudAgentRun,
  workspace: Workspace,
  idempotencyKey: string,
) {
  return (
    matchesScope(run, workspace) && run.trigger === 'manual' && run.clientKey === idempotencyKey
  );
}

async function loadRuns(workspace: Workspace, signal: AbortSignal) {
  const { token, orgId, workspaceId } = workspace;
  const { items } = await api.listCloudAgentRuns(
    token,
    orgId,
    workspaceId,
    signal,
    RUN_LIMIT,
    SKILL,
  );
  return items.filter((item) => matchesScope(item, workspace));
}

async function loadPlan(workspace: Workspace, signal: AbortSignal) {
  const { token, orgId, workspaceId } = workspace;
  const { items } = await api.listCloudAgentPlans(token, orgId, workspaceId, signal);
  return items.find((plan) => matchesScope(plan, workspace));
}

/** Mirrors the server-normalized fields used by the manual run guard. */
function normalizedSpecPart(value?: string) {
  return typeof value === 'string' ? trimServerSpace(value) : '';
}

function planContent(plan: Pick<ApiCloudAgentPlan, 'enabled' | 'spec'>) {
  return JSON.stringify([
    plan.enabled === true,
    normalizedSpecPart(plan.spec.topic),
    normalizedSpecPart(plan.spec.sourcePath),
    normalizedSpecPart(plan.spec.recipient),
  ]);
}

function samePlanContent(a: ApiCloudAgentPlan, b: ApiCloudAgentPlan) {
  return planContent(a) === planContent(b);
}

function sameDraft(a: Draft, b: Draft) {
  return (
    a.topic === b.topic &&
    a.time === b.time &&
    a.timezone === b.timezone &&
    a.enabled === b.enabled &&
    a.frequency === b.frequency &&
    a.weekdays.length === b.weekdays.length &&
    a.weekdays.every((day, index) => day === b.weekdays[index])
  );
}

function resultPath(run: ApiCloudAgentRun) {
  const { result } = run;
  if (run.status !== 'succeeded' || !result || typeof result !== 'object' || !('path' in result)) {
    return null;
  }
  const { path } = result;
  if (
    typeof path !== 'string' ||
    !/\.(md|markdown)$/i.test(path) ||
    /[\\\p{Cc}]/u.test(path) ||
    path.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    return null;
  }
  return path;
}

function dateLabel(value: string, timezone: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '时间未知';
  const options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' };
  try {
    return new Intl.DateTimeFormat('zh-CN', { ...options, timeZone: timezone }).format(date);
  } catch {
    return new Intl.DateTimeFormat('zh-CN', { ...options, timeZone: 'UTC' }).format(date) + ' UTC';
  }
}

const TRIGGER_LABEL: Record<ApiCloudAgentRun['trigger'], string> = {
  schedule: '定时触发',
  manual: '手动触发',
};

function isRunActive(run: ApiCloudAgentRun) {
  return run.status === 'queued' || run.status === 'running';
}

function newestRun(items: ApiCloudAgentRun[]) {
  let newest: ApiCloudAgentRun | undefined;
  let newestTime = Number.NEGATIVE_INFINITY;
  for (const item of items) {
    const time = Date.parse(item.finishedAt ?? item.updatedAt ?? item.createdAt);
    if (Number.isFinite(time) && time > newestTime) {
      newest = item;
      newestTime = time;
    }
  }
  return newest ?? items[0];
}

function receiptTime(run: ApiCloudAgentRun) {
  if (run.status === 'running') {
    return run.startedAt
      ? { label: '开始于', value: run.startedAt }
      : { label: '更新于', value: run.updatedAt };
  }
  if (run.status === 'queued') {
    return run.scheduledAt
      ? { label: '排定于', value: run.scheduledAt }
      : { label: '提交于', value: run.createdAt };
  }
  if (run.finishedAt) {
    return {
      label: run.status === 'succeeded' ? '完成于' : '结束于',
      value: run.finishedAt,
    };
  }
  return { label: '更新于', value: run.updatedAt };
}

function visibleFocusTarget(node: HTMLElement | null): node is HTMLElement {
  if (!node?.isConnected || node.closest('[hidden], [aria-hidden="true"]')) return false;
  const style = window.getComputedStyle(node);
  return style.display !== 'none' && style.visibility !== 'hidden';
}

function owningScrollContainer(node: HTMLElement) {
  let container: HTMLElement | null = node.parentElement;
  while (container) {
    const { overflowY } = window.getComputedStyle(container);
    if (
      (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
      container.scrollHeight > container.clientHeight
    ) {
      return container;
    }
    container = container.parentElement;
  }
  return null;
}

function prefersReducedMotion() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * Reveals `node` only when its rendered box is clipped by the scroll container
 * that owns it. Using the box rather than the scroll position keeps this a
 * no-op when the reader is already visible, as it is in the wide split layout.
 */
function scrollIntoViewIfClipped(node: HTMLElement) {
  const container = owningScrollContainer(node);
  const bounds = container?.getBoundingClientRect();
  const viewportBottom = window.innerHeight || document.documentElement.clientHeight;
  const top = Math.max(bounds?.top ?? 0, 0);
  const bottom = Math.min(bounds?.bottom ?? viewportBottom, viewportBottom);
  const rect = node.getBoundingClientRect();
  if (rect.top >= top && rect.bottom <= bottom) return false;
  node.scrollIntoView?.({
    block: 'start',
    inline: 'nearest',
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  });
  return true;
}

function restoreReaderFocus(
  origin: { key: string; runId: string } | null,
  fallback: HTMLElement | null,
) {
  let sameRun: HTMLButtonElement | null = null;
  if (origin) {
    const buttons = document.querySelectorAll<HTMLButtonElement>('[data-policy-reader-origin]');
    for (const node of buttons) {
      if (!visibleFocusTarget(node)) continue;
      if (node.dataset.policyReaderOrigin === origin.key) {
        node.focus();
        return;
      }
      if (!sameRun && node.dataset.policyRunId === origin.runId) sameRun = node;
    }
  }
  (sameRun ?? (visibleFocusTarget(fallback) ? fallback : null))?.focus();
}

type CancelFocusRequest = { runId: string; kind: 'back' | 'closed' };

function cancelControlContainsFocus(runId: string) {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  const group = active.closest<HTMLElement>('[data-policy-cancel-confirm]');
  return group?.dataset.policyCancelConfirm === runId;
}

/**
 * A confirmation can disable its own button while the request is in flight, so
 * remember whether it was activated from the control and only restore focus if
 * the user has not moved on to a different control meanwhile.
 */
function shouldRestoreCancelFocus(runId: string, activatedFromControl: boolean) {
  if (!activatedFromControl) return false;
  const active = document.activeElement;
  return (
    active === null ||
    active === document.body ||
    active === document.documentElement ||
    cancelControlContainsFocus(runId)
  );
}

/**
 * Returns focus to the stable part of the run after a confirmation closes.
 * Returning to the destructive confirmation is never an option: the back
 * action prefers the original ask button, while a terminal closure prefers the
 * run's header and then the persistent history heading.
 */
function restoreCancelFocus(request: CancelFocusRequest, fallback: HTMLElement | null) {
  if (request.kind === 'back') {
    const asks = document.querySelectorAll<HTMLButtonElement>('[data-policy-cancel-ask]');
    for (const node of asks) {
      if (node.dataset.policyCancelAsk === request.runId && visibleFocusTarget(node)) {
        node.focus({ preventScroll: true });
        return;
      }
    }
  }
  const headers = document.querySelectorAll<HTMLElement>('[data-policy-cancel-header]');
  for (const node of headers) {
    if (node.dataset.policyCancelHeader === request.runId && visibleFocusTarget(node)) {
      node.focus({ preventScroll: true });
      return;
    }
  }
  if (visibleFocusTarget(fallback)) fallback.focus({ preventScroll: true });
}

export default function PolicyIntelligence() {
  const status = useSessionStore((state) => state.status);
  const token = useSessionStore((state) => state.token);
  const orgId = useSessionStore((state) => state.user?.orgId);
  const userId = useSessionStore((state) => state.user?.id);
  return (
    <div className="policy-intelligence">
      <header className="policy-banner">
        <div className="policy-banner-mark" aria-hidden="true">
          <Radar size={27} strokeWidth={1.5} />
        </div>
        <div>
          <h1>政策、情报员工</h1>
          <p>订阅政策主题，查阅每日简报与原文出处。</p>
        </div>
      </header>
      {status === 'signedIn' && token && orgId && userId ? (
        <PolicyWorkspace
          key={JSON.stringify([orgId, userId, token])}
          {...{ token, orgId, userId }}
        />
      ) : (
        <div className="policy-state" role="status">
          {status === 'checking' ? '正在核对登录状态…' : '登录后可使用政策情报工作台。'}
        </div>
      )}
    </div>
  );
}

function PolicyWorkspace({ token, orgId, userId }: Identity) {
  const [shareArtifact] = useState(() => createRoomArtifactSharer(token, orgId));
  const [load, setLoad] = useState<WorkspaceLoad | null>(null);
  const [attempt, setAttempt] = useState(0);
  const loseAccess = useCallback((error: string) => setLoad({ error }), []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      try {
        const item = await api.ensureWorkspace(token, orgId, signal);
        if (signal.aborted) return;
        if (item.kind !== 'personal' || item.orgId !== orgId) {
          setLoad({ error: '无法访问当前个人工作区。请核对账号和组织权限。' });
          return;
        }
        const workspace = { token, orgId, userId, workspaceId: item.id };
        const [plans, runs] = await Promise.all([
          api.listCloudAgentPlans(token, orgId, item.id, signal),
          loadRuns(workspace, signal),
        ]);
        if (!signal.aborted) {
          setLoad({
            ...workspace,
            plan: plans.items.find((plan) => matchesScope(plan, workspace)),
            runs,
          });
        }
      } catch (error) {
        if (!signal.aborted) {
          setLoad({ error: errorMessage(error, '无法读取简报计划和运行记录，请重试。') });
        }
      }
    })();
    return () => controller.abort();
  }, [token, orgId, userId, attempt]);

  if (!load) {
    return (
      <div className="policy-state" role="status">
        <LoaderCircle size={20} className="policy-spinner" aria-hidden="true" />
        正在读取简报计划和运行记录…
      </div>
    );
  }
  if ('error' in load) {
    return (
      <div className="policy-state">
        <p role="alert">{load.error}</p>
        <button
          className="policy-button"
          type="button"
          onClick={() => {
            setLoad(null);
            setAttempt((value) => value + 1);
          }}
        >
          重新加载
        </button>
      </div>
    );
  }
  return <BriefingDesk initial={load} loseAccess={loseAccess} shareArtifact={shareArtifact} />;
}

function BriefingDesk({
  initial,
  loseAccess,
  shareArtifact,
}: {
  initial: Workspace & Briefings;
  loseAccess: (message: string) => void;
  shareArtifact: RoomArtifactSharer;
}) {
  const { token, orgId, workspaceId } = initial;
  const [intents] = useState(() =>
    createManualRunIntent({
      orgId: initial.orgId,
      userId: initial.userId,
      workspaceId: initial.workspaceId,
      skill: SKILL,
    }),
  );
  const [plan, setPlan] = useState(initial.plan);
  const [draft, setDraft] = useState(() => draftFrom(initial.plan));
  const [removeRecipient, setRemoveRecipient] = useState(false);
  const [runs, setRuns] = useState(initial.runs);
  const [pendingManual, setPendingManual] = useState<PendingManual | null>(() => {
    const intent = intents.read();
    return intent ? { intent, plan: 'checking' } : null;
  });
  const [reader, setReader] = useState<{ runId: string; token: number } | null>(null);
  const [planNotice, setPlanNotice] = useState<Notice>();
  const [historyNotice, setHistoryNotice] = useState<Notice>();
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [cancelTarget, setCancelTarget] = useState<string | null>(null);
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
  const [pollPaused, setPollPaused] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const dataVersion = useRef(0);
  const pollInFlight = useRef(false);
  const pollSequence = useRef(0);
  const readerToken = useRef(0);
  const readerOrigin = useRef<{ key: string; runId: string } | null>(null);
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const cancelTargetRef = useRef<string | null>(null);
  const cancelFocusRequest = useRef<CancelFocusRequest | null>(null);
  const readerId = useId();
  const planTitleId = useId();
  const frequencyName = useId();
  const historyTitleId = useId();
  const zone = plan?.timezone || DEFAULT_TIMEZONE;
  // The indicator describes the confirmed saved plan, never the unsaved checkbox.
  const savedRecipient =
    plan && typeof plan.spec.recipient === 'string' ? trimServerSpace(plan.spec.recipient) : '';
  const hasSavedRecipient = savedRecipient.length > 0;
  const removeRecipientPending = hasSavedRecipient && removeRecipient;
  const selectedId = reader?.runId ?? null;
  const selected = reader ? runs.find((run) => run.id === reader.runId) : undefined;
  const selectedPath = selected && resultPath(selected);
  const hasActiveRun = runs.some(isRunActive);
  const latestRun = newestRun(runs);
  const latestSucceeded = newestRun(
    runs.filter((run) => run.status === 'succeeded' && resultPath(run)),
  );
  const otherActiveRuns = runs.filter((run) => isRunActive(run) && run.id !== latestRun?.id);
  const historyRuns = runs.filter((run) => run.id !== latestRun?.id && !isRunActive(run));
  const pendingChanged = pendingManual?.plan === 'changed' || pendingManual?.plan === 'conflict';
  const pendingHistoryAbsent =
    pendingManual !== null && !findIntentRun(runs, pendingManual.intent, initial);

  function captureCancelFocus(next: ApiCloudAgentRun[]) {
    const target = cancelTargetRef.current;
    if (!target) return;
    if (next.some((item) => item.id === target && isRunActive(item))) return;
    if (cancelControlContainsFocus(target)) {
      cancelFocusRequest.current = { runId: target, kind: 'closed' };
    }
  }

  // Poll responses resolve outside this render's closure, so keep the target
  // in a ref that is updated together with every state transition.
  useEffect(() => () => operation.current?.abort(), []);

  useEffect(() => {
    const update = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  useEffect(() => {
    if (!visible || !hasActiveRun || pollPaused) return;
    let stopped = false;
    let ticks = 0;
    let controller: AbortController | null = null;
    const timer = window.setInterval(() => {
      if (stopped || pollInFlight.current || operation.current) return;
      if (document.visibilityState === 'hidden') return;
      if (ticks >= BACKGROUND_POLL_LIMIT) {
        stopped = true;
        window.clearInterval(timer);
        setPollPaused(true);
        setHistoryNotice({ text: '自动更新已暂停，请手动刷新运行记录。' });
        return;
      }
      ticks += 1;
      const sequence = ++pollSequence.current;
      const version = dataVersion.current;
      const next = new AbortController();
      controller = next;
      pollInFlight.current = true;
      void (async () => {
        try {
          const items = await loadRuns(initial, next.signal);
          if (next.signal.aborted || version !== dataVersion.current) return;
          captureCancelFocus(items);
          setRuns(items);
        } catch (error) {
          if (next.signal.aborted) return;
          const denied = accessError(error);
          if (denied) {
            loseAccess(denied);
            return;
          }
          stopped = true;
          window.clearInterval(timer);
          setPollPaused(true);
          if (!operation.current) {
            setHistoryNotice({
              text: errorMessage(error, '无法自动更新运行状态，请手动刷新。'),
              error: true,
            });
          }
        } finally {
          if (pollSequence.current === sequence) {
            pollInFlight.current = false;
            if (controller === next) controller = null;
          }
        }
      })();
    }, BACKGROUND_POLL_MS);
    return () => {
      stopped = true;
      controller?.abort();
      window.clearInterval(timer);
    };
  }, [hasActiveRun, visible, pollPaused, initial, loseAccess]);

  // Move focus only for an explicit confirmation transition. Ordinary updates
  // leave the user's current focus alone.
  useEffect(() => {
    const request = cancelFocusRequest.current;
    if (!request) return;
    cancelFocusRequest.current = null;
    restoreCancelFocus(request, historyHeading.current);
  });

  // A cancellation confirmation is only valid while the same scoped run is
  // still queued or running. A poll that brings back a terminal state (or drops
  // the run from the latest page) must remove the stale overlay and its action.
  useEffect(() => {
    if (!cancelTarget) return;
    const target = runs.find((item) => item.id === cancelTarget);
    if (target && isRunActive(target)) return;
    if (cancelControlContainsFocus(cancelTarget)) {
      cancelFocusRequest.current = { runId: cancelTarget, kind: 'closed' };
    }
    setCancelTarget(null);
  }, [runs, cancelTarget]);

  // Resolve a durable manual intent against server history before offering any
  // action. Finding the same clientKey (including canceled/failed/queued) means
  // the request reached the server, so the status is adopted without a POST.
  useEffect(() => {
    const pending = pendingManual;
    if (!pending) return;
    const match = findIntentRun(runs, pending.intent, initial);
    if (!match) return;
    if (!intents.clear(pending.intent.idempotencyKey)) return;
    setPendingManual((current) =>
      current?.intent.idempotencyKey === pending.intent.idempotencyKey ? null : current,
    );
    setHistoryNotice({ text: `已恢复上次手动运行的状态：${RUN_STATUS[match.status]}。` });
  }, [runs, pendingManual, initial, intents]);

  // Re-check the saved plan against the pending intent's fingerprint without
  // sending anything. A mismatch becomes an explicit new-run decision.
  useEffect(() => {
    const pending = pendingManual;
    if (!pending) return;
    // A fresh read already showed a plan different from the one the user
    // confirmed. Keep that explicit decision until the user confirms again.
    if (pending.reconfirm) return;
    if (!plan) {
      setPendingManual((current) =>
        current &&
        current.intent.idempotencyKey === pending.intent.idempotencyKey &&
        current.plan !== 'changed' &&
        current.plan !== 'conflict'
          ? { ...current, plan: 'changed' }
          : current,
      );
      return;
    }
    let cancelled = false;
    void intents.compare(pending.intent, intentPlan(plan)).then((same) => {
      if (cancelled) return;
      setPendingManual((current) => {
        if (!current || current.intent.idempotencyKey !== pending.intent.idempotencyKey) {
          return current;
        }
        // A PLAN_CHANGED response from the server is authoritative: keep the
        // explicit confirmation requirement even if the local plan matches.
        if (current.plan === 'conflict') return current;
        const nextPlan = same ? 'same' : 'changed';
        return current.plan === nextPlan ? current : { ...current, plan: nextPlan };
      });
    });
    return () => {
      cancelled = true;
    };
  }, [pendingManual, plan, intents]);

  function updateDraft(change: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...change }));
    setPlanNotice(undefined);
  }

  function updateRemoveRecipient(checked: boolean) {
    setRemoveRecipient(checked);
    setPlanNotice(undefined);
  }

  async function perform(
    action: PendingAction,
    request: (signal: AbortSignal) => Promise<void>,
    fallback: string,
  ) {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setPending(action);
    const setNotice = action === 'save' ? setPlanNotice : setHistoryNotice;
    setNotice(undefined);
    try {
      await request(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      const denied = accessError(error);
      if (denied) {
        loseAccess(denied);
        return;
      }
      setNotice({ text: errorMessage(error, fallback), error: true });
    } finally {
      if (!controller.signal.aborted) {
        operation.current = null;
        setPending(null);
      }
    }
  }

  function savePlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalized = {
      ...draft,
      topic: trimServerSpace(draft.topic),
      timezone: trimServerSpace(draft.timezone),
    };
    const invalid = validateDraft(normalized);
    if (invalid) {
      setPlanNotice({ text: invalid, error: true });
      return;
    }
    const input: ApiCloudAgentPlanInput = {
      enabled: normalized.enabled,
      time: normalized.time,
      timezone: normalized.timezone,
      // An explicit empty array resets the saved plan to daily; a weekly plan
      // always submits unique ISO weekdays in Monday-to-Sunday order.
      weekdays: normalized.frequency === 'weekly' ? normalizeWeekdays(normalized.weekdays) : [],
      // Keep the existing spec (including any untouched email target) and only
      // clear the recipient when the user explicitly selected in-app delivery.
      spec: {
        ...plan?.spec,
        topic: normalized.topic,
        ...(removeRecipientPending ? { recipient: '' } : {}),
      },
    };
    void perform(
      'save',
      async (signal) => {
        const { plan: saved } = await api.upsertCloudAgentPlan(
          token,
          orgId,
          workspaceId,
          SKILL,
          input,
          signal,
        );
        if (signal.aborted) return;
        if (!matchesScope(saved, initial)) throw new Error('计划与个人工作区不匹配');
        setPlan(saved);
        setDraft(draftFrom(saved));
        // The checkbox expresses a change against the just-confirmed saved plan.
        setRemoveRecipient(false);
        setPlanNotice({ text: '计划已保存。' });
      },
      '无法保存计划，请重试。',
    );
  }

  function showChangedPending(intent: ManualRunIntent, planState: 'changed' | 'conflict') {
    setPendingManual({ intent, plan: planState });
    setHistoryNotice(undefined);
  }

  function applyServerPlan(
    next: ApiCloudAgentPlan | undefined,
    baseline: { plan?: ApiCloudAgentPlan; draft: Draft },
  ) {
    const dirty = !sameDraft(baseline.draft, draftFrom(baseline.plan));
    setPlan(next);
    // A confirmed read without a mailbox cannot offer a removal choice; clear
    // any stale selection so the indicator and guard stay truthful.
    const nextRecipient =
      next && typeof next.spec.recipient === 'string' ? trimServerSpace(next.spec.recipient) : '';
    if (!nextRecipient) setRemoveRecipient(false);
    // Keep unsaved edits when the saved plan changes underneath them.
    if (!dirty) setDraft(draftFrom(next));
  }

  function requirePlanConfirmation(intent: ManualRunIntent, planState: 'changed' | 'conflict') {
    setPendingManual((current) =>
      current && current.intent.idempotencyKey === intent.idempotencyKey
        ? { ...current, plan: planState, reconfirm: true }
        : current,
    );
  }

  async function readPlanForNewRun(
    baseline: { plan?: ApiCloudAgentPlan; draft: Draft },
    intent: ManualRunIntent,
    signal: AbortSignal,
  ): Promise<ApiCloudAgentPlan | null> {
    let fresh: ApiCloudAgentPlan | undefined;
    try {
      fresh = await loadPlan(initial, signal);
    } catch (error) {
      if (signal.aborted) return null;
      const denied = accessError(error);
      if (denied) {
        loseAccess(denied);
        return null;
      }
      setHistoryNotice({ text: MANUAL_PLAN_READ_FAILED_NOTE, error: true });
      return null;
    }
    if (signal.aborted) return null;
    if (!fresh) {
      applyServerPlan(undefined, baseline);
      requirePlanConfirmation(intent, 'changed');
      setHistoryNotice({ text: MANUAL_NO_PLAN_NOTE, error: true });
      return null;
    }
    if (!baseline.plan || !samePlanContent(fresh, baseline.plan)) {
      applyServerPlan(fresh, baseline);
      // The plan shown at confirmation changed. If the live plan now matches
      // this pending request again, prefer the safe same-key recovery instead
      // of minting a new key. Either way, nothing is sent without another click.
      const matchesIntent = await intents.compare(intent, intentPlan(fresh));
      if (signal.aborted) return null;
      if (matchesIntent) {
        setPendingManual((current) =>
          current && current.intent.idempotencyKey === intent.idempotencyKey
            ? { ...current, plan: 'same', reconfirm: false }
            : current,
        );
        setHistoryNotice({ text: MANUAL_PLAN_RESTORED_NOTE });
      } else {
        // The pending notice itself renders the reconfirm explanation, so keep
        // a single accessible message instead of duplicating it in history.
        requirePlanConfirmation(intent, 'changed');
      }
      return null;
    }
    return fresh;
  }

  async function refreshPlanAfterConflict(
    intent: ManualRunIntent,
    baseline: { plan?: ApiCloudAgentPlan; draft: Draft },
    signal: AbortSignal,
  ) {
    let fresh: ApiCloudAgentPlan | undefined;
    try {
      fresh = await loadPlan(initial, signal);
    } catch (error) {
      if (signal.aborted) return;
      const denied = accessError(error);
      if (denied) {
        loseAccess(denied);
        return;
      }
      // Keep the conflict and its key; the user can retry the confirmation.
      setHistoryNotice({ text: MANUAL_PLAN_READ_FAILED_NOTE, error: true });
      return;
    }
    if (signal.aborted) return;
    applyServerPlan(fresh, baseline);
    requirePlanConfirmation(intent, 'conflict');
    setHistoryNotice({ text: MANUAL_PLAN_REFRESHED_NOTE });
  }

  function enqueueRun(success: string, mode: 'new' | 'resume' | 'replace') {
    // An unsaved in-app-only choice must not start a run that would still use
    // the persisted email target. Saving (or unchecking) releases this guard.
    if (removeRecipientPending) {
      setHistoryNotice({ text: DELIVERY_UNSAVED_RUN_NOTE, error: true });
      return;
    }
    const known = mode === 'new' ? undefined : pendingManual?.intent;
    if (mode !== 'new' && !known) return;
    const shownPlan = plan;
    if (mode !== 'replace' && !shownPlan) return;
    const confirmed = { plan: shownPlan, draft };
    void perform(
      'run',
      async (signal) => {
        let planForRun = shownPlan;

        if (mode === 'replace' && known) {
          // Reconcile the scoped history first: an accepted request can be
          // missing from the latest page or land just after the first load.
          let fresh: ApiCloudAgentRun[];
          try {
            fresh = await loadRuns(initial, signal);
          } catch (error) {
            if (signal.aborted) return;
            const denied = accessError(error);
            if (denied) {
              loseAccess(denied);
              return;
            }
            setHistoryNotice({ text: MANUAL_HISTORY_READ_FAILED_NOTE, error: true });
            return;
          }
          if (signal.aborted) return;
          dataVersion.current += 1;
          setRuns(fresh);
          const found = findIntentRun(fresh, known, initial);
          if (found) {
            if (intents.clear(known.idempotencyKey)) setPendingManual(null);
            setHistoryNotice({
              text: `已找到上次手动运行的状态：${RUN_STATUS[found.status]}。未重复提交。`,
            });
            return;
          }

          // Compare the live saved plan with the exact plan shown at the
          // confirmation. Never replace the old key on a failed/mismatched read.
          const freshPlan = await readPlanForNewRun(confirmed, known, signal);
          if (!freshPlan) return;
          planForRun = freshPlan;
        }
        if (!planForRun) return;

        const planIntent = intentPlan(planForRun);
        // `replace` swaps the key under the same lock as `begin`, so a
        // failure leaves the verified old key (or a concurrently written new
        // one) untouched instead of clearing it first. Explicit resume names
        // the exact key and can never mint a substitute when it is missing.
        const begun =
          mode === 'replace' && known
            ? await intents.replace(known.idempotencyKey, planIntent)
            : await intents.begin(
                planIntent,
                mode === 'resume' && known ? { expectedKey: known.idempotencyKey } : undefined,
              );
        if (!begun.ok) {
          if (begun.reason === 'planChanged') {
            const latest = intents.read();
            if (latest) showChangedPending(latest, 'changed');
            else {
              setPendingManual(null);
              setHistoryNotice({ text: MANUAL_CHANGED_NOTE, error: true });
            }
          } else if (
            (mode === 'replace' || mode === 'resume') &&
            begun.reason === 'missing' &&
            known
          ) {
            // The key this tab verified is gone, or another surface swapped
            // in a different key. Never overwrite or mint from this path:
            // reveal whichever key is currently stored so the user can
            // resume it explicitly.
            const latest = intents.read();
            if (latest) {
              const same = await intents.compare(latest, planIntent);
              if (signal.aborted) return;
              setPendingManual({ intent: latest, plan: same ? 'same' : 'changed' });
            } else {
              setPendingManual(null);
              setHistoryNotice({ text: MANUAL_LOST_KEY_NOTE, error: true });
            }
          } else {
            // The failed begin/replace did not release a verified old key;
            // keep its pending confirmation for another explicit attempt.
            setHistoryNotice({ text: begun.message, error: true });
          }
          return;
        }
        if (signal.aborted) return;
        if (mode === 'new' && begun.recovered) {
          // Another surface in this tab accepted a manual request for this
          // scope after this view rendered. Do not POST a key this click did
          // not create: surface the pending request or the exact scoped run
          // already in this view's history, and let the user resume it.
          const match = findIntentRun(runs, begun.intent, initial);
          if (match) {
            if (intents.clear(begun.intent.idempotencyKey)) {
              setPendingManual((current) =>
                current?.intent.idempotencyKey === begun.intent.idempotencyKey ? null : current,
              );
            } else {
              // The record could not be removed; keep it visible so the
              // resolution effect can retry the guarded cleanup.
              setPendingManual({ intent: begun.intent, plan: 'same' });
            }
            setHistoryNotice({ text: `已恢复上次手动运行的状态：${RUN_STATUS[match.status]}。` });
            return;
          }
          setPendingManual({ intent: begun.intent, plan: 'same' });
          return;
        }
        setPendingManual({ intent: begun.intent, plan: 'same' });
        let run: ApiCloudAgentRun;
        try {
          run = await api.enqueueCloudAgentRun(
            token,
            orgId,
            workspaceId,
            SKILL,
            begun.intent.idempotencyKey,
            signal,
            begun.expectedPlan,
          );
        } catch (error) {
          if (isPlanGuardError(error)) {
            // The server rejected the guard against a newer saved plan. Retain
            // the key and refresh the plan before asking for another decision.
            setPendingManual({ intent: begun.intent, plan: 'conflict', reconfirm: true });
            await refreshPlanAfterConflict(begun.intent, confirmed, signal);
            return;
          }
          throw error;
        }
        if (signal.aborted) return;
        if (!isAcceptedManualReceipt(run, initial, begun.intent.idempotencyKey)) {
          // Keep the pending key. A malformed receipt must not be mistaken for
          // a confirmed success or release this tab's idempotency record.
          setHistoryNotice({ text: MANUAL_RECEIPT_MISMATCH_NOTE, error: true });
          return;
        }
        // Only this accepted UUID is cleared; a newer intent is left alone.
        intents.clear(begun.intent.idempotencyKey);
        setPendingManual((current) =>
          current?.intent.idempotencyKey === begun.intent.idempotencyKey ? null : current,
        );
        dataVersion.current += 1;
        setRuns((current) =>
          [run, ...current.filter(({ id }) => id !== run.id)].slice(0, RUN_LIMIT),
        );
        setPollPaused(false);
        setHistoryNotice({ text: success });
      },
      '无法提交运行，请重试。',
    );
  }

  function runNow() {
    enqueueRun('已提交运行。刷新记录可查看进度。', 'new');
  }

  function resumePending() {
    enqueueRun('已恢复上次手动运行。', 'resume');
  }

  function confirmNewRun() {
    enqueueRun(MANUAL_NEW_RUN_SUCCESS, 'replace');
  }

  function retryRun() {
    enqueueRun('已按当前已保存的计划提交一次新的运行。', 'new');
  }

  function refreshRuns() {
    void perform(
      'refresh',
      async (signal) => {
        const next = await loadRuns(initial, signal);
        if (!signal.aborted) {
          captureCancelFocus(next);
          dataVersion.current += 1;
          setRuns(next);
          setPollPaused(false);
        }
      },
      '无法刷新运行记录，请重试。',
    );
  }

  function askCancel(runId: string) {
    if (pending !== null) return;
    setCancelTarget(runId);
  }

  function backFromCancel() {
    if (!cancelTarget) return;
    cancelFocusRequest.current = { runId: cancelTarget, kind: 'back' };
    setCancelTarget(null);
  }

  function cancelRun() {
    const targetId = cancelTarget;
    if (!targetId) return;
    const activatedFromControl = cancelControlContainsFocus(targetId);
    void perform(
      'cancel',
      async (signal) => {
        let updated: ApiCloudAgentRun;
        try {
          updated = await api.cancelCloudAgentRun(token, orgId, workspaceId, targetId, signal);
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof ApiError && error.code === 'CLOUD_AGENT_RUN_TERMINAL') {
            // The run finished before the cancel reached it. Remove the stale
            // confirmation and replace it with a real, scoped read. Never retry
            // the cancel or create a new run from this path.
            const restoreFocus = shouldRestoreCancelFocus(targetId, activatedFromControl);
            setCancelTarget(null);
            let fresh: ApiCloudAgentRun[];
            try {
              fresh = await loadRuns(initial, signal);
            } catch (refreshError) {
              if (signal.aborted) return;
              const denied = accessError(refreshError);
              if (denied) {
                loseAccess(denied);
                return;
              }
              if (restoreFocus) {
                cancelFocusRequest.current = { runId: targetId, kind: 'closed' };
              }
              setHistoryNotice({ text: CANCEL_REFRESH_FAILED_NOTE, error: true });
              return;
            }
            if (signal.aborted) return;
            dataVersion.current += 1;
            setRuns(fresh);
            setPollPaused(false);
            setHistoryNotice({ text: CANCEL_TERMINAL_REFRESHED_NOTE });
            if (restoreFocus) {
              cancelFocusRequest.current = { runId: targetId, kind: 'closed' };
            }
            return;
          }
          throw error;
        }
        if (signal.aborted) return;
        const restoreFocus = shouldRestoreCancelFocus(targetId, activatedFromControl);
        setCancelTarget(null);
        if (restoreFocus) {
          cancelFocusRequest.current = { runId: targetId, kind: 'closed' };
        }
        if (updated.id !== targetId || !matchesScope(updated, initial)) {
          setHistoryNotice({ text: CANCEL_RECEIPT_MISMATCH_NOTE, error: true });
          return;
        }
        dataVersion.current += 1;
        setRuns((current) => current.map((item) => (item.id === updated.id ? updated : item)));
        const deliveryUncertain =
          updated.status === 'needs_review' ||
          updated.deliveryStatus === 'unknown' ||
          updated.deliveryStatus === 'sending';
        if (updated.status === 'canceled' && !deliveryUncertain) {
          setHistoryNotice({ text: CANCELED_NOTE });
          return;
        }
        if (updated.status === 'needs_review' || deliveryUncertain) {
          setHistoryNotice({ text: CANCELED_REVIEW_NOTE });
          return;
        }
        // A non-terminal success status is not a cancellation receipt. The
        // refreshed row is still shown truthfully, but no cancel wording or
        // automatic replacement run is offered.
        setHistoryNotice({ text: CANCEL_NOT_CONFIRMED_NOTE, error: true });
      },
      '无法取消运行，请重试。',
    );
  }

  function closeReader() {
    const origin = readerOrigin.current;
    readerOrigin.current = null;
    setReader(null);
    restoreReaderFocus(origin, historyHeading.current);
  }

  function toggleReader(target: ApiCloudAgentRun, originKey: string) {
    if (target.id === selectedId) {
      closeReader();
      return;
    }
    readerToken.current += 1;
    readerOrigin.current = { key: originKey, runId: target.id };
    setReader({ runId: target.id, token: readerToken.current });
  }

  function historyRow(run: ApiCloudAgentRun) {
    const topic = run.spec.topic || '政策简报';
    const path = resultPath(run);
    const date = run.scheduledAt ?? run.createdAt;
    const originKey = 'history:' + run.id;
    return (
      <li key={run.id} className="policy-run" data-selected={run.id === selectedId}>
        <div className="policy-run-summary">
          <p>{topic}</p>
          <time dateTime={date}>{dateLabel(date, zone)}</time>
          <span>{TRIGGER_LABEL[run.trigger]}</span>
        </div>
        <div className="policy-run-actions">
          <span className="policy-run-status" data-status={run.status}>
            {RUN_STATUS[run.status]}
          </span>
          {path && (
            <button
              className="policy-button policy-read-button"
              type="button"
              aria-label={'查看简报：' + topic}
              aria-expanded={run.id === selectedId}
              aria-controls={run.id === selectedId ? readerId : undefined}
              data-policy-reader-origin={originKey}
              data-policy-run-id={run.id}
              onClick={() => toggleReader(run, originKey)}
            >
              阅读 <ArrowUpRight size={15} aria-hidden="true" />
            </button>
          )}
        </div>
        {run.status === 'succeeded' && !path && (
          <p className="policy-run-note">暂无可用的简报文件。</p>
        )}
        {run.error && <p className="policy-run-note">{run.error}</p>}
      </li>
    );
  }

  return (
    <div className="policy-columns">
      <section className="policy-plan" aria-labelledby={planTitleId}>
        <div className="policy-plan-header">
          <div className="policy-section-title">
            <CalendarClock size={18} aria-hidden="true" />
            <h2 id={planTitleId}>订阅计划</h2>
          </div>
          <span className="policy-plan-state" data-enabled={plan?.enabled ?? false}>
            {plan ? (plan.enabled ? '已启用' : '已暂停') : '待配置'}
          </span>
        </div>
        <div className="policy-next">
          <span>下次生成</span>
          {plan?.enabled && plan.nextRunAt ? (
            <>
              <time dateTime={plan.nextRunAt}>{dateLabel(plan.nextRunAt, zone)}</time>
              <small>{zone}</small>
            </>
          ) : (
            <strong>{plan ? (plan.enabled ? '等待排期' : '定时计划已暂停') : '保存后安排'}</strong>
          )}
        </div>
        <div className="policy-delivery" data-email={hasSavedRecipient}>
          <p className="policy-delivery-mode">
            投递方式：<strong>{DELIVERY_IN_APP_LABEL}</strong>
          </p>
          {hasSavedRecipient && (
            <>
              <p className="policy-delivery-email">
                现有已保存计划同时配置了邮件目标（{maskedRecipient(savedRecipient)}）。
              </p>
              <label className="policy-delivery-choice">
                <input
                  type="checkbox"
                  checked={removeRecipient}
                  disabled={pending !== null}
                  onChange={(event) => updateRemoveRecipient(event.target.checked)}
                />
                <span>{DELIVERY_KEEP_IN_APP_LABEL}</span>
              </label>
            </>
          )}
          {removeRecipientPending && (
            <p className="policy-delivery-note" role="status">
              {DELIVERY_UNSAVED_NOTE}
            </p>
          )}
        </div>
        <form className="policy-plan-form" onSubmit={savePlan}>
          <fieldset className="policy-fields" disabled={pending !== null}>
            <label>
              <span>关注主题</span>
              <input
                type="text"
                value={draft.topic}
                onChange={(event) => updateDraft({ topic: event.target.value })}
                placeholder="例如：新能源产业政策"
                required
              />
            </label>
            <fieldset className="policy-frequency">
              <legend>运行频率</legend>
              <div className="policy-frequency-options">
                <label
                  className={
                    draft.frequency === 'daily'
                      ? 'policy-frequency-option is-selected'
                      : 'policy-frequency-option'
                  }
                >
                  <input
                    type="radio"
                    name={frequencyName}
                    value="daily"
                    checked={draft.frequency === 'daily'}
                    onChange={() => updateDraft({ frequency: 'daily' })}
                  />
                  <span>每天</span>
                </label>
                <label
                  className={
                    draft.frequency === 'weekly'
                      ? 'policy-frequency-option is-selected'
                      : 'policy-frequency-option'
                  }
                >
                  <input
                    type="radio"
                    name={frequencyName}
                    value="weekly"
                    checked={draft.frequency === 'weekly'}
                    onChange={() => updateDraft({ frequency: 'weekly' })}
                  />
                  <span>每周</span>
                </label>
              </div>
            </fieldset>
            <div className="policy-time-fields">
              <label>
                <span>{draft.frequency === 'weekly' ? '运行时间' : '每天时间'}</span>
                <input
                  type="time"
                  value={draft.time}
                  onChange={(event) => updateDraft({ time: event.target.value })}
                  required
                />
              </label>
              <label>
                <span>时区</span>
                <input
                  type="text"
                  value={draft.timezone}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => updateDraft({ timezone: event.target.value })}
                  placeholder="Asia/Shanghai"
                  required
                />
              </label>
            </div>
            {draft.frequency === 'weekly' && (
              <fieldset className="policy-weekdays">
                <legend>运行日期</legend>
                <div className="policy-weekday-options">
                  {WEEKDAY_OPTIONS.map(({ value, label }) => {
                    const checked = draft.weekdays.includes(value);
                    return (
                      <label
                        key={value}
                        className={
                          checked ? 'policy-weekday-option is-selected' : 'policy-weekday-option'
                        }
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(event) =>
                            updateDraft({
                              weekdays: normalizeWeekdays(
                                event.target.checked
                                  ? [...draft.weekdays, value]
                                  : draft.weekdays.filter((day) => day !== value),
                              ),
                            })
                          }
                        />
                        <span>{label}</span>
                      </label>
                    );
                  })}
                </div>
                <small>至少选择一天；运行日按周一至周日排列。</small>
              </fieldset>
            )}
            <label className="policy-switch">
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(event) => updateDraft({ enabled: event.target.checked })}
              />
              <span>{draft.frequency === 'weekly' ? '启用每周计划' : '启用每日计划'}</span>
            </label>
            <button type="submit" className="policy-button policy-primary">
              {pending === 'save' ? '正在保存…' : '保存计划'}
            </button>
          </fieldset>
          <NoticeText notice={planNotice} />
        </form>
      </section>
      <section className="policy-history" aria-labelledby={historyTitleId}>
        <div className="policy-history-header">
          <div className="policy-section-title">
            <FileText size={18} aria-hidden="true" />
            <h2 id={historyTitleId} ref={historyHeading} tabIndex={-1}>
              简报与运行
            </h2>
          </div>
          <div className="policy-actions">
            <button
              type="button"
              className="policy-button"
              onClick={pendingChanged ? undefined : pendingManual ? resumePending : runNow}
              disabled={!plan || pending !== null || pendingChanged || removeRecipientPending}
              title={removeRecipientPending ? DELIVERY_UNSAVED_RUN_NOTE : undefined}
            >
              <Play size={14} aria-hidden="true" />{' '}
              {pending === 'run'
                ? '正在提交…'
                : pendingChanged
                  ? '待确认上次提交'
                  : pendingManual
                    ? '恢复上次运行'
                    : '立即生成'}
            </button>
            <button
              className="policy-button policy-icon-button"
              type="button"
              aria-label="刷新运行记录"
              title="刷新运行记录"
              onClick={refreshRuns}
              disabled={pending !== null}
            >
              <RefreshCw
                size={15}
                className={pending === 'refresh' ? 'policy-spinner' : undefined}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>
        <NoticeText notice={historyNotice} />
        <PendingManualNotice
          pending={pendingManual}
          plan={plan}
          historyAbsent={pendingHistoryAbsent}
          busy={pending !== null}
          deliveryBlocked={removeRecipientPending}
          onNewRun={confirmNewRun}
        />
        {runs.length === 0 ? (
          <div className="policy-empty">
            <FileText size={25} strokeWidth={1.4} aria-hidden="true" />
            <p>暂无运行记录</p>
            <small>
              {plan ? '可立即生成简报，或等待每日计划执行。' : '保存主题后即可生成第一份简报。'}
            </small>
          </div>
        ) : (
          <>
            {latestRun && (
              <LastRunReceipt
                run={latestRun}
                zone={zone}
                latestSucceeded={latestSucceeded}
                hasPlan={!!plan}
                pending={pending}
                manualPending={pendingManual !== null}
                deliveryBlocked={removeRecipientPending}
                retry={retryRun}
                open={toggleReader}
                cancelTarget={cancelTarget}
                onCancelAsk={askCancel}
                onCancelBack={backFromCancel}
                onCancelConfirm={cancelRun}
              />
            )}
            {otherActiveRuns.length > 0 && (
              <ActiveRuns
                runs={otherActiveRuns}
                zone={zone}
                pending={pending}
                cancelTarget={cancelTarget}
                onCancelAsk={askCancel}
                onCancelBack={backFromCancel}
                onCancelConfirm={cancelRun}
              />
            )}
            {historyRuns.length > 0 && (
              <>
                <h3 className="policy-history-subtitle">历史记录</h3>
                <ol className="policy-run-list" aria-label="历史运行记录">
                  {historyRuns.map(historyRow)}
                </ol>
              </>
            )}
          </>
        )}
        {reader && selected && selectedPath && (
          <BriefReader
            key={selected.id}
            workspace={initial}
            path={selectedPath}
            runId={selected.id}
            id={readerId}
            focusToken={reader.token}
            close={closeReader}
            loseAccess={loseAccess}
            shareArtifact={shareArtifact}
          />
        )}
      </section>
    </div>
  );
}

function NoticeText({ notice }: { notice?: Notice }) {
  return notice ? (
    <p
      className="policy-notice"
      data-error={notice.error ?? false}
      role={notice.error ? 'alert' : 'status'}
    >
      {notice.text}
    </p>
  ) : null;
}

function PendingManualNotice({
  pending,
  plan,
  historyAbsent,
  busy,
  deliveryBlocked,
  onNewRun,
}: {
  pending: PendingManual | null;
  plan?: ApiCloudAgentPlan;
  historyAbsent: boolean;
  busy: boolean;
  deliveryBlocked: boolean;
  onNewRun: () => void;
}) {
  if (!pending) return null;
  if (pending.plan === 'checking') {
    return (
      <p className="policy-notice" role="status">
        {MANUAL_CHECKING_NOTE}
      </p>
    );
  }
  if (pending.plan === 'same' && !historyAbsent) {
    return (
      <p className="policy-notice" role="status">
        {MANUAL_RESUME_NOTE}
      </p>
    );
  }
  const topic = plan?.spec.topic || '未命名主题';
  const enabled = plan?.enabled ? '已启用' : '已暂停';
  if (pending.plan === 'same') {
    return (
      <div className="policy-pending" data-state="uncertain" role="status">
        <p>{MANUAL_UNCERTAIN_NOTE}</p>
        <small>{`当前计划：「${topic}」（${enabled}）。`}</small>
        <small>{MANUAL_UNCERTAIN_DETAIL}</small>
        {deliveryBlocked && <small role="alert">{DELIVERY_UNSAVED_RUN_NOTE}</small>}
        <div className="policy-actions">
          <button
            type="button"
            className="policy-button"
            onClick={onNewRun}
            disabled={busy || deliveryBlocked}
          >
            {MANUAL_NEW_RUN_ACTION}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="policy-pending" data-state="changed" role="alert">
      <p>{MANUAL_CHANGED_NOTE}</p>
      <small>{MANUAL_CONFIRM_DETAIL}</small>
      <small>
        {plan
          ? `确认后将按「${topic}」（${enabled}）创建一次新的运行。`
          : '当前没有已保存的计划；请先在左侧保存计划，再确认新建运行。'}
      </small>
      {pending.reconfirm && <small role="status">{MANUAL_PLAN_CHANGED_AGAIN_NOTE}</small>}
      {deliveryBlocked && <small role="alert">{DELIVERY_UNSAVED_RUN_NOTE}</small>}
      <div className="policy-actions">
        <button
          type="button"
          className="policy-button"
          onClick={onNewRun}
          disabled={busy || deliveryBlocked}
        >
          {MANUAL_NEW_RUN_ACTION}
        </button>
      </div>
    </div>
  );
}

function LastRunReceipt({
  run,
  zone,
  latestSucceeded,
  hasPlan,
  pending,
  manualPending,
  deliveryBlocked,
  retry,
  open,
  cancelTarget,
  onCancelAsk,
  onCancelBack,
  onCancelConfirm,
}: {
  run: ApiCloudAgentRun;
  zone: string;
  latestSucceeded?: ApiCloudAgentRun;
  hasPlan: boolean;
  pending: PendingAction | null;
  manualPending: boolean;
  deliveryBlocked: boolean;
  retry: () => void;
  open: (run: ApiCloudAgentRun, originKey: string) => void;
  cancelTarget: string | null;
  onCancelAsk: (runId: string) => void;
  onCancelBack: () => void;
  onCancelConfirm: () => void;
}) {
  const topic = run.spec.topic || '政策简报';
  const path = resultPath(run);
  const time = receiptTime(run);
  const recent = latestSucceeded && latestSucceeded.id !== run.id ? latestSucceeded : undefined;
  const activeNote =
    run.status === 'queued'
      ? '已提交，等待执行。状态会自动更新，也可手动刷新。'
      : '正在执行。状态会自动更新，也可手动刷新。';
  return (
    <section className="policy-receipt" aria-label="最近运行结果" data-status={run.status}>
      <div className="policy-receipt-head">
        <h3 tabIndex={-1} data-policy-cancel-header={run.id}>
          最近运行
        </h3>
        <span className="policy-run-status" data-status={run.status}>
          {RUN_STATUS[run.status]}
        </span>
        <span className="policy-receipt-trigger">{TRIGGER_LABEL[run.trigger]}</span>
      </div>
      <p className="policy-receipt-topic">{topic}</p>
      <p className="policy-receipt-meta">
        <span>{time.label}</span>
        <time dateTime={time.value}>{dateLabel(time.value, zone)}</time>
        {run.attempts > 0 && <span>尝试 {run.attempts} 次</span>}
      </p>
      {isRunActive(run) && <p className="policy-receipt-note">{activeNote}</p>}
      <CancelRunControl
        run={run}
        pending={pending}
        confirming={cancelTarget === run.id}
        onAsk={() => onCancelAsk(run.id)}
        onBack={onCancelBack}
        onConfirm={onCancelConfirm}
      />
      {run.status === 'succeeded' &&
        (path ? (
          <div className="policy-receipt-actions">
            <button
              className="policy-button policy-read-button"
              type="button"
              data-policy-reader-origin={'receipt:' + run.id}
              data-policy-run-id={run.id}
              onClick={() => open(run, 'receipt:' + run.id)}
            >
              <FileText size={14} aria-hidden="true" />
              查看最近简报
            </button>
          </div>
        ) : (
          <p className="policy-receipt-note">运行已完成，但没有可读取的简报文件。</p>
        ))}
      {run.status === 'needs_review' && (
        <p className="policy-receipt-note">
          {run.deliveryStatus === 'unknown'
            ? '外部投递结果无法确认，运行已停止等待人工核查，系统不会自动重发。'
            : '结果需要人工核查。请查看运行记录或简报；需要时可使用「立即生成」按当前已保存的计划重新运行。'}
        </p>
      )}
      {(run.status === 'failed' || run.status === 'canceled') && (
        <div className="policy-receipt-outcome">
          {run.status === 'failed' ? (
            <p className="policy-receipt-error" role="alert">
              {run.error || '运行失败，未返回错误详情。'}
            </p>
          ) : (
            <p className="policy-receipt-note">这次运行已取消。</p>
          )}
          {hasPlan ? (
            <div className="policy-receipt-actions">
              <button
                className="policy-button"
                type="button"
                onClick={retry}
                disabled={pending !== null || manualPending || deliveryBlocked}
              >
                <RefreshCw size={14} aria-hidden="true" />
                {pending === 'run' ? '正在提交…' : '按当前计划重新生成'}
              </button>
              <small>
                {deliveryBlocked
                  ? DELIVERY_UNSAVED_RUN_NOTE
                  : manualPending
                    ? '请先确认或放弃上次未确认结果的手动运行。'
                    : '将按当前已保存的计划提交一次新的运行。'}
              </small>
            </div>
          ) : (
            <p className="policy-receipt-note">请先保存计划，再重新生成。</p>
          )}
        </div>
      )}
      {recent && (
        <div className="policy-receipt-actions">
          <button
            className="policy-button policy-read-button"
            type="button"
            data-policy-reader-origin={'recent:' + recent.id}
            data-policy-run-id={recent.id}
            onClick={() => open(recent, 'recent:' + recent.id)}
          >
            <FileText size={14} aria-hidden="true" />
            查看最近可用简报
          </button>
          <small>
            {recent.spec.topic || '政策简报'} · {dateLabel(receiptTime(recent).value, zone)}
          </small>
        </div>
      )}
    </section>
  );
}

function ActiveRuns({
  runs,
  zone,
  pending,
  cancelTarget,
  onCancelAsk,
  onCancelBack,
  onCancelConfirm,
}: {
  runs: ApiCloudAgentRun[];
  zone: string;
  pending: PendingAction | null;
  cancelTarget: string | null;
  onCancelAsk: (runId: string) => void;
  onCancelBack: () => void;
  onCancelConfirm: () => void;
}) {
  return (
    <section className="policy-active-runs" aria-label="进行中的运行">
      <h3>进行中的运行</h3>
      <ul>
        {runs.map((run) => {
          const time = receiptTime(run);
          return (
            <li key={run.id}>
              <span className="policy-run-status" data-status={run.status}>
                {RUN_STATUS[run.status]}
              </span>
              <strong data-policy-cancel-header={run.id} tabIndex={-1}>
                {run.spec.topic || '政策简报'}
              </strong>
              <span>{TRIGGER_LABEL[run.trigger]}</span>
              <span>
                {time.label} <time dateTime={time.value}>{dateLabel(time.value, zone)}</time>
              </span>
              {run.attempts > 0 && <span>尝试 {run.attempts} 次</span>}
              <CancelRunControl
                run={run}
                pending={pending}
                confirming={cancelTarget === run.id}
                onAsk={() => onCancelAsk(run.id)}
                onBack={onCancelBack}
                onConfirm={onCancelConfirm}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function CancelRunControl({
  run,
  pending,
  confirming,
  onAsk,
  onBack,
  onConfirm,
}: {
  run: ApiCloudAgentRun;
  pending: PendingAction | null;
  confirming: boolean;
  onAsk: () => void;
  onBack: () => void;
  onConfirm: () => void;
}) {
  const back = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(confirming);
  useEffect(() => {
    if (confirming && !wasConfirming.current) {
      back.current?.focus({ preventScroll: true });
    }
    wasConfirming.current = confirming;
  }, [confirming]);
  if (!isRunActive(run)) return null;
  const topic = run.spec.topic || '政策简报';
  if (!confirming) {
    return (
      <div className="policy-receipt-actions">
        <button
          type="button"
          className="policy-button policy-danger-button"
          data-policy-cancel-ask={run.id}
          onClick={onAsk}
          disabled={pending !== null}
        >
          {CANCEL_ASK_ACTION}
        </button>
      </div>
    );
  }
  const busy = pending === 'cancel';
  return (
    <div
      className="policy-cancel-confirm"
      role="group"
      aria-label={`确认取消这次运行：${topic}`}
      data-policy-cancel-confirm={run.id}
    >
      <p className="policy-cancel-title">确认取消这次运行？</p>
      <p>{CANCEL_SCOPE_NOTE}</p>
      <div className="policy-receipt-actions">
        <button ref={back} type="button" className="policy-button" onClick={onBack} disabled={busy}>
          {CANCEL_BACK_ACTION}
        </button>
        <button
          type="button"
          className="policy-button policy-danger-button"
          onClick={onConfirm}
          disabled={pending !== null}
        >
          {busy ? CANCEL_PENDING_ACTION : CANCEL_CONFIRM_ACTION}
        </button>
      </div>
    </div>
  );
}

type Article = { blob: Blob; text: string } | { blob?: Blob; error: string };

function BriefReader({
  workspace,
  path,
  runId,
  id,
  focusToken,
  close,
  loseAccess,
  shareArtifact,
}: {
  workspace: Workspace;
  path: string;
  runId: string;
  id: string;
  focusToken: number;
  close: () => void;
  loseAccess: (message: string) => void;
  shareArtifact: RoomArtifactSharer;
}) {
  const { token, orgId, workspaceId } = workspace;
  const heading = useRef<HTMLHeadingElement>(null);
  const article = useRef<HTMLDivElement>(null);
  const revealPending = useRef(true);
  const [content, setContent] = useState<Article | null>(null);
  const [attempt, setAttempt] = useState(0);
  const name = path.split('/').at(-1) ?? '简报.md';

  useEffect(() => {
    const node = heading.current;
    if (!node) return;
    node.focus({ preventScroll: true });
    scrollIntoViewIfClipped(node);
  }, [focusToken]);

  useEffect(() => {
    if (!content || !('text' in content) || !revealPending.current) return;
    const node = article.current;
    if (!node) return;
    revealPending.current = false;
    const anchor =
      node.querySelector<HTMLElement>('h1, h2, h3, h4, h5, h6') ??
      (node.firstElementChild as HTMLElement | null) ??
      node;
    scrollIntoViewIfClipped(anchor);
  }, [content]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      try {
        const blob = await api.downloadWorkspaceFile(token, orgId, workspaceId, path, signal);
        if (signal.aborted) return;
        try {
          const preview = await loadPreview('markdown', blob);
          if (!signal.aborted && preview.kind === 'markdown')
            setContent({ blob, text: preview.text });
        } catch (error) {
          if (!signal.aborted) {
            setContent({
              blob,
              error: error instanceof PreviewError ? error.message : '无法预览简报，可下载原文件。',
            });
          }
        }
      } catch (error) {
        if (signal.aborted) return;
        const denied = accessError(error);
        if (denied) {
          loseAccess(denied);
          return;
        }
        const fallback =
          error instanceof ApiError && error.status === 404
            ? '找不到这份简报。文件可能已移动或删除。'
            : '无法读取简报文件，请重试。';
        setContent({ error: errorMessage(error, fallback) });
      }
    })();
    return () => controller.abort();
  }, [token, orgId, workspaceId, path, attempt, loseAccess]);

  const blob = content?.blob;
  return (
    <section id={id} className="policy-reader" aria-labelledby={id + '-title'}>
      <div className="policy-reader-bar">
        <h3 ref={heading} id={id + '-title'} tabIndex={-1}>
          简报正文
        </h3>
        <div className="policy-actions">
          {blob && (
            <button
              className="policy-button"
              type="button"
              onClick={() => saveBlobDownload(blob, name)}
            >
              <Download size={14} aria-hidden="true" /> 下载原文件
            </button>
          )}
          <button
            className="policy-button policy-icon-button"
            type="button"
            aria-label="关闭简报"
            title="关闭简报"
            onClick={close}
          >
            <X size={17} aria-hidden="true" />
          </button>
        </div>
      </div>
      {blob && <BriefShare {...{ token, orgId, workspaceId, runId, path, shareArtifact }} />}
      {!content && (
        <p className="policy-notice" role="status">
          正在读取简报…
        </p>
      )}
      {content && 'error' in content && (
        <div className="policy-reading-error">
          <p className="policy-notice" data-error="true" role="alert">
            {content.error}
          </p>
          {!content.blob && (
            <button
              className="policy-button"
              type="button"
              onClick={() => {
                setContent(null);
                setAttempt((value) => value + 1);
              }}
            >
              重新读取简报
            </button>
          )}
        </div>
      )}
      {content && 'text' in content && (
        <div className="policy-article" ref={article}>
          {content.text.trim() ? (
            <XunxingMarkdown source={content.text} />
          ) : (
            <p>这份简报没有正文。</p>
          )}
        </div>
      )}
    </section>
  );
}
