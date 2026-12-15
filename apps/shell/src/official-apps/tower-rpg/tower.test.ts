import { describe, expect, it } from 'vitest';
import {
  attemptMove,
  decodeSave,
  drinkPotion,
  FLOORS,
  floorAt,
  planRoute,
  previewBattle,
  startRun,
  type GameSave,
} from './tower';

function moved(result: ReturnType<typeof attemptMove>) {
  if (result.kind !== 'moved') {
    throw new Error(`expected a move, received ${result.kind}`);
  }
  return result;
}

function versioned(game: GameSave, changes: Record<string, unknown>) {
  return { ...game, ...changes } as unknown as Record<string, unknown>;
}

describe('魔塔规则', () => {
  it('resolves turn-based damage with the visible formula and collects items on the floor', () => {
    const enemy = floorAt(0).enemies[1];
    expect(enemy).toBeDefined();
    if (!enemy) return;

    const preview = previewBattle({ hp: 100, atk: 8, def: 3 }, enemy);
    expect(preview).toMatchObject({ turns: 3, hit: 6, counter: 5, damage: 10, fatal: false });

    const start = startRun();
    expect(start).toMatchObject({ status: 'playing', floor: 0, hp: 100, atk: 8, def: 3, runs: 1 });

    expect(attemptMove(start, 'up').kind).toBe('blocked');
    const gem = moved(attemptMove(start, 'right'));
    expect(gem.game).toMatchObject({ x: 2, atk: 11 });
    expect(gem.game.removed).toContain('0:2,1');
  });

  it('plans a survivable floor route and the plan applies with the predicted health loss', () => {
    const start = startRun();
    const plan = planRoute(start);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;

    expect(plan.target).toBe('stairs');
    expect(plan.steps.length).toBeGreaterThan(0);
    expect(plan.damage).toBeGreaterThan(0);
    expect(plan.damage).toBeLessThan(start.hp);

    let game = start;
    for (const direction of plan.steps) {
      game = moved(attemptMove(game, direction, true)).game;
    }

    expect(game.floor).toBe(1);
    expect(game.status).toBe('playing');
    expect(game.hp).toBe(start.hp - plan.damage);
    expect(game.bestFloor).toBe(2);
  });

  it('refuses to plan when the remaining health cannot survive the required fights', () => {
    const start = startRun();
    const plan = planRoute({ ...start, hp: 1 });
    expect(plan.ok).toBe(false);
  });

  it('opens a locked door with a key and only wins after the tower guardian is gone', () => {
    const start = startRun();
    const key = moved(attemptMove({ ...start, x: 5, y: 2 }, 'right'));
    expect(key.game).toMatchObject({ x: 6, keys: 1 });
    expect(key.game.removed).toContain('0:6,2');

    const door = moved(attemptMove({ ...key.game, x: 4, y: 5 }, 'right'));
    expect(door.game).toMatchObject({ x: 5, keys: 0 });
    expect(door.game.removed).toContain('0:5,5');

    const summit = {
      ...start,
      floor: 5,
      x: 5,
      y: 5,
      hp: 80,
      atk: 20,
      def: 15,
      removed: ['5:4,5'],
      bestFloor: 6,
    };
    const sealed = attemptMove({ ...summit, removed: [] }, 'right');
    expect(sealed.kind).toBe('blocked');
    const victory = moved(attemptMove(summit, 'right'));
    expect(victory.game).toMatchObject({ status: 'won', floor: 5, x: 6 });
    expect(victory.message).toContain('星辉之台');
  });

  it('warns before a fatal fight, records the defeat, and keeps the best floor on restart', () => {
    const start = startRun();
    const weakened = { ...start, hp: 5, x: 2, y: 5 };
    const warning = attemptMove(weakened, 'right');
    expect(warning.kind).toBe('confirm-fatal');
    if (warning.kind !== 'confirm-fatal') return;
    expect(warning.preview.damage).toBe(10);

    const death = moved(attemptMove(weakened, 'right', true));
    expect(death.game).toMatchObject({ status: 'lost', hp: 0 });
    expect(death.battle?.won).toBe(false);
    expect(death.game.log[0]?.text).toContain('本次爬塔结束');

    const restarted = startRun(death.game);
    expect(restarted).toMatchObject({
      status: 'playing',
      floor: 0,
      hp: 100,
      runs: 2,
      bestFloor: 1,
    });
  });

  it('uses potions only when hurt and validates the bounded stored schema', () => {
    const start = startRun();
    const hurt = { ...start, hp: 30, potions: 1 };
    const used = drinkPotion(hurt);
    expect(used.kind).toBe('used');
    if (used.kind !== 'used') return;
    expect(used).toMatchObject({ healed: 50 });
    expect(used.game).toMatchObject({ hp: 80, potions: 0 });

    const capped = drinkPotion({ ...start, hp: 80, potions: 1 });
    expect(capped.kind).toBe('used');
    if (capped.kind !== 'used') return;
    expect(capped.healed).toBe(20);
    expect(capped.game).toMatchObject({ hp: 100, potions: 0 });
    expect(capped.game.hp).toBeLessThanOrEqual(capped.game.maxHp);

    expect(drinkPotion({ ...start, potions: 0 }).kind).toBe('blocked');
    expect(drinkPotion({ ...start, hp: 100, potions: 1 }).kind).toBe('blocked');

    expect(decodeSave({})).toMatchObject({ version: 1, status: 'idle', floor: 0 });
    const roundtrip = decodeSave(start as unknown as Record<string, unknown>);
    expect(roundtrip).toMatchObject({ status: 'playing', floor: 0, hp: 100, runs: 1 });
    expect(roundtrip.log).toHaveLength(1);
    expect(roundtrip.log[0]).toMatchObject({ kind: 'system' });

    expect(() => decodeSave(versioned(start, { version: 2 }))).toThrow('版本');
    expect(() => decodeSave(versioned(start, { floor: FLOORS.length }))).toThrow('楼层');
    expect(() => decodeSave(versioned(start, { hp: 101 }))).toThrow('生命值');
    expect(() => decodeSave(versioned(start, { x: 0, y: 0 }))).toThrow('墙内');
    expect(() => decodeSave(versioned(start, { removed: ['9:1,1'] }))).toThrow('探索记录');
    expect(() => decodeSave(versioned(start, { status: 'lost' }))).toThrow('状态');
  });

  it('keeps a flat adventure log readable from an existing save', () => {
    const start = startRun();
    expect(start.log).toHaveLength(1);
    expect(start.log[0]).toMatchObject({ kind: 'system' });

    const legacyLog = [
      {
        id: 'legacy-entry-1',
        at: '2026-01-02T03:04:05.000Z',
        kind: 'move' as const,
        text: '旧存档里的移动记录',
      },
    ];
    const decoded = decodeSave(versioned(start, { log: legacyLog }));
    expect(decoded.log).toEqual(legacyLog);
    expect(decoded.status).toBe('playing');
  });
});
