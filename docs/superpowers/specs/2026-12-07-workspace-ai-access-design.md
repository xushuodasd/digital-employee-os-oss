# 工作区与个人应用的 AI 接入设计

日期：2026-12-07
状态：待评审

## 背景

用户让巡星生成「AI 写计划」类应用，结果得到的是只能手工录入的记录型应用，完全没有调用 AI。排查确认不是模型本身的问题，而是平台没有把 AI 能力交付给容器：

- 模型凭据只加密保存在 AI 网关；工作区容器启动时没有任何模型相关的环境变量。
- 巡星引擎的模型调用由控制面回传模型帧完成，只代表控制面身份，不代表容器或生成的应用。
- 个人程序容器只有 `QY_APP_PORT` / `QY_DATA_DIR`，网络完全隔离，没有 AI 代理端点。
- 个人程序的构建提示明确写着「禁止程序联网、外部资源」，模型只能写本地标准库应用。
- 没有用户可管理的 API 密钥，也没有 BYOK 存储或接口。

## 目标

1. 每个个人工作区获得一个可吊销、可限额的 AI 访问令牌，容器启动时通过环境变量注入。
2. 巡星生成的应用可以用 OpenAI 兼容方式调用平台模型，不需要应用自己持有上游供应商 key。
3. 用户在门户看到密钥列表、已用、限额、状态、过期时间，可以创建、轮换、吊销。
4. 用户自带供应商 key（BYOK）由平台托管，容器不接触上游 key。
5. 每次调用可归属到组织、用户、工作区和应用，并计入现有积分和用量统计。

## 非目标

- 不把 OpenAI、Anthropic、SiliconFlow 等上游 key 直接下发到容器。
- 不允许个人程序访问平台 AI 代理以外的外部网络。
- 不在本期修改积分定价或账单模型；沿用现有网关计费。
- 不在本期支持团队共享工作区的多人计费；先覆盖个人工作区。

## 现状与约束

- [auth.go:85](../../../apps/control-plane/internal/auth/auth.go) 控制面用 `JWT_SECRET` 签发 HS256 JWT；[auth.go:15](../../../apps/ai-gateway/internal/auth/auth.go) 网关用同一密钥验证，claims 含 `org`、`sub`、`roles`，要求 `exp`。
- [reconcile.go:405](../../../apps/control-plane/internal/workspace/reconcile.go) 工作区 `WorkloadSpec` 支持 `Env`，但当前没有注入；[reconcile.go:442](../../../apps/control-plane/internal/workspace/reconcile.go) 的 `sameWorkloadProfile` 不比较 `Env`。
- [runtime.go:168](../../../apps/control-plane/internal/programapp/runtime.go) 个人程序容器只有 `QY_APP_PORT`、`QY_DATA_DIR`，`NetworkPolicy` 为 `isolated`；[runtime.go:235](../../../apps/control-plane/internal/programapp/runtime.go) 的 `sameProgramWorkload` 用 `DeepEqual` 比较 `Env`。
- [spec.go:266](../../../apps/node-agent/internal/runtime/spec.go) 的 `isolated-program` 安全配置要求 `Egress` 必须为空。
- [personal_program.go:231](../../../apps/control-plane/internal/cloudagent/dialog/personal_program.go) 构建提示要求「Python 3 标准库、禁止第三方依赖、程序联网、外部资源」。
- [workspace_web.go:32](../../../apps/control-plane/internal/httpapi/workspace_web.go) 是程序 CSP，[workspace_web.go:588](../../../apps/control-plane/internal/httpapi/workspace_web.go) 是程序响应代理；Cookie 绑定程序主机。
- [netpolicy.go:358](../../../apps/node-agent/internal/runtime/netpolicy.go) 隔离网络的出网按 CIDR 和端口逐条放行，未放行的流量 DROP；CNI 没有 DNS，出网规则只认 CIDR。
- [0003-multi-tenancy.md](../../adr/0003-multi-tenancy.md) 要求新表带 `org_id` 和 RLS，并写明每租户信封加密；当前控制面没有实现 KMS，[official_models.go:155](../../../apps/ai-gateway/internal/config/official_models.go) 使用部署主密钥的 AES-256-GCM。
- PAT 已有可复用的哈希令牌解析模式：[0019_desktop_collaboration.sql:100](../../../apps/control-plane/migrations/0019_desktop_collaboration.sql) 的 `deos_resolve_pat` 用 `SECURITY DEFINER` 在租户上下文之外按哈希解析并更新 `last_used_at`。
- 现有个人应用构建在配置了程序运行时时统一走 Linux 程序路径；未配置时退回声明式记录型应用。这意味着 AI 应用必须有程序运行时。

