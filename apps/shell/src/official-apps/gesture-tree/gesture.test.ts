import { describe, expect, it } from 'vitest';
import { DwellDetector, locateHand, type FrameData } from './gesture';

type Patch = { x: number; y: number; w: number; h: number; tone?: [number, number, number] };

function syntheticFrame(width: number, height: number, patches: Patch[]): FrameData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < data.length; index += 4) {
    data[index] = 12;
    data[index + 1] = 22;
    data[index + 2] = 20;
    data[index + 3] = 255;
  }
  for (const patch of patches) {
    const [red, green, blue] = patch.tone ?? [198, 140, 120];
    for (let y = patch.y; y < patch.y + patch.h; y += 1) {
      for (let x = patch.x; x < patch.x + patch.w; x += 1) {
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const index = (y * width + x) * 4;
        data[index] = red;
        data[index + 1] = green;
        data[index + 2] = blue;
        data[index + 3] = 255;
      }
    }
  }
  return { width, height, data };
}

describe('locateHand', () => {
  it('returns deterministic coordinates for a warm-toned synthetic hand patch', () => {
    const point = locateHand(syntheticFrame(80, 60, [{ x: 30, y: 15, w: 10, h: 10 }]));
    expect(point).not.toBeNull();
    expect(point!.x).toBeCloseTo(35 / 80, 5);
    expect(point!.y).toBeCloseTo(20 / 60, 5);
    expect(point!.coverage).toBeCloseTo(100 / 4800, 5);

    const darker = locateHand(
      syntheticFrame(80, 60, [{ x: 30, y: 15, w: 10, h: 10, tone: [120, 80, 60] }]),
    );
    expect(darker).not.toBeNull();
    expect(darker!.x).toBeCloseTo(point!.x, 5);
  });

  it('follows the patch with the same classifier for a moved hand', () => {
    const first = locateHand(syntheticFrame(80, 60, [{ x: 12, y: 14, w: 12, h: 12 }]));
    const second = locateHand(syntheticFrame(80, 60, [{ x: 48, y: 14, w: 12, h: 12 }]));
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(second!.x).toBeGreaterThan(first!.x + 0.3);
    expect(second!.y).toBeCloseTo(first!.y, 5);
  });

  it('ignores a dark frame and isolated noise below the coverage floor', () => {
    expect(locateHand(syntheticFrame(80, 60, []))).toBeNull();
    expect(locateHand(syntheticFrame(80, 60, [{ x: 5, y: 5, w: 2, h: 2 }]))).toBeNull();
    expect(
      locateHand(syntheticFrame(80, 60, [{ x: 5, y: 5, w: 10, h: 10, tone: [120, 120, 120] }])),
    ).toBeNull();
  });
});

describe('DwellDetector', () => {
  it('fires after a steady dwell, restarts on movement, and respects its cooldown', () => {
    const dwell = new DwellDetector({ radius: 0.05, durationMs: 1000, cooldownMs: 500 });
    expect(dwell.sample({ x: 0.5, y: 0.5 }, 0)).toBe(false);
    expect(dwell.sample({ x: 0.5, y: 0.5 }, 500)).toBe(false);
    expect(dwell.progress).toBeCloseTo(0.5, 5);

    expect(dwell.sample({ x: 0.62, y: 0.5 }, 700)).toBe(false);
    expect(dwell.progress).toBe(0);
    expect(dwell.sample({ x: 0.62, y: 0.5 }, 1699)).toBe(false);
    expect(dwell.progress).toBeCloseTo(0.999, 5);
    expect(dwell.sample({ x: 0.62, y: 0.5 }, 1700)).toBe(true);
    expect(dwell.progress).toBe(0);

    expect(dwell.sample({ x: 0.62, y: 0.5 }, 1900)).toBe(false);
    expect(dwell.sample({ x: 0.62, y: 0.5 }, 2200)).toBe(false);
    expect(dwell.sample({ x: 0.62, y: 0.5 }, 3200)).toBe(true);
  });
});
