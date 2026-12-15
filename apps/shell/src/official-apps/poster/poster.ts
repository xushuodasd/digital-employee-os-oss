const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const PHOTO_DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

export const POSTER_VERSION = 1;

export const templateIds = ['activity', 'brand', 'product', 'social'] as const;
export type TemplateId = (typeof templateIds)[number];

export const toneOptions = [
  { id: 'steady', name: '稳重' },
  { id: 'bright', name: '活力' },
  { id: 'warm', name: '温暖' },
  { id: 'minimal', name: '简洁' },
] as const;
export type Tone = (typeof toneOptions)[number]['id'];

export const palettes = [
  { id: 'cinnabar', name: '朱砂', background: '#f4e7d3', ink: '#2a1c15', accent: '#c4432b' },
  { id: 'indigo', name: '靛蓝', background: '#10263c', ink: '#f3eee2', accent: '#e2b45c' },
  { id: 'pine', name: '松绿', background: '#e6eee3', ink: '#173026', accent: '#2f6b4e' },
  { id: 'sand', name: '暖沙', background: '#f0e1cb', ink: '#39291f', accent: '#a45f2f' },
  { id: 'violet', name: '夜紫', background: '#231b34', ink: '#f2ecff', accent: '#b8a1fb' },
] as const;

export type PalettePresetId = (typeof palettes)[number]['id'];
export type PalettePreset = (typeof palettes)[number];
export type PaletteId = PalettePresetId | 'custom';

export type PosterCopy = {
  headline: string;
  subhead: string;
  detail: string;
  footer: string;
};

export type CopyKey = keyof PosterCopy;

export type PosterBrief = {
  topic: string;
  audience: string;
  tone: Tone;
  keywords: string;
};

export type PosterPhoto = {
  dataUrl: string;
  width: number;
  height: number;
  name: string;
};

export type Poster = {
  version: typeof POSTER_VERSION;
  template: TemplateId;
  palette: PaletteId;
  background: string;
  ink: string;
  accent: string;
  headline: string;
  subhead: string;
  detail: string;
  footer: string;
  photo: PosterPhoto | null;
  brief: PosterBrief;
};

export type PosterTemplate = {
  id: TemplateId;
  name: string;
  summary: string;
  width: number;
  height: number;
  palette: PalettePresetId;
  labels: Record<CopyKey, string>;
  sample: PosterCopy;
};

export const templates: readonly PosterTemplate[] = [
  {
    id: 'activity',
    name: '活动宣传',
    summary: '大字标题与现场信息，适合讲座、展会和庆典。',
    width: 1080,
    height: 1440,
    palette: 'cinnabar',
    labels: {
      headline: '活动主题',
      subhead: '时间与地点',
      detail: '活动介绍',
      footer: '主办信息',
    },
    sample: {
      headline: '秋日开放日',
      subhead: '10 月 18 日 14:00 · 七曜创想厅',
      detail: '走进工作现场，与产品团队面对面交流。席位有限，请提前预约。',
      footer: '七曜创想 · 主办',
    },
  },
  {
    id: 'brand',
    name: '品牌发布',
    summary: '留白与居中排版，适合品牌主张和形象发布。',
    width: 1080,
    height: 1350,
    palette: 'pine',
    labels: {
      headline: '品牌主张',
      subhead: '辅助语',
      detail: '品牌介绍',
      footer: '品牌信息',
    },
    sample: {
      headline: '把复杂留给系统',
      subhead: '让每一次协作都更清晰',
      detail: '七曜 OS 为团队整理信息、任务与文件，让日常协作回到清楚的一件事。',
      footer: '七曜 OS · 品牌主张',
    },
  },
  {
    id: 'product',
    name: '产品上新',
    summary: '主图与信息卡分层，适合新品和功能说明。',
    width: 1200,
    height: 1500,
    palette: 'indigo',
    labels: {
      headline: '产品名称',
      subhead: '核心卖点',
      detail: '产品说明',
      footer: '规格与渠道',
    },
    sample: {
      headline: '轻量协作屏',
      subhead: '为专注而生的桌面工作台',
      detail: '把日程、任务与文件收在一处，常用操作触手可及。规格以实际发布为准。',
      footer: '产品信息 · 七曜 OS',
    },
  },
  {
    id: 'social',
    name: '社交分享',
    summary: '方图与圆角卡片，适合社媒动态和话题分享。',
    width: 1080,
    height: 1080,
    palette: 'violet',
    labels: {
      headline: '主标题',
      subhead: '引语',
      detail: '正文',
      footer: '话题或账号',
    },
    sample: {
      headline: '今天，重新认识协作',
      subhead: '一条来自七曜 OS 的日常',
      detail: '少一点来回确认，多一点把事做完。分享你的桌面工作方式。',
      footer: '#七曜OS #桌面效率',
    },
  },
];

export const copyLimits: Record<CopyKey, number> = {
  headline: 48,
  subhead: 64,
  detail: 220,
  footer: 80,
};