## 方案比较

- **A. 工作区令牌 + 控制面 AI 代理（采用）**：容器只拿到平台签发的 `dwk_` 令牌；代理负责鉴权、配额、归属和计费；上游 key 永不出控制面。
- **B. 仅 BYOK**：用户自己填写供应商 key，平台只做存储和代调。灵活，但默认体验要求用户先有供应商账号；不能解决「开箱即用」。
- **C. key 直传容器**：最接近部分官方 WebOS 的做法，实现最简单，但 key 会进入生成代码、日志和数据卷，泄露面最大。

选择 A，BYOK 作为 A 的补充：默认走平台模型和积分，用户配置了供应商 key 时由代理优先使用 BYOK。

## 关键决策

1. **程序容器出网**：放宽 `isolated-program` 的不变量，但只允许一条与节点配置 `PROGRAM_AI_EGRESS` 完全一致的 IPv4 `/32` + 精确 TCP 端口出网规则；禁止 any、网段和额外端口。节点未配置该地址时继续拒绝一切出网。node-agent 新增 `programAIEgress` 能力位，控制面只在能力位为真时给程序注入 AI 环境；旧节点不启用程序 AI，并给出明确提示。按「先升级 node-agent」发布。
2. **轮换与吊销**：代理立即拒绝旧令牌；不强制重启交互工作区（避免中断终端和构建），新令牌在下次工作区启动时生效，界面提示「重启工作区后生效」。已发布程序保留同一工作负载和数据卷；下次打开时检测到凭据版本变化，停止并按新环境重启，运行中的实例在重新打开前会收到 401。
3. **开通方式**：部署启用 AI 代理后，每个个人工作区自动开通，不新增用户开关；创建工作区或首次 reconcile 时确保 `default` 密钥存在，再构建工作负载。团队工作区不注入。
4. **准入与生命周期**：代理复用 `copilot.use` 权限、账号 `active` 状态和工作区归属检查；pilot 准入与积分由网关的 reserve/settle 执行并在 402/403 透传。用户停用、移出组织或工作区删除时，密钥自动标记为 `revoked`，代理和网关拒绝。
5. **归属维度**：阶段 1 的 user/workspace 归属由 `workspace_ai_keys` 的计数器承担，不改现有计费账本结构。程序容器额外注入 `DEOS_PROGRAM_ID`，代理只接受与当前工作区应用匹配的 `X-Deos-App-Id`；工作区脚本的调用归到 `workspace-ai`。用量页按密钥维度展示。
6. **模型目录**：`/ai/v1/models` 只暴露已发布且计点的 official chat 模型；`allowed_models` 为空表示这个集合。`DEOS_AI_MODEL` 默认取官方默认模型，未配置时取第一个启用的 official chat 模型，不使用 legacy/adapter 模型。
7. **BYOK 执行位置**：仍由网关代调，不绕过网关的安全过滤、审计和结算恢复。控制面只把解密后的 key 通过内网短链路交给网关的单次请求，网关不落日志。第一期只支持预设供应商（OpenAI、DeepSeek、SiliconFlow、Moonshot、Qwen 兼容模式），不允许任意 `base_url`，避免 SSRF。BYOK 调用计入密钥的 token 限额，不计平台积分。
8. **代理暴露面**：`/ai/v1` 使用独立监听（`AI_PROXY_ADDR`），不复用管理 API 端口；只监听内网地址。`DEOS_AI_BASE_URL` 第一期使用 `IP:port` 字面量，因为隔离 CNI 没有 DNS；出网规则精确匹配该 IP 和端口。生产环境把监听发布到节点可达的私网地址。
9. **加密与租户隔离**：新表带 `org_id` 并启用 RLS；令牌解析复用 `deos_resolve_pat` 的 `SECURITY DEFINER` 模式。令牌明文用部署主密钥 AES-256-GCM 加密，仅用于注入容器。每租户信封加密/独立 KMS 是 ADR 0003 的后续项，本期不新建 KMS，交付时在 ADR 和运行手册里记录这一偏差。

