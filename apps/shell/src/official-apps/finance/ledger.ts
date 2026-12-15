import { readCsv, requiredColumns } from '../tabular-import/csv';

export const expectedHeader = '订单号,应收金额';
export const receivedHeader = '回款号,订单号,实收金额';
export const resolutionOptions = ['待复核', '已确认', '待补录'] as const;

type Expected = { order: string; amount: number; line: number };
type Receipt = { id: string; order: string; amount: number; line: number };
type LedgerStatus = '已对齐' | '少收' | '多收' | '未收' | '未关联';
export type Reconciliation = {
  key: string;
  order: string;
  status: LedgerStatus;
  expected: number | null;
  received: number;
  difference: number | null;
  expectedLine: number | null;
  receipts: Receipt[];
};
export type Resolution = { status: (typeof resolutionOptions)[number]; note: string };
export type Ledger = {
  version: 1;
  expectedCsv: string;
  receivedCsv: string;
  resolutions: Record<string, Resolution>;
};

export const newResolution: Resolution = { status: '待复核', note: '' };

function amountInCents(input: string, line: number, signed = false) {
  const match = /^(-?)(\d{1,9})(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!match || (!signed && match[1] === '-')) {
    throw new Error('第 ' + line + ' 行金额有误。请输入最多两位小数的人民币金额。');
  }
  const absolute = Number(match[2]) * 100 + Number((match[3] ?? '').padEnd(2, '0'));
  return match[1] === '-' ? -absolute : absolute;
}

export function renderAmount(cents: number) {
  const value = Math.abs(cents);
  const yuan = Math.floor(value / 100).toLocaleString('zh-CN');
  const decimals = String(value % 100).padStart(2, '0');
  return (cents < 0 ? '−' : '') + '¥' + yuan + '.' + decimals;
}

function uniqueIdentifier(value: string, label: string, line: number, seen: Set<string>) {
  if (!value || value.length > 80) throw new Error('第 ' + line + ' 行需要有效' + label + '。');
  if (seen.has(value)) throw new Error('第 ' + line + ' 行的' + label + '重复。');
  seen.add(value);
  return value;
}

export function readExpected(source: string): Expected[] {
  if (!source.trim()) return [];
  const table = readCsv(source);
  const [orderIndex = -1, amountIndex = -1] = requiredColumns(table, expectedHeader.split(','));
  const seen = new Set<string>();
  return table.rows.map(({ line, cells }) => ({
    order: uniqueIdentifier(cells[orderIndex]?.trim() ?? '', '订单号', line, seen),
    amount: amountInCents(cells[amountIndex] ?? '', line),
    line,
  }));
}

export function readReceived(source: string): Receipt[] {
  if (!source.trim()) return [];
  const table = readCsv(source);
  const [idIndex = -1, orderIndex = -1, amountIndex = -1] = requiredColumns(
    table,
    receivedHeader.split(','),
  );
  const seen = new Set<string>();
  return table.rows.map(({ line, cells }) => {
    const id = uniqueIdentifier(cells[idIndex]?.trim() ?? '', '回款号', line, seen);
    const order = cells[orderIndex]?.trim() ?? '';
    if (order.length > 80) throw new Error('第 ' + line + ' 行的订单号超过 80 字。');
    return { id, order, amount: amountInCents(cells[amountIndex] ?? '', line, true), line };
  });
}

function classify(difference: number, count: number): LedgerStatus {
  if (difference === 0) return '已对齐';
  if (difference > 0) return '多收';
  return count ? '少收' : '未收';
}

