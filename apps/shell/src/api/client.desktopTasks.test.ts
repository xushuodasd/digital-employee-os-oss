import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, streamDesktopTask, type ApiDesktopTask } from './client';

const task: ApiDesktopTask = {
  id: 'task-1',
  userId: 'user-1',
  title: '整理今日标讯',
  input: '汇总今天的标讯',
  model: 'deos-fast',
  status: 'succeeded',
  output: '任务返回的内容',
  promptTokens: 10,
  completionTokens: 5,
  costMicros: 0,
  steps: [],
  traceId: 'trace-1',
  source: 'desktop-api',
  createdAt: '2026-12-01T08:00:00.000Z',
  updatedAt: '2026-12-01T08:01:00.000Z',
};

function sseReply(frames: string, status = 200): Response {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(frames);
  let sent = false;
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => '',
    body:
      status === 200
        ? {
            getReader: () => ({
              read: async () =>
                sent
                  ? { done: true, value: undefined }
                  : ((sent = true), { done: false, value: bytes }),
              releaseLock: () => undefined,
            }),
          }
        : null,
  } as unknown as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('streamDesktopTask', () => {
  it('authenticates and parses task and end events', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      sseReply(
        `event: task\ndata: ${JSON.stringify(task)}\n\nevent: end\ndata: ${JSON.stringify(task)}\n\n`,
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const onOpen = vi.fn();
    const onTask = vi.fn();
    const onEnd = vi.fn();

    await streamDesktopTask('token-1', 'org-1', 'task-1', { onOpen, onTask, onEnd });

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onTask).toHaveBeenCalledWith(task);
    expect(onEnd).toHaveBeenCalledWith(task);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('/v1/orgs/org-1/desktop/tasks/task-1/events');
    expect(init?.headers).toMatchObject({
      Accept: 'text/event-stream',
      Authorization: 'Bearer token-1',
    });
  });

  it('surfaces error events with the server message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        sseReply(
          `event: error\ndata: ${JSON.stringify({
            code: 'DESKTOP_TASK_NOT_FOUND',
            message: '任务不存在或已删除',
          })}\n\n`,
        ),
      ),
    );
    const onError = vi.fn();

    await streamDesktopTask('token-1', 'org-1', 'task-1', { onError });

    expect(onError).toHaveBeenCalledWith({
      code: 'DESKTOP_TASK_NOT_FOUND',
      message: '任务不存在或已删除',
    });
  });

  it('throws an ApiError for non-success responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => sseReply('', 403)),
    );

    await expect(streamDesktopTask('token-1', 'org-1', 'task-1', {})).rejects.toBeInstanceOf(
      ApiError,
    );
  });

  it('stops quietly when aborted', async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
        controller.abort();
        throw new DOMException('Aborted', 'AbortError');
      }),
    );

    await expect(
      streamDesktopTask('token-1', 'org-1', 'task-1', {}, controller.signal),
    ).resolves.toBeUndefined();
  });
});
