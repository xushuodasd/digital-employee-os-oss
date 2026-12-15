import { newId } from '../../shell/id';

export const SAVE_VERSION = 1;
export const MAP_WIDTH = 9;
export const MAP_HEIGHT = 7;
export const START_HP = 100;
export const START_ATK = 8;
export const START_DEF = 3;
export const GEM_VALUE = 3;
export const POTION_HEAL = 50;
export const MAX_KEYS = 99;
export const MAX_POTIONS = 99;
export const MAX_STATS = 999;
export const MAX_LOG = 24;
export const MAX_LOG_TEXT = 160;
export const MAX_REMOVED = 120;
export const MAX_STEPS = 1_000_000;
export const MAX_RUNS = 1_000_000;
const MAX_BATTLE_ROUNDS = 24;
const MAX_BATTLE_TURNS = 400;
const MAX_PLAN_STATES = 120_000;

export type Direction = 'up' | 'down' | 'left' | 'right';
export type GameStatus = 'idle' | 'playing' | 'won' | 'lost';
export type TileKind =
  | 'wall'
  | 'floor'
  | 'stairs'
  | 'key'
  | 'potion'
  | 'attack'
  | 'defense'
  | 'door'
  | 'enemy'
  | 'boss'
  | 'altar';

export type Enemy = {
  id: string;
  name: string;
  hp: number;
  atk: number;
  def: number;
  note: string;
};

export type FloorDef = {
  id: string;
  name: string;
  subtitle: string;
  rows: string[];
  enemies: Enemy[];
  boss?: Enemy;
  entry: { x: number; y: number };
};

export type LogKind = 'move' | 'battle' | 'item' | 'system';

export type LogEntry = {
  id: string;
  at: string;
  kind: LogKind;
  text: string;
};

export type GameSave = {
  version: typeof SAVE_VERSION;
  status: GameStatus;
  floor: number;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  atk: number;
  def: number;
  keys: number;
  potions: number;
  removed: string[];
  steps: number;
  bestFloor: number;
  runs: number;
  startedAt: string;
  updatedAt: string;
  log: LogEntry[];
};

export type BattlePreview = {
  turns: number;
  hit: number;
  counter: number;
  damage: number;
  fatal: boolean;
};

export type BattleRound = {
  round: number;
  playerHit: number;
  enemyHp: number;
  enemyHit: number;
  playerHp: number;
};

export type BattleReport = {
  enemy: Enemy;
  rounds: BattleRound[];
  turns: number;
  damage: number;
  hpAfter: number;
  won: boolean;
  truncated: boolean;
};

export type FloorFoe = {
  x: number;
  y: number;
  enemy: Enemy;
  boss: boolean;
  preview: BattlePreview;
};

export type MoveOutcome =
  | { kind: 'blocked'; message: string }
  | { kind: 'confirm-fatal'; direction: Direction; enemy: Enemy; preview: BattlePreview }
  | { kind: 'moved'; game: GameSave; battle: BattleReport | null; message: string };

export type PotionOutcome =
  { kind: 'used'; game: GameSave; healed: number } | { kind: 'blocked'; message: string };

export type RoutePlan =
  | {
      ok: true;
      target: 'stairs' | 'altar';
      steps: Direction[];
      damage: number;
      keysUsed: number;
      fights: number;
    }
  | { ok: false; reason: string };

export const DIRECTION_DELTAS: Record<Direction, { x: number; y: number }> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

