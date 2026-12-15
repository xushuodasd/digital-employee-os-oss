import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import type { PetAsset } from './pet';
import { preparePetImage } from './petImage';
import App from './App';

vi.mock('./petImage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./petImage')>();
  return { ...actual, preparePetImage: vi.fn() };
});

const appId = 'official-desktop-pet';
const app: ApiApp = {
  id: appId,
  name: '桌宠模拟器',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'leisure',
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

function webpFixture(extra = 'pet-fixture') {
  return 'RIFF' + '\u0000'.repeat(4) + 'WEBP' + extra;
}

function fixtureAsset(extra = 'pet-fixture'): PetAsset {
  const binary = webpFixture(extra);
  return {
    dataUrl: `data:image/webp;base64,${btoa(binary)}`,
    mime: 'image/webp',
    width: 240,
    height: 320,
    bytes: binary.length,
    source: { name: 'miao.png', type: 'image/png', size: 24_000 },
  };
}

function petServer() {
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
    if (offline) return Response.json({}, { status: 503 });
    const input: ApiOfficialAppUserState = await request.json();
    const revision = stored.revision;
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

async function chooseImage(name = 'miao.png') {
  // The editor is gated on the scope record, so wait for the real upload control
  // (its accessible label stays stable even after an image is imported).
  const input = await screen.findByLabelText('选择宠物图片');
  const file = new File(['user-owned-image'], name, { type: 'image/png' });
  fireEvent.change(input, { target: { files: [file] } });
}

async function importPet() {
  await chooseImage();
  await screen.findByText(/已导入「miao.png」/);
}

function postCount(requests: ReturnType<typeof petServer>['requests']) {
  return requests.mock.calls.filter(([, options]) => options?.method === 'POST').length;
}

beforeEach(() => {
  cleanup();
  document.body.innerHTML = '';
  useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] });
  signIn('writer');
  vi.mocked(preparePetImage).mockReset();
  vi.mocked(preparePetImage).mockResolvedValue(fixtureAsset());
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] });
  document.body.innerHTML = '';
});

describe('桌宠模拟器', () => {
  it('imports a local image, previews 2D and 3D, and saves the floating pet configuration', async () => {
    const backend = petServer();
    const view = render(<App />);

    expect(await screen.findByText('给桌宠一张脸')).toBeInTheDocument();
    expect(screen.getByText('导入形象后即可保存')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /显示悬浮桌宠/ })).toBeDisabled();

    await importPet();
    expect(screen.getByAltText('小七的桌宠形象')).toHaveAttribute('src', fixtureAsset().dataUrl);
    expect(screen.getByText(/240×320 WebP/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '3D 立牌' }));
    expect(document.querySelector('.desktop-pet-stage')).toHaveClass('is-3d');

    fireEvent.change(screen.getByLabelText('宠物名字'), { target: { value: '得福' } });
    fireEvent.change(screen.getByLabelText('想说的话'), { target: { value: '早点休息。' } });
    fireEvent.change(screen.getByLabelText('动作'), { target: { value: 'sway' } });
    fireEvent.change(screen.getByLabelText(/大小/), { target: { value: '115' } });

    const toggle = screen.getByRole('checkbox', { name: /显示悬浮桌宠/ });
    expect(toggle).toBeEnabled();
    fireEvent.click(toggle);

    const floating = await screen.findByRole('region', { name: '桌面悬浮桌宠' });
    expect(floating).toBeInTheDocument();
    expect(document.querySelector('.desktop-pet-float-host')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '轻抚悬浮桌宠' }));
    // The settings textarea exposes the message as its text content too, so
    // assert the response bubble inside the floating overlay region itself.
    expect(await within(floating).findByText('早点休息。')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    expect(await screen.findByText('配置已保存')).toBeInTheDocument();

    const saved = backend.records.get('Bearer token-writer');
    expect(saved).toMatchObject({
      revision: 1,
      data: {
        version: 1,
        name: '得福',
        message: '早点休息。',
        view: '3d',
        motion: 'sway',
        scale: 115,
        overlay: true,
        asset: {
          mime: 'image/webp',
          width: 240,
          height: 320,
          bytes: fixtureAsset().bytes,
          source: { name: 'miao.png', type: 'image/png' },
        },
      },
    });

    view.unmount();
    render(<App />);
    expect(await screen.findByLabelText('宠物名字')).toHaveValue('得福');
    expect(screen.getByAltText('得福的桌宠形象')).toHaveAttribute('src', fixtureAsset().dataUrl);
    expect(screen.getByRole('checkbox', { name: /显示悬浮桌宠/ })).toBeChecked();

    // The reopened app replaces the old portal with a fresh overlay backed by
    // the saved configuration.
    const reopened = await screen.findByRole('region', { name: '桌面悬浮桌宠' });
    expect(within(reopened).getByAltText('得福的悬浮形象')).toHaveAttribute(
      'src',
      fixtureAsset().dataUrl,
    );
    expect(within(reopened).getByText('得福')).toBeInTheDocument();
    expect(document.querySelectorAll('.desktop-pet-float-host')).toHaveLength(1);
  });

  it('keeps the draft after a failed save and recovers without re-importing', async () => {
    const backend = petServer();
    render(<App />);
    await importPet();
    fireEvent.change(screen.getByLabelText('宠物名字'), { target: { value: '雨点' } });

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    expect(await screen.findByText(/当前编辑已保留/)).toBeInTheDocument();
    expect(screen.getByLabelText('宠物名字')).toHaveValue('雨点');
    expect(screen.getByText('有未保存的修改')).toBeInTheDocument();

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '再次保存' }));
    expect(await screen.findByText('配置已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: { name: '雨点' },
    });
  });

  it('rejects a failed image conversion without replacing the current image', async () => {
    petServer();
    render(<App />);
    await importPet();
    const current = screen.getByAltText('小七的桌宠形象').getAttribute('src');

    vi.mocked(preparePetImage).mockRejectedValueOnce(
      new Error('图片压缩后仍超过 128 KiB，请换一张更简单或更小的图片。'),
    );
    await chooseImage('too-detailed.png');

    expect(await screen.findByText(/原有形象保持不变/)).toBeInTheDocument();
    expect(screen.getByAltText('小七的桌宠形象')).toHaveAttribute('src', current ?? '');
    expect(screen.getByRole('button', { name: '保存配置' })).toBeEnabled();
  });

  it('validates the missing image before writing anything to the account', async () => {
    const backend = petServer();
    render(<App />);
    await screen.findByText('给桌宠一张脸');

    fireEvent.change(screen.getByLabelText('宠物名字'), { target: { value: '新名字' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));

    expect(await screen.findByText('请先导入一张宠物形象图片。')).toBeInTheDocument();
    expect(postCount(backend.requests)).toBe(0);
  });

  it('removes the overlay and its portal host when the user signs out', async () => {
    petServer();
    render(<App />);
    await importPet();
    fireEvent.click(screen.getByRole('checkbox', { name: /显示悬浮桌宠/ }));
    await screen.findByRole('region', { name: '桌面悬浮桌宠' });

    act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));

    await waitFor(() =>
      expect(screen.queryByRole('region', { name: '桌面悬浮桌宠' })).not.toBeInTheDocument(),
    );
    expect(document.querySelector('.desktop-pet-float-host')).toBeNull();
  });
});
