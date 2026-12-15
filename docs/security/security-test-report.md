# M6.3–M6.12 / M8.1–M8.2 内部安全测试报告

> 日期：2026-11-25；2026-12-08 复核补充
> 类型：内部安全基线测试（DAST/SAST/依赖/密钥/SBOM/G 端/供应链/治理/审计完整性/审批双人复核/镜像与基础镜像扫描），**不是第三方渗透测试**
> 范围：控制面、AI 网关、Postgres RLS、Shell 输入、node-agent/agentd 运行时、离线/私有模型/水印/三员、供应链与镜像、审批与三员互斥、审计哈希链与锚点、租户高风险审批策略、应用市场评价、升级与订阅计费、外部基础镜像与加固 Postgres
> 结论：内部基线通过；外部渗透测试与合规认证仍未完成，不能对外宣称已通过渗透测试或等保/密评。

## 1. 环境与方法

| 项目 | 内容 |
| --- | --- |
| 代码版本 | 本地 monorepo（M6.3–M6.12 / M8.1） |
| Go | 1.27.5（go.mod `toolchain` 固定） |
| Node | 24 |
| Postgres | 本地 16，app 角色 `deos_app`（RLS 生效） |
| SAST | `gofmt`、`go vet`、`gosec v2.30.0`（high/high）、ESLint |
| 依赖漏洞 | `govulncheck v1.10.0`、`npm audit --audit-level=high` |
| 密钥扫描 | `scripts/scan-secrets.mjs`（高置信模式 + 高熵赋值）、gitleaks v8.30.1（工作区与完整 Git 历史） |
| SBOM | CycloneDX：npm + 4 个 Go 模块，343 个组件；SHA-256 校验和 |
| DAST | HTTP + 真实 Postgres（`TestPostgresDAST`）、AI 网关 HTTP 测试 |
| 镜像扫描 | agentd Linux 静态二进制 + `govulncheck -mode=binary`；Trivy 0.76.2 config + image；外部基础镜像报告模式；scratch 镜像非 root 断言 |
| 运行时 | M5 Linux 4C8G 40 容器、OOM/崩溃/恢复（引用 M5 结果） |

## 2. 结果摘要

