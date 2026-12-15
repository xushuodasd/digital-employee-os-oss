# 门户控制台使用统计与仪表盘 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在门户控制台新增「使用统计」页，并把「使用与额度」页改造成带汇总指标与每日花费趋势的用量仪表盘。

**Architecture:** 复用现有 `billing/summary` 接口：后端为每日聚合补充 Token 字段，并把模型/应用/智能体/运行明细改为按 `days` 窗口聚合；前端用纯 CSS 柱状图与内联 SVG 折线图渲染，不新增依赖。

**Tech Stack:** Go 1.26（control-plane，内存与 Postgres 两套 store）、React 19 + TypeScript + Vite（apps/shell）、Vitest、OpenAPI。

**Spec:** `docs/superpowers/specs/2026-12-05-portal-usage-statistics-design.md`

## Global Constraints

- 前端不新增运行时依赖；图表只用 CSS 和内联 SVG。
- 所有面向用户的文案使用简体中文。
- 金额格式化必须复用 `apps/shell/src/portal/billing.ts` 的 `formatMoney` / `formatQiyaoAmount`。
- `today`、`month`、成本与毛利口径保持不变；只把 `byModel`/`byApp`/`byAgent`/`byRun` 与 `daily` 对齐到 `days` 窗口。
- 内存 store 与 Postgres store 行为必须一致，且都补测试。
- 接口变更同步更新 `packages/contracts/openapi/control-plane.v1.yaml`。
- 深色与浅色主题都必须可读；图表使用现有 CSS 变量，不写死颜色。
- 无 `billing.read` 权限时显示无权限提示且不发起请求。
- 在 `feat/portal-usage-statistics` 分支上工作，基线为核对后的本地 `main`（`9b3dcb8`）。

## File Structure

**后端（Task 1–2）**

- Modify: `apps/control-plane/internal/domain/types.go` — `BillingDaily` 增加 Token 字段。
- Modify: `apps/control-plane/internal/store/postgres_billing.go` — 每日查询 Token；明细查询接受 `days`。
- Modify: `apps/control-plane/internal/store/memory_billing.go` — 每日 Token；范围聚合重构。
- Modify: `apps/control-plane/internal/store/billing_test.go` — 新测试。
- Modify: `packages/contracts/openapi/control-plane.v1.yaml` — `BillingDaily` schema。

**前端（Task 3–5）**

- Modify: `apps/shell/src/api/client.ts` — `ApiBillingDaily` 增加 Token 与点数。
- Create: `apps/shell/src/portal/billingCharts.tsx` — 汇总与图表纯函数、迷你柱状图、每日花费折线图。
- Create: `apps/shell/src/portal/console-usage.css` — 使用统计与概览样式。
- Create: `apps/shell/src/portal/ConsoleUsage.tsx` — 使用统计页。
- Create: `apps/shell/src/portal/CreditsOverview.tsx` — 使用与额度页的用量概览面板。
- Modify: `apps/shell/src/portal/PortalConsole.tsx` — 新导航、页面渲染、删除旧 `MonthUsage`、汇总改为 30 天。
- Modify: `apps/shell/src/portal/routes.ts` — `/console/usage` 纳入登录返回白名单。
- Modify: `apps/shell/src/portal/routes.test.ts` — 白名单用例。
- Create: `apps/shell/src/portal/billingCharts.test.ts`
- Create: `apps/shell/src/portal/ConsoleUsage.test.tsx`
- Create: `apps/shell/src/portal/CreditsOverview.test.tsx`

**文档（Task 6）**

- Modify: `docs/development.md` — 任务索引与验收记录。

## Review Focus

1. 汇总范围跨越月初：`days=7/30` 的 `byModel` 与 `daily` 必须覆盖完整窗口，而不是只到本月初。
2. 全零数据：柱状图仍渲染基线，金额显示 `¥0.00`，不做除零。
3. 七曜点数：钱包有 `availablePoints` 时花费必须显示点数，而不是人民币。
4. 明细为空或模型超过 10 个：前三模型、占比条和空态都要正常。
5. 窄屏与浅色主题：卡片和表格不能溢出，图表颜色对比度足够。

