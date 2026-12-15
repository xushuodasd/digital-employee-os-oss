import { useId } from 'react';
import type { ModelCapability } from '../api/modelOperations';
import { capabilityLabels } from './modelOperationForm';

export type ModelPublicationCheck = {
  capability: ModelCapability;
  verified: boolean;
  priced: boolean;
  blockedReason?: string;
  route?: { id: string; label: string };
  result?: { state: 'testing' | 'failed'; message: string };
};

type ModelPublicationChecklistProps = {
  checks: ModelPublicationCheck[];
  onTest: (routeId: string, capability: ModelCapability) => void;
  onOpenConnections: () => void;
  onOpenRates: (capability: ModelCapability) => void;
};

type CheckTone = 'verified' | 'testing' | 'failed' | 'blocked' | 'pending';

function statusOf(check: ModelPublicationCheck): { label: string; tone: CheckTone } {
  if (check.result?.state === 'testing') return { label: '测试中', tone: 'testing' };
  if (check.result?.state === 'failed') return { label: '未通过', tone: 'failed' };
  if (check.verified) return { label: '已通过', tone: 'verified' };
  if (check.blockedReason) return { label: check.blockedReason, tone: 'blocked' };
  if (!check.route) return { label: '无可测试连接', tone: 'blocked' };
  return { label: '待测试', tone: 'pending' };
}

export function ModelPublicationChecklist({
  checks,
  onTest,
  onOpenConnections,
  onOpenRates,
}: ModelPublicationChecklistProps) {
  const titleId = useId();
  const testable = checks.filter(
    (check) =>
      Boolean(check.route) &&
      !check.verified &&
      !check.blockedReason &&
      check.result?.state !== 'testing',
  );
  const hasTestAction = testable.length > 0;

  return (
    <section className="mc-publication-checklist" aria-labelledby={titleId}>
      <div className="mc-editor__section-heading">
        <h3 id={titleId}>发布检查</h3>
      </div>
      {checks.length ? (
        <ul className="mc-publication-checklist__rows">
          {checks.map((check) => {
            const status = statusOf(check);
            const route = check.route;
            const canTest = testable.includes(check);
            return (
              <li className="mc-publication-checklist__row" key={check.capability}>
                <div className="mc-publication-checklist__identity">
                  <strong>{capabilityLabels[check.capability]}</strong>
                  {route && <span className="mc-publication-checklist__route">{route.label}</span>}
                </div>
                <div className="mc-publication-checklist__meta">
                  <span
                    className={`mc-publication-checklist__state is-${status.tone}`}
                    aria-live="polite"
                  >
                    {status.label}
                  </span>
                  {!check.priced && (
                    <span className="mc-publication-checklist__rate is-missing">待补费率</span>
                  )}
                </div>
                <div className="mc-publication-checklist__actions">
                  {!check.priced && (
                    <button
                      type="button"
                      className="model-console-link"
                      onClick={() => onOpenRates(check.capability)}
                    >
                      编辑费率
                    </button>
                  )}
                  {canTest && route && (
                    <button
                      type="button"
                      className="portal-console-button"
                      onClick={() => onTest(route.id, check.capability)}
                    >
                      测试{capabilityLabels[check.capability]}
                    </button>
                  )}
                </div>
                {check.result && (
                  <p
                    className={`mc-publication-checklist__result is-${check.result.state}`}
                    role={check.result.state === 'failed' ? 'alert' : undefined}
                  >
                    {check.result.message}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mc-editor__empty">尚未选择要验证的能力。</p>
      )}
      <div className="mc-publication-checklist__footer">
        {hasTestAction && (
          <p className="mc-publication-checklist__notice">
            {testable.some(({ capability }) => capability === 'video_generation')
              ? '视频探测会提交一条四秒视频，供应商可能计费。'
              : '测试请求可能计费。文本接口能力最多向供应商发送两次请求。'}
          </p>
        )}
        <button type="button" className="model-console-link" onClick={onOpenConnections}>
          编辑供应商连接
        </button>
      </div>
    </section>
  );
}
