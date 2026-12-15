import { newId } from '../../shell/id';

export const MAX_LAYOUT_NAME = 40;
export const MAX_DECORATIONS = 36;
export const TREE_WIDTH = 420;
export const TREE_HEIGHT = 560;

export const INITIAL_CURSOR = { x: 0.5, y: 0.6 } as const;

export const DECORATION_KINDS = [
  'bauble',
  'bell',
  'candy',
  'snowflake',
  'star',
  'gift',
  'light',
] as const;

export type DecorationKind = (typeof DECORATION_KINDS)[number];

export const DECORATION_LABELS: Record<DecorationKind, string> = {
  bauble: '彩球',
  bell: '铃铛',
  candy: '拐杖糖',
  snowflake: '雪花',
  star: '星星',
  gift: '礼物',
  light: '彩灯',
};

export type Decoration = {
  id: string;
  kind: DecorationKind;
  /** Horizontal position in per-mille of the tree viewBox. */
  x: number;
  /** Vertical position in per-mille of the tree viewBox. */
  y: number;
};

export type TreeLayout = {
  version: 1;
  name: string;
  items: Decoration[];
};

export type LayoutDraft = {
  name: string;
  items: Decoration[];
};

export type NormalizedPoint = { x: number; y: number };

export type TreeTier = Readonly<
  [readonly [number, number], readonly [number, number], readonly [number, number]]
>;

// Three original evergreen tiers, expressed as normalized viewBox coordinates.
export const TREE_TIERS: readonly TreeTier[] = [
  [
    [0.5, 0.085],
    [0.397, 0.322],
    [0.603, 0.322],
  ],
  [
    [0.5, 0.253],
    [0.324, 0.54],
    [0.676, 0.54],
  ],
  [
    [0.5, 0.455],
    [0.238, 0.786],
    [0.762, 0.786],
  ],
];

const BAUBLE_COLORS = ['#d9646d', '#e3b957', '#62a9d8', '#6fc4a1'] as const;

function clamp01(value: number) {
  return Math.min(1, Math.max(0, value));
}

export function clampPoint(point: NormalizedPoint): NormalizedPoint {
  return { x: clamp01(point.x), y: clamp01(point.y) };
}

export function clampCursor(point: NormalizedPoint): NormalizedPoint {
  return {
    x: Math.min(0.96, Math.max(0.04, point.x)),
    y: Math.min(0.96, Math.max(0.04, point.y)),
  };
}

function pointInTriangle(
  px: number,
  py: number,
  a: readonly [number, number],
  b: readonly [number, number],
  c: readonly [number, number],
) {
  const d1 = (px - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (py - b[1]);
  const d2 = (px - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (py - c[1]);
  const d3 = (px - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (py - a[1]);
  const hasNegative = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPositive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNegative && hasPositive);
}

export function insideTree(point: NormalizedPoint): boolean {
  if (point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) return false;
  return TREE_TIERS.some((tier) => pointInTriangle(point.x, point.y, tier[0], tier[1], tier[2]));
}

export function treeTierPoints(tier: TreeTier): string {
  return tier
    .map(([x, y]) => `${(x * TREE_WIDTH).toFixed(1)},${(y * TREE_HEIGHT).toFixed(1)}`)
    .join(' ');
}

/** Maps the camera frame (mirrored preview) onto the tree viewBox with a small margin. */
export function frameToTree(point: NormalizedPoint): NormalizedPoint {
  return {
    x: clamp01((point.x - 0.15) / 0.7),
    y: clamp01((point.y - 0.1) / 0.8),
  };
}

export function decorationAt(
  items: readonly Decoration[],
  point: NormalizedPoint,
  radiusPx = 22,
): Decoration | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (!item) continue;
    const dx = (item.x / 1000 - point.x) * TREE_WIDTH;
    const dy = (item.y / 1000 - point.y) * TREE_HEIGHT;
    if (Math.hypot(dx, dy) <= radiusPx) return item;
  }
  return null;
}

export function newDecoration(kind: DecorationKind, point: NormalizedPoint): Decoration {
  const clamped = clampPoint(point);
  return {
    id: newId(),
    kind,
    x: Math.round(clamped.x * 1000),
    y: Math.round(clamped.y * 1000),
  };
}

export function baubleColor(decoration: Decoration): string {
  if (decoration.kind !== 'bauble') return '#e3b957';
  let hash = 0;
  for (const character of decoration.id) {
    hash = (hash * 31 + (character.codePointAt(0) ?? 0)) % 997;
  }
  return BAUBLE_COLORS[hash % BAUBLE_COLORS.length] ?? BAUBLE_COLORS[0];
}

export function defaultLayout(): TreeLayout {
  return { version: 1, name: '我的圣诞树', items: [] };
}

function isKind(value: string): value is DecorationKind {
  return (DECORATION_KINDS as readonly string[]).includes(value);
}

function isDecoration(value: unknown): value is Decoration {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Partial<Decoration>;
  return (
    typeof item.id === 'string' &&
    item.id.length > 0 &&
    item.id.length <= 60 &&
    typeof item.kind === 'string' &&
    isKind(item.kind) &&
    typeof item.x === 'number' &&
    Number.isSafeInteger(item.x) &&
    item.x >= 0 &&
    item.x <= 1000 &&
    typeof item.y === 'number' &&
    Number.isSafeInteger(item.y) &&
    item.y >= 0 &&
    item.y <= 1000
  );
}

export function decodeTreeLayout(data: Record<string, unknown>): TreeLayout {
  if (!Object.keys(data).length) return defaultLayout();
  const { version, name, items } = data;
  if (
    version !== 1 ||
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > MAX_LAYOUT_NAME ||
    !Array.isArray(items) ||
    items.length > MAX_DECORATIONS ||
    !items.every(isDecoration) ||
    new Set(items.map((item) => item.id)).size !== items.length
  ) {
    throw new Error('无法读取此版本的圣诞树布局，请重新加载。');
  }
  return {
    version: 1,
    name,
    items: items.map(({ id, kind, x, y }) => ({ id, kind, x, y })),
  };
}

/**
 * Produces the exact payload sent to the server and runs it through the same
 * decoder, so an invalid layout can never be persisted or exported.
 */
export function reviewLayout(draft: LayoutDraft): { layout: TreeLayout; error: string | null } {
  const name = draft.name.trim();
  const layout: TreeLayout = {
    version: 1,
    name,
    items: draft.items.map(({ id, kind, x, y }) => ({ id, kind, x, y })),
  };
  if (!name) return { layout, error: '请输入布局名称。' };
  if (name.length > MAX_LAYOUT_NAME) {
    return { layout, error: `布局名称不能超过 ${MAX_LAYOUT_NAME} 个字符。` };
  }
  if (layout.items.length > MAX_DECORATIONS) {
    return { layout, error: `最多可放置 ${MAX_DECORATIONS} 件挂饰。` };
  }
  try {
    return { layout: decodeTreeLayout(layout as unknown as Record<string, unknown>), error: null };
  } catch (error) {
    return { layout, error: error instanceof Error ? error.message : '布局数据无效。' };
  }
}
