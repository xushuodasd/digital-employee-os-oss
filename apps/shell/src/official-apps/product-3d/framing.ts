/**
 * Camera framing for the exploded product stage.
 *
 * The renderer translates each OBJ group by its own explosion offset and
 * projects the result through a perspective camera aimed at the model centre.
 * This module mirrors that transform exactly: every group vertex is measured
 * in the camera axes, then the smallest orbit distance that keeps all of them
 * inside a margin of the viewport is solved directly from the field of view.
 * It never inspects rendered pixels, so the result is deterministic.
 */
import { clamp, degrees, STAGE_FOV_Y, type Vec3 } from './math3d';
import { explodeOffset } from './motion';
import type { ObjModel } from './obj';
import { MAX_DISTANCE, MIN_DISTANCE, type CameraView } from './scene';

/** Fraction of each viewport axis the model may occupy, leaving a margin. */
export const FRAME_FILL = 0.88;

export type CameraBasis = { right: Vec3; up: Vec3; back: Vec3 };

export type FitResult = {
  /** The input orbit and pitch with a distance that frames the whole model. */
  view: CameraView;
  /** Unclamped distance in scene radii; useful to explain a capped fit. */
  requiredDistance: number;
  /** True when the editable distance range prevented a complete fit. */
  clamped: boolean;
};

function dot(axis: Vec3, x: number, y: number, z: number) {
  return axis.x * x + axis.y * y + axis.z * z;
}

/**
 * Orthonormal camera axes built with the same `up = (0, 1, 0)` convention as
 * the renderer's lookAt. `back` points from the target towards the eye.
 */
export function cameraBasis(view: Pick<CameraView, 'yaw' | 'pitch'>): CameraBasis {
  const yaw = degrees(view.yaw);
  const pitch = degrees(view.pitch);
  const back = {
    x: Math.cos(pitch) * Math.sin(yaw),
    y: Math.sin(pitch),
    z: Math.cos(pitch) * Math.cos(yaw),
  };
  const rightLength = Math.hypot(back.z, back.x);
  const right =
    rightLength < 1e-6
      ? { x: 1, y: 0, z: 0 }
      : { x: back.z / rightLength, y: 0, z: -back.x / rightLength };
  const up = {
    x: back.y * right.z - back.z * right.y,
    y: back.z * right.x - back.x * right.z,
    z: back.x * right.y - back.y * right.x,
  };
  return { right, up, back };
}

/**
 * Keeps yaw and pitch (and therefore the orbit position) while choosing the
 * closest distance at which every exploded group vertex fits inside
 * `FRAME_FILL` of the actual stage aspect and the renderer's vertical FOV.
 */
export function fitViewToModel(
  model: ObjModel,
  view: CameraView,
  explode: number,
  aspect: number,
): FitResult {
  const radius = Math.max(model.radius, 1e-3);
  const safeAspect = Number.isFinite(aspect) && aspect > 1e-6 ? aspect : 1;
  const tanVertical = Math.tan(degrees(STAGE_FOV_Y) / 2);
  const tanHorizontal = tanVertical * safeAspect;
  const basis = cameraBasis(view);

  let requiredEyeDistance = 0;
  let nearestDepth = -Infinity;

  for (const [index, group] of model.groups.entries()) {
    const offset = explodeOffset(group.center, model.center, model.radius, explode, index);
    const positions = group.positions;
    for (let position = 0; position < positions.length; position += 3) {
      const x = positions[position]! + offset.x - model.center.x;
      const y = positions[position + 1]! + offset.y - model.center.y;
      const z = positions[position + 2]! + offset.z - model.center.z;
      const back = dot(basis.back, x, y, z);
      nearestDepth = Math.max(nearestDepth, back);
      const horizontal = Math.abs(dot(basis.right, x, y, z));
      const vertical = Math.abs(dot(basis.up, x, y, z));
      requiredEyeDistance = Math.max(
        requiredEyeDistance,
        back + horizontal / (FRAME_FILL * tanHorizontal),
        back + vertical / (FRAME_FILL * tanVertical),
      );
    }
  }

  if (!Number.isFinite(requiredEyeDistance)) {
    requiredEyeDistance = radius * 3;
  }
  // Keep the near cap positive even for degenerate geometry that sits on the
  // camera axis, and never place the eye inside the model bounds.
  requiredEyeDistance = Math.max(
    requiredEyeDistance,
    (Number.isFinite(nearestDepth) ? nearestDepth : 0) + radius * 0.05,
    radius * 1.05,
  );

  const requiredDistance = requiredEyeDistance / radius;
  const distance = clamp(requiredDistance, MIN_DISTANCE, MAX_DISTANCE);
  return {
    view: { yaw: view.yaw, pitch: view.pitch, distance },
    requiredDistance,
    clamped: distance !== requiredDistance,
  };
}
