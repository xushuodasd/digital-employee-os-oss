import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, type ApiOfficialAppUserState } from './client';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('official app state API', () => {
  it('reads the scoped app state and forwards cancellation', async () => {
    const state = { revision: 0, data: {} };
    const fetchState = vi.fn(async () => Response.json(state));
    vi.stubGlobal('fetch', fetchState);
    const { signal } = new AbortController();

    await expect(
      api.getOfficialAppState('token', 'org 1', 'official-a/b', signal),
    ).resolves.toEqual(state);
    expect(fetchState).toHaveBeenCalledWith('/v1/orgs/org%201/apps/official-a%2Fb/user-state', {
      method: 'GET',
      headers: expect.objectContaining({ Authorization: 'Bearer token' }),
      signal,
    });
  });

  it('sends the revision and data and exposes a stale write conflict', async () => {
    const state: ApiOfficialAppUserState = { revision: 2, data: { notes: [{ title: 'draft' }] } };
    const fetchState = vi.fn(async () =>
      Response.json({ code: 'APP_STATE_CONFLICT', message: 'revision changed' }, { status: 409 }),
    );
    vi.stubGlobal('fetch', fetchState);
    const { signal } = new AbortController();

    await expect(
      api.saveOfficialAppState('token', 'org', 'official-a', state, signal),
    ).rejects.toMatchObject({
      status: 409,
      code: 'APP_STATE_CONFLICT',
    });
    expect(fetchState).toHaveBeenCalledWith('/v1/orgs/org/apps/official-a/user-state', {
      method: 'PUT',
      headers: expect.objectContaining({ Authorization: 'Bearer token' }),
      body: JSON.stringify(state),
      signal,
    });
  });
});
