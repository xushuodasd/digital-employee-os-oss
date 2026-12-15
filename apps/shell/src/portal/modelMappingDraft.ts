import type {
  ModelCapability,
  ModelChannel,
  ModelRetailPrice,
  ModelRoute,
  ModelUpstreamSource,
  OfficialModel,
} from '../api/modelOperations';
import { newId } from '../shell/id';
import { modelPriceUnits, operationIdPattern, retailPrice } from './modelOperationForm';

export type ModelMappingSource = {
  name: string;
  contextTokens?: number;
  // Set only by a dedicated template action; ordinary mappings start from the generic form.
  presetId?: string;
} & Pick<
  ModelRoute,
  'channelId' | 'endpointId' | 'credentialId' | 'upstreamModel' | 'upstreamSourceId'
>;

export function registeredMappingSource(
  channel: ModelChannel,
  source: ModelUpstreamSource,
): ModelMappingSource {
  return {
    name: channel.name,
    channelId: channel.id,
    endpointId: source.endpointId,
    credentialId: source.credentialId,
    upstreamModel: source.upstreamModel,
    upstreamSourceId: source.id,
  };
}

export function supplierNamesWithMultipleKeys(channels: ModelChannel[]) {
  const names = new Set<string>();
  const namesWithMultipleKeys = new Set<string>();
  for (const channel of channels) {
    if (channel.credentials.length === 0) continue;
    if (channel.credentials.length > 1 || names.has(channel.name)) {
      namesWithMultipleKeys.add(channel.name);
    }
    names.add(channel.name);
  }
  return namesWithMultipleKeys;
}

export function mappingConnectionLabel(
  channel: ModelChannel | undefined,
  source: ModelMappingSource,
  suppliersWithMultipleKeys: ReadonlySet<string>,
) {
  const endpoint = channel?.endpoints.find(({ id }) => id === source.endpointId);
  const keyLabel = channel?.credentials
    .find(({ id, endpointId }) => id === source.credentialId && endpointId === source.endpointId)
    ?.label.trim();
  let address = source.endpointId;
  if (endpoint) {
    try {
      const url = new URL(endpoint.url);
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        address = url.origin + url.pathname;
      }
    } catch {
      // Keep the configured endpoint identifier when the address cannot be parsed.
    }
  }
  if (!keyLabel) return { address, key: source.credentialId };
  const needsId = suppliersWithMultipleKeys.has(channel?.name ?? source.name);
  const key = needsId ? `${keyLabel} (${source.credentialId})` : keyLabel;
  return { address, key };
}

const modelIdPattern = new RegExp(`^(?:${operationIdPattern})$`);
const encoder = new TextEncoder();

type Alias = { id: string; displayName: string };

export function suggestMappingId(base: string, models: OfficialModel[]): string {
  const taken = new Set(models.map(({ id }) => id.toLowerCase()));
  const key = base.toLowerCase();
  if (!taken.has(key)) return base;

  let suffix = 2;
  while (taken.has(`${key}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

function splitAlias(raw: string): Alias {
  const separator = raw.indexOf('|');
  return {
    id: separator === -1 ? raw : raw.slice(0, separator),
    displayName: separator === -1 ? '' : raw.slice(separator + 1),
  };
}

function parseAliases(aliases: string | Alias, existingModels: OfficialModel[]): Alias[] {
  const entries =
    typeof aliases === 'string'
      ? aliases
          .split(/\r?\n/)
          .filter((line) => line.trim())
          .map(splitAlias)
      : [aliases];
  if (!entries.length) throw new Error('请填写至少一个调用 ID。');
  if (existingModels.length + entries.length > 128) {
    throw new Error(
      `平台最多保存 128 个模型。已有 ${existingModels.length} 个，本次新增 ${entries.length} 个。`,
    );
  }
  const existing = new Set(existingModels.map((model) => model.id.toLowerCase()));
  const seen = new Set<string>();
  return entries.map((entry) => {
    const id = entry.id.trim();
    const displayName = entry.displayName.trim() || id;
    if (!id) throw new Error('请填写调用 ID。');
    if (!modelIdPattern.test(id)) {
      throw new Error('调用 ID 须以字母或数字开头，只能包含字母、数字和 . _ : -，最长 64 个字符。');
    }
    if (encoder.encode(displayName).length > 128) {
      throw new Error(`「${id}」的显示名称不能超过 128 个 UTF-8 字节。`);
    }
    if (/\p{Cc}/u.test(displayName)) throw new Error(`「${id}」的显示名称不能包含控制字符。`);
    const key = id.toLowerCase();
    if (existing.has(key)) throw new Error(`调用 ID「${id}」已存在。`);
    if (seen.has(key)) throw new Error(`调用 ID「${id}」在本次映射中重复。`);
    seen.add(key);
    return { id, displayName };
  });
}

function chatPrices(inputPrice: string, outputPrice: string): ModelRetailPrice[] {
  const input = inputPrice.trim();
  const output = outputPrice.trim();
  if (!input && !output) return [];
  if (!input) throw new Error('已填写输出价格，请同时填写输入价格，或同时留空。');
  if (!output) throw new Error('已填写输入价格，请同时填写输出价格，或同时留空。');
  return [
    retailPrice({
      capability: 'chat',
      unit: 'input_tokens_1k',
      amount: input,
      currency: 'CNY',
      cnyRate: '',
      effectiveAt: '',
    }),
    retailPrice({
      capability: 'chat',
      unit: 'output_tokens_1k',
      amount: output,
      currency: 'CNY',
      cnyRate: '',
      effectiveAt: '',
    }),
  ];
}

export function createModelMappings(
  aliases: string | Alias,
  inputPrice: string,
  outputPrice: string,
  existingModels: OfficialModel[],
  source: ModelMappingSource,
  settings?: { capabilities: ModelCapability[]; maxOutputTokens?: number; contextTokens?: number },
): OfficialModel[] {
  const parsed = parseAliases(aliases, existingModels);
  const capabilities: ModelCapability[] = settings?.capabilities ?? ['chat'];
  const video = capabilities.length === 1 && capabilities[0] === 'video_generation';
  const tokenRates = video ? [] : chatPrices(inputPrice, outputPrice);
  const prices = video
    ? modelPriceUnits('video_generation').flatMap((unit, index) => {
        const amount = (index === 0 ? inputPrice : outputPrice).trim();
        return amount
          ? [
              retailPrice({
                capability: 'video_generation',
                unit,
                amount,
                currency: 'CNY',
                cnyRate: '',
                effectiveAt: '',
              }),
            ]
          : [];
      })
    : capabilities.flatMap((capability) => tokenRates.map((price) => ({ ...price, capability })));
  const contextTokens = video ? undefined : (settings?.contextTokens ?? source.contextTokens);
  return parsed.map(({ id, displayName }) => ({
    id,
    displayName,
    enabled: false,
    maxOutputTokens: settings?.maxOutputTokens ?? 2048,
    ...(contextTokens !== undefined ? { contextTokens } : {}),
    capabilities: [...capabilities],
    prices: prices.map((price) => ({ ...price })),
    routes: [
      {
        id: newId(),
        channelId: source.channelId,
        endpointId: source.endpointId,
        credentialId: source.credentialId,
        upstreamModel: source.upstreamModel,
        ...(source.upstreamSourceId ? { upstreamSourceId: source.upstreamSourceId } : {}),
        capabilities: [...capabilities],
        maxInFlight: source.upstreamSourceId ? 0 : 8,
        prices: [],
      },
    ],
  }));
}
