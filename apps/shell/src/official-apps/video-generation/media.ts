import {
  ASPECT_RATIOS,
  MAX_CLIP_SECONDS,
  MAX_FIRST_FRAME_BYTES,
  MIN_CLIP_SECONDS,
  formatSeconds,
  sceneDuration,
  type AspectRatio,
  type Project,
  type Scene,
} from './project';

export const MAX_CLIP_BYTES = 512 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 256 * 1024 * 1024;
export const FIRST_FRAME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export type FirstFrameMime = (typeof FIRST_FRAME_TYPES)[number];

const VIDEO_MIME_TYPES = new Set(['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime']);
const EXTENSION_MIME: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  mov: 'video/quicktime',
};

export type ImportedClip = {
  file: File;
  mimeType: string;
  url: string;
  durationSeconds: number;
};

export type FirstFrame = {
  name: string;
  mimeType: FirstFrameMime;
  data: string;
  dataUrl: string;
  width: number;
  height: number;
  aspectRatio: AspectRatio;
};

export function videoMime(file: File): string | null {
  if (VIDEO_MIME_TYPES.has(file.type)) return file.type;
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  return EXTENSION_MIME[extension] ?? null;
}

export function validateVideoFile(file: File): string | null {
  if (!videoMime(file)) {
    return '仅支持 MP4、WebM、OGG 或 MOV 视频文件。';
  }
  if (file.size <= 0) return '视频文件为空，请重新选择。';
  if (file.size > MAX_CLIP_BYTES) return '单个视频不能超过 512 MB，请先压缩或截取。';
  return null;
}

function readVideoDuration(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    let settled = false;
    const finish = (error?: Error, duration?: number) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      if (error) reject(error);
      else resolve(duration ?? 0);
    };
    const timer = window.setTimeout(
      () => finish(new Error('读取视频时长超时，请确认文件可以正常播放。')),
      15_000,
    );
    video.onloadedmetadata = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        finish(undefined, video.duration);
      } else {
        finish(new Error('无法读取该视频的时长。'));
      }
    };
    video.onerror = () => finish(new Error('无法读取该视频，文件可能已损坏或编码不受支持。'));
    video.src = url;
  });
}

