import { isoDate, record } from '../text-evidence/source';

export const AD_STATE_VERSION = 1;
export const MAX_ROWS = 1200;
export const MAX_SOURCE_CHARS = 20_000;
export const MAX_SOURCE_BYTES = 200 * 1024;
export const MAX_SOURCE_NAME = 100;
export const MAX_TITLE = 120;
export const MAX_NAME = 60;
export const MAX_NOTE = 120;
export const MAX_OWNER = 40;
export const MAX_REVIEW_TEXT = 240;
export const MAX_EDITS = 20;
export const MAX_REVIEWS = 100;
export const MAX_MONEY_CENTS = 100_000_000_000;
export const MAX_COUNT = 1_000_000_000_000;
export const MIN_PERCENT_BP = -10_000;
export const MAX_PERCENT_BP = 50_000;
export const MAX_PAYLOAD_BYTES = 240_000;

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const integerFormat = new Intl.NumberFormat('zh-CN');

export type DateWindow = { start: string; end: string };

export type AdRow = {
  id: string;
  date: string;
  campaign: string;
  material: string;
  spendCents: number;
  impressions: number;
  clicks: number;
  orders: number;
  revenueCents: number;
};

export type PlannedEdit = {
  id: string;
  campaign: string;
  mode: 'amount' | 'percent';
  amountCents: number;
  percentBasisPoints: number;
  note: string;
};

export type PlannedEditDraft = {
  id: string;
  campaign: string;
  mode: 'amount' | 'percent';
  value: string;
  note: string;
};

export type ReviewItem = {
  id: string;
  title: string;
  detail: string;
  owner: string;
  status: 'pending' | 'done';
  origin: 'auto' | 'manual';
  suggestionKey: string;
};

export type AdOperations = {
  version: 1;
  title: string;
  sourceName: string;
  sourceText: string;
  importedAt: string;
  rows: AdRow[];
  current: DateWindow;
  baseline: DateWindow;
  edits: PlannedEdit[];
  reviews: ReviewItem[];
};

export type AdOperationsDraft = Omit<AdOperations, 'edits'> & {
  /** The source text that produced `rows`; edits must be applied before saving. */
  appliedSourceText: string;
  edits: PlannedEditDraft[];
};

export type ImportIssue = { line: number; message: string };

export type ImportResult = {
  ok: boolean;
  rows: AdRow[];
  total: number;
  issues: ImportIssue[];
};

export type MetricKind = 'money' | 'count' | 'percent' | 'ratio';

export function emptyAdOperations(): AdOperations {
  return {
    version: AD_STATE_VERSION,
    title: '本周投放复盘',
    sourceName: '',
    sourceText: '',
    importedAt: '',
    rows: [],
    current: { start: '', end: '' },
    baseline: { start: '', end: '' },
    edits: [],
    reviews: [],
  };
}

export function formatMoney(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const absolute = Math.abs(cents);
  const yuan = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, '0');
  return `${sign}¥${integerFormat.format(yuan)}.${fraction}`;
}

export function formatSignedMoney(cents: number): string {
  return cents > 0 ? `+${formatMoney(cents)}` : formatMoney(cents);
}

export function formatCount(value: number): string {
  return integerFormat.format(value);
}

export function formatSignedCount(value: number): string {
  return value > 0 ? `+${formatCount(value)}` : formatCount(value);
}

export function formatPercentRatio(ratio: number | null): string {
  return ratio === null ? '—' : `${(ratio * 100).toFixed(2)}%`;
}

export function formatRoas(ratio: number | null): string {
  return ratio === null ? '—' : `${ratio.toFixed(2)}x`;
}

export function formatSignedPercent(value: number): string {
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
}

export function formatMetricValue(kind: MetricKind, value: number | null): string {
  if (value === null) return '—';
  if (kind === 'money') return formatMoney(value);
  if (kind === 'count') return formatCount(value);
  if (kind === 'percent') return formatPercentRatio(value);
  return formatRoas(value);
}

