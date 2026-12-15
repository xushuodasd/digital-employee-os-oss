export const GAME_VERSION = 1;
export const TOTAL_TURNS = 10;
export const MAX_UPGRADE_LEVEL = 3;
export const MAX_HISTORY = 40;
export const MAX_HISTORY_TEXT = 240;
export const MAX_SEEN = 40;
export const MAX_FLAGS = 12;
export const VICTORY_FLOOR = 50;

export const RESOURCE_KEYS = ['authority', 'support', 'army', 'coffers'] as const;
export type ResourceKey = (typeof RESOURCE_KEYS)[number];
export type Resources = Record<ResourceKey, number>;

export const RESOURCE_LABELS: Record<ResourceKey, string> = {
  authority: '威望',
  support: '民心',
  army: '兵甲',
  coffers: '钱粮',
};

export const RESOURCE_HINTS: Record<ResourceKey, string> = {
  authority: '朝臣与州郡是否服从号令',
  support: '百姓是否愿意继续供养朝廷',
  army: '可调动的京师与边军',
  coffers: '府库中可支用的钱粮',
};

export const UPGRADE_KEYS = ['land', 'exam', 'farm', 'drill'] as const;
export type UpgradeKey = (typeof UPGRADE_KEYS)[number];
export type Upgrades = Record<UpgradeKey, number>;

export const UPGRADES: Record<
  UpgradeKey,
  { name: string; description: string; perTurn: string; baseCost: number }
> = {
  land: {
    name: '均田令',
    description: '清查隐田，把荒地分给流民与归乡农户。',
    perTurn: '每季民心 +2',
    baseCost: 14,
  },
  exam: {
    name: '察举制',
    description: '由州郡举贤，绕开垄断乡议的旧族。',
    perTurn: '每季威望 +2',
    baseCost: 16,
  },
  farm: {
    name: '屯田制',
    description: '令军士且耕且守，减轻转运损耗。',
    perTurn: '每季钱粮 +3',
    baseCost: 12,
  },
  drill: {
    name: '校阅军',
    description: '定期简练士卒，淘汰空额与老弱。',
    perTurn: '每季兵甲 +2',
    baseCost: 15,
  },
};

export type RoleId = 'emperor' | 'vassal' | 'commoner';

export type Role = {
  id: RoleId;
  name: string;
  subtitle: string;
  description: string;
  trait: string;
  opening: string;
  income: Resources;
  resources: Resources;
};

function resources(authority: number, support: number, army: number, coffers: number): Resources {
  return { authority, support, army, coffers };
}

export const ROLES: Record<RoleId, Role> = {
  emperor: {
    id: 'emperor',
    name: '幼主临朝',
    subtitle: '少帝 · 正统之困',
    description:
      '玉玺在你手中，京畿的兵符却分属三家。士族观望，内侍弄权，你必须在名分耗尽之前真正握住朝政。',
    trait: '正统名分：每季威望 +1；京师兵少，每季兵甲 -1。',
    opening:
      '你在铜雀台的更漏声中醒来，记忆里是两千年后的史书。此刻你是汉室少帝，玉玺在手，却调不动京畿一兵一卒。',
    income: resources(1, 0, -1, 0),
    resources: resources(62, 46, 34, 42),
  },
  vassal: {
    id: 'vassal',
    name: '宗室藩王',
    subtitle: '强藩 · 功高震主',
    description:
      '你坐镇北境，甲士如林，粮道自足。朝廷忌惮你的兵权，边民却只认你的王旗。进京勤王，还是割据自保？',
    trait: '强藩劲旅：每季兵甲 +1；功高震主，每季威望 -1。',
    opening:
      '你在北境王帐中醒来，记忆里是两千年后的史书。帐外铁骑候令，京中诏书却句句试探。你握有汉室最锋利的一把刀。',
    income: resources(-1, 0, 1, 0),
    resources: resources(40, 42, 60, 36),
  },
  commoner: {
    id: 'commoner',
    name: '寒门宗亲',
    subtitle: '布衣 · 民心所向',
    description:
      '你没有封国与私兵，只有流民口耳相传的仁名。乱世里，民心既能载舟，也能在一场饥荒后消散。',
    trait: '布衣之望：每季民心 +1；根基浅薄，每季钱粮 -1。',
    opening:
      '你在破败的宗祠中醒来，记忆里是两千年后的史书。你没有封国与私兵，只有乡老愿意听你一言。乱世第一次把选择交到你手里。',
    income: resources(0, 1, 0, -1),
    resources: resources(34, 60, 38, 32),
  },
};

export const ROLE_LIST: readonly Role[] = [ROLES.emperor, ROLES.vassal, ROLES.commoner];

export const KNOWN_FLAGS = [
  'clan_pact',
  'debt',
  'north_win',
  'eunuch_purged',
  'general_kin',
] as const;

type ChoiceRequirement = { resource: ResourceKey; min: number };

export type GameChoice = {
  id: string;
  label: string;
  result: string;
  effects: Partial<Resources>;
  requires?: readonly ChoiceRequirement[];
  addFlags?: readonly string[];
  removeFlags?: readonly string[];
};

export type EventIgnore = {
  result: string;
  effects: Partial<Resources>;
  addFlags?: readonly string[];
  removeFlags?: readonly string[];
};

export type GameEvent = {
  id: string;
  category: string;
  title: string;
  body: string;
  minTurn: number;
  requires?: (state: GameState) => boolean;
  choices: readonly GameChoice[];
  ignore: EventIgnore;
};

export type PendingEvent = { eventId: string; dueTurn: number };
export type HistoryKind = 'event' | 'choice' | 'settlement' | 'upgrade' | 'ending';
export type HistoryEntry = { turn: number; kind: HistoryKind; text: string };
export type EndingKind = 'victory' | 'defeat';
export type Ending = {
  kind: EndingKind;
  title: string;
  reason: string;
  advice: string;
  turn: number;
};
export type GameStatus = 'campaign' | EndingKind;

