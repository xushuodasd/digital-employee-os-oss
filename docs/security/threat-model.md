# 威胁模型 v1.1

> 版本：v1.1（M6.12，2026-11-25）
> 范围：Shell、控制面、AI 网关、计费账本、node-agent / agentd、标讯采集与容器运行时。
> 说明：本文件描述**当前已实现**的缓解与验证，不代表已通过渗透测试或任何合规认证。

## 1. 资产

- 租户业务数据：标讯、跟进、审批、Deck、商机草稿、报告。
- 身份与凭据：用户 JWT、服务间令牌、模型上游 API Key、连接器凭据。
- AI 资产：提示词、技能清单、模型路由与价格表、评测集。
- 资金资产：钱包余额、预扣/结算流水、预算、上游成本与毛利。
- 审计数据：请求 trace、审批事件、安装/授权/计费操作。
- 运行时：租户容器、镜像、节点容量与宿主资源。

## 2. 信任边界

```text
浏览器 Shell（本地存储 JWT）
   │ HTTP/SSE（开发环境为 HTTP，生产需 HTTPS）
控制面（JWT HS256，org/roles claims）
   │ GATEWAY_INTERNAL_TOKEN / NODE_AGENT_TOKEN（回退 INTERNAL_API_TOKEN；DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS=1 时强制拆分）
AI 网关 ──→ 上游模型（可配置；无密钥时回退 mock；离线模式仅允许 localhost/私有 IP）
   │
node-agent ──→ agentd 容器 / 宿主进程
   │                 │
   │                 └─ cgroup v2 / nerdctl
Postgres（RLS）/ Redis / MinIO / 采集器
```

- 控制面与 AI 网关共享 `JWT_SECRET`；服务间按信任边界使用 `GATEWAY_INTERNAL_TOKEN`（控制面/worker ↔ AI 网关）与 `NODE_AGENT_TOKEN`（控制面/worker ↔ node-agent），未配置时回退共享 `INTERNAL_API_TOKEN`。设置 `DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS=1` 后改为失败关闭：控制面与 cloud-agent worker 要求两个边界令牌均已配置、彼此不同且不同于 `INTERNAL_API_TOKEN`；ai-gateway 要求 `GATEWAY_INTERNAL_TOKEN`，node-agent 要求 `NODE_AGENT_TOKEN`，缺失、重复或与共享令牌相同都会使配置加载失败。默认 `0` 保留既有回退。
- 当前**没有 mTLS、OIDC**；AI 网关的官方模型供应商密钥可选用 Vault Transit 托管，其余密钥（JWT、内部令牌、工作区 AI 主密钥等）仍通过环境变量注入。
- node-agent 通过 nerdctl CLI 管理 OCI 容器，agentd 镜像为 scratch + 非 root。

## 3. STRIDE 与当前缓解

| 类别 | 威胁 | 当前缓解 | 验证 |
| --- | --- | --- | --- |
| Spoofing | 伪造用户/租户/服务 | JWT HS256 15 分钟、issuer 校验、org/roles claims、内部令牌 | auth 单测、权限矩阵 |
| Tampering | 篡改安装/授权/审批/账本/审计 | 幂等键、Schema 校验、账本行锁与条件更新、审批事件留痕、审计哈希链 | 控制面单测、1000 并发计费、审计链校验 |
| Repudiation | 否认操作或 AI 调用 | 请求 trace_id、审计日志、审批事件、`/audit/verify` 链校验 | 审计查询与链校验测试 |
| Information Disclosure | 跨租户读取、日志泄露、提示词泄露 | `requireOrg` + Postgres RLS + agentd 令牌不落盘/不返回 + 快照仅摘要 | 权限矩阵、RLS 集成测试、agentd 单测 |
| Denial of Service | 刷 token、打爆网关、超大文件、容器 fork 炸弹 | 预算/预扣、并发测试、请求体 1MB 限制、cgroup memory/pids/cpu、容器只读根 | 1000 并发、40 容器 OOM、边界单测 |
| Elevation of Privilege | viewer 执行管理员操作、auditor/三员写入、容器逃逸 | 角色矩阵（auditor 与三员业务只读、三员写权限分离）、非 root agentd、只读根、tmpfs、pids.max | 权限矩阵（8 个内置角色）、三员分离测试、容器验收 |

