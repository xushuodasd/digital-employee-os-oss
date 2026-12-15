import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import App from './App';

const appId = 'official-match-three';
const app: ApiApp = {
  id: appId,
  name: '豌豆消消乐',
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

const CRAFTED_BOARD = [
  2, 1, 3, 4, 0, 2, 1, 3, 1, 0, 4, 3, 2, 1, 0, 4, 1, 3, 0, 2, 4, 0, 3, 2, 0, 2, 1, 0, 3, 4, 2, 1, 4,
  0, 2, 3, 1, 2, 0, 3, 2, 3, 4, 1, 0, 3, 1, 4, 3, 1, 0, 2, 4, 1, 2, 0, 0, 4, 3, 0, 2, 0, 4, 1,
];

function savedGame(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    board: [...CRAFTED_BOARD],
    score: 100,
    movesUsed: 5,
    goal: 1200,
    moveLimit: 24,
    seed: 12_345,
    status: 'playing',
    runId: 'run-test',
    sound: false,
    bestScores: [],
    ...overrides,
  };
}

function signIn(id: string) {
  useSessionStore.setState({
    status: 'signedIn',
    token: `token-${id}`,
    user: { id, orgId: 'studio', email: `${id}@example.test`, displayName: id, roles: ['member'] },
    apps: [app],
  });
}

function matchThreeServer(initial: Record<string, unknown> = savedGame()) {
  const records = new Map<string, ApiOfficialAppUserState>();
  let offline = false;
  const requests = vi.fn(async (url: string, options: RequestInit) => {
    const request = new Request(new URL(url, 'https://os.example.test'), options);
    const { pathname } = new URL(request.url);
    if (pathname !== `/v1/orgs/studio/apps/${appId}/user-state`) {
      return Response.json({}, { status: 404 });
    }
    const token = request.headers.get('Authorization') ?? '';
    const stored = records.get(token) ?? { revision: 0, data: initial };
    if (request.method === 'GET') {
      records.set(token, stored);
      return Response.json(stored);
    }
    const input: ApiOfficialAppUserState = await request.json();
    if (offline) return Response.json({}, { status: 503 });
    if (input.revision !== stored.revision) {
      return Response.json({ code: 'APP_STATE_CONFLICT', message: 'stale' }, { status: 409 });
    }
    const accepted = { revision: stored.revision + 1, data: input.data };
    records.set(token, accepted);
    return Response.json(accepted);
  });
  vi.stubGlobal('fetch', requests);
  return {
    requests,
    records,
    disconnect: () => {
      offline = true;
    },
    reconnect: () => {
      offline = false;
    },
  };
}

const firstCell = () => screen.getByRole('button', { name: '第 1 行第 1 列，双生豆' });
const secondCell = () => screen.getByRole('button', { name: '第 1 行第 2 列，翡翠荚' });

function score() {
  return Number(screen.getByTestId('pea-score').textContent);
}

beforeEach(() => signIn('writer'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('豌豆消消乐', () => {
  it('plays a legal swap, rejects a non-adjacent pick and saves the new revision', async () => {
    const backend = matchThreeServer();
    render(<App />);

    await screen.findByRole('button', { name: '第 1 行第 1 列，双生豆' });
    expect(screen.getAllByRole('gridcell')).toHaveLength(64);
    expect(screen.getByTestId('pea-score')).toHaveTextContent('100');
    expect(screen.getByTestId('pea-moves')).toHaveTextContent('19');

    fireEvent.click(firstCell());
    fireEvent.click(screen.getByRole('button', { name: '第 1 行第 3 列，紫花豆' }));
    expect(
      screen.getByText('只能交换上下左右相邻的两颗豌豆，已改选新的豌豆。'),
    ).toBeInTheDocument();
    expect(score()).toBe(100);
    expect(screen.getByTestId('pea-moves')).toHaveTextContent('19');

    fireEvent.click(screen.getByRole('button', { name: '第 1 行第 3 列，紫花豆' }));
    fireEvent.click(firstCell());
    fireEvent.click(secondCell());

    expect(score()).toBeGreaterThan(100);
    expect(screen.getByTestId('pea-moves')).toHaveTextContent('18');
    expect(screen.getByText(/消除 \d+ 颗豌豆，获得 \d+ 分。/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '保存进度' }));
    expect(await screen.findByText('进度已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: { version: 1, movesUsed: 6, score: expect.any(Number) },
    });
  });

  it('supports keyboard selection, focus movement and swapping', async () => {
    matchThreeServer();
    render(<App />);

    const first = await screen.findByRole('button', { name: '第 1 行第 1 列，双生豆' });
    first.focus();
    fireEvent.keyDown(first, { key: 'Enter' });
    fireEvent.keyDown(first, { key: 'ArrowRight' });

    const second = secondCell();
    expect(second).toHaveFocus();
    fireEvent.keyDown(second, { key: 'Enter' });

    expect(score()).toBeGreaterThan(100);
    expect(screen.getByTestId('pea-moves')).toHaveTextContent('18');
  });

  it('keeps the live board after a save error and saves it on retry', async () => {
    const backend = matchThreeServer();
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: '第 1 行第 1 列，双生豆' }));
    fireEvent.click(secondCell());
    const playedScore = score();
    expect(playedScore).toBeGreaterThan(100);

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存进度' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败，请重试。');
    expect(score()).toBe(playedScore);
    expect(screen.getByTestId('pea-moves')).toHaveTextContent('18');

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存进度' }));
    expect(await screen.findByText('进度已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: { movesUsed: 6, score: playedScore },
    });
  });

  it('ends a reached goal, records the score and restarts while keeping the table', async () => {
    matchThreeServer(savedGame({ goal: 120 }));
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: '第 1 行第 1 列，双生豆' }));
    fireEvent.click(secondCell());

    expect(await screen.findByRole('heading', { name: '目标达成' })).toBeInTheDocument();
    const table = screen.getByRole('list', { name: '最高分记录' });
    expect(within(table).getAllByRole('listitem')).toHaveLength(1);
    expect(within(table).getByText(/达成目标 · 6 步/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存成绩' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: '再来一局' }));
    expect(screen.getByTestId('pea-score')).toHaveTextContent('0');
    expect(screen.getByTestId('pea-moves')).toHaveTextContent('24');
    expect(screen.getByTestId('pea-goal')).toHaveTextContent('1200');
    expect(screen.queryByRole('heading', { name: '目标达成' })).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('list', { name: '最高分记录' })).getAllByRole('listitem'),
    ).toHaveLength(1);
  });

  it('offers reload when the stored board cannot be decoded', async () => {
    matchThreeServer({ version: 2, board: [], score: 0 });
    render(<App />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '无法读取此版本的消消乐存档，请重新加载。',
    );
    expect(screen.getByRole('button', { name: '重新加载存档' })).toBeInTheDocument();
  });
});
