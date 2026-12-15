import { exportFileName, type VideoMetadata } from './editor';

const METADATA_TIMEOUT_MS = 15_000;
const SEEK_TIMEOUT_MS = 10_000;
const RECORDER_STOP_TIMEOUT_MS = 15_000;
const MAX_OUTPUT_WIDTH = 1280;
const MAX_OUTPUT_HEIGHT = 720;
const FRAME_RATE = 30;
const VIDEO_BITRATE = 4_000_000;

const MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

export class VideoDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoDecodeError';
  }
}

export class VideoExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoExportError';
  }
}

export type ExportSegment = {
  file: File;
  startMs: number;
  endMs: number;
  width: number;
  height: number;
};

export type ExportOptions = {
  segments: ExportSegment[];
  title: string;
  signal: AbortSignal;
  onProgress: (ratio: number) => void;
};

export type ExportResult = {
  blob: Blob;
  fileName: string;
  mimeType: string;
};

type WebkitAudioWindow = Window & {
  webkitAudioContext?: typeof AudioContext;
};

function abortError() {
  return new DOMException('导出已取消。', 'AbortError');
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw abortError();
}

function decodeMessage(video: HTMLVideoElement) {
  switch (video.error?.code) {
    case 1:
      return '视频读取被中止。';
    case 2:
      return '视频文件读取失败，请检查文件是否仍然可用。';
    case 3:
      return '视频文件已损坏，无法解码。';
    case 4:
      return '浏览器不支持此视频的编码或封装格式。';
    default:
      return '视频文件无法解码，请更换文件后重试。';
  }
}

export function createVideoUrl(file: File) {
  return URL.createObjectURL(file);
}

export function releaseVideoUrl(url: string) {
  try {
    URL.revokeObjectURL(url);
  } catch {
    // The URL may have been released by a previous cleanup.
  }
}

export function canExportVideo() {
  return (
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function'
  );
}

export function selectExportMimeType(isSupported: (type: string) => boolean) {
  return MIME_CANDIDATES.find((type) => isSupported(type)) ?? '';
}

export function chooseOutputSize(
  sizes: Array<{ width: number; height: number }>,
  maxWidth = MAX_OUTPUT_WIDTH,
  maxHeight = MAX_OUTPUT_HEIGHT,
) {
  const usable = sizes.filter(
    (size) =>
      Number.isFinite(size.width) &&
      Number.isFinite(size.height) &&
      size.width > 0 &&
      size.height > 0,
  );
  if (!usable.length) return { width: MAX_OUTPUT_WIDTH, height: MAX_OUTPUT_HEIGHT };
  const largest = usable.reduce((best, size) =>
    size.width * size.height > best.width * best.height ? size : best,
  );
  const scale = Math.min(1, maxWidth / largest.width, maxHeight / largest.height);
  const even = (value: number) => Math.max(2, Math.floor((value * scale) / 2) * 2);
  return { width: even(largest.width), height: even(largest.height) };
}

function waitForEvent(
  target: EventTarget,
  event: string,
  signal: AbortSignal,
  timeoutMs: number,
  timeoutMessage: string,
) {
  return new Promise<void>((resolve, reject) => {
    let timer = 0;
    const cleanup = () => {
      target.removeEventListener(event, onEvent);
      target.removeEventListener('error', onError);
      signal.removeEventListener('abort', onAbort);
      window.clearTimeout(timer);
    };
    const onEvent = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new VideoExportError(timeoutMessage));
    };
    const onAbort = () => {
      cleanup();
      reject(abortError());
    };

    timer = window.setTimeout(() => {
      cleanup();
      reject(new VideoExportError(timeoutMessage));
    }, timeoutMs);
    target.addEventListener(event, onEvent, { once: true });
    target.addEventListener('error', onError, { once: true });
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}

function readMetadata(file: File): Promise<VideoMetadata> {
  return new Promise<VideoMetadata>((resolve, reject) => {
    if (typeof document === 'undefined') {
      reject(new VideoDecodeError('当前环境无法读取视频。'));
      return;
    }
    const video = document.createElement('video');
    const url = createVideoUrl(file);
    let timer = 0;

    const cleanup = () => {
      window.clearTimeout(timer);
      video.removeEventListener('loadedmetadata', onLoaded);
      video.removeEventListener('error', onError);
      video.removeAttribute('src');
      try {
        video.load();
      } catch {
        // Releasing a detached video element can fail in older browsers.
      }
      releaseVideoUrl(url);
    };
    const fail = (message: string) => {
      cleanup();
      reject(new VideoDecodeError(message));
    };
    const onLoaded = () => {
      if (
        video.duration === Infinity &&
        (file.type.split(';')[0] === 'video/webm' || /\.webm$/i.test(file.name))
      ) {
        fail('这段 WebM 缺少可用于剪辑的时长。请用画板录屏重新生成，或转换为 MP4 后再导入。');
        return;
      }
      const durationMs = Math.round(video.duration * 1000);
      if (
        !Number.isFinite(video.duration) ||
        !Number.isFinite(durationMs) ||
        video.videoWidth < 1 ||
        video.videoHeight < 1
      ) {
        fail('视频缺少可用的时长或画面尺寸，无法加入时间线。');
        return;
      }
      const metadata = {
        durationMs,
        width: video.videoWidth,
        height: video.videoHeight,
      };
      cleanup();
      resolve(metadata);
    };
    const onError = () => fail(decodeMessage(video));

    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.addEventListener('loadedmetadata', onLoaded, { once: true });
    video.addEventListener('error', onError, { once: true });
    timer = window.setTimeout(
      () => fail('读取视频信息超时，请确认文件可在浏览器中播放。'),
      METADATA_TIMEOUT_MS,
    );
    video.src = url;
    video.load();
  });
}

