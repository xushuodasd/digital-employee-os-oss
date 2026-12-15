import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiBillingDaily, ApiBillingSummary } from '../api/client';
import { CreditsOverview } from './CreditsOverview';

const orgId = 'test-org';

function daily(lastSpendMicros = 1_500_000): ApiBillingDaily[] {
  return Array.from({ length: 30 }, (_, index) => {
    const isLast = index === 29;
    return {
      date: `2026-12-${String(index + 1).padStart(2, '0')}`,
      spendMicros: isLast ? lastSpendMicros : 0,
      promptTokens: isLast ? 50 : 0,
      completionTokens: isLast ? 30 : 0,
      requests: isLast ? 2 : 0,
    };
  });
}

function summary(
  points: Partial<Pick<ApiBillingSummary, 'daily'>> & { availablePoints?: number } = {},
): ApiBillingSummary {
  return {
    currency: 'CNY',
    wallet: {
      orgId,
      currency: 'CNY',
      balanceMicros: 100_000_000,
      reservedMicros: 0,
      availableMicros: 100_000_000,
      ...(points.availablePoints === undefined
        ? {}
        : {
            balancePoints: points.availablePoints,
            availablePoints: points.availablePoints,
          }),
      updatedAt: '2026-12-05T00:00:00Z',
    },
    budgets: [],
    today: { spendMicros: 0, promptTokens: 0, completionTokens: 0, requests: 0 },
    month: { spendMicros: 1_500_000, promptTokens: 50, completionTokens: 30, requests: 2 },
    costedSpendMicros: 0,
    upstreamCostMicros: 0,
    marginMicros: 0,
    marginPercent: 0,
    byModel: [],
    byApp: [],
    byAgent: [],
    byRun: [],
    daily: daily(),
    alerts: [],
    ...points,
  };
}

afterEach(cleanup);

describe('CreditsOverview', () => {
  it('renders the 30-day metrics and spend trend', () => {
    render(<CreditsOverview summary={summary()} />);

    expect(screen.getByText('近 30 天花费')).toBeInTheDocument();
    expect(screen.getByText('¥1.50')).toBeInTheDocument();
    expect(screen.getByText('Token 数')).toBeInTheDocument();
    expect(screen.getByText('80')).toBeInTheDocument();
    expect(screen.getByText('请求数')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /每日花费/ })).toBeInTheDocument();
  });

  it('links to the usage page and the desktop download', () => {
    render(<CreditsOverview summary={summary()} />);

    expect(screen.getByRole('link', { name: '查看使用统计' })).toHaveAttribute(
      'href',
      '/console/usage',
    );
    expect(screen.getByRole('link', { name: '下载桌面端' })).toHaveAttribute(
      'href',
      '/console/download',
    );
  });

  it('shows the empty copy when the 30-day window has no charges', () => {
    render(<CreditsOverview summary={summary({ daily: daily(0) })} />);

    expect(screen.getByText('近 30 天还没有扣费记录。')).toBeInTheDocument();
  });

  it('formats spend as points when the wallet exposes a points balance', () => {
    render(<CreditsOverview summary={summary({ availablePoints: 10_000 })} />);

    expect(screen.getByText('150 点')).toBeInTheDocument();
  });
});
