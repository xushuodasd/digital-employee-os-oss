import { describe, expect, it } from 'vitest';
import {
  clampSpot,
  nearestFreeSpot,
  resolveShortcutSpots,
  sanitizeShortcutSpots,
  spotFromPoint,
  type ShortcutGrid,
} from './shortcutLayout';

const grid = { columns: 2, rows: 2 };

describe('resolveShortcutSpots', () => {
  it('fills default spots column-first', () => {
    expect(resolveShortcutSpots(['a', 'b', 'c'], {}, grid)).toEqual({
      a: { col: 0, row: 0 },
      b: { col: 0, row: 1 },
      c: { col: 1, row: 0 },
    });
  });

  it('places saved spots before filling the remaining cells', () => {
    expect(resolveShortcutSpots(['a', 'b'], { b: { col: 1, row: 1 } }, grid)).toEqual({
      a: { col: 0, row: 0 },
      b: { col: 1, row: 1 },
    });
  });

  it('moves the later of two conflicting saved spots to a free cell', () => {
    expect(
      resolveShortcutSpots(['a', 'b'], { a: { col: 0, row: 0 }, b: { col: 0, row: 0 } }, grid),
    ).toEqual({
      a: { col: 0, row: 0 },
      b: { col: 0, row: 1 },
    });
  });

  it('falls back when a saved spot is outside the current grid', () => {
    expect(resolveShortcutSpots(['a', 'b'], { a: { col: 5, row: 5 } }, grid)).toEqual({
      a: { col: 0, row: 0 },
      b: { col: 0, row: 1 },
    });
  });

  it('moves a default assignment off a cell claimed by a saved spot', () => {
    expect(resolveShortcutSpots(['a', 'b'], { b: { col: 0, row: 0 } }, grid)).toEqual({
      a: { col: 0, row: 1 },
      b: { col: 0, row: 0 },
    });
  });

  it('returns an empty map for an empty app list', () => {
    expect(resolveShortcutSpots([], {}, grid)).toEqual({});
  });

  it('assigns duplicates in appIds once and keeps the first saved spot', () => {
    expect(resolveShortcutSpots(['a', 'a', 'b'], {}, grid)).toEqual({
      a: { col: 0, row: 0 },
      b: { col: 0, row: 1 },
    });
    expect(resolveShortcutSpots(['a', 'a'], { a: { col: 1, row: 1 } }, grid)).toEqual({
      a: { col: 1, row: 1 },
    });
  });

  it('keeps assigning cells deterministically when the grid is full', () => {
    const apps = ['a', 'b', 'c', 'd', 'e', 'f'];
    const expected = {
      a: { col: 0, row: 0 },
      b: { col: 0, row: 1 },
      c: { col: 1, row: 0 },
      d: { col: 1, row: 1 },
      e: { col: 2, row: 0 },
      f: { col: 2, row: 1 },
    };
    expect(resolveShortcutSpots(apps, {}, grid)).toEqual(expected);
    expect(resolveShortcutSpots(apps, {}, grid)).toEqual(expected);
  });

  it('normalizes non-positive, fractional, NaN and infinite grid dimensions', () => {
    // Non-positive dimensions clamp to a single row and column; overflow still gets cells.
    expect(resolveShortcutSpots(['a', 'b'], {}, { columns: 0, rows: -3 })).toEqual({
      a: { col: 0, row: 0 },
      b: { col: 1, row: 0 },
    });
    // Fractional dimensions floor before placement.
    expect(resolveShortcutSpots(['a'], {}, { columns: 2.9, rows: 3.2 })).toEqual({
      a: { col: 0, row: 0 },
    });
    expect(clampSpot({ col: 5, row: 5 }, { columns: 2.9, rows: 3.9 })).toEqual({
      col: 1,
      row: 2,
    });
    // Non-finite dimensions fall back to a single cell.
    expect(clampSpot({ col: 1, row: 1 }, { columns: Number.NaN, rows: Infinity })).toEqual({
      col: 0,
      row: 0,
    });
    expect(spotFromPoint(80, 80, { columns: -1, rows: 0 })).toEqual({ col: 0, row: 0 });
  });
});

describe('clampSpot', () => {
  it('floors fractional coordinates', () => {
    expect(clampSpot({ col: 1.7, row: 2.2 }, { columns: 4, rows: 4 })).toEqual({
      col: 1,
      row: 2,
    });
  });

  it('clamps negative coordinates to zero', () => {
    expect(clampSpot({ col: -1.7, row: -2.2 }, { columns: 4, rows: 4 })).toEqual({
      col: 0,
      row: 0,
    });
  });

  it('maps non-finite coordinates to zero', () => {
    expect(clampSpot({ col: Number.NaN, row: Infinity }, { columns: 4, rows: 4 })).toEqual({
      col: 0,
      row: 0,
    });
    expect(clampSpot({ col: -Infinity, row: Number.NaN }, { columns: 4, rows: 4 })).toEqual({
      col: 0,
      row: 0,
    });
  });

  it('clamps coordinates beyond the grid to the last cell', () => {
    expect(clampSpot({ col: 99, row: 99 }, { columns: 4, rows: 4 })).toEqual({
      col: 3,
      row: 3,
    });
  });
});