export function readVideoMetadata(file: File) {
  return readMetadata(file);
}

function drawFrame(
  context: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  width: number,
  height: number,
) {
  context.fillStyle = '#05080d';
  context.fillRect(0, 0, width, height);
  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  if (!sourceWidth || !sourceHeight) return;
  const scale = Math.min(width / sourceWidth, height / sourceHeight);
  const drawnWidth = Math.max(1, Math.round(sourceWidth * scale));
  const drawnHeight = Math.max(1, Math.round(sourceHeight * scale));
  context.drawImage(
    video,
    Math.round((width - drawnWidth) / 2),
    Math.round((height - drawnHeight) / 2),
    drawnWidth,
    drawnHeight,
  );
}

async function loadVideo(video: HTMLVideoElement, url: string, signal: AbortSignal) {
  const loaded = waitForEvent(
    video,
    'loadedmetadata',
    signal,
    METADATA_TIMEOUT_MS,
    '视频无法解码，请重新关联源文件后重试。',
  );
  video.src = url;
  video.load();
  await loaded;
}

async function seekTo(video: HTMLVideoElement, timeMs: number, signal: AbortSignal) {
  if (Math.abs(video.currentTime * 1000 - timeMs) < 25) return;
  const seeked = waitForEvent(
    video,
    'seeked',
    signal,
    SEEK_TIMEOUT_MS,
    '无法定位到片段的入点，请重试。',
  );
  video.currentTime = timeMs / 1000;
  await seeked;
}

function wait(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}

function stopRecorder(
  recorder: MediaRecorder,
  mimeType: string,
  chunks: Blob[],
  signal: AbortSignal,
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    let timer = 0;
    const cleanup = () => {
      recorder.removeEventListener('stop', onStop);
      recorder.removeEventListener('error', onError);
      signal.removeEventListener('abort', onAbort);
      window.clearTimeout(timer);
    };
    const onStop = () => {
      cleanup();
      if (signal.aborted) {
        reject(abortError());
        return;
      }
      resolve(new Blob(chunks, { type: recorder.mimeType || mimeType || 'video/webm' }));
    };
    const onError = () => {
      cleanup();
      reject(new VideoExportError('录制过程中发生错误，未生成视频。'));
    };
    const onAbort = () => {
      cleanup();
      reject(abortError());
    };

    if (recorder.state === 'inactive') {
      if (signal.aborted) reject(abortError());
      else resolve(new Blob(chunks, { type: recorder.mimeType || mimeType || 'video/webm' }));
      return;
    }
    recorder.addEventListener('stop', onStop, { once: true });
    recorder.addEventListener('error', onError, { once: true });
    signal.addEventListener('abort', onAbort, { once: true });
    timer = window.setTimeout(() => {
      cleanup();
      reject(new VideoExportError('结束录制超时，请重试。'));
    }, RECORDER_STOP_TIMEOUT_MS);
    try {
      recorder.stop();
    } catch {
      cleanup();
      reject(new VideoExportError('无法结束视频录制，请重试。'));
    }
  });
}