export function reconcile(expected: Expected[], received: Receipt[]): Reconciliation[] {
  const references = new Set(expected.map(({ order }) => order));
  const ledger = new Map<string, Receipt[]>();
  const unlinked: Reconciliation[] = [];
  for (const receipt of received) {
    if (!references.has(receipt.order)) {
      unlinked.push({
        key: 'receipt:' + receipt.id,
        order: receipt.order,
        status: '未关联',
        expected: null,
        received: receipt.amount,
        difference: null,
        expectedLine: null,
        receipts: [receipt],
      });
      continue;
    }
    const existing = ledger.get(receipt.order);
    if (existing) existing.push(receipt);
    else ledger.set(receipt.order, [receipt]);
  }
  return [
    ...expected.map(({ order, amount, line }) => {
      const receipts = ledger.get(order) ?? [];
      const received = receipts.reduce((sum, receipt) => sum + receipt.amount, 0);
      const difference = received - amount;
      return {
        key: 'order:' + order,
        order,
        status: classify(difference, receipts.length),
        expected: amount,
        received,
        difference,
        expectedLine: line,
        receipts,
      };
    }),
    ...unlinked,
  ];
}

export function resolutionOf(ledger: Ledger['resolutions'], key: string) {
  return (Object.hasOwn(ledger, key) ? ledger[key] : undefined) ?? newResolution;
}

function isResolution(data: unknown): data is Resolution {
  if (!data || typeof data !== 'object') return false;
  const item = data as Partial<Resolution>;
  return (
    resolutionOptions.some((status) => status === item.status) &&
    typeof item.note === 'string' &&
    item.note.length <= 300
  );
}

export function decodeLedger(data: Record<string, unknown>): Ledger {
  if (!Object.keys(data).length)
    return { version: 1, expectedCsv: '', receivedCsv: '', resolutions: {} };
  const { version, expectedCsv, receivedCsv, resolutions } = data;
  if (
    version !== 1 ||
    typeof expectedCsv !== 'string' ||
    typeof receivedCsv !== 'string' ||
    !resolutions ||
    typeof resolutions !== 'object' ||
    Array.isArray(resolutions)
  )
    throw new Error('无法读取对账工作台。');
  const keys = new Set(
    reconcile(readExpected(expectedCsv), readReceived(receivedCsv)).map(({ key }) => key),
  );
  const entries = Object.entries(resolutions).filter(([key]) => keys.has(key));
  if (!entries.every((entry): entry is [string, Resolution] => isResolution(entry[1]))) {
    throw new Error('复核记录格式有误。');
  }
  return { version, expectedCsv, receivedCsv, resolutions: Object.fromEntries(entries) };
}

export function report(rows: Reconciliation[], resolutions: Ledger['resolutions']) {
  const data: (string | number)[][] = [
    [
      '记录类型',
      '订单号',
      '差异状态',
      '应收金额',
      '实收金额',
      '差额',
      '应收 CSV 行',
      '回款号',
      '分笔金额',
      '回款 CSV 行',
      '复核状态',
      '复核记录',
    ],
  ];
  for (const row of rows) {
    const resolution = Object.hasOwn(resolutions, row.key) ? resolutions[row.key] : undefined;
    data.push([
      '对账',
      row.order,
      row.status,
      row.expected === null ? '' : row.expected / 100,
      row.received / 100,
      row.difference === null ? '' : row.difference / 100,
      row.expectedLine ?? '',
      '',
      '',
      '',
      resolution?.status ?? '',
      resolution?.note ?? '',
    ]);
    for (const receipt of row.receipts) {
      data.push([
        '回款',
        receipt.order,
        '',
        '',
        '',
        '',
        '',
        receipt.id,
        receipt.amount / 100,
        receipt.line,
        '',
        '',
      ]);
    }
  }
  return data;
}

export const sampleExpected = [
  expectedHeader,
  'DE-1347,1650.30',
  'DE-1352,980.00',
  'DE-1358,2200',
  'DE-1374,325.00',
].join('\n');
export const sampleReceived = [
  receivedHeader,
  'B-824,DE-1347,800.10',
  'B-825,DE-1347,850.20',
  'B-826,DE-1352,930.00',
  'B-827,DE-1358,2250',
  'B-828,,75.50',
].join('\n');
