import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp, ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';
import type { VideoClip, VideoProject } from './editor';
import * as media from './media';
import type { ExportOptions, ExportResult } from './media';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));
vi.mock('./media', () => ({
  readVideoMetadata: vi.fn(),
  createVideoUrl: vi.fn(),
  releaseVideoUrl: vi.fn(),
  canExportVideo: vi.fn(),
  exportSequence: vi.fn(),
}));

const appId = 'official-video-editor';
const app: ApiApp = {
  id: appId,
  name: '视频剪辑',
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

const readVideoMetadata = vi.mocked(media.readVideoMetadata);
const createVideoUrl = vi.mocked(media.createVideoUrl);
const releaseVideoUrl = vi.mocked(media.releaseVideoUrl);
const canExportVideo = vi.mocked(media.canExportVideo);
const exportSequence = vi.mocked(media.exportSequence);

function signIn(id: string) {
  useSessionStore.setState({
    status: 'signedIn',
    token: `token-${id}`,
    user: { id, orgId: 'studio', email: `${id}@example.test`, displayName: id, roles: ['member'] },
    apps: [app],
  });
}

function videoServer() {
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

function videoFile(name = 'intro.mp4', size = 12) {
  return new File([new Uint8Array(size)], name, {
    type: name.endsWith('.webm') ? 'video/webm' : 'video/mp4',
    lastModified: 1_700_000_000_000,
  });
}

async function addFirstClip(file: File) {
  await screen.findByLabelText('导入视频片段');
  fireEvent.change(screen.getByLabelText('导入视频片段'), {
    target: { files: [file] },
  });
  expect(await screen.findByText('已导入 1 个素材，可从素材库加入时间线。')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: `将 ${file.name} 加入时间线` }));
}

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  signIn('writer');
  readVideoMetadata.mockResolvedValue({ durationMs: 5000, width: 1280, height: 720 });
  createVideoUrl.mockImplementation((file) => `blob:${file.name}`);
  canExportVideo.mockReturnValue(true);
  exportSequence.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
  vi.restoreAllMocks();
});

