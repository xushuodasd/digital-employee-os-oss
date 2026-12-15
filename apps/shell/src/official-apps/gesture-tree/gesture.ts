/**
 * Local-only hand tracking. Frames arrive from a downscaled canvas that mirrors
 * the camera preview; they are analysed in memory and never persisted or sent.
 */

export type FrameData = {
  width: number;
  height: number;
  /** RGBA bytes, laid out as in ImageData. */
  data: ArrayLike<number>;
};

export type GesturePoint = {
  /** Normalized hand centroid, 0 at the left edge and 1 at the right edge. */
  x: number;
  /** Normalized hand centroid, 0 at the top edge and 1 at the bottom edge. */
  y: number;
  /** Share of sampled pixels that matched the hand tone. */
  coverage: number;
};

// A small hand at webcam distance still covers more than this share of the frame.
const MIN_COVERAGE = 0.012;

function isHandTone(red: number, green: number, blue: number, alpha: number) {
  if (alpha < 64) return false;
  // YCbCr skin envelope rather than a narrow RGB rule, so a wider range of
  // skin tones in ordinary indoor light can drive the cursor.
  const luminance = 0.299 * red + 0.587 * green + 0.114 * blue;
  const chromaBlue = 128 - 0.168736 * red - 0.331264 * green + 0.5 * blue;
  const chromaRed = 128 + 0.5 * red - 0.418688 * green - 0.081312 * blue;
  return (
    luminance >= 45 &&
    luminance <= 235 &&
    chromaBlue >= 77 &&
    chromaBlue <= 137 &&
    chromaRed >= 133 &&
    chromaRed <= 180
  );
}

/**
 * Deterministic tone-based centroid. Synthetic frames with a warm-toned patch
 * produce the same coordinates as the live camera pipeline.
 */
export function locateHand(frame: FrameData): GesturePoint | null {
  const { width, height, data } = frame;
  if (width <= 0 || height <= 0) return null;
  let count = 0;
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      const red = data[index] ?? 0;
      const green = data[index + 1] ?? 0;
      const blue = data[index + 2] ?? 0;
      const alpha = data[index + 3] ?? 0;
      if (!isHandTone(red, green, blue, alpha)) continue;
      count += 1;
      sumX += x + 0.5;
      sumY += y + 0.5;
    }
  }
  const coverage = count / (width * height);
  if (coverage < MIN_COVERAGE) return null;
  return { x: sumX / count / width, y: sumY / count / height, coverage };
}

export type DwellOptions = {
  radius?: number;
  durationMs?: number;
  cooldownMs?: number;
};

/**
 * Fires once after the hand stays within a small radius for the dwell time.
 * Movement restarts the dwell; the cooldown prevents duplicate placements.
 */
export class DwellDetector {
  readonly radius: number;
  readonly durationMs: number;
  readonly cooldownMs: number;
  private anchor: { x: number; y: number } | null = null;
  private anchorAt = 0;
  private cooldownUntil = 0;
  private currentProgress = 0;

  constructor(options: DwellOptions = {}) {
    this.radius = options.radius ?? 0.07;
    this.durationMs = options.durationMs ?? 900;
    this.cooldownMs = options.cooldownMs ?? 1400;
  }

  get progress() {
    return this.currentProgress;
  }

  reset() {
    this.anchor = null;
    this.currentProgress = 0;
  }

  sample(point: { x: number; y: number }, now: number): boolean {
    if (now < this.cooldownUntil) {
      this.anchor = null;
      this.currentProgress = 0;
      return false;
    }
    if (!this.anchor) {
      this.anchor = { x: point.x, y: point.y };
      this.anchorAt = now;
      this.currentProgress = 0;
      return false;
    }
    if (Math.hypot(point.x - this.anchor.x, point.y - this.anchor.y) > this.radius) {
      this.anchor = { x: point.x, y: point.y };
      this.anchorAt = now;
      this.currentProgress = 0;
      return false;
    }
    const elapsed = now - this.anchorAt;
    if (elapsed >= this.durationMs) {
      this.cooldownUntil = now + this.cooldownMs;
      this.anchor = null;
      this.currentProgress = 0;
      return true;
    }
    this.currentProgress = Math.min(1, Math.max(0, elapsed / this.durationMs));
    return false;
  }
}