export function metricChangeText(
  kind: MetricKind,
  current: number | null,
  baseline: number | null,
): string {
  if (current === null || baseline === null) return '无法比较（分母为 0）';
  if (kind === 'money' || kind === 'count') {
    const delta = current - baseline;
    if (delta === 0) return '与对比期持平';
    const amount = kind === 'money' ? formatMoney(Math.abs(delta)) : formatCount(Math.abs(delta));
    const percent = baseline === 0 ? '对比期无数据' : formatSignedPercent((delta / baseline) * 100);
    return `${delta > 0 ? '增加' : '减少'} ${amount}（${percent}）`;
  }
  if (kind === 'percent') {
    const delta = (current - baseline) * 100;
    return Math.abs(delta) < 0.005
      ? '与对比期持平'
      : `${delta > 0 ? '+' : ''}${delta.toFixed(2)} 个百分点`;
  }
  const delta = current - baseline;
  return Math.abs(delta) < 0.005 ? '与对比期持平' : `${delta > 0 ? '+' : ''}${delta.toFixed(2)}x`;
}

export function formatBasisPoints(basisPoints: number): string {
  return (basisPoints / 100).toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

export function centsToInput(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const absolute = Math.abs(cents);
  return `${sign}${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, '0')}`;
}

export function parseMoneyInput(value: string): number | null {
  return parseMoney(value, false);
}

export function parseSignedMoneyInput(value: string): number | null {
  return parseMoney(value, true);
}

function parseMoney(value: string, signed: boolean): number | null {
  const clean = value.replace(/[,\s￥¥]/g, '');
  const pattern = signed ? /^[+-]?\d{1,12}(?:\.\d{1,2})?$/ : /^\d{1,12}(?:\.\d{1,2})?$/;
  if (!pattern.test(clean)) return null;
  const negative = clean.startsWith('-');
  const digits = clean.replace(/^[+-]/, '');
  const [whole, fraction = ''] = digits.split('.');
  if (whole === undefined) return null;
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents > MAX_MONEY_CENTS) return null;
  return negative ? -cents : cents;
}

export function parseCountInput(value: string): number | null {
  const clean = value.replace(/[,\s]/g, '');
  if (!/^\d{1,15}$/.test(clean)) return null;
  const count = Number(clean);
  return Number.isSafeInteger(count) && count <= MAX_COUNT ? count : null;
}

export function parsePercentInput(value: string): number | null {
  const clean = value.replace(/[%\s]/g, '');
  const match = /^([+-]?)(\d{1,3})(?:\.(\d{1,2}))?$/.exec(clean);
  if (!match || match[2] === undefined) return null;
  const sign = match[1] === '-' ? -1 : 1;
  const whole = Number(match[2]);
  const fraction = Number((match[3] ?? '').padEnd(2, '0'));
  const basisPoints = sign * (whole * 100 + fraction);
  return basisPoints >= MIN_PERCENT_BP && basisPoints <= MAX_PERCENT_BP ? basisPoints : null;
}

export function plannedDeltaCents(
  mode: PlannedEdit['mode'],
  amountCents: number,
  percentBasisPoints: number,
  spendCents: number,
): number {
  if (mode === 'amount') return amountCents;
  if (percentBasisPoints === -10_000) return -spendCents;
  if (percentBasisPoints === 10_000) return spendCents;
  return Math.round((spendCents / 10_000) * percentBasisPoints);
}

export function describePlannedEdit(
  edit: Pick<PlannedEdit, 'mode' | 'amountCents' | 'percentBasisPoints'>,
): string {
  if (edit.mode === 'amount') return `费用 ${formatSignedMoney(edit.amountCents)}`;
  const prefix = edit.percentBasisPoints > 0 ? '+' : '';
  return `费用 ${prefix}${formatBasisPoints(edit.percentBasisPoints)}%`;
}

export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function adDateRange(rows: AdRow[]): DateWindow | null {
  if (!rows.length) return null;
  let start = rows[0]!.date;
  let end = start;
  for (const row of rows) {
    if (row.date < start) start = row.date;
    if (row.date > end) end = row.date;
  }
  return { start, end };
}

