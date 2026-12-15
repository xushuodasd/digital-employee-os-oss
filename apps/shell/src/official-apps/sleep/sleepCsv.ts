import {
  MAX_SESSION_MINUTES,
  MAX_SESSIONS,
  MAX_SOURCE_LENGTH,
  SIMULATOR_SOURCE,
  combineLocal,
  dateToEpochDay,
  localDateTimeText,
  parseDateText,
  splitLocal,
  type SessionInput,
} from './sleep';

export const MAX_CSV_BYTES = 256 * 1024;
const MAX_REPORTED_ISSUES = 40;
const BOM = String.fromCharCode(0xfeff);
const CR = String.fromCharCode(13);
const LF = String.fromCharCode(10);

export type SleepCsvIssue = { line: number; message: string };

export type SleepCsvResult =
  | { ok: true; sessions: SessionInput[]; rowCount: number; ignoredColumns: string[] }
  | { ok: false; issues: SleepCsvIssue[]; issueCount: number };

type CsvRecord = { line: number; fields: string[] };

class CsvFormatError extends Error {
  constructor(
    readonly line: number,
    message: string,
  ) {
    super(message);
  }
}

class IssueList {
  private readonly items: SleepCsvIssue[] = [];
  private total = 0;

  add(line: number, message: string) {
    this.total += 1;
    if (this.items.length < MAX_REPORTED_ISSUES) this.items.push({ line, message });
  }

  get count() {
    return this.total;
  }

  get issues() {
    return this.items;
  }
}

function failure(issues: SleepCsvIssue[], issueCount = issues.length): SleepCsvResult {
  return { ok: false, issues, issueCount };
}

function parseCsvRecords(text: string): CsvRecord[] {
  const records: CsvRecord[] = [];
  let row: string[] = [];
  let cell = '';
  let quote: 'open' | 'closed' | null = null;
  let line = 1;
  let rowLine = 1;

  function finishCell() {
    row.push(cell);
    cell = '';
    quote = null;
  }

  function finishRow() {
    finishCell();
    if (row.some((value) => value.trim() !== '')) records.push({ line: rowLine, fields: row });
    row = [];
    line += 1;
    rowLine = line;
  }

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? '';
    if (quote === 'open') {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quote = 'closed';
        }
      } else {
        cell += char;
        if (char === '\n') line += 1;
      }
    } else if (char === ',') {
      finishCell();
    } else if (char === '\n') {
      finishRow();
    } else if (char === '"' && quote === null && cell === '') {
      quote = 'open';
    } else if (char === '"' || quote === 'closed') {
      throw new CsvFormatError(line, '引号格式错误。');
    } else {
      cell += char;
    }
  }

  if (quote === 'open') throw new CsvFormatError(rowLine, '引号未闭合。');
  if (cell !== '' || row.length || quote === 'closed') {
    finishCell();
    if (row.some((value) => value.trim() !== '')) records.push({ line: rowLine, fields: row });
  }
  return records;
}

const FIELDS = [
  'date',
  'start',
  'end',
  'source',
  'asleepMinutes',
  'deepMinutes',
  'remMinutes',
  'lightMinutes',
  'awakeMinutes',
  'efficiencyPercent',
] as const;

type Field = (typeof FIELDS)[number];
type MetricField = Exclude<Field, 'date' | 'start' | 'end' | 'source'>;

const FIELD_LABELS: Record<Field, string> = {
  date: '日期',
  start: '开始时间',
  end: '结束时间',
  source: '设备来源',
  asleepMinutes: '睡眠分钟',
  deepMinutes: '深睡分钟',
  remMinutes: 'REM 分钟',
  lightMinutes: '浅睡分钟',
  awakeMinutes: '清醒分钟',
  efficiencyPercent: '睡眠效率',
};

