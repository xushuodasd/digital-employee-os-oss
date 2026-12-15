import type { Composition, CompositionNote } from './composition';
import { noteFrequency } from './composition';

export class MusicAudioError extends Error {
  constructor(
    readonly kind: 'unsupported' | 'blocked' | 'render' | 'silent',
    message: string,
  ) {
    super(message);
    this.name = 'MusicAudioError';
  }
}

export type PlaybackEvents = {
  onProgress: (elapsed: number) => void;
  onEnded: () => void;
};

export type MusicPlayer = {
  ready: Promise<void>;
  stop: () => void;
  durationSec: number;
};

function scheduleNote(
  context: BaseAudioContext,
  note: CompositionNote,
  startTime: number,
  destination: AudioNode,
) {
  const start = startTime + note.start;
  const end = start + note.duration;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = note.wave;
  oscillator.frequency.setValueAtTime(noteFrequency(note.midi), start);
  const level = Math.max(0.0002, note.gain);
  const attack = Math.min(0.02, note.duration / 4);
  const release = Math.min(0.16, note.duration / 3);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(level, start + attack);
  gain.gain.setValueAtTime(level, Math.max(start + attack, end - release));
  gain.gain.exponentialRampToValueAtTime(0.0001, end);
  oscillator.connect(gain);
  gain.connect(destination);
  oscillator.start(start);
  oscillator.stop(end + 0.02);
}

export function scheduleComposition(
  context: BaseAudioContext,
  composition: Composition,
  destination: AudioNode,
  startTime: number,
) {
  for (const note of composition.notes) scheduleNote(context, note, startTime, destination);
}

function failedPlayer(durationSec: number, error: MusicAudioError): MusicPlayer {
  return {
    ready: Promise.reject(error),
    stop: () => undefined,
    durationSec,
  };
}

function createPlaybackContext(): AudioContext | null {
  try {
    return new AudioContext();
  } catch {
    return null;
  }
}

export function startPlayback(composition: Composition, events: PlaybackEvents): MusicPlayer {
  if (typeof AudioContext === 'undefined') {
    return failedPlayer(
      composition.durationSec,
      new MusicAudioError(
        'unsupported',
        '当前浏览器不支持 Web Audio 播放。可直接导出 WAV 保存音频。',
      ),
    );
  }

  const created = createPlaybackContext();
  if (!created) {
    return failedPlayer(
      composition.durationSec,
      new MusicAudioError('unsupported', '无法创建音频上下文，请检查浏览器声音权限后重试。'),
    );
  }
  // Keep the checked instance in a non-null binding so the hoisted `stop`
  // declaration and the pending `resume()` callbacks all see the same
  // AudioContext regardless of how TypeScript widens captured consts.
  const context: AudioContext = created;

  let stopped = false;
  let timer: number | undefined;
  const master = context.createGain();
  master.gain.value = 0.72;
  master.connect(context.destination);
  let startedAt = 0;

  function stop() {
    if (stopped) return;
    stopped = true;
    if (timer !== undefined) window.clearInterval(timer);
    timer = undefined;
    try {
      master.disconnect();
    } finally {
      // Close exactly once even if detaching the output throws, so a stopped
      // or unmounted player never leaves a running AudioContext behind.
      void context.close().catch(() => undefined);
    }
  }

  // Defer the resume call through a promise so a synchronous throw also
  // reaches the rejected path below, which closes the context before
  // reporting the failure.
  const ready = Promise.resolve()
    .then(() => {
      if (stopped) return;
      return context.resume();
    })
    .then(() => {
      if (stopped) return;
      startedAt = context.currentTime + 0.06;
      scheduleComposition(context, composition, master, startedAt);
      timer = window.setInterval(() => {
        if (stopped) return;
        const elapsed = Math.min(
          composition.durationSec,
          Math.max(0, context.currentTime - startedAt),
        );
        events.onProgress(elapsed);
        if (elapsed >= composition.durationSec) {
          events.onEnded();
          stop();
        }
      }, 90);
    })
    .catch((error: unknown) => {
      stop();
      throw error instanceof MusicAudioError
        ? error
        : new MusicAudioError('blocked', '浏览器未能开始播放。请允许此页面播放声音后重试。');
    });

  return { ready, stop, durationSec: composition.durationSec };
}
