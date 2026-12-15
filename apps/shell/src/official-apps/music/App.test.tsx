import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp, ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-music';
const app: ApiApp = {
  id: appId,
  name: 'AI 音乐生成',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'media',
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

function musicServer() {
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
    const accepted = { revision: stored.revision + 1, data: structuredClone(input.data) };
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

function enter(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function fillBrief() {
  await screen.findByLabelText('用途');
  enter('用途', '新品发布开场');
  enter('时长', '15');
}

async function adoptFirstOption() {
  fireEvent.click(screen.getByRole('button', { name: '生成 3 个选项' }));
  fireEvent.click(await screen.findByRole('button', { name: '采用 新品发布开场 · 变奏 A' }));
}

function browserAudio() {
  const start = vi.fn();
  const stop = vi.fn();
  const close = vi.fn().mockResolvedValue(undefined);
  const disconnect = vi.fn();
  const createOscillator = vi.fn(() => ({
    type: '',
    frequency: { value: 0, setValueAtTime: vi.fn() },
    connect: vi.fn(),
    disconnect,
    start,
    stop,
    onended: null,
  }));
  class BrowserAudio {
    destination = {};
    currentTime = 0;
    createOscillator = createOscillator;
    createGain = vi.fn(() => ({
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect,
    }));
    resume = vi.fn().mockResolvedValue(undefined);
    close = close;
  }
  vi.stubGlobal('AudioContext', BrowserAudio);
  return { start, stop, close, createOscillator };
}

function renderingOfflineAudio() {
  class RenderingOffline {
    destination = {};
    private readonly frames: number;
    private readonly sampleRate: number;

    constructor(_channels: number, frames: number, sampleRate: number) {
      this.frames = frames;
      this.sampleRate = sampleRate;
    }

    createGain() {
      return {
        gain: {
          value: 1,
          setValueAtTime: () => undefined,
          exponentialRampToValueAtTime: () => undefined,
        },
        connect: () => undefined,
        disconnect: () => undefined,
      };
    }

    createOscillator() {
      return {
        type: 'sine',
        frequency: { value: 0, setValueAtTime: () => undefined },
        connect: () => undefined,
        disconnect: () => undefined,
        start: () => undefined,
        stop: () => undefined,
      };
    }

    async startRendering(): Promise<AudioBuffer> {
      const left = new Float32Array(this.frames);
      const right = new Float32Array(this.frames);
      for (let index = 0; index < this.frames; index += 1) {
        const value = Math.sin((2 * Math.PI * 440 * index) / this.sampleRate) * 0.4;
        left[index] = value;
        right[index] = value;
      }
      return {
        numberOfChannels: 2,
        getChannelData: (channel: number) => (channel === 0 ? left : right),
      } as unknown as AudioBuffer;
    }
  }
  vi.stubGlobal('OfflineAudioContext', RenderingOffline);
}

function readBlob(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

beforeEach(() => signIn('writer'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('AI 音乐生成', () => {
  it('generates fixed options, saves an edited version and exports real PCM WAV', async () => {
    const backend = musicServer();
    const view = render(<App />);
    await fillBrief();
    fireEvent.click(screen.getByRole('button', { name: '生成 3 个选项' }));

    expect(screen.getAllByRole('article')).toHaveLength(3);
    expect(await screen.findByRole('button', { name: '采用 新品发布开场 · 变奏 A' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '采用 新品发布开场 · 变奏 A' }));

    const current = await screen.findByRole('region', { name: '当前方案' });
    expect(
      within(current).getByRole('heading', { name: '新品发布开场 · 变奏 A' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('用途')).toHaveValue('新品发布开场');
    expect(screen.getByRole('button', { name: '已采用 新品发布开场 · 变奏 A' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '保存方案' }));
    expect(await screen.findByText('方案已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: {
        version: 1,
        brief: { purpose: '新品发布开场', durationSec: 15 },
        versions: [{ name: '新品发布开场 · 变奏 A' }],
        selectedId: expect.any(String),
      },
    });

    enter('版本 1 名称', '开场变奏');
    fireEvent.click(screen.getByRole('button', { name: '保存方案' }));
    expect(await screen.findByText('方案已保存')).toBeInTheDocument();
    await waitFor(() =>
      expect(backend.records.get('Bearer token-writer')?.data).toMatchObject({
        versions: [{ name: '开场变奏' }],
      }),
    );

    view.unmount();
    render(<App />);
    expect(await screen.findByLabelText('版本 1 名称')).toHaveValue('开场变奏');

    renderingOfflineAudio();
    fireEvent.click(screen.getByRole('button', { name: '导出 WAV' }));
    await waitFor(() => expect(saveBlobDownload).toHaveBeenCalledTimes(1));
    const [file, fileName] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(file.type).toBe('audio/wav');
    expect(fileName).toBe('新品发布开场 - 开场变奏.wav');
    const wav = new DataView(await readBlob(file));
    expect(String.fromCharCode(...new Uint8Array(wav.buffer, 0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...new Uint8Array(wav.buffer, 8, 4))).toBe('WAVE');
    expect(wav.getUint16(20, true)).toBe(1);
    expect(wav.getUint16(22, true)).toBe(2);
    expect(wav.getUint32(24, true)).toBe(44100);
    expect(wav.getUint16(34, true)).toBe(16);
    expect(wav.getUint32(40, true)).toBe(Math.ceil(15 * 44100) * 4);
    expect(Math.abs(wav.getInt16(44 + 25 * 4, true))).toBeGreaterThan(1000);
  });

  it('compares two adopted versions and marks only the seed difference', async () => {
    musicServer();
    render(<App />);
    await fillBrief();
    fireEvent.click(screen.getByRole('button', { name: '生成 3 个选项' }));
    fireEvent.click(await screen.findByRole('button', { name: '采用 新品发布开场 · 变奏 A' }));
    fireEvent.click(screen.getByRole('button', { name: '采用 新品发布开场 · 变奏 B' }));

    fireEvent.click(screen.getByRole('button', { name: '对比版本 1' }));
    const compare = await screen.findByRole('region', { name: '版本对比' });
    expect(within(compare).getByText('两个版本的简报差异')).toBeInTheDocument();
    expect(within(compare).getByRole('button', { name: '试听对比版本 A' })).toBeInTheDocument();

    const seedRow = within(compare).getByRole('rowheader', { name: '变体种子' }).closest('tr');
    expect(seedRow).toHaveAttribute('data-different');
    expect(seedRow).toHaveTextContent('不同');
    const tempoRow = within(compare).getByRole('rowheader', { name: '速度' }).closest('tr');
    expect(tempoRow).not.toHaveAttribute('data-different');
    expect(tempoRow).toHaveTextContent('相同');

    fireEvent.click(within(compare).getByRole('button', { name: '结束对比' }));
    expect(screen.queryByRole('region', { name: '版本对比' })).not.toBeInTheDocument();
  });

  it('keeps edits on a save error and validates the full payload before sending', async () => {
    const backend = musicServer();
    render(<App />);
    await fillBrief();
    await adoptFirstOption();

    enter('版本 1 名称', '');
    fireEvent.click(screen.getByRole('button', { name: '保存方案' }));
    expect(await screen.findByText('版本名称需为 1 至 40 个字符。')).toBeInTheDocument();
    expect(backend.requests).toHaveBeenCalledTimes(1);

    enter('版本 1 名称', '保留的版本');
    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存方案' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败');
    expect(screen.getByLabelText('用途')).toHaveValue('新品发布开场');
    expect(screen.getByLabelText('版本 1 名称')).toHaveValue('保留的版本');
    expect(screen.getByRole('button', { name: '保存方案' })).toBeEnabled();

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存方案' }));
    expect(await screen.findByText('方案已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: { versions: [{ name: '保留的版本' }] },
    });
  });

  it('recovers from unsupported playback and offline rendering without losing the draft', async () => {
    musicServer();
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('OfflineAudioContext', undefined);
    const view = render(<App />);
    await fillBrief();
    await adoptFirstOption();

    fireEvent.click(screen.getByRole('button', { name: '试听当前方案' }));
    expect(await screen.findByText(/当前浏览器不支持 Web Audio 播放/)).toBeInTheDocument();
    expect(screen.getByLabelText('用途')).toHaveValue('新品发布开场');

    fireEvent.click(screen.getByRole('button', { name: '导出 WAV' }));
    expect(await screen.findByText(/当前浏览器不支持离线音频渲染/)).toBeInTheDocument();

    const audio = browserAudio();
    fireEvent.click(screen.getByRole('button', { name: '重试播放' }));
    expect(await screen.findByRole('button', { name: '停止当前方案' })).toBeInTheDocument();
    expect(audio.createOscillator).toHaveBeenCalled();
    expect(audio.start).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '停止当前方案' }));

    renderingOfflineAudio();
    fireEvent.click(screen.getByRole('button', { name: '重新导出' }));
    await waitFor(() => expect(saveBlobDownload).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/已导出/)).toBeInTheDocument();
    expect(screen.getByLabelText('版本 1 名称')).toHaveValue('新品发布开场 · 变奏 A');
    view.unmount();
  });
});