## 4. 关键威胁与现状

### 4.1 跨租户访问

- 现状：JWT `org` 与路径 `orgId` 强制一致；存储层查询带 `org_id`；Postgres RLS 作为第二道防线。
- 验证：`TestPermissionMatrix` 对每个端点校验跨租户 403；RLS 集成测试；Shell 只使用当前租户上下文。
- 缺口：已有内部 HTTP + Postgres DAST；未做第三方渗透测试。

### 4.2 角色越权

- 现状：`owner/admin` 为租户超级管理员；`viewer` 可做业务写入（跟进、审批、Deck）；`auditor` 只读；M6.4 新增三员：`sysadmin` 管应用安装/授权，`secadmin` 管计费写/对账，`auditadmin` 管审计/对账读取，三者均不能写业务；M6.6 在登录与 `bootstrap` 强制三员互斥。
- 验证：`TestPermissionMatrix`（8 个内置角色）、`TestAuditorCannotDecideOrWrite`、`TestThreeAdminSeparation`、`TestLoginRejectsConflictingAdminRoles`、bootstrap 冲突测试。
- 缺口：没有独立安全策略管理面；`owner/admin` 在 MVP 仍等价且权限最大。

### 4.3 计费与余额

- 现状：预扣-结算-释放、幂等 `(org_id, request_id)`、行锁与 `balance >= 0`、三级预算熔断、上游对账。
- 验证：1000 并发预扣/预算测试、余额不为负、账单汇总 = 流水、毛利预警。
- 缺口：真实支付/发票未接入，MVP 为人工充值。

### 4.4 Prompt 注入与内容安全

- 现状：AI 网关输入/输出关键词拦截、PII 脱敏、流式逐 chunk 处理；user 消息增加字面量 Prompt 注入检测，支持 `block`（400 `prompt_injection_blocked`）与 `monitor`（安全元数据 + `X-Deos-Safety` 头）；`tools` 经结构校验后透传上游，工具面由控制面注册表收口（低危自动执行、高危需发起人批准）。
- 验证：38 条中英文注入/正常评测集 0 漏报 0 误报；HTTP block/monitor 测试；`TestChatForwardsToolsAndReturnsToolCalls`、`TestChatRejectsInvalidTools`、`TestCopilotLowRiskToolAutoExecutes`、`TestCopilotHighRiskToolRequiresApproval`；恶意输入控制面测试。
- 缺口：字面量模式可被改写/编码/跨轮次绕过；无语义分类器与模型级注入评测；工具参数无严格 Schema 与配额，跨租户/跨应用工具允许列表待补。

### 4.5 供应链

- 现状：Go 工具链固定 1.27.5；`govulncheck` 对 control-plane/ai-gateway 为 0；`gosec high/high` 为 0；npm audit 0；自研密钥扫描与独立 gitleaks 8.30.1（工作区与完整 Git 历史）均为 0；基础镜像按摘要固定并由 `check:images` 校验；CycloneDX SBOM（npm + Go，343 组件）+ SHA-256 校验和；agentd 静态二进制 `govulncheck -mode=binary` 为 0；Trivy 0.76.2 config 0、agentd 镜像 vuln+secret 扫描 0；自建 `deos/postgres:16-hardened`（Postgres 16.16 + Go 1.27.5 重建的 gosu 1.20）vuln/secret 0，compose 已切换；上游 Postgres 16-alpine 27 条 HIGH/CRITICAL 仅报告模式跟踪；scratch 镜像以非 root（65532）运行。
- 验证：M6.3–M6.11 内部测试报告；[供应链基线](supply-chain.md)；`scripts/security-check.sh`、`scripts/scan-image-binary.sh`、`scripts/scan-base-images.sh`；CI `security`、`image`、`production-images`、`base-images` 作业。
- 缺口：加固镜像的 gosu 源码构建依赖外部网络，离线需内部镜像；镜像与 SBOM 未签名；未做镜像仓库准入。

### 4.6 容器与节点