export type GameState = {
  version: 1;
  seed: number;
  rngState: number;
  roleId: RoleId | null;
  turn: number;
  resources: Resources;
  upgrades: Upgrades;
  flags: string[];
  seen: string[];
  pending: PendingEvent | null;
  history: HistoryEntry[];
  status: GameStatus;
  ending: Ending | null;
};

function zeroResources(): Resources {
  return { authority: 0, support: 0, army: 0, coffers: 0 };
}

function zeroUpgrades(): Upgrades {
  return { land: 0, exam: 0, farm: 0, drill: 0 };
}

export function emptyGameState(): GameState {
  return {
    version: 1,
    seed: 0,
    rngState: 0,
    roleId: null,
    turn: 1,
    resources: zeroResources(),
    upgrades: zeroUpgrades(),
    flags: [],
    seen: [],
    pending: null,
    history: [],
    status: 'campaign',
    ending: null,
  };
}

export function nextSeed(): number {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buffer = new Uint32Array(1);
    crypto.getRandomValues(buffer);
    return buffer[0] ?? 0;
  }
  return Date.now() >>> 0;
}

export function randomStep(seed: number): { value: number; state: number } {
  const state = (seed + 0x6d2b79f5) >>> 0;
  let mixed = state;
  mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
  mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
  return { value: ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296, state };
}

function clampMeter(value: number): number {
  return Math.max(0, Math.min(100, value));
}

export function applyEffects(current: Resources, effects: Partial<Resources>): Resources {
  return {
    authority: clampMeter(current.authority + (effects.authority ?? 0)),
    support: clampMeter(current.support + (effects.support ?? 0)),
    army: clampMeter(current.army + (effects.army ?? 0)),
    coffers: clampMeter(current.coffers + (effects.coffers ?? 0)),
  };
}

function resourceDelta(before: Resources, after: Resources): Partial<Resources> {
  const delta: Partial<Resources> = {};
  for (const key of RESOURCE_KEYS) {
    const change = after[key] - before[key];
    if (change !== 0) delta[key] = change;
  }
  return delta;
}

export function effectsSummary(effects: Partial<Resources>): string {
  const parts = RESOURCE_KEYS.flatMap((key) => {
    const change = effects[key];
    if (!change) return [];
    return [`${RESOURCE_LABELS[key]} ${change > 0 ? '+' : ''}${change}`];
  });
  return parts.length ? parts.join(' · ') : '无即时变化';
}

function deltaSummary(before: Resources, after: Resources): string {
  return effectsSummary(resourceDelta(before, after));
}

export function requirementSummary(requirements: readonly ChoiceRequirement[]): string {
  return requirements.map((item) => `${RESOURCE_LABELS[item.resource]} ≥ ${item.min}`).join('、');
}

export function incomeFor(state: Pick<GameState, 'roleId' | 'resources' | 'upgrades'>): Resources {
  const trait = state.roleId ? ROLES[state.roleId].income : zeroResources();
  const upkeep = Math.floor(state.resources.army / 30);
  return {
    authority:
      1 + state.upgrades.exam * 2 + (state.resources.support < 30 ? -1 : 0) + trait.authority,
    support: 1 + state.upgrades.land * 2 + (state.resources.coffers < 25 ? -2 : 0) + trait.support,
    army: 1 + state.upgrades.drill * 2 + (state.resources.coffers < 20 ? -1 : 0) + trait.army,
    coffers: 3 + state.upgrades.farm * 3 - upkeep + trait.coffers,
  };
}

export function upgradeCost(key: UpgradeKey, level: number): number {
  return UPGRADES[key].baseCost * (level + 1);
}

function withUpgradeLevel(upgrades: Upgrades, key: UpgradeKey, level: number): Upgrades {
  switch (key) {
    case 'land':
      return { ...upgrades, land: level };
    case 'exam':
      return { ...upgrades, exam: level };
    case 'farm':
      return { ...upgrades, farm: level };
    case 'drill':
      return { ...upgrades, drill: level };
    default:
      return upgrades;
  }
}

export function canBuyUpgrade(state: GameState, key: UpgradeKey): boolean {
  const level = state.upgrades[key];
  return (
    state.status === 'campaign' &&
    level < MAX_UPGRADE_LEVEL &&
    state.resources.coffers >= upgradeCost(key, level)
  );
}

function applyFlags(
  flags: string[],
  change: { addFlags?: readonly string[]; removeFlags?: readonly string[] },
): string[] {
  const removed = new Set(change.removeFlags ?? []);
  const next = flags.filter((flag) => !removed.has(flag));
  for (const flag of change.addFlags ?? []) {
    if (!next.includes(flag)) next.push(flag);
  }
  return next.slice(0, MAX_FLAGS);
}

function addHistory(state: GameState, kind: HistoryKind, text: string): GameState {
  const clipped = text.length > MAX_HISTORY_TEXT ? `${text.slice(0, MAX_HISTORY_TEXT - 1)}…` : text;
  const entry: HistoryEntry = { turn: state.turn, kind, text: clipped };
  return { ...state, history: [...state.history, entry].slice(-MAX_HISTORY) };
}

const COURT_EVENT: GameEvent = {
  id: 'court',
  category: '朝议',
  title: '朝会无决',
  body: '朝会之上，三公九卿各执一词。天下并不缺急务，缺的是你的决断。',
  minTurn: 1,
  choices: [
    {
      id: 'reform',
      label: '整饬吏治',
      result: '你罢黜数名冗官，政令终于能出宫门。',
      effects: { authority: 4, support: -1, coffers: -4 },
      requires: [{ resource: 'coffers', min: 4 }],
    },
    {
      id: 'relief',
      label: '巡行郡县',
      result: '你亲至田间，父老夹道，郡守不敢再报虚账。',
      effects: { support: 5, coffers: -5 },
      requires: [{ resource: 'coffers', min: 5 }],
    },
    {
      id: 'drill',
      label: '阅兵京畿',
      result: '旌旗蔽日，京畿震动，至少这个月没人敢轻视朝廷。',
      effects: { army: 4, coffers: -3 },
      requires: [{ resource: 'coffers', min: 3 }],
    },
  ],
  ignore: {
    result: '朝议无果而散，百官各自揣摩你的沉默。',
    effects: { authority: -2 },
  },
};

