import { useLayoutEffect } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiCloudAgentRun, ApiUser, ApiUserNotification } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { saveBlobDownload } from './documentPreview';
import { NotificationCenter } from './NotificationCenter';
import { useDesktopStore } from './desktopStore';

vi.mock('./documentPreview', () => ({ saveBlobDownload: vi.fn() }));

const user: ApiUser = {
  id: 'user-1',
  orgId: 'org-1',
  email: 'owner@example.test',
  displayName: 'Policy Owner',
  roles: ['owner'],
};

const apiNotification: ApiUserNotification = {
  id: 'notification-1',
  orgId: 'org-1',
  userId: 'user-1',
  kind: 'task.succeeded',
  title: '政策简报已生成',
  body: '定时政策简报已完成，可在应用内查看。',
  read: false,
  createdAt: '2026-12-04T01:02:00.000Z',
};

const workspaceId = '11111111-1111-4111-8111-111111111111';
const runId = '22222222-2222-4222-8222-222222222222';

const referencedNotification: ApiUserNotification = {
  ...apiNotification,
  id: 'notification-older',
  title: '较早的简报',
  createdAt: '2026-12-03T23:00:00.000Z',
  cloudAgentRun: { workspaceId, runId },
};

const olderRun: ApiCloudAgentRun = {
  id: runId,
  orgId: 'org-1',
  ownerId: 'user-1',
  workspaceId,
  skill: 'daily-brief',
  trigger: 'schedule',
  status: 'succeeded',
  spec: { topic: '政策监测' },
  attempts: 2,
  createdAt: '2026-12-03T23:00:00.000Z',
  startedAt: '2026-12-03T23:01:00.000Z',
  finishedAt: '2026-12-03T23:02:00.000Z',
  updatedAt: '2026-12-03T23:02:00.000Z',
};

function exactRunUrl(org = 'org-1', workspace = workspaceId, id = runId): string {
  return `/v1/orgs/${org}/workspaces/${workspace}/agent/runs/${id}`;
}

function contentUrl(path = `agent-runs/${runId}.md`): string {
  return `/v1/orgs/org-1/workspaces/${workspaceId}/content?path=${encodeURIComponent(path)}`;
}

function downloadableRun(overrides: Partial<ApiCloudAgentRun> = {}): ApiCloudAgentRun {
  return { ...olderRun, result: { path: `agent-runs/${runId}.md` }, ...overrides };
}

const ineligibleBriefRuns: Array<[string, ApiCloudAgentRun]> = [
  [
    'a succeeded run naming another file',
    downloadableRun({ result: { path: `agent-runs/${workspaceId}.md` } }),
  ],
  ['a failed run with the exact path', downloadableRun({ status: 'failed' })],
  ['a canceled run with the exact path', downloadableRun({ status: 'canceled' })],
];

function reply(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  } as Response;
}

function downloadReply(content = '# 巡星本地定时简报'): Response {
  const blob = new Blob([content], { type: 'text/markdown' });
  return {
    ok: true,
    status: 200,
    text: async () => '',
    blob: async () => blob,
  } as Response;
}