export const briefLimits = {
  topic: 40,
  audience: 32,
  keywords: 80,
} as const;

/** The stored photo is downscaled before saving, so this cap is generous. */
export const MAX_PHOTO_DATA_URL = 200_000;

/** Keep the complete JSON payload below the API's 256 KiB ceiling. */
export const MAX_SAVE_BYTES = 250 * 1024;

export const MIN_READABLE_CONTRAST = 3;

const templateMap = new Map<TemplateId, PosterTemplate>(
  templates.map((item) => [item.id, item] as const),
);
const paletteMap = new Map<PalettePresetId, PalettePreset>(
  palettes.map((item) => [item.id, item] as const),
);

export function getTemplate(id: TemplateId): PosterTemplate {
  return templateMap.get(id) ?? templates[0]!;
}

export function getPalette(id: PalettePresetId): PalettePreset {
  return paletteMap.get(id)!;
}

const toneWords: Record<Tone, { line: string; close: string }> = {
  steady: { line: '稳步向前，值得托付', close: '期待与您一同见证' },
  bright: { line: '现在出发，正当时', close: '一起把想法变成现场' },
  warm: { line: '把心意，认真交到手上', close: '愿每一次相遇都有回响' },
  minimal: { line: '少一点，更清楚', close: '回到事情本身' },
};

export function emptyPoster(): Poster {
  const palette = palettes[0]!;
  return {
    version: POSTER_VERSION,
    template: 'activity',
    palette: palette.id,
    background: palette.background,
    ink: palette.ink,
    accent: palette.accent,
    headline: '',
    subhead: '',
    detail: '',
    footer: '',
    photo: null,
    brief: { topic: '', audience: '', tone: 'steady', keywords: '' },
  };
}

export function withPalette(poster: Poster, id: PalettePresetId): Poster {
  const palette = getPalette(id);
  return {
    ...poster,
    palette: id,
    background: palette.background,
    ink: palette.ink,
    accent: palette.accent,
  };
}

export function samplePoster(id: TemplateId): Poster {
  const template = getTemplate(id);
  const palette = getPalette(template.palette);
  return {
    ...emptyPoster(),
    template: id,
    palette: palette.id,
    background: palette.background,
    ink: palette.ink,
    accent: palette.accent,
    ...template.sample,
  };
}

export function templateSample(id: TemplateId): PosterCopy {
  return { ...getTemplate(id).sample };
}

export function composeIssue(brief: PosterBrief): string | null {
  return brief.topic.trim() ? null : '请先填写海报主题。';
}

function keywordPhrase(keywords: string, fallback: string) {
  const values = keywords
    .split(/[,，、;；\s/]+/)
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, 3);
  return values.length ? values.join('、') : fallback;
}

function clamp(value: string, max: number) {
  return value.slice(0, max);
}

/**
 * Deterministic local composition. It uses only the form values and fixed
 * template wording; nothing here contacts a model or network service.
 */
export function composeCopy(templateId: TemplateId, brief: PosterBrief): PosterCopy {
  if (composeIssue(brief)) throw new Error('海报主题为空。');
  const topic = brief.topic.trim();
  const audience = brief.audience.trim() || '合作伙伴';
  const tone = toneWords[brief.tone];
  const keywords = keywordPhrase(brief.keywords, '清晰的表达');
  const hashtag = topic.replace(/[\s\p{P}\p{S}]+/gu, '').slice(0, 16) || '七曜设计';

  switch (templateId) {
    case 'activity':
      return {
        headline: clamp(topic, copyLimits.headline),
        subhead: clamp(`${audience}专场 · 现场交流`, copyLimits.subhead),
        detail: clamp(`${topic}以「${keywords}」为线索展开，${tone.close}。`, copyLimits.detail),
        footer: clamp(`七曜活动 · ${audience}`, copyLimits.footer),
      };
    case 'brand':
      return {
        headline: clamp(topic, copyLimits.headline),
        subhead: clamp(tone.line, copyLimits.subhead),
        detail: clamp(
          `面向${audience}，围绕${keywords}，持续打磨更清晰的产品与服务。`,
          copyLimits.detail,
        ),
        footer: clamp('品牌主张 · 七曜', copyLimits.footer),
      };
    case 'product':
      return {
        headline: clamp(topic, copyLimits.headline),
        subhead: clamp(`为${audience}而设计`, copyLimits.subhead),
        detail: clamp(
          `聚焦${keywords}，把常用能力放在顺手的位置。${tone.close}。`,
          copyLimits.detail,
        ),
        footer: clamp('产品信息 · 以实际发布为准', copyLimits.footer),
      };
    case 'social':
      return {
        headline: clamp(topic, copyLimits.headline),
        subhead: clamp(tone.line, copyLimits.subhead),
        detail: clamp(`和${audience}聊聊${keywords}。${tone.close}。`, copyLimits.detail),
        footer: clamp(`#${hashtag}`, copyLimits.footer),
      };
  }
}

