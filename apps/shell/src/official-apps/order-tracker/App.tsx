import { Download, PackageCheck, Save, Truck } from 'lucide-react';
import { useMemo, useState, type KeyboardEvent } from 'react';
import CsvIntake from '../tabular-import/CsvIntake';
import { checkAppStateSize, downloadCsv } from '../tabular-import/csv';
import { useOfficialAppState } from '../useOfficialAppState';
import NightView from './NightView';
import { orderTrackerId } from './manifest';
import type { NightOrderState } from './nightOrders';
import {
  decodeOrders,
  eventHeader,
  inspectOrders,
  orderHeader,
  readEvents,
  readOrders,
  replaceOrderEvidence,
  sampleEvents,
  sampleOrders,
  validDate,
  type Followup,
  type OrderDesk,
} from './orders';
import './orders.css';

type OrderState = ReturnType<typeof useOfficialAppState<OrderDesk>>;
const emptyFollowup: Followup = { owner: '', note: '', resolved: false };

export default function App() {
  const state = useOfficialAppState(orderTrackerId, decodeOrders);
  return (
    <div className="order-app">
      {state.data && state.scopeKey !== null ? (
        <Desk key={state.scopeKey} state={state} initial={state.data} />
      ) : (
        <div className="order-entry">
          <h1>订单追踪助手</h1>
          <p role={state.error ? 'alert' : 'status'}>
            {state.error?.message ??
              (state.status === 'unavailable' ? '当前账号无法打开应用。' : '正在读取订单工作台。')}
          </p>
          {state.error && <button onClick={() => void state.reload()}>重新读取</button>}
        </div>
      )}
    </div>
  );
}

