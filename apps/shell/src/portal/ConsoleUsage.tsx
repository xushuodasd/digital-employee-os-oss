import { useCallback, useState } from 'react';
import {
  api,
  type ApiBillingBreakdown,
  type ApiBillingDaily,
  type ApiBillingSummary,
} from '../api/client';
import { formatMoney, formatQiyaoAmount } from './billing';
import { MiniBars, sumUsage, type UsageRange } from './billingCharts';
import { ResourceNotice } from './ConsoleNotices';
import { followPortalLink } from './routes';
import { useBillingResource } from './useBillingResource';

const numberFormat = new Intl.NumberFormat('zh-CN');
const percentFormat = new Intl.NumberFormat('zh-CN', {
  style: 'percent',
  maximumFractionDigits: 1,
});

const rangeOptions: { value: UsageRange; label: string }[] = [
  { value: 1, label: '今天' },
  { value: 7, label: '近 7 天' },
  { value: 30, label: '近 30 天' },
];

function usesPoints(summary: ApiBillingSummary) {
  return summary.wallet.availablePoints !== undefined;
}

function formatSpend(summary: ApiBillingSummary, micros: number, points?: number) {
  return usesPoints(summary)
    ? formatQiyaoAmount(micros, summary.currency, points)
    : formatMoney(micros, summary.currency);
}

function modelName(model: ApiBillingBreakdown) {
  return model.key || '未归属模型';
}

function TopModels({
  models,
  title,
  metric,
}: {
  models: readonly ApiBillingBreakdown[];
  title: string;
  metric: (model: ApiBillingBreakdown) => string;
}) {
  if (models.length === 0) return null;
  return (
    <div className="portal-usage-top">
      <h3>{title}</h3>
      <ol>
        {models.map((model) => (
          <li key={model.key}>
            <span>{modelName(model)}</span>
            <span>{metric(model)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function UsageCard({
  label,
  value,
  dailyValues,
  chartLabel,
  models,
  metric,
}: {
  label: string;
  value: string;
  dailyValues: readonly number[];
  chartLabel: string;
  models: readonly ApiBillingBreakdown[];
  metric: (model: ApiBillingBreakdown) => string;
}) {
  return (
    <article className="portal-usage-card">
      <p className="portal-usage-card-label">{label}</p>
      <p className="portal-usage-card-value">{value}</p>
      <MiniBars values={dailyValues} label={chartLabel} />
      <TopModels models={models} title={`${label}前三`} metric={metric} />
    </article>
  );
}

function ModelTable({
  models,
  totalSpendMicros,
  summary,
}: {
  models: readonly ApiBillingBreakdown[];
  totalSpendMicros: number;
  summary: ApiBillingSummary;
}) {
  if (models.length === 0) {
    return <p className="portal-usage-empty">所选范围内还没有模型调用记录。</p>;
  }

  return (
    <div className="portal-usage-table-wrap">
      <table className="portal-usage-table">
        <caption className="portal-usage-sr-only">模型用量明细</caption>
        <thead>
          <tr>
            <th scope="col">模型</th>
            <th scope="col">花费</th>
            <th scope="col">请求数</th>
            <th scope="col">Token</th>
            <th scope="col">占比</th>
          </tr>
        </thead>
        <tbody>
          {models.map((model) => {
            const share =
              totalSpendMicros > 0
                ? Math.max(0, Math.min(100, (model.spendMicros / totalSpendMicros) * 100))
                : 0;
            return (
              <tr key={model.key}>
                <td className="portal-usage-model">{modelName(model)}</td>
                <td className="portal-usage-numeric">
                  {formatSpend(summary, model.spendMicros, model.spendPoints)}
                </td>
                <td className="portal-usage-numeric">{numberFormat.format(model.requests)}</td>
                <td className="portal-usage-numeric">
                  {numberFormat.format(model.promptTokens + model.completionTokens)}
                </td>
                <td>
                  <div className="portal-usage-ratio">
                    <span className="portal-usage-ratio-bar">
                      <span style={{ width: `${share}%` }} />
                    </span>
                    <span className="portal-usage-ratio-label">
                      {percentFormat.format(share / 100)}
                    </span>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function ConsoleUsage({
  token,
  orgId,
  canRead,
}: {
  token: string;
  orgId: string;
  canRead: boolean;
}) {
  const [range, setRange] = useState<UsageRange>(7);
  const [retry, setRetry] = useState(0);
  const load = useCallback(() => api.billingSummary(token, orgId, range), [token, orgId, range]);
  const summary = useBillingResource(canRead ? load : null, `${range}:${retry}`);

  if (summary.status !== 'ready') {
    return (
      <div className="portal-usage-page">
        <div className="portal-usage-ranges" role="group" aria-label="统计范围">
          {rangeOptions.map((option) => (
            <button
              key={option.value}
              className="portal-console-button"
              type="button"
              aria-pressed={range === option.value}
              onClick={() => setRange(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <section className="portal-console-panel" aria-labelledby="usage-state">
          <h2 id="usage-state">使用统计</h2>
          <ResourceNotice
            status={summary.status}
            topic="使用统计"
            onRetry={() => setRetry((current) => current + 1)}
          />
        </section>
      </div>
    );
  }

  const data = summary.data;
  const total = sumUsage(data.daily);
  const spend = formatSpend(data, total.spendMicros, total.spendPoints);
  const requests = numberFormat.format(total.requests);
  const tokens = numberFormat.format(total.promptTokens + total.completionTokens);
  const models = data.byModel;
  const top = [...models].sort((a, b) => b.spendMicros - a.spendMicros).slice(0, 3);
  const daily: ApiBillingDaily[] = data.daily;

  return (
    <div className="portal-usage-page">
      <div className="portal-usage-ranges" role="group" aria-label="统计范围">
        {rangeOptions.map((option) => (
          <button
            key={option.value}
            className="portal-console-button"
            type="button"
            aria-pressed={range === option.value}
            onClick={() => setRange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div className="portal-usage-cards">
        <UsageCard
          label="花费"
          value={spend}
          dailyValues={daily.map((point) => point.spendMicros)}
          chartLabel="每日花费"
          models={top}
          metric={(model) => formatSpend(data, model.spendMicros, model.spendPoints)}
        />
        <UsageCard
          label="请求数"
          value={requests}
          dailyValues={daily.map((point) => point.requests)}
          chartLabel="每日请求数"
          models={top}
          metric={(model) => numberFormat.format(model.requests)}
        />
        <UsageCard
          label="Token 数"
          value={tokens}
          dailyValues={daily.map((point) => point.promptTokens + point.completionTokens)}
          chartLabel="每日 Token 数"
          models={top}
          metric={(model) => numberFormat.format(model.promptTokens + model.completionTokens)}
        />
      </div>
      <section className="portal-console-panel" aria-labelledby="usage-models">
        <h2 id="usage-models">模型明细</h2>
        <ModelTable models={models} totalSpendMicros={total.spendMicros} summary={data} />
      </section>
      <div className="portal-usage-footer">
        <a href="/console/credits" onClick={followPortalLink}>
          查看账单明细
        </a>
      </div>
    </div>
  );
}
