import { newId } from '../../shell/id';

export const PROJECT_VERSION = 1 as const;
export const MAX_SCENES = 20;
export const MAX_TITLE = 80;
export const MAX_HEADING = 60;
export const MAX_SUBTITLE = 120;
export const MAX_NARRATION = 300;
export const MIN_CLIP_SECONDS = 0.5;
export const MAX_CLIP_SECONDS = 120;
export const PLACEHOLDER_SECONDS = 3;
export const NARRATION_CHARS_PER_SECOND = 4.2;
export const MAX_PROMPT = 2000;
export const MAX_FIRST_FRAME_BYTES = 4 * 1024 * 1024;
export const VIDEO_DURATION_MIN = 4;
export const VIDEO_DURATION_MAX = 15;
export const VIDEO_DURATION_DEFAULT = 5;

export const RESOLUTIONS = ['768P', '2K'] as const;
export const ASPECT_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'] as const;

export type Resolution = (typeof RESOLUTIONS)[number];
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

export type ClipRef = {
  name: string;
  mimeType: string;
  durationSeconds: number;
};

export type Scene = {
  id: string;
  heading: string;
  subtitle: string;
  narration: string;
  clip: ClipRef | null;
  trimStartSeconds: number;
  trimEndSeconds: number;
};

export type GenerationSettings = {
  durationSeconds: number;
  resolution: Resolution;
  aspectRatio: AspectRatio;
  generateAudio: boolean;
};

export type GenerationSnapshot = {
  text: string;
  video: GenerationSettings;
  hadFirstFrame: boolean;
};

export type GenerationRecord = {
  idempotencyKey: string;
  modelId: string;
  input: GenerationSnapshot;
  invocationId: string | null;
  submittedAt: string;
};

export type Project = {
  version: typeof PROJECT_VERSION;
  title: string;
  scenes: Scene[];
  generation: GenerationRecord | null;
};

export function createScene(): Scene {
  return {
    id: newId(),
    heading: '',
    subtitle: '',
    narration: '',
    clip: null,
    trimStartSeconds: 0,
    trimEndSeconds: PLACEHOLDER_SECONDS,
  };
}

export function defaultProject(): Project {
  return { version: PROJECT_VERSION, title: '未命名短片', scenes: [], generation: null };
}

export function sceneDuration(scene: Scene): number {
  return Math.max(0, scene.trimEndSeconds - scene.trimStartSeconds);
}

export function projectDuration(project: Project): number {
  return project.scenes.reduce((total, scene) => total + sceneDuration(scene), 0);
}