const mossBeetle: Enemy = {
  id: 'moss-beetle',
  name: '苔甲虫',
  hp: 12,
  atk: 6,
  def: 1,
  note: '壳上覆着青苔，被脚步声惊醒。',
};
const vineRat: Enemy = {
  id: 'vine-rat',
  name: '卷须鼠',
  hp: 18,
  atk: 8,
  def: 2,
  note: '尾须缠着石缝，守在门前的窄道上。',
};
const candleMoth: Enemy = {
  id: 'candle-moth',
  name: '烛蛾',
  hp: 24,
  atk: 10,
  def: 2,
  note: '翅粉映着烛火，会扑向靠近的闯入者。',
};
const lockPuppet: Enemy = {
  id: 'lock-puppet',
  name: '铁锁偶',
  hp: 30,
  atk: 12,
  def: 3,
  note: '旧锁拼成的守卫，站在钥匙门后的阴影里。',
};
const rustCrow: Enemy = {
  id: 'rust-crow',
  name: '锈羽鸦',
  hp: 40,
  atk: 14,
  def: 4,
  note: '啄食铜锈，羽毛像一层薄铁片。',
};
const bellWarden: Enemy = {
  id: 'bell-warden',
  name: '铁喙卫',
  hp: 30,
  atk: 12,
  def: 4,
  note: '夹层唯一的门前，铁喙一下一下敲着地面。',
};
const fogSpider: Enemy = {
  id: 'fog-spider',
  name: '雾织蛛',
  hp: 50,
  atk: 16,
  def: 5,
  note: '在雾里结出看不见的网，守着宝石。',
};
const copperGuard: Enemy = {
  id: 'copper-guard',
  name: '铜面守卫',
  hp: 45,
  atk: 16,
  def: 5,
  note: '门厅前的铜面傀儡，关节里灌满了冷风。',
};
const lampStatue: Enemy = {
  id: 'lamp-statue',
  name: '守灯石像',
  hp: 60,
  atk: 18,
  def: 7,
  note: '灯油早已干涸，石臂仍会挥下。',
};
const thornWarden: Enemy = {
  id: 'thorn-warden',
  name: '铁棘守卫',
  hp: 55,
  atk: 17,
  def: 7,
  note: '门前的荆棘甲卫，把钥匙孔堵在身后。',
};
const starAcolyte: Enemy = {
  id: 'star-acolyte',
  name: '塔心侍从',
  hp: 60,
  atk: 18,
  def: 8,
  note: '守着塔顶回廊的最后一队侍从。',
};
const stepGuard: Enemy = {
  id: 'step-guard',
  name: '石阶守卫',
  hp: 70,
  atk: 20,
  def: 9,
  note: '盔甲与塔身同色，站在通往塔心的石阶上。',
};
const starWarden: Enemy = {
  id: 'star-warden',
  name: '星辉巨人',
  hp: 96,
  atk: 24,
  def: 10,
  note: '塔心守卫。它身后就是星辉之台。',
};

export const FLOORS: FloorDef[] = [
  {
    id: 'moss-gallery',
    name: '苔痕回廊',
    subtitle: '潮湿的砖缝里长着青苔，第一把钥匙就在回廊尽头。',
    rows: [
      '#########',
      '#.A.....#',
      '#.0...K.#',
      '#......H#',
      '#.#######',
      '#..1.d>.#',
      '#########',
    ],
    enemies: [mossBeetle, vineRat],
    entry: { x: 1, y: 1 },
  },
  {
    id: 'candle-stair',
    name: '烛影阶梯',
    subtitle: '烛火沿着旋梯向上，钥匙与门在影子里成对出现。',
    rows: [
      '#########',
      '#.K.A.DH#',
      '#.#####.#',
      '#.0...0.#',
      '#.#######',
      '#..1.d>.#',
      '#########',
    ],
    enemies: [candleMoth, lockPuppet],
    entry: { x: 1, y: 1 },
  },
  {
    id: 'rusted-belfry',
    name: '锈钟夹层',
    subtitle: '废弃的钟摆横在夹层，铁喙卫守着唯一的门。',
    rows: [
      '#########',
      '#..H...D#',
      '#.#####.#',
      '#.0.K.0.#',
      '#.#######',
      '#..1.d>.#',
      '#########',
    ],
    enemies: [rustCrow, bellWarden],
    entry: { x: 1, y: 1 },
  },
  {
    id: 'mist-well',
    name: '雾井回廊',
    subtitle: '雾从井口漫上来，两道锁门后才是向上的路。',
    rows: [
      '#########',
      '#.K...K.#',
      '#.#####.#',
      '#.0.A.0H#',
      '#.#######',
      '#.1dd.>.#',
      '#########',
    ],
    enemies: [fogSpider, copperGuard],
    entry: { x: 1, y: 1 },
  },
  {
    id: 'stone-court',
    name: '石像庭院',
    subtitle: '石像在庭院里列队，灯油的气味还没有散尽。',
    rows: [
      '#########',
      '#..A.D..#',
      '#.0.#.0.#',
      '#.H.#.H.#',
      '#.#######',
      '#.K1d.>.#',
      '#########',
    ],
    enemies: [lampStatue, thornWarden],
    entry: { x: 1, y: 1 },
  },
  {
    id: 'starlight-crown',
    name: '星辉塔顶',
    subtitle: '塔心守卫守在星辉之台前。带上足够的生命，再做最后一战。',
    rows: [
      '#########',
      '#.A.H.D.#',
      '#.#####.#',
      '#...K..H#',
      '#.#####.#',
      '#.1.B.V##',
      '#########',
    ],
    enemies: [starAcolyte, stepGuard],
    boss: starWarden,
    entry: { x: 1, y: 1 },
  },
];

