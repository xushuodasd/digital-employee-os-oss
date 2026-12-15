import {
  adDateRange,
  formatCount,
  formatMetricValue,
  formatMoney,
  formatSignedCount,
  formatSignedMoney,
  metricChangeText,
  type AdOperations,
  type DateWindow,
  type MetricKind,
} from './adOperations';
import {
  breakdownBy,
  comparisonOf,
  explainChanges,
  projectEdits,
  totalsOf,
  type BreakdownRow,
} from './analysis';

const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => entities[character]!);
}

function formatWindow(window: DateWindow): string {
  return window.start && window.end ? `${window.start} 至 ${window.end}` : '未设置';
}

function signedClass(value: number): string {
  if (value > 0) return 'pos';
  if (value < 0) return 'neg';
  return '';
}

function spendClass(value: number): string {
  if (value > 0) return 'cost';
  if (value < 0) return 'saving';
  return '';
}

function breakdownTable(title: string, groups: BreakdownRow[]): string {
  const rows = groups
    .map(
      (group) => `<tr>
        <th scope="row">${escapeHtml(group.name)}</th>
        <td>${formatMoney(group.current.spendCents)}</td>
        <td>${formatMoney(group.baseline.spendCents)}</td>
        <td class="${spendClass(group.spendDelta)}">${formatSignedMoney(group.spendDelta)}</td>
        <td>${formatMoney(group.current.revenueCents)}</td>
        <td class="${signedClass(group.revenueDelta)}">${formatSignedMoney(group.revenueDelta)}</td>
        <td>${formatCount(group.current.orders)}</td>
        <td class="${signedClass(group.ordersDelta)}">${formatSignedCount(group.ordersDelta)}</td>
        <td>${group.currentRoas === null ? '—' : `${group.currentRoas.toFixed(2)}x`}</td>
        <td>${group.baselineRoas === null ? '—' : `${group.baselineRoas.toFixed(2)}x`}</td>
      </tr>`,
    )
    .join('');
  return `<section>
    <h3>${escapeHtml(title)}</h3>
    ${
      groups.length
        ? `<table>
      <thead><tr>
        <th scope="col">名称</th><th scope="col">当前费用</th><th scope="col">对比费用</th>
        <th scope="col">费用变化</th><th scope="col">当前收入</th><th scope="col">收入变化</th>
        <th scope="col">当前订单</th><th scope="col">订单变化</th>
        <th scope="col">当前 ROAS</th><th scope="col">对比 ROAS</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>`
        : '<p class="empty">两个窗口都没有可归因的明细。</p>'
    }
  </section>`;
}

export function adReportFileName(title: string): string {
  const safe = (title || '投放复盘').replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').slice(0, 100);
  return `投流复盘-${safe}.html`;
}

