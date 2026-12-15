import { describe, expect, it } from 'vitest';
import {
  applyMove,
  BOARD_CELLS,
  createBoard,
  decodeMatchThree,
  DEFAULT_SEED,
  findAvailableMove,
  findRuns,
  serializeMatchThree,
  type HighScore,
  type MatchThreeState,
} from './matchThree';

// Crafted, run-free board. Swapping cells 0 and 1 forms a vertical run in column 0.
export const CRAFTED_BOARD = [
  2, 1, 3, 4, 0, 2, 1, 3, 1, 0, 4, 3, 2, 1, 0, 4, 1, 3, 0, 2, 4, 0, 3, 2, 0, 2, 1, 0, 3, 4, 2, 1, 4,
  0, 2, 3, 1, 2, 0, 3, 2, 3, 4, 1, 0, 3, 1, 4, 3, 1, 0, 2, 4, 1, 2, 0, 0, 4, 3, 0, 2, 0, 4, 1,
];

export function craftedGame(overrides: Partial<MatchThreeState> = {}): MatchThreeState {
  return {
    version: 1,
    board: [...CRAFTED_BOARD],
    score: 100,
    movesUsed: 5,
    goal: 1200,
    moveLimit: 24,
    seed: 12_345,
    status: 'playing',
    runId: 'run-test',
    sound: false,
    bestScores: [],
    ...overrides,
  };
}

const playedAt = '2026-12-04T10:00:00.000Z';

function highScore(runId: string, score: number): HighScore {
  return {
    runId,
    score,
    movesUsed: 12,
    goal: 1200,
    moveLimit: 24,
    won: true,
    at: playedAt,
  };
}

describe('豌豆消消乐棋盘', () => {
  it('creates a full board with no ready-made runs and at least one legal swap', () => {
    const created = createBoard(DEFAULT_SEED);
    expect(created.board).toHaveLength(BOARD_CELLS);
    expect(created.board.every((value) => value >= 0 && value < 5)).toBe(true);
    expect(findRuns(created.board).size).toBe(0);
    expect(findAvailableMove(created.board)).not.toBeNull();
  });

  it('finds horizontal and vertical runs of three', () => {
    const horizontal = [...CRAFTED_BOARD];
    horizontal[24] = 3;
    horizontal[25] = 3;
    horizontal[26] = 3;
    expect([...findRuns(horizontal)]).toEqual(expect.arrayContaining([24, 25, 26]));

    const vertical = [...CRAFTED_BOARD];
    vertical[31] = 2;
    vertical[39] = 2;
    vertical[47] = 2;
    expect([...findRuns(vertical)]).toEqual(expect.arrayContaining([31, 39, 47]));
  });

  it('rejects non-adjacent, repeated and run-free swaps without spending a move', () => {
    const state = craftedGame();

    const distant = applyMove(state, 0, 2);
    expect(distant).toMatchObject({ ok: false, reason: 'not-adjacent', state });
    expect(distant.state.movesUsed).toBe(5);

    const repeated = applyMove(state, 9, 9);
    expect(repeated).toMatchObject({ ok: false, reason: 'same-cell', state });

    const runFree = applyMove(state, 0, 8);
    expect(runFree).toMatchObject({ ok: false, reason: 'no-match', state });
    expect(runFree.state.board).toEqual(state.board);
    expect(runFree.state.score).toBe(100);
  });

  it('clears a valid swap, drops survivors, refills the board and spends one move', () => {
    const result = applyMove(craftedGame(), 0, 1, playedAt);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.cleared).toBeGreaterThanOrEqual(3);
    expect(result.gained).toBeGreaterThanOrEqual(75);
    expect(result.cascades).toBeGreaterThanOrEqual(1);
    expect(result.state.movesUsed).toBe(6);
    expect(result.state.score).toBeGreaterThanOrEqual(175);
    expect(result.state.board).toHaveLength(BOARD_CELLS);
    expect(result.state.board.every((value) => value >= 0 && value < 5)).toBe(true);
    expect(findRuns(result.state.board).size).toBe(0);
    expect(findAvailableMove(result.state.board)).not.toBeNull();
  });

  it('wins when the goal is reached and records the score once', () => {
    const result = applyMove(craftedGame({ goal: 120 }), 0, 1, playedAt);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.state.status).toBe('won');
    expect(result.state.bestScores).toHaveLength(1);
    expect(result.state.bestScores[0]).toMatchObject({
      runId: 'run-test',
      won: true,
      score: result.state.score,
      at: playedAt,
    });

    const finished = applyMove(result.state, 0, 1, playedAt);
    expect(finished).toMatchObject({ ok: false, reason: 'finished' });
    expect(finished.state.bestScores).toHaveLength(1);
  });

  it('loses on the last move and keeps the failed run in the high-score table', () => {
    const result = applyMove(
      craftedGame({ goal: 1_000_000, moveLimit: 6, movesUsed: 5 }),
      0,
      1,
      playedAt,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.state.movesUsed).toBe(6);
    expect(result.state.status).toBe('lost');
    expect(result.state.bestScores[0]).toMatchObject({ runId: 'run-test', won: false });
  });

  it('keeps only the five strongest completed runs in order', () => {
    const result = applyMove(
      craftedGame({
        goal: 5000,
        score: 5000,
        bestScores: [
          highScore('r1', 1000),
          highScore('r2', 900),
          highScore('r3', 800),
          highScore('r4', 700),
          highScore('r5', 600),
        ],
      }),
      0,
      1,
      playedAt,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.state.status).toBe('won');
    expect(result.state.bestScores).toHaveLength(5);
    expect(result.state.bestScores[0]?.runId).toBe('run-test');
    expect(result.state.bestScores.some((entry) => entry.runId === 'r5')).toBe(false);
  });
});

