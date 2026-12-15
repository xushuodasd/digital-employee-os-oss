import {
  formatMoney,
  formatRoas,
  formatSignedMoney,
  plannedDeltaCents,
  windowRows,
  type AdRow,
  type DateWindow,
  type PlannedEdit,
} from './adOperations';

export type Totals = {
  rows: number;
  spendCents: number;
  revenueCents: number;
  impressions: number;
  clicks: number;
  orders: number;
};

export type Metrics = {
  ctr: number | null;
  cvr: number | null;
  cpaCents: number | null;
  roas: number | null;
};

export type Comparison = {
  current: Totals;
  baseline: Totals;
  currentMetrics: Metrics;
  baselineMetrics: Metrics;
  spendDelta: number;
  revenueDelta: number;
  ordersDelta: number;
};

export type BreakdownRow = {
  name: string;
  current: Totals;
  baseline: Totals;
  spendDelta: number;
  revenueDelta: number;
  ordersDelta: number;
  currentRoas: number | null;
  baselineRoas: number | null;
};

export type CampaignForecast = {
  campaign: string;
  edited: boolean;
  currentSpendCents: number;
  plannedSpendCents: number;
  spendDeltaCents: number;
  currentRevenueCents: number;
  plannedRevenueCents: number;
  currentOrders: number;
  plannedOrders: number;
};

export type Projection = {
  spendCents: number;
  revenueCents: number;
  orders: number;
  roas: number | null;
  forecasts: CampaignForecast[];
};

export type ReviewSuggestion = {
  key: string;
  title: string;
  detail: string;
};

export type ChangeExplanation = {
  campaign: string;
  material: string;
};

export const MAX_SUGGESTIONS = 5;

export function emptyTotals(): Totals {
  return {
    rows: 0,
    spendCents: 0,
    revenueCents: 0,
    impressions: 0,
    clicks: 0,
    orders: 0,
  };
}

export function totalsOf(rows: AdRow[]): Totals {
  return rows.reduce(
    (total, row) => ({
      rows: total.rows + 1,
      spendCents: total.spendCents + row.spendCents,
      revenueCents: total.revenueCents + row.revenueCents,
      impressions: total.impressions + row.impressions,
      clicks: total.clicks + row.clicks,
      orders: total.orders + row.orders,
    }),
    emptyTotals(),
  );
}

export function summarize(rows: AdRow[], window: DateWindow): Totals {
  return totalsOf(windowRows(rows, window));
}

function ratio(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  const value = numerator / denominator;
  return Number.isFinite(value) ? value : null;
}

export function metricsOf(totals: Totals): Metrics {
  return {
    ctr: ratio(totals.clicks, totals.impressions),
    cvr: ratio(totals.orders, totals.clicks),
    cpaCents: totals.orders > 0 ? Math.round(totals.spendCents / totals.orders) : null,
    roas: ratio(totals.revenueCents, totals.spendCents),
  };
}

export function comparisonOf(
  rows: AdRow[],
  currentWindow: DateWindow,
  baselineWindow: DateWindow,
): Comparison {
  const current = summarize(rows, currentWindow);
  const baseline = summarize(rows, baselineWindow);
  return {
    current,
    baseline,
    currentMetrics: metricsOf(current),
    baselineMetrics: metricsOf(baseline),
    spendDelta: current.spendCents - baseline.spendCents,
    revenueDelta: current.revenueCents - baseline.revenueCents,
    ordersDelta: current.orders - baseline.orders,
  };
}

function groupTotals(rows: AdRow[], dimension: 'campaign' | 'material'): Map<string, Totals> {
  const groups = new Map<string, Totals>();
  for (const row of rows) {
    const name = dimension === 'campaign' ? row.campaign : row.material;
    const total = groups.get(name) ?? emptyTotals();
    groups.set(name, {
      rows: total.rows + 1,
      spendCents: total.spendCents + row.spendCents,
      revenueCents: total.revenueCents + row.revenueCents,
      impressions: total.impressions + row.impressions,
      clicks: total.clicks + row.clicks,
      orders: total.orders + row.orders,
    });
  }
  return groups;
}

export function breakdownBy(
  rows: AdRow[],
  currentWindow: DateWindow,
  baselineWindow: DateWindow,
  dimension: 'campaign' | 'material',
): BreakdownRow[] {
  const currentGroups = groupTotals(windowRows(rows, currentWindow), dimension);
  const baselineGroups = groupTotals(windowRows(rows, baselineWindow), dimension);
  const names = new Set([...currentGroups.keys(), ...baselineGroups.keys()]);
  return [...names]
    .map((name) => {
      const current = currentGroups.get(name) ?? emptyTotals();
      const baseline = baselineGroups.get(name) ?? emptyTotals();
      return {
        name,
        current,
        baseline,
        spendDelta: current.spendCents - baseline.spendCents,
        revenueDelta: current.revenueCents - baseline.revenueCents,
        ordersDelta: current.orders - baseline.orders,
        currentRoas: metricsOf(current).roas,
        baselineRoas: metricsOf(baseline).roas,
      };
    })
    .sort(
      (left, right) =>
        Math.abs(right.spendDelta) - Math.abs(left.spendDelta) ||
        right.current.spendCents - left.current.spendCents ||
        left.name.localeCompare(right.name, 'zh-CN'),
    );
}