export const EVENTS: readonly GameEvent[] = [
  {
    id: 'famine',
    category: '民生',
    title: '流民载道',
    body: '关中大旱，流民扶老携幼涌入京畿。城外粥棚前，哭声与风声混在一处。',
    minTurn: 1,
    requires: (state) => state.resources.coffers < 32 || state.resources.support < 45,
    choices: [
      {
        id: 'open-granary',
        label: '开仓放粮',
        result: '粮车出城，饥民跪谢。府库的米袋肉眼可见地瘪下去。',
        effects: { coffers: -10, support: 9, authority: 2 },
        requires: [{ resource: 'coffers', min: 10 }],
      },
      {
        id: 'conscript',
        label: '募流民为兵',
        result: '青壮入营，老弱仍散在城外。你多了一支兵，也多了一份债。',
        effects: { army: 7, support: 2, coffers: -3 },
        requires: [{ resource: 'coffers', min: 3 }],
      },
      {
        id: 'expel',
        label: '遣返原籍',
        result: '官吏驱散流民，京畿暂静，怨声却沿官道传开。',
        effects: { support: -6, authority: 2 },
      },
    ],
    ignore: {
      result: '流民冻毙于道，民怨沸腾。',
      effects: { support: -8, authority: -3 },
    },
  },
  {
    id: 'pay',
    category: '军务',
    title: '军饷告急',
    body: '北军都尉捧来空饷簿：三营将士已两季未领全饷，营中鼓噪。',
    minTurn: 1,
    requires: (state) => state.resources.army >= 38 || state.resources.coffers < 25,
    choices: [
      {
        id: 'pay-all',
        label: '如数发饷',
        result: '军心稍安，百姓却要多缴一季口赋。',
        effects: { coffers: -12, army: 6, support: -1 },
        requires: [{ resource: 'coffers', min: 12 }],
      },
      {
        id: 'trim',
        label: '裁撤老弱',
        result: '老弱解甲归田，营伍精干，骂声与谢恩声同在。',
        effects: { army: -8, coffers: 8, support: 2 },
      },
      {
        id: 'promote',
        label: '以爵赏抵饷',
        result: '军士得爵位而少实利，议论在营中悄悄传开。',
        effects: { authority: -5, army: 4, coffers: -2 },
        requires: [{ resource: 'coffers', min: 2 }],
      },
    ],
    ignore: {
      result: '营啸四起，逃卒塞道。',
      effects: { army: -8, support: -3 },
    },
  },
  {
    id: 'clan',
    category: '朝堂',
    title: '士族联名',
    body: '裴、田两家联名上书，请以门第举官。简牍堆满尚书案。',
    minTurn: 1,
    requires: (state) => state.resources.authority < 58,
    choices: [
      {
        id: 'grant',
        label: '允其请托',
        result: '士族献上钱粮，门生故吏随即布满州郡。',
        effects: { authority: -3, support: -2, coffers: 10 },
        addFlags: ['clan_pact'],
      },
      {
        id: 'refuse',
        label: '当廷驳斥',
        result: '你当殿掷简，寒门称快，士族侧目。',
        effects: { authority: 8, support: -4 },
        requires: [{ resource: 'authority', min: 28 }],
      },
      {
        id: 'select',
        label: '择贤而用',
        result: '你绕过门第，只取三策，朝议稍平。',
        effects: { authority: 4, support: 2, coffers: -4 },
        requires: [{ resource: 'coffers', min: 4 }],
      },
    ],
    ignore: {
      result: '朝令不出宫门，士族各自为政。',
      effects: { authority: -5 },
    },
  },
  {
    id: 'border',
    category: '边疆',
    title: '北境烽烟',
    body: '斥候来报，鲜卑骑兵越塞南下，云中三县告急。',
    minTurn: 2,
    choices: [
      {
        id: 'campaign',
        label: '御驾亲征',
        result: '你亲临前线，胡骑退走，边人歌之。',
        effects: { army: -6, authority: 10, support: 2, coffers: -8 },
        requires: [
          { resource: 'army', min: 40 },
          { resource: 'coffers', min: 8 },
        ],
        addFlags: ['north_win'],
      },
      {
        id: 'fortify',
        label: '坚壁清野',
        result: '边民内迁，城垒得存，田野却荒芜了。',
        effects: { support: -3, army: 2, coffers: -2 },
        requires: [{ resource: 'coffers', min: 2 }],
      },
      {
        id: 'tribute',
        label: '遣使和亲',
        result: '边烽暂息，宗女远嫁，朝野议论纷纷。',
        effects: { authority: -6, coffers: -6, army: 2, support: 3 },
        requires: [{ resource: 'coffers', min: 6 }],
      },
    ],
    ignore: {
      result: '云中失守，边民死者相枕。',
      effects: { army: -8, support: -5 },
    },
  },
  {
    id: 'locust',
    category: '民生',
    title: '蝗旱交加',
    body: '河东蝗起，遮天蔽日。麦田只剩枯秆，郡守跪在阶下请罪。',
    minTurn: 2,
    choices: [
      {
        id: 'relief',
        label: '开仓赈济',
        result: '官仓依次开启，饥民在县衙外排成长队。',
        effects: { coffers: -9, support: 8, authority: 1 },
        requires: [{ resource: 'coffers', min: 9 }],
      },
      {
        id: 'pray',
        label: '祭天祈雨',
        result: '礼官斋戒三日，天未下雨，人心却稍定。',
        effects: { authority: 4, support: -2, coffers: -3 },
        requires: [{ resource: 'coffers', min: 3 }],
      },
      {
        id: 'tax',
        label: '加征剿蝗',
        result: '府库稍充，乡里却把新税与蝗虫并列咒骂。',
        effects: { coffers: 6, support: -7 },
      },
    ],
    ignore: {
      result: '蝗虫过境，秋粮绝收。',
      effects: { support: -7, coffers: -3 },
    },
  },
  {
    id: 'eunuch',
    category: '朝堂',
    title: '内侍擅权',
    body: '中常侍曹安把持诏令，百官奏章先入其手。昨夜，他竟矫诏调走北军一营。',
    minTurn: 3,
    requires: (state) => state.resources.authority < 65 && !state.flags.includes('eunuch_purged'),
    choices: [
      {
        id: 'purge',
        label: '收其兵符',
        result: '曹安下狱，北军归营，宫省为之一清。',
        effects: { authority: 7, army: -3 },
        addFlags: ['eunuch_purged'],
      },
      {
        id: 'use',
        label: '借其耳目',
        result: '你暂用其能，内廷消息灵通，朝臣却更加离心。',
        effects: { authority: -4, support: -2, coffers: 6 },
      },
      {
        id: 'wait',
        label: '容忍观望',
        result: '你按下此事，宫中人人心照不宣。',
        effects: { support: 2, authority: -3 },
      },
    ],
    ignore: {
      result: '诏令多出私门，百官只知曹常侍。',
      effects: { authority: -6, coffers: -4 },
    },
  },
  {
    id: 'flood',
    category: '民生',
    title: '河决千里',
    body: '大河于白马津决口，三郡成泽。老弱攀上屋脊，等待舟楫。',
    minTurn: 3,
    choices: [
      {
        id: 'levee',
        label: '征民修堤',
        result: '万人负土，决口合龙，河岸上哭声与夯声混成一片。',
        effects: { coffers: -10, support: 6, army: -2 },
        requires: [{ resource: 'coffers', min: 10 }],
      },
      {
        id: 'move',
        label: '迁民高地',
        result: '新聚落沿山而建，虽苦有安。',
        effects: { coffers: -6, support: 4, authority: 1 },
        requires: [{ resource: 'coffers', min: 6 }],
      },
      {
        id: 'blame',
        label: '委罪郡守',
        result: '郡守免官，水患依旧。',
        effects: { authority: 2, support: -6 },
      },
    ],
    ignore: {
      result: '水退之后，疫病又起。',
      effects: { support: -9, coffers: -4 },
    },
  },
  {
    id: 'general',
    category: '军务',
    title: '骄将拥兵',
    body: '镇北将军梁骧在军中私授校尉，部曲只知将军号令，不知朝廷。',
    minTurn: 3,
    requires: (state) => state.resources.army >= 52 && !state.flags.includes('general_kin'),
    choices: [
      {
        id: 'strip',
        label: '削其兵权',
        result: '梁骧交印还朝，军中哗然后定。',
        effects: { army: -9, authority: 8, support: 1 },
        requires: [{ resource: 'authority', min: 38 }],
      },
      {
        id: 'reward',
        label: '厚赏安抚',
        result: '金帛入营，梁骧暂无异动。',
        effects: { coffers: -11, army: 5 },
        requires: [{ resource: 'coffers', min: 11 }],
      },
      {
        id: 'marry',
        label: '结为姻亲',
        result: '宗女下嫁，梁骧成为外戚，朝中多了一层牵绊。',
        effects: { authority: -3, army: 7, support: 2 },
        addFlags: ['general_kin'],
      },
    ],
    ignore: {
      result: '梁骧自署官吏，朝廷只能追认。',
      effects: { authority: -8, army: 3 },
    },
  },
  {
    id: 'scholars',
    category: '朝堂',
    title: '太学清议',
    body: '太学生聚于阙下，议论朝政，要求开言路、清吏治。',
    minTurn: 3,
    requires: (state) => state.resources.support >= 48,
    choices: [
      {
        id: 'academy',
        label: '开太学、置博士',
        result: '太学重开，士人归心，清议渐渐转向称颂。',
        effects: { coffers: -8, authority: 6, support: 4 },
        requires: [{ resource: 'coffers', min: 8 }],
      },
      {
        id: 'censor',
        label: '禁私议',
        result: '言路闭塞，士人转相腹诽。',
        effects: { authority: 4, support: -7 },
      },
      {
        id: 'listen',
        label: '听之任之',
        result: '清议渐成风气，朝廷威仪稍损。',
        effects: { support: 3, authority: -2 },
      },
    ],
    ignore: {
      result: '士人散去，或投奔州郡。',
      effects: { authority: -4, support: -3 },
    },
  },
  {
    id: 'merchants',
    category: '经济',
    title: '商路断绝',
    body: '关隘多设税卡，商旅裹足。洛阳米价一旬三涨，市井萧条。',
    minTurn: 2,
    requires: (state) => state.resources.coffers < 42,
    choices: [
      {
        id: 'open',
        label: '轻关税、通商路',
        result: '商车复行，市井渐活，地方豪商也重新有了议价之力。',
        effects: { coffers: 10, support: 3, authority: -2 },
      },
      {
        id: 'monopoly',
        label: '官营盐铁',
        result: '府库充盈，民间私盐四起。',
        effects: { coffers: 14, support: -6, authority: 2 },
      },
      {
        id: 'borrow',
        label: '借贷于豪商',
        result: '借得钱粮，也欠下一纸人情。',
        effects: { coffers: 12, authority: -5 },
        addFlags: ['debt'],
      },
    ],
    ignore: {
      result: '商路彻底断绝，百物腾贵。',
      effects: { coffers: -4, support: -3 },
    },
  },
  {
    id: 'prophecy',
    category: '朝堂',
    title: '谶纬流言',
    body: "有方士在洛水刻下谶文：'汉祚将尽，真人当出。' 数日间传遍三辅。",
    minTurn: 5,
    requires: (state) => state.resources.authority < 72,
    choices: [
      {
        id: 'reform',
        label: '顺天改元',
        result: '新元号颁行天下，人心稍安。',
        effects: { authority: 6, support: 2, coffers: -6 },
        requires: [{ resource: 'coffers', min: 6 }],
      },
      {
        id: 'investigate',
        label: '追查妖言',
        result: '方士下狱，牵连数百人，无人再敢公开议论。',
        effects: { authority: 3, support: -5 },
      },
      {
        id: 'ignore',
        label: '置若罔闻',
        result: '流言愈演愈烈，连宫中侍从也在私下传抄。',
        effects: { support: -1, authority: -4 },
      },
    ],
    ignore: {
      result: '谶文被编成歌谣，传唱市井。',
      effects: { authority: -5, support: -3 },
    },
  },
  {
    id: 'harvest',
    category: '民生',
    title: '丰年劝农',
    body: '今年风调雨顺，洛南稻穗垂金。郡守请减免田租，以劝农桑。',
    minTurn: 3,
    choices: [
      {
        id: 'reduce',
        label: '减免田租',
        result: '农人感悦，乡里立碑，府库却要收紧一季。',
        effects: { coffers: -8, support: 10 },
        requires: [{ resource: 'coffers', min: 8 }],
      },
      {
        id: 'store',
        label: '广积仓廪',
        result: '新粮入仓，朝廷终于有了些底气。',
        effects: { coffers: 8, support: 2 },
      },
      {
        id: 'labor',
        label: '征发徭役',
        result: '宫室与驰道同时动工，乡间却少了收麦的人。',
        effects: { coffers: 6, support: -8, army: 2 },
      },
    ],
    ignore: {
      result: '粮价平稳，只是无人感念朝廷。',
      effects: { support: -2, coffers: 2 },
    },
  },
  {
    id: 'succession',
    category: '朝堂',
    title: '宗室请立',
    body: '宗正卿率诸王入朝，请早立储君以安天下。你尚无子嗣。',
    minTurn: 6,
    requires: (state) => state.resources.authority < 62,
    choices: [
      {
        id: 'adopt',
        label: '择宗室子嗣',
        result: '储位既定，朝野稍安，宗室也把筹码押在了你这一边。',
        effects: { authority: 6, support: 3, coffers: -6 },
        requires: [{ resource: 'coffers', min: 6 }],
      },
      {
        id: 'postpone',
        label: '悬而不决',
        result: '诸王失望而去，流言暗生。',
        effects: { authority: -4, support: -2 },
      },
      {
        id: 'refuse',
        label: '断然拒绝',
        result: '你重申大权在朕，宗室失色。',
        effects: { authority: 3, support: -5 },
      },
    ],
    ignore: {
      result: '宗室各立私议，朝局暗流汹涌。',
      effects: { authority: -6, support: -2 },
    },
  },
  {
    id: 'final',
    category: '决战',
    title: '洛阳风云',
    body: '十季将满，天下州郡或附或叛。诸侯会于洛阳城外，等你给出最后答案。',
    minTurn: 9,
    choices: [
      {
        id: 'alliance',
        label: '会盟诸侯',
        result: '歃血为盟，诸侯奉你为共主。汉室第一次真正压过了地方。',
        effects: { authority: 8, support: 6, army: 4, coffers: -10 },
        requires: [
          { resource: 'authority', min: 45 },
          { resource: 'coffers', min: 10 },
        ],
      },
      {
        id: 'hold',
        label: '固守京师',
        result: '京师如铁桶，诸侯各怀心思而退。',
        effects: { army: 6, authority: 4, support: 2, coffers: -8 },
        requires: [
          { resource: 'army', min: 40 },
          { resource: 'coffers', min: 8 },
        ],
      },
      {
        id: 'abdicate',
        label: '禅让避祸',
        result: '你交出玉玺，只求保全宗庙。史官落笔时停了很久。',
        effects: { authority: -18, support: -8 },
      },
    ],
    ignore: {
      result: '诸侯入城，汉室名存实亡。',
      effects: { authority: -12, support: -10, army: -7 },
    },
  },
  {
    id: 'clan_due',
    category: '朝堂',
    title: '豪强索报',
    body: '裴、田两家持先前盟约而来，请以三州盐铁之利自专。',
    minTurn: 2,
    requires: (state) => state.flags.includes('clan_pact'),
    choices: [
      {
        id: 'honor',
        label: '践约酬功',
        result: '士族得利，暂且与你同心，州郡官署却多了一层门第影子。',
        effects: { coffers: -12, support: 4, authority: -2 },
        requires: [{ resource: 'coffers', min: 12 }],
        removeFlags: ['clan_pact'],
      },
      {
        id: 'break',
        label: '当众毁约',
        result: '你撕毁盟约，士族震动，寒门称快。',
        effects: { authority: 7, support: -5 },
        removeFlags: ['clan_pact'],
      },
      {
        id: 'delay',
        label: '再议此事',
        result: '两家悻悻而归，盟约蒙尘。',
        effects: { support: -3, authority: -1 },
      },
    ],
    ignore: {
      result: '士族转投他处，朝中少了一臂。',
      effects: { authority: -5, support: -4 },
      removeFlags: ['clan_pact'],
    },
  },
  {
    id: 'debt_due',
    category: '经济',
    title: '债主临门',
    body: '洛阳豪商持券而来，本息已翻一倍。市井都在看你如何还债。',
    minTurn: 3,
    requires: (state) => state.flags.includes('debt'),
    choices: [
      {
        id: 'repay',
        label: '如数偿还',
        result: '商贾称颂，朝廷信用得存。',
        effects: { coffers: -15, authority: 4 },
        requires: [{ resource: 'coffers', min: 15 }],
        removeFlags: ['debt'],
      },
      {
        id: 'rollover',
        label: '再借一年',
        result: '债上加债，商贾笑而不语。',
        effects: { coffers: 4, authority: -6 },
      },
      {
        id: 'default',
        label: '赖账不还',
        result: '商贾闭市，百物腾贵，朝廷信用随之一空。',
        effects: { authority: -8, support: -4, coffers: 1 },
        removeFlags: ['debt'],
      },
    ],
    ignore: {
      result: '债券被四处传示，朝廷信用扫地。',
      effects: { authority: -6, support: -2 },
      removeFlags: ['debt'],
    },
  },
  {
    id: 'north_glory',
    category: '边疆',
    title: '燕然勒石',
    body: '北征大捷的消息传回，边人请为你在燕然山勒石记功。',
    minTurn: 3,
    requires: (state) => state.flags.includes('north_win'),
    choices: [
      {
        id: 'celebrate',
        label: '大飨三军',
        result: '三军山呼万岁，边功化为朝威。',
        effects: { coffers: -8, army: 5, authority: 6 },
        requires: [{ resource: 'coffers', min: 8 }],
      },
      {
        id: 'settle',
        label: '移民实边',
        result: '边地渐成郡县，胡骑不敢南下。',
        effects: { support: 3, coffers: -5, army: 4 },
        requires: [{ resource: 'coffers', min: 5 }],
      },
      {
        id: 'humble',
        label: '辞而不受',
        result: '你辞让边功，天下称颂。',
        effects: { authority: 3, support: 4, army: 1 },
      },
    ],
    ignore: {
      result: '边功无人张扬，渐渐被人遗忘。',
      effects: { authority: -2, army: -2 },
    },
  },
  COURT_EVENT,
];

