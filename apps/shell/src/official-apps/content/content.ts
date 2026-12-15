import { newId } from '../../shell/id';

export const MAX_REVISIONS = 6;
export const MAX_BRAND = 60;
export const MAX_PRODUCT = 80;
export const MAX_CAMPAIGN = 60;
export const MAX_AUDIENCE = 120;
export const MAX_POINTS = 4000;
export const MAX_SOURCE = 300;
export const MAX_CTA = 100;
export const MAX_ALT = 200;
export const MAX_ASSET_NOTE = 800;
export const MAX_FILE_NAME = 120;
export const MAX_IMAGE_BYTES = 96 * 1024;
export const MAX_IMAGE_DATA_URL = 140_000;
export const MAX_STATE_BYTES = 240 * 1024;

export const CHANNEL_IDS = ['wechat', 'xiaohongshu', 'weibo'] as const;
export type ChannelId = (typeof CHANNEL_IDS)[number];
export type CampaignType = 'product' | 'announcement';
export type ChannelDraft = { title: string; summary: string; body: string };
export type ChannelFieldKey = keyof ChannelDraft;

export type ChannelField = {
  key: ChannelFieldKey;
  label: string;
  limit: number;
  required: boolean;
  rows: number;
  hint?: string;
};

export type ChannelDefinition = {
  id: ChannelId;
  name: string;
  constraint: string;
  fields: readonly ChannelField[];
};

export type Brief = {
  brandName: string;
  productName: string;
  campaign: CampaignType;
  campaignName: string;
  audience: string;
  keyPoints: string;
  sourceNote: string;
  callToAction: string;
  confirmed: boolean;
};

export type ContentAsset = {
  fileName: string;
  altText: string;
  description: string;
  dataUrl: string;
};

export type AssetNote = Omit<ContentAsset, 'dataUrl'>;

export type ContentSnapshot = {
  id: string;
  sequence: number;
  savedAt: string;
  campaign: CampaignType;
  campaignName: string;
  drafts: Record<ChannelId, ChannelDraft>;
  asset: AssetNote;
};

export type ContentState = {
  version: 1;
  brief: Brief;
  drafts: Record<ChannelId, ChannelDraft>;
  asset: ContentAsset;
  revisions: ContentSnapshot[];
};

export const campaigns = {
  product: {
    label: '产品推广',
    hint: '围绕产品卖点、适用人群和行动入口',
  },
  announcement: {
    label: '公告通知',
    hint: '说明上线、变更或活动安排',
  },
} as const;

export const channels: readonly ChannelDefinition[] = [
  {
    id: 'wechat',
    name: '公众号推文',
    constraint: '标题 ≤ 64 字符；摘要 ≤ 120 字符；正文 ≤ 20,000 字符。',
    fields: [
      { key: 'title', label: '标题', limit: 64, required: true, rows: 1 },
      {
        key: 'summary',
        label: '摘要',
        limit: 120,
        required: false,
        rows: 2,
        hint: '发布时显示在标题下方的简短说明（选填）',
      },
      {
        key: 'body',
        label: '正文',
        limit: 20_000,
        required: true,
        rows: 8,
        hint: '正式长文，按来源资料分条整理',
      },
    ],
  },
  {
    id: 'xiaohongshu',
    name: '小红书笔记',
    constraint: '标题 ≤ 20 字符；正文 ≤ 1,000 字符（含话题标签）；图片另计。',
    fields: [
      { key: 'title', label: '标题', limit: 20, required: true, rows: 1 },
      {
        key: 'body',
        label: '正文',
        limit: 1000,
        required: true,
        rows: 7,
        hint: '口语化短笔记，话题标签也计入字数',
      },
    ],
  },
  {
    id: 'weibo',
    name: '微博短帖',
    constraint: '正文 ≤ 140 字符；本应用不拆分长微博。',
    fields: [
      {
        key: 'body',
        label: '正文',
        limit: 140,
        required: true,
        rows: 4,
        hint: '一次说完重点与行动入口，话题标签计入字数',
      },
    ],
  },
];

const channelDraftFields: readonly ChannelFieldKey[] = ['title', 'summary', 'body'];
const numberFormat = new Intl.NumberFormat('zh-CN');

export function charCount(value: string): number {
  return Array.from(value).length;
}

export function clipChars(value: string, limit: number): string {
  const characters = Array.from(value);
  return characters.length > limit ? characters.slice(0, limit).join('') : value;
}

