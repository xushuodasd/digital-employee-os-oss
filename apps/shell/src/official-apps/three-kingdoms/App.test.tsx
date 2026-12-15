import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import App from './App';
import {
  canChoose,
  decodeGameState,
  findEvent,
  startCampaign,
  type GameState,
} from './three-kingdoms';

const app: ApiApp = {
  id: 'official-three-kingdoms',
  name: '重生之我在三国当皇帝',
  entry: 'apps/official-three-kingdoms',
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

function signIn(id: string) {
  useSessionStore.setState({
    status: 'signedIn',
    token: `token-${id}`,
    user: { id, orgId: 'studio', email: `${id}@example.test`, displayName: id, roles: ['member'] },
    apps: [app],
  });
}

function gameServer(initialData: Record<string, unknown> = {}) {
  const store = {
    record: {
      revision: Object.keys(initialData).length ? 1 : 0,
      data: initialData,
    } as ApiOfficialAppUserState,
    offline: false,
  };
  const get = vi
    .spyOn(api, 'getOfficialAppState')
    .mockImplementation(async () => structuredClone(store.record));
  const save = vi
    .spyOn(api, 'saveOfficialAppState')
    .mockImplementation(async (_token, _org, _app, input) => {
      if (store.offline) throw new Error('network offline');
      store.record = { revision: input.revision + 1, data: structuredClone(input.data) };
      return structuredClone(store.record);
    });
  return { store, get, save };
}

function savedGame(server: ReturnType<typeof gameServer>) {
  return decodeGameState(server.store.record.data);
}

function requireEvent(id: string) {
  const event = findEvent(id);
  if (!event) throw new Error(`missing event ${id}`);
  return event;
}

function raw(state: GameState) {
  return state as unknown as Record<string, unknown>;
}

beforeEach(() => signIn('writer'));

afterEach(() => {
  vi.restoreAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('重生之我在三国当皇帝', () => {
  it('starts a role, resolves a timed event, and reopens the same seeded story', async () => {
    const server = gameServer();
    const view = render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '以宗室藩王开局' }));
    await screen.findByText('进度已保存');

    const started = savedGame(server);
    expect(started.roleId).toBe('vassal');
    expect(started.pending).not.toBeNull();
    const event = requireEvent(started.pending!.eventId);
    expect(screen.getByRole('heading', { name: event.title })).toBeVisible();
    expect(screen.getByText(new RegExp(`第 ${started.turn} 季 · ${event.category}`))).toBeVisible();
    expect(screen.getByText(`限第 ${started.pending!.dueTurn} 季前决断`)).toBeVisible();

    const choice = event.choices.find((item) => canChoose(started, item));
    expect(choice).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(choice!.label) }));
    await waitFor(() => expect(savedGame(server).turn).toBe(2));
    await screen.findByText('进度已保存');

    const advanced = savedGame(server);
    expect(advanced.turn).toBe(2);
    expect(advanced.seed).toBe(started.seed);
    expect(advanced.history.some((entry) => entry.text.includes(`「${choice!.label}」`))).toBe(
      true,
    );
    const nextEvent = requireEvent(advanced.pending!.eventId);
    expect(screen.getByRole('heading', { name: nextEvent.title })).toBeVisible();

    view.unmount();
    render(<App />);
    expect(await screen.findByRole('heading', { name: nextEvent.title })).toBeVisible();
    expect(screen.getByText('第 2 / 10 季')).toBeVisible();
  });

  it('keeps the played turn after a save failure and retries the same payload', async () => {
    const server = gameServer();
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '以幼主临朝开局' }));
    await screen.findByText('进度已保存');
    const before = savedGame(server);
    const revisionBefore = server.store.record.revision;

    server.store.offline = true;
    fireEvent.click(screen.getByRole('button', { name: '兴修屯田制' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败，请重试。');

    const farmItem = screen.getByRole('button', { name: '兴修屯田制' }).closest('li');
    if (!farmItem) throw new Error('missing upgrade item');
    expect(within(farmItem).getByText('1 / 3 级')).toBeVisible();
    expect(savedGame(server).upgrades.farm).toBe(0);
    expect(server.store.record.revision).toBe(revisionBefore);

    server.store.offline = false;
    fireEvent.click(screen.getByRole('button', { name: '重试保存' }));
    await waitFor(() => expect(savedGame(server).upgrades.farm).toBe(1));
    await screen.findByText('进度已保存');

    const after = savedGame(server);
    expect(after.upgrades.farm).toBe(1);
    expect(after.resources.coffers).toBe(before.resources.coffers - 12);
    expect(after.turn).toBe(before.turn);
    expect(after.history.some((entry) => entry.text.includes('屯田制'))).toBe(true);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('reaches the victory ending when the final season keeps authority and support above the floor', async () => {
    const base = startCampaign('emperor', 4321);
    const winning = decodeGameState(
      raw({
        ...base,
        turn: 10,
        resources: { authority: 60, support: 60, army: 50, coffers: 50 },
        pending: { eventId: 'court', dueTurn: 10 },
      }),
    );
    const server = gameServer(raw(winning));
    render(<App />);

    expect(await screen.findByRole('heading', { name: '朝会无决' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /整饬吏治/ }));
    expect(await screen.findByRole('heading', { name: '汉祚中兴' })).toBeVisible();
    const ending = screen.getByRole('region', { name: '汉祚中兴' });
    expect(within(ending).getByText(/州郡归心/, { selector: '.tk-ending-reason' })).toBeVisible();
    const ledger = within(ending).getByRole('region', { name: '本纪' });
    expect(within(ledger).getByText(/州郡归心/)).toBeVisible();
    await waitFor(() => expect(savedGame(server).status).toBe('victory'));
    await screen.findByText('进度已保存');
    expect(savedGame(server).ending?.title).toBe('汉祚中兴');
  });

  it('shows a meaningful defeat and allows a clean restart into a new campaign', async () => {
    const base = startCampaign('commoner', 1234);
    const seeded = decodeGameState(
      raw({
        ...base,
        turn: 3,
        resources: { authority: 50, support: 4, army: 40, coffers: 40 },
        pending: { eventId: 'famine', dueTurn: 3 },
      }),
    );
    const server = gameServer(raw(seeded));
    render(<App />);

    expect(await screen.findByRole('heading', { name: '流民载道' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /遣返原籍/ }));
    expect(await screen.findByRole('heading', { name: '国祚断绝' })).toBeVisible();
    const ending = screen.getByRole('region', { name: '国祚断绝' });
    expect(within(ending).getByText(/民心归零/, { selector: '.tk-ending-reason' })).toBeVisible();
    const ledger = within(ending).getByRole('region', { name: '本纪' });
    expect(within(ledger).getByText(/民心归零/)).toBeVisible();
    await waitFor(() => expect(savedGame(server).status).toBe('defeat'));
    await screen.findByText('进度已保存');

    fireEvent.click(screen.getByRole('button', { name: /重开新朝/ }));
    await screen.findByRole('heading', { name: '择一身份，重写汉末' });
    await waitFor(() => expect(savedGame(server).roleId).toBeNull());
    await screen.findByText('进度已保存');
    expect(savedGame(server).roleId).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '以寒门宗亲开局' }));
    await waitFor(() => expect(savedGame(server).roleId).toBe('commoner'));
    expect(savedGame(server).status).toBe('campaign');
    expect(savedGame(server).resources.support).toBeGreaterThan(0);
  });
});
