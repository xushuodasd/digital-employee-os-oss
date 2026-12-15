/**
 * Original, locally generated product model used by the empty stage.
 * The desk speaker is built from analytic primitives so the repository does
 * not ship third-party geometry. Every part is its own OBJ group, which makes
 * the exploded view meaningful.
 */

export const SAMPLE_MODEL_NAME = '内建样例 · 曜石桌面音响';

function format(value: number) {
  return String(Number(value.toFixed(4)));
}

class ObjBuilder {
  private lines: string[] = [];
  private vertices = 0;

  group(name: string) {
    this.lines.push(`o ${name}`);
  }

  vertex(x: number, y: number, z: number) {
    this.vertices += 1;
    this.lines.push(`v ${format(x)} ${format(y)} ${format(z)}`);
    return this.vertices;
  }

  face(...indices: number[]) {
    this.lines.push(`f ${indices.join(' ')}`);
  }

  finish() {
    return `${this.lines.join('\n')}\n`;
  }
}

type CylinderOptions = {
  x?: number;
  z?: number;
  y0: number;
  y1: number;
  radius0: number;
  radius1: number;
  segments: number;
};

function addCylinderY(builder: ObjBuilder, name: string, options: CylinderOptions) {
  const { x = 0, z = 0, y0, y1, radius0, radius1, segments } = options;
  builder.group(name);
  const lower: number[] = [];
  const upper: number[] = [];
  for (let index = 0; index < segments; index += 1) {
    const angle = (Math.PI * 2 * index) / segments;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    lower.push(builder.vertex(x + cos * radius0, y0, z + sin * radius0));
    upper.push(builder.vertex(x + cos * radius1, y1, z + sin * radius1));
  }
  const lowerCenter = builder.vertex(x, y0, z);
  const upperCenter = builder.vertex(x, y1, z);
  for (let index = 0; index < segments; index += 1) {
    const next = (index + 1) % segments;
    builder.face(lower[index]!, upper[index]!, upper[next]!, lower[next]!);
    builder.face(lowerCenter, lower[index]!, lower[next]!);
    builder.face(upperCenter, upper[next]!, upper[index]!);
  }
}

type SideCylinderOptions = {
  x0: number;
  x1: number;
  y: number;
  z: number;
  radius: number;
  segments: number;
};

function addCylinderX(builder: ObjBuilder, name: string, options: SideCylinderOptions) {
  const { x0, x1, y, z, radius, segments } = options;
  builder.group(name);
  const near: number[] = [];
  const far: number[] = [];
  for (let index = 0; index < segments; index += 1) {
    const angle = (Math.PI * 2 * index) / segments;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    near.push(builder.vertex(x0, y + cos * radius, z + sin * radius));
    far.push(builder.vertex(x1, y + cos * radius, z + sin * radius));
  }
  const nearCenter = builder.vertex(x0, y, z);
  const farCenter = builder.vertex(x1, y, z);
  for (let index = 0; index < segments; index += 1) {
    const next = (index + 1) % segments;
    builder.face(near[index]!, near[next]!, far[next]!, far[index]!);
    builder.face(nearCenter, near[next]!, near[index]!);
    builder.face(farCenter, far[index]!, far[next]!);
  }
}

type DomeOptions = {
  cx: number;
  cy: number;
  cz: number;
  radius: number;
  height: number;
  segments: number;
  rings: number;
};

function addDome(builder: ObjBuilder, name: string, options: DomeOptions) {
  const { cx, cy, cz, radius, height, segments, rings } = options;
  builder.group(name);
  const apex = builder.vertex(cx, cy + height, cz);
  const ringsOfVertices: number[][] = [];
  for (let ring = 1; ring <= rings; ring += 1) {
    const phi = (Math.PI / 2) * (ring / rings);
    const y = cy + height * Math.cos(phi);
    const ringRadius = radius * Math.sin(phi);
    const vertices: number[] = [];
    for (let index = 0; index < segments; index += 1) {
      const angle = (Math.PI * 2 * index) / segments;
      vertices.push(
        builder.vertex(cx + Math.cos(angle) * ringRadius, y, cz + Math.sin(angle) * ringRadius),
      );
    }
    ringsOfVertices.push(vertices);
  }
  const firstRing = ringsOfVertices[0]!;
  for (let index = 0; index < segments; index += 1) {
    const next = (index + 1) % segments;
    builder.face(apex, firstRing[next]!, firstRing[index]!);
  }
  for (let ring = 0; ring < ringsOfVertices.length - 1; ring += 1) {
    const upper = ringsOfVertices[ring]!;
    const lower = ringsOfVertices[ring + 1]!;
    for (let index = 0; index < segments; index += 1) {
      const next = (index + 1) % segments;
      builder.face(upper[index]!, upper[next]!, lower[next]!, lower[index]!);
    }
  }
}

type BoxOptions = {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
};

function addBox(builder: ObjBuilder, name: string, options: BoxOptions) {
  const { minX, maxX, minY, maxY, minZ, maxZ } = options;
  builder.group(name);
  const v0 = builder.vertex(minX, minY, minZ);
  const v1 = builder.vertex(maxX, minY, minZ);
  const v2 = builder.vertex(maxX, maxY, minZ);
  const v3 = builder.vertex(minX, maxY, minZ);
  const v4 = builder.vertex(minX, minY, maxZ);
  const v5 = builder.vertex(maxX, minY, maxZ);
  const v6 = builder.vertex(maxX, maxY, maxZ);
  const v7 = builder.vertex(minX, maxY, maxZ);
  builder.face(v4, v5, v6, v7);
  builder.face(v1, v0, v3, v2);
  builder.face(v1, v2, v6, v5);
  builder.face(v0, v4, v7, v3);
  builder.face(v3, v7, v6, v2);
  builder.face(v0, v1, v5, v4);
}

function buildSampleModel() {
  const builder = new ObjBuilder();

  addCylinderY(builder, '底座', {
    y0: 0,
    y1: 0.12,
    radius0: 1.16,
    radius1: 1.06,
    segments: 28,
  });
  addCylinderY(builder, '箱体', {
    y0: 0.12,
    y1: 1.46,
    radius0: 0.82,
    radius1: 0.7,
    segments: 28,
  });
  addBox(builder, '前障板', {
    minX: -0.34,
    maxX: 0.34,
    minY: 0.3,
    maxY: 0.8,
    minZ: 0.72,
    maxZ: 0.94,
  });
  addCylinderX(builder, '左单元', {
    x0: -1.32,
    x1: -0.7,
    y: 0.94,
    z: 0,
    radius: 0.34,
    segments: 20,
  });
  addCylinderX(builder, '右单元', {
    x0: 0.7,
    x1: 1.32,
    y: 0.94,
    z: 0,
    radius: 0.34,
    segments: 20,
  });
  addDome(builder, '顶盖', {
    cx: 0,
    cy: 1.46,
    cz: 0,
    radius: 0.72,
    height: 0.3,
    segments: 24,
    rings: 6,
  });
  addCylinderY(builder, '旋钮', {
    y0: 1.74,
    y1: 1.87,
    radius0: 0.24,
    radius1: 0.22,
    segments: 20,
  });

  return builder.finish();
}

export const SAMPLE_OBJ = buildSampleModel();
