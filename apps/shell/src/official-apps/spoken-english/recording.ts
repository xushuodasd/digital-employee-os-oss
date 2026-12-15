import { MAX_LEVEL_SAMPLES, type LevelSummary } from './practice';

export type RecordingResult = {
  blob: Blob | null;
  durationMs: number;
  volume: LevelSummary | null;
  mimeType: string;
};

export type ActiveRecording = {
  stop: () => Promise<RecordingResult>;
  cancel: () => void;
};

type LevelSample = { level: number; peak: number };
type Meter = { read: () => LevelSample | null; close: () => Promise<void> };
type MicrophoneReason = 'unsupported' | 'denied' | 'unavailable';

export class MicrophoneError extends Error {
  readonly reason: MicrophoneReason;

  constructor(reason: MicrophoneReason, message: string) {
    super(message);
    this.name = 'MicrophoneError';
    this.reason = reason;
  }
}

function roundLevel(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;
}

export function summarizeLevels(samples: readonly LevelSample[]): LevelSummary {
  if (!samples.length) return { average: 0, peak: 0, samples: 0 };
  let total = 0;
  let peak = 0;
  for (const sample of samples) {
    total += roundLevel(sample.level);
    peak = Math.max(peak, roundLevel(sample.peak));
  }
  return {
    average: roundLevel(total / samples.length),
    peak: roundLevel(peak),
    samples: samples.length,
  };
}

function microphoneReason(error: unknown): MicrophoneReason {
  const name = error instanceof Error ? error.name : '';
  return name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'unavailable';
}

function microphoneMessage(reason: MicrophoneReason): string {
  if (reason === 'unsupported') {
    return '此浏览器或页面无法使用麦克风。可以改用计时练习，仍会记录时长与自评。';
  }
  if (reason === 'denied') {
    return '麦克风权限被拒绝。可以改用不计麦克风的计时练习，时长与自评仍会保存。';
  }
  return '没有找到可用的麦克风。可以改用计时练习，时长与自评仍会保存。';
}

function createMeter(stream: MediaStream): Meter | null {
  const webkitAudioContext = (window as Window & { webkitAudioContext?: typeof AudioContext })
    .webkitAudioContext;
  const AudioConstructor = typeof AudioContext === 'undefined' ? webkitAudioContext : AudioContext;
  if (!AudioConstructor) return null;

  let context: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let analyser: AnalyserNode | null = null;

  try {
    context = new AudioConstructor();
    source = context.createMediaStreamSource(stream);
    analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
  } catch {
    try {
      source?.disconnect();
    } catch {
      // The failed graph is already unusable.
    }
    void context?.close().catch(() => undefined);
    return null;
  }

  if (!context || !analyser) return null;

  const activeContext = context;
  const activeAnalyser = analyser;
  const floatData = new Float32Array(activeAnalyser.fftSize);
  let byteData: Uint8Array<ArrayBuffer> | null = null;
  let broken = false;
  void activeContext.resume().catch(() => undefined);

  return {
    read() {
      if (broken) return null;
      try {
        if (typeof activeAnalyser.getFloatTimeDomainData === 'function') {
          activeAnalyser.getFloatTimeDomainData(floatData);
          let total = 0;
          let peak = 0;
          for (let index = 0; index < floatData.length; index += 1) {
            const value = floatData[index] ?? 0;
            total += value * value;
            peak = Math.max(peak, Math.abs(value));
          }
          return { level: Math.sqrt(total / floatData.length), peak };
        }
        if (typeof activeAnalyser.getByteTimeDomainData === 'function') {
          byteData ??= new Uint8Array(activeAnalyser.fftSize);
          activeAnalyser.getByteTimeDomainData(byteData);
          let total = 0;
          let peak = 0;
          for (let index = 0; index < byteData.length; index += 1) {
            const value = ((byteData[index] ?? 128) - 128) / 128;
            total += value * value;
            peak = Math.max(peak, Math.abs(value));
          }
          return { level: Math.sqrt(total / byteData.length), peak };
        }
      } catch {
        broken = true;
      }
      return null;
    },
    async close() {
      try {
        source?.disconnect();
      } catch {
        // The node may already be disconnected.
      }
      source = null;
      analyser = null;
      try {
        await activeContext.close();
      } catch {
        // Closing an already-closed context is harmless.
      }
    },
  };
}

