import { newId } from '../../shell/id';

export const MAX_CLIPS = 12;
export const MAX_SEGMENTS = 40;
export const MAX_TITLE = 80;
export const MAX_CLIP_NAME = 200;
export const MAX_CLIP_TYPE = 80;
export const MAX_FILE_BYTES = 512 * 1024 * 1024;
export const MAX_CLIP_MS = 10 * 60 * 1000;
export const MIN_SEGMENT_MS = 100;
export const MAX_DIMENSION = 8192;
export const RELINK_TOLERANCE_MS = 250;

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const VIDEO_EXTENSION = /\.(mp4|m4v|webm|ogv|ogg|mov|mkv)$/i;
const DEFAULT_TITLE = '未命名短片';

export type VideoMetadata = {
  durationMs: number;
  width: number;
  height: number;
};

export type VideoClip = {
  id: string;
  name: string;
  size: number;
  type: string;
  durationMs: number;
  width: number;
  height: number;
  lastModified: number;
};

export type TimelineSegment = {
  id: string;
  clipId: string;
  startMs: number;
  endMs: number;
};

export type VideoProject = {
  version: 1;
  title: string;
  clips: VideoClip[];
  segments: TimelineSegment[];
};

export type RelinkCandidate = {
  name: string;
  size: number;
  type: string;
  lastModified?: number;
};

export function emptyProject(): VideoProject {
  return { version: 1, title: DEFAULT_TITLE, clips: [], segments: [] };
}

export function clipDurationMs(segment: TimelineSegment) {
  return segment.endMs - segment.startMs;
}

export function projectDurationMs(project: VideoProject) {
  return project.segments.reduce((total, segment) => total + clipDurationMs(segment), 0);
}

export function formatTimecode(ms: number) {
  const totalTenths = Math.max(0, Math.round(ms / 100));
  const tenths = totalTenths % 10;
  const totalSeconds = Math.floor(totalTenths / 10);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  const pair = (value: number) => String(value).padStart(2, '0');
  const clock = `${pair(minutes)}:${pair(seconds)}.${tenths}`;
  return hours > 0 ? `${hours}:${clock}` : clock;
}

export function secondsText(ms: number) {
  const seconds = Math.round(ms) / 1000;
  return Number.isInteger(seconds)
    ? String(seconds)
    : seconds.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
}

export function parseSeconds(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,6}(?:\.\d{0,3})?$/.test(trimmed)) return null;
  const ms = Math.round(Number(trimmed) * 1000);
  return Number.isSafeInteger(ms) && ms >= 0 && ms <= MAX_CLIP_MS ? ms : null;
}