export function defaultWindows(rows: AdRow[]): { current: DateWindow; baseline: DateWindow } {
  const range = adDateRange(rows);
  if (!range) {
    return {
      current: { start: '', end: '' },
      baseline: { start: '', end: '' },
    };
  }
  const currentStart = addDays(range.end, -6);
  const start = currentStart < range.start ? range.start : currentStart;
  const baselineEnd = addDays(start, -1);
  return {
    current: { start, end: range.end },
    baseline: { start: addDays(baselineEnd, -6), end: baselineEnd },
  };
}

export function windowRows(rows: AdRow[], window: DateWindow): AdRow[] {
  if (!isoDate(window.start) || !isoDate(window.end) || window.start > window.end) return [];
  return rows.filter((row) => row.date >= window.start && row.date <= window.end);
}

export function draftFromAdOperations(state: AdOperations): AdOperationsDraft {
  return {
    version: state.version,
    title: state.title,
    sourceName: state.sourceName,
    sourceText: state.sourceText,
    appliedSourceText: state.sourceText,
    importedAt: state.importedAt,
    rows: state.rows.map((row) => ({ ...row })),
    current: { ...state.current },
    baseline: { ...state.baseline },
    edits: state.edits.map((edit) => ({
      id: edit.id,
      campaign: edit.campaign,
      mode: edit.mode,
      value:
        edit.mode === 'amount'
          ? centsToInput(edit.amountCents)
          : formatBasisPoints(edit.percentBasisPoints),
      note: edit.note,
    })),
    reviews: state.reviews.map((item) => ({ ...item })),
  };
}

function text(value: unknown, max: number, required = false): value is string {
  return typeof value === 'string' && value.length <= max && (!required || value.trim().length > 0);
}

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function timestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 40 &&
    value.trim() === value &&
    !Number.isNaN(Date.parse(value))
  );
}

function windowValue(value: unknown, allowBlank: boolean): DateWindow | null {
  if (!record(value)) return null;
  const { start, end } = value;
  if (start === '' && end === '') return allowBlank ? { start: '', end: '' } : null;
  if (!isoDate(start) || !isoDate(end) || start > end) return null;
  return { start, end };
}

function isAdRow(value: unknown): value is AdRow {
  if (!record(value)) return false;
  return (
    typeof value.id === 'string' &&
    ID_PATTERN.test(value.id) &&
    isoDate(value.date) &&
    text(value.campaign, MAX_NAME, true) &&
    text(value.material, MAX_NAME, true) &&
    integer(value.spendCents, 0, MAX_MONEY_CENTS) &&
    integer(value.impressions, 0, MAX_COUNT) &&
    integer(value.clicks, 0, MAX_COUNT) &&
    integer(value.orders, 0, MAX_COUNT) &&
    integer(value.revenueCents, 0, MAX_MONEY_CENTS)
  );
}

function isPlannedEdit(value: unknown): value is PlannedEdit {
  if (!record(value)) return false;
  if (typeof value.id !== 'string' || !ID_PATTERN.test(value.id)) return false;
  if (!text(value.campaign, MAX_NAME, true) || !text(value.note, MAX_NOTE)) return false;
  if (value.mode === 'amount') {
    return (
      integer(value.amountCents, -MAX_MONEY_CENTS, MAX_MONEY_CENTS) &&
      value.amountCents !== 0 &&
      value.percentBasisPoints === 0
    );
  }
  if (value.mode === 'percent') {
    return (
      value.amountCents === 0 &&
      integer(value.percentBasisPoints, MIN_PERCENT_BP, MAX_PERCENT_BP) &&
      value.percentBasisPoints !== 0
    );
  }
  return false;
}

function isReviewItem(value: unknown): value is ReviewItem {
  if (!record(value)) return false;
  return (
    typeof value.id === 'string' &&
    ID_PATTERN.test(value.id) &&
    text(value.title, MAX_REVIEW_TEXT, true) &&
    text(value.detail, MAX_REVIEW_TEXT) &&
    text(value.owner, MAX_OWNER, true) &&
    (value.status === 'pending' || value.status === 'done') &&
    (value.origin === 'auto' || value.origin === 'manual') &&
    text(value.suggestionKey, 120) &&
    (value.origin === 'manual' ? value.suggestionKey === '' : value.suggestionKey !== '')
  );
}

function uniqueIds(items: Array<{ id: string }>): boolean {
  return new Set(items.map((item) => item.id)).size === items.length;
}