const EVENT_MAP = new Map(EVENTS.map((event) => [event.id, event] as const));
const EVENT_IDS = new Set(EVENTS.map((event) => event.id));

export function findEvent(id: string): GameEvent | undefined {
  return EVENT_MAP.get(id);
}

export function canChoose(state: GameState, choice: GameChoice): boolean {
  return (choice.requires ?? []).every(
    (requirement) => state.resources[requirement.resource] >= requirement.min,
  );
}

function drawNext(state: GameState): GameState {
  const eligible = EVENTS.filter(
    (event) =>
      event.id !== COURT_EVENT.id &&
      event.minTurn <= state.turn &&
      (!event.requires || event.requires(state)),
  );
  const pool = eligible.length ? eligible : [COURT_EVENT];
  const unseen = pool.filter((event) => !state.seen.includes(event.id));
  const candidates = unseen.length ? unseen : pool;
  const step = randomStep(state.rngState);
  const index = Math.min(Math.floor(step.value * candidates.length), candidates.length - 1);
  const event = candidates[index];
  if (!event) return state;
  const pending: PendingEvent = {
    eventId: event.id,
    dueTurn: Math.min(state.turn + 1, TOTAL_TURNS),
  };
  const seen = state.seen.includes(event.id)
    ? state.seen
    : [...state.seen, event.id].slice(-MAX_SEEN);
  return addHistory(
    { ...state, rngState: step.state, pending, seen },
    'event',
    `史官呈报：${event.category}「${event.title}」`,
  );
}

