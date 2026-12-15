import { describe, expect, it } from 'vitest';
import type { ApiUserNotification } from '../api/client';
import { countUnread, markNotificationsReadIn, mergeNotificationPages } from './inbox';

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

describe('mergeNotificationPages', () => {
  it('appends a later page in order without duplicating ids', () => {
    const first = [notification('a'), notification('b')];
    const second = [notification('b', true), notification('c')];

    expect(mergeNotificationPages(first, second).map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });

  it('keeps the state already on screen for a duplicated id', () => {
    const first = [notification('a', false)];
    const second = [notification('a', true)];

    expect(mergeNotificationPages(first, second)[0]?.read).toBe(false);
  });
});

describe('countUnread', () => {
  it('counts only unread notifications', () => {
    expect(countUnread([notification('a'), notification('b', true), notification('c')])).toBe(2);
  });
});

describe('markNotificationsReadIn', () => {
  it('marks exactly the listed ids and leaves the rest untouched', () => {
    const items = [notification('a'), notification('b'), notification('c')];

    expect(markNotificationsReadIn(items, ['a', 'c']).map((item) => item.read)).toEqual([
      true,
      false,
      true,
    ]);
  });

  it('returns the same array when every id is already read', () => {
    const items = [notification('a', true)];

    expect(markNotificationsReadIn(items, ['a'])).toBe(items);
  });
});
