import { afterEach, expect, it, vi } from 'vitest';
import { api } from './client';

afterEach(() => vi.unstubAllGlobals());

it('keeps room identity, the revision and cancellation bound to both whiteboard operations', async () => {
  const state = { revision: 3, data: { version: 1, nodes: [] } };
  const { signal } = new AbortController();
  const fixture = vi.fn(async (_path, request: RequestInit) =>
    request.method === 'PUT'
      ? Response.json({ code: 'VERSION_CONFLICT', message: 'the room changed' }, { status: 409 })
      : Response.json(state),
  );
  vi.stubGlobal('fetch', fixture);

  await expect(api.getRoomWhiteboard('token', 'org 1', 'room/2', signal)).resolves.toEqual(state);
  await expect(
    api.saveRoomWhiteboard('token', 'org 1', 'room/2', state, signal),
  ).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });

  const path = '/v1/orgs/org%201/collaboration-rooms/room%2F2/whiteboard';
  const headers = expect.objectContaining({ Authorization: 'Bearer token' });
  expect(fixture).toHaveBeenNthCalledWith(1, path, { method: 'GET', headers, signal });
  expect(fixture).toHaveBeenNthCalledWith(2, path, {
    method: 'PUT',
    headers,
    body: JSON.stringify(state),
    signal,
  });
});
