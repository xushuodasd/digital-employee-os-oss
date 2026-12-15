import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  api,
  ApiError,
  OfficialVideoJobFailedError,
  type ApiApp,
  type ApiOfficialAppUserState,
} from '../../api/client';
import { saveBlobDownload } from '../../shell/documentPreview';
import { useSessionStore } from '../../session/sessionStore';
import App from './App';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-video-generation';
const app: ApiApp = {
  id: appId,
  name: 'AI 视频生成',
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

type VideoApiMocks = {
  listOfficialModels: Mock;
  submitOfficialVideo: Mock;
  getOfficialVideo: Mock;
};

const videoApi = api as unknown as VideoApiMocks;

const videoModel = {
  id: 'catalog-video-1',
  displayName: '星河视频',
  enabled: true,
  capabilities: ['video_generation'],
};

function signIn(id: string) {
  useSessionStore.setState({
    status: 'signedIn',
    token: `token-${id}`,
    user: { id, orgId: 'studio', email: `${id}@example.test`, displayName: id, roles: ['member'] },
    apps: [app],
  });
}

function userStateServer(initial?: Record<string, unknown>) {
  const records = new Map<string, ApiOfficialAppUserState>();
  let offline = false;
  const requests = vi.fn(async (url: string, options: RequestInit) => {
    const request = new Request(new URL(url, 'https://os.example.test'), options);
    const { pathname } = new URL(request.url);
    if (pathname !== `/v1/orgs/studio/apps/${appId}/user-state`) {
      return Response.json({}, { status: 404 });
    }
    const token = request.headers.get('Authorization') ?? '';
    if (!records.has(token)) {
      records.set(token, {
        revision: initial ? 2 : 0,
        data: initial ? JSON.parse(JSON.stringify(initial)) : {},
      });
    }
    const stored = records.get(token);
    if (!stored) return Response.json({}, { status: 500 });
    if (request.method === 'GET') return Response.json(stored);
    if (offline) return Response.json({}, { status: 503 });
    const input = (await request.json()) as ApiOfficialAppUserState;
    if (input.revision !== stored.revision) {
      return Response.json({ code: 'APP_STATE_CONFLICT' }, { status: 409 });
    }
    const accepted = { revision: stored.revision + 1, data: input.data };
    records.set(token, accepted);
    return Response.json(accepted);
  });
  vi.stubGlobal('fetch', requests);
  return {
    records,
    requests,
    disconnect: () => (offline = true),
    reconnect: () => (offline = false),
  };
}

function mp4Base64() {
  const bytes = new Uint8Array(24);
  bytes.set([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70], 0);
  bytes.set([0x69, 0x73, 0x6f, 0x6d], 8);
  return btoa(String.fromCharCode(...bytes));
}

function completedJob() {
  return {
    id: 'inv-1',
    model: videoModel.id,
    capability: 'video_generation',
    status: 'completed',
    result: {
      mediaType: 'video/mp4',
      data: mp4Base64(),
      video: { durationSeconds: 6, resolution: '2K', aspectRatio: '9:16' },
    },
  };
}

function runningJob(id: string) {
  return {
    id,
    model: videoModel.id,
    capability: 'video_generation',
    status: 'running',
    retryAfterSeconds: 0.25,
  };
}

function failedWire(id: string, code = 'UPSTREAM_SUBMISSION_UNKNOWN') {
  return {
    id,
    model: videoModel.id,
    capability: 'video_generation',
    status: 'failed',
    error: { code, message: 'upstream state unknown', traceId: id },
  };
}

function persistedGeneration(invocationId: string) {
  return {
    version: 1,
    title: '海边日落',
    scenes: [],
    generation: {
      idempotencyKey: 'saved-key',
      modelId: videoModel.id,
      input: {
        text: '海面日落，镜头缓慢拉远。',
        video: {
          durationSeconds: 5,
          resolution: '768P',
          aspectRatio: '16:9',
          generateAudio: true,
        },
        hadFirstFrame: false,
      },
      invocationId,
      submittedAt: '2025-12-05T00:00:00.000Z',
    },
  };
}

async function openGeneration() {
  fireEvent.click(await screen.findByRole('tab', { name: /AI 生成/ }));
  await screen.findByRole('option', { name: '星河视频' });
}

function enterPrompt(value = '雨夜霓虹街道，镜头缓慢推进。') {
  fireEvent.change(screen.getByLabelText(/^画面描述/), { target: { value } });
}

beforeEach(() => {
  signIn('writer');
  videoApi.listOfficialModels = vi.fn(async () => ({ models: [videoModel] }));
  videoApi.submitOfficialVideo = vi.fn();
  videoApi.getOfficialVideo = vi.fn();
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:generated-video'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  for (const key of ['listOfficialModels', 'submitOfficialVideo', 'getOfficialVideo']) {
    delete (api as unknown as Record<string, unknown>)[key];
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] });
});

