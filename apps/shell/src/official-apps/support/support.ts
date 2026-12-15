import { evidenceText, isoDate, record, sourceLines } from '../text-evidence/source';

export const SUPPORT_VERSION = 1;
export const MAX_KNOWLEDGE = 12;
export const MAX_ORDERS = 60;
export const MAX_TICKETS = 30;
export const MAX_THREAD = 20;
export const MAX_TITLE = 80;
export const MAX_KNOWLEDGE_BODY = 4000;
export const MAX_POLICY_LINE = 600;
export const MAX_CUSTOMER = 40;
export const MAX_ORDER_ID = 40;
export const MAX_ORDER_ITEMS = 200;
export const MAX_TRACKING = 100;
export const MAX_SUBJECT = 80;
export const MAX_DETAIL = 800;
export const MAX_ENTRY = 1200;
export const MAX_REPLY = 1200;
export const MAX_NOTE = 1000;
export const MAX_DESTINATION = 60;
export const MAX_REASON = 300;
export const MAX_ACTOR = 40;
export const MAX_AMOUNT_CENTS = 999_999_999;
export const SUPPORT_PAYLOAD_LIMIT = 250 * 1024;

export const orderStatusOptions = [
  { value: 'pending', label: '待发货' },
  { value: 'shipped', label: '已发货' },
  { value: 'delivered', label: '已签收' },
  { value: 'refunding', label: '退款中' },
  { value: 'completed', label: '已完成' },
  { value: 'cancelled', label: '已取消' },
] as const;

export type OrderStatus = (typeof orderStatusOptions)[number]['value'];
export const orderStatusLabels = orderStatusOptions.reduce(
  (labels, { value, label }) => {
    labels[value] = label;
    return labels;
  },
  {} as Record<OrderStatus, string>,
);

export const channelOptions = [
  { value: 'chat', label: '在线咨询' },
  { value: 'phone', label: '电话' },
  { value: 'email', label: '邮件' },
  { value: 'web', label: '网页表单' },
] as const;

export type Channel = (typeof channelOptions)[number]['value'];
export const channelLabels = channelOptions.reduce(
  (labels, { value, label }) => {
    labels[value] = label;
    return labels;
  },
  {} as Record<Channel, string>,
);

export type TicketStatus = 'pending' | 'resolved' | 'escalated';
export const ticketStatusLabels: Record<TicketStatus, string> = {
  pending: '待处理',
  resolved: '已答复',
  escalated: '已转人工',
};

export type PolicyKind = 'rule' | 'condition' | 'exception' | 'contact';
export const policyKindLabels: Record<PolicyKind, string> = {
  rule: '政策条款',
  condition: '适用条件',
  exception: '例外',
  contact: '转接路径',
};

export type KnowledgeRecord = { id: string; title: string; body: string };

export type Order = {
  id: string;
  customer: string;
  status: OrderStatus;
  amountCents: number;
  items: string;
  tracking: string;
  updated: string;
};

export type PolicyCitation = {
  recordId: string;
  title: string;
  line: number;
  text: string;
  kind: PolicyKind;
};

export type PolicyClause = PolicyCitation & {
  anchor: string;
  topic: string;
  fullText: string;
};

export type ThreadKind = 'customer' | 'reply' | 'transfer';
export const threadKindLabels: Record<ThreadKind, string> = {
  customer: '客户留言',
  reply: '客服答复',
  transfer: '转办记录',
};

export type ThreadEntry = {
  id: string;
  kind: ThreadKind;
  actor: string;
  at: string;
  text: string;
  citation?: PolicyCitation;
};

export type EscalationMode = 'route' | 'transfer';
export const escalationModeLabels: Record<EscalationMode, string> = {
  route: '转交团队',
  transfer: '转接人工坐席',
};

export type Escalation = {
  mode: EscalationMode;
  destination: string;
  reason: string;
  actor: string;
  at: string;
};

export type Ticket = {
  id: string;
  customer: string;
  orderId: string;
  subject: string;
  channel: Channel;
  disputed: boolean;
  status: TicketStatus;
  createdAt: string;
  thread: ThreadEntry[];
  workNote: string;
  replyDraft?: string;
  policyTopic?: string;
  escalation?: Escalation;
};

