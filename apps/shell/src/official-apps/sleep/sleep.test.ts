import { describe, expect, it } from 'vitest';
import {
  ALL_SOURCES,
  SIMULATOR_SOURCE,
  decodeSleep,
  formatDuration,
  formatPercent,
  mergeImportedSessions,
  parseDateText,
  scopedSessions,
  sleepDataKey,
  summarizeSessions,
  type SessionInput,
  type SleepData,
  type SleepSession,
} from './sleep';
import {
  SIMULATOR_NIGHTS,
  createSimulatorSessions,
  mergeSimulatorSessions,
} from './sleepSimulator';

const BASE_INPUT: SessionInput = {
  date: '2026-12-04',
  start: '2026-12-03T23:00',
  end: '2026-12-04T07:00',
  asleepMinutes: 450,
  deepMinutes: 90,
  remMinutes: 80,
  lightMinutes: 280,
  awakeMinutes: 30,
  efficiencyPercent: 94,
  source: '腕带 A',
};

function makeInput(overrides: Partial<SessionInput> = {}): SessionInput {
  return { ...BASE_INPUT, ...overrides };
}

function makeSession(overrides: Partial<SleepSession> = {}): SleepSession {
  const { id = 'default-id', ...rest } = overrides;
  return { id, ...BASE_INPUT, ...rest };
}

describe('睡眠数据解码', () => {
  it('decodes an empty record and a full payload with the same strict schema', () => {
    expect(decodeSleep({})).toEqual({
      version: 1,
      settings: { rangeDays: 7, sourceFilter: ALL_SOURCES },
      sessions: [],
    });

    const first = makeSession({ id: 'a' });
    const second = makeSession({
      id: 'b',
      date: '2026-12-03',
      start: '2026-12-02T22:50',
      end: '2026-12-03T06:40',
      source: '腕带 B',
      deepMinutes: null,
      lightMinutes: null,
      efficiencyPercent: null,
    });
    const decoded = decodeSleep({
      version: 1,
      settings: { rangeDays: 30, sourceFilter: '腕带 B' },
      sessions: [first, second],
    });

    expect(decoded.settings).toEqual({ rangeDays: 30, sourceFilter: '腕带 B' });
    expect(decoded.sessions.map((session) => session.id)).toEqual(['b', 'a']);
    expect(sleepDataKey(decoded)).toBe(sleepDataKey({ ...decoded, sessions: [second, first] }));
  });

  it('rejects impossible dates, duplicate source-nights and untracked metrics', () => {
    expect(parseDateText('2026-02-29')).toBeNull();
    expect(parseDateText('2024-02-29')).toBe('2024-02-29');

    const valid = makeSession({ id: 'a' });
    const invalidPayloads: Record<string, unknown>[] = [
      { version: 2, settings: { rangeDays: 7, sourceFilter: ALL_SOURCES }, sessions: [] },
      { version: 1, settings: { rangeDays: 9, sourceFilter: ALL_SOURCES }, sessions: [] },
      {
        version: 1,
        settings: { rangeDays: 7, sourceFilter: 'x'.repeat(61) },
        sessions: [],
      },
      {
        version: 1,
        settings: { rangeDays: 7, sourceFilter: ALL_SOURCES },
        sessions: [valid, makeSession({ id: 'b' })],
      },
      {
        version: 1,
        settings: { rangeDays: 7, sourceFilter: ALL_SOURCES },
        sessions: [makeSession({ id: 'a', date: '2026-02-30' })],
      },
      {
        version: 1,
        settings: { rangeDays: 7, sourceFilter: ALL_SOURCES },
        sessions: [makeSession({ id: 'a', date: '2026-12-03' })],
      },
      {
        version: 1,
        settings: { rangeDays: 7, sourceFilter: ALL_SOURCES },
        sessions: [
          makeSession({
            id: 'a',
            asleepMinutes: null,
            deepMinutes: null,
            remMinutes: null,
            lightMinutes: null,
            awakeMinutes: null,
            efficiencyPercent: null,
          }),
        ],
      },
      {
        version: 1,
        settings: { rangeDays: 7, sourceFilter: ALL_SOURCES },
        sessions: [makeSession({ id: 'a', efficiencyPercent: 90.55 })],
      },
      {
        version: 1,
        settings: { rangeDays: 7, sourceFilter: ALL_SOURCES },
        sessions: [makeSession({ id: 'a', end: '2026-12-03T23:00' })],
      },
      {
        version: 1,
        settings: { rangeDays: 7, sourceFilter: ALL_SOURCES },
        sessions: [makeSession({ id: 'a', source: '' })],
      },
    ];

    for (const payload of invalidPayloads) {
      expect(() => decodeSleep(payload)).toThrow('无法读取此版本的睡眠记录');
    }
  });
});

