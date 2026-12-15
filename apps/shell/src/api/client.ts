import type {
  ModelCapability,
  ModelConfiguration,
  ModelOperations,
  ModelRouteTestResult,
  OfficialModelCatalogItem,
  OfficialTranscriptionInput,
  OfficialTranscriptionInvocation,
  OfficialVideoClip,
  OfficialVideoInput,
  OfficialVideoInvocation,
} from './modelOperations';
import type { PersonalRecord, PersonalRecordData } from '../personal-apps/records';

const API_BASE = (import.meta.env.VITE_API_BASE ?? '/v1').replace(/\/+$/, '');

export type ApiUser = {
  id: string;
  orgId: string;
  orgName?: string;
  email: string;
  displayName: string;
  roles: string[];
  permissions?: string[];
  dataScope?: 'all' | 'department' | 'self' | string;
  department?: string;
  status?: string;
  createdAt?: string;
};

export type ApiQiyaoRelease = {
  id: string;
  name: string;
  description: string;
  version: string;
  kind: 'dlc' | 'extension';
};

export type ApiDailyBriefPlanInput = {
  topic: string;
  time: string;
  timezone: string;
  enabled: boolean;
  recipient?: string;
};

export type ApiDailyBriefPlan = ApiDailyBriefPlanInput & {
  nextRunAt?: string;
};

export type ApiDailyBriefRun = {
  id: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  stage: 'queued' | 'fetching' | 'composing' | 'delivering' | 'done' | 'failed';
  topic: string;
  trigger: 'manual' | 'schedule';
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  title?: string;
  markdown?: string;
  error?: string;
  deliveryStatus?: string;
};

export type ApiApp = {
  id: string;
  name: string;
  version: string;
  type: string;
  category: string;
  icon?: string;
  entry: string;
  permissions: string[];
  installed: boolean;
  minCoreVersion?: string;
  distribution?: 'builtin' | 'remote';
  tagline?: string;
  summary?: string;
  publisher?: string;
  status?: string;
  plan: 'free' | 'trial' | 'paid';
  priceCents: number;
  trialDays: number;
  sla?: string;
  ratingAvg: number;
  ratingCount: number;
  installedVersion?: string;
  updateAvailable: boolean;
  subscriptionStatus?: string;
  subscribedPriceCents?: number;
  currentPeriodEnd?: string;
};

export type ApiAppStep = {
  title: string;
  detail: string;
};

export type ApiAppVersion = {
  version: string;
  changelog: string;
  releasedAt: string;
};

export type ApiAppReview = {
  id: string;
  userId: string;
  userName: string;
  rating: number;
  comment?: string;
  createdAt: string;
  updatedAt: string;
};

export type ApiOfficialAppUserState = {
  revision: number;
  data: Record<string, unknown>;
};

export type ApiAppDetail = ApiApp & {
  description?: string;
  highlights?: string[];
  steps?: ApiAppStep[];
  dataAccess?: string[];
  versions: ApiAppVersion[];
  reviews: ApiAppReview[];
  canReview: boolean;
  trialEndsAt?: string;
};

export type ApiInstall = {
  id: string;
  appId: string;
  version: string;
  status: string;
  grantedScopes: string[];
  plan: string;
  trialEndsAt?: string;
  subscriptionStatus: string;
  subscribedPriceCents?: number;
  currentPeriodEnd?: string;
  installedAt: string;
};

export type ApiAppSession = {
  sessionId: string;
  appId: string;
  title: string;
  entryUrl: string;
  origin: string;
  permissions: string[];
  expiresAt: string;
};

export type ApiPersonalApp = {
  id: string;
  releasedVersionId?: string;
  createdAt?: string;
  name: string;
  description: string;
};

export type ApiPersonalAppVersion = {
  id: string;
  appId: string;
  versionNumber: number;
  createdAt: string;
};

export type ApiPersonalAppRelease = {
  appId: string;
  versionId: string;
  publishedAt: string;
};

export type ApiReviewInput = {
  rating: number;
  comment: string;
};

export type ApiAuditEntry = {
  id: number;
  actorId?: string;
  action: string;
  resourceType: string;
  resourceId: string;
  payloadHash?: string;
  traceId: string;
  ip?: string;
  prevHash?: string;
  entryHash?: string;
  createdAt: string;
};

/** 审计列表响应会回带本次生效的过滤条件，便于前端做「查询条件已生效」提示。 */
export type ApiAuditList = {
  items: ApiAuditEntry[];
  limit: number;
  offset: number;
  action?: string;
  resourceType?: string;
  actorId?: string;
  from?: string;
  to?: string;
};

export type ApiAuditFilters = {
  limit?: number;
  offset?: number;
  action?: string;
  resourceType?: string;
  actorId?: string;
  from?: string;
  to?: string;
};

export type ApiBidMatch = {
  score: number;
  level: '高匹配' | '可跟进' | '观察';
  reasons: string[];
};

export type ApiBid = {
  id: string;
  source: string;
  externalId: string;
  noticeType: string;
  title: string;
  buyer: string;
  region: string;
  budgetYuan?: number | null;
  deadlineAt?: string | null;
  publishedAt: string;
  url: string;
  summary: string;
  match: ApiBidMatch;
  followed: boolean;
  followStatus?: string;
  followNote?: string;
  followedAt?: string;
};

export type ApiBidList = {
  items: ApiBid[];
  total: number;
  limit: number;
  offset: number;
  profile: { keywords: string[]; regions: string[] };
};

export type ApiBidFollow = {
  noticeId: string;
  status: string;
  note?: string;
  updatedAt: string;
};

export type ApiOpportunityStage =
  'lead' | 'qualified' | 'proposal' | 'negotiation' | 'won' | 'lost';

export type ApiOpportunityActivity = {
  id: string;
  opportunityId: string;
  kind: 'note' | 'call' | 'visit' | 'meeting' | 'email' | 'stage';
  content?: string;
  fromStage?: string;
  toStage?: string;
  actorId?: string;
  actorName?: string;
  occurredAt: string;
  createdAt: string;
};

export type ApiOpportunity = {
  id: string;
  title: string;
  customer: string;
  region: string;
  stage: ApiOpportunityStage;
  amountYuan: number;
  probability: number;
  ownerId?: string;
  ownerName?: string;
  sourceType: 'manual' | 'bid';
  sourceId?: string;
  expectedCloseAt?: string | null;
  nextActionAt?: string | null;
  note?: string;
  lostReason?: string;
  createdBy?: string;
  createdByName?: string;
  createdAt: string;
  updatedAt: string;
  closedAt?: string | null;
  activityCount: number;
  activities?: ApiOpportunityActivity[];
};

export type ApiOpportunityFunnelStage = {
  stage: ApiOpportunityStage;
  label: string;
  count: number;
  amountYuan: number;
  weightedAmountYuan: number;
};

export type ApiOpportunityOwnerStat = {
  ownerId: string;
  ownerName: string;
  openCount: number;
  wonCount: number;
  lostCount: number;
  openAmountYuan: number;
  wonAmountYuan: number;
  weightedAmountYuan: number;
};

export type ApiOpportunitySummary = {
  totalCount: number;
  openCount: number;
  wonCount: number;
  lostCount: number;
  totalAmountYuan: number;
  openAmountYuan: number;
  wonAmountYuan: number;
  weightedAmountYuan: number;
  winRate: number;
  averageCycleDays: number;
  funnel: ApiOpportunityFunnelStage[];
  byOwner: ApiOpportunityOwnerStat[];
};

export type ApiOpportunityInput = {
  title: string;
  customer?: string;
  region?: string;
  stage?: ApiOpportunityStage;
  amountYuan?: number;
  probability?: number;
  ownerId?: string;
  sourceType?: 'manual' | 'bid';
  sourceId?: string;
  expectedCloseAt?: string | null;
  nextActionAt?: string | null;
  note?: string;
};

export type ApiOpportunityActivityInput = {
  kind: 'note' | 'call' | 'visit' | 'meeting' | 'email';
  content: string;
  occurredAt?: string;
  nextActionAt?: string | null;
};

export type ApiRoleAssignment = {
  roleId: string;
  expiresAt?: string | null;
};

export type ApiMember = {
  id: string;
  orgId: string;
  email: string;
  displayName: string;
  status?: string;
  department?: string;
  dataScope?: string;
  roles: string[];
  roleAssignments?: ApiRoleAssignment[];
  permissions?: string[];
};

export type ApiMemberDevice = {
  id: string;
  client: string;
  label: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
};

export type ApiPermissionDefinition = {
  id: string;
  category: string;
  name: string;
  description: string;
};

export type ApiRoleDefinition = {
  id: string;
  name: string;
  description: string;
  permissions: string[];
  system: boolean;
  memberCount: number;
};

export type ApiRoleInput = {
  id?: string;
  name: string;
  description: string;
  permissions: string[];
};

export type ApiMemberCreateInput = {
  email: string;
  displayName: string;
  password: string;
  department?: string;
  dataScope?: string;
  roles: ApiRoleAssignment[];
};

export type ApiMemberUpdateInput = {
  displayName?: string;
  status?: string;
  department?: string;
  dataScope?: string;
  roles?: ApiRoleAssignment[];
};

export type ApiApprovalStep = {
  id: string;
  approverId: string;
  approverName: string;
  status: 'pending' | 'approved' | 'rejected' | 'skipped';
  comment?: string;
  decidedAt?: string;
};

export type ApiApprovalEvent = {
  id: number;
  actorId: string;
  actorName: string;
  action: string;
  comment?: string;
  createdAt: string;
};

export type ApiApprovalComment = {
  id: number;
  authorId: string;
  authorName: string;
  body: string;
  createdAt: string;
};

export type ApiApproval = {
  id: string;
  kind: string;
  title: string;
  summary: string;
  status: 'draft' | 'pending' | 'approved' | 'rejected' | 'cancelled';
  mode: 'any' | 'all';
  requesterId: string;
  requesterName: string;
  sourceType?: string;
  sourceId?: string;
  payload?: Record<string, unknown>;
  steps: ApiApprovalStep[];
  events?: ApiApprovalEvent[];
  comments?: ApiApprovalComment[];
  highRisk?: boolean;
  canDecide: boolean;
  isRequester: boolean;
  canRemind: boolean;
  canAddApprover: boolean;
  canTransfer: boolean;
  overdue: boolean;
  waitedMinutes: number;
  submittedAt?: string;
  lastRemindedAt?: string;
  createdAt: string;
  updatedAt: string;
};

export type ApiApprovalList = {
  items: ApiApproval[];
  total: number;
  limit: number;
  offset: number;
};

export type ApiApprovalFilters = {
  status?: string;
  kind?: string;
  scope?: 'mine' | 'created' | 'all';
  q?: string;
  limit?: number;
  offset?: number;
};

export type ApiApprovalSummary = {
  total: number;
  draft: number;
  pending: number;
  approved: number;
  rejected: number;
  cancelled: number;
  overdue: number;
  pendingMine: number;
  averagePendingMinutes: number;
  oldestPendingMinutes: number;
  decidedLast7Days: number;
  overdueThresholdHours: number;
};

export type ApiApprovalTemplate = {
  id: string;
  name: string;
  kind: string;
  title: string;
  summary: string;
  mode: 'any' | 'all';
  approvers: string[];
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
};

export type ApiApprovalTemplateInput = {
  name: string;
  kind?: string;
  title?: string;
  summary?: string;
  mode?: 'any' | 'all';
  approvers?: string[];
};

export type ApiApprovalBatchItem = {
  id: string;
  ok: boolean;
  approval?: ApiApproval;
  code?: string;
  message?: string;
};

export type ApiApprovalBatchResult = {
  action: 'approve' | 'reject';
  succeeded: number;
  failed: number;
  results: ApiApprovalBatchItem[];
};

export type ApiApprovalPolicy = {
  kind: string;
  highRisk: boolean;
  minApprovers: number;
  configured: boolean;
  updatedAt?: string;
};

export type ApiAuditAnchor = {
  orgId: string;
  algorithm: string;
  headHash: string;
  entryCount: number;
  latestAt?: string;
  generatedAt: string;
  verifyPath: string;
};

export type ApiApprovalCreate = {
  kind?: string;
  title: string;
  summary?: string;
  mode?: 'any' | 'all';
  sourceType?: string;
  sourceId?: string;
  payload?: Record<string, unknown>;
  approvers?: string[];
  submit?: boolean;
};

export type ApiDeckSlide = {
  id: string;
  title: string;
  bullets: string[];
  notes?: string;
  layout?: string;
};

export type ApiDeckSummary = {
  id: string;
  title: string;
  theme: 'default' | 'dark' | 'minimal';
  slideCount: number;
  version: number;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
};

export type ApiDeck = ApiDeckSummary & {
  slides: ApiDeckSlide[];
};

export type ApiDeckInput = {
  title: string;
  theme: 'default' | 'dark' | 'minimal';
  slides: ApiDeckSlide[];
};

export type ApiBillingWallet = {
  orgId: string;
  currency: string;
  balanceMicros: number;
  reservedMicros: number;
  availableMicros: number;
  balancePoints?: number;
  reservedPoints?: number;
  availablePoints?: number;
  updatedAt: string;
};

export type ApiPilotTier = 'trial' | 'personal' | 'team';

export type ApiPilotStatus = {
  status: 'uninvited' | 'invited' | 'active' | 'expired';
  enforced: boolean;
  managed: boolean;
  tier?: ApiPilotTier;
  expiresAt?: string;
  seatLimit?: number;
  wallet?: Omit<ApiBillingWallet, 'updatedAt'>;
  canRequestCredit: boolean;
  canViewCreditRequests: boolean;
  canOperate: boolean;
  requestLimitMicros?: number;
  remainingCreditMicros?: number;
  requestLimitPoints?: number;
  remainingCreditPoints?: number;
};

export type ApiPilotInvite = {
  id: string;
  userId: string;
  tier: ApiPilotTier;
  grantPoints?: number;
  issuedBy?: string;
  expiresAt: string;
  status: 'issued' | 'redeemed' | 'revoked' | 'expired';
};

export type ApiPilotCreditRequest = {
  id: string;
  applicantId: string;
  requestedMicros: number;
  approvedMicros?: number;
  reason: string;
  decisionReason?: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  decidedAt?: string;
  review?: {
    wallet: Omit<ApiBillingWallet, 'updatedAt'>;
    spentLast7DaysMicros: number;
    grantedMicros: number;
    expiresAt: string;
  };
};

export type ApiPilotDecision =
  { decision: 'approve'; amountMicros: number } | { decision: 'reject'; reason: string };

export type ApiModelAdapter = {
  id: string;
  displayName: string;
  providerId: string;
  upstreamModel: string;
  maxOutputTokens: number;
  maxTokensField: 'max_tokens' | 'max_completion_tokens';
  temperatureMode: 'request' | 'default' | 'omit';
  defaultTemperature?: number;
  inputMicrosPer1K: number;
  outputMicrosPer1K: number;
  upstreamInputMicrosPer1K: number;
  upstreamOutputMicrosPer1K: number;
};

export type ApiModelAdapters = {
  providers: { id: string }[];
  models: ApiModelAdapter[];
};

