import type {
  ModelCapability,
  ModelConfiguration,
  ModelOperations,
  ModelProtocol,
  ModelRetailPrice,
  ModelUnit,
  ModelWholesalePrice,
} from '../api/modelOperations';

export const protocolLabels: Record<ModelProtocol, string> = {
  openai_compatible: 'OpenAI 兼容网关',
  deepseek: 'DeepSeek',
  glm: '智谱 GLM',
  minimax: 'MiniMax 视频生成',
  openai: 'OpenAI',
  qwen: '通义千问 DashScope',
};

export const capabilityLabels: Record<ModelCapability, string> = {
  chat: '聊天',
  reasoning: '深度推理',
  tools: '工具调用',
  web_search: '联网搜索',
  file_parse: '文件解析',
  image_understanding: '图片理解',
  video_understanding: '视频理解',
  transcription: '语音转写',
  image_generation: '图片生成',
  speech: '语音合成',
  video_generation: '视频生成',
};

export const unitLabels: Record<ModelUnit, string> = {
  input_tokens_1k: '每千输入 Token',
  output_tokens_1k: '每千输出 Token',
  minute: '每分钟',
  page: '每页',
  image: '每张图片',
  call: '每次调用',
  characters_1k: '每千字符',
  video_768p_second: '每秒 768P 视频',
  video_2k_second: '每秒 2K 视频',
};

export const priceUnitLabels: Record<ModelUnit, string> = {
  ...unitLabels,
  input_tokens_1k: '每百万输入 Token',
  output_tokens_1k: '每百万输出 Token',
};

export function isTokenPriceUnit(unit: ModelUnit) {
  return unit === 'input_tokens_1k' || unit === 'output_tokens_1k';
}

export const operationIdPattern = '[A-Za-z0-9][A-Za-z0-9._:\\-]{0,63}';
export const decimalPattern = '^\\d+(?:\\.\\d{1,6})?$';
const tokenPricePattern = '^\\d+(?:\\.\\d{1,3})?$';
export const timestampPattern =
  '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,9})?(?:Z|[+\\-]\\d{2}:\\d{2})$';

export function pricePattern(unit: ModelUnit) {
  return isTokenPriceUnit(unit) ? tokenPricePattern : decimalPattern;
}

export type PriceDraft = {
  capability: ModelCapability;
  unit: ModelUnit;
  amount: string;
  currency: string;
  cnyRate: string;
  effectiveAt: string;
};

export const units = Object.keys(unitLabels) as ModelUnit[];

export function modelConfigurationBody(
  current: ModelOperations,
  change: Pick<Partial<ModelConfiguration>, 'channels' | 'models'>,
): ModelConfiguration {
  const channels = change.channels ?? current.channels;
  return {
    revision: current.revision,
    channels: channels.map((channel) => ({
      ...channel,
      credentials: channel.credentials.map(
        ({ configured: _configured, ...credential }) => credential,
      ),
    })),
    models: change.models ?? current.models,
  };
}

export function defaultPriceUnit(capability: ModelCapability): ModelUnit {
  switch (capability) {
    case 'transcription':
      return 'minute';
    case 'file_parse':
      return 'page';
    case 'speech':
      return 'characters_1k';
    case 'image_generation':
      return 'image';
    case 'video_generation':
      return 'video_768p_second';
    case 'web_search':
      return 'call';
    default:
      return 'input_tokens_1k';
  }
}

// Keep customer fee units in sync with officialUnitMatches in the gateway.
export function modelPriceUnits(capability: ModelCapability): ModelUnit[] {
  const token: ModelUnit[] = ['input_tokens_1k', 'output_tokens_1k'];
  switch (capability) {
    case 'image_understanding':
      return [...token, 'image', 'call'];
    case 'file_parse':
      return ['page', ...token, 'call'];
    case 'image_generation':
    case 'transcription':
    case 'speech':
      return [defaultPriceUnit(capability), 'call'];
    case 'video_generation':
      return ['video_768p_second', 'video_2k_second'];
    default:
      return [...token, 'call'];
  }
}

export function toPriceDraft(price: ModelRetailPrice | ModelWholesalePrice): PriceDraft {
  const micros = 'pointsMicros' in price ? price.pointsMicros : price.costMicros;
  return {
    capability: price.capability,
    unit: price.unit,
    amount: formatDecimal(micros, isTokenPriceUnit(price.unit) ? 3 : 6),
    currency: 'currency' in price ? price.currency : 'CNY',
    cnyRate:
      'cnyRateMicros' in price && price.cnyRateMicros !== undefined
        ? formatDecimal(price.cnyRateMicros, 6)
        : '',
    effectiveAt: price.effectiveAt ?? '',
  };
}

function formatDecimal(micros: number, decimalPlaces: number): string {
  const digits = String(micros).padStart(decimalPlaces + 1, '0');
  const cut = digits.length - decimalPlaces;
  const integer = digits.slice(0, cut);
  const fraction = digits.slice(cut).replace(/0+$/, '');
  return integer + (fraction ? `.${fraction}` : '');
}

function parseDecimal(amount: string, decimalPlaces: number): number {
  const [integer, fraction = ''] = amount.split('.');
  return Number(integer) * 10 ** decimalPlaces + Number(fraction.padEnd(decimalPlaces, '0'));
}

function priceAmount(amount: string, unit: ModelUnit): number {
  const token = isTokenPriceUnit(unit);
  if (!new RegExp(pricePattern(unit)).test(amount)) {
    throw new Error(token ? '单价最多保留三位小数。' : '单价最多保留六位小数。');
  }
  // The API stores token rates per thousand in micros. Prices per million
  // therefore keep three decimal places when converted back to those micros.
  const micros = parseDecimal(amount, token ? 3 : 6);
  if (!Number.isSafeInteger(micros) || micros > 1_000_000_000_000) {
    throw new Error('单价超出可保存范围。');
  }
  return micros;
}

function fxRateMicros(amount: string) {
  if (!new RegExp(decimalPattern).test(amount)) throw new Error('汇率最多保留六位小数。');
  const micros = parseDecimal(amount, 6);
  if (!Number.isSafeInteger(micros) || micros > 1_000_000_000) {
    throw new Error('汇率超出可保存范围。');
  }
  return micros;
}

function priceBasis(price: PriceDraft) {
  if (!price.effectiveAt) return { capability: price.capability, unit: price.unit };
  if (!Number.isFinite(Date.parse(price.effectiveAt))) throw new Error('请输入有效的生效时间。');
  return {
    capability: price.capability,
    unit: price.unit,
    effectiveAt: price.effectiveAt,
  };
}

export function retailPrice(price: PriceDraft): ModelRetailPrice {
  return { ...priceBasis(price), pointsMicros: priceAmount(price.amount, price.unit) };
}

export function wholesalePrice(price: PriceDraft): ModelWholesalePrice {
  const currency = price.currency.trim().toUpperCase();
  return {
    ...priceBasis(price),
    currency,
    costMicros: priceAmount(price.amount, price.unit),
    ...(currency !== 'CNY' && price.cnyRate ? { cnyRateMicros: fxRateMicros(price.cnyRate) } : {}),
  };
}