function decodeError(): never {
  throw new Error('无法读取已保存的投放复盘数据，请重新加载。');
}

export function decodeAdOperations(data: Record<string, unknown>): AdOperations {
  if (!Object.keys(data).length) return emptyAdOperations();
  if (data.version !== AD_STATE_VERSION) decodeError();

  const { title, sourceName, sourceText, importedAt, rows, current, baseline, edits, reviews } =
    data;
  if (!text(title, MAX_TITLE, true)) decodeError();
  if (!text(sourceName, MAX_SOURCE_NAME)) decodeError();
  if (!text(sourceText, MAX_SOURCE_CHARS)) decodeError();
  if (!text(importedAt, 40)) decodeError();
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) decodeError();
  if (!record(current) || !record(baseline)) decodeError();
  if (!Array.isArray(edits) || edits.length > MAX_EDITS) decodeError();
  if (!Array.isArray(reviews) || reviews.length > MAX_REVIEWS) decodeError();

  const rowList: AdRow[] = [];
  for (const value of rows) {
    if (!isAdRow(value)) decodeError();
    rowList.push({ ...value });
  }
  if (!uniqueIds(rowList)) decodeError();
  if (rowList.length > 0 && !sourceText.trim()) decodeError();

  const currentWindow = windowValue(current, rowList.length === 0);
  const baselineWindow = windowValue(baseline, rowList.length === 0);
  if (!currentWindow || !baselineWindow) decodeError();
  if (rowList.length > 0 && !timestamp(importedAt)) decodeError();
  if (importedAt !== '' && !timestamp(importedAt)) decodeError();

  const campaignNames = new Set(rowList.map((row) => row.campaign));
  const editList: PlannedEdit[] = [];
  for (const value of edits) {
    if (!isPlannedEdit(value)) decodeError();
    editList.push({ ...value });
  }
  if (new Set(editList.map((edit) => edit.campaign)).size !== editList.length) decodeError();
  if (editList.some((edit) => !campaignNames.has(edit.campaign))) decodeError();

  const currentSpend = new Map<string, number>();
  for (const row of windowRows(rowList, currentWindow)) {
    currentSpend.set(row.campaign, (currentSpend.get(row.campaign) ?? 0) + row.spendCents);
  }
  for (const edit of editList) {
    const spend = currentSpend.get(edit.campaign) ?? 0;
    const delta = plannedDeltaCents(edit.mode, edit.amountCents, edit.percentBasisPoints, spend);
    if (spend + delta < 0) decodeError();
  }

  const reviewList: ReviewItem[] = [];
  for (const value of reviews) {
    if (!isReviewItem(value)) decodeError();
    reviewList.push({ ...value });
  }
  if (!uniqueIds(reviewList)) decodeError();
  const suggestionKeys = reviewList
    .map((item) => item.suggestionKey)
    .filter((key) => key.length > 0);
  if (new Set(suggestionKeys).size !== suggestionKeys.length) decodeError();

  return {
    version: AD_STATE_VERSION,
    title,
    sourceName,
    sourceText,
    importedAt,
    rows: rowList,
    current: currentWindow,
    baseline: baselineWindow,
    edits: editList,
    reviews: reviewList,
  };
}

export type ReviewResult = {
  state: AdOperations;
  errors: Record<string, string>;
  valid: boolean;
};

