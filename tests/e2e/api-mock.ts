import type { Page, Route } from '@playwright/test';

export const SESSION_KEY = 'deos.session.v1';

export type MockUser = {
  id: string;
  orgId: string;
  email: string;
  displayName: string;
  roles: string[];
};

export const demoUser: MockUser = {
  id: '00000000-0000-0000-0000-000000000002',
  orgId: '00000000-0000-0000-0000-000000000001',
  email: 'demo@deos.local',
  displayName: 'Demo Owner',
  roles: ['owner'],
};

export const viewerUser: MockUser = {
  id: '00000000-0000-0000-0000-000000000003',
  orgId: '00000000-0000-0000-0000-000000000001',
  email: 'viewer@deos.local',
  displayName: 'Demo Viewer',
  roles: ['viewer'],
};

export const platformUser: MockUser = {
  id: '00000000-0000-0000-0000-000000000020',
  orgId: '00000000-0000-0000-0000-000000000020',
  email: 'platform@deos.local',
  displayName: 'Platform Operator',
  roles: ['platform'],
};

type CatalogApp = {
  id: string;
  name: string;
  version: string;
  type: string;
  category: string;
  icon: string;
  entry: string;
  permissions: string[];
  distribution?: 'builtin' | 'remote';
  plan?: 'free' | 'trial' | 'paid';
  priceCents?: number;
  trialDays?: number;
};

const defaultCatalog: CatalogApp[] = [
  {
    id: 'bid-radar',
    name: '标讯雷达',
    version: '1.0.0',
    type: 'native',
    category: 'sales',
    icon: '/icons/bid-radar.svg',
    entry: 'apps/bid-radar',
    permissions: ['bid.read', 'bid.export'],
  },
  {
    id: 'opportunities',
    name: '商机管理',
    version: '1.0.0',
    type: 'native',
    category: 'sales',
    icon: '/icons/opportunities.svg',
    entry: 'apps/opportunities',
    permissions: ['opportunity.read', 'opportunity.write'],
  },
  {
    id: 'approval',
    name: '审批中心',
    version: '1.0.0',
    type: 'native',
    category: 'operations',
    icon: '/icons/approval.svg',
    entry: 'apps/approval',
    permissions: ['approval.read', 'approval.decide'],
  },
  {
    id: 'deck',
    name: 'Web PPT',
    version: '1.0.0',
    type: 'native',
    category: 'content',
    icon: '/icons/deck.svg',
    entry: 'apps/deck',
    permissions: ['deck.read', 'deck.write'],
  },
  {
    id: 'copilot',
    name: '对话 Copilot',
    version: '1.0.0',
    type: 'agent',
    category: 'ai',
    icon: '/icons/copilot.svg',
    entry: 'apps/copilot',
    permissions: ['ai.invoke', 'app.open'],
    plan: 'paid',
    priceCents: 9900,
    trialDays: 7,
  },
  {
    id: 'agent-center',
    name: '员工中心',
    version: '1.0.0',
    type: 'native',
    category: 'ai',
    icon: '/icons/agent-center.svg',
    entry: 'apps/agent-center',
    permissions: ['agent.read', 'run.read'],
  },
  {
    id: 'ai-governance',
    name: 'AI 治理中心',
    version: '1.0.0',
    type: 'native',
    category: 'ai',
    icon: '/icons/ai-governance.svg',
    entry: 'apps/ai-governance',
    permissions: ['model.read', 'model.route', 'billing.read'],
  },
  {
    id: 'desktop-hub',
    name: '桌面协作',
    version: '1.0.0',
    type: 'native',
    category: 'platform',
    icon: '/icons/desktop-hub.svg',
    entry: 'apps/desktop-hub',
    permissions: ['desktop.read', 'desktop.write'],
  },
  {
    id: 'app-store',
    name: '应用市场',
    version: '1.0.0',
    type: 'native',
    category: 'market',
    icon: '/icons/app-store.svg',
    entry: 'apps/app-store',
    permissions: ['app.read'],
  },
  {
    id: 'access',
    name: '权限中心',
    version: '1.0.0',
    type: 'native',
    category: 'platform',
    icon: '/icons/access.svg',
    entry: 'apps/access',
    permissions: ['role.read', 'member.manage'],
  },
  {
    id: 'dashboard',
    name: '经营看板',
    version: '1.0.0',
    type: 'native',
    category: 'analytics',
    icon: '/icons/dashboard.svg',
    entry: 'apps/dashboard',
    permissions: ['dashboard.read'],
  },
  {
    id: 'report',
    name: '汇报中心',
    version: '1.0.0',
    type: 'native',
    category: 'analytics',
    icon: '/icons/report.svg',
    entry: 'apps/report',
    permissions: ['report.read', 'report.manage'],
  },
  {
    id: 'remote-demo',
    name: '远程演示',
    version: '0.1.0',
    type: 'remote',
    category: 'demo',
    icon: '/icons/app-store.svg',
    entry: 'http://127.0.0.1:4174/',
    permissions: ['host.notify', 'host.close'],
    distribution: 'remote',
  },
];

const appDefaults = {
  tagline: '企业应用',
  summary: '经过权限与安全审查的企业应用。',
  publisher: 'DEOS',
  status: 'published',
  plan: 'free' as const,
  priceCents: 0,
  trialDays: 0,
  distribution: 'builtin' as const,
  minCoreVersion: '0.0.0',
  sla: '99.9% 可用性',
  ratingAvg: 4.6,
  ratingCount: 3,
  updateAvailable: false,
};

const mockAppDetail = {
  description: '浏览与安装经过权限和安全审查的企业应用。',
  highlights: ['发现企业应用', '按需安装与订阅', '统一权限审查'],
  steps: [
    { title: '浏览目录', detail: '查看应用能力与权限' },
    { title: '安装应用', detail: '按角色完成安装或订阅' },
    { title: '开始使用', detail: '从启动台打开应用' },
  ],
  dataAccess: ['应用目录', '租户安装记录'],
  versions: [
    { version: '1.0.0', changelog: '首个版本。', releasedAt: '2026-09-01T00:00:00Z' },
    { version: '1.1.0', changelog: '优化目录与安装流程。', releasedAt: '2026-11-20T00:00:00Z' },
  ],
  reviews: [
    {
      id: 'review-1',
      userId: '00000000-0000-0000-0000-000000000003',
      userName: 'Demo Viewer',
      rating: 5,
      comment: '目录清晰，权限说明完整。',
      createdAt: '2026-11-20T00:00:00Z',
      updatedAt: '2026-11-20T00:00:00Z',
    },
  ],
  canReview: true,
};

type MockBid = {
  id: string;
  source: string;
  externalId: string;
  noticeType: string;
  title: string;
  buyer: string;
  region: string;
  budgetYuan: number;
  deadlineAt: string;
  publishedAt: string;
  url: string;
  summary: string;
  match: { score: number; level: string; reasons: string[] };
};

const mockBids: MockBid[] = [
  {
    id: 'demo:1',
    source: 'demo',
    externalId: '1',
    noticeType: '公开招标',
    title: '某市政务云 AI 中台建设项目',
    buyer: '某市大数据局',
    region: '浙江·杭州',
    budgetYuan: 8_600_000,
    deadlineAt: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString(),
    publishedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    url: 'https://www.ccgp.gov.cn/cggg/dfgg/',
    summary: '项目包含 AI 中台、数据治理和智能问答，预算与政务云产品匹配。',
    match: {
      score: 96,
      level: '高匹配',
      reasons: ['关键词匹配：AI、政务、数据', '区域匹配：浙江·杭州', '预算匹配：860 万元'],
    },
  },
  {
    id: 'demo:2',
    source: 'demo',
    externalId: '2',
    noticeType: '竞争性磋商',
    title: '省级政策计算器与惠企服务平台',
    buyer: '某省工信厅',
    region: '江苏·南京',
    budgetYuan: 4_200_000,
    deadlineAt: new Date(Date.now() + 26 * 60 * 60 * 1000).toISOString(),
    publishedAt: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString(),
    url: 'https://www.ccgp.gov.cn/cggg/dfgg/',
    summary: '需要政策匹配、企业画像和申报提醒，和政策匹配应用能力重合度高。',
    match: {
      score: 72,
      level: '可跟进',
      reasons: ['关键词匹配：政策、平台', '区域匹配：江苏·南京'],
    },
  },
];

export type MockOptions = {
  user?: MockUser;
  installed?: string[];
  additionalApps?: CatalogApp[];
  subscribed?: string[];
  meUnauthorized?: boolean;
  deckSlides?: number;
};

type MockApprovalStep = {
  id: string;
  approverId: string;
  approverName: string;
  status: 'pending' | 'approved' | 'rejected' | 'skipped';
  comment?: string;
  decidedAt?: string;
};

type MockApprovalEvent = {
  id: number;
  actorId: string;
  actorName: string;
  action: string;
  comment?: string;
  createdAt: string;
};

type MockApprovalComment = {
  id: number;
  authorId: string;
  authorName: string;
  body: string;
  createdAt: string;
};

type MockApproval = {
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
  steps: MockApprovalStep[];
  events: MockApprovalEvent[];
  comments?: MockApprovalComment[];
  highRisk?: boolean;
  submittedAt?: string;
  lastRemindedAt?: string;
  createdAt: string;
  updatedAt: string;
};

