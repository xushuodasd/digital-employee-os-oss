import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import App from './App';

const app: ApiApp = {
  id: 'official-milk-tea',
  name: '奶茶选择器',
  entry: 'apps/official-milk-tea',
  version: '1.0.0',
  type: 'native',
  category: 'content',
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
const fixture = {
  name: '茶档样例',
  drinks: [
    {
      id: 'plum',
      name: '青梅冷泡',
      kind: '果茶',
      priceCents: 1350,
      sugar: ['无糖', '半糖'],
      ice: ['少冰', '常温'],
      toppings: [{ id: 'jelly', name: '茉莉冻', priceCents: 150 }],
    },
    {
      id: 'thick',
      name: '焦糖燕麦',
      kind: '奶茶',
      priceCents: 2050,
      sugar: ['全糖'],
      ice: ['少冰'],
      toppings: [],
    },
  ],
};

beforeEach(() => {
  let data: ApiOfficialAppUserState = { revision: 0, data: {} };
  vi.spyOn(api, 'getOfficialAppState').mockImplementation(async () => data);
  vi.spyOn(api, 'saveOfficialAppState').mockImplementation(async (_token, _org, _app, input) => {
    data = { revision: input.revision + 1, data: structuredClone(input.data) };
    return data;
  });
  useSessionStore.setState({
    status: 'signedIn',
    token: 'owner',
    user: {
      id: 'owner',
      orgId: 'demo',
      email: 'owner@example.test',
      displayName: 'Owner',
      roles: ['owner'],
    },
    apps: [app],
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

it('uses an actual replacement menu, keeps it during a failure, and retries the source', async () => {
  const fetchMenu = vi
    .fn()
    .mockResolvedValueOnce(Response.json(fixture))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ...fixture, name: '另一家茶档' }));
  vi.stubGlobal('fetch', fetchMenu);
  render(<App />);
  await screen.findByText('本地示例菜单');
  fireEvent.change(screen.getByLabelText('菜单 API 地址'), {
    target: { value: 'http://127.0.0.1:5150/menu' },
  });
  fireEvent.click(screen.getByRole('button', { name: '连接菜单 API' }));
  await screen.findByText('茶档样例');
  fireEvent.click(screen.getByRole('button', { name: '连接菜单 API' }));
  await screen.findByRole('alert');
  expect(screen.getByText('茶档样例')).toBeVisible();
  expect(screen.getByRole('button', { name: /青梅冷泡/ })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '重试连接' }));
  expect(await screen.findByText('另一家茶档')).toBeVisible();
  expect(fetchMenu.mock.calls[0]?.[1]).toMatchObject({ credentials: 'omit', redirect: 'error' });
});

it('builds a priced recipe from offered options and restores its favorite after reopening', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      Response.json({
        ...fixture,
        extra: 'unrelated host data',
        drinks: fixture.drinks.map((drink) => ({ ...drink, internalStock: 10 })),
      }),
    ),
  );
  const view = render(<App />);
  await screen.findByText('本地示例菜单');
  fireEvent.change(screen.getByLabelText('菜单 API 地址'), {
    target: { value: 'https://menu.example.test/drinks' },
  });
  fireEvent.click(screen.getByRole('button', { name: '连接菜单 API' }));
  await screen.findByText('茶档样例');
  fireEvent.change(screen.getByLabelText('预算上限（元）'), { target: { value: '15' } });
  fireEvent.change(screen.getByLabelText('偏好糖度'), { target: { value: '无糖' } });
  expect(screen.queryByRole('button', { name: /焦糖燕麦/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /青梅冷泡/ }));
  fireEvent.click(screen.getByLabelText('常温'));
  fireEvent.click(screen.getByLabelText(/茉莉冻/));
  expect(within(screen.getByRole('region', { name: '这一杯' })).getByText('¥15.00')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '收藏这份配方' }));
  fireEvent.click(screen.getByRole('button', { name: '保存菜单与配方' }));
  await screen.findByText('菜单与配方已保存');
  const committed = await api.getOfficialAppState('owner', 'demo', app.id);
  expect(JSON.stringify(committed.data)).not.toMatch(/unrelated host data|internalStock/);
  view.unmount();
  render(<App />);
  const restored = await screen.findByRole('region', { name: '收藏配方' });
  const favorite = within(restored).getByRole('listitem');
  expect(favorite).toHaveTextContent('青梅冷泡');
  expect(favorite).toHaveTextContent('无糖 · 常温 · 茉莉冻');
});