export function reviewAdOperations(draft: AdOperationsDraft): ReviewResult {
  const errors: Record<string, string> = {};
  const title = draft.title.trim();
  if (!title) errors.title = '请填写复盘名称。';
  else if (title.length > MAX_TITLE) errors.title = `复盘名称不能超过 ${MAX_TITLE} 个字符。`;

  if (draft.rows.length > MAX_ROWS) {
    errors.rows = `一次最多保存 ${MAX_ROWS} 行明细，请拆分数据。`;
  } else if (!draft.rows.every(isAdRow)) {
    errors.rows = '明细数据格式异常，请重新导入。';
  } else if (!uniqueIds(draft.rows)) {
    errors.rows = '明细数据的行标识重复，请重新导入。';
  }

  if (draft.sourceText.length > MAX_SOURCE_CHARS) {
    errors.source = `数据源不能超过 ${MAX_SOURCE_CHARS.toLocaleString('zh-CN')} 个字符。`;
  } else if (draft.rows.length > 0 && !draft.sourceText.trim()) {
    errors.source = '请粘贴或导入产生这些明细的原始数据。';
  } else if (draft.sourceText !== draft.appliedSourceText) {
    errors.source = '数据源已修改但尚未应用导入，请点击“应用导入”后再保存。';
  }

  const sourceName = draft.sourceName.trim();
  if (sourceName.length > MAX_SOURCE_NAME) {
    errors.sourceName = `来源名称不能超过 ${MAX_SOURCE_NAME} 个字符。`;
  }

  if (draft.importedAt && !timestamp(draft.importedAt)) {
    errors.importedAt = '导入时间无效，请重新应用导入。';
  } else if (draft.rows.length > 0 && !timestamp(draft.importedAt)) {
    errors.importedAt = '请重新应用导入以记录导入时间。';
  }

  const current = windowValue(draft.current, draft.rows.length === 0);
  if (!current) errors.current = '当前窗口须为有效的开始和结束日期，开始不能晚于结束。';
  const baseline = windowValue(draft.baseline, draft.rows.length === 0);
  if (!baseline) errors.baseline = '对比窗口须为有效的开始和结束日期，开始不能晚于结束。';

  if (draft.edits.length > MAX_EDITS) {
    errors.edits = `试算调整最多 ${MAX_EDITS} 条。`;
  }
  const campaigns = new Set(draft.rows.map((row) => row.campaign));
  const seenCampaigns = new Set<string>();
  const editList: PlannedEdit[] = [];
  for (const item of draft.edits) {
    const key = `edit:${item.id}`;
    const campaign = item.campaign.trim();
    if (!ID_PATTERN.test(item.id)) {
      errors[key] = '试算调整标识异常，请移除后重新添加。';
      continue;
    }
    if (!campaign) {
      errors[key] = '请选择试算计划。';
      continue;
    }
    if (!campaigns.has(campaign)) {
      errors[key] = `计划「${campaign}」不在当前明细中。`;
      continue;
    }
    if (seenCampaigns.has(campaign)) {
      errors[key] = `计划「${campaign}」已有试算调整，请先移除原条目。`;
      continue;
    }
    seenCampaigns.add(campaign);
    const note = item.note.trim();
    if (note.length > MAX_NOTE) {
      errors[key] = `调整说明不能超过 ${MAX_NOTE} 个字符。`;
      continue;
    }
    if (item.mode === 'amount') {
      const amountCents = parseSignedMoneyInput(item.value);
      if (amountCents === null || amountCents === 0) {
        errors[key] = '调整金额须为非零、最多两位小数，且不超过 1,000,000,000.00 元。';
        continue;
      }
      editList.push({
        id: item.id,
        campaign,
        mode: 'amount',
        amountCents,
        percentBasisPoints: 0,
        note,
      });
    } else {
      const percentBasisPoints = parsePercentInput(item.value);
      if (percentBasisPoints === null || percentBasisPoints === 0) {
        errors[key] = '调整比例须为非零，范围 -100% 至 +500%，最多两位小数。';
        continue;
      }
      editList.push({
        id: item.id,
        campaign,
        mode: 'percent',
        amountCents: 0,
        percentBasisPoints,
        note,
      });
    }
  }

  if (current) {
    const spendByCampaign = new Map<string, number>();
    for (const row of windowRows(draft.rows, current)) {
      spendByCampaign.set(row.campaign, (spendByCampaign.get(row.campaign) ?? 0) + row.spendCents);
    }
    for (const edit of editList) {
      const spend = spendByCampaign.get(edit.campaign) ?? 0;
      if (spend <= 0) {
        errors[`edit:${edit.id}`] = `计划「${edit.campaign}」在当前窗口没有费用，无法试算。`;
        continue;
      }
      const delta = plannedDeltaCents(edit.mode, edit.amountCents, edit.percentBasisPoints, spend);
      if (spend + delta < 0) {
        errors[`edit:${edit.id}`] = `计划「${edit.campaign}」调整后费用不能为负。`;
      }
    }
  }

  if (draft.reviews.length > MAX_REVIEWS) {
    errors.reviews = `人工待办最多 ${MAX_REVIEWS} 条。`;
  }
  const reviewList: ReviewItem[] = [];
  const suggestionKeys = new Set<string>();
  for (const item of draft.reviews) {
    const key = `review:${item.id}`;
    const itemTitle = item.title.trim();
    const detail = item.detail.trim();
    const owner = item.owner.trim();
    if (!ID_PATTERN.test(item.id)) {
      errors[key] = '待办条目标识异常，请移除后重新添加。';
    } else if (!itemTitle) {
      errors[key] = '待办事项不能为空。';
    } else if (itemTitle.length > MAX_REVIEW_TEXT) {
      errors[key] = `待办事项不能超过 ${MAX_REVIEW_TEXT} 个字符。`;
    } else if (detail.length > MAX_REVIEW_TEXT) {
      errors[key] = `待办说明不能超过 ${MAX_REVIEW_TEXT} 个字符。`;
    } else if (!owner) {
      errors[key] = '待办负责人不能为空。';
    } else if (owner.length > MAX_OWNER) {
      errors[key] = `负责人不能超过 ${MAX_OWNER} 个字符。`;
    } else if (item.suggestionKey && suggestionKeys.has(item.suggestionKey)) {
      errors[key] = '该建议已加入待办。';
    }
    if (item.suggestionKey) suggestionKeys.add(item.suggestionKey);
    reviewList.push({
      id: item.id,
      title: itemTitle,
      detail,
      owner,
      status: item.status === 'done' ? 'done' : 'pending',
      origin: item.origin === 'auto' ? 'auto' : 'manual',
      suggestionKey: item.suggestionKey,
    });
  }

  const state: AdOperations = {
    version: AD_STATE_VERSION,
    title,
    sourceName,
    sourceText: draft.sourceText,
    importedAt: draft.importedAt,
    rows: draft.rows.map((row) => ({ ...row })),
    current: current ?? { start: draft.current.start, end: draft.current.end },
    baseline: baseline ?? { start: draft.baseline.start, end: draft.baseline.end },
    edits: editList,
    reviews: reviewList,
  };

  if (!Object.keys(errors).length && utf8Length(JSON.stringify(state)) > MAX_PAYLOAD_BYTES) {
    errors.payload = '保存内容超过约 240 KiB，请减少明细行数或缩短计划、素材名称。';
  }

  return { state, errors, valid: !Object.keys(errors).length };
}