const TILE_BY_CHAR: Record<string, TileKind> = {
  '#': 'wall',
  '.': 'floor',
  '>': 'stairs',
  K: 'key',
  H: 'potion',
  A: 'attack',
  D: 'defense',
  d: 'door',
  B: 'boss',
  V: 'altar',
};
const ENEMY_PATTERN = /^[0-8]$/;

export function floorAt(index: number): FloorDef {
  const floor = FLOORS[index];
  if (!floor) throw new Error(`unknown tower floor: ${index}`);
  return floor;
}

export function tileKey(floor: number, x: number, y: number): string {
  return `${floor}:${x},${y}`;
}

export function tileKindAt(floor: FloorDef, x: number, y: number): TileKind {
  const char = floor.rows[y]?.[x];
  if (!char) return 'wall';
  if (ENEMY_PATTERN.test(char)) return 'enemy';
  return TILE_BY_CHAR[char] ?? 'wall';
}

export function enemyAt(floor: FloorDef, x: number, y: number): Enemy | null {
  const char = floor.rows[y]?.[x];
  if (char === 'B') return floor.boss ?? null;
  if (char && ENEMY_PATTERN.test(char)) return floor.enemies[Number(char)] ?? null;
  return null;
}

function bossCell(floor: FloorDef): { x: number; y: number } | null {
  if (!floor.boss) return null;
  for (const [y, row] of floor.rows.entries()) {
    const x = row.indexOf('B');
    if (x >= 0) return { x, y };
  }
  return null;
}

export function tileDescription(game: GameSave, floor: FloorDef, x: number, y: number): string {
  if (x < 0 || y < 0 || x >= MAP_WIDTH || y >= MAP_HEIGHT) return '塔壁';
  if (game.x === x && game.y === y) return '你所在的位置';
  const kind = game.removed.includes(tileKey(game.floor, x, y)) ? 'floor' : tileKindAt(floor, x, y);
  switch (kind) {
    case 'wall':
      return '石墙';
    case 'floor':
      return '地板';
    case 'stairs':
      return '向上的楼梯';
    case 'key':
      return '铜钥匙';
    case 'potion':
      return '药水';
    case 'attack':
      return '攻击宝石';
    case 'defense':
      return '防御宝石';
    case 'door':
      return '上锁的门';
    case 'altar':
      return '星辉之台';
    case 'enemy':
      return `${enemyAt(floor, x, y)?.name ?? '敌人'}（敌人）`;
    case 'boss':
      return `${floor.boss?.name ?? '塔心守卫'}（塔心守卫）`;
  }
}

function log(log: LogEntry[], kind: LogKind, text: string, at: string): LogEntry[] {
  return [{ id: newId(), at, kind, text: text.slice(0, MAX_LOG_TEXT) }, ...log].slice(0, MAX_LOG);
}

export function blankSave(): GameSave {
  const now = new Date().toISOString();
  const floor = floorAt(0);
  return {
    version: SAVE_VERSION,
    status: 'idle',
    floor: 0,
    x: floor.entry.x,
    y: floor.entry.y,
    hp: START_HP,
    maxHp: START_HP,
    atk: START_ATK,
    def: START_DEF,
    keys: 0,
    potions: 0,
    removed: [],
    steps: 0,
    bestFloor: 0,
    runs: 0,
    startedAt: now,
    updatedAt: now,
    log: [],
  };
}

export function startRun(previous?: GameSave): GameSave {
  const now = new Date().toISOString();
  const floor = floorAt(0);
  const runs = (previous?.runs ?? 0) + 1;
  const reached = previous ? previous.floor + 1 : 1;
  const bestFloor = Math.max(previous?.bestFloor ?? 0, reached, 1);
  return {
    version: SAVE_VERSION,
    status: 'playing',
    floor: 0,
    x: floor.entry.x,
    y: floor.entry.y,
    hp: START_HP,
    maxHp: START_HP,
    atk: START_ATK,
    def: START_DEF,
    keys: 0,
    potions: 0,
    removed: [],
    steps: 0,
    bestFloor,
    runs,
    startedAt: now,
    updatedAt: now,
    log: log([], 'system', `第 ${runs} 次爬塔开始，从第 1 层「${floor.name}」出发。`, now),
  };
}

