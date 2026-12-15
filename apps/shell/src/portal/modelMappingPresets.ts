import type { ModelCapability, ModelProtocol } from '../api/modelOperations';

type MappingPreset = {
  id: string;
  name: string;
  contextTokens?: number;
  maxOutputTokens: number;
  capabilities: ModelCapability[];
};

export const miniMaxBaseUrl = 'https://api.minimax.io/v1';
export const miniMaxVideoBaseUrl = 'https://api.minimax.io';
export const miniMaxH3 = 'MiniMax-H3';
export const miniMaxH3Preset: MappingPreset = {
  id: 'minimax-h3',
  name: miniMaxH3,
  maxOutputTokens: 0,
  capabilities: ['video_generation'],
};
export const miniMaxM3: MappingPreset & { upstreamModel: string } = {
  id: 'minimax-m3',
  name: 'MiniMax-M3',
  upstreamModel: 'MiniMax-M3',
  contextTokens: 1_000_000,
  maxOutputTokens: 131_072,
  capabilities: ['chat', 'tools', 'image_understanding'],
};

export function isMiniMaxCompatibleEndpoint(protocol?: ModelProtocol, endpointUrl?: string) {
  return (
    protocol === 'openai_compatible' &&
    /^https:\/\/api\.minimax\.io(?:\/v1)?\/?$/.test(endpointUrl ?? '')
  );
}

export function miniMaxMappingPreset(
  upstreamModel: string,
  protocol?: ModelProtocol,
  endpointUrl?: string,
) {
  if (isMiniMaxVideoMapping(upstreamModel, protocol)) return miniMaxH3Preset;
  if (
    upstreamModel === miniMaxM3.upstreamModel &&
    isMiniMaxCompatibleEndpoint(protocol, endpointUrl)
  ) {
    return miniMaxM3;
  }
}

export function isMiniMaxVideoMapping(upstreamModel: string, protocol?: ModelProtocol) {
  return protocol === 'minimax' && upstreamModel === miniMaxH3;
}

export const mappingPresets: MappingPreset[] = [
  {
    id: 'glm-5.3',
    name: 'GLM-5.3',
    contextTokens: 1_048_576,
    maxOutputTokens: 131_072,
    capabilities: ['chat', 'reasoning', 'tools'],
  },
  {
    id: 'glm-5.3-flash',
    name: 'GLM-5.3-Flash',
    contextTokens: 1_048_576,
    maxOutputTokens: 131_072,
    capabilities: ['chat', 'reasoning', 'tools', 'image_understanding', 'video_understanding'],
  },
  {
    id: 'deepseek-flash',
    name: 'DeepSeek V4.1 Flash',
    contextTokens: 1_048_576,
    maxOutputTokens: 393_216,
    capabilities: ['chat', 'reasoning', 'tools', 'image_understanding'],
  },
  {
    id: 'deepseek-v4-pro',
    name: 'DeepSeek V4 Pro',
    contextTokens: 1_048_576,
    maxOutputTokens: 393_216,
    capabilities: ['chat', 'reasoning', 'tools'],
  },
  {
    id: 'claude-sonnet-5-5',
    name: 'Claude Sonnet 5.5',
    contextTokens: 1_048_576,
    maxOutputTokens: 131_072,
    capabilities: ['chat', 'reasoning', 'tools', 'image_understanding'],
  },
  miniMaxM3,
  miniMaxH3Preset,
];

const deepSeekFlashPreset = mappingPresets.find(({ id }) => id === 'deepseek-flash')!;
const nativeDeepSeekFlashAliases = new Set(['deepseek-v4-flash', 'deepseek-v4-flash-vision-exp']);
const knownUpstreamIds = new Map(
  mappingPresets
    .filter((preset) => preset !== miniMaxM3 && preset !== miniMaxH3Preset)
    .map((preset) => [preset.id, preset]),
);
knownUpstreamIds.set('deepseek-v4.1-flash', deepSeekFlashPreset);
knownUpstreamIds.set('deepseek-v4.1-flash-1017', deepSeekFlashPreset);

function isOfficialDeepSeekEndpoint(protocol?: ModelProtocol, endpointUrl?: string) {
  return (
    protocol === 'deepseek' && /^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/i.test(endpointUrl ?? '')
  );
}

export function getMappingPreset(id: string) {
  return mappingPresets.find((preset) => preset.id === id);
}

export function availableMappingCapabilities(
  upstreamModel: string,
  protocol?: ModelProtocol,
  verifiedCapabilities: ModelCapability[] = [],
  endpointUrl?: string,
): ModelCapability[] {
  if (protocol === 'minimax') {
    return isMiniMaxVideoMapping(upstreamModel, protocol) ? ['video_generation'] : [];
  }
  const upstream =
    miniMaxMappingPreset(upstreamModel, protocol, endpointUrl) ??
    actualUpstreamPreset(upstreamModel, protocol, endpointUrl);
  const available = new Set<ModelCapability>([
    'chat',
    ...verifiedCapabilities.filter((capability) => capability !== 'video_generation'),
  ]);
  if (protocol) {
    for (const capability of upstream?.capabilities ?? []) {
      if (protocol === 'openai_compatible' && capability === 'reasoning') continue;
      if (capability === 'video_understanding' && protocol !== 'qwen') continue;
      available.add(capability);
    }
  }
  return [...available];
}

function actualUpstreamPreset(
  upstreamModel: string,
  protocol?: ModelProtocol,
  endpointUrl?: string,
) {
  const exactId = upstreamModel.trim();
  // The vendor's temporary aliases only describe the same upstream on its own API.
  if (
    isOfficialDeepSeekEndpoint(protocol, endpointUrl) &&
    nativeDeepSeekFlashAliases.has(exactId)
  ) {
    return deepSeekFlashPreset;
  }
  const actualId = exactId.toLowerCase().split('/').at(-1) ?? '';
  return knownUpstreamIds.get(actualId);
}

export function mappingPresetDefaults(
  presetId: string,
  upstreamModel: string,
  protocol?: ModelProtocol,
  verifiedCapabilities: ModelCapability[] = [],
  endpointUrl?: string,
) {
  const preset = getMappingPreset(presetId);
  if (!preset) return undefined;
  const upstream = actualUpstreamPreset(upstreamModel, protocol, endpointUrl);
  const directMiniMax = miniMaxMappingPreset(upstreamModel, protocol, endpointUrl) === preset;
  const available = availableMappingCapabilities(
    upstreamModel,
    protocol,
    verifiedCapabilities,
    endpointUrl,
  );
  return {
    name: preset.name,
    capabilities: preset.capabilities.filter((capability) => available.includes(capability)),
    // A compatible gateway may expose aliases. MiniMax's official endpoint uses its canonical ID.
    ...(directMiniMax
      ? { contextTokens: preset.contextTokens, maxOutputTokens: preset.maxOutputTokens }
      : protocol &&
          protocol !== 'openai_compatible' &&
          upstream?.contextTokens !== undefined &&
          preset.contextTokens !== undefined
        ? {
            contextTokens: Math.min(preset.contextTokens, upstream.contextTokens),
            maxOutputTokens: Math.min(preset.maxOutputTokens, upstream.maxOutputTokens),
          }
        : {}),
  };
}