- 现状：cgroup v2 memory/swap/pids/cpu；agentd scratch 非 root；容器只读根、tmpfs；节点容量与 CPU 准入；OOM/崩溃隔离与节点重启重建。
- 验证：4C8G 40 工作负载、40 容器、OOM、崩溃、恢复；M5 验收脚本。
- 缺口：未显式配置 seccomp/AppArmor；nerdctl CLI 没有 containerd API 的完整语义；镜像未签名/未准入校验；容器级长稳压测未做。

### 4.7 密钥与数据保护

- 现状：仓库 `.env*` 忽略；CI/本地 secret scan；agentd 令牌只从环境变量注入、不写快照；AI 网关 PII 脱敏。
- 缺口：除网关官方模型凭据可选用 Vault Transit 外，其余控制面与服务密钥仍为环境变量；日志字段级脱敏未全面覆盖；备份未加密验证。

### 4.8 G 端离线、私有模型与水印

- 现状：AI 网关 `offline: true` 时，配置校验只允许 `localhost` 或私有 IP（loopback、RFC1918、IPv6 ULA、link-local）的 OpenAI 兼容上游，billing 控制面地址同样限制；私有模型通过 `base_url` 接入，示例见 `apps/ai-gateway/config/gateway.offline.example.json`；响应头 `X-Deos-Offline` 与元数据 `deos.offline`；水印写入 `deos.watermark` 与 `X-Deos-Watermark`，`inject_content` 可选追加到输出。
- 验证：`TestParseOfflineMode`、`TestOfflinePrivateUpstreamHTTP`（127.0.0.1 私有上游）、`TestWatermarkHTTP`、`TestWatermarkMetadataOnlyHTTP`。
- 缺口：配置校验不阻止宿主机/其他进程出网，需配合网络隔离；水印是明水印，可被移除，不能用于强溯源；仅支持 OpenAI 兼容 chat completions；私有模型许可证、数据留存与领域评测未完成。

### 4.9 审批自批与审批人约束

- 现状：内存与 Postgres 存储层均拒绝申请人决策自己的审批（403 `SELF_APPROVAL_FORBIDDEN`）；自动指派审批人时排除申请人，并要求至少存在一名非申请人审批人；申请人的 `CanDecide` 恒为 false；内置 `contract`/`payment`/`data_export` 强制会签且至少两名非申请人审批人，高风险审批不允许管理员越权代审。租户可通过 `approval_policies` 覆盖任意类型的高风险开关与 2–10 名审批人，策略变更写审计，提交草稿时重新校验。
- 验证：`TestApprovalFlow`（含自批拒绝）、`TestPostgresApprovalFlow`、`TestValidateApprovalPolicy`、`TestApprovalPolicyTenantOverride`、`TestMemoryHighRiskApprovalPolicy`、`TestMemoryTenantApprovalPolicyOverride`、`TestTenantApprovalPolicyAPI`、`TestPostgresApprovalPolicyOverride`。
- 缺口：仅按审批类型判定，不按金额/数据量动态判定；人数上限 10，未接入审批超时/升级；双人复核不保证审批人岗位独立性。

### 4.10 审计篡改

- 现状：`audit_log` 按租户建立 `prev_hash`/`entry_hash` SHA-256 哈希链；写入使用事务级 advisory lock 串行化；迁移回填存量记录；`GET /v1/orgs/{orgId}/audit/verify` 重算链并返回 `valid/checked/headHash/brokenId`；`GET /audit/anchor` 与账户菜单提供链头锚点导出。
- 验证：`TestMemoryAuditHashChain`、`TestPostgresAuditHashChain`（正常链与篡改中间记录）、`TestAuditVerifyEndpoint`、`TestAuditAnchorEndpoint`、`TestPostgresAuditAnchor`、`TestPermissionMatrix`。
- 缺口：非 WORM；拥有数据库权限者可重算整条链；删除最后一条记录不会触发校验失败；锚点需部署侧接入外部 WORM/SIEM 定期拉取并告警，产品不自动外送。

### 4.11 应用订阅计费

