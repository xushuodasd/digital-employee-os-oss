export const BOARD_SIZE = 8;
export const BOARD_CELLS = BOARD_SIZE * BOARD_SIZE;
export const PEA_TYPES = 5;
export const GOAL_SCORE = 1200;
export const MOVE_LIMIT = 24;
export const SCORE_PER_PEA = 25;
export const MAX_BEST_SCORES = 5;
export const DEFAULT_SEED = 20_261_204;

const MAX_SCORE = 100_000_000;
const MAX_MOVE_LIMIT = 99;
const MAX_GOAL = 1_000_000;
const MAX_CASCADES = 12;

export type GameStatus = 'playing' | 'won' | 'lost';

export type HighScore = {
  runId: string;
  score: number;
  movesUsed: number;
  goal: number;
  moveLimit: number;
  won: boolean;
  at: string;
};

export type MatchThreeState = {
  version: 1;
  board: number[];
  score: number;
  movesUsed: number;
  goal: number;
  moveLimit: number;
  seed: number;
  status: GameStatus;
  runId: string;
  sound: boolean;
  bestScores: HighScore[];
};

export type MoveFailureReason = 'finished' | 'same-cell' | 'not-adjacent' | 'no-match';

export type MoveResult =
  | {
      ok: true;
      state: MatchThreeState;
      cleared: number;
      gained: number;
      cascades: number;
      reshuffled: boolean;
    }
  | {
      ok: false;
      state: MatchThreeState;
      reason: MoveFailureReason;
      message: string;
    };

type Rng = { seed: number };

type Resolution = {
  board: number[];
  seed: number;
  cleared: number;
  gained: number;
  cascades: number;
};

function normalizeSeed(seed: number) {
  return Number.isSafeInteger(seed) && seed > 0 && seed <= 0xff_ff_ff_ff ? seed : DEFAULT_SEED;
}

function nextRandom(rng: Rng) {
  let seed = rng.seed >>> 0;
  if (seed === 0) seed = DEFAULT_SEED;
  seed ^= seed << 13;
  seed >>>= 0;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  seed >>>= 0;
  if (seed === 0) seed = DEFAULT_SEED;
  rng.seed = seed;
  return seed;
}

function randomInt(rng: Rng, limit: number) {
  return nextRandom(rng) % limit;
}

function randomPea(rng: Rng) {
  return randomInt(rng, PEA_TYPES);
}

function cellAt(board: readonly number[], index: number) {
  return board[index] ?? -1;
}

/** Every run of three or more identical peas, horizontal or vertical. */
export function findRuns(board: readonly number[]): Set<number> {
  const runs = new Set<number>();
  for (let row = 0; row < BOARD_SIZE; row += 1) {
    let start = 0;
    for (let col = 1; col <= BOARD_SIZE; col += 1) {
      const previous = cellAt(board, row * BOARD_SIZE + col - 1);
      const current = col < BOARD_SIZE ? cellAt(board, row * BOARD_SIZE + col) : -1;
      if (current !== previous) {
        if (col - start >= 3) {
          for (let match = start; match < col; match += 1) {
            runs.add(row * BOARD_SIZE + match);
          }
        }
        start = col;
      }
    }
  }
  for (let col = 0; col < BOARD_SIZE; col += 1) {
    let start = 0;
    for (let row = 1; row <= BOARD_SIZE; row += 1) {
      const previous = cellAt(board, (row - 1) * BOARD_SIZE + col);
      const current = row < BOARD_SIZE ? cellAt(board, row * BOARD_SIZE + col) : -1;
      if (current !== previous) {
        if (row - start >= 3) {
          for (let match = start; match < row; match += 1) {
            runs.add(match * BOARD_SIZE + col);
          }
        }
        start = row;
      }
    }
  }
  return runs;
}

export function isAdjacent(first: number, second: number) {
  if (first === second) return false;
  const rowGap = Math.abs(Math.floor(first / BOARD_SIZE) - Math.floor(second / BOARD_SIZE));
  const colGap = Math.abs((first % BOARD_SIZE) - (second % BOARD_SIZE));
  return rowGap + colGap === 1;
}

