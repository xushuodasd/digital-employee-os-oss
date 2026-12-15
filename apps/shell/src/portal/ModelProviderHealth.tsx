import type {
  ModelChannel,
  ModelCredential,
  ModelOperations,
  ModelRoute,
  ModelRouteHealth,
  OfficialModel,
} from '../api/modelOperations';
import { capabilityLabels, protocolLabels } from './modelOperationForm';
import './model-provider-health.css';

type ProviderStatus = 'no-key' | 'pending' | 'healthy' | 'problematic';

type Connection = {
  model: OfficialModel;
  route: ModelRoute;
  credential?: ModelCredential;
  observation?: ModelRouteHealth;
  active: boolean;
};

const providerStatusLabels: Record<ProviderStatus, string> = {
  'no-key': '未配置可用密钥',
  pending: '待观测',
  healthy: '运行正常',
  problematic: '运行异常',
};

const successPercentage = new Intl.NumberFormat('zh-CN', {
  style: 'percent',
  maximumFractionDigits: 1,
});

function channelConnections(configuration: ModelOperations, channel: ModelChannel): Connection[] {
  const observations = configuration.health ?? [];
  return configuration.models.flatMap((model) =>
    model.routes
      .filter((route) => route.channelId === channel.id)
      .map((route) => {
        const credential = channel.credentials.find((entry) => entry.id === route.credentialId);
        return {
          model,
          route,
          credential,
          observation: observations.find((entry) => entry.routeId === route.id),
          active:
            model.enabled &&
            !route.disabled &&
            credential?.configured === true &&
            !credential.disabled,
        };
      }),
  );
}

function connectionVerified(connection: Connection) {
  const verified = connection.observation?.verifiedCapabilities ?? [];
  return verified.some((capability) => connection.route.capabilities.includes(capability));
}

function providerStatus(channel: ModelChannel, connections: Connection[]): ProviderStatus {
  const hasActiveKey = channel.credentials.some(
    (credential) => credential.configured === true && credential.disabled !== true,
  );
  if (!hasActiveKey) return 'no-key';

  const active = connections.filter((connection) => connection.active);
  // An open or half-open circuit is an observed runtime failure. Half-open is
  // still recovering, so it is reported as problematic until it closes again.
  // `lastError` is inspected only for presence; its text is never rendered.
  if (
    active.some(
      (connection) =>
        connection.observation?.state === 'open' ||
        connection.observation?.state === 'half_open' ||
        Boolean(connection.observation?.lastError),
    )
  ) {
    return 'problematic';
  }
  const healthy = active.some(
    (connection) =>
      connection.observation?.state === 'closed' && connection.observation.runtimeObserved,
  );
  return healthy ? 'healthy' : 'pending';
}

function connectionLabel(connection: Connection) {
  if (connection.route.disabled) return '连接已停用';
  if (!connection.credential) return '凭据缺失';
  if (connection.credential.disabled) return '密钥已停用';
  if (connection.credential.configured !== true) return '待录入密钥';
  if (!connection.model.enabled) return '草稿未发布';
  const observation = connection.observation;
  if (observation?.state === 'open') return '熔断';
  if (observation?.state === 'half_open') return '恢复探测';
  if (observation?.lastError) return '最近调用异常';
  if (observation?.runtimeObserved) return '可用';
  return connectionVerified(connection) ? '尚无线上调用观测' : '待验证';
}

function connectionTone(connection: Connection) {
  if (!connection.active) return 'inactive';
  if (connection.observation?.lastError) return 'problematic';
  switch (connection.observation?.state) {
    case 'open':
    case 'half_open':
      return 'problematic';
    case 'closed':
      return connection.observation.runtimeObserved ? 'healthy' : 'pending';
    default:
      return 'pending';
  }
}

function observedMetrics(observation: ModelRouteHealth) {
  const metrics: Array<{ label: string; value: string }> = [];
  if (!observation.runtimeObserved) return metrics;
  if (observation.successRate !== undefined) {
    metrics.push({
      label: '成功率',
      value: successPercentage.format(observation.successRate),
    });
  }
  if (observation.firstTokenObserved && observation.firstTokenMs !== undefined) {
    metrics.push({ label: '响应延迟', value: `${observation.firstTokenMs} ms` });
  }
  if (observation.remainingCapacity !== undefined) {
    metrics.push({ label: '剩余并发', value: String(observation.remainingCapacity) });
  }
  return metrics;
}

function ConnectionRow({ connection }: { connection: Connection }) {
  const { model, route, observation, active, credential } = connection;
  const metrics = active && observation ? observedMetrics(observation) : [];
  const verifiedLabel =
    !route.disabled && credential?.configured && !credential.disabled
      ? (observation?.verifiedCapabilities ?? [])
          .filter((capability) => route.capabilities.includes(capability))
          .map((capability) => capabilityLabels[capability])
          .join('、')
      : '';
  return (
    <li>
      <div className="model-provider-health__connection-head">
        <span className="model-provider-health__connection-name">
          <strong>{model.displayName}</strong>
          <code>{route.upstreamModel}</code>
        </span>
        <span className="model-provider-health__state" data-state={connectionTone(connection)}>
          {connectionLabel(connection)}
        </span>
      </div>
      {metrics.length > 0 && (
        <dl className="model-provider-health__metrics">
          {metrics.map((metric) => (
            <div key={metric.label}>
              <dt>{metric.label}</dt>
              <dd>{metric.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {verifiedLabel && (
        <p className="model-provider-health__verified">已验证能力：{verifiedLabel}</p>
      )}
    </li>
  );
}

export function ModelProviderHealth({ configuration }: { configuration: ModelOperations }) {
  const suppliers = configuration.channels.map((channel) => {
    const connections = channelConnections(configuration, channel);
    return {
      channel,
      connections,
      status: providerStatus(channel, connections),
    };
  });
  if (!suppliers.length) {
    return (
      <p className="model-provider-health__empty">还没有供应商，添加供应商后可查看运行状态。</p>
    );
  }

  return (
    <ul className="model-provider-health__providers" aria-label="供应商健康状态">
      {suppliers.map(({ channel, connections, status }) => (
        <li key={channel.id}>
          <details className="model-provider-health__provider">
            <summary>
              <span className="model-provider-health__identity">
                <strong>{channel.name}</strong>
                <small>
                  {protocolLabels[channel.protocol]}
                  {channel.region ? ` · ${channel.region}` : ''}
                </small>
              </span>
              <span className="model-provider-health__counts">{connections.length} 个连接</span>
              <span className="model-provider-health__status" data-status={status}>
                {providerStatusLabels[status]}
              </span>
              <span className="model-provider-health__chevron" aria-hidden="true" />
            </summary>
            <div className="model-provider-health__body">
              {connections.length === 0 ? (
                <p className="model-provider-health__no-connections">尚未关联模型连接。</p>
              ) : (
                <ul
                  className="model-provider-health__connections"
                  aria-label={`${channel.name}的关联连接`}
                >
                  {connections.map((connection) => (
                    <ConnectionRow
                      key={`${connection.model.id}/${connection.route.id}`}
                      connection={connection}
                    />
                  ))}
                </ul>
              )}
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
}
