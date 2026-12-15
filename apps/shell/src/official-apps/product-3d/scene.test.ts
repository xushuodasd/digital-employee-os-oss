import { describe, expect, it } from 'vitest';
import { explodeOffset, frameAt } from './motion';
import {
  MAX_KEYFRAMES,
  decodeScene,
  encodeScene,
  sampleScene,
  upsertKeyframe,
  type Keyframe,
} from './scene';

describe('scene payloads', () => {
  it('round-trips the sample scene through the same persisted decoder', () => {
    const scene = sampleScene();
    expect(decodeScene(encodeScene(scene))).toEqual(scene);
    expect(decodeScene({})).toEqual(scene);
  });

  it('rejects unsupported versions, invalid frames and unsorted keyframes', () => {
    const encoded = encodeScene(sampleScene());
    expect(() => decodeScene({ ...encoded, version: 2 })).toThrow(/无法读取此版本/);
    expect(() => decodeScene({ ...encoded, explode: 1.4 })).toThrow(/爆炸程度/);
    expect(() => decodeScene({ ...encoded, duration: 0 })).toThrow(/序列时长/);
    expect(() =>
      decodeScene({
        ...encoded,
        keyframes: [
          { time: 2, explode: 0, yaw: 0, pitch: 0, distance: 3 },
          { time: 1, explode: 0, yaw: 0, pitch: 0, distance: 3 },
        ],
      }),
    ).toThrow(/顺序递增/);
  });

  it('rejects a saved OBJ whose source no longer parses', () => {
    const encoded = encodeScene(sampleScene());
    expect(() =>
      decodeScene({ ...encoded, modelSource: 'o 坏件\nv 0 0 0\nv 1 0 0\nf 1 2 9' }),
    ).toThrow(/已保存的模型无法解析：第 4 行/);
    expect(() => decodeScene({ ...encoded, modelSource: '', modelName: '孤立模型' })).toThrow(
      /模型来源缺失/,
    );
  });

  it('adds, replaces and caps keyframes deterministically', () => {
    const sample = sampleScene().keyframes;
    const replaced = upsertKeyframe(sample, {
      time: 1.8,
      explode: 0.9,
      yaw: 0,
      pitch: 0,
      distance: 3,
    });
    expect(replaced).toHaveLength(sample.length);
    expect(replaced.find((frame) => Math.abs(frame.time - 1.8) < 0.01)?.explode).toBeCloseTo(0.9);

    const added = upsertKeyframe(sample, {
      time: 2.55,
      explode: 0.3,
      yaw: 10,
      pitch: 20,
      distance: 3.5,
    });
    expect(added.map((frame) => frame.time)).toEqual([0, 1.8, 2.6, 4.2, 6]);

    const full: Keyframe[] = Array.from({ length: MAX_KEYFRAMES }, (_, index) => ({
      time: index,
      explode: 0,
      yaw: 0,
      pitch: 0,
      distance: 3,
    }));
    expect(upsertKeyframe(full, { time: 5.5, explode: 1, yaw: 0, pitch: 0, distance: 3 })).toBe(
      full,
    );
  });
});

describe('sequence motion', () => {
  const keys: Keyframe[] = [
    { time: 0, explode: 0, yaw: 170, pitch: 0, distance: 2 },
    { time: 10, explode: 1, yaw: -170, pitch: 10, distance: 4 },
  ];

  it('eases between keyframes and takes the shortest orbit direction', () => {
    expect(frameAt(keys, 0)).toEqual({
      explode: 0,
      view: { yaw: 170, pitch: 0, distance: 2 },
    });
    const middle = frameAt(keys, 5);
    expect(middle).not.toBeNull();
    expect(middle!.explode).toBeCloseTo(0.5, 5);
    expect(middle!.view.yaw).toBeCloseTo(180, 5);
    expect(middle!.view.pitch).toBeCloseTo(5, 5);
    expect(middle!.view.distance).toBeCloseTo(3, 5);
    expect(frameAt(keys, -4)?.explode).toBe(0);
    expect(frameAt(keys, 99)?.explode).toBe(1);
    expect(frameAt([], 1)).toBeNull();
  });

  it('pushes independent groups outward and stays still at zero explosion', () => {
    const center = { x: 0, y: 0, z: 0 };
    expect(explodeOffset({ x: 2, y: 0, z: 0 }, center, 1, 1, 0).x).toBeCloseTo(1.15, 5);
    expect(explodeOffset({ x: -2, y: 0, z: 0 }, center, 1, 1, 1).x).toBeCloseTo(-1.15, 5);
    expect(explodeOffset({ x: 2, y: 0, z: 0 }, center, 1, 0, 0).x).toBeCloseTo(0, 5);
    const fallback = explodeOffset(center, center, 1, 1, 2);
    expect(Math.hypot(fallback.x, fallback.y, fallback.z)).toBeCloseTo(1.15, 5);
  });
});
