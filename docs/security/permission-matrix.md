# 权限矩阵

> 版本：v3.5（M10.7 + 追加式审计、PAT 停用撤销与补充入口，2026-12-08）
> 适用范围：控制面 `/v1/**` 租户 API 与 `/internal/**` 服务间 API。
> 自动化：`apps/control-plane/internal/httpapi/permissions_test.go` 的 `TestPermissionMatrix`（8 个内置角色，含 platform；兼容角色 manager/member 未纳入）、`TestAuditorCannotDecideOrWrite`、`TestThreeAdminSeparation`、`access_test.go` 的 `TestMemberAndRoleManagement` / `TestHighRiskRoleChangeRequiresApproval` / `TestOpportunityDataScope`、`dashboard_test.go` 的 `TestDashboardPermissionAndDataScope`、`reports_test.go` 的 `TestReportLifecycleAndPermissions` / `TestReportFeishuDelivery`。

## 角色语义

| 角色 | 定位 | 能力 |
| --- | --- | --- |
| `owner` | 租户所有者 | 全部租户管理 + 业务读写；MVP 与 `admin` 等价 |
| `admin` | 租户管理员 | 应用安装/授权、计费写操作、审计读取、业务读写 |
| `viewer` | 业务成员 | 业务数据读写（标讯跟进、商机新建/推进、审批创建/提交/审批、Deck 创建/编辑）；不能安装应用、改授权、充值/改预算、读审计 |
| `auditor` | 审计/合规 | 业务数据与账单只读、审计只读；**不能执行任何业务写操作** |
| `sysadmin` | 系统管理员（三员） | 应用安装/卸载/授权；业务、计费、审计均不可写、不可读 |
| `secadmin` | 安全管理员（三员） | 计费写（充值、预算）与对账；不能安装应用、不能读审计、不能写业务 |
| `auditadmin` | 审计管理员（三员） | 审计读取、对账读取/检查；不能安装应用、不能充值、不能写业务 |
| `platform` | 平台运营 | 平台目录查看与应用上/下架；只能读自身平台组织的审计（`/audit`、`/audit/verify`、`/audit/anchor`），不能读写任何租户业务数据 |

说明：