| 检查 | 结果 |
| --- | --- |
| 权限矩阵（80 个用例 = 75 个租户侧 + 5 个平台侧，× 8 角色） | 允许/拒绝符合预期；跨租户 403、未认证 401 |
| G 端离线/私有模型 | 公网/DNS/0.0.0.0 上游被配置校验拒绝；127.0.0.1 OpenAI 兼容上游可用 |
| 输出水印 | 非流式/流式均返回 `deos.watermark` 与 `X-Deos-Watermark`；可选内容追加 |
| 三员分离 | sysadmin 可安装不可充值/读审计；secadmin 可充值/对账不可安装/读审计；auditadmin 可审计/对账不可安装/充值 |
| 三员互斥 | 登录与 bootstrap 拒绝同一用户同时持有 sysadmin/secadmin/auditadmin 中任意两个 |
| 禁止自批 | 申请人决策自己的审批返回 403 `SELF_APPROVAL_FORBIDDEN`，审批状态不变 |
| 审计哈希链 | 正常链校验通过；篡改中间记录返回 `valid=false` 与 `brokenId`；租户隔离 |
| 审计校验端点 | `GET /audit/verify` 仅 owner/admin/auditor/auditadmin 与平台组织内的 platform 可访问 |
| 高风险审批双人复核 | `contract`/`payment`/`data_export` 强制会签且至少两名非申请人审批人；管理员越权代审被拒绝 |
| 租户审批策略 | 可按类型开启/关闭高风险并配置 2–10 名审批人；viewer 写策略 403；非法人数 400；关闭 payment 后单审批人可创建；开启 general 后 any 模式 400；提交草稿重新校验 |
| 应用上下架 | 仅 `platform` 可查看全部目录与切换状态；下架后租户列表隐藏、安装 404，已安装租户保留；平台操作写审计 | `TestPlatformAppStatusAPI`、`TestPostgresPlatformAppStatus`、`TestPermissionMatrix` |
| 应用订阅计费 | 订阅扣费与安装同事务；余额不足 402 且不落安装；重复订阅在有效期内不重复扣费；viewer 不可订阅 | `TestPostgresAppSubscriptionBilling`、`TestAppSubscriptionAPI`、`TestPermissionMatrix` |
| 应用市场数据 | 目录详情只读、评价按租户 RLS 隔离、升级需重新声明 scopes；viewer 可评价、auditor 不可写 | `TestPostgresAppMarket`、`TestAppMarketAPI`、`TestPermissionMatrix` |
| 审计锚点导出 | `GET /audit/anchor` 返回链头/记录数/时间/校验路径，与 `/audit/verify` 一致；viewer 403；账户菜单可下载 JSON |
| Postgres DAST | SQLi/XSS/路径穿越/JNDI 无 500、无数据库错误泄露；超大 body 400；alg=none/错误密钥 401；审计 limit 越界 400；钱包余额不变、表数据完整 |
| govulncheck（control-plane / ai-gateway） | 0 vulnerabilities |
| gosec high/high | 0 issues（control-plane 35 文件/7840 行；ai-gateway 10 文件/2232 行） |
| npm audit | 0 high/critical（全量 0） |
| 密钥扫描 | 0 findings（自研与 gitleaks 均为 0） |
| 镜像二进制扫描 | agentd `govulncheck -mode=binary`：0 vulnerabilities；scratch 镜像 `User=65532:65532` 且可执行 |
| Trivy 配置扫描 | `deploy/` HIGH/CRITICAL：0 misconfigurations（`postgres-hardened.Dockerfile` 的 DS-0002 按文件精确豁免，理由见 `.trivyignore.yaml`） |
| Trivy 镜像扫描 | agentd 镜像 vuln+secret HIGH/CRITICAL：0 vulnerabilities / 0 secrets（忽略未修复） |
| 外部基础镜像 | Redis 7-alpine 0；Postgres 16-alpine 27 条上游 HIGH/CRITICAL（报告模式，未阻断） |
| 加固 Postgres 镜像 | `deos/postgres:16-hardened` vuln 0 / secret 0；`postgres --version` 16.16；`gosu postgres id` 为 uid=999；compose 已切换，CI 阻断扫描 |
| SBOM 完整性 | 343 components，SHA-256 `37fa0c133c019949f93d28c37f3bfefbb898fbe649e9146eb571a1b97017b48e` |
| Prompt 注入评测 | 19 注入 + 19 正常，recall/precision 1.00（curated set） |
| 工具调用 | `tools` 非空数组校验通过后透传上游；低危工具自动执行、高危工具待审批 |
| 容器运行时 | 40 容器 P95 581ms、RSS 5.66MB、OOM/崩溃隔离、重启恢复 39 个 18.2s |
| 后台任务 panic 兜底 | 手动员工运行、cloud-agent-worker 两个 worker goroutine、员工调度 tick 经 `internal/safe` recover；单个任务 panic 记录 task、panic 值与堆栈后继续，不再终止进程；未覆盖第三方库内部启动的 goroutine | `internal/safe/safe_test.go` |

## 3. 发现与修复

