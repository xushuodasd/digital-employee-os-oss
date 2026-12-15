import { webcrypto } from 'node:crypto';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type ApiApp, type ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import { saveBlobDownload } from '../../shell/documentPreview';
import App from './App';
import { MAX_TRANSCRIPT_CHARS, sampleTranscript } from './meeting';

vi.mock('../../shell/documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const appId = 'official-meeting';
const app: ApiApp = {
  id: appId,
  name: 'AI 会议纪要',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'office',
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

const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
const originalMediaLoad = window.HTMLMediaElement.prototype.load;
const transcriptionPath = '/v1/orgs/studio/qiyao/model-invocations';
const transcribedMeeting = [
  '[00:00:03] 林岚：议题：五月试点',
  '[00:00:05] 陈禾：决定：先开放给内部团队',
].join('\n');
const transcriptionCatalog = [
  {
    id: 'official-asr',
    displayName: '会议语音识别',
    enabled: true,
    default: true,
    capabilities: ['transcription'],
    prices: [{ capability: 'transcription', unit: 'minute', pointsMicros: 250_000 }],
  },
];
const completedTranscription = {
  id: 'transcription-1',
  model: 'official-asr',
  capability: 'transcription',
  status: 'completed',
  result: { text: transcribedMeeting },
};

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

function meetingServer(handleModelRequest?: (request: Request) => Response | Promise<Response>) {
  const records = new Map<string, ApiOfficialAppUserState>();
  let offline = false;
  let conflict = false;
  const requests = vi.fn(async (url: string, options: RequestInit) => {
    const request = new Request(new URL(url, 'https://os.example.test'), options);
    const { pathname } = new URL(request.url);
    if (pathname === '/v1/orgs/studio/qiyao/models') {
      return Response.json({ models: handleModelRequest ? transcriptionCatalog : [] });
    }
    if (pathname.startsWith(transcriptionPath) && handleModelRequest) {
      return handleModelRequest(request);
    }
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
        data: { ...input.data, title: '另一窗口的纪要' },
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

async function blobText(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

async function loadSample() {
  await screen.findByLabelText('会议标题');
  fireEvent.change(screen.getByLabelText('文字稿内容'), {
    target: { value: sampleTranscript },
  });
  fireEvent.click(screen.getByRole('button', { name: '整理文字稿' }));
  await screen.findByLabelText('议题 1 标题');
}

beforeAll(() => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:meeting-audio'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn(),
  });
  Object.defineProperty(window.HTMLMediaElement.prototype, 'load', {
    configurable: true,
    value: vi.fn(),
  });
});

afterAll(() => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: originalCreateObjectURL,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: originalRevokeObjectURL,
  });
  Object.defineProperty(window.HTMLMediaElement.prototype, 'load', {
    configurable: true,
    value: originalMediaLoad,
  });
});

beforeEach(() => {
  signIn('writer');
  vi.stubGlobal('crypto', webcrypto);
});

afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() =>
    useSessionStore.setState({
      status: 'signedOut',
      token: null,
      user: null,
      apps: [],
    }),
  );
});