type MockApprovalTemplate = {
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

type MockDeckSlide = {
  id: string;
  title: string;
  bullets: string[];
  notes?: string;
  layout?: string;
};

type MockDeck = {
  id: string;
  title: string;
  theme: 'default' | 'dark' | 'minimal';
  slides: MockDeckSlide[];
  version: number;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
};

type MockCopilotMessage = {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  model: string;
  traceId: string;
  promptTokens: number;
  completionTokens: number;
  costMicros: number;
  errorCode?: string;
  createdAt: string;
};

type MockCopilotToolCall = {
  id: string;
  conversationId: string;
  tool: string;
  label: string;
  risk: 'low' | 'high';
  status: 'pending' | 'executed' | 'rejected' | 'failed';
  arguments: Record<string, unknown>;
  result?: unknown;
  errorMessage?: string;
  traceId: string;
  createdAt: string;
  decidedAt?: string;
  requiresApproval: boolean;
};

type MockCopilotConversation = {
  id: string;
  orgId: string;
  userId: string;
  title: string;
  model: string;
  messageCount: number;
  promptTokens: number;
  completionTokens: number;
  costMicros: number;
  lastMessageAt: string;
  createdAt: string;
  updatedAt: string;
  messages: MockCopilotMessage[];
  toolCalls: MockCopilotToolCall[];
};

type MockDigitalEmployee = {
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
};

type MockEmployeeRun = {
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
  steps: { at: string; kind: string; tool?: string; status: string; detail?: string }[];
  traceId: string;
  requestedBy?: string;
  startedAt?: string;
  finishedAt?: string;
  createdAt: string;
};

export async function mockControlPlane(page: Page, options: MockOptions = {}): Promise<void> {
  const user = options.user ?? demoUser;
  const catalog = [...defaultCatalog, ...(options.additionalApps ?? [])];
  const installed = new Set(
    options.installed ?? catalog.filter((app) => app.id !== 'remote-demo').map((app) => app.id),
  );
  const subscribed = new Set(options.subscribed ?? []);

  const permissionCatalog = [
    { id: 'member.manage', category: '组织', name: '成员管理', description: '新增成员与调整角色' },
    { id: 'role.read', category: '组织', name: '角色查看', description: '查看角色与权限点' },
    { id: 'role.manage', category: '组织', name: '角色管理', description: '创建与编辑自定义角色' },
    { id: 'audit.read', category: '组织', name: '审计读取', description: '查看审计日志' },
    { id: 'opportunity.write', category: '业务', name: '商机写操作', description: '维护商机' },
    { id: 'approval.write', category: '业务', name: '审批操作', description: '创建与决策审批' },
    { id: 'billing.read', category: '计费', name: '账单查看', description: '查看账单与预算' },
  ];
  const roleCatalog: Array<{
    id: string;
    name: string;
    description: string;
    permissions: string[];
    system: boolean;
    memberCount: number;
  }> = [
    {
      id: 'owner',
      name: '所有者',
      description: '租户所有者',
      permissions: permissionCatalog.map((permission) => permission.id),
      system: true,
      memberCount: 1,
    },
    {
      id: 'viewer',
      name: '业务成员',
      description: '业务读写成员',
      permissions: ['opportunity.write', 'approval.write', 'billing.read'],
      system: true,
      memberCount: 1,
    },
    {
      id: 'custom_sales_lead',
      name: '销售负责人',
      description: '负责商机与汇报材料',
      permissions: ['opportunity.write', 'approval.write', 'billing.read'],
      system: false,
      memberCount: 0,
    },
  ];
  type MockMember = {
    id: string;
    orgId: string;
    email: string;
    displayName: string;
    status: string;
    department: string;
    dataScope: string;
    roles: string[];
    roleAssignments: Array<{ roleId: string; expiresAt?: string | null }>;
    permissions: string[];
    createdAt?: string;
  };
  const memberState: MockMember[] = [
    {
      ...demoUser,
      status: 'active',
      department: '总部',
      dataScope: 'all',
      roleAssignments: [{ roleId: 'owner', expiresAt: null }],
      permissions: permissionCatalog.map((permission) => permission.id),
    },
    {
      ...viewerUser,
      status: 'active',
      department: '华东销售部',
      dataScope: 'department',
      roleAssignments: [{ roleId: 'viewer', expiresAt: null }],
      permissions: ['opportunity.write', 'approval.write', 'billing.read'],
    },
  ];
  const statuses = new Map(catalog.map((app) => [app.id, 'published']));
  const followed = new Set<string>();
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  let nextEventID = 2;
  let nextConversationID = 3;
  const seededAt = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const conversations: MockCopilotConversation[] = [
    {
      id: 'conv-1',
      orgId: user.orgId,
      userId: user.id,
      title: '本周标讯与周报',
      model: 'deos-fast',
      messageCount: 2,
      promptTokens: 320,
      completionTokens: 180,
      costMicros: 1840,
      lastMessageAt: seededAt,
      createdAt: new Date(Date.now() - 35 * 60 * 1000).toISOString(),
      updatedAt: seededAt,
      toolCalls: [],
      messages: [
        {
          id: 'msg-1',
          conversationId: 'conv-1',
          role: 'user',
          content: '总结本周标讯，并给出一份周报草稿。',
          model: 'deos-fast',
          traceId: 'e2e-seed',
          promptTokens: 0,
          completionTokens: 0,
          costMicros: 0,
          createdAt: new Date(Date.now() - 35 * 60 * 1000).toISOString(),
        },
        {
          id: 'msg-2',
          conversationId: 'conv-1',
          role: 'assistant',
          content:
            '本周新增 12 条标讯，其中 3 条高匹配。周报草稿包含 3 个进展、2 个风险与下周计划，可在 Web PPT 中生成演示稿。',
          model: 'deos-fast',
          traceId: 'e2e-seed',
          promptTokens: 320,
          completionTokens: 180,
          costMicros: 1840,
          createdAt: seededAt,
        },
      ],
    },
  ];
  const conversationSummary = (conversation: MockCopilotConversation) => ({
    id: conversation.id,
    orgId: conversation.orgId,
    userId: conversation.userId,
    title: conversation.title,
    model: conversation.model,
    messageCount: conversation.messageCount,
    promptTokens: conversation.promptTokens,
    completionTokens: conversation.completionTokens,
    costMicros: conversation.costMicros,
    lastMessageAt: conversation.lastMessageAt,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    totalTokens: conversation.promptTokens + conversation.completionTokens,
  });
  const conversationDetail = (conversation: MockCopilotConversation) => ({
    ...conversation,
    totalTokens: conversation.promptTokens + conversation.completionTokens,
  });
  const deckCount = options.deckSlides ?? 3;
  const deckSlides: MockDeckSlide[] = Array.from({ length: deckCount }, (_, index) => ({
    id: `slide-${index + 1}`,
    title: index === 0 ? '2026 Q4 标讯复盘' : `第 ${index + 1} 页`,
    bullets:
      index === 0
        ? ['销售增长 · 第 47 周', '数据来源：中国政府采购网']
        : [`要点 ${index + 1}-1`, `要点 ${index + 1}-2`],
    layout: index === 0 ? 'cover' : 'content',
  }));
  const decks: MockDeck[] = [
    {
      id: 'deck-1',
      title: '2026 Q4 标讯复盘',
      theme: 'default',
      slides: deckSlides,
      version: 1,
      createdBy: demoUser.id,
      updatedBy: demoUser.id,
      createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
      updatedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    },
  ];
  const deckSummary = (deck: MockDeck) => ({
    id: deck.id,
    title: deck.title,
    theme: deck.theme,
    slideCount: deck.slides.length,
    version: deck.version,
    createdBy: deck.createdBy,
    updatedBy: deck.updatedBy,
    createdAt: deck.createdAt,
    updatedAt: deck.updatedAt,
  });
  const deckDetail = (deck: MockDeck) => ({
    ...deckSummary(deck),
    slides: deck.slides,
  });
  const approvalPolicies = [
    { kind: 'contract', highRisk: true, minApprovers: 2, configured: false },
    { kind: 'data_export', highRisk: true, minApprovers: 2, configured: false },
    { kind: 'general', highRisk: false, minApprovers: 0, configured: false },
    { kind: 'opportunity_draft', highRisk: false, minApprovers: 0, configured: false },
    { kind: 'payment', highRisk: true, minApprovers: 2, configured: false },
  ];
  const approvals: MockApproval[] = [
    {
      id: 'approval-1',
      kind: 'general',
      title: '销售一部周报 · 第 47 周',
      summary: '汇总本周 12 条标讯、3 个商机进展和 2 个风险，建议本周五发出。',
      status: 'pending',
      mode: 'any',
      requesterId: viewerUser.id,
      requesterName: viewerUser.displayName,
      steps: [
        {
          id: 'step-1',
          approverId: demoUser.id,
          approverName: demoUser.displayName,
          status: 'pending',
        },
      ],
      comments: [
        {
          id: 1,
          authorId: viewerUser.id,
          authorName: viewerUser.displayName,
          body: '本周两条风险已同步给交付，请重点关注。',
          createdAt: new Date(Date.now() - 8 * 60 * 1000).toISOString(),
        },
      ],
      events: [
        {
          id: 1,
          actorId: viewerUser.id,
          actorName: viewerUser.displayName,
          action: 'approval.submit',
          createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
        },
      ],
      submittedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      updatedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    },
    {
      // 已通过的审批：浏览器敏感动作（上传/下载/eval 等）必须引用一条已通过审批。
      id: 'approval-approved-1',
      kind: 'general',
      title: '浏览器上传文件授权',
      summary: '允许 AI 在演示设备上上传季度对账单，仅限本次会话。',
      status: 'approved',
      mode: 'any',
      requesterId: viewerUser.id,
      requesterName: viewerUser.displayName,
      steps: [
        {
          id: 'step-approved-1',
          approverId: demoUser.id,
          approverName: demoUser.displayName,
          status: 'approved',
          comment: '同意，仅限本次会话。',
          decidedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
        },
      ],
      events: [
        {
          id: 2,
          actorId: viewerUser.id,
          actorName: viewerUser.displayName,
          action: 'approval.submit',
          createdAt: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
        },
        {
          id: 3,
          actorId: demoUser.id,
          actorName: demoUser.displayName,
          action: 'approval.approve',
          comment: '同意，仅限本次会话。',
          createdAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
        },
      ],
      submittedAt: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
      createdAt: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
      updatedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
    },
  ];

  const approvalTemplates: MockApprovalTemplate[] = [
    {
      id: 'template-1',
      name: '常规用印',
      kind: 'general',
      title: '用印申请：',
      summary: '说明用印材料、份数与用途，附上相关审批依据。',
      mode: 'any',
      approvers: [viewerUser.id],
      createdBy: demoUser.id,
      createdByName: demoUser.displayName,
      createdAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
      updatedAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
    },
  ];

  const decorateApproval = (approval: MockApproval) => {
    const now = Date.now();
    const isRequester = approval.requesterId === user.id;
    const isAdmin = user.roles.includes('owner') || user.roles.includes('admin');
    const hasPendingStep = approval.steps.some(
      (step) => step.approverId === user.id && step.status === 'pending',
    );
    const canDecide = approval.status === 'pending' && (isAdmin || hasPendingStep);
    const start = new Date(approval.submittedAt ?? approval.createdAt).getTime();
    const waitedMinutes =
      approval.status === 'pending' ? Math.max(0, Math.floor((now - start) / 60_000)) : 0;
    const overdue = approval.status === 'pending' && now - start >= 24 * 60 * 60 * 1000;
    const lastReminded = approval.lastRemindedAt ? new Date(approval.lastRemindedAt).getTime() : 0;
    const canRemind =
      approval.status === 'pending' &&
      (isRequester || isAdmin) &&
      (!lastReminded || now - lastReminded >= 30 * 60 * 1000);
    return {
      ...approval,
      comments: approval.comments ?? [],
      isRequester,
      canDecide,
      canRemind,
      canAddApprover: approval.status === 'pending' && (isRequester || isAdmin || hasPendingStep),
      canTransfer: approval.status === 'pending' && hasPendingStep,
      overdue,
      waitedMinutes,
    };
  };

  const nowIso = () => new Date().toISOString();
  const recentRunAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const employees: MockDigitalEmployee[] = [
    {
      id: 'employee-1',
      orgId: user.orgId,
      name: '标讯监控员',
      roleTitle: '标讯监控员',
      description: '每个工作日早上扫描公开标讯，挑出高匹配机会。',
      model: 'deos-fast',
      systemPrompt: '你是标讯监控员，只基于工具返回的数据回答。',
      instruction: '检索最近的 AI、政务云标讯，按匹配度给出 3 条重点机会。',
      tools: ['bids.search'],
      schedule: '0 9 * * 1-5',
      timezone: 'Asia/Shanghai',
      enabled: true,
      ownerId: demoUser.id,
      nextRunAt: new Date(Date.now() + 18 * 60 * 60 * 1000).toISOString(),
      lastRunAt: recentRunAt,
      createdAt: new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString(),
      updatedAt: recentRunAt,
    },
    {
      id: 'employee-2',
      orgId: user.orgId,
      name: '周报助理',
      roleTitle: '周报助理',
      description: '每周五汇总标讯与审批进展，生成周报草稿。',
      model: 'deos-reason',
      systemPrompt: '你是周报助理，输出结构化周报。',
      instruction: '汇总本周进展、风险和下周计划。',
      tools: ['bids.search', 'approvals.list'],
      schedule: '0 18 * * 5',
      timezone: 'Asia/Shanghai',
      enabled: true,
      ownerId: demoUser.id,
      nextRunAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
      createdAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(),
      updatedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
    },
  ];
  const employeeRuns: MockEmployeeRun[] = [
    {
      id: 'employee-run-1',
      employeeId: 'employee-1',
      employeeName: '标讯监控员',
      trigger: 'schedule',
      status: 'succeeded',
      input: '检索最近的 AI、政务云标讯，按匹配度给出 3 条重点机会。',
      output: '今日共检索到 12 条标讯，3 条高匹配，建议优先跟进政务云 AI 中台项目。',
      promptTokens: 860,
      completionTokens: 420,
      costMicros: 3860,
      steps: [
        {
          at: recentRunAt,
          kind: 'tool',
          tool: 'bids.search',
          status: 'executed',
          detail: '返回 3 条高匹配标讯',
        },
      ],
      traceId: 'e2e-employee-run',
      requestedBy: demoUser.id,
      startedAt: new Date(Date.now() - 5 * 60 * 1000 - 9000).toISOString(),
      finishedAt: recentRunAt,
      createdAt: recentRunAt,
    },
    {
      id: 'employee-run-2',
      employeeId: 'employee-2',
      employeeName: '周报助理',
      trigger: 'manual',
      status: 'failed',
      input: '汇总本周进展、风险和下周计划。',
      output: '',
      errorMessage: 'AI 网关超时，请稍后重试',
      promptTokens: 120,
      completionTokens: 0,
      costMicros: 480,
      steps: [],
      traceId: 'e2e-employee-run-failed',
      requestedBy: demoUser.id,
      startedAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
      finishedAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
      createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
    },
  ];
  let nextEmployeeID = 3;
  let nextEmployeeRunID = 3;

  const desktopTokens = [
    {
      id: 'pat-1',
      userId: user.id,
      name: '我的桌面客户端',
      tokenPrefix: 'deos_pat_demo1',
      scopes: ['desktop:task:read', 'desktop:task:write', 'desktop:events:read'],
      dailyTaskLimit: 0,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      lastUsedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
    },
  ];
  let nextDesktopTokenID = 2;

  const desktopTasks: Array<Record<string, unknown>> = [
    {
      id: 'desktop-task-1',
      userId: user.id,
      employeeId: 'employee-1',
      employeeName: '标讯监控员',
      title: '整理今日标讯',
      input: '汇总今天的标讯并给出 3 条跟进建议',
      model: 'deos-fast',
      status: 'succeeded',
      output: '今日 12 条标讯，3 条高匹配，建议优先跟进政务云 AI 中台项目。',
      promptTokens: 210,
      completionTokens: 120,
      costMicros: 960,
      steps: [
        {
          at: recentRunAt,
          kind: 'tool',
          tool: 'bids.search',
          status: 'executed',
          detail: '返回 3 条结果',
        },
      ],
      traceId: 'e2e-desktop-task',
      source: 'desktop-api',
      startedAt: recentRunAt,
      finishedAt: recentRunAt,
      createdAt: recentRunAt,
      updatedAt: recentRunAt,
    },
  ];
  let nextDesktopTaskID = 2;

  const desktopWebhooks = [
    {
      id: 'webhook-1',
      userId: user.id,
      url: 'https://example.com/hooks/deos',
      events: ['task.finished'],
      enabled: true,
      lastDeliveryAt: recentRunAt,
      lastStatus: 200,
      createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
    },
  ];
  let nextDesktopWebhookID = 2;

  // 需要人工审批才能下发的敏感动作，与后端 sensitiveBrowserActions 保持一致。
  const sensitiveBrowserActions = new Set([
    'browser.upload',
    'browser.download',
    'browser.file_input',
    'browser.eval',
  ]);

  // WorkBuddy 设备：M9.5 配对后的本机客户端，撤销后不再可用。
  const workBuddyDevices: Array<{
    id: string;
    userId: string;
    name: string;
    platform: string;
    appVersion: string;
    fingerprint: string;
    status: 'active' | 'revoked';
    capabilities: Record<string, unknown>;
    lastSeenAt?: string;
    pairedAt?: string;
    revokedAt?: string;
    createdAt: string;
  }> = [
    {
      id: 'device-wb-1',
      userId: user.id,
      name: 'MacBook Pro · 演示设备',
      platform: 'macOS 15',
      appVersion: '0.9.0',
      fingerprint: 'fp-e2e-demo',
      status: 'active',
      capabilities: { browser: true, cdp: true },
      lastSeenAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
      pairedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
      createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
    },
  ];
  let nextPairingSeq = 1;

  type MockBrowserSession = {
    id: string;
    deviceId: string;
    createdBy: string;
    status: 'creating' | 'active' | 'paused' | 'taken_over' | 'closed';
    cdpEndpoint?: string;
    currentUrl: string;
    title: string;
    viewport: Partial<{ width: number; height: number }>;
    takeoverBy?: string;
    takeoverAt?: string;
    closedAt?: string;
    createdAt: string;
    updatedAt: string;
  };

  // M9.6 浏览器共享会话：控制面只保存 CDP 端点与页面状态。
  const browserSessions: MockBrowserSession[] = [
    {
      id: 'browser-session-1',
      deviceId: 'device-wb-1',
      createdBy: user.id,
      status: 'active',
      cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/e2e-demo',
      currentUrl: 'https://example.com/dashboard',
      title: '示例运营后台',
      viewport: { width: 1440, height: 900 },
      createdAt: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
      updatedAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
    },
  ];
  let nextBrowserSessionID = 2;

  const workBuddyTasks: Array<Record<string, unknown>> = [];
  let nextWorkBuddyTaskID = 1;

  // 审计条目：浏览器会话动作由 mock 侧同步追加，便于前端筛选断言。
  const auditEntries: Array<{
    id: number;
    actorId: string;
    action: string;
    resourceType: string;
    resourceId: string;
    traceId: string;
    createdAt: string;
  }> = [
    {
      id: 1,
      actorId: user.id,
      action: 'app.install',
      resourceType: 'app',
      resourceId: 'app-store',
      traceId: 'e2e-audit',
      createdAt: new Date().toISOString(),
    },
  ];
  let nextAuditID = 2;
  const recordAudit = (action: string, resourceType: string, resourceId: string) => {
    auditEntries.unshift({
      id: nextAuditID++,
      actorId: user.id,
      action,
      resourceType,
      resourceId,
      traceId: `e2e-${action}`,
      createdAt: new Date().toISOString(),
    });
  };

  type MockOpportunity = {
    id: string;
    title: string;
    customer: string;
    region: string;
    stage: string;
    amountYuan: number;
    probability: number;
    ownerId: string;
    ownerName: string;
    sourceType: string;
    sourceId: string;
    expectedCloseAt?: string | null;
    nextActionAt?: string | null;
    note: string;
    lostReason: string;
    createdBy: string;
    createdByName: string;
    createdAt: string;
    updatedAt: string;
    closedAt?: string | null;
    activityCount: number;
    activities: Array<{
      id: string;
      opportunityId: string;
      kind: string;
      content: string;
      fromStage?: string;
      toStage?: string;
      actorId: string;
      actorName: string;
      occurredAt: string;
      createdAt: string;
    }>;
  };

  const opportunities: MockOpportunity[] = [
    {
      id: 'opportunity-1',
      title: '某市政务云 AI 中台建设项目',
      customer: '某市大数据局',
      region: '浙江·杭州',
      stage: 'negotiation',
      amountYuan: 8_600_000,
      probability: 70,
      ownerId: user.id,
      ownerName: user.displayName,
      sourceType: 'bid',
      sourceId: 'demo:2',
      expectedCloseAt: new Date(Date.now() + 21 * 24 * 60 * 60 * 1000).toISOString(),
      nextActionAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
      note: '已完成技术方案澄清，等待商务报价确认。',
      lostReason: '',
      createdBy: user.id,
      createdByName: user.displayName,
      createdAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString(),
      updatedAt: new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString(),
      activityCount: 1,
      activities: [
        {
          id: 'opportunity-activity-1',
          opportunityId: 'opportunity-1',
          kind: 'stage',
          content: '技术方案通过初审',
          fromStage: 'proposal',
          toStage: 'negotiation',
          actorId: user.id,
          actorName: user.displayName,
          occurredAt: new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString(),
          createdAt: new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString(),
        },
      ],
    },
  ];
  let nextOpportunityID = 2;
  const stageProbability: Record<string, number> = {
    lead: 10,
    qualified: 30,
    proposal: 50,
    negotiation: 70,
    won: 100,
    lost: 0,
  };

  const opportunitySummaryPayload = () => {
    const funnel = ['lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost'].map((stage) => {
      const matching = opportunities.filter((item) => item.stage === stage);
      return {
        stage,
        label:
          {
            lead: '线索',
            qualified: '已确认',
            proposal: '方案',
            negotiation: '谈判',
            won: '赢单',
            lost: '输单',
          }[stage] ?? stage,
        count: matching.length,
        amountYuan: matching.reduce((sum, item) => sum + item.amountYuan, 0),
        weightedAmountYuan: matching.reduce((sum, item) => sum + item.amountYuan, 0),
      };
    });
    const open = opportunities.filter((item) => !['won', 'lost'].includes(item.stage));
    const won = opportunities.filter((item) => item.stage === 'won');
    const lost = opportunities.filter((item) => item.stage === 'lost');
    return {
      totalCount: opportunities.length,
      openCount: open.length,
      wonCount: won.length,
      lostCount: lost.length,
      totalAmountYuan: opportunities.reduce((sum, item) => sum + item.amountYuan, 0),
      openAmountYuan: open.reduce((sum, item) => sum + item.amountYuan, 0),
      wonAmountYuan: won.reduce((sum, item) => sum + item.amountYuan, 0),
      weightedAmountYuan: open.reduce(
        (sum, item) => sum + Math.round((item.amountYuan * item.probability) / 100),
        0,
      ),
      winRate: won.length + lost.length === 0 ? 0 : (won.length / (won.length + lost.length)) * 100,
      averageCycleDays: 0,
      funnel,
      byOwner: [
        {
          ownerId: user.id,
          ownerName: user.displayName,
          openCount: open.length,
          wonCount: won.length,
          lostCount: lost.length,
          openAmountYuan: open.reduce((sum, item) => sum + item.amountYuan, 0),
          wonAmountYuan: won.reduce((sum, item) => sum + item.amountYuan, 0),
          weightedAmountYuan: open.reduce(
            (sum, item) => sum + Math.round((item.amountYuan * item.probability) / 100),
            0,
          ),
        },
      ],
    };
  };

  const isToday = (value: string) => {
    const date = new Date(value);
    const now = new Date();
    return (
      date.getFullYear() === now.getFullYear() &&
      date.getMonth() === now.getMonth() &&
      date.getDate() === now.getDate()
    );
  };
  const decorateEmployee = (employee: MockDigitalEmployee) => {
    const todayRuns = employeeRuns.filter(
      (run) => run.employeeId === employee.id && isToday(run.createdAt),
    );
    const succeeded = todayRuns.filter((run) => run.status === 'succeeded').length;
    return {
      ...employee,
      todayRuns: todayRuns.length,
      todaySucceeded: succeeded,
      successRate:
        todayRuns.length > 0 ? Math.round((succeeded / todayRuns.length) * 1000) / 10 : 0,
      todayCostMicros: todayRuns.reduce((total, run) => total + run.costMicros, 0),
      lastRunStatus: employeeRuns.find((run) => run.employeeId === employee.id)?.status,
    };
  };
  const employeeSummary = () => {
    const todayRuns = employeeRuns.filter((run) => isToday(run.createdAt));
    const succeeded = todayRuns.filter((run) => run.status === 'succeeded').length;
    return {
      todayRuns: todayRuns.length,
      todaySucceeded: succeeded,
      successRate:
        todayRuns.length > 0 ? Math.round((succeeded / todayRuns.length) * 1000) / 10 : 0,
      todayCostMicros: todayRuns.reduce((total, run) => total + run.costMicros, 0),
      activeEmployees: employees.filter((employee) => employee.enabled).length,
      totalEmployees: employees.length,
    };
  };
  const billingTotals = (runs: MockEmployeeRun[]) => {
    const succeeded = runs.filter((run) => run.status === 'succeeded').length;
    const failed = runs.filter((run) => run.status === 'failed').length;
    const durations = runs
      .filter((run) => run.startedAt && run.finishedAt)
      .map((run) => Date.parse(run.finishedAt!) - Date.parse(run.startedAt!))
      .filter((value) => Number.isFinite(value) && value >= 0);
    const promptTokens = runs.reduce((total, run) => total + run.promptTokens, 0);
    const completionTokens = runs.reduce((total, run) => total + run.completionTokens, 0);
    return {
      runs: runs.length,
      succeeded,
      failed,
      successRate: runs.length > 0 ? Math.round((succeeded / runs.length) * 1000) / 10 : 0,
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      costMicros: runs.reduce((total, run) => total + run.costMicros, 0),
      avgDurationMs:
        durations.length > 0
          ? Math.round(durations.reduce((total, value) => total + value, 0) / durations.length)
          : 0,
    };
  };

  const billingDays = (month: string) => {
    const [year, monthIndex] = month.split('-').map(Number);
    const days: string[] = [];
    const cursor = new Date(Date.UTC(year!, monthIndex! - 1, 1));
    while (cursor.toISOString().slice(0, 7) === month) {
      days.push(cursor.toISOString().slice(0, 10));
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    return days;
  };

  const employeeBillingOverview = (month: string) => {
    const monthRuns = employeeRuns.filter((run) => run.createdAt.startsWith(month));
    const [year, monthIndex] = month.split('-').map(Number);
    return {
      month,
      from: `${month}-01T00:00:00.000Z`,
      to: new Date(Date.UTC(year!, monthIndex!, 1)).toISOString(),
      totals: billingTotals(monthRuns),
      items: employees.map((employee) => ({
        employeeId: employee.id,
        name: employee.name,
        roleTitle: employee.roleTitle,
        model: employee.model,
        enabled: employee.enabled,
        ...billingTotals(monthRuns.filter((run) => run.employeeId === employee.id)),
      })),
      daily: billingDays(month).map((date) => ({
        date,
        ...billingTotals(monthRuns.filter((run) => run.createdAt.slice(0, 10) === date)),
      })),
    };
  };

  const employeeBillingDetail = (employeeId: string, month: string) => {
    const employee = employees.find((item) => item.id === employeeId);
    if (!employee) {
      return null;
    }
    const monthRuns = employeeRuns.filter(
      (run) => run.employeeId === employeeId && run.createdAt.startsWith(month),
    );
    const triggers = ['manual', 'schedule'] as const;
    return {
      month,
      from: `${month}-01T00:00:00.000Z`,
      to: `${month}-28T00:00:00.000Z`,
      employeeId,
      name: employee.name,
      roleTitle: employee.roleTitle,
      model: employee.model,
      enabled: employee.enabled,
      totals: billingTotals(monthRuns),
      daily: billingDays(month).map((date) => ({
        date,
        ...billingTotals(monthRuns.filter((run) => run.createdAt.slice(0, 10) === date)),
      })),
      byTrigger: triggers
        .map((trigger) => ({
          trigger,
          ...billingTotals(monthRuns.filter((run) => run.trigger === trigger)),
        }))
        .filter((item) => item.runs > 0),
      recentRuns: monthRuns.slice(0, 10),
    };
  };

  const mergeEmployee = (
    existing: MockDigitalEmployee | undefined,
    body: Record<string, unknown>,
  ): MockDigitalEmployee => {
    const base = existing ?? {
      id: `employee-${nextEmployeeID++}`,
      orgId: user.orgId,
      name: '',
      roleTitle: '',
      description: '',
      model: 'deos-fast',
      systemPrompt: '',
      instruction: '',
      tools: [],
      schedule: '',
      timezone: 'Asia/Shanghai',
      enabled: true,
      ownerId: user.id,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    const schedule = String(body.schedule ?? base.schedule ?? '');
    const enabled = body.enabled === undefined ? base.enabled : Boolean(body.enabled);
    return {
      ...base,
      name: String(body.name ?? base.name),
      roleTitle: String(body.roleTitle ?? base.roleTitle),
      description: String(body.description ?? base.description),
      model: String(body.model ?? base.model),
      systemPrompt: String(body.systemPrompt ?? base.systemPrompt),
      instruction: String(body.instruction ?? base.instruction),
      tools: Array.isArray(body.tools) ? (body.tools as string[]) : base.tools,
      schedule,
      timezone: String(body.timezone ?? base.timezone),
      enabled,
      nextRunAt:
        enabled && schedule ? new Date(Date.now() + 18 * 60 * 60 * 1000).toISOString() : undefined,
      updatedAt: nowIso(),
    };
  };

  const reportSectionCatalog = [
    { key: 'kpi', label: '核心指标' },
    { key: 'sales', label: '销售经营' },
    { key: 'cost', label: 'AI 成本与员工' },
    { key: 'approvals', label: '审批效率' },
    { key: 'activity', label: '业务活动量' },
    { key: 'risks', label: '风险提醒' },
    { key: 'conclusion', label: '结论与建议' },
  ];
  const mockReportContent = () => ({
    sections: [
      {
        key: 'kpi',
        title: '核心指标',
        rows: [
          { label: '进行中管道', value: '¥860.0 万', note: '3 个进行中商机' },
          { label: '区间赢单', value: '¥240.0 万', note: '2 赢 / 1 输 · 赢单率 66.7%' },
          { label: 'AI 成本', value: '¥4.20', note: '128 次请求 · 毛利 26.2%' },
        ],
      },
      {
        key: 'sales',
        title: '销售经营',
        rows: [
          { label: '谈判', value: '¥860.0 万', note: '1 个 · 加权 ¥602.0 万' },
          { label: '方案', value: '¥180.0 万', note: '1 个 · 加权 ¥108.0 万' },
        ],
      },
      {
        key: 'risks',
        title: '风险提醒',
        rows: [{ label: '审批超时 · Q4 客户演示预算', value: '中', note: '待审批已超时 30 小时' }],
      },
    ],
    conclusions: [
      '本期新增商机 4 个，赢单 2 个、金额 ¥240.0 万；当前进行中管道 ¥860.0 万。',
      '存在 2 项待处理风险，建议优先处理超时审批与逾期跟进。',
    ],
  });
  const makeMockReport = (
    id: string,
    kind: string,
    title: string,
    label: string,
    summary: string,
  ) => ({
    id,
    orgId: user.orgId,
    kind,
    title,
    status: 'ready',
    period: {
      kind,
      label,
      start: '2026-11-16T00:00:00Z',
      end: '2026-11-22T15:59:59Z',
    },
    summary,
    metrics: {
      range: { days: 7, label, from: '', to: '' },
      scope: 'all',
      orgMetricsVisible: true,
      sales: {
        scope: 'all',
        openCount: 3,
        openAmountYuan: 8600000,
        weightedAmountYuan: 5200000,
        wonCount: 2,
        wonAmountYuan: 2400000,
        lostCount: 1,
        winRate: 66.7,
        averageCycleDays: 18.5,
        funnel: [],
        byOwner: [],
      },
      cost: { visible: true, currency: 'CNY', aiCostMicros: 4200000 },
      approvals: { visible: true, pending: 2, overdue: 1 },
      activity: { newOpportunities: 4, followUps: 12, stageAdvances: 5 },
      trend: [],
      risks: [],
      generatedAt: new Date().toISOString(),
    },
    content: mockReportContent(),
    generatedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  const reports = [
    makeMockReport(
      'report-1',
      'weekly',
      '2026 年第 47 周经营周报',
      '2026 年第 47 周（11-16 至 11-22）',
      '本期新增商机 4 个，赢单 2 个、金额 ¥240.0 万；当前进行中管道 ¥860.0 万。',
    ),
  ];
  let nextReportID = 2;
  const reportTemplates = [
    {
      id: 'template-1',
      orgId: user.orgId,
      name: '默认经营汇报模板',
      kind: 'all',
      sections: reportSectionCatalog.map((section) => section.key),
      isDefault: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ];
  let nextTemplateID = 2;
  const reportChannels = [
    {
      id: 'channel-1',
      orgId: user.orgId,
      name: '飞书经营群',
      type: 'feishu_webhook',
      targetUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo',
      hasSecret: true,
      enabled: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ];
  let nextChannelID = 2;
  let reportSettings = {
    orgId: user.orgId,
    weeklyEnabled: true,
    monthlyEnabled: true,
    timezone: 'Asia/Shanghai',
    updatedAt: new Date().toISOString(),
  };
  const reportDeliveries: Record<string, Array<Record<string, unknown>>> = {};
  const reportPeriodLabel = (kind: string, from?: string, to?: string) => {
    if (kind === 'weekly') {
      return '2026 年第 48 周（11-23 至 11-29）';
    }
    if (kind === 'monthly') {
      return '2026 年 10 月';
    }
    return `${from ?? '2026-11-01'} 至 ${to ?? '2026-11-15'}`;
  };
  const reportTitle = (kind: string, label: string, custom?: string) => {
    if (custom && custom.trim()) {
      return custom.trim();
    }
    if (kind === 'weekly') {
      return '2026 年第 48 周经营周报';
    }
    if (kind === 'monthly') {
      return '2026 年 10 月经营月报';
    }
    return `${label}经营汇报`;
  };

  await page.route('**/v1/**', async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();

    if (path === '/v1/auth/login' && method === 'POST') {
      const body = request.postDataJSON() as { email?: string; password?: string };
      const expectedPassword = body.email === viewerUser.email ? 'viewer1234' : 'demo1234';
      if (body.password !== expectedPassword) {
        await route.fulfill({
          status: 401,
          json: {
            code: 'INVALID_CREDENTIALS',
            message: 'invalid email or password',
            traceId: 'e2e-login',
          },
        });
        return;
      }
      const loginUser = body.email === viewerUser.email ? viewerUser : demoUser;
      const permissions = loginUser.roles.includes('owner')
        ? permissionCatalog.map((permission) => permission.id)
        : ['opportunity.write', 'approval.write', 'billing.read'];
      await route.fulfill({
        status: 200,
        json: {
          token: 'e2e-token',
          expiresAt,
          user: {
            ...loginUser,
            permissions,
            dataScope: loginUser.roles.includes('owner') ? 'all' : 'department',
            department: loginUser.roles.includes('owner') ? '总部' : '华东销售部',
          },
        },
      });
      return;
    }

    if (path === '/v1/me' && method === 'GET') {
      if (options.meUnauthorized) {
        await route.fulfill({
          status: 401,
          json: { code: 'UNAUTHENTICATED', message: 'expired', traceId: 'e2e-me' },
        });
        return;
      }
      await route.fulfill({
        status: 200,
        json: { ...user, createdAt: '2026-01-01T00:00:00Z' },
      });
      return;
    }

    if (path === '/v1/platform/apps' && method === 'GET') {
      if (!user.roles.includes('platform')) {
        await route.fulfill({
          status: 403,
          json: { code: 'FORBIDDEN', message: 'insufficient role', traceId: 'e2e-platform' },
        });
        return;
      }
      await route.fulfill({
        status: 200,
        json: {
          items: catalog.map((app) => ({
            ...appDefaults,
            ...app,
            status: statuses.get(app.id),
            installed: installed.has(app.id),
          })),
        },
      });
      return;
    }

    const platformStatus = path.match(/^\/v1\/platform\/apps\/([^/]+)\/status$/);
    if (platformStatus && method === 'PUT') {
      const appId = decodeURIComponent(platformStatus[1] ?? '');
      const app = catalog.find((item) => item.id === appId);
      const body = request.postDataJSON() as { status?: string };
      const status = body.status === 'hidden' ? 'hidden' : 'published';
      statuses.set(appId, status);
      await route.fulfill({
        status: 200,
        json: {
          ...appDefaults,
          ...app,
          status,
          installed: installed.has(appId),
        },
      });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/apps$/.test(path) && method === 'GET') {
      await route.fulfill({
        status: 200,
        json: {
          coreVersion: '0.26.0',
          items: catalog
            .filter((app) => statuses.get(app.id) !== 'hidden' || installed.has(app.id))
            .map((app) => ({
              ...appDefaults,
              ...app,
              status: statuses.get(app.id),
              installed: installed.has(app.id),
              installedVersion: installed.has(app.id) ? app.version : '',
              subscriptionStatus: subscribed.has(app.id) ? 'active' : 'none',
              currentPeriodEnd: subscribed.has(app.id)
                ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
                : undefined,
            })),
        },
      });
      return;
    }

    const appDetail = path.match(/^\/v1\/orgs\/[^/]+\/apps\/([^/]+)$/);
    if (appDetail && method === 'GET') {
      const appId = decodeURIComponent(appDetail[1] ?? '');
      const app = catalog.find((item) => item.id === appId);
      if (!app || (statuses.get(appId) === 'hidden' && !installed.has(appId))) {
        await route.fulfill({
          status: 404,
          json: { code: 'APP_NOT_FOUND', message: 'not found', traceId: 'e2e-app' },
        });
        return;
      }
      await route.fulfill({
        status: 200,
        json: {
          ...appDefaults,
          ...app,
          status: statuses.get(appId),
          installed: installed.has(appId),
          installedVersion: installed.has(appId) ? app.version : '',
          subscriptionStatus: subscribed.has(appId) ? 'active' : 'none',
          currentPeriodEnd: subscribed.has(appId)
            ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
            : undefined,
          ...mockAppDetail,
        },
      });
      return;
    }

    const appDetailDelete = path.match(/^\/v1\/orgs\/[^/]+\/apps\/([^/]+)$/);
    if (appDetailDelete && method === 'DELETE') {
      const appId = decodeURIComponent(appDetailDelete[1] ?? '');
      installed.delete(appId);
      subscribed.delete(appId);
      await route.fulfill({ status: 204, body: '' });
      return;
    }

    const appReview = path.match(/^\/v1\/orgs\/[^/]+\/apps\/([^/]+)\/reviews$/);
    if (appReview && method === 'POST') {
      const body = request.postDataJSON() as { rating?: number; comment?: string };
      await route.fulfill({
        status: 201,
        json: {
          id: `review-${Date.now()}`,
          userId: user.id,
          userName: user.displayName,
          rating: body.rating ?? 5,
          comment: body.comment ?? '',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      });
      return;
    }

    const appUpgrade = path.match(/^\/v1\/orgs\/[^/]+\/apps\/([^/]+)\/upgrade$/);
    if (appUpgrade && method === 'POST') {
      const appId = decodeURIComponent(appUpgrade[1] ?? '');
      const app = catalog.find((item) => item.id === appId);
      await route.fulfill({
        status: 200,
        json: {
          id: `install-${appId}`,
          appId,
          version: app?.version ?? '1.1.0',
          status: 'installed',
          grantedScopes: app?.permissions ?? [],
          plan: 'free',
          subscriptionStatus: 'none',
          installedAt: new Date().toISOString(),
        },
      });
      return;
    }

    const appSubscribe = path.match(/^\/v1\/orgs\/[^/]+\/apps\/([^/]+)\/subscribe$/);
    if (appSubscribe && method === 'POST') {
      const appId = decodeURIComponent(appSubscribe[1] ?? '');
      const app = catalog.find((item) => item.id === appId);
      installed.add(appId);
      subscribed.add(appId);
      await route.fulfill({
        status: 200,
        json: {
          id: `install-${appId}`,
          appId,
          version: app?.version ?? '1.0.0',
          status: 'installed',
          grantedScopes: app?.permissions ?? [],
          plan: 'paid',
          subscriptionStatus: 'active',
          subscribedPriceCents: app?.priceCents ?? 9900,
          currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          installedAt: new Date().toISOString(),
        },
      });
      return;
    }

    const appRefundSubscription = path.match(
      /^\/v1\/orgs\/[^/]+\/apps\/([^/]+)\/subscription\/refund$/,
    );
    if (appRefundSubscription && method === 'POST') {
      const appId = decodeURIComponent(appRefundSubscription[1] ?? '');
      const app = catalog.find((item) => item.id === appId);
      subscribed.delete(appId);
      await route.fulfill({
        status: 200,
        json: {
          id: `install-${appId}`,
          appId,
          version: app?.version ?? '1.0.0',
          status: 'installed',
          grantedScopes: app?.permissions ?? [],
          plan: 'paid',
          subscriptionStatus: 'expired',
          subscribedPriceCents: app?.priceCents ?? 9900,
          currentPeriodEnd: new Date().toISOString(),
          installedAt: new Date().toISOString(),
        },
      });
      return;
    }

    const appCancelSubscription = path.match(/^\/v1\/orgs\/[^/]+\/apps\/([^/]+)\/subscription$/);
    if (appCancelSubscription && method === 'DELETE') {
      const appId = decodeURIComponent(appCancelSubscription[1] ?? '');
      await route.fulfill({
        status: 200,
        json: {
          id: `install-${appId}`,
          appId,
          version: '1.0.0',
          status: 'installed',
          grantedScopes: [],
          plan: 'paid',
          subscriptionStatus: 'canceled',
          currentPeriodEnd: new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString(),
          installedAt: new Date().toISOString(),
        },
      });
      return;
    }

    const appSession = path.match(/^\/v1\/orgs\/[^/]+\/apps\/([^/]+)\/session$/);
    if (appSession && method === 'POST') {
      const appId = decodeURIComponent(appSession[1] ?? '');
      const app = catalog.find((item) => item.id === appId);
      if (!app) {
        await route.fulfill({
          status: 404,
          json: { code: 'APP_NOT_FOUND', message: 'not found', traceId: 'e2e-app-session' },
        });
        return;
      }
      if (app.distribution !== 'remote') {
        await route.fulfill({
          status: 409,
          json: { code: 'APP_NOT_REMOTE', message: 'not remote', traceId: 'e2e-app-session' },
        });
        return;
      }
      if (!installed.has(appId)) {
        await route.fulfill({
          status: 409,
          json: { code: 'APP_NOT_INSTALLED', message: 'not installed', traceId: 'e2e-app-session' },
        });
        return;
      }
      await route.fulfill({
        status: 201,
        json: {
          sessionId: `session-${appId}`,
          appId,
          title: app.name,
          entryUrl: app.entry,
          origin: new URL(app.entry).origin,
          permissions: app.permissions,
          expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        },
      });
      return;
    }

    const install = path.match(/^\/v1\/orgs\/[^/]+\/apps\/([^/]+)\/install$/);
    if (install && method === 'POST') {
      if (!user.roles.includes('owner') && !user.roles.includes('admin')) {
        await route.fulfill({
          status: 403,
          json: { code: 'FORBIDDEN', message: 'insufficient role', traceId: 'e2e-install' },
        });
        return;
      }
      const appId = decodeURIComponent(install[1] ?? '');
      const app = catalog.find((item) => item.id === appId);
      installed.add(appId);
      await route.fulfill({
        status: 201,
        json: {
          id: `install-${appId}`,
          appId,
          version: app?.version ?? '1.0.0',
          status: 'installed',
          grantedScopes: app?.permissions ?? [],
          installedAt: new Date().toISOString(),
        },
      });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/members$/.test(path) && method === 'GET') {
      await route.fulfill({
        status: 200,
        json: {
          items: memberState.map((member) => ({
            ...member,
            createdAt: '2026-01-01T00:00:00Z',
          })),
        },
      });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/dashboard$/.test(path) && method === 'GET') {
      const search = new URL(request.url()).searchParams;
      const days = Number(search.get('days') ?? '30');
      const today = new Date();
      const trend = Array.from({ length: days }, (_, index) => {
        const date = new Date(today);
        date.setUTCDate(today.getUTCDate() - (days - 1 - index));
        return {
          date: date.toISOString().slice(0, 10),
          wonAmountYuan: index % 9 === 0 ? 1200000 : 0,
          closedCount: index % 9 === 0 ? 1 : 0,
          aiCostMicros: 180000 + index * 4200,
          approvalDecided: index % 4 === 0 ? 2 : 1,
          newOpportunities: index % 3 === 0 ? 1 : 0,
        };
      });
      await route.fulfill({
        status: 200,
        json: {
          range: {
            days,
            label: `近 ${days} 天`,
            from: `${trend[0]?.date ?? '2026-11-01'}T00:00:00Z`,
            to: `${trend[trend.length - 1]?.date ?? '2026-11-26'}T12:00:00Z`,
          },
          scope: 'all',
          orgMetricsVisible: true,
          sales: {
            scope: 'all',
            openCount: 3,
            openAmountYuan: 8600000,
            weightedAmountYuan: 5200000,
            wonCount: 2,
            wonAmountYuan: 2400000,
            lostCount: 1,
            winRate: 66.7,
            averageCycleDays: 18.5,
            funnel: [
              {
                stage: 'lead',
                label: '线索',
                count: 1,
                amountYuan: 1200000,
                weightedAmountYuan: 240000,
              },
              {
                stage: 'qualified',
                label: '确认',
                count: 1,
                amountYuan: 2600000,
                weightedAmountYuan: 1300000,
              },
              {
                stage: 'proposal',
                label: '方案',
                count: 1,
                amountYuan: 1800000,
                weightedAmountYuan: 1080000,
              },
              {
                stage: 'negotiation',
                label: '谈判',
                count: 1,
                amountYuan: 8600000,
                weightedAmountYuan: 6020000,
              },
              { stage: 'won', label: '赢单', count: 2, amountYuan: 2400000, weightedAmountYuan: 0 },
              { stage: 'lost', label: '输单', count: 1, amountYuan: 600000, weightedAmountYuan: 0 },
            ],
            byOwner: [
              {
                ownerId: 'user-2',
                ownerName: '华东销售',
                openCount: 2,
                wonCount: 1,
                lostCount: 0,
                openAmountYuan: 6000000,
                wonAmountYuan: 1600000,
                weightedAmountYuan: 4000000,
              },
              {
                ownerId: 'user-3',
                ownerName: '华南销售',
                openCount: 1,
                wonCount: 1,
                lostCount: 1,
                openAmountYuan: 2600000,
                wonAmountYuan: 800000,
                weightedAmountYuan: 1200000,
              },
            ],
          },
          cost: {
            visible: true,
            currency: 'CNY',
            aiCostMicros: 4200000,
            aiRequests: 128,
            upstreamCostMicros: 3100000,
            marginPercent: 26.2,
            walletBalanceMicros: 2019990000,
            walletAvailableMicros: 1980000000,
            employeeRuns: 36,
            employeeSucceeded: 33,
            employeeFailed: 3,
            employeeSuccessRate: 91.7,
            employeeCostMicros: 860000,
            activeEmployees: 3,
            totalEmployees: 4,
          },
          approvals: {
            visible: true,
            pending: 2,
            overdue: 1,
            created: 6,
            decided: 5,
            rejected: 1,
            rejectionRate: 20,
            averageDecisionMinutes: 86,
          },
          activity: {
            newOpportunities: 4,
            followUps: 12,
            stageAdvances: 5,
            bidVisible: true,
            bidFollowing: 7,
            bidIgnored: 2,
            bidFollowedInRange: 3,
          },
          trend,
          risks: [
            {
              kind: 'approval_overdue',
              id: 'approval-1',
              title: 'Q4 客户演示预算',
              detail: '待审批已超时 30 小时',
              severity: 'medium',
              overdueMinutes: 1800,
            },
            {
              kind: 'opportunity_stale',
              id: 'opportunity-1',
              title: '某市政务云 AI 中台建设项目',
              detail: '下次跟进已逾期 4 天',
              severity: 'medium',
              overdueMinutes: 5760,
            },
          ],
          generatedAt: new Date().toISOString(),
        },
      });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/reports$/.test(path) && method === 'GET') {
      const search = new URL(request.url()).searchParams;
      const kind = search.get('kind');
      const filtered = kind ? reports.filter((report) => report.kind === kind) : reports;
      await route.fulfill({ status: 200, json: { items: filtered, total: filtered.length } });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/reports$/.test(path) && method === 'POST') {
      const body = (request.postDataJSON() ?? {}) as {
        kind?: string;
        from?: string;
        to?: string;
        title?: string;
      };
      const kind = body.kind ?? 'weekly';
      const label = reportPeriodLabel(kind, body.from, body.to);
      const report = makeMockReport(
        `report-${nextReportID++}`,
        kind,
        reportTitle(kind, label, body.title),
        label,
        '本期新增商机 4 个，赢单 2 个、金额 ¥240.0 万；当前进行中管道 ¥860.0 万。',
      );
      reports.unshift(report);
      await route.fulfill({ status: 201, json: report });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/reports\/[^/]+\/deliveries$/.test(path) && method === 'GET') {
      const reportID = decodeURIComponent(path.split('/').at(-2) ?? '');
      await route.fulfill({ status: 200, json: { items: reportDeliveries[reportID] ?? [] } });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/reports\/[^/]+\/deliveries$/.test(path) && method === 'POST') {
      const reportID = decodeURIComponent(path.split('/').at(-2) ?? '');
      const body = (request.postDataJSON() ?? {}) as { channelId?: string };
      const channel = reportChannels.find((item) => item.id === body.channelId);
      const delivery = {
        id: `delivery-${Date.now()}`,
        reportId: reportID,
        channelId: channel?.id ?? '',
        channelName: channel?.name ?? '飞书群',
        status: 'sent',
        attempts: 1,
        sentAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
      };
      reportDeliveries[reportID] = [delivery, ...(reportDeliveries[reportID] ?? [])];
      await route.fulfill({ status: 201, json: delivery });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/reports\/[^/]+\/export$/.test(path) && method === 'GET') {
      const reportID = decodeURIComponent(path.split('/').at(-2) ?? '');
      const report = reports.find((item) => item.id === reportID);
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/markdown; charset=utf-8' },
        body: report
          ? `# ${report.title}\n\n## 核心指标\n\n| 指标 | 数值 |\n| --- | --- |\n`
          : '# 汇报\n',
      });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/reports\/[^/]+$/.test(path) && method === 'GET') {
      const reportID = decodeURIComponent(path.split('/').at(-1) ?? '');
      const report = reports.find((item) => item.id === reportID);
      if (!report) {
        await route.fulfill({
          status: 404,
          json: { code: 'REPORT_NOT_FOUND', message: 'report not found', traceId: 'e2e-report' },
        });
        return;
      }
      await route.fulfill({
        status: 200,
        json: { ...report, deliveries: reportDeliveries[reportID] ?? [] },
      });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/report-templates$/.test(path) && method === 'GET') {
      await route.fulfill({ status: 200, json: { items: reportTemplates } });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/report-templates$/.test(path) && method === 'POST') {
      const body = (request.postDataJSON() ?? {}) as {
        name?: string;
        kind?: string;
        sections?: string[];
        isDefault?: boolean;
      };
      if (body.isDefault) {
        reportTemplates.forEach((template) => {
          if (template.kind === (body.kind ?? 'all')) {
            template.isDefault = false;
          }
        });
      }
      const template = {
        id: `template-${nextTemplateID++}`,
        orgId: user.orgId,
        name: body.name ?? '新模板',
        kind: body.kind ?? 'all',
        sections: body.sections ?? reportSectionCatalog.map((section) => section.key),
        isDefault: Boolean(body.isDefault),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      reportTemplates.push(template);
      await route.fulfill({ status: 201, json: template });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/report-templates\/[^/]+$/.test(path)) {
      const templateID = decodeURIComponent(path.split('/').at(-1) ?? '');
      const index = reportTemplates.findIndex((template) => template.id === templateID);
      if (index < 0) {
        await route.fulfill({
          status: 404,
          json: {
            code: 'TEMPLATE_NOT_FOUND',
            message: 'template not found',
            traceId: 'e2e-report',
          },
        });
        return;
      }
      if (method === 'DELETE') {
        reportTemplates.splice(index, 1);
        await route.fulfill({ status: 204, body: '' });
        return;
      }
      if (method === 'PUT') {
        const body = (request.postDataJSON() ?? {}) as {
          name?: string;
          kind?: string;
          sections?: string[];
          isDefault?: boolean;
        };
        const existing = reportTemplates[index]!;
        if (body.isDefault) {
          reportTemplates.forEach((template) => {
            if (template.kind === (body.kind ?? existing.kind) && template.id !== existing.id) {
              template.isDefault = false;
            }
          });
        }
        Object.assign(existing, {
          name: body.name ?? existing.name,
          kind: body.kind ?? existing.kind,
          sections: body.sections ?? existing.sections,
          isDefault: Boolean(body.isDefault),
          updatedAt: new Date().toISOString(),
        });
        await route.fulfill({ status: 200, json: existing });
        return;
      }
    }

    if (/^\/v1\/orgs\/[^/]+\/report-channels$/.test(path) && method === 'GET') {
      await route.fulfill({ status: 200, json: { items: reportChannels } });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/report-channels$/.test(path) && method === 'POST') {
      const body = (request.postDataJSON() ?? {}) as {
        name?: string;
        targetUrl?: string;
        secret?: string;
        enabled?: boolean;
      };
      const channel = {
        id: `channel-${nextChannelID++}`,
        orgId: user.orgId,
        name: body.name ?? '新渠道',
        type: 'feishu_webhook',
        targetUrl: body.targetUrl ?? '',
        hasSecret: Boolean(body.secret),
        enabled: body.enabled ?? true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      reportChannels.push(channel);
      await route.fulfill({ status: 201, json: channel });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/report-channels\/[^/]+$/.test(path)) {
      const channelID = decodeURIComponent(path.split('/').at(-1) ?? '');
      const index = reportChannels.findIndex((channel) => channel.id === channelID);
      if (index < 0) {
        await route.fulfill({
          status: 404,
          json: { code: 'CHANNEL_NOT_FOUND', message: 'channel not found', traceId: 'e2e-report' },
        });
        return;
      }
      if (method === 'DELETE') {
        reportChannels.splice(index, 1);
        await route.fulfill({ status: 204, body: '' });
        return;
      }
      if (method === 'PUT') {
        const body = (request.postDataJSON() ?? {}) as {
          name?: string;
          targetUrl?: string;
          secret?: string;
          enabled?: boolean;
        };
        const existing = reportChannels[index]!;
        Object.assign(existing, {
          name: body.name ?? existing.name,
          targetUrl: body.targetUrl ?? existing.targetUrl,
          enabled: body.enabled ?? existing.enabled,
          hasSecret: existing.hasSecret || Boolean(body.secret),
          updatedAt: new Date().toISOString(),
        });
        await route.fulfill({ status: 200, json: existing });
        return;
      }
    }

    if (/^\/v1\/orgs\/[^/]+\/report-settings$/.test(path) && method === 'GET') {
      await route.fulfill({ status: 200, json: reportSettings });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/report-settings$/.test(path) && method === 'PUT') {
      const body = (request.postDataJSON() ?? {}) as {
        weeklyEnabled?: boolean;
        monthlyEnabled?: boolean;
      };
      reportSettings = {
        ...reportSettings,
        weeklyEnabled: Boolean(body.weeklyEnabled),
        monthlyEnabled: Boolean(body.monthlyEnabled),
        updatedAt: new Date().toISOString(),
      };
      await route.fulfill({ status: 200, json: reportSettings });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/permissions$/.test(path) && method === 'GET') {
      await route.fulfill({ status: 200, json: { items: permissionCatalog } });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/roles$/.test(path) && method === 'GET') {
      await route.fulfill({ status: 200, json: { items: roleCatalog } });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/roles$/.test(path) && method === 'POST') {
      const body = request.postDataJSON() as {
        id?: string;
        name?: string;
        description?: string;
        permissions?: string[];
      };
      const id = String(body.id ?? `custom_${Date.now()}`).startsWith('custom_')
        ? String(body.id ?? `custom_${Date.now()}`)
        : `custom_${body.id}`;
      const created = {
        id,
        name: String(body.name ?? '自定义角色'),
        description: String(body.description ?? ''),
        permissions: Array.isArray(body.permissions) ? body.permissions : [],
        system: false,
        memberCount: 0,
      };
      roleCatalog.push(created);
      await route.fulfill({ status: 201, json: created });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/members$/.test(path) && method === 'POST') {
      const body = request.postDataJSON() as {
        email?: string;
        displayName?: string;
        department?: string;
        dataScope?: string;
        roles?: Array<{ roleId: string }>;
      };
      const created = {
        id: `member-${memberState.length + 1}`,
        orgId: user.orgId,
        email: String(body.email ?? 'new@deos.local'),
        displayName: String(body.displayName ?? '新成员'),
        status: 'active',
        department: String(body.department ?? ''),
        dataScope: String(body.dataScope ?? 'all'),
        roles: (body.roles ?? []).map((role) => role.roleId),
        roleAssignments: body.roles ?? [],
        permissions: ['opportunity.write', 'approval.write', 'billing.read'],
      };
      memberState.push(created);
      await route.fulfill({ status: 201, json: created });
      return;
    }

    const memberItem = path.match(/^\/v1\/orgs\/[^/]+\/members\/([^/]+)$/);
    if (memberItem && method === 'PATCH') {
      const memberId = decodeURIComponent(memberItem[1] ?? '');
      const body = request.postDataJSON() as {
        displayName?: string;
        status?: string;
        department?: string;
        dataScope?: string;
        roles?: Array<{ roleId: string; expiresAt?: string | null }>;
      };
      const existing = memberState.find((member) => member.id === memberId);
      if (!existing) {
        await route.fulfill({
          status: 404,
          json: { code: 'NOT_FOUND', message: 'member not found', traceId: 'e2e-member' },
        });
        return;
      }
      Object.assign(existing, {
        displayName: body.displayName ?? existing.displayName,
        status: body.status ?? existing.status,
        department: body.department ?? existing.department,
        dataScope: body.dataScope ?? existing.dataScope,
        roles: body.roles ? body.roles.map((role) => role.roleId) : existing.roles,
        roleAssignments: body.roles ?? existing.roleAssignments,
      });
      await route.fulfill({ status: 200, json: existing });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/approval-policies$/.test(path) && method === 'GET') {
      await route.fulfill({ status: 200, json: { items: approvalPolicies } });
      return;
    }

    const policyItem = path.match(/^\/v1\/orgs\/[^/]+\/approval-policies\/([^/]+)$/);
    if (policyItem && method === 'PUT') {
      const kind = decodeURIComponent(policyItem[1] ?? '');
      const body = request.postDataJSON() as { highRisk?: boolean; minApprovers?: number };
      const existing = approvalPolicies.find((policy) => policy.kind === kind);
      const next = {
        kind,
        highRisk: Boolean(body.highRisk),
        minApprovers: body.highRisk ? Number(body.minApprovers ?? 2) : 0,
        configured: true,
      };
      if (existing) {
        Object.assign(existing, next);
      } else {
        approvalPolicies.push(next);
      }
      await route.fulfill({ status: 200, json: next });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/approval-templates$/.test(path)) {
      if (method === 'GET') {
        await route.fulfill({ status: 200, json: { items: approvalTemplates } });
        return;
      }
      if (method === 'POST') {
        const body = request.postDataJSON() as {
          name?: string;
          kind?: string;
          title?: string;
          summary?: string;
          mode?: 'any' | 'all';
          approvers?: string[];
        };
        const now = new Date().toISOString();
        const template: MockApprovalTemplate = {
          id: `template-${approvalTemplates.length + 1}`,
          name: body.name ?? '未命名模板',
          kind: body.kind ?? 'general',
          title: body.title ?? '',
          summary: body.summary ?? '',
          mode: body.mode ?? 'any',
          approvers: body.approvers ?? [],
          createdBy: user.id,
          createdByName: user.displayName,
          createdAt: now,
          updatedAt: now,
        };
        approvalTemplates.unshift(template);
        await route.fulfill({ status: 201, json: template });
        return;
      }
    }

    const approvalTemplateItem = path.match(/^\/v1\/orgs\/[^/]+\/approval-templates\/([^/]+)$/);
    if (approvalTemplateItem && method === 'DELETE') {
      const templateId = decodeURIComponent(approvalTemplateItem[1] ?? '');
      const index = approvalTemplates.findIndex((template) => template.id === templateId);
      if (index >= 0) {
        approvalTemplates.splice(index, 1);
      }
      await route.fulfill({ status: 204, body: '' });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/approvals\/summary$/.test(path) && method === 'GET') {
      const now = Date.now();
      const pending = approvals.filter((approval) => approval.status === 'pending');
      const overdue = pending.filter(
        (approval) =>
          now - new Date(approval.submittedAt ?? approval.createdAt).getTime() >=
          24 * 60 * 60 * 1000,
      );
      const mine = pending.filter((approval) =>
        approval.steps.some((step) => step.approverId === user.id && step.status === 'pending'),
      );
      const waited = pending.map((approval) =>
        Math.max(
          0,
          Math.floor(
            (now - new Date(approval.submittedAt ?? approval.createdAt).getTime()) / 60_000,
          ),
        ),
      );
      await route.fulfill({
        status: 200,
        json: {
          total: approvals.length,
          draft: approvals.filter((item) => item.status === 'draft').length,
          pending: pending.length,
          approved: approvals.filter((item) => item.status === 'approved').length,
          rejected: approvals.filter((item) => item.status === 'rejected').length,
          cancelled: approvals.filter((item) => item.status === 'cancelled').length,
          overdue: overdue.length,
          pendingMine: mine.length,
          averagePendingMinutes: waited.length
            ? Math.floor(waited.reduce((sum, value) => sum + value, 0) / waited.length)
            : 0,
          oldestPendingMinutes: waited.length ? Math.max(...waited) : 0,
          decidedLast7Days: approvals.filter(
            (item) =>
              (item.status === 'approved' || item.status === 'rejected') &&
              now - new Date(item.updatedAt).getTime() <= 7 * 24 * 60 * 60 * 1000,
          ).length,
          overdueThresholdHours: 24,
        },
      });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/approvals\/batch$/.test(path) && method === 'POST') {
      const body = request.postDataJSON() as {
        ids?: string[];
        action?: 'approve' | 'reject';
        comment?: string;
      };
      const now = new Date().toISOString();
      const results = (body.ids ?? []).map((id) => {
        const approval = approvals.find((item) => item.id === id);
        if (!approval || approval.status !== 'pending') {
          return { id, ok: false, code: 'CONFLICT', message: '审批状态已变化' };
        }
        approval.status = body.action === 'reject' ? 'rejected' : 'approved';
        approval.steps = approval.steps.map((step) => ({
          ...step,
          status: body.action === 'reject' ? 'rejected' : 'approved',
          decidedAt: now,
        }));
        approval.updatedAt = now;
        approval.events.push({
          id: nextEventID++,
          actorId: user.id,
          actorName: user.displayName,
          action: `approval.${body.action ?? 'approve'}`,
          comment: body.comment,
          createdAt: now,
        });
        return { id, ok: true, approval: decorateApproval(approval) };
      });
      await route.fulfill({
        status: 200,
        json: {
          action: body.action ?? 'approve',
          succeeded: results.filter((item) => item.ok).length,
          failed: results.filter((item) => !item.ok).length,
          results,
        },
      });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/approvals$/.test(path)) {
      if (method === 'GET') {
        const url = new URL(request.url());
        const status = url.searchParams.get('status') ?? '';
        const kind = url.searchParams.get('kind') ?? '';
        const scope = url.searchParams.get('scope') ?? 'all';
        const q = (url.searchParams.get('q') ?? '').toLowerCase();
        const limit = Number(url.searchParams.get('limit') ?? 50);
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const filtered = approvals.filter((approval) => {
          if (status && approval.status !== status) return false;
          if (kind && approval.kind !== kind) return false;
          if (
            q &&
            !approval.title.toLowerCase().includes(q) &&
            !approval.summary.toLowerCase().includes(q)
          ) {
            return false;
          }
          if (scope === 'created' && approval.requesterId !== user.id) return false;
          if (
            scope === 'mine' &&
            (approval.status !== 'pending' ||
              !approval.steps.some(
                (step) => step.approverId === user.id && step.status === 'pending',
              ))
          ) {
            return false;
          }
          return true;
        });
        await route.fulfill({
          status: 200,
          json: {
            items: filtered.slice(offset, offset + limit).map(decorateApproval),
            total: filtered.length,
            limit,
            offset,
          },
        });
        return;
      }
      if (method === 'POST') {
        const body = request.postDataJSON() as {
          title?: string;
          summary?: string;
          kind?: string;
          mode?: 'any' | 'all';
          sourceType?: string;
          sourceId?: string;
          payload?: Record<string, unknown>;
          approvers?: string[];
          submit?: boolean;
        };
        const now = new Date().toISOString();
        const approverIDs =
          body.approvers && body.approvers.length > 0 ? body.approvers : [user.id];
        const members = [demoUser, viewerUser];
        const approval: MockApproval = {
          id: `approval-${approvals.length + 1}`,
          kind: body.kind ?? 'general',
          title: body.title ?? '未命名审批',
          summary: body.summary ?? '',
          status: body.submit ? 'pending' : 'draft',
          mode: body.mode ?? 'any',
          requesterId: user.id,
          requesterName: user.displayName,
          sourceType: body.sourceType,
          sourceId: body.sourceId,
          payload: body.payload,
          steps: approverIDs.map((approverID, index) => {
            const member = members.find((item) => item.id === approverID) ?? user;
            return {
              id: `step-new-${index}`,
              approverId: approverID,
              approverName: member.displayName,
              status: 'pending' as const,
            };
          }),
          events: [
            {
              id: nextEventID++,
              actorId: user.id,
              actorName: user.displayName,
              action: body.submit ? 'approval.submit' : 'approval.create',
              createdAt: now,
            },
          ],
          createdAt: now,
          updatedAt: now,
        };
        approvals.unshift(approval);
        await route.fulfill({ status: 201, json: decorateApproval(approval) });
        return;
      }
    }

    const approvalDeepAction = path.match(
      /^\/v1\/orgs\/[^/]+\/approvals\/([^/]+)\/(add-approver|transfer|remind|comments)$/,
    );
    if (approvalDeepAction && method === 'POST') {
      const approval = approvals.find(
        (item) => item.id === decodeURIComponent(approvalDeepAction[1] ?? ''),
      );
      if (!approval) {
        await route.fulfill({
          status: 404,
          json: { code: 'APPROVAL_NOT_FOUND', message: 'not found', traceId: 'e2e' },
        });
        return;
      }
      const action = approvalDeepAction[2];
      const body = request.postDataJSON() as {
        approverId?: string;
        toUserId?: string;
        comment?: string;
        body?: string;
      };
      const now = new Date().toISOString();
      const memberById = (id: string) => {
        const found = [demoUser, viewerUser].find((member) => member.id === id);
        return found?.displayName ?? id;
      };
      if (action === 'add-approver') {
        const approverId = body.approverId ?? '';
        if (
          !approverId ||
          approverId === approval.requesterId ||
          approval.steps.some((step) => step.approverId === approverId)
        ) {
          await route.fulfill({
            status: 400,
            json: { code: 'VALIDATION_ERROR', message: '审批人无效', traceId: 'e2e' },
          });
          return;
        }
        approval.steps.push({
          id: `step-${approval.steps.length + 1}`,
          approverId,
          approverName: memberById(approverId),
          status: 'pending',
        });
        approval.events.push({
          id: nextEventID++,
          actorId: user.id,
          actorName: user.displayName,
          action: 'approval.add_approver',
          comment: body.comment,
          createdAt: now,
        });
      } else if (action === 'transfer') {
        const toUserId = body.toUserId ?? '';
        const step = approval.steps.find(
          (item) => item.approverId === user.id && item.status === 'pending',
        );
        if (!step || !toUserId) {
          await route.fulfill({
            status: 403,
            json: { code: 'FORBIDDEN', message: '你不是该审批的审批人', traceId: 'e2e' },
          });
          return;
        }
        step.approverId = toUserId;
        step.approverName = memberById(toUserId);
        approval.events.push({
          id: nextEventID++,
          actorId: user.id,
          actorName: user.displayName,
          action: 'approval.transfer',
          comment: body.comment,
          createdAt: now,
        });
      } else if (action === 'remind') {
        approval.lastRemindedAt = now;
        approval.events.push({
          id: nextEventID++,
          actorId: user.id,
          actorName: user.displayName,
          action: 'approval.remind',
          createdAt: now,
        });
      } else {
        const text = (body.body ?? '').trim();
        if (!text) {
          await route.fulfill({
            status: 400,
            json: { code: 'VALIDATION_ERROR', message: '留言不能为空', traceId: 'e2e' },
          });
          return;
        }
        approval.comments = approval.comments ?? [];
        approval.comments.push({
          id: approval.comments.length + 1,
          authorId: user.id,
          authorName: user.displayName,
          body: text,
          createdAt: now,
        });
        approval.events.push({
          id: nextEventID++,
          actorId: user.id,
          actorName: user.displayName,
          action: 'approval.comment',
          createdAt: now,
        });
      }
      approval.updatedAt = now;
      await route.fulfill({ status: 200, json: decorateApproval(approval) });
      return;
    }

    const approvalAction = path.match(
      /^\/v1\/orgs\/[^/]+\/approvals\/([^/]+)\/(submit|approve|reject|cancel)$/,
    );
    if (approvalAction && method === 'POST') {
      const approval = approvals.find(
        (item) => item.id === decodeURIComponent(approvalAction[1] ?? ''),
      );
      if (!approval) {
        await route.fulfill({
          status: 404,
          json: { code: 'APPROVAL_NOT_FOUND', message: 'not found', traceId: 'e2e' },
        });
        return;
      }
      const action = approvalAction[2];
      const now = new Date().toISOString();
      if (action === 'submit') {
        approval.status = 'pending';
      } else if (action === 'approve') {
        approval.status = 'approved';
        approval.steps = approval.steps.map((step) => ({
          ...step,
          status: 'approved',
          decidedAt: now,
        }));
      } else if (action === 'reject') {
        approval.status = 'rejected';
        approval.steps = approval.steps.map((step) => ({
          ...step,
          status: 'rejected',
          decidedAt: now,
        }));
      } else {
        approval.status = 'cancelled';
        approval.steps = approval.steps.map((step) =>
          step.status === 'pending' ? { ...step, status: 'skipped' } : step,
        );
      }
      approval.updatedAt = now;
      approval.events.push({
        id: nextEventID++,
        actorId: user.id,
        actorName: user.displayName,
        action: `approval.${action}`,
        createdAt: now,
      });
      await route.fulfill({ status: 200, json: decorateApproval(approval) });
      return;
    }

    const approvalDetail = path.match(/^\/v1\/orgs\/[^/]+\/approvals\/([^/]+)$/);
    if (approvalDetail && method === 'GET') {
      const approval = approvals.find(
        (item) => item.id === decodeURIComponent(approvalDetail[1] ?? ''),
      );
      if (!approval) {
        await route.fulfill({
          status: 404,
          json: { code: 'APPROVAL_NOT_FOUND', message: 'not found', traceId: 'e2e' },
        });
        return;
      }
      await route.fulfill({ status: 200, json: decorateApproval(approval) });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/decks$/.test(path)) {
      if (method === 'GET') {
        await route.fulfill({
          status: 200,
          json: { items: decks.map(deckSummary) },
        });
        return;
      }
      if (method === 'POST') {
        const body = request.postDataJSON() as {
          title?: string;
          theme?: 'default' | 'dark' | 'minimal';
          slides?: MockDeckSlide[];
        };
        const now = new Date().toISOString();
        const created: MockDeck = {
          id: `deck-${decks.length + 1}`,
          title: body.title ?? '未命名演示',
          theme: body.theme ?? 'default',
          slides: body.slides ?? [],
          version: 1,
          createdBy: user.id,
          updatedBy: user.id,
          createdAt: now,
          updatedAt: now,
        };
        decks.unshift(created);
        await route.fulfill({ status: 201, json: deckDetail(created) });
        return;
      }
    }

    const deckItem = path.match(/^\/v1\/orgs\/[^/]+\/decks\/([^/]+)$/);
    if (deckItem) {
      const deck = decks.find((item) => item.id === decodeURIComponent(deckItem[1] ?? ''));
      if (!deck) {
        await route.fulfill({
          status: 404,
          json: { code: 'DECK_NOT_FOUND', message: 'not found', traceId: 'e2e' },
        });
        return;
      }
      if (method === 'GET') {
        await route.fulfill({ status: 200, json: deckDetail(deck) });
        return;
      }
      if (method === 'PUT') {
        const body = request.postDataJSON() as {
          title?: string;
          theme?: 'default' | 'dark' | 'minimal';
          slides?: MockDeckSlide[];
        };
        deck.title = body.title ?? deck.title;
        deck.theme = body.theme ?? deck.theme;
        deck.slides = body.slides ?? deck.slides;
        deck.version += 1;
        deck.updatedBy = user.id;
        deck.updatedAt = new Date().toISOString();
        await route.fulfill({ status: 200, json: deckDetail(deck) });
        return;
      }
    }

    if (/^\/v1\/orgs\/[^/]+\/copilot\/models$/.test(path) && method === 'GET') {
      await route.fulfill({
        status: 200,
        json: {
          gatewayAvailable: true,
          items: [
            { id: 'deos-fast', displayName: '快速摘要', maxOutputTokens: 2048 },
            { id: 'deos-reason', displayName: '深度推理', maxOutputTokens: 8192 },
          ],
        },
      });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/copilot\/conversations$/.test(path)) {
      if (method === 'GET') {
        await route.fulfill({
          status: 200,
          json: {
            items: [...conversations]
              .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt))
              .map(conversationSummary),
          },
        });
        return;
      }
      if (method === 'POST') {
        const body = request.postDataJSON() as { title?: string; model?: string };
        const now = new Date().toISOString();
        const created: MockCopilotConversation = {
          id: `conv-${nextConversationID++}`,
          orgId: user.orgId,
          userId: user.id,
          title: body.title?.trim() || '新对话',
          model: body.model ?? 'deos-fast',
          messageCount: 0,
          promptTokens: 0,
          completionTokens: 0,
          costMicros: 0,
          lastMessageAt: now,
          createdAt: now,
          updatedAt: now,
          messages: [],
          toolCalls: [],
        };
        conversations.unshift(created);
        await route.fulfill({ status: 201, json: conversationDetail(created) });
        return;
      }
    }

    const copilotConversation = path.match(/^\/v1\/orgs\/[^/]+\/copilot\/conversations\/([^/]+)$/);
    if (copilotConversation) {
      const conversationID = decodeURIComponent(copilotConversation[1] ?? '');
      const conversation = conversations.find((item) => item.id === conversationID);
      if (!conversation) {
        await route.fulfill({
          status: 404,
          json: { code: 'CONVERSATION_NOT_FOUND', message: 'not found', traceId: 'e2e' },
        });
        return;
      }
      if (method === 'GET') {
        await route.fulfill({ status: 200, json: conversationDetail(conversation) });
        return;
      }
      if (method === 'DELETE') {
        const index = conversations.findIndex((item) => item.id === conversationID);
        conversations.splice(index, 1);
        await route.fulfill({ status: 204, body: '' });
        return;
      }
    }

    const toolCallRoute = path.match(
      /^\/v1\/orgs\/[^/]+\/copilot\/tool-calls\/([^/]+)\/(approve|reject)$/,
    );
    if (toolCallRoute && method === 'POST') {
      const toolCallID = decodeURIComponent(toolCallRoute[1] ?? '');
      const action = toolCallRoute[2];
      let target: MockCopilotToolCall | undefined;
      for (const item of conversations) {
        target = item.toolCalls.find((call) => call.id === toolCallID);
        if (target) {
          break;
        }
      }
      if (!target) {
        await route.fulfill({
          status: 404,
          json: { code: 'TOOL_CALL_NOT_FOUND', message: 'not found', traceId: 'e2e' },
        });
        return;
      }
      if (target.status !== 'pending') {
        await route.fulfill({
          status: 409,
          json: { code: 'TOOL_CALL_NOT_PENDING', message: 'already decided', traceId: 'e2e' },
        });
        return;
      }
      const now = new Date().toISOString();
      if (action === 'reject') {
        target.status = 'rejected';
      } else {
        target.status = 'executed';
        target.result = { bidId: 'demo:1', status: 'following', note: '重点跟进' };
      }
      target.decidedAt = now;
      await route.fulfill({ status: 200, json: target });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/copilot\/chat$/.test(path) && method === 'POST') {
      const body = request.postDataJSON() as {
        conversationId?: string;
        message?: string;
        model?: string;
      };
      const message = (body.message ?? '').trim();
      let conversation = conversations.find((item) => item.id === body.conversationId);
      if (!conversation) {
        const now = new Date().toISOString();
        conversation = {
          id: `conv-${nextConversationID++}`,
          orgId: user.orgId,
          userId: user.id,
          title: message.slice(0, 24) || '新对话',
          model: body.model ?? 'deos-fast',
          messageCount: 0,
          promptTokens: 0,
          completionTokens: 0,
          costMicros: 0,
          lastMessageAt: now,
          createdAt: now,
          updatedAt: now,
          messages: [],
          toolCalls: [],
        };
        conversations.unshift(conversation);
      }
      const now = new Date().toISOString();
      const followIntent = message.includes('关注');
      const searchIntent = message.includes('搜索');
      let reply = '今日新增 12 条标讯，其中 3 条高匹配。';
      let toolCall: MockCopilotToolCall | undefined;
      if (followIntent) {
        reply = '准备执行「关注标讯」，这是高风险操作，需要你确认后才会真正执行。';
        toolCall = {
          id: `tool-${Date.now()}`,
          conversationId: conversation.id,
          tool: 'bids.follow',
          label: '关注标讯',
          risk: 'high',
          status: 'pending',
          arguments: { bidId: 'demo:1', status: 'following', note: '重点跟进' },
          traceId: 'e2e-copilot',
          createdAt: now,
          requiresApproval: true,
        };
      } else if (searchIntent) {
        reply = '已根据工具结果整理：3 条 AI 标讯。';
        toolCall = {
          id: `tool-${Date.now()}`,
          conversationId: conversation.id,
          tool: 'bids.search',
          label: '检索标讯',
          risk: 'low',
          status: 'executed',
          arguments: { keyword: 'AI', limit: 3 },
          result: {
            count: 3,
            items: [
              { id: 'demo:1', title: '某市政务云 AI 中台建设项目' },
              { id: 'demo:2', title: '政策计算器平台采购' },
              { id: 'demo:3', title: '数据治理平台升级' },
            ],
          },
          traceId: 'e2e-copilot',
          createdAt: now,
          decidedAt: now,
          requiresApproval: false,
        };
      }
      if (toolCall) {
        conversation.toolCalls.push(toolCall);
      }
      conversation.messages.push({
        id: `msg-${conversation.id}-${conversation.messages.length + 1}`,
        conversationId: conversation.id,
        role: 'user',
        content: message,
        model: conversation.model,
        traceId: 'e2e-copilot',
        promptTokens: 0,
        completionTokens: 0,
        costMicros: 0,
        createdAt: now,
      });
      conversation.messages.push({
        id: `msg-${conversation.id}-${conversation.messages.length + 1}`,
        conversationId: conversation.id,
        role: 'assistant',
        content: reply,
        model: conversation.model,
        traceId: 'e2e-copilot',
        promptTokens: 12,
        completionTokens: 18,
        costMicros: 180,
        createdAt: now,
      });
      conversation.messageCount = conversation.messages.length;
      conversation.promptTokens += 12;
      conversation.completionTokens += 18;
      conversation.costMicros += 180;
      conversation.lastMessageAt = now;
      conversation.updatedAt = now;

      const sse = [
        'event: meta',
        `data: ${JSON.stringify({
          conversationId: conversation.id,
          traceId: 'e2e-copilot',
          model: conversation.model,
        })}`,
        '',
        'event: delta',
        `data: ${JSON.stringify({ text: reply })}`,
        '',
        ...(toolCall ? ['event: tool_request', `data: ${JSON.stringify(toolCall)}`, ''] : []),
        ...(toolCall && toolCall.status !== 'pending'
          ? ['event: tool_result', `data: ${JSON.stringify(toolCall)}`, '']
          : []),
        'event: usage',
        `data: ${JSON.stringify({
          promptTokens: 12,
          completionTokens: 18,
          totalTokens: 30,
          costMicros: 180,
          model: conversation.model,
          upstream: 'mock',
          latencyMs: 12,
        })}`,
        '',
        'data: [DONE]',
        '',
        '',
      ].join('\n');
      await route.fulfill({
        status: 200,
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
        },
        body: sse,
      });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/billing\/employees$/.test(path) && method === 'GET') {
      const month =
        new URL(request.url()).searchParams.get('month') ?? new Date().toISOString().slice(0, 7);
      await route.fulfill({ status: 200, json: employeeBillingOverview(month) });
      return;
    }

    const employeeBilling = path.match(/^\/v1\/orgs\/[^/]+\/employees\/([^/]+)\/billing$/);
    if (employeeBilling && method === 'GET') {
      const month =
        new URL(request.url()).searchParams.get('month') ?? new Date().toISOString().slice(0, 7);
      const detail = employeeBillingDetail(decodeURIComponent(employeeBilling[1] ?? ''), month);
      if (!detail) {
        await route.fulfill({
          status: 404,
          json: { code: 'EMPLOYEE_NOT_FOUND', message: 'not found', traceId: 'e2e-employee' },
        });
        return;
      }
      await route.fulfill({ status: 200, json: detail });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/employees\/summary$/.test(path) && method === 'GET') {
      await route.fulfill({ status: 200, json: employeeSummary() });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/employees$/.test(path)) {
      if (method === 'GET') {
        await route.fulfill({
          status: 200,
          json: { items: employees.map(decorateEmployee) },
        });
        return;
      }
      if (method === 'POST') {
        if (!user.roles.includes('owner') && !user.roles.includes('admin')) {
          await route.fulfill({
            status: 403,
            json: { code: 'FORBIDDEN', message: 'insufficient role', traceId: 'e2e-employee' },
          });
          return;
        }
        const body = request.postDataJSON() as Record<string, unknown>;
        const created = mergeEmployee(undefined, body);
        employees.push(created);
        await route.fulfill({ status: 201, json: decorateEmployee(created) });
        return;
      }
    }

    const employeeRun = path.match(/^\/v1\/orgs\/[^/]+\/employees\/([^/]+)\/run$/);
    if (employeeRun && method === 'POST') {
      if (!user.roles.includes('owner') && !user.roles.includes('admin')) {
        await route.fulfill({
          status: 403,
          json: { code: 'FORBIDDEN', message: 'insufficient role', traceId: 'e2e-employee' },
        });
        return;
      }
      const employee = employees.find(
        (item) => item.id === decodeURIComponent(employeeRun[1] ?? ''),
      );
      if (!employee) {
        await route.fulfill({
          status: 404,
          json: { code: 'EMPLOYEE_NOT_FOUND', message: 'not found', traceId: 'e2e-employee' },
        });
        return;
      }
      const body = request.postDataJSON() as { input?: string };
      const now = nowIso();
      const run: MockEmployeeRun = {
        id: `employee-run-${nextEmployeeRunID++}`,
        employeeId: employee.id,
        employeeName: employee.name,
        trigger: 'manual',
        status: 'succeeded',
        input: (body.input ?? '').trim() || employee.instruction,
        output: '已完成本次巡检：3 条高匹配标讯，建议优先跟进政务云 AI 中台项目。',
        promptTokens: 180,
        completionTokens: 90,
        costMicros: 720,
        steps: [
          {
            at: now,
            kind: 'tool',
            tool: 'bids.search',
            status: 'executed',
            detail: '返回 3 条结果',
          },
        ],
        traceId: 'e2e-employee-run-new',
        requestedBy: user.id,
        startedAt: now,
        finishedAt: now,
        createdAt: now,
      };
      employeeRuns.unshift(run);
      employee.lastRunAt = now;
      await route.fulfill({ status: 202, json: run });
      return;
    }

    const employeeRunsList = path.match(/^\/v1\/orgs\/[^/]+\/employees\/([^/]+)\/runs$/);
    if (employeeRunsList && method === 'GET') {
      const employeeID = decodeURIComponent(employeeRunsList[1] ?? '');
      await route.fulfill({
        status: 200,
        json: { items: employeeRuns.filter((run) => run.employeeId === employeeID) },
      });
      return;
    }

    const employeeItem = path.match(/^\/v1\/orgs\/[^/]+\/employees\/([^/]+)$/);
    if (employeeItem) {
      const employeeID = decodeURIComponent(employeeItem[1] ?? '');
      const employee = employees.find((item) => item.id === employeeID);
      if (!employee) {
        await route.fulfill({
          status: 404,
          json: { code: 'EMPLOYEE_NOT_FOUND', message: 'not found', traceId: 'e2e-employee' },
        });
        return;
      }
      if (method === 'GET') {
        await route.fulfill({ status: 200, json: decorateEmployee(employee) });
        return;
      }
      if (method === 'PUT') {
        if (!user.roles.includes('owner') && !user.roles.includes('admin')) {
          await route.fulfill({
            status: 403,
            json: { code: 'FORBIDDEN', message: 'insufficient role', traceId: 'e2e-employee' },
          });
          return;
        }
        const body = request.postDataJSON() as Record<string, unknown>;
        const index = employees.findIndex((item) => item.id === employeeID);
        employees[index] = mergeEmployee(employee, body);
        await route.fulfill({ status: 200, json: decorateEmployee(employees[index]!) });
        return;
      }
      if (method === 'DELETE') {
        if (!user.roles.includes('owner') && !user.roles.includes('admin')) {
          await route.fulfill({
            status: 403,
            json: { code: 'FORBIDDEN', message: 'insufficient role', traceId: 'e2e-employee' },
          });
          return;
        }
        const index = employees.findIndex((item) => item.id === employeeID);
        employees.splice(index, 1);
        for (let cursor = employeeRuns.length - 1; cursor >= 0; cursor -= 1) {
          if (employeeRuns[cursor]!.employeeId === employeeID) {
            employeeRuns.splice(cursor, 1);
          }
        }
        await route.fulfill({ status: 204, body: '' });
        return;
      }
    }

    if (/^\/v1\/orgs\/[^/]+\/employee-runs$/.test(path) && method === 'GET') {
      await route.fulfill({ status: 200, json: { items: employeeRuns } });
      return;
    }

    const employeeRunDetail = path.match(/^\/v1\/orgs\/[^/]+\/employee-runs\/([^/]+)$/);
    if (employeeRunDetail && method === 'GET') {
      const run = employeeRuns.find(
        (item) => item.id === decodeURIComponent(employeeRunDetail[1] ?? ''),
      );
      if (!run) {
        await route.fulfill({
          status: 404,
          json: { code: 'EMPLOYEE_RUN_NOT_FOUND', message: 'not found', traceId: 'e2e-employee' },
        });
        return;
      }
      await route.fulfill({ status: 200, json: run });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/desktop\/employees$/.test(path) && method === 'GET') {
      await route.fulfill({
        status: 200,
        json: {
          items: employees.map((item) => ({
            id: item.id,
            name: item.name,
            roleTitle: item.roleTitle,
            model: item.model,
            enabled: item.enabled,
            tools: item.tools,
          })),
        },
      });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/desktop\/tokens$/.test(path)) {
      if (method === 'GET') {
        await route.fulfill({ status: 200, json: { items: desktopTokens } });
        return;
      }
      if (method === 'POST') {
        const body = request.postDataJSON() as {
          name?: string;
          scopes?: string[];
          expiresInDays?: number;
          dailyTaskLimit?: number;
        };
        const id = `pat-${nextDesktopTokenID++}`;
        const raw = `deos_pat_e2e_${id}_secret`;
        const created = {
          id,
          userId: user.id,
          name: body.name ?? '桌面客户端',
          tokenPrefix: raw.slice(0, 15),
          scopes: body.scopes ?? ['desktop:task:read'],
          dailyTaskLimit: body.dailyTaskLimit ?? 0,
          expiresAt: new Date(
            Date.now() + (body.expiresInDays ?? 90) * 24 * 60 * 60 * 1000,
          ).toISOString(),
          createdAt: new Date().toISOString(),
          token: raw,
        };
        desktopTokens.unshift(created);
        await route.fulfill({ status: 201, json: created });
        return;
      }
    }

    const desktopTokenItem = path.match(/^\/v1\/orgs\/[^/]+\/desktop\/tokens\/([^/]+)$/);
    if (desktopTokenItem && method === 'DELETE') {
      const tokenID = decodeURIComponent(desktopTokenItem[1] ?? '');
      const target = desktopTokens.find((item) => item.id === tokenID);
      if (!target) {
        await route.fulfill({
          status: 404,
          json: { code: 'TOKEN_NOT_FOUND', message: 'not found', traceId: 'e2e-desktop' },
        });
        return;
      }
      Object.assign(target, { revokedAt: new Date().toISOString() });
      await route.fulfill({ status: 204, body: '' });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/desktop\/tasks$/.test(path)) {
      if (method === 'GET') {
        await route.fulfill({ status: 200, json: { items: desktopTasks } });
        return;
      }
      if (method === 'POST') {
        const body = request.postDataJSON() as {
          employeeId?: string;
          title?: string;
          input?: string;
        };
        const input = (body.input ?? '').trim();
        if (!input) {
          await route.fulfill({
            status: 400,
            json: { code: 'VALIDATION_ERROR', message: 'input 不能为空', traceId: 'e2e-desktop' },
          });
          return;
        }
        const selected = employees.find((item) => item.id === body.employeeId);
        const now = nowIso();
        const task = {
          id: `desktop-task-${nextDesktopTaskID++}`,
          userId: user.id,
          employeeId: selected?.id,
          employeeName: selected?.name ?? '内置桌面助手',
          title: body.title ?? input.slice(0, 24),
          input,
          model: selected?.model ?? 'deos-fast',
          status: 'succeeded',
          output: `已处理：${input.slice(0, 40)}。这是桌面任务的模拟输出。`,
          promptTokens: 180,
          completionTokens: 90,
          costMicros: 720,
          steps: [],
          traceId: 'e2e-desktop-task-run',
          source: 'desktop-api',
          startedAt: now,
          finishedAt: now,
          createdAt: now,
          updatedAt: now,
        };
        desktopTasks.unshift(task);
        await route.fulfill({ status: 202, json: task });
        return;
      }
    }

    const desktopTaskCancel = path.match(/^\/v1\/orgs\/[^/]+\/desktop\/tasks\/([^/]+)\/cancel$/);
    if (desktopTaskCancel && method === 'POST') {
      const taskID = decodeURIComponent(desktopTaskCancel[1] ?? '');
      const task = desktopTasks.find((item) => item.id === taskID);
      if (!task) {
        await route.fulfill({
          status: 404,
          json: { code: 'DESKTOP_TASK_NOT_FOUND', message: 'not found', traceId: 'e2e-desktop' },
        });
        return;
      }
      Object.assign(task, {
        status: 'cancelled',
        errorMessage: '任务已取消',
        finishedAt: nowIso(),
        updatedAt: nowIso(),
      });
      await route.fulfill({ status: 200, json: task });
      return;
    }

    const desktopTaskItem = path.match(/^\/v1\/orgs\/[^/]+\/desktop\/tasks\/([^/]+)$/);
    if (desktopTaskItem && method === 'GET') {
      const task = desktopTasks.find(
        (item) => item.id === decodeURIComponent(desktopTaskItem[1] ?? ''),
      );
      if (!task) {
        await route.fulfill({
          status: 404,
          json: { code: 'DESKTOP_TASK_NOT_FOUND', message: 'not found', traceId: 'e2e-desktop' },
        });
        return;
      }
      await route.fulfill({ status: 200, json: task });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/desktop\/webhooks$/.test(path)) {
      if (method === 'GET') {
        await route.fulfill({ status: 200, json: { items: desktopWebhooks } });
        return;
      }
      if (method === 'POST') {
        const body = request.postDataJSON() as { url?: string; events?: string[] };
        const id = `webhook-${nextDesktopWebhookID++}`;
        const created = {
          id,
          userId: user.id,
          url: body.url ?? '',
          secret: `whsec_e2e_${id}`,
          events: body.events ?? ['task.finished'],
          enabled: true,
          createdAt: new Date().toISOString(),
        };
        desktopWebhooks.unshift(created);
        await route.fulfill({ status: 201, json: created });
        return;
      }
    }

    const desktopWebhookItem = path.match(/^\/v1\/orgs\/[^/]+\/desktop\/webhooks\/([^/]+)$/);
    if (desktopWebhookItem && method === 'DELETE') {
      const webhookID = decodeURIComponent(desktopWebhookItem[1] ?? '');
      const index = desktopWebhooks.findIndex((item) => item.id === webhookID);
      if (index < 0) {
        await route.fulfill({
          status: 404,
          json: { code: 'WEBHOOK_NOT_FOUND', message: 'not found', traceId: 'e2e-desktop' },
        });
        return;
      }
      desktopWebhooks.splice(index, 1);
      await route.fulfill({ status: 204, body: '' });
      return;
    }

    // WorkBuddy 设备接入：配对码、设备列表与撤销。
    if (/^\/v1\/orgs\/[^/]+\/workbuddy\/pairing-codes$/.test(path) && method === 'POST') {
      const code = `WB-E2E-${String(nextPairingSeq++).padStart(4, '0')}`;
      await route.fulfill({
        status: 201,
        json: { code, expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString() },
      });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/workbuddy\/devices$/.test(path) && method === 'GET') {
      await route.fulfill({ status: 200, json: { items: workBuddyDevices } });
      return;
    }

    const workBuddyDeviceRevoke = path.match(
      /^\/v1\/orgs\/[^/]+\/workbuddy\/devices\/([^/]+)\/revoke$/,
    );
    if (workBuddyDeviceRevoke && method === 'POST') {
      const deviceID = decodeURIComponent(workBuddyDeviceRevoke[1] ?? '');
      const device = workBuddyDevices.find((item) => item.id === deviceID);
      if (!device) {
        await route.fulfill({
          status: 404,
          json: { code: 'DEVICE_NOT_FOUND', message: 'not found', traceId: 'e2e-device' },
        });
        return;
      }
      device.status = 'revoked';
      device.revokedAt = nowIso();
      recordAudit('device.revoke', 'workbuddy_device', deviceID);
      await route.fulfill({ status: 204, body: '' });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/workbuddy\/tasks$/.test(path)) {
      if (method === 'GET') {
        await route.fulfill({ status: 200, json: { items: workBuddyTasks } });
        return;
      }
      if (method === 'POST') {
        const body = request.postDataJSON() as {
          deviceId?: string;
          kind?: string;
          input?: Record<string, unknown>;
        };
        const now = nowIso();
        const task = {
          id: `workbuddy-task-${nextWorkBuddyTaskID++}`,
          deviceId: body.deviceId ?? '',
          createdBy: user.id,
          kind: body.kind ?? 'device.task',
          status: 'queued',
          input: body.input ?? {},
          result: {},
          attempts: 0,
          createdAt: now,
          updatedAt: now,
        };
        workBuddyTasks.unshift(task);
        await route.fulfill({ status: 201, json: task });
        return;
      }
    }

    // 浏览器共享会话：列表与创建。
    if (/^\/v1\/orgs\/[^/]+\/browser\/sessions$/.test(path)) {
      if (method === 'GET') {
        const url = new URL(request.url());
        const deviceID = url.searchParams.get('deviceId') ?? '';
        const items = deviceID
          ? browserSessions.filter((item) => item.deviceId === deviceID)
          : browserSessions;
        await route.fulfill({ status: 200, json: { items } });
        return;
      }
      if (method === 'POST') {
        const body = request.postDataJSON() as {
          deviceId?: string;
          url?: string;
          viewport?: { width?: number; height?: number };
          openTask?: boolean;
        };
        const deviceID = (body.deviceId ?? '').trim();
        if (!deviceID) {
          await route.fulfill({
            status: 400,
            json: {
              code: 'VALIDATION_ERROR',
              message: 'deviceId is required',
              traceId: 'e2e-browser',
            },
          });
          return;
        }
        const device = workBuddyDevices.find((item) => item.id === deviceID);
        if (!device) {
          await route.fulfill({
            status: 404,
            json: { code: 'DEVICE_NOT_FOUND', message: 'not found', traceId: 'e2e-browser' },
          });
          return;
        }
        const now = nowIso();
        const targetURL = (body.url ?? '').trim();
        // 与后端一致：指定 url 或 openTask 时先下发 browser.session.open 任务。
        if (body.openTask || targetURL) {
          workBuddyTasks.unshift({
            id: `workbuddy-task-${nextWorkBuddyTaskID++}`,
            deviceId: deviceID,
            createdBy: user.id,
            kind: 'browser.session.open',
            status: 'queued',
            input: { url: targetURL },
            result: {},
            attempts: 0,
            createdAt: now,
            updatedAt: now,
          });
        }
        const session: MockBrowserSession = {
          id: `browser-session-${nextBrowserSessionID++}`,
          deviceId: deviceID,
          createdBy: user.id,
          status: 'creating',
          currentUrl: targetURL,
          title: '',
          viewport: {},
          createdAt: now,
          updatedAt: now,
        };
        browserSessions.unshift(session);
        recordAudit('browser.session.create', 'browser_session', session.id);
        await route.fulfill({ status: 201, json: session });
        return;
      }
    }

    const browserSessionItem = path.match(/^\/v1\/orgs\/[^/]+\/browser\/sessions\/([^/]+)$/);
    if (browserSessionItem && method === 'GET') {
      const sessionID = decodeURIComponent(browserSessionItem[1] ?? '');
      const session = browserSessions.find((item) => item.id === sessionID);
      if (!session) {
        await route.fulfill({
          status: 404,
          json: { code: 'SESSION_NOT_FOUND', message: 'not found', traceId: 'e2e-browser' },
        });
        return;
      }
      await route.fulfill({ status: 200, json: session });
      return;
    }

    const browserSessionTakeover = path.match(
      /^\/v1\/orgs\/[^/]+\/browser\/sessions\/([^/]+)\/takeover$/,
    );
    if (browserSessionTakeover && method === 'POST') {
      const sessionID = decodeURIComponent(browserSessionTakeover[1] ?? '');
      const session = browserSessions.find((item) => item.id === sessionID);
      if (!session) {
        await route.fulfill({
          status: 404,
          json: { code: 'SESSION_NOT_FOUND', message: 'not found', traceId: 'e2e-browser' },
        });
        return;
      }
      const body = request.postDataJSON() as { takeover?: boolean };
      const takeover = body.takeover ?? true;
      if (session.status === 'closed') {
        await route.fulfill({
          status: 409,
          json: { code: 'SESSION_CLOSED', message: 'session is closed', traceId: 'e2e-browser' },
        });
        return;
      }
      const now = nowIso();
      if (takeover) {
        session.status = 'taken_over';
        session.takeoverBy = user.displayName;
        session.takeoverAt = now;
      } else {
        session.status = 'active';
        delete session.takeoverBy;
        delete session.takeoverAt;
      }
      session.updatedAt = now;
      recordAudit(
        takeover ? 'browser.session.takeover' : 'browser.session.release',
        'browser_session',
        sessionID,
      );
      await route.fulfill({ status: 200, json: session });
      return;
    }

    const browserSessionClose = path.match(
      /^\/v1\/orgs\/[^/]+\/browser\/sessions\/([^/]+)\/close$/,
    );
    if (browserSessionClose && method === 'POST') {
      const sessionID = decodeURIComponent(browserSessionClose[1] ?? '');
      const session = browserSessions.find((item) => item.id === sessionID);
      if (!session) {
        await route.fulfill({
          status: 404,
          json: { code: 'SESSION_NOT_FOUND', message: 'not found', traceId: 'e2e-browser' },
        });
        return;
      }
      // 关闭幂等：已关闭时直接返回当前状态，不再重复下发任务与写审计。
      if (session.status !== 'closed') {
        const now = nowIso();
        session.status = 'closed';
        session.closedAt = now;
        session.updatedAt = now;
        recordAudit('browser.session.close', 'browser_session', sessionID);
        workBuddyTasks.unshift({
          id: `workbuddy-task-${nextWorkBuddyTaskID++}`,
          deviceId: session.deviceId,
          createdBy: user.id,
          kind: 'browser.session.close',
          status: 'queued',
          input: { sessionId: sessionID },
          result: {},
          attempts: 0,
          createdAt: now,
          updatedAt: now,
        });
      }
      await route.fulfill({ status: 200, json: session });
      return;
    }

    const browserSessionAction = path.match(
      /^\/v1\/orgs\/[^/]+\/browser\/sessions\/([^/]+)\/actions$/,
    );
    if (browserSessionAction && method === 'POST') {
      const sessionID = decodeURIComponent(browserSessionAction[1] ?? '');
      const session = browserSessions.find((item) => item.id === sessionID);
      if (!session) {
        await route.fulfill({
          status: 404,
          json: { code: 'SESSION_NOT_FOUND', message: 'not found', traceId: 'e2e-browser' },
        });
        return;
      }
      if (session.status === 'closed') {
        await route.fulfill({
          status: 409,
          json: { code: 'SESSION_CLOSED', message: 'session is closed', traceId: 'e2e-browser' },
        });
        return;
      }
      if (session.status === 'taken_over') {
        await route.fulfill({
          status: 409,
          json: {
            code: 'SESSION_TAKEN_OVER',
            message: 'session is under human takeover, retry after release',
            traceId: 'e2e-browser',
          },
        });
        return;
      }
      const body = request.postDataJSON() as {
        action?: string;
        params?: Record<string, unknown>;
        approvalId?: string;
      };
      const action = body.action ?? '';
      if (!/^[a-zA-Z0-9._-]+$/.test(action)) {
        await route.fulfill({
          status: 400,
          json: { code: 'VALIDATION_ERROR', message: 'invalid action', traceId: 'e2e-browser' },
        });
        return;
      }
      // 敏感动作必须引用已通过的审批，与后端 ensureSensitiveApproval 行为一致。
      if (sensitiveBrowserActions.has(action)) {
        const approvalID = (body.approvalId ?? '').trim();
        if (!approvalID) {
          await route.fulfill({
            status: 428,
            json: {
              code: 'APPROVAL_REQUIRED',
              message: 'sensitive browser action requires an approved approvalId',
              traceId: 'e2e-browser',
            },
          });
          return;
        }
        const approval = approvals.find((item) => item.id === approvalID);
        if (!approval) {
          await route.fulfill({
            status: 404,
            json: { code: 'APPROVAL_NOT_FOUND', message: 'not found', traceId: 'e2e-browser' },
          });
          return;
        }
        if (approval.status !== 'approved') {
          await route.fulfill({
            status: 428,
            json: {
              code: 'APPROVAL_REQUIRED',
              message: 'approval is not approved yet',
              traceId: 'e2e-browser',
            },
          });
          return;
        }
      }
      const now = nowIso();
      const task = {
        id: `workbuddy-task-${nextWorkBuddyTaskID++}`,
        deviceId: session.deviceId,
        createdBy: user.id,
        kind: 'browser.action',
        status: 'queued',
        input: { sessionId: sessionID, action, params: body.params ?? {} },
        result: {},
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      };
      workBuddyTasks.unshift(task);
      recordAudit('browser.action', 'browser_session', sessionID);
      await route.fulfill({ status: 201, json: task });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/opportunities\/summary$/.test(path) && method === 'GET') {
      await route.fulfill({ status: 200, json: opportunitySummaryPayload() });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/opportunities$/.test(path) && method === 'GET') {
      await route.fulfill({
        status: 200,
        json: { items: opportunities, total: opportunities.length },
      });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/opportunities$/.test(path) && method === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>;
      const sourceId = String(body.sourceId ?? '');
      const sourceType = String(body.sourceType ?? 'manual');
      if (
        sourceId &&
        opportunities.some((item) => item.sourceType === sourceType && item.sourceId === sourceId)
      ) {
        await route.fulfill({
          status: 409,
          json: { code: 'CONFLICT', message: 'resource already exists', traceId: 'e2e-opp' },
        });
        return;
      }
      const bid = mockBids.find((item) => item.id === sourceId);
      const now = new Date().toISOString();
      const stage = String(body.stage ?? 'lead');
      const created: MockOpportunity = {
        id: `opportunity-${nextOpportunityID++}`,
        title: String(body.title ?? bid?.title ?? '未命名商机'),
        customer: String(body.customer ?? bid?.buyer ?? ''),
        region: String(body.region ?? bid?.region ?? ''),
        stage,
        amountYuan: Number(body.amountYuan ?? bid?.budgetYuan ?? 0),
        probability: Number(body.probability ?? stageProbability[stage] ?? 10),
        ownerId: user.id,
        ownerName: user.displayName,
        sourceType,
        sourceId,
        expectedCloseAt: (body.expectedCloseAt as string | null) ?? bid?.deadlineAt ?? null,
        nextActionAt: (body.nextActionAt as string | null) ?? null,
        note: String(body.note ?? bid?.summary ?? ''),
        lostReason: '',
        createdBy: user.id,
        createdByName: user.displayName,
        createdAt: now,
        updatedAt: now,
        activityCount: 0,
        activities: [],
      };
      opportunities.unshift(created);
      await route.fulfill({ status: 201, json: created });
      return;
    }

    const opportunityStage = path.match(/^\/v1\/orgs\/[^/]+\/opportunities\/([^/]+)\/stage$/);
    if (opportunityStage && method === 'POST') {
      const opportunityId = decodeURIComponent(opportunityStage[1] ?? '');
      const opportunity = opportunities.find((item) => item.id === opportunityId);
      if (!opportunity) {
        await route.fulfill({
          status: 404,
          json: { code: 'OPPORTUNITY_NOT_FOUND', message: 'not found', traceId: 'e2e-opp' },
        });
        return;
      }
      const body = request.postDataJSON() as Record<string, unknown>;
      const nextStage = String(body.stage ?? opportunity.stage);
      const now = new Date().toISOString();
      const fromStage = opportunity.stage;
      opportunity.stage = nextStage;
      opportunity.probability = stageProbability[nextStage] ?? opportunity.probability;
      opportunity.updatedAt = now;
      opportunity.closedAt = ['won', 'lost'].includes(nextStage) ? now : null;
      opportunity.lostReason = nextStage === 'lost' ? String(body.lostReason ?? '') : '';
      opportunity.activities.unshift({
        id: `opportunity-activity-${Date.now()}`,
        opportunityId: opportunity.id,
        kind: 'stage',
        content: String(body.note ?? '') || '阶段推进',
        fromStage,
        toStage: nextStage,
        actorId: user.id,
        actorName: user.displayName,
        occurredAt: now,
        createdAt: now,
      });
      opportunity.activityCount = opportunity.activities.length;
      await route.fulfill({ status: 200, json: opportunity });
      return;
    }

    const opportunityActivity = path.match(
      /^\/v1\/orgs\/[^/]+\/opportunities\/([^/]+)\/activities$/,
    );
    if (opportunityActivity && method === 'POST') {
      const opportunityId = decodeURIComponent(opportunityActivity[1] ?? '');
      const opportunity = opportunities.find((item) => item.id === opportunityId);
      if (!opportunity) {
        await route.fulfill({
          status: 404,
          json: { code: 'OPPORTUNITY_NOT_FOUND', message: 'not found', traceId: 'e2e-opp' },
        });
        return;
      }
      const body = request.postDataJSON() as Record<string, unknown>;
      const now = new Date().toISOString();
      opportunity.activities.unshift({
        id: `opportunity-activity-${Date.now()}`,
        opportunityId: opportunity.id,
        kind: String(body.kind ?? 'note'),
        content: String(body.content ?? ''),
        actorId: user.id,
        actorName: user.displayName,
        occurredAt: now,
        createdAt: now,
      });
      opportunity.activityCount = opportunity.activities.length;
      opportunity.updatedAt = now;
      await route.fulfill({ status: 201, json: opportunity });
      return;
    }

    const opportunityDetail = path.match(/^\/v1\/orgs\/[^/]+\/opportunities\/([^/]+)$/);
    if (opportunityDetail) {
      const opportunityId = decodeURIComponent(opportunityDetail[1] ?? '');
      const index = opportunities.findIndex((item) => item.id === opportunityId);
      const opportunity = opportunities[index];
      if (!opportunity) {
        await route.fulfill({
          status: 404,
          json: { code: 'OPPORTUNITY_NOT_FOUND', message: 'not found', traceId: 'e2e-opp' },
        });
        return;
      }
      if (method === 'GET') {
        await route.fulfill({ status: 200, json: opportunity });
        return;
      }
      if (method === 'PUT') {
        const body = request.postDataJSON() as Record<string, unknown>;
        opportunity.title = String(body.title ?? opportunity.title);
        opportunity.customer = String(body.customer ?? opportunity.customer);
        opportunity.region = String(body.region ?? opportunity.region);
        opportunity.amountYuan = Number(body.amountYuan ?? opportunity.amountYuan);
        if (body.probability !== undefined) {
          opportunity.probability = Number(body.probability);
        }
        opportunity.note = String(body.note ?? opportunity.note);
        opportunity.updatedAt = new Date().toISOString();
        await route.fulfill({ status: 200, json: opportunity });
        return;
      }
      if (method === 'DELETE') {
        opportunities.splice(index, 1);
        await route.fulfill({ status: 204, body: '' });
        return;
      }
    }

    if (/^\/v1\/orgs\/[^/]+\/bids$/.test(path) && method === 'GET') {
      await route.fulfill({
        status: 200,
        json: {
          items: mockBids.map((bid) => ({
            ...bid,
            match: { ...bid.match, level: bid.match.level as '高匹配' | '可跟进' | '观察' },
            followed: followed.has(bid.id),
            followStatus: followed.has(bid.id) ? 'following' : undefined,
          })),
          total: mockBids.length,
          limit: 100,
          offset: 0,
          profile: { keywords: ['AI', '政务', '数据'], regions: ['浙江', '江苏'] },
        },
      });
      return;
    }

    const bidFollow = path.match(/^\/v1\/orgs\/[^/]+\/bids\/([^/]+)\/follow$/);
    if (bidFollow && method === 'POST') {
      const bidId = decodeURIComponent(bidFollow[1] ?? '');
      followed.add(bidId);
      await route.fulfill({
        status: 200,
        json: {
          noticeId: bidId,
          status: 'following',
          note: '',
          updatedAt: new Date().toISOString(),
        },
      });
      return;
    }
    if (bidFollow && method === 'DELETE') {
      const bidId = decodeURIComponent(bidFollow[1] ?? '');
      followed.delete(bidId);
      await route.fulfill({ status: 204, body: '' });
      return;
    }

    const bidDetail = path.match(/^\/v1\/orgs\/[^/]+\/bids\/([^/]+)$/);
    if (bidDetail && method === 'GET') {
      const bidId = decodeURIComponent(bidDetail[1] ?? '');
      const bid = mockBids.find((item) => item.id === bidId);
      if (!bid) {
        await route.fulfill({
          status: 404,
          json: { code: 'BID_NOT_FOUND', message: 'not found', traceId: 'e2e' },
        });
        return;
      }
      await route.fulfill({
        status: 200,
        json: {
          ...bid,
          followed: followed.has(bid.id),
          followStatus: followed.has(bid.id) ? 'following' : undefined,
        },
      });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/billing\/summary$/.test(path) && method === 'GET') {
      const totals = { spendMicros: 0, promptTokens: 0, completionTokens: 0, requests: 0 };
      await route.fulfill({
        status: 200,
        json: {
          currency: 'CNY',
          wallet: {
            orgId: user.orgId,
            currency: 'CNY',
            balanceMicros: 0,
            reservedMicros: 0,
            availableMicros: 0,
            updatedAt: new Date().toISOString(),
          },
          budgets: [],
          today: totals,
          month: totals,
          costedSpendMicros: 0,
          upstreamCostMicros: 0,
          marginMicros: 0,
          marginPercent: 0,
          byModel: [],
          byApp: [],
          byAgent: [],
          byRun: [],
          daily: [],
          alerts: [],
        },
      });
      return;
    }

    if (/^\/v1\/orgs\/[^/]+\/audit$/.test(path) && method === 'GET') {
      const url = new URL(request.url());
      const action = url.searchParams.get('action') ?? '';
      const resourceType = url.searchParams.get('resourceType') ?? '';
      const limit = Number(url.searchParams.get('limit') ?? 20);
      const offset = Number(url.searchParams.get('offset') ?? 0);
      // 与后端一致：action / resourceType 精确匹配，响应回带生效条件。
      const filtered = auditEntries.filter((entry) => {
        if (action && entry.action !== action) return false;
        if (resourceType && entry.resourceType !== resourceType) return false;
        return true;
      });
      await route.fulfill({
        status: 200,
        json: {
          items: filtered.slice(offset, offset + limit),
          limit,
          offset,
          action: action || undefined,
          resourceType: resourceType || undefined,
        },
      });
      return;
    }

    await route.fulfill({
      status: 404,
      json: {
        code: 'NOT_FOUND',
        message: `unmocked ${method} ${path}`,
        traceId: 'e2e',
      },
    });
  });
}

export async function seedSession(page: Page, user: MockUser = demoUser): Promise<void> {
  const session = {
    token: 'e2e-token',
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    user,
  };
  await page.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, value);
    },
    { key: SESSION_KEY, value: JSON.stringify(session) },
  );
}