describe('睡眠趋势统计', () => {
  const sessions = [
    makeSession({ id: 'a1' }),
    makeSession({
      id: 'a2',
      date: '2026-12-03',
      start: '2026-12-02T22:30',
      end: '2026-12-03T06:30',
      asleepMinutes: null,
      deepMinutes: null,
      remMinutes: null,
      lightMinutes: null,
      awakeMinutes: null,
      efficiencyPercent: 88,
    }),
    makeSession({
      id: 'b1',
      start: '2026-12-04T00:10',
      end: '2026-12-04T07:10',
      source: '腕带 B',
      asleepMinutes: null,
      deepMinutes: null,
      remMinutes: null,
      lightMinutes: null,
      awakeMinutes: null,
      efficiencyPercent: null,
    }),
    makeSession({
      id: 'old',
      date: '2026-11-10',
      start: '2026-11-09T23:00',
      end: '2026-11-10T07:00',
    }),
  ];

  it('averages only recorded metrics and never borrows values from another source', () => {
    const onlyA = scopedSessions(sessions, { rangeDays: 7, sourceFilter: '腕带 A' });
    expect(onlyA.map((session) => session.id)).toEqual(['a2', 'a1']);

    const stats = summarizeSessions(onlyA);
    expect(stats.sessionCount).toBe(2);
    expect(stats.averageDurationMinutes).toBe(480);
    expect(stats.averageAsleepMinutes).toBe(450);
    expect(stats.asleepRecorded).toBe(1);
    expect(stats.averageDeepMinutes).toBe(90);
    expect(stats.deepRecorded).toBe(1);
    expect(stats.averageEfficiencyPercent).toBe(91);
    expect(stats.efficiencyRecorded).toBe(2);

    const onlyB = summarizeSessions(
      scopedSessions(sessions, { rangeDays: 7, sourceFilter: '腕带 B' }),
    );
    expect(onlyB.sessionCount).toBe(1);
    expect(onlyB.averageAsleepMinutes).toBeNull();
    expect(onlyB.averageDeepMinutes).toBeNull();
    expect(onlyB.averageEfficiencyPercent).toBeNull();

    expect(scopedSessions(sessions, { rangeDays: 7, sourceFilter: '尚未导入的来源' })).toEqual([]);
  });

  it('anchors the night window at the selected source latest night', () => {
    expect(
      scopedSessions(sessions, { rangeDays: 30, sourceFilter: '腕带 A' }).map(
        (session) => session.id,
      ),
    ).toEqual(['old', 'a2', 'a1']);
    expect(
      scopedSessions(sessions, { rangeDays: 7, sourceFilter: '腕带 A' }).map(
        (session) => session.id,
      ),
    ).toEqual(['a2', 'a1']);
  });
});

describe('导入合并与模拟记录', () => {
  it('updates the same source-night while keeping its id and adds new source-nights', () => {
    const existing = [makeSession({ id: 'keep' })];
    const incoming = [
      makeInput({ asleepMinutes: 410, deepMinutes: 100 }),
      makeInput({
        date: '2026-12-03',
        start: '2026-12-02T22:50',
        end: '2026-12-03T06:40',
        source: '腕带 B',
      }),
    ];

    const merged = mergeImportedSessions(existing, incoming);
    expect(merged.updated).toBe(1);
    expect(merged.added).toBe(1);
    const updated = merged.sessions.find((session) => session.source === '腕带 A');
    expect(updated?.id).toBe('keep');
    expect(updated?.asleepMinutes).toBe(410);
    expect(new Set(merged.sessions.map((session) => session.id)).size).toBe(2);
  });

  it('labels simulator nights and replaces only simulator-source history', () => {
    const now = new Date(2026, 11, 4, 12, 0, 0);
    const generated = createSimulatorSessions(now);
    expect(generated).toHaveLength(SIMULATOR_NIGHTS);
    expect(generated.every((session) => session.source === SIMULATOR_SOURCE)).toBe(true);
    expect(generated[0]?.date).toBe('2026-11-21');
    expect(generated.at(-1)?.date).toBe('2026-12-04');
    expect(generated.some((session) => session.deepMinutes === null)).toBe(true);
    expect(generated.some((session) => session.efficiencyPercent === null)).toBe(true);

    const real = makeSession({ id: 'real' });
    const stale = makeSession({
      id: 'stale',
      source: SIMULATOR_SOURCE,
      date: '2026-01-01',
      start: '2025-12-31T23:00',
      end: '2026-01-01T07:00',
    });
    const merged = mergeSimulatorSessions([real, stale], now);
    expect(merged.filter((session) => session.source === SIMULATOR_SOURCE)).toHaveLength(
      SIMULATOR_NIGHTS,
    );
    expect(merged.some((session) => session.id === 'stale')).toBe(false);
    expect(merged.some((session) => session.id === 'real')).toBe(true);

    const data: SleepData = {
      version: 1,
      settings: { rangeDays: 14, sourceFilter: ALL_SOURCES },
      sessions: merged,
    };
    expect(() => decodeSleep(data as unknown as Record<string, unknown>)).not.toThrow();
  });

  it('formats tracked values without inventing missing ones', () => {
    expect(formatDuration(475)).toBe('7 小时 55 分');
    expect(formatDuration(480)).toBe('8 小时');
    expect(formatDuration(45)).toBe('45 分');
    expect(formatDuration(null)).toBe('未记录');
    expect(formatPercent(93.5)).toBe('93.5%');
    expect(formatPercent(94)).toBe('94%');
    expect(formatPercent(null)).toBe('未记录');
  });
});
