import { describe, expect, it } from 'vitest';
import type { ApiXunxingConversationSummary } from '../api/client';
import {
  filterXunxingSessions,
  formatSessionTime,
  groupXunxingSessions,
} from './xunxingSessionGroups';

const now = new Date('2026-12-07T12:00:00+08:00');

function localTime(daysAgo: number, hour: number, minute = 0): Date {
  const value = new Date(now);
  value.setDate(value.getDate() - daysAgo);
  value.setHours(hour, minute, 0, 0);
  return value;
}

function session(
  id: string,
  title: string,
  daysAgo: number,
  hour: number,
  minute = 0,
): ApiXunxingConversationSummary {
  return { id, title, updatedAt: localTime(daysAgo, hour, minute).toISOString() };
}

describe('groupXunxingSessions', () => {
  it('splits sessions into today, yesterday, week, and earlier with empty groups omitted', () => {
    const items = [
      session('today-early', '今天较早', 0, 9),
      session('today-late', '今天较晚', 0, 11),
      session('yesterday', '昨天会话', 1, 18, 2),
      session('week', '五天前会话', 5, 10),
      session('earlier', '十天前会话', 10, 10),
    ];

    const groups = groupXunxingSessions(items, now);

    expect(groups.map((group) => group.key)).toEqual(['today', 'yesterday', 'week', 'earlier']);
    expect(groups.map((group) => group.label)).toEqual(['今天', '昨天', '最近 7 天', '更早']);
    expect(groups.map((group) => group.items.length)).toEqual([2, 1, 1, 1]);
    expect(groups[0]?.items.map((item) => item.id)).toEqual(['today-late', 'today-early']);
    expect(groups[1]?.items.map((item) => item.id)).toEqual(['yesterday']);
    expect(groups[2]?.items.map((item) => item.id)).toEqual(['week']);
    expect(groups[3]?.items.map((item) => item.id)).toEqual(['earlier']);
  });

  it('omits empty groups and keeps the remaining order', () => {
    const groups = groupXunxingSessions([session('week', '五天前会话', 5, 10)], now);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.key).toBe('week');
    expect(groups[0]?.items[0]?.id).toBe('week');
  });

  it('returns no groups for an empty list', () => {
    expect(groupXunxingSessions([], now)).toEqual([]);
  });
});

describe('filterXunxingSessions', () => {
  const items: ApiXunxingConversationSummary[] = [
    { id: 'upper', title: 'Risk REPORT', updatedAt: localTime(0, 9).toISOString() },
    { id: 'lower', title: 'weekly risk digest', updatedAt: localTime(1, 9).toISOString() },
    { id: 'time-only', title: '周报整理', updatedAt: localTime(2, 9).toISOString() },
  ];

  it('matches titles without regard to English letter case', () => {
    expect(filterXunxingSessions(items, 'RISK').map((item) => item.id)).toEqual(['upper', 'lower']);
    expect(filterXunxingSessions(items, 'report').map((item) => item.id)).toEqual(['upper']);
  });

  it('returns every session for an empty or whitespace query', () => {
    expect(filterXunxingSessions(items, '').map((item) => item.id)).toEqual([
      'upper',
      'lower',
      'time-only',
    ]);
    expect(filterXunxingSessions(items, '   ').map((item) => item.id)).toEqual([
      'upper',
      'lower',
      'time-only',
    ]);
  });

  it('matches only the title, never the timestamp', () => {
    expect(filterXunxingSessions(items, '2026')).toEqual([]);
    expect(filterXunxingSessions(items, '周报')).toHaveLength(1);
  });
});

describe('formatSessionTime', () => {
  it('formats today as HH:mm', () => {
    expect(formatSessionTime(localTime(0, 9, 5).toISOString(), now)).toBe('09:05');
  });

  it('formats yesterday as 昨天', () => {
    expect(formatSessionTime(localTime(1, 18, 2).toISOString(), now)).toBe('昨天');
  });

  it('formats the current week as M月D日', () => {
    const value = localTime(5, 10);
    expect(formatSessionTime(value.toISOString(), now)).toBe(
      `${value.getMonth() + 1}月${value.getDate()}日`,
    );
  });

  it('formats earlier dates as YYYY/M/D', () => {
    const value = localTime(10, 10);
    expect(formatSessionTime(value.toISOString(), now)).toBe(
      `${value.getFullYear()}/${value.getMonth() + 1}/${value.getDate()}`,
    );
  });
});