const DEFEATS: Record<ResourceKey, { reason: string; advice: string }> = {
  support: {
    reason: '民心尽失，流民冲入宫门，你的朝廷在民变中崩塌。',
    advice: '民心是根基：开仓、减租、兴修均田令都能提升每季民心。',
  },
  army: {
    reason: '兵甲散尽，边军倒戈，京城已无兵可守。',
    advice: '兵甲不可废：发饷、校阅军与亲征都能补回兵甲。',
  },
  coffers: {
    reason: '府库见底，百官无俸、军士无饷，朝廷自行瓦解。',
    advice: '钱粮是血脉：屯田制与轻税通商可稳定每季收入。',
  },
  authority: {
    reason: '威望扫地，群臣在朝会上逼你退位。',
    advice: '威望来自决断：察举制、当廷驳斥与边功都能积累威望。',
  },
};

function finishGame(
  state: GameState,
  kind: EndingKind,
  title: string,
  reason: string,
  advice: string,
): GameState {
  const ending: Ending = { kind, title, reason, advice, turn: state.turn };
  return addHistory(
    { ...state, status: kind, pending: null, ending },
    'ending',
    `${title}：${reason}`,
  );
}

function collapse(state: GameState): GameState | null {
  for (const key of ['support', 'army', 'coffers', 'authority'] as const) {
    if (state.resources[key] <= 0) {
      const defeat = DEFEATS[key];
      return finishGame(
        state,
        'defeat',
        '国祚断绝',
        `${defeat.reason}（${RESOURCE_LABELS[key]}归零）`,
        defeat.advice,
      );
    }
  }
  return null;
}

