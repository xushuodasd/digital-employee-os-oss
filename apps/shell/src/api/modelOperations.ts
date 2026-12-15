export type ModelProtocol =
  'deepseek' | 'glm' | 'minimax' | 'openai' | 'openai_compatible' | 'qwen';

export type ModelCapability =
  | 'chat'
  | 'reasoning'
  | 'tools'
  | 'web_search'
  | 'file_parse'
  | 'image_understanding'
  | 'video_understanding'
  | 'transcription'
  | 'image_generation'
  | 'speech'
  | 'video_generation';

export type ModelUnit =
  | 'input_tokens_1k'
  | 'output_tokens_1k'
  | 'minute'
  | 'page'
  | 'image'
  | 'call'
  | 'characters_1k'
  | 'video_768p_second'
  | 'video_2k_second';

export type ModelEndpoint = { id: string; url: string };
export type ModelCredential = {
  id: string;
  label: string;
  endpointId: string;
  disabled?: boolean;
  configured?: boolean;
};

export type ModelChannel = {
  id: string;
  name: string;
  protocol: ModelProtocol;
  region?: string;
  workspace?: string;
  endpoints: ModelEndpoint[];
  credentials: ModelCredential[];
  upstreamModels?: ModelUpstreamSource[];
};

type PriceBasis = { capability: ModelCapability; unit: ModelUnit; effectiveAt?: string };
export type ModelRetailPrice = PriceBasis & { pointsMicros: number };
export type ModelWholesalePrice = PriceBasis & {
  costMicros: number;
  currency: string;
  cnyRateMicros?: number;
};

export type ModelUpstreamSource = {
  id: string;
  endpointId: string;
  credentialId: string;
  upstreamModel: string;
  maxInFlight?: number;
  prices: ModelWholesalePrice[];
};

export type ModelRoute = {
  id: string;
  channelId: string;
  endpointId: string;
  credentialId: string;
  upstreamModel: string;
  upstreamSourceId?: string;
  capabilities: ModelCapability[];
  maxInFlight: number;
  prices: ModelWholesalePrice[];
  disabled?: boolean;
};

export type OfficialModel = {
  id: string;
  displayName: string;
  enabled: boolean;
  default?: boolean;
  maxOutputTokens: number;
  contextTokens?: number;
  capabilities: ModelCapability[];
  prices: ModelRetailPrice[];
  routes: ModelRoute[];
};

export type ModelRouteHealth = {
  routeId: string;
  state: 'untested' | 'closed' | 'open' | 'half_open';
  successRate?: number;
  remainingCapacity?: number;
  firstTokenMs?: number;
  runtimeObserved?: boolean;
  firstTokenObserved?: boolean;
  lastError?: string;
  verifiedCapabilities?: ModelCapability[];
};

export type ModelConfiguration = {
  revision: number;
  channels: ModelChannel[];
  models: OfficialModel[];
};

export type ModelOperations = ModelConfiguration & { health?: ModelRouteHealth[] };

export type ModelRouteTestResult = {
  routeId: string;
  capability: ModelCapability;
  status: 'running' | 'verified';
  retryAfterSeconds?: number;
};

export type OfficialModelCatalogItem = {
  id: string;
  displayName: string;
  enabled: boolean;
  default?: boolean;
  maxOutputTokens?: number;
  contextTokens?: number;
  capabilities: string[];
  prices: { capability: string; unit: string; pointsMicros: number; effectiveAt?: string }[];
};

export type OfficialTranscriptionInput = {
  attachments: [{ name: string; mimeType: 'audio/wav'; data: string }];
};

export type OfficialTranscriptionInvocation = { id: string } & (
  | { status: 'running'; retryAfterSeconds: number }
  | { status: 'completed'; result: { text: string }; pointsMicros?: number }
  | { status: 'failed' }
);

export type OfficialVideoResolution = '768P' | '2K';
export type OfficialVideoAspectRatio = '21:9' | '16:9' | '4:3' | '1:1' | '3:4' | '9:16';
export type OfficialVideoOptions = {
  durationSeconds?: number;
  resolution?: OfficialVideoResolution;
  aspectRatio?: OfficialVideoAspectRatio | 'adaptive';
  generateAudio?: boolean;
};

export type OfficialVideoFirstFrame = {
  name: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  data: string;
};

export type OfficialVideoInput = {
  text: string;
  video?: OfficialVideoOptions;
  attachments?: [OfficialVideoFirstFrame];
};

export type OfficialVideoClip = {
  data: string;
  mediaType: 'video/mp4';
  video: {
    durationSeconds: number;
    resolution: OfficialVideoResolution;
    aspectRatio: OfficialVideoAspectRatio;
  };
};

export type OfficialVideoInvocation = {
  id: string;
  model: string;
  capability: 'video_generation';
} & (
  | { status: 'running'; retryAfterSeconds: number }
  | {
      status: 'completed';
      result: OfficialVideoClip;
      usage?: Record<string, number>;
      pointsMicros?: number;
    }
);
