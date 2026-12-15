import {
  AppWindow,
  ArrowUpRight,
  ChevronLeft,
  CircleAlert,
  Clock3,
  Download,
  Eye,
  FileCheck,
  FilePenLine,
  FileSearch,
  FileSpreadsheet,
  FileText,
  Folder,
  History,
  ImagePlus,
  Inbox,
  LoaderCircle,
  MessageSquarePlus,
  Orbit,
  Play,
  RefreshCw,
  SendHorizontal,
  Sunrise,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  createManualRunIntent,
  trimServerSpace,
  type ManualRunIntent,
  type ManualRunIntentBeginResult,
  type ManualRunIntentController,
  type ManualRunIntentPlan,
} from '../agents/manualRunIntent';
import {
  api,
  ApiError,
  type ApiCloudAgentPlan,
  type ApiCloudAgentRun,
  type ApiCloudAgentRunStatus,
  type ApiCloudAgentSkill,
  type ApiWorkspace,
  type ApiXunxingConversation,
  type ApiXunxingConversationSummary,
  type ApiXunxingImage,
  type ApiXunxingImageInput,
  type ApiXunxingMessage,
  type ApiXunxingRunStatus,
} from '../api/client';
import { POLL_INTERVALS, startVisibilityPolling } from '../hooks/visibilityPolling';
import { useSessionStore } from '../session/sessionStore';
import { useDesktopStore, type PersonalAppLaunch } from './desktopStore';
import { newId } from './id';
import { refreshReleasedPersonalApps } from './releasedPersonalApps';
import { launchApp, openPersonalAppReceipt } from './launcher';
import XunxingDirectoryPicker from './XunxingDirectoryPicker';
import XunxingImagePreview from './XunxingImagePreview';
import XunxingMarkdown from './XunxingMarkdown';
import XunxingSidebar from './XunxingSidebar';
import {
  createDraftImage,
  draftImageError,
  imageDigest,
  IMAGE_PURPOSE_LABELS,
  XUNXING_IMAGE_TYPES,
  type DraftImage,
} from './xunxingImages';
import './xunxing-agent.css';

const RUN_LIMIT = 20;
const MAX_MESSAGE_CODE_POINTS = 8000;
const APP_BUILD_PLACEHOLDER = '描述想做的个人应用…';
const CONVERSATION_NOT_FOUND_NOTICE = '对话不存在或已被删除，请从历史记录重新选择。';
const APP_BUILD_UNAVAILABLE = 'PERSONAL_APP_BUILD_UNAVAILABLE';

// Persisted receipts and the completion message are emitted by the personal-app worker.
const ENGINE_FIRST_RELEASE = '应用已通过检查并发布到你的 WebOS 桌面。双击图标即可打开。';
const OLD_CATALOG_HINT = '可以到 WebOS 的「我的应用」预览并添加。';
const CATALOG_HINT = '可以在启动台的「我的应用」中预览。';

function draftCompletion(content: string) {
  return content.replace(OLD_CATALOG_HINT, CATALOG_HINT);
}
const ENGINE_BUILD_COMPLETE = '七曜AI引擎已生成并校验应用草稿。' + CATALOG_HINT;
const ENGINE_PROGRAM_COMPLETE = '七曜AI引擎已在 Linux 启动并检查程序。' + CATALOG_HINT;
const ENGINE_PROGRAM_REDESIGN_NOTE = '原版继续可用，确认后才切换版本。';
const ENGINE_PROGRAM_RECORDS_NOTE =
  '网页候选使用独立数据，无法查看旧记录。旧记录仍可通过原版查看，切换后可回退。';
const ENGINE_VALIDATION_PASSED = '七曜AI引擎已从工作区读回并校验通过。';
const ENGINE_PROGRAM_CHECK_PASSED =
  '七曜AI引擎已在隔离 Linux 容器中启动程序，健康检查和首页均通过。';
const ENGINE_TOOL_LABELS = new Map([
  ['read_candidate', { label: '读取草稿', icon: FileSearch }],
  ['write_candidate', { label: '写入草稿', icon: FilePenLine }],
  ['validate_candidate', { label: '校验草稿', icon: FileCheck }],
  ['read_program_file', { label: '读取源文件', icon: FileSearch }],
  ['write_program_file', { label: '写入源文件', icon: FilePenLine }],
  ['check_program', { label: '运行检查', icon: Play }],
]);
const ENGINE_RECEIPT_OUTCOMES = new Map<string, { text: string; tone?: 'success' | 'warning' }>([
  ['七曜AI引擎检查了工作区，当前运行尚无草稿。', { text: '工作区还没有草稿' }],
  ['七曜AI引擎已读取工作草稿。', { text: '已从工作区读取草稿' }],
  ['七曜AI引擎已写入工作草稿。', { text: '已保存到 Linux 工作区' }],
  [ENGINE_VALIDATION_PASSED, { text: '已读回草稿，校验通过', tone: 'success' }],
  ['七曜AI引擎提交的工作草稿超出文本限制。', { text: '草稿超出文本限制', tone: 'warning' }],
  ['七曜AI引擎尚未读取到可校验的草稿。', { text: '还没有可校验的草稿', tone: 'warning' }],
  [
    '七曜AI引擎发现工作草稿与写入内容不一致。',
    { text: '读回的草稿与写入内容不一致', tone: 'warning' },
  ],
  ['七曜AI引擎校验失败，已返回修正提示。', { text: '校验失败，已返回修正提示', tone: 'warning' }],
  ['七曜AI引擎已读取程序候选的源文件。', { text: '已读取候选源文件' }],
  ['七曜AI引擎检查了程序项目，候选中还没有该文件。', { text: '候选中还没有该文件' }],
  ['七曜AI引擎已写入程序候选的源文件。', { text: '源文件已保存到候选项目' }],
  [ENGINE_PROGRAM_CHECK_PASSED, { text: '已启动 Linux 容器，健康接口和首页通过', tone: 'success' }],
  ['七曜AI引擎提交的文件不符合程序项目要求。', { text: '文件名或内容不符合要求', tone: 'warning' }],
  [
    '七曜AI引擎提交的程序名称或简介不符合应用目录要求。',
    { text: '应用名称或简介不符合要求', tone: 'warning' },
  ],
  [
    '七曜AI引擎发现程序入口检查未通过，已返回修正提示。',
    { text: '程序入口检查未通过，已返回修正提示', tone: 'warning' },
  ],
]);

function isProgramCompletion(raw: string): boolean {
  const content = draftCompletion(raw);
  return (
    content === ENGINE_PROGRAM_COMPLETE ||
    content === ENGINE_PROGRAM_COMPLETE + ENGINE_PROGRAM_REDESIGN_NOTE ||
    content === ENGINE_PROGRAM_COMPLETE + ENGINE_PROGRAM_REDESIGN_NOTE + ENGINE_PROGRAM_RECORDS_NOTE
  );
}

function openProgramPreview(appId: string, versionId: string, name: string) {
  useDesktopStore.getState().openApp('personal-program', {
    appId,
    versionId,
    name: name || '个人网页',
    preview: true,
  });
}

function engineCompletionIds(conversation: ApiXunxingConversation | null): Set<string> {
  const completions = new Set<string>();
  const validated = new Map<string, string>();
  for (const message of conversation?.messages ?? []) {
    if (!message.runId) continue;
    if (message.role === 'tool') {
      if (message.tool === 'validate_candidate' && message.content === ENGINE_VALIDATION_PASSED) {
        validated.set(message.runId, ENGINE_BUILD_COMPLETE);
      } else if (
        message.tool === 'check_program' &&
        message.content === ENGINE_PROGRAM_CHECK_PASSED
      ) {
        validated.set(message.runId, ENGINE_PROGRAM_COMPLETE);
      } else if (
        message.tool === 'validate_candidate' ||
        message.tool === 'write_candidate' ||
        message.tool === 'check_program' ||
        message.tool === 'write_program_file'
      ) {
        validated.delete(message.runId);
      }
    } else if (message.role === 'assistant') {
      const expected = validated.get(message.runId);
      if (
        expected &&
        (message.content === ENGINE_FIRST_RELEASE ||
          (expected === ENGINE_PROGRAM_COMPLETE
            ? isProgramCompletion(message.content)
            : draftCompletion(message.content) === expected)) &&
        (conversation?.latestRun?.id !== message.runId ||
          conversation.latestRun.status === 'succeeded')
      ) {
        completions.add(message.id);
      }
    }
  }
  return completions;
}

// Keep in sync with the history drawer's container breakpoint.
const NARROW_LAYOUT_MAX_WIDTH = 720;

function isNarrowXunxingLayout(width: number): boolean {
  return width > 0 && width <= NARROW_LAYOUT_MAX_WIDTH;
}

const MESSAGE_TOO_LONG = `消息超过 ${MAX_MESSAGE_CODE_POINTS} 个字符，请精简后再发送。`;

const SKILL_LABELS: Record<ApiCloudAgentSkill, { name: string; hint: string }> = {
  'daily-brief': { name: '每日简报', hint: '按计划来源生成每日简报' },
  'csv-summary': { name: 'CSV 汇总', hint: '汇总工作区 CSV 并生成报告' },
};

const PLAN_RUN_LABELS: Record<ApiCloudAgentRunStatus, string> = {
  queued: '排队中',
  running: '运行中',
  succeeded: '已完成',
  failed: '失败',
  canceled: '已取消',
  needs_review: '需核对',
};

const RUN_LABELS: Record<ApiXunxingRunStatus, string> = {
  queued: '排队中',
  running: '巡星处理中',
  succeeded: '已完成',
  failed: '失败',
  canceled: '已取消',
};

const DELIVERY_LABELS: Record<string, string> = {
  sending: '投递中',
  sent: '已投递',
  failed: '投递失败',
  unknown: '投递未知',
};

const MANUAL_SKILLS: ApiCloudAgentSkill[] = ['daily-brief', 'csv-summary'];
const PLAN_GUARD_CODES = ['PLAN_CHANGED', 'CLOUD_AGENT_PLAN_CHANGED'];
const PENDING_CHECKING_NOTE = '正在核对上次手动运行…';
const PENDING_RESUME_NOTE =
  '上次手动运行的结果尚未确认。恢复会沿用同一请求标识，服务端不会创建重复运行。';
const PENDING_CHANGED_NOTE =
  '上次手动运行仍在等待结果，但当前已保存计划与提交时不同。系统不会自动重发。上次提交的运行可能仍在执行并计费。';
const PENDING_RECONFIRM_NOTE = '已保存计划与确认时不同，已更新为最新计划。请核对后再次确认。';
const PENDING_CHARGE_NOTE =
  '确认后会按当前已保存的计划创建一次新的运行；上次运行不会被取消，仍可能继续执行并计费。';
const LOST_KEY_NOTE = '上次运行标识已不在本标签页中，已刷新运行记录；请核对后再试。';
const SHARED_KEY_NOTE = '检测到已有待处理运行标识，未提交；请确认后恢复上次运行。';
const RECEIPT_MISMATCH_NOTE =
  '服务端回执与当前请求不一致，未确认提交；上次运行标识仍保留。请刷新运行记录后核对。';
const PLAN_READ_FAILED_NOTE = '无法读取当前已保存的计划，未提交新的运行；上次运行标识仍保留。';
const HISTORY_READ_FAILED_NOTE = '无法核对运行记录，未提交新的运行；上次运行标识仍保留。';
const NO_PLAN_NOTE = '当前没有已保存的计划，未提交新的运行。请先保存计划。';

type AgentScope = { orgId: string; userId: string; workspaceId: string };
type PendingPlanRun = {
  intent: ManualRunIntent;
  plan: 'checking' | 'same' | 'changed';
};
type PendingRuns = Partial<Record<ApiCloudAgentSkill, PendingPlanRun>>;

function matchesAgentScope(
  item: ApiCloudAgentPlan | ApiCloudAgentRun,
  skill: ApiCloudAgentSkill,
  scope: AgentScope,
) {
  return (
    item.skill === skill &&
    item.orgId === scope.orgId &&
    item.workspaceId === scope.workspaceId &&
    item.ownerId === scope.userId
  );
}