export function formatSeconds(seconds: number): string {
  const safe = Math.max(0, seconds);
  const minutes = Math.floor(safe / 60);
  const rest = safe - minutes * 60;
  return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`;
}

export function formatDuration(seconds: number): string {
  return `${Math.max(0, seconds).toFixed(1)} 秒`;
}

export type NarrationTiming = {
  state: 'empty' | 'ok' | 'long' | 'short';
  chars: number;
  estimatedSeconds: number;
  sceneSeconds: number;
  deltaSeconds: number;
};

export function narrationTiming(scene: Scene): NarrationTiming {
  const chars = [...scene.narration.replace(/\s/g, '')].length;
  const sceneSeconds = sceneDuration(scene);
  if (!chars) {
    return { state: 'empty', chars: 0, estimatedSeconds: 0, sceneSeconds, deltaSeconds: 0 };
  }
  const estimatedSeconds = chars / NARRATION_CHARS_PER_SECOND;
  const deltaSeconds = estimatedSeconds - sceneSeconds;
  if (deltaSeconds > 0.05) {
    return { state: 'long', chars, estimatedSeconds, sceneSeconds, deltaSeconds };
  }
  if (sceneSeconds - estimatedSeconds >= 2) {
    return { state: 'short', chars, estimatedSeconds, sceneSeconds, deltaSeconds };
  }
  return { state: 'ok', chars, estimatedSeconds, sceneSeconds, deltaSeconds };
}

export function narrationSummary(scene: Scene): string {
  const timing = narrationTiming(scene);
  if (timing.state === 'empty') return '尚未填写旁白';
  const estimate = `旁白约 ${timing.estimatedSeconds.toFixed(1)} 秒`;
  if (timing.state === 'long') {
    return `${estimate}，超出镜头 ${timing.deltaSeconds.toFixed(1)} 秒`;
  }
  if (timing.state === 'short') {
    return `${estimate}，镜头还有 ${(timing.sceneSeconds - timing.estimatedSeconds).toFixed(1)} 秒空档`;
  }
  return `${estimate}，与镜头时长匹配`;
}

const MIME_TYPES = new Set(['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime']);

function supportedText(value: unknown, max: number, required = false): value is string {
  return typeof value === 'string' && value.length <= max && (!required || value.trim().length > 0);
}

function supportedSeconds(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function isClipRef(value: unknown): value is ClipRef {
  if (!value || typeof value !== 'object') return false;
  const clip = value as Partial<ClipRef>;
  return (
    supportedText(clip.name, 180, true) &&
    typeof clip.mimeType === 'string' &&
    MIME_TYPES.has(clip.mimeType) &&
    supportedSeconds(clip.durationSeconds, MIN_CLIP_SECONDS, MAX_CLIP_SECONDS)
  );
}

function isScene(value: unknown): value is Scene {
  if (!value || typeof value !== 'object') return false;
  const scene = value as Partial<Scene>;
  if (
    !supportedText(scene.id, 80, true) ||
    !supportedText(scene.heading, MAX_HEADING) ||
    !supportedText(scene.subtitle, MAX_SUBTITLE) ||
    !supportedText(scene.narration, MAX_NARRATION) ||
    !(scene.clip === null || isClipRef(scene.clip)) ||
    !supportedSeconds(scene.trimStartSeconds, 0, MAX_CLIP_SECONDS) ||
    !supportedSeconds(scene.trimEndSeconds, MIN_CLIP_SECONDS, MAX_CLIP_SECONDS)
  ) {
    return false;
  }
  const start = scene.trimStartSeconds;
  const end = scene.trimEndSeconds;
  if (end - start < MIN_CLIP_SECONDS) return false;
  if (scene.clip && end > scene.clip.durationSeconds + 0.06) return false;
  return true;
}

function isSettings(value: unknown): value is GenerationSettings {
  if (!value || typeof value !== 'object') return false;
  const settings = value as Partial<GenerationSettings>;
  return (
    typeof settings.durationSeconds === 'number' &&
    Number.isSafeInteger(settings.durationSeconds) &&
    settings.durationSeconds >= VIDEO_DURATION_MIN &&
    settings.durationSeconds <= VIDEO_DURATION_MAX &&
    RESOLUTIONS.includes(settings.resolution as Resolution) &&
    ASPECT_RATIOS.includes(settings.aspectRatio as AspectRatio) &&
    typeof settings.generateAudio === 'boolean'
  );
}

function isSnapshot(value: unknown): value is GenerationSnapshot {
  if (!value || typeof value !== 'object') return false;
  const snapshot = value as Partial<GenerationSnapshot>;
  return (
    supportedText(snapshot.text, MAX_PROMPT, true) &&
    isSettings(snapshot.video) &&
    typeof snapshot.hadFirstFrame === 'boolean'
  );
}

function isGenerationRecord(value: unknown): value is GenerationRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<GenerationRecord>;
  return (
    supportedText(record.idempotencyKey, 120, true) &&
    supportedText(record.modelId, 160, true) &&
    isSnapshot(record.input) &&
    (record.invocationId === null || supportedText(record.invocationId, 200, true)) &&
    supportedText(record.submittedAt, 40, true)
  );
}

/**
 * Decode a persisted project. The editor calls this again immediately before
 * saving, so the exact payload sent to user-state has passed this boundary.
 */
export function decodeProject(data: Record<string, unknown>): Project {
  if (!Object.keys(data).length) return defaultProject();
  const { version, title, scenes, generation } = data;
  if (
    version !== PROJECT_VERSION ||
    !supportedText(title, MAX_TITLE, true) ||
    !Array.isArray(scenes) ||
    scenes.length > MAX_SCENES ||
    !scenes.every(isScene) ||
    new Set(scenes.map((scene) => scene.id)).size !== scenes.length ||
    !(generation === null || isGenerationRecord(generation))
  ) {
    throw new Error('无法读取此版本的短片项目，请重新加载。');
  }
  return {
    version: PROJECT_VERSION,
    title,
    scenes: scenes.map((scene) => ({
      id: scene.id,
      heading: scene.heading,
      subtitle: scene.subtitle,
      narration: scene.narration,
      clip: scene.clip ? { ...scene.clip } : null,
      trimStartSeconds: scene.trimStartSeconds,
      trimEndSeconds: scene.trimEndSeconds,
    })),
    generation: generation
      ? {
          ...generation,
          input: { ...generation.input, video: { ...generation.input.video } },
        }
      : null,
  };
}

export function validateProject(project: Project): Project {
  return decodeProject(project as unknown as Record<string, unknown>);
}
