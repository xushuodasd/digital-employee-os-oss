import { describe, expect, it } from 'vitest';
import {
  decorationAt,
  decodeTreeLayout,
  defaultLayout,
  frameToTree,
  INITIAL_CURSOR,
  insideTree,
  MAX_DECORATIONS,
  reviewLayout,
  type Decoration,
  type TreeLayout,
} from './tree';
import { treeDocument, treeFileName } from './treeDocument';

const decoration = (overrides: Partial<Decoration> = {}): Decoration => ({
  id: 'ornament-1',
  kind: 'bauble',
  x: 500,
  y: 500,
  ...overrides,
});

describe('tree geometry', () => {
  it('accepts the tree tiers and rejects the surrounding night sky', () => {
    expect(insideTree(INITIAL_CURSOR)).toBe(true);
    expect(insideTree({ x: 0.5, y: 0.1 })).toBe(true);
    expect(insideTree({ x: 0.05, y: 0.05 })).toBe(false);
    expect(insideTree({ x: 0.5, y: 0.9 })).toBe(false);
    expect(insideTree({ x: 0.1, y: 0.75 })).toBe(false);
    expect(insideTree({ x: -0.1, y: 0.5 })).toBe(false);
  });

  it('maps the camera frame onto the tree with clamping at the edges', () => {
    expect(frameToTree({ x: 0.5, y: 0.5 })).toEqual({ x: 0.5, y: 0.5 });
    expect(frameToTree({ x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    expect(frameToTree({ x: 1, y: 1 })).toEqual({ x: 1, y: 1 });
  });

  it('finds the topmost decoration under a point and ignores distant ones', () => {
    const items = [decoration({ id: 'lower' }), decoration({ id: 'upper', x: 505 })];
    expect(decorationAt(items, { x: 0.503, y: 0.5 })?.id).toBe('upper');
    expect(decorationAt(items, { x: 0.2, y: 0.5 })).toBeNull();
  });
});

describe('layout decoding', () => {
  it('starts a new tree from an empty record and round-trips a valid layout', () => {
    expect(decodeTreeLayout({})).toEqual(defaultLayout());
    const layout: TreeLayout = {
      version: 1,
      name: '冬夜',
      items: [decoration({ kind: 'star', x: 500, y: 120 })],
    };
    expect(decodeTreeLayout(layout)).toEqual(layout);
    expect(decodeTreeLayout({ ...layout, items: [] })).toEqual({ ...layout, items: [] });
  });

  it('rejects unsupported versions, duplicate ids, bad kinds and out-of-range coordinates', () => {
    const good = { version: 1, name: '树', items: [decoration()] };
    expect(() => decodeTreeLayout({ ...good, version: 2 })).toThrow('无法读取此版本');
    expect(() => decodeTreeLayout({ ...good, items: [decoration(), decoration()] })).toThrow(
      '无法读取此版本',
    );
    expect(() =>
      decodeTreeLayout({ ...good, items: [decoration({ kind: 'pumpkin' as never })] }),
    ).toThrow('无法读取此版本');
    expect(() => decodeTreeLayout({ ...good, items: [decoration({ x: 1001 })] })).toThrow(
      '无法读取此版本',
    );
    expect(() =>
      decodeTreeLayout({
        ...good,
        items: Array.from({ length: MAX_DECORATIONS + 1 }, (_, index) =>
          decoration({ id: `id-${index}` }),
        ),
      }),
    ).toThrow('无法读取此版本');
  });

  it('validates the exact saved payload with the decoder and surfaces its message', () => {
    const blank = reviewLayout({ name: '  ', items: [decoration()] });
    expect(blank.error).toBe('请输入布局名称。');

    const valid = reviewLayout({ name: '  我的树  ', items: [decoration()] });
    expect(valid.error).toBeNull();
    expect(valid.layout.name).toBe('我的树');

    const invalid = reviewLayout({ name: '树', items: [decoration({ x: 1200 })] });
    expect(invalid.error).toBe('无法读取此版本的圣诞树布局，请重新加载。');
  });
});

describe('SVG export', () => {
  it('escapes the layout name and includes every saved decoration', () => {
    const source = treeDocument({
      version: 1,
      name: '<冬夜> & 灯',
      items: [
        decoration({ id: 'star-1', kind: 'star' }),
        decoration({ id: 'gift-1', kind: 'gift' }),
      ],
    });
    expect(source).toContain('&lt;冬夜&gt; &amp; 灯');
    expect(source).toContain('data-kind="star"');
    expect(source).toContain('data-kind="gift"');
    expect(source).toContain('data-decoration="star-1"');
    expect(source).not.toContain('<冬夜>');
    expect(treeFileName('<冬夜>/树?')).toBe('圣诞树-_冬夜__树_.svg');
  });
});