- `viewer` 不是纯只读角色，而是“非管理员业务成员”；审批人只有在被指派为审批人时才能决策；`owner`/`admin` 可代审，但申请人本人始终不可决策。
- 审批人必须是 `owner` / `admin` / `viewer`；`auditor` 与三员角色不能被指派为审批人。
- M6.4 的三员与 `owner`/`admin` 并存：`owner`/`admin` 仍是租户超级管理员；三员用于 G 端最小权限部署。
- **三员互斥由系统强制**：登录与 `bootstrap` 均拒绝同一用户同时持有 `sysadmin`/`secadmin`/`auditadmin` 中任意两个（登录返回 403 `ROLE_CONFLICT`）；IdP/部署运营仍不应下发冲突角色。
- 审批禁止自批：申请人不能决策自己的审批（403 `SELF_APPROVAL_FORBIDDEN`）；自动指派审批人时必须存在非申请人审批人。
- 高风险类型 `contract`/`payment`/`data_export` 强制会签且至少两名非申请人审批人；高风险审批不允许 `owner`/`admin` 越权代审。详见[高风险审批双人复核](high-risk-approvals.md)。
- 加签/转交只能选择租户内 `owner`/`admin`/`viewer` 成员，且不能是申请人或已在审批链中的成员；转交仅限持有待处理步骤的审批人。
- 催办仅限申请人或 `owner`/`admin`，同一审批 30 分钟内只能催办一次；待审批超过 24 小时标记超时。
- 审批模板为租户共享配置，业务成员可创建/删除，`auditor` 与三员角色只读；模板名称在租户内唯一。
- 服务间接口 `/internal/**` 只校验内部服务令牌，不属于租户角色矩阵；控制面/worker 与 AI 网关之间使用 `GATEWAY_INTERNAL_TOKEN`（未配置时回退 `INTERNAL_API_TOKEN`）。
- 所有租户接口先校验 JWT，再校验路径 `orgId` 与 token 的 `org` 一致（不一致返回 403），最后由 Postgres RLS / 存储层按 `org_id` 过滤。停用账号的个人令牌立即失效；应用角色对审计/账本只有 INSERT/SELECT。
- **Copilot 会话按 org + user 双重隔离**：列表、详情、删除与聊天都只允许操作当前用户自己的会话；即使是 `owner`/`admin` 也无法读取他人对话。`auditor` 与三员角色不可使用 Copilot。
- **数字员工按组织隔离，运行记录全组织可见**：`owner`/`admin`/`viewer` 可查看员工、汇总与运行记录；创建/编辑/删除/立即运行仅 `owner`/`admin`。定时运行使用员工负责人身份计费与审计，自动运行只允许低危只读工具，高危写操作会被跳过。
- **商机按租户隔离，业务角色可写**：`owner`/`admin`/`viewer` 可新建、编辑、推进阶段、记录跟进与删除商机；`auditor` 与三员角色只读或不可见。同一标讯只允许转换一次商机，重复转换返回 409，避免漏斗重复计数。
- **桌面协作按 org + user 双重隔离**：个人令牌、桌面任务与回调配置都只允许操作当前用户自己的数据；`owner`/`admin` 也不能通过桌面接口读取他人任务或令牌。
- **个人访问令牌不能扩大权限**：令牌解析后继承用户角色，但只能访问 `/v1/me` 与 `/v1/orgs/{orgId}/desktop|agent/**`，并需匹配 `desktop:task:read|write`、`desktop:events:read`、`desktop:webhook:manage`、`desktop:token:manage`、`agent:task:read|write|events` 作用域；权限不足返回 403 `PAT_SCOPE_FORBIDDEN`，令牌本身无效/过期/吊销返回 401。
- **Agent Gateway 是桌面任务的外部入口**：`/agent/**` 复用同一任务模型、执行器与回调；除作用域外还继承用户角色（owner/admin/viewer），`auditor` 与三员不可用。每令牌可设置 `dailyTaskLimit`，提交新任务超过当日上限返回 429 `DAILY_TASK_LIMIT_EXCEEDED`，幂等重放不消耗额度。
- **员工账单可读范围与计费汇总一致**：`/billing/employees` 与 `/employees/{id}/billing` 允许 owner/admin/viewer/auditor/sysadmin/secadmin/auditadmin 读取；当前不开放账单写操作。
- **回调配置仅 owner/admin**：回调会把任务结果 POST 到外部地址，因此仅 `owner`/`admin` 可创建与删除；个人令牌还需具备 `desktop:webhook:manage`。地址默认拒绝内网/回环/链路本地，避免 SSRF。
- **汇报属于组织级数据**：M10.6 新增 `report.read`（owner/admin/viewer/auditor 与兼容 manager/member）与 `report.manage`（owner/admin）。汇报包含全组织销售、成本与审批指标，因此 `dataScope` 非 `all` 时所有汇报端点返回 403 `REPORT_SCOPE_FORBIDDEN`；飞书渠道会向外部地址推送内容，仅 `report.manage` 可创建、修改与删除，地址默认拒绝内网/回环/链路本地。

## 权限点、自定义角色与数据范围