export type Support = {
  version: 1;
  knowledge: KnowledgeRecord[];
  orders: Order[];
  tickets: Ticket[];
};

export type PolicyQuery = { subject: string; detail: string; policyTopic?: string };

export type PolicyMatch =
  | { status: 'matched'; topic: string; citations: PolicyCitation[] }
  | { status: 'ambiguous'; topics: string[] }
  | { status: 'none' };

const clauseTag = /^(?:[-*]\s*)?(政策|规定|流程|适用|条件|例外|转接)\s*[:：]\s*(.+)$/;
const clauseKinds: Record<string, PolicyKind> = {
  政策: 'rule',
  规定: 'rule',
  流程: 'rule',
  适用: 'condition',
  条件: 'condition',
  例外: 'exception',
  转接: 'contact',
};
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const noise = new Set([
  '一下',
  '已经',
  '怎么',
  '如何',
  '什么',
  '这个',
  '那个',
  '可以',
  '需要',
  '麻烦',
  '我们',
  '你们',
  '请问',
  '帮我',
  '查询',
  '处理',
  '问题',
  '情况',
  '目前',
  '现在',
  '要求',
  '希望',
  '客服',
]);

const contextOrder: Record<PolicyKind, number> = {
  rule: 0,
  condition: 1,
  exception: 2,
  contact: 3,
};

function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

function textField(value: unknown, max: number, optional = false): value is string {
  return (
    typeof value === 'string' &&
    value.length <= max &&
    (optional || value.trim().length > 0) &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)
  );
}

