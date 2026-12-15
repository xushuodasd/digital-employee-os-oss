# 审计完整性（哈希链）

> 版本：v1.1（M6.12，2026-11-25）
> 性质：内部防篡改基线，**不是 WORM 存储、第三方审计或合规认证**。

## 1. 机制

- `audit_log` 新增 `prev_hash` 与 `entry_hash`，按租户（`org_id`）与自增 `id` 形成 SHA-256 哈希链。
- 单条哈希的规范载荷：
  `prev_hash | createdAt.UnixMicro | org_id | actor_id | action | resource_type | resource_id | payload_hash | trace_id`。
- 写入时在事务内获取 `pg_advisory_xact_lock(hashtextextended(org_id, 0))`，读取该租户最后一条 `entry_hash`，计算并写入新链节，避免并发分叉。
- 迁移 `0010_audit_hash_chain.sql` 为存量记录按 `(org_id, id)` 顺序回填；旧数据也纳入校验。
- 内存存储使用同一 `domain.AuditHash` 算法，保证单元测试与 Postgres 行为一致。

## 2. 校验端点

`GET /v1/orgs/{orgId}/audit/verify`

- 允许角色：`owner`、`admin`、`auditor`、`auditadmin`。
- 响应：

```json
{
  "valid": true,
  "checked": 42,
  "headHash": "…",
  "brokenId": 0,
  "reason": ""
}
```

- `valid=false` 时返回首个失败记录：`brokenId` 与 `reason`（`previous hash mismatch` 或 `entry hash mismatch`）。
- `headHash` 可用于外部系统定期锚定（建议写入独立日志/WORM 存储或工单系统）。

## 3. 锚点导出

`GET /v1/orgs/{orgId}/audit/anchor`

- 允许角色：`owner`、`admin`、`auditor`、`auditadmin`。
- 返回可移植的链头快照：

```json
{
  "orgId": "…",
  "algorithm": "sha256",
  "headHash": "…",
  "entryCount": 42,
  "latestAt": "2026-11-25T08:30:00Z",
  "generatedAt": "2026-11-25T08:31:00Z",
  "verifyPath": "/v1/orgs/{orgId}/audit/verify"
}
```

账户菜单的“导出审计锚点”会把该 JSON 下载到本地，供外部 WORM、工单或 SIEM 定期留存。锚点本身不包含签名，信任边界仍是控制面与数据库；它的价值是让外部系统持有“某个时间点的链头”，从而发现整链重算或数据库回滚。

## 4. 能检测与不能检测

| 场景 | 是否可检测 |
| --- | --- |
| 修改某条审计的 action/resource/trace 等字段 | 可以（entry hash 不一致） |
| 删除中间记录 | 可以（下一条 prev_hash 不一致） |
| 插入伪造记录 | 可以（链哈希不一致） |
| 调换记录顺序 | 可以（prev_hash 不一致） |
| 删除最后一条记录 | **不能**（没有后继链节） |
| 有数据库权限者重算整条链 | **不能**（无签名/外部锚定） |
| 数据库被整体回滚到旧快照 | **不能**（需外部锚定/备份审计） |

## 5. 边界与后续

- 当前不是 WORM：数据库管理员仍可修改数据；哈希链只能发现“不重算链”的篡改。
- 已提供锚点导出接口与账户菜单下载，但**不会自动写入外部系统**；生产需由 WORM/SIEM/工单系统定期拉取并告警。
- 未接入 KMS/HMAC、cosign/Sigstore 或外部签名；锚点本身可被控制面伪造，需结合部署侧信任根。
- 未做审计日志异地备份、留存期限与销毁策略；需按项目合规要求配置。
- 校验为全量重算，审计量很大时需要分批/增量方案；当前 MVP 规模可接受。

## 6. 验证与复现

以下命令从仓库根目录运行。真实数据库回归使用 [Postgres 集成验证](../development.md#postgres-集成验证) 的临时实例。

```bash
# 内存链 + 篡改检测
go -C apps/control-plane test ./internal/store -run 'AuditHashChain|AuditTenantIsolation' -v
go -C apps/control-plane test ./internal/domain -run TestAuditHashDeterministic -v

# 真实 Postgres：迁移回填、链校验、篡改检测
go -C apps/control-plane run ./cmd/test-postgres ./internal/store -run TestPostgresAuditHashChain -v

# HTTP 端点与锚点
go -C apps/control-plane test ./internal/httpapi -run 'AuditVerifyEndpoint|AuditAnchorEndpoint|PermissionMatrix' -v
go -C apps/control-plane test ./internal/store -run AuditAnchor -v
```