| ID | 严重度 | 发现 | 修复 |
| --- | --- | --- | --- |
| SEC-01 | 高 | Go 1.24.0 标准库在 2026-11 漏洞库中有 50（control-plane）/41（ai-gateway）条可达漏洞 | 升级并固定 Go 1.26.11；CI 与本地 gates 使用该工具链 |
| SEC-02 | 高 | `golang-jwt/jwt/v5 v5.2.1` 头部解析内存放大（GO-2025-3553） | 升级 v5.2.2 |
| SEC-03 | 高 | `pgx v5.7.2` 3 条可达漏洞 | 升级 v5.13.0 |
| SEC-04 | 中/高 | `x/crypto v0.31.0`、`x/text v0.21.0` 多条公告 | 升级 v0.59.0 / v0.44.0 |
| SEC-05 | 高/严重 | npm 前端依赖 3 high + 2 critical（Vite/Vitest/pptxgenjs/image-size） | M6.1 已升级 Vite 7 / Vitest 4 / plugin-react 5，pptxgenjs 4.0.0 + image-size 2.1.0 override；audit 0 |
| SEC-06 | 中 | 审计 `limit` 可传超大值 | 已有 1–200 校验；DAST 覆盖 0/-1/201/999999 均 400 |
| SEC-07 | 中 | 请求体无上限可导致内存 DoS | 已有 1MB `MaxBytesReader`；DAST 用 2MB body 验证 400 |
| SEC-08 | 中 | JWT 算法混淆/错误密钥 | 验证 alg=none 与错误密钥均 401 |
| SEC-09 | 中 | 审批可自批（单一 owner/admin） | **已修复（M6.6）**：申请人不可决策自己的审批，返回 403 `SELF_APPROVAL_FORBIDDEN`；自动指派要求非申请人审批人 |
| SEC-10 | 中 | Prompt 注入规则可被改写/编码绕过 | 基线检测已上线；语义分类与模型级评测未做 |
| SEC-11 | 高 | agentd 生产 Dockerfile 使用 `golang:1.24-alpine`，构建产物可能重新引入标准库漏洞 | 升级为 `golang:1.26.11-alpine`（支持 `GO_IMAGE` 覆盖），模块 `toolchain go1.26.11` 固定实际编译版本 |
| SEC-12 | 中 | OOM probe 镜像未声明 USER，默认以 root 运行 | 增加 `USER 65532:65532` |
| SEC-13 | 中 | 审计日志无防篡改机制，无法发现中间记录被修改 | **部分修复（M6.7 + 追加式权限）**：按租户 SHA-256 哈希链 + `/audit/verify`；迁移 `0072` 撤销 `deos_app` 对 `audit_log`、`billing_ledger` 的 UPDATE/DELETE；仍非 WORM，数据库所有者可重算整链 |
| SEC-14 | 中 | 高风险动作缺少强制双人复核，管理员可一次代审全部步骤 | **已修复（M6.8）**：`contract`/`payment`/`data_export` 强制 `mode=all` 且至少两名非申请人审批人；高风险审批禁止管理员越权代审 |
| SEC-15 | 高 | 官方 Postgres 基础镜像内嵌 gosu 使用 Go 1.24.6，26 条可达标准库 CVE；升级 Postgres 小版本无法消除 | **已修复（M6.11）**：自建 `deos/postgres:16-hardened`，用 Go 1.26.11 重建 gosu 1.20；Trivy vuln/secret 0；compose 切换，CI 与 `security:base-images` 对加固镜像阻断扫描 |

## 4. 仍存在的风险

- **未做第三方渗透测试**；本报告只是内部测试，不满足 M6 “渗透测试报告完成”的对外含义。
- 无 OIDC、刷新令牌撤销、mTLS；网关官方模型凭据可选用 Vault Transit，其余生产密钥仍为环境变量。
- Trivy 已覆盖 agentd 与加固 Postgres 镜像、deploy 配置；部署已切换到 0 漏洞的 `deos/postgres:16-hardened`，上游 `postgres:16-alpine` 的 27 条 HIGH/CRITICAL 仅作报告跟踪；加固镜像依赖外部 gosu 源码构建；镜像与 SBOM 未签名。
- Prompt 注入为字面量规则，存在改写/编码/跨轮次绕过；M9.2 起工具调用由控制面注册表收口（低危自动执行、高危待审批），但尚无按工具的参数 Schema 与配额限制。
- 工作区文件与协作产物支持上传（单次 32 MiB 上限），个人工作区可发起租户可控的网页抓取（`/web/fetch`，经 `netguard` 拒绝内网、回环、链路本地与云元数据地址，并按用户和工作区限流）；尚未接入病毒扫描、内容级 DLP 或外部 URL 信誉服务。
- 内部服务令牌支持按信任边界拆分：`GATEWAY_INTERNAL_TOKEN` 用于控制面/worker 与 AI 网关，`NODE_AGENT_TOKEN` 用于控制面/worker 与节点；未配置时回退共享 `INTERNAL_API_TOKEN`。设置 `DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS=1` 后改为失败关闭：边界令牌缺失、彼此相同或等于共享令牌时，相关服务拒绝启动。默认仍保留回退，生产应在配置两个拆分令牌后开启并按[令牌边界手册](../runbooks/internal-token-boundaries.md)轮换，否则一个边界泄露后仍可能冒充另一个边界。
- 生产 Web 入口由 Caddy 对 HTML 与 API 响应统一下发 CSP（`default-src 'self'`、`script-src 'self'`、`object-src 'none'`、`base-uri 'self'`、`frame-ancestors 'none'`，样式与 blob 媒体按前端能力放行）；未做真实浏览器矩阵与第三方嵌入回归。会话 JWT 仍保存在 localStorage，同源 XSS 仍可读取，尚未迁移 HttpOnly Cookie。
- 禁止自批已实现；高风险类型 `contract`/`payment`/`data_export` 强制双人复核，M6.12 起租户可通过审批策略开启/关闭高风险类型并配置 2–10 名审批人，但双人复核不保证岗位独立性。
- 审计为哈希链而非 WORM：应用角色对 `audit_log`、`billing_ledger` 只有 INSERT/SELECT，迁移 `0072` 撤销了 UPDATE/DELETE，但数据库所有者或超级用户仍可重算整链与删除记录；删除最后一条不会检测；已提供锚点导出，但需部署侧接入外部 WORM/SIEM 定期拉取。
- 个人访问令牌在账号停用或密码变更时由数据库触发器撤销，解析令牌时再次要求账号为 `active`；已签发令牌在到期或主动撤销前仍可能被使用，泄露后应尽快撤销。
- 控制面启动时校验应用连接角色：超级用户、`BYPASSRLS` 或拥有租户关键表的连接会拒绝启动。迁移与员工调度仍需所有者连接，运维需确保这些高权限连接不与对外服务的应用连接共用。
- 离线模式为配置级约束，需配合网络隔离；水印为明水印，不能用于强溯源。