function settleEnding(state: GameState): GameState {
  if (state.resources.authority >= VICTORY_FLOOR && state.resources.support >= VICTORY_FLOOR) {
    return finishGame(
      state,
      'victory',
      '汉祚中兴',
      `十季已满，威望 ${state.resources.authority}、民心 ${state.resources.support}。州郡归心，四夷来朝。`,
      '十季内保持威望与民心不低于 50，并留出应对突发事件的余量。',
    );
  }
  return finishGame(
    state,
    'defeat',
    '功败垂成',
    `十季已满，威望 ${state.resources.authority}、民心 ${state.resources.support}，未达中兴所需的 50。`,
    '优先兴修察举与均田，并把期限事件在到期前处理掉。',
  );
}

function endTurn(state: GameState): GameState {
  let next: GameState = { ...state, turn: state.turn + 1 };
  const beforeSettlement = next.resources;
  const settled = applyEffects(beforeSettlement, incomeFor(state));
  next = { ...next, resources: settled };
  const settlement = deltaSummary(beforeSettlement, settled);
  next = addHistory(
    next,
    'settlement',
    settlement === '无即时变化' ? '季末结算：各项收支相抵。' : `季末结算：${settlement}。`,
  );

  const collapsed = collapse(next);
  if (collapsed) return collapsed;

  if (next.pending && next.turn > next.pending.dueTurn) {
    const event = findEvent(next.pending.eventId);
    if (event) {
      const beforeIgnore = next.resources;
      const afterIgnore = applyEffects(beforeIgnore, event.ignore.effects);
      const flags = applyFlags(next.flags, event.ignore);
      next = addHistory(
        { ...next, resources: afterIgnore, flags, pending: null },
        'choice',
        `逾期未决：${event.ignore.result}（${deltaSummary(beforeIgnore, afterIgnore)}）`,
      );
      const expired = collapse(next);
      if (expired) return expired;
    } else {
      next = { ...next, pending: null };
    }
  }

  if (next.turn > TOTAL_TURNS) return settleEnding(next);
  if (next.pending) return next;
  return drawNext(next);
}

