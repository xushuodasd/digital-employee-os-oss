import { describe, expect, it } from 'vitest';
import {
  MAX_AMOUNT_CENTS,
  buildExpenseCsv,
  claimTotal,
  createClaim,
  decodeExpenseBook,
  emptyBook,
  findDuplicates,
  formatCents,
  importExpenseText,
  parseAmountCents,
  parseExpenseText,
  prepareExpenseSave,
  transitionClaim,
  type ExpenseBook,
} from './expenses';

const importedAt = '2026-12-04T08:00:00.000Z';
const createdAt = '2026-12-04T08:05:00.000Z';
const submittedAt = '2026-12-04T08:10:00.000Z';
const approvedAt = '2026-12-04T08:15:00.000Z';
const reimbursedAt = '2026-12-04T08:20:00.000Z';

const twoRowCsv = [
  '日期,商户,发票号,类别,金额,事由',
  '2026-11-02,示例宾馆（合成）,DEMO-20261102-01,住宿,680.00,项目驻场住宿',
  '2026-11-03,示例交通（合成）,DEMO-20261103-02,交通,42.50,现场往返地铁',
].join('\n');

function bookFrom(text: string) {
  const result = importExpenseText(emptyBook(), text, '测试.csv', importedAt);
  if (!result.ok) throw new Error(result.errors.join('；'));
  return result.book;
}

function addClaim(
  book: ExpenseBook,
  title = '十一月上海出差',
  lineIds = book.lines.map((line) => line.id),
) {
  const result = createClaim(book, title, lineIds, createdAt);
  if (!result.ok) throw new Error(result.reason);
  return result.book;
}

function firstClaim(book: ExpenseBook) {
  const claim = book.claims[0];
  if (!claim) throw new Error('missing claim');
  return claim;
}

function advance(
  book: ExpenseBook,
  action: 'submit' | 'approve' | 'reimburse',
  extra: { confirmChecked?: boolean; reference?: string } = {},
) {
  const at = action === 'submit' ? submittedAt : action === 'approve' ? approvedAt : reimbursedAt;
  return transitionClaim(book, {
    claimId: firstClaim(book).id,
    action,
    actor: '林青',
    at,
    ...extra,
  });
}

function completedBook(text = twoRowCsv) {
  let book = addClaim(bookFrom(text));
  const submitted = advance(book, 'submit');
  if (!submitted.ok) throw new Error(submitted.reason);
  book = submitted.book;
  const approved = advance(book, 'approve', { confirmChecked: true });
  if (!approved.ok) throw new Error(approved.reason);
  book = approved.book;
  const reimbursed = advance(book, 'reimburse', { reference: 'BX-2026-011' });
  if (!reimbursed.ok) throw new Error(reimbursed.reason);
  return reimbursed.book;
}

describe('票据导入', () => {
  it('parses quoted comma CSV into minor units and reports the failing source row', () => {
    const parsed = parseExpenseText(
      [
        '日期,商户,发票号,类别,金额,事由',
        '2026/11/2,"示例宾馆, 东楼",DEMO-001,住宿,"¥1,280.50","含,早餐"',
        '这不是一行有效票据',
      ].join('\n'),
    );

    expect(parsed.rowCount).toBe(2);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]).toMatchObject({
      date: '2026-11-02',
      vendor: '示例宾馆, 东楼',
      invoiceNo: 'DEMO-001',
      amountCents: 128_050,
      detail: '含,早餐',
      sourceRow: 2,
    });
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.errors[0]).toContain('第 3 行');
  });

  it('supports tab-separated text and keeps amounts in integer minor units', () => {
    const parsed = parseExpenseText(
      ['日期\t商户\t金额\t发票号', '2026-11-05\t示例出租车\t35.5\tDEMO-T-1'].join('\n'),
    );
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows[0]).toMatchObject({ vendor: '示例出租车', amountCents: 3550 });

    expect(parseAmountCents('¥1,000,000.00')).toBe(MAX_AMOUNT_CENTS);
    expect(parseAmountCents('0')).toBeNull();
    expect(parseAmountCents('1.234')).toBeNull();
    expect(parseAmountCents('12,34')).toBeNull();
    expect(parseAmountCents('1000000.01')).toBeNull();
  });

  it('preserves the raw source and flags duplicate invoice numbers and same-day amounts', () => {
    const source = [
      '日期,商户,发票号,类别,金额,事由',
      '2026-11-02,示例甲,FP-1,交通,10.00,',
      '2026-11-02,示例乙,FP-1,交通,20.00,',
      '2026-11-03,示例丙,,餐饮,30.00,',
      '2026-11-03,示例丙,,餐饮,30.00,',
      '2026-11-04,示例丁,FP-9,办公,40.00,',
    ].join('\n');
    const result = importExpenseText(emptyBook(), source, '重复票据.csv', importedAt);
    if (!result.ok) throw new Error(result.errors.join('；'));

    expect(result.book.evidence).toHaveLength(1);
    expect(result.book.evidence[0]?.body).toBe(source);
    expect(result.imported).toBe(5);
    expect(result.duplicateCount).toBe(4);

    const duplicates = findDuplicates(result.book.lines);
    const [first, second, third, fourth, fifth] = result.book.lines;
    expect(duplicates.get(first?.id ?? '')?.reason).toContain('发票号');
    expect(duplicates.get(second?.id ?? '')?.lineIds).toContain(first?.id);
    expect(duplicates.get(third?.id ?? '')?.reason).toContain('同商户');
    expect(duplicates.get(fourth?.id ?? '')?.reason).toContain('同商户');
    expect(duplicates.has(fifth?.id ?? '')).toBe(false);
  });
});

