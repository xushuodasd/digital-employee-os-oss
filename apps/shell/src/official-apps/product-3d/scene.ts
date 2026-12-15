import { clamp } from './math3d';
import { MAX_OBJ_CHARS, ObjError, parseObj } from './obj';
import { SAMPLE_MODEL_NAME, SAMPLE_OBJ } from './sampleModel';

export { SAMPLE_MODEL_NAME, SAMPLE_OBJ };

export const SCENE_VERSION = 1;
export const MAX_TITLE = 80;
export const MAX_MODEL_NAME = 80;
export const MAX_KEYFRAMES = 12;
export const MIN_DURATION = 1;
export const MAX_DURATION = 12;
export const MIN_DISTANCE = 1.4;
export const MAX_DISTANCE = 7;
export const MIN_PITCH = -80;
export const MAX_PITCH = 80;

export type CameraView = { yaw: number; pitch: number; distance: number };

export type Keyframe = {
  /** Seconds from the start of the sequence. */
  time: number;
  explode: number;
  yaw: number;
  pitch: number;
  distance: number;
};

export type Scene = {
  version: 1;
  title: string;
  modelName: string;
  /** Exact user OBJ source, preserved for reopening. */
  modelSource: string;
  explode: number;
  view: CameraView;
  duration: number;
  keyframes: Keyframe[];
};

export const DEFAULT_VIEW: CameraView = { yaw: -32, pitch: 18, distance: 3.3 };

export function sampleScene(): Scene {
  return {
    version: SCENE_VERSION,
    title: '曜石桌面音响 · 拆解演示',
    modelName: SAMPLE_MODEL_NAME,
    modelSource: SAMPLE_OBJ,
    explode: 0,
    view: { ...DEFAULT_VIEW },
    duration: 6,
    keyframes: [
      { time: 0, explode: 0, yaw: -32, pitch: 18, distance: 3.3 },
      { time: 1.8, explode: 0.42, yaw: 6, pitch: 27, distance: 3.05 },
      { time: 4.2, explode: 1, yaw: 54, pitch: 13, distance: 2.8 },
      { time: 6, explode: 0.18, yaw: 112, pitch: 21, distance: 3.25 },
    ],
  };
}

