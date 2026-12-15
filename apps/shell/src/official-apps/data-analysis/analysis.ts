import { readCsv, type CsvRow, type CsvTable } from '../tabular-import/csv';

export const operations = [
  { id: 'sum', name: '求和' },
  { id: 'average', name: '平均值' },
  { id: 'count', name: '行数' },
] as const;

export type Definition = {
  operation: (typeof operations)[number]['id'];
  valueColumn: string;
  groupColumn: string;
  direction: 'above' | 'below';
  threshold: string;
};

export type Analysis = { version: 1; source: string; note: string; definition: Definition };
export type Group = {
  key: string;
  label: string;
  value: number | null;
  anomaly: boolean | null;
  valid: number;
  rows: CsvRow[];
};
type Result = { groups: Group[]; omitted: CsvRow[]; definition: Definition };
const emptyDefinition: Definition = {
  operation: 'count',
  valueColumn: '',
  groupColumn: '',
  direction: 'above',
  threshold: '',
};

type Decimal = { coefficient: bigint; exponent: number };
const zero: Decimal = { coefficient: 0n, exponent: 0 };
const one: Decimal = { coefficient: 1n, exponent: 0 };
const numberPattern = /^([+-]?)(?:(\d+)(?:\.(\d{0,12}))?|\.(\d{1,12}))(?:e([+-]?\d{1,3}))?$/i;

function parseDecimal(raw: string) {
  const text = raw.trim();
  const match = numberPattern.exec(text);
  if (!match) return null;
  const number = Number(text);
  if (!Number.isFinite(number) || Math.abs(number) > 1e12) return null;
  const [, sign, whole = '', decimal, decimalOnly, power = '0'] = match;
  const fraction = decimal ?? decimalOnly ?? '';
  const digits = (whole + fraction).replace(/^0+/, '') || '0';
  return {
    number,
    coefficient: BigInt(sign === '-' ? '-' + digits : digits),
    exponent: Number(power) - fraction.length,
  };
}

export function parseMetricNumber(raw: string) {
  return parseDecimal(raw)?.number ?? null;
}

function alignDecimals(left: Decimal, right: Decimal) {
  const exponent = Math.min(left.exponent, right.exponent);
  return {
    left: left.coefficient * 10n ** BigInt(left.exponent - exponent),
    right: right.coefficient * 10n ** BigInt(right.exponent - exponent),
    exponent,
  };
}

export function defaultDefinition(table: CsvTable): Definition {
  const numeric = table.headers.findIndex((_, index) =>
    table.rows.some(({ cells }) => parseMetricNumber(cells[index] ?? '') !== null),
  );
  const groupColumn = table.headers.find((_, index) => index !== numeric) ?? '';
  return {
    ...emptyDefinition,
    operation: numeric < 0 ? 'count' : 'sum',
    valueColumn: table.headers[numeric] ?? '',
    groupColumn,
  };
}

export function analyze(table: CsvTable, definition: Definition): Result {
  const groupIndex = table.headers.indexOf(definition.groupColumn);
  const metricIndex = table.headers.indexOf(definition.valueColumn);
  const threshold = parseDecimal(definition.threshold);
  const groups = new Map<string, { rows: CsvRow[]; sum: Decimal; valid: number }>();
  const omitted: CsvRow[] = [];
  for (const row of table.rows) {
    const key = groupIndex < 0 ? '全部' : (row.cells[groupIndex] ?? '').trim();
    const group = groups.get(key) ?? { rows: [], sum: zero, valid: 0 };
    group.rows.push(row);
    const value =
      definition.operation === 'count' ? one : parseDecimal(row.cells[metricIndex] ?? '');
    if (value === null) omitted.push(row);
    else {
      group.valid += 1;
      const totals = alignDecimals(group.sum, value);
      group.sum = { coefficient: totals.left + totals.right, exponent: totals.exponent };
    }
    groups.set(key, group);
  }
  return {
    definition,
    omitted,
    groups: Array.from(groups, ([key, { rows, valid, sum }]) => {
      const divisor = definition.operation === 'average' ? valid : 1;
      const value = valid ? Number(`${sum.coefficient}e${sum.exponent}`) / divisor : null;
      let anomaly: boolean | null = null;
      if (valid && threshold) {
        // Compare the sum to threshold × count for averages, without rounding the quotient.
        const amounts = alignDecimals(sum, threshold);
        const limit = amounts.right * BigInt(divisor);
        anomaly = definition.direction === 'below' ? amounts.left < limit : amounts.left > limit;
      }
      return { key, label: key || '空白分组', value, anomaly, valid, rows };
    }),
  };
}

