import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-diagram';
const app: ApiApp = {
  id: appId,
  name: '架构流程图生成器',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'collaboration',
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

function diagramServer() {
  const records = new Map<string, ApiOfficialAppUserState>();
  let offline = false;
  const requests = vi.fn(async (url: string, options: RequestInit) => {
    const request = new Request(new URL(url, 'https://os.example.test'), options);
    const { pathname } = new URL(request.url);
    if (pathname !== `/v1/orgs/studio/apps/${appId}/user-state`) {
      return Response.json({}, { status: 404 });
    }
    const token = request.headers.get('Authorization') ?? '';
    const stored = records.get(token) ?? { revision: 0, data: {} };
    if (request.method === 'GET') return Response.json(stored);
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
    disconnect: () => (offline = true),
    reconnect: () => (offline = false),
  };
}

function enter(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function optionValue(selectLabel: string, text: string) {
  const select = screen.getByLabelText(selectLabel) as HTMLSelectElement;
  const option = Array.from(select.options).find((entry) => entry.text === text);
  if (!option) throw new Error(`缺少选项：${text}`);
  return option.value;
}

async function fileText(file: Blob) {
  return new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(file);
  });
}

beforeEach(() => signIn('writer'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('架构流程图生成器', () => {
  it('parses a described flow, moves a node by keyboard, and exports an escaped SVG', async () => {
    diagramServer();
    render(<App />);
    await screen.findByLabelText('流程描述');

    enter(
      '流程描述',
      ['访客 -> 登录页 -> 工作台', '登录页 -> <script>alert(1)</script> & "回跳"'].join('\n'),
    );
    fireEvent.click(screen.getByRole('button', { name: '生成流程图' }));

    expect(screen.getByText('已生成 4 个节点、3 条连线。')).toBeInTheDocument();
    const visitor = screen.getByRole('button', { name: /^节点 访客/ });
    expect(visitor.getAttribute('aria-label')).toContain('位置 48, 48');
    fireEvent.keyDown(visitor, { key: 'ArrowRight' });
    expect(screen.getByRole('button', { name: /^节点 访客/ }).getAttribute('aria-label')).toContain(
      '位置 64, 48',
    );

    fireEvent.click(screen.getByRole('button', { name: '导出 SVG' }));
    const [file, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(file.type).toBe('image/svg+xml;charset=utf-8');
    expect(name).toBe('架构图-未命名架构图.svg');

    const source = await fileText(file);
    expect(source).toContain('<svg');
    expect(source).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(source).toContain('&lt;script&gt;');
    expect(source).not.toContain('<script>');
    const parsed = new DOMParser().parseFromString(source, 'image/svg+xml');
    expect(parsed.querySelector('parsererror')).toBeNull();
    expect(parsed.querySelector('script')).toBeNull();
    expect(Array.from(parsed.querySelectorAll('text')).map((node) => node.textContent)).toContain(
      '<script>alert(1)</script> & "回跳"',
    );
  });

  it('reports malformed descriptions and invalid links without discarding the user source', async () => {
    diagramServer();
    render(<App />);
    await screen.findByLabelText('流程描述');

    enter('流程描述', '访客 ->\n服务 -> 服务');
    fireEvent.click(screen.getByRole('button', { name: '生成流程图' }));
    expect(screen.getByRole('alert')).toHaveTextContent('第 1 行：连线两端都需要节点名称。');
    expect(screen.getByRole('alert')).toHaveTextContent('第 2 行：连线不能指向同一个节点。');
    expect(screen.getByLabelText('流程描述')).toHaveValue('访客 ->\n服务 -> 服务');
    expect(screen.queryByRole('button', { name: /^节点 访客/ })).toBeNull();

    enter('新节点名称', '服务 A');
    fireEvent.click(screen.getByRole('button', { name: '添加节点' }));
    enter('新节点名称', '服务 B');
    fireEvent.click(screen.getByRole('button', { name: '添加节点' }));

    fireEvent.change(screen.getByLabelText('连线起点'), {
      target: { value: optionValue('连线起点', '服务 A') },
    });
    fireEvent.change(screen.getByLabelText('连线终点'), {
      target: { value: optionValue('连线终点', '服务 A') },
    });
    fireEvent.click(screen.getByRole('button', { name: '添加连线' }));
    expect(screen.getByText('连线不能从同一个节点出发和到达。')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('连线终点'), {
      target: { value: optionValue('连线终点', '服务 B') },
    });
    fireEvent.click(screen.getByRole('button', { name: '添加连线' }));
    expect(screen.getByText('服务 A → 服务 B')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('连线起点'), {
      target: { value: optionValue('连线起点', '服务 A') },
    });
    fireEvent.change(screen.getByLabelText('连线终点'), {
      target: { value: optionValue('连线终点', '服务 B') },
    });
    fireEvent.click(screen.getByRole('button', { name: '添加连线' }));
    expect(screen.getByText('这两个节点之间已有同方向的连线。')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '删除节点 服务 A' }));
    expect(screen.queryByText('服务 A → 服务 B')).toBeNull();
  });

  it('keeps edits after a save failure, retries, and reopens the saved layout for the same account', async () => {
    const backend = diagramServer();
    const first = render(<App />);
    await screen.findByLabelText('流程描述');
    enter('流程描述', '访客 -> 登录页\n登录页 -> 工作台');
    fireEvent.click(screen.getByRole('button', { name: '生成流程图' }));
    fireEvent.keyDown(screen.getByRole('button', { name: /^节点 访客/ }), {
      key: 'ArrowRight',
    });

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存架构图' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败');
    expect(screen.getByLabelText('流程描述')).toHaveValue('访客 -> 登录页\n登录页 -> 工作台');
    expect(screen.getByRole('button', { name: /^节点 访客/ }).getAttribute('aria-label')).toContain(
      '位置 64, 48',
    );

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存架构图' }));
    expect(await screen.findByText('架构图已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: {
        version: 1,
        title: '未命名架构图',
        source: '访客 -> 登录页\n登录页 -> 工作台',
        nodes: [
          { label: '访客', x: 64, y: 48 },
          { label: '登录页', x: 48, y: 152 },
          { label: '工作台', x: 48, y: 256 },
        ],
        links: [
          { from: expect.any(String), to: expect.any(String) },
          { from: expect.any(String), to: expect.any(String) },
        ],
      },
    });

    first.unmount();
    render(<App />);
    expect(
      (await screen.findByRole('button', { name: /^节点 访客/ })).getAttribute('aria-label'),
    ).toContain('位置 64, 48');
    expect(screen.getByLabelText('流程描述')).toHaveValue('访客 -> 登录页\n登录页 -> 工作台');

    act(() => signIn('colleague'));
    await waitFor(() => expect(screen.getByLabelText('流程描述')).toHaveValue(''));
  });

  it('reveals the existing generator and node forms from the empty canvas', async () => {
    diagramServer();
    render(<App />);
    await screen.findByLabelText('流程描述');
    expect(screen.getByText('画布还是空的')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '从描述生成' }));
    expect(screen.getByLabelText('流程描述')).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: '添加第一个节点' }));
    expect(screen.getByLabelText('新节点名称')).toHaveFocus();
  });
});