export async function importVideoFile(file: File): Promise<ImportedClip> {
  const problem = validateVideoFile(file);
  if (problem) throw new Error(problem);
  const mimeType = videoMime(file);
  if (!mimeType) throw new Error('仅支持 MP4、WebM、OGG 或 MOV 视频文件。');
  const url = URL.createObjectURL(file);
  try {
    const durationSeconds = await readVideoDuration(url);
    if (durationSeconds > MAX_CLIP_SECONDS) {
      throw new Error(
        `素材时长 ${formatSeconds(durationSeconds)} 超过 ${MAX_CLIP_SECONDS} 秒上限。`,
      );
    }
    return { file, mimeType, url, durationSeconds };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

export function releaseClip(clip: ImportedClip | undefined) {
  if (clip) URL.revokeObjectURL(clip.url);
}

export function releaseUrl(url: string | null | undefined) {
  if (url) URL.revokeObjectURL(url);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export function decodeVideoBase64(data: string): Blob {
  const normalized = data.replace(/\s+/g, '');
  if (!normalized || !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
    throw new Error('生成结果不是有效的视频数据。');
  }
  if (normalized.length > Math.ceil((MAX_VIDEO_BYTES * 4) / 3) + 4) {
    throw new Error('生成的视频文件过大，无法在本地加载。');
  }
  let buffer: ArrayBuffer;
  let bytes: Uint8Array;
  try {
    const binary = atob(normalized);
    // Allocate the back buffer explicitly so the Blob is built from a bounded,
    // ArrayBuffer-backed source (SharedArrayBuffer views are not a BlobPart).
    buffer = new ArrayBuffer(binary.length);
    bytes = new Uint8Array(buffer);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
  } catch {
    throw new Error('生成结果不是有效的视频数据。');
  }
  if (bytes.length < 12) throw new Error('生成的视频数据不完整。');
  const brand = String.fromCharCode(...bytes.subarray(4, 8));
  if (brand !== 'ftyp') throw new Error('生成结果不是可播放的 MP4 文件。');
  return new Blob([buffer], { type: 'video/mp4' });
}

export function exportFileName(title: string, mimeType: string): string {
  const cleaned = [
    ...title
      .replace(/[\\/:*?"<>|\u0000-\u001F]/g, '-')
      .replace(/\s+/g, ' ')
      .trim(),
  ]
    .slice(0, 60)
    .join('');
  return `${cleaned || '未命名短片'}.${mimeType.includes('mp4') ? 'mp4' : 'webm'}`;
}

function sniffImageType(bytes: Uint8Array): FirstFrameMime | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export function nearestAspectRatio(width: number, height: number): AspectRatio {
  if (!(width > 0) || !(height > 0)) return '16:9';
  const ratio = width / height;
  let best: AspectRatio = '16:9';
  let distance = Number.POSITIVE_INFINITY;
  for (const candidate of ASPECT_RATIOS) {
    const [w, h] = candidate.split(':').map(Number);
    const value = (w ?? 16) / (h ?? 9);
    const next = Math.abs(Math.log(ratio / value));
    if (next < distance) {
      distance = next;
      best = candidate;
    }
  }
  return best;
}

async function readImageSize(file: File): Promise<{ width: number; height: number }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      const size = { width: bitmap.width, height: bitmap.height };
      bitmap.close?.();
      if (size.width > 0 && size.height > 0) return size;
    } catch {
      // Fall through to the <img> decoder.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => {
        if (image.naturalWidth > 0 && image.naturalHeight > 0) {
          resolve({ width: image.naturalWidth, height: image.naturalHeight });
        } else {
          reject(new Error('无法读取首帧图片的尺寸。'));
        }
      };
      image.onerror = () => reject(new Error('无法读取首帧图片，请更换文件。'));
      image.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function inspectFirstFrame(file: File): Promise<FirstFrame> {
  if (file.type && !FIRST_FRAME_TYPES.includes(file.type as FirstFrameMime)) {
    throw new Error('首帧仅支持 JPEG、PNG 或 WebP 图片。');
  }
  if (file.size <= 0) throw new Error('首帧图片为空，请重新选择。');
  if (file.size > MAX_FIRST_FRAME_BYTES) throw new Error('首帧图片不能超过 4 MB。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const detected = sniffImageType(bytes);
  if (!detected) throw new Error('首帧图片内容不是有效的 JPEG、PNG 或 WebP。');
  const size = await readImageSize(file);
  const aspectRatio = nearestAspectRatio(size.width, size.height);
  return {
    name: file.name.slice(0, 180),
    mimeType: detected,
    data: bytesToBase64(bytes),
    dataUrl: `data:${detected};base64,${bytesToBase64(bytes)}`,
    width: size.width,
    height: size.height,
    aspectRatio,
  };
}

/* ------------------------------------------------------------------ */
/* Local storyboard renderer                                           */
/* ------------------------------------------------------------------ */

const CANVAS_WIDTH = 1280;
const CANVAS_HEIGHT = 720;
const FONT_STACK = '"Microsoft YaHei", "PingFang SC", system-ui, sans-serif';

export type LocalClipMap = Record<string, ImportedClip | undefined>;

function abortError() {
  return new DOMException('本地合成已取消。', 'AbortError');
}

function recorderMimeType(): string {
  if (typeof MediaRecorder.isTypeSupported !== 'function') return '';
  const candidates = [
    'video/mp4;codecs=avc1.42E01E',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
}

function canvasContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('当前浏览器无法创建画布，无法导出视频。');
  return context;
}

function roundedRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.lineTo(x + width - r, y);
  context.quadraticCurveTo(x + width, y, x + width, y + r);
  context.lineTo(x + width, y + height - r);
  context.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  context.lineTo(x + r, y + height);
  context.quadraticCurveTo(x, y + height, x, y + height - r);
  context.lineTo(x, y + r);
  context.quadraticCurveTo(x, y, x + r, y);
  context.closePath();
}

function wrapLines(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const lines: string[] = [];
  let line = '';
  for (const char of [...text]) {
    const next = line + char;
    if (line && context.measureText(next).width > maxWidth) {
      lines.push(line);
      line = char;
      if (lines.length === maxLines) break;
    } else {
      line = next;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  return lines;
}

function drawSubtitle(context: CanvasRenderingContext2D, scene: Scene) {
  const subtitle = scene.subtitle.trim();
  if (!subtitle) return;
  context.font = `600 38px ${FONT_STACK}`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  const lines = wrapLines(context, subtitle, CANVAS_WIDTH - 220, 3);
  const lineHeight = 52;
  const measured = Math.max(...lines.map((line) => context.measureText(line).width));
  const boxWidth = Math.min(CANVAS_WIDTH - 120, measured + 68);
  const boxHeight = lines.length * lineHeight + 34;
  const x = (CANVAS_WIDTH - boxWidth) / 2;
  const y = CANVAS_HEIGHT - 62 - boxHeight;
  context.fillStyle = 'rgba(8, 11, 15, 0.72)';
  roundedRect(context, x, y, boxWidth, boxHeight, 14);
  context.fill();
  context.fillStyle = '#f7f4ec';
  lines.forEach((line, index) => {
    context.fillText(line, CANVAS_WIDTH / 2, y + 17 + lineHeight / 2 + index * lineHeight);
  });
}

function drawTitleCard(context: CanvasRenderingContext2D, project: Project, scene: Scene) {
  const background = context.createLinearGradient(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
  background.addColorStop(0, '#111a23');
  background.addColorStop(1, '#221a12');
  context.fillStyle = background;
  context.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
  context.fillStyle = '#e7b25b';
  context.fillRect(CANVAS_WIDTH / 2 - 38, 238, 76, 5);
  context.fillStyle = '#f4f1e9';
  context.font = `700 58px ${FONT_STACK}`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  const heading = scene.heading.trim() || project.title;
  const headingLines = wrapLines(context, heading, CANVAS_WIDTH - 240, 2);
  headingLines.forEach((line, index) => {
    context.fillText(line, CANVAS_WIDTH / 2, 330 + (index - (headingLines.length - 1) / 2) * 70);
  });
  context.fillStyle = 'rgba(244, 241, 233, 0.62)';
  context.font = `400 24px ${FONT_STACK}`;
  context.fillText(project.title, CANVAS_WIDTH / 2, 440);
}

function drawSceneFrame(
  context: CanvasRenderingContext2D,
  project: Project,
  scene: Scene,
  video: HTMLVideoElement | null,
) {
  context.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
  if (video && video.readyState >= 2 && video.videoWidth > 0) {
    const scale = Math.max(CANVAS_WIDTH / video.videoWidth, CANVAS_HEIGHT / video.videoHeight);
    const width = video.videoWidth * scale;
    const height = video.videoHeight * scale;
    context.drawImage(
      video,
      (CANVAS_WIDTH - width) / 2,
      (CANVAS_HEIGHT - height) / 2,
      width,
      height,
    );
  } else {
    drawTitleCard(context, project, scene);
  }
  const shade = context.createLinearGradient(0, CANVAS_HEIGHT * 0.58, 0, CANVAS_HEIGHT);
  shade.addColorStop(0, 'rgba(0, 0, 0, 0)');
  shade.addColorStop(1, 'rgba(0, 0, 0, 0.55)');
  context.fillStyle = shade;
  context.fillRect(0, CANVAS_HEIGHT * 0.58, CANVAS_WIDTH, CANVAS_HEIGHT * 0.42);
  drawSubtitle(context, scene);
}

function waitForVideo(video: HTMLVideoElement): Promise<void> {
  if (video.readyState >= 1) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeEventListener('loadedmetadata', loaded);
      video.removeEventListener('error', failed);
      if (error) reject(error);
      else resolve();
    };
    const loaded = () => finish();
    const failed = () => finish(new Error('无法载入待合成素材，请重新导入。'));
    const timer = window.setTimeout(
      () => finish(new Error('载入待合成素材超时，请重新导入。')),
      15_000,
    );
    video.addEventListener('loadedmetadata', loaded);
    video.addEventListener('error', failed);
  });
}

function seekVideo(video: HTMLVideoElement, time: number): Promise<void> {
  if (Math.abs(video.currentTime - time) < 0.05) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener('seeked', finish);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(finish, 1200);
    video.addEventListener('seeked', finish);
    video.currentTime = time;
  });
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', aborted);
      resolve();
    }, ms);
    const aborted = () => {
      window.clearTimeout(timer);
      reject(abortError());
    };
    signal.addEventListener('abort', aborted, { once: true });
  });
}

