import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, type ApiBillingDaily, type ApiBillingSummary } from '../api/client';
import { ConsoleUsage } from './ConsoleUsage';

const token = 'test-token';
const orgId = 'test-org';

function daily(): ApiBillingDaily[] {
  return [
    { date: '2026-11-29', spendMicros: 0, promptTokens: 0, completionTokens: 0, requests: 0 },
    { date: '2026-11-30', spendMicros: 0, promptTokens: 0, completionTokens: 0, requests: 0 },
    { date: '2026-12-01', spendMicros: 0, promptTokens: 0, completionTokens: 0, requests: 0 },
    { date: '2026-12-02', spendMicros: 0, promptTokens: 0, completionTokens: 0, requests: 0 },
    { date: '2026-12-03', spendMicros: 0, promptTokens: 0, completionTokens: 0, requests: 0 },
    { date: '2026-12-04', spendMicros: 0, promptTokens: 0, completionTokens: 0, requests: 0 },
    {
      date: '2026-12-05',
      spendMicros: 2_000_000,
      promptTokens: 80,
      completionTokens: 40,
      requests: 4,
    },
  ];
}

function summary(overrides: Partial<ApiBillingSummary> = {}): ApiBillingSummary {
  return {
    currency: 'CNY',
    wallet: {
      orgId,
      currency: 'CNY',
      balanceMicros: 100_000_000,
      reservedMicros: 0,
      availableMicros: 100_000_000,
      updatedAt: '2026-12-05T00:00:00Z',
    },
    budgets: [],
    today: { spendMicros: 2_000_000, promptTokens: 80, completionTokens: 40, requests: 4 },
    month: { spendMicros: 2_000_000, promptTokens: 80, completionTokens: 40, requests: 4 },
    costedSpendMicros: 0,
    upstreamCostMicros: 0,
    marginMicros: 0,
    marginPercent: 0,
    byModel: [
      {
        key: 'deos-fast',
        spendMicros: 1_500_000,
        promptTokens: 60,
        completionTokens: 40,
        requests: 3,
      },
      {
        key: '',
        spendMicros: 500_000,
        promptTokens: 20,
        completionTokens: 0,
        requests: 1,
      },
    ],
    byApp: [],
    byAgent: [],
    byRun: [],
    daily: daily(),
    alerts: [],
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ConsoleUsage', () => {
  it('loads the default 7-day range and renders totals and models', async () => {
    const billingSummary = vi.spyOn(api, 'billingSummary').mockResolvedValue(summary());

    render(<ConsoleUsage token={token} orgId={orgId} canRead />);

    expect(await screen.findByText('¥2.00')).toBeInTheDocument();
    expect(await screen.findByText('4')).toBeInTheDocument();
    expect(await screen.findByText('120')).toBeInTheDocument();
    expect(screen.getAllByText('deos-fast').length).toBeGreaterThan(0);
    expect(screen.getAllByText('未归属模型').length).toBeGreaterThan(0);
    expect(billingSummary).toHaveBeenCalledWith(token, orgId, 7);
  });

  it('switches ranges and refetches with the selected days', async () => {
    const billingSummary = vi.spyOn(api, 'billingSummary').mockResolvedValue(summary());

    render(<ConsoleUsage token={token} orgId={orgId} canRead />);
    await screen.findByText('¥2.00');

    fireEvent.click(screen.getByRole('button', { name: '今天' }));

    await waitFor(() => expect(billingSummary).toHaveBeenCalledWith(token, orgId, 1));
    expect(screen.getByRole('button', { name: '今天' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '近 7 天' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('shows the empty state when no model usage is recorded', async () => {
    vi.spyOn(api, 'billingSummary').mockResolvedValue(
      summary({
        byModel: [],
        daily: daily().map((point) => ({
          ...point,
          spendMicros: 0,
          promptTokens: 0,
          completionTokens: 0,
          requests: 0,
        })),
      }),
    );

    render(<ConsoleUsage token={token} orgId={orgId} canRead />);

    expect(await screen.findByText('所选范围内还没有模型调用记录。')).toBeInTheDocument();
  });

  it('does not request data without billing read permission', async () => {
    const billingSummary = vi.spyOn(api, 'billingSummary');

    render(<ConsoleUsage token={token} orgId={orgId} canRead={false} />);

    expect(await screen.findByText('当前账号没有查看使用统计的权限。')).toBeInTheDocument();
    expect(billingSummary).not.toHaveBeenCalled();
  });
});
