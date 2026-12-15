import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiWorkspace, ApiWorkspaceAIKey } from '../api/client';
import { ConsoleApiKeys } from './ConsoleApiKeys';

const token = 'test-token';
const orgId = 'org-1';
const aiKeysPath = `/v1/orgs/${orgId}/workspaces/ws-personal/ai-keys`;

const teamWorkspace: ApiWorkspace = {
  id: 'ws-team',
  orgId,
  kind: 'team',
  desiredState: 'running',
  observedState: 'ready',
  generation: 1,
};

const personalWorkspace: ApiWorkspace = {
  id: 'ws-personal',
  orgId,
  kind: 'personal',
  desiredState: 'running',
  observedState: 'ready',
  generation: 2,
};

const catalog = {
  models: [
    { id: 'deos-chat', displayName: '七曜对话', enabled: true, capabilities: [], prices: [] },
    { id: 'deos-fast', displayName: '七曜极速', enabled: true, capabilities: [], prices: [] },
    { id: 'deos-retired', displayName: '已下线模型', enabled: false, capabilities: [], prices: [] },
  ],
};

const activeKey: ApiWorkspaceAIKey = {
  id: 'key-1',
  workspaceId: 'ws-personal',
  name: 'builder',
  prefix: 'dwk_ab12cd34',
  allowedModels: ['deos-chat'],
  monthlyTokenLimit: 1_000_000,
  tokensUsed: 1234,
  expiresAt: '2027-01-01T12:00:00.000Z',
  status: 'active',
  createdAt: '2026-12-01T08:00:00.000Z',
};

type MockOptions = {
  workspaces?: ApiWorkspace[];
  keys?: ApiWorkspaceAIKey[];
  keysStatus?: number;
  keysErrorCode?: string;
  createSecret?: { key: ApiWorkspaceAIKey; secret: string };
  rotateSecret?: { key: ApiWorkspaceAIKey; secret: string };
};

type RecordedCall = { url: string; method: string; body?: string };

