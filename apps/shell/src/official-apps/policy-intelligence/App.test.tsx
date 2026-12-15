import { Blob as NodeBlob } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createManualRunIntent } from '../../agents/manualRunIntent';
import type { ApiCloudAgentPlan, ApiCloudAgentRun, ApiUser, ApiWorkspace } from '../../api/client';
import { useSessionStore } from '../../session/sessionStore';
import PolicyIntelligence, { BACKGROUND_POLL_MS } from './App';

const user: ApiUser = {
  id: 'user-a',
  orgId: 'org-a',
  displayName: '研究员',
  email: 'a@example.test',
  roles: ['owner'],
};

const workspace: ApiWorkspace = {
  id: 'workspace-a',
  orgId: user.orgId,
  kind: 'personal',
  desiredState: 'stopped',
  observedState: 'stopped',
  generation: 1,
};

const plan: ApiCloudAgentPlan = {
  id: 'plan-a',
  orgId: user.orgId,
  ownerId: user.id,
  workspaceId: workspace.id,
  skill: 'daily-brief',
  enabled: true,
  spec: { topic: '制造业减排', sourcePath: 'sources.txt', recipient: user.email },
  time: '07:30',
  timezone: 'Asia/Shanghai',
  nextRunAt: '2026-12-05T23:30:00Z',
  createdAt: '2026-12-04T00:00:00Z',
  updatedAt: '2026-12-04T00:00:00Z',
};

const run: ApiCloudAgentRun = {
  id: 'run-a',
  orgId: user.orgId,
  ownerId: user.id,
  workspaceId: workspace.id,
  skill: 'daily-brief',
  trigger: 'schedule',
  status: 'succeeded',
  spec: { topic: '可再生能源' },
  result: { path: 'agent-runs/brief with spaces.md', deliveryStatus: 'skipped' },
  attempts: 1,
  scheduledAt: '2026-12-04T23:30:00Z',
  createdAt: '2026-12-04T23:30:00Z',
  finishedAt: '2026-12-04T23:31:00Z',
  updatedAt: '2026-12-04T23:31:00Z',
};

function queuedRun(overrides: Partial<ApiCloudAgentRun> = {}): ApiCloudAgentRun {
  return {
    ...run,
    id: 'run-queued',
    status: 'queued',
    result: undefined,
    attempts: 0,
    startedAt: undefined,
    finishedAt: undefined,
    scheduledAt: '2026-12-04T23:30:00Z',
    createdAt: '2026-12-04T23:29:00Z',
    updatedAt: '2026-12-04T23:29:00Z',
    ...overrides,
  };
}

const orgPath = '/v1/orgs/org-a';
const workspacePath = `${orgPath}/workspaces/workspace-a`;
const planPath = `${workspacePath}/agent/plans/daily-brief`;
const runPath = `${workspacePath}/agent/runs`;
const filePath = `${workspacePath}/content?path=agent-runs%2Fbrief%20with%20spaces.md`;

type Call = { path: string; method: string; headers: Headers; body: unknown; signal?: AbortSignal };

function mockServer(override?: (call: Call) => Response | Promise<Response> | undefined) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = {
        path: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        signal: init?.signal ?? undefined,
      };
      calls.push(call);
      const response = override?.(call);
      if (response) return response;
      if (call.path === `${orgPath}/workspaces` && call.method === 'POST') {
        return Response.json(workspace);
      }
      if (call.path === `${workspacePath}/agent/plans` && call.method === 'GET') {
        return Response.json({ items: [{ ...plan, skill: 'csv-summary' }, plan] });
      }
      if (call.path.startsWith(`${runPath}?`) && call.method === 'GET') {
        expect(new URL(call.path, 'https://os.example.test').searchParams.get('skill')).toBe(
          'daily-brief',
        );
        return Response.json({
          items: [
            { ...run, id: 'run-csv', skill: 'csv-summary', spec: { topic: '私有表格' } },
            run,
          ],
        });
      }
      throw new Error(`Unexpected request ${call.method} ${call.path}`);
    }),
  );
  return calls;
}

const topicField = () => screen.getByRole('textbox', { name: '关注主题' });
const timeField = () => screen.getByLabelText('每天时间');
const timezoneField = () => screen.getByRole('textbox', { name: '时区' });
const scheduleSwitch = () => screen.getByRole('checkbox', { name: '启用每日计划' });
const saveButton = () => screen.getByRole('button', { name: '保存计划' });

const intentScope = {
  orgId: user.orgId,
  userId: user.id,
  workspaceId: workspace.id,
  skill: 'daily-brief',
};

async function seedPendingIntent(spec = plan.spec) {
  const result = await createManualRunIntent(intentScope).begin({ enabled: true, spec });
  if (!result.ok) throw new Error(result.message);
  return result;
}

function findIntentStorage(): { key: string; value: string } | null {
  for (let index = 0; index < sessionStorage.length; index += 1) {
    const key = sessionStorage.key(index);
    if (!key || !key.startsWith('deos:manual-run-intent:v1:')) continue;
    return { key, value: sessionStorage.getItem(key) ?? '' };
  }
  return null;
}

function findIntentStorageFor(scope: typeof intentScope): { key: string; value: string } | null {
  const key =
    'deos:manual-run-intent:v1:' +
    JSON.stringify([scope.orgId, scope.userId, scope.workspaceId, scope.skill]);
  const value = sessionStorage.getItem(key);
  return value === null ? null : { key, value };
}

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

type ScrollCall = { target: HTMLElement; options?: ScrollIntoViewOptions };

function stubScrollIntoView() {
  const scrollCalls: ScrollCall[] = [];
  const scrollIntoView = vi.fn(function (
    this: HTMLElement,
    options?: boolean | ScrollIntoViewOptions,
  ) {
    scrollCalls.push({
      target: this,
      options: typeof options === 'object' ? options : undefined,
    });
  });
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
  return { scrollIntoView, scrollCalls };
}

function stubOutOfViewRect() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    bottom: 900,
    height: 40,
    left: 0,
    right: 100,
    top: 860,
    width: 100,
    x: 0,
    y: 860,
    toJSON: () => ({}),
  } as DOMRect);
}

type TestTimerId = number;
type TestSetInterval = (handler: TimerHandler, delay?: number, ...args: unknown[]) => TestTimerId;

function capturePoll() {
  const intervals: Array<() => void> = [];
  const capturedIds = new Set<TestTimerId>();
  let nextId = 1_000_000;
  const realSetInterval = window.setInterval.bind(window) as unknown as TestSetInterval;
  const realClearInterval = window.clearInterval.bind(window);
  const fakeSetInterval: TestSetInterval = (handler, delay, ...args) => {
    if (Number(delay) === BACKGROUND_POLL_MS && typeof handler === 'function') {
      const id = nextId++;
      capturedIds.add(id);
      intervals.push(handler as () => void);
      return id;
    }
    return realSetInterval(handler, delay, ...args);
  };
  vi.spyOn(window, 'setInterval').mockImplementation(
    fakeSetInterval as unknown as typeof window.setInterval,
  );
  vi.spyOn(window, 'clearInterval').mockImplementation((id) => {
    if (id != null && capturedIds.delete(id as unknown as TestTimerId)) {
      return;
    }
    realClearInterval(id);
  });
  return async () => {
    await waitFor(() => expect(intervals.length).toBeGreaterThan(0));
    const handler = intervals.at(-1);
    if (!handler) throw new Error('自动刷新未启动');
    await act(async () => {
      handler();
    });
  };
}

