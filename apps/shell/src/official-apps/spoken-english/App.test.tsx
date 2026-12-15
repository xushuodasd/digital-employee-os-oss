import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiApp, ApiOfficialAppUserState } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import App from './App';
import { createAudioUrl, releaseAudioUrl } from './audioUrls';
import { startRecording, type RecordingResult } from './recording';
import { defaultTopic } from './topics';

vi.mock('./recording', () => ({ startRecording: vi.fn() }));
vi.mock('./audioUrls', () => ({
  createAudioUrl: vi.fn(() => 'blob:spoken-test'),
  releaseAudioUrl: vi.fn(),
}));

const appId = 'official-spoken-english';
const app: ApiApp = {
  id: appId,
  name: '天天口语',
  entry: 'builtin',
  version: '1.0.0',
  type: 'native',
  category: 'language',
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

function stateServer() {
  const records = new Map<string, ApiOfficialAppUserState>();
  let offline = false;
  const requests = vi.fn(async (url: string, options?: RequestInit) => {
    const request = new Request(new URL(url, 'https://os.example.test'), options);
    const { pathname } = new URL(request.url);
    if (pathname !== `/v1/orgs/studio/apps/${appId}/user-state`) {
      return Response.json({}, { status: 404 });
    }
    const token = request.headers.get('Authorization') ?? '';
    const stored = records.get(token) ?? { revision: 0, data: {} };
    if (request.method === 'GET') return Response.json(stored);
    const input = (await request.json()) as ApiOfficialAppUserState;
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
    records,
    requests,
    disconnect: () => (offline = true),
    reconnect: () => (offline = false),
  };
}

function recordingResult(overrides: Partial<RecordingResult> = {}): RecordingResult {
  return {
    blob: new Blob(['voice-data'], { type: 'audio/webm' }),
    durationMs: 30_000,
    volume: { average: 0.12, peak: 0.4, samples: 300 },
    mimeType: 'audio/webm',
    ...overrides,
  };
}

function mockMicrophone(overrides: Partial<RecordingResult> = {}) {
  const stop = vi.fn(async () => recordingResult(overrides));
  const cancel = vi.fn();
  vi.mocked(startRecording).mockResolvedValue({ stop, cancel });
  return { stop, cancel };
}

async function finishSpokenAttempt() {
  await screen.findByRole('heading', { name: '选择主题' });
  fireEvent.click(screen.getByRole('button', { name: /自我介绍/ }));
  fireEvent.click(screen.getByRole('button', { name: '开始录音' }));
  await screen.findByRole('button', { name: '停止录音并回听' });
  fireEvent.click(screen.getByRole('button', { name: '停止录音并回听' }));
  await screen.findByRole('button', { name: '保存本次练习' });
}

function fillSampleAndAssessment() {
  fireEvent.click(screen.getByRole('button', { name: /填入示例转写/ }));
  fireEvent.click(screen.getByLabelText('流利度 4 分'));
  fireEvent.click(screen.getByLabelText('清晰度 3 分'));
  fireEvent.change(screen.getByLabelText('自我观察（选填）'), {
    target: { value: '下次少停顿。' },
  });
}

beforeEach(() => {
  vi.mocked(startRecording).mockReset();
  vi.mocked(createAudioUrl).mockReset().mockReturnValue('blob:spoken-test');
  vi.mocked(releaseAudioUrl).mockReset();
  signIn('writer');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('天天口语练习流程', () => {
  it('records from a user gesture, labels the sample transcript, shows measured pace and saves the record', async () => {
    const backend = stateServer();
    const microphone = mockMicrophone();
    const view = render(<App />);

    await finishSpokenAttempt();
    expect(microphone.stop).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('练习录音回放')).toHaveAttribute('src', 'blob:spoken-test');
    expect(createAudioUrl).toHaveBeenCalledWith(expect.any(Blob));

    fireEvent.click(screen.getByRole('button', { name: /填入示例转写/ }));
    expect(screen.getByLabelText('你的口述文本（英文）')).toHaveValue(
      defaultTopic.sampleTranscript,
    );
    expect(screen.getByText(/当前文本为预设示例，没有经过语音识别/)).toBeInTheDocument();
    expect(screen.getByText(/语速 100 词\/分钟/)).toBeInTheDocument();
    expect(screen.getByText(/节奏适中/)).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('流利度 4 分'));
    fireEvent.click(screen.getByLabelText('清晰度 3 分'));
    fireEvent.change(screen.getByLabelText('自我观察（选填）'), {
      target: { value: '下次少停顿。' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存本次练习' }));

    expect(await screen.findByText('本次练习已保存')).toBeInTheDocument();
    expect(screen.getByText(/示例转写 · 自评 4\/3/)).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')?.data).toMatchObject({
      version: 1,
      records: [
        {
          topicId: 'self-intro',
          durationSec: 30,
          transcript: defaultTopic.sampleTranscript,
          transcriptSource: 'sample',
          audio: { captured: true, average: 0.12, peak: 0.4, samples: 300 },
          selfAssessment: { fluency: 4, clarity: 3, note: '下次少停顿。' },
        },
      ],
    });

    view.unmount();
    expect(releaseAudioUrl).toHaveBeenCalledWith('blob:spoken-test');
  });

  it('keeps silent audio usable and saves it with a clear warning', async () => {
    stateServer();
    mockMicrophone({ volume: { average: 0, peak: 0.001, samples: 300 } });
    render(<App />);

    await finishSpokenAttempt();
    expect(screen.getByText(/这次录音几乎没有检测到声音/)).toBeInTheDocument();

    fillSampleAndAssessment();
    fireEvent.click(screen.getByRole('button', { name: '保存本次练习' }));
    expect(await screen.findByText('本次练习已保存')).toBeInTheDocument();
  });

  it('recovers from a denied microphone by finishing a timer-only practice', async () => {
    const backend = stateServer();
    vi.mocked(startRecording).mockRejectedValue(
      new Error('麦克风权限被拒绝。可以改用不计麦克风的计时练习，时长与自评仍会保存。'),
    );
    const now = vi.spyOn(Date, 'now').mockReturnValue(5_000);
    render(<App />);

    await screen.findByRole('heading', { name: '选择主题' });
    fireEvent.click(screen.getByRole('button', { name: '开始录音' }));
    expect(await screen.findByText(/麦克风权限被拒绝/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '不用麦克风，计时练习' }));
    await screen.findByRole('button', { name: '结束计时' });
    now.mockReturnValue(35_000);
    fireEvent.click(screen.getByRole('button', { name: '结束计时' }));
    await screen.findByRole('button', { name: '保存本次练习' });
    expect(screen.getByText(/本次没有音频回放/)).toBeInTheDocument();

    fillSampleAndAssessment();
    fireEvent.click(screen.getByRole('button', { name: '保存本次练习' }));
    expect(await screen.findByText('本次练习已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')?.data).toMatchObject({
      records: [{ durationSec: 30, transcriptSource: 'sample', audio: null }],
    });
  });

  it('retains the transcript and assessment after a save failure and succeeds on retry', async () => {
    const backend = stateServer();
    mockMicrophone();
    render(<App />);

    await finishSpokenAttempt();
    fillSampleAndAssessment();
    backend.disconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存本次练习' }));
    expect(await screen.findByText('保存失败，请重试。')).toBeInTheDocument();
    expect(screen.getByLabelText('你的口述文本（英文）')).toHaveValue(
      defaultTopic.sampleTranscript,
    );
    expect(screen.getByLabelText('流利度 4 分')).toBeChecked();
    expect(backend.records.get('Bearer token-writer')).toBeUndefined();

    backend.reconnect();
    fireEvent.click(screen.getByRole('button', { name: '保存本次练习' }));
    expect(await screen.findByText('本次练习已保存')).toBeInTheDocument();
    expect(backend.records.get('Bearer token-writer')).toMatchObject({
      revision: 1,
      data: { records: [{ transcriptSource: 'sample' }] },
    });
  });
});