export function isCampaign(value: unknown): value is CampaignType {
  return value === 'product' || value === 'announcement';
}

function emptyDraft(): ChannelDraft {
  return { title: '', summary: '', body: '' };
}

export function emptyContent(): ContentState {
  return {
    version: 1,
    brief: {
      brandName: '',
      productName: '',
      campaign: 'product',
      campaignName: '',
      audience: '',
      keyPoints: '',
      sourceNote: '',
      callToAction: '',
      confirmed: false,
    },
    drafts: {
      wechat: emptyDraft(),
      xiaohongshu: emptyDraft(),
      weibo: emptyDraft(),
    },
    asset: { fileName: '', altText: '', description: '', dataUrl: '' },
    revisions: [],
  };
}

export function exampleBrief(): Brief {
  return {
    brandName: '七曜办公',
    productName: '团队资料库',
    campaign: 'announcement',
    campaignName: '春季版本说明',
    audience: '园区运营与行政团队',
    keyPoints: '支持按项目归档资料\n权限跟随组织成员\n可导出交接清单',
    sourceNote: '示例资料：品牌市场部 2026 年春季说明',
    callToAction: '登录工作台查看版本说明',
    confirmed: true,
  };
}

function materialPoints(source: string): string[] {
  const points = [
    ...new Set(
      source
        .split(/\r\n|\r|\n/)
        .map((line) => line.replace(/^\s*(?:[-*•·]|\d+[.、)])\s*/, '').trim())
        .filter(Boolean),
    ),
  ]
    .slice(0, 6)
    .map((line) => clipChars(line, 90));
  return points.length ? points : ['请补充具体资料要点。'];
}