export type ApiBillingBudget = {
  id: string;
  scope: 'tenant' | 'model' | 'app';
  scopeId: string;
  period: string;
  currency: string;
  limitMicros: number;
  reservedMicros: number;
  spentMicros: number;
  availableMicros: number;
  createdAt: string;
  updatedAt: string;
};

export type ApiBillingTotals = {
  spendMicros: number;
  spendPoints?: number;
  promptTokens: number;
  completionTokens: number;
  requests: number;
};

export type ApiBillingBreakdown = ApiBillingTotals & {
  key: string;
};

export type ApiBillingDaily = {
  date: string;
  spendMicros: number;
  spendPoints?: number;
  promptTokens: number;
  completionTokens: number;
  requests: number;
};

export type ApiBillingAlert = {
  code: string;
  severity: string;
  message: string;
  value: number;
};

export type ApiBillingSummary = {
  currency: string;
  wallet: ApiBillingWallet;
  budgets: ApiBillingBudget[];
  today: ApiBillingTotals;
  month: ApiBillingTotals;
  costedSpendMicros: number;
  upstreamCostMicros: number;
  marginMicros: number;
  marginPercent: number;
  byModel: ApiBillingBreakdown[];
  byApp: ApiBillingBreakdown[];
  byAgent: ApiBillingBreakdown[];
  byRun: ApiBillingBreakdown[];
  daily: ApiBillingDaily[];
  alerts: ApiBillingAlert[];
};

export type ApiBillingLedgerEntry = {
  id: number;
  requestId: string;
  entryType:
    'recharge' | 'reserve' | 'release' | 'charge' | 'refund' | 'pilot_initial' | 'pilot_extra';
  amountMicros: number;
  balanceAfterMicros: number;
  reservedAfterMicros: number;
  amountPoints?: number;
  balanceAfterPoints?: number;
  reservedAfterPoints?: number;
  currency: string;
  model?: string;
  capability?: string;
  pricingRevision?: number;
  usageUnits?: Record<string, number>;
  customerPrices?: { unit: string; pointsMicros: number }[];
  routeId?: string;
  upstreamCurrency?: string;
  upstreamOriginalCostMicros?: number;
  appId?: string;
  agentId?: string;
  runId?: string;
  upstream?: string;
  upstreamModel?: string;
  upstreamRequestId?: string;
  upstreamCostMicros?: number;
  upstreamCostKnown?: boolean;
  promptTokens: number;
  completionTokens: number;
  createdAt: string;
};

export type ApiConversationMessage = {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  model: string;
  traceId: string;
  promptTokens: number;
  completionTokens: number;
  costMicros: number;
  errorCode?: string;
  createdAt: string;
};

export type ApiCopilotToolCall = {
  id: string;
  conversationId: string;
  tool: string;
  label?: string;
  risk: 'low' | 'high';
  status: 'pending' | 'executed' | 'rejected' | 'failed';
  arguments?: unknown;
  result?: unknown;
  errorMessage?: string;
  traceId: string;
  createdAt: string;
  decidedAt?: string;
  requiresApproval?: boolean;
};

export type ApiConversation = {
  id: string;
  orgId: string;
  userId: string;
  title: string;
  model: string;
  messageCount: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costMicros: number;
  lastMessageAt: string;
  createdAt: string;
  updatedAt: string;
  messages?: ApiConversationMessage[];
  toolCalls?: ApiCopilotToolCall[];
};

export type ApiCopilotModel = {
  id: string;
  displayName: string;
  maxOutputTokens?: number;
};

export type ApiCopilotUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costMicros: number;
  model: string;
  upstream?: string;
  latencyMs?: number;
};

export type ApiEmployeeRunStep = {
  at: string;
  kind: string;
  tool?: string;
  status: string;
  detail?: string;
  requiresConfirmation?: boolean;
};

export type ApiEmployeeRun = {
  id: string;
  employeeId: string;
  employeeName?: string;
  trigger: 'manual' | 'schedule';
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'skipped';
  input: string;
  output: string;
  errorMessage?: string;
  promptTokens: number;
  completionTokens: number;
  costMicros: number;
  steps: ApiEmployeeRunStep[];
  traceId: string;
  requestedBy?: string;
  startedAt?: string;
  finishedAt?: string;
  createdAt: string;
};

export type ApiEmployee = {
  id: string;
  orgId: string;
  name: string;
  roleTitle: string;
  description: string;
  model: string;
  systemPrompt: string;
  instruction: string;
  tools: string[];
  schedule: string;
  timezone: string;
  enabled: boolean;
  ownerId: string;
  nextRunAt?: string;
  lastRunAt?: string;
  createdAt: string;
  updatedAt: string;
  todayRuns: number;
  todaySucceeded: number;
  successRate: number;
  todayCostMicros: number;
  lastRunStatus?: string;
};

export type ApiEmployeeSummary = {
  todayRuns: number;
  todaySucceeded: number;
  successRate: number;
  todayCostMicros: number;
  activeEmployees: number;
  totalEmployees: number;
};

export type ApiEmployeeInput = {
  name: string;
  roleTitle: string;
  description: string;
  model: string;
  systemPrompt: string;
  instruction: string;
  tools: string[];
  schedule: string;
  timezone: string;
  enabled: boolean;
};

export type ApiEmployeeBillingTotals = {
  runs: number;
  succeeded: number;
  failed: number;
  successRate: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costMicros: number;
  avgDurationMs: number;
};

export type ApiEmployeeBillingItem = ApiEmployeeBillingTotals & {
  employeeId: string;
  name: string;
  roleTitle: string;
  model: string;
  enabled: boolean;
};

export type ApiEmployeeBillingDaily = ApiEmployeeBillingTotals & {
  date: string;
};

export type ApiEmployeeBillingTrigger = ApiEmployeeBillingTotals & {
  trigger: 'manual' | 'schedule' | 'desktop-api' | 'agent-gateway' | (string & {});
};

export type ApiEmployeeBillingOverview = {
  month: string;
  from: string;
  to: string;
  totals: ApiEmployeeBillingTotals;
  items: ApiEmployeeBillingItem[];
  daily: ApiEmployeeBillingDaily[];
};

export type ApiEmployeeBillingDetail = {
  month: string;
  from: string;
  to: string;
  employeeId: string;
  name: string;
  roleTitle: string;
  model: string;
  enabled: boolean;
  totals: ApiEmployeeBillingTotals;
  daily: ApiEmployeeBillingDaily[];
  byTrigger: ApiEmployeeBillingTrigger[];
  recentRuns: ApiEmployeeRun[];
};

export type ApiAgentUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costMicros: number;
};

export type ApiAgentTaskEnvelope = {
  specVersion: string;
  task: ApiDesktopTask;
  usage: ApiAgentUsage;
};

export type ApiDesktopToken = {
  id: string;
  userId: string;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  dailyTaskLimit: number;
  expiresAt?: string;
  lastUsedAt?: string;
  revokedAt?: string;
  createdAt: string;
  token?: string;
};

export type ApiDesktopEmployeeOption = {
  id: string;
  name: string;
  roleTitle: string;
  model: string;
  enabled: boolean;
  tools: string[];
};

/**
 * A notification's reference to one exact cloud-agent run. Only the control
 * plane attaches this for notifications owned by the active org account; legacy
 * desktop tasks and PAT/revoked sources omit it.
 */
export type ApiNotificationCloudAgentRunRef = {
  workspaceId: string;
  runId: string;
};

export type ApiUserNotification = {
  id: string;
  orgId: string;
  userId: string;
  kind: 'task.succeeded' | 'task.failed' | 'task.awaiting_confirmation' | 'task.cancelled';
  taskId?: string;
  title: string;
  body?: string;
  artifactPath?: string;
  cloudAgentRun?: ApiNotificationCloudAgentRunRef;
  read: boolean;
  createdAt: string;
};

export type ApiDesktopTaskStatus =
  'queued' | 'running' | 'awaiting_confirmation' | 'succeeded' | 'failed' | 'cancelled';

export type ApiDesktopTask = {
  id: string;
  userId: string;
  employeeId?: string;
  employeeName?: string;
  title: string;
  input: string;
  model: string;
  status: ApiDesktopTaskStatus;
  output: string;
  errorMessage?: string;
  promptTokens: number;
  completionTokens: number;
  costMicros: number;
  steps: ApiEmployeeRunStep[];
  traceId: string;
  source: string;
  externalId?: string;
  metadata?: Record<string, unknown>;
  startedAt?: string;
  finishedAt?: string;
  createdAt: string;
  updatedAt: string;
};

/** 高风险工具确认只对任务归属账号可见，并只能消费一次。 */
export type ApiTaskConfirmationStatus = 'pending' | 'approved' | 'rejected' | 'expired';

export type ApiTaskConfirmation = {
  id: string;
  orgId: string;
  taskId: string;
  userId: string;
  stepIndex: number;
  tool: string;
  action: string;
  status: ApiTaskConfirmationStatus;
  decidedBy?: string;
  decisionNote?: string;
  expiresAt: string;
  decidedAt?: string | null;
  createdAt: string;
};

export type ApiTaskConfirmationDecision = {
  decision: 'approved' | 'rejected';
  note?: string;
};

export type DesktopTaskStreamHandlers = {
  onOpen?: () => void;
  onTask?: (task: ApiDesktopTask) => void;
  onEnd?: (task: ApiDesktopTask) => void;
  onError?: (error: { code: string; message: string }) => void;
};

export type ApiDesktopWebhook = {
  id: string;
  userId: string;
  url: string;
  secret?: string;
  events: string[];
  enabled: boolean;
  lastDeliveryAt?: string;
  lastStatus?: number;
  lastError?: string;
  createdAt: string;
};

export type ApiBrowserViewport = {
  width: number;
  height: number;
};

/**
 * 浏览器会话：AI 与真人共享本机浏览器。
 * 控制面只保存 CDP 端点与页面状态，不代理浏览器流量。
 */
export type ApiBrowserSession = {
  id: string;
  deviceId: string;
  taskId?: string;
  createdBy: string;
  status: 'creating' | 'active' | 'paused' | 'taken_over' | 'closed' | string;
  cdpEndpoint?: string;
  wsUrl?: string;
  currentUrl?: string;
  title?: string;
  viewport?: Partial<ApiBrowserViewport>;
  takeoverBy?: string;
  takeoverAt?: string;
  closedAt?: string;
  createdAt: string;
  updatedAt: string;
};

/** WorkBuddy 设备：配对后的本机客户端，撤销后令牌立即失效。 */
export type ApiWorkBuddyDevice = {
  id: string;
  userId: string;
  name: string;
  platform: string;
  appVersion: string;
  fingerprint?: string;
  status: 'active' | 'revoked' | string;
  capabilities?: Record<string, unknown>;
  lastSeenAt?: string;
  pairedAt?: string;
  revokedAt?: string;
  createdAt: string;
};

/** WorkBuddy 任务：控制面只做编排，input/result 为协议透传 JSON。 */
export type ApiWorkBuddyTask = {
  id: string;
  deviceId: string;
  createdBy: string;
  kind: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | string;
  input?: Record<string, unknown>;
  result?: Record<string, unknown>;
  errorMessage?: string;
  attempts: number;
  leaseUntil?: string;
  startedAt?: string;
  finishedAt?: string;
  createdAt: string;
  updatedAt: string;
};

/** 一次性设备配对码，10 分钟过期，原文只在创建响应中出现。 */
export type ApiWorkBuddyPairingCode = {
  code: string;
  expiresAt: string;
};

export type CopilotStreamHandlers = {
  onMeta?: (meta: { conversationId: string; traceId: string; model: string }) => void;
  onDelta?: (text: string) => void;
  onUsage?: (usage: ApiCopilotUsage) => void;
  onToolRequest?: (tool: ApiCopilotToolCall) => void;
  onToolResult?: (tool: ApiCopilotToolCall) => void;
  onError?: (error: { code: string; message: string; traceId?: string }) => void;
};

export type ApiDashboardRange = {
  days: number;
  label: string;
  from: string;
  to: string;
};

export type ApiDashboardSales = {
  scope: string;
  openCount: number;
  openAmountYuan: number;
  weightedAmountYuan: number;
  wonCount: number;
  wonAmountYuan: number;
  lostCount: number;
  winRate: number;
  averageCycleDays: number;
  funnel: ApiOpportunityFunnelStage[];
  byOwner: ApiOpportunityOwnerStat[];
};

export type ApiDashboardCost = {
  visible: boolean;
  currency: string;
  aiCostMicros: number;
  aiRequests: number;
  upstreamCostMicros: number;
  marginPercent: number;
  walletBalanceMicros: number;
  walletAvailableMicros: number;
  employeeRuns: number;
  employeeSucceeded: number;
  employeeFailed: number;
  employeeSuccessRate: number;
  employeeCostMicros: number;
  activeEmployees: number;
  totalEmployees: number;
};

export type ApiDashboardApprovals = {
  visible: boolean;
  pending: number;
  overdue: number;
  created: number;
  decided: number;
  rejected: number;
  rejectionRate: number;
  averageDecisionMinutes: number;
};

export type ApiDashboardActivity = {
  newOpportunities: number;
  followUps: number;
  stageAdvances: number;
  bidVisible: boolean;
  bidFollowing: number;
  bidIgnored: number;
  bidFollowedInRange: number;
};

export type ApiDashboardTrendPoint = {
  date: string;
  wonAmountYuan: number;
  closedCount: number;
  aiCostMicros: number;
  approvalDecided: number;
  newOpportunities: number;
};

export type ApiDashboardRisk = {
  kind: 'approval_overdue' | 'opportunity_stale';
  id: string;
  title: string;
  detail: string;
  severity: 'high' | 'medium' | 'low';
  overdueMinutes: number;
};

export type ApiDashboard = {
  range: ApiDashboardRange;
  scope: string;
  orgMetricsVisible: boolean;
  sales: ApiDashboardSales;
  cost: ApiDashboardCost;
  approvals: ApiDashboardApprovals;
  activity: ApiDashboardActivity;
  trend: ApiDashboardTrendPoint[];
  risks: ApiDashboardRisk[];
  generatedAt: string;
};

export type ApiReportPeriod = {
  kind: string;
  label: string;
  start: string;
  end: string;
};

export type ApiReportRow = {
  label: string;
  value: string;
  note?: string;
};

export type ApiReportSection = {
  key: string;
  title: string;
  rows: ApiReportRow[];
};

export type ApiReportDelivery = {
  id: string;
  reportId: string;
  channelId: string;
  channelName: string;
  status: 'pending' | 'sent' | 'failed' | string;
  attempts: number;
  nextAttemptAt?: string;
  lastError?: string;
  sentAt?: string;
  createdAt: string;
};

export type ApiReport = {
  id: string;
  orgId: string;
  kind: 'weekly' | 'monthly' | 'manual' | string;
  title: string;
  status: string;
  templateId?: string;
  period: ApiReportPeriod;
  summary: string;
  metrics: ApiDashboard;
  content: {
    sections: ApiReportSection[];
    conclusions: string[];
  };
  createdBy?: string;
  generatedAt: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  deliveries?: ApiReportDelivery[];
};

export type ApiReportList = {
  items: ApiReport[];
  total: number;
};