type AudioCapture = {
  track: MediaStreamTrack | null;
  cleanup: () => void;
};

async function connectAudio(videos: Map<string, HTMLVideoElement>): Promise<AudioCapture> {
  const AudioCtor =
    typeof AudioContext === 'function'
      ? AudioContext
      : (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtor || !videos.size) return { track: null, cleanup: () => undefined };
  try {
    const context = new AudioCtor();
    const destination = context.createMediaStreamDestination();
    for (const video of videos.values()) {
      const source = context.createMediaElementSource(video);
      source.connect(destination);
    }
    const track = destination.stream.getAudioTracks()[0] ?? null;
    return {
      track,
      cleanup: () => {
        void context.close().catch(() => undefined);
      },
    };
  } catch {
    return { track: null, cleanup: () => undefined };
  }
}

/**
 * Compose the storyboard into a real playable file entirely in the browser.
 * Imported clips are played at their trim range while subtitles are drawn on
 * a canvas; MediaRecorder writes the resulting frames (and clip audio) to WebM
 * or MP4, depending on what the current browser supports.
 */
export async function exportLocalVideo(
  project: Project,
  clips: LocalClipMap,
  onProgress: (ratio: number) => void,
  signal: AbortSignal,
): Promise<{ blob: Blob; fileName: string }> {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('当前浏览器不支持本地合成导出，请使用最新版 Chrome 或 Edge。');
  }
  if (!project.scenes.length) throw new Error('请先添加至少一个分镜。');
  const missing = project.scenes.findIndex((scene) => scene.clip && !clips[scene.id]);
  if (missing >= 0) {
    throw new Error(`第 ${missing + 1} 个分镜的素材需要重新导入后才能导出。`);
  }
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_WIDTH;
  canvas.height = CANVAS_HEIGHT;
  const context = canvasContext(canvas);
  if (typeof canvas.captureStream !== 'function') {
    throw new Error('当前浏览器不支持画布录制，请使用最新版 Chrome 或 Edge。');
  }

  const videos = new Map<string, HTMLVideoElement>();
  try {
    for (const scene of project.scenes) {
      const clip = clips[scene.id];
      if (!clip) continue;
      const video = document.createElement('video');
      video.preload = 'auto';
      video.playsInline = true;
      video.src = clip.url;
      video.load();
      await waitForVideo(video);
      videos.set(scene.id, video);
    }
  } catch (error) {
    videos.forEach((video) => {
      video.removeAttribute('src');
      video.load();
    });
    throw error;
  }

  const audio = await connectAudio(videos);
  const stream = canvas.captureStream(30);
  if (audio.track) stream.addTrack(audio.track);

  const mimeType = recorderMimeType();
  const recorder = new MediaRecorder(
    stream,
    mimeType
      ? { mimeType, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 128_000 }
      : { videoBitsPerSecond: 8_000_000 },
  );
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size) chunks.push(event.data);
  };
  const stopped = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () =>
      resolve(new Blob(chunks, { type: recorder.mimeType || mimeType || 'video/webm' }));
    recorder.onerror = () => reject(new Error('本地合成失败，请重试。'));
  });

  const totalSeconds = Math.max(
    0.1,
    project.scenes.reduce((total, scene) => total + sceneDuration(scene), 0),
  );
  let completedSeconds = 0;
  let failure: unknown = null;
  recorder.start(250);

  try {
    for (const scene of project.scenes) {
      if (signal.aborted) throw abortError();
      const seconds = Math.max(MIN_CLIP_SECONDS, sceneDuration(scene));
      const video = videos.get(scene.id) ?? null;
      if (video) {
        await seekVideo(video, scene.trimStartSeconds);
        try {
          await video.play();
        } catch {
          video.muted = true;
          await video.play().catch(() => undefined);
        }
      }
      await new Promise<void>((resolve, reject) => {
        const startedAt = performance.now();
        let frame = 0;
        const stop = () => {
          window.cancelAnimationFrame(frame);
          video?.pause();
        };
        const tick = () => {
          if (signal.aborted) {
            stop();
            reject(abortError());
            return;
          }
          const elapsed = (performance.now() - startedAt) / 1000;
          drawSceneFrame(context, project, scene, video);
          onProgress(
            Math.min(0.99, (completedSeconds + Math.min(elapsed, seconds)) / totalSeconds),
          );
          if (elapsed >= seconds) {
            stop();
            resolve();
            return;
          }
          frame = window.requestAnimationFrame(tick);
        };
        frame = window.requestAnimationFrame(tick);
      });
      completedSeconds += seconds;
    }
  } catch (error) {
    failure = error;
  } finally {
    try {
      await wait(180, new AbortController().signal);
      if (recorder.state !== 'inactive') recorder.stop();
    } catch {
      // Ignore recorder stop errors; the original failure is reported below.
    }
  }

  let blob: Blob;
  try {
    blob = await stopped;
  } catch (error) {
    failure = failure ?? error;
    blob = new Blob([], { type: 'video/webm' });
  } finally {
    audio.cleanup();
    videos.forEach((video) => {
      video.pause();
      video.removeAttribute('src');
      video.load();
    });
    stream.getTracks().forEach((track) => track.stop());
  }

  if (failure) throw failure;
  if (!blob.size) throw new Error('本地合成没有产生可播放的画面，请重试。');
  onProgress(1);
  return {
    blob,
    fileName: exportFileName(project.title, blob.type || mimeType),
  };
}
