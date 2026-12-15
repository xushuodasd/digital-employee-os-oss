import { afterEach, describe, expect, it, vi } from 'vitest';
import { compose } from './composition';
import type { MusicBrief } from './music';
import { encodeWav, renderWav, wavFileName } from './wav';

const brief: MusicBrief = {
  purpose: '发布会开场',
  mood: 'warm',
  tempo: 96,
  key: 'C',
  durationSec: 15,
  arrangement: 'piano',
  seed: 13,
};

function readBlob(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

class SilentOfflineAudioContext {
  destination = {};

  constructor(
    readonly channels: number,
    readonly frames: number,
    readonly sampleRate: number,
  ) {}

  createGain() {
    return {
      gain: {
        value: 1,
        setValueAtTime: () => undefined,
        exponentialRampToValueAtTime: () => undefined,
      },
      connect: () => undefined,
      disconnect: () => undefined,
    };
  }

  createOscillator() {
    return {
      type: 'sine',
      frequency: { value: 0, setValueAtTime: () => undefined },
      connect: () => undefined,
      disconnect: () => undefined,
      start: () => undefined,
      stop: () => undefined,
    };
  }

  async startRendering(): Promise<AudioBuffer> {
    return {
      numberOfChannels: this.channels,
      getChannelData: () => new Float32Array(this.frames),
    } as unknown as AudioBuffer;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('WAV 导出', () => {
  it('encodes clamped interleaved 16-bit PCM in a RIFF/WAVE container', async () => {
    const left = new Float32Array([0, 1, -1, 2, -2, 0.5]);
    const right = new Float32Array([0, -1, 1, -2, 2, -0.5]);
    const blob = encodeWav([left, right], 22050);
    expect(blob.type).toBe('audio/wav');

    const view = new DataView(await readBlob(blob));
    expect(String.fromCharCode(...new Uint8Array(view.buffer, 0, 4))).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + 24);
    expect(String.fromCharCode(...new Uint8Array(view.buffer, 8, 4))).toBe('WAVE');
    expect(String.fromCharCode(...new Uint8Array(view.buffer, 12, 4))).toBe('fmt ');
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(22050);
    expect(view.getUint32(28, true)).toBe(22050 * 4);
    expect(view.getUint16(32, true)).toBe(4);
    expect(view.getUint16(34, true)).toBe(16);
    expect(String.fromCharCode(...new Uint8Array(view.buffer, 36, 4))).toBe('data');
    expect(view.getUint32(40, true)).toBe(24);
    expect([
      view.getInt16(44, true),
      view.getInt16(46, true),
      view.getInt16(48, true),
      view.getInt16(50, true),
      view.getInt16(52, true),
      view.getInt16(54, true),
      view.getInt16(56, true),
      view.getInt16(58, true),
      view.getInt16(60, true),
      view.getInt16(62, true),
      view.getInt16(64, true),
      view.getInt16(66, true),
    ]).toEqual([0, 0, 32767, -32768, -32768, 32767, 32767, -32768, -32768, 32767, 16384, -16384]);
  });

  it('rejects unsupported offline rendering and silent renders instead of downloading empty audio', async () => {
    const composition = compose(brief);
    vi.stubGlobal('OfflineAudioContext', undefined);
    await expect(renderWav(composition)).rejects.toThrow('不支持离线音频渲染');

    vi.stubGlobal('OfflineAudioContext', SilentOfflineAudioContext);
    await expect(renderWav(composition)).rejects.toThrow('渲染结果没有声音');
  });

  it('builds a safe Chinese WAV file name', () => {
    expect(wavFileName(brief, '开场 变奏/A')).toBe('发布会开场 - 开场 变奏-A.wav');
    expect(wavFileName({ ...brief, purpose: '   ' }, '  ')).toBe('原创音乐 - 未命名版本.wav');
  });
});
