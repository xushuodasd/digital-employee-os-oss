/**
 * Desktop shortcut grid math.
 *
 * Shortcuts live on a column-major grid that matches the Windows desktop
 * convention: fill a column top to bottom, then move to the next column.
 * Kept free of React so the placement rules can be unit tested.
 */

export const SHORTCUT_CELL_W = 72;
export const SHORTCUT_CELL_H = 72;
/** Upper bound accepted when restoring persisted positions. */
export const SHORTCUT_MAX_INDEX = 100;

export type ShortcutSpot = { col: number; row: number };
export type ShortcutSpots = Record<string, ShortcutSpot>;
export type ShortcutGrid = { columns: number; rows: number };

function normalizeGrid(grid: ShortcutGrid): ShortcutGrid {
  const columns = Number.isFinite(grid.columns) ? Math.floor(grid.columns) : 1;
  const rows = Number.isFinite(grid.rows) ? Math.floor(grid.rows) : 1;
  return { columns: Math.max(1, columns), rows: Math.max(1, rows) };
}

function cellKey(col: number, row: number): string {
  return `${col},${row}`;
}

function isSpotInGrid(spot: ShortcutSpot, grid: ShortcutGrid): boolean {
  return (
    Number.isInteger(spot.col) &&
    Number.isInteger(spot.row) &&
    spot.col >= 0 &&
    spot.row >= 0 &&
    spot.col < grid.columns &&
    spot.row < grid.rows
  );
}

/** Validates the persisted `shortcuts` map from localStorage. */
export function sanitizeShortcutSpots(value: unknown): ShortcutSpots {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  const spots: ShortcutSpots = {};
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!id || id.length > 200) continue;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const { col, row } = raw as { col?: unknown; row?: unknown };
    if (
      typeof col === 'number' &&
      Number.isInteger(col) &&
      col >= 0 &&
      col <= SHORTCUT_MAX_INDEX &&
      typeof row === 'number' &&
      Number.isInteger(row) &&
      row >= 0 &&
      row <= SHORTCUT_MAX_INDEX
    ) {
      spots[id] = { col, row };
    }
  }
  return spots;
}

/**
 * Assigns every app a unique cell.
 *
 * Saved positions win when they are inside the current grid and not already
 * taken; everything else falls back to the first free cell in column-major
 * order (top to bottom, then next column).
 */
export function resolveShortcutSpots(
  appIds: readonly string[],
  saved: ShortcutSpots,
  gridInput: ShortcutGrid,
): ShortcutSpots {
  const grid = normalizeGrid(gridInput);
  const taken = new Set<string>();
  const result: ShortcutSpots = {};

  for (const id of appIds) {
    if (result[id]) continue;
    const spot = saved[id];
    if (!spot || !isSpotInGrid(spot, grid)) continue;
    const key = cellKey(spot.col, spot.row);
    if (taken.has(key)) continue;
    result[id] = { col: spot.col, row: spot.row };
    taken.add(key);
  }

  let cursor = 0;
  for (const id of appIds) {
    if (result[id]) continue;
    let col = 0;
    let row = 0;
    for (;;) {
      col = Math.floor(cursor / grid.rows);
      row = cursor % grid.rows;
      cursor += 1;
      if (!taken.has(cellKey(col, row))) break;
    }
    result[id] = { col, row };
    taken.add(cellKey(col, row));
  }

  return result;
}

/** Clamps a grid cell to the current grid bounds. */
export function clampSpot(spot: ShortcutSpot, gridInput: ShortcutGrid): ShortcutSpot {
  const grid = normalizeGrid(gridInput);
  const col = Number.isFinite(spot.col) ? Math.floor(spot.col) : 0;
  const row = Number.isFinite(spot.row) ? Math.floor(spot.row) : 0;
  return {
    col: Math.min(grid.columns - 1, Math.max(0, col)),
    row: Math.min(grid.rows - 1, Math.max(0, row)),
  };
}

/** Converts a point inside the grid area to the cell that contains it. */
export function spotFromPoint(x: number, y: number, grid: ShortcutGrid): ShortcutSpot {
  return clampSpot(
    { col: Math.floor(x / SHORTCUT_CELL_W), row: Math.floor(y / SHORTCUT_CELL_H) },
    grid,
  );
}

/**
 * Returns the closest free cell to `target` (ties resolve to the topmost,
 * then leftmost cell). Falls back to the clamped target when the grid is full.
 */
export function nearestFreeSpot(
  target: ShortcutSpot,
  occupied: readonly ShortcutSpot[],
  gridInput: ShortcutGrid,
): ShortcutSpot {
  const grid = normalizeGrid(gridInput);
  const anchored = clampSpot(target, grid);
  const taken = new Set(
    occupied.filter((spot) => isSpotInGrid(spot, grid)).map((spot) => cellKey(spot.col, spot.row)),
  );
  if (!taken.has(cellKey(anchored.col, anchored.row))) {
    return anchored;
  }

  let best: ShortcutSpot | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let row = 0; row < grid.rows; row += 1) {
    for (let col = 0; col < grid.columns; col += 1) {
      if (taken.has(cellKey(col, row))) continue;
      const distance = (col - anchored.col) ** 2 + (row - anchored.row) ** 2;
      if (distance < bestDistance) {
        best = { col, row };
        bestDistance = distance;
      }
    }
  }
  return best ?? anchored;
}
