import { clamp, type Vec3 } from './math3d';
import type { CameraView, Keyframe } from './scene';

export type SceneFrame = {
  explode: number;
  view: CameraView;
};

function easeInOut(value: number) {
  const t = clamp(value, 0, 1);
  return t * t * (3 - 2 * t);
}

function mix(from: number, to: number, amount: number) {
  return from + (to - from) * amount;
}

/** Shortest signed rotation between two yaw angles in degrees. */
export function yawDelta(from: number, to: number) {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

function frameOf(frame: Keyframe): SceneFrame {
  return {
    explode: frame.explode,
    view: { yaw: frame.yaw, pitch: frame.pitch, distance: frame.distance },
  };
}

/**
 * Samples the saved sequence. Keyframes must already be sorted and validated;
 * gaps are eased so the camera starts and stops without a visible snap.
 */
export function frameAt(keyframes: Keyframe[], time: number): SceneFrame | null {
  if (!keyframes.length) return null;
  const first = keyframes[0]!;
  if (time <= first.time) return frameOf(first);

  for (let index = 1; index < keyframes.length; index += 1) {
    const previous = keyframes[index - 1]!;
    const next = keyframes[index]!;
    if (time <= next.time) {
      const span = next.time - previous.time;
      const amount = span > 0 ? easeInOut((time - previous.time) / span) : 1;
      return {
        explode: mix(previous.explode, next.explode, amount),
        view: {
          yaw: previous.yaw + yawDelta(previous.yaw, next.yaw) * amount,
          pitch: mix(previous.pitch, next.pitch, amount),
          distance: mix(previous.distance, next.distance, amount),
        },
      };
    }
  }

  return frameOf(keyframes[keyframes.length - 1]!);
}

/** Outward displacement of one independent group for the exploded view. */
export function explodeOffset(
  groupCenter: Vec3,
  modelCenter: Vec3,
  radius: number,
  explode: number,
  index: number,
): Vec3 {
  const dx = groupCenter.x - modelCenter.x;
  const dy = groupCenter.y - modelCenter.y;
  const dz = groupCenter.z - modelCenter.z;
  const length = Math.hypot(dx, dy, dz);

  let nx: number;
  let ny: number;
  let nz: number;
  if (length > 1e-4) {
    nx = dx / length;
    ny = dy / length;
    nz = dz / length;
  } else {
    // Centred parts still need deterministic directions so they do not stack.
    const angle = index * 2.399963229728653;
    nx = Math.cos(angle);
    ny = 0.35;
    nz = Math.sin(angle);
    const fallbackLength = Math.hypot(nx, ny, nz);
    nx /= fallbackLength;
    ny /= fallbackLength;
    nz /= fallbackLength;
  }

  const distance = clamp(explode, 0, 1) * radius * 1.15;
  return { x: nx * distance, y: ny * distance, z: nz * distance };
}