---

### Task 1: 每日聚合补充 Token

**Files:**
- Modify: `apps/control-plane/internal/domain/types.go:446-450`
- Modify: `apps/control-plane/internal/store/memory_billing.go:611-617`（`byDay` 聚合）
- Modify: `apps/control-plane/internal/store/postgres_billing.go:1050-1089`（`dailyTx`）
- Modify: `packages/contracts/openapi/control-plane.v1.yaml:11159-11174`（`BillingDaily`）
- Test: `apps/control-plane/internal/store/billing_test.go`

**Interfaces:**
- Produces: `domain.BillingDaily{Date string, SpendMicros int64, PromptTokens int64, CompletionTokens int64, Requests int64}`；JSON 字段 `promptTokens`、`completionTokens`。
- 前端后续读取 `ApiBillingDaily.promptTokens` / `.completionTokens`。

- [ ] **Step 1: 写失败测试**

在 `billing_test.go` 追加：

```go
func TestMemoryBillingSummaryDailyTokens(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	if _, err := st.Reserve(ctx, domain.ReservationInput{
		OrgID: testOrgID, RequestID: "daily-tokens", Model: "deos-fast", AmountMicros: 1_000,
	}); err != nil {
		t.Fatalf("reserve: %v", err)
	}
	if _, err := st.Settle(ctx, domain.SettlementInput{
		OrgID: testOrgID, RequestID: "daily-tokens", ActualMicros: 600,
		PromptTokens: 120, CompletionTokens: 80,
	}); err != nil {
		t.Fatalf("settle: %v", err)
	}

	summary, err := st.BillingSummary(ctx, testOrgID, 7)
	if err != nil {
		t.Fatalf("summary: %v", err)
	}
	last := summary.Daily[len(summary.Daily)-1]
	if last.PromptTokens != 120 || last.CompletionTokens != 80 {
		t.Fatalf("daily tokens = %+v", last)
	}
	if len(summary.ByModel) != 1 ||
		summary.ByModel[0].PromptTokens != 120 || summary.ByModel[0].CompletionTokens != 80 {
		t.Fatalf("model tokens = %+v", summary.ByModel)
	}
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/store -run TestMemoryBillingSummaryDailyTokens -count=1`
Expected: 编译失败，`PromptTokens undefined (type domain.BillingDaily has no field or method PromptTokens)`。

- [ ] **Step 3: 实现字段与聚合**

1. `domain.BillingDaily` 增加：

```go
PromptTokens     int64 `json:"promptTokens"`
CompletionTokens int64 `json:"completionTokens"`
```

2. `memory_billing.go` 的 `byDay` 聚合在 `dayItem.SpendMicros += spend` 后增加：

```go
dayItem.PromptTokens += int64(entry.PromptTokens)
dayItem.CompletionTokens += int64(entry.CompletionTokens)
```

3. `postgres_billing.go` 的 `dailyTx` 查询改为：

```sql
SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
       COALESCE(SUM(-amount_micros), 0),
       COALESCE(SUM(prompt_tokens), 0),
       COALESCE(SUM(completion_tokens), 0),
       COUNT(*)
FROM billing_ledger
WHERE org_id = $1 AND entry_type = 'charge'
  AND created_at >= date_trunc('day', now()) - ($2 - 1) * interval '1 day'
GROUP BY 1
ORDER BY 1
```

`rows.Scan` 顺序改为 `&item.Date, &item.SpendMicros, &item.PromptTokens, &item.CompletionTokens, &item.Requests`。

4. OpenAPI `BillingDaily` 的 `required` 增加 `promptTokens`、`completionTokens`，`properties` 增加两个 `type: integer, format: int64` 字段。

