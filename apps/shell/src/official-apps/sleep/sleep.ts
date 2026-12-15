import { newId } from '../../shell/id';

export const SLEEP_VERSION = 1;
export const MAX_SESSIONS = 400;
export const MAX_SOURCE_LENGTH = 60;
export const MAX_ID_LENGTH = 80;
export const MAX_SESSION_MINUTES = 24 * 60;
// The server accepts 256 KiB; leave room for the JSON envelope.
export const MAX_STATE_BYTES = 250 * 1024;
export const SIMULATOR_SOURCE = '模拟设备（本地生成）';
/** An empty source filter means every device source. Source names are never empty. */
export const ALL_SOURCES = '';
export const RANGE_OPTIONS = [7, 14, 30] as const;

export type SleepRange = (typeof RANGE_OPTIONS)[number];

export type SleepSession = {
  id: string;
  /** The wake date of the session, in YYYY-MM-DD form. */
  date: string;
  /** Local wall-clock start, in YYYY-MM-DDTHH:mm form. */
  start: string;
  /** Local wall-clock end, in YYYY-MM-DDTHH:mm form. */
  end: string;
  asleepMinutes: number | null;
  deepMinutes: number | null;
  remMinutes: number | null;
  lightMinutes: number | null;
  awakeMinutes: number | null;
  efficiencyPercent: number | null;
  source: string;
};

export type SessionInput = Omit<SleepSession, 'id'>;

export type SleepSettings = {
  rangeDays: SleepRange;
  sourceFilter: string;
};

export type SleepData = {
  version: 1;
  settings: SleepSettings;
  sessions: SleepSession[];
};

export type SleepStats = {
  sessionCount: number;
  averageDurationMinutes: number | null;
  averageAsleepMinutes: number | null;
  asleepRecorded: number;
  averageDeepMinutes: number | null;
  deepRecorded: number;
  averageEfficiencyPercent: number | null;
  efficiencyRecorded: number;
};

const DATE_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const DECODE_ERROR = '无法读取此版本的睡眠记录，请重新加载。';
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'] as const;

function pad(value: number, length = 2) {
  return String(value).padStart(length, '0');
}