function compactTag(value: string): string {
  return clipChars(value.replace(/[\s#]+/g, ''), 20);
}

function wechatDraft(brief: Brief, points: string[]): ChannelDraft {
  const { brandName, productName, campaign, campaignName, audience, callToAction } = brief;
  const title = clipChars(
    campaign === 'product'
      ? `${productName}：${campaignName}`
      : `${brandName}公告：${campaignName}`,
    64,
  );
  const summary = clipChars(
    `${productName}面向${audience}的${campaign === 'product' ? '产品说明' : '公告说明'}：${points[0]}`,
    120,
  );
  const body = [
    campaignName,
    '',
    campaign === 'product'
      ? `${brandName}面向${audience}介绍${productName}。`
      : `${brandName}现发布${campaignName}，面向${audience}说明如下。`,
    '',
    campaign === 'product' ? '本次重点：' : '公告要点：',
    ...points.map((point, index) => `${index + 1}. ${point}`),
    '',
    callToAction ? `行动提示：${callToAction}` : '如需了解详情，请通过品牌现有渠道查询。',
  ].join('\n');
  return { title, summary, body: clipChars(body, 20_000) };
}

function xiaohongshuDraft(brief: Brief, points: string[]): ChannelDraft {
  const { brandName, productName, campaign, campaignName, audience, callToAction } = brief;
  const title = clipChars(`${productName}｜${points[0]}`, 20);
  const tags = [
    compactTag(brandName) ? `#${compactTag(brandName)}` : '',
    compactTag(productName) ? `#${compactTag(productName)}` : '',
    compactTag(campaignName) ? `#${compactTag(campaignName)}` : '',
  ].filter(Boolean);
  const body = [
    campaign === 'product'
      ? `${audience}看这里，${productName}的亮点整理好了：`
      : `${audience}注意啦，${campaignName}有这些要点：`,
    ...points.map((point) => `· ${point}`),
    '',
    callToAction ? `建议：${callToAction}` : '建议：先收藏，按需查看。',
    tags.length ? '' : null,
    tags.join(' '),
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
  return { title, summary: '', body: clipChars(body, 1000) };
}

function weiboDraft(brief: Brief, points: string[]): ChannelDraft {
  const { brandName, productName, campaign, campaignName, callToAction } = brief;
  const topic = compactTag(campaignName || productName);
  const body = [
    `${brandName}：${campaign === 'product' ? `${productName}来了` : campaignName}。`,
    points[0],
    callToAction,
    topic ? `#${topic}#` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return { title: '', summary: '', body: clipChars(body, 140) };
}

/** Builds deterministic copy from the entered brief. No model or image is generated. */
export function generateDrafts(brief: Brief): Record<ChannelId, ChannelDraft> {
  const normalized: Brief = {
    ...brief,
    brandName: brief.brandName.trim(),
    productName: brief.productName.trim(),
    campaignName: brief.campaignName.trim(),
    audience: brief.audience.trim(),
    callToAction: brief.callToAction.trim(),
  };
  const points = materialPoints(brief.keyPoints);
  return {
    wechat: wechatDraft(normalized, points),
    xiaohongshu: xiaohongshuDraft(normalized, points),
    weibo: weiboDraft(normalized, points),
  };
}

function normalizeBrief(brief: Brief): Brief {
  return {
    brandName: brief.brandName.trim(),
    productName: brief.productName.trim(),
    campaign: brief.campaign,
    campaignName: brief.campaignName.trim(),
    audience: brief.audience.trim(),
    keyPoints: brief.keyPoints.trim(),
    sourceNote: brief.sourceNote.trim(),
    callToAction: brief.callToAction.trim(),
    confirmed: brief.confirmed,
  };
}

function normalizeDrafts(drafts: Record<ChannelId, ChannelDraft>): Record<ChannelId, ChannelDraft> {
  const result = {} as Record<ChannelId, ChannelDraft>;
  for (const channel of channels) {
    const draft = drafts[channel.id];
    const normalized = emptyDraft();
    for (const field of channel.fields) normalized[field.key] = draft[field.key].trim();
    result[channel.id] = normalized;
  }
  return result;
}

function normalizeAsset(asset: ContentAsset): ContentAsset {
  return {
    fileName: asset.fileName.trim(),
    altText: asset.altText.trim(),
    description: asset.description.trim(),
    dataUrl: asset.dataUrl,
  };
}

export type ContentErrors = Record<string, string>;

export function reviewBrief(brief: Brief): {
  data: Brief;
  errors: ContentErrors;
  valid: boolean;
} {
  const data = normalizeBrief(brief);
  const errors: ContentErrors = {};

  if (!data.brandName) errors.brandName = '请填写品牌名称。';
  else if (charCount(data.brandName) > MAX_BRAND) {
    errors.brandName = `品牌名称不能超过 ${MAX_BRAND} 个字符。`;
  }
  if (!data.productName) errors.productName = '请填写产品名称。';
  else if (charCount(data.productName) > MAX_PRODUCT) {
    errors.productName = `产品名称不能超过 ${MAX_PRODUCT} 个字符。`;
  }
  if (!isCampaign(data.campaign)) errors.campaign = '请选择产品推广或公告通知。';
  if (!data.campaignName) errors.campaignName = '请填写活动名称。';
  else if (charCount(data.campaignName) > MAX_CAMPAIGN) {
    errors.campaignName = `活动名称不能超过 ${MAX_CAMPAIGN} 个字符。`;
  }
  if (!data.audience) errors.audience = '请填写目标受众。';
  else if (charCount(data.audience) > MAX_AUDIENCE) {
    errors.audience = `目标受众不能超过 ${MAX_AUDIENCE} 个字符。`;
  }
  if (!data.keyPoints) errors.keyPoints = '请填写核心卖点或原始资料。';
  else if (charCount(data.keyPoints) > MAX_POINTS) {
    errors.keyPoints = `核心卖点与原始资料不能超过 ${numberFormat.format(MAX_POINTS)} 个字符。`;
  }
  if (!data.sourceNote) errors.sourceNote = '请填写资料来源或授权说明。';
  else if (charCount(data.sourceNote) > MAX_SOURCE) {
    errors.sourceNote = `资料来源与授权不能超过 ${MAX_SOURCE} 个字符。`;
  }
  if (charCount(data.callToAction) > MAX_CTA) {
    errors.callToAction = `行动入口不能超过 ${MAX_CTA} 个字符。`;
  }
  if (!data.confirmed) errors.confirmed = '请确认资料与图片属于本品牌或已获授权。';

  return { data, errors, valid: !Object.keys(errors).length };
}

function reviewAsset(asset: ContentAsset, errors: ContentErrors): ContentAsset {
  const data = normalizeAsset(asset);
  if (charCount(data.fileName) > MAX_FILE_NAME) {
    errors['asset.fileName'] = `图片文件名不能超过 ${MAX_FILE_NAME} 个字符。`;
  }
  if (charCount(data.altText) > MAX_ALT) {
    errors['asset.altText'] = `替代文本不能超过 ${MAX_ALT} 个字符。`;
  }
  if (charCount(data.description) > MAX_ASSET_NOTE) {
    errors['asset.description'] = `配图说明不能超过 ${MAX_ASSET_NOTE} 个字符。`;
  }
  if (data.dataUrl) {
    if (!isSafeImageDataUrl(data.dataUrl)) {
      errors['asset.dataUrl'] = '配图数据无效，请重新选择本地图片。';
    }
    if (!data.altText) errors['asset.altText'] = '已选择配图，请填写替代文本。';
    if (!data.fileName) errors['asset.fileName'] = '配图缺少文件名，请重新选择本地图片。';
  }
  return data;
}

export function reviewContent(state: ContentState): {
  data: ContentState;
  errors: ContentErrors;
  valid: boolean;
} {
  const brief = reviewBrief(state.brief);
  const errors: ContentErrors = { ...brief.errors };
  const drafts = normalizeDrafts(state.drafts);

  for (const channel of channels) {
    for (const field of channel.fields) {
      const value = drafts[channel.id][field.key];
      const count = charCount(value);
      if (field.required && !value) {
        errors[`${channel.id}.${field.key}`] = `${channel.name}的${field.label}不能为空。`;
      } else if (count > field.limit) {
        errors[`${channel.id}.${field.key}`] =
          `${channel.name}${field.label}不能超过 ${numberFormat.format(field.limit)} 个字符（当前 ${numberFormat.format(count)} 个）。`;
      }
    }
  }

  const asset = reviewAsset(state.asset, errors);
  const data: ContentState = {
    version: 1,
    brief: brief.data,
    drafts,
    asset,
    revisions: state.revisions,
  };
  return { data, errors, valid: !Object.keys(errors).length };
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function boundedText(value: unknown, limit: number, required = true): value is string {
  return (
    typeof value === 'string' && charCount(value) <= limit && (!required || value.trim().length > 0)
  );
}

const snapshotPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function isBrief(value: unknown): value is Brief {
  if (!record(value)) return false;
  return (
    boundedText(value.brandName, MAX_BRAND) &&
    boundedText(value.productName, MAX_PRODUCT) &&
    isCampaign(value.campaign) &&
    boundedText(value.campaignName, MAX_CAMPAIGN) &&
    boundedText(value.audience, MAX_AUDIENCE) &&
    boundedText(value.keyPoints, MAX_POINTS) &&
    boundedText(value.sourceNote, MAX_SOURCE) &&
    boundedText(value.callToAction, MAX_CTA, false) &&
    value.confirmed === true
  );
}

function isChannelDraft(value: unknown, channel: ChannelDefinition): value is ChannelDraft {
  if (!record(value)) return false;
  return channelDraftFields.every((key) => {
    const field = channel.fields.find((item) => item.key === key);
    const text = value[key];
    if (typeof text !== 'string') return false;
    if (!field) return text === '';
    return charCount(text) <= field.limit;
  });
}

function isAsset(value: unknown): value is ContentAsset {
  if (!record(value)) return false;
  const { fileName, altText, description, dataUrl } = value;
  if (
    !boundedText(fileName, MAX_FILE_NAME, false) ||
    !boundedText(altText, MAX_ALT, false) ||
    !boundedText(description, MAX_ASSET_NOTE, false) ||
    typeof dataUrl !== 'string'
  ) {
    return false;
  }
  if (!dataUrl) return true;
  return isSafeImageDataUrl(dataUrl) && Boolean(altText.trim()) && Boolean(fileName.trim());
}

function isAssetNote(value: unknown): value is AssetNote {
  if (!record(value)) return false;
  const { fileName, altText, description } = value;
  return (
    boundedText(fileName, MAX_FILE_NAME, false) &&
    boundedText(altText, MAX_ALT, false) &&
    boundedText(description, MAX_ASSET_NOTE, false)
  );
}

function isSnapshot(value: unknown): value is ContentSnapshot {
  if (!record(value)) return false;
  const drafts = value.drafts;
  return (
    typeof value.id === 'string' &&
    /^[A-Za-z0-9_-]{1,64}$/.test(value.id) &&
    typeof value.sequence === 'number' &&
    Number.isSafeInteger(value.sequence) &&
    value.sequence >= 1 &&
    value.sequence <= 99_999 &&
    typeof value.savedAt === 'string' &&
    snapshotPattern.test(value.savedAt) &&
    Number.isFinite(Date.parse(value.savedAt)) &&
    isCampaign(value.campaign) &&
    boundedText(value.campaignName, MAX_CAMPAIGN) &&
    record(drafts) &&
    channels.every((channel) => isChannelDraft(drafts[channel.id], channel)) &&
    isAssetNote(value.asset)
  );
}

const safeImagePattern = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

export function isSafeImageDataUrl(value: string): boolean {
  return value.length <= MAX_IMAGE_DATA_URL && safeImagePattern.test(value);
}

export function decodeContent(data: Record<string, unknown>): ContentState {
  if (!Object.keys(data).length) return emptyContent();
  const brief = data.brief;
  const drafts = data.drafts;
  const asset = data.asset;
  const revisions = data.revisions;
  if (
    data.version !== 1 ||
    !isBrief(brief) ||
    !record(drafts) ||
    !channels.every((channel) => isChannelDraft(drafts[channel.id], channel)) ||
    !isAsset(asset) ||
    !Array.isArray(revisions) ||
    revisions.length > MAX_REVISIONS ||
    !revisions.every(isSnapshot) ||
    new Set(revisions.map((revision) => revision.id)).size !== revisions.length ||
    new Set(revisions.map((revision) => revision.sequence)).size !== revisions.length
  ) {
    throw new Error('无法读取已保存的内容方案，请重新加载。');
  }

  const decodedDrafts = {} as Record<ChannelId, ChannelDraft>;
  for (const channel of channels) {
    decodedDrafts[channel.id] = { ...(drafts[channel.id] as ChannelDraft) };
  }
  const snapshots = revisions as ContentSnapshot[];
  return {
    version: 1,
    brief,
    drafts: decodedDrafts,
    asset,
    revisions: snapshots.map((revision) => ({
      ...revision,
      drafts: {
        wechat: { ...revision.drafts.wechat },
        xiaohongshu: { ...revision.drafts.xiaohongshu },
        weibo: { ...revision.drafts.weibo },
      },
      asset: { ...revision.asset },
    })),
  };
}

export function createSnapshot(state: ContentState): ContentSnapshot {
  const sequence =
    state.revisions.reduce((highest, revision) => Math.max(highest, revision.sequence), 0) + 1;
  return {
    id: newId(),
    sequence,
    savedAt: new Date().toISOString(),
    campaign: state.brief.campaign,
    campaignName: state.brief.campaignName,
    drafts: {
      wechat: { ...state.drafts.wechat },
      xiaohongshu: { ...state.drafts.xiaohongshu },
      weibo: { ...state.drafts.weibo },
    },
    asset: {
      fileName: state.asset.fileName,
      altText: state.asset.altText,
      description: state.asset.description,
    },
  };
}

export function statePayloadBytes(state: ContentState): number {
  return new TextEncoder().encode(JSON.stringify(state)).length;
}

export type ImageFormat = 'png' | 'jpeg' | 'webp';

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
  return Array.from(text).every(
    (character, index) => bytes[offset + index] === character.charCodeAt(0),
  );
}

/** Verifies the bytes themselves instead of trusting the browser-provided MIME type. */
export function imageFormat(bytes: Uint8Array): ImageFormat | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }
  if (bytes.length >= 12 && asciiAt(bytes, 0, 'RIFF') && asciiAt(bytes, 8, 'WEBP')) {
    return 'webp';
  }
  return null;
}

/**
 * Rejects files that only carry a format signature. A truncated pick must not
 * replace a working preview with a file the browser cannot render.
 */
export function isCompleteImage(bytes: Uint8Array, format: ImageFormat): boolean {
  if (format === 'png') {
    return (
      bytes.length >= 45 && asciiAt(bytes, 12, 'IHDR') && asciiAt(bytes, bytes.length - 8, 'IEND')
    );
  }
  if (format === 'jpeg') {
    if (bytes.length < 4) return false;
    const tailStart = Math.max(0, bytes.length - 64);
    for (let index = bytes.length - 2; index >= tailStart; index -= 1) {
      if (bytes[index] === 0xff && bytes[index + 1] === 0xd9) return true;
    }
    return false;
  }
  if (format === 'webp') {
    const hasImageChunk =
      asciiAt(bytes, 12, 'VP8 ') || asciiAt(bytes, 12, 'VP8L') || asciiAt(bytes, 12, 'VP8X');
    if (bytes.length < 20 || !hasImageChunk) return false;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return view.getUint32(4, true) + 8 <= bytes.length;
  }
  return false;
}

const snapshotFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatSnapshotTime(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) ? snapshotFormatter.format(date) : value;
}
