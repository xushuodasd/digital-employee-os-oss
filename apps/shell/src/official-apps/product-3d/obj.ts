/**
 * Bounded OBJ loader for the 3D stage.
 *
 * The loader accepts text OBJ triangle meshes that are split into independent
 * groups with `o` or `g`. It keeps the exact source elsewhere; this module only
 * produces flat-shaded triangle buffers that the WebGL renderer can upload.
 * No network, workers or external libraries are involved.
 */

export const MAX_OBJ_CHARS = 96_000;
export const MAX_OBJ_GROUPS = 48;
export const MAX_OBJ_TRIANGLES = 40_000;
export const MAX_OBJ_VERTICES = 60_000;
export const MAX_GROUP_NAME = 60;

export type Vec3 = { x: number; y: number; z: number };

export type MeshGroup = {
  name: string;
  /** Triangle soup: three positions per triangle. */
  positions: Float32Array;
  /** Flat normals, one per position. */
  normals: Float32Array;
  center: Vec3;
  triangleCount: number;
};

export type ObjModel = {
  groups: MeshGroup[];
  center: Vec3;
  /** Bounding-sphere radius used to frame the camera and scale explosions. */
  radius: number;
  floorY: number;
  triangleCount: number;
  /** Vertex count declared by the source file. */
  vertexCount: number;
};

export class ObjError extends Error {
  readonly line: number | null;

  constructor(message: string, line: number | null = null) {
    super(line === null ? message : `第 ${line} 行：${message}`);
    this.name = 'ObjError';
    this.line = line;
  }
}

type GroupBuilder = {
  name: string;
  positions: number[];
  normals: number[];
};

type Triangle = [number, number, number];

function numberToken(token: string | undefined, line: number) {
  if (token === undefined) throw new ObjError('缺少坐标数值。', line);
  const value = Number(token);
  if (!Number.isFinite(value)) throw new ObjError(`无法识别数值 “${token}”。`, line);
  return value;
}

function triangleNormal(a: Triangle, b: Triangle, c: Triangle): Vec3 | null {
  const abX = b[0] - a[0];
  const abY = b[1] - a[1];
  const abZ = b[2] - a[2];
  const acX = c[0] - a[0];
  const acY = c[1] - a[1];
  const acZ = c[2] - a[2];
  const x = abY * acZ - abZ * acY;
  const y = abZ * acX - abX * acZ;
  const z = abX * acY - abY * acX;
  const length = Math.hypot(x, y, z);
  if (length < 1e-8) return null;
  return { x: x / length, y: y / length, z: z / length };
}

