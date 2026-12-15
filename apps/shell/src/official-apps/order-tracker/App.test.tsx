import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import App from './App';
import { sampleEvents } from './orders';

const catalog: ApiApp = {
  id: 'official-order-tracker',
  name: '订单追踪助手',
  entry: 'apps/official-order-tracker',
  version: '1.0.0',
  type: 'native',
  category: 'operations',
  permissions: ['app.open'],
  distribution: 'builtin',
  installed: true,
  plan: 'free',
  priceCents: 0,
  trialDays: 0,
  ratingAvg: 0,
  ratingCount: 0,
  updateAvailable: false,
};

beforeEach(() => {
  let state: ApiOfficialAppUserState = { revision: 0, data: {} };
  vi.spyOn(api, 'getOfficialAppState').mockImplementation(async () => state);
  vi.spyOn(api, 'saveOfficialAppState').mockImplementation(async (_token, _org, _app, input) => {
    state = { revision: input.revision + 1, data: structuredClone(input.data) };
    return state;
  });
  useSessionStore.setState({
    status: 'signedIn',
    token: 'owner',
    user: {
      id: 'owner',
      orgId: 'org',
      email: 'owner@example.test',
      displayName: 'Owner',
      roles: ['owner'],
    },
    apps: [catalog],
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

it('does not discard the last valid order import after a parse failure and reopens a saved owner', async () => {
  const page = render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: '载入样例订单' }));
  const intake = screen.getByRole('region', { name: '订单表' });
  fireEvent.change(within(intake).getByLabelText('粘贴 CSV'), {
    target: { value: '订单号,承运商,运单号,承诺日期\nA,样例,T,2026-02-30' },
  });
  fireEvent.click(within(intake).getByRole('button', { name: '导入' }));
  expect(within(intake).getByRole('alert')).toHaveTextContent('第 2 行');
  fireEvent.click(screen.getByRole('button', { name: /QY-1038/ }));
  fireEvent.change(screen.getByLabelText('跟进人'), { target: { value: '值班组' } });
  fireEvent.change(screen.getByLabelText('跟进记录'), { target: { value: '向承运商核对转运' } });
  fireEvent.click(screen.getByRole('button', { name: '保存订单工作台' }));
  await screen.findByText('订单工作台已保存');
  page.unmount();
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: /QY-1038/ }));
  expect(screen.getByLabelText('跟进人')).toHaveValue('值班组');
  expect(screen.getByLabelText('跟进记录')).toHaveValue('向承运商核对转运');
  expect(
    within(screen.getByRole('list', { name: '物流轨迹' })).getByText('石家庄中转'),
  ).toBeVisible();
});

it('retains notes and assignment but reopens a newly changed anomaly across save and reopen', async () => {
  const page = render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: '载入样例订单' }));
  fireEvent.click(screen.getByRole('button', { name: /QY-1038/ }));
  fireEvent.change(screen.getByLabelText('跟进人'), { target: { value: '值班组' } });
  fireEvent.change(screen.getByLabelText('跟进记录'), { target: { value: '已核对停滞' } });
  fireEvent.click(screen.getByLabelText('已处理'));
  const intake = screen.getByRole('region', { name: '物流轨迹表' });
  const importEvents = (value: string) => {
    fireEvent.change(within(intake).getByLabelText('粘贴 CSV'), { target: { value } });
    fireEvent.click(within(intake).getByRole('button', { name: '导入' }));
  };

  importEvents(sampleEvents.replace(/\n/g, '\r\n'));
  expect(screen.getByLabelText('已处理')).toBeChecked();
  importEvents(sampleEvents + '\nQY-1038,2026-12-04 12:00,拒收,核对退回');
  expect(screen.getByLabelText('已处理')).not.toBeChecked();
  fireEvent.change(screen.getByLabelText('筛选'), { target: { value: 'issues' } });
  expect(screen.getByRole('button', { name: /QY-1038.*物流异常/ })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '保存订单工作台' }));
  await screen.findByText('订单工作台已保存');
  page.unmount();
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: /QY-1038.*物流异常/ }));
  expect(screen.getByLabelText('已处理')).not.toBeChecked();
  expect(screen.getByLabelText('跟进人')).toHaveValue('值班组');
  expect(screen.getByLabelText('跟进记录')).toHaveValue('已核对停滞');
});