function findIntentRun(
  runs: ApiCloudAgentRun[],
  idempotencyKey: string,
  skill: ApiCloudAgentSkill,
  scope: AgentScope,
) {
  return runs.find(
    (run) =>
      matchesAgentScope(run, skill, scope) &&
      run.trigger === 'manual' &&
      run.clientKey === idempotencyKey,
  );
}

function intentPlan(plan: ApiCloudAgentPlan): ManualRunIntentPlan {
  return { enabled: plan.enabled, spec: plan.spec };
}

function planContent(plan?: ApiCloudAgentPlan): string {
  const text = (value?: string) => (typeof value === 'string' ? trimServerSpace(value) : '');
  return JSON.stringify([
    plan?.enabled === true,
    text(plan?.spec.topic),
    text(plan?.spec.sourcePath),
    text(plan?.spec.recipient),
  ]);
}

function isPlanGuardError(error: unknown) {
  return error instanceof ApiError && PLAN_GUARD_CODES.includes(error.code);
}

function isAcceptedManualReceipt(
  run: ApiCloudAgentRun,
  skill: ApiCloudAgentSkill,
  idempotencyKey: string,
  scope: AgentScope,
) {
  return (
    matchesAgentScope(run, skill, scope) &&
    run.trigger === 'manual' &&
    run.clientKey === idempotencyKey
  );
}

type ViewId = 'chat' | 'plans';

type WorkspaceState =
  | { status: 'loading' }
  | { status: 'error'; error: string; unauthorizedToken?: string }
  | { status: 'ready'; workspace: ApiWorkspace };

type PlansData = { revision: number; plans: ApiCloudAgentPlan[]; runs: ApiCloudAgentRun[] };

type PlansLoad = PlansData | { revision: number; error: string };

type PendingSend = {
  key: string;
  message: string;
  conversationId: string | null;
  app: boolean;
  imageKey: string;
};

type PreviewFile = { path: string; image?: ApiXunxingImage };
type PreviewState =
  | { status: 'closed' }
  | (PreviewFile &
      (
        | { status: 'loading' }
        | { status: 'ready'; text: string }
        | { status: 'image'; blob: Blob }
        | { status: 'error'; error: string }
      ));

type DirectoryPickerState =
  { mode: 'new' } | { mode: 'rebind'; conversationId: string; path: string };

function directoryName(path: string): string {
  return path.split('/').filter(Boolean).at(-1) || '工作区根目录';
}

function readBlobText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') {
    return blob.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('无法读取产物内容。'));
    reader.readAsText(blob);
  });
}

function isMarkdownPath(path: string): boolean {
  return /\.(?:md|markdown)$/i.test(path);
}

function agentError(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) {
    return fallback;
  }
  if (error.status === 0) {
    return '无法连接控制面，请检查网络后重试。';
  }
  if (error.status === 401) {
    return '登录已过期，请重新登录。';
  }
  if (error.status === 403) {
    return '当前账号没有访问巡星的权限。';
  }
  if (error.code === 'WORKSPACE_NOT_FOUND') {
    return '个人工作区不可访问，请刷新后重试。';
  }
  if (error.code === 'AGENT_CONVERSATION_NOT_FOUND') {
    return CONVERSATION_NOT_FOUND_NOTICE;
  }
  if (error.code === 'AGENT_CONVERSATION_ARCHIVED') {
    return '会话已归档，恢复后继续。';
  }
  if (error.status === 409) {
    return '该对话正在处理中，请等待当前回复完成。';
  }
  if (error.status === 503) {
    return error.code === APP_BUILD_UNAVAILABLE
      ? '个人应用构建服务尚未启用，请联系管理员。'
      : '巡星服务尚未启用，请联系管理员。';
  }
  if (error.code === 'CLOUD_AGENT_PLAN_REQUIRED') {
    return '该技能还没有已保存的计划，无法运行。';
  }
  if (error.status === 429 || error.code === 'CLOUD_AGENT_QUEUE_FULL') {
    return '待处理的运行已达上限，请稍后再试。';
  }
  if (error.status === 422) {
    return '巡星请求无效，请刷新后重试。';
  }
  if (error.status === 404) {
    return fallback;
  }
  return error.message || fallback;
}

function conversationError(error: unknown): string {
  if (error instanceof ApiError && error.status === 404 && error.code !== 'WORKSPACE_NOT_FOUND') {
    return CONVERSATION_NOT_FOUND_NOTICE;
  }
  return agentError(error, '无法读取对话内容，请稍后重试。');
}

function formatArtifactError(error: unknown): string {
  if (error instanceof ApiError && error.status === 404 && error.code !== 'WORKSPACE_NOT_FOUND') {
    return '产物不存在或已被移除。';
  }
  return agentError(error, '产物暂时无法打开，请稍后重试。');
}

