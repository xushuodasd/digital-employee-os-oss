import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp, ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-gesture-tree';
const app: ApiApp = {
  id: appId,
  name: '手势交互圣诞树',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'casual',
  permissions: ['camera'],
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

function treeServer() {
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
    const revision = records.get(token)?.revision ?? 0;
    if (input.revision !== revision) {
      return Response.json({ code: 'APP_STATE_CONFLICT', message: 'stale' }, { status: 409 });
    }
    const accepted = { revision: revision + 1, data: input.data };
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

function installCamera(
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>,
) {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
}

function stage() {
  return screen.getByRole('application', { name: '圣诞树画布' });
}

async function openTree() {
  await screen.findByLabelText('布局名称');
  expect(screen.getByText(/还没有挂饰/)).toBeInTheDocument();
}

beforeEach(() => signIn('writer'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('手势交互圣诞树', () => {
  it('places an accessory with the keyboard, saves the exact layout, exports SVG, and restores it per account', async () => {
    const backend = treeServer();
    const first = render(<App />);
    await openTree();

    fireEvent.change(screen.getByLabelText('布局名称'), { target: { value: '冬夜测试树' } });
    fireEvent.click(screen.getByRole('button', { name: '铃铛' }));
    stage().focus();
    expect(stage()).toHaveFocus();
    fireEvent.keyDown(stage(), { key: 'ArrowRight' });
    fireEvent.keyDown(stage(), { key: 'Enter' });

    expect(screen.getByText('已放置铃铛。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '移除铃铛' })).toBeInTheDocument();
    expect(screen.getByText('1/36 件挂饰')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '保存布局' }));
    expect(await screen.findByText('布局已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: {
        version: 1,
        name: '冬夜测试树',
        items: [{ kind: 'bell' }],
      },
    });
    const saved = backend.records.get('Bearer token-writer');
    expect(saved?.data.items).toHaveLength(1);
    expect(Number.isSafeInteger((saved?.data.items as { x: number }[])[0]?.x)).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '导出 SVG' }));
    const [file, fileName] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(file.type).toBe('image/svg+xml;charset=utf-8');
    expect(fileName).toBe('圣诞树-冬夜测试树.svg');
    const source = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(file);
    });
    expect(source).toContain('<title id="tree-title">冬夜测试树</title>');
    expect(source).toContain('data-kind="bell"');

    first.unmount();
    render(<App />);
    expect(await screen.findByDisplayValue('冬夜测试树')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '移除铃铛' })).toBeInTheDocument();

    act(() => signIn('colleague'));
    expect(await screen.findByDisplayValue('我的圣诞树')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '移除铃铛' })).toBeNull();
  });

  it('retains edits through validation and save failure, retries, and falls back to keyboard when camera permission is denied', async () => {
    const backend = treeServer();
    installCamera(
      vi.fn(async () => {
        throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
      }),
    );
    render(<App />);
    await openTree();

    fireEvent.click(screen.getByRole('button', { name: '星星' }));
    fireEvent.keyDown(stage(), { key: 'Enter' });
    expect(screen.getByRole('button', { name: '移除星星' })).toBeInTheDocument();

    const name = screen.getByLabelText('布局名称');
    fireEvent.change(name, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: '保存布局' }));
    expect(screen.getByText('请输入布局名称。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '导出 SVG' }));
    expect(saveBlobDownload).not.toHaveBeenCalled();
    expect(backend.requests).toHaveBeenCalledTimes(1);

    fireEvent.change(name, { target: { value: '失败恢复树' } });
    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存布局' }));
    expect(await screen.findByText('保存失败，请重试。')).toBeInTheDocument();
    expect(name).toHaveValue('失败恢复树');
    expect(screen.getByRole('button', { name: '移除星星' })).toBeInTheDocument();

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存布局' }));
    expect(await screen.findByText('布局已保存')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '开启相机手势' }));
    expect(await screen.findByText('相机权限被拒绝。可继续用键盘和鼠标装饰。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '开启相机手势' })).toBeInTheDocument();

    fireEvent.keyDown(stage(), { key: 'Home' });
    fireEvent.keyDown(stage(), { key: 'Enter' });
    expect(screen.getAllByRole('button', { name: '移除星星' })).toHaveLength(2);
  });

  it('requests the camera only after a user action and releases its tracks when stopped', async () => {
    const stop = vi.fn();
    const track = { stop, addEventListener: vi.fn() } as unknown as MediaStreamTrack;
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    const getUserMedia = vi.fn(async (_constraints: MediaStreamConstraints) => stream);
    installCamera(getUserMedia);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null);
    treeServer();
    const view = render(<App />);
    await openTree();

    expect(getUserMedia).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '开启相机手势' }));
    expect(await screen.findByRole('button', { name: '停止相机' })).toBeInTheDocument();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getUserMedia.mock.calls[0]?.[0]).toMatchObject({ audio: false });
    expect(stop).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '停止相机' }));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '开启相机手势' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '开启相机手势' }));
    expect(await screen.findByRole('button', { name: '停止相机' })).toBeInTheDocument();
    view.unmount();
    expect(stop).toHaveBeenCalledTimes(2);
  });
});
