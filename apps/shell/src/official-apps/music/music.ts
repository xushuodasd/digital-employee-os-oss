export const MAX_PURPOSE = 60;
export const MAX_VERSION_NAME = 40;
export const MAX_VERSIONS = 6;
export const MIN_TEMPO = 60;
export const MAX_TEMPO = 180;
export const DURATIONS = [15, 30, 45, 60] as const;

export type MusicWave = 'sine' | 'triangle' | 'square' | 'sawtooth';
export type MoodId = 'warm' | 'bright' | 'steady' | 'mystery' | 'lively';
export type KeyId = 'C' | 'G' | 'D' | 'A' | 'E' | 'F' | 'Bb';
export type ArrangementId = 'piano' | 'strings' | 'synth' | 'percussion';

type ChordStep = { offset: number; quality: 'major' | 'minor' };

export type MoodProfile = {
  id: MoodId;
  name: string;
  hint: string;
  scale: readonly number[];
  progression: readonly ChordStep[];
  wave: MusicWave;
  /** Melody grid in beats: 0.25 means sixteenth notes. */
  subdivision: number;
  density: number;
  noteLength: number;
  melodyLow: number;
  melodyHigh: number;
  melodyGain: number;
};

export type KeyProfile = { id: KeyId; name: string; offset: number };
export type ArrangementProfile = { id: ArrangementId; name: string; hint: string };

export const MOODS: readonly MoodProfile[] = [
  {
    id: 'warm',
    name: '温暖',
    hint: '自然大调与柔和长音',
    scale: [0, 2, 4, 5, 7, 9, 11],
    progression: [
      { offset: 0, quality: 'major' },
      { offset: 7, quality: 'major' },
      { offset: 9, quality: 'minor' },
      { offset: 5, quality: 'major' },
    ],
    wave: 'triangle',
    subdivision: 0.5,
    density: 0.6,
    noteLength: 1,
    melodyLow: 67,
    melodyHigh: 82,
    melodyGain: 0.13,
  },
  {
    id: 'bright',
    name: '明亮',
    hint: '上行大调与跳跃旋律',
    scale: [0, 2, 4, 5, 7, 9, 11],
    progression: [
      { offset: 0, quality: 'major' },
      { offset: 5, quality: 'major' },
      { offset: 7, quality: 'major' },
      { offset: 5, quality: 'major' },
    ],
    wave: 'triangle',
    subdivision: 0.5,
    density: 0.72,
    noteLength: 0.7,
    melodyLow: 72,
    melodyHigh: 88,
    melodyGain: 0.12,
  },
  {
    id: 'steady',
    name: '沉稳',
    hint: '自然小调与克制的低音',
    scale: [0, 2, 3, 5, 7, 8, 10],
    progression: [
      { offset: 0, quality: 'minor' },
      { offset: 8, quality: 'major' },
      { offset: 3, quality: 'major' },
      { offset: 10, quality: 'major' },
    ],
    wave: 'sine',
    subdivision: 1,
    density: 0.5,
    noteLength: 1.8,
    melodyLow: 60,
    melodyHigh: 76,
    melodyGain: 0.14,
  },
  {
    id: 'mystery',
    name: '悬疑',
    hint: '和声小调与留白节奏',
    scale: [0, 2, 3, 5, 7, 8, 11],
    progression: [
      { offset: 0, quality: 'minor' },
      { offset: 8, quality: 'major' },
      { offset: 5, quality: 'minor' },
      { offset: 7, quality: 'major' },
    ],
    wave: 'sine',
    subdivision: 1,
    density: 0.42,
    noteLength: 1.9,
    melodyLow: 62,
    melodyHigh: 78,
    melodyGain: 0.13,
  },
  {
    id: 'lively',
    name: '活力',
    hint: '五声音阶与短促律动',
    scale: [0, 2, 4, 7, 9],
    progression: [
      { offset: 0, quality: 'major' },
      { offset: 7, quality: 'major' },
      { offset: 9, quality: 'major' },
      { offset: 5, quality: 'major' },
    ],
    wave: 'square',
    subdivision: 0.25,
    density: 0.45,
    noteLength: 0.55,
    melodyLow: 69,
    melodyHigh: 86,
    melodyGain: 0.075,
  },
];

export const KEYS: readonly KeyProfile[] = [
  { id: 'C', name: 'C', offset: 0 },
  { id: 'G', name: 'G', offset: 7 },
  { id: 'D', name: 'D', offset: 2 },
  { id: 'A', name: 'A', offset: 9 },
  { id: 'E', name: 'E', offset: 4 },
  { id: 'F', name: 'F', offset: 5 },
  { id: 'Bb', name: 'B♭', offset: 10 },
];

export const ARRANGEMENTS: readonly ArrangementProfile[] = [
  { id: 'piano', name: '钢琴', hint: '分解和弦托起清亮旋律' },
  { id: 'strings', name: '弦乐', hint: '持续长音铺底并连奏旋律' },
  { id: 'synth', name: '合成器', hint: '脉冲和弦与低音律动' },
  { id: 'percussion', name: '轻打击乐', hint: '沙锤律动与轻快旋律' },
];

export type MusicBrief = {
  purpose: string;
  mood: MoodId;
  tempo: number;
  key: KeyId;
  durationSec: number;
  arrangement: ArrangementId;
  seed: number;
};

export type MusicVersion = { id: string; name: string; brief: MusicBrief };

export type MusicProject = {
  version: 1;
  brief: MusicBrief;
  versions: MusicVersion[];
  selectedId: string | null;
};

export function moodProfile(id: MoodId): MoodProfile {
  const found = MOODS.find((mood) => mood.id === id);
  if (!found) throw new Error('无法识别情绪选项。');
  return found;
}

