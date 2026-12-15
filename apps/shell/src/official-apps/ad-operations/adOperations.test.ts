import { describe, expect, it } from 'vitest';
import {
  MAX_MONEY_CENTS,
  decodeAdOperations,
  defaultWindows,
  formatCount,
  formatMetricValue,
  formatMoney,
  formatSignedMoney,
  metricChangeText,
  parseAdImport,
  reviewAdOperations,
  type AdOperationsDraft,
} from './adOperations';

const source = `日期,计划,素材,费用,展示,点击,订单,收入
2026-11-17,外套计划,短视频A,1000.00,40000,800,40,4000.00
2026-11-18,杯具计划,图文B,500.00,20000,200,10,1000.00
2026-11-24,外套计划,短视频A,1500.00,60000,1500,60,9000.00
2026-11-25,杯具计划,图文B,600.00,30000,300,0,0.00`;

function draftFor(value = source): AdOperationsDraft {
  const imported = parseAdImport(value);
  if (!imported.ok) throw new Error(imported.issues[0]?.message);
  const windows = defaultWindows(imported.rows);
  return {
    version: 1,
    title: '测试复盘',
    sourceName: '粘贴文本',
    sourceText: value,
    appliedSourceText: value,
    importedAt: '2026-12-04T00:00:00.000Z',
    rows: imported.rows,
    current: windows.current,
    baseline: windows.baseline,
    edits: [],
    reviews: [],
  };
}

describe('投放数据导入', () => {
  it('parses quoted CSV fields, aliases and exact money in cents', () => {
    const imported = parseAdImport(`日期,计划,素材,费用,展示,点击,订单,收入
2026-12-01,"计划, A","素材""B""","1,234.56",1000,50,5,2000`);

    expect(imported.ok).toBe(true);
    expect(imported.rows).toHaveLength(1);
    expect(imported.rows[0]).toMatchObject({
      date: '2026-12-01',
      campaign: '计划, A',
      material: '素材"B"',
      spendCents: 123_456,
      impressions: 1000,
      clicks: 50,
      orders: 5,
      revenueCents: 200_000,
    });

    const tsv = parseAdImport(`date\tcampaign\tmaterial\tspend\timpressions\tclicks\torders\trevenue
2026/12/1\tA\tB\t10.5\t100\t10\t1\t20`);
    expect(tsv.ok).toBe(true);
    expect(tsv.rows[0]).toMatchObject({ date: '2026-12-01', spendCents: 1050 });
  });

  it('keeps the import visible as line feedback when headers or amounts are invalid', () => {
    const missing = parseAdImport(`日期,计划,素材,费用,展示,点击,订单
2026-12-01,A,B,10,100,10,1`);
    expect(missing.ok).toBe(false);
    expect(missing.issues[0]?.message).toContain('收入');

    const badMoney = parseAdImport(`日期,计划,素材,费用,展示,点击,订单,收入
2026-12-01,A,B,12.345,100,10,1,20`);
    expect(badMoney.ok).toBe(false);
    expect(badMoney.issues[0]).toMatchObject({ line: 2 });
    expect(badMoney.issues[0]?.message).toContain('费用');
    expect(badMoney.rows).toEqual([]);

    const badDate = parseAdImport(`日期,计划,素材,费用,展示,点击,订单,收入
2026-02-30,A,B,10,100,10,1,20`);
    expect(badDate.ok).toBe(false);
    expect(badDate.issues[0]?.message).toContain('日期');
  });
});

describe('复盘保存边界', () => {
  it('converts draft edits to exact persisted limits and rejects a mismatched source', () => {
    const draft = draftFor();
    draft.edits = [
      { id: 'e1', campaign: '外套计划', mode: 'amount', value: '-300', note: '压缩预算' },
    ];
    const reviewed = reviewAdOperations(draft);
    expect(reviewed.valid).toBe(true);
    expect(reviewed.state.edits[0]).toEqual({
      id: 'e1',
      campaign: '外套计划',
      mode: 'amount',
      amountCents: -30_000,
      percentBasisPoints: 0,
      note: '压缩预算',
    });

    const mismatched = reviewAdOperations({ ...draft, sourceText: `${draft.sourceText}\n` });
    expect(mismatched.valid).toBe(false);
    expect(Object.values(mismatched.errors).join('')).toContain('尚未应用导入');
  });

  it('runs the same decoder on the canonical payload and rejects tampering', () => {
    const reviewed = reviewAdOperations(draftFor());
    expect(reviewed.valid).toBe(true);
    const decoded = decodeAdOperations(reviewed.state);
    expect(decoded.rows).toHaveLength(4);
    expect(decoded.current).toEqual({ start: '2026-11-19', end: '2026-11-25' });

    expect(() =>
      decodeAdOperations({
        ...decoded,
        rows: decoded.rows.map((row, index) => (index === 0 ? { ...row, spendCents: -1 } : row)),
      }),
    ).toThrow('无法读取');

    expect(() => decodeAdOperations({ ...decoded, sourceText: '' })).toThrow('无法读取');

    expect(() =>
      decodeAdOperations({
        ...decoded,
        edits: [
          {
            id: 'e1',
            campaign: '外套计划',
            mode: 'percent',
            amountCents: 0,
            percentBasisPoints: -20_000,
            note: '',
          },
        ],
      }),
    ).toThrow('无法读取');
  });
});

describe('金额与比例显示', () => {
  it('formats exact money, guards zero denominators and labels comparison changes', () => {
    expect(formatMoney(210_000)).toBe('¥2,100.00');
    expect(formatMoney(MAX_MONEY_CENTS)).toBe('¥1,000,000,000.00');
    expect(formatSignedMoney(-100_000)).toBe('-¥1,000.00');
    expect(formatCount(90_000)).toBe('90,000');
    expect(formatMetricValue('percent', null)).toBe('—');
    expect(metricChangeText('ratio', null, 3.3)).toBe('无法比较（分母为 0）');
    expect(metricChangeText('money', 210_000, 0)).toBe('增加 ¥2,100.00（对比期无数据）');
    expect(metricChangeText('percent', 0.02, 0.0167)).toBe('+0.33 个百分点');
  });
});
