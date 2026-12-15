import { describe, expect, it } from 'vitest';
import { MAX_OBJ_CHARS, parseObj } from './obj';
import { SAMPLE_OBJ } from './sampleModel';

const groupedObj = [
  'v 0 0 0',
  'v 1 0 0',
  'v 1 1 0',
  'v 0 1 0',
  'v 0 0 1',
  'o 底板',
  'f 1 2 3 4',
  'g 顶盖',
  'f -5 -4 -1',
].join('\n');

describe('OBJ loader', () => {
  it('splits o/g groups, triangulates quads and resolves negative indices', () => {
    const model = parseObj(groupedObj);

    expect(model.groups.map((group) => group.name)).toEqual(['底板', '顶盖']);
    expect(model.groups.map((group) => group.triangleCount)).toEqual([2, 1]);
    expect(model.triangleCount).toBe(3);
    expect(model.vertexCount).toBe(5);
    expect(model.radius).toBeGreaterThan(0);
    expect(model.floorY).toBe(0);
    // Triangle soup: 3 vertices per triangle, 3 components per vertex.
    expect(model.groups[0]!.positions).toHaveLength(2 * 3 * 3);
    expect(model.groups[0]!.normals).toHaveLength(2 * 3 * 3);
    expect(model.groups[1]!.positions).toHaveLength(1 * 3 * 3);
    expect(model.groups[1]!.normals).toHaveLength(1 * 3 * 3);

    // `f 1 2 3 4` fans into (1, 2, 3) and (1, 3, 4), keeping the quad winding.
    expect(Array.from(model.groups[0]!.positions)).toEqual([
      0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0,
    ]);
    expect(Array.from(model.groups[0]!.normals)).toEqual([
      0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
    ]);
    // `f -5 -4 -1` resolves against the five declared vertices to 0, 1 and 4.
    expect(Array.from(model.groups[1]!.positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 0, 1]);
    expect(Array.from(model.groups[1]!.normals)).toEqual([0, -1, 0, 0, -1, 0, 0, -1, 0]);

    for (const group of model.groups) {
      for (let offset = 0; offset < group.normals.length; offset += 3) {
        const length = Math.hypot(
          group.normals[offset]!,
          group.normals[offset + 1]!,
          group.normals[offset + 2]!,
        );
        expect(length).toBeCloseTo(1, 5);
      }
    }
  });

  it('reports the exact line for an out-of-range face vertex', () => {
    expect(() => parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9')).toThrow(
      /第 4 行：面顶点索引 9 超出/,
    );
  });

  it('rejects unsupported primitives and empty geometry with actionable messages', () => {
    expect(() => parseObj('v 0 0 0\nv 1 0 0\nl 1 2')).toThrow(/第 3 行：不支持线或点图元/);
    expect(() => parseObj('v 0 0 0\nv 1 0 0\nv 2 0 0\nf 1 2 3')).toThrow(/没有可显示的面/);
    expect(() => parseObj('')).toThrow(/模型文本为空/);
    expect(() => parseObj('#'.repeat(MAX_OBJ_CHARS + 1))).toThrow(/不能超过 93 KB/);
  });

  it('parses the built-in speaker into independent named parts', () => {
    const model = parseObj(SAMPLE_OBJ);
    expect(model.groups.map((group) => group.name)).toEqual([
      '底座',
      '箱体',
      '前障板',
      '左单元',
      '右单元',
      '顶盖',
      '旋钮',
    ]);
    expect(model.groups.map((group) => group.triangleCount)).toEqual([
      112, 112, 12, 80, 80, 264, 80,
    ]);
    expect(model.groups.map((group) => group.positions.length)).toEqual([
      1008, 1008, 108, 720, 720, 2376, 720,
    ]);
    expect(model.triangleCount).toBe(740);
    expect(model.vertexCount).toBe(395);
    expect(model.groups.every((group) => group.triangleCount > 0)).toBe(true);
    expect(new Set(model.groups.map((group) => group.center.x)).size).toBeGreaterThan(1);
  });
});