export function previewBattle(
  stats: { hp: number; atk: number; def: number },
  enemy: Enemy,
): BattlePreview {
  const hit = Math.max(1, stats.atk - enemy.def);
  const turns = Math.ceil(enemy.hp / hit);
  const counter = Math.max(0, enemy.atk - stats.def);
  const damage = Math.max(0, turns - 1) * counter;
  return { turns, hit, counter, damage, fatal: damage >= stats.hp };
}

export function simulateBattle(game: GameSave, enemy: Enemy): BattleReport {
  const hit = Math.max(1, game.atk - enemy.def);
  const counter = Math.max(0, enemy.atk - game.def);
  const rounds: BattleRound[] = [];
  let enemyHp = enemy.hp;
  let playerHp = game.hp;
  let damage = 0;
  let turns = 0;
  let truncated = false;

  while (enemyHp > 0 && playerHp > 0 && turns < MAX_BATTLE_TURNS) {
    turns += 1;
    enemyHp = Math.max(0, enemyHp - hit);
    let enemyHit = 0;
    if (enemyHp > 0 && counter > 0) {
      enemyHit = Math.min(counter, playerHp);
      playerHp = Math.max(0, playerHp - counter);
      damage += enemyHit;
    }
    if (rounds.length < MAX_BATTLE_ROUNDS) {
      rounds.push({ round: turns, playerHit: hit, enemyHp, enemyHit, playerHp });
    } else {
      truncated = true;
    }
  }

  return {
    enemy,
    rounds,
    turns,
    damage,
    hpAfter: playerHp,
    won: enemyHp <= 0 && playerHp > 0,
    truncated,
  };
}

export function floorFoes(game: GameSave): FloorFoe[] {
  if (game.status !== 'playing') return [];
  const floor = floorAt(game.floor);
  const foes: FloorFoe[] = [];
  for (const [y, row] of floor.rows.entries()) {
    for (let x = 0; x < row.length; x += 1) {
      if (game.removed.includes(tileKey(game.floor, x, y))) continue;
      const enemy = enemyAt(floor, x, y);
      if (!enemy) continue;
      foes.push({
        x,
        y,
        enemy,
        boss: floor.boss?.id === enemy.id,
        preview: previewBattle(game, enemy),
      });
    }
  }
  return foes;
}

export function drinkPotion(game: GameSave): PotionOutcome {
  if (game.status !== 'playing') return { kind: 'blocked', message: '当前不在爬塔中。' };
  if (game.potions < 1) return { kind: 'blocked', message: '行囊里没有药水了。' };
  if (game.hp >= game.maxHp) return { kind: 'blocked', message: '生命已满，先把药水留着吧。' };
  const healed = Math.min(POTION_HEAL, game.maxHp - game.hp);
  const now = new Date().toISOString();
  return {
    kind: 'used',
    healed,
    game: {
      ...game,
      hp: game.hp + healed,
      potions: game.potions - 1,
      updatedAt: now,
      log: log(game.log, 'item', `饮下药水，恢复 ${healed} 点生命。`, now),
    },
  };
}