function utf8Length(value: string): number {
  let bytes = 0;
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}

const COLUMN_KEYS = [
  'date',
  'campaign',
  'material',
  'spend',
  'impressions',
  'clicks',
  'orders',
  'revenue',
] as const;
type ColumnKey = (typeof COLUMN_KEYS)[number];

const COLUMN_LABELS: Record<ColumnKey, string> = {
  date: '日期',
  campaign: '计划',
  material: '素材',
  spend: '费用',
  impressions: '展示',
  clicks: '点击',
  orders: '订单',
  revenue: '收入',
};

const COLUMN_ALIASES = new Map<string, ColumnKey>([
  ['日期', 'date'],
  ['date', 'date'],
  ['时间', 'date'],
  ['计划', 'campaign'],
  ['广告计划', 'campaign'],
  ['campaign', 'campaign'],
  ['素材', 'material'],
  ['创意', 'material'],
  ['material', 'material'],
  ['creative', 'material'],
  ['费用', 'spend'],
  ['花费', 'spend'],
  ['消耗', 'spend'],
  ['spend', 'spend'],
  ['cost', 'spend'],
  ['展示', 'impressions'],
  ['曝光', 'impressions'],
  ['展示量', 'impressions'],
  ['impressions', 'impressions'],
  ['impression', 'impressions'],
  ['imp', 'impressions'],
  ['点击', 'clicks'],
  ['点击量', 'clicks'],
  ['clicks', 'clicks'],
  ['click', 'clicks'],
  ['订单', 'orders'],
  ['成交', 'orders'],
  ['成交单量', 'orders'],
  ['orders', 'orders'],
  ['order', 'orders'],
  ['conversions', 'orders'],
  ['收入', 'revenue'],
  ['成交金额', 'revenue'],
  ['销售额', 'revenue'],
  ['revenue', 'revenue'],
  ['sales', 'revenue'],
  ['gmv', 'revenue'],
]);