function mockApi(options: MockOptions = {}) {
  const calls: RecordedCall[] = [];
  let keys = options.keys ?? [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined });

    if (method === 'GET' && url === `/v1/orgs/${orgId}/workspaces`) {
      return Response.json({ items: options.workspaces ?? [teamWorkspace, personalWorkspace] });
    }
    if (method === 'GET' && url === `/v1/orgs/${orgId}/qiyao/models`) {
      return Response.json(catalog);
    }
    if (method === 'GET' && url === aiKeysPath) {
      if (options.keysStatus && options.keysStatus >= 400) {
        return Response.json(
          { code: options.keysErrorCode ?? 'ERROR', message: 'failed' },
          { status: options.keysStatus },
        );
      }
      return Response.json({ items: keys });
    }
    if (method === 'POST' && url === aiKeysPath) {
      const created = options.createSecret ?? {
        key: { ...activeKey, id: 'key-new', name: 'builder', prefix: 'dwk_new' },
        secret: 'dwk_live_secret_once',
      };
      keys = [created.key, ...keys];
      return Response.json(created, { status: 201 });
    }
    if (method === 'POST' && url.includes('/ai-keys/') && url.endsWith('/rotate')) {
      const rotated = options.rotateSecret ?? {
        key: { ...activeKey, prefix: 'dwk_rotated' },
        secret: 'dwk_rotated_secret_once',
      };
      keys = keys.map((key) => (key.id === rotated.key.id ? rotated.key : key));
      return Response.json(rotated);
    }
    if (method === 'DELETE' && url.includes('/ai-keys/')) {
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected request ${method} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, calls };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ConsoleApiKeys', () => {
  it('lists the personal workspace keys with usage, limit, status and expiry', async () => {
    const { calls } = mockApi({ keys: [activeKey] });

    render(<ConsoleApiKeys token={token} orgId={orgId} />);

    expect(await screen.findByText('builder')).toBeInTheDocument();
    expect(screen.getByText('dwk_ab12cd34')).toBeInTheDocument();
    expect(screen.getByText('1,234')).toBeInTheDocument();
    expect(screen.getByText('1,000,000')).toBeInTheDocument();
    expect(screen.getByText('启用')).toBeInTheDocument();
    expect(screen.getByText(/2027/)).toBeInTheDocument();

    // The page only ever asks for the personal workspace, never the team one.
    expect(calls.some((call) => call.url.includes('ws-team'))).toBe(false);
    expect(calls.filter((call) => call.method === 'GET' && call.url === aiKeysPath)).toHaveLength(
      1,
    );
  });

  it('shows an empty state when the personal workspace has no keys', async () => {
    mockApi({ keys: [] });

    render(<ConsoleApiKeys token={token} orgId={orgId} />);

    expect(await screen.findByText('还没有创建 API 密钥。')).toBeInTheDocument();
  });

  it('creates a key with the selected model scope and shows the secret once', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const { calls } = mockApi({ keys: [] });

    render(<ConsoleApiKeys token={token} orgId={orgId} />);
    await screen.findByText('还没有创建 API 密钥。');
    expect(screen.queryByLabelText('已下线模型')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('密钥名称'), { target: { value: 'builder' } });
    fireEvent.change(screen.getByLabelText('每月 Token 限额'), { target: { value: '500000' } });
    fireEvent.click(screen.getByLabelText('七曜对话'));
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));

    const secret = await screen.findByLabelText('完整密钥');
    expect(secret).toHaveValue('dwk_live_secret_once');
    expect(secret).toHaveAttribute('readonly');
    expect(screen.getByText(/只显示一次/)).toBeInTheDocument();

    const createCall = calls.find((call) => call.method === 'POST' && call.url === aiKeysPath);
    expect(JSON.parse(createCall?.body ?? '{}')).toEqual({
      name: 'builder',
      monthlyTokenLimit: 500000,
      allowedModels: ['deos-chat'],
    });
    // The list refreshes after creation and never renders the one-time secret.
    expect(await screen.findByText('dwk_new')).toBeInTheDocument();
    const table = screen.getByRole('table');
    expect(table.textContent).not.toContain('dwk_live_secret_once');
    expect(within(table).queryByDisplayValue('dwk_live_secret_once')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '复制' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('dwk_live_secret_once'));
    expect(screen.getByText('已复制到剪贴板。')).toBeInTheDocument();
  });

  it('omits the model scope from the request when no models are selected', async () => {
    const { calls } = mockApi({ keys: [] });

    render(<ConsoleApiKeys token={token} orgId={orgId} />);
    await screen.findByText('还没有创建 API 密钥。');

    fireEvent.change(screen.getByLabelText('密钥名称'), { target: { value: 'all-models' } });
    fireEvent.click(screen.getByRole('button', { name: '创建密钥' }));
    await screen.findByLabelText('完整密钥');

    const createCall = calls.find((call) => call.method === 'POST' && call.url === aiKeysPath);
    expect(JSON.parse(createCall?.body ?? '{}')).toEqual({
      name: 'all-models',
      monthlyTokenLimit: 0,
    });
  });

  it('rotates a key and shows the newly issued secret', async () => {
    const { calls } = mockApi({ keys: [activeKey] });

    render(<ConsoleApiKeys token={token} orgId={orgId} />);
    await screen.findByText('builder');

    fireEvent.click(screen.getByRole('button', { name: '轮换 builder' }));

    expect(await screen.findByLabelText('完整密钥')).toHaveValue('dwk_rotated_secret_once');
    expect(screen.getByText(/只显示一次/)).toBeInTheDocument();
    expect(screen.getByText(/交互式工作区需重启后生效/)).toBeInTheDocument();
    expect(
      calls.some((call) => call.method === 'POST' && call.url === `${aiKeysPath}/key-1/rotate`),
    ).toBe(true);
  });

  it('keeps the secret and reports a refresh failure without repeating the mutation', async () => {
    const calls: { url: string; method: string }[] = [];
    let keyListCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ url, method });
      if (url === `/v1/orgs/${orgId}/workspaces`) {
        return Response.json({ items: [personalWorkspace] });
      }
      if (url === `/v1/orgs/${orgId}/qiyao/models`) {
        return Response.json(catalog);
      }
      if (url === aiKeysPath && method === 'GET') {
        keyListCalls += 1;
        if (keyListCalls === 1) return Response.json({ items: [activeKey] });
        return Response.json({ code: 'INTERNAL', message: 'boom' }, { status: 500 });
      }
      if (url === `${aiKeysPath}/key-1/rotate` && method === 'POST') {
        return Response.json({
          key: { ...activeKey, prefix: 'dwk_rotated' },
          secret: 'dwk_rotated_secret_once',
        });
      }
      throw new Error(`unexpected request ${method} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<ConsoleApiKeys token={token} orgId={orgId} />);
    await screen.findByText('builder');

    fireEvent.click(screen.getByRole('button', { name: '轮换 builder' }));

    expect(await screen.findByLabelText('完整密钥')).toHaveValue('dwk_rotated_secret_once');
    expect(await screen.findByText('操作已完成，但列表刷新失败，请刷新页面。')).toBeInTheDocument();
    expect(
      calls.filter((call) => call.method === 'POST' && call.url.endsWith('/rotate')),
    ).toHaveLength(1);
  });

  it('requires confirmation before revoking and refreshes the list', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { calls } = mockApi({ keys: [activeKey] });

    render(<ConsoleApiKeys token={token} orgId={orgId} />);
    await screen.findByText('builder');

    fireEvent.click(screen.getByRole('button', { name: '吊销 builder' }));
    expect(confirm).toHaveBeenCalled();
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: '吊销 builder' }));
    await waitFor(() =>
      expect(
        calls.some((call) => call.method === 'DELETE' && call.url === `${aiKeysPath}/key-1`),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(calls.filter((call) => call.method === 'GET' && call.url === aiKeysPath)).toHaveLength(
        2,
      ),
    );
  });

  it('renders the deployment hint without manage actions when AI keys are unavailable', async () => {
    mockApi({ keysStatus: 503, keysErrorCode: 'AI_KEYS_UNAVAILABLE' });

    render(<ConsoleApiKeys token={token} orgId={orgId} />);

    expect(await screen.findByText('部署未开启 AI 接入')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '创建密钥' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^轮换 / })).not.toBeInTheDocument();
  });

  it('asks for a personal workspace instead of guessing one', async () => {
    const { calls } = mockApi({ workspaces: [teamWorkspace] });

    render(<ConsoleApiKeys token={token} orgId={orgId} />);

    expect(await screen.findByText('尚未创建个人工作区')).toBeInTheDocument();
    expect(calls.some((call) => call.url.endsWith('/ai-keys'))).toBe(false);
  });

  it('renders a zero monthly limit as unlimited', async () => {
    mockApi({ keys: [{ ...activeKey, monthlyTokenLimit: 0 }] });

    render(<ConsoleApiKeys token={token} orgId={orgId} />);

    expect(await screen.findByText('不限')).toBeInTheDocument();
  });

  it('offers a retry when the key list fails for another reason', async () => {
    let attempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `/v1/orgs/${orgId}/workspaces`) {
        return Response.json({ items: [personalWorkspace] });
      }
      if (url === `/v1/orgs/${orgId}/qiyao/models`) {
        return Response.json(catalog);
      }
      if (url === aiKeysPath) {
        attempts += 1;
        if (attempts === 1) {
          return Response.json({ code: 'INTERNAL', message: 'boom' }, { status: 500 });
        }
        return Response.json({ items: [activeKey] });
      }
      throw new Error(`unexpected request ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<ConsoleApiKeys token={token} orgId={orgId} />);

    expect(await screen.findByText('API 密钥暂时无法加载。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect(await screen.findByText('builder')).toBeInTheDocument();
  });
});