## 设计

### 1. 工作区 AI 令牌

- 格式：`dwk_` + 32 字节随机数的 base64url（43 字符）；只在创建时展示一次。
- 存储：新增 `workspace_ai_keys` 表，带 `org_id` 并启用 RLS（ADR 0003 强制规则）。
  - `id`、`org_id`、`user_id`、`workspace_id`、`name`、`prefix`（前 12 字符）
  - `token_hash`（SHA-256，唯一索引）
  - `secret_ciphertext`（AES-256-GCM，部署主密钥，仅用于注入容器）
  - `status`（active / disabled / revoked）
  - `allowed_models`（JSON 数组，空表示 official chat 模型全集）
  - `monthly_token_limit`（0 表示不限）、`tokens_used`、`quota_reset_at`
  - `expires_at`（可空，默认不过期）、`last_used_at`、`created_at`、`rotated_at`
- 解析：新增 `deos_resolve_workspace_ai_key(token_hash)`，复用 PAT 的 `SECURITY DEFINER` 模式，在拿到 `org_id` 之前按哈希找到密钥并更新 `last_used_at`；应用层再按 `org_id` 校验。
- 开通：个人工作区创建或首次 reconcile 时确保 `default` 密钥存在；部署未启用 AI 代理时不创建、不注入。团队工作区不创建。
- 轮换：生成新令牌并立即把旧令牌置为 `revoked`；吊销即时生效。
- 租户边界：所有查询带 `org_id` 和 `user_id`；越权返回 404。

### 2. 控制面 AI 代理

- 监听：独立监听 `AI_PROXY_ADDR`，只绑定内网地址；不复用管理 API 端口。第一阶段只接受明文 HTTP 的内网地址，`DEOS_AI_BASE_URL` 使用 `IP:port` 字面量。
- 路由：
  - `POST /ai/v1/chat/completions`
  - `GET /ai/v1/models`
- 鉴权：`Authorization: Bearer dwk_...`。第一阶段只接受平台令牌；第二阶段增加程序窗口会话 Cookie，供纯前端应用同源调用。
- 校验顺序：令牌哈希 → 状态 / 过期 → 账号 `active` → `copilot.use` 权限 → 工作区归属 → 模型允许列表 → 月配额。pilot 准入和积分由网关 reserve/settle 执行，代理透传 402/403。
- 模型目录：`/ai/v1/models` 只返回已发布且计点的 official chat 模型；`DEOS_AI_MODEL` 取官方默认模型，未配置时取第一个启用的 official chat 模型。
- 转发：用控制面 `auth.Manager` 签 5 分钟 JWT（`org`、`sub`、`roles`，issuer 为 `deos-control-plane`），调用 AI 网关 `/v1/chat/completions`；透传 SSE、错误码和用量。
- 归属头：程序容器注入 `DEOS_PROGRAM_ID`；代理只接受与当前工作区应用匹配的 `X-Deos-App-Id`，`X-Deos-Agent-Id` 固定为 `workspace-ai`。工作区脚本没有应用 ID 时归到 `workspace-ai`。
- 用量：请求结束后记录 prompt / completion / total tokens、请求数和 `last_used_at`；流式响应在请求体补 `stream_options.include_usage=true`，从最后一个 usage 块计数。
- 失败：超配额返回 429 `insufficient_quota`；余额不足透传网关 402；上游错误保持网关错误码。
- 限流：按用户和工作区限流，复用现有 rate limit 机制。