export function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = units[0] ?? 'KB';
  for (let index = 1; index < units.length && value >= 1024; index += 1) {
    value /= 1024;
    unit = units[index] ?? unit;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${unit}`;
}

export function fileProblem(file: { name: string; size: number; type: string }) {
  if (!file.name.trim()) return '视频文件缺少文件名。';
  if (file.name.length > MAX_CLIP_NAME) return `文件名不能超过 ${MAX_CLIP_NAME} 个字符。`;
  if (!file.size) return `「${file.name}」是空文件。`;
  if (file.size > MAX_FILE_BYTES) {
    return `「${file.name}」超过 ${formatFileSize(MAX_FILE_BYTES)}，请压缩后再导入。`;
  }
  const type = file.type.trim().toLowerCase();
  if (!type.startsWith('video/') && !VIDEO_EXTENSION.test(file.name)) {
    return `「${file.name}」不是支持的视频文件，请选择 MP4、WebM、MOV 或 OGG 视频。`;
  }
  return null;
}

export function relinkMismatch(clip: VideoClip, media: VideoMetadata) {
  if (
    Math.abs(clip.durationMs - media.durationMs) > RELINK_TOLERANCE_MS ||
    clip.width !== media.width ||
    clip.height !== media.height
  ) {
    return `「${clip.name}」的时长或画面尺寸与已保存的片段不一致。`;
  }
  return null;
}

function typesCompatible(expected: string, actual: string) {
  const left = expected.trim().toLowerCase();
  const right = actual.trim().toLowerCase();
  if (!left || !right || left === right) return true;
  // Different browsers infer different video MIME types for the same file.
  return left.startsWith('video/') && right.startsWith('video/');
}

export function matchRelinkFiles(files: RelinkCandidate[], clips: VideoClip[]) {
  const used = new Set<number>();
  const matches: Array<{ clip: VideoClip; fileIndex: number }> = [];

  for (const clip of clips) {
    let chosen = -1;
    for (const [index, file] of files.entries()) {
      if (used.has(index)) continue;
      if (file.name !== clip.name || file.size !== clip.size) continue;
      if (!typesCompatible(clip.type, file.type)) continue;
      if (chosen === -1) chosen = index;
      if (file.lastModified === clip.lastModified) {
        chosen = index;
        break;
      }
    }
    if (chosen >= 0) {
      used.add(chosen);
      matches.push({ clip, fileIndex: chosen });
    }
  }

  return {
    matches,
    unmatched: files.map((_, index) => index).filter((index) => !used.has(index)),
  };
}

export function reviewProject(project: VideoProject) {
  const errors: Record<string, string> = {};
  const title = project.title.trim();
  if (!title) errors.title = '请输入剪辑标题。';
  else if (title.length > MAX_TITLE) errors.title = `剪辑标题不能超过 ${MAX_TITLE} 个字符。`;
  if (!project.clips.length) errors.clips = '请先导入至少一段视频。';

  const clips = new Map(project.clips.map((clip) => [clip.id, clip]));
  for (const segment of project.segments) {
    const clip = clips.get(segment.clipId);
    if (!clip) {
      errors[segment.id] = '这个时间线片段引用的素材不存在。';
    } else if (segment.startMs < 0) {
      errors[segment.id] = '入点不能早于 0 秒。';
    } else if (segment.endMs <= segment.startMs) {
      errors[segment.id] = '入点必须早于出点。';
    } else if (segment.endMs > clip.durationMs) {
      errors[segment.id] = `出点不能超过素材时长 ${secondsText(clip.durationMs)} 秒。`;
    } else if (segment.endMs - segment.startMs < MIN_SEGMENT_MS) {
      errors[segment.id] = '片段至少保留 0.1 秒。';
    }
  }

  const normalized: VideoProject = {
    version: 1,
    title,
    clips: project.clips,
    segments: project.segments,
  };
  return { project: normalized, errors, valid: Object.keys(errors).length === 0 };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function bounded(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit;
}

function integer(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum
  );
}

function isClip(value: unknown): value is VideoClip {
  if (!isRecord(value)) return false;
  const name = value.name;
  const type = value.type;
  return (
    typeof value.id === 'string' &&
    ID_PATTERN.test(value.id) &&
    bounded(name, MAX_CLIP_NAME) &&
    Boolean(name.trim()) &&
    integer(value.size, 1, MAX_FILE_BYTES) &&
    bounded(type, MAX_CLIP_TYPE) &&
    integer(value.durationMs, MIN_SEGMENT_MS, MAX_CLIP_MS) &&
    integer(value.width, 1, MAX_DIMENSION) &&
    integer(value.height, 1, MAX_DIMENSION) &&
    integer(value.lastModified, 0, Number.MAX_SAFE_INTEGER)
  );
}

function isSegment(value: unknown): value is TimelineSegment {
  if (!isRecord(value)) return false;
  const startMs = value.startMs;
  const endMs = value.endMs;
  return (
    typeof value.id === 'string' &&
    ID_PATTERN.test(value.id) &&
    typeof value.clipId === 'string' &&
    ID_PATTERN.test(value.clipId) &&
    integer(startMs, 0, MAX_CLIP_MS) &&
    integer(endMs, 0, MAX_CLIP_MS) &&
    endMs > startMs &&
    endMs - startMs >= MIN_SEGMENT_MS
  );
}

export function decodeVideoEdit(data: Record<string, unknown>): VideoProject {
  if (!Object.keys(data).length) return emptyProject();
  const { version, title, clips, segments } = data;
  if (
    version !== 1 ||
    !bounded(title, MAX_TITLE) ||
    !Array.isArray(clips) ||
    clips.length > MAX_CLIPS ||
    !clips.every(isClip) ||
    new Set(clips.map((clip) => clip.id)).size !== clips.length ||
    !Array.isArray(segments) ||
    segments.length > MAX_SEGMENTS ||
    !segments.every(isSegment) ||
    new Set(segments.map((segment) => segment.id)).size !== segments.length
  ) {
    throw new Error('无法读取已保存的剪辑信息。');
  }

  const clipById = new Map(clips.map((clip) => [clip.id, clip]));
  for (const segment of segments) {
    const clip = clipById.get(segment.clipId);
    if (!clip || segment.endMs > clip.durationMs) {
      throw new Error('已保存的时间线引用了无效的素材范围。');
    }
  }

  return {
    version: 1,
    title,
    clips: clips.map((clip) => ({
      id: clip.id,
      name: clip.name,
      size: clip.size,
      type: clip.type,
      durationMs: clip.durationMs,
      width: clip.width,
      height: clip.height,
      lastModified: clip.lastModified,
    })),
    segments: segments.map((segment) => ({
      id: segment.id,
      clipId: segment.clipId,
      startMs: segment.startMs,
      endMs: segment.endMs,
    })),
  };
}

export function newSegment(clip: VideoClip): TimelineSegment {
  return { id: newId(), clipId: clip.id, startMs: 0, endMs: clip.durationMs };
}

export function exportFileName(title: string, mimeType: string) {
  const extension = mimeType.toLowerCase().includes('mp4') ? 'mp4' : 'webm';
  const cleaned = title
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return `视频剪辑.${extension}`;
  return `${[...cleaned].slice(0, 60).join('')}-剪辑.${extension}`;
}
