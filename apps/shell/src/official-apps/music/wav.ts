import { MusicAudioError, scheduleComposition } from './audio';
import type { Composition } from './composition';
import type { MusicBrief } from './music';

export const WAV_SAMPLE_RATE = 44100;

function writeAscii(view: DataView, offset: number, text: string) {
  for (let index = 0; index < text.length; index += 1) {
    view.setUint8(offset + index, text.charCodeAt(index));
  }
}

/** Encodes signed 16-bit PCM in a standard RIFF/WAVE container. */
export function encodeWav(channels: readonly Float32Array[], sampleRate: number): Blob {
  if (!channels.length) throw new MusicAudioError('render', '没有可写入的音频数据。');
  const frames = channels[0]?.length ?? 0;
  if (frames <= 0) throw new MusicAudioError('render', '没有可写入的音频数据。');
  if (!Number.isSafeInteger(sampleRate) || sampleRate <= 0) {
    throw new MusicAudioError('render', '音频采样率无效。');
  }
  if (channels.length > 2) throw new MusicAudioError('render', '仅支持单声道或双声道导出。');
  if (channels.some((channel) => channel.length !== frames)) {
    throw new MusicAudioError('render', '音频声道长度不一致。');
  }

  const channelCount = channels.length;
  const bytesPerSample = 2;
  const blockAlign = channelCount * bytesPerSample;
  const dataSize = frames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let frame = 0; frame < frames; frame += 1) {
    for (const channel of channels) {
      const sample = Math.max(-1, Math.min(1, channel[frame] ?? 0));
      view.setInt16(
        offset,
        sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff),
        true,
      );
      offset += bytesPerSample;
    }
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

function createOfflineContext(frames: number, sampleRate: number): OfflineAudioContext {
  try {
    return new OfflineAudioContext(2, frames, sampleRate);
  } catch {
    throw new MusicAudioError('render', '无法创建离线音频渲染，请重试。');
  }
}

/**
 * Renders the same graph used for playback through OfflineAudioContext, then
 * encodes real PCM samples. A silent render is rejected instead of producing
 * an empty download.
 */
export async function renderWav(
  composition: Composition,
  sampleRate = WAV_SAMPLE_RATE,
): Promise<Blob> {
  if (!composition.notes.length) {
    throw new MusicAudioError('silent', '当前版本没有可导出的音符，请重新生成。');
  }
  if (typeof OfflineAudioContext === 'undefined') {
    throw new MusicAudioError(
      'unsupported',
      '当前浏览器不支持离线音频渲染（OfflineAudioContext），无法导出 WAV。请改用最新版 Chrome、Edge 或 Firefox。',
    );
  }
  const frames = Math.ceil(composition.durationSec * sampleRate);
  if (!Number.isFinite(frames) || frames <= 0) {
    throw new MusicAudioError('render', '无法确定导出时长。');
  }

  const context = createOfflineContext(frames, sampleRate);
  const master = context.createGain();
  master.gain.value = 0.75;
  master.connect(context.destination);
  scheduleComposition(context, composition, master, 0);

  const buffer = await context.startRendering().catch(() => {
    throw new MusicAudioError('render', '离线渲染未完成，请重试。');
  });

  const channels: Float32Array[] = [];
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    channels.push(buffer.getChannelData(channel));
  }
  if (!channels.length) throw new MusicAudioError('render', '离线渲染没有返回音频。');

  let peak = 0;
  for (const channel of channels) {
    for (let index = 0; index < channel.length; index += 1) {
      peak = Math.max(peak, Math.abs(channel[index] ?? 0));
    }
  }
  if (peak < 0.0001) {
    throw new MusicAudioError('silent', '渲染结果没有声音，未生成导出文件。请重试或更换浏览器。');
  }

  return encodeWav(channels, sampleRate);
}

export function wavFileName(brief: MusicBrief, versionName: string): string {
  const source = `${brief.purpose.trim() || '原创音乐'} - ${versionName.trim() || '未命名版本'}`;
  const cleaned = source
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  const clipped = [...(cleaned || '原创音乐')].slice(0, 90).join('');
  return `${clipped}.wav`;
}