export function adReportDocument(state: AdOperations, generatedAt: string, saved: boolean): string {
  const comparison = comparisonOf(state.rows, state.current, state.baseline);
  const explanation = explainChanges(state.rows, state.current, state.baseline);
  const campaignBreakdown = breakdownBy(state.rows, state.current, state.baseline, 'campaign');
  const materialBreakdown = breakdownBy(state.rows, state.current, state.baseline, 'material');
  const projection = projectEdits(state.rows, state.current, state.edits);
  const overall = totalsOf(state.rows);
  const range = adDateRange(state.rows);
  const pending = state.reviews.filter((item) => item.status === 'pending').length;
  const done = state.reviews.length - pending;
  const editNotes = new Map(state.edits.map((edit) => [edit.campaign, edit.note]));

  const metricRows: Array<{
    label: string;
    kind: MetricKind;
    current: number | null;
    baseline: number | null;
  }> = [
    {
      label: '费用',
      kind: 'money',
      current: comparison.current.spendCents,
      baseline: comparison.baseline.spendCents,
    },
    {
      label: '成交收入',
      kind: 'money',
      current: comparison.current.revenueCents,
      baseline: comparison.baseline.revenueCents,
    },
    {
      label: '订单',
      kind: 'count',
      current: comparison.current.orders,
      baseline: comparison.baseline.orders,
    },
    {
      label: '展示',
      kind: 'count',
      current: comparison.current.impressions,
      baseline: comparison.baseline.impressions,
    },
    {
      label: '点击',
      kind: 'count',
      current: comparison.current.clicks,
      baseline: comparison.baseline.clicks,
    },
    {
      label: 'CTR（点击率）',
      kind: 'percent',
      current: comparison.currentMetrics.ctr,
      baseline: comparison.baselineMetrics.ctr,
    },
    {
      label: 'CVR（成交率）',
      kind: 'percent',
      current: comparison.currentMetrics.cvr,
      baseline: comparison.baselineMetrics.cvr,
    },
    {
      label: 'CPA（成交成本）',
      kind: 'money',
      current: comparison.currentMetrics.cpaCents,
      baseline: comparison.baselineMetrics.cpaCents,
    },
    {
      label: 'ROAS（投入产出比）',
      kind: 'ratio',
      current: comparison.currentMetrics.roas,
      baseline: comparison.baselineMetrics.roas,
    },
  ];

  const metricTable = metricRows
    .map(
      (row) => `<tr>
      <th scope="row">${row.label}</th>
      <td>${formatMetricValue(row.kind, row.current)}</td>
      <td>${formatMetricValue(row.kind, row.baseline)}</td>
      <td>${metricChangeText(row.kind, row.current, row.baseline)}</td>
    </tr>`,
    )
    .join('');

  const editedForecasts = projection.forecasts.filter((forecast) => forecast.edited);
  const projectionRows = editedForecasts
    .map(
      (forecast) => `<tr>
      <th scope="row">${escapeHtml(forecast.campaign)}</th>
      <td>${formatMoney(forecast.currentSpendCents)}</td>
      <td>${formatMoney(forecast.plannedSpendCents)}</td>
      <td class="${spendClass(forecast.spendDeltaCents)}">${formatSignedMoney(
        forecast.spendDeltaCents,
      )}</td>
      <td>${formatMoney(forecast.currentRevenueCents)}</td>
      <td>${formatMoney(forecast.plannedRevenueCents)}</td>
      <td>${formatCount(forecast.currentOrders)}</td>
      <td>${formatCount(forecast.plannedOrders)}</td>
      <td>${escapeHtml(editNotes.get(forecast.campaign) ?? '')}</td>
    </tr>`,
    )
    .join('');

  const reviewRows = state.reviews
    .map(
      (item) => `<tr>
      <td>${item.status === 'pending' ? '待处理' : '已完成'}</td>
      <th scope="row">${escapeHtml(item.title)}</th>
      <td>${escapeHtml(item.detail)}</td>
      <td>${escapeHtml(item.owner)}</td>
      <td>${item.origin === 'auto' ? '自动建议' : '手动添加'}</td>
    </tr>`,
    )
    .join('');

  const dataRows = [...state.rows]
    .sort(
      (left, right) =>
        left.date.localeCompare(right.date) ||
        left.campaign.localeCompare(right.campaign, 'zh-CN') ||
        left.material.localeCompare(right.material, 'zh-CN'),
    )
    .map(
      (row) => `<tr>
      <td>${row.date}</td>
      <td>${escapeHtml(row.campaign)}</td>
      <td>${escapeHtml(row.material)}</td>
      <td>${formatMoney(row.spendCents)}</td>
      <td>${formatCount(row.impressions)}</td>
      <td>${formatCount(row.clicks)}</td>
      <td>${formatCount(row.orders)}</td>
      <td>${formatMoney(row.revenueCents)}</td>
      <td>${row.spendCents > 0 ? `${(row.revenueCents / row.spendCents).toFixed(2)}x` : '—'}</td>
    </tr>`,
    )
    .join('');

  const title = escapeHtml(state.title || '投放复盘');
  const sourceLabel = escapeHtml(state.sourceName || '粘贴文本');
  const dataRange = range ? `${range.start} 至 ${range.end}` : '无';
  const savedLabel = saved ? '已保存' : '草稿（导出时尚未保存）';

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>${title} · 投放复盘</title>
  <style>
    :root { color-scheme: light; background: #fff; color: #17262b; }
    * { box-sizing: border-box; }
    body { margin: 0; font: 13px/1.55 'Microsoft YaHei UI', 'PingFang SC', system-ui, sans-serif; }
    main { width: min(100%, 980px); margin-inline: auto; padding: clamp(16px, 4vw, 44px); overflow-wrap: anywhere; }
    header.page { border-block-start: 5px solid #0f6f66; padding-block: 14px 18px; border-block-end: 1px solid #d5e0dd; }
    h1, h2, h3, p { margin: 0; }
    h1 { font-size: clamp(23px, 4vw, 34px); line-height: 1.2; }
    h2 { font-size: 17px; margin-block: 26px 9px; color: #0f4f49; }
    h3 { font-size: 13px; margin-block: 15px 7px; color: #355057; }
    .meta { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 14px; margin-block-start: 13px; font-size: 12px; }
    .meta dt { color: #5d7377; }
    .meta dd { margin: 0; }
    .notice { margin-block-start: 14px; padding: 9px 11px; border-inline-start: 3px solid #0f6f66; background: #f2f8f6; color: #31565a; font-size: 12px; }
    .explain { display: grid; gap: 7px; margin-block-start: 8px; }
    .explain p { padding: 9px 11px; background: #f5faf8; border-inline-start: 3px solid #0f6f66; }
    table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; table-layout: auto; }
    th, td { padding: 7px 6px; border-block-end: 1px solid #dfe8e5; text-align: right; vertical-align: top; }
    th:first-child, td:first-child { text-align: left; }
    thead { background: #edf4f1; }
    thead th { font-size: 11px; color: #355057; white-space: nowrap; }
    tbody th { font-weight: 600; }
    tfoot td, tfoot th { font-weight: 700; background: #f3f8f6; }
    .pos { color: #176b43; }
    .neg { color: #a72d2d; }
    .cost { color: #a45a12; }
    .saving { color: #176b43; }
    .empty { color: #5d7377; padding-block: 8px; }
    .lede { color: #4b6267; }
    .source { margin-block-start: 22px; }
    .source summary { cursor: pointer; color: #0f4f49; font-weight: 650; }
    .source pre { margin-block: 9px 0; padding: 10px; border: 1px solid #dfe8e5; background: #f8fbfa; white-space: pre-wrap; word-break: break-word; font: 11px/1.5 ui-monospace, Consolas, monospace; max-height: 420px; overflow: auto; }
    .footnote { margin-block-start: 26px; padding-block-start: 10px; border-block-start: 1px solid #dfe8e5; color: #5d7377; font-size: 11px; }
    @media (max-width: 640px) {
      table { font-size: 11px; }
      th, td { padding-inline: 3px; }
      .scroll { overflow-x: auto; }
    }
    @media print {
      @page { margin: 15mm; }
      main { width: 100%; padding: 0; }
      thead { display: table-header-group; }
      tr { break-inside: avoid; }
      h2, h3 { break-after: avoid; }
      .source pre { max-height: none; }
    }
  </style>
</head>
<body>
  <main>
    <header class="page">
      <p class="lede">电商投流复盘报告</p>
      <h1>${title}</h1>
      <dl class="meta">
        <dt>数据源</dt><dd>${sourceLabel}</dd>
        <dt>数据日期</dt><dd>${dataRange}</dd>
        <dt>明细行数</dt><dd>${formatCount(state.rows.length)}</dd>
        <dt>导入时间（ISO）</dt><dd>${escapeHtml(state.importedAt || '未记录')}</dd>
        <dt>当前窗口</dt><dd>${formatWindow(state.current)}</dd>
        <dt>对比窗口</dt><dd>${formatWindow(state.baseline)}</dd>
        <dt>生成时间（ISO）</dt><dd>${escapeHtml(generatedAt)}</dd>
        <dt>保存状态</dt><dd>${savedLabel}</dd>
      </dl>
      <p class="notice">本报告由用户导入的本地数据生成，未连接广告平台、未修改广告账户，也不会对外发送。金额均以人民币元计，比例在分母为 0 时显示“—”。</p>
    </header>

    <h2>窗口指标对比</h2>
    <table>
      <thead><tr><th scope="col">指标</th><th scope="col">当前窗口</th><th scope="col">对比窗口</th><th scope="col">变化</th></tr></thead>
      <tbody>${metricTable}</tbody>
    </table>

    <h2>变化解读</h2>
    <div class="explain">
      <p>${escapeHtml(explanation.campaign)}</p>
      ${explanation.material ? `<p>${escapeHtml(explanation.material)}</p>` : ''}
    </div>

    <h2>按计划与素材归因</h2>
    <div class="scroll">${breakdownTable('计划维度', campaignBreakdown)}</div>
    <div class="scroll">${breakdownTable('素材维度', materialBreakdown)}</div>

    <h2>试算调整</h2>
    ${
      state.edits.length
        ? `<p class="lede">按当前窗口各计划的实际效率等比例估算，金额取整到分，不代表平台承诺。调整后费用 ${formatMoney(
            projection.spendCents,
          )}，预计成交收入 ${formatMoney(projection.revenueCents)}，预计订单 ${formatCount(
            projection.orders,
          )}，预计 ROAS ${projection.roas === null ? '—' : `${projection.roas.toFixed(2)}x`}。</p>
      <div class="scroll"><table>
        <thead><tr>
          <th scope="col">计划</th><th scope="col">当前费用</th><th scope="col">调整后费用</th>
          <th scope="col">费用变化</th><th scope="col">当前收入</th><th scope="col">预计收入</th>
          <th scope="col">当前订单</th><th scope="col">预计订单</th><th scope="col">调整说明</th>
        </tr></thead>
        <tbody>${projectionRows}</tbody>
      </table></div>`
        : '<p class="empty">未添加试算调整。</p>'
    }

    <h2>人工待办（待处理 ${pending} 项，已完成 ${done} 项）</h2>
    ${
      state.reviews.length
        ? `<div class="scroll"><table>
        <thead><tr><th scope="col">状态</th><th scope="col">事项</th><th scope="col">说明</th><th scope="col">负责人</th><th scope="col">来源</th></tr></thead>
        <tbody>${reviewRows}</tbody>
      </table></div>`
        : '<p class="empty">尚未添加人工待办。</p>'
    }

    <h2>投放明细</h2>
    <div class="scroll"><table>
      <thead><tr>
        <th scope="col">日期</th><th scope="col">计划</th><th scope="col">素材</th><th scope="col">费用</th>
        <th scope="col">展示</th><th scope="col">点击</th><th scope="col">订单</th><th scope="col">收入</th>
        <th scope="col">ROAS</th>
      </tr></thead>
      <tbody>${dataRows}</tbody>
      <tfoot><tr>
        <th scope="row" colspan="3">全部明细合计</th>
        <td>${formatMoney(overall.spendCents)}</td>
        <td>${formatCount(overall.impressions)}</td>
        <td>${formatCount(overall.clicks)}</td>
        <td>${formatCount(overall.orders)}</td>
        <td>${formatMoney(overall.revenueCents)}</td>
        <td>${overall.spendCents > 0 ? `${(overall.revenueCents / overall.spendCents).toFixed(2)}x` : '—'}</td>
      </tr></tfoot>
    </table></div>

    ${
      state.sourceText
        ? `<details class="source">
      <summary>原始数据（${formatCount(state.sourceText.length)} 字符）</summary>
      <pre>${escapeHtml(state.sourceText)}</pre>
    </details>`
        : ''
    }

    <p class="footnote">证据说明：以上指标、归因、试算与待办均来自本报告附带的投放明细和原始数据。应用只做本地复盘，不会修改广告账户或对外发送。</p>
  </main>
</body>
</html>
`;
}
