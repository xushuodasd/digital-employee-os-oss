import { describe, expect, it } from 'vitest';
import {
  compose,
  generateOptions,
  sampleNotes,
  variantSeed,
  type CompositionNote,
} from './composition';
import { MAX_VERSION_NAME, type MusicBrief } from './music';

const brief: MusicBrief = {
  purpose: '发布会开场',
  mood: 'warm',
  tempo: 96,
  key: 'C',
  durationSec: 15,
  arrangement: 'piano',
  seed: 13,
};

function expectBounded(notes: CompositionNote[], durationSec: number) {
  expect(notes.length).toBeGreaterThan(0);
  for (const note of notes) {
    expect(note.start).toBeGreaterThanOrEqual(0);
    expect(note.start + note.duration).toBeLessThanOrEqual(durationSec + 0.001);
    expect(note.duration).toBeGreaterThanOrEqual(0.04);
    expect(note.midi).toBeGreaterThanOrEqual(24);
    expect(note.midi).toBeLessThanOrEqual(96);
    expect(note.gain).toBeGreaterThan(0);
    expect(note.gain).toBeLessThanOrEqual(0.2);
  }
}

describe('原创音乐生成', () => {
  it('renders the same notes for the same brief and different notes for a new seed', () => {
    const first = compose(brief);
    const second = compose(brief);
    expect(second).toEqual(first);
    expect(first.durationSec).toBe(15);
    expect(first.tempo).toBe(96);
    expectBounded(first.notes, 15);
    expect(first.notes.some((note) => note.role === 'melody')).toBe(true);
    expect(first.notes.some((note) => note.role === 'harmony')).toBe(true);
    expect(first.notes.some((note) => note.role === 'bass')).toBe(true);

    const rerolled = compose({ ...brief, seed: 14 });
    expect(rerolled.notes).not.toEqual(first.notes);
    expectBounded(rerolled.notes, 15);
  });

  it('changes the arrangement, mood, tempo and duration deterministically', () => {
    const base = compose(brief);
    const strings = compose({ ...brief, arrangement: 'strings' });
    const mystery = compose({ ...brief, mood: 'mystery' });
    const faster = compose({ ...brief, tempo: 140 });
    const longer = compose({ ...brief, durationSec: 30 });

    expect(strings.notes).not.toEqual(base.notes);
    expect(mystery.notes).not.toEqual(base.notes);
    expect(faster.notes).not.toEqual(base.notes);
    expect(longer.notes.length).toBeGreaterThan(base.notes.length);
    expectBounded(strings.notes, 15);
    expectBounded(mystery.notes, 15);
    expectBounded(faster.notes, 15);
    expectBounded(longer.notes, 30);
  });

  it('builds three distinct, named options from one brief', () => {
    const options = generateOptions(brief);
    expect(options).toHaveLength(3);
    expect(options.map((option) => option.name)).toEqual([
      '发布会开场 · 变奏 A',
      '发布会开场 · 变奏 B',
      '发布会开场 · 变奏 C',
    ]);
    expect(new Set(options.map((option) => option.brief.seed)).size).toBe(3);
    expect(options.every((option) => [...option.name].length <= MAX_VERSION_NAME)).toBe(true);
    for (const option of options) expectBounded(option.composition.notes, brief.durationSec);

    const again = generateOptions(brief);
    expect(again.map((option) => option.brief.seed)).toEqual(
      options.map((option) => option.brief.seed),
    );
    expect(again[0]?.composition).toEqual(options[0]?.composition);
    expect(variantSeed(brief.seed, 1)).toBe(options[0]?.brief.seed);
  });

  it('bounds the decorative piano roll without dropping the whole track', () => {
    const composition = compose({ ...brief, durationSec: 60, tempo: 180 });
    expect(composition.notes.length).toBeGreaterThan(200);
    const sampled = sampleNotes(composition.notes, 80);
    expect(sampled).toHaveLength(80);
    expect(sampled.every((note) => composition.notes.includes(note))).toBe(true);
    expect(sampleNotes(composition.notes.slice(0, 5), 80)).toHaveLength(5);
  });
});