- [ ] **Step 4: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/store -run 'TestMemoryBillingSummaryDailyTokens|TestMemoryBilling' -count=1`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/domain/types.go apps/control-plane/internal/store/memory_billing.go apps/control-plane/internal/store/postgres_billing.go apps/control-plane/internal/store/billing_test.go packages/contracts/openapi/control-plane.v1.yaml
git commit -m "feat: include daily token totals in billing summaries"
```

---

### Task 2: 明细聚合按时间窗口

**Files:**
- Modify: `apps/control-plane/internal/store/memory_billing.go:539-670`（`BillingSummary` 聚合循环）
- Modify: `apps/control-plane/internal/store/postgres_billing.go:944-948`、`1002-1044`（`breakdownTx` 调用与查询）
- Test: `apps/control-plane/internal/store/billing_test.go`

**Interfaces:**
- Consumes: Task 1 的 `BillingDaily` Token 字段。
- Produces: `BillingSummary(ctx, orgID, days)` 的 `ByModel`/`ByApp`/`ByAgent`/`ByRun` 覆盖最近 `days` 天；`Today`、`Month`、`CostedSpendMicros`、`UpstreamCostMicros`、`Margin*` 仍为原有口径。

- [ ] **Step 1: 写失败测试**

在 `billing_test.go` 追加：

```go
func TestMemoryBillingSummaryBreakdownsFollowDaysWindow(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	if _, err := st.Reserve(ctx, domain.ReservationInput{
		OrgID: testOrgID, RequestID: "windowed", Model: "deos-fast", AmountMicros: 1_000,
	}); err != nil {
		t.Fatalf("reserve: %v", err)
	}
	if _, err := st.Settle(ctx, domain.SettlementInput{
		OrgID: testOrgID, RequestID: "windowed", ActualMicros: 600,
		PromptTokens: 10, CompletionTokens: 5,
	}); err != nil {
		t.Fatalf("settle: %v", err)
	}

	st.mu.Lock()
	for i := range st.billingLedger {
		st.billingLedger[i].CreatedAt = time.Now().UTC().Add(-10 * 24 * time.Hour)
	}
	st.mu.Unlock()

	seven, err := st.BillingSummary(ctx, testOrgID, 7)
	if err != nil {
		t.Fatalf("summary 7: %v", err)
	}
	if len(seven.ByModel) != 0 {
		t.Fatalf("7-day by model = %+v", seven.ByModel)
	}
	for _, day := range seven.Daily {
		if day.Requests != 0 {
			t.Fatalf("7-day daily = %+v", seven.Daily)
		}
	}

	thirty, err := st.BillingSummary(ctx, testOrgID, 30)
	if err != nil {
		t.Fatalf("summary 30: %v", err)
	}
	if len(thirty.ByModel) != 1 || thirty.ByModel[0].Key != "deos-fast" {
		t.Fatalf("30-day by model = %+v", thirty.ByModel)
	}
	var requests int64
	for _, day := range thirty.Daily {
		requests += day.Requests
	}
	if requests != 1 {
		t.Fatalf("30-day daily requests = %d", requests)
	}
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/store -run TestMemoryBillingSummaryBreakdownsFollowDaysWindow -count=1`
Expected: FAIL，`7-day by model` 仍包含 `deos-fast`。

- [ ] **Step 3: 重构内存聚合**

在 `memory_billing.go` 的 `BillingSummary` 中：

1. `monthStart`、`todayStart` 之后增加：

```go
rangeStart := todayStart.AddDate(0, 0, -(days - 1))
```

2. 聚合循环开头的跳过条件改为：

```go
if entry.OrgID != orgID || entry.EntryType != "charge" || entry.CreatedAt.Before(rangeStart) {
	continue
}
```

3. 月度口径的累加（`Month`、`CostedSpendMicros`、`UpstreamCostMicros`、`IncludesQiyaoSettlement`）包一层：

```go
if !entry.CreatedAt.Before(monthStart) {
	// 原有 Month / CostedSpendMicros / UpstreamCostMicros / IncludesQiyaoSettlement 累加
}
```

`Today` 的累加继续保持 `!entry.CreatedAt.Before(todayStart)` 条件。

