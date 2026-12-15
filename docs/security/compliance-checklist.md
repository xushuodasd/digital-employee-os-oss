# G 端合规清单（内部基线）

> 版本：v1.9（文档同步，2026-11-27）
> 性质：**内部实现状态清单**，用于部署前自查与对外如实说明。
> 重要：本清单**不构成**等保、密评、信创、生成式 AI 备案、算法备案或第三方渗透测试结论；不得对外宣称已通过上述认证。

## 1. 使用规则

- 对外材料只能引用“已实现 / 部分实现 / 未实现”，不得写成“已通过认证”。
- 每次发布前更新本清单，并附对应测试、配置或文档证据。
- G 端项目的责任边界、数据分类分级、日志留存期限、供应链审查由项目合同与安全评审确定；本文只描述产品已具备的技术能力。

## 2. 能力状态

| 能力 | 状态 | 已实现内容 | 证据 | 边界与缺口 |
| --- | --- | --- | --- | --- |
| 离线模式 | 已实现（配置级） | AI 网关 `offline: true` 时，配置校验只允许 `localhost` 或私有 IP（loopback、RFC1918、IPv6 ULA、link-local）的 OpenAI 兼容上游；billing 控制面地址同样限制；响应头 `X-Deos-Offline: true`，元数据 `deos.offline` | `TestParseOfflineMode`、`TestOfflinePrivateUpstreamHTTP` | 静态配置校验，不替代网络隔离/防火墙；不解析域名，避免 DNS 依赖；宿主机其他出网仍需自行封禁 |
| 私有模型适配 | 已实现（OpenAI 兼容） | `upstreams[].kind=openai` + `base_url` 指向内网 vLLM/TGI/Ollama 等 OpenAI 兼容端点；示例 [`gateway.offline.example.json`](../../apps/ai-gateway/config/gateway.offline.example.json) | `TestOfflinePrivateUpstreamHTTP`（127.0.0.1 模拟私有上游） | 仅支持 chat completions；不支持供应商私有协议、embedding/rerank；模型许可证、数据留存与输出质量需项目侧评审 |
| 输出水印 | 已实现（明水印） | `watermark.enabled/text/inject_content`；元数据 `deos.watermark`、响应头 `X-Deos-Watermark: enabled`；`inject_content` 开启时非流式追加 `\n\n<text>`，流式在 `event: deos` 前追加水印 chunk | `TestParseWatermark`、`TestWatermarkHTTP`、`TestWatermarkMetadataOnlyHTTP` | 明水印可被客户端移除或改写；不是密码学水印/隐写，不能用于强溯源；生成式 AI 内容标识的法定要求需另行办理 |
| 三员角色 | 已实现（RBAC + 互斥） | `sysadmin` 负责应用安装/卸载/授权；`secadmin` 负责计费写与对账；`auditadmin` 负责审计与对账读取；登录与 `bootstrap` 强制三员互斥（403 `ROLE_CONFLICT`） | `TestPermissionMatrix`（8 个内置角色）、`TestThreeAdminSeparation`、`TestLoginRejectsConflictingAdminRoles`、bootstrap 集成测试、[权限矩阵](permission-matrix.md) | 无独立安全策略管理面；`owner`/`admin` 仍为超级管理员 |
| 审批治理 | 已实现（禁止自批 + 可配置双人复核） | 申请人不能决策自己的审批（403 `SELF_APPROVAL_FORBIDDEN`）；内置 `contract`/`payment`/`data_export` 强制 `mode=all` 且至少两名非申请人审批人；租户可通过 `approval-policies` API/审批中心策略界面开启/关闭高风险类型并配置 2–10 名审批人；高风险审批禁止 `owner`/`admin` 越权代审 | `TestApprovalFlow`、`TestPostgresApprovalFlow`、`TestValidateApprovalPolicy`、`TestMemoryHighRiskApprovalPolicy`、`TestTenantApprovalPolicyAPI`、`TestPostgresApprovalPolicyOverride`、[高风险审批](high-risk-approvals.md) | 仅按审批类型判定，不按金额或数据量动态判定；人数上限 10；不保证审批人岗位独立性 |
| 租户隔离 | 已实现 | JWT `org` + 路径 `orgId` 校验 + Postgres RLS + 存储层 `org_id` 过滤 | `TestPermissionMatrix`、Postgres RLS 集成测试、`TestPostgresDAST` | 依赖数据库 RLS 正确启用；跨租户文件/对象存储尚未接入 |
| 审计与追溯 | 部分实现（哈希链 + 锚点导出） | 控制面审计日志、AI 网关 trace/token/成本/安全元数据、审批事件、安装/授权/计费操作留痕；`audit_log` 按租户建立 SHA-256 哈希链，`GET /audit/verify` 校验并返回 `headHash/brokenId`；`GET /audit/anchor` 与账户菜单可导出链头锚点供外部留存 | 审计查询测试、`TestMemoryAuditHashChain`、`TestPostgresAuditHashChain`、`TestAuditVerifyEndpoint`、`TestAuditAnchorEndpoint`、[审计完整性](audit-integrity.md) | 非 WORM；有数据库权限者可重算整链；删除最后一条不检测；锚点需部署侧接入外部 WORM/SIEM 定期拉取，产品不自动外送 |
| 传输与密钥 | 部分实现 | 生产由反向代理终止 TLS；JWT HS256 15 分钟；服务间按边界拆分内部令牌（`GATEWAY_INTERNAL_TOKEN`/`NODE_AGENT_TOKEN`，可回退 `INTERNAL_API_TOKEN`）；网关官方模型供应商密钥可选用 Vault Transit，其余密钥为环境变量注入；PII 脱敏；密钥扫描 | `scripts/scan-secrets.mjs`、CI security job | 无 mTLS、OIDC、KMS/HSM；仅网关官方模型凭据支持 Vault Transit；无证书自动轮换；密钥轮换流程需运维补齐 |
| 内容安全与 Prompt 注入 | 部分实现 | 输入/输出关键词拦截、PII 脱敏、user 消息字面量 Prompt 注入检测（block/monitor）；M9.2 起工具调用由控制面注册表收口（低危自动执行、高危需发起人批准并落审计） | 38 例评测、`TestPromptInjectionEval`、HTTP block/monitor 测试、`TestChatForwardsToolsAndReturnsToolCalls`、`TestCopilotHighRiskToolRequiresApproval` | 字面量规则可被改写/编码/跨轮次绕过；无语义分类器、无模型级红队评测；工具参数无严格 Schema 与配额 |
| 依赖与供应链 | 部分实现（M6.11 增强） | npm audit 0；govulncheck 0；gosec high/high 0；gitleaks 8.30.1 与自研密钥扫描 0；Trivy 0.76.2 config 0；CycloneDX SBOM（343 组件）+ SHA-256 | `npm run security`、[供应链基线](supply-chain.md) | SBOM 未签名；未接入 Snyk 等商业扫描；上游基础镜像仍需定期复查 |
| 镜像安全 | 部分实现（M6.11 增强） | agentd scratch 镜像仅含静态 Go 二进制；govulncheck binary 0；Trivy image（vuln+secret，HIGH/CRITICAL）0；`User=65532:65532`；生产 Postgres、应用服务和 Web 镜像通过 Trivy 门禁后按摘要晋级；上游 Postgres 漏洞以报告模式跟踪 | `scripts/scan-image-binary.sh`、`npm run security:base-images`、CI `image`、`production-images`、`base-images`、[供应链基线](supply-chain.md) | 镜像未签名/未做仓库准入；加固镜像依赖外部源码构建；Trivy DB 依赖外部镜像源 |
| 内部 DAST/SAST | 已完成（内部） | SQLi/XSS/路径穿越/JNDI、超大 body、JWT 算法/密钥绕过、跨租户、审计边界、钱包不变量 | `TestPostgresDAST`、[M6.3–M6.6 报告](security-test-report.md) | **不是第三方渗透测试**；不能代表不存在漏洞 |
| 第三方渗透测试 | 未完成 | — | — | 上线/试点前需外部机构执行并闭环问题 |
| 等保 / 密评 / 信创 | 未申请 | — | — | 需项目侧立项、测评与整改；产品不宣称已通过 |
| 生成式 AI 备案 / 内容标识 | 未办理 | 水印/审计为技术基线 | — | 需法务与合规按属地要求办理 |

