import { expect, it } from 'vitest';
import { defaultSetup, meterInfo, phrase, triadSuffix, voicesForBeat } from './music';

it('times quarter-note and eighth-note beat grids at the same BPM', () => {
  expect(meterInfo('4/4', 120)).toEqual({ beats: 4, seconds: 0.5 });
  expect(meterInfo('3/4', 120)).toEqual({ beats: 3, seconds: 0.5 });
  expect(meterInfo('6/8', 120)).toEqual({ beats: 6, seconds: 0.25 });
});

it('distinguishes major, minor, diminished and augmented triads', () => {
  expect(triadSuffix([62, 66, 69])).toBe('');
  expect(triadSuffix([62, 65, 69])).toBe('m');
  expect(triadSuffix([62, 65, 68])).toBe('°');
  expect(triadSuffix([62, 66, 70])).toBe('+');
});

it('plays chords in the selected key and distributes notes for an arpeggio', () => {
  const setup = { ...defaultSetup, key: 'A', mode: 'minor', rhythm: 'arpeggio' } as const;
  expect(phrase(setup).map(({ name }) => name)).toEqual(['Am', 'F', 'C', 'G']);
  expect(phrase({ key: 'D', mode: 'minor' }).map(({ name }) => name)).toEqual([
    'Dm',
    'B♭',
    'F',
    'C',
  ]);
  expect(voicesForBeat(setup, 0, 0).map(({ note, offset }) => [note, offset])).toEqual([
    [57, 0],
    [69, 0],
    [72, 0.33],
    [76, 0.66],
  ]);
});
