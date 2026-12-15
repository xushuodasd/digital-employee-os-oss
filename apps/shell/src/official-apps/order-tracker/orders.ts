import { readCsv, requiredColumns } from '../tabular-import/csv';
import { decodeNightOrderState, type NightOrderState } from './nightOrders';

export const orderHeader = '订单号,承运商,运单号,承诺日期';
export const eventHeader = '订单号,时间,状态,轨迹说明';

type Order = { id: string; carrier: string; tracking: string; promised: string; line: number };
type TrackingEvent = { id: string; at: string; status: string; note: string; line: number };
type OrderReview = { order: Order; events: TrackingEvent[]; issues: string[] };
export type Followup = { owner: string; note: string; resolved: boolean };
export type OrderDesk = {
  version: 1;
  ordersCsv: string;
  eventsCsv: string;
  asOf: string;
  followups: Record<string, Followup>;
  /** Optional local night-shift drill. Older v1 records remain valid without it. */
  night?: NightOrderState;
};

export function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function validTime(value: string) {
  const [date = '', clock, extra] = value.replace('T', ' ').split(' ');
  return (
    validDate(date) &&
    !extra &&
    (clock === undefined || /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(clock))
  );
}

function dayNumber(value: string) {
  return Date.parse(value.slice(0, 10) + 'T00:00:00Z') / 86_400_000;
}

function trackingTimeKey(value: string) {
  const clock = value.slice(11) || '00:00';
  return value.slice(0, 10) + ' ' + clock.padEnd(8, ':00');
}

const deliveredStatuses = new Set(['已签收', '签收', '已送达', '送达', '已妥投', '妥投']);

function cellFields(line: number, cells: string[], positions: number[]) {
  return positions.map((position) => {
    const value = cells[position]?.trim() ?? '';
    if (value.length > 240) throw new Error('第 ' + line + ' 行有字段超过 240 字。');
    return value;
  });
}

export function readOrders(source: string): Order[] {
  if (!source.trim()) return [];
  const table = readCsv(source);
  const positions = requiredColumns(table, orderHeader.split(','));
  const seen = new Set<string>();
  return table.rows.map(({ line, cells }) => {
    const [id = '', carrier = '', tracking = '', promised = ''] = cellFields(
      line,
      cells,
      positions,
    );
    if (!id || id.length > 80) throw new Error('第 ' + line + ' 行需要有效订单号。');
    if (seen.has(id)) throw new Error('第 ' + line + ' 行的订单号重复。');
    if (promised && !validDate(promised)) {
      throw new Error('第 ' + line + ' 行承诺日期应为 YYYY-MM-DD。');
    }
    seen.add(id);
    return { id, carrier, tracking, promised, line };
  });
}

export function readEvents(source: string): TrackingEvent[] {
  if (!source.trim()) return [];
  const table = readCsv(source);
  const positions = requiredColumns(table, eventHeader.split(','));
  return table.rows.map(({ line, cells }) => {
    const [id = '', at = '', status = '', note = ''] = cellFields(line, cells, positions);
    if (!id || id.length > 80 || !validTime(at) || !status) {
      throw new Error('第 ' + line + ' 行需要订单号、YYYY-MM-DD 时间和物流状态。');
    }
    return { id, at, status, note, line };
  });
}

export function inspectOrders(orders: Order[], tracking: TrackingEvent[], asOf: string) {
  const byOrder = new Map<string, TrackingEvent[]>();
  const ids = new Set(orders.map(({ id }) => id));
  const unlinked = tracking.filter(({ id }) => !ids.has(id));
  for (const event of tracking) {
    const events = byOrder.get(event.id);
    if (events) events.push(event);
    else byOrder.set(event.id, [event]);
  }
  const referenceDay = dayNumber(asOf);
  const reviews = orders.map((order): OrderReview => {
    const events = (byOrder.get(order.id) ?? [])
      .filter(({ at }) => dayNumber(at) <= referenceDay)
      .sort(
        (first, second) =>
          trackingTimeKey(second.at).localeCompare(trackingTimeKey(first.at)) ||
          second.line - first.line,
      );
    const latest = events[0];
    const issues: string[] = [];
    if (!order.tracking || !order.carrier || !latest) issues.push('缺少物流资料');
    if (/拒收|退回|异常|失败/.test(latest?.status ?? '')) issues.push('物流异常');
    const due = dayNumber(order.promised);
    if (latest && deliveredStatuses.has(latest.status)) {
      if (dayNumber(latest.at) > due) issues.push('逾期签收');
    } else {
      if (referenceDay > due) issues.push('逾期未签收');
      if (latest && referenceDay - dayNumber(latest.at) >= 3) issues.push('轨迹停滞');
    }
    return { order, events, issues };
  });
  return { reviews, unlinked };
}