## 3. 离线部署检查清单

部署前逐项确认：

1. AI 网关配置 `offline: true`，所有 `kind=openai` 的 `base_url` 为 `localhost` 或私有 IP；billing 的 `control_plane_url` 同样为内网地址。
2. 模型端点采用 OpenAI 兼容接口（`/v1/chat/completions`），API Key 通过环境变量注入，不写入配置文件或镜像。
3. 宿主/容器网络默认拒绝出网，仅放行控制面、模型端点、数据库与对象存储的必要端口；DNS 可关闭。
4. 启用 `watermark`；对外输出要求带标识时设置 `inject_content: true`。
5. 按三员拆分账号：`sysadmin`（应用/授权）、`secadmin`（计费/预算）、`auditadmin`（审计/对账）；三者不授予同一用户。
6. 保留 `owner`/`admin` 作为应急管理账号，并纳入审批与审计；试点后按最小权限收缩。
7. 全链路启用 HTTPS（反向代理/网关终止），禁用明文 HTTP；JWT 密钥、内部令牌、数据库口令由密钥管理系统或等效设施托管。
8. 配置审计日志留存、备份加密与恢复演练；确认 Postgres RLS 已启用。
9. 以 `X-Deos-Offline`、`deos.offline`、`deos.watermark` 验证运行态；以 `/readyz` 与模型目录做上线前冒烟。
10. 完成外部渗透测试、等保/密评（如项目要求）与生成式 AI 备案（如适用）后再对外承诺合规状态。