export type ApiReportTemplate = {
  id: string;
  orgId: string;
  name: string;
  kind: 'weekly' | 'monthly' | 'manual' | 'all' | string;
  sections: string[];
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ApiReportChannel = {
  id: string;
  orgId: string;
  name: string;
  type: string;
  targetUrl: string;
  hasSecret: boolean;
  enabled: boolean;
  lastDeliveryAt?: string;
  lastStatus?: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
};

export type ApiReportSchedule = {
  orgId: string;
  weeklyEnabled: boolean;
  monthlyEnabled: boolean;
  timezone: string;
  updatedAt?: string;
};

export type LoginResult = {
  token: string;
  expiresAt: string;
  user: ApiUser;
};

export class ApiError extends Error {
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
}

/**
 * A terminal video job reported by a fully validated 2xx wire response. This
 * marker distinguishes a real failed job from a generic gateway/proxy error
 * that happens to share the same HTTP status, so callers never treat a
 * recoverable 502 as a finished job. It keeps the public ApiError shape and
 * adds the validated invocation id from that wire response.
 */
export class OfficialVideoJobFailedError extends ApiError {
  readonly invocationId?: string;

  constructor(
    status: number,
    code: string,
    message: string,
    traceId?: string,
    invocationId?: string,
  ) {
    super(status, code, message, traceId);
    this.name = 'OfficialVideoJobFailedError';
    this.invocationId = invocationId;
  }
}

type RequestOptions = {
  method?: string;
  body?: unknown;
  token?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  binaryBody?: Blob;
  responseType?: 'blob';
  onResponse?: (response: Response) => void;
  /** Per-request cache policy for endpoints whose ACL must be revalidated. */
  cache?: RequestCache;
};

type ErrorPayload = {
  code?: string;
  message?: string;
  traceId?: string;
};

function pilotPath(orgId: string) {
  return `/orgs/${encodeURIComponent(orgId)}/qiyao/pilot`;
}

function normalizeModelOperations(snapshot: ModelOperations): ModelOperations {
  if (
    !snapshot ||
    !Number.isSafeInteger(snapshot.revision) ||
    !Array.isArray(snapshot.channels) ||
    !Array.isArray(snapshot.models)
  ) {
    throw new ApiError(502, 'INVALID_MODEL_CONFIGURATION', '模型管理响应不完整');
  }
  return {
    ...snapshot,
    channels: snapshot.channels.map((channel) => ({
      ...channel,
      endpoints: channel.endpoints ?? [],
      credentials: channel.credentials ?? [],
      ...(channel.upstreamModels && {
        upstreamModels: channel.upstreamModels.map((source) => ({
          ...source,
          prices: source.prices ?? [],
        })),
      }),
    })),
    models: snapshot.models.map((model) => ({
      ...model,
      prices: model.prices ?? [],
      routes: (model.routes ?? []).map((route) => ({ ...route, prices: route.prices ?? [] })),
    })),
  };
}

function requestHeaders(token?: string, headers?: Record<string, string>) {
  const result: Record<string, string> = { Accept: 'application/json', ...headers };
  if (token) {
    result.Authorization = `Bearer ${token}`;
  }
  return result;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers = requestHeaders(options.token, options.headers);
  if (options.binaryBody) {
    headers['Content-Type'] = 'application/octet-stream';
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body:
        options.binaryBody ??
        (options.body === undefined ? undefined : JSON.stringify(options.body)),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.cache ? { cache: options.cache } : {}),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', '无法连接控制面，请确认服务已启动');
  }

  options.onResponse?.(response);

  if (response.status === 204) {
    return undefined as T;
  }
  if (response.ok && options.responseType === 'blob') {
    return (await response.blob()) as T;
  }

  const text = await response.text();
  let payload: unknown;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = undefined;
    }
  }

  if (!response.ok) {
    const error = payload as ErrorPayload | undefined;
    throw new ApiError(
      response.status,
      error?.code ?? 'HTTP_ERROR',
      error?.message ?? `请求失败（${response.status}）`,
      error?.traceId,
    );
  }

  return payload as T;
}

/**
 * Upper bound for bounded collaboration artifact reads. 19_503 bytes keeps a
 * 6_500-character UTF-16 body readable (three bytes per code unit plus a BOM)
 * while refusing the multi-megabyte downloads the normal preview path allows.
 */
export const MAX_BOUNDED_COLLABORATION_ARTIFACT_BYTES = 19_503;

function artifactTooLarge(): ApiError {
  return new ApiError(413, 'ARTIFACT_TOO_LARGE', '文件超过安全读取上限。');
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The response is discarded either way.
  }
}

