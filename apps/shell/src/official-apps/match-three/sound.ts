export type SoundTone = 'select' | 'match' | 'invalid' | 'win';

type Note = {
  frequency: number;
  start: number;
  duration: number;
  volume: number;
  type: OscillatorType;
};

const TONES: Record<SoundTone, Note[]> = {
  select: [{ frequency: 520, start: 0, duration: 0.06, volume: 0.025, type: 'sine' }],
  match: [
    { frequency: 660, start: 0, duration: 0.08, volume: 0.035, type: 'triangle' },
    { frequency: 880, start: 0.07, duration: 0.09, volume: 0.03, type: 'triangle' },
  ],
  invalid: [{ frequency: 170, start: 0, duration: 0.12, volume: 0.035, type: 'sawtooth' }],
  win: [
    { frequency: 523.25, start: 0, duration: 0.14, volume: 0.04, type: 'triangle' },
    { frequency: 659.25, start: 0.09, duration: 0.14, volume: 0.04, type: 'triangle' },
    { frequency: 783.99, start: 0.18, duration: 0.14, volume: 0.04, type: 'triangle' },
    { frequency: 1046.5, start: 0.27, duration: 0.2, volume: 0.04, type: 'triangle' },
  ],
};

let audio: AudioContext | null = null;

function audioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Constructor = window.AudioContext;
  if (!Constructor) return null;
  try {
    audio ??= new Constructor();
    if (audio.state === 'suspended') {
      void audio.resume().catch(() => undefined);
    }
    return audio;
  } catch {
    return null;
  }
}

/**
 * Play a short locally synthesised cue. Returns false when the browser has no
 * Web Audio support so the caller can keep the sound setting off.
 */
export function playSound(tone: SoundTone) {
  const context = audioContext();
  if (!context) return false;
  try {
    const now = context.currentTime + 0.01;
    for (const note of TONES[tone]) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const start = now + note.start;
      oscillator.type = note.type;
      oscillator.frequency.setValueAtTime(note.frequency, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(note.volume, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + note.duration);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(start);
      oscillator.stop(start + note.duration + 0.02);
      oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
      };
    }
    return true;
  } catch {
    return false;
  }
}