const FIELD_ALIASES: Record<Field, readonly string[]> = {
  date: ['date', 'day', 'sleep_date', '入睡日期', '睡眠日期', '记录日期', '日期'],
  start: [
    'start',
    'start_time',
    'sleep_start',
    'sleep_start_time',
    'bedtime',
    '入睡时间',
    '开始时间',
    '入睡时刻',
  ],
  end: [
    'end',
    'end_time',
    'sleep_end',
    'sleep_end_time',
    'wake',
    'wake_time',
    'wakeup_time',
    '起床时间',
    '结束时间',
    '醒来时间',
  ],
  source: [
    'source',
    'device',
    'device_name',
    'device_source',
    'tracker',
    '设备',
    '设备名称',
    '设备来源',
    '来源',
  ],
  asleepMinutes: [
    'asleep_minutes',
    'asleep',
    'total_sleep_minutes',
    'sleep_minutes',
    'total_sleep',
    '睡眠分钟',
    '总睡眠分钟',
    '睡眠时长分钟',
  ],
  deepMinutes: [
    'deep_minutes',
    'deep',
    'deep_sleep_minutes',
    'deep_sleep',
    '深睡分钟',
    '深睡时长分钟',
  ],
  remMinutes: [
    'rem_minutes',
    'rem',
    'rem_sleep_minutes',
    'rapid_eye_movement_minutes',
    '快速眼动分钟',
    'rem分钟',
  ],
  lightMinutes: ['light_minutes', 'light', 'light_sleep_minutes', '浅睡分钟', '浅睡时长分钟'],
  awakeMinutes: ['awake_minutes', 'awake', 'wake_minutes', '清醒分钟', '清醒时长分钟'],
  efficiencyPercent: [
    'efficiency_percent',
    'efficiency',
    'efficiency_pct',
    'efficiency_percentage',
    'sleep_efficiency',
    '睡眠效率',
    '效率百分比',
    '效率',
  ],
};

const REQUIRED_FIELDS: readonly Field[] = ['start', 'end', 'source'];

const METRIC_SPECS: ReadonlyArray<{
  field: MetricField;
  label: string;
  kind: 'minutes' | 'percent';
}> = [
  { field: 'asleepMinutes', label: '睡眠分钟', kind: 'minutes' },
  { field: 'deepMinutes', label: '深睡分钟', kind: 'minutes' },
  { field: 'remMinutes', label: 'REM 分钟', kind: 'minutes' },
  { field: 'lightMinutes', label: '浅睡分钟', kind: 'minutes' },
  { field: 'awakeMinutes', label: '清醒分钟', kind: 'minutes' },
  { field: 'efficiencyPercent', label: '睡眠效率', kind: 'percent' },
];

function normalizeHeading(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s\-–—]+/g, '_')
    .replace(/[（）()%％]/g, '')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
}

const ALIAS_TO_FIELD = new Map<string, Field>();
for (const field of FIELDS) {
  for (const alias of FIELD_ALIASES[field]) {
    ALIAS_TO_FIELD.set(normalizeHeading(alias), field);
  }
}

function cellAt(fields: string[], index: number | undefined): string {
  if (index === undefined) return '';
  return fields[index] ?? '';
}

const UNKNOWN_VALUES = new Set([
  '',
  '-',
  '--',
  '—',
  '–',
  'na',
  'n/a',
  '#n/a',
  'null',
  'none',
  'unknown',
  '未知',
  '未记录',
  '未测',
  '无',
]);

function isUnknown(value: string): boolean {
  return UNKNOWN_VALUES.has(value.trim().toLowerCase());
}

type MetricResult = { ok: true; value: number | null } | { ok: false; message: string };

function parseMetric(value: string, label: string, kind: 'minutes' | 'percent'): MetricResult {
  if (isUnknown(value)) return { ok: true, value: null };
  const text = value.trim();
  if (kind === 'minutes') {
    if (/^\d{1,4}$/.test(text)) {
      const minutes = Number(text);
      if (minutes <= MAX_SESSION_MINUTES) return { ok: true, value: minutes };
    }
    return {
      ok: false,
      message: `${label}须为 0 至 ${MAX_SESSION_MINUTES} 的整数分钟，或留空表示未记录。`,
    };
  }
  if (/^\d{1,3}(?:\.\d)?$/.test(text)) {
    const percent = Number(text);
    if (percent >= 0 && percent <= 100) return { ok: true, value: percent };
  }
  return {
    ok: false,
    message: `${label}须为 0 至 100 的数字（最多一位小数，不带 %），或留空表示未记录。`,
  };
}