describe('政策、情报员工', () => {
  beforeEach(() => {
    sessionStorage.clear();
    if (!globalThis.crypto?.subtle || typeof globalThis.crypto.randomUUID !== 'function') {
      vi.stubGlobal('crypto', webcrypto);
    }
    vi.stubGlobal('Blob', NodeBlob);
    useSessionStore.setState({ status: 'signedIn', token: 'token-a', user });
  });

  afterEach(() => {
    cleanup();
    useSessionStore.setState({ status: 'signedOut', token: null, user: null });
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('读取已保存的简报计划，更新主题和时区，并暂停定时计划', async () => {
    const calls = mockServer((call) => {
      if (call.path === planPath && call.method === 'PUT') {
        if (calls.filter((call) => call.path === planPath).length === 1) {
          return Response.json({
            plan: {
              ...plan,
              spec: { ...plan.spec, topic: '循环经济' },
              time: '06:15',
              timezone: 'Asia/Tokyo',
            },
          });
        }
        return Response.json({
          plan: {
            ...plan,
            enabled: false,
            spec: { ...plan.spec, topic: '循环经济' },
            time: '06:15',
            timezone: 'Asia/Tokyo',
            nextRunAt: undefined,
          },
        });
      }
    });
    render(<PolicyIntelligence />);

    expect(await screen.findByDisplayValue('制造业减排')).toBe(topicField());
    expect(timeField()).toHaveValue('07:30');
    expect(timezoneField()).toHaveValue('Asia/Shanghai');
    expect(scheduleSwitch()).toBeChecked();
    expect(screen.getByText('已启用')).toBeVisible();
    expect(screen.queryByText('私有表格')).not.toBeInTheDocument();

    fireEvent.change(topicField(), { target: { value: ' 循环经济 ' } });
    fireEvent.change(timeField(), { target: { value: '06:15' } });
    fireEvent.change(timezoneField(), { target: { value: 'Asia/Tokyo' } });
    fireEvent.click(saveButton());

    expect(await screen.findByText('计划已保存。')).toBeVisible();
    expect(topicField()).toHaveValue('循环经济');
    fireEvent.click(scheduleSwitch());
    expect(screen.getByText('已启用')).toBeVisible();
    fireEvent.click(saveButton());
    expect(await screen.findByText('已暂停')).toBeVisible();
    const writes = calls.filter(({ method }) => method === 'PUT');
    expect(writes.map(({ path, body }) => ({ path, body }))).toEqual([
      {
        path: planPath,
        body: {
          enabled: true,
          time: '06:15',
          timezone: 'Asia/Tokyo',
          weekdays: [],
          spec: { topic: '循环经济', sourcePath: 'sources.txt', recipient: 'a@example.test' },
        },
      },
      {
        path: planPath,
        body: {
          enabled: false,
          time: '06:15',
          timezone: 'Asia/Tokyo',
          weekdays: [],
          spec: { topic: '循环经济', sourcePath: 'sources.txt', recipient: 'a@example.test' },
        },
      },
    ]);
    expect(writes[0]?.headers.get('Authorization')).toBe('Bearer token-a');
  });

  const legacyVariants: Array<[string, number[] | null | undefined]> = [
    ['缺少 weekdays 字段', undefined],
    ['weekdays 为 null', null],
  ];
  it.each(legacyVariants)(
    '把%s的旧计划视为每天，并在保存时显式提交空运行日',
    async (_name, weekdays) => {
      const legacy: ApiCloudAgentPlan = { ...plan, weekdays };
      const calls = mockServer((call) => {
        if (call.path === `${workspacePath}/agent/plans` && call.method === 'GET') {
          return Response.json({ items: [legacy] });
        }
        if (call.path === planPath && call.method === 'PUT') {
          expect((call.body as { weekdays?: number[] }).weekdays).toEqual([]);
          return Response.json({ plan: legacy });
        }
      });
      render(<PolicyIntelligence />);

      expect(await screen.findByDisplayValue('制造业减排')).toBe(topicField());
      expect(screen.getByRole('radio', { name: '每天' })).toBeChecked();
      expect(screen.getByRole('radio', { name: '每周' })).not.toBeChecked();
      expect(screen.getByLabelText('每天时间')).toHaveValue('07:30');
      expect(screen.queryByRole('checkbox', { name: '周一' })).not.toBeInTheDocument();

      fireEvent.click(saveButton());
      expect(await screen.findByText('计划已保存。')).toBeVisible();
      expect(
        calls.filter(({ path, method }) => path === planPath && method === 'PUT'),
      ).toHaveLength(1);
    },
  );

  it('恢复每周计划的运行日，按 ISO 顺序保存，并可显式切回每天', async () => {
    let savedPlan: ApiCloudAgentPlan = { ...plan, weekdays: [5, 1, 3] };
    const writes: unknown[] = [];
    mockServer((call) => {
      if (call.path === `${workspacePath}/agent/plans` && call.method === 'GET') {
        return Response.json({ items: [savedPlan] });
      }
      if (call.path === planPath && call.method === 'PUT') {
        writes.push(call.body);
        const { weekdays } = call.body as { weekdays: number[] };
        savedPlan = { ...plan, weekdays: weekdays.length > 0 ? weekdays : undefined };
        return Response.json({ plan: savedPlan });
      }
    });
    const { container } = render(<PolicyIntelligence />);

    expect(await screen.findByDisplayValue('制造业减排')).toBe(topicField());
    expect(screen.getByRole('radio', { name: '每周' })).toBeChecked();
    expect(screen.getByRole('radio', { name: '每天' })).not.toBeChecked();
    expect(screen.getByLabelText('运行时间')).toHaveValue('07:30');
    expect(container.querySelector('.policy-next time')?.getAttribute('datetime')).toBe(
      plan.nextRunAt,
    );
    expect(screen.getByRole('checkbox', { name: '周一' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '周二' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: '周三' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '周五' })).toBeChecked();

    fireEvent.click(saveButton());
    expect(await screen.findByText('计划已保存。')).toBeVisible();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      weekdays: [1, 3, 5],
      time: '07:30',
      spec: { topic: '制造业减排', sourcePath: 'sources.txt', recipient: 'a@example.test' },
    });
    expect(container.querySelector('.policy-next time')?.getAttribute('datetime')).toBe(
      plan.nextRunAt,
    );

    fireEvent.click(screen.getByRole('radio', { name: '每天' }));
    expect(screen.queryByRole('checkbox', { name: '周一' })).not.toBeInTheDocument();
    fireEvent.click(saveButton());
    expect(await screen.findByText('计划已保存。')).toBeVisible();
    expect(writes).toHaveLength(2);
    expect(writes[1]).toMatchObject({ weekdays: [] });
    expect(screen.getByRole('radio', { name: '每天' })).toBeChecked();
  });

  it('每周计划未选择运行日时阻止保存并提示', async () => {
    const calls = mockServer();
    render(<PolicyIntelligence />);

    await screen.findByDisplayValue('制造业减排');
    fireEvent.click(screen.getByRole('radio', { name: '每周' }));
    expect(screen.getByLabelText('运行时间')).toHaveValue('07:30');
    fireEvent.click(saveButton());

    expect(await screen.findByRole('alert')).toHaveTextContent('至少需要选择一天');
    expect(calls.some(({ path, method }) => path === planPath && method === 'PUT')).toBe(false);

    fireEvent.click(screen.getByRole('checkbox', { name: '周二' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('拒绝无效时区，保存失败时保留修改且沿用服务端状态', async () => {
    const calls = mockServer((call) => {
      if (call.path === planPath) return Response.json({ code: 'INTERNAL_ERROR' }, { status: 500 });
    });
    render(<PolicyIntelligence />);

    await screen.findByDisplayValue('制造业减排');
    fireEvent.change(timezoneField(), { target: { value: 'Mars/Olympus' } });
    fireEvent.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('有效的时区');
    expect(calls.some(({ method }) => method === 'PUT')).toBe(false);

    fireEvent.change(timezoneField(), { target: { value: 'Europe/Paris' } });
    fireEvent.click(scheduleSwitch());
    fireEvent.click(saveButton());
    expect(await screen.findByText('无法保存计划，请重试。')).toBeVisible();
    expect(screen.getByText('已启用')).toBeVisible();
    expect(scheduleSwitch()).not.toBeChecked();
    expect(timezoneField()).toHaveValue('Europe/Paris');
    expect(screen.queryByText('计划已保存。')).not.toBeInTheDocument();
  });

  it('已保存计划显示脱敏邮件目标；未保存的站内通知选择不发起运行', async () => {
    const emailPlan: ApiCloudAgentPlan = {
      ...plan,
      enabled: false,
      time: '09:10',
      timezone: 'Europe/Berlin',
      weekdays: [1, 4],
      spec: {
        topic: '制造业减排',
        sourcePath: 'sources/legacy.csv',
        recipient: 'legacy@mock.invalid',
      },
    };
    const calls = mockServer((call) => {
      if (call.path === `${workspacePath}/agent/plans` && call.method === 'GET') {
        return Response.json({ items: [emailPlan] });
      }
    });
    render(<PolicyIntelligence />);

    expect(await screen.findByDisplayValue('制造业减排')).toBe(topicField());
    expect(screen.getByText('站内通知')).toBeVisible();
    expect(screen.getByText(/现有已保存计划同时配置了邮件目标/)).toHaveTextContent(
      'l***@mock.invalid',
    );
    expect(screen.queryByText(/legacy@mock\.invalid/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: '保存后只保留站内通知' }));
    expect(screen.getByText(/保存前不会发起新的运行/)).toBeVisible();
    // The unsaved choice must not rewrite what the saved plan currently does.
    expect(screen.getByText(/现有已保存计划同时配置了邮件目标/)).toHaveTextContent(
      'l***@mock.invalid',
    );

    const runButton = screen.getByRole('button', { name: '立即生成' });
    expect(runButton).toBeDisabled();
    fireEvent.click(runButton);
    expect(calls.filter(({ path, method }) => path === runPath && method === 'POST')).toHaveLength(
      0,
    );

    // Reading history remains available while the removal choice is unsaved.
    const runGets = () =>
      calls.filter(({ path, method }) => path.startsWith(`${runPath}?`) && method === 'GET').length;
    const beforeRefresh = runGets();
    fireEvent.click(screen.getByRole('button', { name: '刷新运行记录' }));
    await waitFor(() => expect(runGets()).toBe(beforeRefresh + 1));
  });

  it('投递更改未保存时不会从失败回执重新生成', async () => {
    const emailPlan: ApiCloudAgentPlan = {
      ...plan,
      spec: {
        topic: '制造业减排',
        sourcePath: 'sources/legacy.csv',
        recipient: 'legacy@mock.invalid',
      },
    };
    const failedRun: ApiCloudAgentRun = {
      ...run,
      id: 'run-failed',
      status: 'failed',
      result: undefined,
      error: '生成失败',
      clientKey: undefined,
    };
    const calls = mockServer((call) => {
      if (call.path === `${workspacePath}/agent/plans` && call.method === 'GET') {
        return Response.json({ items: [emailPlan] });
      }
      if (call.path.startsWith(`${runPath}?`) && call.method === 'GET') {
        return Response.json({ items: [failedRun] });
      }
    });
    render(<PolicyIntelligence />);

    expect(await screen.findByDisplayValue('制造业减排')).toBe(topicField());
    fireEvent.click(screen.getByRole('checkbox', { name: '保存后只保留站内通知' }));

    const retryButton = screen.getByRole('button', { name: '按当前计划重新生成' });
    expect(retryButton).toBeDisabled();
    fireEvent.click(retryButton);
    expect(screen.getByText(/投递更改尚未保存/)).toBeVisible();
    expect(calls.filter(({ path, method }) => path === runPath && method === 'POST')).toHaveLength(
      0,
    );
  });

  it('保存站内通知选择会清空收件邮箱，并保留计划其余字段与作用域', async () => {
    const emailPlan: ApiCloudAgentPlan = {
      ...plan,
      enabled: false,
      time: '09:10',
      timezone: 'Europe/Berlin',
      weekdays: [1, 4],
      spec: {
        topic: '制造业减排',
        sourcePath: 'sources/legacy.csv',
        recipient: 'legacy@mock.invalid',
      },
    };
    let putBody: unknown;
    const calls = mockServer((call) => {
      if (call.path === `${workspacePath}/agent/plans` && call.method === 'GET') {
        return Response.json({ items: [emailPlan] });
      }
      if (call.path === planPath && call.method === 'PUT') {
        putBody = call.body;
        return Response.json({
          plan: { ...emailPlan, spec: { ...emailPlan.spec, recipient: '' } },
        });
      }
    });
    render(<PolicyIntelligence />);

    expect(await screen.findByDisplayValue('制造业减排')).toBe(topicField());
    fireEvent.click(screen.getByRole('checkbox', { name: '保存后只保留站内通知' }));
    fireEvent.click(saveButton());

    expect(await screen.findByText('计划已保存。')).toBeVisible();
    expect(putBody).toEqual({
      enabled: false,
      time: '09:10',
      timezone: 'Europe/Berlin',
      weekdays: [1, 4],
      spec: {
        topic: '制造业减排',
        sourcePath: 'sources/legacy.csv',
        recipient: '',
      },
    });
    const writes = calls.filter(({ path, method }) => path === planPath && method === 'PUT');
    expect(writes).toHaveLength(1);
    expect(writes[0]?.headers.get('Authorization')).toBe('Bearer token-a');
    expect(
      screen.queryByRole('checkbox', { name: '保存后只保留站内通知' }),
    ).not.toBeInTheDocument();
    expect(screen.getByText('站内通知')).toBeVisible();
  });

  it('未选择清除时普通保存保留现有邮件目标', async () => {
    const emailPlan: ApiCloudAgentPlan = {
      ...plan,
      spec: {
        topic: '制造业减排',
        sourcePath: 'sources/legacy.csv',
        recipient: 'legacy@mock.invalid',
      },
    };
    let putBody: unknown;
    mockServer((call) => {
      if (call.path === `${workspacePath}/agent/plans` && call.method === 'GET') {
        return Response.json({ items: [emailPlan] });
      }
      if (call.path === planPath && call.method === 'PUT') {
        putBody = call.body;
        return Response.json({
          plan: {
            ...emailPlan,
            spec: { ...emailPlan.spec, topic: '循环经济' },
          },
        });
      }
    });
    render(<PolicyIntelligence />);

    expect(await screen.findByDisplayValue('制造业减排')).toBe(topicField());
    fireEvent.change(topicField(), { target: { value: '循环经济' } });
    fireEvent.click(saveButton());

    expect(await screen.findByText('计划已保存。')).toBeVisible();
    expect(putBody).toMatchObject({
      spec: {
        topic: '循环经济',
        sourcePath: 'sources/legacy.csv',
        recipient: 'legacy@mock.invalid',
      },
    });
    expect(screen.getByRole('checkbox', { name: '保存后只保留站内通知' })).not.toBeChecked();
    expect(screen.getByText(/现有已保存计划同时配置了邮件目标/)).toHaveTextContent(
      'l***@mock.invalid',
    );
  });

  const deliveryStateVariants: Array<[string, ApiCloudAgentPlan | undefined]> = [
    ['尚未保存计划', undefined],
    [
      '已保存计划的收件邮箱为空',
      {
        ...plan,
        spec: { topic: '制造业减排', sourcePath: 'sources.txt', recipient: '   ' },
      },
    ],
  ];
  it.each(deliveryStateVariants)(
    '%s时只显示站内通知，不从账号推断邮件目标',
    async (_name, savedPlan) => {
      mockServer((call) => {
        if (call.path === `${workspacePath}/agent/plans` && call.method === 'GET') {
          return Response.json({ items: savedPlan ? [savedPlan] : [] });
        }
      });
      render(<PolicyIntelligence />);

      expect(await screen.findByText('站内通知')).toBeVisible();
      expect(
        screen.queryByRole('checkbox', { name: '保存后只保留站内通知' }),
      ).not.toBeInTheDocument();
      expect(screen.queryByText(/a@example\.test/)).not.toBeInTheDocument();
    },
  );

  it('用保存过的计划手动发起运行，网络失败后以同一请求标识重试', async () => {
    const attempts: string[] = [];
    mockServer((call) => {
      if (call.path === runPath && call.method === 'POST') {
        expect(call.body).toEqual({
          skill: 'daily-brief',
          expectedPlan: { enabled: true, spec: plan.spec },
        });
        const key = call.headers.get('Idempotency-Key');
        if (!key) throw new Error('缺少幂等键');
        attempts.push(key);
        if (attempts.length === 1) return Promise.reject(new TypeError('Network error'));
        return Response.json(
          {
            ...run,
            id: 'run-new',
            spec: plan.spec,
            status: 'queued',
            trigger: 'manual',
            clientKey: key,
          },
          { status: 202 },
        );
      }
    });
    render(<PolicyIntelligence />);

    const submit = await screen.findByRole('button', { name: '立即生成' });
    fireEvent.click(submit);
    expect(await screen.findByRole('alert')).toHaveTextContent('无法连接控制面');
    fireEvent.click(submit);
    expect(await screen.findByText('等待执行')).toBeVisible();
    expect(screen.getByText('手动触发')).toBeVisible();
    expect(attempts).toEqual([attempts[0], attempts[0]]);
  });

  it('手动运行守卫保留 FEFF 主题并按 Go 规则规范化来源路径', async () => {
    const feff = String.fromCharCode(0xfeff);
    const savedPlan: ApiCloudAgentPlan = {
      ...plan,
      spec: {
        topic: feff,
        sourcePath: feff + ' /data/bids.csv ',
        recipient: ' ops@example.com ',
      },
    };
    let posted: unknown;
    mockServer((call) => {
      if (call.path === `${workspacePath}/agent/plans` && call.method === 'GET') {
        return Response.json({ items: [savedPlan] });
      }
      if (call.path === runPath && call.method === 'POST') {
        const key = call.headers.get('Idempotency-Key');
        if (!key) throw new Error('缺少幂等键');
        posted = call.body;
        return Response.json(
          queuedRun({
            id: 'run-feff',
            trigger: 'manual',
            spec: savedPlan.spec,
            clientKey: key,
          }),
          { status: 202 },
        );
      }
    });
    render(<PolicyIntelligence />);

    fireEvent.click(await screen.findByRole('button', { name: '立即生成' }));

    expect(await screen.findByText('已提交运行。刷新记录可查看进度。')).toBeVisible();
    expect(posted).toEqual({
      skill: 'daily-brief',
      expectedPlan: {
        enabled: true,
        spec: {
          topic: feff,
          sourcePath: feff + ' /data/bids.csv',
          recipient: 'ops@example.com',
        },
      },
    });
  });

  it('回执的 clientKey 与请求不一致时保留待处理标识且不按成功处理', async () => {
    const posts: string[] = [];
    mockServer((call) => {
      if (call.path === runPath && call.method === 'POST') {
        const key = call.headers.get('Idempotency-Key');
        if (!key) throw new Error('缺少幂等键');
        posts.push(key);
        return Response.json(
          queuedRun({
            id: 'run-wrong-key',
            trigger: 'manual',
            spec: plan.spec,
            clientKey: '00000000-0000-4000-8000-000000000000',
          }),
          { status: 202 },
        );
      }
    });
    render(<PolicyIntelligence />);

    fireEvent.click(await screen.findByRole('button', { name: '立即生成' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('服务端回执与当前请求不一致');
    expect(screen.queryByText('已提交运行。刷新记录可查看进度。')).not.toBeInTheDocument();
    expect(posts).toHaveLength(1);
    const retained = findIntentStorageFor(intentScope);
    expect(retained).not.toBeNull();
    expect(
      (JSON.parse(retained?.value ?? '{}') as { idempotencyKey?: string }).idempotencyKey,
    ).toBe(posts[0]);
    expect(screen.getByRole('button', { name: '恢复上次运行' })).toBeVisible();
  });

  it.each([
    ['更换主题后提交新运行', '循环经济', false],
    ['仅调整定时设置后重试原运行', '制造业减排', true],
  ])('%s', async (_name, topic, sameIntent) => {
    let savedPlan = plan;
    const byKey = new Map<string, ApiCloudAgentRun>();
    const attempts: string[] = [];
    mockServer((call) => {
      if (call.path === `${workspacePath}/agent/plans` && call.method === 'GET') {
        return Response.json({ items: [savedPlan] });
      }
      if (call.path === planPath && call.method === 'PUT') {
        savedPlan = { ...plan, time: '06:15', spec: { ...plan.spec, topic } };
        return Response.json({ plan: savedPlan });
      }
      if (call.path !== runPath || call.method !== 'POST') return;

      const key = call.headers.get('Idempotency-Key');
      if (!key) throw new Error('缺少幂等键');
      attempts.push(key);
      const existing = byKey.get(key);
      if (existing) return Response.json(existing, { status: 202 });
      const item: ApiCloudAgentRun = {
        ...run,
        id: 'run-' + (byKey.size + 1),
        spec: savedPlan.spec,
        status: 'queued',
        trigger: 'manual',
        clientKey: key,
        result: undefined,
        attempts: 0,
        scheduledAt: undefined,
        finishedAt: undefined,
      };
      byKey.set(key, item);
      if (attempts.length === 1)
        return Promise.reject(new TypeError('Network error after enqueue'));
      return Response.json(item, { status: 202 });
    });
    render(<PolicyIntelligence />);

    const submit = await screen.findByRole('button', { name: '立即生成' });
    fireEvent.click(submit);
    expect(await screen.findByRole('alert')).toHaveTextContent('无法连接控制面');

    fireEvent.change(topicField(), { target: { value: topic } });
    fireEvent.change(timeField(), { target: { value: '06:15' } });
    fireEvent.click(saveButton());
    expect(await screen.findByText('计划已保存。')).toBeVisible();
    // Saving the changed plan must not implicitly resend anything.
    expect(attempts).toHaveLength(1);
    if (sameIntent) {
      fireEvent.click(submit);
    } else {
      // A changed plan never reuses the old identifier implicitly; the user
      // must explicitly confirm a new run before a new key is sent. The plan
      // comparison runs asynchronously, and until it settles the transient
      // "uncertain" panel also exposes a "确认并新建运行" button. Wait for the
      // settled changed state so the primary action is the disabled
      // "待确认上次提交" button, then confirm explicitly.
      await waitFor(() =>
        expect(screen.getByRole('button', { name: '待确认上次提交' })).toBeDisabled(),
      );
      expect(screen.getByRole('button', { name: '确认并新建运行' })).toBeVisible();
      expect(attempts).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: '确认并新建运行' }));
    }

    expect(await screen.findByText('等待执行')).toBeVisible();
    expect(screen.getByText(topic)).toBeVisible();
    expect(attempts).toHaveLength(2);
    expect(attempts[1] === attempts[0]).toBe(sameIntent);
  });

  it('响应丢失后重新挂载同一标签页时按同一 clientKey 恢复服务端状态，不再提交', async () => {
    let clientKey: string | null = null;
    const posts: string[] = [];
    mockServer((call) => {
      if (call.path === runPath && call.method === 'POST') {
        const key = call.headers.get('Idempotency-Key');
        if (!key) throw new Error('缺少幂等键');
        posts.push(key);
        clientKey = key;
        return Promise.reject(new TypeError('Network error after enqueue'));
      }
      if (clientKey && call.path.startsWith(`${runPath}?`) && call.method === 'GET') {
        return Response.json({
          items: [
            queuedRun({
              id: 'run-lost',
              trigger: 'manual',
              spec: plan.spec,
              clientKey,
            }),
          ],
        });
      }
    });
    const first = render(<PolicyIntelligence />);
    fireEvent.click(await screen.findByRole('button', { name: '立即生成' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('无法连接控制面');
    expect(posts).toHaveLength(1);

    const stored = findIntentStorage();
    expect(stored).not.toBeNull();
    const record = JSON.parse(stored?.value ?? '{}') as Record<string, unknown>;
    expect(Object.keys(record).sort()).toEqual(['fingerprint', 'idempotencyKey']);
    expect(stored?.value).not.toContain('token-a');
    expect(stored?.value).not.toContain('制造业减排');
    expect(stored?.value).not.toContain('sources.txt');

    first.unmount();
    render(<PolicyIntelligence />);

    expect(await screen.findByText('等待执行')).toBeVisible();
    expect(await screen.findByText('已恢复上次手动运行的状态：等待执行。')).toBeVisible();
    expect(posts).toHaveLength(1);
    await waitFor(() => expect(findIntentStorage()).toBeNull());
  });

  it('重新打开时已知的已取消运行直接恢复状态，不发起提交', async () => {
    const seeded = await seedPendingIntent();
    const canceled: ApiCloudAgentRun = {
      ...run,
      id: 'run-canceled',
      trigger: 'manual',
      status: 'canceled',
      spec: plan.spec,
      result: undefined,
      clientKey: seeded.intent.idempotencyKey,
      finishedAt: '2026-12-04T23:35:00Z',
      updatedAt: '2026-12-04T23:35:00Z',
    };
    const posts: string[] = [];
    mockServer((call) => {
      if (call.path === runPath && call.method === 'POST') {
        posts.push(call.headers.get('Idempotency-Key') ?? '');
        return Response.json(canceled, { status: 202 });
      }
      if (call.path.startsWith(`${runPath}?`) && call.method === 'GET') {
        return Response.json({ items: [canceled] });
      }
    });
    render(<PolicyIntelligence />);

    expect(await screen.findByText('已取消')).toBeVisible();
    expect(await screen.findByText('已恢复上次手动运行的状态：已取消。')).toBeVisible();
    expect(posts).toHaveLength(0);
    await waitFor(() => expect(findIntentStorage()).toBeNull());
  });

  it('计划已变更时不会静默换用新标识，只有明确确认新建运行后才按新计划提交', async () => {
    const seeded = await seedPendingIntent();
    const changedPlan: ApiCloudAgentPlan = {
      ...plan,
      spec: { ...plan.spec, topic: '循环经济' },
    };
    const posts: string[] = [];
    const bodies: unknown[] = [];
    mockServer((call) => {
      if (call.path === `${workspacePath}/agent/plans` && call.method === 'GET') {
        return Response.json({ items: [changedPlan] });
      }
      if (call.path === runPath && call.method === 'POST') {
        const key = call.headers.get('Idempotency-Key');
        if (!key) throw new Error('缺少幂等键');
        posts.push(key);
        bodies.push(call.body);
        return Response.json(
          queuedRun({
            id: 'run-changed',
            trigger: 'manual',
            spec: changedPlan.spec,
            clientKey: key,
          }),
          { status: 202 },
        );
      }
    });
    render(<PolicyIntelligence />);

    const confirm = await screen.findByRole('button', {
      name: '确认并新建运行',
    });
    expect(screen.getByRole('button', { name: '待确认上次提交' })).toBeDisabled();
    expect(posts).toHaveLength(0);

    fireEvent.click(confirm);

    expect(
      await screen.findByText(
        '已按当前已保存的计划提交一次新的运行。上次运行不会被取消，仍可能继续执行并计费。',
      ),
    ).toBeVisible();
    expect(posts).toHaveLength(1);
    expect(posts[0]).not.toBe(seeded.intent.idempotencyKey);
    expect(bodies[0]).toEqual({
      skill: 'daily-brief',
      expectedPlan: { enabled: true, spec: changedPlan.spec },
    });
    await waitFor(() => expect(findIntentStorage()).toBeNull());
  });

  it('确认新建运行前重新读取计划：计划已变化时不提交、保留旧标识，再次确认后才按最新计划提交', async () => {
    const seeded = await seedPendingIntent();
    const shownPlan: ApiCloudAgentPlan = {
      ...plan,
      spec: { ...plan.spec, topic: '循环经济' },
    };
    const freshPlan: ApiCloudAgentPlan = {
      ...plan,
      enabled: false,
      spec: { ...plan.spec, topic: '新能源产业政策' },
    };
    let planReads = 0;
    const posts: Array<{ key: string; body: unknown; auth: string | null }> = [];
    mockServer((call) => {
      if (call.path === `${workspacePath}/agent/plans` && call.method === 'GET') {
        planReads += 1;
        return Response.json({ items: [planReads === 1 ? shownPlan : freshPlan] });
      }
      if (call.path.startsWith(`${runPath}?`) && call.method === 'GET') {
        expect(new URL(call.path, 'https://os.example.test').searchParams.get('skill')).toBe(
          'daily-brief',
        );
        return Response.json({ items: [] });
      }
      if (call.path === runPath && call.method === 'POST') {
        const key = call.headers.get('Idempotency-Key');
        if (!key) throw new Error('缺少幂等键');
        posts.push({ key, body: call.body, auth: call.headers.get('Authorization') });
        return Response.json(
          queuedRun({
            id: 'run-new-plan',
            trigger: 'manual',
            spec: freshPlan.spec,
            clientKey: key,
          }),
          { status: 202 },
        );
      }
    });
    render(<PolicyIntelligence />);

    expect(await screen.findByText(/上次运行可能继续执行并计费/)).toBeVisible();
    fireEvent.click(await screen.findByRole('button', { name: '确认并新建运行' }));

    expect(
      await screen.findByText(
        '已保存计划与确认时不同，已更新为最新计划。请核对后再次确认；上次运行的请求标识仍保留。',
      ),
    ).toBeVisible();
    expect(planReads).toBe(2);
    expect(posts).toHaveLength(0);
    const retained = findIntentStorageFor(intentScope);
    expect(retained).not.toBeNull();
    expect(
      (JSON.parse(retained?.value ?? '{}') as { idempotencyKey?: string }).idempotencyKey,
    ).toBe(seeded.intent.idempotencyKey);
    expect(topicField()).toHaveValue('新能源产业政策');
    expect(scheduleSwitch()).not.toBeChecked();
    expect(screen.getByText('已暂停')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '确认并新建运行' }));

    expect(
      await screen.findByText(
        '已按当前已保存的计划提交一次新的运行。上次运行不会被取消，仍可能继续执行并计费。',
      ),
    ).toBeVisible();
    expect(planReads).toBe(3);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.key).not.toBe(seeded.intent.idempotencyKey);
    expect(posts[0]?.body).toEqual({
      skill: 'daily-brief',
      expectedPlan: { enabled: false, spec: freshPlan.spec },
    });
    expect(posts[0]?.auth).toBe('Bearer token-a');
    await waitFor(() => expect(findIntentStorageFor(intentScope)).toBeNull());
  });

  it('最近记录中没有旧标识时明确提示可能仍在执行，旧结果出现后仍按同一标识恢复', async () => {
    const seeded = await seedPendingIntent();
    const recovered = queuedRun({
      id: 'run-late',
      trigger: 'manual',
      spec: plan.spec,
      clientKey: seeded.intent.idempotencyKey,
    });
    let runReads = 0;
    const posts: string[] = [];
    mockServer((call) => {
      if (call.path.startsWith(`${runPath}?`) && call.method === 'GET') {
        runReads += 1;
        expect(new URL(call.path, 'https://os.example.test').searchParams.get('skill')).toBe(
          'daily-brief',
        );
        return Response.json({ items: runReads === 1 ? [] : [recovered] });
      }
      if (call.path === runPath && call.method === 'POST') {
        posts.push(call.headers.get('Idempotency-Key') ?? '');
        return Response.json(recovered, { status: 202 });
      }
    });
    render(<PolicyIntelligence />);

    expect(await screen.findByText(/未在最近 20 条运行记录中找到上次提交的运行/)).toBeVisible();
    expect(
      screen.getByText(/上次运行可能继续执行并计费；确认后会按当前已保存的计划创建一次新的运行。/),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: '恢复上次运行' })).toBeVisible();
    expect(posts).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: '刷新运行记录' }));

    expect(await screen.findByText('已恢复上次手动运行的状态：等待执行。')).toBeVisible();
    expect(screen.getAllByText('等待执行').length).toBeGreaterThan(0);
    expect(posts).toHaveLength(0);
    expect(runReads).toBe(2);
    await waitFor(() => expect(findIntentStorageFor(intentScope)).toBeNull());
  });

  it('确认新建运行只释放本标签页当前标识，并明确不会取消上次运行', async () => {
    const seeded = await seedPendingIntent();
    const otherScope = { ...intentScope, userId: 'user-b' };
    const other = await createManualRunIntent(otherScope).begin({
      enabled: true,
      spec: plan.spec,
    });
    if (!other.ok) throw new Error(other.message);
    const changedPlan: ApiCloudAgentPlan = {
      ...plan,
      spec: { ...plan.spec, topic: '循环经济' },
    };
    const posts: string[] = [];
    mockServer((call) => {
      if (call.path === `${workspacePath}/agent/plans` && call.method === 'GET') {
        return Response.json({ items: [changedPlan] });
      }
      if (call.path.startsWith(`${runPath}?`) && call.method === 'GET') {
        return Response.json({ items: [] });
      }
      if (call.path === runPath && call.method === 'POST') {
        const key = call.headers.get('Idempotency-Key');
        if (!key) throw new Error('缺少幂等键');
        posts.push(key);
        return Response.json(
          queuedRun({
            id: 'run-scoped',
            trigger: 'manual',
            spec: changedPlan.spec,
            clientKey: key,
          }),
          { status: 202 },
        );
      }
    });
    render(<PolicyIntelligence />);

    expect(await screen.findByText(/上次运行可能继续执行并计费/)).toBeVisible();
    fireEvent.click(await screen.findByRole('button', { name: '确认并新建运行' }));

    expect(
      await screen.findByText(
        '已按当前已保存的计划提交一次新的运行。上次运行不会被取消，仍可能继续执行并计费。',
      ),
    ).toBeVisible();
    expect(screen.queryByText(/已放弃旧提交/)).not.toBeInTheDocument();
    expect(posts).toHaveLength(1);
    expect(posts[0]).not.toBe(seeded.intent.idempotencyKey);

    await waitFor(() => expect(findIntentStorageFor(intentScope)).toBeNull());
    const remaining = findIntentStorageFor(otherScope);
    expect(remaining).not.toBeNull();
    expect(
      (JSON.parse(remaining?.value ?? '{}') as { idempotencyKey?: string }).idempotencyKey,
    ).toBe(other.intent.idempotencyKey);
  });

  it('重新挂载后服务端尚无记录时不自动提交，明确恢复才沿用同一标识和计划守卫', async () => {
    const seeded = await seedPendingIntent();
    const posts: string[] = [];
    const bodies: unknown[] = [];
    mockServer((call) => {
      if (call.path === runPath && call.method === 'POST') {
        const key = call.headers.get('Idempotency-Key');
        if (!key) throw new Error('缺少幂等键');
        posts.push(key);
        bodies.push(call.body);
        return Response.json(
          queuedRun({
            id: 'run-resumed',
            trigger: 'manual',
            spec: plan.spec,
            clientKey: key,
          }),
          { status: 202 },
        );
      }
    });
    render(<PolicyIntelligence />);

    const resume = await screen.findByRole('button', { name: '恢复上次运行' });
    expect(posts).toHaveLength(0);
    fireEvent.click(resume);

    expect(await screen.findByText('已恢复上次手动运行。')).toBeVisible();
    expect(posts).toEqual([seeded.intent.idempotencyKey]);
    expect(bodies[0]).toEqual({
      skill: 'daily-brief',
      expectedPlan: { enabled: true, spec: plan.spec },
    });
    await waitFor(() => expect(findIntentStorage()).toBeNull());
  });

  it('渲染后其他入口写入共享标识时，立即生成不提交并等待明确恢复', async () => {
    const posts: string[] = [];
    mockServer((call) => {
      if (call.path === runPath && call.method === 'POST') {
        const key = call.headers.get('Idempotency-Key');
        if (!key) throw new Error('缺少幂等键');
        posts.push(key);
        return Response.json(
          queuedRun({
            id: 'run-shared',
            trigger: 'manual',
            spec: plan.spec,
            clientKey: key,
          }),
          { status: 202 },
        );
      }
    });
    render(<PolicyIntelligence />);

    const submit = await screen.findByRole('button', { name: '立即生成' });
    // Another surface in the same tab accepts a manual request after this
    // view rendered, so its durable key is not part of the initial state.
    const shared = await createManualRunIntent(intentScope).begin({
      enabled: true,
      spec: plan.spec,
    });
    if (!shared.ok) throw new Error(shared.message);

    fireEvent.click(submit);

    expect(await screen.findByText(/未在最近 20 条运行记录中找到上次提交的运行/)).toBeVisible();
    expect(posts).toHaveLength(0);
    expect(screen.getByRole('button', { name: '恢复上次运行' })).toBeVisible();
    // The click adopted the shared key instead of minting a throwaway one.
    const retained = findIntentStorageFor(intentScope);
    expect(
      (JSON.parse(retained?.value ?? '{}') as { idempotencyKey?: string }).idempotencyKey,
    ).toBe(shared.intent.idempotencyKey);

    fireEvent.click(screen.getByRole('button', { name: '恢复上次运行' }));

    expect(await screen.findByText('已恢复上次手动运行。')).toBeVisible();
    expect(posts).toEqual([shared.intent.idempotencyKey]);
  });

  it('待处理标识在本地丢失后，明确恢复不会生成新的请求标识', async () => {
    await seedPendingIntent();
    const posts: string[] = [];
    mockServer((call) => {
      if (call.path === runPath && call.method === 'POST') {
        posts.push(call.headers.get('Idempotency-Key') ?? '');
        return Response.json(queuedRun({ trigger: 'manual' }), { status: 202 });
      }
    });
    render(<PolicyIntelligence />);

    const resume = await screen.findByRole('button', { name: '恢复上次运行' });
    // The UI still holds the intent it read on mount, but the durable record
    // is gone by the time the user explicitly resumes it.
    sessionStorage.clear();
    fireEvent.click(resume);

    expect(
      await screen.findByText('上次运行标识已不在本标签页中，请刷新运行记录后再试。'),
    ).toBeVisible();
    expect(posts).toHaveLength(0);
    expect(findIntentStorage()).toBeNull();
    expect(screen.queryByRole('button', { name: '恢复上次运行' })).not.toBeInTheDocument();
  });

  it('服务端返回 PLAN_CHANGED 时不自动重发，并刷新计划要求再次确认', async () => {
    const seeded = await seedPendingIntent();
    const posts: string[] = [];
    let planReads = 0;
    mockServer((call) => {
      if (call.path === `${workspacePath}/agent/plans` && call.method === 'GET') {
        planReads += 1;
        return Response.json({ items: [plan] });
      }
      if (call.path === runPath && call.method === 'POST') {
        posts.push(call.headers.get('Idempotency-Key') ?? '');
        return Response.json({ code: 'PLAN_CHANGED' }, { status: 409 });
      }
    });
    render(<PolicyIntelligence />);

    fireEvent.click(await screen.findByRole('button', { name: '恢复上次运行' }));

    // The transient "same plan" panel can expose a confirm action while the
    // conflict refresh is still in flight. Wait for the refreshed plan notice
    // and the settled, enabled confirmation action before asserting.
    await waitFor(() => {
      expect(screen.getByText('已读取服务端最新计划，请核对后再次确认。')).toBeVisible();
      expect(screen.getByRole('button', { name: '确认并新建运行' })).toBeEnabled();
    });
    expect(screen.getByRole('button', { name: '确认并新建运行' })).toBeVisible();
    expect(planReads).toBe(2);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toBe(seeded.intent.idempotencyKey);
    const retained = findIntentStorageFor(intentScope);
    expect(retained).not.toBeNull();
    expect(
      (JSON.parse(retained?.value ?? '{}') as { idempotencyKey?: string }).idempotencyKey,
    ).toBe(seeded.intent.idempotencyKey);
    expect(screen.getByRole('button', { name: '待确认上次提交' })).toBeDisabled();
  });

  it('PLAN_CHANGED 刷新计划时保留未保存的草稿，并再次要求确认', async () => {
    await seedPendingIntent();
    const changedPlan: ApiCloudAgentPlan = {
      ...plan,
      spec: { ...plan.spec, topic: '循环经济' },
    };
    const posts: Array<{ key: string; body: unknown }> = [];
    mockServer((call) => {
      if (call.path === `${workspacePath}/agent/plans` && call.method === 'GET') {
        return Response.json({ items: [posts.length === 0 ? plan : changedPlan] });
      }
      if (call.path === runPath && call.method === 'POST') {
        const key = call.headers.get('Idempotency-Key');
        if (!key) throw new Error('缺少幂等键');
        posts.push({ key, body: call.body });
        if (posts.length === 1) return Response.json({ code: 'PLAN_CHANGED' }, { status: 409 });
        return Response.json(
          queuedRun({
            id: 'run-after-conflict',
            trigger: 'manual',
            spec: changedPlan.spec,
            clientKey: key,
          }),
          { status: 202 },
        );
      }
    });
    render(<PolicyIntelligence />);

    const resume = await screen.findByRole('button', { name: '恢复上次运行' });
    fireEvent.change(topicField(), { target: { value: '我的草稿' } });
    fireEvent.click(resume);

    expect(await screen.findByText('已读取服务端最新计划，请核对后再次确认。')).toBeVisible();
    // The refreshed saved plan is shown, but the user's unsaved edit survives.
    expect(screen.getByText(/确认后将按「循环经济」（已启用）/)).toBeVisible();
    expect(topicField()).toHaveValue('我的草稿');
    expect(posts).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '确认并新建运行' }));

    expect(
      await screen.findByText(
        '已按当前已保存的计划提交一次新的运行。上次运行不会被取消，仍可能继续执行并计费。',
      ),
    ).toBeVisible();
    expect(posts).toHaveLength(2);
    expect(posts[1]?.body).toEqual({
      skill: 'daily-brief',
      expectedPlan: { enabled: true, spec: changedPlan.spec },
    });
  });

  it('切换账号后不会使用上一个账号的待处理标识或旧凭据提交', async () => {
    await seedPendingIntent();
    useSessionStore.setState({
      token: 'token-b',
      user: { ...user, id: 'user-b', email: 'b@example.test' },
    });
    const posts: string[] = [];
    mockServer((call) => {
      if (call.path === runPath && call.method === 'POST') {
        posts.push(call.headers.get('Authorization') ?? '');
      }
      if (call.headers.get('Authorization') === 'Bearer token-b') {
        if (call.path === `${orgPath}/workspaces` && call.method === 'POST') {
          return Response.json({ ...workspace, id: 'workspace-b' });
        }
        if (call.path.includes('/workspaces/workspace-b/agent/')) {
          return Response.json({ items: [] });
        }
      }
    });
    render(<PolicyIntelligence />);

    expect(await screen.findByText('暂无运行记录')).toBeVisible();
    expect(screen.queryByRole('button', { name: '恢复上次运行' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认并新建运行' })).not.toBeInTheDocument();
    expect(posts).toHaveLength(0);
    // The other account's durable record stays scoped to that account.
    expect(findIntentStorage()).not.toBeNull();
  });

  it('在排队运行可见时自动刷新，成功后一键读取最近简报', async () => {
    const queued = queuedRun();
    let runReads = 0;
    let fileReads = 0;
    mockServer((call) => {
      if (call.path.startsWith(`${runPath}?`) && call.method === 'GET') {
        runReads += 1;
        return Response.json({ items: [runReads === 1 ? queued : run] });
      }
      if (call.path === filePath) {
        fileReads += 1;
        return new Response('# 最新简报\n\n政策摘要。');
      }
    });
    const triggerPoll = capturePoll();
    render(<PolicyIntelligence />);

    const receipt = await screen.findByRole('region', { name: '最近运行结果' });
    expect(within(receipt).getByText('等待执行')).toBeVisible();
    expect(within(receipt).getByText('定时触发')).toBeVisible();
    const readButton = within(receipt).queryByRole('button', { name: '查看最近简报' });
    expect(readButton).not.toBeInTheDocument();
    expect(runReads).toBe(1);

    await triggerPoll();

    await waitFor(() => {
      const updatedReceipt = screen.getByRole('region', { name: '最近运行结果' });
      expect(within(updatedReceipt).getByText('已完成')).toBeVisible();
    });
    expect(runReads).toBe(2);
    const updated = screen.getByRole('region', { name: '最近运行结果' });
    expect(within(updated).getByText('定时触发')).toBeVisible();

    fireEvent.click(within(updated).getByRole('button', { name: '查看最近简报' }));
    expect(await screen.findByRole('heading', { name: '最新简报' })).toBeVisible();
    expect(fileReads).toBe(1);
  });

  it('打开简报时聚焦正文标题并按需滚动，关闭后把焦点还给发起按钮', async () => {
    mockServer((call) => {
      if (call.path === filePath) return new Response('# 最新简报\n\n政策摘要。');
    });
    const { scrollIntoView, scrollCalls } = stubScrollIntoView();
    stubOutOfViewRect();
    render(<PolicyIntelligence />);

    const opener = await screen.findByRole('button', { name: '查看最近简报' });
    fireEvent.click(opener);

    const readerHeading = await screen.findByRole('heading', { name: '简报正文' });
    expect(readerHeading).toHaveFocus();
    const articleHeading = await screen.findByRole('heading', { name: '最新简报' });
    expect(articleHeading).toBeVisible();
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(2));
    expect(scrollCalls[0]?.target).toBe(readerHeading);
    expect(scrollCalls.at(-1)?.target).toBe(articleHeading);
    expect(scrollCalls.at(-1)?.target.closest('.policy-article')).not.toBeNull();
    expect(scrollCalls[0]?.options).toMatchObject({ block: 'start', inline: 'nearest' });
    expect(scrollCalls.at(-1)?.options).toMatchObject({ block: 'start', inline: 'nearest' });

    fireEvent.click(screen.getByRole('button', { name: '关闭简报' }));
    expect(screen.queryByRole('heading', { name: '简报正文' })).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('简报延迟读取完成后，把实际文章标题带入可视区域并保留手动关闭', async () => {
    let respond!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      respond = resolve;
    });
    const calls = mockServer((call) => {
      if (call.path === filePath) return pending;
    });
    const { scrollIntoView, scrollCalls } = stubScrollIntoView();
    stubOutOfViewRect();
    render(<PolicyIntelligence />);

    const opener = await screen.findByRole('button', { name: '查看最近简报' });
    fireEvent.click(opener);
    const readerHeading = await screen.findByRole('heading', { name: '简报正文' });
    expect(readerHeading).toHaveFocus();
    await waitFor(() => expect(calls.some(({ path }) => path === filePath)).toBe(true));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollCalls[0]?.target).toBe(readerHeading);
    expect(screen.queryByRole('heading', { name: '延迟到达的简报' })).not.toBeInTheDocument();

    await act(async () => {
      respond(new Response('# 延迟到达的简报\n\n这是首段内容。'));
    });

    const articleHeading = await screen.findByRole('heading', { name: '延迟到达的简报' });
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(2));
    expect(scrollCalls.at(-1)?.target).toBe(articleHeading);
    expect(scrollCalls.at(-1)?.target.closest('.policy-article')).not.toBeNull();
    expect(scrollCalls.at(-1)?.options).toMatchObject({ block: 'start', inline: 'nearest' });
    expect(screen.getByText('这是首段内容。')).toBeVisible();

    fireEvent.click(opener);
    expect(screen.queryByRole('heading', { name: '简报正文' })).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('开启减少动态效果时即时滚动到正文，不做平滑动画', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    mockServer((call) => {
      if (call.path === filePath) return new Response('# 减少动态简报\n\n正文。');
    });
    const { scrollIntoView, scrollCalls } = stubScrollIntoView();
    stubOutOfViewRect();
    render(<PolicyIntelligence />);

    fireEvent.click(await screen.findByRole('button', { name: '查看最近简报' }));
    await screen.findByRole('heading', { name: '减少动态简报' });
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(2));
    expect(scrollCalls.map(({ options }) => options?.behavior)).toEqual(['auto', 'auto']);
  });

  it('自动刷新只读，不会打断已打开的简报或再次滚动，关闭时避开失效的发起按钮', async () => {
    const queuedEarlier = queuedRun({
      id: 'run-queued-earlier',
      createdAt: '2026-12-04T22:59:00Z',
      updatedAt: '2026-12-04T23:00:00Z',
      scheduledAt: '2026-12-04T23:00:00Z',
    });
    const queuedNewer = queuedRun({
      id: 'run-queued-newer',
      createdAt: '2026-12-05T00:09:00Z',
      updatedAt: '2026-12-05T00:10:00Z',
      scheduledAt: '2026-12-05T00:10:00Z',
    });
    let runReads = 0;
    const calls = mockServer((call) => {
      if (call.path.startsWith(`${runPath}?`) && call.method === 'GET') {
        runReads += 1;
        return Response.json({
          items: runReads === 1 ? [run, queuedEarlier] : [queuedNewer, run, queuedEarlier],
        });
      }
      if (call.path === filePath) return new Response('# 已读简报');
    });
    const triggerPoll = capturePoll();
    const { scrollIntoView } = stubScrollIntoView();
    stubOutOfViewRect();
    render(<PolicyIntelligence />);

    const opener = await screen.findByRole('button', { name: '查看最近简报' });
    fireEvent.click(opener);
    const readerHeading = await screen.findByRole('heading', { name: '简报正文' });
    expect(readerHeading).toHaveFocus();
    await screen.findByRole('heading', { name: '已读简报' });
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(2));

    await triggerPoll();

    const fallback = await screen.findByRole('button', { name: '查看最近可用简报' });
    expect(fallback).toBeVisible();
    expect(screen.queryByRole('button', { name: '查看最近简报' })).not.toBeInTheDocument();
    expect(readerHeading).toHaveFocus();
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(runReads).toBe(2);
    expect(calls.filter(({ path }) => path.startsWith(`${runPath}?`)).at(-1)?.method).toBe('GET');

    fireEvent.click(screen.getByRole('button', { name: '关闭简报' }));
    expect(screen.queryByRole('heading', { name: '简报正文' })).not.toBeInTheDocument();
    expect(fallback).toHaveFocus();
  });

  it('关闭简报时跳过已隐藏的发起按钮并聚焦可见的回退目标', async () => {
    mockServer((call) => {
      if (call.path === filePath) return new Response('# 已读简报');
    });
    stubScrollIntoView();
    render(<PolicyIntelligence />);

    const opener = await screen.findByRole('button', { name: '查看最近简报' });
    fireEvent.click(opener);
    await screen.findByRole('heading', { name: '简报正文' });
    opener.hidden = true;

    fireEvent.click(screen.getByRole('button', { name: '关闭简报' }));
    expect(screen.getByRole('heading', { name: '简报与运行' })).toHaveFocus();
    expect(opener).not.toHaveFocus();
  });

  it('显示最近失败原因，并让用户按当前已保存计划重新生成', async () => {
    const failed: ApiCloudAgentRun = {
      ...run,
      id: 'run-failed',
      status: 'failed',
      result: undefined,
      error: '模型网关超时',
      attempts: 1,
      startedAt: '2026-12-04T23:31:00Z',
      finishedAt: '2026-12-04T23:32:00Z',
      updatedAt: '2026-12-04T23:32:00Z',
    };
    const retried = queuedRun({
      id: 'run-retry',
      trigger: 'manual',
      spec: plan.spec,
      scheduledAt: undefined,
      createdAt: '2026-12-04T23:40:00Z',
      updatedAt: '2026-12-04T23:40:00Z',
    });
    const submits: string[] = [];
    mockServer((call) => {
      if (call.path.startsWith(`${runPath}?`) && call.method === 'GET') {
        return Response.json({ items: [failed] });
      }
      if (call.path === runPath && call.method === 'POST') {
        const key = call.headers.get('Idempotency-Key');
        if (!key) throw new Error('缺少幂等键');
        submits.push(key);
        return Response.json({ ...retried, clientKey: key }, { status: 202 });
      }
    });
    render(<PolicyIntelligence />);

    const receipt = await screen.findByRole('region', { name: '最近运行结果' });
    expect(within(receipt).getByText('运行失败')).toBeVisible();
    expect(within(receipt).getByText('模型网关超时')).toBeVisible();
    expect(within(receipt).getByText('定时触发')).toBeVisible();
    expect(within(receipt).getByText('将按当前已保存的计划提交一次新的运行。')).toBeVisible();
    expect(submits).toHaveLength(0);

    fireEvent.click(within(receipt).getByRole('button', { name: '按当前计划重新生成' }));

    expect(await screen.findByText('已按当前已保存的计划提交一次新的运行。')).toBeVisible();
    expect(submits).toHaveLength(1);
    expect(submits[0]).toBeTruthy();
    const updated = screen.getByRole('region', { name: '最近运行结果' });
    expect(within(updated).getByText('等待执行')).toBeVisible();
    expect(within(updated).getByText('手动触发')).toBeVisible();
    expect(
      within(updated).getByText('已提交，等待执行。状态会自动更新，也可手动刷新。'),
    ).toBeVisible();
  });

  it('切换账号时中止排队运行的自动刷新，并丢弃迟到结果', async () => {
    const queued = queuedRun();
    let resolveRuns!: (value: Response) => void;
    const pendingRuns = new Promise<Response>((resolve) => {
      resolveRuns = resolve;
    });
    let runReads = 0;
    const calls = mockServer((call) => {
      if (call.path.startsWith(`${runPath}?`) && call.method === 'GET') {
        runReads += 1;
        if (runReads === 1) return Response.json({ items: [queued] });
        return pendingRuns;
      }
      if (call.headers.get('Authorization') === 'Bearer token-b') {
        if (call.path === `${orgPath}/workspaces` && call.method === 'POST') {
          return Response.json({ ...workspace, id: 'workspace-b' });
        }
        if (call.path.includes('/workspaces/workspace-b/agent/')) {
          return Response.json({ items: [] });
        }
      }
    });
    const triggerPoll = capturePoll();
    render(<PolicyIntelligence />);

    expect(await screen.findByText('等待执行')).toBeVisible();
    await triggerPoll();
    await waitFor(() => expect(runReads).toBe(2));

    const staleCall = calls.filter(({ path }) => path.startsWith(`${runPath}?`)).at(-1);
    expect(staleCall?.signal?.aborted).toBe(false);

    await act(async () => {
      useSessionStore.setState({
        token: 'token-b',
        user: { ...user, id: 'user-b', email: 'b@example.test' },
      });
    });
    expect(await screen.findByText('暂无运行记录')).toBeVisible();
    expect(screen.queryByText('等待执行')).not.toBeInTheDocument();
    expect(staleCall?.signal?.aborted).toBe(true);

    await act(async () => {
      resolveRuns(Response.json({ items: [run] }));
    });
    expect(screen.queryByText('已完成')).not.toBeInTheDocument();
    expect(screen.queryByText('可再生能源')).not.toBeInTheDocument();
  });

  it('从运行记录的持久路径读取简报，失败后可以重试，并保留可信原文链接', async () => {
    let reads = 0;
    mockServer((call) => {
      if (call.path !== filePath) return;
      reads++;
      if (reads === 1) return Response.json({ code: 'NOT_FOUND' }, { status: 404 });
      return new Response(
        '# 能源政策简报\n\n[政策原文](https://example.test/report)\n\n[恶意链接](javascript:alert)\n\n![外链图片](https://example.test/tracker.png)',
      );
    });
    render(<PolicyIntelligence />);

    fireEvent.click(await screen.findByRole('button', { name: '查看最近简报' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('找不到这份简报');
    fireEvent.click(screen.getByRole('button', { name: '重新读取简报' }));
    const reader = screen.getByRole('region', { name: '简报正文' });
    expect(await within(reader).findByRole('heading', { name: '能源政策简报' })).toBeVisible();
    expect(within(reader).getByRole('link', { name: '政策原文' })).toHaveAttribute(
      'href',
      'https://example.test/report',
    );
    expect(within(reader).queryByRole('link', { name: '恶意链接' })).not.toBeInTheDocument();
    expect(within(reader).queryByRole('img', { name: '外链图片' })).not.toBeInTheDocument();
    expect(reads).toBe(2);
  });

  it('切换账号时清空计划和运行，丢弃上一个账号迟到的文件响应', async () => {
    let respond!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      respond = resolve;
    });
    const calls = mockServer((call) => {
      if (call.path === filePath) return pending;
      if (call.headers.get('Authorization') === 'Bearer token-b') {
        if (call.path === `${orgPath}/workspaces`) {
          return Response.json({ ...workspace, id: 'workspace-b' });
        }
        if (call.path.includes('/workspaces/workspace-b/agent/')) {
          return Response.json({ items: [] });
        }
      }
    });
    render(<PolicyIntelligence />);
    await screen.findByDisplayValue('制造业减排');
    fireEvent.click(screen.getByRole('button', { name: '查看最近简报' }));
    await waitFor(() => expect(calls.some(({ path }) => path === filePath)).toBe(true));

    await act(async () => {
      useSessionStore.setState({
        token: 'token-b',
        user: { ...user, id: 'user-b', email: 'b@example.test' },
      });
    });
    expect(await screen.findByText('暂无运行记录')).toBeVisible();
    expect(topicField()).toHaveValue('');
    expect(screen.queryByText('可再生能源')).not.toBeInTheDocument();
    expect(calls.find(({ path }) => path === filePath)?.signal?.aborted).toBe(true);

    await act(async () => respond(new Response('# 上一个账号的简报')));
    expect(screen.queryByRole('heading', { name: '上一个账号的简报' })).not.toBeInTheDocument();
  });

  it.each([
    ['WORKSPACE_NOT_FOUND', 404, '无法访问当前个人工作区'],
    ['CLOUD_AGENT_UNAVAILABLE', 503, '简报服务尚未启用'],
    ['NETWORK_ERROR', 0, '无法连接控制面'],
  ])('区分服务错误 %s 并允许重新加载', async (code, status, message) => {
    let unavailable = true;
    mockServer((call) => {
      if (!unavailable || call.path !== `${workspacePath}/agent/plans`) return;
      return status === 0
        ? Promise.reject(new TypeError('Network error'))
        : Response.json({ code }, { status });
    });
    render(<PolicyIntelligence />);

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByRole('button', { name: '保存计划' })).not.toBeInTheDocument();
    unavailable = false;
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect(await screen.findByDisplayValue('制造业减排')).toBeVisible();
  });

  it('将所选运行的简报复制到目标房间，保留已打开的原简报', async () => {
    const roomPath = orgPath + '/collaboration-rooms';
    let shared = false;
    let clientId: string | undefined;
    mockServer((call) => {
      if (call.path === filePath) return new Response('# 保留原简报');
      if (call.path === roomPath && call.method === 'GET') {
        return Response.json({
          rooms: [
            { id: 'first', name: '中心办公室', ownerId: user.id, createdAt: run.createdAt },
            { id: 'second', name: '政策研究组', ownerId: user.id, createdAt: run.createdAt },
          ],
        });
      }
      if (call.path === roomPath + '/second/artifacts' && call.method === 'POST') {
        expect(call.body).toEqual({
          workspaceId: workspace.id,
          path: 'agent-runs/brief with spaces.md',
          runId: run.id,
          clientId: expect.any(String),
        });
        const key = (call.body as { clientId: string }).clientId;
        if (!clientId) {
          clientId = key;
          return Response.json({ code: 'INTERNAL' }, { status: 500 });
        }
        expect(key).toBe(clientId);
        expect(call.headers.get('Authorization')).toBe('Bearer token-a');
        shared = true;
        return Response.json(
          {
            artifact: {
              id: 'shared-brief',
              name: 'brief with spaces.md',
              sourceWorkspaceId: workspace.id,
              sourcePath: 'agent-runs/brief with spaces.md',
              sourceRunId: run.id,
              sourceSkill: 'daily-brief',
              sourceAuthorId: user.id,
              sharedBy: user.id,
              createdAt: run.createdAt,
            },
          },
          { status: 201 },
        );
      }
    });
    render(<PolicyIntelligence />);
    fireEvent.click(await screen.findByRole('button', { name: '查看最近简报' }));
    expect(await screen.findByRole('heading', { name: '保留原简报' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '分享到协作室' }));
    fireEvent.change(await screen.findByRole('combobox', { name: '目标房间' }), {
      target: { value: 'second' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认分享' }));
    expect(await screen.findByText('分享失败，请重试。')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '关闭简报' }));
    fireEvent.click(screen.getByRole('button', { name: '查看最近简报' }));
    await screen.findByRole('heading', { name: '保留原简报' });
    fireEvent.click(screen.getByRole('button', { name: '分享到协作室' }));
    fireEvent.change(await screen.findByRole('combobox', { name: '目标房间' }), {
      target: { value: 'second' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认分享' }));
    expect(await screen.findByText('已分享到「政策研究组」。')).toBeVisible();
    expect(shared).toBe(true);
    expect(screen.getByRole('heading', { name: '保留原简报' })).toBeVisible();
  });

  it('取消最近排队运行需确认；返回不提交，确认后只提交一次并保留订阅计划', async () => {
    const queued = queuedRun();
    const canceled: ApiCloudAgentRun = {
      ...queued,
      status: 'canceled',
      error: '运行已取消',
      finishedAt: '2026-12-04T23:45:00Z',
      updatedAt: '2026-12-04T23:45:00Z',
    };
    const cancelPath = `${runPath}/${queued.id}/cancel`;
    let resolveCancel!: (response: Response) => void;
    const pendingCancel = new Promise<Response>((resolve) => {
      resolveCancel = resolve;
    });
    const cancelCalls: Call[] = [];
    const calls = mockServer((call) => {
      if (call.path.startsWith(`${runPath}?`) && call.method === 'GET') {
        return Response.json({ items: [queued] });
      }
      if (call.path === cancelPath && call.method === 'POST') {
        cancelCalls.push(call);
        return pendingCancel;
      }
    });
    render(<PolicyIntelligence />);

    expect(await screen.findByText('已启用')).toBeVisible();
    fireEvent.click(await screen.findByRole('button', { name: '取消这次运行' }));
    expect(screen.getByText(/取消只影响这一次运行/)).toBeVisible();
    expect(cancelCalls).toHaveLength(0);
    const back = screen.getByRole('button', { name: '返回' });
    const firstConfirm = screen.getByRole('button', { name: '确认取消' });
    // Opening a confirmation focuses the safe action, and the destructive
    // action follows it in DOM order so one Tab reaches it without autofocus.
    expect(back).toHaveFocus();
    expect(
      back.compareDocumentPosition(firstConfirm) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(back);
    expect(screen.queryByText(/取消只影响这一次运行/)).not.toBeInTheDocument();
    expect(cancelCalls).toHaveLength(0);
    expect(screen.getByRole('button', { name: '取消这次运行' })).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: '取消这次运行' }));
    const confirm = screen.getByRole('button', { name: '确认取消' });
    expect(screen.getByRole('button', { name: '返回' })).toHaveFocus();
    confirm.focus();
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    await waitFor(() => expect(cancelCalls).toHaveLength(1));
    expect(cancelCalls[0]?.headers.get('Authorization')).toBe('Bearer token-a');
    expect(cancelCalls[0]?.body).toBeUndefined();

    await act(async () => {
      resolveCancel(Response.json(canceled));
    });

    expect(await screen.findByText('这次运行已取消；订阅计划保持不变。')).toBeVisible();
    expect(screen.getByRole('heading', { name: '最近运行' })).toHaveFocus();
    expect(screen.getAllByText('已取消').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: '取消这次运行' })).not.toBeInTheDocument();
    expect(screen.getByText('已启用')).toBeVisible();
    expect(scheduleSwitch()).toBeChecked();
    expect(cancelCalls).toHaveLength(1);
    expect(calls.filter(({ path, method }) => path === runPath && method === 'POST')).toHaveLength(
      0,
    );
    expect(calls.filter(({ path, method }) => path === planPath && method === 'PUT')).toHaveLength(
      0,
    );
  });

  it('取消时若外部投递已在途，显示待核查和未知投递标签而非已取消', async () => {
    const queued = queuedRun();
    const uncertain: ApiCloudAgentRun = {
      ...queued,
      status: 'needs_review',
      deliveryStatus: 'unknown',
      result: { path: 'agent-runs/partial-brief.md', deliveryStatus: 'unknown' },
      error: '外部投递结果待核实，运行已停止',
      finishedAt: '2026-12-04T23:46:00Z',
      updatedAt: '2026-12-04T23:46:00Z',
    };
    const cancelCalls: Call[] = [];
    const calls = mockServer((call) => {
      if (call.path.startsWith(`${runPath}?`) && call.method === 'GET') {
        return Response.json({ items: [queued] });
      }
      if (call.path === `${runPath}/${queued.id}/cancel` && call.method === 'POST') {
        cancelCalls.push(call);
        return Response.json(uncertain);
      }
    });
    render(<PolicyIntelligence />);

    fireEvent.click(await screen.findByRole('button', { name: '取消这次运行' }));
    fireEvent.click(screen.getByRole('button', { name: '确认取消' }));

    expect(
      await screen.findByText(
        '这次运行已停止，但外部投递可能已经发生，结果需要人工核查；订阅计划保持不变。',
      ),
    ).toBeVisible();
    const receipt = screen.getByRole('region', { name: '最近运行结果' });
    expect(within(receipt).getAllByText('待核查').length).toBeGreaterThan(0);
    expect(within(receipt).queryByText('已取消')).not.toBeInTheDocument();
    expect(
      within(receipt).getByText('外部投递结果无法确认，运行已停止等待人工核查，系统不会自动重发。'),
    ).toBeVisible();
    expect(cancelCalls).toHaveLength(1);
    expect(screen.getByText('已启用')).toBeVisible();
    expect(calls.filter(({ path, method }) => path === runPath && method === 'POST')).toHaveLength(
      0,
    );
  });

  it('取消返回 409 时刷新真实运行状态，移除确认操作且不重发或新建运行', async () => {
    const queued = queuedRun();
    const finished: ApiCloudAgentRun = {
      ...run,
      id: queued.id,
      trigger: 'manual',
      status: 'succeeded',
      spec: plan.spec,
      result: { path: 'agent-runs/finished-brief.md' },
      attempts: 1,
      finishedAt: '2026-12-04T23:47:00Z',
      updatedAt: '2026-12-04T23:47:00Z',
    };
    let runReads = 0;
    const cancelCalls: Call[] = [];
    const calls = mockServer((call) => {
      if (call.path.startsWith(`${runPath}?`) && call.method === 'GET') {
        runReads += 1;
        return Response.json({ items: [runReads === 1 ? queued : finished] });
      }
      if (call.path === `${runPath}/${queued.id}/cancel` && call.method === 'POST') {
        cancelCalls.push(call);
        return Response.json({ code: 'CLOUD_AGENT_RUN_TERMINAL' }, { status: 409 });
      }
    });
    render(<PolicyIntelligence />);

    fireEvent.click(await screen.findByRole('button', { name: '取消这次运行' }));
    fireEvent.click(screen.getByRole('button', { name: '确认取消' }));

    expect(await screen.findByText('这次运行已结束，已刷新最新状态。')).toBeVisible();
    const receipt = screen.getByRole('region', { name: '最近运行结果' });
    expect(within(receipt).getByText('已完成')).toBeVisible();
    expect(within(receipt).queryByText('等待执行')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '取消这次运行' })).not.toBeInTheDocument();
    expect(screen.queryByText(/取消只影响这一次运行/)).not.toBeInTheDocument();
    expect(cancelCalls).toHaveLength(1);
    expect(runReads).toBe(2);
    expect(calls.filter(({ path, method }) => path === runPath && method === 'POST')).toHaveLength(
      0,
    );
  });

  it('取消时权限被撤销则显示访问错误，不重试也不提交新运行', async () => {
    const queued = queuedRun();
    const cancelCalls: Call[] = [];
    const calls = mockServer((call) => {
      if (call.path.startsWith(`${runPath}?`) && call.method === 'GET') {
        return Response.json({ items: [queued] });
      }
      if (call.path === `${runPath}/${queued.id}/cancel` && call.method === 'POST') {
        cancelCalls.push(call);
        return Response.json({ code: 'WORKSPACE_NOT_FOUND' }, { status: 403 });
      }
    });
    render(<PolicyIntelligence />);

    fireEvent.click(await screen.findByRole('button', { name: '取消这次运行' }));
    fireEvent.click(screen.getByRole('button', { name: '确认取消' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '无法访问当前个人工作区。请核对账号和组织权限。',
    );
    expect(cancelCalls).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '确认取消' })).not.toBeInTheDocument();
    expect(calls.filter(({ path, method }) => path === runPath && method === 'POST')).toHaveLength(
      0,
    );
  });

  it('409 后刷新运行记录时权限被撤销则显示访问错误，不保留取消操作', async () => {
    const queued = queuedRun();
    let runReads = 0;
    const cancelCalls: Call[] = [];
    mockServer((call) => {
      if (call.path.startsWith(`${runPath}?`) && call.method === 'GET') {
        runReads += 1;
        if (runReads === 1) return Response.json({ items: [queued] });
        return Response.json({ code: 'WORKSPACE_NOT_FOUND' }, { status: 403 });
      }
      if (call.path === `${runPath}/${queued.id}/cancel` && call.method === 'POST') {
        cancelCalls.push(call);
        return Response.json({ code: 'CLOUD_AGENT_RUN_TERMINAL' }, { status: 409 });
      }
    });
    render(<PolicyIntelligence />);

    fireEvent.click(await screen.findByRole('button', { name: '取消这次运行' }));
    fireEvent.click(screen.getByRole('button', { name: '确认取消' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '无法访问当前个人工作区。请核对账号和组织权限。',
    );
    expect(cancelCalls).toHaveLength(1);
    expect(runReads).toBe(2);
    expect(screen.queryByRole('button', { name: '确认取消' })).not.toBeInTheDocument();
  });
});