export function keyProfile(id: KeyId): KeyProfile {
  const found = KEYS.find((key) => key.id === id);
  if (!found) throw new Error('无法识别调性选项。');
  return found;
}

export function arrangementProfile(id: ArrangementId): ArrangementProfile {
  const found = ARRANGEMENTS.find((arrangement) => arrangement.id === id);
  if (!found) throw new Error('无法识别编制选项。');
  return found;
}

export function defaultMusicBrief(): MusicBrief {
  return {
    purpose: '',
    mood: 'warm',
    tempo: 96,
    key: 'C',
    durationSec: 30,
    arrangement: 'piano',
    seed: 13,
  };
}

export function emptyMusicProject(): MusicProject {
  return { version: 1, brief: defaultMusicBrief(), versions: [], selectedId: null };
}

export function clipText(text: string, max: number): string {
  return [...text].slice(0, max).join('');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMoodId(value: unknown): value is MoodId {
  return MOODS.some((mood) => mood.id === value);
}

function isKeyId(value: unknown): value is KeyId {
  return KEYS.some((key) => key.id === value);
}

function isArrangementId(value: unknown): value is ArrangementId {
  return ARRANGEMENTS.some((arrangement) => arrangement.id === value);
}

function isDurationSec(value: unknown): value is number {
  return typeof value === 'number' && DURATIONS.some((duration) => duration === value);
}

export function decodeMusicBrief(value: unknown): MusicBrief {
  if (!isRecord(value)) throw new Error('无法读取音乐简报。');
  const { purpose, mood, tempo, key, durationSec, arrangement, seed } = value;
  const cleanPurpose = typeof purpose === 'string' ? purpose.trim() : '';
  if (!cleanPurpose || [...cleanPurpose].length > MAX_PURPOSE) {
    throw new Error(`用途需为 1 至 ${MAX_PURPOSE} 个字符。`);
  }
  if (!isMoodId(mood)) throw new Error('无法识别情绪选项。');
  if (
    typeof tempo !== 'number' ||
    !Number.isSafeInteger(tempo) ||
    tempo < MIN_TEMPO ||
    tempo > MAX_TEMPO
  ) {
    throw new Error(`速度需为 ${MIN_TEMPO} 至 ${MAX_TEMPO} 之间的整数。`);
  }
  if (!isKeyId(key)) throw new Error('无法识别调性选项。');
  if (!isDurationSec(durationSec)) throw new Error('时长需为 15、30、45 或 60 秒。');
  if (!isArrangementId(arrangement)) throw new Error('无法识别编制选项。');
  if (typeof seed !== 'number' || !Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new Error('变体种子无效，请换一批种子后重试。');
  }
  return { purpose: cleanPurpose, mood, tempo, key, durationSec, arrangement, seed };
}

export function decodeMusicProject(data: Record<string, unknown>): MusicProject {
  if (Object.keys(data).length === 0) return emptyMusicProject();
  const { version, brief, versions, selectedId } = data;
  if (version !== 1) throw new Error('无法读取此版本的音乐方案，请重新加载。');
  const cleanBrief = decodeMusicBrief(brief);
  if (!Array.isArray(versions) || versions.length > MAX_VERSIONS) {
    throw new Error(`最多保存 ${MAX_VERSIONS} 个版本。`);
  }
  const ids = new Set<string>();
  const cleanVersions: MusicVersion[] = versions.map((entry) => {
    if (!isRecord(entry)) throw new Error('无法读取音乐版本。');
    const { id } = entry;
    if (typeof id !== 'string' || !id || id.length > 64 || ids.has(id)) {
      throw new Error('音乐版本标识无效，请重新加载。');
    }
    ids.add(id);
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!name || [...name].length > MAX_VERSION_NAME) {
      throw new Error(`版本名称需为 1 至 ${MAX_VERSION_NAME} 个字符。`);
    }
    return { id, name, brief: decodeMusicBrief(entry.brief) };
  });
  let cleanSelectedId: string | null = null;
  if (selectedId !== null) {
    if (typeof selectedId !== 'string' || !ids.has(selectedId)) {
      throw new Error('当前版本选择无效，请重新加载。');
    }
    cleanSelectedId = selectedId;
  }
  return {
    version: 1,
    brief: cleanBrief,
    versions: cleanVersions,
    selectedId: cleanSelectedId,
  };
}

export type ProjectReview = { project: MusicProject | null; error: string | null };

/** Validates the exact payload that will be persisted, using the load decoder. */
export function reviewMusicProject(draft: MusicProject): ProjectReview {
  try {
    return {
      project: decodeMusicProject(draft as unknown as Record<string, unknown>),
      error: null,
    };
  } catch (error) {
    return {
      project: null,
      error: error instanceof Error ? error.message : '音乐方案格式有误。',
    };
  }
}

export type BriefRow = { label: string; left: string; right: string; different: boolean };

export function compareBriefs(left: MusicBrief, right: MusicBrief): BriefRow[] {
  const rows = [
    { label: '用途', left: left.purpose || '未填写', right: right.purpose || '未填写' },
    { label: '情绪', left: moodProfile(left.mood).name, right: moodProfile(right.mood).name },
    { label: '速度', left: `${left.tempo} BPM`, right: `${right.tempo} BPM` },
    { label: '调性', left: keyProfile(left.key).name, right: keyProfile(right.key).name },
    { label: '时长', left: `${left.durationSec} 秒`, right: `${right.durationSec} 秒` },
    {
      label: '编制',
      left: arrangementProfile(left.arrangement).name,
      right: arrangementProfile(right.arrangement).name,
    },
    {
      label: '变体种子',
      left: String(left.seed),
      right: String(right.seed),
    },
  ];
  return rows.map((row) => ({ ...row, different: row.left !== row.right }));
}
