import { expect, it } from 'vitest';
import { readExpected, readReceived, reconcile, report } from './ledger';

const expected = '订单号,应收金额\nA,0.30\nB,1.00\nC,2.00\nD,1.00';
const receipts = [
  '回款号,订单号,实收金额',
  'R1,A,0.10',
  'R2,A,0.20',
  'R3,B,0.90',
  'R4,C,3.00',
  'R5,C,-0.50',
  'R6,,0.80',
].join('\n');

it('nets refunds, reconciles split cents precisely and never merges unmatched receipt rows', () => {
  const rows = reconcile(readExpected(expected), readReceived(receipts));
  expect(
    rows.map(({ key, status, received, difference }) => [key, status, received, difference]),
  ).toEqual([
    ['order:A', '已对齐', 30, 0],
    ['order:B', '少收', 90, -10],
    ['order:C', '多收', 250, 50],
    ['order:D', '未收', 0, -100],
    ['receipt:R6', '未关联', 80, null],
  ]);
  expect(rows[0]?.receipts.map(({ id, line }) => [id, line])).toEqual([
    ['R1', 2],
    ['R2', 3],
  ]);
});

it('rejects extra decimal places and duplicate receipts instead of overstating the total', () => {
  expect(() => readReceived('回款号,订单号,实收金额\nR1,A,0.001')).toThrow(/第 2 行/);
  expect(() => readReceived(receipts + '\nR2,A,1')).toThrow(/第 8 行.*重复/);
});

it('exports summary totals once and retains individual movement evidence and reviewer notes', () => {
  const rows = reconcile(readExpected(expected), readReceived(receipts));
  const data = report(rows, { 'order:B': { status: '待复核', note: '确认第二笔' } });
  expect(data[1]).toEqual(['对账', 'A', '已对齐', 0.3, 0.3, 0, 2, '', '', '', '', '']);
  expect(data[2]).toEqual(['回款', 'A', '', '', '', '', '', 'R1', 0.1, 2, '', '']);
  expect(data.find((row) => row[0] === '对账' && row[1] === 'B')?.slice(-2)).toEqual([
    '待复核',
    '确认第二笔',
  ]);
});