const CLOCK_INPUT = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const DATE_TIME_INPUT = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const TIME_ZONE_INPUT = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})$/i;

function parseClockInput(value: string): number | null {
  const match = CLOCK_INPUT.exec(value);
  if (!match) return null;
  const hour = Number(match[1] ?? -1);
  const minute = Number(match[2] ?? -1);
  const second = Number(match[3] ?? 0);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return null;
  }
  return hour * 60 + minute;
}

function parseDateTimeInput(value: string): number | null {
  const match = DATE_TIME_INPUT.exec(value);
  if (!match) return null;
  const date = parseDateText(`${match[1] ?? ''}-${match[2] ?? ''}-${match[3] ?? ''}`);
  if (!date) return null;
  const hour = Number(match[4] ?? -1);
  const minute = Number(match[5] ?? -1);
  const second = Number(match[6] ?? 0);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return null;
  }
  return combineLocal(date, hour * 60 + minute);
}

export type SleepWindow =
  | { ok: true; date: string; start: string; end: string; durationMinutes: number }
  | { ok: false; message: string };

function finishWindow(startEpoch: number, endEpoch: number): SleepWindow {
  const duration = endEpoch - startEpoch;
  if (duration <= 0) return { ok: false, message: '结束时间须晚于开始时间。' };
  if (duration > MAX_SESSION_MINUTES) {
    return { ok: false, message: `单条记录不得超过 ${MAX_SESSION_MINUTES / 60} 小时。` };
  }
  const startParts = splitLocal(startEpoch);
  const endParts = splitLocal(endEpoch);
  if (!parseDateText(startParts.date) || !parseDateText(endParts.date)) {
    return { ok: false, message: '日期须在 2000-01-01 至 2100-12-31 之间。' };
  }
  return {
    ok: true,
    date: endParts.date,
    start: localDateTimeText(startParts.date, startParts.minutes),
    end: localDateTimeText(endParts.date, endParts.minutes),
    durationMinutes: duration,
  };
}

/**
 * Resolves a CSV row to a local session. `date` is the wake date. Clock-only
 * times roll back to the previous day when the start is later than the end.
 */
export function resolveSessionWindow(
  dateText: string,
  startText: string,
  endText: string,
): SleepWindow {
  const startForm = DATE_TIME_INPUT.test(startText)
    ? 'datetime'
    : CLOCK_INPUT.test(startText)
      ? 'clock'
      : 'invalid';
  const endForm = DATE_TIME_INPUT.test(endText)
    ? 'datetime'
    : CLOCK_INPUT.test(endText)
      ? 'clock'
      : 'invalid';

  if (startForm === 'invalid' || endForm === 'invalid') {
    if (TIME_ZONE_INPUT.test(startText) || TIME_ZONE_INPUT.test(endText)) {
      return { ok: false, message: '不支持带时区的日期时间，请改用本地日期时间。' };
    }
    return {
      ok: false,
      message: '开始与结束时间须使用 HH:mm 或 YYYY-MM-DDTHH:mm 格式。',
    };
  }
  if (startForm !== endForm) {
    return {
      ok: false,
      message: '开始与结束须使用同一种时间格式（都为时分，或都为日期时间）。',
    };
  }

  if (startForm === 'datetime') {
    const expectedDate = dateText ? parseDateText(dateText) : null;
    if (dateText && !expectedDate) {
      return { ok: false, message: '日期须为 2000-01-01 至 2100-12-31 的有效日期。' };
    }
    const startEpoch = parseDateTimeInput(startText);
    const endEpoch = parseDateTimeInput(endText);
    if (startEpoch === null || endEpoch === null) {
      return { ok: false, message: '开始或结束日期时间无效。' };
    }
    const endDate = splitLocal(endEpoch).date;
    if (expectedDate && expectedDate !== endDate) {
      return { ok: false, message: `date 须填写起床日 ${endDate}。` };
    }
    return finishWindow(startEpoch, endEpoch);
  }

  if (!dateText) {
    return { ok: false, message: '仅填写时分时，需要 date 列并按起床日填写。' };
  }
  const date = parseDateText(dateText);
  if (!date) {
    return { ok: false, message: '日期须为 2000-01-01 至 2100-12-31 的有效日期。' };
  }
  const startMinutes = parseClockInput(startText);
  const endMinutes = parseClockInput(endText);
  if (startMinutes === null || endMinutes === null) {
    return { ok: false, message: '开始或结束时间无效。' };
  }
  if (startMinutes === endMinutes) {
    return { ok: false, message: '开始与结束时间不能相同。' };
  }
  const base = dateToEpochDay(date) * 24 * 60;
  const startEpoch = base + (startMinutes < endMinutes ? startMinutes : startMinutes - 24 * 60);
  const endEpoch = base + endMinutes;
  return finishWindow(startEpoch, endEpoch);
}

