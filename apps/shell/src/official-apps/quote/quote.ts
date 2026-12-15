import { newId } from '../../shell/id';

export const MAX_ITEMS = 40;
export const MAX_TITLE = 120;
export const MAX_CUSTOMER = 120;
export const MAX_SERVICE = 120;
export const MAX_UNIT = 24;
export const MAX_NOTE = 3000;

const MAX_QUANTITY = 9999;
// The maximum quantity, price and row count keep the total within safe integer cents.
const MAX_UNIT_CENTS = 9_999_999_999;
const integerFormat = new Intl.NumberFormat('zh-CN');

type QuoteItem = {
  id: string;
  service: string;
  unit: string;
  quantity: number;
  unitPriceCents: number;
};

export type Quote = {
  version: 1;
  title: string;
  customer: string;
  scope: string;
  terms: string;
  items: QuoteItem[];
};

export type DraftItem = Omit<QuoteItem, 'quantity' | 'unitPriceCents'> & {
  quantity: string;
  unitPrice: string;
};

export type QuoteDraft = Omit<Quote, 'items'> & { items: DraftItem[] };

export function newQuoteItem(): DraftItem {
  return { id: newId(), service: '', unit: '项', quantity: '1', unitPrice: '' };
}

function centsToDecimal(cents: number, grouping = false) {
  const yuan = Math.floor(cents / 100);
  const fraction = String(cents % 100).padStart(2, '0');
  return `${grouping ? integerFormat.format(yuan) : yuan}.${fraction}`;
}

export function quoteAmount(cents: number) {
  return '¥' + centsToDecimal(cents, true);
}

export function quoteTotal(quote: Quote) {
  return quote.items.reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0);
}

export function draftFromQuote(quote: Quote): QuoteDraft {
  const items = quote.items.map(({ quantity, unitPriceCents, ...item }) => ({
    ...item,
    quantity: String(quantity),
    unitPrice: centsToDecimal(unitPriceCents),
  }));
  return { ...quote, items: items.length ? items : [newQuoteItem()] };
}

function parsePrice(input: string) {
  const match = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

export function reviewQuote(draft: QuoteDraft) {
  const errors: Record<string, string> = {};
  const quote: Quote = {
    version: 1,
    title: draft.title.trim(),
    customer: draft.customer.trim(),
    scope: draft.scope.trim(),
    terms: draft.terms.trim(),
    items: [],
  };
  if (!quote.title) errors.title = '请输入报价标题。';
  if (!quote.customer) errors.customer = '请输入客户名称。';
  if (!quote.scope) errors.scope = '请填写交付内容或服务边界。';
  if (!draft.items.length) errors.items = '请至少添加一项服务。';

  for (const [index, draftItem] of draft.items.entries()) {
    const { id } = draftItem;
    const service = draftItem.service.trim();
    const unit = draftItem.unit.trim();
    const quantityText = draftItem.quantity.trim();
    const quantity = /^\d{1,4}$/.test(quantityText) ? Number(quantityText) : 0;
    const unitPriceCents = parsePrice(draftItem.unitPrice);
    if (!service) errors[id + ':service'] = `第 ${index + 1} 项缺少服务名称。`;
    if (!unit) errors[id + ':unit'] = `第 ${index + 1} 项缺少计量单位。`;
    if (!quantity) errors[id + ':quantity'] = `第 ${index + 1} 项数量须为 1 至 9999 之间的整数。`;
    if (unitPriceCents === null) {
      errors[id + ':unitPrice'] =
        `第 ${index + 1} 项单价须为 0 至 99,999,999.99 元，最多两位小数。`;
    }
    if (service && unit && quantity && unitPriceCents !== null) {
      quote.items.push({ id, service, unit, quantity, unitPriceCents });
    }
  }

  return { quote, errors, valid: !Object.keys(errors).length };
}

function supportedText(value: unknown, max: number, optional = false): value is string {
  return typeof value === 'string' && value.length <= max && (optional || value.trim().length > 0);
}

function supportedInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function isQuoteItem(value: unknown): value is QuoteItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<QuoteItem>;
  return (
    supportedText(item.id, 60) &&
    supportedText(item.service, MAX_SERVICE) &&
    supportedText(item.unit, MAX_UNIT) &&
    supportedInteger(item.quantity, 1, MAX_QUANTITY) &&
    supportedInteger(item.unitPriceCents, 0, MAX_UNIT_CENTS)
  );
}

export function decodeQuote(data: Record<string, unknown>): Quote {
  if (!Object.keys(data).length) {
    return { version: 1, title: '项目报价单', customer: '', scope: '', terms: '', items: [] };
  }
  const { version, title, customer, scope, terms, items } = data;
  if (
    version !== 1 ||
    !supportedText(title, MAX_TITLE) ||
    !supportedText(customer, MAX_CUSTOMER) ||
    !supportedText(scope, MAX_NOTE) ||
    !supportedText(terms, MAX_NOTE, true) ||
    !Array.isArray(items) ||
    !items.length ||
    items.length > MAX_ITEMS ||
    !items.every(isQuoteItem) ||
    new Set(items.map((item) => item.id)).size !== items.length
  ) {
    throw new Error('无法读取此版本的报价，请重新加载。');
  }
  return {
    version,
    title,
    customer,
    scope,
    terms,
    items: items.map(({ id, service, unit, quantity, unitPriceCents }) => ({
      id,
      service,
      unit,
      quantity,
      unitPriceCents,
    })),
  };
}