- 现状：付费应用安装或订阅时，在同一事务内扣减租户钱包并写入 `billing_ledger`（`entry_type=charge`、`app_id`）；余额不足返回 402 且不落安装；有效期内的重复订阅不重复扣费；取消订阅保留当前周期可用，无退款；账本带 `app_id` 可计入应用预算。
- 验证：`TestPostgresAppSubscriptionBilling`、`TestAppSubscriptionAPI`、`TestMemoryAppSubscriptionBilling`、`TestPermissionMatrix`。
- 缺口：无自动续费批处理的高可用调度（当前为命令 + 外部定时器）；退款只退回钱包、不支持原支付渠道退回与发票/税务；订阅不保证岗位级使用限制，仍依赖启动台入口拦截。

### 4.12 平台目录越权

- 现状：新增 `platform` 平台运营角色，仅可访问 `/v1/platform/apps` 与状态切换，并可只读自身平台组织的审计与链校验；租户角色访问平台端点返回 403，平台角色访问其他租户端点因 org 不匹配返回 403；平台组织只安装应用市场，不承载业务数据。下架后未安装租户不可见且无法安装，已安装租户保留可用；状态变更写入平台组织审计链。
- 验证：`TestPermissionMatrix`（8 角色）、`TestPlatformAppStatusAPI`、`TestPostgresPlatformAppStatus`。
- 缺口：平台角色无 MFA/双人复核；平台组织与其他租户共用同一控制面与数据库；未实现应用所有权/发布审核流。

## 5. M6 验证矩阵

| 项目 | 状态 | 证据 |
| --- | --- | --- |
| 角色权限矩阵 | 已完成（8 个内置角色 + 自定义角色） | `permissions_test.go`、`docs/security/permission-matrix.md` |
| 租户隔离 | 已完成（单元 + RLS） | `TestPermissionMatrix`、Postgres RLS 集成测试 |
| 依赖高危/严重漏洞 | 已完成（npm 0） | `npm audit`、锁文件升级 |
| 密钥扫描 | 已完成（自定义基线） | `scripts/scan-secrets.mjs`、CI |
| SBOM | 已完成（npm + Go CycloneDX） | `artifacts/sbom.cdx.json`、CI artifact |
| SAST | 已完成（high/high） | gofmt、go vet、gosec、ESLint；0 high/high |
| DAST | 内部基线完成 | HTTP + 真实 Postgres：SQLi/XSS/穿越/JNDI、body 上限、JWT 绕过、跨租户、钱包不变 |
| 依赖与工具链 | 已完成 | Go 1.27.5、govulncheck 0、npm audit 0、pgx/jwt/x-crypto/x-text 升级 |
| Prompt 注入评测 | 基线完成 | 38 例评测、HTTP block/monitor、工具调用拒绝 |
| 渗透测试 | 未开始（需外部） | 内部报告不等于第三方渗透测试 |
| G 端离线/私有模型/水印/三员 | 已完成（内部基线） | `TestParseOfflineMode`、`TestOfflinePrivateUpstreamHTTP`、`TestWatermarkHTTP`、`TestPermissionMatrix`（8 角色）、`TestThreeAdminSeparation`、[合规清单](compliance-checklist.md) |
| 独立密钥扫描 | 已完成 | gitleaks 8.30.1，工作区与完整历史 0 findings；`.gitleaks.toml`、`.gitleaksignore` |
| SBOM 完整性 | 部分完成 | `artifacts/sbom.cdx.json` + `.sha256`；未签名 |
| 镜像二进制扫描 | 已完成（内部基线） | `scripts/scan-image-binary.sh`、govulncheck binary 0、CI `image` job |
| 三员互斥 | 已完成 | 登录 403 `ROLE_CONFLICT`；bootstrap 拒绝冲突角色；`TestLoginRejectsConflictingAdminRoles` |
| 禁止自批 | 已完成 | `SELF_APPROVAL_FORBIDDEN`；`TestApprovalFlow`、`TestPostgresApprovalFlow` |
| 审计哈希链 | 已完成（非 WORM，支持锚点导出） | `TestMemoryAuditHashChain`、`TestPostgresAuditHashChain`、`/audit/verify`、`/audit/anchor`、[审计完整性](audit-integrity.md) |
| 平台目录上下架 | 已完成（platform 单角色） | `TestPlatformAppStatusAPI`、`TestPostgresPlatformAppStatus`、`TestPermissionMatrix` |
| 应用订阅计费 | 已完成（手动/自动续订、按比例退款） | `TestPostgresAppSubscriptionBilling`、`TestAppSubscriptionAPI`、`TestMemoryAppSubscriptionBilling`、`TestPostgresAppRenewal`、`TestPostgresAppRefund` |
| 高风险审批双人复核 | 已完成（租户可配置） | `TestValidateApprovalPolicy`、`TestMemoryHighRiskApprovalPolicy`、`TestTenantApprovalPolicyAPI`、`TestPostgresApprovalPolicyOverride`、[高风险审批](high-risk-approvals.md) |
| Trivy 配置/镜像扫描 | 已完成（agentd） | Trivy 0.76.2 config 0、image 0；CI image job |
| 外部基础镜像扫描 | 已完成（报告模式） | Redis 0；Postgres 27 条上游 HIGH/CRITICAL，CI base-images job、[供应链基线](supply-chain.md) |
| 加固 Postgres 镜像 | 已完成（阻断模式） | `deos/postgres:16-hardened` vuln/secret 0；生产镜像按摘要拉取；CI `production-images`、`npm run security:base-images` |

