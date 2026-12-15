import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, type ApiWorkspaceAIKey } from './client';

const key: ApiWorkspaceAIKey = {
  id: 'key-1',
  workspaceId: 'ws-1',
  name: 'builder',
  prefix: 'deos_ab12',
  allowedModels: ['deos-chat'],
  monthlyTokenLimit: 1_000_000,
  tokensUsed: 42,
  quotaResetAt: '2027-01-01T00:00:00.000Z',
  status: 'active',
  createdAt: '2026-12-01T08:00:00.000Z',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('workspace AI key API', () => {
  it('lists keys with auth and forwards cancellation', async () => {
    const fetchKeys = vi.fn(async () => Response.json({ items: [key] }));
    vi.stubGlobal('fetch', fetchKeys);
    const { signal } = new AbortController();

    await expect(api.listWorkspaceAIKeys('token', 'org 1', 'ws/1', signal)).resolves.toEqual({
      items: [key],
    });
    expect(fetchKeys).toHaveBeenCalledWith('/v1/orgs/org%201/workspaces/ws%2F1/ai-keys', {
      method: 'GET',
      headers: expect.objectContaining({ Authorization: 'Bearer token' }),
      signal,
    });
  });

  it('creates a key and passes the one-time secret through', async () => {
    const created = { key, secret: 'deos_live_once' };
    const fetchCreate = vi.fn(async () => Response.json(created, { status: 201 }));
    vi.stubGlobal('fetch', fetchCreate);
    const input = {
      name: 'builder',
      allowedModels: ['deos-chat', 'deos-fast'],
      monthlyTokenLimit: 1_000_000,
      expiresAt: '2027-01-01T00:00:00.000Z',
    };

    await expect(api.createWorkspaceAIKey('token', 'org', 'ws', input)).resolves.toEqual(created);
    expect(fetchCreate).toHaveBeenCalledWith('/v1/orgs/org/workspaces/ws/ai-keys', {
      method: 'POST',
      headers: expect.objectContaining({
        Authorization: 'Bearer token',
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify(input),
    });
  });

  it('creates a key with only the required fields', async () => {
    const fetchCreate = vi.fn(async () =>
      Response.json({ key, secret: 'secret' }, { status: 201 }),
    );
    vi.stubGlobal('fetch', fetchCreate);

    await api.createWorkspaceAIKey('token', 'org', 'ws', { name: 'builder', monthlyTokenLimit: 0 });

    expect(fetchCreate).toHaveBeenCalledWith('/v1/orgs/org/workspaces/ws/ai-keys', {
      method: 'POST',
      headers: expect.objectContaining({ Authorization: 'Bearer token' }),
      body: JSON.stringify({ name: 'builder', monthlyTokenLimit: 0 }),
    });
  });

  it('rotates a key by encoded id and returns the new secret', async () => {
    const rotated = { key: { ...key, prefix: 'deos_cd34' }, secret: 'deos_rotated_once' };
    const fetchRotate = vi.fn(async () => Response.json(rotated));
    vi.stubGlobal('fetch', fetchRotate);

    await expect(api.rotateWorkspaceAIKey('token', 'org', 'ws', 'key/1')).resolves.toEqual(rotated);
    expect(fetchRotate).toHaveBeenCalledWith('/v1/orgs/org/workspaces/ws/ai-keys/key%2F1/rotate', {
      method: 'POST',
      headers: expect.objectContaining({ Authorization: 'Bearer token' }),
    });
  });

  it('revokes a key by encoded id and resolves on 204', async () => {
    const fetchRevoke = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchRevoke);

    await expect(api.revokeWorkspaceAIKey('token', 'org', 'ws', 'key 1')).resolves.toBeUndefined();
    expect(fetchRevoke).toHaveBeenCalledWith('/v1/orgs/org/workspaces/ws/ai-keys/key%201', {
      method: 'DELETE',
      headers: expect.objectContaining({ Authorization: 'Bearer token' }),
    });
  });
});