export async function exportSequence(options: ExportOptions): Promise<ExportResult> {
  const { segments, title, signal, onProgress } = options;
  if (!segments.length) throw new VideoExportError('时间线为空，无法导出。');
  if (!canExportVideo()) {
    throw new VideoExportError('当前浏览器不支持本地视频导出，请使用最新版 Chrome 或 Edge。');
  }

  const totalMs = segments.reduce((total, segment) => total + (segment.endMs - segment.startMs), 0);
  if (totalMs <= 0) throw new VideoExportError('时间线没有可导出的内容。');

  const canCheckMime = typeof MediaRecorder.isTypeSupported === 'function';
  const mimeType = canCheckMime
    ? selectExportMimeType((type) => MediaRecorder.isTypeSupported(type))
    : '';
  if (canCheckMime && !mimeType) {
    throw new VideoExportError('当前浏览器不支持 WebM 或 MP4 录制。');
  }

  const { width, height } = chooseOutputSize(segments);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new VideoExportError('无法创建导出画布。');
  context.fillStyle = '#05080d';
  context.fillRect(0, 0, width, height);

  const AudioContextConstructor =
    window.AudioContext ?? (window as WebkitAudioWindow).webkitAudioContext;
  if (!AudioContextConstructor) {
    throw new VideoExportError('当前浏览器不支持音频合成，无法导出视频。');
  }
  const audioContext = new AudioContextConstructor();
  const destination = audioContext.createMediaStreamDestination();
  const video = document.createElement('video');
  video.preload = 'auto';
  video.playsInline = true;
  video.muted = false;
  video.volume = 1;
  video.style.cssText = 'position:fixed;left:-10000px;top:0;width:2px;height:2px;opacity:0;';
  document.body.appendChild(video);

  let sourceNode: MediaElementAudioSourceNode | null = null;
  let recorder: MediaRecorder | null = null;
  let stream: MediaStream | null = null;
  let currentUrl: string | null = null;
  let frameId = 0;

  try {
    throwIfAborted(signal);
    sourceNode = audioContext.createMediaElementSource(video);
    sourceNode.connect(destination);
    try {
      await audioContext.resume();
    } catch {
      throw new VideoExportError('浏览器阻止了音频启动，请再次导出并允许此页面播放声音。');
    }
    throwIfAborted(signal);

    stream = canvas.captureStream(FRAME_RATE);
    for (const track of destination.stream.getAudioTracks()) stream.addTrack(track);
    try {
      recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: VIDEO_BITRATE })
        : new MediaRecorder(stream, { videoBitsPerSecond: VIDEO_BITRATE });
    } catch {
      throw new VideoExportError('浏览器无法开始视频录制，请重试。');
    }
    if (!recorder) throw new VideoExportError('浏览器无法开始视频录制，请重试。');

    const chunks: Blob[] = [];
    recorder.addEventListener('dataavailable', (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    });
    try {
      recorder.start(250);
    } catch {
      throw new VideoExportError('浏览器无法开始视频录制，请重试。');
    }
    onProgress(0);

    let completedMs = 0;
    for (const segment of segments) {
      throwIfAborted(signal);
      currentUrl = createVideoUrl(segment.file);
      await loadVideo(video, currentUrl, signal);
      await seekTo(video, segment.startMs, signal);
      drawFrame(context, video, width, height);

      try {
        await video.play();
      } catch {
        throw new VideoExportError('浏览器阻止了视频播放，请再次导出并允许此页面播放音频。');
      }
      throwIfAborted(signal);

      const length = segment.endMs - segment.startMs;
      await new Promise<void>((resolve, reject) => {
        const tick = () => {
          if (signal.aborted) {
            frameId = 0;
            reject(abortError());
            return;
          }
          drawFrame(context, video, width, height);
          const position = video.currentTime * 1000;
          const played = Math.min(length, Math.max(0, position - segment.startMs));
          onProgress(Math.min(1, (completedMs + played) / totalMs));
          if (position >= segment.endMs || video.ended) {
            frameId = 0;
            resolve();
            return;
          }
          frameId = window.requestAnimationFrame(tick);
        };
        frameId = window.requestAnimationFrame(tick);
      });

      video.pause();
      completedMs += length;
      onProgress(Math.min(1, completedMs / totalMs));
      releaseVideoUrl(currentUrl);
      currentUrl = null;
    }

    // Keep recording briefly so the final frame reaches the encoder.
    await wait(150, signal);
    const blob = await stopRecorder(recorder, mimeType, chunks, signal);
    if (!blob.size) throw new VideoExportError('导出未生成视频数据，请重试。');
    onProgress(1);
    return {
      blob,
      fileName: exportFileName(title, blob.type || mimeType),
      mimeType: blob.type || mimeType || 'video/webm',
    };
  } catch (error) {
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // The recorder may already be shutting down.
      }
    }
    throw error;
  } finally {
    if (frameId) window.cancelAnimationFrame(frameId);
    video.pause();
    video.removeAttribute('src');
    try {
      video.load();
    } catch {
      // Detaching a failed media element is best effort.
    }
    video.remove();
    if (currentUrl) releaseVideoUrl(currentUrl);
    stream?.getTracks().forEach((track) => track.stop());
    try {
      sourceNode?.disconnect();
    } catch {
      // Node may already be disconnected after a failed start.
    }
    try {
      destination.disconnect();
    } catch {
      // Stream destination cleanup is best effort.
    }
    try {
      await audioContext.close();
    } catch {
      // Closing an already closed context is harmless.
    }
  }
}
