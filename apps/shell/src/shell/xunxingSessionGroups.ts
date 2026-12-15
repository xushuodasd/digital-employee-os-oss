import type { ApiXunxingConversationSummary } from '../api/client';

export type XunxingSessionGroupKey = 'today' | 'yesterday' | 'week' | 'earlier';

export type XunxingSessionGroup = {
  key: XunxingSessionGroupKey;
  label: string;
  items: ApiXunxingConversationSummary[];
};

const GROUP_ORDER: readonly XunxingSessionGroupKey[] = ['today', 'yesterday', 'week', 'earlier'];

const GROUP_LABELS: Record<XunxingSessionGroupKey, string> = {
  today: '今天',
  yesterday: '昨天',
  week: '最近 7 天',
  earlier: '更早',
};

const WEEK_WINDOW_DAYS = 7;

const timeFormatter = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const monthDayFormatter = new Intl.DateTimeFormat('zh-CN', {
  month: 'long',
  day: 'numeric',
});

const fullDateFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

function startOfDay(value: Date): number {
  const start = new Date(value);
  start.setHours(0, 0, 0, 0);
  return start.getTime();
}

function addDays(timestamp: number, days: number): number {
  const value = new Date(timestamp);
  value.setDate(value.getDate() + days);
  return value.getTime();
}

function sessionTime(value: string): number {
  const timestamp = new Date(value).getTime();
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function groupOf(
  timestamp: number,
  boundaries: { today: number; yesterday: number; week: number },
) {
  if (timestamp >= boundaries.today) return 'today';
  if (timestamp >= boundaries.yesterday) return 'yesterday';
  if (timestamp >= boundaries.week) return 'week';
  return 'earlier';
}

export function groupXunxingSessions(
  items: ApiXunxingConversationSummary[],
  now: Date = new Date(),
): XunxingSessionGroup[] {
  const today = startOfDay(now);
  const boundaries = {
    today,
    yesterday: addDays(today, -1),
    week: addDays(today, -(WEEK_WINDOW_DAYS - 1)),
  };

  const buckets = new Map<XunxingSessionGroupKey, ApiXunxingConversationSummary[]>();
  for (const item of items) {
    const key = groupOf(sessionTime(item.updatedAt), boundaries);
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.push(item);
    } else {
      buckets.set(key, [item]);
    }
  }

  return GROUP_ORDER.flatMap((key) => {
    const bucket = buckets.get(key);
    if (!bucket || bucket.length === 0) {
      return [];
    }
    bucket.sort((left, right) => sessionTime(right.updatedAt) - sessionTime(left.updatedAt));
    return [{ key, label: GROUP_LABELS[key], items: bucket }];
  });
}

export function filterXunxingSessions(
  items: ApiXunxingConversationSummary[],
  query: string,
): ApiXunxingConversationSummary[] {
  const needle = query.trim().toLocaleLowerCase('zh-CN');
  if (!needle) {
    return items;
  }
  return items.filter((item) => item.title.toLocaleLowerCase('zh-CN').includes(needle));
}

export function formatSessionTime(value: string, now: Date = new Date()): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const today = startOfDay(now);
  const boundaries = {
    today,
    yesterday: addDays(today, -1),
    week: addDays(today, -(WEEK_WINDOW_DAYS - 1)),
  };
  const key = groupOf(date.getTime(), boundaries);
  if (key === 'today') {
    return timeFormatter.format(date);
  }
  if (key === 'yesterday') {
    return GROUP_LABELS.yesterday;
  }
  if (key === 'week') {
    return monthDayFormatter.format(date);
  }
  return fullDateFormatter.format(date);
}