export function attemptMove(game: GameSave, direction: Direction, allowFatal = false): MoveOutcome {
  if (game.status !== 'playing') return { kind: 'blocked', message: '当前不在爬塔中。' };
  const floor = floorAt(game.floor);
  const delta = DIRECTION_DELTAS[direction];
  const x = game.x + delta.x;
  const y = game.y + delta.y;
  if (x < 0 || y < 0 || x >= MAP_WIDTH || y >= MAP_HEIGHT) {
    return { kind: 'blocked', message: '塔壁挡住了去路。' };
  }
  if (tileKindAt(floor, x, y) === 'wall') {
    return { kind: 'blocked', message: '石墙挡住了去路。' };
  }

  const now = new Date().toISOString();
  const removedKey = tileKey(game.floor, x, y);
  const kind = game.removed.includes(removedKey) ? 'floor' : tileKindAt(floor, x, y);

  if (kind === 'stairs') {
    if (game.floor + 1 >= FLOORS.length) {
      return { kind: 'blocked', message: '塔顶已经没有继续向上的楼梯。' };
    }
    const nextFloor = game.floor + 1;
    const next = floorAt(nextFloor);
    const message = `登上第 ${nextFloor + 1} 层「${next.name}」。`;
    return {
      kind: 'moved',
      battle: null,
      message,
      game: {
        ...game,
        floor: nextFloor,
        x: next.entry.x,
        y: next.entry.y,
        removed: [],
        steps: game.steps + 1,
        bestFloor: Math.max(game.bestFloor, nextFloor + 1),
        updatedAt: now,
        log: log(game.log, 'system', message, now),
      },
    };
  }

  if (kind === 'altar') {
    const boss = bossCell(floor);
    if (boss && !game.removed.includes(tileKey(game.floor, boss.x, boss.y))) {
      return { kind: 'blocked', message: '塔心守卫仍未倒下，星辉之台还被封印着。' };
    }
    const message = '你踏上星辉之台，塔顶的风停了下来。';
    return {
      kind: 'moved',
      battle: null,
      message,
      game: {
        ...game,
        x,
        y,
        status: 'won',
        steps: game.steps + 1,
        bestFloor: FLOORS.length,
        updatedAt: now,
        log: log(game.log, 'system', message, now),
      },
    };
  }

  if (kind === 'door') {
    if (game.keys < 1) return { kind: 'blocked', message: '门锁着，需要一把钥匙。' };
    const message = '用钥匙打开了木门。';
    return {
      kind: 'moved',
      battle: null,
      message,
      game: {
        ...game,
        x,
        y,
        keys: game.keys - 1,
        removed: [...game.removed, removedKey],
        steps: game.steps + 1,
        updatedAt: now,
        log: log(game.log, 'item', message, now),
      },
    };
  }

  if (kind === 'enemy' || kind === 'boss') {
    const enemy = enemyAt(floor, x, y);
    if (!enemy) return { kind: 'blocked', message: '这里什么也没有。' };
    const preview = previewBattle(game, enemy);
    if (preview.fatal && !allowFatal) {
      return { kind: 'confirm-fatal', direction, enemy, preview };
    }
    const report = simulateBattle(game, enemy);
    const message = report.won
      ? `击败了${enemy.name}，损失 ${report.damage} 点生命。`
      : `${enemy.name}击倒了你，本次爬塔结束。`;
    const nextRemoved =
      report.won && !game.removed.includes(removedKey)
        ? [...game.removed, removedKey]
        : game.removed;
    return {
      kind: 'moved',
      battle: report,
      message,
      game: {
        ...game,
        hp: report.hpAfter,
        status: report.won ? 'playing' : 'lost',
        removed: nextRemoved,
        steps: game.steps + 1,
        bestFloor: Math.max(game.bestFloor, game.floor + 1),
        updatedAt: now,
        log: log(game.log, 'battle', message, now),
      },
    };
  }

  if (kind === 'key') {
    const message = '拾取了一把铜钥匙。';
    return {
      kind: 'moved',
      battle: null,
      message,
      game: {
        ...game,
        x,
        y,
        keys: Math.min(MAX_KEYS, game.keys + 1),
        removed: [...game.removed, removedKey],
        steps: game.steps + 1,
        updatedAt: now,
        log: log(game.log, 'item', message, now),
      },
    };
  }

  if (kind === 'potion') {
    const message = '拾取了一瓶药水，可在行囊里使用。';
    return {
      kind: 'moved',
      battle: null,
      message,
      game: {
        ...game,
        x,
        y,
        potions: Math.min(MAX_POTIONS, game.potions + 1),
        removed: [...game.removed, removedKey],
        steps: game.steps + 1,
        updatedAt: now,
        log: log(game.log, 'item', message, now),
      },
    };
  }

  if (kind === 'attack' || kind === 'defense') {
    const attack = kind === 'attack';
    const message = attack
      ? `攻击宝石发出微光，攻击 +${GEM_VALUE}。`
      : `防御宝石贴住掌心，防御 +${GEM_VALUE}。`;
    return {
      kind: 'moved',
      battle: null,
      message,
      game: {
        ...game,
        x,
        y,
        atk: attack ? Math.min(MAX_STATS, game.atk + GEM_VALUE) : game.atk,
        def: attack ? game.def : Math.min(MAX_STATS, game.def + GEM_VALUE),
        removed: [...game.removed, removedKey],
        steps: game.steps + 1,
        updatedAt: now,
        log: log(game.log, 'item', message, now),
      },
    };
  }

  return {
    kind: 'moved',
    battle: null,
    message: `移动到第 ${y + 1} 行第 ${x + 1} 列。`,
    game: {
      ...game,
      x,
      y,
      steps: game.steps + 1,
      updatedAt: now,
    },
  };
}

