import type {
  ModelCapability,
  ModelChannel,
  ModelCredential,
  ModelEndpoint,
  ModelRoute,
  ModelRouteHealth,
  OfficialModel,
} from '../api/modelOperations';
import {
  mappingConnectionLabel,
  supplierNamesWithMultipleKeys,
  type ModelMappingSource,
} from './modelMappingDraft';
import { protocolLabels } from './modelOperationForm';

export type RouteConfigState =
  | 'ready'
  | 'disabled'
  | 'provider-missing'
  | 'endpoint-missing'
  | 'credential-missing'
  | 'credential-disabled'
  | 'credential-unconfigured';

export const routeConfigStateLabels: Record<RouteConfigState, string> = {
  ready: '配置完整',
  disabled: '连接已停用',
  'provider-missing': '供应商已移除',
  'endpoint-missing': '接入地址已移除',
  'credential-missing': '凭据已移除',
  'credential-disabled': '密钥已停用',
  'credential-unconfigured': '待录入密钥',
};

export type RouteCapabilityState = 'verified' | 'unverified' | 'unavailable' | 'unoffered';

export const routeCapabilityStateLabels: Record<RouteCapabilityState, string> = {
  verified: '已验证',
  unverified: '待验证',
  unavailable: '当前不可用',
  unoffered: '未开放',
};

export type CapabilityAvailability = 'verified' | 'unverified' | 'unavailable';

export const capabilityAvailabilityLabels: Record<CapabilityAvailability, string> = {
  verified: '已验证',
  unverified: '待验证',
  unavailable: '无可用连接',
};

export type RouteCapabilityExplanation = {
  capability: ModelCapability;
  state: RouteCapabilityState;
};

export type CapabilitySource = { routeId: string; order: number; label: string };

export type RouteExplanation = {
  routeId: string;
  order: number;
  upstreamModel: string;
  provider: string;
  protocol: string;
  endpoint: string;
  credential: string;
  state: RouteConfigState;
  usable: boolean;
  capabilities: RouteCapabilityExplanation[];
  // Verification records that cannot back an available capability.
  staleVerification: ModelCapability[];
  unavailableVerification: ModelCapability[];
};

export type CapabilityExplanation = {
  capability: ModelCapability;
  state: CapabilityAvailability;
  verifiedSources: CapabilitySource[];
  unverifiedSources: CapabilitySource[];
};

export type ModelRouteExplanation = {
  routes: RouteExplanation[];
  capabilities: CapabilityExplanation[];
};

type ExplainableModel = Pick<OfficialModel, 'enabled' | 'capabilities' | 'routes'>;

function routeConfigState(
  route: ModelRoute,
  channel: ModelChannel | undefined,
  endpoint: ModelEndpoint | undefined,
  credential: ModelCredential | undefined,
): RouteConfigState {
  if (route.disabled) return 'disabled';
  if (!channel) return 'provider-missing';
  if (!endpoint) return 'endpoint-missing';
  if (!credential) return 'credential-missing';
  if (credential.disabled) return 'credential-disabled';
  if (credential.configured !== true) return 'credential-unconfigured';
  return 'ready';
}

function connectionLabels(
  route: ModelRoute,
  channel: ModelChannel | undefined,
  suppliers: ReadonlySet<string>,
) {
  const source: ModelMappingSource = {
    name: channel?.name ?? '',
    channelId: route.channelId,
    endpointId: route.endpointId,
    credentialId: route.credentialId,
    upstreamModel: route.upstreamModel,
    ...(route.upstreamSourceId ? { upstreamSourceId: route.upstreamSourceId } : {}),
  };
  return mappingConnectionLabel(channel, source, suppliers);
}

function sourceOf(route: RouteExplanation): CapabilitySource {
  return {
    routeId: route.routeId,
    order: route.order,
    label: `连接 ${route.order} · ${route.provider} / ${route.upstreamModel || '未填写上游模型'}`,
  };
}

export function explainModelRoutes(
  model: ExplainableModel,
  channels: ModelChannel[],
  health: ModelRouteHealth[],
): ModelRouteExplanation {
  const suppliers = supplierNamesWithMultipleKeys(channels);
  const routes: RouteExplanation[] = model.routes.map((route, index) => {
    const channel = channels.find((entry) => entry.id === route.channelId);
    const endpoint = channel?.endpoints.find((entry) => entry.id === route.endpointId);
    const credential = channel?.credentials.find(
      (entry) => entry.id === route.credentialId && entry.endpointId === route.endpointId,
    );
    const state = routeConfigState(route, channel, endpoint, credential);
    const usable = state === 'ready';
    const connection = connectionLabels(route, channel, suppliers);
    // Only the record for this exact route can verify this route's capabilities.
    const evidence = new Set(
      health.find((entry) => entry.routeId === route.id)?.verifiedCapabilities ?? [],
    );
    const capabilities: RouteCapabilityExplanation[] = route.capabilities.map((capability) => {
      if (!model.capabilities.includes(capability)) {
        return { capability, state: 'unoffered' };
      }
      if (!usable) return { capability, state: 'unavailable' };
      return {
        capability,
        state: evidence.has(capability) ? 'verified' : 'unverified',
      };
    });
    return {
      routeId: route.id,
      order: index + 1,
      upstreamModel: route.upstreamModel,
      provider: channel?.name ?? '供应商已移除',
      protocol: channel ? protocolLabels[channel.protocol] : '协议未知',
      endpoint: connection.address || '未选择接入地址',
      credential: connection.key || '未选择凭据',
      state,
      usable,
      capabilities,
      staleVerification: [...evidence].filter(
        (capability) => !route.capabilities.includes(capability),
      ),
      unavailableVerification: [...evidence].filter(
        (capability) => route.capabilities.includes(capability) && !usable,
      ),
    };
  });
  const capabilities: CapabilityExplanation[] = model.capabilities.map((capability) => {
    const verifiedSources = routes
      .filter((route) =>
        route.capabilities.some(
          (entry) => entry.capability === capability && entry.state === 'verified',
        ),
      )
      .map(sourceOf);
    const unverifiedSources = routes
      .filter((route) =>
        route.capabilities.some(
          (entry) => entry.capability === capability && entry.state === 'unverified',
        ),
      )
      .map(sourceOf);
    const state: CapabilityAvailability = verifiedSources.length
      ? 'verified'
      : unverifiedSources.length
        ? 'unverified'
        : 'unavailable';
    return {
      capability,
      state,
      verifiedSources,
      unverifiedSources,
    };
  });
  return { routes, capabilities };
}
