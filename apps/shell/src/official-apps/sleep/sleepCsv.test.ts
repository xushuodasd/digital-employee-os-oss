import { describe, expect, it } from 'vitest';
import { parseSleepCsv, resolveSessionWindow } from './sleepCsv';

describe('睡眠 CSV 导入', () => {
  it('reads quoted sources, unknown values and extra columns from a UTF-8 export', () => {
    const csv =
      '﻿date,start,end,source,asleep_minutes,deep_minutes,rem_minutes,light_minutes,awake_minutes,efficiency_percent,note\r\n' +
      '2026-12-04,23:10,07:05,"腕带, A",430,95,80,225,30,93.5,备注\r\n' +
      '2026-12-03,22:50,06:40,腕带 B,405,,70,unknown,25,,备注\r\n';
    const result = parseSleepCsv(csv);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rowCount).toBe(2);
    expect(result.ignoredColumns).toEqual(['note']);
    expect(result.sessions[0]).toMatchObject({
      date: '2026-12-04',
      start: '2026-12-03T23:10',
      end: '2026-12-04T07:05',
      source: '腕带, A',
      asleepMinutes: 430,
      deepMinutes: 95,
      remMinutes: 80,
      lightMinutes: 225,
      awakeMinutes: 30,
      efficiencyPercent: 93.5,
    });
    expect(result.sessions[1]).toMatchObject({
      date: '2026-12-03',
      start: '2026-12-02T22:50',
      end: '2026-12-03T06:40',
      source: '腕带 B',
      asleepMinutes: 405,
      deepMinutes: null,
      remMinutes: 70,
      lightMinutes: null,
      awakeMinutes: 25,
      efficiencyPercent: null,
    });
  });

  it('accepts Chinese headers and full local date-times without a date column', () => {
    const result = parseSleepCsv(
      [
        '日期,入睡时间,起床时间,设备,总睡眠分钟,深睡分钟,REM分钟,浅睡分钟,清醒分钟,睡眠效率',
        '2026-12-04,2026-12-03T23:10,2026-12-04 07:05,手表,430,95,80,225,30,93.5',
      ].join('\n'),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sessions[0]).toMatchObject({
      date: '2026-12-04',
      start: '2026-12-03T23:10',
      end: '2026-12-04T07:05',
      source: '手表',
      efficiencyPercent: 93.5,
    });
  });

  it('rejects every row when dates, sources or source-nights are invalid', () => {
    const result = parseSleepCsv(
      [
        'date,start,end,source,asleep_minutes,deep_minutes,efficiency_percent',
        '2026-02-30,23:00,07:00,腕带 C,430,90,90',
        '2026-12-04,23:00,07:00,,430,90,90',
        '2026-12-04,23:00,07:00,腕带 C,430,90,90',
        '2026-12-04,22:00,06:00,腕带 C,430,90,90',
      ].join('\n'),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.issueCount).toBe(3);
    const messages = result.issues.map((issue) => `${issue.line}:${issue.message}`).join('\n');
    expect(messages).toContain('2:日期须为');
    expect(messages).toContain('3:设备来源不能为空');
    expect(messages).toContain('5:与第 4 行的来源和日期重复');
  });

  it('reports missing columns, metric ranges and rows with no tracked metric', () => {
    const missing = parseSleepCsv('date,start,source\n2026-12-04,23:00,腕带');
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.issues[0]?.message).toContain('缺少「结束时间」列（end）');
    }

    const metrics = parseSleepCsv(
      [
        'date,start,end,source,asleep_minutes,efficiency_percent',
        '2026-12-04,23:00,07:00,腕带,9999,101',
        '2026-12-03,23:00,07:00,腕带,,',
      ].join('\n'),
    );
    expect(metrics.ok).toBe(false);
    if (metrics.ok) return;
    const text = metrics.issues.map((issue) => issue.message).join('\n');
    expect(text).toContain('睡眠分钟须为');
    expect(text).toContain('睡眠效率须为');
    expect(text).toContain('至少填写一项睡眠指标');
  });

  it('rejects time-zone timestamps and mixed clock/date-time formats', () => {
    const timezone = parseSleepCsv(
      [
        'date,start,end,source,asleep_minutes',
        '2026-12-04,2026-12-03T23:00Z,2026-12-04T07:00,腕带,430',
      ].join('\n'),
    );
    expect(timezone.ok).toBe(false);
    if (!timezone.ok) {
      expect(timezone.issues[0]?.message).toContain('不支持带时区的日期时间');
    }

    expect(resolveSessionWindow('2026-12-04', '23:00', '2026-12-04T07:00')).toMatchObject({
      ok: false,
    });
    expect(resolveSessionWindow('2026-12-04', '13:00', '14:00')).toMatchObject({
      ok: true,
      date: '2026-12-04',
      start: '2026-12-04T13:00',
      end: '2026-12-04T14:00',
    });
    expect(resolveSessionWindow('2026-12-04', '23:00', '07:00')).toMatchObject({
      ok: true,
      date: '2026-12-04',
      start: '2026-12-03T23:00',
      end: '2026-12-04T07:00',
    });
  });
});