4. 明细与每日聚合保持在循环内、不受月份条件限制。

- [ ] **Step 4: Postgres 明细查询接受天数**

1. `breakdownTx` 签名改为 `func breakdownTx(ctx context.Context, tx pgx.Tx, orgID, dimension string, days int) ([]domain.BillingBreakdown, error)`。
2. SQL 条件由 `created_at >= date_trunc('month', now())` 改为：

```sql
AND created_at >= date_trunc('day', now()) - ($2 - 1) * interval '1 day'
```

3. 四个调用处改为 `breakdownTx(ctx, tx, orgID, "model", days)` 等。

- [ ] **Step 5: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/store -run 'TestMemoryBillingSummary|TestMemoryMargin' -count=1`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add apps/control-plane/internal/store/memory_billing.go apps/control-plane/internal/store/postgres_billing.go apps/control-plane/internal/store/billing_test.go
git commit -m "fix: scope billing breakdowns to the summary window"
```

---

### Task 3: 前端类型与图表基础

**Files:**
- Modify: `apps/shell/src/api/client.ts:713-717`
- Create: `apps/shell/src/portal/billingCharts.tsx`
- Create: `apps/shell/src/portal/billingCharts.test.ts`
- Create: `apps/shell/src/portal/console-usage.css`

**Interfaces:**
- Consumes: `ApiBillingDaily`、`ApiBillingSummary`。
- Produces:
  - `type UsageRange = 1 | 7 | 30`
  - `sumUsage(points: readonly ApiBillingDaily[]): { spendMicros: number; spendPoints?: number; promptTokens: number; completionTokens: number; requests: number }`
  - `barHeights(values: readonly number[]): number[]`（每项 4–100 的百分比）
  - `chartGeometry(values: readonly number[], width: number, height: number, padding?: number): { points: { x: number; y: number }[]; line: string; area: string }`
  - `MiniBars({ values, label })`
  - `SpendTrendChart({ points, currency, usePoints })`

- [ ] **Step 1: 写失败测试**

创建 `billingCharts.test.ts`：

```ts
import { describe, expect, it } from 'vitest';
import { barHeights, chartGeometry, sumUsage } from './billingCharts';

describe('sumUsage', () => {
  it('adds spend, tokens and requests', () => {
    const total = sumUsage([
      { date: '2026-12-04', spendMicros: 1_000, spendPoints: 0.1, promptTokens: 10, completionTokens: 5, requests: 2 },
      { date: '2026-12-05', spendMicros: 3_000, spendPoints: 0.3, promptTokens: 30, completionTokens: 15, requests: 4 },
    ]);
    expect(total).toMatchObject({
      spendMicros: 4_000,
      spendPoints: 0.4,
      promptTokens: 40,
      completionTokens: 20,
      requests: 6,
    });
  });

  it('omits points when any day lacks them', () => {
    const total = sumUsage([
      { date: '2026-12-05', spendMicros: 1_000, promptTokens: 1, completionTokens: 1, requests: 1 },
    ]);
    expect(total.spendPoints).toBeUndefined();
  });
});

describe('barHeights', () => {
  it('keeps empty days at the 4% floor', () => {
    expect(barHeights([0, 0, 0])).toEqual([4, 4, 4]);
  });

  it('scales the largest value to 100', () => {
    expect(barHeights([0, 50, 100])).toEqual([4, 50, 100]);
  });
});

describe('chartGeometry', () => {
  it('spreads points across the width and stays inside padding', () => {
    const geometry = chartGeometry([0, 50, 100], 300, 100, 10);
    expect(geometry.points).toHaveLength(3);
    expect(geometry.points[0].x).toBe(10);
    expect(geometry.points[2].x).toBe(290);
    for (const point of geometry.points) {
      expect(point.y).toBeGreaterThanOrEqual(10);
      expect(point.y).toBeLessThanOrEqual(90);
    }
    expect(geometry.area.endsWith('Z')).toBe(true);
    expect(geometry.points[2].y).toBe(10);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test --workspace @deos/shell -- --run billingCharts`
