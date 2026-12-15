import { newId } from '../../shell/id';
import {
  SIMULATOR_SOURCE,
  combineLocal,
  compareSessions,
  dateToEpochDay,
  epochDayToDate,
  localDateTimeText,
  splitLocal,
  type SleepSession,
} from './sleep';

export const SIMULATOR_NIGHTS = 14;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function localDateText(now: Date): string {
  const year = String(now.getFullYear()).padStart(4, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Generates clearly synthetic nights for previewing the interface. A few
 * nights intentionally miss stages or efficiency to exercise unknown values.
 */
export function createSimulatorSessions(now = new Date()): SleepSession[] {
  const random = mulberry32(20261204);
  const today = dateToEpochDay(localDateText(now));
  const sessions: SleepSession[] = [];

  for (let index = 0; index < SIMULATOR_NIGHTS; index += 1) {
    const wakeDay = today - (SIMULATOR_NIGHTS - 1 - index);
    const wakeDate = epochDayToDate(wakeDay);
    const wakeMinutes = 6 * 60 + 30 + Math.floor(random() * 91);
    const duration = 380 + Math.floor(random() * 141);
    const endEpoch = combineLocal(wakeDate, wakeMinutes);
    const startEpoch = endEpoch - duration;
    const startParts = splitLocal(startEpoch);
    const endParts = splitLocal(endEpoch);

    const awake = 8 + Math.floor(random() * 28);
    const asleep = duration - awake;
    const deep = Math.round(asleep * (0.16 + random() * 0.1));
    const rem = Math.round(asleep * (0.17 + random() * 0.08));
    const light = Math.max(0, asleep - deep - rem);
    const missingStages = index % 6 === 4;
    const missingEfficiency = index % 7 === 3;

    sessions.push({
      id: newId(),
      date: endParts.date,
      start: localDateTimeText(startParts.date, startParts.minutes),
      end: localDateTimeText(endParts.date, endParts.minutes),
      asleepMinutes: asleep,
      deepMinutes: missingStages ? null : deep,
      remMinutes: missingStages ? null : rem,
      lightMinutes: missingStages ? null : light,
      awakeMinutes: missingStages ? null : awake,
      efficiencyPercent: missingEfficiency ? null : Math.round((asleep / duration) * 100),
      source: SIMULATOR_SOURCE,
    });
  }

  return sessions;
}

/** Replaces only the simulator source; imported device records are preserved. */
export function mergeSimulatorSessions(existing: SleepSession[], now = new Date()): SleepSession[] {
  return [
    ...existing.filter((session) => session.source !== SIMULATOR_SOURCE),
    ...createSimulatorSessions(now),
  ].sort(compareSessions);
}