describe('nearestFreeSpot', () => {
  it('returns the target when it is free', () => {
    expect(nearestFreeSpot({ col: 1, row: 0 }, [], grid)).toEqual({ col: 1, row: 0 });
  });

  it('picks the closest free cell when the target is occupied', () => {
    expect(nearestFreeSpot({ col: 0, row: 0 }, [{ col: 0, row: 0 }], grid)).toEqual({
      col: 1,
      row: 0,
    });
  });

  it('clamps targets outside the grid', () => {
    expect(nearestFreeSpot({ col: 9, row: 9 }, [{ col: 1, row: 1 }], grid)).toEqual({
      col: 1,
      row: 0,
    });
  });

  it('resolves equidistant candidates to the topmost, then leftmost cell', () => {
    // (1,0), (2,1) and (1,2) are all distance 1 from the occupied target.
    expect(
      nearestFreeSpot(
        { col: 1, row: 1 },
        [
          { col: 1, row: 1 },
          { col: 0, row: 0 },
          { col: 0, row: 1 },
          { col: 0, row: 2 },
        ],
        { columns: 3, rows: 3 },
      ),
    ).toEqual({ col: 1, row: 0 });
  });

  it('falls back to the clamped target when the grid is full', () => {
    const full = [
      { col: 0, row: 0 },
      { col: 1, row: 0 },
      { col: 0, row: 1 },
      { col: 1, row: 1 },
    ];
    expect(nearestFreeSpot({ col: 1, row: 0 }, full, grid)).toEqual({ col: 1, row: 0 });
    expect(nearestFreeSpot({ col: 9, row: 9 }, full, grid)).toEqual({ col: 1, row: 1 });
  });

  it('ignores occupied spots outside the grid', () => {
    expect(
      nearestFreeSpot(
        { col: 0, row: 0 },
        [
          { col: 9, row: 9 },
          { col: -1, row: 0 },
        ],
        grid,
      ),
    ).toEqual({ col: 0, row: 0 });
  });
});

describe('spotFromPoint', () => {
  it('maps a dropped icon center to a bounded cell', () => {
    expect(spotFromPoint(0, 0, grid)).toEqual({ col: 0, row: 0 });
    expect(spotFromPoint(100, 100, grid)).toEqual({ col: 1, row: 1 });
    expect(spotFromPoint(500, 500, grid)).toEqual({ col: 1, row: 1 });
  });

  it('treats 72px boundaries as the start of the next cell', () => {
    const wide: ShortcutGrid = { columns: 4, rows: 4 };
    expect(spotFromPoint(71, 71, wide)).toEqual({ col: 0, row: 0 });
    expect(spotFromPoint(72, 72, wide)).toEqual({ col: 1, row: 1 });
    expect(spotFromPoint(143, 143, wide)).toEqual({ col: 1, row: 1 });
    expect(spotFromPoint(144, 144, wide)).toEqual({ col: 2, row: 2 });
  });

  it('clamps negative points to the first cell', () => {
    expect(spotFromPoint(-1, -1, { columns: 4, rows: 4 })).toEqual({ col: 0, row: 0 });
  });
});

describe('sanitizeShortcutSpots', () => {
  it('keeps valid spots and drops malformed input', () => {
    expect(
      sanitizeShortcutSpots({
        'app-store': { col: 2, row: 3 },
        bad: { col: -1, row: 0 },
        fraction: { col: 1.5, row: 0 },
        string: { col: '1', row: 0 },
        missing: null,
      }),
    ).toEqual({ 'app-store': { col: 2, row: 3 } });
    expect(sanitizeShortcutSpots(null)).toEqual({});
    expect(sanitizeShortcutSpots([{ col: 0, row: 0 }])).toEqual({});
  });

  it('rejects non-object inputs without throwing', () => {
    expect(sanitizeShortcutSpots(undefined)).toEqual({});
    expect(sanitizeShortcutSpots('shortcuts')).toEqual({});
    expect(sanitizeShortcutSpots(42)).toEqual({});
    expect(sanitizeShortcutSpots([])).toEqual({});
  });

  it('drops null, array, fractional, negative, non-number and out-of-range entries', () => {
    expect(
      sanitizeShortcutSpots({
        ok: { col: 0, row: 0 },
        nullEntry: null,
        arrayEntry: [{ col: 0, row: 0 }],
        negative: { col: -1, row: 0 },
        negativeRow: { col: 0, row: -1 },
        fractional: { col: 0.5, row: 0 },
        fractionalRow: { col: 0, row: 2.5 },
        string: { col: '1', row: 0 },
        missingRow: { col: 1 },
        nan: { col: Number.NaN, row: 0 },
        infinite: { col: 0, row: Infinity },
        overMax: { col: 101, row: 0 },
        overMaxRow: { col: 0, row: 101 },
      }),
    ).toEqual({ ok: { col: 0, row: 0 } });
  });

  it('drops empty ids and ids longer than 200 characters', () => {
    expect(sanitizeShortcutSpots({ '': { col: 0, row: 0 } })).toEqual({});
    expect(sanitizeShortcutSpots({ ['a'.repeat(201)]: { col: 0, row: 0 } })).toEqual({});
  });

  it('accepts exactly the maximum index and a 200-character id', () => {
    const id = 'a'.repeat(200);
    expect(sanitizeShortcutSpots({ [id]: { col: 100, row: 100 } })).toEqual({
      [id]: { col: 100, row: 100 },
    });
  });
});