async function readBoundedArtifactBytes(
  path: string,
  token: string,
  limitBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(limitBytes) || limitBytes < 1) {
    throw new ApiError(0, 'INVALID_ARTIFACT_LIMIT', '文件读取上限无效。');
  }
  const limit = Math.min(limitBytes, MAX_BOUNDED_COLLABORATION_ARTIFACT_BYTES);

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: 'GET',
      headers: requestHeaders(token),
      redirect: 'error',
      cache: 'no-store',
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (signal?.aborted) {
      throw abortReason(signal);
    }
    if ((error as Error)?.name === 'AbortError') {
      throw error;
    }
    throw new ApiError(0, 'NETWORK_ERROR', '无法连接控制面，请确认服务已启动');
  }

  if (!response.ok) {
    await cancelResponseBody(response);
    throw new ApiError(response.status, 'HTTP_ERROR', `请求失败（${response.status}）`);
  }

  const declaredLength = response.headers.get('Content-Length')?.trim();
  if (declaredLength && /^\d+$/.test(declaredLength) && Number(declaredLength) > limit) {
    await cancelResponseBody(response);
    throw artifactTooLarge();
  }

  if (!response.body) {
    return new Uint8Array(0);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  if (signal?.aborted) {
    onAbort();
  } else {
    signal?.addEventListener('abort', onAbort, { once: true });
  }

  try {
    for (;;) {
      if (signal?.aborted) {
        throw abortReason(signal);
      }
      const { done, value } = await reader.read();
      if (signal?.aborted) {
        throw abortReason(signal);
      }
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      if (total + value.byteLength > limit) {
        await reader.cancel().catch(() => undefined);
        throw artifactTooLarge();
      }
      chunks.push(value);
      total += value.byteLength;
    }
    if (signal?.aborted) {
      throw abortReason(signal);
    }
  } catch (error) {
    if (signal?.aborted) {
      throw abortReason(signal);
    }
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try {
      reader.releaseLock();
    } catch {
      // A canceled reader may already have released its lock.
    }
  }

  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function requestWithRetryAfter<T>(path: string, options: RequestOptions) {
  let retryAfterSeconds: number | undefined;
  const data = await request<T>(path, {
    ...options,
    onResponse: (response) => {
      const raw = response.headers.get('Retry-After')?.trim() ?? '';
      if (/^\d{1,4}$/.test(raw)) {
        const value = Number(raw);
        if (value >= 1 && value <= 3600) retryAfterSeconds = value;
      }
    },
  });
  return { data, retryAfterSeconds };
}

type OfficialVideoWire = {
  id?: string;
  model?: string;
  capability?: string;
  status?: string;
  error?: ErrorPayload;
  result?: OfficialVideoClip;
  usage?: Record<string, number>;
  pointsMicros?: number;
};

type OfficialTranscriptionWire = {
  id?: string;
  model?: string;
  capability?: string;
  status?: string;
  result?: { text?: string };
  pointsMicros?: number;
};

function parseOfficialTranscription(
  data: OfficialTranscriptionWire | undefined,
  model: string,
  invocationId?: string,
  retryAfterSeconds?: number,
): OfficialTranscriptionInvocation {
  const invalid = new ApiError(502, 'INVALID_TRANSCRIPTION_RESPONSE', '网关返回了无效的转写结果');
  if (
    !data ||
    typeof data.id !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(data.id) ||
    data.model !== model ||
    data.capability !== 'transcription' ||
    (invocationId !== undefined && invocationId !== data.id)
  ) {
    throw invalid;
  }
  const { id, status } = data;
  if (status === 'running') return { id, status, retryAfterSeconds: retryAfterSeconds ?? 1 };
  if (status === 'failed') return { id, status };
  if (status === 'completed' && typeof data.result?.text === 'string') {
    return { id, status, result: { text: data.result.text }, pointsMicros: data.pointsMicros };
  }
  throw invalid;
}

function parseOfficialVideo(
  data: OfficialVideoWire | undefined,
  expected: { model?: string; invocationId?: string },
  retryAfterSeconds?: number,
): OfficialVideoInvocation {
  const invalid = new ApiError(502, 'INVALID_VIDEO_RESPONSE', '网关返回了无效的视频任务结果');
  if (
    !data ||
    typeof data.id !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(data.id) ||
    typeof data.model !== 'string' ||
    !data.model ||
    data.capability !== 'video_generation' ||
    (expected.model && expected.model !== data.model) ||
    (expected.invocationId && expected.invocationId !== data.id)
  )
    throw invalid;
  const details = { id: data.id, model: data.model, capability: data.capability } as const;
  if (data.status === 'running') {
    return { ...details, status: 'running', retryAfterSeconds: retryAfterSeconds ?? 1 };
  }
  if (data.status === 'failed') {
    throw new OfficialVideoJobFailedError(
      502,
      data.error?.code ?? 'VIDEO_GENERATION_FAILED',
      data.error?.message ?? '视频生成未完成',
      data.error?.traceId,
      data.id,
    );
  }
  const result = data.result;
  const metadata = result?.video;
  if (
    data.status !== 'completed' ||
    result?.mediaType !== 'video/mp4' ||
    typeof result.data !== 'string' ||
    !result.data ||
    !metadata ||
    !Number.isInteger(metadata.durationSeconds) ||
    metadata.durationSeconds < 4 ||
    metadata.durationSeconds > 15 ||
    !['768P', '2K'].includes(metadata.resolution) ||
    !['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'].includes(metadata.aspectRatio)
  )
    throw invalid;
  return {
    ...details,
    status: 'completed',
    result,
    usage: data.usage,
    pointsMicros: data.pointsMicros,
  };
}

function collaborationRoomsPath(orgId: string, roomId?: string) {
  const root = `/orgs/${encodeURIComponent(orgId)}/collaboration-rooms`;
  return roomId ? root + '/' + encodeURIComponent(roomId) : root;
}

function collaborationArtifactContentPath(orgId: string, roomId: string, artifactId: string) {
  return (
    collaborationRoomsPath(orgId, roomId) +
    '/artifacts/' +
    encodeURIComponent(artifactId) +
    '/content'
  );
}

function workspacePath(orgId: string, workspaceId: string) {
  return `/orgs/${encodeURIComponent(orgId)}/workspaces/${encodeURIComponent(workspaceId)}`;
}

function personalAppsPath(orgId: string) {
  return `/orgs/${encodeURIComponent(orgId)}/personal-apps`;
}

function personalAppPath(orgId: string, appId: string) {
  return `${personalAppsPath(orgId)}/${encodeURIComponent(appId)}`;
}

export const api = {
  dailyBriefPlan(token: string, orgId: string) {
    return request<{ plan: ApiDailyBriefPlan | null }>(
      `/orgs/${encodeURIComponent(orgId)}/daily-brief`,
      { token },
    );
  },

  saveDailyBriefPlan(token: string, orgId: string, body: ApiDailyBriefPlanInput) {
    return request<{ plan: ApiDailyBriefPlan }>(`/orgs/${encodeURIComponent(orgId)}/daily-brief`, {
      method: 'PUT',
      token,
      body,
    });
  },

  dailyBriefRuns(token: string, orgId: string, signal: AbortSignal) {
    return request<{ items: ApiDailyBriefRun[] }>(
      `/orgs/${encodeURIComponent(orgId)}/daily-brief/runs`,
      { token, signal },
    );
  },

  startDailyBrief(token: string, orgId: string, idempotencyKey: string) {
    return request<ApiDailyBriefRun>(`/orgs/${encodeURIComponent(orgId)}/daily-brief/runs`, {
      method: 'POST',
      token,
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  },

  qiyaoReleases(token: string, orgId: string, signal: AbortSignal) {
    return request<{ items: ApiQiyaoRelease[] }>(
      `/orgs/${encodeURIComponent(orgId)}/qiyao/releases`,
      { token, signal },
    );
  },

  downloadQiyaoRelease(
    token: string,
    orgId: string,
    release: ApiQiyaoRelease,
    signal: AbortSignal,
  ) {
    const id = encodeURIComponent(release.id);
    const version = encodeURIComponent(release.version);
    return request<Blob>(`/orgs/${encodeURIComponent(orgId)}/qiyao/releases/${id}/${version}`, {
      token,
      signal,
      responseType: 'blob',
      headers: { Accept: 'application/vnd.qiyao.dlc+json' },
    });
  },

  login(email: string, password: string) {
    return request<LoginResult>('/auth/login', {
      method: 'POST',
      body: { email, password },
    });
  },

  restoreBrowserSession(signal?: AbortSignal) {
    return request<LoginResult>('/auth/browser/restore', { method: 'POST', signal });
  },

  logoutBrowserSession() {
    return request<void>('/auth/browser/logout', { method: 'POST' });
  },

  me(token: string) {
    return request<ApiUser>('/me', { token });
  },

  apps(token: string, orgId: string) {
    return request<{ items: ApiApp[]; coreVersion?: string }>(
      `/orgs/${encodeURIComponent(orgId)}/apps`,
      { token },
    );
  },

  personalApps(token: string, orgId: string, signal?: AbortSignal) {
    return request<{ items: ApiPersonalApp[] }>(personalAppsPath(orgId), { token, signal });
  },

  personalApp(token: string, orgId: string, appId: string, signal?: AbortSignal) {
    return request<ApiPersonalApp>(personalAppPath(orgId, appId), { token, signal });
  },

  deletePersonalApp(token: string, orgId: string, appId: string) {
    return request<void>(personalAppPath(orgId, appId), { token, method: 'DELETE' });
  },

  personalAppVersions(token: string, orgId: string, appId: string, signal?: AbortSignal) {
    return request<{ items: ApiPersonalAppVersion[] }>(
      `${personalAppPath(orgId, appId)}/versions`,
      {
        token,
        signal,
      },
    );
  },

  personalAppVersion(
    token: string,
    orgId: string,
    appId: string,
    versionId: string,
    signal?: AbortSignal,
  ) {
    return request<ApiPersonalAppVersion & { definition: unknown }>(
      `${personalAppPath(orgId, appId)}/versions/${encodeURIComponent(versionId)}`,
      { token, signal },
    );
  },

  createPersonalProgramWebSession(
    token: string,
    orgId: string,
    appId: string,
    versionId: string,
    preview: boolean,
    options?: { mode?: 'browser' | 'window'; signal?: AbortSignal },
  ) {
    return request<ApiWorkspaceWebSession>(
      `${personalAppPath(orgId, appId)}/versions/${encodeURIComponent(versionId)}/web-session`,
      { token, method: 'POST', body: { preview, mode: options?.mode }, signal: options?.signal },
    );
  },

  personalAppRelease(token: string, orgId: string, appId: string, signal?: AbortSignal) {
    return request<ApiPersonalAppRelease>(`${personalAppPath(orgId, appId)}/release`, {
      token,
      signal,
    });
  },

  publishPersonalApp(
    token: string,
    orgId: string,
    appId: string,
    versionId: string,
    expectedVersionId: string,
  ) {
    return request<ApiPersonalAppRelease>(`${personalAppPath(orgId, appId)}/release`, {
      token,
      method: 'PUT',
      body: { versionId, expectedVersionId },
    });
  },

  personalAppRecords(token: string, orgId: string, appId: string, limit: number, offset: number) {
    return request<{ items: PersonalRecord[] }>(
      `${personalAppPath(orgId, appId)}/records?limit=${limit}&offset=${offset}`,
      { token },
    );
  },

  createPersonalAppRecord(token: string, orgId: string, appId: string, data: PersonalRecordData) {
    return request<PersonalRecord>(`${personalAppPath(orgId, appId)}/records`, {
      token,
      method: 'POST',
      body: { data },
    });
  },

  updatePersonalAppRecord(
    token: string,
    orgId: string,
    appId: string,
    recordId: string,
    data: PersonalRecordData,
    version: number,
  ) {
    return request<PersonalRecord>(
      `${personalAppPath(orgId, appId)}/records/${encodeURIComponent(recordId)}`,
      { token, method: 'PUT', body: { data, version } },
    );
  },

  deletePersonalAppRecord(
    token: string,
    orgId: string,
    appId: string,
    recordId: string,
    version: number,
  ) {
    return request<void>(
      `${personalAppPath(orgId, appId)}/records/${encodeURIComponent(recordId)}?version=${version}`,
      { token, method: 'DELETE' },
    );
  },

  uninstallApp(token: string, orgId: string, appId: string) {
    return request<void>(`/orgs/${encodeURIComponent(orgId)}/apps/${encodeURIComponent(appId)}`, {
      method: 'DELETE',
      token,
    });
  },

  appDetail(token: string, orgId: string, appId: string) {
    return request<ApiAppDetail>(
      `/orgs/${encodeURIComponent(orgId)}/apps/${encodeURIComponent(appId)}`,
      { token },
    );
  },

  getOfficialAppState(
    token: string,
    orgId: string,
    appId: string,
    signal?: AbortSignal,
  ): Promise<ApiOfficialAppUserState> {
    return request<ApiOfficialAppUserState>(
      `/orgs/${encodeURIComponent(orgId)}/apps/${encodeURIComponent(appId)}/user-state`,
      { token, signal },
    );
  },

  saveOfficialAppState(
    token: string,
    orgId: string,
    appId: string,
    state: ApiOfficialAppUserState,
    signal?: AbortSignal,
  ): Promise<ApiOfficialAppUserState> {
    return request<ApiOfficialAppUserState>(
      `/orgs/${encodeURIComponent(orgId)}/apps/${encodeURIComponent(appId)}/user-state`,
      { token, signal, method: 'PUT', body: state },
    );
  },

  createAppSession(token: string, orgId: string, appId: string) {
    return request<ApiAppSession>(
      `/orgs/${encodeURIComponent(orgId)}/apps/${encodeURIComponent(appId)}/session`,
      { method: 'POST', token, body: {} },
    );
  },

  platformApps(token: string) {
    return request<{ items: ApiApp[] }>('/platform/apps', { token });
  },

  setAppStatus(token: string, appId: string, status: 'published' | 'hidden') {
    return request<ApiApp>(`/platform/apps/${encodeURIComponent(appId)}/status`, {
      method: 'PUT',
      token,
      body: { status },
    });
  },

  reviewApp(token: string, orgId: string, appId: string, body: ApiReviewInput) {
    return request<ApiAppReview>(
      `/orgs/${encodeURIComponent(orgId)}/apps/${encodeURIComponent(appId)}/reviews`,
      { method: 'POST', token, body },
    );
  },

  upgradeApp(token: string, orgId: string, appId: string, scopes: string[]) {
    return request<ApiInstall>(
      `/orgs/${encodeURIComponent(orgId)}/apps/${encodeURIComponent(appId)}/upgrade`,
      { method: 'POST', token, body: { scopes } },
    );
  },

  install(
    token: string,
    orgId: string,
    appId: string,
    body: { version: string; scopes: string[]; idempotencyKey: string; subscribe?: boolean },
  ) {
    const { idempotencyKey, ...payload } = body;
    return request<ApiInstall>(
      `/orgs/${encodeURIComponent(orgId)}/apps/${encodeURIComponent(appId)}/install`,
      {
        method: 'POST',
        token,
        body: payload,
        headers: { 'Idempotency-Key': idempotencyKey },
      },
    );
  },

  subscribeApp(token: string, orgId: string, appId: string) {
    return request<ApiInstall>(
      `/orgs/${encodeURIComponent(orgId)}/apps/${encodeURIComponent(appId)}/subscribe`,
      { method: 'POST', token, body: {} },
    );
  },

  cancelAppSubscription(token: string, orgId: string, appId: string) {
    return request<ApiInstall>(
      `/orgs/${encodeURIComponent(orgId)}/apps/${encodeURIComponent(appId)}/subscription`,
      { method: 'DELETE', token },
    );
  },

  refundAppSubscription(token: string, orgId: string, appId: string) {
    return request<ApiInstall>(
      `/orgs/${encodeURIComponent(orgId)}/apps/${encodeURIComponent(appId)}/subscription/refund`,
      { method: 'POST', token, body: {} },
    );
  },

  /**
   * 审计列表。过滤条件与后端一致：action / resourceType / actorId 精确匹配，
   * from / to 为 RFC3339 时间戳，limit 上限 200。
   */
  audit(token: string, orgId: string, filters: ApiAuditFilters = {}) {
    const search = new URLSearchParams();
    search.set('limit', String(filters.limit ?? 20));
    if (filters.offset) {
      search.set('offset', String(filters.offset));
    }
    if (filters.action) {
      search.set('action', filters.action);
    }
    if (filters.resourceType) {
      search.set('resourceType', filters.resourceType);
    }
    if (filters.actorId) {
      search.set('actorId', filters.actorId);
    }
    if (filters.from) {
      search.set('from', filters.from);
    }
    if (filters.to) {
      search.set('to', filters.to);
    }
    return request<ApiAuditList>(`/orgs/${encodeURIComponent(orgId)}/audit?${search.toString()}`, {
      token,
    });
  },

  bids(
    token: string,
    orgId: string,
    params: { limit?: number; offset?: number; query?: string; level?: string } = {},
  ) {
    const search = new URLSearchParams();
    if (params.limit) {
      search.set('limit', String(params.limit));
    }
    if (params.offset) {
      search.set('offset', String(params.offset));
    }
    if (params.query) {
      search.set('query', params.query);
    }
    if (params.level) {
      search.set('level', params.level);
    }
    const queryString = search.toString();
    const suffix = queryString ? `?${queryString}` : '';
    return request<ApiBidList>(`/orgs/${encodeURIComponent(orgId)}/bids${suffix}`, { token });
  },

  bid(token: string, orgId: string, bidId: string) {
    return request<ApiBid>(`/orgs/${encodeURIComponent(orgId)}/bids/${encodeURIComponent(bidId)}`, {
      token,
    });
  },

  followBid(token: string, orgId: string, bidId: string, status = 'following', note = '') {
    return request<ApiBidFollow>(
      `/orgs/${encodeURIComponent(orgId)}/bids/${encodeURIComponent(bidId)}/follow`,
      { method: 'POST', token, body: { status, note } },
    );
  },

  unfollowBid(token: string, orgId: string, bidId: string) {
    return request<void>(
      `/orgs/${encodeURIComponent(orgId)}/bids/${encodeURIComponent(bidId)}/follow`,
      { method: 'DELETE', token },
    );
  },

  opportunities(
    token: string,
    orgId: string,
    params: { stage?: string; ownerId?: string; query?: string; limit?: number } = {},
  ) {
    const search = new URLSearchParams();
    if (params.stage) {
      search.set('stage', params.stage);
    }
    if (params.ownerId) {
      search.set('ownerId', params.ownerId);
    }
    if (params.query) {
      search.set('query', params.query);
    }
    if (params.limit) {
      search.set('limit', String(params.limit));
    }
    const suffix = search.toString() ? `?${search.toString()}` : '';
    return request<{ items: ApiOpportunity[]; total: number }>(
      `/orgs/${encodeURIComponent(orgId)}/opportunities${suffix}`,
      { token },
    );
  },

  opportunity(token: string, orgId: string, opportunityId: string) {
    return request<ApiOpportunity>(
      `/orgs/${encodeURIComponent(orgId)}/opportunities/${encodeURIComponent(opportunityId)}`,
      { token },
    );
  },

  opportunitySummary(token: string, orgId: string) {
    return request<ApiOpportunitySummary>(
      `/orgs/${encodeURIComponent(orgId)}/opportunities/summary`,
      { token },
    );
  },

  dashboard(token: string, orgId: string, days = 30) {
    return request<ApiDashboard>(
      `/orgs/${encodeURIComponent(orgId)}/dashboard?days=${encodeURIComponent(String(days))}`,
      { token },
    );
  },

  reports(
    token: string,
    orgId: string,
    params: { kind?: string; limit?: number; offset?: number } = {},
  ) {
    const search = new URLSearchParams();
    if (params.kind) {
      search.set('kind', params.kind);
    }
    if (params.limit) {
      search.set('limit', String(params.limit));
    }
    if (params.offset) {
      search.set('offset', String(params.offset));
    }
    const suffix = search.toString() ? `?${search.toString()}` : '';
    return request<ApiReportList>(`/orgs/${encodeURIComponent(orgId)}/reports${suffix}`, { token });
  },

  report(token: string, orgId: string, reportId: string) {
    return request<ApiReport>(
      `/orgs/${encodeURIComponent(orgId)}/reports/${encodeURIComponent(reportId)}`,
      { token },
    );
  },

  createReport(
    token: string,
    orgId: string,
    body: { kind: string; from?: string; to?: string; templateId?: string; title?: string },
  ) {
    return request<ApiReport>(`/orgs/${encodeURIComponent(orgId)}/reports`, {
      method: 'POST',
      token,
      body,
    });
  },

  async reportExportMarkdown(token: string, orgId: string, reportId: string): Promise<string> {
    const response = await fetch(
      `${API_BASE}/orgs/${encodeURIComponent(orgId)}/reports/${encodeURIComponent(
        reportId,
      )}/export?format=markdown`,
      { headers: { Accept: 'text/markdown', Authorization: `Bearer ${token}` } },
    );
    if (!response.ok) {
      throw new ApiError(response.status, 'EXPORT_FAILED', `导出失败（${response.status}）`);
    }
    return response.text();
  },

  reportDeliveries(token: string, orgId: string, reportId: string) {
    return request<{ items: ApiReportDelivery[] }>(
      `/orgs/${encodeURIComponent(orgId)}/reports/${encodeURIComponent(reportId)}/deliveries`,
      { token },
    );
  },

  sendReportDelivery(token: string, orgId: string, reportId: string, channelId: string) {
    return request<ApiReportDelivery>(
      `/orgs/${encodeURIComponent(orgId)}/reports/${encodeURIComponent(reportId)}/deliveries`,
      { method: 'POST', token, body: { channelId } },
    );
  },

  reportTemplates(token: string, orgId: string) {
    return request<{ items: ApiReportTemplate[] }>(
      `/orgs/${encodeURIComponent(orgId)}/report-templates`,
      { token },
    );
  },

  createReportTemplate(
    token: string,
    orgId: string,
    body: { name: string; kind: string; sections: string[]; isDefault: boolean },
  ) {
    return request<ApiReportTemplate>(`/orgs/${encodeURIComponent(orgId)}/report-templates`, {
      method: 'POST',
      token,
      body,
    });
  },

  updateReportTemplate(
    token: string,
    orgId: string,
    templateId: string,
    body: { name: string; kind: string; sections: string[]; isDefault: boolean },
  ) {
    return request<ApiReportTemplate>(
      `/orgs/${encodeURIComponent(orgId)}/report-templates/${encodeURIComponent(templateId)}`,
      { method: 'PUT', token, body },
    );
  },

  deleteReportTemplate(token: string, orgId: string, templateId: string) {
    return request<void>(
      `/orgs/${encodeURIComponent(orgId)}/report-templates/${encodeURIComponent(templateId)}`,
      { method: 'DELETE', token },
    );
  },

  reportChannels(token: string, orgId: string) {
    return request<{ items: ApiReportChannel[] }>(
      `/orgs/${encodeURIComponent(orgId)}/report-channels`,
      { token },
    );
  },

  createReportChannel(
    token: string,
    orgId: string,
    body: { name: string; type: string; targetUrl: string; secret: string; enabled: boolean },
  ) {
    return request<ApiReportChannel>(`/orgs/${encodeURIComponent(orgId)}/report-channels`, {
      method: 'POST',
      token,
      body,
    });
  },

  updateReportChannel(
    token: string,
    orgId: string,
    channelId: string,
    body: { name: string; type: string; targetUrl: string; secret: string; enabled: boolean },
  ) {
    return request<ApiReportChannel>(
      `/orgs/${encodeURIComponent(orgId)}/report-channels/${encodeURIComponent(channelId)}`,
      { method: 'PUT', token, body },
    );
  },

  deleteReportChannel(token: string, orgId: string, channelId: string) {
    return request<void>(
      `/orgs/${encodeURIComponent(orgId)}/report-channels/${encodeURIComponent(channelId)}`,
      { method: 'DELETE', token },
    );
  },

  reportSettings(token: string, orgId: string) {
    return request<ApiReportSchedule>(`/orgs/${encodeURIComponent(orgId)}/report-settings`, {
      token,
    });
  },

  updateReportSettings(
    token: string,
    orgId: string,
    body: { weeklyEnabled: boolean; monthlyEnabled: boolean },
  ) {
    return request<ApiReportSchedule>(`/orgs/${encodeURIComponent(orgId)}/report-settings`, {
      method: 'PUT',
      token,
      body,
    });
  },

  createOpportunity(token: string, orgId: string, body: ApiOpportunityInput) {
    return request<ApiOpportunity>(`/orgs/${encodeURIComponent(orgId)}/opportunities`, {
      method: 'POST',
      token,
      body,
    });
  },

  updateOpportunity(
    token: string,
    orgId: string,
    opportunityId: string,
    body: ApiOpportunityInput,
  ) {
    return request<ApiOpportunity>(
      `/orgs/${encodeURIComponent(orgId)}/opportunities/${encodeURIComponent(opportunityId)}`,
      { method: 'PUT', token, body },
    );
  },

  changeOpportunityStage(
    token: string,
    orgId: string,
    opportunityId: string,
    body: { stage: ApiOpportunityStage; note?: string; lostReason?: string },
  ) {
    return request<ApiOpportunity>(
      `/orgs/${encodeURIComponent(orgId)}/opportunities/${encodeURIComponent(opportunityId)}/stage`,
      { method: 'POST', token, body },
    );
  },

  addOpportunityActivity(
    token: string,
    orgId: string,
    opportunityId: string,
    body: ApiOpportunityActivityInput,
  ) {
    return request<ApiOpportunity>(
      `/orgs/${encodeURIComponent(orgId)}/opportunities/${encodeURIComponent(opportunityId)}/activities`,
      { method: 'POST', token, body },
    );
  },

  deleteOpportunity(token: string, orgId: string, opportunityId: string) {
    return request<void>(
      `/orgs/${encodeURIComponent(orgId)}/opportunities/${encodeURIComponent(opportunityId)}`,
      { method: 'DELETE', token },
    );
  },

  members(token: string, orgId: string, signal?: AbortSignal) {
    return request<{ items: ApiMember[] }>(`/orgs/${encodeURIComponent(orgId)}/members`, {
      token,
      signal,
    });
  },

  memberDevices(token: string, orgId: string, userId: string) {
    return request<{ items: ApiMemberDevice[] }>(
      `/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}/devices`,
      { token },
    );
  },

  revokeMemberDevice(token: string, orgId: string, userId: string, deviceId: string) {
    return request<void>(
      `/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}/devices/${encodeURIComponent(deviceId)}`,
      { method: 'DELETE', token },
    );
  },

  permissions(token: string, orgId: string) {
    return request<{ items: ApiPermissionDefinition[] }>(
      `/orgs/${encodeURIComponent(orgId)}/permissions`,
      { token },
    );
  },

  roles(token: string, orgId: string) {
    return request<{ items: ApiRoleDefinition[] }>(`/orgs/${encodeURIComponent(orgId)}/roles`, {
      token,
    });
  },

  createRole(token: string, orgId: string, body: ApiRoleInput) {
    return request<ApiRoleDefinition>(`/orgs/${encodeURIComponent(orgId)}/roles`, {
      method: 'POST',
      token,
      body,
    });
  },

  updateRole(token: string, orgId: string, roleId: string, body: ApiRoleInput) {
    return request<ApiRoleDefinition>(
      `/orgs/${encodeURIComponent(orgId)}/roles/${encodeURIComponent(roleId)}`,
      { method: 'PUT', token, body },
    );
  },

  deleteRole(token: string, orgId: string, roleId: string) {
    return request<void>(`/orgs/${encodeURIComponent(orgId)}/roles/${encodeURIComponent(roleId)}`, {
      method: 'DELETE',
      token,
    });
  },

  createMember(token: string, orgId: string, body: ApiMemberCreateInput) {
    return request<ApiMember>(`/orgs/${encodeURIComponent(orgId)}/members`, {
      method: 'POST',
      token,
      body,
    });
  },

  updateMember(token: string, orgId: string, userId: string, body: ApiMemberUpdateInput) {
    return request<ApiMember | { status: string; message: string; approval: ApiApproval }>(
      `/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}`,
      { method: 'PATCH', token, body },
    );
  },

  approvals(token: string, orgId: string, filters: ApiApprovalFilters = {}) {
    const params = new URLSearchParams();
    if (filters.status) params.set('status', filters.status);
    if (filters.kind) params.set('kind', filters.kind);
    if (filters.scope) params.set('scope', filters.scope);
    if (filters.q) params.set('q', filters.q);
    params.set('limit', String(filters.limit ?? 50));
    params.set('offset', String(filters.offset ?? 0));
    return request<ApiApprovalList>(
      `/orgs/${encodeURIComponent(orgId)}/approvals?${params.toString()}`,
      { token },
    );
  },

  approvalSummary(token: string, orgId: string) {
    return request<ApiApprovalSummary>(`/orgs/${encodeURIComponent(orgId)}/approvals/summary`, {
      token,
    });
  },

  approvalTemplates(token: string, orgId: string) {
    return request<{ items: ApiApprovalTemplate[] }>(
      `/orgs/${encodeURIComponent(orgId)}/approval-templates`,
      { token },
    );
  },

  createApprovalTemplate(token: string, orgId: string, body: ApiApprovalTemplateInput) {
    return request<ApiApprovalTemplate>(`/orgs/${encodeURIComponent(orgId)}/approval-templates`, {
      method: 'POST',
      token,
      body,
    });
  },

  deleteApprovalTemplate(token: string, orgId: string, templateId: string) {
    return request<void>(
      `/orgs/${encodeURIComponent(orgId)}/approval-templates/${encodeURIComponent(templateId)}`,
      { method: 'DELETE', token },
    );
  },

  addApprovalApprover(
    token: string,
    orgId: string,
    approvalId: string,
    approverId: string,
    comment = '',
  ) {
    return request<ApiApproval>(
      `/orgs/${encodeURIComponent(orgId)}/approvals/${encodeURIComponent(approvalId)}/add-approver`,
      { method: 'POST', token, body: { approverId, comment } },
    );
  },

  transferApproval(
    token: string,
    orgId: string,
    approvalId: string,
    toUserId: string,
    comment = '',
  ) {
    return request<ApiApproval>(
      `/orgs/${encodeURIComponent(orgId)}/approvals/${encodeURIComponent(approvalId)}/transfer`,
      { method: 'POST', token, body: { toUserId, comment } },
    );
  },

  remindApproval(token: string, orgId: string, approvalId: string) {
    return request<ApiApproval>(
      `/orgs/${encodeURIComponent(orgId)}/approvals/${encodeURIComponent(approvalId)}/remind`,
      { method: 'POST', token, body: {} },
    );
  },

  addApprovalComment(token: string, orgId: string, approvalId: string, body: string) {
    return request<ApiApproval>(
      `/orgs/${encodeURIComponent(orgId)}/approvals/${encodeURIComponent(approvalId)}/comments`,
      { method: 'POST', token, body: { body } },
    );
  },

  batchApprovals(
    token: string,
    orgId: string,
    ids: string[],
    action: 'approve' | 'reject',
    comment = '',
  ) {
    return request<ApiApprovalBatchResult>(`/orgs/${encodeURIComponent(orgId)}/approvals/batch`, {
      method: 'POST',
      token,
      body: { ids, action, comment },
    });
  },

  approvalPolicies(token: string, orgId: string) {
    return request<{ items: ApiApprovalPolicy[] }>(
      `/orgs/${encodeURIComponent(orgId)}/approval-policies`,
      { token },
    );
  },

  upsertApprovalPolicy(
    token: string,
    orgId: string,
    kind: string,
    body: { highRisk: boolean; minApprovers: number },
  ) {
    return request<ApiApprovalPolicy>(
      `/orgs/${encodeURIComponent(orgId)}/approval-policies/${encodeURIComponent(kind)}`,
      { method: 'PUT', token, body },
    );
  },

  auditAnchor(token: string, orgId: string) {
    return request<ApiAuditAnchor>(`/orgs/${encodeURIComponent(orgId)}/audit/anchor`, { token });
  },

  approval(token: string, orgId: string, approvalId: string) {
    return request<ApiApproval>(
      `/orgs/${encodeURIComponent(orgId)}/approvals/${encodeURIComponent(approvalId)}`,
      { token },
    );
  },

  createApproval(token: string, orgId: string, body: ApiApprovalCreate) {
    return request<ApiApproval>(`/orgs/${encodeURIComponent(orgId)}/approvals`, {
      method: 'POST',
      token,
      body,
    });
  },

  submitApproval(token: string, orgId: string, approvalId: string) {
    return request<ApiApproval>(
      `/orgs/${encodeURIComponent(orgId)}/approvals/${encodeURIComponent(approvalId)}/submit`,
      { method: 'POST', token, body: {} },
    );
  },

  approveApproval(token: string, orgId: string, approvalId: string, comment = '') {
    return request<ApiApproval>(
      `/orgs/${encodeURIComponent(orgId)}/approvals/${encodeURIComponent(approvalId)}/approve`,
      { method: 'POST', token, body: { comment } },
    );
  },

  rejectApproval(token: string, orgId: string, approvalId: string, comment = '') {
    return request<ApiApproval>(
      `/orgs/${encodeURIComponent(orgId)}/approvals/${encodeURIComponent(approvalId)}/reject`,
      { method: 'POST', token, body: { comment } },
    );
  },

  cancelApproval(token: string, orgId: string, approvalId: string) {
    return request<ApiApproval>(
      `/orgs/${encodeURIComponent(orgId)}/approvals/${encodeURIComponent(approvalId)}/cancel`,
      { method: 'POST', token, body: {} },
    );
  },

  decks(token: string, orgId: string, limit = 20, signal?: AbortSignal) {
    return request<{ items: ApiDeckSummary[] }>(
      `/orgs/${encodeURIComponent(orgId)}/decks?limit=${limit}`,
      { token, signal },
    );
  },

  deck(token: string, orgId: string, deckId: string, signal?: AbortSignal) {
    return request<ApiDeck>(
      `/orgs/${encodeURIComponent(orgId)}/decks/${encodeURIComponent(deckId)}`,
      {
        token,
        signal,
      },
    );
  },

  createDeck(
    token: string,
    orgId: string,
    body: ApiDeckInput,
    idempotencyKey?: string,
    signal?: AbortSignal,
  ) {
    return request<ApiDeck>(`/orgs/${encodeURIComponent(orgId)}/decks`, {
      method: 'POST',
      token,
      body,
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      signal,
    });
  },

  updateDeck(
    token: string,
    orgId: string,
    deckId: string,
    body: ApiDeckInput,
    expectedVersion?: number,
    signal?: AbortSignal,
  ) {
    return request<ApiDeck>(
      `/orgs/${encodeURIComponent(orgId)}/decks/${encodeURIComponent(deckId)}`,
      {
        method: 'PUT',
        token,
        body,
        headers: expectedVersion === undefined ? undefined : { 'If-Match': `"${expectedVersion}"` },
        signal,
      },
    );
  },

  billingSummary(token: string, orgId: string, days = 7) {
    return request<ApiBillingSummary>(
      `/orgs/${encodeURIComponent(orgId)}/billing/summary?days=${days}`,
      { token },
    );
  },

  billingLedger(token: string, orgId: string, limit = 8, offset = 0) {
    const query = new URLSearchParams({ limit: String(limit) });
    if (offset > 0) query.set('offset', String(offset));
    return request<{ items: ApiBillingLedgerEntry[]; limit: number; offset: number }>(
      `/orgs/${encodeURIComponent(orgId)}/billing/ledger?${query}`,
      { token },
    );
  },

  billingWallet(token: string, orgId: string) {
    return request<ApiBillingWallet>(`/orgs/${encodeURIComponent(orgId)}/billing/wallet`, {
      token,
    });
  },

  topUpBillingWallet(token: string, orgId: string, amountMicros: number, idempotencyKey: string) {
    return request<ApiBillingWallet>(`/orgs/${encodeURIComponent(orgId)}/billing/topup`, {
      method: 'POST',
      token,
      headers: { 'Idempotency-Key': idempotencyKey },
      body: { amountMicros },
    });
  },

  pilotStatus(token: string, orgId: string) {
    return request<ApiPilotStatus>(pilotPath(orgId), { token });
  },

  redeemPilotInvite(token: string, orgId: string, code: string) {
    return request<ApiPilotStatus>(`${pilotPath(orgId)}/redeem`, {
      method: 'POST',
      token,
      body: { code },
    });
  },

  pilotCreditRequests(token: string, orgId: string) {
    return request<{ items: ApiPilotCreditRequest[] }>(`${pilotPath(orgId)}/credit-requests`, {
      token,
    });
  },

  requestPilotCredit(
    token: string,
    orgId: string,
    body: { amountMicros: number; reason: string },
    idempotencyKey: string,
  ) {
    return request<ApiPilotCreditRequest>(`${pilotPath(orgId)}/credit-requests`, {
      method: 'POST',
      token,
      body,
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  },

  decidePilotCredit(token: string, orgId: string, id: string, body: ApiPilotDecision) {
    return request<ApiPilotCreditRequest>(
      `${pilotPath(orgId)}/credit-requests/${encodeURIComponent(id)}/decision`,
      { method: 'POST', token, body },
    );
  },

  pilotInvites(token: string, orgId: string) {
    return request<{ items: ApiPilotInvite[] }>(`${pilotPath(orgId)}/invites`, { token });
  },

  issuePilotInvite(
    token: string,
    orgId: string,
    body: { userId: string; tier: ApiPilotTier; grantPoints?: number },
  ) {
    return request<ApiPilotInvite & { code: string }>(`${pilotPath(orgId)}/invites`, {
      method: 'POST',
      token,
      body,
    });
  },

  revokePilotInvite(token: string, orgId: string, id: string) {
    return request<void>(`${pilotPath(orgId)}/invites/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      token,
    });
  },

  modelAdapters(token: string) {
    return request<ApiModelAdapters>('/model-adapters', { token });
  },

  async modelOperations(token: string) {
    return normalizeModelOperations(await request<ModelOperations>('/model-operations', { token }));
  },

  async saveModelOperations(token: string, body: ModelConfiguration) {
    const snapshot = await request<ModelOperations | undefined>('/model-operations', {
      method: 'PUT',
      token,
      body,
    });
    return snapshot && normalizeModelOperations(snapshot);
  },

  saveModelCredential(token: string, id: string, revision: number, apiKey: string) {
    return request<void>(`/model-operations/credentials/${encodeURIComponent(id)}`, {
      method: 'PUT',
      token,
      body: { revision, apiKey },
    });
  },

  discoverModelCredential(token: string, credentialId: string) {
    return request<{ items: { id: string }[] }>(
      `/model-operations/credentials/${encodeURIComponent(credentialId)}/models`,
      { method: 'POST', token },
    );
  },

  async testModelRoute(
    token: string,
    routeId: string,
    capability: ModelCapability,
    options: { signal?: AbortSignal; expectedRevision?: number } = {},
  ) {
    const { data, retryAfterSeconds } = await requestWithRetryAfter<ModelRouteTestResult>(
      '/model-operations/test',
      {
        method: 'POST',
        token,
        signal: options.signal,
        body: { routeId, capability, expectedRevision: options.expectedRevision },
      },
    );
    return data?.status === 'running' && retryAfterSeconds !== undefined
      ? { ...data, retryAfterSeconds }
      : data;
  },

  listOfficialModels(token: string, orgId: string, signal?: AbortSignal) {
    return request<{ models: OfficialModelCatalogItem[] }>(
      `/orgs/${encodeURIComponent(orgId)}/qiyao/models`,
      { token, signal },
    );
  },

  async submitOfficialTranscription(
    token: string,
    orgId: string,
    model: string,
    input: OfficialTranscriptionInput,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<OfficialTranscriptionInvocation> {
    const { data, retryAfterSeconds } = await requestWithRetryAfter<OfficialTranscriptionWire>(
      `/orgs/${encodeURIComponent(orgId)}/qiyao/model-invocations`,
      {
        method: 'POST',
        token,
        signal,
        headers: { 'Idempotency-Key': idempotencyKey },
        body: { model, capability: 'transcription', input },
      },
    );
    return parseOfficialTranscription(data, model, undefined, retryAfterSeconds);
  },

  async getOfficialTranscription(
    token: string,
    orgId: string,
    model: string,
    invocationId: string,
    signal?: AbortSignal,
  ): Promise<OfficialTranscriptionInvocation> {
    const { data, retryAfterSeconds } = await requestWithRetryAfter<OfficialTranscriptionWire>(
      `/orgs/${encodeURIComponent(orgId)}/qiyao/model-invocations/${encodeURIComponent(invocationId)}`,
      { token, signal },
    );
    return parseOfficialTranscription(data, model, invocationId, retryAfterSeconds);
  },

  async submitOfficialVideo(
    token: string,
    orgId: string,
    modelId: string,
    input: OfficialVideoInput,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<OfficialVideoInvocation> {
    const { data, retryAfterSeconds } = await requestWithRetryAfter<OfficialVideoWire>(
      `/orgs/${encodeURIComponent(orgId)}/qiyao/model-invocations`,
      {
        method: 'POST',
        token,
        signal,
        headers: { 'Idempotency-Key': idempotencyKey },
        body: { model: modelId, capability: 'video_generation', input },
      },
    );
    return parseOfficialVideo(data, { model: modelId }, retryAfterSeconds);
  },

  async getOfficialVideo(
    token: string,
    orgId: string,
    invocationId: string,
    signal?: AbortSignal,
  ): Promise<OfficialVideoInvocation> {
    const { data, retryAfterSeconds } = await requestWithRetryAfter<OfficialVideoWire>(
      `/orgs/${encodeURIComponent(orgId)}/qiyao/model-invocations/${encodeURIComponent(invocationId)}`,
      { token, signal },
    );
    return parseOfficialVideo(data, { invocationId }, retryAfterSeconds);
  },

  saveModelAdapter(token: string, id: string, body: Omit<ApiModelAdapter, 'id'>) {
    return request<ApiModelAdapter>(`/model-adapters/${encodeURIComponent(id)}`, {
      method: 'PUT',
      token,
      body,
    });
  },

  upsertBudget(
    token: string,
    orgId: string,
    body: { scope: 'tenant' | 'model' | 'app'; scopeId?: string; limitMicros: number },
  ) {
    return request<ApiBillingBudget>(`/orgs/${encodeURIComponent(orgId)}/billing/budgets`, {
      method: 'POST',
      token,
      body,
    });
  },

  conversations(token: string, orgId: string, limit = 30) {
    return request<{ items: ApiConversation[] }>(
      `/orgs/${encodeURIComponent(orgId)}/copilot/conversations?limit=${limit}`,
      { token },
    );
  },

  conversation(token: string, orgId: string, conversationId: string) {
    return request<ApiConversation>(
      `/orgs/${encodeURIComponent(orgId)}/copilot/conversations/${encodeURIComponent(conversationId)}`,
      { token },
    );
  },

  createConversation(token: string, orgId: string, body: { title?: string; model?: string } = {}) {
    return request<ApiConversation>(`/orgs/${encodeURIComponent(orgId)}/copilot/conversations`, {
      method: 'POST',
      token,
      body,
    });
  },

  deleteConversation(token: string, orgId: string, conversationId: string) {
    return request<void>(
      `/orgs/${encodeURIComponent(orgId)}/copilot/conversations/${encodeURIComponent(conversationId)}`,
      { method: 'DELETE', token },
    );
  },

  copilotModels(token: string, orgId: string) {
    return request<{ items: ApiCopilotModel[]; gatewayAvailable: boolean }>(
      `/orgs/${encodeURIComponent(orgId)}/copilot/models`,
      { token },
    );
  },

  approveToolCall(token: string, orgId: string, toolCallId: string) {
    return request<ApiCopilotToolCall>(
      `/orgs/${encodeURIComponent(orgId)}/copilot/tool-calls/${encodeURIComponent(toolCallId)}/approve`,
      { method: 'POST', token },
    );
  },

  rejectToolCall(token: string, orgId: string, toolCallId: string) {
    return request<ApiCopilotToolCall>(
      `/orgs/${encodeURIComponent(orgId)}/copilot/tool-calls/${encodeURIComponent(toolCallId)}/reject`,
      { method: 'POST', token },
    );
  },

  employees(token: string, orgId: string) {
    return request<{ items: ApiEmployee[] }>(`/orgs/${encodeURIComponent(orgId)}/employees`, {
      token,
    });
  },

  employeeSummary(token: string, orgId: string) {
    return request<ApiEmployeeSummary>(`/orgs/${encodeURIComponent(orgId)}/employees/summary`, {
      token,
    });
  },

  employee(token: string, orgId: string, employeeId: string) {
    return request<ApiEmployee>(
      `/orgs/${encodeURIComponent(orgId)}/employees/${encodeURIComponent(employeeId)}`,
      { token },
    );
  },

  createEmployee(token: string, orgId: string, body: ApiEmployeeInput) {
    return request<ApiEmployee>(`/orgs/${encodeURIComponent(orgId)}/employees`, {
      method: 'POST',
      token,
      body,
    });
  },

  updateEmployee(token: string, orgId: string, employeeId: string, body: ApiEmployeeInput) {
    return request<ApiEmployee>(
      `/orgs/${encodeURIComponent(orgId)}/employees/${encodeURIComponent(employeeId)}`,
      { method: 'PUT', token, body },
    );
  },

  deleteEmployee(token: string, orgId: string, employeeId: string) {
    return request<void>(
      `/orgs/${encodeURIComponent(orgId)}/employees/${encodeURIComponent(employeeId)}`,
      { method: 'DELETE', token },
    );
  },

  runEmployee(token: string, orgId: string, employeeId: string, input = '') {
    return request<ApiEmployeeRun>(
      `/orgs/${encodeURIComponent(orgId)}/employees/${encodeURIComponent(employeeId)}/run`,
      { method: 'POST', token, body: { input } },
    );
  },

  employeeRuns(token: string, orgId: string, employeeId = '', limit = 30) {
    const path = employeeId
      ? `/orgs/${encodeURIComponent(orgId)}/employees/${encodeURIComponent(employeeId)}/runs`
      : `/orgs/${encodeURIComponent(orgId)}/employee-runs`;
    return request<{ items: ApiEmployeeRun[] }>(`${path}?limit=${limit}`, { token });
  },

  employeeRun(token: string, orgId: string, runId: string) {
    return request<ApiEmployeeRun>(
      `/orgs/${encodeURIComponent(orgId)}/employee-runs/${encodeURIComponent(runId)}`,
      { token },
    );
  },

  employeeBillingOverview(token: string, orgId: string, month: string) {
    const search = new URLSearchParams({ month });
    return request<ApiEmployeeBillingOverview>(
      `/orgs/${encodeURIComponent(orgId)}/billing/employees?${search.toString()}`,
      { token },
    );
  },

  employeeBillingDetail(token: string, orgId: string, employeeId: string, month: string) {
    const search = new URLSearchParams({ month });
    return request<ApiEmployeeBillingDetail>(
      `/orgs/${encodeURIComponent(orgId)}/employees/${encodeURIComponent(employeeId)}/billing?${search.toString()}`,
      { token },
    );
  },

  createAgentTask(
    token: string,
    orgId: string,
    body: {
      employeeId?: string;
      title?: string;
      input: string;
      model?: string;
      externalId?: string;
    },
    idempotencyKey = '',
  ) {
    return request<ApiAgentTaskEnvelope>(`/orgs/${encodeURIComponent(orgId)}/agent/tasks`, {
      method: 'POST',
      token,
      body,
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    });
  },

  agentTasks(token: string, orgId: string, limit: number, signal?: AbortSignal) {
    return request<{ items: ApiAgentTaskEnvelope[] }>(
      `/orgs/${encodeURIComponent(orgId)}/agent/tasks?limit=${limit}`,
      { token, signal },
    );
  },

  agentTask(token: string, orgId: string, taskId: string, signal?: AbortSignal) {
    return request<ApiAgentTaskEnvelope>(
      `/orgs/${encodeURIComponent(orgId)}/agent/tasks/${encodeURIComponent(taskId)}`,
      { token, signal },
    );
  },

  notifications(
    token: string,
    orgId: string,
    params: { cursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ) {
    const search = new URLSearchParams();
    if (params.cursor) search.set('cursor', params.cursor);
    if (params.limit) search.set('limit', String(params.limit));
    const query = search.toString();
    return request<{ items: ApiUserNotification[]; nextCursor?: string }>(
      `/orgs/${encodeURIComponent(orgId)}/notifications${query ? `?${query}` : ''}`,
      { token, signal },
    );
  },

  markNotificationsRead(token: string, orgId: string, ids: string[]) {
    return request<{ marked: number }>(`/orgs/${encodeURIComponent(orgId)}/notifications/read`, {
      method: 'POST',
      token,
      body: { ids },
    });
  },

  desktopTokens(token: string, orgId: string) {
    return request<{ items: ApiDesktopToken[] }>(
      `/orgs/${encodeURIComponent(orgId)}/desktop/tokens`,
      { token },
    );
  },

  createDesktopToken(
    token: string,
    orgId: string,
    body: { name: string; scopes: string[]; expiresInDays: number; dailyTaskLimit?: number },
  ) {
    return request<ApiDesktopToken>(`/orgs/${encodeURIComponent(orgId)}/desktop/tokens`, {
      method: 'POST',
      token,
      body,
    });
  },

  revokeDesktopToken(token: string, orgId: string, tokenId: string) {
    return request<void>(
      `/orgs/${encodeURIComponent(orgId)}/desktop/tokens/${encodeURIComponent(tokenId)}`,
      { method: 'DELETE', token },
    );
  },

  desktopEmployees(token: string, orgId: string) {
    return request<{ items: ApiDesktopEmployeeOption[] }>(
      `/orgs/${encodeURIComponent(orgId)}/desktop/employees`,
      { token },
    );
  },

  desktopTasks(token: string, orgId: string, status = '', limit = 30, signal?: AbortSignal) {
    const search = new URLSearchParams({ limit: String(limit) });
    if (status) {
      search.set('status', status);
    }
    return request<{ items: ApiDesktopTask[] }>(
      `/orgs/${encodeURIComponent(orgId)}/desktop/tasks?${search.toString()}`,
      { token, signal },
    );
  },

  desktopTask(token: string, orgId: string, taskId: string, signal?: AbortSignal) {
    return request<ApiDesktopTask>(
      `/orgs/${encodeURIComponent(orgId)}/desktop/tasks/${encodeURIComponent(taskId)}`,
      { token, signal },
    );
  },

  desktopConfirmations(
    token: string,
    orgId: string,
    params: { status?: ApiTaskConfirmationStatus; limit?: number } = {},
    signal?: AbortSignal,
  ) {
    const search = new URLSearchParams({ limit: String(params.limit ?? 30) });
    if (params.status) {
      search.set('status', params.status);
    }
    return request<{ items: ApiTaskConfirmation[] }>(
      `/orgs/${encodeURIComponent(orgId)}/desktop/confirmations?${search.toString()}`,
      { token, signal },
    );
  },

  decideDesktopConfirmation(
    token: string,
    orgId: string,
    confirmationId: string,
    body: ApiTaskConfirmationDecision,
  ) {
    return request<ApiTaskConfirmation>(
      `/orgs/${encodeURIComponent(orgId)}/desktop/confirmations/${encodeURIComponent(
        confirmationId,
      )}/decide`,
      { method: 'POST', token, body },
    );
  },

  createDesktopTask(
    token: string,
    orgId: string,
    body: { employeeId?: string; title?: string; input: string; model?: string },
  ) {
    return request<ApiDesktopTask>(`/orgs/${encodeURIComponent(orgId)}/desktop/tasks`, {
      method: 'POST',
      token,
      body,
    });
  },

  cancelDesktopTask(token: string, orgId: string, taskId: string) {
    return request<ApiDesktopTask>(
      `/orgs/${encodeURIComponent(orgId)}/desktop/tasks/${encodeURIComponent(taskId)}/cancel`,
      { method: 'POST', token, body: {} },
    );
  },

  desktopWebhooks(token: string, orgId: string) {
    return request<{ items: ApiDesktopWebhook[] }>(
      `/orgs/${encodeURIComponent(orgId)}/desktop/webhooks`,
      { token },
    );
  },

  createDesktopWebhook(token: string, orgId: string, body: { url: string; events: string[] }) {
    return request<ApiDesktopWebhook>(`/orgs/${encodeURIComponent(orgId)}/desktop/webhooks`, {
      method: 'POST',
      token,
      body,
    });
  },

  deleteDesktopWebhook(token: string, orgId: string, webhookId: string) {
    return request<void>(
      `/orgs/${encodeURIComponent(orgId)}/desktop/webhooks/${encodeURIComponent(webhookId)}`,
      { method: 'DELETE', token },
    );
  },

  // WorkBuddy 设备接入：配对码、设备列表与撤销。
  workBuddyPairingCode(token: string, orgId: string) {
    return request<ApiWorkBuddyPairingCode>(
      `/orgs/${encodeURIComponent(orgId)}/workbuddy/pairing-codes`,
      { method: 'POST', token, body: {} },
    );
  },

  workBuddyDevices(token: string, orgId: string) {
    return request<{ items: ApiWorkBuddyDevice[] }>(
      `/orgs/${encodeURIComponent(orgId)}/workbuddy/devices`,
      { token },
    );
  },

  revokeWorkBuddyDevice(token: string, orgId: string, deviceId: string) {
    return request<void>(
      `/orgs/${encodeURIComponent(orgId)}/workbuddy/devices/${encodeURIComponent(deviceId)}/revoke`,
      { method: 'POST', token, body: {} },
    );
  },

  workBuddyTasks(token: string, orgId: string, limit = 30) {
    return request<{ items: ApiWorkBuddyTask[] }>(
      `/orgs/${encodeURIComponent(orgId)}/workbuddy/tasks?limit=${limit}`,
      { token },
    );
  },

  createWorkBuddyTask(
    token: string,
    orgId: string,
    body: { deviceId: string; kind: string; input?: Record<string, unknown> },
  ) {
    return request<ApiWorkBuddyTask>(`/orgs/${encodeURIComponent(orgId)}/workbuddy/tasks`, {
      method: 'POST',
      token,
      body: { ...body, input: body.input ?? {} },
    });
  },

  // 浏览器会话：创建、列表、接管/释放、关闭与动作下发。
  browserSessions(
    token: string,
    orgId: string,
    params: { deviceId?: string; limit?: number } = {},
  ) {
    const search = new URLSearchParams();
    if (params.deviceId) {
      search.set('deviceId', params.deviceId);
    }
    search.set('limit', String(params.limit ?? 30));
    return request<{ items: ApiBrowserSession[] }>(
      `/orgs/${encodeURIComponent(orgId)}/browser/sessions?${search.toString()}`,
      { token },
    );
  },

  createBrowserSession(
    token: string,
    orgId: string,
    body: { deviceId: string; url?: string; viewport?: ApiBrowserViewport; openTask?: boolean },
  ) {
    return request<ApiBrowserSession>(`/orgs/${encodeURIComponent(orgId)}/browser/sessions`, {
      method: 'POST',
      token,
      body,
    });
  },

  /** takeover=true 发起接管（额外要求 device.manage），false 释放接管。 */
  takeoverBrowserSession(token: string, orgId: string, sessionId: string, takeover = true) {
    return request<ApiBrowserSession>(
      `/orgs/${encodeURIComponent(orgId)}/browser/sessions/${encodeURIComponent(sessionId)}/takeover`,
      { method: 'POST', token, body: { takeover } },
    );
  },

  closeBrowserSession(token: string, orgId: string, sessionId: string) {
    return request<ApiBrowserSession>(
      `/orgs/${encodeURIComponent(orgId)}/browser/sessions/${encodeURIComponent(sessionId)}/close`,
      { method: 'POST', token, body: {} },
    );
  },

  /**
   * 下发浏览器动作。upload / download / file_input / eval 属敏感动作，
   * 必须带已通过的 approvalId，否则后端返回 428 APPROVAL_REQUIRED。
   */
  dispatchBrowserAction(
    token: string,
    orgId: string,
    sessionId: string,
    body: { action: string; params?: Record<string, unknown>; approvalId?: string },
  ) {
    return request<ApiWorkBuddyTask>(
      `/orgs/${encodeURIComponent(orgId)}/browser/sessions/${encodeURIComponent(sessionId)}/actions`,
      {
        method: 'POST',
        token,
        body: { ...body, params: body.params ?? {} },
      },
    );
  },

  ensureWorkspace(token: string, orgId: string, signal?: AbortSignal) {
    return request<ApiWorkspace>(`/orgs/${encodeURIComponent(orgId)}/workspaces`, {
      method: 'POST',
      token,
      signal,
    });
  },

  listWorkspaces(token: string, orgId: string, signal?: AbortSignal) {
    return request<{ items: ApiWorkspace[]; runtimeConfigured?: boolean }>(
      `/orgs/${encodeURIComponent(orgId)}/workspaces`,
      {
        token,
        signal,
      },
    );
  },

  getWorkspaceRuntimePolicy(
    token: string,
    orgId: string,
    workspaceId: string,
    signal?: AbortSignal,
  ) {
    return request<ApiWorkspaceRuntimePolicyView>(
      `${workspacePath(orgId, workspaceId)}/runtime-policy`,
      {
        token,
        signal,
      },
    );
  },

  updateWorkspaceRuntimePolicy(
    token: string,
    orgId: string,
    workspaceId: string,
    body: ApiWorkspaceRuntimePolicy,
    signal?: AbortSignal,
  ) {
    return request<ApiWorkspaceRuntimePolicyView>(
      `${workspacePath(orgId, workspaceId)}/runtime-policy`,
      {
        method: 'PUT',
        token,
        body,
        signal,
      },
    );
  },

  webFetch(token: string, orgId: string, workspaceId: string, url: string, signal?: AbortSignal) {
    return request<ApiWebPage>(`${workspacePath(orgId, workspaceId)}/web/fetch`, {
      method: 'POST',
      token,
      body: { url },
      signal,
    });
  },

  webSavePage(
    token: string,
    orgId: string,
    workspaceId: string,
    body: ApiWebSaveRequest,
    signal?: AbortSignal,
  ) {
    return request<ApiWebSaveResult>(`${workspacePath(orgId, workspaceId)}/web/save`, {
      method: 'POST',
      token,
      body,
      signal,
    });
  },

  listWorkspaceFiles(
    token: string,
    orgId: string,
    workspaceId: string,
    path: string,
    signal: AbortSignal,
  ) {
    return request<ApiWorkspaceFiles>(
      `${workspacePath(orgId, workspaceId)}/files?path=${encodeURIComponent(path)}`,
      { token, signal },
    );
  },

  createWorkspaceFolder(
    token: string,
    orgId: string,
    workspaceId: string,
    path: string,
    signal: AbortSignal,
  ) {
    return request<void>(`${workspacePath(orgId, workspaceId)}/files/mkdir`, {
      method: 'POST',
      token,
      body: { path },
      signal,
    });
  },

  renameWorkspaceFile(
    token: string,
    orgId: string,
    workspaceId: string,
    from: string,
    to: string,
    signal: AbortSignal,
  ) {
    return request<void>(`${workspacePath(orgId, workspaceId)}/files/rename`, {
      method: 'POST',
      token,
      body: { from, to },
      signal,
    });
  },

  deleteWorkspaceFile(
    token: string,
    orgId: string,
    workspaceId: string,
    path: string,
    signal: AbortSignal,
  ) {
    return request<void>(
      `${workspacePath(orgId, workspaceId)}/files?path=${encodeURIComponent(path)}`,
      { method: 'DELETE', token, signal },
    );
  },

  uploadWorkspaceFile(
    token: string,
    orgId: string,
    workspaceId: string,
    path: string,
    file: File,
    signal: AbortSignal,
    mode: 'create' | 'replace' = 'replace',
  ) {
    return request<void>(
      `${workspacePath(orgId, workspaceId)}/content?path=${encodeURIComponent(path)}`,
      {
        method: mode === 'create' ? 'POST' : 'PUT',
        token,
        binaryBody: file,
        signal,
        headers: mode === 'create' ? { 'If-None-Match': '*' } : undefined,
      },
    );
  },

  downloadWorkspaceFile(
    token: string,
    orgId: string,
    workspaceId: string,
    path: string,
    signal: AbortSignal,
  ) {
    return request<Blob>(
      `${workspacePath(orgId, workspaceId)}/content?path=${encodeURIComponent(path)}`,
      { token, signal, responseType: 'blob' },
    );
  },

  startWorkspace(token: string, orgId: string, workspaceId: string) {
    return request<ApiWorkspace>(
      `/orgs/${encodeURIComponent(orgId)}/workspaces/${encodeURIComponent(workspaceId)}/start`,
      { method: 'POST', token },
    );
  },

  stopWorkspace(token: string, orgId: string, workspaceId: string) {
    return request<ApiWorkspace>(
      `/orgs/${encodeURIComponent(orgId)}/workspaces/${encodeURIComponent(workspaceId)}/stop`,
      { method: 'POST', token },
    );
  },

  listWorkspaceWebApps(token: string, orgId: string, workspaceId: string) {
    return request<{ items: ApiWorkspaceWebApp[] }>(
      `${workspacePath(orgId, workspaceId)}/web-apps`,
      {
        token,
      },
    );
  },

  registerWorkspaceWebApp(
    token: string,
    orgId: string,
    workspaceId: string,
    port: number,
    label: string,
  ) {
    return request<ApiWorkspaceWebApp>(`${workspacePath(orgId, workspaceId)}/web-apps`, {
      method: 'POST',
      token,
      body: { port, label },
    });
  },

  createWorkspaceWebSession(token: string, orgId: string, workspaceId: string, port: number) {
    return request<ApiWorkspaceWebSession>(`${workspacePath(orgId, workspaceId)}/web-sessions`, {
      method: 'POST',
      token,
      body: { port },
    });
  },

  listWorkspaceAIKeys(token: string, orgId: string, workspaceId: string, signal?: AbortSignal) {
    return request<{ items: ApiWorkspaceAIKey[] }>(`${workspacePath(orgId, workspaceId)}/ai-keys`, {
      token,
      signal,
    });
  },

  createWorkspaceAIKey(
    token: string,
    orgId: string,
    workspaceId: string,
    input: ApiWorkspaceAIKeyCreateInput,
  ) {
    return request<ApiWorkspaceAIKeySecret>(`${workspacePath(orgId, workspaceId)}/ai-keys`, {
      method: 'POST',
      token,
      body: input,
    });
  },

  rotateWorkspaceAIKey(token: string, orgId: string, workspaceId: string, keyId: string) {
    return request<ApiWorkspaceAIKeySecret>(
      `${workspacePath(orgId, workspaceId)}/ai-keys/${encodeURIComponent(keyId)}/rotate`,
      { method: 'POST', token },
    );
  },

  revokeWorkspaceAIKey(token: string, orgId: string, workspaceId: string, keyId: string) {
    return request<void>(
      `${workspacePath(orgId, workspaceId)}/ai-keys/${encodeURIComponent(keyId)}`,
      {
        method: 'DELETE',
        token,
      },
    );
  },

  createTerminalSession(token: string, orgId: string, workspaceId: string) {
    return request<ApiTerminalSession>(
      `/orgs/${encodeURIComponent(orgId)}/workspaces/${encodeURIComponent(workspaceId)}/terminal-sessions`,
      { method: 'POST', token },
    );
  },

  closeTerminalSession(token: string, orgId: string, workspaceId: string, sessionId: string) {
    return request<ApiTerminalSession>(
      `/orgs/${encodeURIComponent(orgId)}/workspaces/${encodeURIComponent(workspaceId)}/terminal-sessions/${encodeURIComponent(sessionId)}/close`,
      { method: 'POST', token },
    );
  },

  listCollaborationRooms(token: string, orgId: string, signal?: AbortSignal) {
    return request<{ rooms: ApiCollaborationRoom[] }>(collaborationRoomsPath(orgId), {
      token,
      signal,
      cache: 'no-store',
    });
  },

  createCollaborationRoom(token: string, orgId: string, name: string, signal?: AbortSignal) {
    return request<{ room: ApiCollaborationRoom }>(collaborationRoomsPath(orgId), {
      method: 'POST',
      token,
      body: { name },
      signal,
    });
  },

  listCollaborationMembers(token: string, orgId: string, roomId: string, signal?: AbortSignal) {
    return request<{ members: ApiCollaborationMember[] }>(
      collaborationRoomsPath(orgId, roomId) + '/members',
      { token, signal },
    );
  },

  getRoomWhiteboard(token: string, orgId: string, roomId: string, signal?: AbortSignal) {
    return request<{ revision: number; data: Record<string, unknown> }>(
      collaborationRoomsPath(orgId, roomId) + '/whiteboard',
      { token, signal },
    );
  },

  saveRoomWhiteboard(
    token: string,
    orgId: string,
    roomId: string,
    input: { revision: number; data: Record<string, unknown> },
    signal?: AbortSignal,
  ) {
    return request<{ revision: number; data: Record<string, unknown> }>(
      collaborationRoomsPath(orgId, roomId) + '/whiteboard',
      { method: 'PUT', token, body: input, signal },
    );
  },

  setCollaborationMember(
    token: string,
    orgId: string,
    roomId: string,
    userId: string,
    add: boolean,
    signal?: AbortSignal,
  ) {
    return request<void>(
      collaborationRoomsPath(orgId, roomId) + '/members/' + encodeURIComponent(userId),
      {
        method: add ? 'PUT' : 'DELETE',
        token,
        signal,
      },
    );
  },

  listCollaborationMessages(
    token: string,
    orgId: string,
    roomId: string,
    before?: string,
    signal?: AbortSignal,
  ) {
    const query = before ? '?before=' + encodeURIComponent(before) : '';
    return request<{ messages: ApiCollaborationMessage[]; nextBefore: string }>(
      collaborationRoomsPath(orgId, roomId) + '/messages' + query,
      { token, signal },
    );
  },

  postCollaborationMessage(
    token: string,
    orgId: string,
    roomId: string,
    input: { body: string; clientId: string },
    signal?: AbortSignal,
  ) {
    return request<{ message: ApiCollaborationMessage }>(
      collaborationRoomsPath(orgId, roomId) + '/messages',
      {
        method: 'POST',
        token,
        body: input,
        signal,
      },
    );
  },

  listCollaborationArtifacts(token: string, orgId: string, roomId: string, signal?: AbortSignal) {
    return request<{ artifacts: ApiCollaborationArtifact[] }>(
      collaborationRoomsPath(orgId, roomId) + '/artifacts',
      { token, signal, cache: 'no-store' },
    );
  },

  shareCollaborationArtifact(
    token: string,
    orgId: string,
    roomId: string,
    input: { workspaceId: string; path: string; clientId: string; runId?: string },
    signal?: AbortSignal,
  ) {
    return request<{ artifact: ApiCollaborationArtifact }>(
      collaborationRoomsPath(orgId, roomId) + '/artifacts',
      {
        method: 'POST',
        token,
        body: input,
        signal,
      },
    );
  },

  downloadCollaborationArtifact(
    token: string,
    orgId: string,
    roomId: string,
    artifactId: string,
    signal?: AbortSignal,
  ) {
    return request<Blob>(collaborationArtifactContentPath(orgId, roomId, artifactId), {
      token,
      signal,
      responseType: 'blob',
    });
  },

  readBoundedCollaborationArtifact(
    token: string,
    orgId: string,
    roomId: string,
    artifactId: string,
    limitBytes: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    return readBoundedArtifactBytes(
      collaborationArtifactContentPath(orgId, roomId, artifactId),
      token,
      limitBytes,
      signal,
    );
  },

  listCloudAgentPlans(token: string, orgId: string, workspaceId: string, signal?: AbortSignal) {
    return request<{ items: ApiCloudAgentPlan[] }>(
      `${workspacePath(orgId, workspaceId)}/agent/plans`,
      { token, signal },
    );
  },

  upsertCloudAgentPlan(
    token: string,
    orgId: string,
    workspaceId: string,
    skill: ApiCloudAgentSkill,
    input: ApiCloudAgentPlanInput,
    signal?: AbortSignal,
  ) {
    return request<{ plan: ApiCloudAgentPlan }>(
      `${workspacePath(orgId, workspaceId)}/agent/plans/${encodeURIComponent(skill)}`,
      { method: 'PUT', token, body: input, signal },
    );
  },

  listCloudAgentRuns(
    token: string,
    orgId: string,
    workspaceId: string,
    signal?: AbortSignal,
    limit = 20,
    skill?: ApiCloudAgentSkill,
  ) {
    const query = new URLSearchParams({ limit: String(limit) });
    if (skill) query.set('skill', skill);
    return request<{ items: ApiCloudAgentRun[] }>(
      `${workspacePath(orgId, workspaceId)}/agent/runs?${query}`,
      { token, signal },
    );
  },

  getCloudAgentRun(
    token: string,
    orgId: string,
    workspaceId: string,
    runId: string,
    signal?: AbortSignal,
  ) {
    return request<ApiCloudAgentRun>(
      `${workspacePath(orgId, workspaceId)}/agent/runs/${encodeURIComponent(runId)}`,
      { token, signal },
    );
  },

  enqueueCloudAgentRun(
    token: string,
    orgId: string,
    workspaceId: string,
    skill: ApiCloudAgentSkill,
    idempotencyKey: string,
    signal?: AbortSignal,
    expectedPlan?: Pick<ApiCloudAgentPlan, 'enabled' | 'spec'>,
  ) {
    return request<ApiCloudAgentRun>(`${workspacePath(orgId, workspaceId)}/agent/runs`, {
      method: 'POST',
      token,
      headers: { 'Idempotency-Key': idempotencyKey },
      // The guard is optional so older callers keep sending the original body.
      body: expectedPlan ? { skill, expectedPlan } : { skill },
      signal,
    });
  },

  cancelCloudAgentRun(
    token: string,
    orgId: string,
    workspaceId: string,
    runId: string,
    signal?: AbortSignal,
  ) {
    return request<ApiCloudAgentRun>(
      `${workspacePath(orgId, workspaceId)}/agent/runs/${encodeURIComponent(runId)}/cancel`,
      { method: 'POST', token, signal },
    );
  },

  listXunxingConversations(
    token: string,
    orgId: string,
    workspaceId: string,
    signal?: AbortSignal,
    status: 'active' | 'archived' = 'active',
  ) {
    return request<{ items: ApiXunxingConversationSummary[] }>(
      `${workspacePath(orgId, workspaceId)}/agent/conversations?status=${status}`,
      { token, signal },
    );
  },

  getXunxingConversation(
    token: string,
    orgId: string,
    workspaceId: string,
    conversationId: string,
    signal?: AbortSignal,
  ) {
    return request<ApiXunxingConversation>(
      `${workspacePath(orgId, workspaceId)}/agent/conversations/${encodeURIComponent(
        conversationId,
      )}`,
      { token, signal },
    );
  },

  startXunxingConversation(
    token: string,
    orgId: string,
    workspaceId: string,
    message: string,
    directory: string,
    idempotencyKey: string,
    signal?: AbortSignal,
    images?: ApiXunxingImageInput[],
  ) {
    return request<ApiXunxingSendResult>(
      `${workspacePath(orgId, workspaceId)}/agent/conversations`,
      {
        method: 'POST',
        token,
        body: { message, directory, images },
        headers: { 'Idempotency-Key': idempotencyKey },
        signal,
      },
    );
  },

  updateXunxingConversation(
    token: string,
    orgId: string,
    workspaceId: string,
    conversationId: string,
    patch: { archived?: boolean; directory?: string },
    signal?: AbortSignal,
  ) {
    return request<void>(
      `${workspacePath(orgId, workspaceId)}/agent/conversations/${encodeURIComponent(
        conversationId,
      )}`,
      { method: 'PATCH', token, body: patch, signal },
    );
  },

  deleteXunxingConversation(
    token: string,
    orgId: string,
    workspaceId: string,
    conversationId: string,
    signal?: AbortSignal,
  ) {
    return request<void>(
      `${workspacePath(orgId, workspaceId)}/agent/conversations/${encodeURIComponent(
        conversationId,
      )}`,
      { method: 'DELETE', token, signal },
    );
  },

  sendXunxingMessage(
    token: string,
    orgId: string,
    workspaceId: string,
    conversationId: string,
    message: string,
    idempotencyKey: string,
    signal?: AbortSignal,
    images?: ApiXunxingImageInput[],
  ) {
    return request<ApiXunxingSendResult>(
      `${workspacePath(orgId, workspaceId)}/agent/conversations/${encodeURIComponent(
        conversationId,
      )}/messages`,
      {
        method: 'POST',
        token,
        body: { message, images },
        headers: { 'Idempotency-Key': idempotencyKey },
        signal,
      },
    );
  },

  startXunxingPersonalAppBuild(
    token: string,
    orgId: string,
    workspaceId: string,
    message: string,
    idempotencyKey: string,
    signal?: AbortSignal,
    images?: ApiXunxingImageInput[],
  ) {
    return request<ApiXunxingPersonalAppBuildResult>(
      `${workspacePath(orgId, workspaceId)}/personal-app-builds`,
      {
        method: 'POST',
        token,
        body: { message, images },
        headers: { 'Idempotency-Key': idempotencyKey },
        signal,
      },
    );
  },
};

export type ApiWorkspace = {
  id: string;
  orgId: string;
  kind: string;
  desiredState: string;
  observedState: string;
  workloadId?: string;
  volumeId?: string;
  generation: number;
  lastError?: string;
};

export type ApiWorkspaceRuntimePolicy = {
  idleTimeoutSeconds: number | null;
  networkMode: 'deployment' | 'private' | 'disabled';
  revision: number;
  webAccessEnabled?: boolean;
  aiEngineEnabled?: boolean;
};

export type ApiWorkspaceRuntimePolicyView = ApiWorkspaceRuntimePolicy & {
  canManage: boolean;
  idleAvailable: boolean;
  webAccessAvailable?: boolean;
  aiEngineAvailable?: boolean;
  networkStatus: 'applied' | 'pending';
  networkModes: ApiWorkspaceRuntimePolicy['networkMode'][];
};

export type ApiWebPageLink = { text: string; url: string };

export type ApiWebPageTable = { headers: string[]; rows: string[][] };

export type ApiWebPage = {
  url: string;
  finalUrl: string;
  title: string;
  text: string;
  links: ApiWebPageLink[];
  tables: ApiWebPageTable[];
  contentType: string;
  notice: 'none' | 'login_required' | 'script_required' | 'empty_content';
  truncated: boolean;
  fetchedAt: string;
};

export type ApiWebSaveRequest = { url: string; title: string; content: string };

export type ApiWebSaveResult = { path: string; bytes: number };

export type ApiWorkspaceFile = { name: string; path: string; isDir: boolean; size: number };

export type ApiWorkspaceFiles = {
  items: ApiWorkspaceFile[];
  usage?: { bytes?: number; byteLimit?: number };
};

export type ApiTerminalSession = {
  id: string;
  workspaceId: string;
  expiresAt: string;
  token: string;
  websocketPath: string;
};

export type ApiWorkspaceWebApp = {
  id: string;
  orgId: string;
  workspaceId: string;
  port: number;
  label?: string;
  createdBy: string;
  createdAt: string;
};

export type ApiWorkspaceWebSession = {
  id: string;
  orgId: string;
  workspaceId: string;
  userId: string;
  port: number;
  generation: number;
  expiresAt: string;
  createdAt: string;
  ticket: string;
  ticketExpiresAt: string;
  origin: string;
  entryUrl: string;
};

export type ApiWorkspaceAIKey = {
  id: string;
  workspaceId: string;
  name: string;
  prefix: string;
  allowedModels: string[];
  monthlyTokenLimit: number;
  tokensUsed: number;
  quotaResetAt?: string | null;
  expiresAt?: string | null;
  status: string;
  lastUsedAt?: string | null;
  createdAt: string;
};

export type ApiWorkspaceAIKeyCreateInput = {
  name: string;
  allowedModels?: string[];
  monthlyTokenLimit: number;
  expiresAt?: string;
};

export type ApiWorkspaceAIKeySecret = {
  key: ApiWorkspaceAIKey;
  secret: string;
};

export type ApiCloudAgentSkill = 'daily-brief' | 'csv-summary';

export type ApiCloudAgentSpec = {
  topic?: string;
  sourcePath?: string;
  recipient?: string;
};

export type ApiCloudAgentPlanInput = {
  enabled: boolean;
  time: string;
  timezone: string;
  /**
   * ISO weekdays (1 = Monday, 7 = Sunday), unique and ascending.
   * An explicit empty array means daily. Omitted or null leaves the stored
   * weekdays unchanged on update and defaults to daily on create. Responses
   * omit this field for legacy or daily plans.
   */
  weekdays?: number[] | null;
  spec: ApiCloudAgentSpec;
};

export type ApiCloudAgentPlan = ApiCloudAgentPlanInput & {
  id: string;
  orgId: string;
  ownerId: string;
  workspaceId: string;
  skill: ApiCloudAgentSkill;
  nextRunAt?: string;
  createdAt: string;
  updatedAt: string;
};

export type ApiCollaborationRoom = {
  id: string;
  name: string;
  ownerId: string;
  createdAt: string;
};

export type ApiCollaborationMember = {
  userId: string;
  displayName: string;
};

export type ApiCollaborationMessage = {
  id: string;
  authorId: string;
  body: string;
  clientId: string;
  createdAt: string;
};

export type ApiCollaborationArtifact = {
  id: string;
  name: string;
  sourceWorkspaceId: string;
  sourcePath: string;
  sourceAuthorId?: string;
  sourceRunId?: string;
  sourceSkill?: string;
  sharedBy: string;
  createdAt: string;
};

export type ApiCloudAgentRunStatus =
  'queued' | 'running' | 'succeeded' | 'failed' | 'canceled' | 'needs_review';

export type ApiCloudAgentRun = {
  id: string;
  orgId: string;
  ownerId: string;
  workspaceId: string;
  skill: ApiCloudAgentSkill;
  trigger: 'manual' | 'schedule';
  status: ApiCloudAgentRunStatus;
  spec: ApiCloudAgentSpec;
  checkpoint?: unknown;
  result?: unknown;
  error?: string;
  deliveryStatus?: '' | 'sending' | 'sent' | 'failed' | 'unknown';
  attempts: number;
  clientKey?: string;
  scheduledAt?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  updatedAt: string;
};

export type ApiXunxingConversationKind = 'conversation' | 'personal_app_build';

export type ApiXunxingConversationSummary = {
  id: string;
  title: string;
  updatedAt: string;
  directory?: string;
  archivedAt?: string;
  kind?: ApiXunxingConversationKind;
};

export type ApiXunxingMessageRole = 'user' | 'assistant' | 'tool';

export type ApiXunxingImage = {
  path: string;
  name: string;
  purpose: 'reference' | 'asset';
  sha256: string;
};

export type ApiXunxingImageInput = Omit<ApiXunxingImage, 'purpose'> &
  (
    | { purpose: 'asset'; modelReadConsent?: never }
    | { purpose: 'reference'; modelReadConsent: true }
  );

export type ApiXunxingMessage = {
  id: string;
  role: ApiXunxingMessageRole;
  content: string;
  createdAt: string;
  tool?: string;
  runId?: string;
  artifactPath?: string;
  images?: ApiXunxingImage[];
};

export type ApiXunxingRunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled';

export type ApiXunxingLatestRun = {
  id: string;
  status: ApiXunxingRunStatus;
  error?: string;
};

export type ApiXunxingConversation = {
  id: string;
  appId?: string;
  title: string;
  messages: ApiXunxingMessage[];
  latestRun?: ApiXunxingLatestRun;
  directory?: string;
  kind?: ApiXunxingConversationKind;
};

export type ApiXunxingSendResult = {
  conversationId: string;
  runId: string;
};

export type ApiXunxingPersonalAppBuildResult = ApiXunxingSendResult & {
  appId: string;
};

function handleSSEFrame(raw: string, handlers: CopilotStreamHandlers): void {
  let event = '';
  const dataLines: string[] = [];
  for (const line of raw.split('\n')) {
    if (line.startsWith('event:')) {
      event = line.slice('event:'.length).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice('data:'.length).trim());
    }
  }
  const data = dataLines.join('\n');
  if (!data) {
    return;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(data);
  } catch {
    return;
  }
  if (event === 'meta') {
    handlers.onMeta?.(payload as { conversationId: string; traceId: string; model: string });
    return;
  }
  if (event === 'delta') {
    const delta = payload as { text?: string };
    if (delta.text) {
      handlers.onDelta?.(delta.text);
    }
    return;
  }
  if (event === 'usage') {
    handlers.onUsage?.(payload as ApiCopilotUsage);
    return;
  }
  if (event === 'tool_request') {
    handlers.onToolRequest?.(payload as ApiCopilotToolCall);
    return;
  }
  if (event === 'tool_result') {
    handlers.onToolResult?.(payload as ApiCopilotToolCall);
    return;
  }
  if (event === 'error') {
    const error = payload as { code?: string; message?: string; traceId?: string };
    handlers.onError?.({
      code: error.code ?? 'AI_ERROR',
      message: error.message ?? '生成失败，请稍后重试',
      traceId: error.traceId,
    });
  }
}

export async function streamCopilotChat(
  token: string,
  orgId: string,
  body: { conversationId?: string; message: string; model?: string },
  handlers: CopilotStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/orgs/${encodeURIComponent(orgId)}/copilot/chat`, {
      method: 'POST',
      headers: {
        Accept: 'text/event-stream',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ ...body, stream: true }),
      signal,
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError') {
      return;
    }
    throw new ApiError(0, 'NETWORK_ERROR', '无法连接控制面，请确认服务已启动');
  }

  if (!response.ok) {
    let payload: ErrorPayload | undefined;
    try {
      payload = JSON.parse(await response.text()) as ErrorPayload;
    } catch {
      payload = undefined;
    }
    throw new ApiError(
      response.status,
      payload?.code ?? 'HTTP_ERROR',
      payload?.message ?? `请求失败（${response.status}）`,
      payload?.traceId,
    );
  }
  if (!response.body) {
    throw new ApiError(0, 'STREAM_UNSUPPORTED', '当前浏览器不支持流式响应');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let index = buffer.indexOf('\n\n');
      while (index >= 0) {
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        handleSSEFrame(frame, handlers);
        index = buffer.indexOf('\n\n');
      }
    }
    if (buffer.trim()) {
      handleSSEFrame(buffer, handlers);
    }
  } catch (error) {
    if ((error as Error).name !== 'AbortError') {
      throw error;
    }
  }
}

function handleDesktopTaskEventFrame(raw: string, handlers: DesktopTaskStreamHandlers): void {
  let event = 'message';
  const dataLines: string[] = [];
  for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
    if (line.startsWith('event:')) {
      event = line.slice('event:'.length).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice('data:'.length).trim());
    }
  }
  const data = dataLines.join('\n');
  if (!data) {
    return;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(data);
  } catch {
    return;
  }
  if (event === 'task' || event === 'message') {
    handlers.onTask?.(payload as ApiDesktopTask);
  } else if (event === 'end') {
    handlers.onEnd?.(payload as ApiDesktopTask);
  } else if (event === 'error') {
    const error = payload as { code?: string; message?: string };
    handlers.onError?.({
      code: error.code ?? 'DESKTOP_EVENT_ERROR',
      message: error.message ?? '任务事件流中断，请稍后重试',
    });
  }
}

/**
 * 订阅单个桌面任务的事件流。服务端先发送 `event: task` 快照，状态变化时继续推送，
 * 终态发送 `event: end`，每 15 秒发送注释心跳。调用方通过 AbortSignal 取消重连。
 */
export async function streamDesktopTask(
  token: string,
  orgId: string,
  taskId: string,
  handlers: DesktopTaskStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(
      `${API_BASE}/orgs/${encodeURIComponent(orgId)}/desktop/tasks/${encodeURIComponent(
        taskId,
      )}/events`,
      {
        headers: {
          Accept: 'text/event-stream',
          Authorization: `Bearer ${token}`,
        },
        signal,
      },
    );
  } catch (error) {
    if ((error as Error).name === 'AbortError') {
      return;
    }
    throw new ApiError(0, 'NETWORK_ERROR', '无法连接任务事件流，请检查网络后重试');
  }

  if (!response.ok) {
    let payload: ErrorPayload | undefined;
    try {
      payload = JSON.parse(await response.text()) as ErrorPayload;
    } catch {
      payload = undefined;
    }
    throw new ApiError(
      response.status,
      payload?.code ?? 'HTTP_ERROR',
      payload?.message ?? `任务事件流请求失败（${response.status}）`,
      payload?.traceId,
    );
  }
  if (!response.body) {
    throw new ApiError(0, 'STREAM_UNSUPPORTED', '当前浏览器不支持任务事件流');
  }

  handlers.onOpen?.();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
      let index = buffer.indexOf('\n\n');
      while (index >= 0) {
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        handleDesktopTaskEventFrame(frame, handlers);
        index = buffer.indexOf('\n\n');
      }
    }
    if (buffer.trim()) {
      handleDesktopTaskEventFrame(buffer, handlers);
    }
  } catch (error) {
    if ((error as Error).name !== 'AbortError') {
      throw error;
    }
  }
}