### 3. 容器注入与网络

- 工作区 `buildSpec` 和个人程序 `workload` 都注入：
  - `DEOS_AI_BASE_URL`：AI 代理内网地址，包含 `/ai/v1`，例如 `http://10.70.0.10:8090/ai/v1`
  - `DEOS_AI_API_KEY`：工作区默认令牌明文
  - `DEOS_AI_MODEL`：平台默认模型 ID
  - `DEOS_PROGRAM_ID`：仅个人程序注入，用于归属
- 隔离网络的出网由部署配置决定，控制面不静默放宽：
  - 工作区沿用 `WORKSPACE_EGRESS_ALLOWLIST`，部署把 AI 代理地址加入白名单；未加入时不注入 AI 环境。
  - 个人程序使用节点配置 `PROGRAM_AI_EGRESS`，校验完全匹配的单个 `/32` + 端口；节点未配置时程序保持零出网，控制面不注入 AI 环境并提示「部署未开启程序 AI 接入」。
- node-agent 放宽 `isolated-program` 不变量：允许零出网，或一条与 `PROGRAM_AI_EGRESS` 完全一致的 egress，禁止 any、网段和多端口。新增 `programAIEgress` 能力位；控制面只在能力位为真时给程序注入 AI 环境。发布顺序为先升级 node-agent。
- 轮换不强制重启交互工作区；新令牌在下次工作区启动时生效，界面提示「重启工作区后生效」。已发布程序保留工作负载和数据卷，下次打开时检测到凭据版本变化，停止并按新环境重启；运行中的实例在重新打开前会被代理拒绝。
- 个人程序的启动检查（`check_program`）使用相同的环境变量和出网规则，保证首页需要 AI 的应用也能通过检查；检查仍然只请求健康接口和首页。

### 4. 生成契约

更新 [personal_program.go:224](../../../apps/control-plane/internal/cloudagent/dialog/personal_program.go) 的构建提示：

- 允许访问平台 AI 接口，地址和密钥只从 `DEOS_AI_BASE_URL`、`DEOS_AI_API_KEY`、`DEOS_AI_MODEL`、`DEOS_PROGRAM_ID` 读取；禁止访问其他外部网络和资源。
- 禁止把 key 写入源码、HTML、前端脚本、日志、错误信息或返回给浏览器。
- AI 调用只放在 Python 后端；前端通过同源接口调用后端，由后端调用 AI。调用时把 `DEOS_PROGRAM_ID` 作为 `X-Deos-App-Id` 发送。
- 只使用 `/ai/v1/models` 返回的模型；不要假设其他模型名可用。
- 对超时、限流、余额不足、模型不可用给出用户能理解的提示，不显示密钥或上游细节。
- 需要 AI 的应用必须走 Linux 程序路径；部署未启用程序运行时时，明确说明只能生成记录型应用，不静默降级。

### 5. BYOK

- 新增 `user_provider_keys` 表：`org_id`、`user_id`、`provider`、`label`、`secret_ciphertext`、`status`、`created_at`、`last_used_at`，启用 RLS。
- 门户「我的供应商密钥」支持添加、轮换、删除；列表只显示前缀，密钥加密存储。
- 转发仍走网关：控制面解密后通过内网短链路把 key 交给网关的单次请求，网关执行同样的安全过滤、审计和结算恢复，不落日志；不绕过网关直连供应商。
- 供应商使用预设清单（OpenAI、DeepSeek、SiliconFlow、Moonshot、Qwen 兼容模式），不允许用户填写任意 `base_url`，避免 SSRF。
- 用户配置了该供应商的 key 时优先使用，不消耗平台积分；否则走网关官方模型并计积分。BYOK 调用仍计入密钥的 token 限额。

