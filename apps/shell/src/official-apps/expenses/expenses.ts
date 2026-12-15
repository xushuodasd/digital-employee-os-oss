import { newId } from '../../shell/id';

export const expensesVersion = 1;
export const MAX_LINES = 160;
export const MAX_CLAIMS = 30;
export const MAX_EVIDENCE = 12;
export const MAX_EVIDENCE_BODY = 12_000;
export const MAX_ACTIONS = 120;
export const MAX_INVOICE = 40;
export const MAX_VENDOR = 60;
export const MAX_CATEGORY = 16;
export const MAX_DETAIL = 120;
export const MAX_CLAIM_TITLE = 60;
export const MAX_REFERENCE = 48;
export const MAX_ACTOR = 60;
export const MAX_EVIDENCE_NAME = 60;
export const MAX_ACTION_NOTE = 160;
export const MAX_AMOUNT_CENTS = 100_000_000;

export const sampleCsv = [
  '日期,商户,发票号,类别,金额,事由',
  '2026-11-02,示例宾馆（合成）,DEMO-20261102-01,住宿,680.00,项目驻场住宿',
  '2026-11-03,示例交通（合成）,DEMO-20261103-02,交通,42.50,现场往返地铁',
  '2026-11-04,示例文印（合成）,DEMO-20261104-03,办公,128.00,评审材料打印装订',
].join('\n');

export type ClaimStatus = 'draft' | 'submitted' | 'approved' | 'reimbursed';
export type ExpenseActionName = 'submit' | 'approve' | 'reimburse';

export type ExpenseLine = {
  id: string;
  invoiceNo: string;
  date: string;
  vendor: string;
  category: string;
  detail: string;
  amountCents: number;
  sourceId: string;
  sourceRow: number;
};

export type ExpenseEvidence = {
  id: string;
  name: string;
  body: string;
  importedAt: string;
};

export type ExpenseClaim = {
  id: string;
  title: string;
  lineIds: string[];
  status: ClaimStatus;
  createdAt: string;
  submittedAt?: string;
  approvedAt?: string;
  approvedBy?: string;
  reimbursedAt?: string;
  reimbursementRef?: string;
};

export type ExpenseAction = {
  id: string;
  claimId: string;
  action: ExpenseActionName;
  actor: string;
  at: string;
  note: string;
};

export type ExpenseBook = {
  version: 1;
  lines: ExpenseLine[];
  claims: ExpenseClaim[];
  evidence: ExpenseEvidence[];
  actions: ExpenseAction[];
};

export type DuplicateNote = { lineIds: string[]; reason: string };

export type BookChange = { ok: true; book: ExpenseBook } | { ok: false; reason: string };

export type ImportChange =
  | {
      ok: true;
      book: ExpenseBook;
      imported: number;
      duplicateCount: number;
      warnings: string[];
    }
  | { ok: false; errors: string[] };

export type TransitionRequest = {
  claimId: string;
  action: ExpenseActionName;
  actor: string;
  at: string;
  confirmChecked?: boolean;
  reference?: string;
};

export type TransitionChange = { ok: true; book: ExpenseBook } | { ok: false; reason: string };

export const statusLabels: Record<ClaimStatus, string> = {
  draft: '草稿',
  submitted: '已提交',
  approved: '已审批',
  reimbursed: '已报销',
};

export const actionLabels: Record<ExpenseActionName, string> = {
  submit: '提交',
  approve: '本地审批',
  reimburse: '本地报销',
};

export const statusOrder: ClaimStatus[] = ['draft', 'submitted', 'approved', 'reimbursed'];

const integerFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });
const timestampFormat = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function emptyBook(): ExpenseBook {
  return { version: expensesVersion, lines: [], claims: [], evidence: [], actions: [] };
}

export function formatCents(cents: number) {
  const fraction = String(cents % 100).padStart(2, '0');
  return `¥${integerFormat.format(Math.floor(cents / 100))}.${fraction}`;
}

export function amountText(cents: number) {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

export function formatTimestamp(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) ? timestampFormat.format(date) : value;
}

export function claimTotal(book: ExpenseBook, claim: ExpenseClaim) {
  const lines = new Map(book.lines.map((line) => [line.id, line] as const));
  return claim.lineIds.reduce((sum, id) => sum + (lines.get(id)?.amountCents ?? 0), 0);
}

export function claimLines(book: ExpenseBook, claim: ExpenseClaim) {
  const positions = new Map(book.lines.map((line) => [line.id, line] as const));
  return claim.lineIds
    .map((id) => positions.get(id))
    .filter((line): line is ExpenseLine => Boolean(line));
}

export function assignedLineIds(book: ExpenseBook) {
  return new Set(book.claims.flatMap((claim) => claim.lineIds));
}

