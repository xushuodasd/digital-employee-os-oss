# 2026-12-07 数字员工工作台

日期：2026-12-07
基线：本地 `main@abc84f7`
时间窗：00:30–08:00
并行主线：巡星会话侧边栏、WebOS 工作区 AI 接入（AI Key）

## 结论

基座已经够了，缺的是产品入口。

后端已经有完整的数字员工能力：

- `GET/POST/PUT/DELETE /v1/orgs/{orgId}/employees`：员工 CRUD、启停。
- `POST /employees/{id}/run`：手动运行，202 后台执行。
- `GET /employees/{id}/runs`、`GET /employee-runs/{runId}`：运行记录、输出、工具步骤、token/成本。
- `GET /employees/summary`：今日运行、成功率、成本。
- `employee/scheduler.go`：每 30 秒扫描到期员工，按 cron 与时区自动运行。
- `api/client.ts` 已有全部对应方法。

但 shell 里只有 `DesktopRoster` 只读展示“在岗数字员工”，点击只打开巡星。用户不能创建员工、设班次、投任务、看运行结果、重试。47 个官方“员工”应用大多是本地记录应用，没有接这套引擎。

因此今晚做一件事：**数字员工工作台**。纯前端，把已有引擎变成可用产品。

## 今晚做

新增 WebOS 应用 `system-employees`，入口在启动台/任务栏/我的应用。

### 1. 员工列表与今日概览

- 顶部汇总：今日运行、成功、成功率、成本、启用/总数。
- 员工卡片/列表：名称、岗位、模型、班次、下次运行、最近状态、今日运行与成功率。
- 空状态：还没有数字员工，引导创建第一个。
- 加载、错误、无权限分别明确。

### 2. 创建与编辑员工

- 字段：名称、岗位、描述、模型、系统提示词、任务指令、工具白名单、cron 班次、时区、启停。
- 模型从现有官方模型目录选择；工具从现有低危只读工具清单选择。
- 班次提供常用预设（每天 9:00、工作日 9:00、每小时）并允许手填 cron。
- 保存后立即出现在列表；可启停、删除（二次确认）。
- 权限不足时只读或隐藏写操作。

### 3. 立即运行

- 员工行提供“立即运行”，可填本次输入（≤4000 字），不填用默认指令。
- 提交后返回 202，列表显示 queued/running，轮询到终态。
- 运行中可看到状态变化；失败显示错误原因。

### 4. 运行记录与详情

- 员工详情页展示最近运行：触发方式（手动/定时）、状态、开始/结束、耗时、token、成本。
- 单次运行展开：输出正文、错误、工具步骤（工具名、状态、摘要、是否需要确认）。
- 支持重试（再次调用 run）。
- 分页或最近 30 条，刷新后保持。

### 5. 自动刷新与通知

- 工作台打开时每 10–15 秒刷新列表与运行中记录；页面不可见时暂停。
- 不新增通知后端；现有通知中心已有任务完成/失败通知的展示能力，本期只做页面内状态。
- 不新增接口、不新增数据库字段。

## 不做

- 不做成员/角色、审计、预算、可观测性、首次使用引导、成本卡片；这些与“24/7 数字员工”主链路无关。
- 不改 `XunxingAgent`、会话侧边栏、AI Key 文件，避免与两条并行主线冲突。
- 不做事件触发器、写工具自动执行、跨员工编排；这些是下一期后端能力。
- 不做员工账单明细页；本期只在运行详情显示单次 token/成本，汇总显示今日成本。

## 文件范围

新增：

- `apps/shell/src/employees/EmployeeApp.tsx`
- `apps/shell/src/employees/EmployeeList.tsx`
- `apps/shell/src/employees/EmployeeEditor.tsx`
- `apps/shell/src/employees/EmployeeRuns.tsx`
- `apps/shell/src/employees/employees.css`
- 对应 `*.test.tsx`

修改：

- `apps/shell/src/shell/appRegistry.tsx`：注册 `system-employees` 应用。
- `apps/shell/src/shell/types.ts`：如需要增加 AppId。
- `apps/shell/src/shell/fluent.css` 或应用自身 CSS：入口样式。
- `apps/shell/src/shell/appRegistry.test.ts`：应用注册断言。

不改：

- `apps/shell/src/api/client.ts`（方法已齐）。
- `apps/control-plane/**`（无后端改动）。
- `apps/shell/src/shell/XunxingAgent.tsx`、`xunxing-agent.css`。

## 验收

- 创建员工 → 出现在列表 → 立即运行 → 看到 queued/running/succeeded → 打开运行详情看到输出、工具步骤、token/成本。
- 启停员工后刷新保持；删除后列表移除。
- 权限不足时写操作不可用。
- 空状态、加载、错误、长文本、窄屏可用。
- `npm run typecheck`、`npm run lint`、相关 Vitest 通过。
- 全量 `npm run check` 在合并前通过。

## 风险

- 员工后端可能没有种子数据；首次进入为空状态，创建流程必须可用。
- `runEmployee` 是 202 + goroutine，本地控制面未启动时无法端到端验证；用 mock 覆盖 UI 状态，真实运行记录为待验。
- 模型目录接口可能对普通成员不可见；模型选择失败时允许手填模型 ID，并给出提示。
- 夜间无法完成真实 Linux/控制面联调；验收记录必须写明 mock 覆盖与待验项。