### 6. 门户与工作区页面

- 用户中心新增 `/console/api-keys`「API 密钥」，放在现有 `workspace` 导航组：
  - 平台令牌列表：名称、密钥前缀、已用、限额、重置周期、状态、过期时间、复制 / 轮换 / 删除。
  - 创建对话框：名称、模型范围、月限额、有效期；创建成功后完整密钥只展示一次。
  - 「我的供应商密钥」区块：BYOK 列表和新增。
- 工作区设置 → 容器页显示 AI 接入状态和 `DEOS_AI_BASE_URL`；密钥只显示前缀，提供「复制」或跳转到 API 密钥页。
- 所有密钥操作走用户会话鉴权，跨组织不可见。

### 7. 契约与文档

- OpenAPI 新增：`GET/POST /api/v1/ai-keys`、`POST /api/v1/ai-keys/{id}/rotate`、`DELETE /api/v1/ai-keys/{id}`、`GET/POST /api/v1/byok-keys`、`DELETE /api/v1/byok-keys/{id}`。
- `/ai/v1/*` 是给容器和程序使用的 OpenAI 兼容接口，单独记录在模型文档中，不混入管理端 OpenAPI。
- 更新 [模型配置](../../qiyao-model-settings.md)、[个人应用](../../qiyao-xunxing-personal-apps.md) 和 [任务索引](../../development.md#接手项目)。
- 只新增接口，不改现有桌面端契约；运行 `npm run test:contracts:compatibility`。

### 8. 安全与审计

- 令牌只存哈希；明文加密存储仅用于容器注入；日志和审计不记录完整令牌。
- 审计动作：创建、轮换、吊销、使用（用量汇总）；复用现有 `AppendAudit`。
- 容器只能访问 AI 代理，不能访问其他外部地址。
- 代理每次查库或使用短 TTL 缓存；吊销和轮换主动失效缓存。
- 配额和积分双重限制：配额在代理侧，积分在网关侧。
- 生命周期：用户停用、移出组织、工作区删除时自动撤销密钥；代理每次请求校验账号和工作区状态，缓存短 TTL 并主动失效。
- 生成契约要求应用不得读取或展示环境变量中的密钥；程序容器仍使用隔离网络和只读根文件系统。

### 9. 验收

- Go 单测与集成：令牌哈希、状态与过期、配额、轮换、吊销、租户隔离、代理转发、流式 usage、错误码、程序出网能力位。
- Shell 单测：密钥页列表与空状态、创建后只展示一次、轮换、删除、BYOK 表单、工作区设置里的 AI 接入状态。
- 浏览器 E2E：生成一个调用 AI 的计划应用（模型替身），在窗口内打开并返回模型内容；外链不打开新页面；配额耗尽返回 429；吊销后返回 401；轮换后重新打开应用使用新密钥。
- 真实 Linux 工作区：环境变量注入、AI 代理出网、程序容器只放行 AI 代理、重启后数据卷保留。
- 契约：`npm run test:contracts`、`npm run test:contracts:compatibility`。

## 分期

- **阶段 0**：个人程序窗口约束，独立小改动，先交付。
- **阶段 1**：工作区令牌、AI 代理、容器环境与出网、生成契约、平台密钥页。
- **阶段 2**：BYOK、按应用密钥、浏览器同源代理、用量仪表盘。

## 留给实现者的决定

- 令牌加密主密钥的配置名和轮换流程按部署手册统一。
- AI 代理监听的具体端口和 `DEOS_AI_PROXY_EGRESS` 数值由部署配置提供，本地 compose 与生产分别设置。
- 程序凭据版本在 `sameProgramWorkload` 之外单独比较，停止并按新环境重启时的锁和单写者顺序按现有启动路径实现。
- 配额展示可以同时给出 token 和积分，具体列按门户现有表格宽度决定。
