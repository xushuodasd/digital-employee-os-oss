export type Vec3 = { x: number; y: number; z: number };
export type OrbitView = { yaw: number; pitch: number; distance: number };
export type Mat4 = Float32Array;

/** Vertical field of view shared by the stage renderer and the frame fitter. */
export const STAGE_FOV_Y = 38;

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function degrees(value: number) {
  return (value * Math.PI) / 180;
}

/** Eye position for an orbit camera; distance is measured in scene radii. */
export function orbitEye(target: Vec3, radius: number, view: OrbitView): Vec3 {
  const distance = Math.max(radius, 1e-3) * view.distance;
  const yaw = degrees(view.yaw);
  const pitch = degrees(view.pitch);
  return {
    x: target.x + distance * Math.cos(pitch) * Math.sin(yaw),
    y: target.y + distance * Math.sin(pitch),
    z: target.z + distance * Math.cos(pitch) * Math.cos(yaw),
  };
}

export function identity(): Mat4 {
  const matrix = new Float32Array(16);
  matrix[0] = 1;
  matrix[5] = 1;
  matrix[10] = 1;
  matrix[15] = 1;
  return matrix;
}

export function translation(x: number, y: number, z: number): Mat4 {
  const matrix = identity();
  matrix[12] = x;
  matrix[13] = y;
  matrix[14] = z;
  return matrix;
}

export function perspective(fovYDegrees: number, aspect: number, near: number, far: number): Mat4 {
  const matrix = new Float32Array(16);
  const focal = 1 / Math.tan(degrees(fovYDegrees) / 2);
  const range = 1 / (near - far);
  matrix[0] = focal / Math.max(aspect, 1e-6);
  matrix[5] = focal;
  matrix[10] = (far + near) * range;
  matrix[11] = -1;
  matrix[14] = 2 * far * near * range;
  return matrix;
}

export function lookAt(eye: Vec3, target: Vec3, up: Vec3): Mat4 {
  let zx = eye.x - target.x;
  let zy = eye.y - target.y;
  let zz = eye.z - target.z;
  let length = Math.hypot(zx, zy, zz);
  if (length < 1e-6) {
    zx = 0;
    zy = 0;
    zz = 1;
    length = 1;
  }
  zx /= length;
  zy /= length;
  zz /= length;

  let xx = up.y * zz - up.z * zy;
  let xy = up.z * zx - up.x * zz;
  let xz = up.x * zy - up.y * zx;
  length = Math.hypot(xx, xy, xz);
  if (length < 1e-6) {
    xx = 1;
    xy = 0;
    xz = 0;
  } else {
    xx /= length;
    xy /= length;
    xz /= length;
  }

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  const matrix = new Float32Array(16);
  matrix[0] = xx;
  matrix[1] = yx;
  matrix[2] = zx;
  matrix[3] = 0;
  matrix[4] = xy;
  matrix[5] = yy;
  matrix[6] = zy;
  matrix[7] = 0;
  matrix[8] = xz;
  matrix[9] = yz;
  matrix[10] = zz;
  matrix[11] = 0;
  matrix[12] = -(xx * eye.x + xy * eye.y + xz * eye.z);
  matrix[13] = -(yx * eye.x + yy * eye.y + yz * eye.z);
  matrix[14] = -(zx * eye.x + zy * eye.y + zz * eye.z);
  matrix[15] = 1;
  return matrix;
}

export function multiply(a: Mat4, b: Mat4): Mat4 {
  const result = new Float32Array(16);
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0;
      for (let index = 0; index < 4; index += 1) {
        sum += a[index * 4 + row]! * b[column * 4 + index]!;
      }
      result[column * 4 + row] = sum;
    }
  }
  return result;
}
