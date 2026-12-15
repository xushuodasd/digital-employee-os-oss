import {
  BookOpen,
  CircleAlert,
  Download,
  Headset,
  Inbox,
  Package,
  Plus,
  RotateCcw,
  Save,
  Send,
  Trash2,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import { newId } from '../../shell/id';
import { isoDate } from '../text-evidence/source';
import { useOfficialAppState } from '../useOfficialAppState';
import {
  channelLabels,
  channelOptions,
  createSampleSupport,
  decodeSupport,
  escalationFileName,
  escalationModeLabels,
  escalationReport,
  findOrder,
  formatAmount,
  formatDate,
  formatInstant,
  MAX_ACTOR,
  MAX_CUSTOMER,
  MAX_DETAIL,
  MAX_DESTINATION,
  MAX_KNOWLEDGE,
  MAX_KNOWLEDGE_BODY,
  MAX_NOTE,
  MAX_ORDER_ID,
  MAX_ORDER_ITEMS,
  MAX_ORDERS,
  MAX_POLICY_LINE,
  MAX_REASON,
  MAX_REPLY,
  MAX_SUBJECT,
  MAX_THREAD,
  MAX_TICKETS,
  MAX_TITLE,
  MAX_TRACKING,
  matchPolicy,
  nowInstant,
  orderKey,
  orderStatusLabels,
  orderStatusOptions,
  parseYuan,
  policyClauses,
  policyKindLabels,
  policyQuery,
  policyTopics,
  suggestedReply,
  threadKindLabels,
  ticketStatusLabels,
  todayIso,
  validateSupportForSave,
} from './support';
import type {
  Channel,
  EscalationMode,
  KnowledgeRecord,
  Order,
  OrderStatus,
  Support,
  Ticket,
  TicketStatus,
  ThreadEntry,
} from './support';
import { supportAppId } from './manifest';
import './support.css';

type SupportState = ReturnType<typeof useOfficialAppState<Support>>;
type Tab = 'queue' | 'data';
type QueueFilter = 'all' | TicketStatus;
type EscalationInput = {
  mode: EscalationMode;
  destination: string;
  reason: string;
  actor: string;
};

const emptyOrder = (
  orderId = '',
): {
  id: string;
  customer: string;
  status: OrderStatus;
  amount: string;
  items: string;
  tracking: string;
  updated: string;
} => ({
  id: orderId,
  customer: '',
  status: 'pending',
  amount: '',
  items: '',
  tracking: '',
  updated: todayIso(),
});

export default function App() {
  const state = useOfficialAppState(supportAppId, decodeSupport);
  return (
    <div className="support-app">
      {state.data && state.scopeKey !== null ? (
        <SupportWorkspace key={state.scopeKey} initial={state.data} state={state} />
      ) : (
        <SupportBoot state={state} />
      )}
    </div>
  );
}

function SupportBoot({ state }: { state: SupportState }) {
  return (
    <section className="support-boot">
      <Headset size={30} aria-hidden="true" />
      <h1>客服员工</h1>
      {state.error ? (
        <>
          <p role="alert">{state.error.message}</p>
          <button type="button" onClick={() => void state.reload()}>
            <RotateCcw size={15} aria-hidden="true" /> 重新加载
          </button>
        </>
      ) : (
        <p role="status">
          {state.status === 'unavailable' ? '当前账号无法访问客服工作区。' : '正在读取客服工作区…'}
        </p>
      )}
    </section>
  );
}

function SupportWorkspace({ initial, state }: { initial: Support; state: SupportState }) {
  const [draft, setDraft] = useState<Support>(initial);
  const [tab, setTab] = useState<Tab>('queue');
  const [filter, setFilter] = useState<QueueFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(initial.tickets[0]?.id ?? null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState('');
  const [saveIssue, setSaveIssue] = useState('');
  const [reloaded, setReloaded] = useState(false);
  const [orderSeed, setOrderSeed] = useState('');

  const saved = state.data ?? initial;
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const busy = state.status === 'loading' || state.status === 'saving';
  const needsReload =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';
  const selected = draft.tickets.find((ticket) => ticket.id === selectedId) ?? null;
  const escalatedCount = draft.tickets.filter(({ status }) => status === 'escalated').length;
  const hasAnyData = Boolean(draft.tickets.length || draft.orders.length || draft.knowledge.length);
  const visibleTickets = [...draft.tickets]
    .filter((ticket) => filter === 'all' || ticket.status === filter)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));

  const saveState =
    state.status === 'saving'
      ? '正在保存…'
      : state.status === 'loading'
        ? '正在加载…'
        : dirty
          ? '有未保存的修改'
          : state.revision
            ? '工作区已保存'
            : '尚未保存';

  function updateTicket(id: string, update: (ticket: Ticket) => Ticket) {
    setDraft((current) => ({
      ...current,
      tickets: current.tickets.map((ticket) => (ticket.id === id ? update(ticket) : ticket)),
    }));
  }

  function loadSamples() {
    const support = createSampleSupport();
    setDraft(support);
    setSelectedId(support.tickets[0]?.id ?? null);
    setCreating(false);
    setFilter('all');
    setTab('queue');
    setNotice('已载入示例数据；所有操作仅保存在本地工作区。');
  }

  function addTicket(ticket: Ticket) {
    setDraft((current) => ({ ...current, tickets: [ticket, ...current.tickets] }));
    setSelectedId(ticket.id);
    setCreating(false);
    setFilter('all');
    setNotice('工单已加入本地队列，保存工作区后持久化。');
  }

  function addOrder(order: Order) {
    setDraft((current) => ({ ...current, orders: [...current.orders, order] }));
    setOrderSeed('');
    setNotice('订单已加入本地草稿，保存工作区后持久化。');
  }

  function removeOrder(id: string) {
    setDraft((current) => ({
      ...current,
      orders: current.orders.filter((order) => order.id !== id),
    }));
    setNotice('已移除订单；引用它的工单会提示订单未找到。');
  }

  function addKnowledge(record: KnowledgeRecord) {
    setDraft((current) => ({ ...current, knowledge: [...current.knowledge, record] }));
    setNotice('知识记录已加入本地草稿，保存工作区后持久化。');
  }

  function removeKnowledge(id: string) {
    setDraft((current) => ({
      ...current,
      knowledge: current.knowledge.filter((record) => record.id !== id),
    }));
    setNotice('已移除知识记录；此前答复中保存的引用仍会保留。');
  }

  function openOrderForm(orderId: string) {
    setOrderSeed(orderId);
    setTab('data');
    setNotice('补充订单后，会按订单号自动关联当前工单。');
  }

  async function saveWorkspace() {
    setSaveIssue('');
    setNotice('');
    let normalized: Support;
    try {
      normalized = validateSupportForSave(draft);
    } catch (error) {
      setSaveIssue(error instanceof Error ? error.message : '请检查工作区内容后再保存。');
      return;
    }
    if (await state.save(normalized)) {
      setDraft((current) => (current === draft ? normalized : current));
      setReloaded(false);
      setNotice('工作区已保存。');
    }
  }

  async function reloadWorkspace() {
    setSaveIssue('');
    setNotice('');
    if (await state.reload()) setReloaded(true);
  }

  function adoptSaved() {
    if (state.data) setDraft(state.data);
    setReloaded(false);
    setSaveIssue('');
    setNotice('已采用服务器上保存的工作区内容。');
  }

  function exportEscalations() {
    const report = escalationReport(draft);
    if (!report) {
      setNotice('当前没有已转人工的工单可导出。');
      return;
    }
    saveBlobDownload(
      new Blob([report], { type: 'text/markdown;charset=utf-8' }),
      escalationFileName,
    );
    setNotice('已导出升级单。');
  }

  return (
    <>
      <header className="support-header">
        <div className="support-brand">
          <span className="support-brand-mark">
            <Headset size={24} aria-hidden="true" />
          </span>
          <div>
            <h1>客服员工</h1>
            <p>按本地知识库核对订单，答复或转人工。</p>
          </div>
        </div>
        <nav className="support-tabs" aria-label="工作区视图">
          <button type="button" aria-pressed={tab === 'queue'} onClick={() => setTab('queue')}>
            工单队列
          </button>
          <button type="button" aria-pressed={tab === 'data'} onClick={() => setTab('data')}>
            订单与知识
          </button>
        </nav>
        <div className="support-header-actions">
          <span role="status" className="support-save-state">
            {saveState}
          </span>
          <button
            type="button"
            disabled={busy || needsReload || !dirty}
            onClick={() => void saveWorkspace()}
          >
            <Save size={15} aria-hidden="true" /> 保存工作区
          </button>
          <button
            type="button"
            className="support-export"
            disabled={!escalatedCount}
            title={escalatedCount ? undefined : '当前没有已转人工的工单'}
            onClick={exportEscalations}
          >
            <Download size={15} aria-hidden="true" /> 导出升级单
          </button>
        </div>
      </header>

      <div className="support-banners">
        {state.error && (
          <div role="alert" className="support-alert">
            <p>{state.error.message}</p>
            {needsReload && (
              <button type="button" disabled={busy} onClick={() => void reloadWorkspace()}>
                <RotateCcw size={15} aria-hidden="true" /> 重新加载版本
              </button>
            )}
          </div>
        )}
        {saveIssue && (
          <p role="alert" className="support-alert">
            {saveIssue}
          </p>
        )}
        {reloaded && (
          <div className="support-reloaded">
            <p role="status">已加载最新版本，当前编辑已保留。</p>
            <button type="button" onClick={adoptSaved}>
              采用已保存内容
            </button>
          </div>
        )}
        {notice && (
          <p role="status" className="support-notice">
            {notice}
          </p>
        )}
      </div>

      {tab === 'queue' ? (
        <div className="support-queue-layout">
          <aside className="support-queue" aria-label="工单队列">
            <div className="support-queue-head">
              <div>
                <h2>工单队列</h2>
                <p>{draft.tickets.length} 张工单</p>
              </div>
              <button
                type="button"
                className="support-primary"
                onClick={() => {
                  setCreating(true);
                  setNotice('');
                }}
              >
                <Plus size={15} aria-hidden="true" /> 新建工单
              </button>
            </div>
            <div className="support-filters" role="group" aria-label="按状态筛选工单">
              {(
                [
                  ['all', '全部'],
                  ['pending', ticketStatusLabels.pending],
                  ['resolved', ticketStatusLabels.resolved],
                  ['escalated', ticketStatusLabels.escalated],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            {visibleTickets.length ? (
              <ul className="support-ticket-list">
                {visibleTickets.map((ticket) => {
                  const missing = !findOrder(draft.orders, ticket.orderId);
                  return (
                    <li key={ticket.id}>
                      <button
                        type="button"
                        aria-label={`打开工单 ${ticket.id}：${ticket.subject}`}
                        aria-current={ticket.id === selectedId ? 'true' : undefined}
                        onClick={() => {
                          setSelectedId(ticket.id);
                          setCreating(false);
                          setNotice('');
                        }}
                      >
                        <span className="support-ticket-row">
                          <strong>{ticket.subject}</strong>
                          <span className="support-status" data-status={ticket.status}>
                            {ticketStatusLabels[ticket.status]}
                          </span>
                        </span>
                        <span className="support-ticket-meta">
                          {ticket.customer} · {ticket.orderId} · {channelLabels[ticket.channel]}
                          {missing ? ' · 订单未找到' : ''}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="support-queue-empty">
                {draft.tickets.length ? '当前筛选下没有工单。' : '队列中还没有工单。'}
              </p>
            )}
          </aside>

          <section className="support-stage" aria-label="工单工作区">
            {creating ? (
              <TicketCreator
                support={draft}
                busy={busy}
                onAdd={addTicket}
                onCancel={() => setCreating(false)}
              />
            ) : selected ? (
              <TicketWorkspace
                ticket={selected}
                support={draft}
                busy={busy}
                updateTicket={updateTicket}
                onOpenOrderForm={openOrderForm}
                setNotice={setNotice}
              />
            ) : (
              <StageEmpty
                hasTickets={Boolean(draft.tickets.length)}
                hasAnyData={hasAnyData}
                onLoadSamples={loadSamples}
                onCreate={() => setCreating(true)}
              />
            )}
          </section>
        </div>
      ) : (
        <DataLibrary
          support={draft}
          orderSeed={orderSeed}
          onAddOrder={addOrder}
          onRemoveOrder={removeOrder}
          onAddKnowledge={addKnowledge}
          onRemoveKnowledge={removeKnowledge}
        />
      )}
    </>
  );
}

function StageEmpty({
  hasTickets,
  hasAnyData,
  onLoadSamples,
  onCreate,
}: {
  hasTickets: boolean;
  hasAnyData: boolean;
  onLoadSamples: () => void;
  onCreate: () => void;
}) {
  return (
    <div className="support-empty">
      <Inbox size={30} aria-hidden="true" />
      <h2>{hasTickets ? '选择一张工单' : '还没有工单'}</h2>
      <p>
        {hasTickets
          ? '从左侧队列选择工单，核对订单、引用政策并记录答复或转办。'
          : hasAnyData
            ? '订单和知识资料已就绪，可以新建一张工单开始处理。'
            : '载入示例订单与知识，或先补充自己的资料后新建工单。'}
      </p>
      <div className="support-empty-actions">
        {!hasAnyData && (
          <button type="button" className="support-primary" onClick={onLoadSamples}>
            载入示例数据
          </button>
        )}
        <button type="button" onClick={onCreate}>
          <Plus size={15} aria-hidden="true" /> 新建工单
        </button>
      </div>
    </div>
  );
}

function TicketCreator({
  support,
  busy,
  onAdd,
  onCancel,
}: {
  support: Support;
  busy: boolean;
  onAdd: (ticket: Ticket) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState({
    customer: '',
    orderId: '',
    subject: '',
    detail: '',
    channel: 'chat' as Channel,
    disputed: false,
  });
  const [errors, setErrors] = useState<string[]>([]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const issues: string[] = [];
    const customer = form.customer.trim();
    const orderId = form.orderId.trim();
    const subject = form.subject.trim();
    const detail = form.detail.trim();
    if (support.tickets.length >= MAX_TICKETS) issues.push(`最多保存 ${MAX_TICKETS} 张工单。`);
    if (!customer) issues.push('请填写客户称呼。');
    if (!orderId) issues.push('请填写订单号。');
    if (!subject) issues.push('请填写问题摘要。');
    if (!detail) issues.push('请填写问题描述。');
    if (customer.length > MAX_CUSTOMER) issues.push('客户称呼过长。');
    if (orderId.length > MAX_ORDER_ID) issues.push('订单号过长。');
    if (subject.length > MAX_SUBJECT) issues.push('问题摘要过长。');
    if (detail.length > MAX_DETAIL) issues.push('问题描述过长。');
    setErrors(issues);
    if (issues.length) return;

    const at = nowInstant();
    const entry: ThreadEntry = {
      id: newId(),
      kind: 'customer',
      actor: customer,
      at,
      text: detail,
    };
    onAdd({
      id: newId(),
      customer,
      orderId,
      subject,
      channel: form.channel,
      disputed: form.disputed,
      status: 'pending',
      createdAt: at,
      thread: [entry],
      workNote: '',
    });
  }

  function changeOrderId(value: string) {
    const order = findOrder(support.orders, value);
    setForm((current) => ({
      ...current,
      orderId: value,
      customer: current.customer || order?.customer || '',
    }));
  }

  return (
    <form className="support-panel support-creator" onSubmit={submit}>
      <header>
        <h2>新建工单</h2>
        <p>订单不在资料库中也可以创建，之后可补充订单或转人工处理。</p>
      </header>
      {errors.length > 0 && (
        <ul role="alert" className="support-alert">
          {errors.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}
      <div className="support-form-grid">
        <label>
          <span>客户称呼</span>
          <input
            value={form.customer}
            maxLength={MAX_CUSTOMER}
            onChange={(event) => setForm({ ...form, customer: event.currentTarget.value })}
            required
          />
        </label>
        <label>
          <span>订单号</span>
          <input
            value={form.orderId}
            maxLength={MAX_ORDER_ID}
            onChange={(event) => changeOrderId(event.currentTarget.value)}
            required
          />
        </label>
        <label>
          <span>客户渠道</span>
          <select
            value={form.channel}
            onChange={(event) =>
              setForm({ ...form, channel: event.currentTarget.value as Channel })
            }
          >
            {channelOptions.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="support-check">
          <input
            type="checkbox"
            checked={form.disputed}
            onChange={(event) => setForm({ ...form, disputed: event.currentTarget.checked })}
          />
          <span>客户仍有未解决争议</span>
        </label>
      </div>
      <label>
        <span>问题摘要</span>
        <input
          value={form.subject}
          maxLength={MAX_SUBJECT}
          onChange={(event) => setForm({ ...form, subject: event.currentTarget.value })}
          required
        />
      </label>
      <label>
        <span>问题描述</span>
        <textarea
          value={form.detail}
          maxLength={MAX_DETAIL}
          rows={4}
          onChange={(event) => setForm({ ...form, detail: event.currentTarget.value })}
          required
        />
      </label>
      <div className="support-form-actions">
        <button type="submit" className="support-primary" disabled={busy}>
          <Plus size={15} aria-hidden="true" /> 加入队列
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          取消
        </button>
      </div>
    </form>
  );
}

function TicketWorkspace({
  ticket,
  support,
  busy,
  updateTicket,
  onOpenOrderForm,
  setNotice,
}: {
  ticket: Ticket;
  support: Support;
  busy: boolean;
  updateTicket: (id: string, update: (ticket: Ticket) => Ticket) => void;
  onOpenOrderForm: (orderId: string) => void;
  setNotice: (value: string) => void;
}) {
  const order = findOrder(support.orders, ticket.orderId);
  const match = matchPolicy(policyQuery(ticket), support.knowledge);
  const topics = policyTopics(support.knowledge);
  const suggested = order && match.status === 'matched' ? suggestedReply(ticket, order, match) : '';
  const replyValue = ticket.replyDraft ?? suggested;
  const threadFull = ticket.thread.length >= MAX_THREAD;
  const escalated = ticket.status === 'escalated';
  const editable =
    Boolean(order) && match.status === 'matched' && !ticket.disputed && !escalated && !threadFull;
  const mainCitation =
    match.status === 'matched'
      ? (match.citations.find(({ kind }) => kind === 'rule') ?? match.citations[0])
      : undefined;

  function chooseTopic(value: string) {
    updateTicket(ticket.id, (current) => {
      const next: Ticket = { ...current };
      if (value) next.policyTopic = value;
      else delete next.policyTopic;
      return next;
    });
  }

  function toggleDispute(checked: boolean) {
    updateTicket(ticket.id, (current) => ({
      ...current,
      disputed: checked,
      status: checked && current.status === 'resolved' ? 'pending' : current.status,
    }));
    setNotice(checked ? '已标记未解决争议；该工单需要转人工处理。' : '已取消争议标记。');
  }

  function sendReply() {
    if (!editable || !order || match.status !== 'matched') return;
    const text = replyValue.trim();
    if (!text) return;
    const citation = match.citations[0];
    const entry: ThreadEntry = {
      id: newId(),
      kind: 'reply',
      actor: '客服员工',
      at: nowInstant(),
      text,
      ...(citation ? { citation: { ...citation } } : {}),
    };
    updateTicket(ticket.id, (current) => ({
      ...current,
      status: 'resolved',
      replyDraft: text,
      thread: [...current.thread, entry],
    }));
    setNotice('答复已记录到工单，未发送到外部渠道。');
  }

  function escalate(input: EscalationInput) {
    const at = nowInstant();
    const entry: ThreadEntry = {
      id: newId(),
      kind: 'transfer',
      actor: input.actor,
      at,
      text: `${escalationModeLabels[input.mode]}至 ${input.destination}：${input.reason}`,
    };
    updateTicket(ticket.id, (current) => ({
      ...current,
      status: 'escalated',
      escalation: { ...input, at },
      thread: current.thread.length < MAX_THREAD ? [...current.thread, entry] : current.thread,
    }));
    setNotice('已记录转办，可在工具栏导出升级单。');
  }

  return (
    <div className="support-workspace">
      <header className="support-ticket-head">
        <div>
          <p className="support-eyebrow">工单 {ticket.id}</p>
          <h2>{ticket.subject}</h2>
          <p className="support-ticket-sub">
            {ticket.customer} · {channelLabels[ticket.channel]} · 创建于{' '}
            {formatInstant(ticket.createdAt)}
          </p>
        </div>
        <span className="support-status" data-status={ticket.status}>
          {ticketStatusLabels[ticket.status]}
        </span>
      </header>

      <section className="support-panel support-order" aria-label="订单核对">
        <header>
          <h3>
            <Package size={17} aria-hidden="true" /> 订单核对
          </h3>
          <span className="support-order-id">{ticket.orderId}</span>
        </header>
        {order ? (
          <dl className="support-order-grid">
            <div>
              <dt>订单状态</dt>
              <dd>
                <span className="support-order-status" data-order-status={order.status}>
                  {orderStatusLabels[order.status]}
                </span>
              </dd>
            </div>
            <div>
              <dt>客户</dt>
              <dd>{order.customer}</dd>
            </div>
            <div>
              <dt>金额</dt>
              <dd>{formatAmount(order.amountCents)}</dd>
            </div>
            <div>
              <dt>商品摘要</dt>
              <dd>{order.items}</dd>
            </div>
            <div>
              <dt>物流单号</dt>
              <dd>{order.tracking || '未提供'}</dd>
            </div>
            <div>
              <dt>更新日期</dt>
              <dd>{formatDate(order.updated)}</dd>
            </div>
          </dl>
        ) : (
          <div className="support-warning" role="alert">
            <p>未在本地订单中找到「{ticket.orderId}」。请补充订单，或转人工核对。</p>
            <button type="button" onClick={() => onOpenOrderForm(ticket.orderId)}>
              <Plus size={15} aria-hidden="true" /> 添加缺失订单
            </button>
          </div>
        )}
      </section>

      <div className="support-work-grid">
        <div className="support-work-main">
          <section className="support-panel support-policy" aria-label="政策依据">
            <header className="support-panel-head">
              <h3>政策依据</h3>
              <label className="support-topic-select">
                <span>依据主题</span>
                <select
                  value={ticket.policyTopic ?? ''}
                  onChange={(event) => chooseTopic(event.currentTarget.value)}
                >
                  <option value="">按工单内容自动匹配</option>
                  {ticket.policyTopic && !topics.includes(ticket.policyTopic) && (
                    <option value={ticket.policyTopic}>
                      {ticket.policyTopic}（当前知识库未找到）
                    </option>
                  )}
                  {topics.map((topic) => (
                    <option key={topic} value={topic}>
                      {topic}
                    </option>
                  ))}
                </select>
              </label>
            </header>
            {match.status === 'ambiguous' && (
              <p className="support-warning" role="status">
                多个政策主题与工单同样相关（{match.topics.join('、')}
                ），请指定依据主题，或转人工处理。
              </p>
            )}
            {match.status === 'none' && (
              <p className="support-warning" role="status">
                未匹配到可引用的政策条款。请补充知识库，或在本工单记录转办。
              </p>
            )}
            {match.status === 'matched' && (
              <ol className="support-citations">
                {match.citations.map((citation) => (
                  <li key={`${citation.recordId}:${citation.line}`}>
                    <span className="support-cite-kind">{policyKindLabels[citation.kind]}</span>
                    <blockquote>{citation.text}</blockquote>
                    <cite>
                      《{citation.title}》第 {citation.line} 行
                    </cite>
                  </li>
                ))}
              </ol>
            )}
            {!topics.length && <p className="support-muted">知识库中还没有可识别的政策主题。</p>}
          </section>

          <section className="support-panel support-thread" aria-label="对话与处理记录">
            <header className="support-panel-head">
              <h3>对话与处理记录</h3>
              <span className="support-count">{ticket.thread.length} 条</span>
            </header>
            <ol className="support-thread-list">
              {ticket.thread.map((entry) => (
                <li key={entry.id} data-kind={entry.kind}>
                  <div className="support-entry-head">
                    <strong>{threadKindLabels[entry.kind]}</strong>
                    <span>
                      {entry.actor} · {formatInstant(entry.at)}
                    </span>
                  </div>
                  <p>{entry.text}</p>
                  {entry.citation && (
                    <cite>
                      《{entry.citation.title}》第 {entry.citation.line} 行
                    </cite>
                  )}
                </li>
              ))}
            </ol>
            <label className="support-note">
              <span>工作备注（随工作区保存）</span>
              <textarea
                value={ticket.workNote}
                maxLength={MAX_NOTE}
                rows={4}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  updateTicket(ticket.id, (current) => ({
                    ...current,
                    workNote: value,
                  }));
                }}
              />
            </label>
            {threadFull && (
              <p className="support-muted">
                此工单已记录 {MAX_THREAD} 条内容，请保存工作区后新建工单继续处理。
              </p>
            )}
          </section>
        </div>

        <aside className="support-panel support-actions" aria-label="答复与转办">
          <h3>答复与转办</h3>
          <label className="support-check support-dispute">
            <input
              type="checkbox"
              checked={ticket.disputed}
              onChange={(event) => toggleDispute(event.currentTarget.checked)}
            />
            <span>客户仍有未解决争议</span>
          </label>
          {ticket.disputed && (
            <p className="support-muted">已标记争议，不能按政策直接结案，请转人工。</p>
          )}

          {escalated && ticket.escalation ? (
            <EscalationSummary escalation={ticket.escalation} />
          ) : (
            <>
              <label className="support-reply">
                <span>答复内容</span>
                <textarea
                  value={replyValue}
                  maxLength={MAX_REPLY}
                  rows={7}
                  disabled={!editable}
                  placeholder={
                    editable ? '核对政策后可直接修改答复。' : '补齐订单与政策依据后可编辑答复。'
                  }
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    updateTicket(ticket.id, (current) => ({
                      ...current,
                      replyDraft: value,
                    }));
                  }}
                />
              </label>
              {order && match.status === 'matched' && (
                <button
                  type="button"
                  className="support-link"
                  onClick={() =>
                    updateTicket(ticket.id, (current) => ({
                      ...current,
                      replyDraft: suggestedReply(ticket, order, match),
                    }))
                  }
                >
                  生成建议答复
                </button>
              )}
              {mainCitation && (
                <p className="support-reply-cite">
                  引用：《{mainCitation.title}》第 {mainCitation.line} 行
                </p>
              )}
              {!editable && !escalated && (
                <p className="support-muted">
                  {!order
                    ? '订单信息缺失，不能直接答复。'
                    : match.status === 'ambiguous'
                      ? '政策主题不唯一，请先指定依据主题。'
                      : match.status !== 'matched'
                        ? '缺少可引用政策，不能直接答复。'
                        : ticket.disputed
                          ? '客户仍有未解决争议，不能直接答复。'
                          : '记录已满，不能继续答复。'}
                </p>
              )}
              <button
                type="button"
                className="support-primary support-send"
                disabled={!editable || !replyValue.trim() || busy}
                onClick={sendReply}
              >
                <Send size={15} aria-hidden="true" /> 模拟发送答复
              </button>
              <p className="support-muted">模拟发送仅写入本地工单，不会发送给客户。</p>
              <EscalationForm key={ticket.id} busy={busy} onSubmit={escalate} />
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

function EscalationForm({
  busy,
  onSubmit,
}: {
  busy: boolean;
  onSubmit: (input: EscalationInput) => void;
}) {
  const [mode, setMode] = useState<EscalationMode>('route');
  const [destination, setDestination] = useState('');
  const [reason, setReason] = useState('');
  const [actor, setActor] = useState('');
  const complete = Boolean(destination.trim()) && Boolean(reason.trim()) && Boolean(actor.trim());

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!complete || busy) return;
    onSubmit({
      mode,
      destination: destination.trim(),
      reason: reason.trim(),
      actor: actor.trim(),
    });
  }

  return (
    <form className="support-escalation" onSubmit={submit}>
      <h4>
        <CircleAlert size={16} aria-hidden="true" /> 转人工处理
      </h4>
      <p>无法答复或客户有争议时，记录转办原因与接手人。</p>
      <div className="support-form-grid">
        <label>
          <span>转办方式</span>
          <select
            value={mode}
            onChange={(event) => setMode(event.currentTarget.value as EscalationMode)}
          >
            {Object.entries(escalationModeLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>接手方</span>
          <input
            value={destination}
            maxLength={MAX_DESTINATION}
            onChange={(event) => setDestination(event.currentTarget.value)}
          />
        </label>
        <label>
          <span>处理人</span>
          <input
            value={actor}
            maxLength={MAX_ACTOR}
            onChange={(event) => setActor(event.currentTarget.value)}
          />
        </label>
      </div>
      <label>
        <span>转办原因</span>
        <textarea
          value={reason}
          maxLength={MAX_REASON}
          rows={3}
          onChange={(event) => setReason(event.currentTarget.value)}
        />
      </label>
      <button type="submit" disabled={!complete || busy}>
        记录转办
      </button>
    </form>
  );
}

function EscalationSummary({ escalation }: { escalation: NonNullable<Ticket['escalation']> }) {
  return (
    <section className="support-escalation-summary" aria-label="转人工记录">
      <h4>转人工记录</h4>
      <dl>
        <div>
          <dt>方式</dt>
          <dd>{escalationModeLabels[escalation.mode]}</dd>
        </div>
        <div>
          <dt>接手方</dt>
          <dd>{escalation.destination}</dd>
        </div>
        <div>
          <dt>处理人</dt>
          <dd>{escalation.actor}</dd>
        </div>
        <div>
          <dt>时间</dt>
          <dd>{formatInstant(escalation.at)}</dd>
        </div>
      </dl>
      <p>原因：{escalation.reason}</p>
      <p className="support-muted">此工单已转人工，本地仍保留全部对话与备注。</p>
    </section>
  );
}

function DataLibrary({
  support,
  orderSeed,
  onAddOrder,
  onRemoveOrder,
  onAddKnowledge,
  onRemoveKnowledge,
}: {
  support: Support;
  orderSeed: string;
  onAddOrder: (order: Order) => void;
  onRemoveOrder: (id: string) => void;
  onAddKnowledge: (record: KnowledgeRecord) => void;
  onRemoveKnowledge: (id: string) => void;
}) {
  return (
    <div className="support-data">
      <section className="support-panel support-data-panel" aria-label="订单资料">
        <header className="support-data-head">
          <div>
            <h2>
              <Package size={19} aria-hidden="true" /> 订单资料
            </h2>
            <p>工单按订单号读取状态、金额与物流信息。</p>
          </div>
          <span className="support-count">
            {support.orders.length}/{MAX_ORDERS}
          </span>
        </header>
        {support.orders.length ? (
          <ul className="support-data-list">
            {support.orders.map((order) => (
              <li key={order.id}>
                <article>
                  <header>
                    <h3>{order.id}</h3>
                    <button
                      type="button"
                      aria-label={`移除订单 ${order.id}`}
                      onClick={() => onRemoveOrder(order.id)}
                    >
                      <Trash2 size={15} aria-hidden="true" />
                    </button>
                  </header>
                  <p>
                    {order.customer} · {orderStatusLabels[order.status]} ·{' '}
                    {formatAmount(order.amountCents)}
                  </p>
                  <p>{order.items}</p>
                  <p className="support-muted">
                    更新 {formatDate(order.updated)}
                    {order.tracking ? ` · ${order.tracking}` : ''}
                  </p>
                </article>
              </li>
            ))}
          </ul>
        ) : (
          <p className="support-muted">还没有订单。录入订单后即可在工单中核对状态。</p>
        )}
        <OrderForm key={orderSeed} seed={orderSeed} support={support} onAdd={onAddOrder} />
      </section>

      <section className="support-panel support-data-panel" aria-label="知识库">
        <header className="support-data-head">
          <div>
            <h2>
              <BookOpen size={19} aria-hidden="true" /> 知识库
            </h2>
            <p>每行一条可引用内容，工单会按主题或关键词匹配政策。</p>
          </div>
          <span className="support-count">
            {support.knowledge.length}/{MAX_KNOWLEDGE}
          </span>
        </header>
        {support.knowledge.length ? (
          <ul className="support-data-list support-knowledge-list">
            {support.knowledge.map((record) => {
              const clauses = policyClauses(record);
              const topics = policyTopics([record]);
              return (
                <li key={record.id}>
                  <article>
                    <header>
                      <h3>{record.title}</h3>
                      <button
                        type="button"
                        aria-label={`移除知识 ${record.title}`}
                        onClick={() => onRemoveKnowledge(record.id)}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    </header>
                    <p>
                      {clauses.length} 条可引用内容
                      {topics.length ? ` · 主题：${topics.join('、')}` : ''}
                    </p>
                    <details>
                      <summary>查看原文</summary>
                      <pre>{record.body}</pre>
                    </details>
                  </article>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="support-muted">还没有知识记录。录入政策后，工单才能引用依据。</p>
        )}
        <KnowledgeForm support={support} onAdd={onAddKnowledge} />
      </section>
    </div>
  );
}

function OrderForm({
  seed,
  support,
  onAdd,
}: {
  seed: string;
  support: Support;
  onAdd: (order: Order) => void;
}) {
  const [form, setForm] = useState(() => emptyOrder(seed));
  const [error, setError] = useState('');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (support.orders.length >= MAX_ORDERS) {
      setError(`最多保存 ${MAX_ORDERS} 条订单。`);
      return;
    }
    const id = form.id.trim();
    const customer = form.customer.trim();
    const items = form.items.trim();
    const amountCents = parseYuan(form.amount);
    if (!id) {
      setError('请填写订单号。');
      return;
    }
    if (id.length > MAX_ORDER_ID) {
      setError('订单号过长。');
      return;
    }
    if (support.orders.some((order) => orderKey(order.id) === orderKey(id))) {
      setError('订单号已存在，请核对后录入。');
      return;
    }
    if (!customer) {
      setError('请填写客户称呼。');
      return;
    }
    if (!items) {
      setError('请填写商品摘要。');
      return;
    }
    if (form.items.trim().length > MAX_ORDER_ITEMS) {
      setError('商品摘要过长。');
      return;
    }
    if (form.tracking.trim().length > MAX_TRACKING) {
      setError('物流单号过长。');
      return;
    }
    if (amountCents === null) {
      setError('订单金额须为 0 至 9,999,999.99 元，最多两位小数。');
      return;
    }
    if (!isoDate(form.updated)) {
      setError('请选择有效的更新日期。');
      return;
    }
    onAdd({
      id,
      customer,
      status: form.status,
      amountCents,
      items,
      tracking: form.tracking.trim(),
      updated: form.updated,
    });
    setForm(emptyOrder());
    setError('');
  }

  return (
    <form className="support-data-form" onSubmit={submit}>
      <h3>添加订单</h3>
      <div className="support-form-grid">
        <label>
          <span>订单号</span>
          <input
            value={form.id}
            maxLength={MAX_ORDER_ID}
            onChange={(event) => setForm({ ...form, id: event.currentTarget.value })}
            required
          />
        </label>
        <label>
          <span>客户称呼</span>
          <input
            value={form.customer}
            maxLength={MAX_CUSTOMER}
            onChange={(event) => setForm({ ...form, customer: event.currentTarget.value })}
            required
          />
        </label>
        <label>
          <span>订单状态</span>
          <select
            value={form.status}
            onChange={(event) =>
              setForm({ ...form, status: event.currentTarget.value as OrderStatus })
            }
          >
            {orderStatusOptions.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>订单金额（元）</span>
          <input
            value={form.amount}
            inputMode="decimal"
            onChange={(event) => setForm({ ...form, amount: event.currentTarget.value })}
            placeholder="例如 238.00"
            required
          />
        </label>
        <label>
          <span>商品摘要</span>
          <input
            value={form.items}
            maxLength={MAX_ORDER_ITEMS}
            onChange={(event) => setForm({ ...form, items: event.currentTarget.value })}
            required
          />
        </label>
        <label>
          <span>物流单号</span>
          <input
            value={form.tracking}
            maxLength={MAX_TRACKING}
            onChange={(event) => setForm({ ...form, tracking: event.currentTarget.value })}
          />
        </label>
        <label>
          <span>更新日期</span>
          <input
            type="date"
            value={form.updated}
            onChange={(event) => setForm({ ...form, updated: event.currentTarget.value })}
            required
          />
        </label>
      </div>
      {error && (
        <p role="alert" className="support-alert">
          {error}
        </p>
      )}
      <button type="submit">
        <Plus size={15} aria-hidden="true" /> 加入订单
      </button>
    </form>
  );
}

function KnowledgeForm({
  support,
  onAdd,
}: {
  support: Support;
  onAdd: (record: KnowledgeRecord) => void;
}) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState('');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (support.knowledge.length >= MAX_KNOWLEDGE) {
      setError(`最多保存 ${MAX_KNOWLEDGE} 份知识记录。`);
      return;
    }
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('请填写知识标题。');
      return;
    }
    if (cleanTitle.length > MAX_TITLE) {
      setError('知识标题过长。');
      return;
    }
    if (support.knowledge.some((record) => record.title.trim() === cleanTitle)) {
      setError('知识库中已有同名记录，请区分标题。');
      return;
    }
    if (!body.trim()) {
      setError('请填写至少一条知识内容。');
      return;
    }
    if (body.length > MAX_KNOWLEDGE_BODY) {
      setError(`知识正文最多 ${MAX_KNOWLEDGE_BODY} 字。`);
      return;
    }
    const longLine = body.split(/\r\n|\r|\n/).findIndex((line) => line.length > MAX_POLICY_LINE);
    if (longLine >= 0) {
      setError(`第 ${longLine + 1} 行超过 ${MAX_POLICY_LINE} 字，请拆分为多条。`);
      return;
    }
    onAdd({ id: newId(), title: cleanTitle, body });
    setTitle('');
    setBody('');
    setError('');
  }

  return (
    <form className="support-data-form" onSubmit={submit}>
      <h3>添加知识记录</h3>
      <label>
        <span>知识标题</span>
        <input
          value={title}
          maxLength={MAX_TITLE}
          onChange={(event) => setTitle(event.currentTarget.value)}
          required
        />
      </label>
      <label>
        <span>知识正文</span>
        <textarea
          value={body}
          maxLength={MAX_KNOWLEDGE_BODY}
          rows={6}
          onChange={(event) => setBody(event.currentTarget.value)}
          placeholder={
            '政策：退货时效｜签收后 7 天内可申请无理由退货。\n适用：退货时效｜商品未使用且包装完整。'
          }
          required
        />
      </label>
      <p className="support-muted">
        建议每行写「政策：主题｜内容」。适用条件、例外和转接路径分别用「适用」「例外」「转接」开头。
      </p>
      {error && (
        <p role="alert" className="support-alert">
          {error}
        </p>
      )}
      <button type="submit">
        <Plus size={15} aria-hidden="true" /> 加入知识库
      </button>
    </form>
  );
}