function drivers(groups: BreakdownRow[], key: 'spendDelta' | 'revenueDelta'): string {
  return groups
    .filter((group) => Math.abs(group[key]) >= 1)
    .sort((left, right) => Math.abs(right[key]) - Math.abs(left[key]))
    .slice(0, 2)
    .map((group) => `「${group.name}」${formatSignedMoney(group[key])}`)
    .join('、');
}

function narrative(
  label: string,
  groups: BreakdownRow[],
  hasCurrent: boolean,
  hasBaseline: boolean,
  current: Totals,
  baseline: Totals,
): string {
  if (!hasCurrent) return `${label}：当前窗口没有明细，请调整日期范围。`;
  if (!hasBaseline) {
    const top = groups
      .filter((group) => group.current.spendCents > 0)
      .sort((left, right) => right.current.spendCents - left.current.spendCents)
      .slice(0, 2)
      .map((group) => `「${group.name}」${formatMoney(group.current.spendCents)}`)
      .join('、');
    return `${label}：对比期没有明细，无法比较变化。当前窗口费用${
      top ? `主要来自${top}` : '为 0'
    }。`;
  }

  const spendDelta = current.spendCents - baseline.spendCents;
  const revenueDelta = current.revenueCents - baseline.revenueCents;
  const spendDrivers = drivers(groups, 'spendDelta');
  const revenueDrivers = drivers(groups, 'revenueDelta');
  const spendText =
    spendDelta === 0
      ? '费用与对比期持平'
      : `费用较对比期${spendDelta > 0 ? '增加' : '减少'} ${formatMoney(
          Math.abs(spendDelta),
        )}${spendDrivers ? `（${spendDrivers}）` : ''}`;
  const revenueText =
    revenueDelta === 0
      ? '成交收入与对比期持平'
      : `成交收入较对比期${revenueDelta > 0 ? '增加' : '减少'} ${formatMoney(
          Math.abs(revenueDelta),
        )}${revenueDrivers ? `（${revenueDrivers}）` : ''}`;
  return `${label}：${spendText}；${revenueText}。`;
}

export function explainChanges(
  rows: AdRow[],
  currentWindow: DateWindow,
  baselineWindow: DateWindow,
): ChangeExplanation {
  const currentRows = windowRows(rows, currentWindow);
  const baselineRows = windowRows(rows, baselineWindow);
  if (!currentRows.length && !baselineRows.length) {
    return { campaign: '当前与对比窗口均无数据，无法解读变化。', material: '' };
  }
  const current = totalsOf(currentRows);
  const baseline = totalsOf(baselineRows);
  const campaignGroups = breakdownBy(rows, currentWindow, baselineWindow, 'campaign');
  const materialGroups = breakdownBy(rows, currentWindow, baselineWindow, 'material');
  return {
    campaign: narrative(
      '计划',
      campaignGroups,
      currentRows.length > 0,
      baselineRows.length > 0,
      current,
      baseline,
    ),
    material: narrative(
      '素材',
      materialGroups,
      currentRows.length > 0,
      baselineRows.length > 0,
      current,
      baseline,
    ),
  };
}

