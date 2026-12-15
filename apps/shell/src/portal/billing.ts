import type { ApiBillingLedgerEntry } from '../api/client';
import type { ModelCapability } from '../api/modelOperations';
import { capabilityLabels } from './modelOperationForm';

export const ledgerLabels: Record<ApiBillingLedgerEntry['entryType'], string> = {
  recharge: '充值',
  charge: '扣费',
  reserve: '预扣',
  release: '释放',
  refund: '退款',
  pilot_initial: '内测首笔额度',
  pilot_extra: '内测追加额度',
};

const ledgerDayFormat = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function filterLedgerEntries(
  items: readonly ApiBillingLedgerEntry[],
  filter: { query: string; day: string; type: string },
) {
  const query = filter.query.trim().toLowerCase();
  return items.filter(
    (entry) =>
      (!filter.type || entry.entryType === filter.type) &&
      (!filter.day || ledgerDayFormat.format(new Date(entry.createdAt)) === filter.day) &&
      (!query ||
        [
          entry.model,
          entry.capability,
          capabilityLabels[entry.capability as ModelCapability],
          entry.requestId,
        ].some((part) => part?.toLowerCase().includes(query))),
  );
}

export function ledgerCsvRows(
  items: readonly ApiBillingLedgerEntry[],
  usePoints: boolean,
): (string | number)[][] {
  const headers: (string | number)[] = [
    '时间（ISO 8601）',
    '类型',
    '模型/能力',
    '请求编号',
    '币种',
    '金额变动（微单位）',
    '变动后余额（微单位）',
  ];
  if (usePoints) headers.push('点数变动（点）', '变动后点数（点）');
  return [
    headers,
    ...items.map((entry) => {
      const capability = entry.capability
        ? (capabilityLabels[entry.capability as ModelCapability] ?? entry.capability)
        : undefined;
      const row: (string | number)[] = [
        entry.createdAt,
        ledgerLabels[entry.entryType],
        [entry.model, capability].filter(Boolean).join(' / '),
        entry.requestId,
        entry.currency,
        entry.amountMicros,
        entry.balanceAfterMicros,
      ];
      if (usePoints) row.push(entry.amountPoints ?? '', entry.balanceAfterPoints ?? '');
      return row;
    }),
  ];
}

export function formatMoney(micros: number, currency: string) {
  return new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  }).format(micros / 1_000_000);
}

const maxTopUpMicros = 1_000_000_000_000;
export const microsPerPoint = 10_000;
const pointsFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 });
const unitPointsFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 });

export function formatPoints(points: number) {
  return `${pointsFormat.format(points)} 点`;
}

export function formatUnitPoints(points: number) {
  return `${unitPointsFormat.format(points)} 点`;
}

export function formatQiyaoAmount(micros: number, currency: string, points?: number) {
  if (points !== undefined) return formatPoints(points);
  return currency === 'CNY' ? formatPoints(micros / microsPerPoint) : formatMoney(micros, currency);
}

export function parsePointsMicros(value: string): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const micros = Number(value) * microsPerPoint;
  return Number.isSafeInteger(micros) && micros > 0 && micros <= maxTopUpMicros ? micros : null;
}

export function parseTopUpMicros(value: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) {
    return null;
  }
  const fen = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  const micros = fen * 10_000;
  return Number.isSafeInteger(fen) && micros > 0 && micros <= maxTopUpMicros ? micros : null;
}