/** jsdom's Blob lacks text(), so read the saved bytes through FileReader. */
async function blobText(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

function signIn(account: ApiUser = user, token = 'token-1') {
  useSessionStore.setState({
    status: 'signedIn',
    token,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    user: account,
    apps: [],
    error: null,
  });
}

function stubFullScreenDrawer(fullScreen = true) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: fullScreen && query === '(max-width: 420px)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

/**
 * jsdom applies the base `display: none` rule but does not evaluate the compact
 * media query even when matchMedia reports it, so mirror that one rule on the
 * control under test before asserting its accessible role or focusability.
 */
function revealCompactCloseControl(): void {
  const close = document.querySelector<HTMLElement>('.notification-close');
  if (!close) {
    throw new Error('expected the compact close control to be rendered');
  }
  close.style.display = 'grid';
  close.style.width = '44px';
  close.style.height = '44px';
  close.style.cursor = 'pointer';
}

beforeEach(() => {
  signIn();
  useDesktopStore.setState({
    notificationsOpen: true,
    notifications: [],
  });
  vi.mocked(saveBlobDownload).mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('NotificationCenter', () => {
  it('shows API and local notices, focuses the panel, and marks both read', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/notifications/read')) {
        return reply({ marked: 1 });
      }
      if (url.includes('/notifications')) {
        return reply({ items: [apiNotification] });
      }
      return reply({ code: 'NOT_FOUND' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
    act(() => {
      useDesktopStore.setState({
        notifications: [
          { id: 'local-1', title: '本地提醒', body: '本地提醒内容', time: '刚刚', read: false },
        ],
      });
    });

    render(<NotificationCenter />);

    const panel = screen.getByRole('region', { name: '通知中心' });
    await waitFor(() => expect(panel).toHaveFocus());
    expect(await screen.findByText('政策简报已生成')).toBeInTheDocument();
    expect(screen.getByText('本地提醒')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '全部已读' }));

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([input]) =>
        String(input).includes('/notifications/read'),
      );
      expect(post).toBeDefined();
      expect(post?.[1]).toMatchObject({ method: 'POST' });
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({ ids: ['notification-1'] });
    });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '全部已读' })).not.toBeInTheDocument();
    });
  });

  it('loads the next page and hides the control once the cursor is exhausted', async () => {
    const older: ApiUserNotification = {
      ...apiNotification,
      id: 'notification-2',
      title: '更早的通知',
      read: true,
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('cursor=notification-1')) {
        return reply({ items: [older] });
      }
      if (url.includes('/notifications')) {
        return reply({ items: [apiNotification], nextCursor: 'notification-1' });
      }
      return reply({ code: 'NOT_FOUND' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<NotificationCenter />);

    expect(await screen.findByText('政策简报已生成')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }));

    expect(await screen.findByText('更早的通知')).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).includes('cursor=notification-1')),
    ).toBe(true);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '加载更多' })).not.toBeInTheDocument(),
    );
  });

  it('keeps loaded notices and retries a failed later page', async () => {
    let pageCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('cursor=notification-1')) {
        pageCalls += 1;
        return pageCalls === 1
          ? reply({ code: 'INTERNAL' }, 500)
          : reply({
              items: [
                { ...apiNotification, id: 'notification-2', title: '更早的通知', read: true },
              ],
            });
      }
      if (url.includes('/notifications')) {
        return reply({ items: [apiNotification], nextCursor: 'notification-1' });
      }
      return reply({ code: 'NOT_FOUND' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<NotificationCenter />);

    expect(await screen.findByText('政策简报已生成')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('加载更多失败，请稍后重试。');
    expect(screen.getByText('政策简报已生成')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重试加载更多' }));
    expect(await screen.findByText('更早的通知')).toBeInTheDocument();
  });

  it('marks one notification read without marking its neighbours', async () => {
    const other: ApiUserNotification = {
      ...apiNotification,
      id: 'notification-2',
      title: '另一条通知',
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/notifications/read')) {
        return reply({ marked: 1 });
      }
      if (url.includes('/notifications')) {
        return reply({ items: [apiNotification, other] });
      }
      return reply({ code: 'NOT_FOUND' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<NotificationCenter />);

    const panel = screen.getByRole('region', { name: '通知中心' });
    await waitFor(() => expect(panel).toHaveFocus());
    const first = (await screen.findByText('政策简报已生成')).closest('article');
    const second = screen.getByText('另一条通知').closest('article');
    expect(first).toHaveClass('is-unread');

    const markOne = screen.getByRole('button', { name: '标为已读：政策简报已生成' });
    markOne.focus();
    fireEvent.click(markOne);

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([input]) =>
        String(input).includes('/notifications/read'),
      );
      expect(post?.[1]).toMatchObject({ method: 'POST' });
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({ ids: ['notification-1'] });
    });
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: '标为已读：政策简报已生成' }),
      ).not.toBeInTheDocument(),
    );
    expect(first).not.toHaveClass('is-unread');
    expect(second).toHaveClass('is-unread');
    expect(panel).toHaveFocus();
  });

  it('renders an accessible loading state, reports failure, and retries', async () => {
    let resolveFirst!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => {
      resolveFirst = resolve;
    });
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        calls += 1;
        return calls === 1 ? first : Promise.resolve(reply({ items: [apiNotification] }));
      }),
    );

    render(<NotificationCenter />);
    expect(screen.getByRole('status')).toHaveTextContent('正在加载通知…');

    await act(async () => {
      resolveFirst(reply({ code: 'INTERNAL' }, 500));
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('通知加载失败，请稍后重试。');

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('政策简报已生成')).toBeInTheDocument();
  });

  it('shows the empty state once the inbox has loaded', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply({ items: [] })),
    );

    render(<NotificationCenter />);

    expect(await screen.findByText('暂无通知')).toBeInTheDocument();
  });

  it('aborts the previous tenant request and never renders its notices', async () => {
    let resolveFirst!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => {
      resolveFirst = resolve;
    });
    let firstSignal: AbortSignal | null | undefined;
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        calls += 1;
        if (calls === 1) {
          firstSignal = init?.signal;
          return first;
        }
        return Promise.resolve(
          reply({
            items: [
              {
                ...apiNotification,
                id: 'notification-2',
                orgId: 'org-2',
                userId: 'user-2',
                title: '第二租户通知',
              },
            ],
          }),
        );
      }),
    );

    render(<NotificationCenter />);
    expect(screen.getByRole('status')).toHaveTextContent('正在加载通知…');

    act(() => {
      // The desktop boundary resets on account switch; restoring the open flag in
      // the same batch models a panel that stays open across the change.
      signIn({ ...user, id: 'user-2', orgId: 'org-2' }, 'token-2');
      useDesktopStore.setState({ notificationsOpen: true });
    });

    await waitFor(() => expect(firstSignal?.aborted).toBe(true));
    expect(await screen.findByText('第二租户通知')).toBeInTheDocument();

    await act(async () => {
      resolveFirst(reply({ items: [{ ...apiNotification, title: '旧租户通知' }] }));
    });
    expect(screen.queryByText('旧租户通知')).not.toBeInTheDocument();
    expect(screen.getByText('第二租户通知')).toBeInTheDocument();
  });

  it('clears account notices when the panel closes and reloads on reopen', async () => {
    const fetchMock = vi.fn(async () => reply({ items: [apiNotification] }));
    vi.stubGlobal('fetch', fetchMock);

    render(<NotificationCenter />);
    expect(await screen.findByText('政策简报已生成')).toBeInTheDocument();

    act(() => {
      useDesktopStore.setState({ notificationsOpen: false });
    });
    expect(screen.queryByText('政策简报已生成')).not.toBeInTheDocument();

    act(() => {
      useDesktopStore.setState({ notificationsOpen: true });
    });
    expect(await screen.findByText('政策简报已生成')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('opens the exact referenced older run, keeps list scroll, and restores focus on back', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === exactRunUrl()) {
        return reply(olderRun);
      }
      if (url.includes('/notifications')) {
        return reply({
          items: [
            { ...apiNotification, id: 'notification-newer', title: '最新简报', read: true },
            referencedNotification,
          ],
        });
      }
      return reply({ code: 'NOT_FOUND' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<NotificationCenter />);

    expect(await screen.findByText('较早的简报')).toBeInTheDocument();
    const action = screen.getByRole('button', { name: '查看运行' });
    const list = document.querySelector('.notification-list') as HTMLElement;
    list.scrollTop = 64;
    action.focus();
    fireEvent.click(action);

    const detail = await screen.findByRole('region', { name: '运行详情' });
    await waitFor(() => expect(detail).toHaveFocus());
    expect(await screen.findByText('已完成')).toBeInTheDocument();
    expect(screen.getByText('尝试次数').parentElement).toHaveTextContent('2');
    expect(fetchMock.mock.calls.some(([input]) => String(input) === exactRunUrl())).toBe(true);
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/agent/runs?'))).toBe(
      false,
    );

    fireEvent.click(screen.getByRole('button', { name: '返回' }));

    await waitFor(() => expect(action).toHaveFocus());
    expect(list.scrollTop).toBe(64);
    expect(screen.queryByRole('region', { name: '运行详情' })).not.toBeInTheDocument();
  });

  it('never offers a run for missing, malformed, cross-account, or generic references', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/notifications')) {
        return reply({
          items: [
            {
              ...apiNotification,
              id: 'notification-bad-run',
              cloudAgentRun: { workspaceId, runId: 'not-a-uuid' },
            },
            {
              ...apiNotification,
              id: 'notification-bad-workspace',
              cloudAgentRun: { workspaceId: 'nope', runId },
            },
            {
              ...apiNotification,
              id: 'notification-other-org',
              orgId: 'org-2',
              cloudAgentRun: { workspaceId, runId },
            },
            {
              ...apiNotification,
              id: 'notification-null-ref',
              cloudAgentRun: null as unknown as ApiUserNotification['cloudAgentRun'],
            },
            {
              ...apiNotification,
              id: 'notification-generic-title',
              title: '每日简报已生成',
              artifactPath: `agent-runs/${runId}.md`,
            },
          ],
        });
      }
      return reply({ code: 'NOT_FOUND' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
    act(() => {
      useDesktopStore.setState({
        notifications: [
          {
            id: 'local-brief',
            title: '本地每日简报',
            body: '本地提醒不会打开云端运行',
            time: '刚刚',
            read: false,
          },
        ],
      });
    });

    render(<NotificationCenter />);

    expect(await screen.findByText('每日简报已生成')).toBeInTheDocument();
    expect(screen.getByText('本地每日简报')).toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: '查看运行' })).toHaveLength(0);
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/agent/runs'))).toBe(
      false,
    );
  });

  it('shows not-found for a 404 and never falls back to another run', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === exactRunUrl()) {
          return reply({ code: 'CLOUD_AGENT_RUN_NOT_FOUND' }, 404);
        }
        if (url.includes('/notifications')) {
          return reply({ items: [referencedNotification] });
        }
        return reply({ code: 'NOT_FOUND' }, 404);
      }),
    );

    render(<NotificationCenter />);

    expect(await screen.findByText('较早的简报')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看运行' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('运行不存在或无权查看。');
    expect(screen.queryByText('已完成')).not.toBeInTheDocument();
    expect(screen.queryByText('尝试次数')).not.toBeInTheDocument();
  });

  it('rejects a run response that does not match the referenced identity', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === exactRunUrl()) {
          return reply({ ...olderRun, ownerId: 'someone-else' });
        }
        if (url.includes('/notifications')) {
          return reply({ items: [referencedNotification] });
        }
        return reply({ code: 'NOT_FOUND' }, 404);
      }),
    );

    render(<NotificationCenter />);

    expect(await screen.findByText('较早的简报')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看运行' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('运行不存在或无权查看。');
    expect(screen.queryByText('已完成')).not.toBeInTheDocument();
  });

  it('retries the same exact run after a transient failure', async () => {
    let runCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === exactRunUrl()) {
          runCalls += 1;
          return runCalls === 1
            ? reply({ code: 'INTERNAL' }, 500)
            : reply({ ...olderRun, status: 'failed', error: '<b>上游超时</b>' });
        }
        if (url.includes('/notifications')) {
          return reply({ items: [referencedNotification] });
        }
        return reply({ code: 'NOT_FOUND' }, 404);
      }),
    );

    render(<NotificationCenter />);

    expect(await screen.findByText('较早的简报')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看运行' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('运行加载失败，请稍后重试。');

    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    expect(await screen.findByText('失败')).toBeInTheDocument();
    expect(runCalls).toBe(2);
    // The error is rendered as ordinary text, never as markup.
    expect(screen.getByText('<b>上游超时</b>')).toBeInTheDocument();
    expect(document.querySelector('.notification-run-error b')).not.toBeInTheDocument();
  });

  it('aborts the run request and discards its response when the account switches', async () => {
    let resolveRun!: (response: Response) => void;
    const runResponse = new Promise<Response>((resolve) => {
      resolveRun = resolve;
    });
    let runSignal: AbortSignal | null | undefined;
    let notificationCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/agent/runs/')) {
          runSignal = init?.signal;
          return runResponse;
        }
        if (url.includes('/notifications')) {
          notificationCalls += 1;
          return Promise.resolve(
            notificationCalls === 1
              ? reply({ items: [referencedNotification] })
              : reply({
                  items: [
                    {
                      ...apiNotification,
                      id: 'notification-second-account',
                      orgId: 'org-2',
                      userId: 'user-2',
                      title: '第二租户通知',
                    },
                  ],
                }),
          );
        }
        return Promise.resolve(reply({ code: 'NOT_FOUND' }, 404));
      }),
    );

    render(<NotificationCenter />);

    expect(await screen.findByText('较早的简报')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看运行' }));
    await waitFor(() => expect(runSignal).toBeDefined());

    act(() => {
      signIn({ ...user, id: 'user-2', orgId: 'org-2' }, 'token-2');
      useDesktopStore.setState({ notificationsOpen: true });
    });

    await waitFor(() => expect(runSignal?.aborted).toBe(true));
    expect(await screen.findByText('第二租户通知')).toBeInTheDocument();

    await act(async () => {
      resolveRun(reply(olderRun));
    });

    expect(screen.queryByRole('region', { name: '运行详情' })).not.toBeInTheDocument();
    expect(screen.queryByText('已完成')).not.toBeInTheDocument();
    expect(screen.getByText('第二租户通知')).toBeInTheDocument();
  });

  it('hides a loaded previous-account failure synchronously and aborts its request on switch', async () => {
    let resolveRun!: (response: Response) => void;
    const runResponse = new Promise<Response>((resolve) => {
      resolveRun = resolve;
    });
    let runSignal: AbortSignal | null | undefined;
    let notificationCalls = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/agent/runs/')) {
        runSignal = init?.signal;
        return runResponse;
      }
      if (url.includes('/notifications')) {
        notificationCalls += 1;
        return Promise.resolve(
          notificationCalls === 1
            ? reply({ items: [referencedNotification] })
            : reply({
                items: [
                  {
                    ...apiNotification,
                    id: 'notification-second-account',
                    orgId: 'org-2',
                    userId: 'user-2',
                    title: '第二租户通知',
                  },
                ],
              }),
        );
      }
      return Promise.resolve(reply({ code: 'NOT_FOUND' }, 404));
    });
    vi.stubGlobal('fetch', fetchMock);

    const switchedCommits: boolean[] = [];
    let switched = false;
    function SwitchFrameProbe() {
      useSessionStore((state) => state.token);
      useLayoutEffect(() => {
        if (!switched) {
          return;
        }
        switchedCommits.push(
          document.querySelector('[role="region"][aria-label="运行详情"]') !== null ||
            (document.body.textContent ?? '').includes('上游私有失败'),
        );
      });
      return <NotificationCenter />;
    }

    render(<SwitchFrameProbe />);

    expect(await screen.findByText('较早的简报')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看运行' }));
    await waitFor(() => expect(runSignal).toBeDefined());
    await act(async () => {
      resolveRun(reply({ ...olderRun, status: 'failed', error: '上游私有失败' }));
    });

    expect(await screen.findByText('上游私有失败')).toBeInTheDocument();
    expect(screen.getByText('失败')).toBeInTheDocument();

    await act(async () => {
      switched = true;
      signIn({ ...user, id: 'user-2', orgId: 'org-2' }, 'token-2');
      useDesktopStore.setState({ notificationsOpen: true });
    });

    expect(switchedCommits.length, 'the switch commit was observed').toBeGreaterThan(0);
    expect(switchedCommits[0], 'the switch commit paints no previous-account run').toBe(false);
    expect(switchedCommits).not.toContain(true);
    await waitFor(() => expect(runSignal?.aborted).toBe(true));
    expect(await screen.findByText('第二租户通知')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '运行详情' })).not.toBeInTheDocument();
    expect(screen.queryByText('上游私有失败')).not.toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input).includes('/agent/runs/')),
    ).toHaveLength(1);
  });

  it('downloads only the exact generated brief of the verified succeeded run', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === contentUrl()) {
        return downloadReply();
      }
      if (url === exactRunUrl()) {
        return reply(downloadableRun());
      }
      if (url.includes('/notifications')) {
        return reply({ items: [referencedNotification] });
      }
      return reply({ code: 'NOT_FOUND' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<NotificationCenter />);

    fireEvent.click(await screen.findByRole('button', { name: '查看运行' }));
    const download = await screen.findByRole('button', { name: '下载简报' });
    expect(
      fetchMock.mock.calls.some(([input]) => String(input) === contentUrl()),
      'nothing is fetched before the explicit click',
    ).toBe(false);

    fireEvent.click(download);
    fireEvent.click(download);

    await waitFor(() => expect(saveBlobDownload).toHaveBeenCalledTimes(1));
    const [blob, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(name).toBe(`${runId}.md`);
    expect(await blobText(blob)).toBe('# 巡星本地定时简报');
    const downloads = fetchMock.mock.calls.filter(([input]) => String(input) === contentUrl());
    expect(downloads, 'a double click still downloads once').toHaveLength(1);
    expect(downloads[0]?.[1]).toMatchObject({ method: 'GET' });
    expect(downloads[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each(ineligibleBriefRuns)('never offers a brief download for %s', async (_label, run) => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === exactRunUrl()) {
        return reply(run);
      }
      if (url.includes('/notifications')) {
        return reply({ items: [referencedNotification] });
      }
      return reply({ code: 'NOT_FOUND' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<NotificationCenter />);

    fireEvent.click(await screen.findByRole('button', { name: '查看运行' }));
    const statusLabel =
      run.status === 'succeeded' ? '已完成' : run.status === 'failed' ? '失败' : '已取消';
    expect(await screen.findByText(statusLabel)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '下载简报' })).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/content?'))).toBe(false);
  });

  it('aborts an in-flight brief download and saves nothing when the account switches', async () => {
    let resolveContent!: (response: Response) => void;
    const contentResponse = new Promise<Response>((resolve) => {
      resolveContent = resolve;
    });
    let contentSignal: AbortSignal | null | undefined;
    let notificationCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === contentUrl()) {
          contentSignal = init?.signal;
          return contentResponse;
        }
        if (url === exactRunUrl()) {
          return Promise.resolve(reply(downloadableRun()));
        }
        if (url.includes('/notifications')) {
          notificationCalls += 1;
          return Promise.resolve(
            notificationCalls === 1
              ? reply({ items: [referencedNotification] })
              : reply({
                  items: [
                    {
                      ...apiNotification,
                      id: 'notification-second-account',
                      orgId: 'org-2',
                      userId: 'user-2',
                      title: '第二租户通知',
                    },
                  ],
                }),
          );
        }
        return Promise.resolve(reply({ code: 'NOT_FOUND' }, 404));
      }),
    );

    render(<NotificationCenter />);

    fireEvent.click(await screen.findByRole('button', { name: '查看运行' }));
    fireEvent.click(await screen.findByRole('button', { name: '下载简报' }));
    await waitFor(() => expect(contentSignal).toBeDefined());

    act(() => {
      signIn({ ...user, id: 'user-2', orgId: 'org-2' }, 'token-2');
      useDesktopStore.setState({ notificationsOpen: true });
    });

    await waitFor(() => expect(contentSignal?.aborted).toBe(true));
    await act(async () => {
      resolveContent(downloadReply());
    });

    expect(saveBlobDownload).not.toHaveBeenCalled();
    expect(await screen.findByText('第二租户通知')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '下载简报' })).not.toBeInTheDocument();
  });

  it('aborts an in-flight brief download and saves nothing when the detail closes', async () => {
    let resolveContent!: (response: Response) => void;
    const contentResponse = new Promise<Response>((resolve) => {
      resolveContent = resolve;
    });
    let contentSignal: AbortSignal | null | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === contentUrl()) {
          contentSignal = init?.signal;
          return contentResponse;
        }
        if (url === exactRunUrl()) {
          return Promise.resolve(reply(downloadableRun()));
        }
        if (url.includes('/notifications')) {
          return Promise.resolve(reply({ items: [referencedNotification] }));
        }
        return Promise.resolve(reply({ code: 'NOT_FOUND' }, 404));
      }),
    );

    render(<NotificationCenter />);

    fireEvent.click(await screen.findByRole('button', { name: '查看运行' }));
    fireEvent.click(await screen.findByRole('button', { name: '下载简报' }));
    await waitFor(() => expect(contentSignal).toBeDefined());

    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await waitFor(() => expect(contentSignal?.aborted).toBe(true));
    await act(async () => {
      resolveContent(downloadReply());
    });

    expect(saveBlobDownload).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: '运行详情' })).not.toBeInTheDocument();
  });

  it('discards a late brief body after returning and still downloads the next notice once', async () => {
    const nextRunId = '33333333-3333-4333-8333-333333333333';
    const nextContent = '# 通知 B 的本地简报';
    const noticeA: ApiUserNotification = {
      ...referencedNotification,
      id: 'notification-first',
      title: '较早的通知',
      cloudAgentRun: { workspaceId, runId },
    };
    const noticeB: ApiUserNotification = {
      ...referencedNotification,
      id: 'notification-second',
      title: '较新的通知',
      cloudAgentRun: { workspaceId, runId: nextRunId },
    };
    const nextRun = downloadableRun({
      id: nextRunId,
      result: { path: `agent-runs/${nextRunId}.md` },
    });

    let resolveFirstBlob!: (blob: Blob) => void;
    const firstBlob = new Promise<Blob>((resolve) => {
      resolveFirstBlob = resolve;
    });
    let firstSignal: AbortSignal | null | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === contentUrl()) {
          firstSignal = init?.signal;
          // The 200 headers arrive at once, but this body is held open until the
          // test releases it after another notice has been opened.
          return Promise.resolve({
            ok: true,
            status: 200,
            text: async () => '',
            blob: () => firstBlob,
          } as Response);
        }
        if (url === contentUrl(`agent-runs/${nextRunId}.md`)) {
          return Promise.resolve(downloadReply(nextContent));
        }
        if (url === exactRunUrl()) {
          return Promise.resolve(reply(downloadableRun()));
        }
        if (url === exactRunUrl('org-1', workspaceId, nextRunId)) {
          return Promise.resolve(reply(nextRun));
        }
        if (url.includes('/notifications')) {
          return Promise.resolve(reply({ items: [noticeA, noticeB] }));
        }
        return Promise.resolve(reply({ code: 'NOT_FOUND' }, 404));
      }),
    );

    render(<NotificationCenter />);

    const openRun = (title: string) => {
      const card = screen.getByText(title).closest('article');
      fireEvent.click(within(card as HTMLElement).getByRole('button', { name: '查看运行' }));
    };

    expect(await screen.findByText('较早的通知')).toBeInTheDocument();
    openRun('较早的通知');
    fireEvent.click(await screen.findByRole('button', { name: '下载简报' }));
    await waitFor(() => expect(firstSignal).toBeDefined());
    expect(firstSignal?.aborted).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await waitFor(() => expect(firstSignal?.aborted).toBe(true));

    openRun('较新的通知');
    const download = await screen.findByRole('button', { name: '下载简报' });

    await act(async () => {
      resolveFirstBlob(new Blob(['# 通知 A 的本地简报'], { type: 'text/markdown' }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(saveBlobDownload, 'the stale body is discarded').not.toHaveBeenCalled();
    expect(download).toBeEnabled();

    fireEvent.click(download);
    fireEvent.click(download);

    await waitFor(() => expect(saveBlobDownload).toHaveBeenCalledTimes(1));
    const [blob, name] = vi.mocked(saveBlobDownload).mock.calls[0]!;
    expect(name).toBe(`${nextRunId}.md`);
    expect(await blobText(blob)).toBe(nextContent);
    expect(screen.getByRole('region', { name: '运行详情' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([403, 404])(
    'shows one scoped generic message when the brief file returns %i',
    async (status) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url === contentUrl()) {
            return reply({ code: 'BRIEF_FILE_UNAVAILABLE', message: '私有路径与后端细节' }, status);
          }
          if (url === exactRunUrl()) {
            return reply(downloadableRun());
          }
          if (url.includes('/notifications')) {
            return reply({ items: [referencedNotification] });
          }
          return reply({ code: 'NOT_FOUND' }, 404);
        }),
      );

      render(<NotificationCenter />);

      fireEvent.click(await screen.findByRole('button', { name: '查看运行' }));
      fireEvent.click(await screen.findByRole('button', { name: '下载简报' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('简报文件不存在或无权下载。');
      expect(screen.queryByText('私有路径与后端细节')).not.toBeInTheDocument();
      expect(saveBlobDownload).not.toHaveBeenCalled();
    },
  );

  it('wraps Tab and Shift+Tab inside the full-screen drawer', async () => {
    stubFullScreenDrawer();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply({ items: [referencedNotification] })),
    );

    render(
      <>
        <button type="button">桌面控件</button>
        <NotificationCenter />
      </>,
    );

    const panel = screen.getByRole('region', { name: '通知中心' });
    await waitFor(() => expect(panel).toHaveFocus());
    expect(await screen.findByText('较早的简报')).toBeInTheDocument();
    const markAll = screen.getByRole('button', { name: '全部已读' });
    const markOne = screen.getByRole('button', { name: '标为已读：较早的简报' });
    const behind = screen.getByRole('button', { name: '桌面控件' });

    // From the panel itself, Tab enters the first control.
    expect(fireEvent.keyDown(panel, { key: 'Tab' })).toBe(false);
    expect(markAll).toHaveFocus();

    // Shift+Tab at the first control wraps to the last, not the obscured desktop.
    expect(fireEvent.keyDown(markAll, { key: 'Tab', shiftKey: true })).toBe(false);
    expect(markOne).toHaveFocus();

    // Tab at the last control wraps back to the first.
    expect(fireEvent.keyDown(markOne, { key: 'Tab' })).toBe(false);
    expect(markAll).toHaveFocus();
    expect(behind).not.toHaveFocus();
  });

  it('keeps keyboard focus in the panel when mark-all-read removes its button', async () => {
    stubFullScreenDrawer();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/notifications/read')) {
          return reply({ marked: 1 });
        }
        if (url.includes('/notifications')) {
          return reply({ items: [referencedNotification] });
        }
        return reply({ code: 'NOT_FOUND' }, 404);
      }),
    );

    render(
      <>
        <button type="button">桌面控件</button>
        <NotificationCenter />
      </>,
    );

    const panel = screen.getByRole('region', { name: '通知中心' });
    await waitFor(() => expect(panel).toHaveFocus());
    expect(await screen.findByText('较早的简报')).toBeInTheDocument();
    revealCompactCloseControl();
    const behind = screen.getByRole('button', { name: '桌面控件' });

    // Keyboard Enter on a focused button dispatches its click. The optimistic
    // mark-read removes that very button before the server responds.
    const markAll = screen.getByRole('button', { name: '全部已读' });
    markAll.focus();
    expect(markAll).toHaveFocus();
    fireEvent.click(markAll);

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '全部已读' })).not.toBeInTheDocument(),
    );
    // Focus never falls to <body>, so the next key event still reaches the
    // drawer and cannot escape to the obscured desktop behind it.
    expect(panel).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);

    expect(fireEvent.keyDown(panel, { key: 'Tab', shiftKey: true })).toBe(false);
    expect(panel.contains(document.activeElement)).toBe(true);
    panel.focus();
    expect(fireEvent.keyDown(panel, { key: 'Tab' })).toBe(false);
    expect(panel.contains(document.activeElement)).toBe(true);
    expect(behind).not.toHaveFocus();
  });

  it('closes from the compact header control and restores focus to the exact opener', async () => {
    stubFullScreenDrawer();
    useDesktopStore.setState({ notificationsOpen: false, notifications: [] });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply({ items: [referencedNotification] })),
    );

    render(
      <>
        <button type="button" onClick={() => useDesktopStore.getState().setNotificationsOpen(true)}>
          打开通知
        </button>
        <NotificationCenter />
      </>,
    );

    const opener = screen.getByRole('button', { name: '打开通知' });
    opener.focus();
    fireEvent.click(opener);

    const panel = await screen.findByRole('region', { name: '通知中心' });
    await waitFor(() => expect(panel).toHaveFocus());
    expect(await screen.findByText('较早的简报')).toBeInTheDocument();

    revealCompactCloseControl();
    const close = screen.getByRole('button', { name: '关闭通知中心' });
    expect(close.closest('.notification-header')).not.toBeNull();
    // An interior control, so the drawer's Tab handler leaves movement to the browser.
    close.focus();
    expect(close).toHaveFocus();
    expect(fireEvent.keyDown(close, { key: 'Tab' })).toBe(true);
    expect(fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })).toBe(true);

    fireEvent.click(close);

    await waitFor(() =>
      expect(screen.queryByRole('region', { name: '通知中心' })).not.toBeInTheDocument(),
    );
    expect(opener).toHaveFocus();
  });

  it('leaves Tab alone outside the full-screen breakpoint', async () => {
    stubFullScreenDrawer(false);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply({ items: [referencedNotification] })),
    );

    render(<NotificationCenter />);

    const panel = screen.getByRole('region', { name: '通知中心' });
    await waitFor(() => expect(panel).toHaveFocus());
    expect(await screen.findByText('较早的简报')).toBeInTheDocument();
    const markAll = screen.getByRole('button', { name: '全部已读' });
    markAll.focus();

    // jsdom does not perform the browser's default Tab move, so the not-
    // prevented result is what proves the wide drawer keeps its old behavior.
    expect(fireEvent.keyDown(markAll, { key: 'Tab', shiftKey: true })).toBe(true);
    expect(markAll).toHaveFocus();
  });

  it('keeps the compact close control reachable when the drawer is otherwise empty', async () => {
    stubFullScreenDrawer();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply({ items: [] })),
    );

    render(<NotificationCenter />);

    const panel = screen.getByRole('region', { name: '通知中心' });
    expect(await screen.findByText('暂无通知')).toBeInTheDocument();
    await waitFor(() => expect(panel).toHaveFocus());

    revealCompactCloseControl();
    const close = screen.getByRole('button', { name: '关闭通知中心' });
    expect(fireEvent.keyDown(panel, { key: 'Tab' })).toBe(false);
    expect(close).toHaveFocus();
    expect(fireEvent.keyDown(close, { key: 'Tab' })).toBe(false);
    expect(close).toHaveFocus();
    expect(fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })).toBe(false);
    expect(close).toHaveFocus();
  });

  it('scopes full-screen Tab to the open run detail and ignores the inert inbox', async () => {
    stubFullScreenDrawer();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === exactRunUrl()) {
          return reply(downloadableRun());
        }
        if (url.includes('/notifications')) {
          return reply({ items: [referencedNotification] });
        }
        return reply({ code: 'NOT_FOUND' }, 404);
      }),
    );

    render(<NotificationCenter />);

    fireEvent.click(await screen.findByRole('button', { name: '查看运行' }));
    const detail = await screen.findByRole('region', { name: '运行详情' });
    await waitFor(() => expect(detail).toHaveFocus());
    const back = screen.getByRole('button', { name: '返回' });
    const download = await screen.findByRole('button', { name: '下载简报' });
    expect(document.querySelector('.notification-list')).toHaveAttribute('inert');

    expect(fireEvent.keyDown(detail, { key: 'Tab' })).toBe(false);
    expect(back).toHaveFocus();
    expect(fireEvent.keyDown(back, { key: 'Tab', shiftKey: true })).toBe(false);
    expect(download).toHaveFocus();
    expect(fireEvent.keyDown(download, { key: 'Tab' })).toBe(false);
    expect(back).toHaveFocus();
  });

  it('moves focus to the open run detail before the download button is disabled', async () => {
    let resolveContent!: (response: Response) => void;
    const contentResponse = new Promise<Response>((resolve) => {
      resolveContent = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === contentUrl()) {
          return contentResponse;
        }
        if (url === exactRunUrl()) {
          return Promise.resolve(reply(downloadableRun()));
        }
        if (url.includes('/notifications')) {
          return Promise.resolve(reply({ items: [referencedNotification] }));
        }
        return Promise.resolve(reply({ code: 'NOT_FOUND' }, 404));
      }),
    );
    const desktopEscape = vi.fn(() => {
      if (useDesktopStore.getState().notificationsOpen) {
        useDesktopStore.getState().setNotificationsOpen(false);
      }
    });
    window.addEventListener('keydown', desktopEscape);
    try {
      render(<NotificationCenter />);

      fireEvent.click(await screen.findByRole('button', { name: '查看运行' }));
      const detail = await screen.findByRole('region', { name: '运行详情' });
      await waitFor(() => expect(detail).toHaveFocus());
      const openRun = screen.getByRole('button', { name: '查看运行' });
      const download = await screen.findByRole('button', { name: '下载简报' });

      download.focus();
      expect(download).toHaveFocus();
      fireEvent.click(download);

      // The activating control is replaced by its disabled pending state.
      expect(await screen.findByRole('button', { name: '正在下载…' })).toBeDisabled();
      // Focus moved to the stable detail region before Chromium could blur the
      // disabled button to <body>.
      expect(detail).toHaveFocus();
      expect(document.activeElement).not.toBe(document.body);

      // Escape from the focused detail closes only the detail: it never reaches
      // the desktop-wide handler that would close the whole drawer.
      fireEvent.keyDown(detail, { key: 'Escape' });
      expect(desktopEscape).not.toHaveBeenCalled();
      expect(useDesktopStore.getState().notificationsOpen).toBe(true);
      await waitFor(() => expect(openRun).toHaveFocus());
      expect(screen.queryByRole('region', { name: '运行详情' })).not.toBeInTheDocument();
    } finally {
      window.removeEventListener('keydown', desktopEscape);
      resolveContent(downloadReply());
    }
  });

  it('restores focus to the panel when an explicitly focused inbox retry is replaced', async () => {
    stubFullScreenDrawer();
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1;
        return calls === 1 ? reply({ code: 'INTERNAL' }, 500) : reply({ items: [apiNotification] });
      }),
    );

    render(<NotificationCenter />);

    const retry = await screen.findByRole('button', { name: '重试' });
    const panel = screen.getByRole('region', { name: '通知中心' });
    retry.focus();
    expect(retry).toHaveFocus();

    fireEvent.click(retry);

    await waitFor(() => expect(panel).toHaveFocus());
    expect(await screen.findByText('政策简报已生成')).toBeInTheDocument();
    expect(panel).toHaveFocus();
  });

  it('does not take focus from another control when an unfocused retry is activated', async () => {
    stubFullScreenDrawer();
    act(() => {
      useDesktopStore.setState({
        notifications: [
          { id: 'local-1', title: '本地提醒', body: '本地提醒内容', time: '刚刚', read: false },
        ],
      });
    });
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1;
        return calls === 1 ? reply({ code: 'INTERNAL' }, 500) : reply({ items: [apiNotification] });
      }),
    );

    render(<NotificationCenter />);

    const retry = await screen.findByRole('button', { name: '重试' });
    const markAll = screen.getByRole('button', { name: '全部已读' });
    markAll.focus();
    expect(markAll).toHaveFocus();

    fireEvent.click(retry);

    expect(await screen.findByText('政策简报已生成')).toBeInTheDocument();
    expect(markAll).toHaveFocus();
  });
});