function swapped(board: readonly number[], first: number, second: number) {
  const next = board.slice();
  const temporary = next[first] ?? 0;
  next[first] = next[second] ?? 0;
  next[second] = temporary;
  return next;
}

function createsMatch(board: readonly number[], first: number, second: number) {
  return findRuns(swapped(board, first, second)).size > 0;
}

/** The first adjacent swap that would form a run, or null when the board is stuck. */
export function findAvailableMove(board: readonly number[]): [number, number] | null {
  for (let index = 0; index < BOARD_CELLS; index += 1) {
    const row = Math.floor(index / BOARD_SIZE);
    const col = index % BOARD_SIZE;
    if (col < BOARD_SIZE - 1 && createsMatch(board, index, index + 1)) {
      return [index, index + 1];
    }
    if (row < BOARD_SIZE - 1 && createsMatch(board, index, index + BOARD_SIZE)) {
      return [index, index + BOARD_SIZE];
    }
  }
  return null;
}

function createFilledBoard(seed: number) {
  const rng: Rng = { seed: normalizeSeed(seed) };
  const board = new Array<number>(BOARD_CELLS);
  for (let index = 0; index < BOARD_CELLS; index += 1) {
    const row = Math.floor(index / BOARD_SIZE);
    const col = index % BOARD_SIZE;
    let value = randomPea(rng);
    for (let offset = 0; offset < PEA_TYPES; offset += 1) {
      const candidate = (value + offset) % PEA_TYPES;
      const leftRun = col >= 2 && board[index - 1] === candidate && board[index - 2] === candidate;
      const upRun =
        row >= 2 &&
        board[index - BOARD_SIZE] === candidate &&
        board[index - BOARD_SIZE * 2] === candidate;
      if (!leftRun && !upRun) {
        value = candidate;
        break;
      }
    }
    board[index] = value;
  }
  return { board, seed: rng.seed };
}

function collapseAndFill(board: readonly number[], matched: Set<number>, rng: Rng) {
  const next = board.slice();
  for (let col = 0; col < BOARD_SIZE; col += 1) {
    let writeRow = BOARD_SIZE - 1;
    for (let row = BOARD_SIZE - 1; row >= 0; row -= 1) {
      const index = row * BOARD_SIZE + col;
      if (matched.has(index)) continue;
      next[writeRow * BOARD_SIZE + col] = cellAt(board, index);
      writeRow -= 1;
    }
    while (writeRow >= 0) {
      next[writeRow * BOARD_SIZE + col] = randomPea(rng);
      writeRow -= 1;
    }
  }
  return next;
}

/** Remove runs, drop survivors, spawn new peas and repeat for every cascade. */
export function resolveBoard(board: readonly number[], seed: number): Resolution {
  const rng: Rng = { seed: normalizeSeed(seed) };
  let current = board.slice();
  let cleared = 0;
  let gained = 0;
  let cascades = 0;
  while (cascades < MAX_CASCADES) {
    const matched = findRuns(current);
    if (!matched.size) break;
    cascades += 1;
    cleared += matched.size;
    gained += matched.size * SCORE_PER_PEA * cascades;
    current = collapseAndFill(current, matched, rng);
  }
  return { board: current, seed: rng.seed, cleared, gained, cascades };
}

function shufflePlayable(board: readonly number[], seed: number) {
  let currentSeed = normalizeSeed(seed);
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const rng: Rng = { seed: currentSeed };
    const values = board.slice();
    for (let index = values.length - 1; index > 0; index -= 1) {
      const pick = randomInt(rng, index + 1);
      const temporary = values[index] ?? 0;
      values[index] = values[pick] ?? 0;
      values[pick] = temporary;
    }
    currentSeed = rng.seed;
    if (!findRuns(values).size && findAvailableMove(values)) {
      return { board: values, seed: currentSeed };
    }
  }
  const fresh = createFilledBoard(currentSeed);
  return { board: fresh.board, seed: fresh.seed };
}