function formatDateTime(value?: string): string {
  if (!value) {
    return '';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function isRunActive(status?: ApiXunxingRunStatus): boolean {
  return status === 'queued' || status === 'running';
}

// Only reuse a prompt the backend explicitly linked to the latest failed turn.
// A missing or duplicated link is ambiguous, so offer nothing rather than
// guessing from message order or an earlier run.
function latestFailedUserPrompt(conversation: ApiXunxingConversation | null): string | null {
  const run = conversation?.latestRun;
  if (!conversation || !run || run.status !== 'failed') {
    return null;
  }
  const linked = conversation.messages.filter(
    (message) => message.role === 'user' && message.runId === run.id,
  );
  if (linked.length !== 1) {
    return null;
  }
  const prompt = linked[0]?.content ?? '';
  return prompt.trim() ? prompt : null;
}

function artifactName(path: string): string {
  return path.split('/').filter(Boolean).at(-1) || '产物';
}

function summaryTitle(message: string): string {
  return message.split('\n')[0]?.trim().slice(0, 40) || '新对话';
}

function withSummary(
  items: ApiXunxingConversationSummary[],
  id: string,
  message: string,
): ApiXunxingConversationSummary[] {
  const updatedAt = new Date().toISOString();
  const existing = items.find((item) => item.id === id);
  if (existing) {
    return [{ ...existing, updatedAt }, ...items.filter((item) => item.id !== id)];
  }
  return [{ id, title: summaryTitle(message), updatedAt }, ...items];
}

function resultPath(result: unknown): string {
  if (result && typeof result === 'object' && 'path' in result) {
    const path = (result as { path?: unknown }).path;
    if (typeof path === 'string') {
      return path;
    }
  }
  return '';
}

function planDetails(plan: ApiCloudAgentPlan): string[] {
  const details: string[] = [];
  if (plan.skill === 'daily-brief' && plan.spec.topic) {
    details.push(`主题：${plan.spec.topic}`);
  }
  if (plan.skill === 'csv-summary' && plan.spec.sourcePath) {
    details.push(`文件：${plan.spec.sourcePath}`);
  }
  if (plan.spec.recipient) {
    details.push('邮件投递已开启');
  }
  return details;
}

export default function XunxingAgent() {
  const token = useSessionStore((state) => (state.status === 'signedIn' ? state.token : null));
  const orgId = useSessionStore((state) => state.user?.orgId ?? null);
  const userId = useSessionStore((state) => state.user?.id ?? null);
  const userName = useSessionStore((state) => state.user?.displayName || state.user?.email || '');

  if (!token || !orgId || !userId) {
    return null;
  }
  return (
    <XunxingWorkspace
      key={`${orgId}:${userId}`}
      token={token}
      orgId={orgId}
      userId={userId}
      userName={userName}
    />
  );
}

function XunxingWorkspace({
  token,
  orgId,
  userId,
  userName,
}: {
  token: string;
  orgId: string;
  userId: string;
  userName: string;
}) {
  const [revision, setRevision] = useState(0);
  const [workspaceState, setWorkspaceState] = useState<WorkspaceState>({ status: 'loading' });
  const [view, setView] = useState<ViewId>('chat');
  const [appModeRequested, setAppMode] = useState(false);
  const [historyPreference, setHistoryOpen] = useState<boolean | null>(null);
  const builderRequested = useDesktopStore((state) => state.xunxingBuildRequested);
  const example = useDesktopStore((state) => state.xunxingExample);
  const [exampleBlocked, setExampleBlocked] = useState(false);

  const [summaries, setSummaries] = useState<ApiXunxingConversationSummary[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listReady, setListReady] = useState(false);
  const [listError, setListError] = useState('');
  const [listRevision, setListRevision] = useState(0);

  const [archived, setArchived] = useState<ApiXunxingConversationSummary[]>([]);
  const [archivedLoading, setArchivedLoading] = useState(false);
  const [rowAction, setRowAction] = useState<string | null>(null);
  const [rowError, setRowError] = useState('');

  const [activeId, setActiveId] = useState<string | null>(null);
  const [active, setActive] = useState<ApiXunxingConversation | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  const [draft, setDraft] = useState('');
  const [draftImages, setDraftImages] = useState<DraftImage[]>([]);
  const [imageError, setImageError] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [sendRetryable, setSendRetryable] = useState(false);

  const [newDirectory, setNewDirectory] = useState('');
  const [directoryPicker, setDirectoryPicker] = useState<DirectoryPickerState | null>(null);
  const [rebindBusy, setRebindBusy] = useState(false);
  const [rebindError, setRebindError] = useState('');

  const artifactBusy = useRef(new Set<string>());
  const [artifactAction, setArtifactAction] = useState('');
  const [artifactError, setArtifactError] = useState('');

  const [preview, setPreview] = useState<PreviewState>({ status: 'closed' });
  const [appWidth, setAppWidth] = useState(0);
  const wide = appWidth > NARROW_LAYOUT_MAX_WIDTH;
  const narrow = isNarrowXunxingLayout(appWidth);
  const historyOpen = wide || (historyPreference ?? false);
  const historyId = useId();

  const appRef = useRef<HTMLElement>(null);
  const activeIdRef = useRef<string | null>(null);
  const detailTargetRef = useRef<string | null>(null);
  const retriedWorkspaceAuth = useRef(false);
  const autoOpenRef = useRef(true);
  const navigationSeq = useRef(0);
  const detailSeq = useRef(0);
  const listSeq = useRef(0);
  const archivedLoadedRef = useRef(false);
  const detailController = useRef<AbortController | null>(null);
  const sendController = useRef<AbortController | null>(null);
  const previewController = useRef<AbortController | null>(null);
  const previewSeq = useRef(0);
  const previewReturnFocus = useRef<HTMLElement | null>(null);
  const previewCloseRef = useRef<HTMLButtonElement>(null);
  const pollInFlight = useRef(false);
  const sendingRef = useRef(false);
  const pendingSend = useRef<PendingSend | null>(null);
  const programToOpen = useRef<{ conversationId: string; runId: string } | null>(null);
  const uploadedImages = useRef(new Map<string, string>());
  const imagePickerRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const workdirRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const historyRef = useRef<HTMLElement>(null);
  const historyToggleRef = useRef<HTMLButtonElement>(null);
  const focusHistoryOnOpen = useRef(false);

  const workspaceId = workspaceState.status === 'ready' ? workspaceState.workspace.id : null;
  const getAccountToken = useCallback(() => {
    const session = useSessionStore.getState();
    return session.status === 'signedIn' &&
      session.user?.orgId === orgId &&
      session.user.id === userId
      ? session.token
      : null;
  }, [orgId, userId]);

  useEffect(() => {
    const token = getAccountToken();
    if (!token) return;
    const controller = new AbortController();
    setWorkspaceState({ status: 'loading' });
    api
      .ensureWorkspace(token, orgId, controller.signal)
      .then((workspace) => {
        if (!controller.signal.aborted) {
          setWorkspaceState({ status: 'ready', workspace });
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          const unauthorized = error instanceof ApiError && error.status === 401;
          setWorkspaceState({
            status: 'error',
            error: agentError(error, '无法读取巡星数据，请稍后重试。'),
            unauthorizedToken: unauthorized ? token : undefined,
          });
          if (unauthorized && getAccountToken() === token) {
            void useSessionStore.getState().renewBrowserSession();
          }
        }
      });
    return () => controller.abort();
  }, [getAccountToken, orgId, revision]);

  useEffect(() => {
    if (
      workspaceState.status !== 'error' ||
      !workspaceState.unauthorizedToken ||
      workspaceState.unauthorizedToken === token ||
      retriedWorkspaceAuth.current
    )
      return;
    // The rejected request never reached the idempotent workspace ensure handler.
    retriedWorkspaceAuth.current = true;
    setRevision((value) => value + 1);
  }, [token, workspaceState]);

  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  // Track the same container width the CSS breakpoint uses: the drawer only
  // overlays the conversation when the app is narrow, so only then must the
  // covered thread give up focus and pointer interaction.
  useEffect(() => {
    const element = appRef.current;
    if (!element) {
      return;
    }
    const measure = () => setAppWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(([entry]) => {
      setAppWidth(entry ? entry.contentRect.width : element.clientWidth);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!workspaceId) {
      return;
    }
    const seq = ++listSeq.current;
    const controller = new AbortController();
    setListLoading(true);
    setListError('');
    void (async () => {
      try {
        const { items } = await api.listXunxingConversations(
          token,
          orgId,
          workspaceId,
          controller.signal,
        );
        if (controller.signal.aborted || seq !== listSeq.current) {
          return;
        }
        setSummaries(items);
        setListLoading(false);
        setListReady(true);
        if (autoOpenRef.current && activeIdRef.current === null && items.length > 0) {
          autoOpenRef.current = false;
          const first = items[0];
          if (first) {
            activeIdRef.current = first.id;
            setActiveId(first.id);
          }
        }
      } catch (error) {
        if (controller.signal.aborted || seq !== listSeq.current) {
          return;
        }
        setListLoading(false);
        setListReady(true);
        setListError(agentError(error, '无法读取对话记录，请稍后重试。'));
      }
    })();
    return () => controller.abort();
  }, [listRevision, orgId, token, workspaceId]);

  const loadArchived = useCallback(async () => {
    if (!workspaceId) {
      return;
    }
    setArchivedLoading(true);
    setRowError('');
    try {
      const { items } = await api.listXunxingConversations(
        token,
        orgId,
        workspaceId,
        undefined,
        'archived',
      );
      setArchived(items);
      archivedLoadedRef.current = true;
    } catch (error) {
      setRowError(agentError(error, '无法读取已归档会话，请稍后重试。'));
    } finally {
      setArchivedLoading(false);
    }
  }, [orgId, token, workspaceId]);

  async function archiveConversation(id: string) {
    if (!workspaceId || rowAction) {
      return;
    }
    const item = summaries.find((entry) => entry.id === id);
    setRowAction(id);
    setRowError('');
    try {
      await api.updateXunxingConversation(token, orgId, workspaceId, id, { archived: true });
      setSummaries((current) => current.filter((entry) => entry.id !== id));
      if (archivedLoadedRef.current && item) {
        const archivedItem = { ...item, archivedAt: new Date().toISOString() };
        setArchived((current) =>
          current.some((entry) => entry.id === id) ? current : [archivedItem, ...current],
        );
      }
      setListRevision((value) => value + 1);
    } catch (error) {
      setRowError(agentError(error, '归档失败，请稍后重试。'));
    } finally {
      setRowAction(null);
    }
  }

  async function unarchiveConversation(id: string) {
    if (!workspaceId || rowAction) {
      return;
    }
    const item = archived.find((entry) => entry.id === id);
    setRowAction(id);
    setRowError('');
    try {
      await api.updateXunxingConversation(token, orgId, workspaceId, id, { archived: false });
      setArchived((current) => current.filter((entry) => entry.id !== id));
      if (item) {
        setSummaries((current) =>
          current.some((entry) => entry.id === id) ? current : [item, ...current],
        );
      }
      setListRevision((value) => value + 1);
    } catch (error) {
      setRowError(agentError(error, '恢复失败，请稍后重试。'));
    } finally {
      setRowAction(null);
    }
  }

  async function deleteConversation(id: string) {
    if (!workspaceId || rowAction) {
      return;
    }
    setRowAction(id);
    setRowError('');
    try {
      await api.deleteXunxingConversation(token, orgId, workspaceId, id);
      setSummaries((current) => current.filter((entry) => entry.id !== id));
      setArchived((current) => current.filter((entry) => entry.id !== id));
      if (activeIdRef.current === id) {
        startNewConversation();
      }
      setListRevision((value) => value + 1);
    } catch (error) {
      setRowError(agentError(error, '删除失败，请稍后重试。'));
    } finally {
      setRowAction(null);
    }
  }

  const loadConversation = useCallback(
    async (id: string, options: { quiet?: boolean } = {}) => {
      const token = getAccountToken();
      if (!workspaceId || !token) {
        return;
      }
      detailController.current?.abort();
      const controller = new AbortController();
      detailController.current = controller;
      const seq = ++detailSeq.current;
      if (!options.quiet) {
        setDetailLoading(true);
        setDetailError('');
      }
      try {
        const conversation = await api.getXunxingConversation(
          token,
          orgId,
          workspaceId,
          id,
          controller.signal,
        );
        if (controller.signal.aborted || seq !== detailSeq.current || activeIdRef.current !== id) {
          return;
        }
        setActive(conversation);
        setDetailLoading(false);
        setDetailError('');
        setSummaries((current) =>
          current.map((item) =>
            item.id === conversation.id ? { ...item, title: conversation.title } : item,
          ),
        );
      } catch (error) {
        if (controller.signal.aborted || seq !== detailSeq.current || activeIdRef.current !== id) {
          return;
        }
        setDetailLoading(false);
        setDetailError(conversationError(error));
      }
    },
    [getAccountToken, orgId, workspaceId],
  );

  useEffect(() => {
    const targetChanged = activeId !== detailTargetRef.current;
    detailTargetRef.current = activeId;
    if (!workspaceId || !activeId) {
      setActive(null);
      setDetailLoading(false);
      setDetailError('');
      return;
    }
    if (targetChanged) setActive(null);
    void loadConversation(activeId, { quiet: !targetChanged });
  }, [activeId, loadConversation, token, workspaceId]);

  const latestRun = active?.latestRun;
  useEffect(() => {
    if (latestRun?.status === 'succeeded') refreshReleasedPersonalApps();
  }, [latestRun?.id, latestRun?.status]);
  const runStatus = latestRun?.status;
  const transcript =
    !sending && latestRun?.status === 'failed' && latestRun.error
      ? active?.messages.filter(
          (message) =>
            !(
              message.role === 'assistant' &&
              message.runId === latestRun.id &&
              message.content === latestRun.error &&
              !message.artifactPath
            ),
        )
      : active?.messages;
  const runActive = isRunActive(runStatus);
  const appBuildConversation = active?.kind === 'personal_app_build';
  const canStartAppBuild = !activeId || (active?.id === activeId && !appBuildConversation);
  const appMode = appModeRequested && canStartAppBuild;
  const supportsImageAssets = appMode || appBuildConversation;
  const blockedImages = draftImages.some(
    ({ purpose }) => purpose !== 'reference' && (purpose !== 'asset' || !supportsImageAssets),
  );
  const directoryEditable = !!active && !runActive && !appBuildConversation;
  const directoryControlEnabled = !active || directoryEditable;
  const previewableBuilds = useMemo(() => engineCompletionIds(active), [active]);
  // App mode would route the next send to the app builder, so never reuse an
  // ordinary prompt while it is active.
  const reusablePrompt = appMode ? null : latestFailedUserPrompt(active);

  useEffect(() => {
    const accepted = programToOpen.current;
    if (
      !accepted ||
      active?.id !== accepted.conversationId ||
      activeIdRef.current !== accepted.conversationId ||
      latestRun?.id !== accepted.runId ||
      runActive
    ) {
      return;
    }
    programToOpen.current = null;
    if (view !== 'chat' || document.hidden || latestRun.status !== 'succeeded') {
      return;
    }
    const desktop = useDesktopStore.getState();
    if (
      desktop.windows.length > 0 &&
      !desktop.windows.some(
        (win) => win.id === desktop.activeId && win.appId === 'system-xunxing' && !win.minimized,
      )
    ) {
      return;
    }
    const messages = active.messages.filter((message) => message.runId === accepted.runId);
    if (active.kind === 'personal_app_build') {
      if (
        active.appId &&
        messages.some((m) => previewableBuilds.has(m.id) && m.content === ENGINE_FIRST_RELEASE)
      ) {
        void launchApp(`personal-app:${active.appId}`);
        return;
      }
      if (
        active.appId &&
        messages.some((m) => previewableBuilds.has(m.id) && isProgramCompletion(m.content))
      ) {
        openProgramPreview(active.appId, accepted.runId, active.title);
      }
      return;
    }
    const receipt = messages.map(personalAppReceipt).find((value) => value !== null);
    if (receipt) {
      if (receipt.operation === 'request_delete')
        desktop.requestPersonalAppDeletion(receipt.target);
      else if (receipt.operation !== 'publish') void openPersonalAppReceipt(receipt.target);
    }
  }, [active, latestRun, previewableBuilds, runActive, view]);

  useEffect(() => {
    if (!workspaceId || !activeId || !runActive) {
      return;
    }
    const id = activeId;
    return startVisibilityPolling(POLL_INTERVALS.live, () => {
      if (pollInFlight.current) {
        return;
      }
      pollInFlight.current = true;
      void loadConversation(id, { quiet: true }).finally(() => {
        pollInFlight.current = false;
      });
    });
  }, [activeId, loadConversation, runActive, workspaceId]);

  useEffect(
    () => () => {
      detailController.current?.abort();
      sendController.current?.abort();
      previewController.current?.abort();
    },
    [],
  );

  useEffect(() => {
    if (!workspaceId || !listReady) {
      return;
    }
    const timer = window.setTimeout(() => composerRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [listReady, workspaceId]);

  // Keep the composer compact by default and let it grow with multi-line drafts.
  useEffect(() => {
    if (view !== 'chat') {
      return;
    }
    const element = composerRef.current;
    if (!element) {
      return;
    }
    element.style.height = 'auto';
    const height = Math.min(Math.max(element.scrollHeight, 24), 160);
    element.style.height = `${height}px`;
  }, [draft, view]);

  const closePreview = useCallback((restoreFocus = true) => {
    previewSeq.current += 1;
    previewController.current?.abort();
    previewController.current = null;
    setPreview((current) => (current.status === 'closed' ? current : { status: 'closed' }));
    const target = previewReturnFocus.current;
    previewReturnFocus.current = null;
    if (restoreFocus && target?.isConnected) {
      window.setTimeout(() => target.focus(), 0);
    }
  }, []);

  const closeHistory = useCallback(() => {
    setHistoryOpen(false);
    window.setTimeout(() => historyToggleRef.current?.focus(), 0);
  }, []);

  function closeDirectoryPicker() {
    setDirectoryPicker(null);
    setRebindError('');
    window.setTimeout(() => workdirRef.current?.focus(), 0);
  }

  function openDirectoryPicker() {
    if (active) {
      if (!directoryEditable) {
        return;
      }
      setRebindError('');
      setDirectoryPicker({
        mode: 'rebind',
        conversationId: active.id,
        path: active.directory ?? '',
      });
    } else {
      setRebindError('');
      setDirectoryPicker({ mode: 'new' });
    }
    if (!wide) setHistoryOpen(false);
  }

  function openRebindDirectory(id: string) {
    if (id === activeId) {
      if (!active || !directoryEditable) {
        return;
      }
      setRebindError('');
      setDirectoryPicker({
        mode: 'rebind',
        conversationId: id,
        path: active.directory ?? '',
      });
    } else {
      const item = summaries.find((entry) => entry.id === id);
      if (!item || item.kind === 'personal_app_build') {
        return;
      }
      setRebindError('');
      setDirectoryPicker({
        mode: 'rebind',
        conversationId: id,
        path: item.directory ?? '',
      });
    }
    if (!wide) setHistoryOpen(false);
  }

  async function selectDirectory(path: string) {
    const picker = directoryPicker;
    if (!picker || rebindBusy) {
      return;
    }
    if (picker.mode === 'new') {
      if (path !== newDirectory) {
        setNewDirectory(path);
        // The directory is part of the create hash, so a retry must mint a
        // new idempotency key instead of replaying the old selection.
        pendingSend.current = null;
      }
      closeDirectoryPicker();
      return;
    }
    if (!workspaceId) {
      return;
    }
    const conversationId = picker.conversationId;
    // A turn may have started while the picker was open; the server also
    // rejects this with 409, but keep the UI from offering it.
    if (conversationId === activeId && !directoryEditable) {
      return;
    }
    setRebindBusy(true);
    setRebindError('');
    try {
      await api.updateXunxingConversation(token, orgId, workspaceId, conversationId, {
        directory: path,
      });
      setSummaries((current) =>
        current.map((item) => (item.id === conversationId ? { ...item, directory: path } : item)),
      );
      setActive((current) =>
        current && current.id === conversationId ? { ...current, directory: path } : current,
      );
      setListRevision((value) => value + 1);
      closeDirectoryPicker();
    } catch (error) {
      // Keep the picker open so the user can choose another directory.
      setRebindError(agentError(error, '无法更换目录，请稍后重试。'));
    } finally {
      setRebindBusy(false);
    }
  }

  function handleAppKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (preview.status !== 'closed') {
      event.preventDefault();
      closePreview();
    } else if (historyOpen && (narrow || historyRef.current?.contains(event.target as Node))) {
      event.preventDefault();
      closeHistory();
    }
  }

  useEffect(() => {
    if (!historyOpen || !focusHistoryOnOpen.current) {
      return;
    }
    focusHistoryOnOpen.current = false;
    const timer = window.setTimeout(() => {
      const element = historyRef.current;
      if (!element) {
        return;
      }
      // Prefer the selected conversation; only fall back to the first item.
      // A single comma selector would return the first DOM match instead.
      const target =
        element.querySelector<HTMLButtonElement>('.xunxing-history-item[data-active="true"]') ??
        element.querySelector<HTMLButtonElement>('.xunxing-history-item');
      (target ?? element).focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [historyOpen]);

  const messageCount = active?.messages.length ?? 0;
  useEffect(() => {
    followRef.current = true;
  }, [activeId]);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element || !followRef.current) {
      return;
    }
    element.scrollTop = element.scrollHeight;
  }, [activeId, artifactError, detailError, messageCount, runStatus, sendError, sending]);

  function handleThreadScroll() {
    const element = scrollRef.current;
    if (!element) {
      return;
    }
    followRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
  }

  function toggleHistory() {
    if (historyOpen) {
      closeHistory();
      return;
    }
    if (narrow) closePreview(false);
    focusHistoryOnOpen.current = true;
    setHistoryOpen(true);
  }

  function openPlans() {
    closePreview(false);
    programToOpen.current = null;
    setView('plans');
  }

  function backToChat() {
    setView('chat');
    window.setTimeout(() => composerRef.current?.focus(), 0);
  }

  function selectConversation(id: string) {
    if (id === activeIdRef.current) {
      if (narrow) {
        setHistoryOpen(false);
        window.setTimeout(() => composerRef.current?.focus(), 0);
      }
      return;
    }
    closePreview(false);
    autoOpenRef.current = false;
    navigationSeq.current += 1;
    programToOpen.current = null;
    activeIdRef.current = id;
    setActiveId(id);
    setDetailError('');
    setSendError('');
    setSendRetryable(false);
    setDraft('');
    resetImages();
    setDirectoryPicker(null);
    setRebindError('');
    setAppMode(false);
    setView('chat');
    if (!wide) setHistoryOpen(false);
    window.setTimeout(() => composerRef.current?.focus(), 0);
  }

  const resetImages = useCallback(() => {
    setDraftImages([]);
    setImageError('');
    uploadedImages.current.clear();
  }, []);

  const startNewConversation = useCallback(() => {
    setExampleBlocked(false);
    closePreview(false);
    autoOpenRef.current = false;
    navigationSeq.current += 1;
    programToOpen.current = null;
    activeIdRef.current = null;
    detailSeq.current += 1;
    detailController.current?.abort();
    setActiveId(null);
    setActive(null);
    setDetailLoading(false);
    setDetailError('');
    setSendError('');
    setSendRetryable(false);
    setDraft('');
    resetImages();
    pendingSend.current = null;
    setNewDirectory('');
    setDirectoryPicker(null);
    setRebindError('');
    setAppMode(false);
    setView('chat');
    if (!wide) setHistoryOpen(false);
    window.setTimeout(() => composerRef.current?.focus(), 0);
  }, [closePreview, resetImages, wide]);

  // My Apps can open the builder before this window mounts or while it shows an older project.
  useEffect(() => {
    if (
      !builderRequested ||
      !listReady ||
      sending ||
      !useDesktopStore.getState().xunxingBuildRequested
    )
      return;
    useDesktopStore.setState({ xunxingBuildRequested: false });
    startNewConversation();
    setAppMode(true);
  }, [builderRequested, listReady, sending, startNewConversation]);

  useEffect(() => {
    if (!example || !listReady || useDesktopStore.getState().xunxingExample !== example) return;
    useDesktopStore.setState({ xunxingExample: null });
    if (sending || draft || draftImages.length || newDirectory || directoryPicker || rebindBusy) {
      setView('chat');
      setExampleBlocked(true);
      return;
    }
    startNewConversation();
    setAppMode(example.build);
    setDraft(example.text);
  }, [
    example,
    listReady,
    sending,
    draft,
    draftImages.length,
    newDirectory,
    directoryPicker,
    rebindBusy,
    startNewConversation,
  ]);

  function addImages(files: File[]) {
    if (sendingRef.current || files.length === 0) return;
    const error = draftImageError(draftImages, files);
    setImageError(error);
    if (!error) {
      setDraftImages((current) => [
        ...current,
        ...files.map((file) => createDraftImage(file, supportsImageAssets ? 'asset' : null)),
      ]);
    }
  }

  function pasteImages(event: ReactClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.files ?? []);
    if (!files.length) {
      for (const item of Array.from(event.clipboardData.items ?? [])) {
        if (!item.type.startsWith('image/')) continue;
        const image = item.getAsFile();
        if (image) files.push(image);
      }
    }
    const images = files.filter((file) => file.type.startsWith('image/'));
    if (!images.length) return;
    if (!event.clipboardData.getData('text/plain')) event.preventDefault();
    addImages(images);
  }

  async function submit() {
    const message = draft.trim();
    const token = getAccountToken();
    if (!message || !workspaceId || !token || sendingRef.current || blockedImages) {
      return;
    }
    const activeConversationId = activeIdRef.current;
    const previous = pendingSend.current;
    // An app build starts a new conversation and can run alongside this one.
    if (!appMode && runActive) {
      return;
    }
    if (Array.from(message).length > MAX_MESSAGE_CODE_POINTS) {
      setSendError(MESSAGE_TOO_LONG);
      setSendRetryable(false);
      return;
    }

    const submittedDraft = draft;
    const submittedImages = draftImages;
    const imageKey = submittedImages.map(({ path, purpose }) => `${path}:${purpose}`).join(',');
    const conversationId = appMode ? null : activeConversationId;
    const navigation = navigationSeq.current;
    const idempotencyKey =
      previous &&
      previous.message === message &&
      previous.conversationId === conversationId &&
      previous.app === appMode &&
      previous.imageKey === imageKey
        ? previous.key
        : newId();

    pendingSend.current = { key: idempotencyKey, message, conversationId, app: appMode, imageKey };
    sendingRef.current = true;
    followRef.current = true;
    setSending(true);
    setSendError('');
    setSendRetryable(false);

    const controller = new AbortController();
    sendController.current?.abort();
    sendController.current = controller;

    const sendMessage = (id: string | null, images?: ApiXunxingImageInput[]) =>
      id
        ? api.sendXunxingMessage(
            token,
            orgId,
            workspaceId,
            id,
            message,
            idempotencyKey,
            controller.signal,
            images,
          )
        : api.startXunxingConversation(
            token,
            orgId,
            workspaceId,
            message,
            newDirectory,
            idempotencyKey,
            controller.signal,
            images,
          );

    let uploading = submittedImages.length > 0;
    try {
      const images: ApiXunxingImageInput[] = [];
      for (const { file, path, name, purpose } of submittedImages) {
        let sha256 = uploadedImages.current.get(path);
        if (!sha256) {
          sha256 = await imageDigest(file);
          await api.uploadWorkspaceFile(token, orgId, workspaceId, path, file, controller.signal);
          if (navigationSeq.current === navigation) uploadedImages.current.set(path, sha256);
        }
        images.push(
          purpose === 'reference'
            ? { path, name, purpose, sha256, modelReadConsent: true }
            : { path, name, purpose: 'asset', sha256 },
        );
      }
      uploading = false;
      const imagePayload = images.length ? images : undefined;
      const result = appMode
        ? await api.startXunxingPersonalAppBuild(
            token,
            orgId,
            workspaceId,
            message,
            idempotencyKey,
            controller.signal,
            imagePayload,
          )
        : await sendMessage(conversationId, imagePayload);
      if (controller.signal.aborted) {
        return;
      }
      pendingSend.current = null;
      const resultId = result.conversationId;
      if (!conversationId) {
        // The create input already consumed the pending directory.
        setNewDirectory('');
      }
      setSummaries((current) => withSummary(current, resultId, message));
      setListRevision((value) => value + 1);
      if (appMode) {
        setAppMode(false);
      }
      if (navigationSeq.current !== navigation) {
        return;
      }
      programToOpen.current = { conversationId: resultId, runId: result.runId };
      // 发送期间用户可能继续输入，成功时只清空发起这次发送的草稿。
      setDraft((current) => (current === submittedDraft ? '' : current));
      resetImages();
      if (!conversationId) {
        autoOpenRef.current = false;
        activeIdRef.current = resultId;
        setActiveId(resultId);
        setActive(null);
      } else {
        await loadConversation(resultId, { quiet: true });
      }
    } catch (error) {
      const unauthorized = error instanceof ApiError && error.status === 401;
      if (unauthorized && !controller.signal.aborted && getAccountToken() === token) {
        await useSessionStore.getState().renewBrowserSession();
      }
      if (controller.signal.aborted) {
        return;
      }
      if (navigationSeq.current === navigation) {
        const ambiguous =
          error instanceof ApiError &&
          (error.status === 0 || error.status === 502 || error.status === 504);
        const latestToken = getAccountToken();
        const restored = unauthorized && !!latestToken && latestToken !== token;
        if (!ambiguous && !unauthorized) {
          // Other definite rejections start a fresh idempotent request.
          pendingSend.current = null;
        }
        followRef.current = true;
        setSendError(
          restored
            ? '登录状态已恢复，可以重试发送。'
            : uploading && !unauthorized
              ? '图片上传失败，图片和消息已保留，请重试。'
              : agentError(error, '消息发送失败，请稍后重试。'),
        );
        setSendRetryable(ambiguous || restored || (uploading && !unauthorized));
        if (!uploading && error instanceof ApiError && error.status === 409 && conversationId) {
          // 已有运行在处理该对话，刷新一次详情让用户看到当前状态。
          void loadConversation(conversationId, { quiet: true });
        }
      }
    } finally {
      if (sendController.current === controller) {
        sendController.current = null;
      }
      sendingRef.current = false;
      setSending(false);
    }
  }

  function reusePrompt(prompt: string) {
    // Keep anything the user has already typed: reuse only fills an empty
    // composer and never sends until the user submits.
    if (draft.trim()) {
      return;
    }
    setDraft(prompt);
    window.setTimeout(() => composerRef.current?.focus(), 0);
  }

  function handleComposerKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey) {
      return;
    }
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      return;
    }
    if (sending || (!appMode && runActive) || !draft.trim() || blockedImages) {
      return;
    }
    event.preventDefault();
    void submit();
  }

  async function openPreview(path: string, image?: ApiXunxingImage) {
    if (!workspaceId) {
      return;
    }
    const focused = document.activeElement;
    if (preview.status === 'closed') {
      previewReturnFocus.current = focused instanceof HTMLElement ? focused : null;
    }
    previewController.current?.abort();
    const controller = new AbortController();
    previewController.current = controller;
    const seq = ++previewSeq.current;
    setArtifactError('');
    setPreview({ status: 'loading', path, image });
    window.setTimeout(() => previewCloseRef.current?.focus(), 0);
    try {
      const blob = await api.downloadWorkspaceFile(
        token,
        orgId,
        workspaceId,
        path,
        controller.signal,
      );
      if (controller.signal.aborted || seq !== previewSeq.current) {
        return;
      }
      const content = image ? await imageDigest(blob) : await readBlobText(blob);
      if (controller.signal.aborted || seq !== previewSeq.current) {
        return;
      }
      if (!image) {
        setPreview({ status: 'ready', path, text: content });
      } else if (content !== image.sha256) {
        setPreview({ status: 'error', path, image, error: '工作区中的图片已变更，无法预览原图。' });
      } else {
        const type = path.endsWith('.png') ? 'image/png' : 'image/jpeg';
        setPreview({ status: 'image', path, image, blob: blob.slice(0, blob.size, type) });
      }
    } catch (error) {
      if (controller.signal.aborted || seq !== previewSeq.current) {
        return;
      }
      setPreview({ status: 'error', path, image, error: formatArtifactError(error) });
    } finally {
      if (previewController.current === controller) {
        previewController.current = null;
      }
    }
  }

  async function handleArtifact(path: string, mode: 'open' | 'download') {
    if (mode === 'open') {
      await openPreview(path);
      return;
    }

    const key = `${mode}:${path}`;
    if (!workspaceId || artifactBusy.current.has(key)) {
      return;
    }
    artifactBusy.current.add(key);
    setArtifactAction(key);
    setArtifactError('');
    try {
      const blob = await api.downloadWorkspaceFile(
        token,
        orgId,
        workspaceId,
        path,
        new AbortController().signal,
      );
      if (typeof URL.createObjectURL !== 'function') {
        setArtifactError('当前环境无法下载产物。');
        return;
      }
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = artifactName(path);
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => {
        if (typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(url);
        }
      }, 30_000);
    } catch (error) {
      followRef.current = true;
      setArtifactError(formatArtifactError(error));
    } finally {
      artifactBusy.current.delete(key);
      setArtifactAction((current) => (current === key ? '' : current));
    }
  }

  function renderMessage(message: ApiXunxingMessage) {
    return (
      <MessageItem
        key={message.id}
        message={message}
        previewableBuild={previewableBuilds.has(message.id)}
        onOpenBuild={(id) => {
          selectConversation(id);
          setListRevision((value) => value + 1);
        }}
        onOpenPlans={openPlans}
        onOpenImage={(image) => void openPreview(image.path, image)}
        programAppId={appBuildConversation ? active?.appId : undefined}
        programTitle={active?.title ?? ''}
        artifactAction={artifactAction}
        onArtifact={handleArtifact}
      />
    );
  }

  const busy = workspaceState.status === 'loading' || listLoading || sending;
  const workdirPath = active ? (active.directory ?? '') : newDirectory;
  const workdirLabel = appBuildConversation
    ? '个人应用项目'
    : active
      ? `工作目录：${workdirPath || '工作区根目录'}`
      : `工作目录：${directoryName(workdirPath)}`;
  const workdirTitle = appBuildConversation
    ? '个人应用项目由平台管理目录'
    : workdirPath || '工作区根目录';
  const workdirDisabled = !!active && !directoryEditable;

  return (
    <section
      ref={appRef}
      className="xunxing-app"
      aria-label="七曜巡星"
      aria-busy={busy || undefined}
      onKeyDown={handleAppKeyDown}
    >
      {workspaceState.status === 'ready' && view === 'chat' ? (
        <header className="xunxing-topbar">
          <div className="xunxing-topbar-lead">
            {!wide ? (
              <>
                <button
                  ref={historyToggleRef}
                  type="button"
                  className="xunxing-icon-button"
                  aria-label="对话历史"
                  title="对话历史"
                  aria-expanded={historyOpen}
                  aria-controls={historyOpen ? historyId : undefined}
                  onClick={toggleHistory}
                >
                  <History size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="xunxing-icon-button"
                  aria-label="新建会话"
                  title="新建会话"
                  onClick={startNewConversation}
                  disabled={sending}
                >
                  <MessageSquarePlus size={16} aria-hidden="true" />
                </button>
              </>
            ) : null}
            <h2 className="xunxing-conversation-title" title={active?.title}>
              {active?.title || '新对话'}
            </h2>
          </div>
        </header>
      ) : null}

      {workspaceState.status === 'loading' ? (
        <div className="xunxing-state" data-state="loading" role="status">
          <LoaderCircle size={24} className="spin" aria-hidden="true" />
          <strong>正在连接巡星…</strong>
        </div>
      ) : workspaceState.status === 'error' ? (
        <div className="xunxing-state" data-state="error" role="alert">
          <CircleAlert size={24} strokeWidth={1.5} aria-hidden="true" />
          <strong>巡星暂时不可用</strong>
          <p>{workspaceState.error}</p>
          <button
            type="button"
            onClick={() => {
              setWorkspaceState({ status: 'loading' });
              setRevision((value) => value + 1);
            }}
          >
            重试
          </button>
        </div>
      ) : view === 'chat' ? (
        <div
          className="xunxing-chat"
          data-history={historyOpen || undefined}
          data-artifacts={preview.status !== 'closed' || undefined}
        >
          {narrow && historyOpen ? (
            <button
              type="button"
              className="xunxing-history-backdrop"
              aria-label="关闭会话栏"
              onClick={closeHistory}
            />
          ) : null}
          {historyOpen ? (
            <XunxingSidebar
              ref={historyRef}
              id={historyId}
              aria-label="对话历史"
              tabIndex={-1}
              activeId={activeId}
              items={summaries}
              archived={archived}
              archivedLoading={archivedLoading}
              busy={busy || rowAction !== null}
              error={rowError || listError}
              narrow={!wide}
              userName={userName}
              currentDirectory={active ? (active.directory ?? '') : newDirectory}
              directoryEditable={directoryEditable}
              onNew={startNewConversation}
              onSelect={selectConversation}
              onArchive={(id) => void archiveConversation(id)}
              onUnarchive={(id) => void unarchiveConversation(id)}
              onDelete={(id) => void deleteConversation(id)}
              onChangeDirectory={openRebindDirectory}
              onLoadArchived={() => void loadArchived()}
              onOpenCurrentDirectory={
                directoryControlEnabled && workspaceId ? openDirectoryPicker : undefined
              }
              onRetry={() => setListRevision((value) => value + 1)}
              onClose={closeHistory}
            />
          ) : null}

          <section
            className="xunxing-thread"
            aria-label="当前对话"
            inert={narrow && historyOpen ? true : undefined}
          >
            <div
              className="xunxing-thread-scroll"
              ref={scrollRef}
              aria-live="polite"
              onScroll={handleThreadScroll}
            >
              <div className="xunxing-thread-column">
                {detailLoading && !active ? (
                  <div className="xunxing-thread-state" role="status">
                    <LoaderCircle size={18} className="spin" aria-hidden="true" />
                    <span>正在读取对话…</span>
                  </div>
                ) : detailError && !active ? (
                  <div className="xunxing-thread-state" data-tone="error" role="alert">
                    <CircleAlert size={20} strokeWidth={1.5} aria-hidden="true" />
                    <span>{detailError}</span>
                    {activeId ? (
                      <button type="button" onClick={() => void loadConversation(activeId)}>
                        重试
                      </button>
                    ) : null}
                  </div>
                ) : !active ? (
                  <div className="xunxing-new-state">
                    <span className="xunxing-orbit" aria-hidden="true">
                      <Orbit size={30} strokeWidth={1.4} />
                    </span>
                    <h2>{appMode ? '描述想做的个人应用' : '想完成什么？'}</h2>
                  </div>
                ) : (
                  groupTranscript(transcript ?? []).map((entry) =>
                    Array.isArray(entry) ? (
                      <details key={entry[0]!.id} className="xunxing-activity">
                        <summary>执行记录（{entry.length}）</summary>
                        {entry.map(renderMessage)}
                      </details>
                    ) : (
                      renderMessage(entry)
                    ),
                  )
                )}
                {detailError && active ? (
                  <p className="xunxing-inline-error" role="alert">
                    {detailError}
                  </p>
                ) : null}
                {sending ? (
                  <div className="xunxing-run-status" data-status="running" role="status">
                    <span className="xunxing-pulse" aria-hidden="true" />
                    <span>正在发送消息…</span>
                  </div>
                ) : runStatus === 'queued' || runStatus === 'running' ? (
                  <div className="xunxing-run-status" data-status={runStatus} role="status">
                    <span className="xunxing-pulse" aria-hidden="true" />
                    <span className="xunxing-run-status-text">
                      <strong>{RUN_LABELS[runStatus]}</strong>
                      <span>
                        {runStatus === 'queued'
                          ? '巡星已排队，正在等待处理…'
                          : '巡星正在处理这条消息…'}
                      </span>
                    </span>
                  </div>
                ) : runStatus === 'failed' ? (
                  <div className="xunxing-run-status" data-status="failed" role="alert">
                    <CircleAlert size={16} strokeWidth={1.5} aria-hidden="true" />
                    <div>
                      <strong>本次运行失败</strong>
                      <p>{active?.latestRun?.error || '请稍后重试。'}</p>
                      {reusablePrompt !== null ? (
                        <button
                          type="button"
                          className="xunxing-run-reuse"
                          title={
                            draft.trim()
                              ? '先清空当前草稿，才能填回原输入'
                              : '填回本次运行的原输入，不会自动发送'
                          }
                          disabled={draft.trim().length > 0}
                          onClick={() => reusePrompt(reusablePrompt)}
                        >
                          重用原输入
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : runStatus === 'canceled' ? (
                  <div className="xunxing-run-status" data-status="canceled" role="status">
                    <span>本次运行已取消。</span>
                  </div>
                ) : null}
                {artifactError ? (
                  <p className="xunxing-notice" data-tone="error" role="alert">
                    {artifactError}
                  </p>
                ) : null}
                {sendError ? (
                  <div className="xunxing-notice" data-tone="error" role="alert">
                    <span>{sendError}</span>
                    {sendRetryable ? (
                      <button type="button" onClick={() => void submit()}>
                        重试发送
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          </section>

          <div className="xunxing-composer-dock" inert={narrow && historyOpen ? true : undefined}>
            {exampleBlocked && (
              <div className="xunxing-notice" role="status">
                <span>已保留当前会话。请先处理草稿或操作，再从「巡星演示」带入示例。</span>
                <button type="button" onClick={() => setExampleBlocked(false)}>
                  知道了
                </button>
              </div>
            )}
            {appMode ? (
              <div className="xunxing-app-mode" role="group" aria-label="制作个人应用">
                <AppWindow size={15} aria-hidden="true" />
                <p>
                  <strong>制作个人应用</strong>
                  <span>
                    描述想做的个人应用。提交后巡星会生成可保存数据的应用，检查通过后可以从桌面打开。
                  </span>
                </p>
                <button
                  type="button"
                  className="xunxing-icon-button"
                  aria-label="退出制作应用"
                  title="退出制作应用"
                  onClick={() => {
                    setAppMode(false);
                    composerRef.current?.focus();
                  }}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            ) : null}
            {listReady ? (
              <>
                <button
                  ref={workdirRef}
                  type="button"
                  className="xunxing-workdir"
                  aria-label={workdirLabel}
                  title={workdirTitle}
                  disabled={workdirDisabled}
                  onClick={openDirectoryPicker}
                >
                  <Folder size={13} aria-hidden="true" />
                  <span>{workdirLabel}</span>
                </button>
                {draftImages.length > 0 ? (
                  <div className="xunxing-image-draft">
                    <ul aria-label="待发送图片">
                      {draftImages.map((image) => (
                        <li key={image.path}>
                          <XunxingImagePreview image={image.file} name={image.name} />
                          <div>
                            <span title={image.name}>{image.name}</span>
                            <select
                              aria-label={`${image.name} 的用途`}
                              value={image.purpose ?? ''}
                              disabled={sending}
                              onChange={(event) => {
                                const selected = event.currentTarget.value;
                                const purpose =
                                  selected === 'reference' ||
                                  (selected === 'asset' && supportsImageAssets)
                                    ? selected
                                    : null;
                                setDraftImages((current) =>
                                  current.map((item) =>
                                    item.path === image.path ? { ...item, purpose } : item,
                                  ),
                                );
                              }}
                            >
                              <option value="">选择用途</option>
                              {supportsImageAssets || image.purpose === 'asset' ? (
                                <option value="asset" disabled={!supportsImageAssets}>
                                  {IMAGE_PURPOSE_LABELS.asset}
                                </option>
                              ) : null}
                              <option value="reference">{IMAGE_PURPOSE_LABELS.reference}</option>
                            </select>
                          </div>
                          <button
                            type="button"
                            className="xunxing-icon-button"
                            aria-label={`移除图片 ${image.name}`}
                            title="移除图片"
                            disabled={sending}
                            onClick={() => {
                              uploadedImages.current.delete(image.path);
                              setDraftImages((current) =>
                                current.filter((item) => item.path !== image.path),
                              );
                              setImageError('');
                            }}
                          >
                            <X size={14} aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                    {blockedImages ? <p>请为每张图片选择用途，或移除该图片。</p> : null}
                    <p>
                      选择「模型读图」并发送后，图片将由当前配置的七曜官方模型处理，可能按次计费。
                      {supportsImageAssets ? '「网页素材」保存在工作区，可嵌入网页。' : ''}
                    </p>
                  </div>
                ) : null}
                {imageError ? (
                  <p className="xunxing-inline-error" role="alert">
                    {imageError}
                  </p>
                ) : null}
                <form
                  className="xunxing-composer"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void submit();
                  }}
                >
                  <input
                    ref={imagePickerRef}
                    type="file"
                    accept={XUNXING_IMAGE_TYPES}
                    aria-label="选择图片"
                    multiple
                    hidden
                    disabled={sending}
                    onChange={(event) => {
                      addImages(Array.from(event.currentTarget.files ?? []));
                      event.currentTarget.value = '';
                    }}
                  />
                  <button
                    type="button"
                    className="xunxing-icon-button xunxing-add-image"
                    aria-label="添加图片"
                    title="添加或粘贴图片（PNG / JPEG）"
                    disabled={sending}
                    onClick={() => imagePickerRef.current?.click()}
                  >
                    <ImagePlus size={16} aria-hidden="true" />
                  </button>
                  <textarea
                    ref={composerRef}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={handleComposerKeyDown}
                    onPaste={pasteImages}
                    placeholder={
                      appMode
                        ? APP_BUILD_PLACEHOLDER
                        : runActive
                          ? '可先写下一条消息…'
                          : appBuildConversation
                            ? '描述要修改的内容…'
                            : '描述想完成的事…'
                    }
                    aria-label="消息"
                    rows={1}
                    spellCheck={false}
                  />
                  <button
                    type="submit"
                    className="xunxing-send"
                    aria-label="发送消息"
                    title={appMode ? '提交个人应用构建' : '发送消息'}
                    disabled={sending || (!appMode && runActive) || !draft.trim() || blockedImages}
                  >
                    {sending ? (
                      <LoaderCircle size={15} className="spin" aria-hidden="true" />
                    ) : (
                      <SendHorizontal size={15} aria-hidden="true" />
                    )}
                  </button>
                </form>
              </>
            ) : (
              <div className="xunxing-composer-loading" role="status">
                <LoaderCircle size={14} className="spin" aria-hidden="true" />
                正在读取对话…
              </div>
            )}
            {directoryPicker && workspaceId ? (
              <XunxingDirectoryPicker
                token={token}
                orgId={orgId}
                workspaceId={workspaceId}
                initialPath={directoryPicker.mode === 'new' ? newDirectory : directoryPicker.path}
                error={rebindError || undefined}
                busy={rebindBusy}
                onSelect={(path) => void selectDirectory(path)}
                onClose={closeDirectoryPicker}
              />
            ) : null}
          </div>
          {preview.status !== 'closed' ? (
            <div
              className="xunxing-artifacts-pane"
              inert={narrow && historyOpen ? true : undefined}
            >
              <section
                className="xunxing-preview"
                role="region"
                aria-label={`文件预览 ${preview.image?.name || artifactName(preview.path)}`}
              >
                <header className="xunxing-preview-head">
                  <div className="xunxing-preview-title">
                    <FileText size={15} aria-hidden="true" />
                    <strong title={preview.path}>
                      {preview.image?.name || artifactName(preview.path)}
                    </strong>
                  </div>
                  <div className="xunxing-preview-actions">
                    {!preview.image ? (
                      <button
                        type="button"
                        className="xunxing-icon-button"
                        aria-label="下载完整文件"
                        title="下载完整文件"
                        disabled={artifactAction === `download:${preview.path}`}
                        onClick={() => void handleArtifact(preview.path, 'download')}
                      >
                        {artifactAction === `download:${preview.path}` ? (
                          <LoaderCircle size={15} className="spin" aria-hidden="true" />
                        ) : (
                          <Download size={15} aria-hidden="true" />
                        )}
                      </button>
                    ) : null}
                    <button
                      ref={previewCloseRef}
                      type="button"
                      className="xunxing-icon-button"
                      aria-label="关闭预览"
                      title="关闭预览"
                      onClick={() => closePreview()}
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>
                </header>
                <div className="xunxing-preview-body">
                  {preview.status === 'loading' ? (
                    <div className="xunxing-preview-state" role="status">
                      <LoaderCircle size={18} className="spin" aria-hidden="true" />
                      <span>正在读取文件…</span>
                    </div>
                  ) : preview.status === 'error' ? (
                    <div className="xunxing-preview-state" data-tone="error" role="alert">
                      <CircleAlert size={20} strokeWidth={1.5} aria-hidden="true" />
                      <span>{preview.error}</span>
                      <button
                        type="button"
                        onClick={() => void openPreview(preview.path, preview.image)}
                      >
                        重试
                      </button>
                    </div>
                  ) : preview.status === 'image' ? (
                    <div className="xunxing-image-preview">
                      <XunxingImagePreview
                        image={preview.blob}
                        name={preview.image?.name || artifactName(preview.path)}
                      />
                    </div>
                  ) : isMarkdownPath(preview.path) ? (
                    <XunxingMarkdown source={preview.text} />
                  ) : (
                    <pre className="xunxing-preview-plain">{preview.text}</pre>
                  )}
                </div>
              </section>
            </div>
          ) : null}
        </div>
      ) : (
        <XunxingPlansPanel
          token={token}
          orgId={orgId}
          userId={userId}
          workspaceId={workspaceState.workspace.id}
          onBack={backToChat}
        />
      )}
    </section>
  );
}

function queuedBuildConversation(message: ApiXunxingMessage): string | null {
  if (message.role !== 'tool' || message.tool !== 'build_personal_app') return null;
  try {
    const receipt = JSON.parse(message.content);
    if (
      receipt?.status === 'queued' &&
      typeof receipt.conversationId === 'string' &&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(receipt.conversationId)
    ) {
      return receipt.conversationId;
    }
  } catch {
    // Failed tool observations may contain a human-readable reason.
  }
  return null;
}

function personalAppReceipt(
  message: ApiXunxingMessage,
):
  | { operation: 'request_delete'; target: { appId: string; title: string } }
  | { operation: 'publish' | 'open' | 'publish_and_open' | 'preview'; target: PersonalAppLaunch }
  | null {
  if (message.role !== 'tool' || message.tool !== 'manage_personal_app' || !message.runId)
    return null;
  try {
    const { operation, appId, versionId, versionNumber, title } = JSON.parse(message.content);
    const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
    if (
      typeof appId !== 'string' ||
      !uuid.test(appId) ||
      typeof title !== 'string' ||
      !title.trim()
    )
      return null;
    if (operation === 'request_delete') return { operation, target: { appId, title } };
    if (
      ['publish', 'open', 'publish_and_open', 'preview'].includes(operation) &&
      typeof versionId === 'string' &&
      uuid.test(versionId) &&
      Number.isSafeInteger(versionNumber) &&
      versionNumber > 0
    ) {
      return {
        operation,
        target: { appId, versionId, versionNumber, title, preview: operation === 'preview' },
      };
    }
  } catch {
    // Failed tool observations do not authorize desktop actions.
  }
  return null;
}

function isPlanReceipt(message: ApiXunxingMessage): boolean {
  return (
    message.role === 'tool' &&
    message.tool === 'list_plans_and_runs' &&
    message.content === '已读取当前工作区的计划与运行。'
  );
}

function groupTranscript(messages: ApiXunxingMessage[]) {
  const entries: (ApiXunxingMessage | ApiXunxingMessage[])[] = [];
  for (const message of messages) {
    if (
      message.role !== 'tool' ||
      message.artifactPath ||
      isPlanReceipt(message) ||
      personalAppReceipt(message) ||
      queuedBuildConversation(message)
    ) {
      entries.push(message);
      continue;
    }
    const previous = entries.at(-1);
    if (Array.isArray(previous) && previous[0]?.runId === message.runId) {
      previous.push(message);
    } else {
      entries.push([message]);
    }
  }
  return entries;
}

function MessageItem({
  message,
  previewableBuild,
  onOpenBuild,
  onOpenPlans,
  onOpenImage,
  programAppId,
  programTitle,
  artifactAction,
  onArtifact,
}: {
  message: ApiXunxingMessage;
  previewableBuild: boolean;
  onOpenBuild: (id: string) => void;
  onOpenPlans: () => void;
  onOpenImage: (image: ApiXunxingImage) => void;
  programAppId?: string;
  programTitle: string;
  artifactAction: string;
  onArtifact: (path: string, mode: 'open' | 'download') => Promise<void>;
}) {
  const [toolOpen, setToolOpen] = useState(false);
  const artifactPath = message.artifactPath;
  const artifact = artifactPath ? artifactName(artifactPath) : '';
  const buildConversationId = queuedBuildConversation(message);
  const appReceipt = personalAppReceipt(message);
  const isTool = message.role === 'tool';
  const engineTool = isTool && message.tool ? ENGINE_TOOL_LABELS.get(message.tool) : undefined;
  const engineOutcome = engineTool ? ENGINE_RECEIPT_OUTCOMES.get(message.content) : undefined;
  const EngineReceiptIcon = engineOutcome?.tone === 'warning' ? CircleAlert : engineTool?.icon;
  const publishedApp = message.content === ENGINE_FIRST_RELEASE && programAppId;
  const completedProgram = isProgramCompletion(message.content);
  const programVersionId = completedProgram && programAppId ? message.runId : undefined;
  const label =
    message.role === 'user' ? '你' : isTool ? `工具 · ${message.tool || '工作区工具'}` : '巡星';

  return (
    <article
      className="xunxing-message"
      data-role={message.role}
      aria-label={isTool ? undefined : label}
    >
      {appReceipt?.operation === 'request_delete' ? (
        <button
          type="button"
          className="xunxing-build-result-action"
          onClick={() => useDesktopStore.getState().requestPersonalAppDeletion(appReceipt.target)}
        >
          查看《{appReceipt.target.title}》删除确认
        </button>
      ) : appReceipt ? (
        <button
          type="button"
          className="xunxing-build-result-action"
          onClick={() => void openPersonalAppReceipt(appReceipt.target)}
        >
          {appReceipt.target.preview ? '预览' : '打开'}《{appReceipt.target.title}》v
          {appReceipt.target.versionNumber}
          <ArrowUpRight size={15} aria-hidden="true" />
        </button>
      ) : isPlanReceipt(message) ? (
        <button type="button" className="xunxing-build-result-action" onClick={onOpenPlans}>
          查看计划详情
          <ArrowUpRight size={15} aria-hidden="true" />
        </button>
      ) : buildConversationId ? (
        <button
          type="button"
          className="xunxing-build-result-action"
          onClick={() => onOpenBuild(buildConversationId)}
        >
          查看应用制作进度
          <ArrowUpRight size={15} aria-hidden="true" />
        </button>
      ) : engineTool && EngineReceiptIcon ? (
        <div className="xunxing-engine-receipt" data-tone={engineOutcome?.tone}>
          <span className="xunxing-engine-receipt-icon" aria-hidden="true">
            <EngineReceiptIcon size={16} strokeWidth={1.7} />
          </span>
          <div className="xunxing-engine-receipt-copy">
            <strong>{engineTool.label}</strong>
            <p>{engineOutcome?.text ?? message.content}</p>
          </div>
        </div>
      ) : isTool ? (
        <>
          <button
            type="button"
            className="xunxing-tool-toggle"
            aria-expanded={toolOpen}
            onClick={() => setToolOpen((open) => !open)}
          >
            {label}
          </button>
          {toolOpen ? <div className="xunxing-tool-body">{message.content}</div> : null}
        </>
      ) : previewableBuild ? (
        <div className="xunxing-build-result">
          <span className="xunxing-build-result-icon" aria-hidden="true">
            <AppWindow size={20} strokeWidth={1.7} />
          </span>
          <div className="xunxing-build-result-copy">
            <strong>
              {publishedApp
                ? '应用已发布到桌面'
                : completedProgram
                  ? '程序启动检查通过，可以预览'
                  : '草稿已校验，可以预览'}
            </strong>
            <p>
              {publishedApp
                ? '双击桌面图标即可打开。'
                : programVersionId
                  ? '在 WebOS 窗口预览本次网页。'
                  : '可以在启动台的「我的应用」中预览。'}
            </p>
            {completedProgram &&
            draftCompletion(message.content).length > ENGINE_PROGRAM_COMPLETE.length ? (
              <p>{draftCompletion(message.content).slice(ENGINE_PROGRAM_COMPLETE.length).trim()}</p>
            ) : null}
          </div>
          <button
            type="button"
            className="xunxing-build-result-action"
            onClick={() => {
              if (publishedApp) {
                void launchApp(`personal-app:${publishedApp}`);
              } else if (programAppId && programVersionId) {
                openProgramPreview(programAppId, programVersionId, programTitle);
              } else {
                void launchApp('system-personal-apps');
              }
            }}
          >
            {publishedApp ? '打开应用' : programVersionId ? '预览网页' : '打开我的应用'}
            <ArrowUpRight size={15} aria-hidden="true" />
          </button>
        </div>
      ) : message.role === 'assistant' ? (
        <XunxingMarkdown source={message.content} />
      ) : (
        <div className="xunxing-user-text">{message.content}</div>
      )}
      {message.role === 'user' && message.images?.length ? (
        <ul className="xunxing-sent-images" aria-label="消息图片">
          {message.images.map((image) => (
            <li key={image.path}>
              <button
                type="button"
                className="xunxing-build-result-action"
                aria-label={`预览图片 ${image.name}`}
                onClick={() => onOpenImage(image)}
              >
                <Eye size={14} aria-hidden="true" />
                <span>{image.name}</span>
                <small>{IMAGE_PURPOSE_LABELS[image.purpose]}</small>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {artifactPath ? (
        <div className="xunxing-artifact">
          <span className="xunxing-artifact-icon" aria-hidden="true">
            <FileText size={15} />
          </span>
          <span className="xunxing-artifact-name" title={artifactPath}>
            {artifact}
          </span>
          <div className="xunxing-artifact-actions">
            <button
              type="button"
              className="xunxing-artifact-action"
              aria-label={`打开产物 ${artifact}`}
              title="查看"
              onClick={() => void onArtifact(artifactPath, 'open')}
            >
              <Eye size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="xunxing-artifact-action"
              disabled={artifactAction === `download:${artifactPath}`}
              aria-label={`下载产物 ${artifact}`}
              title="下载"
              onClick={() => void onArtifact(artifactPath, 'download')}
            >
              {artifactAction === `download:${artifactPath}` ? (
                <LoaderCircle size={15} className="spin" aria-hidden="true" />
              ) : (
                <Download size={15} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      ) : null}
    </article>
  );
}

function XunxingPlansPanel({
  token,
  orgId,
  userId,
  workspaceId,
  onBack,
}: {
  token: string;
  orgId: string;
  userId: string;
  workspaceId: string;
  onBack: () => void;
}) {
  const scope = useMemo<AgentScope>(
    () => ({ orgId, userId, workspaceId }),
    [orgId, userId, workspaceId],
  );
  const [revision, setRevision] = useState(0);
  const [load, setLoad] = useState<PlansLoad>();
  const [busySkill, setBusySkill] = useState<ApiCloudAgentSkill | null>(null);
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<PendingRuns>({});
  const submitting = useRef<ApiCloudAgentSkill | null>(null);
  const operation = useRef<AbortController | null>(null);
  const feedbackRef = useRef<HTMLParagraphElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const intents = useMemo(() => {
    const map = new Map<ApiCloudAgentSkill, ManualRunIntentController>();
    for (const skill of MANUAL_SKILLS) {
      map.set(skill, createManualRunIntent({ orgId, userId, workspaceId, skill }));
    }
    return map;
  }, [orgId, userId, workspaceId]);
  const intentsFor = useCallback(
    (skill: ApiCloudAgentSkill): ManualRunIntentController =>
      intents.get(skill) as ManualRunIntentController,
    [intents],
  );

  useEffect(() => {
    backRef.current?.focus();
  }, []);

  useEffect(() => {
    if (actionError) feedbackRef.current?.focus();
  }, [actionError]);

  // Fence explicit actions when the selected owner/workspace changes or the
  // panel unmounts; late responses must not update another scope's UI.
  useEffect(() => () => operation.current?.abort(), [orgId, userId, workspaceId]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const [plans, runs] = await Promise.all([
          api.listCloudAgentPlans(token, orgId, workspaceId, controller.signal),
          api.listCloudAgentRuns(token, orgId, workspaceId, controller.signal, RUN_LIMIT),
        ]);
        if (controller.signal.aborted) return;
        // Read-only adoption: a matching accepted manual run (any terminal or
        // active status) clears this tab's key. No POST is ever issued here.
        const adopted: string[] = [];
        const nextPending: PendingRuns = {};
        for (const skill of MANUAL_SKILLS) {
          const intent = intentsFor(skill).read();
          if (!intent) continue;
          const found = findIntentRun(runs.items, intent.idempotencyKey, skill, scope);
          if (found) {
            if (intentsFor(skill).clear(intent.idempotencyKey)) {
              adopted.push(`${SKILL_LABELS[skill].name}：${PLAN_RUN_LABELS[found.status]}`);
            } else {
              // A newer key replaced this one; keep it visible instead.
              const latest = intentsFor(skill).read();
              if (latest) nextPending[skill] = { intent: latest, plan: 'checking' };
            }
          } else {
            nextPending[skill] = { intent, plan: 'checking' };
          }
        }
        setLoad({ revision, plans: plans.items, runs: runs.items });
        setPending(nextPending);
        if (adopted.length > 0) {
          setNotice(`已恢复上次手动运行的状态（${adopted.join('；')}）。`);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setLoad({
            revision,
            error: agentError(error, '无法读取计划与运行记录，请稍后重试。'),
          });
        }
      }
    })();
    return () => controller.abort();
  }, [intentsFor, orgId, revision, scope, token, userId, workspaceId]);

  const loading = load?.revision !== revision;
  let data: PlansData | null = null;
  let loadError: string | null = null;
  if (!loading && load) {
    if ('plans' in load) {
      data = load;
    } else {
      loadError = load.error;
    }
  }

  // Compare a visible pending key with the saved plan only after the read
  // effect supplied data. This is local fingerprint work, never a request.
  useEffect(() => {
    if (!data) return;
    let cancelled = false;
    for (const skill of MANUAL_SKILLS) {
      const entry = pending[skill];
      if (!entry || entry.plan !== 'checking') continue;
      const plan = data.plans.find((item) => matchesAgentScope(item, skill, scope));
      if (!plan) {
        setPending((current) => {
          const found = current[skill];
          if (!found || found.intent.idempotencyKey !== entry.intent.idempotencyKey) {
            return current;
          }
          return found.plan === 'changed'
            ? current
            : { ...current, [skill]: { ...found, plan: 'changed' } };
        });
        continue;
      }
      void intentsFor(skill)
        .compare(entry.intent, intentPlan(plan))
        .then((same) => {
          if (cancelled) return;
          setPending((current) => {
            const found = current[skill];
            if (!found || found.intent.idempotencyKey !== entry.intent.idempotencyKey) {
              return current;
            }
            const planState = same ? 'same' : 'changed';
            return found.plan === planState
              ? current
              : { ...current, [skill]: { ...found, plan: planState } };
          });
        });
    }
    return () => {
      cancelled = true;
    };
  }, [data, intentsFor, pending, scope]);

  function refresh() {
    setActionError('');
    setNotice('');
    setRevision((value) => value + 1);
  }

  function updatePlan(plan: ApiCloudAgentPlan) {
    setLoad((current) =>
      current && 'plans' in current
        ? {
            ...current,
            plans: current.plans.some((item) => item.id === plan.id)
              ? current.plans.map((item) => (item.id === plan.id ? plan : item))
              : [plan, ...current.plans],
          }
        : current,
    );
  }

  function dropPending(skill: ApiCloudAgentSkill) {
    setPending((current) => {
      if (!current[skill]) return current;
      const next = { ...current };
      delete next[skill];
      return next;
    });
  }

  function reloadHistory() {
    setRevision((value) => value + 1);
  }

  // Read the scoped run history and adopt `key` when the server already
  // accepted it. Callers use "absent" to require an explicit resume.
  async function reconcileRunHistory(
    skill: ApiCloudAgentSkill,
    key: string,
    signal: AbortSignal,
  ): Promise<'found' | 'absent' | 'failed' | 'aborted'> {
    let freshRuns: ApiCloudAgentRun[];
    try {
      freshRuns = (await api.listCloudAgentRuns(token, orgId, workspaceId, signal, RUN_LIMIT))
        .items;
    } catch (error) {
      if (!signal.aborted) setActionError(agentError(error, HISTORY_READ_FAILED_NOTE));
      return signal.aborted ? 'aborted' : 'failed';
    }
    if (signal.aborted) return 'aborted';
    const found = findIntentRun(freshRuns, key, skill, scope);
    if (!found) return 'absent';
    if (intentsFor(skill).clear(key)) {
      dropPending(skill);
    } else {
      const latest = intentsFor(skill).read();
      if (latest) {
        setPending((current) => ({
          ...current,
          [skill]: { intent: latest, plan: 'checking' },
        }));
      }
    }
    setLoad((current) =>
      current && 'runs' in current && current.revision === revision
        ? { ...current, runs: freshRuns.slice(0, RUN_LIMIT) }
        : current,
    );
    setNotice(`已找到上次手动运行的状态：${PLAN_RUN_LABELS[found.status]}。未重复提交。`);
    return 'found';
  }

  async function submitPlanRun(plan: ApiCloudAgentPlan, mode: 'new' | 'resume' | 'replace') {
    if (!data || submitting.current) return;
    const skill = plan.skill;
    const intents = intentsFor(skill);
    const known = pending[skill];
    const shownPlan = plan;

    submitting.current = skill;
    setBusySkill(skill);
    setActionError('');
    setNotice('');
    const controller = new AbortController();
    operation.current?.abort();
    operation.current = controller;
    const { signal } = controller;

    try {
      let expectedKey: string | undefined;
      if (mode !== 'new') {
        const current = intents.read();
        // Re-read tab state on every explicit action. A missing or changed
        // key means the UI is stale: refresh and require another click.
        if (!current || !known || current.idempotencyKey !== known.intent.idempotencyKey) {
          if (current) {
            setPending((value) => ({
              ...value,
              [skill]: { intent: current, plan: 'checking' },
            }));
          } else {
            dropPending(skill);
          }
          setActionError(LOST_KEY_NOTE);
          reloadHistory();
          return;
        }
        expectedKey = current.idempotencyKey;
      }

      if (mode === 'replace' && expectedKey) {
        // An explicit acknowledgement still reconciles server history first:
        // never mint a second run when the old accepted request is visible.
        const reconciled = await reconcileRunHistory(skill, expectedKey, signal);
        if (reconciled !== 'absent') return;

        // Confirm against a fresh scoped plan read before replacing the key.
        let freshPlan: ApiCloudAgentPlan | undefined;
        try {
          freshPlan = (await api.listCloudAgentPlans(token, orgId, workspaceId, signal)).items.find(
            (item) => matchesAgentScope(item, skill, scope),
          );
        } catch (error) {
          if (!signal.aborted) setActionError(agentError(error, PLAN_READ_FAILED_NOTE));
          return;
        }
        if (signal.aborted) return;
        if (!freshPlan) {
          setActionError(NO_PLAN_NOTE);
          return;
        }
        if (planContent(freshPlan) !== planContent(shownPlan)) {
          updatePlan(freshPlan);
          setPending((current) => {
            const entry = current[skill];
            return entry && entry.intent.idempotencyKey === expectedKey
              ? { ...current, [skill]: { ...entry, plan: 'changed' } }
              : current;
          });
          setNotice(PENDING_RECONFIRM_NOTE);
          return;
        }
      }

      let begun: ManualRunIntentBeginResult;
      if (mode === 'replace' && expectedKey) {
        begun = await intents.replace(expectedKey, intentPlan(shownPlan));
      } else if (mode === 'resume' && expectedKey) {
        begun = await intents.begin(intentPlan(shownPlan), { expectedKey });
      } else {
        begun = await intents.begin(intentPlan(shownPlan));
      }
      if (signal.aborted) return;

      if (!begun.ok) {
        if (begun.reason === 'planChanged') {
          const latest = intents.read();
          if (latest) {
            setPending((current) => ({
              ...current,
              [skill]: { intent: latest, plan: 'changed' },
            }));
          } else {
            dropPending(skill);
          }
          setActionError(begun.message);
        } else if (begun.reason === 'missing') {
          dropPending(skill);
          setActionError(LOST_KEY_NOTE);
          reloadHistory();
        } else {
          setActionError(begun.message);
        }
        return;
      }

      // A "new" click means this panel showed no pending key. If begin
      // recovered one anyway (another panel wrote it, or it appeared during the
      // async begin), reconcile it and require an explicit resume; never POST.
      if (mode === 'new' && begun.recovered) {
        const reconciled = await reconcileRunHistory(skill, begun.intent.idempotencyKey, signal);
        if (reconciled !== 'absent') return;
        setPending((current) => ({
          ...current,
          [skill]: { intent: begun.intent, plan: 'same' },
        }));
        setActionError(SHARED_KEY_NOTE);
        return;
      }

      // Keep the accepted key visible while the POST is in flight. A failed
      // or ambiguous response leaves it in place for an explicit resume.
      const active = begun.intent;
      const expectedPlan = begun.expectedPlan;
      setPending((current) => ({
        ...current,
        [skill]: { intent: active, plan: 'same' },
      }));

      let run: ApiCloudAgentRun;
      try {
        run = await api.enqueueCloudAgentRun(
          token,
          orgId,
          workspaceId,
          skill,
          active.idempotencyKey,
          signal,
          expectedPlan,
        );
      } catch (error) {
        if (signal.aborted) return;
        if (isPlanGuardError(error)) {
          const latest = intents.read() ?? active;
          setPending((current) => ({
            ...current,
            [skill]: { intent: latest, plan: 'changed' },
          }));
          setActionError('当前已保存计划与提交时不同，未创建新的运行；上次运行标识仍保留。');
          try {
            const freshPlan = (
              await api.listCloudAgentPlans(token, orgId, workspaceId, signal)
            ).items.find((item) => matchesAgentScope(item, skill, scope));
            if (!signal.aborted && freshPlan) updatePlan(freshPlan);
          } catch {
            // Keep the key and the visible conflict; refresh retries the read.
          }
          return;
        }
        setActionError(
          error instanceof ApiError && error.code === 'CLOUD_AGENT_RUN_ACTIVE'
            ? '已有一次运行正在进行，请等待当前运行结束。'
            : agentError(error, '无法提交运行，请稍后重试。'),
        );
        return;
      }
      if (signal.aborted) return;

      // A success receipt must describe the exact scoped manual request this
      // tab accepted before its key may be released.
      if (!isAcceptedManualReceipt(run, skill, active.idempotencyKey, scope)) {
        setActionError(RECEIPT_MISMATCH_NOTE);
        return;
      }

      if (intents.clear(active.idempotencyKey)) {
        dropPending(skill);
      } else {
        const latest = intents.read();
        if (latest) {
          setPending((current) => ({
            ...current,
            [skill]: { intent: latest, plan: 'checking' },
          }));
        } else {
          dropPending(skill);
        }
      }
      setLoad((current) =>
        current && 'runs' in current && current.revision === revision
          ? {
              ...current,
              runs: [run, ...current.runs.filter((item) => item.id !== run.id)].slice(0, RUN_LIMIT),
            }
          : current,
      );
      setNotice(
        `已提交「${SKILL_LABELS[skill].name}」运行，当前状态：${PLAN_RUN_LABELS[run.status]}。`,
      );
    } finally {
      if (submitting.current === skill) submitting.current = null;
      if (operation.current === controller) operation.current = null;
      setBusySkill(null);
    }
  }

  const runs = data?.runs ?? [];

  return (
    <section className="xunxing-plans-panel" aria-label="计划与运行">
      <header className="xunxing-plans-toolbar">
        <div className="xunxing-plans-toolbar-lead">
          <button
            ref={backRef}
            type="button"
            className="xunxing-back"
            aria-label="返回对话"
            title="返回对话"
            onClick={onBack}
          >
            <ChevronLeft size={16} aria-hidden="true" />
            <span>返回对话</span>
          </button>
          <h1 className="xunxing-plans-title">计划与运行</h1>
        </div>
        <button
          type="button"
          className="xunxing-icon-button"
          aria-label="刷新计划与运行"
          title="刷新"
          disabled={loading || busySkill !== null}
          onClick={refresh}
        >
          <RefreshCw size={15} className={loading ? 'spin' : undefined} aria-hidden="true" />
        </button>
      </header>

      {actionError ? (
        <p
          ref={feedbackRef}
          tabIndex={-1}
          className="xunxing-plans-notice"
          data-tone="error"
          role="alert"
        >
          {actionError}
        </p>
      ) : null}
      {notice ? (
        <p className="xunxing-plans-notice" data-tone="notice" role="status">
          {notice}
        </p>
      ) : null}

      <div className="xunxing-plans-scroll">
        {loading ? (
          <div className="xunxing-state" data-state="loading" role="status">
            <LoaderCircle size={22} className="spin" aria-hidden="true" />
            <strong>正在读取计划与运行…</strong>
          </div>
        ) : loadError ? (
          <div className="xunxing-state" data-state="error" role="alert">
            <CircleAlert size={22} strokeWidth={1.5} aria-hidden="true" />
            <strong>计划与运行暂时不可用</strong>
            <p>{loadError}</p>
            <button type="button" onClick={refresh}>
              重试
            </button>
          </div>
        ) : data ? (
          <>
            <section className="xunxing-section" aria-labelledby="xunxing-plans-title">
              <header className="xunxing-section-title">
                <h2 id="xunxing-plans-title">已保存的计划</h2>
                <span>{data.plans.length} 项</span>
              </header>

              {data.plans.length === 0 ? (
                <div className="xunxing-empty">
                  <Inbox size={20} strokeWidth={1.5} aria-hidden="true" />
                  <div>
                    <strong>还没有保存的计划</strong>
                    <p>
                      保存计划后可在这里试跑；也可以回到「对话」，直接用自然语言让巡星完成工作。
                    </p>
                  </div>
                </div>
              ) : (
                <ul className="xunxing-plans" aria-label="已保存的巡星计划">
                  {data.plans.map((plan) => {
                    const skill = SKILL_LABELS[plan.skill];
                    const SkillIcon = plan.skill === 'daily-brief' ? Sunrise : FileSpreadsheet;
                    const details = planDetails(plan);
                    const busy = busySkill === plan.skill;
                    const pendingRun = pending[plan.skill];
                    const checking = pendingRun?.plan === 'checking';
                    const changed = pendingRun?.plan === 'changed';
                    const runAria = checking
                      ? `正在核对${skill.name}`
                      : changed
                        ? `待确认计划更改${skill.name}`
                        : pendingRun
                          ? `恢复上次运行${skill.name}`
                          : `立即运行${skill.name}`;
                    return (
                      <li className="xunxing-plan" key={plan.id}>
                        <span className="xunxing-plan-icon" data-skill={plan.skill}>
                          <SkillIcon size={16} aria-hidden="true" />
                        </span>
                        <div className="xunxing-plan-main">
                          <div className="xunxing-plan-heading">
                            <strong>{skill.name}</strong>
                            <span className="xunxing-badge" data-enabled={plan.enabled}>
                              {plan.enabled ? '已启用' : '已暂停'}
                            </span>
                          </div>
                          <p className="xunxing-plan-meta">
                            <Clock3 size={12} aria-hidden="true" />
                            {plan.enabled
                              ? `每天 ${plan.time}（${plan.timezone}）`
                              : `已暂停 · 原定 ${plan.time}（${plan.timezone}）`}
                          </p>
                          {plan.enabled && plan.nextRunAt ? (
                            <p className="xunxing-plan-meta">
                              下次运行 {formatDateTime(plan.nextRunAt)}
                            </p>
                          ) : null}
                          <p className="xunxing-plan-spec">
                            {details.length > 0 ? details.join(' · ') : skill.hint}
                          </p>
                          {pendingRun ? (
                            <p className="xunxing-plan-spec" role="status">
                              {checking
                                ? PENDING_CHECKING_NOTE
                                : changed
                                  ? PENDING_CHANGED_NOTE
                                  : PENDING_RESUME_NOTE}
                            </p>
                          ) : null}
                          {changed ? (
                            <>
                              <p className="xunxing-plan-spec">{PENDING_CHARGE_NOTE}</p>
                              <button
                                type="button"
                                className="xunxing-run"
                                disabled={busySkill !== null}
                                onClick={() => void submitPlanRun(plan, 'replace')}
                              >
                                {busy ? (
                                  <LoaderCircle size={14} className="spin" aria-hidden="true" />
                                ) : null}
                                确认并新建运行
                              </button>
                            </>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          className="xunxing-run"
                          aria-label={runAria}
                          disabled={busySkill !== null || checking || changed}
                          onClick={() =>
                            void submitPlanRun(plan, pendingRun?.plan === 'same' ? 'resume' : 'new')
                          }
                        >
                          {busy ? (
                            <LoaderCircle size={14} className="spin" aria-hidden="true" />
                          ) : (
                            <Play size={14} aria-hidden="true" />
                          )}
                          {busy
                            ? '提交中…'
                            : checking
                              ? '核对中…'
                              : changed
                                ? '待确认计划更改'
                                : pendingRun
                                  ? '恢复上次运行'
                                  : '立即运行'}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section className="xunxing-section" aria-labelledby="xunxing-runs-title">
              <header className="xunxing-section-title">
                <h2 id="xunxing-runs-title">最近运行</h2>
                <span>{runs.length} 条</span>
              </header>

              {runs.length === 0 ? (
                <div className="xunxing-empty">
                  <Inbox size={20} strokeWidth={1.5} aria-hidden="true" />
                  <div>
                    <strong>还没有运行记录</strong>
                    <p>从计划试跑或发送对话消息后，运行记录会显示在这里。</p>
                  </div>
                </div>
              ) : (
                <ul className="xunxing-runs" aria-label="最近的巡星运行">
                  {runs.map((run) => {
                    const path = resultPath(run.result);
                    const delivery = run.deliveryStatus
                      ? DELIVERY_LABELS[run.deliveryStatus]
                      : undefined;
                    return (
                      <li className="xunxing-run-item" key={run.id}>
                        <div className="xunxing-run-main">
                          <div className="xunxing-run-heading">
                            <strong>{SKILL_LABELS[run.skill].name}</strong>
                            <span className="xunxing-badge" data-status={run.status}>
                              {PLAN_RUN_LABELS[run.status]}
                            </span>
                          </div>
                          <p className="xunxing-run-meta">
                            <span>{run.trigger === 'manual' ? '手动触发' : '定时触发'}</span>
                            <span>{formatDateTime(run.startedAt ?? run.createdAt)}</span>
                            {delivery ? <span>投递：{delivery}</span> : null}
                            {run.attempts > 0 ? <span>尝试 {run.attempts} 次</span> : null}
                          </p>
                          {path ? (
                            <p className="xunxing-run-detail">
                              <span className="xunxing-run-detail-label">产物</span>
                              <span className="xunxing-run-detail-value">{path}</span>
                            </p>
                          ) : null}
                          {run.error ? (
                            <p className="xunxing-run-detail" data-tone="error">
                              <span className="xunxing-run-detail-label">错误</span>
                              <span className="xunxing-run-detail-value">{run.error}</span>
                            </p>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </>
        ) : null}
      </div>
    </section>
  );
}