function mapHeaders(
  headers: string[],
  line: number,
  issues: IssueList,
): { fieldIndex: Map<Field, number>; ignoredColumns: string[] } {
  const fieldIndex = new Map<Field, number>();
  const ignoredColumns: string[] = [];
  const seenHeadings = new Set<string>();

  for (const [index, raw] of headers.entries()) {
    const name = raw.trim();
    if (!name) {
      issues.add(line, '表头包含空列名。');
      continue;
    }
    if (name.length > 80) {
      issues.add(line, `列名「${name.slice(0, 20)}…」超过 80 字。`);
      continue;
    }
    if (seenHeadings.has(name)) {
      issues.add(line, `列名「${name}」重复。`);
      continue;
    }
    seenHeadings.add(name);

    const field = ALIAS_TO_FIELD.get(normalizeHeading(name));
    if (!field) {
      ignoredColumns.push(name);
      continue;
    }
    if (fieldIndex.has(field)) {
      issues.add(line, `列「${name}」与「${FIELD_LABELS[field]}」列重复。`);
      continue;
    }
    fieldIndex.set(field, index);
  }

  for (const field of REQUIRED_FIELDS) {
    if (!fieldIndex.has(field)) {
      issues.add(line, `缺少「${FIELD_LABELS[field]}」列（${field}）。`);
    }
  }

  return { fieldIndex, ignoredColumns };
}

/**
 * Parses a device-style CSV. The import is all-or-nothing: any invalid row
 * returns issues and leaves the caller's existing records untouched.
 */
