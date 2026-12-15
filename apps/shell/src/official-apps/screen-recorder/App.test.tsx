import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp, ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-screen-recorder';
const app: ApiApp = {
  id: appId,
  name: '画板录屏',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: '媒体',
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

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static isTypeSupported = vi.fn(
    (type: string) => type.startsWith('video/webm') || type.startsWith('video/mp4'),
  );

  state: RecordingState = 'inactive';
  mimeType: string;
  ondataavailable: ((event: BlobEvent) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  stopDelay = 0;

  constructor(
    readonly stream: MediaStream,
    options?: MediaRecorderOptions,
  ) {
    this.mimeType = options?.mimeType ?? 'video/webm';
    FakeMediaRecorder.instances.push(this);
  }

  start = vi.fn((_timeslice?: number) => {
    this.state = 'recording';
  });

  pause() {
    this.state = 'paused';
  }

  resume() {
    this.state = 'recording';
  }

  stop() {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    const data = new Blob(['synthetic-canvas-frame'], { type: this.mimeType });
    this.ondataavailable?.({ data } as unknown as BlobEvent);
    if (this.stopDelay) setTimeout(() => this.onstop?.(), this.stopDelay);
    else this.onstop?.();
  }
}

/**
 * jsdom has no media capture pipeline. The test builds a canvas, exposes a
 * captureStream that returns a synthetic track, and lets the app run its real
 * MediaRecorder integration path against FakeMediaRecorder.
 */
function syntheticCapture(label = '合成画板', surface = 'window') {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 54;

  const stop = vi.fn();
  const track = {
    kind: 'video',
    label,
    readyState: 'live',
    stop,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getSettings: () => ({ displaySurface: surface }),
  } as unknown as MediaStreamTrack;
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [track],
    getAudioTracks: () => [],
  } as unknown as MediaStream;

  Object.defineProperty(canvas, 'captureStream', {
    configurable: true,
    value: () => stream,
  });
  return { canvas, stream: canvas.captureStream(30), track, stop };
}

function installCapture(getDisplayMedia: () => Promise<MediaStream>) {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getDisplayMedia: vi.fn(getDisplayMedia) },
  });
}

function signIn(id: string) {
  useSessionStore.setState({
    status: 'signedIn',
    token: `token-${id}`,
    user: {
      id,
      orgId: 'studio',
      email: `${id}@example.test`,
      displayName: id,
      roles: ['member'],
    },
    apps: [app],
  });
}

function recorderServer() {
  const records = new Map<string, ApiOfficialAppUserState>();
  let offline = false;
  let conflict = false;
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
    if (conflict) {
      conflict = false;
      records.set(token, {
        revision: stored.revision + 1,
        data: { ...input.data, name: '另一窗口的设置' },
      });
    }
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
    bumpNextWrite: () => (conflict = true),
  };
}

const createObjectURL = vi.fn((_blob: Blob) => 'blob:synthetic-capture');
const revokeObjectURL = vi.fn();