## 5. M6.4–M6.10 G 端、治理、审计、审批与供应链验证

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 离线配置校验 | 公网 URL、非 IP 主机名、公网 IP、`0.0.0.0` 均被拒绝；localhost/127.0.0.1/RFC1918/`::1` 通过；离线时 billing 控制面地址同样受限 | `TestParseOfflineMode` |
| 私有模型适配 | 以 `127.0.0.1` httptest 模拟 OpenAI 兼容上游，验证鉴权头、`/v1/chat/completions` 路径、响应映射与 `X-Deos-Upstream` | `TestOfflinePrivateUpstreamHTTP` |
| 输出水印 | 非流式追加 `\n\nAI生成`；流式在水印 chunk 后再发送 `event: deos`；仅元数据模式不修改内容；`X-Deos-Watermark`/`deos.watermark` 均存在 | `TestWatermarkHTTP`、`TestWatermarkMetadataOnlyHTTP` |
| 三员角色 | 8 角色 × 80 个用例（75 租户侧 + 5 平台侧）；三员管理能力分离且均不能写业务 | `TestPermissionMatrix`、`TestThreeAdminSeparation` |
| 数据库迁移 | `0009_three_admin_roles.sql` 注册 sysadmin/secadmin/auditadmin；登录与 bootstrap 强制互斥 | 迁移文件、权限矩阵文档 |

### 5.1 M6.5 供应链与镜像二进制

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 独立密钥扫描 | gitleaks 8.30.1 对业务代码与完整 Git 历史均为 0 findings；历史测试幂等键误报记录在 `.gitleaksignore`；二进制 SHA-256 校验通过；允许列表仅排除 `.tools/`、`node_modules/` 与构建/测试产物 | `.gitleaks.toml`、`.gitleaksignore`、`scripts/install-security-tools.sh`、`artifacts/gitleaks.json`、`artifacts/gitleaks-history.json` |
| SBOM 完整性 | 343 components；同时生成 `artifacts/sbom.cdx.json.sha256` | `scripts/generate-sbom.mjs` |
| 镜像二进制扫描 | agentd Linux amd64 静态二进制 `govulncheck -mode=binary` 0 vulnerabilities | `scripts/scan-image-binary.sh`、`artifacts/govulncheck-image.txt` |
| 镜像运行身份 | 在 Linux arm64 验收节点构建 scratch 镜像成功；`User=65532:65532`；`/agentd -h` 可执行 | nerdctl 构建记录、CI `image` job |
| 基础镜像修复 | agentd 生产 Dockerfile 升级到 `golang:1.26.11-alpine`；OOM probe 增加非 root USER | `deploy/images/*.Dockerfile` |