export function unassignedLines(book: ExpenseBook) {
  const assigned = assignedLineIds(book);
  return book.lines.filter((line) => !assigned.has(line.id));
}

export function linePositions(book: ExpenseBook) {
  return new Map(book.lines.map((line, index) => [line.id, index + 1] as const));
}

function normalizeInvoice(value: string) {
  return value.normalize('NFKC').toUpperCase().replace(/\s+/g, '');
}

function normalizeVendor(value: string) {
  return value.normalize('NFKC').replace(/\s+/g, '').toLocaleLowerCase('zh-CN');
}

function addToIndex(index: Map<string, string[]>, key: string, lineId: string) {
  const existing = index.get(key);
  if (existing) existing.push(lineId);
  else index.set(key, [lineId]);
}

export function findDuplicates(lines: ExpenseLine[]): Map<string, DuplicateNote> {
  const positions = new Map(lines.map((line, index) => [line.id, index + 1] as const));
  const invoices = new Map<string, string[]>();
  const composites = new Map<string, string[]>();

  for (const line of lines) {
    const invoice = normalizeInvoice(line.invoiceNo);
    if (invoice) {
      addToIndex(invoices, invoice, line.id);
      continue;
    }
    const vendor = normalizeVendor(line.vendor);
    if (vendor) addToIndex(composites, `${line.date}|${vendor}|${line.amountCents}`, line.id);
  }

  const gathered = new Map<string, { lineIds: Set<string>; reasons: Set<string> }>();
  const remember = (ids: string[], reasonFor: (others: number[]) => string) => {
    if (ids.length < 2) return;
    for (const id of ids) {
      const others = ids
        .filter((other) => other !== id)
        .map((other) => positions.get(other) ?? 0)
        .filter((position) => position > 0)
        .sort((left, right) => left - right);
      const entry = gathered.get(id) ?? { lineIds: new Set<string>(), reasons: new Set<string>() };
      for (const other of ids) if (other !== id) entry.lineIds.add(other);
      entry.reasons.add(reasonFor(others));
      gathered.set(id, entry);
    }
  };

  for (const ids of invoices.values()) {
    remember(ids, (others) => `发票号与第 ${others.join('、')} 张票据相同`);
  }
  for (const ids of composites.values()) {
    remember(
      ids,
      (others) => `与第 ${others.join('、')} 张票据同商户、同日、同金额，且均未填发票号`,
    );
  }

  return new Map<string, DuplicateNote>(
    [...gathered.entries()].map(
      ([id, entry]) =>
        [id, { lineIds: [...entry.lineIds], reason: [...entry.reasons].join('；') }] as const,
    ),
  );
}

/* ------------------------------------------------------------------ */
/* Import: CSV / tab-separated text                                    */
/* ------------------------------------------------------------------ */

type ImportField = 'date' | 'vendor' | 'amount' | 'invoiceNo' | 'detail' | 'category';
type ParsedRow = Omit<ExpenseLine, 'id' | 'sourceId'>;

const importFields: ImportField[] = ['date', 'vendor', 'amount', 'invoiceNo', 'detail', 'category'];

const headerAliases: Record<ImportField, string[]> = {
  date: ['日期', '开票日期', '消费日期', 'date'],
  vendor: ['商户', '商家', '供应商', '店铺', 'vendor', 'merchant'],
  amount: ['金额', '价税合计', '金额元', 'amount', 'total'],
  invoiceNo: ['发票号', '发票号码', '发票编号', 'invoiceno', 'invoice'],
  detail: ['事由', '备注', '明细', '说明', 'description', 'detail', 'note', 'purpose'],
  category: ['类别', '分类', '费用类别', 'category'],
};

const requiredFields: ImportField[] = ['date', 'vendor', 'amount'];
const fieldLabels: Record<ImportField, string> = {
  date: '日期',
  vendor: '商户',
  amount: '金额',
  invoiceNo: '发票号',
  detail: '事由',
  category: '类别',
};

type DelimitedRecord = { line: number; fields: string[] };

function normalizeHeader(value: string) {
  return value
    .normalize('NFKC')
    .replace(/^﻿/, '')
    .trim()
    .toLocaleLowerCase('zh-CN')
    .replace(/[\s_\-()（）]/g, '');
}

function detectDelimiter(text: string) {
  let quoted = false;
  let commas = 0;
  let tabs = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (quoted) continue;
    if (char === '\r' || char === '\n') break;
    if (char === ',') commas += 1;
    else if (char === '\t') tabs += 1;
  }
  return tabs > commas ? '\t' : ',';
}

