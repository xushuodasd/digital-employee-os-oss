import type { ModelChannel, ModelRouteHealth, OfficialModel } from '../api/modelOperations';
import { capabilityLabels } from './modelOperationForm';
import {
  capabilityAvailabilityLabels,
  explainModelRoutes,
  routeCapabilityStateLabels,
  routeConfigStateLabels,
  type CapabilityExplanation,
  type RouteExplanation,
} from './modelRouteExplanation';

type Props = {
  model: Pick<OfficialModel, 'enabled' | 'capabilities' | 'routes'>;
  channels: ModelChannel[];
  health: ModelRouteHealth[];
  dirty?: boolean;
};

function sourceList(sources: CapabilityExplanation['verifiedSources']) {
  return sources.map((source) => source.label).join('、');
}

function capabilityEvidence(capability: CapabilityExplanation) {
  if (capability.state === 'unavailable') return '没有启用的连接配置此能力。';
  const evidence: string[] = [];
  if (capability.verifiedSources.length) {
    evidence.push(`已验证：${sourceList(capability.verifiedSources)}`);
  }
  if (capability.unverifiedSources.length) {
    evidence.push(`待验证：${sourceList(capability.unverifiedSources)}`);
  }
  return evidence.join('；');
}

function RouteCapabilities({ route }: { route: RouteExplanation }) {
  if (!route.capabilities.length) {
    return <p className="mc-editor__route-note">这条连接尚未配置能力。</p>;
  }
  return (
    <ul className="mc-editor__route-capabilities" aria-label={`连接 ${route.order} 的能力`}>
      {route.capabilities.map((entry) => (
        <li key={entry.capability} data-evidence={entry.state}>
          <span>{capabilityLabels[entry.capability]}</span>
          <small>{routeCapabilityStateLabels[entry.state]}</small>
        </li>
      ))}
    </ul>
  );
}

export function ModelRouteSummary({ model, channels, health, dirty }: Props) {
  const explanation = explainModelRoutes(model, channels, health);
  return (
    <section className="mc-editor__route-summary" aria-label="生效链路与能力说明">
      <div className="mc-editor__section-heading">
        <h3>生效链路与能力</h3>
      </div>
      <p className="mc-editor__route-note">
        以下为只读说明，按已保存的连接配置和测试记录生成；运行时按成功率、剩余容量、延迟和成本动态选择可用链路，配置顺序不代表优先级。
      </p>
      {!model.enabled && (
        <p className="mc-editor__route-note">模型尚未发布，以下能力尚未对客户开放。</p>
      )}
      {dirty && <p className="mc-editor__route-note">未保存的修改尚未计入以下说明。</p>}
      {explanation.routes.length ? (
        <ul className="mc-editor__route-list" aria-label="已配置链路">
          {explanation.routes.map((route) => (
            <li className="mc-editor__route" key={route.routeId} data-route-state={route.state}>
              <div className="mc-editor__route-head">
                <strong>连接 {route.order}</strong>
                <span className="mc-editor__route-state" data-state={route.state}>
                  {routeConfigStateLabels[route.state]}
                </span>
                <code>{route.upstreamModel || '未填写上游模型'}</code>
              </div>
              <dl className="mc-editor__route-meta">
                <div>
                  <dt>供应商</dt>
                  <dd>{route.provider}</dd>
                </div>
                <div>
                  <dt>协议</dt>
                  <dd>{route.protocol}</dd>
                </div>
                <div>
                  <dt>接入地址</dt>
                  <dd>{route.endpoint}</dd>
                </div>
                <div>
                  <dt>密钥</dt>
                  <dd>{route.credential}</dd>
                </div>
              </dl>
              <RouteCapabilities route={route} />
              {route.unavailableVerification.length > 0 && (
                <p className="mc-editor__route-note">
                  {`测试记录包含${route.unavailableVerification
                    .map((capability) => capabilityLabels[capability])
                    .join('、')}，但当前连接不可用，未计入可用能力。`}
                </p>
              )}
              {route.staleVerification.length > 0 && (
                <p className="mc-editor__route-note">
                  {`测试记录还包含${route.staleVerification
                    .map((capability) => capabilityLabels[capability])
                    .join('、')}，但它不在当前链路能力中，未计入可用能力。`}
                </p>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mc-editor__route-empty">尚未配置上游连接。</p>
      )}
      <div className="mc-editor__capability-sources">
        <h4>各能力的来源</h4>
        {explanation.capabilities.length ? (
          <ul aria-label="模型能力来源">
            {explanation.capabilities.map((capability) => (
              <li key={capability.capability} data-availability={capability.state}>
                <span className="mc-editor__capability-title">
                  <strong>{capabilityLabels[capability.capability]}</strong>
                  <span className="mc-editor__capability-state">
                    {capabilityAvailabilityLabels[capability.state]}
                  </span>
                </span>
                <span className="mc-editor__capability-evidence">
                  {capabilityEvidence(capability)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mc-editor__route-note">尚未选择模型能力。</p>
        )}
      </div>
    </section>
  );
}