### 5.2 M6.6 审批与三员治理

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 三员互斥 | `domain.AdminRoleConflict` 覆盖单角色/重复/冲突；登录返回 403 `ROLE_CONFLICT`；bootstrap 拒绝追加冲突角色 | `roles_test.go`、`TestLoginRejectsConflictingAdminRoles`、`TestRunPostgresRejectsConflictingAdminRoles` |
| 禁止自批 | 内存与 Postgres 存储层均返回 `ErrSelfApproval`，HTTP 映射 403 `SELF_APPROVAL_FORBIDDEN`；申请人 `CanDecide=false` | `TestApprovalFlow`、`TestPostgresApprovalFlow` |
| 审批人约束 | 自动指派必须存在非申请人审批人；显式审批人列表也要求至少一名非申请人；否则创建返回 400 | `resolveApprovers`、HTTP 测试 |

### 5.3 M6.7 审计完整性

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 哈希链写入 | 内存与 Postgres 均按租户链化；Postgres 使用事务级 advisory lock，迁移 `0010` 回填存量记录 | `domain.AuditHash`、`0010_audit_hash_chain.sql` |
| 正常链校验 | `VerifyAudit` 返回 `valid=true`、`checked>0`、`headHash`；空租户返回空有效链 | `TestMemoryAuditHashChain`、`TestPostgresAuditHashChain`、`TestMemoryAuditTenantIsolation` |
| 篡改检测 | 修改中间审计记录后返回 `valid=false` 与正确 `brokenId` | 内存与 Postgres 测试 |
| HTTP 端点 | `GET /v1/orgs/{orgId}/audit/verify` 返回校验结果；权限矩阵 80 个用例 × 8 角色 | `TestAuditVerifyEndpoint`、`TestPermissionMatrix` |
| 合同 | OpenAPI 0.9.0 增加审计链字段（0.10.0 增加应用市场）与 `/audit/verify` | `control-plane.v1.yaml` |

### 5.4 M6.8 高风险审批双人复核

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 策略 | `contract`/`payment`/`data_export` 必须 `mode=all` 且至少 2 名非申请人审批人 | `domain.ValidateApprovalPolicy`、`TestValidateApprovalPolicy` |
| 创建拦截 | any 模式、单审批人返回 400；存储层再次校验防止绕过 HTTP | `TestHighRiskApprovalPolicy`、`TestMemoryHighRiskApprovalPolicy` |
| 决策约束 | 高风险审批拒绝未指派管理员越权代审；仅被指派审批人可决策；申请人始终不可决策 | `TestMemoryHighRiskApprovalPolicy` |
| 展示 | 高风险审批不向申请人与未指派管理员展示 `CanDecide` | `decorateApproval` |

### 5.5 M6.9 Trivy 配置与镜像扫描

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 工具安装 | Trivy 0.76.2 按 checksums 校验安装；gitleaks 8.30.1 同步固定 | `scripts/install-security-tools.sh` |
| 配置扫描 | `deploy/` 三个 Dockerfile HIGH/CRITICAL 0 misconfigurations | `artifacts/trivy-config.json`、`npm run security` |
| 镜像扫描 | agentd 镜像 tar vuln+secret 0（HIGH/CRITICAL，忽略未修复） | `scripts/scan-image-binary.sh`、Trivy image 报告 |
| CI | `image` job 构建 scratch 镜像、断言非 root，并用 `aquasecurity/trivy-action` 扫描 | `.github/workflows/ci.yml` |

### 5.6 M6.10 外部基础镜像扫描

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| Postgres 16-alpine | 27 条 HIGH/CRITICAL（26 条 gosu Go 1.24.6 stdlib、1 条 libxml2 2.13.9-r2），报告模式 | `npm run security:base-images`、`artifacts/trivy-base-postgres-16-alpine.json` |
| Redis 7-alpine | 0 条 HIGH/CRITICAL | `artifacts/trivy-base-redis-7-alpine.json` |
| CI | `base-images` job 对两镜像做报告式 Trivy 扫描并上传 SARIF | `.github/workflows/ci.yml` |

### 5.7 M6.12 租户审批策略与审计锚点

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 默认策略 | 内置 contract/payment/data_export 高风险、至少 2 名非申请人审批人 | `TestValidateApprovalPolicy`、`TestMergeApprovalPolicies` |
| 租户覆盖 | 可开启任意类型、配置 2–10 人、关闭内置高风险；非法配置 400 | `TestTenantApprovalPolicyAPI`、`TestMemoryTenantApprovalPolicyOverride` |
| 强制执行 | 关闭 payment 后单审批人可创建；开启 general 后 any 模式/单审批人 400；提交草稿按新策略复核 | `TestTenantApprovalPolicyAPI`、`TestPostgresApprovalPolicyOverride` |
| 权限 | 策略读取全角色；写入仅 owner/admin；viewer 403 | `TestPermissionMatrix`、`TestTenantApprovalPolicyAPI` |
| 审计锚点 | `/audit/anchor` 与 `/audit/verify` 的 headHash/记录数一致；viewer 403 | `TestAuditAnchorEndpoint`、`TestPostgresAuditAnchor`、`TestMemoryAuditAnchor` |

