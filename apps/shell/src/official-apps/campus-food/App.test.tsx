import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import App from './App';

const menu = [
  '番茄鸡蛋面|良乡校区|午餐|13.50|清淡',
  '酸汤饺子|良乡校区|午餐|12|微辣',
  '红豆粥|良乡校区|早餐|4|清淡',
  '牛肉盖饭|中关村校区|午餐|16|清淡',
].join('\n');
const catalog: ApiApp = {
  id: 'official-campus-food',
  name: '北理工园区吃什么',
  entry: 'apps/official-campus-food',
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

function account(id: string) {
  useSessionStore.setState({
    status: 'signedIn',
    token: id,
    user: { id, orgId: 'demo', email: `${id}@example.test`, displayName: id, roles: ['member'] },
    apps: [catalog],
  });
}

function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function importMenu(value: string) {
  change('粘贴菜单', value);
  fireEvent.click(screen.getByRole('button', { name: '使用这份菜单' }));
}

beforeEach(() => {
  const records = new Map<string, ApiOfficialAppUserState>();
  vi.spyOn(api, 'getOfficialAppState').mockImplementation(async (token) => {
    return records.get(token) ?? { revision: 0, data: {} };
  });
  vi.spyOn(api, 'saveOfficialAppState').mockImplementation(async (token, _org, _app, input) => {
    const recorded = { revision: input.revision + 1, data: structuredClone(input.data) };
    records.set(token, recorded);
    return recorded;
  });
  account('first');
});

afterEach(() => {
  vi.restoreAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

it('draws only from the filtered import and restores saved preferences, favorites and history', async () => {
  const view = render(<App />);
  await screen.findByText('本地示例菜单');
  importMenu(menu);
  change('园区', '良乡校区');
  change('餐别', '午餐');
  change('口味', '清淡');
  change('预算上限（元）', '14');
  fireEvent.click(screen.getByRole('button', { name: '帮我选' }));
  const suggestion = screen.getByRole('region', { name: '本次推荐' });
  expect(within(suggestion).getByText('番茄鸡蛋面')).toBeInTheDocument();
  expect(screen.getByRole('list', { name: '符合条件的餐点' }).children).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: '收藏 番茄鸡蛋面' }));
  fireEvent.click(screen.getByRole('button', { name: '保存用餐记录' }));
  await screen.findByText('用餐记录已保存');
  view.unmount();
  render(<App />);
  await screen.findByText('自带菜单');
  expect(screen.getByLabelText('预算上限（元）')).toHaveValue('14');
  expect(screen.getByLabelText('口味')).toHaveValue('清淡');
  expect(
    within(screen.getByRole('region', { name: '我的收藏' })).getByText('番茄鸡蛋面'),
  ).toBeVisible();
  expect(
    within(screen.getByRole('region', { name: '选择记录' })).getByText('番茄鸡蛋面'),
  ).toBeVisible();
  act(() => account('second'));
  await screen.findByText('本地示例菜单');
  expect(screen.queryByText('番茄鸡蛋面')).toBeNull();
});

it('retains the existing menu on malformed import and explains a draw with no matches', async () => {
  render(<App />);
  await screen.findByText('本地示例菜单');
  importMenu(menu);
  importMenu('坏数据|良乡校区|午餐|五块|辣');
  expect(screen.getByRole('alert')).toHaveTextContent('第 1 行');
  expect(screen.getByText('酸汤饺子')).toBeVisible();
  change('预算上限（元）', '1');
  expect(screen.getByRole('button', { name: '帮我选' })).toBeDisabled();
  expect(screen.getByText('没有符合条件的餐点。试试提高预算或放宽筛选。')).toBeVisible();
});
