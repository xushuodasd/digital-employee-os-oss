# 高风险审批双人复核

> 版本：v1.1（M6.12，2026-11-25）
> 性质：内部审批治理基线，不替代租户制度与外部审计。

## 1. 策略

内置高风险类型：

- `contract`（合同）
- `payment`（付款）
- `data_export`（数据导出）

内置策略要求：

1. `mode=all`（会签）；
2. 至少 **2 名不同审批人**，且均不是申请人；
3. 申请人的 `CanDecide` 恒为 false；
4. 高风险审批不允许 `owner`/`admin` 越权代审：只有被指派的审批人才能决策。

租户可以覆盖任意审批类型的策略：

- 将普通类型（如 `general`、`opportunity_draft`）提升为高风险；
- 调整高风险类型的最少审批人数（2–10）；
- 关闭内置高风险类型（显式 `highRisk=false`）。

覆盖只影响该租户；未配置的类型回退到内置默认值。策略变更写入审计 `approval.policy.update`，并在提交草稿时重新校验，防止“先建草稿、后改策略”绕过。

## 2. 接口与界面

- `GET /v1/orgs/{orgId}/approval-policies`：返回默认值与租户覆盖合并后的有效策略，所有成员可读。
- `PUT /v1/orgs/{orgId}/approval-policies/{kind}`：仅 `owner`/`admin` 可写；请求体 `{"highRisk": true, "minApprovers": 3}`。
- 审批中心“策略”按钮：owner/admin 可在界面中开关高风险类型并选择最少审批人数。

请求示例：

```json
{
  "kind": "contract",
  "title": "某市政务云服务合同",
  "mode": "all",
  "approvers": ["user-a", "user-b"],
  "submit": true
}
```

不满足策略时返回 400 `VALIDATION_ERROR`，消息包含 `high-risk approval kind ... requires ...`。

## 3. 实现位置

- 默认值与校验：`apps/control-plane/internal/domain/approval_policy.go`。
- 租户策略存储：`approval_policies` 表（迁移 `0011_approval_policies.sql`，RLS 租户隔离）。
- HTTP：`apps/control-plane/internal/httpapi/approval_policies.go`；创建审批时先读取有效策略再校验。
- 存储层防御：内存与 Postgres `CreateApproval`/`SubmitApproval` 均按租户策略再次校验。
- 决策约束：内存与 Postgres `DecideApproval` 对高风险类型拒绝未指派管理员的批量代审。
- 展示约束：`decorateApproval` 依据 `approval.HighRisk` 决定管理员是否可越权决策。

## 4. 验证

- `TestValidateApprovalPolicy`、`TestApprovalPolicyTenantOverride`、`TestValidateApprovalPolicyInput`、`TestMergeApprovalPolicies`。
- `TestMemoryTenantApprovalPolicyOverride`：关闭默认高风险、提升普通类型、策略变更后的审批校验。
- `TestTenantApprovalPolicyAPI`：读策略、viewer 不可写、非法人数 400、关闭 payment 后单审批人可创建、开启 general 后 any 模式 400。
- `TestPostgresApprovalPolicyOverride`：真实 Postgres 下的默认值、覆盖、列表与强制执行。
- `TestMemoryHighRiskApprovalPolicy`、`TestHighRiskApprovalPolicy`：内置默认策略与管理员越权代审拒绝。

```bash
cd apps/control-plane
GOWORK=off go test ./internal/domain -run 'ApprovalPolicy' -v
GOWORK=off go test ./internal/store -run 'HighRiskApprovalPolicy|TenantApprovalPolicy' -v
GOWORK=off go test ./internal/httpapi -run 'HighRiskApprovalPolicy|TenantApprovalPolicyAPI|PermissionMatrix' -v
```

## 5. 边界

- 高风险只按审批类型判定，未按金额、数据量、外部供应商等维度动态判定。
- 双人复核只保证“达到配置数量的不同审批人”，不保证其岗位独立性；租户需在制度与人员配置上保证职责分离。
- 策略人数上限为 10；未接入审批超时、自动升级、外部会签与按部门/岗位的审批路由。
- Demo 租户只有 owner + viewer 两个可写成员；若提升某类型且要求 2 名审批人，需要先补充成员。