describe('AI 会议纪要', () => {
  it('imports a transcript, saves edited decisions and owners, and exports a shareable note', async () => {
    const backend = meetingServer();
    render(<App />);
    await loadSample();

    expect(screen.getByLabelText('议题 1 标题')).toHaveValue('上线范围与时间');
    expect(screen.getByLabelText('决定 1 内容')).toHaveValue(
      '移动端先开放给试点客户，桌面端放到下一批',
    );
    expect(screen.getByLabelText('行动项 1')).toHaveValue('完成客服培训材料');
    expect(screen.getByLabelText('负责人 1')).toHaveValue('陈禾');
    expect(screen.getByLabelText('期限 1')).toHaveValue('12月8日');
    expect(screen.getByRole('button', { name: /来源：第 4 行/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /来源：第 4 行/ }));
    expect(document.getElementById('meeting-source-line-4')).toHaveAttribute('data-active', 'true');

    fireEvent.change(screen.getByLabelText('会议标题'), {
      target: { value: '十二月版本上线会' },
    });
    fireEvent.change(screen.getByLabelText('会议日期'), {
      target: { value: '2026-12-02' },
    });
    fireEvent.change(screen.getByLabelText('决定 2 内容'), {
      target: { value: '12月10日灰度，先覆盖两个试点客户' },
    });
    fireEvent.change(screen.getByLabelText('负责人 2'), {
      target: { value: '周启（产品）' },
    });
    fireEvent.change(screen.getByLabelText('期限 2'), {
      target: { value: '2026-12-09' },
    });

    fireEvent.click(screen.getByRole('button', { name: '保存纪要' }));
    expect(await screen.findByText('纪要已保存')).toBeInTheDocument();

    const stored = backend.records.get('Bearer token-writer');
    expect(stored?.revision).toBe(1);
    const data = stored?.data as unknown as {
      version: number;
      title: string;
      date: string;
      transcript: string;
      topics: Array<{ title: string; line: number }>;
      decisions: Array<{ text: string; line: number }>;
      actions: Array<{ owner: string; due: string; line: number }>;
    };
    expect(data).toMatchObject({
      version: 1,
      title: '十二月版本上线会',
      date: '2026-12-02',
      transcript: sampleTranscript,
    });
    expect(data.topics.find((item) => item.line === 2)?.title).toBe('上线范围与时间');
    expect(data.decisions.find((item) => item.line === 4)?.text).toBe(
      '12月10日灰度，先覆盖两个试点客户',
    );
    expect(data.actions.find((item) => item.line === 7)).toMatchObject({
      owner: '周启（产品）',
      due: '2026-12-09',
    });

    fireEvent.click(screen.getByRole('button', { name: '导出分享稿' }));
    const [file, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(file.type).toBe('text/html;charset=utf-8');
    expect(name).toBe('会议纪要-十二月版本上线会.html');
    const html = await blobText(file);
    expect(html).toContain('12月10日灰度，先覆盖两个试点客户');
    expect(html).toContain('周启（产品）');
    expect(html).toContain('2026-12-09');
    expect(html).toContain('第 4 行');
    expect(html).toContain('完成客服培训材料');
    expect(html).toContain('未进行音频转写');
  });

  it('keeps the transcript and reviewed fields when saving fails, then retries', async () => {
    const backend = meetingServer();
    render(<App />);
    await loadSample();

    fireEvent.change(screen.getByLabelText('会议标题'), {
      target: { value: '失败重试会' },
    });
    fireEvent.change(screen.getByLabelText('负责人 1'), {
      target: { value: '林晓' },
    });

    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存纪要' }));
    expect(await screen.findByText('保存失败，请重试。')).toBeInTheDocument();
    expect(screen.getByLabelText('会议标题')).toHaveValue('失败重试会');
    expect(screen.getByLabelText('负责人 1')).toHaveValue('林晓');
    expect(screen.getByText(/各位好，今天过一下十二月版本的上线准备/)).toBeInTheDocument();

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存纪要' }));
    expect(await screen.findByText('纪要已保存')).toBeInTheDocument();

    const stored = backend.records.get('Bearer token-writer');
    expect(stored?.revision).toBe(1);
    const data = stored?.data as unknown as {
      title: string;
      actions: Array<{ line: number; owner: string }>;
    };
    expect(data.title).toBe('失败重试会');
    expect(data.actions.find((item) => item.line === 6)?.owner).toBe('林晓');
  });

  it('shows validation feedback and does not call save for an empty title or oversized transcript', async () => {
    const backend = meetingServer();
    render(<App />);
    await loadSample();

    fireEvent.change(screen.getByLabelText('会议标题'), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存纪要' }));
    expect(await screen.findByText('请输入会议标题。')).toBeInTheDocument();
    expect(backend.requests).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '粘贴文字稿' }));
    fireEvent.change(screen.getByLabelText('文字稿内容'), {
      target: { value: 'a'.repeat(MAX_TRANSCRIPT_CHARS + 1) },
    });
    fireEvent.click(screen.getByRole('button', { name: '整理文字稿' }));
    expect(
      await screen.findByText(`文字稿不能超过 ${MAX_TRANSCRIPT_CHARS} 字。`),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('会议标题')).toHaveValue('');
  });

  it('reloads the latest revision after a conflict without discarding current edits', async () => {
    const backend = meetingServer();
    const write = vi.spyOn(api, 'saveOfficialAppState');
    render(<App />);
    await loadSample();

    fireEvent.change(screen.getByLabelText('会议标题'), {
      target: { value: '我的纪要' },
    });
    backend.bumpNextWrite();
    fireEvent.click(screen.getByRole('button', { name: '保存纪要' }));
    expect(await screen.findByText('其他窗口已保存新版本，请先重新加载。')).toBeInTheDocument();
    expect(screen.getByLabelText('会议标题')).toHaveValue('我的纪要');
    expect(screen.getByRole('button', { name: '保存纪要' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '重新加载版本' }));
    expect(await screen.findByText('已加载最新版本，当前编辑已保留。')).toBeInTheDocument();
    expect(screen.getByLabelText('会议标题')).toHaveValue('我的纪要');

    fireEvent.click(screen.getByRole('button', { name: '保存纪要' }));
    expect(await screen.findByText('纪要已保存')).toBeInTheDocument();
    expect(write.mock.calls.map((call) => call[3].revision)).toEqual([0, 1]);
  });

  it('replaces the transcript without overriding a chosen title or date', async () => {
    meetingServer();
    render(<App />);
    await loadSample();

    fireEvent.change(screen.getByLabelText('会议标题'), {
      target: { value: '我定的标题' },
    });
    fireEvent.change(screen.getByLabelText('会议日期'), {
      target: { value: '2026-12-03' },
    });

    fireEvent.click(screen.getByRole('button', { name: '更换文字稿' }));
    fireEvent.change(screen.getByLabelText('文字稿内容'), {
      target: { value: '[00:00:10] 林岚：议题：新的范围\n决定：维持原计划。' },
    });
    fireEvent.click(screen.getByRole('button', { name: '整理文字稿' }));
    fireEvent.click(screen.getByRole('button', { name: '替换并重新整理' }));

    expect(screen.getByLabelText('会议标题')).toHaveValue('我定的标题');
    expect(screen.getByLabelText('会议日期')).toHaveValue('2026-12-03');
    expect(screen.getByLabelText('议题 1 标题')).toHaveValue('新的范围');
    expect(screen.getByLabelText('决定 1 内容')).toHaveValue('维持原计划');
  });

  it('plays local MP3 audio and keeps the manual transcript entry available', async () => {
    meetingServer();
    const view = render(<App />);
    await screen.findByLabelText('会议标题');

    expect(screen.getByText(/选择音频后可试听/)).toBeInTheDocument();

    const audioInput = view.container.querySelector<HTMLInputElement>(
      'input[type="file"][accept="audio/*"]',
    );
    if (!audioInput) throw new Error('audio input missing');
    fireEvent.change(audioInput, {
      target: {
        files: [new File(['fake audio'], '周会录音.mp3', { type: 'audio/mpeg' })],
      },
    });

    expect(await screen.findByText('周会录音.mp3')).toBeInTheDocument();
    expect(view.container.querySelector('audio')).toHaveAttribute('src', 'blob:meeting-audio');
    expect(screen.getByText(/官方转写支持 WAV/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '载入示例文字稿' }));

    expect(await screen.findByLabelText('议题 1 标题')).toHaveValue('上线范围与时间');
    expect(screen.getByLabelText('会议标题')).toHaveValue('示例 · 十二月版本上线会');
  });

  it('shows cost before upload and reviews the official transcript before changing an existing draft', async () => {
    const invoke = vi.fn(async (request: Request) => {
      expect(await request.json()).toEqual({
        model: 'official-asr',
        capability: 'transcription',
        input: { attachments: [{ name: '周会.wav', mimeType: 'audio/wav', data: 'c3ludGhldGlj' }] },
      });
      return Response.json(completedTranscription);
    });
    meetingServer(invoke);
    render(<App />);
    await loadSample();
    fireEvent.change(screen.getByLabelText('选择本机音频'), {
      target: { files: [new File(['synthetic'], '周会.wav', { type: 'audio/wav' })] },
    });
    expect(await screen.findByText('会议语音识别')).toBeInTheDocument();
    expect(screen.getByText(/0\.25 点\/分钟/)).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '提交音频转写' }));
    const preview = await screen.findByRole('region', { name: '转写结果预览' });
    expect(preview).toHaveTextContent('林岚');
    expect(preview).toHaveTextContent('陈禾');
    expect(screen.getByLabelText('议题 1 标题')).toHaveValue('上线范围与时间');
    fireEvent.click(within(preview).getByRole('button', { name: '采用文字稿并重新整理' }));
    expect(screen.getByLabelText('议题 1 标题')).toHaveValue('五月试点');
    expect(screen.getByLabelText('决定 1 内容')).toHaveValue('先开放给内部团队');
  });

  it('reuses the upload key after an uncertain response and resumes a known job after reopening', async () => {
    const submit = vi.fn<(key: string | null) => void>();
    const poll = vi.fn();
    meetingServer(async (request) => {
      if (request.method === 'POST') {
        submit(request.headers.get('Idempotency-Key'));
        if (submit.mock.calls.length === 1) return Response.json({}, { status: 503 });
        return Response.json(
          { ...completedTranscription, status: 'running', result: undefined },
          { status: 202, headers: { 'Retry-After': '1' } },
        );
      }
      poll(new URL(request.url).pathname);
      return Response.json(completedTranscription);
    });
    const first = render(<App />);
    await screen.findByLabelText('会议标题');
    fireEvent.change(screen.getByLabelText('选择本机音频'), {
      target: { files: [new File(['synthetic'], '周会.wav', { type: 'audio/wav' })] },
    });
    fireEvent.click(await screen.findByRole('button', { name: '提交音频转写' }));
    await screen.findByRole('button', { name: '重试提交转写' });
    first.unmount();

    const second = render(<App />);
    await screen.findByText(/请选择上次提交的录音/);
    fireEvent.change(screen.getByLabelText('选择本机音频'), {
      target: { files: [new File(['different'], '周会.wav', { type: 'audio/wav' })] },
    });
    await screen.findByText('会议语音识别');
    fireEvent.click(screen.getByRole('button', { name: '重试提交转写' }));
    await screen.findByText(/请选择上次提交的同一个 WAV 文件/);
    expect(submit).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText('选择本机音频'), {
      target: { files: [new File(['synthetic'], '周会.wav', { type: 'audio/wav' })] },
    });
    fireEvent.click(await screen.findByRole('button', { name: '重试提交转写' }));
    await screen.findByText(/正在转写周会.wav/);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[0]?.[0]).toBeTruthy();
    expect(submit.mock.calls[1]?.[0]).toBe(submit.mock.calls[0]?.[0]);
    expect(poll).not.toHaveBeenCalled();
    second.unmount();

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '继续查看转写' }));
    await screen.findByRole('region', { name: '转写结果预览' }, { timeout: 2500 });
    expect(poll).toHaveBeenCalledExactlyOnceWith(`${transcriptionPath}/transcription-1`);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(screen.queryByLabelText('议题 1 标题')).not.toBeInTheDocument();
  });

  it('skips upload for oversized audio and drops an obsolete account response', async () => {
    let finish!: (response: Response) => void;
    const invoke = vi.fn(
      (_request: Request) => new Promise<Response>((resolve) => (finish = resolve)),
    );
    meetingServer(invoke);
    render(<App />);
    await screen.findByLabelText('会议标题');
    fireEvent.change(screen.getByLabelText('选择本机音频'), {
      target: {
        files: [
          new File([new Uint8Array(12 * 1024 * 1024 + 1)], '长录音.wav', { type: 'audio/wav' }),
        ],
      },
    });
    expect(screen.getByText(/官方转写最多接收 12 MiB/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '提交音频转写' })).toBeDisabled();
    expect(invoke).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('选择本机音频'), {
      target: { files: [new File(['synthetic'], '周会.wav', { type: 'audio/wav' })] },
    });
    fireEvent.click(await screen.findByRole('button', { name: '提交音频转写' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    const request = invoke.mock.calls[0]?.[0];
    act(() => signIn('other'));
    await act(async () => finish(Response.json(completedTranscription)));
    expect(request?.signal.aborted).toBe(true);
    expect(await screen.findByLabelText('会议标题')).toHaveValue('');
    expect(screen.queryByRole('region', { name: '转写结果预览' })).not.toBeInTheDocument();
  });
});
