import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './client';

function jsonReply(body: unknown, status = 200): Response {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
  } as unknown as Response;
}

function noContentReply(): Response {
  return { ok: true, status: 204 } as unknown as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('listXunxingConversations', () => {
  it('defaults to the active status query', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonReply({ items: [] }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await api.listXunxingConversations('token-1', 'org-1', 'ws-1');

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('/v1/orgs/org-1/workspaces/ws-1/agent/conversations?status=active');
    expect(init?.method ?? 'GET').toBe('GET');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer token-1' });
  });

  it('requests archived conversations when asked', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonReply({ items: [] }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await api.listXunxingConversations('token-1', 'org-1', 'ws-1', undefined, 'archived');

    const [url] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('/v1/orgs/org-1/workspaces/ws-1/agent/conversations?status=archived');
  });
});

describe('startXunxingConversation', () => {
  it('sends message and directory with the idempotency key', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonReply({ conversationId: 'conv-1', runId: 'run-1' }, 202),
    );
    vi.stubGlobal('fetch', fetchMock);

    await api.startXunxingConversation(
      'token-1',
      'org-1',
      'ws-1',
      '整理标讯',
      'docs/tenders',
      'key-1',
    );

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('/v1/orgs/org-1/workspaces/ws-1/agent/conversations');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ message: '整理标讯', directory: 'docs/tenders' }));
    expect(init?.headers).toMatchObject({ 'Idempotency-Key': 'key-1' });
  });

  it('sends an empty directory for the workspace root', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonReply({ conversationId: 'conv-1', runId: 'run-1' }, 202),
    );
    vi.stubGlobal('fetch', fetchMock);

    await api.startXunxingConversation('token-1', 'org-1', 'ws-1', '你好', '', 'key-2');

    const [, init] = fetchMock.mock.calls[0] ?? [];
    expect(init?.body).toBe(JSON.stringify({ message: '你好', directory: '' }));
  });
});

describe('updateXunxingConversation', () => {
  it('patches archive state and resolves undefined on 204', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      noContentReply(),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await api.updateXunxingConversation('token-1', 'org-1', 'ws-1', 'conv-1', {
      archived: true,
    });

    expect(result).toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('/v1/orgs/org-1/workspaces/ws-1/agent/conversations/conv-1');
    expect(init?.method).toBe('PATCH');
    expect(init?.body).toBe(JSON.stringify({ archived: true }));
  });
});

describe('deleteXunxingConversation', () => {
  it('deletes the conversation and resolves undefined on 204', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      noContentReply(),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await api.deleteXunxingConversation('token-1', 'org-1', 'ws-1', 'conv-1');

    expect(result).toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('/v1/orgs/org-1/workspaces/ws-1/agent/conversations/conv-1');
    expect(init?.method).toBe('DELETE');
  });
});
