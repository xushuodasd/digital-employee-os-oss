# Digital Employee OS

数字员工 OS：Fluent 风格 Web 桌面 + 应用市场 + 多租户轻容器。

七曜 Windows 客户端可以连接 Digital Employee OS，使用组织账号提交云端文本任务并查看 DLC 与扩展发行版。服务部署、用户管理、版本发布和回滚见 [七曜云部署](deploy/cloud/README.md)。

接手项目先读 [开发约定](AGENTS.md) 和 [任务索引](docs/development.md#接手项目)。

## 开源版

这里包含 Web 桌面、租户控制面、模型网关、Linux 工作区和部署脚本。[Windows 桌面端与 DLC SDK](https://github.com/xushuodasd/qiyao-desktop-oss) 单独维护。两个项目放在同级目录时，OS 可以直接找到桌面仓库中的 SDK。

- **体验完整系统**。按[干净检出验收](docs/development.md#干净检出验收)准备本地环境。模型服务需要自行配置，详见[本地开发](docs/development.md#本地开发一键启动)。
- **开发前端**。使用 Node.js 24 和 npm 11，依次运行 `npm ci`、`npm run dev`。登录需要可访问的控制面，详见[快速开始](#快速开始)。
- **自建部署**。仓库保留了部署模板。启用 GitHub Actions 前，请先查看[镜像发布流程](.github/workflows/ci.yml)。推送到 `main` 会触发镜像发布。

### 许可与参与

本项目自有代码和文档使用 **[GNU AGPL 第三版](LICENSE)**（`AGPL-3.0-only`），仅限第 3 版。第三方组件和素材保留[各自许可](THIRD_PARTY_NOTICES.md)。如果你修改程序并通过网络向用户提供交互服务，请按许可证第 13 条，在界面显著位置向这些用户免费提供获取所运行版本对应源码的方式。

[贡献指南](CONTRIBUTING.md) · [安全问题反馈](SECURITY.md) · [许可声明](NOTICE)

首个公开版本来自 2026 年 12 月的源码快照。早期开发记录中的提交号和部署验收结果仅用于说明当时的版本，当前环境请按仓库中的步骤重新验证。

## 历史里程碑

以下为早期开发快照。本地运行、当前入口和验收证据见 [开发文档](docs/development.md)。

| 里程碑           | 状态     | 说明                                                                     |
| ---------------- | -------- | ------------------------------------------------------------------------ |
| M0 设计冻结      | 已完成   | 契约 `0.27.0`，迁移至 `0030`                                             |
| M1 平台底座      | 已完成   | 登录、租户、RLS、审计哈希链、应用安装                                    |
| M2 桌面 Shell    | 已完成   | 窗口、任务栏、启动台、命令面板、通知、布局持久化                         |
| M3 首批应用      | 已收敛   | 桌面保留应用市场、文件、终端与系统设置；业务应用下线，Agent 引擎后续接入 |
| M4 AI 治理与计费 | 已完成   | 网关、钱包、预算硬熔断、成本看板、对账                                   |
| M5 租户运行时    | 基本完成 | 进程与 OCI 容器后端；直连 containerd、镜像分发未做                       |
| M6 安全与合规    | 基本完成 | M6.1–M6.12 收口；外部渗透、镜像/SBOM 签名未做                            |
| M7 试点          | 未开始   | 依赖真实客户与验收闭环                                                   |
| M8 应用市场      | 基本完成 | 订阅计费、退款、续费、分发协议；第三方沙箱未做                           |
| M9 数字员工      | 基本完成 | M9.1–M9.6 完成；设备侧 CDP 真实执行未做                                  |
| M10 业务深化     | 已完成   | M10.1–M10.7 全部完成                                                     |

Shell 已接入控制面，支持登录/会话恢复、真实应用安装状态、角色受限安装、最近审计与退出登录。业务应用前端已收敛，应用市场会过滤后端目录中已下线的应用；Copilot、员工中心、桌面协作、WorkBuddy 设备协议与浏览器共享会话等后端能力保留，桌面入口在后续 Agent 引擎阶段再接入。

M2 桌面 Shell：`/console/os` 统一使用 Fluent 桌面，包含任务栏、启动台与系统设置，窗口拖拽/缩放/最小化/最大化/贴边，命令面板、通知中心、应用懒加载、布局持久化、深浅色、低端机模式，9 张壁纸可切换。桌面只保留应用市场、文件、终端与系统设置。系统设置集中提供桌面、壁纸、外观和容器四页。旧验证地址 `/console/os/validation` 与旧简报地址都重定向到 `/console/os`。详见 [OS 工作区](docs/qiyao-os-workspace.md)。

M4 AI 治理已完成：AI 网关支持 OpenAI 兼容上游与 mock 回退、非流式/SSE 流式、超时/重试/回退/错误映射、JWT 租户上下文、模型目录与价格表、内容安全与请求级 trace/token/成本；钱包预扣/结算/释放、三级预算硬熔断、成本看板、上游成本/毛利、12% 毛利预警与供应商账单对账全部完成。1000 并发预扣、预算与网关整链路测试均不超扣，余额永不为负。

M5 租户运行时已完成：M5.1 实现 `node-agent` 运行时核心（进程后端），M5.2 实现 `agentd` 租户守护进程，M5.3 完成 Linux cgroup v2 硬限制与容器镜像，M5.4 完成 OCI 容器后端（nerdctl）与容器级节点重启恢复。4C8G Linux 节点实测：`exec+cgroup` 40 工作负载冷启 P95 62ms、RSS 6.1MB、OOM/崩溃隔离与重启恢复；node-agent 管理的 40 个 agentd 容器冷启 P95 581ms、RSS 5.7MB、OOM/崩溃隔离，node-agent 重启后 39 个容器在 18.2s 内重建并就绪。node-agent 通过 nerdctl CLI 访问容器运行时，直连 containerd API 与镜像分发仍待后续。

M6 安全与合规硬化产品项已收口：M6.1 完成角色权限矩阵（owner/admin/viewer/auditor）、auditor 只读、全端点权限与跨租户测试；npm 高危/严重漏洞清零（Vite 7 / Vitest 4 / pptxgenjs 4.0.0 + image-size 2.1.0）；新增密钥扫描与 CycloneDX SBOM；威胁模型持续更新（当前 v1.1）。M6.2 完成 AI 网关 Prompt 注入检测（block/monitor）、38 条中英文评测集 0 漏报 0 误报、控制面 XSS/SQLi/路径穿越输入安全测试（工具调用在 M9.2 已改为透传并由控制面注册表收口）。M6.3 将 Go 工具链升级并固定到 1.27.5，升级 pgx/jwt/x-crypto/x-text 后 govulncheck 与 gosec high/high 均为 0；新增真实 Postgres HTTP DAST（SQLi/XSS/路径穿越/JNDI、超大 body、alg=none/错误密钥、跨租户、审计边界、钱包不变）。M6.4 完成 G 端基线：AI 网关离线模式（仅 localhost/私有 IP 上游）、私有模型适配示例、输出水印（元数据/响应头/可选内容追加）、三员角色（sysadmin/secadmin/auditadmin）与 G 端合规清单。M6.5 完成供应链与镜像二进制扫描：gitleaks 8.30.1、SBOM SHA-256、agentd scratch 镜像非 root 与二进制漏洞扫描 0、生产 Dockerfile 升级 Go 1.27.5。M6.6 完成审批与三员治理：登录与 bootstrap 强制三员互斥、禁止自批（403 `SELF_APPROVAL_FORBIDDEN`）、自动指派必须有非申请人审批人。M6.7 完成审计完整性：按租户 SHA-256 哈希链、迁移回填存量审计、`GET /audit/verify` 校验并返回 `headHash/brokenId`。M6.8 完成高风险审批双人复核：`contract`/`payment`/`data_export` 强制会签且至少两名非申请人审批人，禁止管理员越权代审。M6.9 接入 Trivy 0.76.2：deploy 配置 HIGH/CRITICAL 0、agentd 镜像 vuln+secret 0；CI image job 构建镜像并用 trivy-action 扫描。M6.10 增加外部基础镜像报告式扫描：Redis 7-alpine 0，Postgres 16-alpine 27 条上游 HIGH/CRITICAL 持续跟踪。M6.11 完成基础镜像加固：基于 `postgres:16-bookworm` 用 Go 1.27.5 重建 gosu 1.20，自建 `deos/postgres:16-hardened` 扫描 0 漏洞，compose 已切换，CI 与 `security:base-images` 对加固镜像阻断扫描。M6.12 完成租户审批策略与审计锚点：`approval_policies` 支持按租户开启/关闭高风险类型并配置 2–10 名审批人，控制面提供审批策略接口；`GET /audit/anchor` 与账户菜单可导出链头锚点供外部留存。外部渗透测试、镜像/SBOM 签名、外部系统自动拉取锚点仍待后续切片。

M8 应用市场已交付（M8.1–M8.5）：目录与详情、按月订阅计费、平台目录上下架、自动续费与按比例退款、分发协议与最低核心版本校验；第三方应用沙箱仅预研。详见下文「M8 应用市场」。

M9 数字员工后端能力保留（M9.1–M9.6）：Copilot、受控工具调用、员工运行与调度、桌面端协作接口、WorkBuddy 设备协议与浏览器共享会话；Vesper 等桌面入口随最小桌面下线，待 Agent 引擎阶段接入；设备侧 CDP 真实执行未做。

M10 业务深化已完成（M10.1–M10.7）：商机、员工账单与 Agent Gateway、审批、权限、看板、汇报与操作审计的后端接口保留；对应的桌面应用已随最小桌面下线。

早期验证记录包括 77 条 Vitest 用例、Playwright E2E 与生产构建。最新验证入口见 [开发文档](docs/development.md#验证入口)。

## 快速开始

新机器从 [干净检出验收](docs/development.md#干净检出验收) 开始。已有完整平台的开发环境沿用 [本地 Compose](docs/development.md#本地开发一键启动)。下列 `npm run dev` 用于单独调试 Shell，默认连接 8081 上的控制面。

前置要求：

- Node.js 24+
- npm 11+
- Go 1.27.5+（后端；`go.mod`/`go.work` 固定 `toolchain go1.27.5`）
- Docker（本地 Postgres/Redis/MinIO，可选）

```bash
npm ci
npm run dev          # 启动 Shell（/v1 代理到 http://127.0.0.1:8081）
npm run check        # lint + typecheck + web test + contracts + build + format check
npm run test:e2e     # Playwright E2E（登录、会话、文件、应用市场、门户与控制台）
npm run test:perf    # Playwright 性能基准
npm run security     # npm audit + 密钥扫描 + CycloneDX SBOM（需要网络）
```

Shell 的 `/v1` 代理目标可用 `DEOS_API_TARGET` 覆盖。未启动控制面时，登录页会提示无法连接。

首次运行 Playwright 需要下载浏览器：

```bash
npx playwright install chromium
```

Go 服务：

```bash
cd apps/control-plane && go test ./...
cd apps/ai-gateway && go test ./...
cd apps/node-agent && go test ./...
cd apps/agentd && go test ./...
```

自动续费批处理（需表所有者连接以跨租户处理；`-interval 0` 只跑一次，默认每小时）：

```bash
cd apps/control-plane
RENEWAL_DATABASE_URL='postgres://deos:deos@localhost:55432/deos?sslmode=disable' \
  go run ./cmd/renewals -interval 0
```

员工调度内置于控制面：配置 `SCHEDULER_DATABASE_URL`（为空时回退 `MIGRATION_DATABASE_URL`，仍为空则仅支持手动运行）后，进程每 30 秒（可用 `SCHEDULER_INTERVAL` 调整，最小 5s）扫描到期员工并执行；它使用表所有者连接跨租户读取，租户内读写仍走应用角色与 RLS。

```bash
SCHEDULER_DATABASE_URL='postgres://deos:deos@localhost:55432/deos?sslmode=disable' \
SCHEDULER_INTERVAL=30s go run ./cmd/server
```

如果本地 `go` 卡在模块解析，使用：

```bash
GOWORK=off GOPROXY=off go test ./...
```

## M1 平台底座

已实现：

- 登录 `POST /v1/auth/login`，JWT 15 分钟。
- `GET /v1/me`。
- 应用目录、安装、授权、卸载。
- 审计查询。
- Postgres 迁移、RLS、种子数据。
- 租户上下文由服务端强制，伪造 `orgId` 会 403。

种子账号：

| 账号                | 密码       | 角色                                  |
| ------------------- | ---------- | ------------------------------------- |
| demo@deos.local     | demo1234   | owner                                 |
| viewer@deos.local   | viewer1234 | viewer                                |
| member@deos.local   | member1234 | viewer（演示业务成员，便于加签/转交） |
| other@deos.local    | other1234  | owner（另一个租户）                   |
| platform@deos.local | demo1234   | platform（平台运营，仅目录管理）      |

本地运行：

```bash
cp .env.example .env
# compose 会构建加固 Postgres（deos/postgres:16-hardened）；首次构建需要网络拉取基础镜像与 gosu 源码
docker compose -f deploy/compose/docker-compose.yml up -d

cd apps/control-plane
set -a
source ../../.env
set +a
go run ./cmd/migrate
go run ./cmd/server
```

Postgres 集成测试使用 [独立临时数据库](docs/development.md#postgres-集成验证)。

```bash
# 在仓库根目录运行
go -C apps/control-plane run ./cmd/test-postgres ./internal/store -run TestPostgres -v
```

开通新租户/用户：

```bash
export BOOTSTRAP_PASSWORD='change-me-1234'
go run ./cmd/bootstrap \
  -org-name 'Acme' \
  -org-slug 'acme' \
  -email 'owner@acme.com' \
  -display-name 'Acme Owner' \
  -role owner
```

CLI 会创建组织、用户、角色并写审计；同一邮箱重复执行会复用已有用户，不会重复建号。

## M3 Shell 接入

- 登录 `POST /v1/auth/login` 后，token 与用户信息存 localStorage；刷新时用 `GET /v1/me` 校验，过期或 401 自动回到登录页。
- 桌面采用 Fluent 风格：底部任务栏、启动台与通知；桌面保留问候与已安装应用快捷方式。
- 核心最小化：桌面只保留应用市场、文件、终端与系统设置；下线业务应用不会出现在应用市场或启动台。
- 账户菜单展示身份、角色、外观（浅色/深色/低端机模式）、最近审计与退出登录；⌘K 只保留应用搜索。
- 租户内应用目录来自 `GET /v1/orgs/{orgId}/apps`；Shell 只展示注册表中仍实现的应用，下线应用会被过滤。

标讯采集（`cmd/collector`）：

```bash
cd apps/control-plane
set -a
source ../../.env
set +a

# 采集中国政府采购网地方公告第一页，并为前 10 条抓取详情
go run ./cmd/collector -source ccgp -pages 1 -details 10

# 离线 fixture，适合本地演示与测试
go run ./cmd/collector -source fixture

# 常驻采集（默认每 1.5s 一个请求，间隔可调）
go run ./cmd/collector -source ccgp -pages 1 -details 10 -interval 30m -delay 1500ms
```

采集器按 `(source, external_id)` 幂等 upsert，列表同步不会覆盖已抓取的预算、截止时间与正文。优先使用 HTTPS；若目标站点对非浏览器客户端返回 403，会降级到 HTTP 只抓取公开公告。请遵守目标站点 robots/服务条款，保持低频访问，并在生产启用前完成法务与合规评估；`-delay` 不建议低于 1s。

## M4 AI 网关

`apps/ai-gateway` 是独立 Go 服务（默认 `:8082`）。M4.1 已实现：

- OpenAI 兼容上游适配器与确定性 mock 上游；同一逻辑模型可配多个候选，按顺序回退。
- `POST /v1/chat/completions`：非流式 JSON 与 `text/event-stream` 流式；流式向上游请求 `stream_options.include_usage` 以拿到准确用量。
- 每个上游独立超时；429/5xx/超时会指数退避重试，再回退下一个候选；401/403 不重试；流式已输出后不重试。
- 模型目录、价格表、上游与回退顺序都在 `apps/ai-gateway/config/gateway.json`，代码不硬编码价格。
- 复用控制面 JWT（`JWT_SECRET`），必须带 `org`/`sub`；租户、模型、上游、token、成本、耗时写入请求日志与响应元数据。
- 响应头 `X-Deos-Trace-Id`、`X-Deos-Upstream`、`X-Deos-Cost-Micros`、`X-Deos-Latency-Ms`；也接受 `X-Request-Id` 做链路关联。
- 计量账本：`wallets`、`billing_reservations`、`billing_ledger`，金额统一为货币微单位（1 CNY = 1,000,000 micros）。
- 网关请求前按最贵候选预扣，成功后按实际 token 成本结算并退回差额，失败/流中断释放预扣。
- `billing.mode=enforce` 时余额不足返回 402 `insufficient_balance`、计费服务不可用返回 503；`shadow` 只记录不阻断，适合本地开发。
- 控制面提供 `GET /v1/orgs/{orgId}/billing/wallet`、`/billing/ledger`、`POST /billing/topup`（人工充值，幂等；默认 `DEOS_BILLING_TOPUP_MODE=operators`，仅 `DEOS_BILLING_OPERATOR_IDS` 中的运营账号可用，`tenant_admins` 保留账单写权限管理员，`disabled` 关闭），以及服务间 `/internal/v1/billing/{reserve,settle,release}`。
- 预算熔断：租户/模型/应用三级月预算，预扣和结算都在同一事务里维护 `reserved`，超预算返回 402 `budget_exceeded`；预算删改在 `POST/DELETE /billing/budgets`。
- 成本看板：`GET /billing/summary?days=7` 返回钱包、预算、今日/本月 token 与成本、模型/应用拆分和日趋势；用户中心「使用与额度」使用该接口展示个人额度、本月用量与最近账单。
- 成本归因：调用方传 `X-Deos-App-Id`、`X-Deos-Agent-Id`、`X-Deos-Run-Id`，网关写入预扣、结算与流水，可按应用下钻。
- 上游成本与毛利：`gateway.json` 的候选可配 `upstream_input_micros_per_1k` / `upstream_output_micros_per_1k`；网关返回单请求上游成本、毛利与毛利率，结算写入账本。
- 毛利预警：控制面 `MARGIN_ALERT_PERCENT`（默认 12）低于阈值时，账单汇总返回 `LOW_MARGIN` 告警，由运营在有权限的账单接口中查看。
- 上游对账：`GET /billing/reconciliation` 按上游/模型汇总本地用量与成本；`POST /billing/reconciliation/check` 接收供应商账单行，返回差异金额、差异率与是否在容差内。
- 内容安全：`gateway.json` 的 `safety` 支持关键词拦截与 PII 脱敏（手机号/身份证/邮箱）；输入命中返回 400 `content_blocked`，非流式输出命中返回 422，流式逐 chunk 脱敏并对累计文本检测关键词。
- Prompt 注入（M6.2）：`safety.prompt_injection` 对 user 消息做大小写不敏感、空白归一化的字面量匹配；`block` 返回 400 `prompt_injection_blocked` 且不调用上游/不计费，`monitor` 继续请求并在 `safety.prompt_injection` 与 `X-Deos-Safety` 标记。M9.2 起网关校验 `tools` 为非空 JSON 数组后透传上游并回传 `tool_calls`，工具面由控制面注册表收口。
- 并发：网关整链路（HTTP + JWT + 预扣 + 上游 mock + 结算）1000 并发测试通过，预扣数与结算数一致、冻结归零、余额等于初始余额减实际成本。

```bash
export JWT_SECRET=dev-only-change-me-32-chars-min
# 控制面与网关使用同一个服务间令牌；未设置时网关计费自动降级为 off。
export INTERNAL_API_TOKEN=dev-internal-token
# 可选：export DEEPSEEK_API_KEY=...；未设置时该上游自动禁用并回退到 mock
cd apps/ai-gateway
go run ./cmd/server

TOKEN=$(curl -s http://127.0.0.1:8081/v1/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"demo@deos.local","password":"demo1234"}' | jq -r .token)

curl -s http://127.0.0.1:8082/v1/chat/completions \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"model":"deos-fast","messages":[{"role":"user","content":"用一句话总结这条标讯"}]}' | jq

curl -N http://127.0.0.1:8082/v1/chat/completions \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"model":"deos-fast","stream":true,"messages":[{"role":"user","content":"写一句测试"}]}'

curl -s http://127.0.0.1:8081/v1/orgs/00000000-0000-0000-0000-000000000001/billing/wallet \
  -H "authorization: Bearer $TOKEN" | jq
curl -s http://127.0.0.1:8081/v1/orgs/00000000-0000-0000-0000-000000000001/billing/summary?days=7 \
  -H "authorization: Bearer $TOKEN" | jq
curl -s "http://127.0.0.1:8081/v1/orgs/00000000-0000-0000-0000-000000000001/billing/reconciliation?from=2026-11-01&to=2026-12-01" \
  -H "authorization: Bearer $TOKEN" | jq
curl -s -X POST http://127.0.0.1:8081/v1/orgs/00000000-0000-0000-0000-000000000001/billing/reconciliation/check \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"from":"2026-11-01","to":"2026-12-01","tolerancePercent":1,"items":[{"upstream":"deepseek","upstreamModel":"deepseek-chat","requests":120,"promptTokens":180000,"completionTokens":60000,"upstreamCostMicros":420000}]}' | jq
curl -s -X POST http://127.0.0.1:8081/v1/orgs/00000000-0000-0000-0000-000000000001/billing/budgets \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"scope":"tenant","scopeId":"","limitMicros":50000000}' | jq
curl -s -X POST http://127.0.0.1:8081/v1/orgs/00000000-0000-0000-0000-000000000001/billing/topup \
  -H "authorization: Bearer $TOKEN" \
  -H 'Idempotency-Key: topup-demo-1' \
  -H 'content-type: application/json' \
  -d '{"amountMicros":50000000}' | jq
```

流式结束前会发送 `event: deos` 的用量/成本/预扣元数据，随后 `data: [DONE]`。契约见 `packages/contracts/openapi/ai-gateway.v1.yaml`。

计费约束：Postgres 账本用行锁与条件更新保证 `reserved <= balance`、`balance >= 0`；预扣/结算/释放都以 `(org_id, request_id)` 幂等。已通过 1000 并发预扣测试：成功数恰好等于余额允许的上限，未出现超扣或负余额；1000 并发预算测试同样恰好停在上限，月预算不会被突破。

## M5 租户运行时（M5.1）

`apps/node-agent` 是计算节点的租户运行时，默认监听 `:8083`，只用标准库，无外部依赖。

- 工作负载注册与校验：`orgId`、命令、内存上限、重启策略、健康检查；节点默认容量 4C8G / 40 工作负载，按内存上限预留。
- 生命周期：启动、优雅停止（SIGTERM 超时 SIGKILL）、休眠（SIGSTOP）、唤醒（SIGCONT）、删除；每个工作负载独立进程组。
- 健康检查：进程退出检测 + 可选 HTTP 就绪探测；就绪耗时计入冷启，运行期连续失败触发按策略重启。
- 故障隔离与恢复：`always`/`on-failure`/`never` 重启策略、退避与重启预算；OOM 只杀本工作负载；状态原子写入 `node-state.json`，节点重启后恢复 running/sleeping 工作负载。
- 指标：`GET /v1/metrics` 返回节点容量/用量、每工作负载 RSS 与冷启、冷启 P50/P95/Max。
- 鉴权：`INTERNAL_API_TOKEN`（`X-Deos-Internal-Token` 或 Bearer）；工作负载操作可带 `orgId` 做租户归属校验，不匹配按 404。

```bash
export INTERNAL_API_TOKEN=dev-internal-token
cd apps/node-agent
go run ./cmd/node-agent

BASE=http://127.0.0.1:8083
TOKEN=dev-internal-token
curl -s -X POST $BASE/v1/workloads \
  -H "X-Deos-Internal-Token: $TOKEN" -H 'content-type: application/json' \
  -d '{"orgId":"org-a","appId":"copilot","command":["sleep","60"],"memoryLimitMb":32}' | jq
curl -s $BASE/v1/metrics -H "X-Deos-Internal-Token: $TOKEN" | jq
```

`apps/agentd` 是租户侧守护进程（M5.2），只绑定回环地址，暴露只读状态接口：

- 配置加载：租户 ID、员工集、员工/技能清单、短期令牌；支持 `AGENTD_*` 环境变量覆盖，令牌建议只走环境变量。
- 清单校验与缓存：唯一 ID、技能引用、长度限制；提示词/描述预热到内存，快照只保存提示词摘要。
- 就绪语义：令牌过期时 `/readyz` 返回 503；`/healthz` 保持存活；令牌与提示词不出现在 API、日志与快照。
- `GET /v1/info` 返回租户、版本、缓存条目与进程峰值 RSS；`GET /v1/manifest` 返回员工/技能清单，不返回提示词。

```bash
export AGENTD_TENANT_TOKEN=dev-tenant-token
cd apps/agentd
cp ../../packages/contracts/examples/agentd-config.example.json ./agentd.json
go run ./cmd/agentd -config ./agentd.json

curl -s http://127.0.0.1:18081/readyz
curl -s http://127.0.0.1:18081/v1/info | jq
```

M5.3/M5.4 已完成 Linux cgroup v2 硬限制、OCI 容器后端与容器级恢复：node-agent 支持 `exec` 进程后端（cgroup v2 `memory/swap/pids/cpu` 硬限制、`memory.events` OOM 检测、内存/CPU 双重预留）与 `nerdctl` 容器后端（镜像、挂载、只读根文件系统、tmpfs、host/none 网络、pause/unpause、退出轮询、重启重建）。2026-11-24 在 Linux 5.15 / 4 vCPU / 7.9GiB / cgroup v2 的 Lima 节点实测：

- `exec + cgroup v2`（40 × agentd，40MB / 100m）：冷启 P50 52.9ms / P95 62.3ms / Max 74.1ms；每工作负载 RSS Max 6.09MB；崩溃重启 183ms；OOM 隔离；node-agent 重启恢复 39 个用时 125ms。
- OCI 容器（40 × agentd，`--memory 40m --cpus 0.1 --pids-limit 128`）：冷启 P50 421ms / P95 502ms / Max 529ms；容器内 RSS Max 10.24MB；OOM 隔离；容器重启并就绪 439ms。
- node-agent 容器后端（M5.4）：40 个 agentd 全部就绪，冷启 P50 460.9ms / P95 581.3ms / Max 632.7ms；RSS Max 5.66MB；崩溃容器重建；OOM 隔离；node-agent 重启后 39 个容器在 18.2s 内重建并就绪。

```bash
# native + cgroup（Linux 4C8G，root）
sudo NODE_AGENT_BIN=./node-agent AGENTD_BIN=./agentd ALLOC_BIN=./alloc \
  bash deploy/scripts/linux-density.sh

# node-agent 容器后端（nerdctl）
AGENTD_IMAGE=deos/agentd:m53 OOM_IMAGE=deos/alloc:m53 NODE_AGENT_BIN=./node-agent \
  bash deploy/scripts/linux-container-backend.sh
```

边界：容器后端通过 nerdctl CLI，退出码 137 归类为 OOM；容器恢复为串行重建（39 个约 18s），后续可并行化并直连 containerd API；数字来自共享 4C8G VM，生产需在独立节点复测。契约见 [`node-agent.v1.yaml`](packages/contracts/openapi/node-agent.v1.yaml)、[`agentd.v1.yaml`](packages/contracts/openapi/agentd.v1.yaml)，细节见 [`apps/node-agent/README.md`](apps/node-agent/README.md)、[`apps/agentd/README.md`](apps/agentd/README.md)、[`M5.3 runbook`](docs/runbooks/m5.3-density.md) 与 [`M5.4 runbook`](docs/runbooks/m5.4-container-backend.md)。

## M6 安全与合规硬化（M6.1）

- 权限矩阵：`owner`/`admin` 管理应用、授权、计费写与审计；`viewer` 为业务成员（跟进、审批、Deck），不能执行管理员操作；`auditor` 只读，不能写业务、不能作为审批人。M6.4 在此基础上新增 `sysadmin`/`secadmin`/`auditadmin` 三员，详见下文。每个端点同时校验 JWT、路径 `orgId` 与角色。
- 自动化：`TestPermissionMatrix` 覆盖 7 角色 × 所有读写端点的允许/拒绝、跨租户 403 与未认证 401；`TestAuditorCannotDecideOrWrite` 验证审计只读，`TestThreeAdminSeparation` 验证三员权限分离；现有 RLS 集成测试继续覆盖数据层隔离。
- 依赖：`npm audit --audit-level=high` 为 0；前端升级到 Vite 7、Vitest 4、`@vitejs/plugin-react` 5，`pptxgenjs` 固定 4.0.0 并通过 `overrides` 使用 `image-size` 2.1.0。
- 扫描：`npm run security` 执行依赖审计、[密钥扫描](scripts/scan-secrets.mjs)与 [CycloneDX SBOM](scripts/generate-sbom.mjs)（npm + Go 模块，输出到 `artifacts/`，不提交）；CI security job 上传 SBOM。
- 文档：[权限矩阵](docs/security/permission-matrix.md)、[威胁模型 v0.3](docs/security/threat-model.md)。

```bash
npm run security
```

### M6.2 输入安全与 Prompt 注入

- AI 网关新增 Prompt 注入检测：仅检查 user 消息，字面量模式 + 空白归一化，避免正则 ReDoS；`block` 阻断、`monitor` 放行并标记。
- 评测集：19 条注入 + 19 条正常（中英文、大小写/空白变体、DAN/越狱、易误报场景），当前 0 漏报 0 误报；仅代表 curated set，不代表未知攻击覆盖率。
- 工具调用：M9.2 起网关透传 `tools` 并回传 `tool_calls`（非法结构 400 `invalid_request`）；控制面内置工具注册表按角色过滤，低危只读自动执行，高危写操作需发起人批准并落审计，一次问答最多 3 轮工具循环。
- 控制面输入：XSS/SQLi/路径穿越/JNDI 字符串在 Deck、审批、标讯查询中的安全回读测试；无 500、无原始 `</script>`；pgx 参数化、无动态 SQL、无 `dangerouslySetInnerHTML`。工作区文件与协作产物上传单次上限 32 MiB；网页抓取经 `netguard` 拒绝内网、回环、链路本地与云元数据地址，并按用户和工作区限流。
- 文档：[输入安全矩阵](docs/security/input-security.md)、[威胁模型 v1.1](docs/security/threat-model.md)。

```bash
cd apps/ai-gateway && GOWORK=off GOPROXY=off go test ./internal/safety ./internal/gateway ./internal/httpapi -v
cd apps/control-plane && GOWORK=off GOPROXY=off go test ./internal/httpapi -run TestMaliciousInputsAreStoredSafely -v
```

边界：字面量规则可被改写/编码/跨轮次绕过；无语义分类器、无 DAST/渗透测试。上传未接入病毒扫描或内容级 DLP；网页抓取只做 SSRF 与大小限制，不保证抓取内容安全。当前是“输入安全基线可验证”，不是“抵御所有 Prompt 注入”。

### M6.3 DAST/SAST 与依赖扫描

- 工具链：Go 固定 1.27.5（go.mod/go.work `toolchain`）；升级 `pgx v5.13.0`、`jwt v5.2.2`、`x/crypto v0.59.0`、`x/text v0.44.0`。
- `govulncheck v1.10.0`：control-plane / ai-gateway 均为 0 vulnerabilities。
- `gosec v2.30.0 -severity high -confidence high`：两个服务 0 issues；配合 go vet/ESLint。
- 真实 Postgres HTTP DAST：[`TestPostgresDAST`](apps/control-plane/internal/httpapi/dast_postgres_test.go) 覆盖 SQLi/XSS/路径穿越/JNDI、2MB 超大 body、alg=none/错误密钥、跨租户、审计 limit 边界、方法篡改；钱包余额不变、业务表与用户表完整、无数据库错误泄露。
- `npm run security` 现在串联 npm audit、密钥扫描、govulncheck、gosec 与 CycloneDX SBOM（343 components）。
- 内部报告：[M6.3 安全测试报告](docs/security/security-test-report.md)；威胁模型已同步。

```bash
npm run security

# 在独立临时 Postgres 运行内部安全回归
go -C apps/control-plane run ./cmd/test-postgres ./internal/httpapi -run TestPostgresDAST -v
```

边界：这是**内部安全测试**，不是第三方渗透测试，也未取得等保/密评/信创认证；镜像未签名/未做 Trivy OS 扫描（M6.5 已做二进制扫描）；OIDC/mTLS/KMS、Prompt 注入语义绕过仍在未决风险中。

### M6.4 G 端基线

- 离线模式：AI 网关配置新增 `offline`。开启后配置校验只允许 `localhost`/私有 IP（loopback、RFC1918、IPv6 ULA、link-local）的 OpenAI 兼容上游，billing 控制面地址同样受限；响应头 `X-Deos-Offline: true`，元数据 `deos.offline`。
- 私有模型：沿用 OpenAI 兼容 upstream；[`gateway.offline.example.json`](apps/ai-gateway/config/gateway.offline.example.json) 提供内网 vLLM 示例。`TestOfflinePrivateUpstreamHTTP` 用 `127.0.0.1` 上游验证鉴权与响应映射。
- 输出水印：`watermark.enabled/text/inject_content`；元数据 `deos.watermark`、响应头 `X-Deos-Watermark: enabled`；`inject_content` 开启时非流式追加到内容末尾，流式在 `event: deos` 前追加水印 chunk。
- 三员角色：新增 `sysadmin`（应用安装/卸载/授权）、`secadmin`（计费写/对账）、`auditadmin`（审计/对账读取）；迁移 `0009_three_admin_roles.sql`；`TestPermissionMatrix` 扩展到 7 角色，新增 `TestThreeAdminSeparation`。
- 文档：[G 端合规清单](docs/security/compliance-checklist.md)、[权限矩阵 v1.5](docs/security/permission-matrix.md)、[威胁模型 v0.9](docs/security/threat-model.md)。

```bash
cd apps/ai-gateway && GOWORK=off go test ./internal/config ./internal/gateway ./internal/httpapi -run 'Offline|Watermark' -v
cd ../control-plane && GOWORK=off go test ./internal/httpapi -run 'PermissionMatrix|ThreeAdmin|Auditor' -v
```

边界：离线模式是配置级约束，不替代网络隔离/防火墙；水印为明水印，可被客户端移除；登录与 bootstrap 已强制三员互斥，部署仍应避免在 IdP 中组合冲突角色；仍未做外部渗透测试，也未取得等保/密评/信创认证。

### M6.5 供应链与镜像二进制扫描

- 独立密钥扫描：gitleaks 8.30.1（固定版本、发布方 checksums 校验）；业务代码 0 findings，允许列表仅排除 `.tools/`、`node_modules/` 与构建/测试产物。
- SBOM：CycloneDX 343 组件，同时生成 `artifacts/sbom.cdx.json.sha256`；校验和可发现意外篡改，但不是发布者签名。
- 镜像二进制：agentd 最终镜像是 scratch + 静态 Go 二进制，`govulncheck -mode=binary` 0 漏洞；Linux 验收节点构建 scratch 镜像成功，`User=65532:65532` 且可执行。
- 镜像基础：生产 Dockerfile 升级到 `golang:1.27.5-alpine`（支持 `GO_IMAGE` 覆盖），OOM probe 改为非 root；CI 新增 `image` job。
- 文档：[供应链与镜像二进制扫描](docs/security/supply-chain.md)、[M6.3–M6.7 内部安全测试报告](docs/security/security-test-report.md)。

```bash
npm run security
bash scripts/scan-image-binary.sh
```

边界：未扫描 Postgres/Redis 等外部基础镜像；镜像与 SBOM 未签名；外部渗透测试与等保/密评/信创仍未完成。

### M6.6 审批与三员治理加固

- 三员互斥：新增 `domain.AdminRoleConflict`；登录时持有冲突三员角色返回 403 `ROLE_CONFLICT`；`bootstrap` 拒绝给同一用户追加冲突角色。
- 禁止自批：内存与 Postgres 存储层均拒绝申请人决策自己的审批，HTTP 返回 403 `SELF_APPROVAL_FORBIDDEN`；申请人 `CanDecide=false`。
- 审批人约束：自动指派审批人必须存在非申请人审批人；显式审批人列表也要求至少一名非申请人，否则创建返回 400。
- 文档：[权限矩阵 v1.5](docs/security/permission-matrix.md)、[威胁模型 v0.9](docs/security/threat-model.md)、[G 端合规清单 v1.6](docs/security/compliance-checklist.md)。

```bash
cd apps/control-plane
GOWORK=off go test ./internal/domain ./internal/httpapi -run 'AdminRoleConflict|ApprovalFlow|LoginRejectsConflicting' -v
```

边界：未强制高风险动作至少两名不同审批人的双人复核；`owner`/`admin` 仍可代审未指派给自己的审批；外部渗透测试与合规认证仍未完成。

### M6.7 审计完整性（哈希链）

- `audit_log` 新增 `prev_hash`/`entry_hash`，按租户与自增 ID 形成 SHA-256 哈希链；Postgres 写入在事务内获取 advisory lock，避免并发分叉。
- 迁移 `0010_audit_hash_chain.sql` 按 `(org_id, id)` 回填存量记录；内存存储使用同一 `domain.AuditHash`。
- 校验端点：`GET /v1/orgs/{orgId}/audit/verify`（owner/admin/auditor/auditadmin），返回 `valid/checked/headHash/brokenId/reason`；可发现中间记录修改、插入、删除与重排。
- 锚点导出：`GET /v1/orgs/{orgId}/audit/anchor` 返回链头、记录数、生成时间与校验路径；账户菜单可下载 JSON，供外部 WORM/SIEM 定期留存。
- 文档：[审计完整性](docs/security/audit-integrity.md)、[权限矩阵 v1.5](docs/security/permission-matrix.md)、[内部安全测试报告](docs/security/security-test-report.md)。

```bash
cd apps/control-plane
GOWORK=off go test ./internal/store -run 'AuditHashChain|AuditTenantIsolation' -v
GOWORK=off go test ./internal/httpapi -run TestAuditVerifyEndpoint -v
```

边界：哈希链不是 WORM；有数据库权限者可重算整链，删除最后一条不会被检测；锚点需部署侧接入外部 WORM/SIEM 并定期拉取，产品不会自动外送；外部渗透测试与认证仍未完成。

### M6.8 高风险审批双人复核

- 内置高风险类型：`contract`（合同）、`payment`（付款）、`data_export`（数据导出）。
- 创建时必须 `mode=all` 且达到策略要求的不同审批人（默认 2 名，均非申请人）；不满足返回 400 `VALIDATION_ERROR`。
- 高风险审批禁止 `owner`/`admin` 越权代审：只有被指派审批人可决策；申请人 `CanDecide=false`。
- 租户策略：`GET/PUT /v1/orgs/{orgId}/approval-policies` 可按类型开启/关闭高风险并配置 2–10 名审批人；提交草稿时会按最新策略重新校验。
- 实现：`domain.ValidateApprovalPolicyWith`、`approval_policies` 表 + RLS、HTTP 策略接口、内存/Postgres 存储层二次校验。
- 文档：[高风险审批双人复核](docs/security/high-risk-approvals.md)、[权限矩阵 v1.5](docs/security/permission-matrix.md)、[内部安全测试报告](docs/security/security-test-report.md)。

```bash
cd apps/control-plane
GOWORK=off go test ./internal/domain -run 'ApprovalPolicy' -v
GOWORK=off go test ./internal/store -run 'HighRiskApprovalPolicy|TenantApprovalPolicy' -v
GOWORK=off go test ./internal/httpapi -run 'HighRiskApprovalPolicy|TenantApprovalPolicyAPI' -v
```

边界：高风险仅按审批类型判定，不按金额或数据量动态判定；租户策略上限 10 人，未接入审批超时/升级；双人复核不保证审批人岗位独立性；外部渗透测试与认证仍未完成。

### M6.9 Trivy 配置与镜像扫描

- 工具：Trivy 0.76.2，按发布方 checksums 校验安装；gitleaks 8.30.1 同步固定。
- 配置扫描：`trivy config` 对 `deploy/` Dockerfile HIGH/CRITICAL 0 findings，报告输出 `artifacts/trivy-config.json`。
- 镜像扫描：agentd scratch 镜像 tar 经 `trivy image`（vuln+secret，HIGH/CRITICAL，忽略未修复）扫描，0 vulnerabilities / 0 secrets。
- CI：`image` job 构建镜像、断言 `User=65532:65532`，并用 `aquasecurity/trivy-action` 扫描。
- 文档：[供应链与镜像二进制扫描](docs/security/supply-chain.md)、[内部安全测试报告](docs/security/security-test-report.md)。

```bash
npm run security
bash scripts/scan-image-binary.sh
```

边界：Trivy 覆盖 agentd 与加固 Postgres 镜像、deploy 配置；上游基础镜像见 M6.10 报告式扫描；Trivy DB 依赖 `ghcr.io/aquasecurity/trivy-db:2`；镜像与 SBOM 未签名。

### M6.10 外部基础镜像扫描（报告模式）

- `npm run security:base-images` 扫描 `artifacts/images/` 下的 Postgres/Redis 镜像 tar。
- 结果：Redis 7-alpine 0 条 HIGH/CRITICAL；Postgres 16-alpine 27 条上游 HIGH/CRITICAL（26 条 gosu Go 1.24.6 标准库、1 条 libxml2 2.13.9-r2）。
- 报告模式不阻断构建：需等待上游镜像重建或自建镜像；CI 新增 `base-images` job 上传 SARIF，持续跟踪修复。
- 文档：[供应链与镜像二进制扫描](docs/security/supply-chain.md)、[内部安全测试报告](docs/security/security-test-report.md)。

```bash
npm run security:base-images
```

边界：上游 `postgres:16-alpine` 的 CVE 仍未修复，但部署已切换到加固镜像；双人复核不覆盖基础镜像升级；镜像与 SBOM 未签名；外部渗透测试与认证仍未完成。

### M6.11 加固 Postgres 镜像（阻断模式）

- `deploy/images/postgres-hardened.Dockerfile` 基于 `postgres:16-bookworm`，用 Go 1.27.5 重建 gosu 1.20，消除官方镜像内嵌 Go 1.24.6 标准库的 26 条 HIGH/CRITICAL。
- 构建验证：`postgres --version` 为 16.16；`gosu postgres id` 为 `uid=999(postgres)`；Trivy image（vuln+secret）0。
- `deploy/compose/docker-compose.yml` 已改为构建并使用 `deos/postgres:16-hardened`。
- `npm run security:base-images` 对 `*-hardened` 镜像使用阻断模式（存在 HIGH/CRITICAL 即失败），外部上游镜像仍为报告模式。
- CI `postgres-image` job 构建镜像、验证版本与 gosu，并用 Trivy 阻断扫描；`base-images` job 继续跟踪上游修复。
- Dockerfile 未声明非 root USER：官方入口脚本需要 root 初始化数据目录后 gosu 降权；`DS-0002` 已在 `.trivyignore.yaml` 按文件精确豁免。
- 文档：[供应链与镜像二进制扫描](docs/security/supply-chain.md)。

```bash
docker build -f deploy/images/postgres-hardened.Dockerfile -t deos/postgres:16-hardened deploy/images
docker run --rm --entrypoint gosu deos/postgres:16-hardened postgres id
```

## M8 应用市场

- 目录与详情（M8.1）：应用元数据（卖点、权限、数据访问、SLA、定价与试用）、版本与更新日志、租户评价；安装/升级，升级新增 scope 需重新授权。
- 订阅计费（M8.2）：付费应用安装时可用钱包扣费开通订阅（`billing_ledger` 写 `entry_type=charge` 并带 `app_id`），支持试用、订阅、取消与到期续订；余额不足返回 402。
- 平台目录（M8.3）：新增 `platform` 平台运营角色与 `/v1/platform/apps` 上下架接口；下架后新租户不可见且无法安装，已安装租户仍可用；平台操作写入平台组织审计链。
- 自动续费与退款（M8.4）：`cmd/renewals` 以表所有者连接跨租户批处理到期订阅，余额充足续 30 天并写账本，余额不足或试用到期标记 `expired`；`POST /apps/{appId}/subscription/refund` 按剩余时间比例退款并立即结束订阅。
- 分发协议（M8.5，迁移 `0027`）：应用清单新增 `distribution`（内置/远程）与 `minCoreVersion`，`GET /orgs/{orgId}/apps` 同时返回 `coreVersion`；安装时校验最低核心版本（409 `CORE_VERSION_TOO_LOW`）；应用市场作为租户唯一入口禁止卸载（409 `CORE_APP_PROTECTED`）。
- 第三方应用沙箱仅预研，未开放第三方上传与执行。

## M9.1 Copilot

- 会话持久化：`copilot_conversations` / `copilot_messages` 按 org + user 双重隔离，`owner`/`admin` 也无法读取他人对话。
- 代理调用：控制面以调用者 JWT 代理 AI 网关 `/v1/chat/completions`，支持真实 SSE 流式输出与停止生成，token/成本落库；网关不可用返回 502 或内置模型清单，余额/预算不足返回 402。

## M9.2 受控工具调用

- 注册表：内置 `bids.search`、`approvals.list`、`bids.follow`、`approvals.create`、`decks.create`，按角色过滤后以 OpenAI `tools` 下发给网关。
- 执行：低危只读工具自动执行；高危写操作写入 `copilot_tool_calls`（org + user 双重隔离）并停在 pending，由发起人批准或拒绝；一次问答最多 3 轮工具循环。
- 流式事件：SSE 新增 `event: tool_request` / `tool_result`，新增 `POST /copilot/tool-calls/{id}/approve|reject`，审计记录 `copilot.tool.request/call/reject`；AI 网关移除 tools 拒绝逻辑，改为透传 `tool_calls`，mock 上游支持离线工具调用。

## M9.3 员工运行与调度

- 数据模型（迁移 `0018`）：`digital_employees`（组织级员工：岗位、模型、系统提示词、任务指令、工具白名单、cron 排班与时区、负责人）与 `employee_runs`（触发方式、状态机、输入/输出、token/成本、工具轨迹、trace）。
- 接口：员工 CRUD、启停、立即运行（202 + 后台执行）、运行历史/详情与今日汇总。
- 调度：内置调度器用 `SCHEDULER_DATABASE_URL`（表所有者，绕过 RLS）跨租户领取到期员工，`FOR UPDATE SKIP LOCKED` 防重复、启动时回收中断运行，按负责人身份签发 JWT 计费与审计；自动运行只下发低危只读工具，高危写操作以 `skipped` 记入轨迹。

## M9.4 桌面端协作接口

- 数据模型（迁移 `0019`）：`personal_access_tokens`（`deos_pat_` 前缀，仅存 SHA-256 哈希，含作用域、过期与吊销）、`desktop_tasks`（org + user 隔离，复用员工执行器）与 `desktop_webhooks`。
- 接口：令牌创建/列表/吊销、桌面员工选择、任务提交（202 + 后台执行）/列表/详情/取消、任务 SSE（`event: task` / `event: end` + 心跳）与回调管理。
- 令牌收敛：个人令牌只能访问 `/v1/me` 与 `/v1/orgs/{orgId}/desktop/**`，按 `desktop:task:read|write`、`desktop:events:read`、`desktop:webhook:manage`、`desktop:token:manage` 收敛，不能扩大角色权限。
- 回调签名：每配置独立密钥对「时间戳.请求体」做 HMAC-SHA256，携带 `X-DEOS-Timestamp`、`X-DEOS-Signature`（`t=...,v1=...`）与 `X-DEOS-Delivery`；地址默认拒绝内网/回环（`WEBHOOK_ALLOW_PRIVATE=true` 本地放开），失败重试并记录最近状态。
- 回收：服务重启时回收超过 30 分钟仍停留在 queued/running 的桌面任务。

## M9.5 WorkBuddy 设备接入协议

- 配对：`POST /v1/orgs/{orgId}/workbuddy/pairing-codes`（`device.manage`）生成 8 位一次性配对码（10 分钟有效）；`POST /v1/workbuddy/pair` 凭码换取 `wb_` 设备令牌，令牌只返回一次，服务端仅保存 SHA-256。
- 权限：新增 `device.read` / `device.manage` / `device.task`；管理员可配对与撤销，成员可查看设备并下发任务。
- 能力与心跳：设备通过 `POST /v1/workbuddy/devices/me/capabilities` 上报浏览器与能力清单；`/heartbeat` 返回服务端时间、排队/运行任务数与建议 30 秒心跳。
- 任务与租约：`POST /v1/orgs/{orgId}/workbuddy/tasks` 入队，设备通过 `/tasks/lease` 原子领取 60 秒租约；租约过期自动回队，实现断线重连。
- 事件：设备通过 `/tasks/{taskId}/events` 按 `seq` 幂等上报；前端可 `GET .../events?afterSeq=` 补拉，或订阅 `GET .../stream`（SSE，支持 `Last-Event-ID`，终态发送 `done`）。
- 安全：设备令牌只能访问 `/v1/workbuddy/devices/me/**`；配对码一次性；撤销立即失效；任务与事件按租户 RLS 隔离，跨租户返回 403。

## M9.6 浏览器共享会话

- 会话：`POST /v1/orgs/{orgId}/browser/sessions` 在指定设备上开一次会话，默认同时下发 `browser.session.open` 任务；设备拉起本机浏览器后通过 `POST /v1/workbuddy/devices/me/browser-sessions/{sessionId}` 上报 `cdpEndpoint`、`wsUrl`、`currentUrl`、`title` 与视口，状态由 `creating` 变为 `active`。
- 动作：`POST /v1/orgs/{orgId}/browser/sessions/{sessionId}/actions` 把 `browser.navigate`、`browser.click`、`browser.screenshot` 等动作转成 `browser.action` 设备任务，复用租约、`seq` 幂等事件与 SSE 续传，不新增第二套传输通道。
- 真人接管：`POST .../takeover` 让真人接手浏览器；接管期间 AI 动作返回 409 `SESSION_TAKEN_OVER`，设备上报的 `active/paused` 被忽略但仍更新页面地址，`{"takeover": false}` 释放后恢复 `active`。
- 关闭：`POST .../close` 关闭会话并下发 `browser.session.close` 回收本机浏览器，关闭幂等，动作与上报返回 409 `SESSION_CLOSED`，并写入 `browser.session.close` 审计。
- 隔离：会话表 `browser_sessions`（迁移 `0029`）按 `org_id` 走 RLS；设备令牌只能上报自身会话（`device_id` 不匹配返回 404）；控制面只保存 CDP 端点，不代理浏览器流量。
- 权限：查看需 `device.read`；创建会话、下发动作、关闭与释放接管需 `device.task`；发起接管额外要求 `device.manage`。

## M10.1 商机管理

- 数据模型：`opportunities` 保存标题、客户、地区、阶段、金额、概率、负责人、来源、预计成交与下次跟进；`opportunity_activities` 保存备注、电话、拜访、会议、邮件与阶段变更时间线，均按 `org_id` 走 RLS。
- 阶段：`lead` → `qualified` → `proposal` → `negotiation` → `won` / `lost`；进入 `won` 概率置 100，进入 `lost` 必须填写原因且概率置 0，重新打开会清空关闭时间与输单原因。
- 转换：`POST /v1/orgs/{orgId}/opportunities` 传 `sourceType=bid` + `sourceId` 即可从标讯继承标题、采购方、地区、预算与截止时间；`(org_id, source_type, source_id)` 唯一索引保证同一标讯只转换一次，重复转换返回 409。
- 统计：`GET /v1/orgs/{orgId}/opportunities/summary` 返回阶段分布、进行中金额、加权预测、赢单率、平均成交周期与负责人产出；加权金额只统计进行中商机，避免已关闭商机重复计入预测。
- 权限：`owner`/`admin`/`viewer` 可写；`auditor` 与三员角色只读。所有写操作写入审计链（`opportunity.create/update/stage/activity/delete`）。

## M10.2 员工账单与 Agent Gateway

- 员工账单按月聚合 `employee_runs` 与员工名下的终态桌面/Agent 任务（`desktop_tasks`，限定 `employee_id` 与终态），无 schema 变更：`GET /v1/orgs/{orgId}/billing/employees?month=YYYY-MM` 返回全员用量（运行、成功/失败、输入/输出/总 token、成本微单位、平均耗时）与按日趋势，并包含零用量员工；`GET /v1/orgs/{orgId}/employees/{employeeId}/billing` 返回单员工总计、按日、按触发方式（manual/schedule/desktop-api/agent-gateway）与最近员工运行。账期固定为 UTC 自然月，金额统一使用货币微单位。`employee_runs` 不保存运行时模型，因此不提供按模型拆分，避免编造数据。
- 账单读取权限与计费汇总一致：`owner`/`admin`/`viewer`/`auditor`/`sysadmin`/`secadmin`/`auditadmin` 均可读，当前不开放账单写操作。
- Agent Gateway v1（迁移 `0021`）：`POST /v1/orgs/{orgId}/agent/tasks` 提交任务，`GET /agent/tasks` 列表、`GET /agent/tasks/{id}` 详情、`POST /agent/tasks/{id}/cancel` 取消、`GET /agent/tasks/{id}/events` 订阅 SSE；复用 `desktop_tasks` 与员工执行器，响应固定带 `specVersion: agent-gateway/v1` 与 `usage`。
- 幂等：`Idempotency-Key` 头或 `body.externalId` 作为幂等键，同一 org+user 重复提交返回 200 与原任务，并带 `Idempotent-Replay: true`；重放不重复执行、不消耗日限额。`desktop_tasks` 增加 `external_id`、`idempotency_key`、`metadata`（≤4KB）与 `pat_token_id`。
- 限额：个人令牌新增 `dailyTaskLimit`（0 表示不限）；超过当日上限返回 429 `DAILY_TASK_LIMIT_EXCEEDED`。个人令牌新增 `agent:task:read|write|events` 作用域，令牌只能访问 `/v1/me` 与 `/v1/orgs/{orgId}/desktop|agent/**`，并继承用户角色，不能扩大权限。
- 事件与回调：Agent 任务终态同样触发 `task.finished` HMAC 签名回调；桌面端 `/desktop/**` 接口保持向后兼容。

## M10.3 审批深化

- 列表与汇总：审批列表支持状态/类型/关键词/待我处理/我发起筛选与分页，新增汇总指标。
- 流转能力：批量通过/驳回、租户审批模板、讨论留言、加签、转交与催办；待审批超过 24 小时标记超时，催办 30 分钟内只允许一次。
- 协作：加签/转交只能选择租户内 `owner`/`admin`/`viewer` 成员，且不能是申请人或已在审批链中的成员；演示租户新增 `member@deos.local` 业务成员便于演示。

## M10.4 权限深化

- 权限点鉴权（迁移 `0023`）：控制面端点改为校验权限点，内置 29 个权限点与 10 个系统角色（owner/admin/viewer/auditor/sysadmin/secadmin/auditadmin/platform/manager/member），支持租户自定义角色（`/permissions`、`/roles`）。
- 成员与数据范围：支持新增、禁用、部门、数据范围（全部/本部门/仅本人）与带到期时间的临时角色授权；到期后令牌与个人令牌立即失去权限并由后台回收。
- 敏感变更：非所有者变更 owner/admin 或修改敏感成员会生成 `permission_change` 审批，通过后在同一事务内生效；商机列表、汇总与写操作按数据范围过滤。

## M10.5 经营看板

- 接口：`GET /v1/orgs/{orgId}/dashboard?days=7|30|90`，默认 30 天；一次返回 `range`、`sales`、`cost`、`approvals`、`activity`、`trend` 与 `risks`，避免前端多次拼装口径。
- 销售：管道快照（进行中金额、加权预测、漏斗、负责人产出）与区间结果（赢单/输单、区间赢单率、平均成交周期）分开呈现，避免把存量管道与区间成交混在一起。
- 成本：区间 AI 账单（客户成本、上游成本、毛利、请求数）、钱包余额/可用与数字员工运行量、成功率、成本、活跃员工数；员工账单仍以员工明细接口为准。
- 协作：审批待办/超时、区间新建与决策、驳回率、平均处理时长（按最后一个决策步骤计时）；活动量包含新增商机、跟进记录、阶段推进与标讯跟进状态。
- 数据范围：销售与商机活动按 `dataScope` 过滤；成本、审批、标讯等组织级指标只在 `all` 范围返回，其余范围 `orgMetricsVisible=false`，成本/审批 `visible=false`。
- 风险：待审批超过 24 小时与商机下次跟进逾期会进入风险列表，按严重度与逾期时长排序，最多返回 10 项；Shell 风险明细弹窗展示全部条目。
- 权限：新增 `dashboard.read`，owner/admin/viewer/auditor 与兼容的 manager/member 可读；三员角色不可读。趋势按 UTC 自然日零填充。

## M10.6 汇报生产

- 周期：周报/月报按 Asia/Shanghai 取上一个完整自然周/月（周一至周日、自然月），手动汇报使用 `from`/`to` 自然日；同一租户、同一类型、同一周期只生成一份，重复触发返回已有汇报并带 `X-Report-Replayed=true`。
- 口径：严格复用 M10.5 看板聚合，`DashboardQuery` 新增可选 `From`/`To`（保持 `days=7|30|90` 兼容），汇报内保存指标快照，后续看板口径变化不影响历史汇报。
- 内容：模板板块可编排（核心指标、销售经营、AI 成本与员工、审批效率、业务活动量、风险提醒、结论与建议），生成结构化正文、摘要与结论；列表不返回完整指标与正文，详情返回全部。
- 导出与分发：`GET /reports/{id}/export?format=markdown` 下载 Markdown，前端打印视图输出 PDF；飞书使用群自定义机器人 Webhook（可选 HMAC-SHA256 签名），地址默认拒绝内网/回环，投递保留记录并按尝试次数退避重试（最多 3 次）。
- 调度：控制面启动后每 10 分钟扫描启用租户，按 `report_schedules` 幂等生成；投递 worker 每分钟处理待发送/失败记录。自动生成会为启用渠道补建投递，手动发送立即尝试一次。
- 权限：新增 `report.read`（owner/admin/viewer/auditor 与 manager/member）与 `report.manage`（owner/admin）；汇报属于组织级数据，`dataScope` 非 `all` 返回 403 `REPORT_SCOPE_FORBIDDEN`。

## M10.7 操作审计

- 动作留痕：浏览器会话创建/接管/释放/关闭、浏览器动作下发、设备配对/撤销/任务下发全部写入租户审计哈希链（迁移 `0030` 新增 `(org_id, action, created_at)` 与 `(org_id, actor_id, created_at)` 索引），payload 只落 SHA-256 哈希，原文不入库。
- 来源 IP：每条动作审计记录请求来源地址（优先 `X-Forwarded-For` 首段，退化到 `RemoteAddr`）；IP 不参与哈希，既有链校验结果不受影响。
- 审计查询：`GET /v1/orgs/{orgId}/audit` 支持 `action`、`resourceType`、`actorId`、`from`、`to`（RFC3339）过滤，响应回带生效的过滤条件，非法时间返回 400。
- 限流：内存令牌桶按 `org + 操作人 + 作用域` 隔离，会话创建 10 次/分钟、浏览器动作 60 次/分钟、设备任务下发 60 次/分钟，超限返回 429 并写 `*.rate_limited` 审计。
- 敏感动作审批：`browser.upload`、`browser.download`、`browser.file_input`、`browser.eval` 必须携带状态为 `approved` 的 `approvalId`，否则返回 428 `APPROVAL_REQUIRED`；审批不存在返回 404。
- 自动化覆盖：设备与浏览器会话的后端接口保留在控制面与 `tests/e2e/api-mock.ts`；对应前端与 E2E 用例随最小桌面下线。

## M0–M10 历史进度与当时的未完成项

以下记录对应早期里程碑。当时契约为 `0.27.0`，迁移至 `0030`。当前模块入口、验证要求和历史验收见 [开发文档](docs/development.md)。契约版本见 [版本清单](packages/contracts/versions.json)，数据库脚本见 [迁移目录](apps/control-plane/migrations)。

当时记录的未完成项：

1. **设备侧浏览器执行缺失**：控制面已下发 `browser.session.open`、`browser.action`、`browser.session.close` 任务，但 `services/tool-runner` 与 `services/workers` 仍是占位，没有真实驱动 CDP 的执行体。当前浏览器会话只在控制面与 Shell UI 层闭环，端到端需人工或 mock。
2. **M7 试点未开始**：依赖真实客户与验收闭环，是 Go/No-Go 门。
3. **M5 剩余项**：node-agent 直连 containerd API、镜像分发未实现。
4. **M6 剩余项**：外部渗透测试、镜像与 SBOM 签名、外部系统自动拉取审计锚点。
5. **M8 剩余项**：第三方应用沙箱仅完成预研。
6. **M3 剩余项**：1 万行级虚拟滚动、日报导出未实现。
7. **生产运维面**：SLO 看板、告警、RUM、回滚演练尚未落地。

## 目录

```text
apps/
  shell/              桌面 Shell（React + Vite）
  control-plane/      控制面（Go）
  ai-gateway/         AI 网关（Go）
  agentd/             租户守护进程（M5.2 已实现）
  node-agent/         节点运行时（M5.1 进程后端已实现）
packages/
  ui/                 设计系统组件
  tokens/             设计 token
  contracts/          OpenAPI 与 JSON Schema
services/
  tool-runner/        浏览器、文档、采集、媒体（占位，仅 README；设备侧执行待实现）
  workers/            异步任务（占位，仅 README）
deploy/
  compose/            本地依赖
  images/             镜像 Dockerfile
  scripts/            备份、迁移、压测脚本
docs/
  adr/                架构决策记录
  security/           威胁模型、权限矩阵、合规与安全测试报告
  runbooks/           运维手册
  mvp-scope.md        MVP 范围
tests/
  e2e/                Playwright 端到端用例
scripts/              校验脚本
```

## 质量门禁

- `npm run check` 必须全绿。
- Go 模块必须通过 `gofmt`、`go vet`、`go test`。
- 契约必须通过 JSON Schema / OpenAPI 校验。
- `node scripts/scan-secrets.mjs` 必须通过；`npm run security` 在 CI 阻断高危/严重依赖，并执行 govulncheck、gosec high/high 与 SBOM。
- 各类变更的必跑检查见 [开发文档](docs/development.md#验证入口)。

## 设计文档

- [OS 工作区设计与操作](docs/qiyao-os-workspace.md)
- [威胁模型 v1.1](docs/security/threat-model.md)
- [权限矩阵](docs/security/permission-matrix.md)
- [G 端合规清单](docs/security/compliance-checklist.md)
- [审计完整性](docs/security/audit-integrity.md)
- [高风险审批双人复核](docs/security/high-risk-approvals.md)
- [供应链与镜像二进制扫描](docs/security/supply-chain.md)
- [输入安全与 Prompt 注入基线](docs/security/input-security.md)
- [内部安全测试报告](docs/security/security-test-report.md)
- [MVP 范围](docs/mvp-scope.md)
- [生态接入契约 v1](docs/ecosystem-contract-v1.md)
- [远程应用运行时试点接入](docs/ecosystem-app-runtime-pilot.md)
- [ADR 索引](docs/adr/README.md)
- [M5.3 密度压测 Runbook](docs/runbooks/m5.3-density.md)
- [M5.4 容器后端 Runbook](docs/runbooks/m5.4-container-backend.md)
- [Linux 工作区容量与封闭试点清单](docs/linux-workspace-capacity-checklist.md)
- [工作区卷与控制面数据库备份恢复](docs/runbooks/workspace-backup-restore.md)
- [工作区运营信号与告警](docs/runbooks/workspace-ops.md)
