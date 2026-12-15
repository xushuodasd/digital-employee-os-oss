# 门户控制台使用统计与仪表盘设计

## 目标

在门户控制台（`apps/shell/src/portal`）新增「使用统计」页，并把现有「使用与额度」页改造成用量仪表盘。视觉参考用户提供的两张模型平台控制台截图，但只沿用布局、信息层级和图表形式，不引入订阅、豆点、ClickHouse 等不属于本产品的概念。

## 非目标

- 不新增付费、订阅或充值渠道；沿用现有额度、内测通行证和手工加款。
- 不引入图表库；柱状图和折线图用 CSS 与内联 SVG 实现。
- 不改动账单明细的筛选、分页和导出逻辑。
- 不把成本、毛利等平台运营字段暴露给普通只读账号。

## 页面

### 使用统计 `/console/usage`

- 导航归入「账户」组，位于「使用与额度」之后。
- 页头说明：查看账户在模型调用上的花费、请求和 Token 分布。
- 范围切换：今天（1）、近 7 天（7）、近 30 天（30），默认 7。
- 三张统计卡：花费、请求数、Token 数。每张卡包含大数字、该范围内每天一根的迷你柱状图、按花费排序的前三模型及对应值。
- 按模型明细表：模型、花费、请求数、Token、占比条。数据来自汇总的 `byModel`。
- 空态：所选范围内没有调用记录时显示说明；无 `billing.read` 权限时显示无权限提示，不发起请求。

### 使用与额度 `/console/credits`

- 保留现有额度、通行证、充值、账单明细与导出。
- 新增「用量概览」面板：近 30 天花费、Token 数、请求数三块指标，以及每日花费面积折线图。
- 底部快捷入口：查看使用统计、下载桌面端。
- 数据统一取 `billing/summary?days=30`。

## 数据与契约

现有 `GET /v1/orgs/{orgId}/billing/summary?days=N` 已返回 `daily` 和 `byModel`，但：

1. `daily` 只有花费和请求数，没有 Token，Token 卡无法画每日柱状图。
2. `byModel` 固定按本月聚合，和 `days` 范围不一致。

决定（加法式修改，保持 `today`/`month` 口径不变）：

- `BillingDaily` 新增 `promptTokens`、`completionTokens`。
- `byModel`、`byApp`、`byAgent`、`byRun` 改为按最近 `days` 天聚合；`today`、`month`、成本与毛利仍按月口径。
- 同步更新内存与 Postgres 两套 store、OpenAPI 契约和相关测试。

## 前端约定

- 金额格式化复用 `formatMoney` / `formatQiyaoAmount`；启用七曜点数时同时显示点数。
- 图表颜色使用现有主题变量，深色与浅色主题都要可读。
- 所有图表提供 `role="img"` 和中文 `aria-label`；范围切换按钮使用 `aria-pressed`。
- 不新增运行时依赖。

## 验收

- 新增 Vitest 覆盖：范围切换、汇总计算、柱状图高度、空态、无权限。
- `go test ./internal/store ./internal/httpapi` 与控制台契约校验通过。
- 本地启动 shell，核对深色/浅色、宽屏/窄屏截图。
