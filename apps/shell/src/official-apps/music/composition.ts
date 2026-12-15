import {
  arrangementProfile,
  clipText,
  keyProfile,
  MAX_VERSION_NAME,
  moodProfile,
  type MusicBrief,
  type MusicWave,
} from './music';

export type NoteRole = 'melody' | 'harmony' | 'bass' | 'rhythm';

export type CompositionNote = {
  midi: number;
  start: number;
  duration: number;
  gain: number;
  wave: MusicWave;
  role: NoteRole;
};

export type Composition = {
  durationSec: number;
  tempo: number;
  notes: CompositionNote[];
};

export type MusicOption = {
  key: string;
  name: string;
  brief: MusicBrief;
  composition: Composition;
};

const OPTION_LETTERS = ['A', 'B', 'C'] as const;

function roundTime(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Small deterministic PRNG. The same brief always produces the same notes, so
 * saved versions can be reopened and exported without storing audio samples.
 */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(text: string): number {
  let value = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

export function compositionSeed(brief: MusicBrief): number {
  return hash(
    [brief.mood, brief.key, brief.tempo, brief.durationSec, brief.arrangement, brief.seed].join(
      '|',
    ),
  );
}

export function variantSeed(seed: number, variant: number): number {
  return hash(`${seed}:${variant}`);
}

export function noteFrequency(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

export function compose(brief: MusicBrief): Composition {
  const mood = moodProfile(brief.mood);
  const key = keyProfile(brief.key);
  const arrangement = arrangementProfile(brief.arrangement);
  const random = seededRandom(compositionSeed(brief));
  const beatSec = 60 / brief.tempo;
  const barSec = beatSec * 4;
  const bars = Math.max(1, Math.floor(brief.durationSec / barSec));
  const notes: CompositionNote[] = [];

  function add(
    midi: number,
    start: number,
    duration: number,
    gain: number,
    wave: MusicWave,
    role: NoteRole,
  ) {
    const clipped = Math.min(start + duration, brief.durationSec) - start;
    if (start < 0 || start >= brief.durationSec || clipped < 0.04) return;
    notes.push({
      midi: Math.max(24, Math.min(96, Math.round(midi))),
      start: roundTime(start),
      duration: roundTime(clipped),
      gain: Math.round(gain * 1000) / 1000,
      wave,
      role,
    });
  }

  const scalePitches: number[] = [];
  for (let octave = 0; octave <= 8; octave += 1) {
    for (const interval of mood.scale) {
      const midi = key.offset + octave * 12 + interval;
      if (midi >= mood.melodyLow && midi <= mood.melodyHigh) scalePitches.push(midi);
    }
  }
  if (!scalePitches.length) {
    scalePitches.push(mood.melodyLow, mood.melodyLow + 7, mood.melodyHigh);
  }
  let previous = Math.round((mood.melodyLow + mood.melodyHigh) / 2);

  for (let bar = 0; bar < bars; bar += 1) {
    const barStart = bar * barSec;
    const step = mood.progression[bar % mood.progression.length];
    if (!step) continue;
    const chordRoot = key.offset + step.offset;
    const third = step.quality === 'minor' ? 3 : 4;

    if (arrangement.id === 'piano') {
      const pattern = [0, third, 7, 12, 7, third];
      for (let index = 0; index < 8; index += 1) {
        const interval = pattern[index % pattern.length];
        if (interval === undefined) continue;
        add(
          55 + chordRoot + interval,
          barStart + index * beatSec * 0.5,
          beatSec * 0.42,
          0.045,
          'triangle',
          'harmony',
        );
      }
    } else if (arrangement.id === 'synth') {
      for (let beat = 0; beat < 4; beat += 1) {
        for (const interval of [0, third, 7]) {
          add(
            57 + chordRoot + interval,
            barStart + beat * beatSec,
            beatSec * 0.32,
            0.03,
            'square',
            'harmony',
          );
        }
      }
    } else if (arrangement.id === 'percussion') {
      for (const interval of [0, third, 7]) {
        add(57 + chordRoot + interval, barStart, barSec * 0.94, 0.035, 'triangle', 'harmony');
      }
    } else {
      for (const interval of [0, third, 7, 12]) {
        add(52 + chordRoot + interval, barStart, barSec * 0.96, 0.038, 'sine', 'harmony');
      }
    }

    const bass = 36 + chordRoot;
    if (arrangement.id === 'synth' || arrangement.id === 'percussion') {
      for (let beat = 0; beat < 4; beat += 1) {
        add(bass, barStart + beat * beatSec, beatSec * 0.72, 0.085, 'sine', 'bass');
      }
    } else {
      add(
        bass,
        barStart,
        barSec * 0.94,
        0.09,
        mood.wave === 'square' ? 'triangle' : mood.wave,
        'bass',
      );
    }

    if (arrangement.id === 'percussion') {
      for (let eighth = 0; eighth < 8; eighth += 1) {
        if (eighth % 2 === 0 && random() > 0.35) continue;
        add(
          84 + Math.floor(random() * 5),
          barStart + eighth * beatSec * 0.5,
          0.055,
          0.015,
          'square',
          'rhythm',
        );
      }
    }

    const chordClasses = new Set(
      [0, third, 7].map((interval) => (((chordRoot + interval) % 12) + 12) % 12),
    );
    const consonant = scalePitches.filter((pitch) => chordClasses.has(((pitch % 12) + 12) % 12));
    const subdivisions = Math.max(1, Math.round(4 / mood.subdivision));

    for (let index = 0; index < subdivisions; index += 1) {
      if (random() > mood.density) continue;
      const offset = index * mood.subdivision * beatSec;
      const pool = consonant.length > 0 && random() < 0.6 ? consonant : scalePitches;
      const target = previous + Math.floor(random() * 9) - 4;
      let chosen: number | undefined;
      for (const pitch of pool) {
        if (chosen === undefined || Math.abs(pitch - target) < Math.abs(chosen - target)) {
          chosen = pitch;
        }
      }
      if (chosen === undefined) continue;
      previous = chosen;
      const length = mood.subdivision * beatSec * (0.55 + random() * mood.noteLength);
      add(
        chosen,
        barStart + offset,
        Math.min(length, barSec - offset - 0.02),
        mood.melodyGain,
        mood.wave,
        'melody',
      );
    }
  }

  notes.sort((left, right) => {
    if (left.start !== right.start) return left.start - right.start;
    if (left.midi !== right.midi) return left.midi - right.midi;
    return left.role < right.role ? -1 : left.role > right.role ? 1 : 0;
  });
  return { durationSec: brief.durationSec, tempo: brief.tempo, notes };
}

export function optionName(brief: MusicBrief, index: number): string {
  const letter = OPTION_LETTERS[index] ?? String(index + 1);
  const suffix = ` · 变奏 ${letter}`;
  const base = clipText(
    brief.purpose.trim() || '未命名乐曲',
    MAX_VERSION_NAME - [...suffix].length,
  );
  return base + suffix;
}

export function generateOptions(brief: MusicBrief): MusicOption[] {
  return OPTION_LETTERS.map((letter, index) => {
    const optionBrief: MusicBrief = { ...brief, seed: variantSeed(brief.seed, index + 1) };
    return {
      key: `${optionBrief.seed}-${letter}`,
      name: optionName(brief, index),
      brief: optionBrief,
      composition: compose(optionBrief),
    };
  });
}

/** Keeps the decorative piano roll bounded on small screens and long tracks. */
export function sampleNotes(notes: readonly CompositionNote[], limit = 96): CompositionNote[] {
  if (notes.length <= limit) return [...notes];
  const stride = notes.length / limit;
  const sample: CompositionNote[] = [];
  for (let index = 0; index < limit; index += 1) {
    const note = notes[Math.floor(index * stride)];
    if (note) sample.push(note);
  }
  return sample;
}