function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
  if (typeof MediaRecorder.isTypeSupported !== 'function') return '';
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
}

export async function startRecording(onLevel?: (level: number) => void): Promise<ActiveRecording> {
  const mediaDevices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
  if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
    throw new MicrophoneError('unsupported', microphoneMessage('unsupported'));
  }

  let stream: MediaStream;
  try {
    stream = await mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    const reason = microphoneReason(error);
    throw new MicrophoneError(reason, microphoneMessage(reason));
  }

  const startedAt = Date.now();
  const samples: LevelSample[] = [];
  const chunks: Blob[] = [];
  let recorder: MediaRecorder | null = null;
  let meter: Meter | null = null;
  let sampleTimer: number | null = null;
  let finished = false;
  let result: RecordingResult | null = null;

  function collect(sample: LevelSample) {
    if (samples.length < MAX_LEVEL_SAMPLES) samples.push(sample);
    onLevel?.(roundLevel(sample.level));
  }

  meter = createMeter(stream);
  if (meter) {
    const initial = meter.read();
    if (initial) collect(initial);
    sampleTimer = window.setInterval(() => {
      const sample = meter?.read();
      if (sample) collect(sample);
    }, 100);
  }

  try {
    if (typeof MediaRecorder !== 'undefined') {
      const mimeType = pickMimeType();
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorder.addEventListener('dataavailable', (event) => {
        if (event.data && event.data.size > 0) chunks.push(event.data);
      });
      recorder.start(250);
    }
  } catch {
    recorder = null;
    chunks.length = 0;
  }

  function stopSampling() {
    if (sampleTimer !== null) {
      window.clearInterval(sampleTimer);
      sampleTimer = null;
    }
  }

  function buildBlob(): Blob | null {
    if (!chunks.length) return null;
    try {
      return new Blob(chunks, {
        type: recorder?.mimeType || chunks[0]?.type || 'audio/webm',
      });
    } catch {
      return null;
    }
  }

  function stopRecorder(): Promise<Blob | null> {
    const active = recorder;
    if (!active || active.state === 'inactive') return Promise.resolve(buildBlob());
    return new Promise((resolve) => {
      let settled = false;
      let timer: number | null = null;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer !== null) window.clearTimeout(timer);
        active.onstop = null;
        resolve(buildBlob());
      };
      timer = window.setTimeout(finish, 1500);
      active.onstop = finish;
      try {
        active.stop();
      } catch {
        finish();
      }
    });
  }

  async function releaseDevices() {
    stopSampling();
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // The recorder may have failed before it could stop cleanly.
      }
    }
    recorder = null;
    if (typeof stream.getTracks === 'function') {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // A track that is already ended needs no further cleanup.
        }
      }
    }
    const activeMeter = meter;
    meter = null;
    await activeMeter?.close();
  }

  return {
    async stop() {
      if (result) return result;
      if (finished) {
        return { blob: null, durationMs: 0, volume: null, mimeType: '' };
      }
      finished = true;
      const durationMs = Math.max(0, Date.now() - startedAt);
      stopSampling();
      const mimeType = recorder?.mimeType ?? chunks[0]?.type ?? '';
      const blob = await stopRecorder();
      await releaseDevices();
      const volume = summarizeLevels(samples);
      result = {
        blob,
        durationMs,
        volume: volume.samples ? volume : null,
        mimeType,
      };
      return result;
    },
    cancel() {
      if (finished || result) return;
      finished = true;
      chunks.length = 0;
      void releaseDevices();
    },
  };
}