function isInstant(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function isKnowledgeRecord(value: unknown): value is KnowledgeRecord {
  if (!record(value)) return false;
  const { id, title, body } = value;
  return (
    isSafeId(id) &&
    textField(title, MAX_TITLE) &&
    textField(body, MAX_KNOWLEDGE_BODY) &&
    body.split(/\r\n|\r|\n/).every((line) => line.length <= MAX_POLICY_LINE)
  );
}

function isOrder(value: unknown): value is Order {
  return (
    record(value) &&
    textField(value.id, MAX_ORDER_ID) &&
    textField(value.customer, MAX_CUSTOMER) &&
    orderStatusOptions.some(({ value: status }) => status === value.status) &&
    typeof value.amountCents === 'number' &&
    Number.isSafeInteger(value.amountCents) &&
    value.amountCents >= 0 &&
    value.amountCents <= MAX_AMOUNT_CENTS &&
    textField(value.items, MAX_ORDER_ITEMS) &&
    textField(value.tracking, MAX_TRACKING, true) &&
    isoDate(value.updated)
  );
}

function isCitation(value: unknown): value is PolicyCitation {
  return (
    record(value) &&
    isSafeId(value.recordId) &&
    textField(value.title, MAX_TITLE) &&
    typeof value.line === 'number' &&
    Number.isSafeInteger(value.line) &&
    value.line >= 1 &&
    value.line <= 100_000 &&
    textField(value.text, MAX_POLICY_LINE) &&
    (value.kind === 'rule' ||
      value.kind === 'condition' ||
      value.kind === 'exception' ||
      value.kind === 'contact')
  );
}

function isThreadEntry(value: unknown): value is ThreadEntry {
  return (
    record(value) &&
    isSafeId(value.id) &&
    (value.kind === 'customer' || value.kind === 'reply' || value.kind === 'transfer') &&
    textField(value.actor, MAX_ACTOR) &&
    isInstant(value.at) &&
    textField(value.text, MAX_ENTRY) &&
    (value.citation === undefined || isCitation(value.citation))
  );
}

function isEscalation(value: unknown): value is Escalation {
  return (
    record(value) &&
    (value.mode === 'route' || value.mode === 'transfer') &&
    textField(value.destination, MAX_DESTINATION) &&
    textField(value.reason, MAX_REASON) &&
    textField(value.actor, MAX_ACTOR) &&
    isInstant(value.at)
  );
}

function isTicket(value: unknown): value is Ticket {
  if (
    !record(value) ||
    !isSafeId(value.id) ||
    !textField(value.customer, MAX_CUSTOMER) ||
    !textField(value.orderId, MAX_ORDER_ID) ||
    !textField(value.subject, MAX_SUBJECT) ||
    !channelOptions.some(({ value: channel }) => channel === value.channel) ||
    typeof value.disputed !== 'boolean' ||
    (value.status !== 'pending' && value.status !== 'resolved' && value.status !== 'escalated') ||
    !isInstant(value.createdAt) ||
    !Array.isArray(value.thread) ||
    !value.thread.length ||
    value.thread.length > MAX_THREAD ||
    !value.thread.every(isThreadEntry) ||
    !textField(value.workNote, MAX_NOTE, true) ||
    (value.replyDraft !== undefined && !textField(value.replyDraft, MAX_REPLY, true)) ||
    (value.policyTopic !== undefined && !textField(value.policyTopic, 60)) ||
    (value.escalation !== undefined && !isEscalation(value.escalation))
  ) {
    return false;
  }
  if ((value.status === 'escalated') !== (value.escalation !== undefined)) return false;
  return new Set(value.thread.map((entry) => entry.id)).size === value.thread.length;
}

export function emptySupport(): Support {
  return { version: 1, knowledge: [], orders: [], tickets: [] };
}

export function decodeSupport(data: Record<string, unknown>): Support {
  if (!Object.keys(data).length) return emptySupport();
  const { knowledge, orders, tickets } = data;
  if (
    data.version !== SUPPORT_VERSION ||
    !Array.isArray(knowledge) ||
    knowledge.length > MAX_KNOWLEDGE ||
    !knowledge.every(isKnowledgeRecord) ||
    new Set(knowledge.map((item) => item.id)).size !== knowledge.length ||
    !Array.isArray(orders) ||
    orders.length > MAX_ORDERS ||
    !orders.every(isOrder) ||
    new Set(orders.map((item) => orderKey(item.id))).size !== orders.length ||
    !Array.isArray(tickets) ||
    tickets.length > MAX_TICKETS ||
    !tickets.every(isTicket) ||
    new Set(tickets.map((item) => item.id)).size !== tickets.length
  ) {
    throw new Error('无法读取已保存的客服工作区，请重新加载。');
  }
  return {
    version: 1,
    knowledge: knowledge.map(({ id, title, body }) => ({ id, title, body })),
    orders: orders.map(({ id, customer, status, amountCents, items, tracking, updated }) => ({
      id,
      customer,
      status,
      amountCents,
      items,
      tracking,
      updated,
    })),
    tickets: tickets.map((ticket) => {
      const normalizedTicket: Ticket = {
        id: ticket.id,
        customer: ticket.customer,
        orderId: ticket.orderId,
        subject: ticket.subject,
        channel: ticket.channel,
        disputed: ticket.disputed,
        status: ticket.status,
        createdAt: ticket.createdAt,
        thread: ticket.thread.map((entry) => ({
          id: entry.id,
          kind: entry.kind,
          actor: entry.actor,
          at: entry.at,
          text: entry.text,
          ...(entry.citation ? { citation: { ...entry.citation } } : {}),
        })),
        workNote: ticket.workNote,
        ...(ticket.replyDraft !== undefined ? { replyDraft: ticket.replyDraft } : {}),
        ...(ticket.policyTopic !== undefined ? { policyTopic: ticket.policyTopic } : {}),
        ...(ticket.escalation ? { escalation: { ...ticket.escalation } } : {}),
      };
      return normalizedTicket;
    }),
  };
}

export function validateSupportForSave(data: Support): Support {
  const normalized = decodeSupport(data as unknown as Record<string, unknown>);
  if (new Blob([JSON.stringify(normalized)]).size > SUPPORT_PAYLOAD_LIMIT) {
    throw new Error('本地工作区超过 250 KiB，请精简工单或知识记录后再保存。');
  }
  return normalized;
}

export function orderKey(value: string) {
  return value.trim().toLocaleUpperCase('en-US');
}

export function findOrder(orders: Order[], orderId: string) {
  const key = orderKey(orderId);
  return orders.find((order) => orderKey(order.id) === key);
}

export function formatAmount(cents: number) {
  return `¥${new Intl.NumberFormat('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100)}`;
}

export function parseYuan(input: string) {
  const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return cents <= MAX_AMOUNT_CENTS ? cents : null;
}

const instantFormat = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'short',
  timeStyle: 'short',
});