function calendarDate(year: number, month: number, day: number): string | null {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 2000 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const value = new Date(Date.UTC(year, month - 1, day));
  if (
    value.getUTCFullYear() !== year ||
    value.getUTCMonth() !== month - 1 ||
    value.getUTCDate() !== day
  ) {
    return null;
  }
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

/** Accepts only real calendar dates in the supported 2000-2100 range. */
export function parseDateText(value: string): string | null {
  const match = DATE_TEXT.exec(value.trim());
  if (!match) return null;
  return calendarDate(Number(match[1] ?? 0), Number(match[2] ?? 0), Number(match[3] ?? 0));
}

export function dateToEpochDay(date: string): number {
  const parsed = parseDateText(date);
  if (!parsed) throw new Error('日期格式无效。');
  const match = DATE_TEXT.exec(parsed);
  if (!match) throw new Error('日期格式无效。');
  return Math.floor(
    Date.UTC(Number(match[1] ?? 0), Number(match[2] ?? 0) - 1, Number(match[3] ?? 0)) / 86_400_000,
  );
}

export function epochDayToDate(day: number): string {
  const value = new Date(day * 86_400_000);
  return `${pad(value.getUTCFullYear(), 4)}-${pad(value.getUTCMonth() + 1)}-${pad(
    value.getUTCDate(),
  )}`;
}

/** Local calendar minutes; no time zone conversion is applied. */
export function combineLocal(date: string, minutes: number): number {
  return dateToEpochDay(date) * 24 * 60 + minutes;
}

export function splitLocal(epoch: number): { date: string; minutes: number } {
  const day = Math.floor(epoch / (24 * 60));
  return { date: epochDayToDate(day), minutes: epoch - day * 24 * 60 };
}

export function localDateTimeText(date: string, minutes: number): string {
  return `${date}T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

export function parseLocalDateTimeText(
  value: string,
): { date: string; minutes: number; epoch: number } | null {
  const match = LOCAL_DATE_TIME.exec(value);
  if (!match) return null;
  const date = calendarDate(Number(match[1] ?? 0), Number(match[2] ?? 0), Number(match[3] ?? 0));
  if (!date) return null;
  const hour = Number(match[4] ?? -1);
  const minute = Number(match[5] ?? -1);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const minutes = hour * 60 + minute;
  return { date, minutes, epoch: combineLocal(date, minutes) };
}

export function sessionDuration(session: Pick<SleepSession, 'start' | 'end'>): number {
  const start = parseLocalDateTimeText(session.start);
  const end = parseLocalDateTimeText(session.end);
  if (!start || !end) return 0;
  return Math.max(0, end.epoch - start.epoch);
}

export function compareSessions(left: SleepSession, right: SleepSession): number {
  if (left.start !== right.start) return left.start < right.start ? -1 : 1;
  if (left.end !== right.end) return left.end < right.end ? -1 : 1;
  return left.source.localeCompare(right.source, 'zh-CN');
}

export function sessionKey(session: Pick<SleepSession, 'source' | 'date'>): string {
  return JSON.stringify([session.source, session.date]);
}

export function emptySleepData(): SleepData {
  return {
    version: SLEEP_VERSION,
    settings: { rangeDays: 7, sourceFilter: ALL_SOURCES },
    sessions: [],
  };
}

export function distinctSources(sessions: SleepSession[]): string[] {
  return [...new Set(sessions.map((session) => session.source))].sort((left, right) =>
    left.localeCompare(right, 'zh-CN'),
  );
}

/** Applies the source filter first, then the night window ending at that source's latest night. */
export function scopedSessions(sessions: SleepSession[], settings: SleepSettings): SleepSession[] {
  const scoped =
    settings.sourceFilter === ALL_SOURCES
      ? sessions
      : sessions.filter((session) => session.source === settings.sourceFilter);
  if (!scoped.length) return [];

  let latest = '';
  for (const session of scoped) {
    if (session.date > latest) latest = session.date;
  }
  if (!latest) return [];

  const cutoff = epochDayToDate(dateToEpochDay(latest) - (settings.rangeDays - 1));
  return scoped
    .filter((session) => session.date >= cutoff && session.date <= latest)
    .sort(compareSessions);
}

function averageMinutes(values: number[]): number | null {
  if (!values.length) return null;
  return Math.round(values.reduce((total, value) => total + value, 0) / values.length);
}

export function summarizeSessions(sessions: SleepSession[]): SleepStats {
  const durations = sessions.map(sessionDuration);
  const asleep = sessions.flatMap((session) =>
    session.asleepMinutes === null ? [] : [session.asleepMinutes],
  );
  const deep = sessions.flatMap((session) =>
    session.deepMinutes === null ? [] : [session.deepMinutes],
  );
  const efficiency = sessions.flatMap((session) =>
    session.efficiencyPercent === null ? [] : [session.efficiencyPercent],
  );
  const efficiencyAverage = efficiency.length
    ? Math.round((efficiency.reduce((total, value) => total + value, 0) / efficiency.length) * 10) /
      10
    : null;

  return {
    sessionCount: sessions.length,
    averageDurationMinutes: averageMinutes(durations),
    averageAsleepMinutes: averageMinutes(asleep),
    asleepRecorded: asleep.length,
    averageDeepMinutes: averageMinutes(deep),
    deepRecorded: deep.length,
    averageEfficiencyPercent: efficiencyAverage,
    efficiencyRecorded: efficiency.length,
  };
}

export function mergeImportedSessions(
  existing: SleepSession[],
  incoming: SessionInput[],
): { sessions: SleepSession[]; added: number; updated: number } {
  const byKey = new Map<string, SleepSession>();
  for (const session of existing) byKey.set(sessionKey(session), session);

  let added = 0;
  let updated = 0;
  for (const entry of incoming) {
    const key = sessionKey(entry);
    const previous = byKey.get(key);
    if (previous) {
      byKey.set(key, { ...entry, id: previous.id });
      updated += 1;
    } else {
      byKey.set(key, { ...entry, id: newId() });
      added += 1;
    }
  }

  return {
    sessions: [...byKey.values()].sort(compareSessions),
    added,
    updated,
  };
}

export function formatDuration(minutes: number | null): string {
  if (minutes === null) return '未记录';
  const safe = Math.max(0, Math.round(minutes));
  const hours = Math.floor(safe / 60);
  const rest = safe % 60;
  if (hours && rest) return `${hours} 小时 ${rest} 分`;
  if (hours) return `${hours} 小时`;
  return `${rest} 分`;
}

export function formatPercent(value: number | null): string {
  if (value === null) return '未记录';
  const rounded = Math.round(value * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}%`;
}

export function dateLabel(date: string): string {
  const match = DATE_TEXT.exec(date);
  if (!match) return date;
  return `${Number(match[2] ?? 0)}月${Number(match[3] ?? 0)}日`;
}

export function weekdayLabel(date: string): string {
  const day = dateToEpochDay(date);
  const weekday = new Date(day * 86_400_000).getUTCDay();
  return `周${WEEKDAYS[weekday] ?? '日'}`;
}

export function timeRange(session: Pick<SleepSession, 'start' | 'end'>): string {
  const startClock = session.start.slice(11, 16);
  const endClock = session.end.slice(11, 16);
  const crossesMidnight = session.start.slice(0, 10) !== session.end.slice(0, 10);
  return `${startClock} → ${crossesMidnight ? '次日 ' : ''}${endClock}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function supportedText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    value.trim().length > 0 &&
    !/[\u0000-\u001f]/.test(value)
  );
}

function readMinutes(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_SESSION_MINUTES
  ) {
    return value;
  }
  return undefined;
}

function readEfficiency(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
    return undefined;
  }
  if (Math.abs(value * 10 - Math.round(value * 10)) > 1e-9) return undefined;
  return value;
}

function decodeSession(value: unknown): SleepSession | null {
  if (!isRecord(value)) return null;
  const id = value.id;
  const date = value.date;
  const start = value.start;
  const end = value.end;
  const source = value.source;
  if (!supportedText(id, MAX_ID_LENGTH)) return null;
  if (typeof date !== 'string' || parseDateText(date) !== date) return null;
  if (typeof start !== 'string' || typeof end !== 'string') return null;

  const startPoint = parseLocalDateTimeText(start);
  const endPoint = parseLocalDateTimeText(end);
  if (!startPoint || !endPoint) return null;
  const duration = endPoint.epoch - startPoint.epoch;
  if (duration < 1 || duration > MAX_SESSION_MINUTES) return null;
  if (endPoint.date !== date) return null;
  if (!supportedText(source, MAX_SOURCE_LENGTH)) return null;

  const asleepMinutes = readMinutes(value.asleepMinutes);
  const deepMinutes = readMinutes(value.deepMinutes);
  const remMinutes = readMinutes(value.remMinutes);
  const lightMinutes = readMinutes(value.lightMinutes);
  const awakeMinutes = readMinutes(value.awakeMinutes);
  const efficiencyPercent = readEfficiency(value.efficiencyPercent);
  if (
    asleepMinutes === undefined ||
    deepMinutes === undefined ||
    remMinutes === undefined ||
    lightMinutes === undefined ||
    awakeMinutes === undefined ||
    efficiencyPercent === undefined
  ) {
    return null;
  }
  if (
    [asleepMinutes, deepMinutes, remMinutes, lightMinutes, awakeMinutes, efficiencyPercent].every(
      (metric) => metric === null,
    )
  ) {
    return null;
  }

  return {
    id,
    date,
    start,
    end,
    asleepMinutes,
    deepMinutes,
    remMinutes,
    lightMinutes,
    awakeMinutes,
    efficiencyPercent,
    source,
  };
}

export function decodeSleep(data: Record<string, unknown>): SleepData {
  if (!Object.keys(data).length) return emptySleepData();

  const { version, settings, sessions } = data;
  if (version !== SLEEP_VERSION || !isRecord(settings)) throw new Error(DECODE_ERROR);

  const rangeDays = settings.rangeDays;
  if (typeof rangeDays !== 'number' || !(RANGE_OPTIONS as readonly number[]).includes(rangeDays)) {
    throw new Error(DECODE_ERROR);
  }

  const sourceFilter = settings.sourceFilter;
  if (
    typeof sourceFilter !== 'string' ||
    (sourceFilter !== ALL_SOURCES && !supportedText(sourceFilter, MAX_SOURCE_LENGTH))
  ) {
    throw new Error(DECODE_ERROR);
  }

  if (!Array.isArray(sessions) || sessions.length > MAX_SESSIONS) {
    throw new Error(DECODE_ERROR);
  }
  const decoded: SleepSession[] = [];
  for (const entry of sessions) {
    const session = decodeSession(entry);
    if (!session) throw new Error(DECODE_ERROR);
    decoded.push(session);
  }
  if (new Set(decoded.map((session) => session.id)).size !== decoded.length) {
    throw new Error(DECODE_ERROR);
  }
  if (new Set(decoded.map((session) => sessionKey(session))).size !== decoded.length) {
    throw new Error(DECODE_ERROR);
  }

  return {
    version: SLEEP_VERSION,
    settings: { rangeDays: rangeDays as SleepRange, sourceFilter },
    sessions: decoded.sort(compareSessions),
  };
}

/** Stable comparison key for dirty checks; independent of object property insertion order. */
export function sleepDataKey(data: SleepData): string {
  return JSON.stringify({
    version: SLEEP_VERSION,
    settings: {
      rangeDays: data.settings.rangeDays,
      sourceFilter: data.settings.sourceFilter,
    },
    sessions: [...data.sessions].sort(compareSessions).map((session) => ({
      id: session.id,
      date: session.date,
      start: session.start,
      end: session.end,
      asleepMinutes: session.asleepMinutes,
      deepMinutes: session.deepMinutes,
      remMinutes: session.remMinutes,
      lightMinutes: session.lightMinutes,
      awakeMinutes: session.awakeMinutes,
      efficiencyPercent: session.efficiencyPercent,
      source: session.source,
    })),
  });
}

export function sleepStateBytes(data: SleepData): number {
  return new TextEncoder().encode(JSON.stringify(data)).byteLength;
}
