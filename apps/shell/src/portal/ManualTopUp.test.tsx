import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api, ApiError, type ApiBillingWallet } from '../api/client';
import { ManualTopUp } from './ManualTopUp';

const props = { token: 'test-token', orgId: 'test-org', userId: 'test-admin', onUpdated: () => {} };

const wallet: ApiBillingWallet = {
  orgId: props.orgId,
  currency: 'CNY',
  balanceMicros: 10_000_000,
  reservedMicros: 0,
  availableMicros: 10_000_000,
  updatedAt: '2026-11-27T00:00:00Z',
};

function confirmAmount(amount: string) {
  fireEvent.change(screen.getByLabelText('加款金额（元）'), { target: { value: amount } });
  fireEvent.click(screen.getByRole('button', { name: '核对金额' }));
  fireEvent.click(screen.getByRole('button', { name: '确认加款' }));
}

afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
});

it.each(['success', 'rejection'])('keeps a new retry after a stale %s', async (outcome) => {
  const requests: {
    resolve: (wallet: ApiBillingWallet) => void;
    reject: (error: Error) => void;
  }[] = [];
  const topUp = vi
    .spyOn(api, 'topUpBillingWallet')
    .mockImplementation(() => new Promise((resolve, reject) => requests.push({ resolve, reject })));

  const firstVisit = render(<ManualTopUp {...props} />);
  confirmAmount('10.00');
  firstVisit.unmount();

  const secondVisit = render(<ManualTopUp {...props} />);
  fireEvent.click(screen.getByRole('button', { name: '重试这笔加款' }));
  expect(topUp.mock.calls[1]).toEqual(topUp.mock.calls[0]);
  await act(async () => requests[1]?.resolve(wallet));
  await screen.findByRole('status');
  confirmAmount('10.00');
  expect(topUp.mock.calls[2]?.slice(2)).toEqual([10_000_000, expect.any(String)]);
  expect(topUp.mock.calls[2]?.[3]).not.toBe(topUp.mock.calls[0]?.[3]);

  await act(async () => {
    if (outcome === 'success') requests[0]?.resolve(wallet);
    else requests[0]?.reject(new ApiError(409, 'CONFLICT', 'Rejected'));
  });
  secondVisit.unmount();
  render(<ManualTopUp {...props} />);
  fireEvent.click(screen.getByRole('button', { name: '重试这笔加款' }));
  expect(topUp.mock.calls[3]).toEqual(topUp.mock.calls[2]);
});
