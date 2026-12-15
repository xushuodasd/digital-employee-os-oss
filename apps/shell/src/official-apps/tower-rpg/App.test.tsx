import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import App from './App';
import { startRun, type GameSave } from './tower';

const app: ApiApp = {
  id: 'official-tower-rpg',
  name: '魔塔题材游戏',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: '游戏',
  permissions: [],
  distribution: 'builtin',
  installed: true,
  plan: 'free',
  priceCents: 0,
  trialDays: 0,
  ratingAvg: 0,
  ratingCount: 0,
  updateAvailable: false,
};

function signIn(id: string) {
  useSessionStore.setState({
    status: 'signedIn',
    token: `token-${id}`,
    user: { id, orgId: 'studio', email: `${id}@example.test`, displayName: id, roles: ['member'] },
    apps: [app],
  });
}

function towerServer(seed?: GameSave) {
  const records = new Map<string, ApiOfficialAppUserState>();
  if (seed) {
    records.set('token-writer', {
      revision: 1,
      data: seed as unknown as Record<string, unknown>,
    });
  }
  let failures = 0;
  vi.spyOn(api, 'getOfficialAppState').mockImplementation(async (token) => {
    const record = records.get(token);
    return record ? structuredClone(record) : { revision: 0, data: {} };
  });
  vi.spyOn(api, 'saveOfficialAppState').mockImplementation(async (token, _org, _app, input) => {
    if (failures > 0) {
      failures -= 1;
      throw new ApiError(503, 'UNAVAILABLE', 'offline');
    }
    const accepted = { revision: input.revision + 1, data: structuredClone(input.data) };
    records.set(token, accepted);
    return structuredClone(accepted);
  });
  return {
    records,
    failNextSave: () => {
      failures = 1;
    },
  };
}

const boardName = (floor: number) => `第 ${floor} 层棋盘。使用方向键或方向按钮移动。`;

beforeEach(() => signIn('writer'));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('魔塔题材游戏', () => {
  it('starts from a real empty state, saves the run, and restores it after reopening', async () => {
    const server = towerServer();
    const view = render(<App />);

    expect(await screen.findByRole('button', { name: /开始爬塔/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '魔塔题材游戏' })).toBeInTheDocument();
    expect(screen.getByText('尚无存档。开始后会自动保存到当前账号。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /开始爬塔/ }));

    expect(await screen.findByRole('group', { name: boardName(1) })).toBeInTheDocument();
    expect(await screen.findByText('进度已保存')).toBeInTheDocument();
    expect(server.records.get('token-writer')).toMatchObject({
      revision: 1,
      data: { version: 1, status: 'playing', floor: 0, runs: 1 },
    });

    view.unmount();
    render(<App />);
    expect(await screen.findByRole('group', { name: boardName(1) })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '生命 100 / 100' })).toBeInTheDocument();
  });

  it('keeps the moved run in place when saving fails, then saves it on retry', async () => {
    const server = towerServer();
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /开始爬塔/ }));
    await screen.findByText('进度已保存');

    server.failNextSave();
    fireEvent.click(screen.getByRole('button', { name: '向右移动' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败');
    expect(screen.getByRole('group', { name: '攻击 11' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '生命 100 / 100' })).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: '苔痕回廊' })).getByText(
        '攻击宝石发出微光，攻击 +3。',
      ),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /重试保存/ }));
    expect(await screen.findByText('进度已保存')).toBeInTheDocument();
    expect(server.records.get('token-writer')).toMatchObject({ data: { atk: 11 } });
  });

  it('makes a fatal fight avoidable, shows defeat, and recovers with a fresh run', async () => {
    const weakened: GameSave = { ...startRun(), hp: 5, x: 2, y: 5 };
    const server = towerServer(weakened);
    render(<App />);
    expect(await screen.findByRole('group', { name: boardName(1) })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '向右移动' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('预计损失 10 点生命');
    expect(dialog).toHaveTextContent('仍要开战');

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(await screen.findByText('已取消这场战斗。')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '生命 5 / 100' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '向右移动' }));
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: '仍要开战' }));
    expect(await screen.findByRole('heading', { name: '生命耗尽，爬塔结束' })).toBeInTheDocument();
    expect(await screen.findByText('本次结果已保存')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重新挑战' }));
    expect(await screen.findByRole('group', { name: boardName(1) })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '生命 100 / 100' })).toBeInTheDocument();
    expect(await screen.findByText('进度已保存')).toBeInTheDocument();
    expect(server.records.get('token-writer')).toMatchObject({
      data: { status: 'playing', runs: 2, floor: 0 },
    });
  });

  it('wins on the starlight altar after the guardian falls and saves the result', async () => {
    const summit: GameSave = {
      ...startRun(),
      floor: 5,
      x: 5,
      y: 5,
      hp: 80,
      atk: 20,
      def: 15,
      removed: ['5:4,5'],
      bestFloor: 6,
    };
    const server = towerServer(summit);
    render(<App />);
    expect(await screen.findByRole('group', { name: boardName(6) })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '向右移动' }));
    expect(await screen.findByRole('heading', { name: '登顶成功' })).toBeInTheDocument();
    expect(await screen.findByText('通关结果已保存')).toBeInTheDocument();
    expect(server.records.get('token-writer')).toMatchObject({
      data: { status: 'won', floor: 5, bestFloor: 6 },
    });
  });
});