export function parseObj(source: string): ObjModel {
  if (!source.trim()) throw new ObjError('模型文本为空。');
  if (source.length > MAX_OBJ_CHARS) {
    throw new ObjError(`模型文本不能超过 ${Math.floor(MAX_OBJ_CHARS / 1024)} KB。`);
  }

  const vertices: Triangle[] = [];
  const groups = new Map<string, GroupBuilder>();
  let current: GroupBuilder | null = null;
  let triangleCount = 0;

  function groupFor(name: string, line: number) {
    let group = groups.get(name);
    if (!group) {
      if (groups.size >= MAX_OBJ_GROUPS) {
        throw new ObjError(`最多支持 ${MAX_OBJ_GROUPS} 个分组，请合并模型分组。`, line);
      }
      group = { name, positions: [], normals: [] };
      groups.set(name, group);
    }
    return group;
  }

  function activeGroup(line: number) {
    if (!current) current = groupFor('模型', line);
    return current;
  }

  function faceVertexIndex(token: string, line: number) {
    const parts = token.split('/');
    if (parts.length > 3) throw new ObjError(`面顶点 “${token}” 格式无效。`, line);
    const raw = parts[0] ?? '';
    if (!/^-?\d+$/.test(raw)) {
      throw new ObjError(`面顶点 “${token}” 缺少有效的位置索引。`, line);
    }
    const index = Number(raw);
    if (!Number.isSafeInteger(index) || index === 0) {
      throw new ObjError(`面顶点索引 “${raw}” 无效。`, line);
    }
    const resolved = index > 0 ? index - 1 : vertices.length + index;
    if (resolved < 0 || resolved >= vertices.length) {
      throw new ObjError(`面顶点索引 ${index} 超出已声明的顶点范围。`, line);
    }
    return resolved;
  }

  function addFace(tokens: string[], line: number) {
    if (tokens.length < 4) throw new ObjError('面至少需要 3 个顶点。', line);
    const indices = tokens.slice(1).map((token) => faceVertexIndex(token, line));
    for (let index = 1; index < indices.length - 1; index += 1) {
      const ia = indices[0]!;
      const ib = indices[index]!;
      const ic = indices[index + 1]!;
      const a = vertices[ia]!;
      const b = vertices[ib]!;
      const c = vertices[ic]!;
      const normal = triangleNormal(a, b, c);
      if (!normal) continue;
      if (triangleCount >= MAX_OBJ_TRIANGLES) {
        throw new ObjError(
          `模型超过 ${MAX_OBJ_TRIANGLES.toLocaleString('zh-CN')} 个三角形。`,
          line,
        );
      }
      const group = activeGroup(line);
      group.positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      group.normals.push(
        normal.x,
        normal.y,
        normal.z,
        normal.x,
        normal.y,
        normal.z,
        normal.x,
        normal.y,
        normal.z,
      );
      triangleCount += 1;
    }
  }

  const lines = source.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const line = (lines[index] ?? '').replace(/\s+#.*$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const tokens = line.split(/\s+/);
    const keyword = tokens[0]!;

    switch (keyword) {
      case 'v': {
        if (tokens.length < 4) throw new ObjError('顶点需要 x、y、z 三个坐标。', lineNumber);
        const x = numberToken(tokens[1], lineNumber);
        const y = numberToken(tokens[2], lineNumber);
        const z = numberToken(tokens[3], lineNumber);
        if (vertices.length >= MAX_OBJ_VERTICES) {
          throw new ObjError(
            `模型超过 ${MAX_OBJ_VERTICES.toLocaleString('zh-CN')} 个顶点。`,
            lineNumber,
          );
        }
        vertices.push([x, y, z]);
        break;
      }
      case 'f':
        addFace(tokens, lineNumber);
        break;
      case 'o':
      case 'g': {
        const name =
          tokens.slice(1).join(' ').trim().slice(0, MAX_GROUP_NAME) || `分组 ${groups.size + 1}`;
        current = groupFor(name, lineNumber);
        break;
      }
      case 'vn':
      case 'vt':
      case 's':
      case 'usemtl':
      case 'mtllib':
        // Texture and material data does not change the geometry on this stage.
        break;
      case 'l':
      case 'p':
        throw new ObjError('不支持线或点图元，请导出三角面模型。', lineNumber);
      default:
        throw new ObjError(`不支持 OBJ 指令 “${keyword}”。`, lineNumber);
    }
  }

  if (!vertices.length) throw new ObjError('模型中没有顶点。');

  const meshGroups: MeshGroup[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const group of groups.values()) {
    const count = group.positions.length / 3;
    if (!count) continue;
    let groupMinX = Infinity;
    let groupMinY = Infinity;
    let groupMinZ = Infinity;
    let groupMaxX = -Infinity;
    let groupMaxY = -Infinity;
    let groupMaxZ = -Infinity;
    for (let offset = 0; offset < group.positions.length; offset += 3) {
      const x = group.positions[offset]!;
      const y = group.positions[offset + 1]!;
      const z = group.positions[offset + 2]!;
      groupMinX = Math.min(groupMinX, x);
      groupMinY = Math.min(groupMinY, y);
      groupMinZ = Math.min(groupMinZ, z);
      groupMaxX = Math.max(groupMaxX, x);
      groupMaxY = Math.max(groupMaxY, y);
      groupMaxZ = Math.max(groupMaxZ, z);
    }
    minX = Math.min(minX, groupMinX);
    minY = Math.min(minY, groupMinY);
    minZ = Math.min(minZ, groupMinZ);
    maxX = Math.max(maxX, groupMaxX);
    maxY = Math.max(maxY, groupMaxY);
    maxZ = Math.max(maxZ, groupMaxZ);
    meshGroups.push({
      name: group.name,
      positions: new Float32Array(group.positions),
      normals: new Float32Array(group.normals),
      center: {
        x: (groupMinX + groupMaxX) / 2,
        y: (groupMinY + groupMaxY) / 2,
        z: (groupMinZ + groupMaxZ) / 2,
      },
      triangleCount: count / 3,
    });
  }

  if (!meshGroups.length) {
    throw new ObjError('模型中没有可显示的面，请导出包含 f 三角面的 OBJ。');
  }

  const center = {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    z: (minZ + maxZ) / 2,
  };
  let radius = 0;
  for (const group of meshGroups) {
    for (let offset = 0; offset < group.positions.length; offset += 3) {
      radius = Math.max(
        radius,
        Math.hypot(
          group.positions[offset]! - center.x,
          group.positions[offset + 1]! - center.y,
          group.positions[offset + 2]! - center.z,
        ),
      );
    }
  }

  return {
    groups: meshGroups,
    center,
    radius: Math.max(radius, 0.5),
    floorY: minY,
    triangleCount,
    vertexCount: vertices.length,
  };
}
