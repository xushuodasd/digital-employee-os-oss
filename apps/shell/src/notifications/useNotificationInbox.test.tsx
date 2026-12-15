import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, type ApiUserNotification } from '../api/client';
import { useNotificationInbox } from './useNotificationInbox';

function notification(id: string, read = false): ApiUserNotification {
  return {
    id,
    orgId: 'org-1',
    userId: 'user-1',
    kind: 'task.succeeded',
    title: id,
    body: '',
    read,
    createdAt: '2026-12-07T00:00:00Z',
  };
}

const signedIn = {
  open: true,
  token: 'token-1',
  accountId: 'user-1',
  orgId: 'org-1',
  sessionKey: 'org-1:user-1:token-1',
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useNotificationInbox', () => {
  it('loads the first page and exposes the next cursor', async () => {
    const list = vi
      .spyOn(api, 'notifications')
      .mockResolvedValue({ items: [notification('a')], nextCursor: 'cursor-1' });

    const { result } = renderHook(() => useNotificationInbox(signedIn));

    await waitFor(() => expect(result.current.state).toBe('ready'));
    expect(result.current.items.map((item) => item.id)).toEqual(['a']);
    expect(result.current.nextCursor).toBe('cursor-1');
    expect(list).toHaveBeenCalledWith('token-1', 'org-1', { limit: 30 }, expect.any(AbortSignal));
  });

  it('appends the next page in order without duplicating ids', async () => {
    vi.spyOn(api, 'notifications')
      .mockResolvedValueOnce({ items: [notification('a')], nextCursor: 'cursor-1' })
      .mockResolvedValueOnce({ items: [notification('b'), notification('a')] });

    const { result } = renderHook(() => useNotificationInbox(signedIn));
    await waitFor(() => expect(result.current.state).toBe('ready'));

    act(() => result.current.loadMore());

    await waitFor(() => expect(result.current.items).toHaveLength(2));
    expect(result.current.items.map((item) => item.id)).toEqual(['a', 'b']);
    expect(result.current.nextCursor).toBeNull();
    expect(api.notifications).toHaveBeenLastCalledWith(
      'token-1',
      'org-1',
      { cursor: 'cursor-1', limit: 30 },
      expect.any(AbortSignal),
    );
  });

  it('keeps the loaded items when a later page fails', async () => {
    vi.spyOn(api, 'notifications')
      .mockResolvedValueOnce({ items: [notification('a')], nextCursor: 'cursor-1' })
      .mockRejectedValueOnce(new ApiError(500, 'INTERNAL', 'boom'));

    const { result } = renderHook(() => useNotificationInbox(signedIn));
    await waitFor(() => expect(result.current.state).toBe('ready'));

    act(() => result.current.loadMore());

    await waitFor(() => expect(result.current.loadMoreError).toBe('failed'));
    expect(result.current.items.map((item) => item.id)).toEqual(['a']);
    expect(result.current.nextCursor).toBe('cursor-1');
    expect(result.current.loadingMore).toBe(false);
  });

  it('marks one notification read optimistically and posts only that id', async () => {
    vi.spyOn(api, 'notifications').mockResolvedValue({
      items: [notification('a'), notification('b')],
    });
    let finish!: () => void;
    const pending = new Promise<{ marked: number }>((resolve) => {
      finish = () => resolve({ marked: 1 });
    });
    const mark = vi.spyOn(api, 'markNotificationsRead').mockReturnValue(pending);

    const { result } = renderHook(() => useNotificationInbox(signedIn));
    await waitFor(() => expect(result.current.state).toBe('ready'));

    let outcome: Promise<boolean> | undefined;
    act(() => {
      outcome = result.current.markRead(['a']);
    });
    expect(result.current.items.map((item) => item.read)).toEqual([true, false]);
    expect(result.current.markingRead).toBe(true);

    await act(async () => {
      finish();
      await outcome;
    });
    expect(mark).toHaveBeenCalledWith('token-1', 'org-1', ['a']);
    expect(result.current.markingRead).toBe(false);
    expect(result.current.markFailed).toBe(false);
  });

  it('restores the notification when the read request fails', async () => {
    vi.spyOn(api, 'notifications').mockResolvedValue({ items: [notification('a')] });
    vi.spyOn(api, 'markNotificationsRead').mockRejectedValue(new ApiError(500, 'INTERNAL', 'boom'));

    const { result } = renderHook(() => useNotificationInbox(signedIn));
    await waitFor(() => expect(result.current.state).toBe('ready'));

    await act(async () => {
      expect(await result.current.markRead(['a'])).toBe(false);
    });

    expect(result.current.items[0]?.read).toBe(false);
    expect(result.current.markFailed).toBe(true);
    expect(result.current.markingRead).toBe(false);
  });

  it('clears the inbox when the panel closes', async () => {
    vi.spyOn(api, 'notifications').mockResolvedValue({ items: [notification('a')] });

    const { result, rerender } = renderHook((options) => useNotificationInbox(options), {
      initialProps: signedIn,
    });
    await waitFor(() => expect(result.current.state).toBe('ready'));

    rerender({ ...signedIn, open: false });

    await waitFor(() => expect(result.current.items).toEqual([]));
    expect(result.current.state).toBe('idle');
    expect(result.current.scope).toBeNull();
  });

  it('ignores a first page that belongs to a previous account', async () => {
    let finishOld!: (value: { items: ApiUserNotification[] }) => void;
    const old = new Promise<{ items: ApiUserNotification[] }>((resolve) => {
      finishOld = resolve;
    });
    vi.spyOn(api, 'notifications')
      .mockReturnValueOnce(old)
      .mockResolvedValueOnce({ items: [notification('new')] });

    const { result, rerender } = renderHook((options) => useNotificationInbox(options), {
      initialProps: signedIn,
    });
    rerender({
      ...signedIn,
      token: 'token-2',
      accountId: 'user-2',
      sessionKey: 'org-1:user-2:token-2',
    });
    await waitFor(() => expect(result.current.items.map((item) => item.id)).toEqual(['new']));

    await act(async () => {
      finishOld({ items: [notification('old')] });
      await Promise.resolve();
    });

    expect(result.current.items.map((item) => item.id)).toEqual(['new']);
  });
});
