import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, type ApiApp, type ApiOfficialAppUserState } from '../api/client';
import { useSessionStore } from '../session/sessionStore';
import { useOfficialAppState } from './useOfficialAppState';

const appId = 'official-presentation';
const app: ApiApp = {
  id: appId,
  name: 'PPT 生成器',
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

function signIn(id: string, orgId = 'org') {
  useSessionStore.setState({
    status: 'signedIn',
    token: `token-${id}-${orgId}`,
    user: { id, orgId, email: `${id}@example.test`, displayName: id, roles: ['member'] },
    apps: [app],
  });
}

const version = (text: string) => ({ schema: 1, text });
function decode(data: Record<string, unknown>) {
  if (!Object.keys(data).length) return version('');
  if (data.schema !== 1 || typeof data.text !== 'string') throw new Error('格式不受支持');
  return version(data.text);
}

const renderState = () => renderHook(() => useOfficialAppState(appId, decode));

function pendingRecord() {
  let resolve!: (value: ApiOfficialAppUserState) => void;
  const promise = new Promise<ApiOfficialAppUserState>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

beforeEach(() => signIn('owner'));

afterEach(() => {
  vi.restoreAllMocks();
  act(() => useSessionStore.setState({ status: 'signedOut', token: null, user: null, apps: [] }));
});

describe('useOfficialAppState', () => {
  it('decodes an empty state and reopens the persisted record', async () => {
    let stored: ApiOfficialAppUserState = { revision: 0, data: {} };
    const read = vi.spyOn(api, 'getOfficialAppState').mockImplementation(async () => stored);
    const write = vi
      .spyOn(api, 'saveOfficialAppState')
      .mockImplementation(async (_, __, ___, input) => {
        stored = { revision: input.revision + 1, data: input.data };
        return stored;
      });
    const first = renderState();
    await waitFor(() => expect(first.result.current.status).toBe('ready'));
    expect(first.result.current.data).toEqual(version(''));
    await act(async () => {
      expect(await first.result.current.save(version('published'))).toBe(true);
    });
    expect(first.result.current.revision).toBe(1);
    expect(write).toHaveBeenCalledWith(
      'token-owner-org',
      'org',
      appId,
      { revision: 0, data: version('published') },
      read.mock.calls[0]?.[3],
    );
    first.unmount();
    const second = renderState();
    await waitFor(() => expect(second.result.current.data).toEqual(version('published')));
  });

  it('aborts an old read and hides its response after changing account', async () => {
    const old = pendingRecord();
    const read = vi
      .spyOn(api, 'getOfficialAppState')
      .mockReturnValueOnce(old.promise)
      .mockResolvedValue({ revision: 3, data: version('new account') });
    const { result } = renderState();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    act(() => signIn('colleague'));
    expect(read.mock.calls[0]?.[3]?.aborted).toBe(true);
    expect(result.current.data).toBeNull();
    await waitFor(() => expect(result.current.data).toEqual(version('new account')));
    await act(async () => old.resolve({ revision: 8, data: version('old account') }));
    expect(result.current.data).toEqual(version('new account'));
    expect(result.current.revision).toBe(3);
  });

  it('ignores a late write across organizations and stops queued writes', async () => {
    vi.spyOn(api, 'getOfficialAppState').mockResolvedValue({
      revision: 2,
      data: version('server'),
    });
    const old = pendingRecord();
    const write = vi.spyOn(api, 'saveOfficialAppState').mockReturnValueOnce(old.promise);
    const { result } = renderState();
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const originalScope = result.current.scopeKey;
    const oldSave = result.current.save;
    let pending!: Promise<boolean>;
    let queued!: Promise<boolean>;
    act(() => {
      pending = oldSave(version('old edit'));
      queued = oldSave(version('queued edit'));
    });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    act(() => signIn('owner', 'second-org'));
    expect(result.current.data).toBeNull();
    expect(write.mock.calls[0]?.[4]?.aborted).toBe(true);
    await act(async () => old.resolve({ revision: 9, data: version('old response') }));
    await expect(pending).resolves.toBe(false);
    await expect(queued).resolves.toBe(false);
    await expect(oldSave(version('stale handler'))).resolves.toBe(false);
    expect(result.current.data).toEqual(version('server'));
    expect(result.current.scopeKey).not.toBe(originalScope);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('uses the returned revision to serialize successful edits', async () => {
    vi.spyOn(api, 'getOfficialAppState').mockResolvedValue({
      revision: 2,
      data: version('server'),
    });
    const first = pendingRecord();
    const write = vi
      .spyOn(api, 'saveOfficialAppState')
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ revision: 4, data: version('second') });
    const { result } = renderState();
    await waitFor(() => expect(result.current.status).toBe('ready'));
    let pending!: Promise<boolean>;
    let queued!: Promise<boolean>;
    act(() => {
      pending = result.current.save(version('first'));
      queued = result.current.save(version('second'));
    });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    await act(async () => first.resolve({ revision: 3, data: version('first') }));
    await expect(pending).resolves.toBe(true);
    await expect(queued).resolves.toBe(true);
    expect(write.mock.calls.map((call) => call[3])).toEqual([
      { revision: 2, data: version('first') },
      { revision: 3, data: version('second') },
    ]);
    expect(result.current.data).toEqual(version('second'));
  });

  it('preserves the last loaded record on conflict until an explicit reload', async () => {
    const read = vi
      .spyOn(api, 'getOfficialAppState')
      .mockResolvedValueOnce({ revision: 2, data: version('original') })
      .mockResolvedValueOnce({ revision: 3, data: version('another window') });
    const write = vi
      .spyOn(api, 'saveOfficialAppState')
      .mockRejectedValueOnce(new ApiError(409, 'APP_STATE_CONFLICT', 'stale'))
      .mockResolvedValueOnce({ revision: 4, data: version('my draft') });
    const { result } = renderState();
    await waitFor(() => expect(result.current.status).toBe('ready'));
    await act(async () => {
      await expect(
        Promise.all([
          result.current.save(version('my draft')),
          result.current.save(version('queued draft')),
        ]),
      ).resolves.toEqual([false, false]);
    });
    expect(result.current).toMatchObject({
      status: 'conflict',
      data: version('original'),
      revision: 2,
      error: { phase: 'save', kind: 'conflict' },
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    await act(async () => {
      expect(await result.current.reload()).toEqual(version('another window'));
    });
    await act(async () => expect(await result.current.save(version('my draft'))).toBe(true));
    expect(write.mock.calls[1]?.[3]).toEqual({ revision: 3, data: version('my draft') });
  });

  it('clears decoded data immediately when the app is uninstalled', async () => {
    const read = vi.spyOn(api, 'getOfficialAppState').mockResolvedValue({
      revision: 2,
      data: version('private state'),
    });
    const { result } = renderState();
    await waitFor(() => expect(result.current.status).toBe('ready'));
    act(() => useSessionStore.setState({ apps: [{ ...app, installed: false }] }));
    expect(result.current).toMatchObject({ status: 'unavailable', data: null, revision: null });
    expect(read.mock.calls[0]?.[3]?.aborted).toBe(true);
    await expect(result.current.reload()).resolves.toBeNull();
    await expect(result.current.save(version('post-uninstall'))).resolves.toBe(false);
  });

  it('blocks writing an undecodable saved version and allows reloading valid data', async () => {
    vi.spyOn(api, 'getOfficialAppState')
      .mockResolvedValueOnce({ revision: 3, data: { schema: 2, text: 'newer version' } })
      .mockResolvedValueOnce({ revision: 4, data: version('valid version') });
    const write = vi.spyOn(api, 'saveOfficialAppState');
    const { result } = renderState();
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error).toMatchObject({ phase: 'load', kind: 'decode' });
    await expect(result.current.save(version('draft'))).resolves.toBe(false);
    expect(write).not.toHaveBeenCalled();
    await act(async () => expect(await result.current.reload()).toEqual(version('valid version')));
  });
});