export function parseSleepCsv(raw: string): SleepCsvResult {
  const withoutBom = raw.startsWith(BOM) ? raw.slice(BOM.length) : raw;
  const text = withoutBom
    .split(CR + LF)
    .join(LF)
    .split(CR)
    .join(LF);
  if (!text.trim()) return failure([{ line: 1, message: '文件为空。' }]);
  if (new TextEncoder().encode(text).byteLength > MAX_CSV_BYTES) {
    return failure([
      { line: 1, message: `CSV 文件不能超过 ${MAX_CSV_BYTES / 1024} KiB，请拆分后导入。` },
    ]);
  }
  if (text.includes('\0')) {
    return failure([{ line: 1, message: '文件包含空字节，请另存为 UTF-8 CSV 后重试。' }]);
  }

  let records: CsvRecord[];
  try {
    records = parseCsvRecords(text);
  } catch (error) {
    if (error instanceof CsvFormatError) {
      return failure([{ line: error.line, message: error.message }]);
    }
    return failure([{ line: 1, message: '无法解析 CSV，请检查引号与换行。' }]);
  }

  if (!records.length) return failure([{ line: 1, message: '文件为空。' }]);
  const header = records[0];
  if (!header) return failure([{ line: 1, message: '文件为空。' }]);
  const dataRecords = records.slice(1);
  if (!dataRecords.length) {
    return failure([{ line: header.line, message: 'CSV 需要表头和至少一行数据。' }]);
  }
  if (dataRecords.length > MAX_SESSIONS) {
    return failure([
      { line: header.line, message: `单次最多导入 ${MAX_SESSIONS} 行记录，请拆分文件。` },
    ]);
  }

  const headerIssues = new IssueList();
  const { fieldIndex, ignoredColumns } = mapHeaders(header.fields, header.line, headerIssues);
  if (headerIssues.count) {
    return failure(headerIssues.issues, headerIssues.count);
  }

  const issues = new IssueList();
  const sessions: SessionInput[] = [];
  const seen = new Map<string, number>();

  for (const record of dataRecords) {
    if (record.fields.length !== header.fields.length) {
      issues.add(
        record.line,
        `列数与表头不一致（表头 ${header.fields.length} 列，本行 ${record.fields.length} 列）。`,
      );
      continue;
    }

    const get = (field: Field) => cellAt(record.fields, fieldIndex.get(field));
    const source = get('source').trim();
    const dateText = get('date').trim();
    const startText = get('start').trim();
    const endText = get('end').trim();
    let rowOk = true;

    if (!source) {
      issues.add(record.line, '设备来源不能为空。');
      rowOk = false;
    } else if (source.length > MAX_SOURCE_LENGTH) {
      issues.add(record.line, `设备来源最多 ${MAX_SOURCE_LENGTH} 字。`);
      rowOk = false;
    } else if (/[\u0000-\u001f]/.test(source)) {
      issues.add(record.line, '设备来源包含不可见字符。');
      rowOk = false;
    } else if (source === SIMULATOR_SOURCE) {
      issues.add(record.line, `「${SIMULATOR_SOURCE}」是应用保留的模拟来源，请使用设备名称。`);
      rowOk = false;
    }

    let window: SleepWindow | null = null;
    if (!startText || !endText) {
      issues.add(record.line, '开始时间和结束时间不能为空。');
      rowOk = false;
    } else {
      window = resolveSessionWindow(dateText, startText, endText);
      if (!window.ok) {
        issues.add(record.line, window.message);
        rowOk = false;
      }
    }

    const metrics: Record<MetricField, number | null> = {
      asleepMinutes: null,
      deepMinutes: null,
      remMinutes: null,
      lightMinutes: null,
      awakeMinutes: null,
      efficiencyPercent: null,
    };
    for (const spec of METRIC_SPECS) {
      const result = parseMetric(get(spec.field), spec.label, spec.kind);
      if (!result.ok) {
        issues.add(record.line, result.message);
        rowOk = false;
      } else {
        metrics[spec.field] = result.value;
      }
    }

    if (!rowOk || !window || !window.ok) continue;
    if (Object.values(metrics).every((value) => value === null)) {
      issues.add(record.line, '至少填写一项睡眠指标，缺失项可留空。');
      continue;
    }

    const key = JSON.stringify([source, window.date]);
    const duplicateLine = seen.get(key);
    if (duplicateLine !== undefined) {
      issues.add(record.line, `与第 ${duplicateLine} 行的来源和日期重复。`);
      continue;
    }
    seen.set(key, record.line);

    sessions.push({
      date: window.date,
      start: window.start,
      end: window.end,
      asleepMinutes: metrics.asleepMinutes,
      deepMinutes: metrics.deepMinutes,
      remMinutes: metrics.remMinutes,
      lightMinutes: metrics.lightMinutes,
      awakeMinutes: metrics.awakeMinutes,
      efficiencyPercent: metrics.efficiencyPercent,
      source,
    });
  }

  if (issues.count) return failure(issues.issues, issues.count);
  if (!sessions.length) {
    return failure([{ line: header.line, message: '没有可导入的数据行。' }]);
  }

  return {
    ok: true,
    sessions,
    rowCount: dataRecords.length,
    ignoredColumns,
  };
}

/** Reads a local CSV as strict UTF-8. Nothing is sent across the network. */
export function readSleepCsvFile(file: File): Promise<string> {
  if (file.size > MAX_CSV_BYTES) {
    return Promise.reject(
      new Error(`CSV 文件不能超过 ${MAX_CSV_BYTES / 1024} KiB，请拆分后导入。`),
    );
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('无法读取文件，请重试。'));
    reader.onload = () => {
      const result = reader.result;
      if (!(result instanceof ArrayBuffer)) {
        reject(new Error('无法读取文件内容。'));
        return;
      }
      try {
        resolve(new TextDecoder('utf-8', { fatal: true }).decode(result));
      } catch {
        reject(new Error('文件不是 UTF-8 文本，请另存为 UTF-8 CSV 后重试。'));
      }
    };
    reader.readAsArrayBuffer(file);
  });
}