Expected: FAIL，找不到模块 `./billingCharts`。

- [ ] **Step 3: 补 API 类型**

`ApiBillingDaily` 改为：

```ts
export type ApiBillingDaily = {
  date: string;
  spendMicros: number;
  spendPoints?: number;
  promptTokens: number;
  completionTokens: number;
  requests: number;
};
```

- [ ] **Step 4: 实现 `billingCharts.tsx`**

实现要求：

- `sumUsage`：全部带 `spendPoints` 时求和，否则 `spendPoints` 不返回。
- `barHeights`：最大值归一化到 100，零值与非零最小 4，保留整数。
- `chartGeometry`：x 从 `padding` 到 `width - padding` 等距；y 以最大值归一化，全零时落在 `height - padding`；`area` 为折线后接右下、左下并闭合。
- `MiniBars`：`<div className="portal-billing-bars" role="img" aria-label={label}>`，每天一个 `<span>`，内联 `height: ${height}%`，最后一天加 `is-current`。
- `SpendTrendChart`：`useId()` 生成渐变 id；`<svg viewBox="0 0 600 180" role="img" aria-label={...}>`；填充区域 + 折线；下方显示首尾日期 `YYYY-MM-DD` 的 `MM-DD`；全零时不渲染折线但仍渲染基线。

- [ ] **Step 5: 实现 `console-usage.css`**

至少包含：

```css
.portal-billing-bars { display: flex; align-items: flex-end; gap: 4px; height: 88px; }
.portal-billing-bars > span { flex: 1; min-width: 4px; border-radius: 4px 4px 2px 2px; background: color-mix(in srgb, var(--text-secondary) 45%, transparent); }
.portal-billing-bars > span.is-current { background: var(--brand-text); }
.portal-usage-cards { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr)); }
```

其余类名在 Task 4 使用前补齐；深色与浅色都用变量。

- [ ] **Step 6: 运行测试确认通过**

Run: `npm test --workspace @deos/shell -- --run billingCharts`
Expected: PASS。

- [ ] **Step 7: 提交**

```bash
git add apps/shell/src/api/client.ts apps/shell/src/portal/billingCharts.tsx apps/shell/src/portal/billingCharts.test.ts apps/shell/src/portal/console-usage.css
git commit -m "feat: add billing summary chart primitives"
```

---

### Task 4: 使用统计页

**Files:**
- Create: `apps/shell/src/portal/ConsoleUsage.tsx`
- Create: `apps/shell/src/portal/ConsoleUsage.test.tsx`
- Modify: `apps/shell/src/portal/console-usage.css`
- Modify: `apps/shell/src/portal/PortalConsole.tsx:851-902`、`984`、`1084-1100`
- Modify: `apps/shell/src/portal/routes.ts:17-27`
- Modify: `apps/shell/src/portal/routes.test.ts`

**Interfaces:**
- Consumes: `api.billingSummary(token, orgId, days)`、`useBillingResource`、Task 3 的图表组件与 `sumUsage`。
- Produces: `ConsoleUsage({ token, orgId, canRead })`。

- [ ] **Step 1: 写失败测试**

创建 `ConsoleUsage.test.tsx`，使用 `vi.spyOn(api, 'billingSummary')` 返回固定汇总（7 天 daily：最后一天花费 `2_000_000`、请求 4、Token 120；`byModel` 两项），断言：

