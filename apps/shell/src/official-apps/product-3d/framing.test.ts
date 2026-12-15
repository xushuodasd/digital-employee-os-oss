import { describe, expect, it } from 'vitest';
import { cameraBasis, fitViewToModel, FRAME_FILL } from './framing';
import { lookAt, multiply, orbitEye, perspective, STAGE_FOV_Y, type Vec3 } from './math3d';
import { explodeOffset } from './motion';
import { parseObj, type ObjModel } from './obj';
import { MAX_DISTANCE, MIN_DISTANCE, SAMPLE_OBJ, type CameraView } from './scene';

const sample = parseObj(SAMPLE_OBJ);
const BASE_VIEW: CameraView = { yaw: -32, pitch: 18, distance: 3.3 };

function dot(axis: Vec3, point: Vec3) {
  return axis.x * point.x + axis.y * point.y + axis.z * point.z;
}

/**
 * Independent check that mirrors the renderer: apply the same per-group
 * explosion offsets, build the same view-projection matrix and return the
 * largest normalized device coordinate magnitude over every vertex.
 */
function maxNdc(model: ObjModel, view: CameraView, explode: number, aspect: number) {
  const projection = perspective(STAGE_FOV_Y, aspect, 0.01, 1000);
  const camera = lookAt(orbitEye(model.center, model.radius, view), model.center, {
    x: 0,
    y: 1,
    z: 0,
  });
  const mvp = multiply(projection, camera);
  let largest = 0;

  for (const [index, group] of model.groups.entries()) {
    const offset = explodeOffset(group.center, model.center, model.radius, explode, index);
    const positions = group.positions;
    for (let position = 0; position < positions.length; position += 3) {
      const x = positions[position]! + offset.x;
      const y = positions[position + 1]! + offset.y;
      const z = positions[position + 2]! + offset.z;
      const clipX = mvp[0]! * x + mvp[4]! * y + mvp[8]! * z + mvp[12]!;
      const clipY = mvp[1]! * x + mvp[5]! * y + mvp[9]! * z + mvp[13]!;
      const clipW = mvp[3]! * x + mvp[7]! * y + mvp[11]! * z + mvp[15]!;
      expect(clipW).toBeGreaterThan(0);
      largest = Math.max(largest, Math.abs(clipX / clipW), Math.abs(clipY / clipW));
    }
  }

  return largest;
}

describe('camera framing', () => {
  it('uses the same camera axes as the renderer lookAt', () => {
    const view = { yaw: 37, pitch: -22, distance: 2 };
    const basis = cameraBasis(view);
    const camera = lookAt(
      orbitEye({ x: 0, y: 0, z: 0 }, 1, view),
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 1, z: 0 },
    );
    const point = { x: 0.4, y: -0.3, z: 0.8 };

    expect(dot(basis.right, point)).toBeCloseTo(
      camera[0]! * point.x + camera[4]! * point.y + camera[8]! * point.z,
      5,
    );
    expect(dot(basis.up, point)).toBeCloseTo(
      camera[1]! * point.x + camera[5]! * point.y + camera[9]! * point.z,
      5,
    );
    expect(dot(basis.back, point)).toBeCloseTo(
      camera[2]! * point.x + camera[6]! * point.y + camera[10]! * point.z,
      5,
    );
  });

  it('frames the 57% exploded sample with a margin on a narrow stage', () => {
    const aspect = 390 / 280;
    const fitted = fitViewToModel(sample, BASE_VIEW, 0.57, aspect);

    expect(fitted.clamped).toBe(false);
    expect(fitted.view.yaw).toBe(BASE_VIEW.yaw);
    expect(fitted.view.pitch).toBe(BASE_VIEW.pitch);
    expect(fitted.view.distance).toBeGreaterThan(BASE_VIEW.distance);

    const largest = maxNdc(sample, fitted.view, 0.57, aspect);
    expect(largest).toBeLessThanOrEqual(FRAME_FILL + 1e-3);
    expect(largest).toBeGreaterThan(FRAME_FILL - 0.05);
  });

  it('keeps every fully exploded part in frame at wide and narrow widths', () => {
    for (const aspect of [390 / 280, 1440 / 468]) {
      const fitted = fitViewToModel(sample, BASE_VIEW, 1, aspect);
      expect(fitted.clamped).toBe(false);
      const largest = maxNdc(sample, fitted.view, 1, aspect);
      expect(largest).toBeLessThanOrEqual(FRAME_FILL + 1e-3);
      expect(fitted.view.distance).toBeGreaterThanOrEqual(MIN_DISTANCE);
      expect(fitted.view.distance).toBeLessThanOrEqual(MAX_DISTANCE);
    }
  });

  it('derives the fit from the actual stage aspect rather than a fixed zoom', () => {
    const narrow = fitViewToModel(sample, BASE_VIEW, 0.75, 0.9);
    const wide = fitViewToModel(sample, BASE_VIEW, 0.75, 2.2);

    expect(wide.view.distance).toBeLessThan(narrow.view.distance);
    expect(maxNdc(sample, wide.view, 0.75, 2.2)).toBeLessThanOrEqual(FRAME_FILL + 1e-3);
    expect(maxNdc(sample, narrow.view, 0.75, 0.9)).toBeLessThanOrEqual(FRAME_FILL + 1e-3);
  });

  it('reports a capped fit instead of exceeding the editable distance range', () => {
    const fitted = fitViewToModel(sample, BASE_VIEW, 1, 0.25);

    expect(fitted.clamped).toBe(true);
    expect(fitted.requiredDistance).toBeGreaterThan(MAX_DISTANCE);
    expect(fitted.view.distance).toBe(MAX_DISTANCE);
  });
});
