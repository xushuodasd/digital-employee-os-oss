export const keys = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'] as const;
export const meters = ['4/4', '3/4', '6/8'] as const;
export const modes = [
  { id: 'major', name: '大调' },
  { id: 'minor', name: '小调' },
] as const;
export const rhythms = [
  { id: 'pulse', name: '和弦脉冲' },
  { id: 'arpeggio', name: '分解和弦' },
  { id: 'syncopated', name: '切分低音' },
] as const;

export type Setup = {
  version: 1;
  bpm: number;
  meter: (typeof meters)[number];
  key: (typeof keys)[number];
  mode: (typeof modes)[number]['id'];
  rhythm: (typeof rhythms)[number]['id'];
};

export const defaultSetup: Setup = {
  version: 1,
  bpm: 96,
  meter: '4/4',
  key: 'C',
  mode: 'major',
  rhythm: 'pulse',
};

export function parseTempo(value: string) {
  if (!/^\d{2,3}$/.test(value)) return null;
  const bpm = Number(value);
  return bpm >= 40 && bpm <= 220 ? bpm : null;
}

export function decodeSetup(raw: Record<string, unknown>): Setup {
  if (Object.keys(raw).length === 0) return defaultSetup;
  const meter = meters.find((item) => item === raw.meter);
  const key = keys.find((item) => item === raw.key);
  const mode = modes.find((item) => item.id === raw.mode)?.id;
  const rhythm = rhythms.find((item) => item.id === raw.rhythm)?.id;
  const bpm = typeof raw.bpm === 'number' ? parseTempo(String(raw.bpm)) : null;
  if (raw.version !== 1 || !bpm || !meter || !key || !mode || !rhythm) {
    throw new Error('无法读取已保存的伴奏配置。');
  }
  return { version: 1, bpm, meter, key, mode, rhythm };
}

const meterDetails = {
  '4/4': { beats: 4, subdivision: 1 },
  '3/4': { beats: 3, subdivision: 1 },
  '6/8': { beats: 6, subdivision: 2 },
} as const;

export function meterInfo(meter: Setup['meter'], bpm: number) {
  const { beats, subdivision } = meterDetails[meter];
  return { beats, seconds: 60 / (bpm * subdivision) };
}

const progressions = {
  major: { scale: [0, 2, 4, 5, 7, 9, 11], chords: [0, 4, 5, 3] },
  minor: { scale: [0, 2, 3, 5, 7, 8, 10], chords: [0, 5, 2, 6] },
};
const pitchLetters = 'CDEFGAB';
const naturalPitches = [0, 2, 4, 5, 7, 9, 11];

export function triadSuffix([root, third, fifth]: readonly [number, number, number]) {
  const thirdInterval = third - root;
  const fifthInterval = fifth - root;
  if (thirdInterval === 3 && fifthInterval === 6) return '°';
  if (thirdInterval === 3 && fifthInterval === 7) return 'm';
  if (thirdInterval === 4 && fifthInterval === 8) return '+';
  return '';
}

export function phrase({ key, mode }: Pick<Setup, 'key' | 'mode'>) {
  const { scale, chords } = progressions[mode];
  const root = 60 + keys.indexOf(key);
  const rootLetter = pitchLetters.indexOf(key.charAt(0));
  return chords.map((degree) => {
    const [low = root, middle = root + 4, high = root + 7] = [degree, degree + 2, degree + 4].map(
      (index) => root + (scale[index % 7] ?? 0) + Math.floor(index / 7) * 12,
    );
    const letter = (rootLetter + degree) % 7;
    const natural = naturalPitches[letter] ?? 0;
    const difference = (((low % 12) - natural + 18) % 12) - 6;
    const accidental = difference < 0 ? '♭'.repeat(-difference) : '♯'.repeat(difference);
    return {
      name: `${pitchLetters.charAt(letter)}${accidental}${triadSuffix([low, middle, high])}`,
      notes: [low, middle, high],
    };
  });
}

type Voice = { note: number; offset: number; length: number; volume: number; type: OscillatorType };

export function voicesForBeat(setup: Setup, beat: number, bar: number): Voice[] {
  const sequence = phrase(setup);
  const chord = sequence[bar % sequence.length] ?? sequence[0];
  if (!chord) return [];
  const [root = 60, middle = 64, high = 67] = chord.notes;
  const bass = (offset: number, volume = 0.11): Voice => ({
    note: root - 12,
    offset,
    length: 0.62,
    volume,
    type: 'sine',
  });
  const upper = (notes: number[], offset: number, length = 0.7): Voice[] =>
    notes.map((note) => ({ note, offset, length, volume: 0.055, type: 'triangle' }));
  switch (setup.rhythm) {
    case 'arpeggio':
      return [
        ...(beat === 0 ? [bass(0)] : []),
        ...upper([root], 0, 0.42),
        ...upper([middle], 0.33, 0.4),
        ...upper([high], 0.66, 0.44),
      ];
    case 'syncopated':
      return beat % 2 === 0
        ? [bass(0), ...upper([middle, high], 0.58, 0.35)]
        : [bass(0.5, 0.07), ...upper([root, middle], 0, 0.36)];
    default:
      if (beat === 0) return [bass(0), ...upper([root, middle, high], 0)];
      if (setup.meter === '6/8' && beat === 3) return [bass(0, 0.08), ...upper([root, high], 0)];
      return upper(beat % 2 === 0 ? [root] : [middle, high], 0, 0.58);
  }
}