type RawRecord = { line: number; fields: string[] };

function detectDelimiter(line: string): string {
  const tabs = (line.match(/\t/g) ?? []).length;
  const commas = (line.match(/,/g) ?? []).length;
  return tabs > commas ? '\t' : ',';
}

function splitRecords(
  source: string,
  delimiter: string,
): { records: RawRecord[]; error: string | null } {
  const records: RawRecord[] = [];
  const text = source.replace(/^﻿/, '');
  let fields: string[] = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let recordLine = 1;

  const pushRecord = () => {
    fields.push(field);
    if (fields.some((value) => value.trim() !== '')) {
      records.push({ line: recordLine, fields });
    }
    fields = [];
    field = '';
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else if (character === '\r' || character === '\n') {
        if (character === '\r' && text[index + 1] === '\n') index += 1;
        field += '\n';
        line += 1;
      } else {
        field += character;
      }
      continue;
    }
    if (character === '"') {
      quoted = true;
    } else if (character === delimiter) {
      fields.push(field);
      field = '';
    } else if (character === '\r' || character === '\n') {
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      pushRecord();
      line += 1;
      recordLine = line;
    } else {
      field += character;
    }
  }

  if (quoted) return { records, error: `第 ${recordLine} 行存在未闭合的引号。` };
  if (field.length > 0 || fields.length > 0) pushRecord();
  return { records, error: null };
}

function normalizeDate(value: string): string | null {
  const match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(value.trim());
  if (!match) return null;
  const [, year, month, day] = match;
  if (!year || !month || !day) return null;
  const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return isoDate(iso) ? iso : null;
}

function headerColumn(value: string): ColumnKey | null {
  const key = value.trim().replace(/^﻿/, '').toLocaleLowerCase('zh-CN').replace(/\s+/g, '');
  return COLUMN_ALIASES.get(key) ?? null;
}