## 6. 未决风险

- 无 OIDC、刷新令牌撤销、mTLS；网关官方模型凭据可选用 Vault Transit，其余密钥仍依赖环境变量；生产前必须补齐或由部署环境提供等价能力。
- 默认仍允许只配置 `INTERNAL_API_TOKEN` 并回退到共享令牌；未开启 `DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS=1` 时，单个共享令牌泄露仍可跨所有内部边界。生产应在设置两个拆分令牌后开启该开关。
- Go 工具链必须保持 ≥1.27.5；降级会重新引入标准库公告。模块依赖同样需要持续跑 govulncheck。
- 未做第三方渗透测试；内部 DAST/SAST 通过不代表无漏洞。
- Prompt 注入检测是字面量规则，可被改写、编码、跨轮次或多语言绕过；当前评测集只有 38 条，不代表对未知攻击的覆盖率。
- 禁止自批与高风险双人复核已实现，但高风险类型固定、无租户自定义策略；双人复核不保证岗位独立性。
- 上游模型数据出境与供应商留存条款未完成法务评审。
- 生成式 AI 备案、算法备案、内容标识等合规事项未办理；不对客户承诺已通过任何认证。
- 容器镜像未签名、未做准入校验；部署已使用 0 漏洞的加固 Postgres，但上游 `postgres:16-alpine` 仍有 27 条 HIGH/CRITICAL，上游重建后需复查；加固镜像依赖外部 gosu 源码，离线构建需内部镜像。
- 审计日志为哈希链，但不是 WORM；DB 管理员可重算整链，删除最后一条不检测；产品提供锚点导出，但需部署侧接入外部 WORM/SIEM 与留存策略。
- 内部人员滥用：三员 RBAC 与互斥已实现，但无双人复核；`owner/admin` 仍是超级管理员。
- 离线模式是配置级约束：需在部署侧用网络策略/防火墙封禁出网，否则不能保证数据不出域。
- 水印为明水印，可被客户端移除；不构成密码学溯源或法定内容标识。
- 大模型幻觉导致业务误判：审批与引用溯源可缓解，但不能消除。

## 7. 当前安全要求与验证

- 所有租户 API 必须 JWT + org 匹配 + 角色校验；新端点必须加入权限矩阵测试。
- G 端离线部署必须设置 `offline: true`、私有上游/控制面地址，并在网络层封禁出网；上线前按 [G 端合规清单](compliance-checklist.md) 自查。
- 密钥、Token、连接器凭据不得进入代码库；提交前跑 `node scripts/scan-secrets.mjs`。
- 依赖高危/严重漏洞为 0；`npm run security` 与 CI security job 阻断 high/critical，并执行 govulncheck/gosec/gitleaks/镜像二进制扫描。
- SBOM 必须同时产出 `.sha256`；镜像构建必须断言非 root 运行用户。
- Go 工具链固定 1.27.5；升级依赖后必须重跑 govulncheck 与全量测试。
- 计费与余额不变量必须有并发测试；容器资源限制必须有 cgroup/运行时验收。
- 不夸大：未通过渗透测试、未取得等保/密评/信创认证，对外材料只能描述“已实现的安全基线”。