export function projectEdits(rows: AdRow[], window: DateWindow, edits: PlannedEdit[]): Projection {
  const groups = groupTotals(windowRows(rows, window), 'campaign');
  const editByCampaign = new Map(edits.map((edit) => [edit.campaign, edit]));
  const forecasts: CampaignForecast[] = [];
  let spendCents = 0;
  let revenueCents = 0;
  let orders = 0;

  for (const [campaign, current] of groups) {
    const edit = editByCampaign.get(campaign);
    const delta = edit
      ? plannedDeltaCents(edit.mode, edit.amountCents, edit.percentBasisPoints, current.spendCents)
      : 0;
    const plannedSpendCents = Math.max(0, current.spendCents + delta);
    let plannedRevenueCents = current.revenueCents;
    let plannedOrders = current.orders;
    if (current.spendCents > 0) {
      const factor = plannedSpendCents / current.spendCents;
      plannedRevenueCents = Math.round(current.revenueCents * factor);
      plannedOrders = Math.round(current.orders * factor);
    } else if (plannedSpendCents > 0) {
      plannedRevenueCents = 0;
      plannedOrders = 0;
    }
    forecasts.push({
      campaign,
      edited: Boolean(edit),
      currentSpendCents: current.spendCents,
      plannedSpendCents,
      spendDeltaCents: plannedSpendCents - current.spendCents,
      currentRevenueCents: current.revenueCents,
      plannedRevenueCents,
      currentOrders: current.orders,
      plannedOrders,
    });
    spendCents += plannedSpendCents;
    revenueCents += plannedRevenueCents;
    orders += plannedOrders;
  }

  forecasts.sort(
    (left, right) =>
      Math.abs(right.spendDeltaCents) - Math.abs(left.spendDeltaCents) ||
      right.currentSpendCents - left.currentSpendCents ||
      left.campaign.localeCompare(right.campaign, 'zh-CN'),
  );

  return {
    spendCents,
    revenueCents,
    orders,
    roas: spendCents > 0 ? revenueCents / spendCents : null,
    forecasts,
  };
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export function suggestReviews(
  rows: AdRow[],
  currentWindow: DateWindow,
  baselineWindow: DateWindow,
): ReviewSuggestion[] {
  const currentRows = windowRows(rows, currentWindow);
  if (!currentRows.length) return [];

  const campaigns = groupTotals(currentRows, 'campaign');
  const materials = groupTotals(currentRows, 'material');
  const baselineCampaigns = groupTotals(windowRows(rows, baselineWindow), 'campaign');
  const suggestions: ReviewSuggestion[] = [];

  const campaignEntries = [...campaigns.entries()].sort(
    (left, right) => right[1].spendCents - left[1].spendCents,
  );
  let campaignCount = 0;
  for (const [name, totals] of campaignEntries) {
    if (campaignCount >= 2) break;
    if (totals.spendCents <= 0) continue;
    const roas = metricsOf(totals).roas;
    if (totals.orders === 0) {
      suggestions.push({
        key: `campaign:${name}:no-orders`,
        title: clip(`「${name}」有费用无成交`, 120),
        detail: clip(
          `当前窗口费用 ${formatMoney(totals.spendCents)}，订单 0，成交收入 ${formatMoney(
            totals.revenueCents,
          )}。核对定向、出价与落地页。`,
          240,
        ),
      });
      campaignCount += 1;
    } else if (roas !== null && roas < 1) {
      suggestions.push({
        key: `campaign:${name}:roas-low`,
        title: clip(`「${name}」投入产出比低于 1`, 120),
        detail: clip(
          `费用 ${formatMoney(totals.spendCents)}，成交收入 ${formatMoney(
            totals.revenueCents,
          )}，ROAS ${formatRoas(roas)}。核对商品与承接效率。`,
          240,
        ),
      });
      campaignCount += 1;
    }
  }

  const materialEntries = [...materials.entries()].sort(
    (left, right) => right[1].spendCents - left[1].spendCents,
  );
  let materialCount = 0;
  for (const [name, totals] of materialEntries) {
    if (materialCount >= 2) break;
    if (totals.spendCents <= 0) continue;
    const ctr = metricsOf(totals).ctr;
    if (totals.clicks === 0 && totals.impressions > 0) {
      suggestions.push({
        key: `material:${name}:no-clicks`,
        title: clip(`「${name}」有展示无点击`, 120),
        detail: clip(
          `展示 ${totals.impressions.toLocaleString('zh-CN')}，费用 ${formatMoney(
            totals.spendCents,
          )}。检查素材开头、画面信息与人群匹配。`,
          240,
        ),
      });
      materialCount += 1;
    } else if (totals.impressions >= 1000 && ctr !== null && ctr < 0.005) {
      suggestions.push({
        key: `material:${name}:ctr-low`,
        title: clip(`「${name}」点击率偏低`, 120),
        detail: clip(
          `展示 ${totals.impressions.toLocaleString('zh-CN')}，点击 ${totals.clicks.toLocaleString(
            'zh-CN',
          )}，CTR ${(ctr * 100).toFixed(2)}%。检查素材开头与人群匹配。`,
          240,
        ),
      });
      materialCount += 1;
    }
  }

  const names = new Set([...campaigns.keys(), ...baselineCampaigns.keys()]);
  let swingCount = 0;
  for (const name of names) {
    if (swingCount >= 2) break;
    const current = campaigns.get(name) ?? emptyTotals();
    const baseline = baselineCampaigns.get(name) ?? emptyTotals();
    const delta = current.spendCents - baseline.spendCents;
    const relative = Math.abs(delta) / Math.max(baseline.spendCents, 1);
    if (Math.abs(delta) < 10_000 || relative < 0.2) continue;
    suggestions.push({
      key: `campaign:${name}:spend-change`,
      title: clip(`「${name}」费用较对比期变化`, 120),
      detail: clip(
        `当前 ${formatMoney(current.spendCents)}，对比 ${formatMoney(
          baseline.spendCents,
        )}，变化 ${formatSignedMoney(delta)}。复核预算与出价调整记录。`,
        240,
      ),
    });
    swingCount += 1;
  }

  return suggestions.slice(0, MAX_SUGGESTIONS);
}