describe('豌豆消消乐存档', () => {
  it('creates a default game for an empty save', () => {
    const decoded = decodeMatchThree({});
    expect(decoded.version).toBe(1);
    expect(decoded.board).toHaveLength(BOARD_CELLS);
    expect(decoded.score).toBe(0);
    expect(decoded.status).toBe('playing');
    expect(decoded.sound).toBe(false);
  });

  it('round-trips every persisted field through the decoder', () => {
    const state = craftedGame({
      status: 'won',
      bestScores: [highScore('run-test', 175), highScore('old', 1200)],
    });
    const decoded = decodeMatchThree(
      JSON.parse(serializeMatchThree(state)) as Record<string, unknown>,
    );
    expect(serializeMatchThree(decoded)).toBe(serializeMatchThree(state));
  });

  it('rejects malformed boards, versions and out-of-range values', () => {
    const state = craftedGame();
    const valid = JSON.parse(serializeMatchThree(state)) as Record<string, unknown>;

    expect(() => decodeMatchThree({ ...valid, version: 2 })).toThrow('版本');
    expect(() => decodeMatchThree({ ...valid, board: state.board.slice(0, 63) })).toThrow('棋盘');
    expect(() =>
      decodeMatchThree({ ...valid, board: state.board.map((value, i) => (i === 0 ? 9 : value)) }),
    ).toThrow('棋盘');
    expect(() => decodeMatchThree({ ...valid, movesUsed: 25 })).toThrow('数值');
    expect(() => decodeMatchThree({ ...valid, sound: 'yes' })).toThrow('标识');
    expect(() =>
      decodeMatchThree({
        ...valid,
        bestScores: [1, 2, 3, 4, 5, 6].map((n) => highScore(`r${n}`, n)),
      }),
    ).toThrow('最高分');
    expect(() =>
      decodeMatchThree({ ...valid, bestScores: [highScore('same', 1), highScore('same', 2)] }),
    ).toThrow('最高分');
  });
});
