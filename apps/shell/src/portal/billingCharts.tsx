import { useId } from 'react';
import type { ApiBillingDaily } from '../api/client';

export type UsageRange = 1 | 7 | 30;

export type UsageTotal = {
  spendMicros: number;
  spendPoints?: number;
  promptTokens: number;
  completionTokens: number;
  requests: number;
};

export function sumUsage(points: readonly ApiBillingDaily[]): UsageTotal {
  let spendMicros = 0;
  let spendPoints = 0;
  let hasAllPoints = points.length > 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let requests = 0;

  for (const point of points) {
    spendMicros += point.spendMicros;
    promptTokens += point.promptTokens;
    completionTokens += point.completionTokens;
    requests += point.requests;
    if (point.spendPoints === undefined) hasAllPoints = false;
    else spendPoints += point.spendPoints;
  }

  return {
    spendMicros,
    ...(hasAllPoints ? { spendPoints } : {}),
    promptTokens,
    completionTokens,
    requests,
  };
}

export function barHeights(values: readonly number[]): number[] {
  const max = Math.max(...values, 0);
  return values.map((value) => {
    if (max <= 0 || value <= 0) return 4;
    return Math.max(4, Math.round((value / max) * 100));
  });
}

export function chartGeometry(
  values: readonly number[],
  width: number,
  height: number,
  padding = 10,
): { points: { x: number; y: number }[]; line: string; area: string } {
  const baseline = height - padding;
  const innerWidth = Math.max(0, width - padding * 2);
  const innerHeight = Math.max(0, height - padding * 2);
  const max = Math.max(...values, 0);
  const denominator = Math.max(1, values.length - 1);

  const points = values.map((value, index) => ({
    x: padding + (innerWidth * index) / denominator,
    y: max <= 0 ? baseline : padding + innerHeight * (1 - value / max),
  }));

  if (points.length === 0) {
    return { points, line: '', area: '' };
  }

  const first = points[0]!;
  const last = points[points.length - 1]!;
  const line = points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x},${point.y}`)
    .join(' ');
  const area = `${line} L${last.x},${baseline} L${first.x},${baseline} Z`;
  return { points, line, area };
}

function shortDate(date: string) {
  const segments = date.split('-');
  return segments.length >= 2 ? segments.slice(-2).join('-') : date;
}

export function MiniBars({ values, label }: { values: readonly number[]; label: string }) {
  const heights = barHeights(values);
  return (
    <div className="portal-billing-bars" role="img" aria-label={label}>
      {heights.map((height, index) => (
        <span
          key={index}
          className={index === heights.length - 1 ? 'is-current' : undefined}
          style={{ height: `${height}%` }}
        />
      ))}
    </div>
  );
}

export function SpendTrendChart({
  points,
  currency,
  usePoints,
}: {
  points: readonly ApiBillingDaily[];
  currency: string;
  usePoints: boolean;
}) {
  const gradientId = `portal-billing-trend-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const values = points.map((point) => point.spendMicros);
  const geometry = chartGeometry(values, 600, 180, 24);
  const allZero = values.every((value) => value <= 0);
  const start = points[0]?.date;
  const end = points[points.length - 1]?.date;

  return (
    <div className="portal-billing-trend">
      <svg
        className="portal-billing-trend-svg"
        viewBox="0 0 600 180"
        role="img"
        aria-label={`每日花费趋势${usePoints ? '（点数）' : `（${currency}）`}`}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        <line className="portal-billing-trend-baseline" x1={24} y1={156} x2={576} y2={156} />
        {!allZero && (
          <path
            className="portal-billing-trend-area"
            d={geometry.area}
            fill={`url(#${gradientId})`}
          />
        )}
        {!allZero && <path className="portal-billing-trend-line" d={geometry.line} />}
      </svg>
      {start && end && (
        <div className="portal-billing-trend-labels" aria-hidden="true">
          <span>{shortDate(start)}</span>
          <span>{shortDate(end)}</span>
        </div>
      )}
    </div>
  );
}
