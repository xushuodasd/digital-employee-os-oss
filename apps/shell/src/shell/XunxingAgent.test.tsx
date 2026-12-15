import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createHash, webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createManualRunIntent, type ManualRunIntentPlan } from '../agents/manualRunIntent';
import type {
  ApiCloudAgentPlan,
  ApiCloudAgentRun,
  ApiUser,
  ApiWorkspace,
  ApiXunxingConversation,
  ApiXunxingConversationSummary,
  ApiXunxingMessage,
} from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { useDesktopStore } from './desktopStore';
import XunxingAgent from './XunxingAgent';
import * as launcher from './launcher';

const user: ApiUser = {
  id: 'user-1',
  orgId: 'org-1',
  email: 'demo@deos.local',
  displayName: 'Demo Owner',
  roles: ['owner'],
};

const workspace: ApiWorkspace = {
  id: 'ws-personal',
  orgId: 'org-1',
  kind: 'personal',
  desiredState: 'stopped',
  observedState: 'stopped',
  generation: 1,
};

const dailyPlan: ApiCloudAgentPlan = {
  id: 'plan-brief',
  orgId: 'org-1',
  ownerId: 'user-1',
  workspaceId: 'ws-personal',
  skill: 'daily-brief',
  enabled: true,
  time: '09:00',
  timezone: 'Asia/Shanghai',
  spec: { topic: 'news' },
  nextRunAt: '2026-12-04T01:00:00Z',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

const csvPlan: ApiCloudAgentPlan = {
  ...dailyPlan,
  id: 'plan-csv',
  skill: 'csv-summary',
  spec: { sourcePath: '/data/bids.csv' },
  nextRunAt: undefined,
};

const succeededRun: ApiCloudAgentRun = {
  id: 'run-succeeded',
  orgId: 'org-1',
  ownerId: 'user-1',
  workspaceId: 'ws-personal',
  skill: 'daily-brief',
  trigger: 'manual',
  status: 'succeeded',
  spec: { topic: 'news' },
  result: { path: 'agent-runs/run-succeeded.md' },
  deliveryStatus: 'sent',
  attempts: 1,
  createdAt: '2026-12-02T01:00:00Z',
  startedAt: '2026-12-02T01:00:10Z',
  finishedAt: '2026-12-02T01:01:00Z',
  updatedAt: '2026-12-02T01:01:00Z',
};

const queuedRun: ApiCloudAgentRun = {
  ...succeededRun,
  id: 'run-queued',
  status: 'queued',
  result: undefined,
  deliveryStatus: '',
  attempts: 0,
  startedAt: undefined,
  finishedAt: undefined,
};

const conversationA: ApiXunxingConversation = {
  id: 'conv-a',
  title: '本周标讯与周报',
  messages: [
    {
      id: 'msg-a1',
      role: 'user',
      content: '帮我整理本周标讯。',
      createdAt: '2026-12-02T01:00:00Z',
    },
    {
      id: 'msg-a2',
      role: 'assistant',
      content: '已整理 12 条标讯。',
      createdAt: '2026-12-02T01:00:05Z',
      runId: 'run-a',
    },
  ],
  latestRun: { id: 'run-a', status: 'succeeded' },
};

const conversationB: ApiXunxingConversation = {
  id: 'conv-b',
  title: '风险提醒',
  messages: [
    {
      id: 'msg-b1',
      role: 'assistant',
      content: 'B 的内容',
      createdAt: '2026-12-02T02:00:00Z',
    },
  ],
  latestRun: { id: 'run-b', status: 'succeeded' },
};

const summaryA: ApiXunxingConversationSummary = {
  id: 'conv-a',
  title: '本周标讯与周报',
  updatedAt: '2026-12-02T01:00:05Z',
};

const summaryB: ApiXunxingConversationSummary = {
  id: 'conv-b',
  title: '风险提醒',
  updatedAt: '2026-12-02T02:00:00Z',
};

const linkedPrompt = '帮我整理本周标讯。';

function workspaceDirectoryItems(path: string) {
  if (path === '') {
    return [
      { name: 'projects', path: 'projects', isDir: true, size: 0 },
      { name: 'docs', path: 'docs', isDir: true, size: 0 },
      { name: 'notes.txt', path: 'notes.txt', isDir: false, size: 12 },
    ];
  }
  if (path === 'projects') {
    return [{ name: '账本', path: 'projects/账本', isDir: true, size: 0 }];
  }
  return [];
}

const linkedUserMessage: ApiXunxingMessage = {
  id: 'msg-linked-user',
  role: 'user',
  content: linkedPrompt,
  runId: 'run-failed',
  createdAt: '2026-12-02T01:00:00Z',
};

const failedReply: ApiXunxingMessage = {
  id: 'msg-linked-error',
  role: 'assistant',
  content: '本次运行失败。',
  runId: 'run-failed',
  createdAt: '2026-12-02T01:00:05Z',
};

function failedConversation(
  messages: ApiXunxingMessage[],
  latestRun: ApiXunxingConversation['latestRun'] = {
    id: 'run-failed',
    status: 'failed',
    error: '模型网关超时',
  },
): ApiXunxingConversation {
  return {
    id: 'conv-a',
    title: '本周标讯与周报',
    messages,
    latestRun,
  };
}

const engineCompletion: ApiXunxingMessage = {
  id: 'msg-engine-complete',
  role: 'assistant',
  runId: 'run-engine',
  content: '七曜AI引擎已生成并校验应用草稿。可以到 WebOS 的「我的应用」预览并添加。',
  createdAt: '2026-12-03T14:07:00Z',
};

function engineReceipt(tool: string, content: string, id = tool): ApiXunxingMessage {
  return { ...engineCompletion, id, role: 'tool', tool, content };
}

const engineValidation = engineReceipt(
  'validate_candidate',
  '七曜AI引擎已从工作区读回并校验通过。',
);

type Call = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
};

type ServerOptions = {
  summaries?: ApiXunxingConversationSummary[];
  archived?: ApiXunxingConversationSummary[];
  details?: Record<string, ApiXunxingConversation>;
  plans?: ApiCloudAgentPlan[];
  runs?: ApiCloudAgentRun[];
  onDetail?: (
    id: string,
    count: number,
  ) => ApiXunxingConversation | undefined | Promise<ApiXunxingConversation | undefined>;
  onPostConversation?: (call: Call) => Response | Promise<Response>;
  onPostMessage?: (id: string, call: Call) => Response | Promise<Response>;
  onPostAppBuild?: (call: Call) => Response | Promise<Response>;
  onPostRun?: (call: Call) => Response | Promise<Response>;
  onContent?: (call: Call) => Response | Promise<Response>;
  onUpload?: (call: Call) => Response | Promise<Response>;
  onPatchConversation?: (id: string, call: Call) => Response | Promise<Response>;
  onDeleteConversation?: (id: string, call: Call) => Response | Promise<Response>;
};

function reply(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
    blob: async () => new Blob([typeof body === 'string' ? body : JSON.stringify(body)]),
  } as Response;
}

function installFetch(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    };
    calls.push(call);
    return handler(call);
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

function xunxingServer(options: ServerOptions = {}) {
  const detailCounts = new Map<string, number>();
  const calls: Call[] = [];

  const handler = async (call: Call): Promise<Response> => {
    calls.push(call);

    if (call.method === 'POST' && call.url.endsWith('/workspaces')) {
      return reply(workspace);
    }

    if (call.method === 'GET' && call.url.includes('/files?path=')) {
      const path = new URL(call.url, 'http://localhost').searchParams.get('path') ?? '';
      return reply({ items: workspaceDirectoryItems(path) });
    }

    if (call.method === 'POST' && call.url.includes('/files/mkdir')) {
      return reply(undefined, 204);
    }

    if (call.method === 'GET' && /\/agent\/conversations(\?[^/]*)?$/.test(call.url)) {
      return reply({
        items: /status=archived/.test(call.url)
          ? (options.archived ?? [])
          : (options.summaries ?? []),
      });
    }

    const detailPathMatch = call.url.match(/\/agent\/conversations\/([^/?]+)$/);
    if (call.method === 'PATCH' && detailPathMatch) {
      const id = decodeURIComponent(detailPathMatch[1] ?? '');
      return options.onPatchConversation?.(id, call) ?? reply(undefined, 204);
    }

    if (call.method === 'DELETE' && detailPathMatch) {
      const id = decodeURIComponent(detailPathMatch[1] ?? '');
      return options.onDeleteConversation?.(id, call) ?? reply(undefined, 204);
    }

    if (call.method === 'GET' && call.url.includes('/content?path=')) {
      return options.onContent?.(call) ?? reply('# 每日简报\n\n本周共整理 12 条标讯。');
    }
    if (call.method === 'PUT' && call.url.includes('/content?path=')) {
      return options.onUpload?.(call) ?? reply(undefined, 204);
    }

    const messageMatch = call.url.match(/\/agent\/conversations\/([^/?]+)\/messages$/);
    if (call.method === 'POST' && messageMatch) {
      const id = decodeURIComponent(messageMatch[1] ?? '');
      return (
        options.onPostMessage?.(id, call) ??
        reply({ conversationId: id, runId: 'run-followup' }, 202)
      );
    }

    if (call.method === 'POST' && /\/personal-app-builds$/.test(call.url)) {
      return (
        options.onPostAppBuild?.(call) ??
        reply({ conversationId: 'conv-app', runId: 'run-app', appId: 'app-1' }, 202)
      );
    }

    if (call.method === 'POST' && /\/agent\/conversations$/.test(call.url)) {
      return (
        options.onPostConversation?.(call) ??
        reply({ conversationId: 'conv-new', runId: 'run-new' }, 202)
      );
    }

    const detailMatch = call.url.match(/\/agent\/conversations\/([^/?]+)$/);
    if (call.method === 'GET' && detailMatch) {
      const id = decodeURIComponent(detailMatch[1] ?? '');
      const count = (detailCounts.get(id) ?? 0) + 1;
      detailCounts.set(id, count);
      const dynamic = await options.onDetail?.(id, count);
      const conversation = dynamic ?? options.details?.[id];
      return conversation
        ? reply(conversation)
        : reply({ code: 'NOT_FOUND', message: 'not found' }, 404);
    }

    if (call.method === 'GET' && call.url.endsWith('/agent/plans')) {
      return reply({ items: options.plans ?? [] });
    }

    if (call.method === 'POST' && call.url.endsWith('/agent/runs')) {
      return options.onPostRun?.(call) ?? reply({ code: 'NOT_FOUND', message: 'not found' }, 404);
    }

    if (call.method === 'GET' && call.url.includes('/agent/runs?')) {
      return reply({ items: options.runs ?? [] });
    }

    return reply({ code: 'NOT_FOUND', message: 'not found' }, 404);
  };

  return { calls, handler };
}

function planServer(options: ServerOptions = {}) {
  const receipt = engineReceipt('list_plans_and_runs', '已读取当前工作区的计划与运行。');
  return xunxingServer({
    ...options,
    summaries: [summaryA],
    details: { 'conv-a': { ...conversationA, messages: [...conversationA.messages, receipt] } },
  });
}

function openBuilderFromMyApps() {
  act(() => useDesktopStore.getState().openXunxingBuilder());
}