describe('本地状态流转', () => {
  it('refuses out-of-order approval before submission', () => {
    const book = addClaim(bookFrom(twoRowCsv));
    const result = advance(book, 'approve', { confirmChecked: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('请先提交分组');
  });

  it('requires a checked review before local approval and records the actor and action', () => {
    const book = addClaim(bookFrom(twoRowCsv));
    const submitted = advance(book, 'submit');
    if (!submitted.ok) throw new Error(submitted.reason);

    const refused = advance(submitted.book, 'approve');
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reason).toContain('请先勾选确认');

    const approved = advance(submitted.book, 'approve', { confirmChecked: true });
    if (!approved.ok) throw new Error(approved.reason);
    expect(firstClaim(approved.book)).toMatchObject({
      status: 'approved',
      submittedAt,
      approvedAt,
      approvedBy: '林青',
    });
    expect(approved.book.actions.map(({ action, actor }) => [action, actor])).toEqual([
      ['submit', '林青'],
      ['approve', '林青'],
    ]);

    const missingReference = advance(approved.book, 'reimburse');
    expect(missingReference.ok).toBe(false);
    if (!missingReference.ok) expect(missingReference.reason).toContain('请填写本地报销凭证号');

    const reimbursed = advance(approved.book, 'reimburse', { reference: 'BX-2026-011' });
    if (!reimbursed.ok) throw new Error(reimbursed.reason);
    expect(firstClaim(reimbursed.book)).toMatchObject({
      status: 'reimbursed',
      approvedBy: '林青',
      reimbursementRef: 'BX-2026-011',
      reimbursedAt,
    });
    expect(reimbursed.book.actions.map(({ action }) => action)).toEqual([
      'submit',
      'approve',
      'reimburse',
    ]);
    expect(prepareExpenseSave(reimbursed.book)).toEqual(reimbursed.book);
  });

  it('refuses to submit a claim while a duplicate ticket remains in the book', () => {
    const source = [
      '日期,商户,发票号,类别,金额,事由',
      '2026-11-02,示例甲,FP-1,交通,10.00,',
      '2026-11-02,示例乙,FP-1,交通,20.00,',
    ].join('\n');
    const book = addClaim(bookFrom(source));
    const result = advance(book, 'submit');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('疑似重复票据');
  });
});

describe('保存校验与导出', () => {
  it('rejects inconsistent persisted payloads with the same decoder used for loading', () => {
    const book = completedBook();
    const broken = structuredClone(book);
    firstClaim(broken).status = 'reimbursed';
    broken.claims[0] = {
      ...firstClaim(broken),
      reimbursedAt: undefined,
      reimbursementRef: undefined,
    };
    expect(() => prepareExpenseSave(broken)).toThrow('本地报销登记');

    const dangling = structuredClone(book);
    firstClaim(dangling).lineIds = ['missing-line'];
    expect(() => decodeExpenseBook(dangling as unknown as Record<string, unknown>)).toThrow(
      '不存在的票据',
    );

    expect(decodeExpenseBook({})).toEqual(emptyBook());
    expect(() => decodeExpenseBook({ version: 2 })).toThrow('版本');
  });

  it('exports a CSV record with minor-unit amounts, local approval data and safe fields', () => {
    const formulaCsv = [
      '日期,商户,发票号,类别,金额,事由',
      '2026-11-02,"=SUM(1,2)",DEMO-F-1,办公,100.00,"说明,含逗号"',
    ].join('\n');
    const book = completedBook(formulaCsv);
    const csv = buildExpenseCsv(book);

    expect(csv).toContain('报销分组,分组状态,发票号');
    expect(csv).toContain('已报销');
    expect(csv).toContain('100.00');
    expect(csv).toContain('BX-2026-011');
    expect(csv).toContain('林青');
    expect(csv).toContain('本地审批：林青@2026-12-04T08:15:00.000Z');
    expect(csv).toContain(`"'=SUM(1,2)"`);
  });
});

describe('金额展示', () => {
  it('keeps grouped totals exact in minor units', () => {
    const book = bookFrom(twoRowCsv);
    expect(book.lines.map((line) => line.amountCents)).toEqual([68_000, 4_250]);
    const claimed = addClaim(book);
    expect(claimTotal(claimed, firstClaim(claimed))).toBe(72_250);
    expect(formatCents(72_250)).toBe('¥722.50');
  });
});