function Desk({ state, initial }: { state: OrderState; initial: OrderDesk }) {
  const [draft, setDraft] = useState(initial);
  const [selected, setSelected] = useState('');
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [showImports, setShowImports] = useState(!initial.ordersCsv || !initial.eventsCsv);
  const [mode, setMode] = useState<'tracking' | 'night'>('tracking');
  const result = useMemo(
    () => inspectOrders(readOrders(draft.ordersCsv), readEvents(draft.eventsCsv), draft.asOf),
    [draft.ordersCsv, draft.eventsCsv, draft.asOf],
  );
  const followupFor = (id: string) =>
    (Object.hasOwn(draft.followups, id) ? draft.followups[id] : undefined) ?? emptyFollowup;
  const needle = query.trim().toLowerCase();
  const visible = result.reviews.filter(({ order, issues }) => {
    const match = [order.id, order.tracking, order.carrier].some((item) =>
      item.toLowerCase().includes(needle),
    );
    return match && (filter === 'all' || (issues.length > 0 && !followupFor(order.id).resolved));
  });
  const active = visible.find(({ order }) => order.id === selected) ?? visible[0];
  const followup = active ? followupFor(active.order.id) : emptyFollowup;
  const openCount = result.reviews.filter(
    ({ order, issues }) => issues.length && !followupFor(order.id).resolved,
  ).length;
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.data);
  const busy = state.status === 'saving' || state.status === 'loading';
  const conflict =
    state.status === 'conflict' || state.error?.phase === 'load' || state.error?.kind === 'decode';

  function changeFollowup(edit: Partial<Followup>) {
    if (!active) return;
    const id = active.order.id;
    setDraft((current) => ({
      ...current,
      followups: { ...current.followups, [id]: { ...followup, ...edit } },
    }));
  }

  function changeNight(next: NightOrderState | undefined) {
    setDraft((current) => {
      if (next) return { ...current, night: next };
      const copy = { ...current };
      delete copy.night;
      return copy;
    });
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (
      event.key !== 'ArrowLeft' &&
      event.key !== 'ArrowRight' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }
    event.preventDefault();
    const next =
      event.key === 'Home'
        ? 'tracking'
        : event.key === 'End'
          ? 'night'
          : mode === 'tracking'
            ? 'night'
            : 'tracking';
    setMode(next);
    document
      .getElementById(next === 'tracking' ? 'order-tab-tracking' : 'order-tab-night')
      ?.focus();
  }

  async function save() {
    setError('');
    try {
      const normalized = decodeOrders(draft);
      checkAppStateSize(normalized);
      if (await state.save(normalized)) {
        setDraft((current) => (current === draft ? normalized : current));
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '请核对订单资料后重试。');
    }
  }

  async function reload() {
    const data = await state.reload();
    if (data) {
      setDraft(data);
      setSelected('');
      setError('');
    }
  }

  function exportReport() {
    downloadCsv('订单跟进清单.csv', [
      [
        '订单号',
        '承运商',
        '运单号',
        '承诺日期',
        '核查日期',
        '最近轨迹时间',
        '物流状态',
        '异常',
        '跟进人',
        '跟进记录',
        '已处理',
      ],
      ...result.reviews.map(({ order, events, issues }) => {
        const saved = followupFor(order.id);
        return [
          order.id,
          order.carrier,
          order.tracking,
          order.promised,
          draft.asOf,
          events[0]?.at ?? '',
          events[0]?.status ?? '',
          issues.join(' / '),
          saved.owner,
          saved.note,
          saved.resolved ? '是' : '否',
        ];
      }),
    ]);
  }

  return (
    <>
      <header className="order-header">
        <div>
          <Truck size={26} aria-hidden="true" />
          <h1>订单追踪助手</h1>
        </div>
        <div className="order-header-actions">
          <button onClick={exportReport} disabled={!result.reviews.length}>
            <Download size={15} aria-hidden="true" /> 导出跟进清单
          </button>
          <button onClick={() => void save()} disabled={busy || conflict || !dirty}>
            <Save size={15} aria-hidden="true" /> 保存订单工作台
          </button>
        </div>
      </header>
      <div className="order-modes" role="tablist" aria-label="订单工作台视图">
        <button
          type="button"
          role="tab"
          id="order-tab-tracking"
          aria-selected={mode === 'tracking'}
          aria-controls="order-panel-tracking"
          tabIndex={mode === 'tracking' ? 0 : -1}
          onKeyDown={onTabKeyDown}
          onClick={() => setMode('tracking')}
        >
          <Truck size={15} aria-hidden="true" /> 订单追踪
        </button>
        <button
          type="button"
          role="tab"
          id="order-tab-night"
          aria-selected={mode === 'night'}
          aria-controls="order-panel-night"
          tabIndex={mode === 'night' ? 0 : -1}
          onKeyDown={onTabKeyDown}
          onClick={() => setMode('night')}
        >
          夜间值守演练
        </button>
      </div>
      <div className="order-feedback">
        <span role="status">
          {busy
            ? '正在保存或读取…'
            : dirty
              ? '有未保存的更改'
              : state.revision
                ? '订单工作台已保存'
                : ''}
        </span>
        {(error || state.error) && <p role="alert">{error || state.error?.message}</p>}
        {conflict && <button onClick={() => void reload()}>载入已保存版本</button>}
      </div>
      {mode === 'tracking' ? (
        <div
          className="order-tracking"
          id="order-panel-tracking"
          role="tabpanel"
          aria-labelledby="order-tab-tracking"
        >
          <div className="order-conveyor">
            <span>
              <b>{result.reviews.length}</b> 个订单
            </span>
            <span className="order-pending">
              <b>{openCount}</b> 个异常待跟进
            </span>
            <label>
              核查日期{' '}
              <input
                type="date"
                value={draft.asOf}
                onChange={(event) => {
                  const value = event.target.value;
                  if (validDate(value))
                    setDraft((current) => replaceOrderEvidence(current, { asOf: value }));
                }}
              />
            </label>
            <button aria-expanded={showImports} onClick={() => setShowImports(!showImports)}>
              {showImports ? '收起导入' : '导入订单和轨迹'}
            </button>
          </div>
          {showImports && (
            <div className="order-imports">
              <div className="order-sample">
                <button
                  disabled={Boolean(draft.ordersCsv || draft.eventsCsv)}
                  onClick={() => {
                    setDraft({
                      ...draft,
                      ordersCsv: sampleOrders,
                      eventsCsv: sampleEvents,
                      asOf: '2026-12-04',
                    });
                  }}
                >
                  载入样例订单
                </button>
                <span>轨迹来自导入文件。连续三天没有更新会标为停滞。</span>
              </div>
              <CsvIntake
                title="订单表"
                columns={orderHeader}
                onImport={(ordersCsv) => {
                  const orders = readOrders(ordersCsv);
                  setDraft((current) => replaceOrderEvidence(current, { ordersCsv }));
                  return orders.length;
                }}
              />
              <CsvIntake
                title="物流轨迹表"
                columns={eventHeader}
                onImport={(eventsCsv) => {
                  const events = readEvents(eventsCsv);
                  setDraft((current) => replaceOrderEvidence(current, { eventsCsv }));
                  return events.length;
                }}
              />
            </div>
          )}
          {!!result.unlinked.length && (
            <details className="order-unlinked">
              <summary>{result.unlinked.length} 条轨迹未找到订单</summary>
              <ul>
                {result.unlinked.map((event) => (
                  <li key={event.line}>
                    轨迹第 {event.line} 行，订单 {event.id}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <main className="order-desktop">
            <section className="order-queue" aria-label="订单队列">
              <div className="order-search">
                <label>
                  筛选{' '}
                  <select value={filter} onChange={(event) => setFilter(event.target.value)}>
                    <option value="all">全部订单</option>
                    <option value="issues">异常待跟进</option>
                  </select>
                </label>
                <label>
                  查找订单{' '}
                  <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="订单号或运单号"
                  />
                </label>
              </div>
              {visible.length ? (
                <ul className="order-tickets">
                  {visible.map(({ order, issues, events }) => (
                    <li key={order.id}>
                      <button
                        aria-pressed={active?.order.id === order.id}
                        onClick={() => setSelected(order.id)}
                      >
                        <strong>{order.id}</strong>
                        <span>{events[0]?.status ?? '无轨迹'}</span>
                        <small>
                          {followupFor(order.id).resolved
                            ? '已处理'
                            : issues.join(' / ') || '未见异常'}
                        </small>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="order-empty">
                  {result.reviews.length
                    ? '没有符合当前筛选条件的订单。'
                    : '导入订单表后，在这里跟进订单。'}
                </p>
              )}
            </section>
            {active && (
              <section className="order-detail" aria-label="订单详情">
                <div className="order-ticket-title">
                  <PackageCheck size={24} aria-hidden="true" />
                  <div>
                    <h2>{active.order.id}</h2>
                    <p>
                      {active.order.carrier || '承运商未填写'} ·{' '}
                      {active.order.tracking || '运单号未填写'}
                    </p>
                  </div>
                </div>
                <p>
                  承诺日期 {active.order.promised || '未填写'} · 订单表第 {active.order.line} 行
                </p>
                <h3>物流轨迹</h3>
                <ol aria-label="物流轨迹" className="order-timeline">
                  {active.events.map((event) => (
                    <li key={event.line}>
                      <time>{event.at}</time>
                      <strong>{event.status}</strong>
                      <p>{event.note}</p>
                      <small>轨迹表第 {event.line} 行</small>
                    </li>
                  ))}
                </ol>
                {!active.events.length && <p>核查日期前没有可用轨迹。</p>}
                <fieldset>
                  <legend>人工跟进</legend>
                  <label>
                    跟进人{' '}
                    <input
                      maxLength={60}
                      value={followup.owner}
                      onChange={(event) => changeFollowup({ owner: event.target.value })}
                    />
                  </label>
                  <label>
                    跟进记录{' '}
                    <textarea
                      rows={3}
                      maxLength={320}
                      value={followup.note}
                      onChange={(event) => changeFollowup({ note: event.target.value })}
                    />
                  </label>
                  <label className="order-check">
                    <input
                      type="checkbox"
                      checked={followup.resolved}
                      onChange={(event) => changeFollowup({ resolved: event.target.checked })}
                    />{' '}
                    已处理
                  </label>
                </fieldset>
              </section>
            )}
          </main>
        </div>
      ) : (
        <div
          className="order-night-panel"
          id="order-panel-night"
          role="tabpanel"
          aria-labelledby="order-tab-night"
        >
          <NightView
            night={draft.night}
            revision={state.revision}
            dirty={dirty}
            busy={busy}
            onChange={changeNight}
          />
        </div>
      )}
    </>
  );
}