function decodeDefinition(value: unknown, table?: CsvTable): Definition {
  if (!value || typeof value !== 'object') throw new Error('指标定义缺失。');
  const { operation, valueColumn, groupColumn, direction, threshold } =
    value as Partial<Definition>;
  if (
    (operation !== 'count' && operation !== 'sum' && operation !== 'average') ||
    typeof valueColumn !== 'string' ||
    typeof groupColumn !== 'string' ||
    (direction !== 'above' && direction !== 'below') ||
    typeof threshold !== 'string' ||
    threshold.length > 48 ||
    (threshold.trim() && parseMetricNumber(threshold) === null)
  )
    throw new Error('请核对指标和异常阈值。');
  if (
    (valueColumn && !table?.headers.includes(valueColumn)) ||
    (operation !== 'count' && !valueColumn) ||
    (groupColumn && !table?.headers.includes(groupColumn))
  )
    throw new Error('指标或分组字段不在当前表格中。');
  return { operation, valueColumn, groupColumn, direction, threshold };
}

export function decodeAnalysis(value: Record<string, unknown>): Analysis {
  if (!Object.keys(value).length)
    return { version: 1, source: '', note: '', definition: emptyDefinition };
  const { version, source, note, definition } = value;
  if (
    version !== 1 ||
    typeof source !== 'string' ||
    typeof note !== 'string' ||
    note.length > 2000
  ) {
    throw new Error('无法读取已保存的分析。');
  }
  return {
    version,
    source,
    note,
    definition: decodeDefinition(definition, source ? readCsv(source) : undefined),
  };
}

export function buildReport(table: CsvTable, result: Result, note: string) {
  const { groups, omitted, definition } = result;
  const threshold = definition.threshold.trim();
  const omittedLines = new Set(omitted.map(({ line }) => line));
  const output: (string | number)[][] = [
    [
      '指标定义',
      operations.find(({ id }) => id === definition.operation)?.name ?? '',
      definition.valueColumn,
      definition.groupColumn,
    ],
    ['异常阈值', threshold ? (definition.direction === 'below' ? '低于' : '高于') : '', threshold],
    ['分析说明', note],
    [],
    ['分组汇总', '结果', '参与计算的行数', '来源总行数', '异常'],
    ...groups.map((group) => [
      group.label,
      group.value ?? '',
      group.valid,
      group.rows.length,
      group.anomaly === null ? '未判定' : group.anomaly ? '是' : '否',
    ]),
    [],
    ['来源明细', '原文件行', '参与计算', ...table.headers],
  ];
  for (const group of groups) {
    for (const row of group.rows) {
      output.push([group.label, row.line, omittedLines.has(row.line) ? '否' : '是', ...row.cells]);
    }
  }
  return output;
}

export const sampleData = [
  '区域,日期,完成单数,门店',
  '华北,2026-12-01,60,北京一店',
  '华北,2026-12-02,82,北京二店',
  '华北,2026-12-03,未录,天津一店',
  '华南,2026-12-01,20,南山一店',
  '华南,2026-12-03,29,海珠一店',
  '华西,2026-12-02,53,城西一店',
].join('\n');
