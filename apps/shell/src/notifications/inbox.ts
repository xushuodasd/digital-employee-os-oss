import type { ApiUserNotification } from '../api/client';

export function mergeNotificationPages(
  current: ApiUserNotification[],
  incoming: ApiUserNotification[],
): ApiUserNotification[] {
  const seen = new Set(current.map((item) => item.id));
  const appended = incoming.filter((item) => {
    if (seen.has(item.id)) {
      return false;
    }
    seen.add(item.id);
    return true;
  });
  return appended.length > 0 ? [...current, ...appended] : current;
}

export function countUnread(items: ApiUserNotification[]): number {
  return items.filter((item) => !item.read).length;
}

export function markNotificationsReadIn(
  items: ApiUserNotification[],
  ids: readonly string[],
): ApiUserNotification[] {
  const targets = new Set(ids);
  let changed = false;
  const next = items.map((item) => {
    if (item.read || !targets.has(item.id)) {
      return item;
    }
    changed = true;
    return { ...item, read: true };
  });
  return changed ? next : items;
}
