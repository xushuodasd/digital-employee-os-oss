import { expect, it } from 'vitest';
import type { ApiBillingLedgerEntry } from '../api/client';
import { csvText } from '../official-apps/tabular-import/csv';
import { filterLedgerEntries, ledgerCsvRows, parseTopUpMicros } from './billing';

function ledgerEntry(overrides: Partial<ApiBillingLedgerEntry> = {}): ApiBillingLedgerEntry {
  return {
    id: 1,
    requestId: 'req-public-1',
    entryType: 'charge',
    amountMicros: -12_500_000,
    balanceAfterMicros: 87_500_000,
    reservedAfterMicros: 0,
    currency: 'CNY',
    promptTokens: 10,
    completionTokens: 20,
    createdAt: '2026-12-05T04:00:00.000Z',
    ...overrides,
  };
}

it('filters only the current ledger page by type, local date and public query fields', () => {
  const day = new Date(2026, 11, 5, 12).toISOString();
  const nextDay = new Date(2026, 11, 6, 12).toISOString();
  const charge = ledgerEntry({ id: 1, model: 'qiyao-chat', capability: 'chat', createdAt: day });
  const refund = ledgerEntry({
    id: 2,
    entryType: 'refund',
    model: 'qiyao-chat',
    capability: 'chat',
    createdAt: day,
  });
  const nextPage = ledgerEntry({ id: 3, model: 'other-model', createdAt: nextDay });
  const upstreamOnly = ledgerEntry({
    id: 4,
    model: 'hidden-model',
    upstreamRequestId: 'needle',
    createdAt: nextDay,
  });
  const page = [charge, refund, nextPage, upstreamOnly];

  expect(filterLedgerEntries(page, { query: '', day: '2026-12-05', type: 'charge' })).toEqual([
    charge,
  ]);
  expect(filterLedgerEntries(page, { query: '聊天', day: '2026-12-05', type: '' })).toEqual([
    charge,
    refund,
  ]);
  expect(filterLedgerEntries(page, { query: 'needle', day: '', type: '' })).toEqual([]);
});

it('exports only public ledger fields with exact micros and points', () => {
  const entry = ledgerEntry({
    createdAt: '2026-12-05T04:05:06.000Z',
    model: 'qiyao-chat',
    capability: 'chat',
    requestId: 'req-public-visible',
    amountMicros: -12_500_000,
    balanceAfterMicros: 75_000_000,
    amountPoints: -1_250,
    balanceAfterPoints: 7_500,
    upstreamRequestId: 'upstream-secret-id',
    upstreamModel: 'provider-secret-model',
    routeId: 'route-secret',
    usageUnits: { input_tokens_1k: 5 },
  });
  const rows = ledgerCsvRows([entry], true);
  const csv = csvText(rows);

  expect(csv.charCodeAt(0)).toBe(0xfeff);
  expect(csv).toContain('时间（ISO 8601）');
  expect(csv).toContain('金额变动（微单位）');
  expect(csv).toContain('变动后余额（微单位）');
  expect(csv).toContain('2026-12-05T04:05:06.000Z');
  expect(csv).toContain('扣费');
  expect(csv).toContain('qiyao-chat / 聊天');
  expect(csv).toContain('req-public-visible');
  expect(rows[1]?.[5]).toBe(-12_500_000);
  expect(rows[1]?.[6]).toBe(75_000_000);
  expect(csv).toContain('"-12500000"');
  expect(csv).toContain('"75000000"');
  expect(csv).toContain('"-1250"');
  expect(csv).not.toContain(`"'-12500000"`);
  expect(csv).not.toContain('upstream-secret-id');
  expect(csv).not.toContain('provider-secret-model');
  expect(csv).not.toContain('route-secret');
  expect(csv).not.toContain('input_tokens_1k');
  expect(csvText(ledgerCsvRows([entry], false))).not.toContain('点数变动');
});

it('neutralizes formula-like text while negative micros remain numeric values', () => {
  const entry = ledgerEntry({
    model: '=HYPERLINK("https://example.test")',
    capability: '@cmd',
    requestId: '+SUM(A1)',
    amountMicros: -2,
    balanceAfterMicros: 3,
  });
  const csv = csvText(ledgerCsvRows([entry], false));

  expect(csv).toContain(`"'=HYPERLINK(""https://example.test"") / @cmd"`);
  expect(csv).toContain(`"'+SUM(A1)"`);
  expect(csv).toContain('"-2"');
  expect(csv).toContain('"3"');
  expect(csv).not.toContain(`"'-2"`);
});

it.each([
  ['0.01', 10_000],
  ['73.81', 73_810_000],
  ['1000000.00', 1_000_000_000_000],
  ['0', null],
  ['-2', null],
  ['0.001', null],
  ['1e3', null],
  ['1000000.01', null],
])('converts %s CNY using exact fen and the server limits', (input, expected) => {
  expect(parseTopUpMicros(input)).toBe(expected);
});
