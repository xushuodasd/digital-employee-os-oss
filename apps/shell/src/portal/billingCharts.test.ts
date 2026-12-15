import { describe, expect, it } from 'vitest';
import { barHeights, chartGeometry, sumUsage } from './billingCharts';

describe('sumUsage', () => {
  it('adds spend, tokens and requests', () => {
    const total = sumUsage([
      {
        date: '2026-12-04',
        spendMicros: 1_000,
        spendPoints: 0.1,
        promptTokens: 10,
        completionTokens: 5,
        requests: 2,
      },
      {
        date: '2026-12-05',
        spendMicros: 3_000,
        spendPoints: 0.3,
        promptTokens: 30,
        completionTokens: 15,
        requests: 4,
      },
    ]);
    expect(total).toMatchObject({
      spendMicros: 4_000,
      spendPoints: 0.4,
      promptTokens: 40,
      completionTokens: 20,
      requests: 6,
    });
  });

  it('omits points when any day lacks them', () => {
    const total = sumUsage([
      {
        date: '2026-12-05',
        spendMicros: 1_000,
        promptTokens: 1,
        completionTokens: 1,
        requests: 1,
      },
    ]);
    expect(total.spendPoints).toBeUndefined();
  });
});

describe('barHeights', () => {
  it('keeps empty days at the 4% floor', () => {
    expect(barHeights([0, 0, 0])).toEqual([4, 4, 4]);
  });

  it('scales the largest value to 100', () => {
    expect(barHeights([0, 50, 100])).toEqual([4, 50, 100]);
  });
});

describe('chartGeometry', () => {
  it('spreads points across the width and stays inside padding', () => {
    const geometry = chartGeometry([0, 50, 100], 300, 100, 10);
    expect(geometry.points).toHaveLength(3);
    expect(geometry.points[0]?.x).toBe(10);
    expect(geometry.points[2]?.x).toBe(290);
    for (const point of geometry.points) {
      expect(point.y).toBeGreaterThanOrEqual(10);
      expect(point.y).toBeLessThanOrEqual(90);
    }
    expect(geometry.area.endsWith('Z')).toBe(true);
    expect(geometry.points[2]?.y).toBe(10);
  });

  it('keeps all-zero values on the baseline', () => {
    const geometry = chartGeometry([0, 0, 0], 100, 80, 10);
    expect(geometry.points.map((point) => point.y)).toEqual([70, 70, 70]);
    expect(geometry.line).toContain('M');
  });
});