describe('AI 视频生成', () => {
  it('keeps storyboard timing and subtitles, flags media that needs reimport, and blocks export without it', async () => {
    const server = userStateServer({
      version: 1,
      title: '清晨通勤',
      scenes: [
        {
          id: 'scene-1',
          heading: '地铁站台',
          subtitle: '城市刚刚醒来',
          narration: '清晨六点的站台',
          clip: {
            name: 'platform.mp4',
            mimeType: 'video/mp4',
            durationSeconds: 8,
          },
          trimStartSeconds: 1,
          trimEndSeconds: 6,
        },
      ],
      generation: null,
    });
    const first = render(<App />);
    expect(await screen.findByDisplayValue('清晨通勤')).toBeInTheDocument();
    expect(screen.getAllByText(/需重新导入/).length).toBeGreaterThan(0);
    expect(screen.getByText(/旁白约 1\.7 秒/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/^字幕/), { target: { value: '新的字幕' } });
    const longNarration = '清晨六点的地铁站台，列车从远处缓缓进站，城市开始苏醒';
    fireEvent.change(screen.getByLabelText(/^旁白/), {
      target: { value: longNarration },
    });
    expect(screen.getByText(/超出镜头/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '导出成片' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '第 1 个分镜的素材需要重新导入后才能导出',
    );

    fireEvent.click(screen.getByRole('button', { name: '保存项目' }));
    await waitFor(() =>
      expect(server.records.get('Bearer token-writer')?.data).toMatchObject({
        title: '清晨通勤',
        scenes: [
          {
            id: 'scene-1',
            subtitle: '新的字幕',
            narration: longNarration,
            trimStartSeconds: 1,
            trimEndSeconds: 6,
          },
        ],
      }),
    );

    first.unmount();
    render(<App />);
    expect(await screen.findByDisplayValue('清晨通勤')).toBeInTheDocument();
    expect(screen.getByLabelText(/^字幕/)).toHaveValue('新的字幕');
  });

  it('submits an explicit text generation with catalog settings, polls by Retry-After, and previews and downloads the MP4', async () => {
    const server = userStateServer();
    videoApi.listOfficialModels.mockResolvedValue({
      models: [
        videoModel,
        { ...videoModel, id: 'catalog-off', displayName: '停用视频', enabled: false },
      ],
    });
    videoApi.submitOfficialVideo.mockResolvedValue({
      id: 'inv-1',
      model: videoModel.id,
      capability: 'video_generation',
      status: 'running',
      retryAfterSeconds: 0.25,
    });
    videoApi.getOfficialVideo.mockResolvedValue(completedJob());

    render(<App />);
    await openGeneration();
    expect(screen.queryByRole('option', { name: '停用视频' })).toBeNull();
    expect(videoApi.submitOfficialVideo).not.toHaveBeenCalled();

    enterPrompt();
    fireEvent.change(screen.getByLabelText(/^时长/), { target: { value: '6' } });
    fireEvent.change(screen.getByLabelText('分辨率'), { target: { value: '2K' } });
    fireEvent.change(screen.getByLabelText('画幅比例'), { target: { value: '9:16' } });
    fireEvent.click(screen.getByLabelText('生成音频'));
    fireEvent.click(screen.getByRole('button', { name: '开始生成' }));

    expect(
      await screen.findByText('视频生成完成，可预览并下载 MP4 文件。', {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(videoApi.getOfficialVideo).toHaveBeenCalledWith(
      'token-writer',
      'studio',
      'inv-1',
      expect.any(AbortSignal),
    );
    const submit = videoApi.submitOfficialVideo.mock.calls[0];
    expect(submit).toBeDefined();
    expect(submit?.[0]).toBe('token-writer');
    expect(submit?.[1]).toBe('studio');
    expect(submit?.[2]).toBe(videoModel.id);
    expect(submit?.[3]).toEqual({
      text: '雨夜霓虹街道，镜头缓慢推进。',
      video: {
        durationSeconds: 6,
        resolution: '2K',
        aspectRatio: '9:16',
        generateAudio: false,
      },
    });
    expect(typeof submit?.[4]).toBe('string');
    expect((submit?.[4] as string).length).toBeGreaterThan(0);

    await waitFor(() =>
      expect(server.records.get('Bearer token-writer')?.data).toMatchObject({
        generation: { invocationId: 'inv-1', modelId: videoModel.id },
      }),
    );

    const preview = screen.getByLabelText('生成的视频');
    expect(preview).toHaveAttribute('src', 'blob:generated-video');
    fireEvent.click(screen.getByRole('button', { name: '下载视频' }));
    expect(saveBlobDownload).toHaveBeenCalledTimes(1);
    const [blob, fileName] = vi.mocked(saveBlobDownload).mock.calls[0] ?? [];
    expect(blob?.type).toBe('video/mp4');
    expect(fileName).toBe('未命名短片.mp4');
  });

  it('keeps the frozen request after an uncertain submission and retries with the same idempotency key', async () => {
    userStateServer();
    videoApi.submitOfficialVideo
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({
        id: 'inv-2',
        model: videoModel.id,
        capability: 'video_generation',
        status: 'running',
        retryAfterSeconds: 0.25,
      });
    videoApi.getOfficialVideo.mockResolvedValue({
      ...completedJob(),
      id: 'inv-2',
    });

    render(<App />);
    await openGeneration();
    enterPrompt('海边日出，镜头向前推进。');
    fireEvent.click(screen.getByRole('button', { name: '开始生成' }));

    expect(await screen.findByText(/提交结果未知/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '使用原请求重试' })).toBeInTheDocument();
    expect(videoApi.submitOfficialVideo).toHaveBeenCalledTimes(1);
    const first = videoApi.submitOfficialVideo.mock.calls[0];

    fireEvent.click(screen.getByRole('button', { name: '使用原请求重试' }));
    expect(
      await screen.findByText('视频生成完成，可预览并下载 MP4 文件。', {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(videoApi.submitOfficialVideo).toHaveBeenCalledTimes(2);
    const second = videoApi.submitOfficialVideo.mock.calls[1];
    expect(second?.[4]).toBe(first?.[4]);
    expect(JSON.stringify(second?.[3])).toBe(JSON.stringify(first?.[3]));
  });

  it('reports insufficient balance without polling and allows a later retry', async () => {
    userStateServer();
    videoApi.submitOfficialVideo.mockRejectedValue(
      new ApiError(402, 'INSUFFICIENT_BALANCE', '余额不足'),
    );

    render(<App />);
    await openGeneration();
    enterPrompt('工厂流水线，机械臂装配。');
    fireEvent.click(screen.getByRole('button', { name: '开始生成' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('账户余额不足');
    expect(videoApi.getOfficialVideo).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '使用原请求重试' })).toBeInTheDocument();
  });

  it('keeps the original invocation and recovers by GET after a generic gateway 502', async () => {
    const server = userStateServer(persistedGeneration('inv-running'));
    videoApi.getOfficialVideo
      .mockRejectedValueOnce(new ApiError(502, 'UPSTREAM_SUBMISSION_UNKNOWN', '网关错误'))
      .mockResolvedValueOnce({ ...completedJob(), id: 'inv-running' });

    render(<App />);
    await openGeneration();
    fireEvent.click(screen.getByRole('button', { name: '继续获取结果' }));

    expect(await screen.findByText(/网关错误/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '生成任务失败' })).toBeNull();
    expect(screen.getByRole('button', { name: '继续获取结果' })).toBeInTheDocument();
    expect(videoApi.submitOfficialVideo).not.toHaveBeenCalled();
    expect(server.records.get('Bearer token-writer')?.data).toMatchObject({
      generation: { invocationId: 'inv-running' },
    });

    fireEvent.click(screen.getByRole('button', { name: '继续获取结果' }));
    expect(
      await screen.findByText('视频生成完成，可预览并下载 MP4 文件。', {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(videoApi.getOfficialVideo).toHaveBeenCalledTimes(2);
    expect(videoApi.getOfficialVideo).toHaveBeenNthCalledWith(
      2,
      'token-writer',
      'studio',
      'inv-running',
      expect.any(AbortSignal),
    );
    expect(videoApi.submitOfficialVideo).not.toHaveBeenCalled();
  });

  it('treats only a validated failed wire as terminal and asks before a new key', async () => {
    const server = userStateServer(persistedGeneration('inv-failed'));
    videoApi.getOfficialVideo.mockResolvedValue(failedWire('inv-failed'));

    render(<App />);
    await openGeneration();
    fireEvent.click(screen.getByRole('button', { name: '继续获取结果' }));

    expect(await screen.findByRole('heading', { name: '生成任务失败' })).toBeInTheDocument();
    expect(screen.getByText(/无法确认上游是否已开始处理/)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /^画面描述/ })).toHaveValue(
      '海面日落，镜头缓慢拉远。',
    );
    expect(videoApi.submitOfficialVideo).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());

    fireEvent.click(screen.getByRole('button', { name: '返回表单重新生成' }));

    expect(screen.queryByRole('heading', { name: '生成任务失败' })).toBeNull();
    expect(videoApi.submitOfficialVideo).not.toHaveBeenCalled();
    const start = screen.getByRole('button', { name: '开始生成' });
    await waitFor(() => expect(start).toHaveFocus());
    const hint = screen.getByText('再次点击“开始生成”才会提交新的请求并消耗企业额度。');
    expect(start).toHaveAttribute('aria-describedby', hint.id);
    expect(screen.getAllByText(/消耗企业额度/)).toHaveLength(1);
    expect(screen.getByLabelText(/^画面描述/)).toHaveValue('海面日落，镜头缓慢拉远。');
    await waitFor(() =>
      expect(server.records.get('Bearer token-writer')?.data).toMatchObject({ generation: null }),
    );

    videoApi.submitOfficialVideo.mockResolvedValue(runningJob('inv-new'));
    videoApi.getOfficialVideo.mockResolvedValue({ ...completedJob(), id: 'inv-new' });
    fireEvent.click(start);
    expect(
      await screen.findByText('视频生成完成，可预览并下载 MP4 文件。', {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(videoApi.submitOfficialVideo).toHaveBeenCalledTimes(1);
    expect(videoApi.submitOfficialVideo.mock.calls[0]?.[4]).not.toBe('saved-key');
  });

  it('ends a job when the shared client brands the validated failed wire', async () => {
    userStateServer(persistedGeneration('inv-brand'));
    videoApi.getOfficialVideo.mockRejectedValue(
      new OfficialVideoJobFailedError(
        502,
        'VIDEO_GENERATION_TIMEOUT',
        'generation timed out',
        undefined,
        'inv-brand',
      ),
    );

    render(<App />);
    await openGeneration();
    fireEvent.click(screen.getByRole('button', { name: '继续获取结果' }));

    expect(await screen.findByRole('heading', { name: '生成任务失败' })).toBeInTheDocument();
    expect(screen.getByText(/视频生成超时/)).toBeInTheDocument();
    expect(videoApi.submitOfficialVideo).not.toHaveBeenCalled();
  });

  it('keeps the validated invocation id when the submission itself is terminal', async () => {
    const server = userStateServer();
    videoApi.submitOfficialVideo.mockRejectedValue(
      new OfficialVideoJobFailedError(
        502,
        'UPSTREAM_SUBMISSION_UNKNOWN',
        'upstream state unknown',
        undefined,
        'inv-immediate',
      ),
    );

    render(<App />);
    await openGeneration();
    enterPrompt();
    fireEvent.click(screen.getByRole('button', { name: '开始生成' }));

    expect(await screen.findByRole('heading', { name: '生成任务失败' })).toBeInTheDocument();
    expect(screen.getByText(/无法确认上游是否已开始处理/)).toBeInTheDocument();
    expect(videoApi.submitOfficialVideo).toHaveBeenCalledTimes(1);
    expect(videoApi.getOfficialVideo).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '使用原请求重试' })).toBeNull();
    await waitFor(() =>
      expect(server.records.get('Bearer token-writer')?.data).toMatchObject({
        generation: { invocationId: 'inv-immediate' },
      }),
    );
  });

  it('retains edits when saving fails and saves after reconnecting', async () => {
    const server = userStateServer();
    server.disconnect();
    render(<App />);
    const title = await screen.findByDisplayValue('未命名短片');
    fireEvent.change(title, { target: { value: '发布会预告' } });
    fireEvent.click(screen.getByRole('button', { name: '保存项目' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('保存失败');
    expect(screen.getByDisplayValue('发布会预告')).toBeInTheDocument();

    server.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存项目' }));
    expect(await screen.findByText('项目已保存。')).toBeInTheDocument();
    expect(server.records.get('Bearer token-writer')?.data).toMatchObject({
      title: '发布会预告',
    });
  });
});
