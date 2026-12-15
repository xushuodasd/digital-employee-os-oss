import { describe, expect, it } from 'vitest';
import {
  defaultWindows,
  formatMoney,
  parseAdImport,
  type AdRow,
  type PlannedEdit,
} from './adOperations';
import {
  breakdownBy,
  comparisonOf,
  explainChanges,
  metricsOf,
  projectEdits,
  suggestReviews,
  totalsOf,
} from './analysis';

const source = `日期,计划,素材,费用,展示,点击,订单,收入
2026-11-17,外套计划,短视频A,1000.00,40000,800,40,4000.00
2026-11-18,杯具计划,图文B,500.00,20000,200,10,1000.00
2026-11-24,外套计划,短视频A,1500.00,60000,1500,60,9000.00
2026-11-25,杯具计划,图文B,600.00,30000,300,0,0.00`;

function fixture(): {
  rows: AdRow[];
  current: { start: string; end: string };
  baseline: { start: string; end: string };
} {
  const imported = parseAdImport(source);
  if (!imported.ok) throw new Error('fixture must parse');
  const windows = defaultWindows(imported.rows);
  return { rows: imported.rows, ...windows };
}

describe('投放概览与对比', () => {
  it('sums exact money and guards zero-denominator ratios', () => {
    const { rows, current, baseline } = fixture();
    const comparison = comparisonOf(rows, current, baseline);

    expect(comparison.current).toEqual({
      rows: 2,
      spendCents: 210_000,
      revenueCents: 900_000,
      impressions: 90_000,
      clicks: 1800,
      orders: 60,
    });
    expect(comparison.baseline.spendCents).toBe(150_000);
    expect(formatMoney(comparison.current.spendCents)).toBe('¥2,100.00');
    expect(comparison.currentMetrics.roas).toBeCloseTo(900_000 / 210_000, 8);
    expect(comparison.currentMetrics.ctr).toBeCloseTo(0.02, 8);
    expect(comparison.currentMetrics.cpaCents).toBe(3500);

    const empty = metricsOf(totalsOf([]));
    expect(empty).toEqual({ ctr: null, cvr: null, cpaCents: null, roas: null });
  });

  it('explains campaign and material spend/revenue drivers exactly', () => {
    const { rows, current, baseline } = fixture();
    const explanation = explainChanges(rows, current, baseline);

    expect(explanation.campaign).toContain('费用较对比期增加 ¥600.00');
    expect(explanation.campaign).toContain('「外套计划」+¥500.00');
    expect(explanation.campaign).toContain('「杯具计划」-¥1,000.00');
    expect(explanation.material).toContain('素材');

    const campaignRows = breakdownBy(rows, current, baseline, 'campaign');
    expect(campaignRows.find((row) => row.name === '外套计划')).toMatchObject({
      spendDelta: 50_000,
      revenueDelta: 500_000,
      ordersDelta: 20,
    });
  });

  it('returns guarded comparisons when one window has no rows', () => {
    const { rows, current } = fixture();
    const comparison = comparisonOf(rows, current, { start: '2026-10-01', end: '2026-10-07' });
    expect(comparison.baseline.spendCents).toBe(0);
    expect(comparison.baselineMetrics.roas).toBeNull();
    const explanation = explainChanges(rows, current, {
      start: '2026-10-01',
      end: '2026-10-07',
    });
    expect(explanation.campaign).toContain('对比期没有明细');
  });
});

describe('试算与人工待办', () => {
  it('projects planned spend at the current campaign efficiency', () => {
    const { rows, current } = fixture();
    const edits: PlannedEdit[] = [
      {
        id: 'e1',
        campaign: '外套计划',
        mode: 'amount',
        amountCents: -30_000,
        percentBasisPoints: 0,
        note: '压缩预算',
      },
    ];
    const projection = projectEdits(rows, current, edits);

    expect(projection.spendCents).toBe(180_000);
    expect(projection.revenueCents).toBe(720_000);
    expect(projection.orders).toBe(48);
    expect(projection.roas).toBeCloseTo(4, 8);
    expect(projection.forecasts.find((forecast) => forecast.campaign === '外套计划')).toMatchObject(
      {
        edited: true,
        plannedSpendCents: 120_000,
        plannedRevenueCents: 720_000,
        plannedOrders: 48,
      },
    );

    const stopped = projectEdits(rows, current, [
      {
        id: 'e2',
        campaign: '外套计划',
        mode: 'percent',
        amountCents: 0,
        percentBasisPoints: -10_000,
        note: '',
      },
    ]);
    expect(stopped.forecasts.find((forecast) => forecast.campaign === '外套计划')).toMatchObject({
      plannedSpendCents: 0,
      plannedRevenueCents: 0,
      plannedOrders: 0,
    });
  });

  it('suggests concrete review items for zero orders and spend swings', () => {
    const { rows, current, baseline } = fixture();
    const suggestions = suggestReviews(rows, current, baseline);
    const titles = suggestions.map((suggestion) => suggestion.title);

    expect(titles).toContain('「杯具计划」有费用无成交');
    expect(suggestions.some((suggestion) => suggestion.title.includes('费用较对比期变化'))).toBe(
      true,
    );
    expect(suggestions.length).toBeLessThanOrEqual(5);
  });
});
