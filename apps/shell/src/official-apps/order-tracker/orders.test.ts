import { expect, it } from 'vitest';
import {
  inspectOrders,
  readEvents,
  readOrders,
  replaceOrderEvidence,
  type OrderDesk,
} from './orders';

const ordersCsv = [
  '订单号,承运商,运单号,承诺日期',
  'A,快递甲,T1,2026-12-01',
  'B,快递乙,T2,2026-12-20',
  'C,,,',
  'D,快递甲,T4,2026-12-01',
].join('\n');
const eventsCsv = [
  '订单号,时间,状态,轨迹说明',
  'A,2026-11-28 09:00,运输中,北京发出',
  'A,2026-12-02 13:30,运输中,"天津,中转"',
  'B,2026-11-30,运输中,上海转运',
  'D,2026-12-03,已签收,收货人收到',
  'X,2026-12-04,运输中,尚未关联',
].join('\n');

it('flags active delay, stale movement, missing data and late delivery and keeps each tracking event', () => {
  const result = inspectOrders(readOrders(ordersCsv), readEvents(eventsCsv), '2026-12-05');
  expect(result.reviews.map(({ order, issues }) => [order.id, issues])).toEqual([
    ['A', ['逾期未签收', '轨迹停滞']],
    ['B', ['轨迹停滞']],
    ['C', ['缺少物流资料']],
    ['D', ['逾期签收']],
  ]);
  expect(result.reviews[0]?.events.map(({ note, line }) => [note, line])).toEqual([
    ['天津,中转', 3],
    ['北京发出', 2],
  ]);
  expect(result.unlinked.map(({ id }) => id)).toEqual(['X']);
});

it('rejects an impossible date and duplicate order ids before replacing a dataset', () => {
  expect(() => readOrders('订单号,承运商,运单号,承诺日期\nA,快递,T,2026-02-30')).toThrow(/第 2 行/);
  expect(() => readOrders(ordersCsv + '\nA,快递,T5,2026-12-07')).toThrow(/第 6 行.*重复/);
});

it('breaks equivalent timestamps by source order and recognizes exact delivery aliases', () => {
  const tracking = readEvents(
    '订单号,时间,状态,轨迹说明\n' +
      'D,2026-12-03 11:40:00,运输中,旧状态\n' +
      'D,2026-12-03T11:40,签收,新状态',
  );
  const review = inspectOrders(
    readOrders(ordersCsv).filter(({ id }) => id === 'D'),
    tracking,
    '2026-12-05',
  ).reviews[0];
  expect(review?.events[0]).toMatchObject({ at: '2026-12-03T11:40', status: '签收', line: 3 });
  expect(review?.issues).toEqual(['逾期签收']);
});

it('reopens an order when a future anomaly becomes visible or the carrier record changes', () => {
  const draft: OrderDesk = {
    version: 1,
    ordersCsv,
    eventsCsv: eventsCsv + '\nA,2026-12-06,派送失败,需补充电话',
    asOf: '2026-12-05',
    followups: { A: { owner: '值班组', note: '已核对停滞', resolved: true } },
  };
  expect(replaceOrderEvidence(draft, { asOf: '2026-12-06' }).followups.A).toEqual({
    owner: '值班组',
    note: '已核对停滞',
    resolved: false,
  });
  expect(
    replaceOrderEvidence(draft, { ordersCsv: ordersCsv.replace('快递甲,T1', '快递乙,T5') })
      .followups.A?.resolved,
  ).toBe(false);
});