### 5.8 M8.1 应用市场

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 目录与详情 | 应用卖点、权限、数据访问、SLA、定价/试用、版本与评价统一返回；隐藏应用仅已安装租户可见 | `TestAppMarketAPI`、`TestPostgresAppMarket` |
| 评价隔离 | `app_reviews` 按 `org_id` 启用 RLS；同一用户重复评价执行更新；1–5 星与 500 字校验 | `TestPostgresAppMarket`、`TestValidateAppReview` |
| 角色控制 | 详情全角色可读；评价 owner/admin/viewer；升级 owner/admin/sysadmin；auditor 与三员不可写业务 | `TestPermissionMatrix` |
| 升级与重新授权 | 安装旧版本可升级到最新版本；升级显式传入 scopes，超出应用权限返回 400；重复升级 409 | `TestAppMarketAPI`、`TestPostgresAppMarket` |
| 试用 | trial 应用安装写入 `plan` 与 `trial_ends_at`，详情展示到期时间 | `TestPostgresAppMarket`、`TestMemoryAppDetailReviewAndUpgrade` |

### 5.9 M8.2 应用订阅计费

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 扣费原子性 | 安装付费应用时在同一事务内扣减钱包、写订阅字段与账本；失败整体回滚 | `TestPostgresAppSubscriptionBilling` |
| 余额不足 | 返回 402，应用不落库、钱包不变 | `TestAppSubscriptionAPI` |
| 重复订阅 | 有效期内的重复订阅不重复扣费；取消后从原周期结束时间续订 | `TestMemoryAppSubscriptionBilling`、`TestPostgresAppSubscriptionBilling` |
| 试用与取消 | 试用安装不扣费；取消订阅保留当前周期可用，不退款 | `TestPostgresAppSubscriptionBilling` |
| 权限 | 订阅 owner/admin/secadmin；取消与退款 owner/admin；viewer 403 | `TestPermissionMatrix` |

### 5.10 M8.3 平台目录上下架

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 角色隔离 | `platform` 仅能访问 `/v1/platform/**` 与自身平台组织审计只读；租户角色访问平台端点 403，平台角色访问其他租户端点 403 | `TestPermissionMatrix`、`TestPlatformAppStatusAPI` |
| 下架效果 | 租户目录隐藏该应用，安装与详情（未安装）返回 404；升级被阻止 | `TestPostgresPlatformAppStatus`、`TestMemoryPlatformAppStatus` |
| 已安装租户 | 目录仍展示已安装应用，启动台与程序坞可用 | `ListApps` 查询条件、`TestMemoryPlatformAppStatus` |
| 审计 | 状态变更写入平台组织审计哈希链 | `TestPostgresPlatformAppStatus` |
| UI | 应用市场“平台管理”视图支持下架/重新上架与影响说明 | E2E `platform operator hides and restores an app` |

### 5.11 M8.4 自动续费与按比例退款

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 自动续费 | 到期且余额充足时续费 30 天并写 `charge` 账本；重复运行不重复扣费；余额不足或试用到期标记 `expired` | `TestPostgresAppRenewal` |
| 扣费一致性 | 续费在单事务内锁定安装行、扣钱包、写账本与审计；并发批处理通过行锁幂等 | `app_renewal.go`、`TestPostgresAppRenewal` |
| 退款 | 按当前周期剩余秒数比例退款，写 `refund` 账本并立即结束订阅；重复退款 409，试用退款 400 | `TestPostgresAppRefund`、`TestMemoryAppRefund`、`TestAppSubscriptionAPI` |
| 批处理权限 | 续费命令要求表所有者连接（绕过 RLS 做跨租户批处理），不接受租户 JWT | `cmd/renewals` |
| UI | 应用市场展示“将于 X 自动续费”与“退款并结束” | 手动验收 |