export function parseAdImport(source: string): ImportResult {
  if (!source.trim()) {
    return {
      ok: false,
      rows: [],
      total: 0,
      issues: [{ line: 1, message: '请粘贴 CSV 或 TSV 数据，第一行为表头。' }],
    };
  }

  const firstLine =
    source
      .replace(/^﻿/, '')
      .split(/\r\n|\n|\r/)
      .find((line) => line.trim() !== '') ?? '';
  const split = splitRecords(source, detectDelimiter(firstLine));
  if (split.error) {
    return { ok: false, rows: [], total: 0, issues: [{ line: 1, message: split.error }] };
  }
  const [header, ...dataRecords] = split.records;
  if (!header) {
    return {
      ok: false,
      rows: [],
      total: 0,
      issues: [{ line: 1, message: '没有找到表头，请粘贴 CSV 或 TSV 数据。' }],
    };
  }

  const indexes = new Map<ColumnKey, number>();
  const headerIssues: ImportIssue[] = [];
  header.fields.forEach((field, index) => {
    const key = headerColumn(field);
    if (!key) return;
    if (indexes.has(key)) {
      headerIssues.push({ line: header.line, message: `表头重复：${COLUMN_LABELS[key]}。` });
    } else {
      indexes.set(key, index);
    }
  });
  const missing = COLUMN_KEYS.filter((key) => !indexes.has(key));
  if (missing.length) {
    headerIssues.push({
      line: header.line,
      message: `表头缺少：${missing.map((key) => COLUMN_LABELS[key]).join('、')}。`,
    });
  }
  if (headerIssues.length) {
    return { ok: false, rows: [], total: dataRecords.length, issues: headerIssues };
  }

  if (!dataRecords.length) {
    return {
      ok: false,
      rows: [],
      total: 0,
      issues: [{ line: header.line, message: '没有可导入的数据行。' }],
    };
  }
  if (dataRecords.length > MAX_ROWS) {
    return {
      ok: false,
      rows: [],
      total: dataRecords.length,
      issues: [
        {
          line: dataRecords[MAX_ROWS]?.line ?? header.line,
          message: `一次最多导入 ${MAX_ROWS} 行明细，当前为 ${dataRecords.length} 行，请拆分文件。`,
        },
      ],
    };
  }

  const maximumIndex = Math.max(...indexes.values());
  const rows: AdRow[] = [];
  const issues: ImportIssue[] = [];

  dataRecords.forEach((record, dataIndex) => {
    if (record.fields.length <= maximumIndex) {
      issues.push({
        line: record.line,
        message: `列数不足（至少需要 ${maximumIndex + 1} 列，实际 ${record.fields.length} 列）。`,
      });
      return;
    }

    const valueOf = (key: ColumnKey) => record.fields[indexes.get(key)!] ?? '';
    const rowIssues: string[] = [];
    const date = normalizeDate(valueOf('date'));
    if (!date) rowIssues.push(`日期「${valueOf('date').trim()}」须为 YYYY-MM-DD。`);

    const campaign = valueOf('campaign').trim();
    if (!campaign) rowIssues.push('计划不能为空。');
    else if (campaign.length > MAX_NAME) rowIssues.push(`计划不能超过 ${MAX_NAME} 个字符。`);

    const material = valueOf('material').trim();
    if (!material) rowIssues.push('素材不能为空。');
    else if (material.length > MAX_NAME) rowIssues.push(`素材不能超过 ${MAX_NAME} 个字符。`);

    const spendCents = parseMoneyInput(valueOf('spend'));
    if (spendCents === null) rowIssues.push('费用须为 0 至 1,000,000,000.00 元，最多两位小数。');

    const revenueCents = parseMoneyInput(valueOf('revenue'));
    if (revenueCents === null) rowIssues.push('收入须为 0 至 1,000,000,000.00 元，最多两位小数。');

    const impressions = parseCountInput(valueOf('impressions'));
    if (impressions === null) rowIssues.push('展示须为 0 至 1,000,000,000,000 的整数。');

    const clicks = parseCountInput(valueOf('clicks'));
    if (clicks === null) rowIssues.push('点击须为 0 至 1,000,000,000,000 的整数。');

    const orders = parseCountInput(valueOf('orders'));
    if (orders === null) rowIssues.push('订单须为 0 至 1,000,000,000,000 的整数。');

    if (rowIssues.length || !date) {
      issues.push({ line: record.line, message: rowIssues.join(' ') });
      return;
    }

    rows.push({
      id: `r${dataIndex + 1}`,
      date,
      campaign,
      material,
      spendCents: spendCents!,
      impressions: impressions!,
      clicks: clicks!,
      orders: orders!,
      revenueCents: revenueCents!,
    });
  });

  if (issues.length) return { ok: false, rows: [], total: dataRecords.length, issues };
  return { ok: true, rows, total: dataRecords.length, issues: [] };
}

export const SAMPLE_AD_SOURCE = `日期,计划,素材,费用,展示,点击,订单,收入
2026-11-17,冬季外套,短视频A,1200.00,52000,980,42,5160.00
2026-11-18,冬季外套,图文B,600.00,26000,260,14,1680.00
2026-11-19,通勤保温杯,直播切片C,420.00,21000,315,21,1890.00
2026-11-20,新年礼盒,短视频A,800.00,18000,180,9,1260.00
2026-11-21,清仓围巾,图文B,160.00,12000,72,6,720.00
2026-11-22,冬季外套,短视频A,1300.00,56000,1120,49,5880.00
2026-11-23,通勤保温杯,直播切片C,380.00,19000,266,19,1710.00
2026-11-24,冬季外套,短视频A,1500.00,64000,1600,64,8960.00
2026-11-25,冬季外套,图文B,700.00,30000,330,18,2160.00
2026-11-26,通勤保温杯,直播切片C,520.00,24000,432,27,2430.00
2026-11-27,新年礼盒,短视频A,900.00,20000,240,12,1680.00
2026-11-28,清仓围巾,图文B,180.00,13000,52,0,0.00
2026-11-29,冬季外套,短视频A,1400.00,60000,1320,55,7700.00
2026-11-30,通勤保温杯,直播切片C,450.00,22000,308,22,1980.00`;