describe('视频剪辑', () => {
  it('imports a clip, trims it on the timeline, saves metadata only, and downloads the export', async () => {
    const backend = videoServer();
    const file = videoFile();
    let resolveExport!: (result: ExportResult) => void;
    exportSequence.mockImplementation((options: ExportOptions) => {
      options.onProgress(0.4);
      return new Promise<ExportResult>((resolve) => {
        resolveExport = resolve;
      });
    });

    const view = render(<App />);
    await addFirstClip(file);

    fireEvent.change(screen.getByLabelText('出点（秒）'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('入点（秒）'), { target: { value: '1' } });
    expect(screen.getByLabelText('入点（秒）')).toHaveValue('1');
    expect(screen.getByLabelText('出点（秒）')).toHaveValue('3');

    fireEvent.click(screen.getByRole('button', { name: '保存剪辑' }));
    expect(await screen.findByText('剪辑信息已保存。')).toBeInTheDocument();

    const stored = backend.records.get('Bearer token-writer');
    expect(stored?.revision).toBe(1);
    const saved = stored?.data as Record<string, unknown>;
    const clips = saved.clips as Array<Record<string, unknown>>;
    const segments = saved.segments as Array<Record<string, unknown>>;
    expect(saved).toMatchObject({ version: 1, title: '未命名短片' });
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({
      name: 'intro.mp4',
      size: file.size,
      type: 'video/mp4',
      durationMs: 5000,
      width: 1280,
      height: 720,
    });
    expect(Object.keys(clips[0] ?? {}).sort()).toEqual([
      'durationMs',
      'height',
      'id',
      'lastModified',
      'name',
      'size',
      'type',
      'width',
    ]);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ startMs: 1000, endMs: 3000 });
    expect(JSON.stringify(saved)).not.toContain('blob:');
    expect(Object.keys(segments[0] ?? {}).sort()).toEqual(['clipId', 'endMs', 'id', 'startMs']);

    fireEvent.click(screen.getByRole('button', { name: '导出视频' }));
    expect(await screen.findByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
    const options = exportSequence.mock.calls[0]?.[0];
    expect(options?.title).toBe('未命名短片');
    expect(options?.segments).toHaveLength(1);
    expect(options?.segments[0]).toMatchObject({
      startMs: 1000,
      endMs: 3000,
      width: 1280,
      height: 720,
    });
    expect(options?.segments[0]?.file).toBe(file);

    const blob = new Blob(['exported-video'], { type: 'video/webm' });
    await act(async () => {
      resolveExport({ blob, fileName: '未命名短片-剪辑.webm', mimeType: 'video/webm' });
    });
    await waitFor(() => {
      expect(saveBlobDownload).toHaveBeenCalledWith(blob, '未命名短片-剪辑.webm');
    });

    view.unmount();
    expect(releaseVideoUrl).toHaveBeenCalledWith('blob:intro.mp4');
  });

  it('reports a decode failure without adding the broken clip or creating a source URL', async () => {
    const backend = videoServer();
    const broken = videoFile('broken.webm');
    const good = videoFile('good.webm');
    readVideoMetadata.mockImplementation((file) =>
      file.name === 'broken.webm'
        ? Promise.reject(new Error('浏览器不支持此视频编码或封装格式。'))
        : Promise.resolve({ durationMs: 4000, width: 640, height: 360 }),
    );

    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    await screen.findByLabelText('导入视频片段');
    fireEvent.change(screen.getByLabelText('导入视频片段'), {
      target: { files: [broken, good] },
    });

    expect(
      await screen.findByText(/无法解码「broken.webm」：浏览器不支持此视频编码或封装格式。/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '将 good.webm 加入时间线' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '将 broken.webm 加入时间线' })).toBeNull();
    expect(createVideoUrl).toHaveBeenCalledTimes(1);
    expect(createVideoUrl).toHaveBeenCalledWith(good);
    expect(backend.records.size).toBe(0);
  });

  it('requires matching source metadata before relinking a restored timeline', async () => {
    const backend = videoServer();
    const clip: VideoClip = {
      id: 'clip-1',
      name: 'intro.mp4',
      size: 12,
      type: 'video/mp4',
      durationMs: 5000,
      width: 1280,
      height: 720,
      lastModified: 1_700_000_000_000,
    };
    const project: VideoProject = {
      version: 1,
      title: '旧片',
      clips: [clip],
      segments: [{ id: 'seg-1', clipId: clip.id, startMs: 500, endMs: 3000 }],
    };
    backend.records.set('Bearer token-writer', { revision: 1, data: project });

    render(<App />);
    expect(await screen.findByRole('button', { name: '重新关联源文件' })).toBeInTheDocument();
    expect(
      screen.getByText('已恢复 1 个素材的剪辑信息，需要重新找到源文件才能预览和导出。'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '导出视频' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '保存剪辑' })).toBeDisabled();

    readVideoMetadata.mockResolvedValueOnce({ durationMs: 9000, width: 1280, height: 720 });
    fireEvent.change(screen.getByLabelText('重新关联源文件'), {
      target: { files: [videoFile('intro.mp4')] },
    });
    expect(
      await screen.findByText('「intro.mp4」的时长或画面尺寸与已保存的片段不一致。'),
    ).toBeInTheDocument();
    expect(screen.getByText('待重新关联源文件')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '导出视频' })).toBeDisabled();

    readVideoMetadata.mockResolvedValueOnce({ durationMs: 5000, width: 1280, height: 720 });
    fireEvent.change(screen.getByLabelText('重新关联源文件'), {
      target: { files: [videoFile('intro.mp4')] },
    });
    expect(await screen.findByText('已重新关联 1 个素材。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重新关联源文件' })).toBeNull();
    expect(screen.getByText('已关联源文件')).toBeInTheDocument();
    expect(screen.getByLabelText('片段预览')).toHaveAttribute('src', 'blob:intro.mp4');
    expect(screen.getByRole('button', { name: '导出视频' })).not.toBeDisabled();
  });

  it('keeps the edited cut when a save fails and saves after reconnecting', async () => {
    const backend = videoServer();
    render(<App />);
    await addFirstClip(videoFile());

    fireEvent.change(screen.getByLabelText('出点（秒）'), { target: { value: '3' } });
    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存剪辑' }));
    expect(await screen.findByText('保存失败，请重试。')).toBeInTheDocument();
    expect(screen.getByLabelText('出点（秒）')).toHaveValue('3');
    expect(screen.getByLabelText('入点（秒）')).toHaveValue('0');

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存剪辑' }));
    expect(await screen.findByText('剪辑信息已保存。')).toBeInTheDocument();
    const stored = backend.records.get('Bearer token-writer');
    expect(stored).toMatchObject({
      revision: 1,
      data: { version: 1, segments: [{ startMs: 0, endMs: 3000 }] },
    });
  });
});
