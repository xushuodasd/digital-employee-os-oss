import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startRecording, summarizeLevels } from './recording';

class FakeTrack {
  stop = vi.fn();
}

class FakeAnalyser {
  fftSize = 1024;

  getFloatTimeDomainData(target: Float32Array) {
    target.fill(0.1);
    target[0] = 0.5;
  }
}

class FakeSource {
  connect = vi.fn();
  disconnect = vi.fn();
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  close = vi.fn(async () => undefined);
  resume = vi.fn(async () => undefined);
  source = new FakeSource();
  analyser = new FakeAnalyser();

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  createMediaStreamSource() {
    return this.source;
  }

  createAnalyser() {
    return this.analyser;
  }
}

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static isTypeSupported = vi.fn(() => true);
  state = 'inactive';
  mimeType = 'audio/webm';
  onstop: (() => void) | null = null;
  listeners = new Map<string, Array<(event: { data: Blob }) => void>>();

  constructor(_stream: MediaStream) {
    FakeMediaRecorder.instances.push(this);
  }

  addEventListener(type: string, listener: (event: { data: Blob }) => void) {
    const entries = this.listeners.get(type) ?? [];
    entries.push(listener);
    this.listeners.set(type, entries);
  }

  start() {
    this.state = 'recording';
  }

  stop() {
    this.state = 'inactive';
    for (const listener of this.listeners.get('dataavailable') ?? []) {
      listener({ data: new Blob(['voice-data'], { type: 'audio/webm' }) });
    }
    this.onstop?.();
  }
}

let mediaDevices: MediaDevices | undefined;

function installMicrophone(stream: MediaStream) {
  const getUserMedia = vi.fn(async () => stream);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia } as unknown as MediaDevices,
  });
  return getUserMedia;
}

beforeEach(() => {
  FakeAudioContext.instances = [];
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  FakeMediaRecorder.instances = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: mediaDevices,
  });
});

describe('麦克风录音', () => {
  it('records actual elapsed time and level samples, then stops the track and closes audio', async () => {
    const track = new FakeTrack();
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    const getUserMedia = installMicrophone(stream);
    const onLevel = vi.fn();
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);

    const recording = await startRecording(onLevel);
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(FakeMediaRecorder.instances[0]?.state).toBe('recording');
    expect(onLevel).toHaveBeenCalled();

    now.mockReturnValue(6_000);
    const result = await recording.stop();

    expect(result.durationMs).toBe(5_000);
    expect(result.blob?.size).toBeGreaterThan(0);
    expect(result.mimeType).toBe('audio/webm');
    expect(result.volume?.samples).toBeGreaterThan(0);
    expect(result.volume?.peak).toBeCloseTo(0.5, 2);
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(FakeAudioContext.instances[0]?.source.disconnect).toHaveBeenCalled();
    expect(FakeAudioContext.instances[0]?.close).toHaveBeenCalledTimes(1);
  });

  it('releases the microphone and audio graph when a recording is cancelled', async () => {
    const track = new FakeTrack();
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    installMicrophone(stream);

    const recording = await startRecording();
    recording.cancel();

    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(FakeAudioContext.instances[0]?.close).toHaveBeenCalledTimes(1);
  });

  it('reports a denied permission as a recoverable microphone error', async () => {
    const denied = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => Promise.reject(denied)) } as unknown as MediaDevices,
    });

    await expect(startRecording()).rejects.toMatchObject({
      name: 'MicrophoneError',
      reason: 'denied',
      message: expect.stringContaining('权限'),
    });
  });

  it('reports an unsupported browser without touching a microphone', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });

    await expect(startRecording()).rejects.toMatchObject({
      name: 'MicrophoneError',
      reason: 'unsupported',
    });
  });
});

describe('电平汇总', () => {
  it('averages samples and keeps the peak input level', () => {
    expect(
      summarizeLevels([
        { level: 0.1, peak: 0.3 },
        { level: 0.2, peak: 0.5 },
      ]),
    ).toEqual({ average: 0.15, peak: 0.5, samples: 2 });
    expect(summarizeLevels([])).toEqual({ average: 0, peak: 0, samples: 0 });
  });
});