export function formatInstant(value: string) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? instantFormat.format(time) : value;
}

export function formatDate(value: string) {
  if (!isoDate(value)) return value;
  return `${value.slice(0, 4)}-${value.slice(5, 7)}-${value.slice(8, 10)}`;
}

export function todayIso() {
  const now = new Date();
  return new Date(now.valueOf() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export function nowInstant() {
  return new Date().toISOString();
}

export function policyClauses(record: KnowledgeRecord): PolicyClause[] {
  return sourceLines(record).map((line) => {
    const marker = clauseTag.exec(line.text);
    const kind = marker ? (clauseKinds[marker[1] ?? ''] ?? 'rule') : 'rule';
    const body = marker?.[2] ?? line.text;
    const pair = marker ? /^([^|｜]{1,60})[|｜](.+)$/.exec(body) : null;
    return {
      recordId: record.id,
      title: record.title,
      line: line.line,
      anchor: line.anchor,
      kind,
      topic: pair?.[1]?.trim() ?? '',
      text: pair?.[2]?.trim() ?? body,
      fullText: line.text,
    };
  });
}

export function policyTopics(knowledge: KnowledgeRecord[]) {
  const topics = new Set<string>();
  for (const record of knowledge) {
    for (const clause of policyClauses(record)) {
      if (clause.kind === 'rule' && clause.topic) topics.add(clause.topic);
    }
  }
  return [...topics];
}

function issueTerms(text: string) {
  return new Set(
    Array.from(segmenter.segment(text))
      .filter(({ isWordLike }) => isWordLike)
      .map(({ segment }) => evidenceText(segment))
      .filter((term) => term.length > 1 && !noise.has(term)),
  );
}

function scoreClause(clause: PolicyClause, issue: string, terms: Set<string>) {
  const topic = evidenceText(clause.topic);
  if (topic.length > 1 && issue.includes(topic)) return 100 + topic.length;
  const evidence = evidenceText(`${clause.topic} ${clause.text}`);
  let overlap = 0;
  for (const term of terms) {
    if (evidence.includes(term)) overlap += 1;
  }
  if (overlap >= 2) return overlap;
  if (terms.size === 1 && overlap === 1) return 1;
  return 0;
}

function citationOf(clause: PolicyClause): PolicyCitation {
  return {
    recordId: clause.recordId,
    title: clause.title,
    line: clause.line,
    text: clause.text,
    kind: clause.kind,
  };
}

function groupCitations(topic: string, clauses: PolicyClause[]) {
  const inTopic = clauses.filter((clause) => clause.topic === topic);
  return inTopic
    .sort((left, right) => contextOrder[left.kind] - contextOrder[right.kind])
    .slice(0, 8)
    .map(citationOf);
}

export function policyQuery(ticket: Ticket): PolicyQuery {
  return {
    subject: ticket.subject,
    detail: ticket.thread
      .filter(({ kind }) => kind === 'customer')
      .map(({ text }) => text)
      .join('\n'),
    ...(ticket.policyTopic ? { policyTopic: ticket.policyTopic } : {}),
  };
}

export function matchPolicy(ticket: PolicyQuery, knowledge: KnowledgeRecord[]): PolicyMatch {
  const clauses = knowledge.flatMap(policyClauses);
  const requested = ticket.policyTopic?.trim();
  if (requested) {
    const rules = clauses.filter((clause) => clause.kind === 'rule' && clause.topic === requested);
    if (!rules.length) return { status: 'none' };
    return { status: 'matched', topic: requested, citations: groupCitations(requested, clauses) };
  }

  const issue = evidenceText(`${ticket.subject}\n${ticket.detail}`);
  if (issue.length < 2) return { status: 'none' };
  const terms = issueTerms(`${ticket.subject}\n${ticket.detail}`);
  const ranked = clauses
    .filter((clause) => clause.kind === 'rule')
    .map((clause) => ({ clause, score: scoreClause(clause, issue, terms) }))
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score);
  const best = ranked[0];
  if (!best) return { status: 'none' };

  const topRules = ranked.filter(({ score }) => score === best.score).map(({ clause }) => clause);
  const topics = [...new Set(topRules.map(({ topic }) => topic).filter(Boolean))];
  if (topics.length > 1) return { status: 'ambiguous', topics };

  const firstRule = topRules[0];
  if (!firstRule) return { status: 'none' };
  const topic = firstRule.topic;
  if (topic) {
    return { status: 'matched', topic, citations: groupCitations(topic, clauses) };
  }
  return {
    status: 'matched',
    topic: '',
    citations: topRules.slice(0, 8).map(citationOf),
  };
}

export function suggestedReply(ticket: Pick<Ticket, 'subject'>, order: Order, match: PolicyMatch) {
  if (match.status !== 'matched') return '';
  const rule = match.citations.find(({ kind }) => kind === 'rule');
  if (!rule) return '';
  const condition = match.citations.find(({ kind }) => kind === 'condition');
  const lines = [
    `${order.customer}，您好：`,
    `已核实订单 ${order.id}，当前状态为「${orderStatusLabels[order.status]}」。关于您反馈的「${ticket.subject}」：`,
    rule.text,
    `依据：《${rule.title}》第 ${rule.line} 行。`,
    '如仍有疑问，请直接回复本消息。',
    '客服员工',
  ];
  if (condition) {
    const candidate = [...lines];
    candidate.splice(3, 0, `适用条件：${condition.text}`);
    if (candidate.join('\n').length <= MAX_REPLY) return candidate.join('\n');
  }
  return lines.join('\n');
}

export function escalationReport(support: Support, generatedAt = new Date()) {
  const escalated = support.tickets.filter(
    (ticket) => ticket.status === 'escalated' && ticket.escalation,
  );
  if (!escalated.length) return null;
  const lines = [
    '# 客服升级单',
    '',
    `生成时间：${formatInstant(generatedAt.toISOString())}`,
    `待人工处理：${escalated.length} 单`,
    '',
  ];
  for (const ticket of escalated) {
    const order = findOrder(support.orders, ticket.orderId);
    const escalation = ticket.escalation;
    if (!escalation) continue;
    const match = matchPolicy(policyQuery(ticket), support.knowledge);
    lines.push(
      `## ${ticket.subject}`,
      '',
      `- 工单：${ticket.id}`,
      `- 客户：${ticket.customer}`,
      `- 订单：${ticket.orderId}${order ? '' : '（本地未找到订单）'}`,
      `- 客户争议：${ticket.disputed ? '是' : '否'}`,
      `- 转办方式：${escalationModeLabels[escalation.mode]}`,
      `- 接手方：${escalation.destination}`,
      `- 转办理由：${escalation.reason}`,
      `- 处理人：${escalation.actor}`,
      `- 转办时间：${formatInstant(escalation.at)}`,
    );
    if (order) {
      lines.push(
        `- 订单状态：${orderStatusLabels[order.status]}`,
        `- 订单金额：${formatAmount(order.amountCents)}`,
        `- 商品摘要：${order.items}`,
      );
    }
    lines.push('', '### 对话与处理记录');
    for (const entry of ticket.thread) {
      const citation = entry.citation
        ? `（引用《${entry.citation.title}》第 ${entry.citation.line} 行）`
        : '';
      lines.push(
        `- [${threadKindLabels[entry.kind]}] ${entry.actor} · ${formatInstant(entry.at)}：${entry.text.replace(/\s*\n\s*/g, ' / ')}${citation}`,
      );
    }
    lines.push('', '### 工作备注', ticket.workNote.trim() || '（无）', '');
    if (match.status === 'matched') {
      lines.push('### 当前政策依据');
      for (const citation of match.citations) {
        lines.push(`- 《${citation.title}》第 ${citation.line} 行：${citation.text}`);
      }
      lines.push('');
    }
    lines.push('---', '');
  }
  return lines.join('\n');
}

export const escalationFileName = '客服升级单.md';

const sampleKnowledge: KnowledgeRecord[] = [
  {
    id: 'sample-returns',
    title: '示例 · 退换与售后',
    body: [
      '政策：退货时效｜签收后 7 天内可申请无理由退货。',
      '适用：退货时效｜商品未使用、包装和配件完整。',
      '政策：退款到账｜退款审核通过后 1–3 个工作日退回原支付方式。',
      '政策：破损补发｜签收后 48 小时内提交照片，可补发或退款。',
      '例外：破损补发｜定制商品需先由售后确认责任。',
    ].join('\n'),
  },
  {
    id: 'sample-delivery',
    title: '示例 · 配送与发票',
    body: [
      '政策：物流延迟｜超过承诺送达时间 48 小时可申请运费补偿。',
      '适用：物流延迟｜天气或交通管制等不可抗力除外。',
      '政策：发票开具｜订单完成后可在订单页申请电子发票。',
      '政策：订单查询｜凭订单号可在订单页查看物流；超过承诺时间未发货可联系客服核实。',
    ].join('\n'),
  },
];

const sampleOrders: Order[] = [
  {
    id: 'SO-2048',
    customer: '陈静',
    status: 'delivered',
    amountCents: 23_800,
    items: '桌面收纳套装 ×2',
    tracking: '顺丰 SF1042873651',
    updated: '2026-12-03',
  },
  {
    id: 'SO-2050',
    customer: '赵敏',
    status: 'shipped',
    amountCents: 39_900,
    items: '定制台灯 ×1',
    tracking: '京东 JDVA00821994',
    updated: '2026-12-02',
  },
  {
    id: 'SO-2051',
    customer: '林涛',
    status: 'pending',
    amountCents: 89_900,
    items: '办公椅 ×1',
    tracking: '',
    updated: '2026-12-04',
  },
];

const sampleTickets: Ticket[] = [
  {
    id: 'ticket-2048',
    customer: '陈静',
    orderId: 'SO-2048',
    subject: '退货时效怎么算，包装还没拆',
    channel: 'chat',
    disputed: false,
    status: 'pending',
    createdAt: '2026-12-04T02:15:00.000Z',
    thread: [
      {
        id: 'entry-2048-1',
        kind: 'customer',
        actor: '陈静',
        at: '2026-12-04T02:15:00.000Z',
        text: '昨天签收的收纳套装，不想要了，可以退吗？',
      },
    ],
    workNote: '',
  },
  {
    id: 'ticket-9999',
    customer: '王强',
    orderId: 'SO-9999',
    subject: '查不到我的订单',
    channel: 'web',
    disputed: false,
    status: 'pending',
    createdAt: '2026-12-04T03:10:00.000Z',
    thread: [
      {
        id: 'entry-9999-1',
        kind: 'customer',
        actor: '王强',
        at: '2026-12-04T03:10:00.000Z',
        text: '我在小程序下的单，订单号 SO-9999，麻烦查一下发货没有。',
      },
    ],
    workNote: '',
    policyTopic: '订单查询',
  },
  {
    id: 'ticket-2050',
    customer: '赵敏',
    orderId: 'SO-2050',
    subject: '台灯到货时灯罩破损',
    channel: 'chat',
    disputed: true,
    status: 'pending',
    createdAt: '2026-12-04T04:05:00.000Z',
    thread: [
      {
        id: 'entry-2050-1',
        kind: 'customer',
        actor: '赵敏',
        at: '2026-12-04T04:05:00.000Z',
        text: '外箱破了，灯罩有裂纹，已经拍照。这是定制款，要求退款。',
      },
    ],
    workNote: '',
  },
];

export function createSampleSupport(): Support {
  return {
    version: 1,
    knowledge: sampleKnowledge.map((record) => ({ ...record })),
    orders: sampleOrders.map((order) => ({ ...order })),
    tickets: sampleTickets.map((ticket) => ({
      ...ticket,
      thread: ticket.thread.map((entry) => ({ ...entry })),
    })),
  };
}