beforeEach(() => {
  signIn('recorder');
  FakeMediaRecorder.instances = [];
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: createObjectURL,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: revokeObjectURL,
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'mediaDevices');
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

afterAll(() => {
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
});

describe('画板录屏', () => {
  it('records a synthetic canvas capture, pauses, stops, previews and downloads the WebM', async () => {
    const backend = recorderServer();
    const capture = syntheticCapture();
    installCapture(async () => capture.stream);
    render(<App />);

    await screen.findByLabelText('录像名称');
    expect(screen.getByRole('button', { name: '开始录制' })).toBeEnabled();

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: '开始录制' }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText('录制中')).toBeInTheDocument();
    expect(screen.getByText('合成画板')).toBeInTheDocument();
    expect(screen.getByText('应用窗口')).toBeInTheDocument();
    expect(FakeMediaRecorder.instances).toHaveLength(1);
    expect(FakeMediaRecorder.instances[0]?.start).toHaveBeenCalledExactlyOnceWith();

    act(() => {
      vi.advanceTimersByTime(2_400);
    });
    expect(screen.getByRole('timer')).toHaveTextContent('00:02');

    fireEvent.click(screen.getByRole('button', { name: '暂停' }));
    expect(screen.getByText('已暂停')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByRole('timer')).toHaveTextContent('00:02');

    fireEvent.click(screen.getByRole('button', { name: '继续' }));
    expect(screen.getByText('录制中')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByRole('timer')).toHaveTextContent('00:03');

    FakeMediaRecorder.instances[0]!.stopDelay = 2_000;
    fireEvent.click(screen.getByRole('button', { name: '停止并生成' }));
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(screen.getByRole('region', { name: '最近一次录像' })).toHaveTextContent('00:03');
    expect(capture.stop).toHaveBeenCalledTimes(1);
    expect(FakeMediaRecorder.instances[0]?.state).toBe('inactive');
    expect(screen.getByLabelText('录像预览')).toHaveAttribute('src', 'blob:synthetic-capture');
    expect(screen.getByText('录像已生成，可预览或下载。')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '下载录像' }));
    const [file, fileName] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(file.size).toBeGreaterThan(0);
    expect(file.type).toBe('video/webm;codecs=vp9,opus');
    expect(fileName).toBe('画板录屏.webm');

    fireEvent.click(screen.getByRole('button', { name: '丢弃' }));
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:synthetic-capture');
    expect(screen.queryByLabelText('录像预览')).not.toBeInTheDocument();

    vi.useRealTimers();
    fireEvent.change(screen.getByLabelText('录像名称'), { target: { value: '画板录屏-演示' } });
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
    expect(await screen.findByText('设置已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-recorder')?.data).toEqual({
      version: 1,
      name: '画板录屏-演示',
      format: 'auto',
      audio: false,
    });
  });

  it('explains a denied screen-share permission and recovers on retry', async () => {
    recorderServer();
    const capture = syntheticCapture();
    let attempts = 0;
    installCapture(async () => {
      attempts += 1;
      if (attempts === 1) throw new DOMException('Permission denied', 'NotAllowedError');
      return capture.stream;
    });
    render(<App />);

    await screen.findByLabelText('录像名称');
    fireEvent.click(screen.getByRole('button', { name: '开始录制' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('未获得屏幕共享权限');
    expect(alert).toHaveTextContent('浏览器提示');
    expect(screen.queryByLabelText('录像预览')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '开始录制' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: '重新尝试' }));
    expect(await screen.findByText('录制中')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '停止并生成' }));
    expect(capture.stop).toHaveBeenCalledTimes(1);
  });

  it('keeps the previous preview and download if permission to record again is denied', async () => {
    recorderServer();
    const capture = syntheticCapture();
    let attempts = 0;
    installCapture(async () => {
      if (++attempts === 2) throw new DOMException('Permission denied', 'NotAllowedError');
      return capture.stream;
    });
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: '开始录制' }));
    fireEvent.click(await screen.findByRole('button', { name: '停止并生成' }));
    expect(screen.getByLabelText('录像预览')).toHaveAttribute('src', 'blob:synthetic-capture');

    fireEvent.click(screen.getByRole('button', { name: '重新录制' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('未获得屏幕共享权限');
    expect(screen.getByLabelText('录像预览')).toHaveAttribute('src', 'blob:synthetic-capture');
    expect(screen.getByRole('button', { name: '下载录像' })).toBeEnabled();
  });

  it('blocks recording with a clear message when screen capture is unavailable', async () => {
    recorderServer();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {},
    });
    render(<App />);

    await screen.findByLabelText('录像名称');
    expect(screen.getByRole('button', { name: '开始录制' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('当前浏览器不支持屏幕录制');
  });

  it('keeps edited settings on a save failure and persists only the settings payload', async () => {
    const backend = recorderServer();
    installCapture(async () => syntheticCapture().stream);
    render(<App />);

    await screen.findByLabelText('录像名称');
    fireEvent.change(screen.getByLabelText('录像名称'), { target: { value: '周会录屏' } });
    fireEvent.click(screen.getByRole('radio', { name: /^WebM/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /同时采集系统音频/ }));

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('保存失败');
    expect(screen.getByLabelText('录像名称')).toHaveValue('周会录屏');
    expect(screen.getByRole('radio', { name: /^WebM/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /同时采集系统音频/ })).toBeChecked();

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
    expect(await screen.findByText('设置已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-recorder')?.data).toEqual({
      version: 1,
      name: '周会录屏',
      format: 'webm',
      audio: true,
    });

    act(() => signIn('colleague'));
    expect(await screen.findByLabelText('录像名称')).toHaveValue('画板录屏');
  });

  it('reloads a conflicting version without discarding the current settings draft', async () => {
    const backend = recorderServer();
    installCapture(async () => syntheticCapture().stream);
    render(<App />);

    await screen.findByLabelText('录像名称');
    fireEvent.change(screen.getByLabelText('录像名称'), { target: { value: '本地草稿' } });
    backend.bumpNextWrite();
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('其他窗口已保存新版本');
    expect(screen.getByLabelText('录像名称')).toHaveValue('本地草稿');

    fireEvent.click(screen.getByRole('button', { name: '重新加载版本' }));
    expect(await screen.findByText('已加载最新版本，当前设置已保留。')).toBeInTheDocument();
    expect(screen.getByLabelText('录像名称')).toHaveValue('本地草稿');

    fireEvent.click(screen.getByRole('button', { name: '采用已保存的设置' }));
    expect(screen.getByLabelText('录像名称')).toHaveValue('另一窗口的设置');
  });
});