export function startCampaign(roleId: RoleId, seed = nextSeed()): GameState {
  const role = ROLES[roleId];
  const base: GameState = {
    version: 1,
    seed: seed >>> 0,
    rngState: seed >>> 0,
    roleId,
    turn: 1,
    resources: { ...role.resources },
    upgrades: zeroUpgrades(),
    flags: [],
    seen: [],
    pending: null,
    history: [],
    status: 'campaign',
    ending: null,
  };
  return drawNext(addHistory(base, 'event', role.opening));
}

export function resolveChoice(state: GameState, choiceId: string): GameState {
  if (state.status !== 'campaign' || !state.pending) return state;
  const event = findEvent(state.pending.eventId);
  if (!event) return state;
  const choice = event.choices.find((item) => item.id === choiceId);
  if (!choice || !canChoose(state, choice)) return state;
  const before = state.resources;
  const after = applyEffects(before, choice.effects);
  const flags = applyFlags(state.flags, choice);
  let next: GameState = { ...state, resources: after, flags, pending: null };
  next = addHistory(
    next,
    'choice',
    `你选择「${choice.label}」：${choice.result}（${deltaSummary(before, after)}）`,
  );
  const collapsed = collapse(next);
  if (collapsed) return collapsed;
  return endTurn(next);
}

export function deferTurn(state: GameState): GameState {
  if (state.status !== 'campaign' || !state.pending) return state;
  const event = findEvent(state.pending.eventId);
  const title = event ? `「${event.title}」` : '当前急务';
  return endTurn(addHistory(state, 'choice', `你将${title}暂且搁置，先理一季政务。`));
}

export function buyUpgrade(state: GameState, key: UpgradeKey): GameState {
  if (state.status !== 'campaign') return state;
  const level = state.upgrades[key];
  if (level >= MAX_UPGRADE_LEVEL) return state;
  const cost = upgradeCost(key, level);
  if (state.resources.coffers < cost) return state;
  const resources = { ...state.resources, coffers: state.resources.coffers - cost };
  const upgrades = withUpgradeLevel(state.upgrades, key, level + 1);
  const next = addHistory(
    { ...state, resources, upgrades },
    'upgrade',
    `兴修「${UPGRADES[key].name}」至 ${level + 1} 级，耗钱粮 ${cost}；${UPGRADES[key].perTurn}。`,
  );
  return collapse(next) ?? next;
}

export function deadlineText(pending: PendingEvent, turn: number): string {
  return pending.dueTurn <= turn ? '本季末是最后期限' : `限第 ${pending.dueTurn} 季前决断`;
}

export function eventCause(eventId: string, state: GameState): string {
  const { authority, support, army, coffers } = state.resources;
  switch (eventId) {
    case 'famine':
      return `府库钱粮 ${coffers}、民心 ${support}：赈济与军饷只能先顾一头。`;
    case 'pay':
      return `兵甲 ${army}，军饷每季都在消耗钱粮。`;
    case 'clan':
      return `你的威望只有 ${authority}，士族正在试探新朝的底线。`;
    case 'border':
      return `兵甲 ${army}，边郡守军不断请援。`;
    case 'locust':
      return `民心 ${support}，若赈济迟缓，蝗灾会与流民之患合流。`;
    case 'eunuch':
      return `威望 ${authority}，宫省之内已有人敢借天子之名。`;
    case 'flood':
      return `钱粮 ${coffers}，修堤、迁民、赈济都在同一本账上。`;
    case 'general':
      return `兵甲 ${army}，其中近半只听梁骧调遣。`;
    case 'scholars':
      return `民心 ${support}，清议正盛，既可为你所用，也可能反噬。`;
    case 'merchants':
      return `钱粮 ${coffers}，官府既缺税入，又怕豪商坐大。`;
    case 'prophecy':
      return `威望 ${authority}，流言正从你最薄弱处撬动人心。`;
    case 'harvest':
      return `民心 ${support}、府库 ${coffers}，丰收是重整仓廪的时机。`;
    case 'succession':
      return `威望 ${authority}，宗室想以储位绑定未来的朝局。`;
    case 'final':
      return `威望 ${authority}、民心 ${support}、兵甲 ${army}、钱粮 ${coffers}，十条线在此刻收束。`;
    case 'clan_due':
      return '你曾借士族之力稳住朝局，如今到了还债的时候。';
    case 'debt_due':
      return '你曾借商贾钱粮解燃眉之急，如今债主已把算筹摆上朝堂。';
    case 'north_glory':
      return '你曾亲征退敌，如今边功需要换成朝廷的威望与实利。';
    default:
      return `第 ${state.turn} 季，朝局暂稳，正是积攒国力的窗口。`;
  }
}

const INVALID_SAVE = '无法读取此版本的存档，请重新加载或重开新朝。';
const HISTORY_KINDS = new Set<HistoryKind>(['event', 'choice', 'settlement', 'upgrade', 'ending']);
const ROLE_IDS = new Set<string>(ROLE_LIST.map((role) => role.id));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function isText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    value === value.trim() &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