- M10.4 起控制面端点以**权限点**鉴权：登录与个人令牌解析时把系统角色和自定义角色的权限点合并进令牌，端点只校验权限点，不再硬编码角色。旧令牌缺少权限点时会回退到系统角色映射。
- 内置角色（owner/admin/viewer/auditor/sysadmin/secadmin/auditadmin/platform、兼容的 manager/member）为只读角色；租户可创建 `custom_` 前缀的自定义角色，自由组合租户权限点。`platform.app.manage` 不允许下发给租户角色。
- 成员管理支持新增成员、禁用/启用、部门、数据范围与角色授权；角色授权可带 `expiresAt`。临时授权到期后，登录与个人令牌解析都会忽略该角色；JWT 到期前也会因 `rolesValidUntil` 拒绝请求，服务端还会定期清理并写 `access.expire` 审计。
- 数据范围 `dataScope` 支持 `all` / `department` / `self`，当前作用于商机：列表、汇总、详情、修改、阶段推进、跟进与删除都按范围校验；`self` 只能操作本人负责的商机，`department` 只能操作同部门成员负责的商机，且创建商机时负责人会被强制为本人。
- M10.5 新增 `dashboard.read` 权限点（内置角色 owner/admin/viewer/auditor 与兼容的 manager/member 具备），经营看板销售指标沿用上述数据范围；成本、审批、标讯等组织级指标仅在 `all` 范围下返回，其余范围返回 `orgMetricsVisible=false` 与 `visible=false` 的空指标，避免越权看到全组织数据。
- M10.6 新增 `report.read` / `report.manage`：前者允许查看汇报列表、详情与导出，后者允许生成汇报、维护模板/飞书渠道与发送投递；owner/admin 具备两者，viewer 与兼容 manager/member、auditor 仅具备 `report.read`，三员角色不具备。汇报固定按全组织口径生成，非 `all` 数据范围直接拒绝。
- M9.5 新增 WorkBuddy 设备权限：`device.read`（owner/admin/viewer/auditor 与兼容 manager/member）查看设备、任务与事件；`device.manage`（owner/admin）生成配对码与撤销设备；`device.task`（owner/admin/viewer 与兼容 manager/member）向设备下发任务。设备自身使用配对换取的 `wb_` 令牌，只能访问 `/v1/workbuddy/devices/me/**`，不能访问任何 `/v1/orgs/**` 端点；配对码一次性且 10 分钟过期，撤销设备后令牌立即失效，任务与事件均按租户 RLS 隔离。
- 浏览器会话（`/v1/orgs/{orgId}/browser/sessions/**`）复用上述设备权限：查看会话需 `device.read`；创建会话、下发动作、关闭会话与**释放**接管需 `device.task`；**发起**真人接管额外要求 `device.manage`（只有 owner/admin 能强制从 AI 手中接管）。会话与设备强绑定，设备令牌只能上报自身会话（`device_id` 不匹配返回 404）；会话按 `org_id` 走 RLS，跨租户读取、接管、关闭一律 404。真人接管期间设备上报的 `active/paused` 被忽略，AI 动作返回 409 `SESSION_TAKEN_OVER`；会话关闭后动作返回 409 `SESSION_CLOSED`，且关闭会写 `browser.session.close` 审计。控制面只保存 CDP 端点与页面状态，不代理浏览器流量，避免把本机浏览器暴露到公网。
- 非 `owner` 成员修改 **owner/admin 成员**，或角色变更触及 owner/admin 时，不会立即生效，而是生成 `permission_change` 审批；所有者在审批通过后于同一事务内应用角色、部门、数据范围与状态，并写 `access.apply` 审计。所有者本人的变更直接生效。
- 新增成员时，只有所有者可以直接授予 `owner`/`admin`；其他管理员创建敏感角色成员会被 403 拒绝。
- 不能禁用自己；不能移除最后一个 owner；`platform` 角色不能通过成员管理下发；三员互斥仍由 `ValidateTenantRoleAssignment` 强制。

## 平台端点（仅 platform）

| 端点 | 方法 | platform | 其他角色 |
| --- | --- | --- | --- |
| `/v1/platform/apps` | GET | ✓ | - |
| `/v1/platform/apps/{appId}/status` | PUT | ✓ | - |

平台角色对自身组织（`00000000-0000-0000-0000-000000000020`）的 `/audit`、`/audit/verify`、`/audit/anchor` 只读；访问其他租户的审计仍因 org 不匹配返回 403。上述三个端点仍拒绝平台角色写入。

## 租户端点矩阵