- 首次调用参数为 `(token, orgId, 7)`。
- 页面显示 `¥2.00`、`4`、`120`（用 `findByText`）。
- 模型明细包含 `deos-fast`。
- 点击「今天」后以 `days=1` 重新调用。
- `canRead=false` 时不调用接口并显示「没有查看使用统计的权限」。
- 空 `byModel` 时显示「所选范围内还没有模型调用记录」。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test --workspace @deos/shell -- --run ConsoleUsage`
Expected: FAIL，找不到 `./ConsoleUsage`。

- [ ] **Step 3: 实现 `ConsoleUsage`**

结构：

```tsx
export function ConsoleUsage({ token, orgId, canRead }: { token: string; orgId: string; canRead: boolean }) {
  const [range, setRange] = useState<UsageRange>(7);
  const load = useCallback(() => api.billingSummary(token, orgId, range), [token, orgId, range]);
  const summary = useBillingResource(canRead ? load : null, range);
  // ...
}
```

- 范围按钮文案：`今天` / `近 7 天` / `近 30 天`，`aria-label="统计范围"`，`aria-pressed`。
- 汇总：`const total = sumUsage(summary.data.daily)`。
- 三张卡：`spendMicros`（按点数或金额）、`requests`、`promptTokens + completionTokens`；柱状图分别用每日花费/请求/Token；前三模型取 `byModel.slice(0, 3)`。
- 金额格式化：`const usePoints = summary.data.wallet.availablePoints !== undefined;` 时用 `formatQiyaoAmount(micros, currency, points)`，否用 `formatMoney`。
- 明细表列：模型、花费、请求数、Token、占比。空 `key` 显示 `未归属模型`；占比按花费除以总花费并 clamp 到 0–100。
- 加载/无权限/错误统一用 `ResourceNotice`。
- 页脚链接 `查看账单明细` 指向 `/console/credits`，用 `followPortalLink`。

- [ ] **Step 4: 接入导航与路由**

1. `PortalConsole.tsx` 导入 `ChartColumn` 与 `ConsoleUsage`，在 `consoleTabs` 的 `/console/credits` 之后加：

```ts
{ path: '/console/usage', label: '使用统计', title: '使用统计', icon: ChartColumn, group: 'account' },
```

2. `wideContent` 改为 `tab.path === '/console/credits' || tab.path === '/console/usage'`。
3. 页头说明增加：`{tab.path === '/console/usage' && <p>查看模型调用的花费、请求和 Token 分布。</p>}`。
4. 渲染：`{tab.path === '/console/usage' && <ConsoleUsage token={token} orgId={user.orgId} canRead={canRead} />}`。
5. `routes.ts` 的 `accountPaths` 增加 `/console/usage`。
6. `routes.test.ts` 的接受路径列表增加 `/console/usage`。

- [ ] **Step 5: 补样式**

`console-usage.css` 增加卡片、表头、占比条、范围按钮、页脚链接的深/浅色样式；窄屏下卡片单列、表格允许横向滚动。

- [ ] **Step 6: 运行测试确认通过**

Run: `npm test --workspace @deos/shell -- --run 'ConsoleUsage|routes'`
Expected: PASS。

- [ ] **Step 7: 提交**

```bash
git add apps/shell/src/portal/ConsoleUsage.tsx apps/shell/src/portal/ConsoleUsage.test.tsx apps/shell/src/portal/console-usage.css apps/shell/src/portal/PortalConsole.tsx apps/shell/src/portal/routes.ts apps/shell/src/portal/routes.test.ts
git commit -m "feat: add the portal usage statistics page"
```

---

### Task 5: 使用与额度页仪表盘

**Files:**
- Create: `apps/shell/src/portal/CreditsOverview.tsx`
- Create: `apps/shell/src/portal/CreditsOverview.test.tsx`
- Modify: `apps/shell/src/portal/PortalConsole.tsx:125-150`、`689`、`756-773`、`713-816`
- Modify: `apps/shell/src/portal/console-usage.css`

**Interfaces:**
- Consumes: `ApiBillingSummary`、`sumUsage`、`SpendTrendChart`、`MiniBars`、`formatMoney` / `formatQiyaoAmount`。
- Produces: `CreditsOverview({ summary })`。

- [ ] **Step 1: 写失败测试**

创建 `CreditsOverview.test.tsx`，用固定 `ApiBillingSummary`（daily 30 天，最后一天花费 `1_500_000`）断言：

- 显示「近 30 天花费」与 `¥1.50`。
- 显示「每日花费」图表（`getByRole('img', { name: /每日花费/ })`）。
- 链接「查看使用统计」指向 `/console/usage`，「下载桌面端」指向 `/console/download`。
- 全零 daily 时显示「近 30 天还没有扣费记录」。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test --workspace @deos/shell -- --run CreditsOverview`
Expected: FAIL，找不到 `./CreditsOverview`。