async function seedManualIntent(skill: 'daily-brief' | 'csv-summary', plan: ManualRunIntentPlan) {
  const result = await createManualRunIntent({
    orgId: 'org-1',
    userId: 'user-1',
    workspaceId: 'ws-personal',
    skill,
  }).begin(plan);
  if (!result.ok) throw new Error(result.message);
  return result.intent;
}

function storedIntentKey(): string | null {
  const key = sessionStorage.key(0);
  if (key === null) return null;
  const raw = sessionStorage.getItem(key);
  if (!raw) return null;
  return (JSON.parse(raw) as { idempotencyKey?: string }).idempotencyKey ?? null;
}

function manualRunReceipt(call: Call, patch: Partial<ApiCloudAgentRun> = {}): ApiCloudAgentRun {
  return { ...queuedRun, clientKey: call.headers['Idempotency-Key'], ...patch };
}

beforeEach(() => {
  sessionStorage.clear();
  if (!globalThis.crypto?.subtle || typeof globalThis.crypto.randomUUID !== 'function') {
    vi.stubGlobal('crypto', webcrypto);
  }
  useSessionStore.setState({
    status: 'signedIn',
    token: 'token-1',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    user,
  });
});

afterEach(() => {
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('XunxingAgent', () => {
  it('prepares a fresh example without posting or displacing an unsent draft', async () => {
    const { handler, calls } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': conversationA },
    });
    installFetch(handler);
    useDesktopStore.setState({ xunxingExample: { text: '演示报名册', build: true } });
    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });
    await waitFor(() => expect(composer).toHaveValue('演示报名册'));
    expect(screen.getByRole('group', { name: '制作个人应用' })).toBeVisible();
    fireEvent.change(composer, { target: { value: '保留草稿' } });
    act(() => useDesktopStore.setState({ xunxingExample: { text: '活动简报', build: false } }));
    expect(await screen.findByText(/已保留当前会话/)).toBeVisible();
    expect(composer).toHaveValue('保留草稿');
    expect(useDesktopStore.getState().xunxingExample).toBeNull();
    fireEvent.change(composer, { target: { value: '' } });
    act(() => useDesktopStore.setState({ xunxingExample: { text: '活动简报', build: false } }));
    await waitFor(() => expect(composer).toHaveValue('活动简报'));
    expect(screen.queryByRole('group', { name: '制作个人应用' })).not.toBeInTheDocument();
    // Opening Xunxing only resolves the workspace. No message or build is submitted.
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.url)).toEqual([
      '/v1/orgs/org-1/workspaces',
    ]);
  });

  it('shows actual engine receipts and opens My Apps from the verified completion', async () => {
    const openApp = vi.spyOn(useDesktopStore.getState(), 'openApp').mockImplementation(() => {});
    const { handler, calls } = xunxingServer({
      summaries: [summaryA],
      details: {
        'conv-a': {
          ...conversationA,
          messages: [
            engineReceipt('read_candidate', '七曜AI引擎检查了工作区，当前运行尚无草稿。'),
            engineReceipt('validate_candidate', '七曜AI引擎校验失败，已返回修正提示。', 'failed'),
            engineReceipt('write_candidate', '七曜AI引擎已写入工作草稿。'),
            engineValidation,
            engineCompletion,
          ],
          latestRun: { id: 'run-engine', status: 'succeeded' },
        },
      },
    });
    installFetch(handler);

    render(<XunxingAgent />);

    const activity = await screen.findByText('执行记录（4）');
    expect(screen.getByText('工作区还没有草稿')).not.toBeVisible();
    expect(screen.getByRole('button', { name: '打开我的应用' })).toBeVisible();
    fireEvent.click(activity);
    expect(screen.getByText('工作区还没有草稿')).toBeVisible();
    expect(screen.getByText('读取草稿')).toBeVisible();
    expect(screen.getByText('已保存到 Linux 工作区')).toBeVisible();
    expect(screen.getByText('校验失败，已返回修正提示').closest('[data-tone]')).toHaveAttribute(
      'data-tone',
      'warning',
    );
    expect(screen.getByText('已读回草稿，校验通过')).toBeVisible();
    expect(screen.queryByRole('button', { name: '工具 · read_candidate' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '打开我的应用' }));
    expect(openApp).toHaveBeenCalledWith('system-personal-apps');
    expect(calls.some((call) => call.url.endsWith('/personal-app-builds'))).toBe(false);
  });

  it.each([
    ['another run', [{ ...engineValidation, runId: 'run-other' }]],
    [
      'an unverified rewrite',
      [engineValidation, engineReceipt('write_candidate', '七曜AI引擎已写入工作草稿。')],
    ],
  ])('does not advertise an engine result after %s', async (_scenario, receipts) => {
    const { handler } = xunxingServer({
      summaries: [summaryA],
      details: {
        'conv-a': {
          ...conversationA,
          messages: [...receipts, engineCompletion],
          latestRun: { id: 'run-engine', status: 'succeeded' },
        },
      },
    });
    installFetch(handler);

    render(<XunxingAgent />);

    expect(await screen.findByText(engineCompletion.content)).toBeVisible();
    expect(screen.queryByRole('button', { name: '打开我的应用' })).not.toBeInTheDocument();
  });

  it.each([
    ['passed program check', false],
    ['program rewrite after checking', true],
  ])(
    'opens My Apps only for the current checked program after %s',
    async (_scenario, rewritten) => {
      const completion = {
        ...engineCompletion,
        content: '七曜AI引擎已在 Linux 启动并检查程序。可以到 WebOS 的「我的应用」预览并添加。',
      };
      const check = engineReceipt(
        'check_program',
        '七曜AI引擎已在隔离 Linux 容器中启动程序，健康检查和首页均通过。',
      );
      const messages = rewritten
        ? [
            check,
            engineReceipt('write_program_file', '七曜AI引擎已写入程序候选的源文件。'),
            completion,
          ]
        : [check, completion];
      const { handler } = xunxingServer({
        summaries: [summaryA],
        details: {
          'conv-a': {
            ...conversationA,
            messages,
            latestRun: { id: 'run-engine', status: 'succeeded' },
          },
        },
      });
      installFetch(handler);

      render(<XunxingAgent />);

      fireEvent.click(await screen.findByText(/^执行记录（/));
      expect(screen.getByText('已启动 Linux 容器，健康接口和首页通过')).toBeVisible();
      if (rewritten) {
        expect(screen.queryByRole('button', { name: '打开我的应用' })).not.toBeInTheDocument();
      } else {
        expect(screen.getByText('程序启动检查通过，可以预览')).toBeVisible();
        expect(screen.getByRole('button', { name: '打开我的应用' })).toBeVisible();
      }
    },
  );

  it('opens only the build submitted from the current conversation and leaves history manual', async () => {
    const openApp = vi.spyOn(useDesktopStore.getState(), 'openApp').mockImplementation(() => {});
    const appId = 'personal-app-1';
    const buildId = 'conv-build';
    const checked = (runId: string) => [
      {
        ...engineReceipt(
          'check_program',
          '七曜AI引擎已在隔离 Linux 容器中启动程序，健康检查和首页均通过。',
          `checked-${runId}`,
        ),
        runId,
      },
      {
        ...engineCompletion,
        id: `completed-${runId}`,
        runId,
        content:
          '七曜AI引擎已在 Linux 启动并检查程序。可以到 WebOS 的「我的应用」预览并添加。原版继续可用，确认后才切换版本。' +
          (runId === 'run-existing'
            ? ''
            : '网页候选使用独立数据，无法查看旧记录。旧记录仍可通过原版查看，切换后可回退。'),
      },
    ];
    let latest = 'run-existing';
    const details = () => ({
      ...conversationA,
      id: buildId,
      title: '本地看板',
      appId,
      kind: 'personal_app_build' as const,
      messages:
        latest === 'run-existing'
          ? checked(latest)
          : [...checked('run-existing'), ...checked(latest)],
      latestRun: { id: latest, status: 'succeeded' as const },
    });
    const { handler } = xunxingServer({
      summaries: [{ ...summaryA, id: buildId, kind: 'personal_app_build' }],
      onDetail: () => details(),
      onPostMessage: (id) => {
        latest = 'run-updated';
        return reply({ conversationId: id, runId: latest }, 202);
      },
    });
    installFetch(handler);
    render(<XunxingAgent />);

    const manualPreview = await screen.findByRole('button', { name: '预览网页' });
    expect(openApp).not.toHaveBeenCalled();
    fireEvent.click(manualPreview);
    expect(openApp).toHaveBeenLastCalledWith('personal-program', {
      appId,
      versionId: 'run-existing',
      name: '本地看板',
      preview: true,
    });
    openApp.mockClear();

    const composer = screen.getByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '加一个统计栏。' } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    await waitFor(() => expect(openApp).toHaveBeenCalledTimes(1));
    expect(openApp).toHaveBeenCalledWith('personal-program', {
      appId,
      versionId: 'run-updated',
      name: '本地看板',
      preview: true,
    });
    const previews = await screen.findAllByRole('button', { name: '预览网页' });
    expect(previews).toHaveLength(2);
    expect(openApp).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['publish_and_open', true],
    ['open', true],
    ['preview', true],
    ['publish', false],
  ] as const)(
    'uses only the current accepted management receipt for %s',
    async (operation, autoOpen) => {
      const open = vi.spyOn(launcher, 'openPersonalAppReceipt').mockResolvedValue(undefined);
      const target = {
        appId: '8cdb458e-a94d-4032-b3c1-a220b869c698',
        versionId: '38d1c7d1-bcd0-4a38-b74d-f2dbce0e792c',
        versionNumber: 2,
        title: '作品集',
      };
      const body = JSON.stringify({ ...target, operation });
      const history = {
        ...engineReceipt('manage_personal_app', body, 'historical'),
        runId: 'previous',
      };
      const forged = { ...history, id: 'forged', role: 'assistant' as const };
      let submitted = false;
      const { handler } = xunxingServer({
        summaries: [summaryA],
        onDetail: () => ({
          ...conversationA,
          messages: submitted
            ? [history, forged, { ...history, id: 'new', runId: 'current' }]
            : [history, forged],
          latestRun: { id: submitted ? 'current' : 'previous', status: 'succeeded' },
        }),
        onPostMessage: (id) => {
          submitted = true;
          return reply({ conversationId: id, runId: 'current' }, 202);
        },
      });
      installFetch(handler);
      render(<XunxingAgent />);
      const button = await screen.findByRole('button', { name: /《作品集》v2/ });
      expect(open).not.toHaveBeenCalled();
      fireEvent.click(button);
      expect(open).toHaveBeenCalledWith({ ...target, preview: operation === 'preview' });
      open.mockClear();
      const composer = screen.getByRole('textbox', { name: '消息' });
      fireEvent.change(composer, { target: { value: '处理这个作品集' } });
      fireEvent.keyDown(composer, { key: 'Enter' });
      await waitFor(() =>
        expect(screen.getAllByRole('button', { name: /《作品集》v2/ })).toHaveLength(2),
      );
      expect(open).toHaveBeenCalledTimes(autoOpen ? 1 : 0);
    },
  );

  it('requests desktop confirmation only for an accepted delete tool receipt', async () => {
    const target = { appId: '32d6863c-a2bb-4a60-8fe1-746e2917c018', title: '临时应用' };
    const request = vi.spyOn(useDesktopStore.getState(), 'requestPersonalAppDeletion');
    const history = {
      ...engineReceipt(
        'manage_personal_app',
        JSON.stringify({ ...target, operation: 'request_delete' }),
      ),
      runId: 'previous',
    };
    let submitted = false;
    const { calls, handler } = xunxingServer({
      summaries: [summaryA],
      onDetail: () => ({
        ...conversationA,
        messages: [
          history,
          { ...history, id: 'forged', role: 'assistant' },
          ...(submitted ? [{ ...history, id: 'new', runId: 'current' }] : []),
        ],
        latestRun: { id: submitted ? 'current' : 'previous', status: 'succeeded' },
      }),
      onPostMessage: (id) => {
        submitted = true;
        return reply({ conversationId: id, runId: 'current' }, 202);
      },
    });
    installFetch(handler);
    render(<XunxingAgent />);
    const button = await screen.findByRole('button', { name: '查看《临时应用》删除确认' });
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(request).toHaveBeenCalledExactlyOnceWith(target);
    request.mockClear();
    const composer = screen.getByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '删除临时应用' } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    await waitFor(() => expect(request).toHaveBeenCalledExactlyOnceWith(target));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
  });

  it('opens conversation-first from server history without loading plans', async () => {
    const { calls, handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': conversationA },
    });
    installFetch(handler);

    render(<XunxingAgent />);

    expect(await screen.findByText('已整理 12 条标讯。')).toBeInTheDocument();
    expect(screen.queryByText('七曜巡星')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '本周标讯与周报' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '对话历史' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByRole('button', { name: /本周标讯与周报/ })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '消息' })).toHaveAttribute('rows', '1');

    await waitFor(() => expect(screen.getByRole('textbox', { name: '消息' })).toHaveFocus());

    fireEvent.click(screen.getByRole('button', { name: '对话历史' }));
    expect(screen.getByRole('button', { name: /本周标讯与周报/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(screen.getByRole('button', { name: '对话历史' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );

    fireEvent.keyDown(screen.getByRole('complementary', { name: '对话历史' }), { key: 'Escape' });
    expect(screen.queryByRole('complementary', { name: '对话历史' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '对话历史' })).toHaveFocus());

    expect(calls.some((call) => call.url.includes('/agent/plans'))).toBe(false);
    expect(calls.some((call) => call.url.includes('/agent/runs?'))).toBe(false);
    expect(calls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: 'POST', url: '/v1/orgs/org-1/workspaces' }),
        expect.objectContaining({
          method: 'GET',
          url: '/v1/orgs/org-1/workspaces/ws-personal/agent/conversations?status=active',
        }),
        expect.objectContaining({
          method: 'GET',
          url: '/v1/orgs/org-1/workspaces/ws-personal/agent/conversations/conv-a',
        }),
      ]),
    );
  });

  it('focuses the selected history item when it is not the first', async () => {
    const { handler } = xunxingServer({
      summaries: [summaryA, summaryB],
      details: { 'conv-a': conversationA, 'conv-b': conversationB },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    expect(await screen.findByText('已整理 12 条标讯。')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '对话历史' }));
    fireEvent.click(await screen.findByRole('button', { name: /风险提醒/ }));
    expect(await screen.findByText('B 的内容')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '对话历史' }));
    const activeItem = await screen.findByRole('button', { name: /风险提醒/ });
    expect(activeItem).toHaveAttribute('aria-current', 'true');
    await waitFor(() => expect(activeItem).toHaveFocus());
  });

  it('keeps the selected conversation and unsent draft across token renewal', async () => {
    const { handler, calls } = xunxingServer({
      summaries: [summaryA, summaryB],
      details: { 'conv-a': conversationA, 'conv-b': conversationB },
    });
    installFetch(handler);
    render(<XunxingAgent />);
    expect(await screen.findByText('已整理 12 条标讯。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '对话历史' }));
    fireEvent.click(await screen.findByRole('button', { name: /风险提醒/ }));
    expect(await screen.findByText('B 的内容')).toBeInTheDocument();
    const composer = screen.getByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '留在这条会话里的草稿' } });

    act(() => useSessionStore.setState({ token: 'fresh-token' }));

    expect(screen.getByRole('textbox', { name: '消息' })).toBe(composer);
    expect(composer).toHaveValue('留在这条会话里的草稿');
    expect(screen.getByText('B 的内容')).toBeInTheDocument();
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          method: 'GET',
          url: expect.stringMatching(/\/conversations\/conv-b$/),
          headers: expect.objectContaining({ Authorization: 'Bearer fresh-token' }),
        }),
      ),
    );
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
  });

  it('recovers an initial workspace authorization race using the renewed token', async () => {
    let finish!: (response: Response) => void;
    const { handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': conversationA },
    });
    const calls = installFetch((call) =>
      call.method === 'POST' &&
      call.url.endsWith('/workspaces') &&
      call.headers.Authorization === 'Bearer token-1'
        ? new Promise((resolve) => (finish = resolve))
        : handler(call),
    );
    render(<XunxingAgent />);
    await waitFor(() => expect(finish).toBeTypeOf('function'));

    await act(async () => {
      useSessionStore.setState({ token: 'fresh-token' });
      finish(reply({ code: 'UNAUTHENTICATED' }, 401));
    });

    expect(await screen.findByText('已整理 12 条标讯。')).toBeInTheDocument();
    expect(
      calls.filter((call) => call.method === 'POST').map((call) => call.headers.Authorization),
    ).toEqual(['Bearer token-1', 'Bearer fresh-token']);
  });

  it('requires a manual retry for a message rejected during credential rotation', async () => {
    let rejectFirst!: (response: Response) => void;
    let sent = 0;
    const { calls, handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': conversationA },
      onPostMessage: (id) =>
        ++sent === 1
          ? new Promise((resolve) => (rejectFirst = resolve))
          : reply({ conversationId: id, runId: 'run-followup' }, 202),
    });
    installFetch(handler);
    render(<XunxingAgent />);
    expect(await screen.findByText('已整理 12 条标讯。')).toBeInTheDocument();
    const composer = screen.getByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '原始跟进消息' } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));
    await waitFor(() => expect(rejectFirst).toBeTypeOf('function'));

    await act(async () => {
      useSessionStore.setState({ token: 'fresh-token' });
      rejectFirst(reply({ code: 'UNAUTHENTICATED' }, 401));
    });

    expect(composer).toHaveValue('原始跟进消息');
    expect(sent).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));
    await waitFor(() => expect(sent).toBe(2));
    const messages = calls.filter(
      (call) => call.method === 'POST' && call.url.endsWith('/messages'),
    );
    expect(messages[1]?.headers.Authorization).toBe('Bearer fresh-token');
    expect(messages[1]?.headers['Idempotency-Key']).toBe(messages[0]?.headers['Idempotency-Key']);
  });

  it('isolates the covered thread only while the drawer overlays a narrow app', async () => {
    class TestResizeObserver {
      static notify: ResizeObserverCallback | null = null;
      constructor(callback: ResizeObserverCallback) {
        TestResizeObserver.notify = callback;
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal('ResizeObserver', TestResizeObserver);

    const { handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': conversationA },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    expect(await screen.findByText('已整理 12 条标讯。')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '对话历史' }));
    const thread = screen.getByRole('region', { name: '当前对话' });
    expect(thread).not.toHaveAttribute('inert');

    act(() => {
      TestResizeObserver.notify?.(
        [{ contentRect: { width: 640 } } as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    });
    expect(thread).toHaveAttribute('inert');

    act(() => {
      TestResizeObserver.notify?.(
        [{ contentRect: { width: 900 } } as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    });
    expect(thread).not.toHaveAttribute('inert');
  });

  it('keeps the sidebar visible on wide windows after the drawer was closed', async () => {
    class TestResizeObserver {
      static notify: ResizeObserverCallback | null = null;
      constructor(callback: ResizeObserverCallback) {
        TestResizeObserver.notify = callback;
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal('ResizeObserver', TestResizeObserver);

    const { handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': conversationA },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    expect(await screen.findByText('已整理 12 条标讯。')).toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: '对话历史' })).not.toBeInTheDocument();

    // Closing the narrow drawer locks the stored preference to false.
    fireEvent.click(screen.getByRole('button', { name: '对话历史' }));
    fireEvent.click(screen.getByRole('button', { name: '关闭对话历史' }));
    expect(screen.queryByRole('complementary', { name: '对话历史' })).not.toBeInTheDocument();

    act(() => {
      TestResizeObserver.notify?.(
        [{ contentRect: { width: 900 } } as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    });

    expect(screen.getByRole('complementary', { name: '对话历史' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '对话历史' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /本周标讯与周报/ })).toBeInTheDocument();

    act(() => {
      TestResizeObserver.notify?.(
        [{ contentRect: { width: 640 } } as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    });

    expect(screen.queryByRole('complementary', { name: '对话历史' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '对话历史' })).toBeInTheDocument();
  });

  it('closes the history drawer from its close button and returns focus', async () => {
    const { handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': conversationA },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    expect(await screen.findByText('已整理 12 条标讯。')).toBeInTheDocument();

    const toggle = screen.getByRole('button', { name: '对话历史' });
    fireEvent.click(toggle);
    expect(await screen.findByRole('complementary', { name: '对话历史' })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /本周标讯与周报/ })).toHaveFocus(),
    );

    fireEvent.click(screen.getByRole('button', { name: '关闭对话历史' }));
    expect(screen.queryByRole('complementary', { name: '对话历史' })).not.toBeInTheDocument();
    await waitFor(() => expect(toggle).toHaveFocus());
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('archives a conversation and lists it under the archived section', async () => {
    let activeItems: ApiXunxingConversationSummary[] = [summaryA];
    let archivedItems: ApiXunxingConversationSummary[] = [];
    const base = xunxingServer({ details: { 'conv-a': conversationA } });
    installFetch((call) => {
      if (call.method === 'GET' && /\/agent\/conversations\?status=/.test(call.url)) {
        return reply({
          items: /status=archived/.test(call.url) ? archivedItems : activeItems,
        });
      }
      if (call.method === 'PATCH' && call.url.endsWith('/agent/conversations/conv-a')) {
        activeItems = [];
        archivedItems = [{ ...summaryA, archivedAt: '2026-12-07T04:00:00Z' }];
        return reply(undefined, 204);
      }
      return base.handler(call);
    });

    render(<XunxingAgent />);
    expect(await screen.findByText('已整理 12 条标讯。')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '对话历史' }));
    fireEvent.click(screen.getByRole('button', { name: '会话操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '归档' }));

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /本周标讯与周报/ })).not.toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole('button', { name: /已归档/ }));
    expect(await screen.findByRole('button', { name: /本周标讯与周报/ })).toBeInTheDocument();
  });

  it('deletes a conversation only after the inline confirmation', async () => {
    let activeItems: ApiXunxingConversationSummary[] = [summaryA, summaryB];
    const base = xunxingServer({
      details: { 'conv-a': conversationA, 'conv-b': conversationB },
    });
    installFetch((call) => {
      if (call.method === 'GET' && /\/agent\/conversations\?status=/.test(call.url)) {
        return reply({ items: activeItems });
      }
      if (call.method === 'DELETE' && call.url.endsWith('/agent/conversations/conv-b')) {
        activeItems = [summaryA];
        return reply(undefined, 204);
      }
      return base.handler(call);
    });

    render(<XunxingAgent />);
    expect(await screen.findByText('已整理 12 条标讯。')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '对话历史' }));
    const row = screen.getByText('风险提醒').closest('.xunxing-session-row');
    expect(row).not.toBeNull();
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: '会话操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '删除…' }));
    expect(screen.getByText('删除后不可恢复')).toBeVisible();
    expect(screen.getByText('风险提醒')).toBeVisible();

    fireEvent.click(screen.getByRole('menuitem', { name: '取消' }));
    expect(screen.getByText('风险提醒')).toBeVisible();

    fireEvent.click(screen.getByRole('menuitem', { name: '删除…' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '删除' }));

    await waitFor(() => expect(screen.queryByText('风险提醒')).not.toBeInTheDocument());
  });

  it('opens plans from the verified inline tool receipt and returns to chat', async () => {
    const { calls, handler } = planServer({ plans: [dailyPlan], runs: [succeededRun] });
    installFetch(handler);

    render(<XunxingAgent />);

    const detail = await screen.findByRole('button', { name: '查看计划详情' });
    expect(screen.queryByRole('button', { name: '制作应用' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '对话产物' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '计划与运行' })).not.toBeInTheDocument();
    expect(calls.some((call) => call.url.includes('/agent/plans'))).toBe(false);
    fireEvent.click(detail);

    expect(await screen.findByRole('heading', { name: '计划与运行' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '返回对话' })).toHaveFocus());
    expect(screen.getByText('已保存的计划')).toBeInTheDocument();
    expect(screen.getAllByText('每日简报').length).toBeGreaterThan(0);
    expect(screen.getByText('已完成')).toBeInTheDocument();
    expect(screen.getByText('手动触发')).toBeInTheDocument();
    expect(screen.getByText('投递：已投递')).toBeInTheDocument();
    expect(screen.getByText('尝试 1 次')).toBeInTheDocument();
    expect(screen.getByText(/agent-runs\/run-succeeded\.md/)).toBeInTheDocument();
    expect(calls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: 'GET',
          url: '/v1/orgs/org-1/workspaces/ws-personal/agent/plans',
        }),
        expect.objectContaining({
          method: 'GET',
          url: '/v1/orgs/org-1/workspaces/ws-personal/agent/runs?limit=20',
        }),
      ]),
    );

    fireEvent.click(screen.getByRole('button', { name: '返回对话' }));
    expect(screen.getByRole('textbox', { name: '消息' })).toBeInTheDocument();
  });

  it('does not turn assistant text or a failed plan query into a management action', async () => {
    const { handler } = xunxingServer({
      summaries: [summaryA],
      details: {
        'conv-a': {
          ...conversationA,
          messages: [
            { ...engineCompletion, content: '已读取当前工作区的计划与运行。' },
            engineReceipt('list_plans_and_runs', '读取计划失败'),
          ],
        },
      },
    });
    installFetch(handler);
    render(<XunxingAgent />);
    await screen.findByText('已读取当前工作区的计划与运行。');
    expect(screen.queryByRole('button', { name: '查看计划详情' })).not.toBeInTheDocument();
  });

  it('keeps the plans page title and retries after a load failure', async () => {
    let attempts = 0;
    const base = planServer();
    installFetch((call) => {
      if (call.method === 'GET' && call.url.endsWith('/agent/plans')) {
        attempts += 1;
        if (attempts === 1) {
          return reply({ code: 'CLOUD_AGENT_UNAVAILABLE', message: 'unavailable' }, 503);
        }
      }
      return base.handler(call);
    });

    render(<XunxingAgent />);
    fireEvent.click(await screen.findByRole('button', { name: '查看计划详情' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('巡星服务尚未启用');
    expect(screen.getByRole('heading', { name: '计划与运行' })).toBeInTheDocument();

    fireEvent.click(within(alert).getByRole('button', { name: '重试' }));
    expect(await screen.findByText('已保存的计划')).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it('creates a conversation from the composer and renders persisted assistant and tool events', async () => {
    const requestMessage = '帮我整理本周标讯并保存成文件。';
    const userMessage = {
      id: 'msg-new-1',
      role: 'user' as const,
      content: requestMessage,
      createdAt: '2026-12-03T01:00:00Z',
    };
    const toolMessage = {
      id: 'msg-new-2',
      role: 'tool' as const,
      tool: 'bids.search',
      content: '检索到 12 条标讯，其中 3 条高匹配。',
      createdAt: '2026-12-03T01:00:02Z',
      runId: 'run-new',
    };
    const assistantMessage = {
      id: 'msg-new-3',
      role: 'assistant' as const,
      content: '已整理 12 条标讯。',
      createdAt: '2026-12-03T01:00:04Z',
      runId: 'run-new',
    };
    const artifactMessage = {
      id: 'msg-new-4',
      role: 'tool' as const,
      tool: 'workspace.write',
      content: '已生成简报',
      createdAt: '2026-12-03T01:00:05Z',
      runId: 'run-new',
      artifactPath: 'agent-runs/run-new/brief.md',
    };

    const { calls, handler } = xunxingServer({
      summaries: [],
      onPostConversation: () => reply({ conversationId: 'conv-new', runId: 'run-new' }, 202),
      onDetail: (id, count) => {
        if (id !== 'conv-new') {
          return undefined;
        }
        if (count === 1) {
          return {
            id,
            title: '整理本周标讯',
            messages: [userMessage],
            latestRun: { id: 'run-new', status: 'running' },
          };
        }
        return {
          id,
          title: '整理本周标讯',
          messages: [userMessage, toolMessage, assistantMessage, artifactMessage],
          latestRun: { id: 'run-new', status: 'succeeded' },
        };
      },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });
    expect(screen.getByRole('heading', { name: '新对话' })).toBeInTheDocument();
    fireEvent.change(composer, { target: { value: requestMessage } });
    fireEvent.keyDown(composer, { key: 'Enter' });

    expect(await screen.findByText('巡星正在处理这条消息…')).toBeInTheDocument();
    expect(
      await screen.findByText('已整理 12 条标讯。', {}, { timeout: 4000 }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByText('执行记录（1）'));
    const bidsTool = screen.getByRole('button', { name: '工具 · bids.search' });
    expect(bidsTool).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('检索到 12 条标讯，其中 3 条高匹配。')).not.toBeInTheDocument();
    expect(screen.queryByText('已生成简报')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '打开产物 brief.md' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '下载产物 brief.md' })).toBeInTheDocument();

    fireEvent.click(bidsTool);
    expect(bidsTool).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('检索到 12 条标讯，其中 3 条高匹配。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '工具 · workspace.write' }));
    expect(screen.getByText('已生成简报')).toBeInTheDocument();
    expect(screen.queryByText('巡星正在处理这条消息…')).not.toBeInTheDocument();

    const post = calls.find(
      (call) => call.method === 'POST' && call.url.endsWith('/agent/conversations'),
    );
    expect(post).toMatchObject({ body: { message: requestMessage } });
    const key = post?.headers['Idempotency-Key'] ?? '';
    expect(key.trim()).toBe(key);
    expect(key.length).toBeGreaterThan(0);
    expect(key.length).toBeLessThanOrEqual(128);
  });

  it('shows the personal app project label and disables the directory control', async () => {
    const { handler } = xunxingServer({
      summaries: [{ ...summaryA, kind: 'personal_app_build' }],
      details: {
        'conv-a': { ...conversationA, kind: 'personal_app_build', directory: '' },
      },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    expect(await screen.findByText('已整理 12 条标讯。')).toBeInTheDocument();

    const chip = screen.getByRole('button', { name: '个人应用项目' });
    expect(chip).toBeDisabled();
  });

  it('mints a new idempotency key after the new-session directory changes', async () => {
    let posts = 0;
    const { calls, handler } = xunxingServer({
      summaries: [],
      onPostConversation: () => {
        posts += 1;
        return posts === 1
          ? reply({ code: 'BAD_GATEWAY', message: 'upstream' }, 502)
          : reply({ conversationId: 'conv-new', runId: 'run-new' }, 202);
      },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '整理账本。' } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));
    await screen.findByRole('button', { name: '重试发送' });

    fireEvent.click(screen.getByRole('button', { name: '工作目录：工作区根目录' }));
    const dialog = await screen.findByRole('dialog', { name: '选择工作目录' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'projects' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: '账本' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '选择当前目录' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '选择工作目录' })).not.toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole('button', { name: '重试发送' }));
    await waitFor(() => expect(posts).toBe(2));

    const postsToCreate = calls.filter(
      (call) => call.method === 'POST' && call.url.endsWith('/agent/conversations'),
    );
    expect(postsToCreate).toHaveLength(2);
    const keys = postsToCreate.map((call) => call.headers['Idempotency-Key']);
    expect(keys[1]).not.toBe(keys[0]);
    expect(postsToCreate[1]?.body).toEqual({
      message: '整理账本。',
      directory: 'projects/账本',
    });
  });

  it('binds a new conversation to the directory chosen in the picker', async () => {
    const { calls, handler } = xunxingServer({ summaries: [] });
    installFetch(handler);

    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });

    fireEvent.click(screen.getByRole('button', { name: '工作目录：工作区根目录' }));
    const dialog = await screen.findByRole('dialog', { name: '选择工作目录' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'projects' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: '账本' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '选择当前目录' }));

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '选择工作目录' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: '工作目录：账本' })).toBeInTheDocument();

    fireEvent.change(composer, { target: { value: '整理账本。' } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

    await waitFor(() => {
      const post = calls.find(
        (call) => call.method === 'POST' && call.url.endsWith('/agent/conversations'),
      );
      expect(post?.body).toEqual({ message: '整理账本。', directory: 'projects/账本' });
    });
  });

  it('shows the directory bound to the open conversation above the composer', async () => {
    const { handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': { ...conversationA, directory: 'projects/账本' } },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    expect(await screen.findByText('已整理 12 条标讯。')).toBeInTheDocument();

    const chip = screen.getByRole('button', { name: '工作目录：projects/账本' });
    expect(chip).toBeEnabled();
    expect(chip).toHaveAttribute('title', 'projects/账本');
  });

  it('rebinds an idle conversation through PATCH and updates the chip', async () => {
    const { calls, handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': { ...conversationA, directory: 'projects/账本' } },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    expect(await screen.findByText('已整理 12 条标讯。')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '工作目录：projects/账本' }));
    const dialog = await screen.findByRole('dialog', { name: '选择工作目录' });
    fireEvent.click(within(dialog).getByRole('button', { name: '工作区根目录' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'projects' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '选择当前目录' }));

    await waitFor(() => {
      const patch = calls.find(
        (call) => call.method === 'PATCH' && call.url.endsWith('/agent/conversations/conv-a'),
      );
      expect(patch?.body).toEqual({ directory: 'projects' });
    });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '选择工作目录' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: '工作目录：projects' })).toBeInTheDocument();
  });

  it('continues an existing conversation through the message endpoint', async () => {
    let postedConversation = '';
    const { calls, handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': conversationA },
      onPostMessage: (id) => {
        postedConversation = id;
        return reply({ conversationId: id, runId: 'run-followup' }, 202);
      },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '补充风险提醒。' } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

    await waitFor(() => expect(postedConversation).toBe('conv-a'));
    const post = calls.find((call) => call.method === 'POST' && call.url.endsWith('/messages'));
    expect(post).toMatchObject({
      url: '/v1/orgs/org-1/workspaces/ws-personal/agent/conversations/conv-a/messages',
      body: { message: '补充风险提醒。' },
    });
    expect(post?.headers['Idempotency-Key']).toBeTruthy();
  });

  it('keeps an app revision in the existing build conversation and retries with the same key', async () => {
    let attempts = 0;
    const { calls, handler } = xunxingServer({
      // A history summary can predate the kind field. The loaded conversation
      // still identifies the personal app project.
      summaries: [summaryA],
      details: { 'conv-a': { ...conversationA, kind: 'personal_app_build' } },
      onPostMessage: (id) =>
        ++attempts === 1
          ? Promise.reject(new TypeError('Failed to fetch'))
          : reply({ conversationId: id, runId: 'run-revision' }, 202),
    });
    installFetch(handler);
    render(<XunxingAgent />);

    await screen.findByText('已整理 12 条标讯。');
    const composer = screen.getByRole('textbox', { name: '消息' });
    expect(screen.queryByRole('button', { name: '制作应用' })).not.toBeInTheDocument();
    const message = '把记录列表改成按日期排序。';
    fireEvent.change(composer, { target: { value: message } });
    fireEvent.keyDown(composer, { key: 'Enter' });

    const retry = await screen.findByRole('button', { name: '重试发送' });
    expect(composer).toHaveValue(message);
    fireEvent.click(retry);
    await waitFor(() => expect(composer).toHaveValue(''));

    const posts = calls.filter((call) => call.method === 'POST' && call.url.includes('/agent/'));
    expect(posts).toHaveLength(2);
    for (const post of posts) {
      expect(post).toMatchObject({
        url: '/v1/orgs/org-1/workspaces/ws-personal/agent/conversations/conv-a/messages',
        body: { message },
      });
    }
    expect(posts[0]?.headers['Idempotency-Key']).toBeTruthy();
    expect(posts[1]?.headers['Idempotency-Key']).toBe(posts[0]?.headers['Idempotency-Key']);
    expect(calls.some((call) => call.url.endsWith('/personal-app-builds'))).toBe(false);
    expect(screen.getByRole('heading', { name: conversationA.title })).toBeInTheDocument();
    expect(composer).toHaveAttribute('placeholder', '描述要修改的内容…');
  });

  it('uploads selected assets in the existing app conversation and omits removed pasted images', async () => {
    const { calls, handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': { ...conversationA, kind: 'personal_app_build' } },
    });
    installFetch(handler);
    const createObjectURL = vi.fn(() => 'blob:pending-preview');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    render(<XunxingAgent />);

    await screen.findByText('已整理 12 条标讯。');
    const composer = screen.getByRole('textbox', { name: '消息' });
    const pasted = new File(['pasted bytes'], '参考截图.png', { type: 'image/png' });
    const selected = new File(['selected bytes'], '封面.jpg', { type: 'image/jpeg' });
    fireEvent.paste(composer, {
      clipboardData: { files: [pasted], getData: () => '' },
    });
    const picker = screen.getByLabelText('选择图片');
    fireEvent.change(picker, { target: { files: [selected] } });
    expect(await screen.findByRole('img', { name: '参考截图.png' })).toHaveAttribute(
      'src',
      'blob:pending-preview',
    );
    expect(await screen.findByRole('img', { name: '封面.jpg' })).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '移除图片 参考截图.png' }));
    expect(screen.queryByRole('img', { name: '参考截图.png' })).not.toBeInTheDocument();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:pending-preview');
    expect(screen.getByLabelText('封面.jpg 的用途')).toHaveValue('asset');

    fireEvent.change(composer, { target: { value: '把封面放在首页顶部。' } });
    fireEvent.keyDown(composer, { key: 'Enter' });

    await waitFor(() => expect(composer).toHaveValue(''));
    const upload = calls.filter((call) => call.method === 'PUT');
    expect(upload).toHaveLength(1);
    expect(upload[0]?.body).toBe(selected);
    const path = new URL(upload[0]!.url, 'http://localhost').searchParams.get('path');
    expect(path).toMatch(/^xunxing-attachments\/[0-9a-f-]{36}\.jpg$/);
    const posts = calls.filter((call) => call.method === 'POST' && call.url.includes('/agent/'));
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      url: '/v1/orgs/org-1/workspaces/ws-personal/agent/conversations/conv-a/messages',
      body: {
        message: '把封面放在首页顶部。',
        images: [
          {
            path,
            name: '封面.jpg',
            purpose: 'asset',
            sha256: createHash('sha256').update('selected bytes').digest('hex'),
          },
        ],
      },
    });
  });

  it.each([
    ['new', null],
    ['existing', 'conv-a'],
  ])(
    'requires an explicit image choice before sending in a %s ordinary chat',
    async (_mode, id) => {
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: undefined });
      const { calls, handler } = xunxingServer(
        id ? { summaries: [summaryA], details: { 'conv-a': conversationA } } : {},
      );
      installFetch(handler);
      render(<XunxingAgent />);
      const composer = await screen.findByRole('textbox', { name: '消息' });
      fireEvent.paste(composer, {
        clipboardData: {
          files: [
            new File(['image bytes'], '截图.png', { type: 'image/png' }),
            new File(['other bytes'], '第二张.png', { type: 'image/png' }),
          ],
          getData: () => '',
        },
      });
      fireEvent.change(composer, { target: { value: '这张截图里显示了什么？' } });
      const send = screen.getByRole('button', { name: '发送消息' });
      expect(send).toBeDisabled();
      expect(screen.getByText(/当前配置的七曜官方模型处理，可能按次计费/)).toBeInTheDocument();
      expect(screen.getByLabelText('截图.png 的用途')).toHaveValue('');
      fireEvent.change(screen.getByLabelText('截图.png 的用途'), {
        target: { value: 'reference' },
      });
      expect(send).toBeDisabled();
      fireEvent.submit(composer.closest('form')!);
      expect(calls.some((call) => call.method === 'PUT')).toBe(false);
      fireEvent.click(screen.getByRole('button', { name: '移除图片 第二张.png' }));
      expect(send).toBeEnabled();
      fireEvent.keyDown(composer, { key: 'Enter' });
      await waitFor(() => expect(composer).toHaveValue(''));

      const endpoint = id ? `/agent/conversations/${id}/messages` : '/agent/conversations';
      const post = calls.find((call) => call.url.endsWith(endpoint) && call.method === 'POST');
      expect(post?.body).toMatchObject({
        message: '这张截图里显示了什么？',
        images: [{ name: '截图.png', purpose: 'reference', modelReadConsent: true }],
      });
      expect((post?.body as { images: unknown[] }).images).toHaveLength(1);
      expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
    },
  );

  it('keeps app images as local assets except for images explicitly selected for model reading', async () => {
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: undefined });
    const { calls, handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': { ...conversationA, kind: 'personal_app_build' } },
    });
    installFetch(handler);
    render(<XunxingAgent />);
    await screen.findByText('已整理 12 条标讯。');
    fireEvent.change(screen.getByLabelText('选择图片'), {
      target: {
        files: [
          new File(['asset fixture'], '封面.png', { type: 'image/png' }),
          new File(['reference fixture'], '设计图.png', { type: 'image/png' }),
        ],
      },
    });
    expect(screen.getByLabelText('封面.png 的用途')).toHaveValue('asset');
    expect(screen.getByLabelText('设计图.png 的用途')).toHaveValue('asset');
    fireEvent.change(screen.getByLabelText('设计图.png 的用途'), {
      target: { value: 'reference' },
    });
    const composer = screen.getByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '按设计图调整布局，将封面放到顶部。' } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    await waitFor(() => expect(composer).toHaveValue(''));

    const body = calls.find((call) => call.url.endsWith('/conv-a/messages'))?.body as {
      images: Array<{ name: string; purpose: string; modelReadConsent?: boolean }>;
    };
    expect(body.images).toMatchObject([
      { name: '封面.png', purpose: 'asset' },
      { name: '设计图.png', purpose: 'reference', modelReadConsent: true },
    ]);
    expect(body.images[0]).not.toHaveProperty('modelReadConsent');
  });

  it('previews a sent image from the authenticated workspace file', async () => {
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:sent-image'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    const imagePath = 'xunxing-attachments/00000000-0000-4000-8000-000000000001.png';
    const { calls, handler } = xunxingServer({
      summaries: [summaryA],
      details: {
        'conv-a': {
          ...conversationA,
          kind: 'personal_app_build',
          messages: [
            {
              ...conversationA.messages[0]!,
              images: [
                {
                  path: imagePath,
                  name: '原图.png',
                  purpose: 'asset',
                  sha256: createHash('sha256').update('image-fixture').digest('hex'),
                },
              ],
            },
          ],
        },
      },
      onContent: () => reply('image-fixture'),
    });
    installFetch(handler);
    render(<XunxingAgent />);
    fireEvent.click(await screen.findByRole('button', { name: '预览图片 原图.png' }));
    expect(await screen.findByRole('img', { name: '原图.png' })).toHaveAttribute(
      'src',
      'blob:sent-image',
    );
    expect(calls).toContainEqual(
      expect.objectContaining({
        method: 'GET',
        url: `/v1/orgs/org-1/workspaces/ws-personal/content?path=${encodeURIComponent(imagePath)}`,
        headers: expect.objectContaining({ Authorization: 'Bearer token-1' }),
      }),
    );
  });

  it('retries an image upload and an ambiguous build send without changing its path or turn key', async () => {
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: undefined });
    let uploads = 0;
    let sends = 0;
    const { calls, handler } = xunxingServer({
      details: { 'conv-app': { ...conversationA, id: 'conv-app', kind: 'personal_app_build' } },
      onUpload: () =>
        ++uploads === 1 ? Promise.reject(new TypeError('Failed to fetch')) : reply(undefined, 204),
      onPostAppBuild: () =>
        ++sends === 1
          ? reply({ code: 'BAD_GATEWAY' }, 502)
          : reply({ conversationId: 'conv-app', runId: 'run-app', appId: 'app-1' }, 202),
    });
    installFetch(handler);
    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });
    openBuilderFromMyApps();
    fireEvent.change(screen.getByLabelText('选择图片'), {
      target: { files: [new File(['mock-png'], '参考.png', { type: 'image/png' })] },
    });
    fireEvent.change(composer, { target: { value: '参考这张图片做一个清单。' } });
    fireEvent.keyDown(composer, { key: 'Enter' });

    fireEvent.click(await screen.findByRole('button', { name: '重试发送' }));
    await waitFor(() => expect(sends).toBe(1));
    expect(composer).toHaveValue('参考这张图片做一个清单。');
    expect(screen.getByText('参考.png')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: '重试发送' }));
    await waitFor(() => expect(composer).toHaveValue(''));

    const uploadsSent = calls.filter((call) => call.method === 'PUT');
    expect(uploadsSent).toHaveLength(2);
    expect(uploadsSent[1]?.url).toBe(uploadsSent[0]?.url);
    const posts = calls.filter((call) => call.url.endsWith('/personal-app-builds'));
    expect(posts).toHaveLength(2);
    expect(posts[0]?.body).toMatchObject({ images: [{ purpose: 'asset' }] });
    expect(posts[1]?.body).toEqual(posts[0]?.body);
    expect(posts[1]?.headers['Idempotency-Key']).toBe(posts[0]?.headers['Idempotency-Key']);
  });

  it.each([
    ['AGENT_CONVERSATION_NOT_FOUND', '对话不存在或已被删除，请从历史记录重新选择。'],
    ['WORKSPACE_NOT_FOUND', '个人工作区不可访问，请刷新后重试。'],
  ])('preserves the draft and identifies %s after a rejected revision', async (code, notice) => {
    const { handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': { ...conversationA, kind: 'personal_app_build' } },
      onPostMessage: () => reply({ code, message: 'not found' }, 404),
    });
    installFetch(handler);
    render(<XunxingAgent />);

    await screen.findByText('已整理 12 条标讯。');
    const composer = screen.getByRole('textbox', { name: '消息' });
    const draft = '给每条记录添加日期。';
    fireEvent.change(composer, { target: { value: draft } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(notice);
    expect(composer).toHaveValue(draft);
  });

  it.each([
    '做一个个人记账应用',
    '帮我做一个记录喝水次数的应用。',
    '做一个个人记账应用需要哪些功能？',
    '先分析怎么做一个个人记账应用。',
    '做一个个人记账应用，先不执行，只给方案。',
  ])('keeps %s on the ordinary conversation path', async (message) => {
    const { calls, handler } = xunxingServer({ summaries: [] });
    installFetch(handler);

    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: message } });
    fireEvent.keyDown(composer, { key: 'Enter' });

    await waitFor(() =>
      expect(
        calls.some((call) => call.method === 'POST' && call.url.endsWith('/agent/conversations')),
      ).toBe(true),
    );
    expect(calls.some((call) => call.url.endsWith('/personal-app-builds'))).toBe(false);
    expect(screen.queryByRole('group', { name: '制作个人应用' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '消息' })).toHaveAttribute(
      'placeholder',
      '描述想完成的事…',
    );
  });

  it('opens the queued build from the host tool receipt', async () => {
    const buildId = '4c2db73d-fef0-44c5-b6c9-08db87923765';
    const receipt = engineReceipt(
      'build_personal_app',
      JSON.stringify({
        status: 'queued',
        conversationId: buildId,
      }),
    );
    const { calls, handler } = xunxingServer({
      summaries: [summaryA],
      details: {
        'conv-a': { ...conversationA, messages: [receipt] },
        [buildId]: { ...conversationA, id: buildId, title: '制作清单' },
      },
    });
    installFetch(handler);
    render(<XunxingAgent />);
    const openBuild = await screen.findByRole('button', { name: '查看应用制作进度' });
    const posted = calls.filter((call) => call.method === 'POST').length;
    fireEvent.click(openBuild);
    expect(await screen.findByRole('heading', { name: '制作清单' })).toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(posted);
  });

  it('retries an ordinary build request on the same ordinary turn key', async () => {
    const message = '做一个个人记账应用';
    const ordinaryKeys: Array<string | undefined> = [];
    const { calls, handler } = xunxingServer({
      onPostAppBuild: () => reply({ code: 'PERSONAL_APP_BUILD_UNAVAILABLE' }, 503),
      onPostConversation: (call) => {
        ordinaryKeys.push(call.headers['Idempotency-Key']);
        return ordinaryKeys.length === 1
          ? Promise.reject(new TypeError('Failed to fetch'))
          : reply({ conversationId: 'conv-chat', runId: 'run-chat' }, 202);
      },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: message } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('button', { name: '重试发送' }));

    await waitFor(() => expect(ordinaryKeys).toHaveLength(2));
    expect(ordinaryKeys[0]).toBeTruthy();
    expect(ordinaryKeys[1]).toBe(ordinaryKeys[0]);
    expect(calls.filter((call) => call.url.endsWith('/personal-app-builds'))).toHaveLength(0);
  });

  it('does not fall back to an ordinary send in explicit app mode', async () => {
    const { calls, handler } = xunxingServer({
      onPostAppBuild: () =>
        reply({ code: 'PERSONAL_APP_BUILD_UNAVAILABLE', message: '个人应用构建服务尚未启用' }, 503),
    });
    installFetch(handler);

    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });
    openBuilderFromMyApps();
    fireEvent.change(composer, { target: { value: '做一个个人记账应用' } });
    fireEvent.keyDown(composer, { key: 'Enter' });

    expect(await screen.findByRole('alert')).toHaveTextContent('个人应用构建服务尚未启用');
    expect(
      calls.some((call) => call.method === 'POST' && call.url.endsWith('/agent/conversations')),
    ).toBe(false);
  });

  it('creates a personal app build after the user enters app mode', async () => {
    const message = '做一个记录每天喝水次数的应用，可以勾选完成。';
    const userMessage = {
      id: 'msg-app-1',
      role: 'user' as const,
      content: message,
      createdAt: '2026-12-03T02:00:00Z',
    };
    const { calls, handler } = xunxingServer({
      summaries: [],
      onPostAppBuild: () =>
        reply({ conversationId: 'conv-app', runId: 'run-app', appId: 'app-1' }, 202),
      onDetail: (id) =>
        id === 'conv-app'
          ? {
              id,
              title: '喝水记录',
              messages: [userMessage],
              latestRun: { id: 'run-app', status: 'succeeded' },
            }
          : undefined,
    });
    installFetch(handler);

    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });
    openBuilderFromMyApps();

    expect(screen.getByRole('group', { name: '制作个人应用' })).toBeVisible();
    expect(screen.getByText(/提交后巡星会生成可保存数据的应用/)).toBeInTheDocument();
    expect(composer).toHaveAttribute('placeholder', '描述想做的个人应用…');

    fireEvent.change(composer, { target: { value: message } });
    fireEvent.keyDown(composer, { key: 'Enter' });

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: '喝水记录' })).toBeInTheDocument();

    const post = calls.find(
      (call) => call.method === 'POST' && call.url.endsWith('/personal-app-builds'),
    );
    expect(post).toMatchObject({
      url: '/v1/orgs/org-1/workspaces/ws-personal/personal-app-builds',
      body: { message },
    });
    const key = post?.headers['Idempotency-Key'] ?? '';
    expect(key.trim()).toBe(key);
    expect(key.length).toBeGreaterThan(0);
    expect(
      calls.some((call) => call.method === 'POST' && call.url.endsWith('/agent/conversations')),
    ).toBe(false);
    expect(screen.queryByRole('group', { name: '制作个人应用' })).not.toBeInTheDocument();
  });

  it('reuses the app build idempotency key when retrying after a network failure', async () => {
    const keys: string[] = [];
    let attempts = 0;
    const { handler } = xunxingServer({
      summaries: [],
      onPostAppBuild: (call) => {
        attempts += 1;
        keys.push(call.headers['Idempotency-Key'] ?? '');
        if (attempts === 1) {
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return reply({ conversationId: 'conv-app', runId: 'run-app', appId: 'app-1' }, 202);
      },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });
    openBuilderFromMyApps();
    fireEvent.change(composer, { target: { value: '做一个记录阅读进度的应用。' } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '无法连接控制面，请检查网络后重试。',
    );
    fireEvent.click(screen.getByRole('button', { name: '重试发送' }));

    await waitFor(() => expect(attempts).toBe(2));
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: '制作个人应用' })).not.toBeInTheDocument(),
    );
  });

  it('sends only on plain Enter and leaves Shift+Enter and IME composition alone', async () => {
    const { calls, handler } = xunxingServer({ summaries: [] });
    installFetch(handler);

    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '第一行' } });

    expect(fireEvent.keyDown(composer, { key: 'Enter', shiftKey: true })).toBe(true);
    const composing = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    Object.defineProperty(composing, 'keyCode', { value: 229 });
    expect(fireEvent(composer, composing)).toBe(true);
    expect(
      calls.some((call) => call.method === 'POST' && call.url.endsWith('/agent/conversations')),
    ).toBe(false);

    expect(fireEvent.keyDown(composer, { key: 'Enter' })).toBe(false);
    await waitFor(() =>
      expect(
        calls.some((call) => call.method === 'POST' && call.url.endsWith('/agent/conversations')),
      ).toBe(true),
    );
  });

  it('reuses the idempotency key when retrying after a network failure', async () => {
    let postCount = 0;
    const keys: string[] = [];
    const { handler } = xunxingServer({
      summaries: [],
      onPostConversation: (call) => {
        postCount += 1;
        keys.push(call.headers['Idempotency-Key'] ?? '');
        if (postCount === 1) {
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return reply({ conversationId: 'conv-new', runId: 'run-new' }, 202);
      },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '整理本周标讯。' } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('无法连接控制面');
    fireEvent.click(screen.getByRole('button', { name: '重试发送' }));

    await waitFor(() => expect(postCount).toBe(2));
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it('ignores a stale conversation response after switching history', async () => {
    let resolveA!: (conversation: ApiXunxingConversation) => void;
    const pendingA = new Promise<ApiXunxingConversation>((resolve) => {
      resolveA = resolve;
    });
    const { handler } = xunxingServer({
      summaries: [summaryA, summaryB],
      onDetail: (id) => (id === 'conv-a' ? pendingA : conversationB),
    });
    installFetch(handler);

    render(<XunxingAgent />);
    fireEvent.click(await screen.findByRole('button', { name: '对话历史' }));
    const historyB = await screen.findByRole('button', { name: /风险提醒/ });
    fireEvent.click(historyB);

    expect(await screen.findByText('B 的内容')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '对话历史' }));
    expect(screen.getByRole('button', { name: /风险提醒/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
    fireEvent.keyDown(screen.getByRole('complementary', { name: '对话历史' }), { key: 'Escape' });

    await act(async () => {
      resolveA(conversationA);
      await pendingA;
    });

    expect(screen.queryByText('已整理 12 条标讯。')).not.toBeInTheDocument();
    expect(screen.getByText('B 的内容')).toBeInTheDocument();
  });

  it('shows the persisted failure for the latest run and keeps the transcript', async () => {
    const failed: ApiXunxingConversation = {
      ...conversationA,
      latestRun: { id: 'run-a', status: 'failed', error: '模型网关超时' },
    };
    const { handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': failed },
    });
    installFetch(handler);

    render(<XunxingAgent />);

    expect(await screen.findByText('已整理 12 条标讯。')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('模型网关超时');
    expect(screen.getByText('本次运行失败')).toBeInTheDocument();
  });

  it('shows the latest failure only in its alert and preserves other transcript entries', async () => {
    const reason = '模型返回了无法识别的动作，任务已失败。';
    const messages: ApiXunxingMessage[] = [
      { ...failedReply, id: 'older', runId: 'run-older', content: reason },
      { ...failedReply, id: 'legacy', runId: undefined, content: reason },
      { ...linkedUserMessage, content: reason },
      { ...failedReply, id: 'other-reply', content: '已经读取了文件。' },
      { ...failedReply, content: reason },
    ];
    const { handler } = xunxingServer({
      summaries: [summaryA],
      details: {
        'conv-a': failedConversation(messages, {
          id: 'run-failed',
          status: 'failed',
          error: reason,
        }),
      },
    });
    installFetch(handler);

    render(<XunxingAgent />);

    expect(await screen.findByRole('alert')).toHaveTextContent(reason);
    expect(screen.getAllByText(reason)).toHaveLength(4);
    expect(screen.getByText('已经读取了文件。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重用原输入' }));
    expect(screen.getByRole('textbox', { name: '消息' })).toHaveValue(reason);
  });

  it('reuses the linked prompt without sending until the user submits', async () => {
    const { calls, handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': failedConversation([linkedUserMessage, failedReply]) },
    });
    installFetch(handler);

    render(<XunxingAgent />);

    const reuse = await screen.findByRole('button', { name: '重用原输入' });
    const composer = screen.getByRole('textbox', { name: '消息' });
    expect(composer).toHaveValue('');
    const postsBefore = calls.filter((call) => call.method === 'POST').length;

    fireEvent.click(reuse);

    await waitFor(() => expect(composer).toHaveFocus());
    expect(composer).toHaveValue(linkedPrompt);
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(postsBefore);
    expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/messages'))).toBe(
      false,
    );
    expect(
      calls.some((call) => call.method === 'POST' && call.url.endsWith('/agent/conversations')),
    ).toBe(false);
    expect(calls.some((call) => call.url.endsWith('/personal-app-builds'))).toBe(false);

    fireEvent.keyDown(composer, { key: 'Enter' });

    await waitFor(() =>
      expect(
        calls.find((call) => call.method === 'POST' && call.url.endsWith('/messages')),
      ).toMatchObject({
        url: '/v1/orgs/org-1/workspaces/ws-personal/agent/conversations/conv-a/messages',
        body: { message: linkedPrompt },
      }),
    );
  });

  it('disables reuse while a useful draft exists and preserves the draft', async () => {
    const { calls, handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': failedConversation([linkedUserMessage, failedReply]) },
    });
    installFetch(handler);

    render(<XunxingAgent />);

    const reuse = await screen.findByRole('button', { name: '重用原输入' });
    const composer = screen.getByRole('textbox', { name: '消息' });
    const postsBefore = calls.filter((call) => call.method === 'POST').length;
    fireEvent.change(composer, { target: { value: '我自己的草稿' } });

    expect(reuse).toBeDisabled();
    expect(reuse).toHaveAttribute('title', '先清空当前草稿，才能填回原输入');
    fireEvent.click(reuse);
    expect(composer).toHaveValue('我自己的草稿');
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(postsBefore);

    fireEvent.change(composer, { target: { value: '' } });
    expect(reuse).toBeEnabled();
    fireEvent.click(reuse);
    await waitFor(() => expect(composer).toHaveFocus());
    expect(composer).toHaveValue(linkedPrompt);
  });

  const ineligibleLinkCases: Array<[string, ApiXunxingMessage[]]> = [
    ['no linked user message', [{ ...linkedUserMessage, runId: undefined }, failedReply]],
    [
      'a user message from another run',
      [{ ...linkedUserMessage, runId: 'run-other' }, failedReply],
    ],
    [
      'duplicate links to the latest run',
      [linkedUserMessage, { ...linkedUserMessage, id: 'msg-linked-user-2' }, failedReply],
    ],
  ];

  it.each(ineligibleLinkCases)('does not offer reuse with %s', async (_scenario, messages) => {
    const { handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': failedConversation(messages) },
    });
    installFetch(handler);

    render(<XunxingAgent />);

    expect(await screen.findByText('本次运行失败')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重用原输入' })).not.toBeInTheDocument();
  });

  it('does not offer reuse outside an eligible failed run or in app mode', async () => {
    const succeeded = failedConversation([linkedUserMessage, failedReply], {
      id: 'run-failed',
      status: 'succeeded',
    });
    const first = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': succeeded },
    });
    installFetch(first.handler);

    const { unmount } = render(<XunxingAgent />);
    expect(await screen.findByText('本次运行失败。')).toBeInTheDocument();
    expect(screen.queryByText('本次运行失败')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重用原输入' })).not.toBeInTheDocument();
    unmount();

    const failed = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': failedConversation([linkedUserMessage, failedReply]) },
    });
    installFetch(failed.handler);

    render(<XunxingAgent />);
    expect(await screen.findByRole('button', { name: '重用原输入' })).toBeInTheDocument();
    openBuilderFromMyApps();
    expect(screen.queryByRole('button', { name: '重用原输入' })).not.toBeInTheDocument();
  });

  it('reports a conflict when the conversation is already running', async () => {
    const { handler } = xunxingServer({
      summaries: [],
      onPostConversation: () =>
        reply({ code: 'CLOUD_AGENT_RUN_ACTIVE', message: 'run active' }, 409),
    });
    installFetch(handler);

    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '继续。' } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('该对话正在处理中');
    expect(screen.queryByRole('button', { name: '重试发送' })).not.toBeInTheDocument();
  });

  it('reports an archived conversation instead of a busy turn when sending', async () => {
    const { handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': conversationA },
      onPostMessage: () => reply({ code: 'AGENT_CONVERSATION_ARCHIVED', message: 'archived' }, 409),
    });
    installFetch(handler);

    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '继续。' } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('会话已归档，恢复后继续。');
    expect(alert).not.toHaveTextContent('该对话正在处理中');
  });

  it('refreshes the conversation status after a conflict with an active run', async () => {
    const running: ApiXunxingConversation = {
      ...conversationA,
      latestRun: { id: 'run-a', status: 'running' },
    };
    const { handler } = xunxingServer({
      summaries: [summaryA],
      onDetail: (_id, count) => (count === 1 ? conversationA : running),
      onPostMessage: () =>
        reply({ code: 'CLOUD_AGENT_RUN_ACTIVE', message: 'run active now' }, 409),
    });
    installFetch(handler);

    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '继续。' } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('该对话正在处理中');
    expect(await screen.findByText('巡星处理中')).toBeInTheDocument();
  });

  it('blocks messages beyond 8000 code points and lets the user correct them', async () => {
    const { calls, handler } = xunxingServer({ summaries: [] });
    installFetch(handler);

    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '😀'.repeat(8001) } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('8000 个字符');
    expect(
      calls.some((call) => call.method === 'POST' && call.url.endsWith('/agent/conversations')),
    ).toBe(false);
    expect(composer).toHaveValue('😀'.repeat(8001));

    fireEvent.change(composer, { target: { value: '精简后的消息' } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

    await waitFor(() =>
      expect(
        calls.some((call) => call.method === 'POST' && call.url.endsWith('/agent/conversations')),
      ).toBe(true),
    );
  });

  it('keeps text typed while a send is still in flight', async () => {
    let resolvePost!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolvePost = resolve;
    });
    const { handler } = xunxingServer({
      summaries: [],
      onPostConversation: () => pending,
    });
    installFetch(handler);

    render(<XunxingAgent />);
    const composer = await screen.findByRole('textbox', { name: '消息' });
    fireEvent.change(composer, { target: { value: '第一条' } });
    fireEvent.click(screen.getByRole('button', { name: '发送消息' }));

    fireEvent.change(composer, { target: { value: '第二条草稿' } });
    await act(async () => {
      resolvePost(reply({ conversationId: 'conv-new', runId: 'run-new' }, 202));
      await pending;
    });

    await waitFor(() => expect(composer).toHaveValue('第二条草稿'));
  });

  it('previews and downloads artifacts through the authenticated workspace client', async () => {
    const toolMessage = {
      id: 'msg-tool',
      role: 'tool' as const,
      tool: 'workspace.write',
      content: '已生成简报',
      createdAt: '2026-12-02T01:00:06Z',
      artifactPath: 'agent-runs/run-a/brief.md',
    };
    const conversation = {
      ...conversationA,
      messages: [...conversationA.messages, toolMessage],
    };
    const { calls, handler } = xunxingServer({
      summaries: [summaryA],
      details: { 'conv-a': conversation },
    });
    installFetch(handler);

    const createdBlobs: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      createdBlobs.push(blob);
      return 'blob:artifact';
    });
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: revokeObjectURL,
    });
    const clicked: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(this);
    });

    render(<XunxingAgent />);
    expect(await screen.findByRole('button', { name: '下载产物 brief.md' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '打开产物 brief.md' }));
    const preview = await screen.findByRole('region', { name: '文件预览 brief.md' });
    expect(await within(preview).findByRole('heading', { name: '每日简报' })).toBeInTheDocument();
    expect(await within(preview).findByText('本周共整理 12 条标讯。')).toBeInTheDocument();
    expect(calls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: 'GET',
          url: '/v1/orgs/org-1/workspaces/ws-personal/content?path=agent-runs%2Frun-a%2Fbrief.md',
          headers: expect.objectContaining({ Authorization: 'Bearer token-1' }),
        }),
      ]),
    );
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(clicked).toHaveLength(0);

    fireEvent.click(within(preview).getByRole('button', { name: '关闭预览' }));
    expect(screen.queryByRole('region', { name: '文件预览 brief.md' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '下载产物 brief.md' }));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalled());
    expect(clicked.at(-1)?.download).toBe('brief.md');
    expect(createdBlobs.at(-1)?.type).toBe('');
  });

  it('returns focus to the originating message when the same artifact appears twice', async () => {
    const artifact = {
      id: 'msg-tool',
      role: 'tool' as const,
      content: '已生成简报',
      createdAt: '2026-12-02T01:00:06Z',
      artifactPath: 'agent-runs/run-a/brief.md',
    };
    const { handler } = xunxingServer({
      summaries: [summaryA],
      details: {
        'conv-a': {
          ...conversationA,
          messages: [...conversationA.messages, artifact, { ...artifact, id: 'msg-repeat' }],
        },
      },
      onContent: () => reply('# 本周简报'),
    });
    installFetch(handler);

    render(<XunxingAgent />);
    const links = await screen.findAllByRole('button', { name: '打开产物 brief.md' });
    expect(links).toHaveLength(2);
    const brief = links[1];
    if (!brief) throw new Error('Missing inline preview action');
    expect(screen.queryByRole('button', { name: '对话产物' })).not.toBeInTheDocument();
    act(() => brief.focus());
    fireEvent.click(brief);
    const preview = await screen.findByRole('region', { name: '文件预览 brief.md' });
    expect(await within(preview).findByRole('heading', { name: '本周简报' })).toBeInTheDocument();
    fireEvent.keyDown(within(preview).getByRole('button', { name: '关闭预览' }), { key: 'Escape' });
    await waitFor(() => expect(brief).toHaveFocus());
    expect(screen.queryByRole('region', { name: '文件预览 brief.md' })).not.toBeInTheDocument();
  });

  it('closes a loading preview without leaking a stale response', async () => {
    const toolMessage = {
      id: 'msg-tool',
      role: 'tool' as const,
      tool: 'workspace.write',
      content: '已生成简报',
      createdAt: '2026-12-02T01:00:06Z',
      artifactPath: 'agent-runs/run-a/brief.md',
    };
    let resolveContent!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolveContent = resolve;
    });
    const { handler } = xunxingServer({
      summaries: [summaryA],
      details: {
        'conv-a': { ...conversationA, messages: [...conversationA.messages, toolMessage] },
      },
      onContent: () => pending,
    });
    installFetch(handler);

    render(<XunxingAgent />);
    fireEvent.click(await screen.findByRole('button', { name: '打开产物 brief.md' }));
    const preview = await screen.findByRole('region', { name: '文件预览 brief.md' });
    expect(within(preview).getByRole('status')).toHaveTextContent('正在读取文件…');

    fireEvent.click(within(preview).getByRole('button', { name: '关闭预览' }));
    expect(screen.queryByRole('region', { name: '文件预览 brief.md' })).not.toBeInTheDocument();

    await act(async () => {
      resolveContent(reply('# 迟到的报告\n\n不应出现。'));
      await pending;
    });

    expect(screen.queryByText('迟到的报告')).not.toBeInTheDocument();
  });

  it('submits a plan run from its conversation receipt with an idempotency key', async () => {
    let resolvePost!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolvePost = resolve;
    });
    const postCalls: Call[] = [];
    const base = planServer({ plans: [dailyPlan] });
    installFetch((call) => {
      if (call.method === 'POST' && call.url.endsWith('/agent/runs')) {
        postCalls.push(call);
        return pending;
      }
      return base.handler(call);
    });

    render(<XunxingAgent />);
    fireEvent.click(await screen.findByRole('button', { name: '查看计划详情' }));
    const button = await screen.findByRole('button', { name: '立即运行每日简报' });

    fireEvent.click(button);
    fireEvent.click(button);

    await waitFor(() => expect(postCalls).toHaveLength(1));
    await waitFor(() => expect(button).toBeDisabled());

    await act(async () => {
      resolvePost(
        reply({ ...queuedRun, clientKey: postCalls[0]?.headers['Idempotency-Key'] }, 202),
      );
    });

    expect(await screen.findByText(/已提交「每日简报」运行/)).toBeInTheDocument();
    expect(screen.getByText('排队中')).toBeInTheDocument();

    const [post] = postCalls;
    const key = post?.headers['Idempotency-Key'] ?? '';
    expect(key.trim()).toBe(key);
    expect(key.length).toBeGreaterThan(0);
    expect(key.length).toBeLessThanOrEqual(128);
    expect(post).toMatchObject({
      method: 'POST',
      url: '/v1/orgs/org-1/workspaces/ws-personal/agent/runs',
      body: {
        skill: 'daily-brief',
        expectedPlan: { enabled: true, spec: { topic: 'news', sourcePath: '', recipient: '' } },
      },
    });
  });

  it('adopts a matching manual run from the history read without posting', async () => {
    const intent = await seedManualIntent('daily-brief', {
      enabled: true,
      spec: { topic: 'news' },
    });
    const accepted: ApiCloudAgentRun = {
      ...queuedRun,
      clientKey: intent.idempotencyKey,
    };
    const { calls, handler } = planServer({ plans: [dailyPlan], runs: [accepted] });
    installFetch(handler);

    render(<XunxingAgent />);
    fireEvent.click(await screen.findByRole('button', { name: '查看计划详情' }));

    expect(await screen.findByText(/已恢复上次手动运行的状态/)).toHaveTextContent(
      '每日简报：排队中',
    );
    expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/agent/runs'))).toBe(
      false,
    );
    expect(sessionStorage.length).toBe(0);
  });

  it.each(['failed', 'canceled'] as const)(
    'adopts a visible %s manual run and clears only its matching key',
    async (status) => {
      const intent = await seedManualIntent('daily-brief', {
        enabled: true,
        spec: { topic: 'news' },
      });
      const { calls, handler } = planServer({
        plans: [dailyPlan],
        runs: [{ ...queuedRun, status, clientKey: intent.idempotencyKey }],
      });
      installFetch(handler);

      render(<XunxingAgent />);
      fireEvent.click(await screen.findByRole('button', { name: '查看计划详情' }));

      expect(await screen.findByText(/已恢复上次手动运行的状态/)).toHaveTextContent(
        `每日简报：${status === 'failed' ? '失败' : '已取消'}`,
      );
      expect(sessionStorage.length).toBe(0);
      expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/agent/runs'))).toBe(
        false,
      );
    },
  );

  it('resumes the same key on an explicit action when the run is absent from history', async () => {
    const intent = await seedManualIntent('daily-brief', {
      enabled: true,
      spec: { topic: 'news' },
    });
    const posts: Call[] = [];
    const { handler } = planServer({
      plans: [dailyPlan],
      runs: [],
      onPostRun: (call) => {
        posts.push(call);
        return reply(manualRunReceipt(call), 202);
      },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    fireEvent.click(await screen.findByRole('button', { name: '查看计划详情' }));
    const resume = await screen.findByRole('button', {
      name: '恢复上次运行每日简报',
    });
    expect(posts).toHaveLength(0);
    expect(sessionStorage.length).toBe(1);

    fireEvent.click(resume);

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.headers['Idempotency-Key']).toBe(intent.idempotencyKey);
    expect(posts[0]?.body).toMatchObject({
      skill: 'daily-brief',
      expectedPlan: { enabled: true, spec: { topic: 'news', sourcePath: '', recipient: '' } },
    });
    expect(await screen.findByText(/已提交「每日简报」运行/)).toBeInTheDocument();
    expect(sessionStorage.length).toBe(0);
  });

  it('offers an explicit resume for a key another panel created before a new run click', async () => {
    const posts: Call[] = [];
    const { calls, handler } = planServer({
      plans: [dailyPlan],
      runs: [],
      onPostRun: (call) => {
        posts.push(call);
        return reply(manualRunReceipt(call), 202);
      },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    fireEvent.click(await screen.findByRole('button', { name: '查看计划详情' }));
    const run = await screen.findByRole('button', { name: '立即运行每日简报' });

    // Another panel shares this tab's storage and creates a pending key after
    // this panel's initial read but before the ordinary run click.
    const late = await seedManualIntent('daily-brief', {
      enabled: true,
      spec: { topic: 'news' },
    });
    const runsReads = () =>
      calls.filter((call) => call.method === 'GET' && call.url.includes('/agent/runs?')).length;
    const readsBefore = runsReads();

    fireEvent.click(run);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '检测到已有待处理运行标识，未提交；请确认后恢复上次运行。',
    );
    expect(posts).toHaveLength(0);
    expect(runsReads()).toBe(readsBefore + 1);
    expect(storedIntentKey()).toBe(late.idempotencyKey);

    const resume = await screen.findByRole('button', { name: '恢复上次运行每日简报' });
    await waitFor(() => expect(resume).toBeEnabled());
    fireEvent.click(resume);

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.headers['Idempotency-Key']).toBe(late.idempotencyKey);
    expect(sessionStorage.length).toBe(0);
  });

  it('holds a changed-plan pending key until an explicit acknowledgement', async () => {
    const intent = await seedManualIntent('daily-brief', {
      enabled: true,
      spec: { topic: 'old-news' },
    });
    const posts: Call[] = [];
    const { handler } = planServer({
      plans: [dailyPlan],
      runs: [],
      onPostRun: (call) => {
        posts.push(call);
        return reply(manualRunReceipt(call), 202);
      },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    fireEvent.click(await screen.findByRole('button', { name: '查看计划详情' }));

    expect(await screen.findByText(/当前已保存计划与提交时不同/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '待确认计划更改每日简报' })).toBeDisabled();
    expect(posts).toHaveLength(0);
    expect(storedIntentKey()).toBe(intent.idempotencyKey);

    fireEvent.click(screen.getByRole('button', { name: '确认并新建运行' }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.headers['Idempotency-Key']).not.toBe(intent.idempotencyKey);
    expect(posts[0]?.body).toMatchObject({
      skill: 'daily-brief',
      expectedPlan: { enabled: true, spec: { topic: 'news', sourcePath: '', recipient: '' } },
    });
  });

  it('keeps the pending key when the server rejects a changed plan', async () => {
    const intent = await seedManualIntent('daily-brief', {
      enabled: true,
      spec: { topic: 'news' },
    });
    let posts = 0;
    const { handler } = planServer({
      plans: [dailyPlan],
      runs: [],
      onPostRun: () => {
        posts += 1;
        return reply({ code: 'CLOUD_AGENT_PLAN_CHANGED', message: 'plan changed' }, 409);
      },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    fireEvent.click(await screen.findByRole('button', { name: '查看计划详情' }));
    fireEvent.click(await screen.findByRole('button', { name: '恢复上次运行每日简报' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('当前已保存计划与提交时不同');
    expect(posts).toBe(1);
    expect(storedIntentKey()).toBe(intent.idempotencyKey);
    expect(screen.getByRole('button', { name: '待确认计划更改每日简报' })).toBeDisabled();
  });

  it('resumes the same key for a CSV plan', async () => {
    const intent = await seedManualIntent('csv-summary', {
      enabled: true,
      spec: { sourcePath: '/data/bids.csv' },
    });
    const posts: Call[] = [];
    const { handler } = planServer({
      plans: [csvPlan],
      runs: [],
      onPostRun: (call) => {
        posts.push(call);
        return reply(manualRunReceipt(call, { skill: 'csv-summary', spec: csvPlan.spec }), 202);
      },
    });
    installFetch(handler);

    render(<XunxingAgent />);
    fireEvent.click(await screen.findByRole('button', { name: '查看计划详情' }));
    fireEvent.click(await screen.findByRole('button', { name: '恢复上次运行CSV 汇总' }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.headers['Idempotency-Key']).toBe(intent.idempotencyKey);
    expect(posts[0]?.body).toMatchObject({
      skill: 'csv-summary',
      expectedPlan: {
        enabled: true,
        spec: { topic: '', sourcePath: '/data/bids.csv', recipient: '' },
      },
    });
    expect(await screen.findByText(/已提交「CSV 汇总」运行/)).toBeInTheDocument();
  });

  it("does not adopt or accept another owner's manual receipt", async () => {
    const intent = await seedManualIntent('daily-brief', {
      enabled: true,
      spec: { topic: 'news' },
    });
    const { handler } = planServer({
      plans: [dailyPlan],
      runs: [{ ...queuedRun, clientKey: intent.idempotencyKey, ownerId: 'user-2' }],
      onPostRun: (call) => reply(manualRunReceipt(call, { ownerId: 'user-2' }), 202),
    });
    installFetch(handler);

    render(<XunxingAgent />);
    fireEvent.click(await screen.findByRole('button', { name: '查看计划详情' }));

    const resume = await screen.findByRole('button', { name: '恢复上次运行每日简报' });
    expect(screen.queryByText(/已恢复上次手动运行的状态/)).not.toBeInTheDocument();
    expect(storedIntentKey()).toBe(intent.idempotencyKey);

    fireEvent.click(resume);

    expect(await screen.findByRole('alert')).toHaveTextContent('服务端回执与当前请求不一致');
    expect(storedIntentKey()).toBe(intent.idempotencyKey);
  });

  it('shows a disabled service error and retries the workspace load', async () => {
    let attempts = 0;
    const base = xunxingServer({ summaries: [] });
    installFetch((call) => {
      if (call.method === 'POST' && call.url.endsWith('/workspaces')) {
        attempts += 1;
        if (attempts === 1) {
          return reply(
            { code: 'CLOUD_AGENT_UNAVAILABLE', message: 'cloud agent unavailable' },
            503,
          );
        }
      }
      return base.handler(call);
    });

    render(<XunxingAgent />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('巡星暂时不可用');
    expect(alert).toHaveTextContent('巡星服务尚未启用');

    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    expect(await screen.findByText('想完成什么？')).toBeInTheDocument();
    expect(attempts).toBe(2);
  });
});
