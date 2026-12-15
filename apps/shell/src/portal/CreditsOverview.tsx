import { Activity, ArrowRight, Download } from 'lucide-react';
import type { ApiBillingSummary } from '../api/client';
import { formatMoney, formatQiyaoAmount } from './billing';
import { SpendTrendChart, sumUsage } from './billingCharts';
import { followPortalLink } from './routes';

const numberFormat = new Intl.NumberFormat('zh-CN');

export function CreditsOverview({ summary }: { summary: ApiBillingSummary }) {
  const total = sumUsage(summary.daily);
  const usePoints = summary.wallet.availablePoints !== undefined;
  const spend = usePoints
    ? formatQiyaoAmount(total.spendMicros, summary.currency, total.spendPoints)
    : formatMoney(total.spendMicros, summary.currency);

  return (
    <section
      className="portal-console-panel portal-credits-overview"
      aria-labelledby="credits-overview"
    >
      <h2 id="credits-overview">
        <Activity size={17} aria-hidden="true" /> 用量概览
      </h2>
      <dl className="portal-credits-overview-metrics">
        <div>
          <dt>近 30 天花费</dt>
          <dd>{spend}</dd>
        </div>
        <div>
          <dt>Token 数</dt>
          <dd>{numberFormat.format(total.promptTokens + total.completionTokens)}</dd>
        </div>
        <div>
          <dt>请求数</dt>
          <dd>{numberFormat.format(total.requests)}</dd>
        </div>
      </dl>
      <SpendTrendChart points={summary.daily} currency={summary.currency} usePoints={usePoints} />
      {total.spendMicros === 0 && <p className="portal-usage-empty">近 30 天还没有扣费记录。</p>}
      <div className="portal-credits-overview-links">
        <a href="/console/usage" onClick={followPortalLink}>
          查看使用统计
          <ArrowRight size={15} aria-hidden="true" />
        </a>
        <a href="/console/download" onClick={followPortalLink}>
          下载桌面端
          <Download size={15} aria-hidden="true" />
        </a>
      </div>
    </section>
  );
}