| 端点 | 方法 | owner | admin | viewer | auditor | sysadmin | secadmin | auditadmin |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `/v1/me` | GET | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/v1/orgs/{orgId}/apps` | GET | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/v1/orgs/{orgId}/apps/{appId}` | GET | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/v1/orgs/{orgId}/apps/{appId}/reviews` | POST | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/apps/{appId}/upgrade` | POST | ✓ | ✓ | - | - | ✓ | - | - |
| `/v1/orgs/{orgId}/apps/{appId}/subscribe` | POST | ✓ | ✓ | - | - | - | ✓ | - |
| `/v1/orgs/{orgId}/apps/{appId}/subscription` | DELETE | ✓ | ✓ | - | - | - | - | - |
| `/v1/orgs/{orgId}/apps/{appId}/subscription/refund` | POST | ✓ | ✓ | - | - | - | - | - |
| `/v1/orgs/{orgId}/apps/{appId}/install` | POST | ✓ | ✓ | - | - | ✓ | - | - |
| `/v1/orgs/{orgId}/apps/{appId}` | DELETE | ✓ | ✓ | - | - | ✓ | - | - |
| `/v1/orgs/{orgId}/apps/{appId}/grants` | POST | ✓ | ✓ | - | - | ✓ | - | - |
| `/v1/orgs/{orgId}/audit` | GET | ✓ | ✓ | - | ✓ | - | - | ✓ |
| `/v1/orgs/{orgId}/audit/verify` | GET | ✓ | ✓ | - | ✓ | - | - | ✓ |
| `/v1/orgs/{orgId}/audit/anchor` | GET | ✓ | ✓ | - | ✓ | - | - | ✓ |
| `/v1/orgs/{orgId}/bids`、`/bids/{id}` | GET | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/v1/orgs/{orgId}/bids/{id}/follow` | POST/DELETE | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/opportunities`、`/{id}`、`/summary` | GET | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/v1/orgs/{orgId}/opportunities` | POST | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/opportunities/{id}` | PUT/DELETE | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/opportunities/{id}/stage` | POST | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/opportunities/{id}/activities` | POST | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/dashboard` | GET | ✓ | ✓ | ✓ | ✓ | - | - | - |
| `/v1/orgs/{orgId}/members` | GET | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/v1/orgs/{orgId}/members` | POST | ✓ | ✓ | - | - | - | - | - |
| `/v1/orgs/{orgId}/members/{userId}` | PATCH | ✓ | ✓（敏感变更需 owner 审批） | - | - | - | - | - |
| `/v1/orgs/{orgId}/permissions` | GET | ✓ | ✓ | - | - | - | - | - |
| `/v1/orgs/{orgId}/roles` | GET | ✓ | ✓ | - | - | - | - | - |
| `/v1/orgs/{orgId}/roles` | POST | ✓ | ✓ | - | - | - | - | - |
| `/v1/orgs/{orgId}/roles/{roleId}` | PUT/DELETE | ✓ | ✓ | - | - | - | - | - |
| `/v1/orgs/{orgId}/approvals`、`/{id}` | GET | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/v1/orgs/{orgId}/approvals` | POST | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/approvals/{id}/submit|cancel` | POST | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/approvals/{id}/approve|reject` | POST | ✓ | ✓ | ✓（须为审批人且非申请人） | - | - | - | - |
| `/v1/orgs/{orgId}/approvals/summary` | GET | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/v1/orgs/{orgId}/approvals/batch` | POST | ✓ | ✓ | ✓（逐条校验审批人） | - | - | - | - |
| `/v1/orgs/{orgId}/approvals/{id}/add-approver|transfer|remind|comments` | POST | ✓ | ✓ | ✓（加签/转交须为相关审批人） | - | - | - | - |
| `/v1/orgs/{orgId}/approval-templates`、`/{id}` | GET | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/v1/orgs/{orgId}/approval-templates` | POST/DELETE | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/approval-policies` | GET | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/v1/orgs/{orgId}/approval-policies/{kind}` | PUT | ✓ | ✓ | - | - | - | - | - |
| `/v1/orgs/{orgId}/decks`、`/{id}` | GET | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/v1/orgs/{orgId}/decks` | POST | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/decks/{id}` | PUT | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/copilot/conversations`、`/{id}` | GET | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/copilot/conversations` | POST | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/copilot/conversations/{id}` | DELETE | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/copilot/models` | GET | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/copilot/chat` | POST | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/copilot/tool-calls/{id}/approve|reject` | POST | ✓ | ✓ | ✓（仅本人发起的工具调用） | - | - | - | - |
| `/v1/orgs/{orgId}/employees`、`/employees/{id}`、`/employees/summary` | GET | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/employees` | POST | ✓ | ✓ | - | - | - | - | - |
| `/v1/orgs/{orgId}/employees/{id}` | PUT/DELETE | ✓ | ✓ | - | - | - | - | - |
| `/v1/orgs/{orgId}/employees/{id}/run` | POST | ✓ | ✓ | - | - | - | - | - |
| `/v1/orgs/{orgId}/employees/{id}/runs`、`/employee-runs`、`/employee-runs/{runId}` | GET | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/billing/employees`、`/employees/{id}/billing` | GET | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/v1/orgs/{orgId}/desktop/tokens`、`/desktop/tokens/{id}` | GET/POST/DELETE | ✓（仅本人） | ✓（仅本人） | ✓（仅本人） | - | - | - | - |
| `/v1/orgs/{orgId}/desktop/employees` | GET | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/desktop/tasks`、`/desktop/tasks/{id}` | GET | ✓（仅本人） | ✓（仅本人） | ✓（仅本人） | - | - | - | - |
| `/v1/orgs/{orgId}/desktop/tasks` | POST | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/desktop/tasks/{id}/cancel` | POST | ✓（仅本人） | ✓（仅本人） | ✓（仅本人） | - | - | - | - |
| `/v1/orgs/{orgId}/desktop/tasks/{id}/events` | GET | ✓（仅本人） | ✓（仅本人） | ✓（仅本人） | - | - | - | - |
| `/v1/orgs/{orgId}/desktop/webhooks`、`/desktop/webhooks/{id}` | GET/POST/DELETE | ✓（仅本人） | ✓（仅本人） | - | - | - | - | - |
| `/v1/orgs/{orgId}/agent/tasks`、`/agent/tasks/{id}` | GET | ✓（仅本人） | ✓（仅本人） | ✓（仅本人） | - | - | - | - |
| `/v1/orgs/{orgId}/agent/tasks` | POST | ✓ | ✓ | ✓ | - | - | - | - |
| `/v1/orgs/{orgId}/agent/tasks/{id}/cancel` | POST | ✓（仅本人） | ✓（仅本人） | ✓（仅本人） | - | - | - | - |
| `/v1/orgs/{orgId}/agent/tasks/{id}/events` | GET | ✓（仅本人） | ✓（仅本人） | ✓（仅本人） | - | - | - | - |
| `/v1/orgs/{orgId}/browser/sessions`、`/sessions/{id}` | GET | `device.read` | `device.read` | `device.read` | `device.read` | - | - | - |
| `/v1/orgs/{orgId}/browser/sessions` | POST | `device.task` | `device.task` | `device.task` | - | - | - | - |
| `/v1/orgs/{orgId}/browser/sessions/{id}/actions|close` | POST | `device.task` | `device.task` | `device.task` | - | - | - | - |
| `/v1/orgs/{orgId}/browser/sessions/{id}/takeover` | POST | `device.manage`（发起）/ `device.task`（释放） | `device.manage`（发起）/ `device.task`（释放） | `device.task`（仅释放） | - | - | - | - |
| `/v1/orgs/{orgId}/workbuddy/devices`、`/workbuddy/tasks`、`/tasks/{id}/events|stream` | GET | `device.read` | `device.read` | `device.read` | `device.read` | - | - | - |
| `/v1/orgs/{orgId}/workbuddy/pairing-codes`、`/workbuddy/devices/{id}/revoke` | POST | `device.manage` | `device.manage` | - | - | - | - | - |
| `/v1/orgs/{orgId}/workbuddy/tasks` | POST | `device.task` | `device.task` | `device.task` | - | - | - | - |
| `/v1/orgs/{orgId}/reports`、`/reports/{id}`、`/export`、`/deliveries` | GET | ✓ | ✓ | ✓ | ✓ | - | - | - |
| `/v1/orgs/{orgId}/reports`、`/reports/{id}/deliveries` | POST | ✓ | ✓ | - | - | - | - | - |
| `/v1/orgs/{orgId}/report-templates`、`/report-channels`、`/report-settings` | GET | ✓ | ✓ | ✓ | ✓ | - | - | - |
| `/v1/orgs/{orgId}/report-templates/{id}`、`/report-channels/{id}`、`/report-settings` | POST/PUT/DELETE | ✓ | ✓ | - | - | - | - | - |
| `/v1/orgs/{orgId}/billing/wallet|ledger|budgets|summary` | GET | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/v1/orgs/{orgId}/billing/reconciliation` | GET | ✓ | ✓ | - | ✓ | - | ✓ | ✓ |
| `/v1/orgs/{orgId}/billing/topup` | POST（另受服务端充值模式约束） | ✓ | ✓ | - | - | - | ✓ | - |
| `/v1/orgs/{orgId}/billing/budgets` | POST/DELETE | ✓ | ✓ | - | - | - | ✓ | - |
| `/v1/orgs/{orgId}/billing/reconciliation/check` | POST | ✓ | ✓ | - | ✓ | - | ✓ | ✓ |
| `/internal/v1/billing/*` | POST | 服务间令牌 | 服务间令牌 | 服务间令牌 | 服务间令牌 | 服务间令牌 | 服务间令牌 | 服务间令牌 |

人工充值除上表角色权限外，还受服务端充值模式和运营白名单约束：`DEOS_BILLING_TOPUP_MODE=operators`（默认）仅允许 `DEOS_BILLING_OPERATOR_IDS` 中的用户；`disabled` 关闭人工充值；`tenant_admins` 保持上表 `billing.write` 语义。模式与白名单在控制面启动时校验，非法配置拒绝启动。

以下入口不按上表角色列展开，约束在接口内单独强制：

| 端点 | 约束 |
| --- | --- |
| `/v1/orgs/{orgId}/collaboration-rooms/**` | 任意组织成员可创建/列出房间；消息、白板与产物的读写由存储层按房间成员校验；产物单次上限 32 MiB。 |
| `/v1/orgs/{orgId}/workspaces/{workspaceId}/ai-keys/**` | 仅个人工作区，且需要工作区管理权限；无管理权限与工作区不存在统一返回 404。密钥原文只在创建或轮换响应中返回一次。 |
| `/v1/orgs/{orgId}/workspaces/{workspaceId}/web/fetch`、`/web/save` | 需要工作区访问权限和部署/工作区级网页访问开关；抓取经 `netguard` 拒绝内网、回环、链路本地与云元数据地址，并按用户与工作区限流。 |
| `/v1/model-operations/**` | 平台配置入口，不属于租户角色矩阵：要求用户命中 `DEOS_MODEL_OPERATOR_USER_IDS` 且通过 pilot 浏览器会话校验。 |
| `/ai/v1/models`、`/ai/v1/chat/completions` | 工作区 AI 密钥（`dwk_`）Bearer 鉴权的 OpenAI 兼容代理；按密钥所属工作区、模型白名单、月 Token 限额和过期时间收敛，不属于用户 JWT 角色矩阵。 |

## 失败语义

| 场景 | 状态码 | code |
| --- | --- | --- |
| 无 token / token 无效或过期 | 401 | `UNAUTHENTICATED` |
| token 的 `org` 与路径 `orgId` 不一致 | 403 | `FORBIDDEN` |
| 角色不足 | 403 | `FORBIDDEN` |
| 缺少权限点 | 403 | `FORBIDDEN` |
| 临时授权到期，令牌需要重新登录 | 401 | `UNAUTHENTICATED` |
| 敏感角色变更找不到非申请人 owner 审批人 | 409 | `NO_APPROVER` |
| 移除最后一个 owner / 禁用自己 | 400 | `VALIDATION_ERROR` |
| 申请人决策自己的审批 | 403 | `SELF_APPROVAL_FORBIDDEN` |
| 登录时持有冲突的三员角色 | 403 | `ROLE_CONFLICT` |
| 跨租户资源 ID（同租户校验通过但资源属于别租户） | 404 | 资源对应 `NOT_FOUND` |
| 跨用户读取/删除 Copilot 会话 | 404 | `CONVERSATION_NOT_FOUND` |
| 服务间令牌错误 | 401 | `UNAUTHENTICATED` |
| Copilot 余额不足 / 预算耗尽 | 402 | `INSUFFICIENT_BALANCE` / `BUDGET_EXCEEDED` |
| AI 网关不可达或返回错误 | 502 | `AI_GATEWAY_UNAVAILABLE` / `AI_GATEWAY_ERROR` |
| 浏览器会话真人接管期间下发 AI 动作 | 409 | `SESSION_TAKEN_OVER` |
| 浏览器会话已关闭仍下发动作或上报状态 | 409 | `SESSION_CLOSED` |
| 设备令牌上报非本设备的浏览器会话 | 404 | `SESSION_NOT_FOUND` |
| 浏览器或设备动作超过按人限流额度 | 429 | `TOO_MANY_REQUESTS` |
| 敏感浏览器动作未携带已通过的审批 | 428 | `APPROVAL_REQUIRED` |
| 敏感浏览器动作携带的审批不存在 | 404 | `APPROVAL_NOT_FOUND` |
| 敏感浏览器动作携带的审批尚未通过 | 428 | `APPROVAL_REQUIRED` |

## 动作审计、限流与敏感动作审批（M10.7）

浏览器与设备动作统一进入租户审计哈希链，供合规追溯：

| action | 触发点 | 资源类型 | 记录内容（payload 只存哈希） |
| --- | --- | --- | --- |
| `browser.session.create` | 创建浏览器会话 | `browser_session` | deviceId、url、taskId |
| `browser.session.takeover` | 真人接管 | `browser_session` | takeover=true、deviceId |
| `browser.session.release` | 释放接管 | `browser_session` | takeover=false、deviceId |
| `browser.session.close` | 关闭会话 | `browser_session` | 与关闭同事务写入 |
| `browser.action` | 下发浏览器动作 | `browser_session` | action、taskId、sensitive、approvalId |
| `browser.session.rate_limited` / `browser.action.rate_limited` / `device.task.rate_limited` | 触发限流 | 对应作用域 | 被拦截请求的关键参数 |
| `device.pair` | 设备配对 | `workbuddy_device` | name、platform、userId |
| `device.revoke` | 撤销设备 | `workbuddy_device` | — |
| `device.task.create` | 下发设备任务 | `workbuddy_device` | kind、taskId |

补充说明：

- 每条动作审计都记录来源 IP（优先 `X-Forwarded-For` 首段，退化到 `RemoteAddr`）；IP 不参与哈希计算，避免影响既有链校验。
- 限流为内存令牌桶，按 `org + 操作人 + 作用域` 隔离：会话创建 10 次/分钟、浏览器动作 60 次/分钟、设备任务下发 60 次/分钟。
- 敏感浏览器动作（`browser.upload`、`browser.download`、`browser.file_input`、`browser.eval`）必须携带状态为 `approved` 的 `approvalId`，其余动作不受影响。
- 审计写入失败只记日志，不回滚业务请求，避免审计抖动放大为可用性故障。

## 验证覆盖

- `TestPermissionMatrix`：8 个内置角色（含 platform）× 80 个用例（75 个租户侧端点用例 + 5 个平台侧用例，后者含平台目录读写与平台组织审计只读），断言允许角色不返回 401/403、拒绝角色返回 403；每个用例同时验证跨租户 403 与未认证 401。该矩阵已覆盖 `approval-policies`、`audit/anchor`、`billing/employees`、`agent/tasks` 等；尚未覆盖 `dashboard`、`reports`、`desktop`、`workbuddy`、`browser/sessions`、`permissions`/`roles` 端点，这些由 `dashboard_test.go`、`reports_test.go`、`access_test.go`、`browser_test.go` 等用例覆盖；兼容角色 `manager`/`member` 与 `viewer` 权限点完全一致，未纳入矩阵测试。
- `TestThreeAdminSeparation`：`sysadmin` 可安装但不能充值/读审计；`secadmin` 可充值/对账但不能安装/读审计；`auditadmin` 可读审计/对账但不能安装/充值。
- `TestAuditorCannotDecideOrWrite`：auditor 可读审计，但创建审批/Deck 返回 403。
- `TestCopilotConversationUserIsolation`：同一租户内其他用户读取会话返回 404，auditor 访问 Copilot 返回 403。
- `TestCopilotChatPersistsConversation` / `TestCopilotChatStreamsAndPersists`：非流式与流式回复均落库，token/成本透传并累计。
- `TestCopilotGatewayUnavailable` / `TestCopilotModelsFallback`：网关不可用时返回 502 或内置模型清单。
- `TestLoginRejectsConflictingAdminRoles`：登录时返回 403 `ROLE_CONFLICT`。
- `TestRunPostgresRejectsConflictingAdminRoles`：bootstrap 拒绝给同一用户追加冲突的三员角色。
- `TestApprovalFlow` / `TestPostgresApprovalFlow`：申请人决策自己的审批返回 403 `SELF_APPROVAL_FORBIDDEN`，审批状态不变。
- `TestMemoryAuditHashChain` / `TestPostgresAuditHashChain`：正常链校验通过；篡改中间记录返回 `valid=false` 与 `brokenId`。
- `TestBrowserSessionFlow`：创建会话下发 `browser.session.open`、设备上报 CDP 端点、AI 动作转任务、viewer 强制接管 403、接管期间动作 409 `SESSION_TAKEN_OVER` 且设备上报 `active` 被忽略、释放后恢复、关闭后动作 409 `SESSION_CLOSED`。
- `TestBrowserSessionValidationAndIsolation`：缺 `deviceId`、非法视口、非法动作名返回 400；其他设备令牌上报返回 404；JWT 冒充设备令牌返回 401；跨租户读取返回 404。
- `TestMemoryBrowserSessionLifecycle` / `TestPostgresBrowserSessionLifecycle`：状态机与幂等（重复接管/关闭）、接管期间忽略 `active`、关闭后上报 `ErrConflict`、撤销设备后不能开新会话，Postgres 侧额外校验 `browser.session.close` 审计计数与跨租户隔离。
- `TestAuditVerifyEndpoint`：审计校验端点返回 `valid/checked/headHash`。
- 动作审计冒烟（`/tmp/action_audit_smoke.mjs`）：验证 create/takeover/release/action/pair/revoke 均落审计、审计按 action/资源/时间过滤、记录来源 IP 与 payload 哈希、限流返回 429 且留 `*.rate_limited` 审计、敏感动作无审批返回 428、携带已通过审批后成功。
- `TestValidateApprovalPolicy` / `TestMemoryHighRiskApprovalPolicy` / `TestHighRiskApprovalPolicy`：高风险类型双人复核、管理员越权代审拒绝与 HTTP 400。
- 现有 `TestTenantMismatchForbidden`、`TestViewerCannotInstall`、Postgres RLS 集成测试覆盖租户隔离与管理员操作限制。

## 未覆盖 / 后续

- 审计日志为哈希链防篡改（`/audit/verify`），但不是 WORM；有数据库权限者可重算整链，且删除最后一条不会被检测。详见[审计完整性](audit-integrity.md)。
- 没有独立的安全策略管理面（当前 `secadmin` 的能力映射为计费写/对账）。
- 尚未实现 OIDC、刷新令牌撤销与 mTLS；网关官方模型凭据可选用 Vault Transit，其余为 JWT HS256 + 环境变量密钥。
- 默认高风险类型为 `contract`/`payment`/`data_export`，强制会签与至少两名非申请人审批人；租户可通过策略界面把其他类型设为高风险并配置 2–10 名审批人。双人复核不保证岗位独立性。
- 字段级数据权限、第三方应用 scope 与 on-behalf-of 授权矩阵尚未实现。
- 限流为单实例内存实现，多实例部署需替换为共享存储（如 Redis）以避免额度翻倍。
- 审计 `ip` 仅作追溯参考，未做可信代理白名单校验；接入外部负载均衡时需固定可信代理列表，避免伪造 `X-Forwarded-For`。