export function createBoard(seed: number) {
  let currentSeed = normalizeSeed(seed);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const filled = createFilledBoard(currentSeed);
    currentSeed = filled.seed;
    if (findAvailableMove(filled.board)) return filled;
    currentSeed = normalizeSeed(nextRandom({ seed: currentSeed }));
  }
  return createFilledBoard(currentSeed);
}

function ensurePlayable(board: readonly number[], seed: number) {
  if (findAvailableMove(board)) return { board, seed, reshuffled: false };
  return { ...shufflePlayable(board, seed), reshuffled: true };
}

function compareScores(first: HighScore, second: HighScore) {
  return second.score - first.score || second.at.localeCompare(first.at);
}

export function sortBestScores(scores: readonly HighScore[]) {
  return scores.slice().sort(compareScores);
}

export function randomSeed() {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const values = new Uint32Array(1);
    crypto.getRandomValues(values);
    return normalizeSeed(values[0] ?? 0);
  }
  return normalizeSeed(Date.now() % 0xff_ff_ff_ff);
}

export function createGame(
  seed: number,
  options: { runId?: string; sound?: boolean; bestScores?: readonly HighScore[] } = {},
): MatchThreeState {
  const created = createBoard(seed);
  return {
    version: 1,
    board: created.board,
    score: 0,
    movesUsed: 0,
    goal: GOAL_SCORE,
    moveLimit: MOVE_LIMIT,
    seed: created.seed,
    status: 'playing',
    runId: options.runId ?? `pea-${created.seed.toString(36)}`,
    sound: options.sound ?? false,
    bestScores: sortBestScores(options.bestScores ?? []).slice(0, MAX_BEST_SCORES),
  };
}

function recordHighScore(state: MatchThreeState, at: string): MatchThreeState {
  if (state.bestScores.some((entry) => entry.runId === state.runId)) return state;
  const timestamp = Number.isFinite(Date.parse(at)) ? at : new Date().toISOString();
  const entry: HighScore = {
    runId: state.runId,
    score: state.score,
    movesUsed: state.movesUsed,
    goal: state.goal,
    moveLimit: state.moveLimit,
    won: state.status === 'won',
    at: timestamp,
  };
  return {
    ...state,
    bestScores: sortBestScores([...state.bestScores, entry]).slice(0, MAX_BEST_SCORES),
  };
}

export function remainingMoves(state: MatchThreeState) {
  return Math.max(0, state.moveLimit - state.movesUsed);
}

/**
 * Swap two neighbouring peas. Only a swap that forms a run is accepted and
 * spends a move; an accepted swap resolves all cascades before returning.
 */
export function applyMove(
  state: MatchThreeState,
  first: number,
  second: number,
  at = new Date().toISOString(),
): MoveResult {
  if (state.status !== 'playing') {
    return {
      ok: false,
      state,
      reason: 'finished',
      message: '本局已经结束，请重新开始。',
    };
  }
  if (
    !Number.isInteger(first) ||
    !Number.isInteger(second) ||
    first < 0 ||
    second < 0 ||
    first >= BOARD_CELLS ||
    second >= BOARD_CELLS ||
    !isAdjacent(first, second)
  ) {
    return {
      ok: false,
      state,
      reason: first === second ? 'same-cell' : 'not-adjacent',
      message: first === second ? '请选择另一颗豌豆。' : '只能交换上下左右相邻的两颗豌豆。',
    };
  }
  const nextBoard = swapped(state.board, first, second);
  if (!findRuns(nextBoard).size) {
    return {
      ok: false,
      state,
      reason: 'no-match',
      message: '这次交换没有形成三连，豌豆已换回。',
    };
  }

  const resolved = resolveBoard(nextBoard, state.seed);
  const playable = ensurePlayable(resolved.board, resolved.seed);
  const movesUsed = state.movesUsed + 1;
  const score = state.score + resolved.gained;
  const status: GameStatus =
    score >= state.goal ? 'won' : movesUsed >= state.moveLimit ? 'lost' : 'playing';
  const advanced: MatchThreeState = {
    ...state,
    board: playable.board.slice(),
    seed: playable.seed,
    score,
    movesUsed,
    status,
  };
  return {
    ok: true,
    state: status === 'playing' ? advanced : recordHighScore(advanced, at),
    cleared: resolved.cleared,
    gained: resolved.gained,
    cascades: resolved.cascades,
    reshuffled: playable.reshuffled,
  };
}

function supportedInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function supportedText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

function isHighScore(value: unknown): value is HighScore {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<HighScore>;
  return (
    supportedText(entry.runId, 48) &&
    supportedInteger(entry.score, 0, MAX_SCORE) &&
    supportedInteger(entry.movesUsed, 0, MAX_MOVE_LIMIT) &&
    supportedInteger(entry.goal, 1, MAX_GOAL) &&
    supportedInteger(entry.moveLimit, 1, MAX_MOVE_LIMIT) &&
    typeof entry.won === 'boolean' &&
    typeof entry.at === 'string' &&
    entry.at.length >= 10 &&
    entry.at.length <= 40 &&
    Number.isFinite(Date.parse(entry.at))
  );
}

/** Validate a complete persisted payload. Unknown or out-of-range fields are rejected. */
export function decodeMatchThree(data: Record<string, unknown>): MatchThreeState {
  if (!Object.keys(data).length) return createGame(DEFAULT_SEED);

  const { version, board, score, movesUsed, goal, moveLimit, seed, status, runId, sound } = data;
  if (version !== 1) throw new Error('无法读取此版本的消消乐存档，请重新加载。');
  if (
    !Array.isArray(board) ||
    board.length !== BOARD_CELLS ||
    !board.every((value) => supportedInteger(value, 0, PEA_TYPES - 1))
  ) {
    throw new Error('存档里的棋盘数据无效，请重新加载。');
  }
  if (!supportedInteger(moveLimit, 1, MAX_MOVE_LIMIT)) {
    throw new Error('存档里的步数上限无效，请重新加载。');
  }
  if (
    !supportedInteger(score, 0, MAX_SCORE) ||
    !supportedInteger(movesUsed, 0, moveLimit) ||
    !supportedInteger(goal, 1, MAX_GOAL) ||
    !supportedInteger(seed, 1, 0xff_ff_ff_ff)
  ) {
    throw new Error('存档里的对局数值无效，请重新加载。');
  }
  if (status !== 'playing' && status !== 'won' && status !== 'lost') {
    throw new Error('存档里的对局状态无效，请重新加载。');
  }
  if (!supportedText(runId, 48) || typeof sound !== 'boolean') {
    throw new Error('存档里的对局标识无效，请重新加载。');
  }
  const scores = data.bestScores;
  if (!Array.isArray(scores) || scores.length > MAX_BEST_SCORES) {
    throw new Error('存档里的最高分记录无效，请重新加载。');
  }
  for (const entry of scores) {
    if (!isHighScore(entry)) {
      throw new Error('存档里的最高分记录无效，请重新加载。');
    }
  }
  const savedScores = scores as HighScore[];
  if (new Set(savedScores.map((entry) => entry.runId)).size !== savedScores.length) {
    throw new Error('存档里的最高分记录无效，请重新加载。');
  }

  const playable = ensurePlayable(board as number[], seed);
  return {
    version: 1,
    board: playable.board.slice(),
    score,
    movesUsed,
    goal,
    moveLimit,
    seed: playable.seed,
    status,
    runId,
    sound,
    bestScores: sortBestScores(savedScores),
  };
}

/** Stable ordering so a draft can be compared with the saved revision. */
export function serializeMatchThree(state: MatchThreeState) {
  return JSON.stringify({
    version: state.version,
    board: state.board,
    score: state.score,
    movesUsed: state.movesUsed,
    goal: state.goal,
    moveLimit: state.moveLimit,
    seed: state.seed,
    status: state.status,
    runId: state.runId,
    sound: state.sound,
    bestScores: sortBestScores(state.bestScores).map((entry) => ({
      runId: entry.runId,
      score: entry.score,
      movesUsed: entry.movesUsed,
      goal: entry.goal,
      moveLimit: entry.moveLimit,
      won: entry.won,
      at: entry.at,
    })),
  });
}