## 4. 未覆盖与上线前必做

- 第三方渗透测试与问题闭环；内部 DAST/SAST 不能替代。
- 等保备案/测评、密评、信创适配（CPU/OS/数据库/中间件）与相应整改。
- 生成式 AI 服务/算法备案、内容标识、数据出境与供应商留存条款的法务评审。
- 镜像与 SBOM 签名、cosign/Sigstore、镜像仓库准入；上游 `postgres:16-alpine` 重建跟踪（部署已使用加固镜像，CI 对加固镜像阻断扫描）。
- OIDC/SSO、刷新令牌撤销、mTLS；审批超时自动升级、三员专属安全策略管理面（高风险类型的租户自定义策略与界面已在 M6.12 提供）。
- 日志 WORM/外部锚定：产品已提供 `headHash` 锚点导出，部署侧仍需定期写入独立 WORM/SIEM 并配置告警；留存期限策略、字段级数据权限与数据分类分级待落地。
- 私有模型的许可证、幻觉评测、领域评测与红队测试；离线环境的补丁/模型更新流程。

## 5. 证据与复现

```bash
# 全量质量门禁（含 Go 四模块、前端、契约、密钥扫描）
./scripts/check.sh

# 依赖/密钥/gitleaks/SAST/SBOM/镜像二进制扫描
npm run security

# 离线、私有模型、水印
cd apps/ai-gateway
GOWORK=off go test ./internal/config ./internal/gateway ./internal/httpapi -run 'Offline|Watermark' -v

# 三员与 8 角色权限矩阵
cd ../control-plane
GOWORK=off go test ./internal/httpapi -run 'PermissionMatrix|ThreeAdmin|Auditor' -v
```

相关文档：[权限矩阵](permission-matrix.md)、[威胁模型](threat-model.md)、[审计完整性](audit-integrity.md)、[高风险审批双人复核](high-risk-approvals.md)、[供应链与镜像二进制扫描](supply-chain.md)、[内部安全测试报告](security-test-report.md)。