function readRecords(
  text: string,
  delimiter: string,
): { records: DelimitedRecord[]; error: string | null } {
  const records: DelimitedRecord[] = [];
  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;

  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (inQuotes) {
      if (char === '"') {
        if (text.charAt(index + 1) === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else if (char === '\r') {
        if (text.charAt(index + 1) === '\n') index += 1;
        field += '\n';
        line += 1;
      } else if (char === '\n') {
        field += '\n';
        line += 1;
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"' && field === '') {
      inQuotes = true;
      continue;
    }
    if (char === delimiter) {
      fields.push(field);
      field = '';
      continue;
    }
    if (char === '\r' || char === '\n') {
      if (char === '\r' && text.charAt(index + 1) === '\n') index += 1;
      fields.push(field);
      field = '';
      records.push({ line: recordLine, fields });
      fields = [];
      line += 1;
      recordLine = line;
      continue;
    }
    field += char;
  }

  if (inQuotes) return { records: [], error: 'CSV 引号未闭合，请检查原文。' };
  if (fields.length || field) {
    fields.push(field);
    records.push({ line: recordLine, fields });
  }
  return { records, error: null };
}

export function parseExpenseText(input: string): {
  rows: ParsedRow[];
  errors: string[];
  rowCount: number;
} {
  if (!input.trim())
    return { rows: [], errors: ['请粘贴 CSV 或制表符分隔的票据文本。'], rowCount: 0 };
  if (input.length > MAX_EVIDENCE_BODY) {
    return {
      rows: [],
      errors: [
        `导入原文不得超过 ${MAX_EVIDENCE_BODY.toLocaleString('zh-CN')} 字符，请拆分后导入。`,
      ],
      rowCount: 0,
    };
  }

  const delimiter = detectDelimiter(input);
  const { records, error } = readRecords(input, delimiter);
  if (error) return { rows: [], errors: [error], rowCount: 0 };

  const nonEmpty = records.filter((record) => record.fields.some((value) => value.trim() !== ''));
  const header = nonEmpty[0];
  if (!header) return { rows: [], errors: ['没有找到表头或票据数据。'], rowCount: 0 };

  const lookup = new Map<string, ImportField>();
  for (const field of importFields) {
    for (const alias of headerAliases[field]) lookup.set(normalizeHeader(alias), field);
  }
  const indexes = new Map<ImportField, number>();
  header.fields.forEach((value, index) => {
    const field = lookup.get(normalizeHeader(value));
    if (field && !indexes.has(field)) indexes.set(field, index);
  });

  const missing = requiredFields.filter((field) => !indexes.has(field));
  if (missing.length) {
    return {
      rows: [],
      errors: [
        `缺少必需列：${missing.map((field) => fieldLabels[field]).join('、')}。表头可使用：日期、商户、金额；可选：发票号、类别、事由。`,
      ],
      rowCount: 0,
    };
  }

  const rows: ParsedRow[] = [];
  const errors: string[] = [];
  const dataRows = nonEmpty.slice(1);

  for (const record of dataRows) {
    const issues: string[] = [];
    const cell = (field: ImportField) => {
      const index = indexes.get(field);
      return index === undefined ? '' : (record.fields[index] ?? '').trim();
    };

    if (record.fields.length > header.fields.length) {
      const extra = record.fields.slice(header.fields.length).some((value) => value.trim() !== '');
      if (extra) issues.push('列数多于表头，请检查分隔符或引号。');
    }

    const date = parseDate(cell('date'));
    if (!date) issues.push('日期为空或无法识别，请使用 2026-11-02 这样的格式。');

    const vendor = cell('vendor');
    if (!vendor) issues.push('商户为空。');
    else if (vendor.length > MAX_VENDOR) issues.push(`商户名称不得超过 ${MAX_VENDOR} 个字符。`);

    const amountCents = parseAmountCents(cell('amount'));
    if (amountCents === null) {
      issues.push('金额须为大于 0 且不超过 ¥1,000,000.00 的数字，最多两位小数。');
    }

    const invoiceNo = cell('invoiceNo');
    if (invoiceNo.length > MAX_INVOICE) issues.push(`发票号不得超过 ${MAX_INVOICE} 个字符。`);

    const detail = cell('detail');
    if (detail.length > MAX_DETAIL) issues.push(`事由不得超过 ${MAX_DETAIL} 个字符。`);

    const category = cell('category') || '其他';
    if (category.length > MAX_CATEGORY) issues.push(`类别不得超过 ${MAX_CATEGORY} 个字符。`);

    if (issues.length || !date || !amountCents) {
      errors.push(`第 ${record.line} 行：${issues.join(' ') || '数据不完整。'}`);
      continue;
    }

    rows.push({
      invoiceNo,
      date,
      vendor,
      category,
      detail,
      amountCents,
      sourceRow: record.line,
    });
  }

  if (!rows.length && !errors.length) errors.push('没有可导入的票据行。');
  return { rows, errors, rowCount: dataRows.length };
}

export function importExpenseText(
  book: ExpenseBook,
  input: string,
  name: string,
  at: string,
): ImportChange {
  if (!isTimestamp(at)) return { ok: false, errors: ['导入时间无效，请重试。'] };
  if (book.evidence.length >= MAX_EVIDENCE) {
    return {
      ok: false,
      errors: [`最多保留 ${MAX_EVIDENCE} 份导入原文，请先导出记录并清空旧记录后再继续。`],
    };
  }
  if (book.lines.length >= MAX_LINES) {
    return { ok: false, errors: [`票据池已满（最多 ${MAX_LINES} 张），请先导出或删除票据。`] };
  }

  const parsed = parseExpenseText(input);
  if (!parsed.rows.length) {
    return { ok: false, errors: parsed.errors.length ? parsed.errors : ['没有可导入的票据。'] };
  }

  const capacity = MAX_LINES - book.lines.length;
  const accepted = parsed.rows.slice(0, capacity);
  const warnings = [...parsed.errors];
  if (accepted.length < parsed.rows.length) {
    warnings.push(`票据池最多保留 ${MAX_LINES} 张，本次仅导入前 ${accepted.length} 条有效行。`);
  }

  const sourceId = newId();
  const evidence: ExpenseEvidence = {
    id: sourceId,
    name: name.trim().slice(0, MAX_EVIDENCE_NAME) || '粘贴文本',
    body: input,
    importedAt: at,
  };
  const lines: ExpenseLine[] = accepted.map((row) => ({
    id: newId(),
    invoiceNo: row.invoiceNo,
    date: row.date,
    vendor: row.vendor,
    category: row.category,
    detail: row.detail,
    amountCents: row.amountCents,
    sourceId,
    sourceRow: row.sourceRow,
  }));
  const next: ExpenseBook = {
    ...book,
    lines: [...book.lines, ...lines],
    evidence: [...book.evidence, evidence],
  };
  const duplicates = findDuplicates(next.lines);
  const newIds = new Set(lines.map((line) => line.id));
  const duplicateCount = [...duplicates.keys()].filter((id) => newIds.has(id)).length;

  return { ok: true, book: next, imported: lines.length, duplicateCount, warnings };
}

/* ------------------------------------------------------------------ */
/* Claims and local status transitions                                 */
/* ------------------------------------------------------------------ */

function validTimestamp(value: string) {
  return isTimestamp(value);
}

function actionNote(
  action: ExpenseActionName,
  claim: ExpenseClaim,
  total: number,
  reference: string,
) {
  if (action === 'submit') return `提交 ${claim.lineIds.length} 张票据，合计 ${formatCents(total)}`;
  if (action === 'approve')
    return `本地审批通过，共 ${claim.lineIds.length} 张，合计 ${formatCents(total)}`;
  return `本地报销登记 ${reference}，合计 ${formatCents(total)}`;
}

export function createClaim(
  book: ExpenseBook,
  titleInput: string,
  lineIdsInput: string[],
  at: string,
): BookChange {
  const title = titleInput.trim();
  if (!title) return { ok: false, reason: '请填写报销分组名称。' };
  if (title.length > MAX_CLAIM_TITLE) {
    return { ok: false, reason: `分组名称不得超过 ${MAX_CLAIM_TITLE} 个字符。` };
  }
  if (!validTimestamp(at)) return { ok: false, reason: '本地时间无效，请重试。' };
  if (book.claims.length >= MAX_CLAIMS) {
    return { ok: false, reason: `最多建立 ${MAX_CLAIMS} 个报销分组。` };
  }
  const requested = new Set(lineIdsInput);
  if (!requested.size) return { ok: false, reason: '请至少勾选一张未归类票据。' };
  if (requested.size !== lineIdsInput.length) {
    return { ok: false, reason: '所选票据有重复项，请重新勾选。' };
  }
  const assigned = assignedLineIds(book);
  for (const id of requested) {
    if (!book.lines.some((line) => line.id === id)) {
      return { ok: false, reason: '所选票据不存在，请重新选择。' };
    }
    if (assigned.has(id)) return { ok: false, reason: '所选票据已归入其他分组。' };
  }
  const ordered = book.lines.filter((line) => requested.has(line.id)).map((line) => line.id);
  const claim: ExpenseClaim = {
    id: newId(),
    title,
    lineIds: ordered,
    status: 'draft',
    createdAt: at,
  };
  return { ok: true, book: { ...book, claims: [...book.claims, claim] } };
}

export function deleteLine(book: ExpenseBook, lineId: string): BookChange {
  if (!book.lines.some((line) => line.id === lineId)) {
    return { ok: false, reason: '票据不存在。' };
  }
  if (book.claims.some((claim) => claim.lineIds.includes(lineId))) {
    return { ok: false, reason: '该票据已归入报销分组，不能直接删除。' };
  }
  return { ok: true, book: { ...book, lines: book.lines.filter((line) => line.id !== lineId) } };
}

export function removeLineFromClaim(
  book: ExpenseBook,
  claimId: string,
  lineId: string,
): BookChange {
  const claim = book.claims.find((entry) => entry.id === claimId);
  if (!claim) return { ok: false, reason: '报销分组不存在。' };
  if (claim.status !== 'draft') return { ok: false, reason: '只有草稿分组可以调整票据。' };
  if (!claim.lineIds.includes(lineId)) return { ok: false, reason: '该票据不在这个分组中。' };
  const lineIds = claim.lineIds.filter((id) => id !== lineId);
  const claims = lineIds.length
    ? book.claims.map((entry) => (entry.id === claimId ? { ...entry, lineIds } : entry))
    : book.claims.filter((entry) => entry.id !== claimId);
  return { ok: true, book: { ...book, claims } };
}

export function deleteClaim(book: ExpenseBook, claimId: string): BookChange {
  const claim = book.claims.find((entry) => entry.id === claimId);
  if (!claim) return { ok: false, reason: '报销分组不存在。' };
  if (claim.status !== 'draft') return { ok: false, reason: '只有草稿分组可以删除。' };
  return {
    ok: true,
    book: { ...book, claims: book.claims.filter((entry) => entry.id !== claimId) },
  };
}

export function transitionClaim(book: ExpenseBook, request: TransitionRequest): TransitionChange {
  const claim = book.claims.find((entry) => entry.id === request.claimId);
  if (!claim) return { ok: false, reason: '报销分组不存在。' };
  const actor = request.actor.trim();
  if (!actor) return { ok: false, reason: '缺少本地操作人，请重新登录。' };
  if (actor.length > MAX_ACTOR) {
    return { ok: false, reason: `本地操作人名称不得超过 ${MAX_ACTOR} 个字符。` };
  }
  if (!validTimestamp(request.at)) return { ok: false, reason: '本地时间无效，请重试。' };

  if (request.action === 'submit' && claim.status !== 'draft') {
    return { ok: false, reason: `当前分组状态为${statusLabels[claim.status]}，不能重复提交。` };
  }
  if (request.action === 'approve' && claim.status !== 'submitted') {
    if (claim.status === 'draft') return { ok: false, reason: '请先提交分组，再进行本地审批。' };
    if (claim.status === 'approved') return { ok: false, reason: '该分组已通过本地审批。' };
    return { ok: false, reason: '该分组已完成本地报销，不能再次审批。' };
  }
  if (request.action === 'reimburse' && claim.status !== 'approved') {
    if (claim.status === 'draft') return { ok: false, reason: '请先提交并完成本地审批。' };
    if (claim.status === 'submitted') return { ok: false, reason: '本地审批通过后才能登记报销。' };
    return { ok: false, reason: '该分组已登记本地报销。' };
  }

  if (!claim.title.trim()) return { ok: false, reason: '请先填写报销分组名称。' };
  if (!claim.lineIds.length) return { ok: false, reason: '分组内没有票据，无法推进状态。' };
  const lineIds = new Set(book.lines.map((line) => line.id));
  if (claim.lineIds.some((id) => !lineIds.has(id))) {
    return { ok: false, reason: '分组引用了不存在的票据，请重新整理分组。' };
  }
  const duplicates = findDuplicates(book.lines);
  if (claim.lineIds.some((id) => duplicates.has(id))) {
    return { ok: false, reason: '分组内有疑似重复票据，请先移出或删除重复票据。' };
  }
  if (book.actions.length >= MAX_ACTIONS) {
    return { ok: false, reason: '本地操作记录已满，请导出记录后再继续。' };
  }

  let reference = '';
  if (request.action === 'approve' && request.confirmChecked !== true) {
    return { ok: false, reason: '请先勾选确认已核对票据原文与金额。' };
  }
  if (request.action === 'reimburse') {
    reference = (request.reference ?? '').trim();
    if (!reference) return { ok: false, reason: '请填写本地报销凭证号。' };
    if (reference.length > MAX_REFERENCE) {
      return { ok: false, reason: `本地报销凭证号不得超过 ${MAX_REFERENCE} 个字符。` };
    }
  }

  const total = claimTotal(book, claim);
  const base = {
    id: claim.id,
    title: claim.title,
    lineIds: claim.lineIds,
    status: claim.status,
    createdAt: claim.createdAt,
  };
  let updated: ExpenseClaim;
  if (request.action === 'submit') {
    updated = { ...base, status: 'submitted', submittedAt: request.at };
  } else if (request.action === 'approve') {
    if (!claim.submittedAt) return { ok: false, reason: '分组缺少提交记录，请重新提交。' };
    updated = {
      ...base,
      status: 'approved',
      submittedAt: claim.submittedAt,
      approvedAt: request.at,
      approvedBy: actor,
    };
  } else {
    if (!claim.submittedAt || !claim.approvedAt || !claim.approvedBy) {
      return { ok: false, reason: '分组缺少本地审批记录，请重新审批。' };
    }
    updated = {
      ...base,
      status: 'reimbursed',
      submittedAt: claim.submittedAt,
      approvedAt: claim.approvedAt,
      approvedBy: claim.approvedBy,
      reimbursedAt: request.at,
      reimbursementRef: reference,
    };
  }

  const action: ExpenseAction = {
    id: newId(),
    claimId: claim.id,
    action: request.action,
    actor,
    at: request.at,
    note: actionNote(request.action, claim, total, reference),
  };
  return {
    ok: true,
    book: {
      ...book,
      claims: book.claims.map((entry) => (entry.id === claim.id ? updated : entry)),
      actions: [...book.actions, action],
    },
  };
}

/* ------------------------------------------------------------------ */
/* Persistence validation                                              */
/* ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
}

function isText(value: unknown, max: number, allowEmpty = false): value is string {
  return (
    typeof value === 'string' && value.length <= max && (allowEmpty || value.trim().length > 0)
  );
}

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function isTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 30) return false;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) && date.toISOString() === value;
}

function isExpenseLine(value: unknown): value is ExpenseLine {
  if (!isRecord(value)) return false;
  return (
    isId(value.id) &&
    isText(value.invoiceNo, MAX_INVOICE, true) &&
    isIsoDate(value.date) &&
    isText(value.vendor, MAX_VENDOR) &&
    isText(value.category, MAX_CATEGORY) &&
    isText(value.detail, MAX_DETAIL, true) &&
    typeof value.amountCents === 'number' &&
    Number.isSafeInteger(value.amountCents) &&
    value.amountCents > 0 &&
    value.amountCents <= MAX_AMOUNT_CENTS &&
    isId(value.sourceId) &&
    typeof value.sourceRow === 'number' &&
    Number.isSafeInteger(value.sourceRow) &&
    value.sourceRow > 0 &&
    value.sourceRow <= 1_000_000
  );
}

function isExpenseEvidence(value: unknown): value is ExpenseEvidence {
  return (
    isRecord(value) &&
    isId(value.id) &&
    isText(value.name, MAX_EVIDENCE_NAME) &&
    isText(value.body, MAX_EVIDENCE_BODY) &&
    isTimestamp(value.importedAt)
  );
}

function isClaimStatus(value: unknown): value is ClaimStatus {
  return typeof value === 'string' && (statusOrder as readonly string[]).includes(value);
}

function isActionName(value: unknown): value is ExpenseActionName {
  return value === 'submit' || value === 'approve' || value === 'reimburse';
}

function decodeClaim(value: unknown): ExpenseClaim {
  if (!isRecord(value)) throw new Error('报销记录中的分组数据无效。');
  const {
    id,
    title,
    lineIds,
    status,
    createdAt,
    submittedAt,
    approvedAt,
    approvedBy,
    reimbursedAt,
    reimbursementRef,
  } = value;
  if (
    !isId(id) ||
    !isText(title, MAX_CLAIM_TITLE) ||
    !Array.isArray(lineIds) ||
    !lineIds.length ||
    lineIds.length > MAX_LINES ||
    !lineIds.every(isId) ||
    new Set(lineIds).size !== lineIds.length ||
    !isClaimStatus(status) ||
    !isTimestamp(createdAt)
  ) {
    throw new Error('报销记录中的分组数据无效。');
  }
  const base: ExpenseClaim = {
    id,
    title,
    lineIds: [...lineIds],
    status,
    createdAt,
  };
  if (status === 'draft') {
    if (
      submittedAt !== undefined ||
      approvedAt !== undefined ||
      approvedBy !== undefined ||
      reimbursedAt !== undefined ||
      reimbursementRef !== undefined
    ) {
      throw new Error('报销记录中的草稿分组包含多余的状态字段。');
    }
    return base;
  }
  if (!isTimestamp(submittedAt)) {
    throw new Error('报销记录中的分组缺少有效的提交时间。');
  }
  if (status === 'submitted') {
    if (
      approvedAt !== undefined ||
      approvedBy !== undefined ||
      reimbursedAt !== undefined ||
      reimbursementRef !== undefined
    ) {
      throw new Error('报销记录中的已提交分组包含多余的审批字段。');
    }
    return { ...base, submittedAt };
  }
  if (!isTimestamp(approvedAt) || !isText(approvedBy, MAX_ACTOR)) {
    throw new Error('报销记录中的分组缺少有效的本地审批记录。');
  }
  if (status === 'approved') {
    if (reimbursedAt !== undefined || reimbursementRef !== undefined) {
      throw new Error('报销记录中的已审批分组包含多余的报销字段。');
    }
    return {
      ...base,
      submittedAt,
      approvedAt,
      approvedBy,
    };
  }
  if (!isTimestamp(reimbursedAt) || !isText(reimbursementRef, MAX_REFERENCE)) {
    throw new Error('报销记录中的分组缺少有效的本地报销登记。');
  }
  return {
    ...base,
    submittedAt,
    approvedAt,
    approvedBy,
    reimbursedAt,
    reimbursementRef,
  };
}

function decodeAction(value: unknown): ExpenseAction {
  if (!isRecord(value)) throw new Error('报销记录中的本地操作日志无效。');
  const { id, claimId, action, actor, at, note } = value;
  if (
    !isId(id) ||
    !isId(claimId) ||
    !isActionName(action) ||
    !isText(actor, MAX_ACTOR) ||
    !isTimestamp(at) ||
    !isText(note, MAX_ACTION_NOTE, true)
  ) {
    throw new Error('报销记录中的本地操作日志无效。');
  }
  return { id, claimId, action, actor, at, note };
}

export function decodeExpenseBook(data: Record<string, unknown>): ExpenseBook {
  if (!Object.keys(data).length) return emptyBook();
  const { version, lines, claims, evidence, actions } = data;
  if (version !== expensesVersion) throw new Error('无法读取此版本的报销记录。');
  if (
    !Array.isArray(lines) ||
    lines.length > MAX_LINES ||
    !Array.isArray(claims) ||
    claims.length > MAX_CLAIMS ||
    !Array.isArray(evidence) ||
    evidence.length > MAX_EVIDENCE ||
    !Array.isArray(actions) ||
    actions.length > MAX_ACTIONS
  ) {
    throw new Error('报销记录的数据数量超出可支持范围。');
  }

  const decodedLines = lines.map((line) => {
    if (!isExpenseLine(line)) throw new Error('报销记录中的票据数据无效。');
    return {
      id: line.id,
      invoiceNo: line.invoiceNo,
      date: line.date,
      vendor: line.vendor,
      category: line.category,
      detail: line.detail,
      amountCents: line.amountCents,
      sourceId: line.sourceId,
      sourceRow: line.sourceRow,
    };
  });
  if (new Set(decodedLines.map((line) => line.id)).size !== decodedLines.length) {
    throw new Error('报销记录中的票据编号重复。');
  }

  const decodedEvidence = evidence.map((source) => {
    if (!isExpenseEvidence(source)) throw new Error('报销记录中的导入原文无效。');
    return {
      id: source.id,
      name: source.name,
      body: source.body,
      importedAt: source.importedAt,
    };
  });
  if (new Set(decodedEvidence.map((source) => source.id)).size !== decodedEvidence.length) {
    throw new Error('报销记录中的导入原文编号重复。');
  }
  const evidenceIds = new Set(decodedEvidence.map((source) => source.id));
  for (const line of decodedLines) {
    if (!evidenceIds.has(line.sourceId)) {
      throw new Error('报销记录中的票据引用了不存在的导入原文。');
    }
  }

  const decodedClaims = claims.map(decodeClaim);
  if (new Set(decodedClaims.map((claim) => claim.id)).size !== decodedClaims.length) {
    throw new Error('报销记录中的分组编号重复。');
  }
  const lineIds = new Set(decodedLines.map((line) => line.id));
  const claimed = new Set<string>();
  for (const claim of decodedClaims) {
    for (const id of claim.lineIds) {
      if (!lineIds.has(id)) throw new Error('报销记录中的分组引用了不存在的票据。');
      if (claimed.has(id)) throw new Error('报销记录中的票据被多个分组引用。');
      claimed.add(id);
    }
  }

  const decodedActions = actions.map(decodeAction);
  if (new Set(decodedActions.map((action) => action.id)).size !== decodedActions.length) {
    throw new Error('报销记录中的本地操作日志编号重复。');
  }
  const claimIds = new Set(decodedClaims.map((claim) => claim.id));
  for (const action of decodedActions) {
    if (!claimIds.has(action.claimId)) {
      throw new Error('报销记录中的操作日志引用了不存在的分组。');
    }
  }
  for (const claim of decodedClaims) {
    const related = decodedActions.filter((action) => action.claimId === claim.id);
    if (claim.status === 'draft') {
      if (related.length) throw new Error('报销记录中的草稿分组包含多余的操作日志。');
      continue;
    }
    const submitted = related.filter((action) => action.action === 'submit');
    if (submitted.length !== 1 || submitted[0]?.at !== claim.submittedAt) {
      throw new Error('报销记录中的提交时间与本地操作日志不一致。');
    }
    if (claim.status === 'submitted') continue;
    const approved = related.filter((action) => action.action === 'approve');
    if (
      approved.length !== 1 ||
      approved[0]?.at !== claim.approvedAt ||
      approved[0]?.actor !== claim.approvedBy
    ) {
      throw new Error('报销记录中的审批记录与本地操作日志不一致。');
    }
    if (claim.status === 'approved') continue;
    const reimbursed = related.filter((action) => action.action === 'reimburse');
    if (reimbursed.length !== 1 || reimbursed[0]?.at !== claim.reimbursedAt) {
      throw new Error('报销记录中的报销登记与本地操作日志不一致。');
    }
  }

  return {
    version: expensesVersion,
    lines: decodedLines,
    claims: decodedClaims,
    evidence: decodedEvidence,
    actions: decodedActions,
  };
}

function utf8Bytes(value: string) {
  return new TextEncoder().encode(value).length;
}

export function prepareExpenseSave(book: ExpenseBook): ExpenseBook {
  const json = JSON.stringify(book);
  if (utf8Bytes(json) > 240 * 1024) {
    throw new Error('报销记录接近 256 KiB 上限，请先导出记录并精简票据或导入原文。');
  }
  const decoded = decodeExpenseBook(JSON.parse(json) as Record<string, unknown>);
  if (JSON.stringify(decoded) !== json) {
    throw new Error('报销记录未通过完整性校验，请重新加载后再保存。');
  }
  return decoded;
}

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

function csvField(value: string) {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function buildExpenseCsv(book: ExpenseBook): string {
  const header = [
    '报销分组',
    '分组状态',
    '发票号',
    '开票日期',
    '商户',
    '类别',
    '事由',
    '金额（元）',
    '分组合计（元）',
    '凭证来源',
    '原文行',
    '提交时间',
    '本地审批人',
    '审批时间',
    '报销登记时间',
    '本地报销凭证号',
    '本地操作记录',
  ];
  const evidenceNames = new Map<string, string>(
    book.evidence.map((source) => [source.id, source.name] as const),
  );
  const rows: string[][] = [header];
  const assigned = assignedLineIds(book);

  for (const claim of book.claims) {
    const total = amountText(claimTotal(book, claim));
    const log = book.actions
      .filter((action) => action.claimId === claim.id)
      .map((action) => `${actionLabels[action.action]}：${action.actor}@${action.at}`)
      .join('；');
    for (const line of claimLines(book, claim)) {
      rows.push([
        claim.title,
        statusLabels[claim.status],
        line.invoiceNo,
        line.date,
        line.vendor,
        line.category,
        line.detail,
        amountText(line.amountCents),
        total,
        evidenceNames.get(line.sourceId) ?? '',
        String(line.sourceRow),
        claim.submittedAt ?? '',
        claim.approvedBy ?? '',
        claim.approvedAt ?? '',
        claim.reimbursedAt ?? '',
        claim.reimbursementRef ?? '',
        log,
      ]);
    }
  }

  for (const line of book.lines) {
    if (assigned.has(line.id)) continue;
    rows.push([
      '未归类',
      '未分组',
      line.invoiceNo,
      line.date,
      line.vendor,
      line.category,
      line.detail,
      amountText(line.amountCents),
      '',
      evidenceNames.get(line.sourceId) ?? '',
      String(line.sourceRow),
      '',
      '',
      '',
      '',
      '',
      '',
    ]);
  }

  return `${rows.map((row) => row.map(csvField).join(',')).join('\r\n')}\r\n`;
}

export function expenseFileName(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `报销记录-${year}-${month}-${day}.csv`;
}

/* ------------------------------------------------------------------ */
/* Parsing helpers                                                     */
/* ------------------------------------------------------------------ */

export function parseDate(input: string): string | null {
  const match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(input.normalize('NFKC').trim());
  if (!match) return null;
  const [, year, month, day] = match;
  if (!year || !month || !day) return null;
  const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return isIsoDate(iso) ? iso : null;
}

export function parseAmountCents(input: string): number | null {
  const normalized = input
    .normalize('NFKC')
    .trim()
    .replace(/^[¥￥]\s*/, '')
    .trim();
  const match = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) return null;
  const whole = match[1];
  if (!whole) return null;
  const cents = Number(whole.replace(/,/g, '')) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents > 0 && cents <= MAX_AMOUNT_CENTS ? cents : null;
}