export function posterFileName(poster: Poster): string {
  const fallback = getTemplate(poster.template).name;
  const title =
    poster.headline
      .trim()
      .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
      .replace(/\s+/gu, ' ')
      .trim()
      .slice(0, 40) || fallback;
  return `海报-${title}.png`;
}

export function posterPayloadBytes(poster: Poster): number {
  return new TextEncoder().encode(JSON.stringify(poster)).byteLength;
}

export function preparePosterForSave(
  draft: Poster,
): { ok: true; poster: Poster } | { ok: false; error: string } {
  try {
    const poster = decodePoster(draft as unknown as Record<string, unknown>);
    if (posterPayloadBytes(poster) > MAX_SAVE_BYTES) {
      return {
        ok: false,
        error: '海报内容接近 256 KiB 的存储上限，请移除照片或缩短文案后再保存。',
      };
    }
    return { ok: true, poster };
  } catch {
    return { ok: false, error: '海报内容无法保存，请检查模板、颜色或图片。' };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && !CONTROL_CHARACTERS.test(value);
}

function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR.test(value);
}

function isTemplateId(value: unknown): value is TemplateId {
  return templateIds.includes(value as TemplateId);
}

function isPaletteId(value: unknown): value is PaletteId {
  return value === 'custom' || palettes.some((palette) => palette.id === value);
}

function isTone(value: unknown): value is Tone {
  return toneOptions.some((tone) => tone.id === value);
}

function decodePhoto(value: unknown): PosterPhoto | null {
  if (value === null) return null;
  if (!isRecord(value)) throw new Error('无法读取海报中的图片，请重新加载。');
  const { dataUrl, width, height, name } = value;
  if (
    typeof dataUrl !== 'string' ||
    dataUrl.length > MAX_PHOTO_DATA_URL ||
    !PHOTO_DATA_URL.test(dataUrl) ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    (width as number) < 1 ||
    (height as number) < 1 ||
    (width as number) > 4096 ||
    (height as number) > 4096 ||
    typeof name !== 'string' ||
    name.length > 80 ||
    CONTROL_CHARACTERS.test(name)
  ) {
    throw new Error('无法读取海报中的图片，请重新加载。');
  }
  return { dataUrl, width: width as number, height: height as number, name };
}

function decodeBrief(value: unknown): PosterBrief {
  if (!isRecord(value)) throw new Error('无法读取海报的文案设置，请重新加载。');
  const { topic, audience, tone, keywords } = value;
  if (
    !isText(topic, briefLimits.topic) ||
    !isText(audience, briefLimits.audience) ||
    !isTone(tone) ||
    !isText(keywords, briefLimits.keywords)
  ) {
    throw new Error('无法读取海报的文案设置，请重新加载。');
  }
  return { topic, audience, tone, keywords };
}

export function decodePoster(data: Record<string, unknown>): Poster {
  if (!Object.keys(data).length) return emptyPoster();
  const { version, template, palette, background, ink, accent, headline, subhead, detail, footer } =
    data;
  if (
    version !== POSTER_VERSION ||
    !isTemplateId(template) ||
    !isPaletteId(palette) ||
    !isHexColor(background) ||
    !isHexColor(ink) ||
    !isHexColor(accent) ||
    !isText(headline, copyLimits.headline) ||
    !isText(subhead, copyLimits.subhead) ||
    !isText(detail, copyLimits.detail) ||
    !isText(footer, copyLimits.footer)
  ) {
    throw new Error('无法读取此版本的海报，请重新加载。');
  }
  return {
    version: POSTER_VERSION,
    template,
    palette,
    background,
    ink,
    accent,
    headline,
    subhead,
    detail,
    footer,
    photo: decodePhoto(data.photo),
    brief: decodeBrief(data.brief),
  };
}

function parseHex(color: string) {
  if (!HEX_COLOR.test(color)) throw new Error('颜色值无效。');
  return {
    r: Number.parseInt(color.slice(1, 3), 16),
    g: Number.parseInt(color.slice(3, 5), 16),
    b: Number.parseInt(color.slice(5, 7), 16),
  };
}

export function mixColor(from: string, to: string, ratio = 0.5): string {
  const left = parseHex(from);
  const right = parseHex(to);
  const weight = Math.min(1, Math.max(0, ratio));
  const channel = (a: number, b: number) => Math.round(a * (1 - weight) + b * weight);
  return (
    '#' +
    [channel(left.r, right.r), channel(left.g, right.g), channel(left.b, right.b)]
      .map((value) => value.toString(16).padStart(2, '0'))
      .join('')
  );
}

function relativeLuminance(color: string) {
  const { r, g, b } = parseHex(color);
  const linear = (value: number) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export function contrastRatio(first: string, second: string): number {
  const left = relativeLuminance(first);
  const right = relativeLuminance(second);
  const light = Math.max(left, right);
  const dark = Math.min(left, right);
  return (light + 0.05) / (dark + 0.05);
}