## 6. 复现命令

历史结果仍按原来的环境解读。真实数据库回归使用 [Postgres 集成验证](../development.md#postgres-集成验证) 的临时实例。

```bash
# 依赖/密钥/SAST/SBOM（npm audit + scan-secrets + govulncheck + gosec + CycloneDX）
npm run security

# 全量质量门禁
npm run check:full

# 真实 Postgres 内部安全回归
go -C apps/control-plane run ./cmd/test-postgres ./internal/httpapi -run TestPostgresDAST -v

# Prompt 注入评测
cd apps/ai-gateway
GOWORK=off go test ./internal/safety -run TestPromptInjectionEval -v

# 离线/私有模型/水印
GOWORK=off go test ./internal/config ./internal/httpapi -run 'Offline|Watermark' -v

# 三员与 8 角色权限矩阵
cd ../control-plane
GOWORK=off go test ./internal/httpapi -run 'PermissionMatrix|ThreeAdmin|Auditor|ApprovalFlow|LoginRejectsConflicting|AuditVerifyEndpoint|TenantApprovalPolicyAPI|AuditAnchorEndpoint' -v
GOWORK=off go test ./internal/domain -run 'TestAdminRoleConflict|TestAuditHashDeterministic|ApprovalPolicy|TestMergeApprovalPolicies' -v
GOWORK=off go test ./internal/store -run 'AuditHashChain|AuditTenantIsolation|HighRiskApprovalPolicy|TenantApprovalPolicy|AuditAnchor' -v
GOWORK=off go test ./internal/httpapi -run 'HighRiskApprovalPolicy' -v

# 独立密钥扫描
bash scripts/install-security-tools.sh
.tools/security/gitleaks detect --no-git --redact --max-target-megabytes 2 \
  --config .gitleaks.toml --report-format json \
  --report-path artifacts/gitleaks.json --exit-code 1

# 镜像二进制扫描（构建 Linux agentd + govulncheck binary + Trivy 镜像 tar）
bash scripts/scan-image-binary.sh

# Trivy 配置扫描
TRIVY_CACHE_DIR="$PWD/.tools/trivy-cache" \
  .tools/security/trivy config --quiet --skip-check-update \
  --ignorefile "$PWD/.trivyignore.yaml" \
  --severity HIGH,CRITICAL --exit-code 1 deploy/

# 加固 Postgres 构建与验证
docker build -f deploy/images/postgres-hardened.Dockerfile -t deos/postgres:16-hardened deploy/images
docker run --rm --entrypoint postgres deos/postgres:16-hardened --version
docker run --rm --entrypoint gosu deos/postgres:16-hardened postgres id

# 基础镜像扫描：*-hardened 阻断，其余外部镜像报告模式
npm run security:base-images
```

## 7. 结论

M6.3–M6.12 的内部安全基线可验证：依赖漏洞 0、SAST 0 high/high、自研与 gitleaks 密钥扫描 0、权限/租户/输入 DAST 通过、SBOM 可生成且带 SHA-256 校验和；G 端离线配置校验、私有模型 HTTP 适配、输出水印与三员权限分离均有自动化测试；agentd 最终镜像通过 govulncheck binary 与 Trivy image（vuln+secret）扫描，镜像以非 root 运行；Trivy config 对 deploy 配置为 0；外部基础镜像已做报告式扫描（Redis 0，Postgres 27 条上游 HIGH/CRITICAL 待镜像重建），自建加固 Postgres 镜像为 0 漏洞并已接入 compose 与 CI 阻断门禁；登录与 bootstrap 强制三员互斥，申请人无法决策自己的审批；审计日志按租户哈希链化，可通过 `/audit/verify` 发现中间记录篡改；`contract`/`payment`/`data_export` 默认强制双人复核且禁止管理员越权代审，租户可按类型覆盖高风险策略；审计锚点可导出供外部留存。该结论不等于通过渗透测试或合规认证；外部渗透测试、镜像与 SBOM 签名、上游基础镜像复查、外部 WORM/SIEM 自动拉取与等保/密评/信创适配仍需在项目交付前完成。合规状态见 [G 端合规清单](compliance-checklist.md)，审计边界见 [审计完整性](audit-integrity.md)，审批策略见 [高风险审批](high-risk-approvals.md)，工具范围见 [供应链基线](supply-chain.md)。