export function encodeScene(scene: Scene): Record<string, unknown> {
  return {
    version: scene.version,
    title: scene.title,
    modelName: scene.modelName,
    modelSource: scene.modelSource,
    explode: scene.explode,
    view: { yaw: scene.view.yaw, pitch: scene.view.pitch, distance: scene.view.distance },
    duration: scene.duration,
    keyframes: scene.keyframes.map((frame) => ({
      time: frame.time,
      explode: frame.explode,
      yaw: frame.yaw,
      pitch: frame.pitch,
      distance: frame.distance,
    })),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function finiteIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function decodeView(value: unknown, prefix: string): CameraView {
  if (!isRecord(value)) throw new Error(`${prefix}镜头数据有误，请重新加载。`);
  const { yaw, pitch, distance } = value;
  if (!finiteIn(yaw, -360, 360) || !finiteIn(pitch, MIN_PITCH, MAX_PITCH)) {
    throw new Error(`${prefix}镜头角度有误，请重新加载。`);
  }
  if (!finiteIn(distance, MIN_DISTANCE, MAX_DISTANCE)) {
    throw new Error(`${prefix}镜头距离有误，请重新加载。`);
  }
  return { yaw, pitch, distance };
}

function decodeKeyframe(value: unknown, duration: number, index: number): Keyframe {
  const label = `第 ${index + 1} 个关键帧`;
  if (!isRecord(value)) throw new Error(`${label}数据有误，请重新加载。`);
  const { time, explode, yaw, pitch, distance } = value;
  if (!finiteIn(time, 0, duration)) throw new Error(`${label}的时间超出序列时长。`);
  if (!finiteIn(explode, 0, 1)) throw new Error(`${label}的爆炸程度有误。`);
  if (!finiteIn(yaw, -360, 360) || !finiteIn(pitch, MIN_PITCH, MAX_PITCH)) {
    throw new Error(`${label}的镜头角度有误。`);
  }
  if (!finiteIn(distance, MIN_DISTANCE, MAX_DISTANCE)) {
    throw new Error(`${label}的镜头距离有误。`);
  }
  return { time, explode, yaw, pitch, distance };
}

export function decodeScene(data: Record<string, unknown>): Scene {
  if (!Object.keys(data).length) return sampleScene();

  const { version, title, modelName, modelSource, explode, view, duration, keyframes } = data;
  if (version !== SCENE_VERSION) {
    throw new Error('无法读取此版本的 3D 场景，请重新加载。');
  }
  if (typeof title !== 'string' || title.length > MAX_TITLE || !title.trim()) {
    throw new Error('场景名称无效，请重新加载。');
  }
  if (typeof modelName !== 'string' || modelName.length > MAX_MODEL_NAME) {
    throw new Error('模型名称无效，请重新加载。');
  }
  if (typeof modelSource !== 'string' || modelSource.length > MAX_OBJ_CHARS) {
    throw new Error('已保存的模型来源无效，请重新加载。');
  }
  if (modelSource) {
    if (!modelName.trim()) throw new Error('已保存的模型缺少名称，请重新加载。');
    try {
      parseObj(modelSource);
    } catch (error) {
      const message = error instanceof ObjError ? error.message : '模型格式有误。';
      throw new Error(`已保存的模型无法解析：${message}`);
    }
  } else if (modelName) {
    throw new Error('已保存的模型来源缺失，请重新加载。');
  }
  if (!finiteIn(explode, 0, 1)) throw new Error('爆炸程度数据有误，请重新加载。');
  if (!finiteIn(duration, MIN_DURATION, MAX_DURATION)) {
    throw new Error(`序列时长须在 ${MIN_DURATION} 至 ${MAX_DURATION} 秒之间。`);
  }
  if (!Array.isArray(keyframes) || keyframes.length > MAX_KEYFRAMES) {
    throw new Error(`关键帧数量须为 0 至 ${MAX_KEYFRAMES} 个。`);
  }

  const decodedKeyframes: Keyframe[] = [];
  for (const [index, frame] of keyframes.entries()) {
    const decoded = decodeKeyframe(frame, duration, index);
    const previous = decodedKeyframes[index - 1];
    if (previous && decoded.time <= previous.time) {
      throw new Error('关键帧时间必须按顺序递增。');
    }
    decodedKeyframes.push(decoded);
  }

  return {
    version: SCENE_VERSION,
    title,
    modelName,
    modelSource,
    explode,
    view: decodeView(view, ''),
    duration,
    keyframes: decodedKeyframes,
  };
}

/** Structural comparison used for the unsaved indicator. */
export function scenesEqual(left: Scene, right: Scene) {
  if (
    left.version !== right.version ||
    left.title !== right.title ||
    left.modelName !== right.modelName ||
    left.modelSource !== right.modelSource ||
    left.explode !== right.explode ||
    left.duration !== right.duration ||
    left.view.yaw !== right.view.yaw ||
    left.view.pitch !== right.view.pitch ||
    left.view.distance !== right.view.distance ||
    left.keyframes.length !== right.keyframes.length
  ) {
    return false;
  }
  return left.keyframes.every((frame, index) => {
    const other = right.keyframes[index]!;
    return (
      frame.time === other.time &&
      frame.explode === other.explode &&
      frame.yaw === other.yaw &&
      frame.pitch === other.pitch &&
      frame.distance === other.distance
    );
  });
}

/** Adds or replaces a keyframe at the same tenth-of-a-second time. */
export function upsertKeyframe(keyframes: Keyframe[], next: Keyframe): Keyframe[] {
  const time = Math.round(next.time * 10) / 10;
  const normalized: Keyframe = {
    time,
    explode: clamp(next.explode, 0, 1),
    yaw: next.yaw,
    pitch: clamp(next.pitch, MIN_PITCH, MAX_PITCH),
    distance: clamp(next.distance, MIN_DISTANCE, MAX_DISTANCE),
  };
  const remaining = keyframes.filter((frame) => Math.abs(frame.time - time) > 0.049);
  if (remaining.length >= MAX_KEYFRAMES) return keyframes;
  return [...remaining, normalized].sort((left, right) => left.time - right.time);
}