function readResources(value: unknown): Resources {
  if (!isRecord(value)) throw new Error(INVALID_SAVE);
  const result = zeroResources();
  for (const key of RESOURCE_KEYS) {
    const item = value[key];
    if (!isInteger(item, 0, 100)) throw new Error(INVALID_SAVE);
    result[key] = item;
  }
  return result;
}

function readUpgrades(value: unknown): Upgrades {
  if (!isRecord(value)) throw new Error(INVALID_SAVE);
  const result = zeroUpgrades();
  for (const key of UPGRADE_KEYS) {
    const item = value[key];
    if (!isInteger(item, 0, MAX_UPGRADE_LEVEL)) throw new Error(INVALID_SAVE);
    result[key] = item;
  }
  return result;
}

function readStringList(
  value: unknown,
  max: number,
  supported: (item: string) => boolean,
): string[] {
  if (!Array.isArray(value) || value.length > max) throw new Error(INVALID_SAVE);
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !supported(item) || result.includes(item)) {
      throw new Error(INVALID_SAVE);
    }
    result.push(item);
  }
  return result;
}

function readPending(value: unknown, turn: number): PendingEvent | null {
  if (value === null) return null;
  if (!isRecord(value)) throw new Error(INVALID_SAVE);
  const { eventId, dueTurn } = value;
  if (typeof eventId !== 'string' || !EVENT_IDS.has(eventId)) {
    throw new Error(INVALID_SAVE);
  }
  if (!isInteger(dueTurn, turn, Math.min(turn + 1, TOTAL_TURNS))) {
    throw new Error(INVALID_SAVE);
  }
  return { eventId, dueTurn };
}

function readHistory(value: unknown): HistoryEntry[] {
  if (!Array.isArray(value) || value.length > MAX_HISTORY) throw new Error(INVALID_SAVE);
  return value.map((item) => {
    if (!isRecord(item)) throw new Error(INVALID_SAVE);
    const { turn, kind, text } = item;
    if (
      !isInteger(turn, 1, TOTAL_TURNS + 1) ||
      typeof kind !== 'string' ||
      !HISTORY_KINDS.has(kind as HistoryKind) ||
      !isText(text, MAX_HISTORY_TEXT)
    ) {
      throw new Error(INVALID_SAVE);
    }
    return { turn, kind: kind as HistoryKind, text };
  });
}

function readEnding(value: unknown): Ending {
  if (!isRecord(value)) throw new Error(INVALID_SAVE);
  const { kind, title, reason, advice, turn } = value;
  if (
    (kind !== 'victory' && kind !== 'defeat') ||
    !isText(title, 40) ||
    !isText(reason, 220) ||
    !isText(advice, 220) ||
    !isInteger(turn, 1, TOTAL_TURNS + 1)
  ) {
    throw new Error(INVALID_SAVE);
  }
  return { kind: kind as EndingKind, title, reason, advice, turn };
}

export function decodeGameState(data: Record<string, unknown>): GameState {
  if (Object.keys(data).length === 0) return emptyGameState();
  const {
    version,
    seed,
    rngState,
    roleId,
    turn,
    resources,
    upgrades,
    flags,
    seen,
    pending,
    history,
    status,
    ending,
  } = data;
  if (version !== GAME_VERSION) throw new Error(INVALID_SAVE);
  if (!isInteger(seed, 0, 0xffffffff) || !isInteger(rngState, 0, 0xffffffff)) {
    throw new Error(INVALID_SAVE);
  }
  const savedResources = readResources(resources);
  const savedUpgrades = readUpgrades(upgrades);
  const savedFlags = readStringList(flags, MAX_FLAGS, (flag) =>
    (KNOWN_FLAGS as readonly string[]).includes(flag),
  );
  const savedSeen = readStringList(seen, MAX_SEEN, (eventId) => EVENT_IDS.has(eventId));
  const savedHistory = readHistory(history);

  if (roleId === null) {
    const isLobby =
      seed === 0 &&
      rngState === 0 &&
      turn === 1 &&
      status === 'campaign' &&
      pending === null &&
      ending === null &&
      RESOURCE_KEYS.every((key) => savedResources[key] === 0) &&
      UPGRADE_KEYS.every((key) => savedUpgrades[key] === 0) &&
      savedFlags.length === 0 &&
      savedSeen.length === 0 &&
      savedHistory.length === 0;
    if (!isLobby) throw new Error(INVALID_SAVE);
    return emptyGameState();
  }

  if (typeof roleId !== 'string' || !ROLE_IDS.has(roleId)) throw new Error(INVALID_SAVE);
  if (!isInteger(turn, 1, TOTAL_TURNS + 1)) throw new Error(INVALID_SAVE);
  const savedPending = readPending(pending, turn);

  if (status === 'campaign') {
    if (turn > TOTAL_TURNS || ending !== null || savedPending === null) {
      throw new Error(INVALID_SAVE);
    }
    if (RESOURCE_KEYS.some((key) => savedResources[key] <= 0)) throw new Error(INVALID_SAVE);
    return {
      version: 1,
      seed,
      rngState,
      roleId: roleId as RoleId,
      turn,
      resources: savedResources,
      upgrades: savedUpgrades,
      flags: savedFlags,
      seen: savedSeen,
      pending: savedPending,
      history: savedHistory,
      status,
      ending: null,
    };
  }

  if (status !== 'victory' && status !== 'defeat') throw new Error(INVALID_SAVE);
  const savedEnding = readEnding(ending);
  if (savedEnding.kind !== status || savedEnding.turn !== turn || savedPending !== null) {
    throw new Error(INVALID_SAVE);
  }
  return {
    version: 1,
    seed,
    rngState,
    roleId: roleId as RoleId,
    turn,
    resources: savedResources,
    upgrades: savedUpgrades,
    flags: savedFlags,
    seen: savedSeen,
    pending: null,
    history: savedHistory,
    status,
    ending: savedEnding,
  };
}