function reviewEvidence({ order, events: [latest], issues }: OrderReview) {
  return JSON.stringify([
    order.carrier,
    order.tracking,
    order.promised,
    issues,
    latest ? [trackingTimeKey(latest.at), latest.status, latest.note] : null,
  ]);
}

export function replaceOrderEvidence(
  draft: OrderDesk,
  change: Partial<Pick<OrderDesk, 'ordersCsv' | 'eventsCsv' | 'asOf'>>,
): OrderDesk {
  const next = { ...draft, ...change };
  const followups: Record<string, Followup> = Object.create(null);
  const previous = new Map(
    inspectOrders(readOrders(draft.ordersCsv), readEvents(draft.eventsCsv), draft.asOf).reviews.map(
      (review) => [review.order.id, reviewEvidence(review)],
    ),
  );
  for (const review of inspectOrders(
    readOrders(next.ordersCsv),
    readEvents(next.eventsCsv),
    next.asOf,
  ).reviews) {
    const id = review.order.id;
    const followup = Object.hasOwn(draft.followups, id) ? draft.followups[id] : undefined;
    if (!followup) continue;
    followups[id] = {
      ...followup,
      resolved: followup.resolved && previous.get(id) === reviewEvidence(review),
    };
  }
  return { ...next, followups };
}

function isFollowup(value: unknown): value is Followup {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<Followup>;
  return (
    typeof item.owner === 'string' &&
    item.owner.length <= 60 &&
    typeof item.note === 'string' &&
    item.note.length <= 320 &&
    typeof item.resolved === 'boolean'
  );
}

export function decodeOrders(value: Record<string, unknown>): OrderDesk {
  if (!Object.keys(value).length) {
    const today = new Date();
    const local = new Date(today.valueOf() - today.getTimezoneOffset() * 60_000);
    return {
      version: 1,
      ordersCsv: '',
      eventsCsv: '',
      asOf: local.toISOString().slice(0, 10),
      followups: {},
    };
  }
  const { version, ordersCsv, eventsCsv, asOf, followups, night } = value;
  if (
    version !== 1 ||
    typeof ordersCsv !== 'string' ||
    typeof eventsCsv !== 'string' ||
    typeof asOf !== 'string' ||
    !validDate(asOf) ||
    typeof followups !== 'object' ||
    !followups ||
    Array.isArray(followups)
  )
    throw new Error('无法读取订单跟进记录。');
  const ids = new Set(readOrders(ordersCsv).map(({ id }) => id));
  readEvents(eventsCsv);
  const current = Object.entries(followups).filter(([id]) => ids.has(id));
  if (!current.every((entry): entry is [string, Followup] => isFollowup(entry[1]))) {
    throw new Error('跟进记录格式有误。');
  }
  const decodedNight = night === undefined ? undefined : decodeNightOrderState(night);
  return {
    version,
    ordersCsv,
    eventsCsv,
    asOf,
    followups: Object.fromEntries(current),
    ...(decodedNight ? { night: decodedNight } : {}),
  };
}

export const sampleOrders = [
  orderHeader,
  'QY-1038,样例速运,SX2008,2026-11-30',
  'QY-1045,样例速运,SX2011,2026-12-08',
  'QY-1052,样例物流,WL152,2026-12-03',
  'QY-1058,,,2026-12-10',
].join('\n');

export const sampleEvents = [
  eventHeader,
  'QY-1038,2026-11-28 14:20,已揽收,华北集货场',
  'QY-1038,2026-12-01 08:15,运输中,石家庄中转',
  'QY-1045,2026-12-03 16:12,运输中,苏州站已发出',
  'QY-1052,2026-12-03 11:40,已签收,收货岗登记',
].join('\n');