type PlannerItem = { index: number; kind: 'key' | 'potion' | 'attack' | 'defense' };
type PlannerEnemy = { index: number; enemy: Enemy; boss: boolean };
type PlanNode = {
  index: number;
  picked: number;
  opened: number;
  defeated: number;
  damage: number;
  parent: PlanNode | null;
  move: Direction | null;
  battle: boolean;
};

function countBits(value: number): number {
  let count = 0;
  let rest = value;
  while (rest) {
    rest &= rest - 1;
    count += 1;
  }
  return count;
}

function plannerStats(
  game: GameSave,
  picked: number,
  opened: number,
  items: PlannerItem[],
): { atk: number; def: number; keys: number } {
  let atk = game.atk;
  let def = game.def;
  let keys = game.keys;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (!item || (picked & (1 << index)) === 0) continue;
    if (item.kind === 'attack') atk += GEM_VALUE;
    else if (item.kind === 'defense') def += GEM_VALUE;
    else if (item.kind === 'key') keys += 1;
  }
  return { atk, def, keys: Math.max(0, keys - countBits(opened)) };
}

export function planRoute(game: GameSave): RoutePlan {
  if (game.status !== 'playing') {
    return { ok: false, reason: '当前不在爬塔中，无法推演路线。' };
  }
  if (game.hp <= 0) {
    return { ok: false, reason: '生命已经耗尽，无法继续推演。' };
  }
  const floor = floorAt(game.floor);
  const removed = new Set(game.removed);
  const walls = new Array<boolean>(MAP_WIDTH * MAP_HEIGHT).fill(true);
  const items: PlannerItem[] = [];
  const doors: number[] = [];
  const enemies: PlannerEnemy[] = [];
  const itemByIndex = new Map<number, number>();
  const doorByIndex = new Map<number, number>();
  const enemyByIndex = new Map<number, number>();
  let goalIndex = -1;
  let goalTarget: 'stairs' | 'altar' = 'stairs';

  for (let y = 0; y < MAP_HEIGHT; y += 1) {
    for (let x = 0; x < MAP_WIDTH; x += 1) {
      const index = y * MAP_WIDTH + x;
      const kind = tileKindAt(floor, x, y);
      if (kind === 'wall') continue;
      walls[index] = false;
      if (kind === 'stairs' && goalIndex < 0) {
        goalIndex = index;
        goalTarget = 'stairs';
      }
      if (kind === 'altar') {
        goalIndex = index;
        goalTarget = 'altar';
      }
      if (removed.has(tileKey(game.floor, x, y))) continue;
      if (kind === 'key' || kind === 'potion' || kind === 'attack' || kind === 'defense') {
        itemByIndex.set(index, items.length);
        items.push({ index, kind });
      } else if (kind === 'door') {
        doorByIndex.set(index, doors.length);
        doors.push(index);
      } else if (kind === 'enemy' || kind === 'boss') {
        const enemy = enemyAt(floor, x, y);
        if (enemy) {
          enemyByIndex.set(index, enemies.length);
          enemies.push({ index, enemy, boss: kind === 'boss' });
        }
      }
    }
  }

  if (goalIndex < 0) {
    return { ok: false, reason: '本层没有可推演的目标。' };
  }

  const startIndex = game.y * MAP_WIDTH + game.x;
  const bossIndex = enemies.findIndex((foe) => foe.boss);
  const buckets: PlanNode[][] = Array.from({ length: game.hp }, () => []);
  const start: PlanNode = {
    index: startIndex,
    picked: 0,
    opened: 0,
    defeated: 0,
    damage: 0,
    parent: null,
    move: null,
    battle: false,
  };
  const firstBucket = buckets[0];
  if (!firstBucket) return { ok: false, reason: '当前生命不足以进行推演。' };
  firstBucket.push(start);
  const seen = new Set<string>([`${startIndex}|0|0|0`]);
  let goal: PlanNode | null = null;
  let visited = 0;

  for (let damage = 0; damage < game.hp && !goal; damage += 1) {
    const bucket = buckets[damage];
    if (!bucket) continue;
    while (bucket.length && !goal) {
      const node = bucket.pop();
      if (!node) continue;
      visited += 1;
      if (visited > MAX_PLAN_STATES) {
        return { ok: false, reason: '本层可推演的分支过多，请手动探索。' };
      }
      const stats = plannerStats(game, node.picked, node.opened, items);
      for (const direction of ['up', 'right', 'down', 'left'] as const) {
        const delta = DIRECTION_DELTAS[direction];
        const nx = (node.index % MAP_WIDTH) + delta.x;
        const ny = Math.floor(node.index / MAP_WIDTH) + delta.y;
        if (nx < 0 || ny < 0 || nx >= MAP_WIDTH || ny >= MAP_HEIGHT) continue;
        const nextIndex = ny * MAP_WIDTH + nx;
        if (walls[nextIndex]) continue;
        const kind = tileKindAt(floor, nx, ny);
        if (kind === 'altar') {
          if (nextIndex !== goalIndex) continue;
          const bossCleared = bossIndex < 0 || (node.defeated & (1 << bossIndex)) !== 0;
          if (!bossCleared) continue;
          goal = {
            index: nextIndex,
            picked: node.picked,
            opened: node.opened,
            defeated: node.defeated,
            damage: node.damage,
            parent: node,
            move: direction,
            battle: false,
          };
          break;
        }
        if (kind === 'stairs') {
          if (nextIndex !== goalIndex) continue;
          goal = {
            index: nextIndex,
            picked: node.picked,
            opened: node.opened,
            defeated: node.defeated,
            damage: node.damage,
            parent: node,
            move: direction,
            battle: false,
          };
          break;
        }

        let picked = node.picked;
        let opened = node.opened;
        let defeated = node.defeated;
        let extra = node.damage;
        let battle = false;

        const itemIndex = itemByIndex.get(nextIndex);
        if (itemIndex !== undefined) picked |= 1 << itemIndex;
        const doorIndex = doorByIndex.get(nextIndex);
        if (doorIndex !== undefined) {
          const bit = 1 << doorIndex;
          if ((opened & bit) === 0) {
            if (stats.keys <= 0) continue;
            opened |= bit;
          }
        }
        const enemyIndex = enemyByIndex.get(nextIndex);
        if (enemyIndex !== undefined) {
          const bit = 1 << enemyIndex;
          if ((defeated & bit) === 0) {
            const foe = enemies[enemyIndex];
            if (!foe) continue;
            const current = plannerStats(game, picked, opened, items);
            const preview = previewBattle(
              { hp: game.hp - extra, atk: current.atk, def: current.def },
              foe.enemy,
            );
            if (game.hp - extra - preview.damage <= 0) continue;
            extra += preview.damage;
            defeated |= bit;
            battle = true;
          }
        }
        if (extra >= game.hp) continue;
        const key = `${nextIndex}|${picked}|${opened}|${defeated}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const next: PlanNode = {
          index: nextIndex,
          picked,
          opened,
          defeated,
          damage: extra,
          parent: node,
          move: direction,
          battle,
        };
        if (nextIndex === goalIndex) {
          goal = next;
          break;
        }
        buckets[extra]?.push(next);
      }
    }
  }

  if (!goal) {
    return {
      ok: false,
      reason: '按当前生命和钥匙，找不到能安全到达目标的路。先使用药水、寻找钥匙或提升属性。',
    };
  }

  const steps: Direction[] = [];
  let cursor: PlanNode | null = goal;
  while (cursor && cursor.parent) {
    if (cursor.move) {
      if (cursor.battle) steps.push(cursor.move, cursor.move);
      else steps.push(cursor.move);
    }
    cursor = cursor.parent;
  }
  steps.reverse();
  return {
    ok: true,
    target: goalTarget,
    steps,
    damage: goal.damage,
    keysUsed: countBits(goal.opened),
    fights: countBits(goal.defeated),
  };
}

function isSafeInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
}

const REMOVED_PATTERN = /^([0-5]):([0-8]),([0-6])$/;

function isRemovedKey(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 10) return false;
  return REMOVED_PATTERN.test(value);
}

const LOG_KINDS = new Set<LogKind>(['move', 'battle', 'item', 'system']);

function isGameStatus(value: unknown): value is GameStatus {
  return value === 'idle' || value === 'playing' || value === 'won' || value === 'lost';
}

function decodeLog(value: unknown): LogEntry[] {
  if (!Array.isArray(value) || value.length > MAX_LOG) {
    throw new Error('存档里的冒险记录格式有误。');
  }
  return value.map((entry) => {
    if (!entry || typeof entry !== 'object') {
      throw new Error('存档里的冒险记录格式有误。');
    }
    const { id, at, kind, text } = entry as Partial<LogEntry>;
    if (
      typeof id !== 'string' ||
      id.length === 0 ||
      id.length > 60 ||
      !isTimestamp(at) ||
      typeof kind !== 'string' ||
      !LOG_KINDS.has(kind as LogKind) ||
      typeof text !== 'string' ||
      text.length > MAX_LOG_TEXT
    ) {
      throw new Error('存档里的冒险记录格式有误。');
    }
    return { id, at, kind: kind as LogKind, text };
  });
}

export function decodeSave(data: Record<string, unknown>): GameSave {
  if (!data || Object.keys(data).length === 0) return blankSave();

  const {
    version,
    status,
    floor,
    x,
    y,
    hp,
    maxHp,
    atk,
    def,
    keys,
    potions,
    removed,
    steps,
    bestFloor,
    runs,
    startedAt,
    updatedAt,
    log: entries,
  } = data;

  if (version !== SAVE_VERSION) {
    throw new Error('无法读取此版本的塔内存档。');
  }
  if (!isGameStatus(status)) {
    throw new Error('存档里的爬塔状态有误。');
  }
  if (!isSafeInteger(floor, 0, FLOORS.length - 1)) {
    throw new Error('存档里的楼层有误。');
  }
  if (!isSafeInteger(maxHp, 1, 999)) {
    throw new Error('存档里的生命值有误。');
  }
  if (!isSafeInteger(hp, 0, maxHp)) {
    throw new Error('存档里的生命值有误。');
  }
  if (!isSafeInteger(atk, 1, MAX_STATS) || !isSafeInteger(def, 0, MAX_STATS)) {
    throw new Error('存档里的属性有误。');
  }
  if (!isSafeInteger(keys, 0, MAX_KEYS) || !isSafeInteger(potions, 0, MAX_POTIONS)) {
    throw new Error('存档里的行囊有误。');
  }
  if (!isSafeInteger(steps, 0, MAX_STEPS) || !isSafeInteger(runs, 0, MAX_RUNS)) {
    throw new Error('存档里的行动记录有误。');
  }
  if (!isSafeInteger(bestFloor, 0, FLOORS.length)) {
    throw new Error('存档里的最佳纪录有误。');
  }
  if (!isTimestamp(startedAt) || !isTimestamp(updatedAt)) {
    throw new Error('存档里的时间记录有误。');
  }
  const floorDef = floorAt(floor);
  if (!isSafeInteger(x, 0, MAP_WIDTH - 1) || !isSafeInteger(y, 0, MAP_HEIGHT - 1)) {
    throw new Error('存档里的位置有误。');
  }
  if (tileKindAt(floorDef, x, y) === 'wall') {
    throw new Error('存档里的位置位于墙内。');
  }
  if (!Array.isArray(removed) || removed.length > MAX_REMOVED || !removed.every(isRemovedKey)) {
    throw new Error('存档里的探索记录有误。');
  }
  const removedKeys: string[] = removed;
  if (new Set(removedKeys).size !== removedKeys.length) {
    throw new Error('存档里的探索记录重复。');
  }
  if (status === 'playing' && hp <= 0) throw new Error('存档状态与生命值不一致。');
  if (status === 'lost' && hp !== 0) throw new Error('存档状态与生命值不一致。');
  if (status === 'won' && hp <= 0) throw new Error('存档状态与生命值不一致。');

  return {
    version: SAVE_VERSION,
    status,
    floor,
    x,
    y,
    hp,
    maxHp,
    atk,
    def,
    keys,
    potions,
    removed: [...removedKeys],
    steps,
    bestFloor,
    runs,
    startedAt,
    updatedAt,
    log: decodeLog(entries),
  };
}