- [ ] **Step 3: 实现 `CreditsOverview`**

```tsx
export function CreditsOverview({ summary }: { summary: ApiBillingSummary }) {
  const total = sumUsage(summary.daily);
  // 指标：近 30 天花费 / Token 数 / 请求数
  // 图表：<SpendTrendChart points={summary.daily} currency={summary.currency} usePoints={...} />
  // 快捷入口：查看使用统计、下载桌面端
}
```

- [ ] **Step 4: 替换旧的本月用量面板**

1. `ConsoleCredits` 的 `loadSummary` 改为 `api.billingSummary(token, orgId, 30)`。
2. 删除 `<section aria-labelledby="credits-usage">` 的「本月用量」面板，改为：

```tsx
{canRead && summary.status === 'ready' && <CreditsOverview summary={summary.data} />}
{canRead && summary.status !== 'ready' && (
  <section className="portal-console-panel" aria-labelledby="credits-usage">
    <h2 id="credits-usage"><Activity size={17} aria-hidden="true" /> 用量概览</h2>
    <ResourceNotice status={summary.status} topic="用量概览" onRetry={reload} />
  </section>
)}
```

3. 删除不再使用的 `MonthUsage` 组件（第 125–150 行）与 `Activity` 若仅剩此处使用则保留给新标题；确认无其他引用后清理未使用导入。

- [ ] **Step 5: 补概览样式**

`console-usage.css` 增加 `.portal-credits-overview`、指标块、图表容器和快捷入口样式；沿用现有面板间距。

- [ ] **Step 6: 运行测试确认通过**

Run: `npm test --workspace @deos/shell -- --run 'CreditsOverview|ConsoleUsage|billingCharts'`
Expected: PASS。

- [ ] **Step 7: 提交**

```bash
git add apps/shell/src/portal/CreditsOverview.tsx apps/shell/src/portal/CreditsOverview.test.tsx apps/shell/src/portal/PortalConsole.tsx apps/shell/src/portal/console-usage.css
git commit -m "feat: turn credits into a usage dashboard"
```

---

### Task 6: 文档与整体验证

**Files:**
- Modify: `docs/development.md`
- Modify: `docs/superpowers/plans/2026-12-05-portal-usage-statistics.md`（勾选完成项）

**Interfaces:**
- 无新增代码接口。

- [ ] **Step 1: 更新任务索引**

在 `docs/development.md` 的「供应商、模型映射与结算」相关说明或账户中心小节补充：门户控制台新增 `/console/usage`，`billing/summary` 的 `daily` 增加 Token、明细按 `days` 聚合。

- [ ] **Step 2: 运行前端检查**

Run: `npm run lint`
Run: `npm run typecheck`
Run: `npm test --workspace @deos/shell -- --run`
Expected: 全部通过。

- [ ] **Step 3: 运行契约与后端检查**

Run: `npm run test:contracts`
Run: `go -C apps/control-plane test ./internal/store ./internal/httpapi -count=1`
Expected: 全部通过。

- [ ] **Step 4: 本地预览**

Run: `npm run dev --workspace @deos/shell -- --host 127.0.0.1`
如果本地控制面可用，登录后核对 `/console/usage` 与 `/console/credits` 的深色/浅色、宽屏/窄屏；如果不可用，用组件测试和构建结果记录为未验证项。

- [ ] **Step 5: 记录验收**

在 `docs/development.md` 增加验收记录：日期（2026-12-05）、环境、实际通过项、未验证项，并写明基线 `9b3dcb8`。

- [ ] **Step 6: 提交**

```bash
git add docs/development.md docs/superpowers/plans/2026-12-05-portal-usage-statistics.md
git commit -m "docs: record portal usage statistics acceptance"
```
