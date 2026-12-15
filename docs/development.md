# Digital Employee OS 开发文档

本仓库默认遵守企业级开发规范。需求、审查、测试与生产验收应能追溯到同一次变更。

## 接手项目

Digital Employee OS 提供 WebOS、租户控制面、官方模型网关和 Linux 工作区。七曜 Windows 客户端在独立的 `qiyao-desktop` 仓库。新对话从 [开发约定](../AGENTS.md) 核对 Git 状态，再按任务选一行。[领域术语](../CONTEXT.md)、[系统架构](architecture.md) 和 [架构决策](adr/README.md) 供跨模块变更查阅。[历史交接与验收](#历史交接与验收) 按记录中的提交和环境使用。[长期迭代优化 TODO](superpowers/plans/2026-12-04-ai-maintenance.md)

| 任务 | 实现入口 | 说明与验证 |
| --- | --- | --- |
| WebOS 桌面、文件预览与「我的应用」 | [Shell](../apps/shell/src/shell)、[应用注册表](../apps/shell/src/shell/appRegistry.tsx)、[个人应用宿主](../apps/shell/src/personal-apps) | [桌面与文件操作](qiyao-os-workspace.md)、[壁纸与桌面状态回归](../apps/shell/src/shell/desktopStore.test.ts)，`npm run check`、`npm run test:e2e` |
| 巡星演示（智能简报、数据分析、应用生成） | [演示窗口](../apps/shell/src/xunxing-demo/XunxingDemo.tsx)、[合成材料与统计](../apps/shell/src/xunxing-demo/scenarios.ts)、[报名册预览](../apps/shell/src/xunxing-demo/EnrollmentPreview.tsx) | [演示步骤](qiyao-os-workspace.md#巡星演示)、[组件回归](../apps/shell/src/xunxing-demo/XunxingDemo.test.tsx)、[本地验收](#2026-12-13-巡星演示验收) |
| 数字员工工作台 | [数字员工应用](../apps/shell/src/employees/EmployeeApp.tsx)、[应用注册表](../apps/shell/src/shell/appRegistry.tsx) | [桌面说明](qiyao-os-workspace.md#数字员工)、[实施计划](superpowers/plans/2026-12-07-employee-workbench.md)、[注册表回归](../apps/shell/src/shell/appRegistry.test.ts)、[浏览器回归](../tests/e2e/employees.spec.ts)，`npm run test:web`、`npx playwright test --config=playwright.config.ts tests/e2e/employees.spec.ts` |
| 网页访问与阅读 | [网页应用](../apps/shell/src/shell/SystemWeb.tsx)、[控制面 webaccess](../apps/control-plane/internal/webaccess) | [设计](superpowers/specs/2026-12-05-web-access-design.md)、[实施计划](superpowers/plans/2026-12-05-web-access-phase1.md)、[浏览器回归](../tests/e2e/web-access.spec.ts)，`npm run test:web`、`go -C apps/control-plane test ./internal/webaccess ./internal/config`、`go -C apps/control-plane test ./internal/httpapi -run TestWeb` |
| 网页会话续签 | [会话状态](../apps/shell/src/session/sessionStore.ts)、[页面生命周期](../apps/shell/src/App.tsx) | [会话状态回归](../apps/shell/src/session/sessionStore.test.ts)、[页面回归](../apps/shell/src/App.test.tsx)，核对到期前续签、休眠后恢复、跨标签切换账号，以及巡星在同账号续签后保留当前会话 |
| 账户菜单审计筛选 | [账号菜单](../apps/shell/src/shell/AccountMenu.tsx)、[会话状态](../apps/shell/src/session/sessionStore.ts) | [会话状态回归](../apps/shell/src/session/sessionStore.test.ts)、[浏览器回归](../tests/e2e/session.spec.ts)，核对连续筛选或重置后，列表和提示只跟随最后一次操作。重新打开菜单时恢复已应用的筛选条件 |
| 供应商、模型映射与结算 | [Web 管理端](../apps/shell/src/portal)、[AI 网关](../apps/ai-gateway)、[控制面存储](../apps/control-plane/internal/store)、[模型网关代理](../apps/control-plane/internal/httpapi/official_models.go) | [模型配置](qiyao-model-settings.md)、[流式调用与查询并发回归](../apps/control-plane/internal/httpapi/official_models_test.go)、[媒体恢复回归](../apps/ai-gateway/internal/gateway/official_journal_test.go)、[结算回归](../apps/control-plane/internal/store/postgres_billing_recovery_test.go)、[Postgres 集成验证](#postgres-集成验证)，在 Linux 运行控制面与网关 Go 测试 |
| 门户使用统计与用量仪表盘 | [使用统计页](../apps/shell/src/portal/ConsoleUsage.tsx)、[用量概览](../apps/shell/src/portal/CreditsOverview.tsx)、[计费汇总存储](../apps/control-plane/internal/store/memory_billing.go) | [设计](superpowers/specs/2026-12-05-portal-usage-statistics-design.md)、[实施计划](superpowers/plans/2026-12-05-portal-usage-statistics.md)、[页面回归](../apps/shell/src/portal/ConsoleUsage.test.tsx)、`npm test --workspace @deos/shell`、`go -C apps/control-plane test ./internal/store ./internal/httpapi` |
| 巡星对话、桌面 Pi 引擎和兼容协议 | [dialog](../apps/control-plane/internal/cloudagent/dialog)、[官方网关适配](../apps/control-plane/internal/cloudagent/dialogofficial)、[Pi 引擎与 Node 宿主](../apps/control-plane/internal/cloudagent/qiyaoengine) | [巡星运行](runbooks/xunxing-dialog.md)、[运行框架本地验收](runbooks/xunxing-dialog.md#2026-12-11-巡星运行框架本地验收)，用 Node.js 24 运行 `npm run test:xunxing` |
| 每用户 AI 引擎 | [工作区运行时策略](../apps/control-plane/internal/workspace/idle.go)、[dialog 工作区引擎宿主](../apps/control-plane/internal/cloudagent/dialog/workspace_engine.go)、[node-agent 引擎端点](../apps/node-agent/internal/httpapi/router.go)、[工作区设置开关](../apps/shell/src/shell/WorkspaceRuntimePolicySettings.tsx) | [设计](superpowers/specs/2026-12-06-per-user-ai-engine-design.md)、[实施计划](superpowers/plans/2026-12-06-per-user-ai-engine.md)、[本地验收](runbooks/linux-workspace-local-acceptance.md#2026-年-12-月-6-日-每用户-ai-引擎)，`go -C apps/control-plane test ./internal/httpapi ./internal/cloudagent/... ./internal/config`、`go -C apps/node-agent test ./...`（Linux） |
| 巡星定时简报与官方结算 | [cloud-agent-worker](../apps/control-plane/cmd/cloud-agent-worker)、[工具代理](../apps/control-plane/internal/cloudagent/tools) | [官方模型与定时简报](runbooks/xunxing-local-acceptance.md#官方模型与定时简报)，`pwsh -File deploy/local/formal-workspace-smoke.ps1 -VerifyScheduledBrief` |
| 官方应用市场与协作室 | [官方应用](../apps/shell/src/official-apps)、[应用图标](../apps/shell/src/shell/AppArtwork.tsx)、[协作室 API](../apps/control-plane/internal/httpapi/collaboration_room.go) | [简报分享](runbooks/xunxing-local-acceptance.md#官方模型与定时简报)、[本地整版体验与验收](runbooks/xunxing-local-acceptance.md#本地整版发布体验与验收)，`npm run test:web` |
| 企业演示门禁与 47 应用验收 | [工作区冒烟入口](../deploy/local/formal-workspace-smoke.ps1)、[演示用例](../tests/formal-workspace) | [企业演示门禁](runbooks/xunxing-local-acceptance.md#企业演示门禁)、[47 项验收矩阵](runbooks/qiyao-release-acceptance-matrix.md)、[完整交付实施计划](superpowers/plans/2026-12-04-qiyao-os-full.md)、[企业云端桌面计划](superpowers/plans/2026-12-05-enterprise-cloud-desktop.md)，`pwsh -File deploy/local/formal-workspace-smoke.ps1 -VerifyScheduledBrief -VerifyEnterpriseDemo` |
| 巡星生成 Linux 应用、预览与发布 | [应用运行时](../apps/control-plane/internal/programapp)、[Web 会话入口](../apps/control-plane/internal/httpapi/personal_program_web.go) | [个人应用](qiyao-xunxing-personal-apps.md)、[松墨账本验收](qiyao-xunxing-personal-apps.md#松墨账本验收)、[窗口设计](superpowers/specs/2026-12-07-program-window-confinement-design.md)、[实施计划](superpowers/plans/2026-12-07-program-window-confinement.md)，窗口-only 验收：个人程序只在 WebOS 窗口预览和打开，不提供浏览器标签入口 |
| 工作区 AI 接入与密钥 | [门户 API 密钥页](../apps/shell/src/portal/ConsoleApiKeys.tsx)、[workspaceai](../apps/control-plane/internal/workspaceai)、[AI 代理](../apps/control-plane/internal/httpapi/ai_proxy.go) | [设计](superpowers/specs/2026-12-07-workspace-ai-access-design.md)、[实施计划](superpowers/plans/2026-12-07-workspace-ai-access-phase1.md)、[模型配置](qiyao-model-settings.md#工作区与程序的-ai-接入)、[个人应用](qiyao-xunxing-personal-apps.md#程序中的-ai-调用)，`go -C apps/control-plane test ./internal/workspaceai ./internal/httpapi ./internal/config`、`npm test --workspace @deos/shell -- ConsoleApiKeys`、`npm run test:contracts` |
| Linux 工作区、终端与持久卷 | [控制面工作区](../apps/control-plane/internal/workspace)、[节点](../apps/node-agent) | [真实 Linux 工作区验收](runbooks/linux-workspace-local-acceptance.md)，在 Linux 运行节点 Go 测试 |
| 数据库迁移、租户隔离或计费存储 | [控制面迁移](../apps/control-plane/migrations)、[控制面存储](../apps/control-plane/internal/store) | [Postgres 集成验证](#postgres-集成验证)，检查真实应用角色与数据升级 |
| 桌面任务中断恢复与操作确认 | [控制面启动](../apps/control-plane/cmd/server/main.go)、[桌面任务存储](../apps/control-plane/internal/store/postgres_desktop.go)、[任务回收](../apps/control-plane/internal/store/employee_schedule.go) | [状态流转](architecture.md#桌面任务恢复与操作确认)、[周期回收测试](../apps/control-plane/cmd/server/desktop_recovery_test.go)、[Postgres 回收与事务回滚测试](../apps/control-plane/internal/store/postgres_desktop_recovery_test.go)。按 [Postgres 集成验证](#postgres-集成验证) 使用一次性数据库运行。 |
| API 变更和 Windows 客户端联调 | [控制面 HTTP](../apps/control-plane/internal/httpapi)、[版本化 OpenAPI](../packages/contracts/openapi)、桌面仓库的 `AGENTS.md` | [桌面 API 契约](adr/0012-desktop-api-contract.md)、[兼容检查与发布门禁](runbooks/openapi-release-compatibility.md)、[桌面联调手册](qiyao-desktop-pilot-runbook.md)，`npm run test:contracts` 验证结构与公开路由，`npm run test:contracts:compatibility` 比较[已发布规格](../packages/contracts/README.md)，桌面回放按联调记录核对 |
| 服务间令牌与生产回滚 | [控制面配置](../apps/control-plane/internal/config/config.go)、[生产部署脚本](../deploy/cloud/host/deos-deploy) | [令牌边界手册](runbooks/internal-token-boundaries.md)、[生产发布与回滚](../deploy/cloud/GITHUB-DEPLOYMENT.md#回滚)，`go -C apps/control-plane test ./internal/config ./cmd/cloud-agent-worker`、`python -B -m unittest discover -s deploy/cloud` |
| 桌面任务产物与候选工作区验收 | [任务产物写入器](../apps/control-plane/internal/workspace/task_artifacts.go)、[候选工作区演练](../deploy/cloud/rehearse_workspace.py) | [候选镜像演练](../deploy/cloud/GITHUB-DEPLOYMENT.md#候选镜像演练) 验证真实容器启停和持久卷；[真实 Linux 工作区本地验收](runbooks/linux-workspace-local-acceptance.md) 覆盖浏览器和终端。 |

## 2026-12-13 活动复盘图与文字交付

基线 `1db79e5`，功能提交 `3c0b972`。保留[巡星演示](qiyao-os-workspace.md#巡星演示)的本地 CSV 入口，[统计与汇报文字](../apps/shell/src/xunxing-demo/scenarios.ts)同时区分最低到场率与最多未到场人次，[PNG 生成](../apps/shell/src/xunxing-demo/attendanceReport.ts)使用浏览器 Canvas。操作见[活动到场复盘](qiyao-os-workspace.md#活动到场复盘)。没有新增接口、云端调用或数据持久化。

- Windows 本地 Node.js 24.20.0，`npm test --workspace @deos/shell -- --maxWorkers=5` 通过 169 份文件共 1,378 项测试，包含[巡星演示回归](../apps/shell/src/xunxing-demo/XunxingDemo.test.tsx)。构建、契约、改动目录 ESLint 与 Prettier 均通过。仓库全量格式检查的已有问题见下节。
- Chrome 158.0.8127.109 加载 WebOS 构建和模拟控制面。下载样表再导入，输出 1080×1650 示例 PNG 和汇报文字。将四场表换成三场合成表，汇总从 75.0% 改为 90.0%，最低到场率 50.0%，最多未到场 12 人次。把到场数改为大于报名数后，不再展示导出按钮。本次浏览器操作未观察到接口写请求。
- 另在 1366×810、390×844 两种视口离线复测独立体验文件。手动复制回退、再导入、13 场明细上限和恢复样例均通过。未使用真实客户数据、付费模型或生产环境。未验证真实付费意愿、节省工时及私有化部署。

## 2026-12-13 巡星演示验收

本地 `main` 基线 `cb479a8`，功能提交 `13ec795`。个人桌面、启动台和命令面板使用同一个系统应用入口，团队系统应用列表不增加此项。复用 [CSV 解析与下载](../apps/shell/src/official-apps/tabular-import/csv.ts)、[记录型应用](../apps/shell/src/personal-apps/PersonalRecordsApp.tsx)和[巡星输入框](../apps/shell/src/shell/XunxingAgent.tsx)。只新增前端本地状态，未改控制面、计费、定时任务或 Windows 客户端。

- Windows 本地使用 Node.js 24.20.0。用 `npm test --workspace @deos/shell -- --maxWorkers=5` 验证 169 份测试文件、1,375 项测试全部通过。首轮发现并更新旧的启动台数量断言，新增按名称搜索验证。一次管理回执时序断言失败，未改回执逻辑，定向和限并发全量复验通过。契约测试 7 项和 `npm run build` 通过。
- Chrome 158.0.8127.109 加载 WebOS 构建，使用 [模拟控制面](../tests/e2e/api-mock.ts)及虚构数据。在 1440×900 和 390×844 下从个人桌面进入三个场景，核对草稿只含更正后的推荐，剪贴板使用测试替身。下载样表后选入两行合成 CSV，整体到场率从 75.0% 变为 55.0%。到场人数超过报名人数时报告行号并移除旧结果。报名册能新建和签到，切换场景保留录入，重置恢复样例。
- 1280×800 启动台搜索、简报追加材料后带入六条公告、关闭窗口再开清空试填记录均通过。另核对普通对话和制作模式预填，已有草稿不被替换，导入内容不进入巡星。打开巡星会执行已有的工作区初始化，未观察到发送消息、构建或发布请求。
- 原目录的 `npm run check` 在 ESLint 扫描未入库的旧工作树及出图脚本时中止。用 Git 索引导出仅含本次源码的副本，以 `VITEST_MAX_WORKERS=6` 复验。Lint 无错误，类型、1,375 项 Web 测试、契约和构建均通过。最终格式检查仅报告既有的 `apps/control-plane/internal/cloudagent/qiyaoengine/runtime.cjs`，与基线文件对象相同。本次改动的源码格式均通过，未修改无关文件。
- 本次未调用付费模型，未接触真实客户数据或远端环境。未验证真实模型生成的质量、持续离岗、云端续跑、真实个人应用发布或生产可用性。

## 分支与协作

两个项目的分支、协作、契约和交付规则见 [开发约定](../AGENTS.md)。OS 通过 GitHub PR 审查和 CI 合入主线，七曜桌面的未发布工作可先整合到本地 `main`。联调选用包含所需功能的明确提交。

PR 记录变更目的、影响范围、关联提交、验证结果和发布风险。对应提交通过 CI 并完成代码审查后合并。

七曜桌面与 OS 的公开接口沿用同一 HTTPS 入口，以 OS OpenAPI 发布版本化契约。跨仓库变更按 SDK、兼容检查和双向契约测试的约定协作。首批实施范围和分工见 [桌面端与 OS 的 API 契约](adr/0012-desktop-api-contract.md)。

## 干净检出验收

首页、DLC 和更新日志的顶部导航都提供「源代码」链接。自部署修改版时，请在 [PublicSite.tsx](../apps/shell/src/portal/PublicSite.tsx) 中将链接更新为本次部署对应的完整源码地址，同步[导航测试](../apps/shell/src/portal/PublicSite.test.tsx)后重新构建。

先确认实际检出包含任务依赖的提交。首次安装前端依赖用 `npm ci`，运行 `npm run check` 验证 Web、契约和构建。

Windows 上首次验证真实 Linux 工作区，准备 Node.js 24、PowerShell 7 和使用 Linux amd64 容器的 Docker Desktop。在仓库根目录执行：

```powershell
npm ci
npx playwright install chromium
pwsh -File deploy/local/formal-workspace-smoke.ps1
```

该入口创建唯一实例和独立的回环端口，从当前检出构建，迁移该实例的数据库，并用真实 nerdctl 节点验证登录、终端写入、文件读取、工作区启停和容器 Web 入口。首次运行可能下载构建依赖、固定版本的运行时和镜像。只使用种子账号和本地模型替身。结束后停止本次实例，保留其独立卷。

默认定时简报与 47 应用矩阵之后，同一隔离实例可追加企业演示门禁。它要求 `-VerifyScheduledBrief`，先运行默认应用套件，再用第二组 Playwright 用例验证企业演示，复用同一合成实例、模型替身、夹具和清理流程：

```powershell
pwsh -File deploy/local/formal-workspace-smoke.ps1 -VerifyScheduledBrief -VerifyEnterpriseDemo
```

订单重放与 drafthold、浏览器关闭简报、权限问答转人工、双账号计划项以及宽度/键盘和当前证据见[企业演示门禁](runbooks/xunxing-local-acceptance.md#企业演示门禁)。

网关供应商、巡星任务和桌面联调用各自的验收入口。上述工作区冒烟使用固定模型替身，正式网关和巡星工作器由单独实例验证。节点进程重启、故障注入和权限矩阵按运行手册单独验收。[真实工作区手册](runbooks/linux-workspace-local-acceptance.md) · [巡星对话验收](runbooks/xunxing-dialog.md#本地验收)

## 本地开发一键启动

公开版本的本地 Compose 模型出口默认使用保留域名 `models.example.invalid`，不会接通原开发环境的模型代理。使用外部模型时，在 [出口服务](../deploy/local/wanyou-egress.py) 和 [构建脚本](../deploy/local/compose-wanyou-overlay.py) 中将该域名替换成同一个已核准的上游主机名。只填主机名，保留 HTTPS、443 端口和单主机校验。配置模型和凭据后，按下文重建并重启相关服务。模型调用可能产生费用。使用本地模型替身时无需配置此项。

已有 **qiyao-local-dev** 环境在 Docker Desktop 的 **Containers** 中启停。展开项目可以查看 Web、控制面与 AI 网关、PostgreSQL、Linux 节点、巡星后台、API 转发和供应商专用出口。

启动后使用 [七曜 Web](http://127.0.0.1:5173/)、[模型配置](http://127.0.0.1:5173/console/models) 或 [OS 工作区](http://127.0.0.1:5173/console/os)。控制面就绪检查为 [本地 API](http://127.0.0.1:18981/readyz)。Web 使用仓库源码，保存前端改动即可热更新。

也可从仓库根目录执行同样的整组操作。已有实例沿用当前的 Compose 文件组合。为个人应用制作启用七曜 AI 引擎或 Linux Web 程序时，使用下文对应的叠加配置。

```powershell
docker compose -f deploy/local/compose.yaml up -d --wait --build
docker compose -f deploy/local/compose.yaml ps
docker compose -f deploy/local/compose.yaml stop
docker compose -f deploy/local/compose.yaml start --wait
```

日常用 **Stop / Start** 保留 Docker Desktop 中的项目入口。数据库、工作区和模型配置保存在本机持久卷。巡星随项目启动，继续使用调度数据库现有角色。网关的模型适配设置写入控制面持久卷 `qiyao-local-dev-api-state` 内的 `runtime/config/model-adapters.json`（`AI_GATEWAY_MODEL_ADAPTERS_FILE`）；重建 Go 运行时只替换同卷的 `runtime/bin`，不会清除该文件。本地采纳的网关配置默认没有启用的 OpenAI 兼容上游，因此「模型适配」区块显示空状态。

需要为个人应用制作启用七曜 AI 引擎和 Linux Web 程序时，用一条命令启动三层配置。程序层的前置条件见下文叠加配置说明。

```powershell
npm run compose:full
npm run compose:full:stop
```

代码更新后，卷内的 Go 二进制不会自动更新，需要重建运行时就地替换，再重启整组服务。迁移需要 PostgreSQL 在线，因此先启动数据库再执行 `-Action Migrate`；节点二进制来自本机交叉编译，工作区镜像变化时还要按「工作区镜像准备」重建并导出 `workspace.tar`。构建期无法访问 Go 模块代理时，把 `DEOS_LOCAL_GO_MODULE_DOWNLOAD` 指向本机 `go env GOMODCACHE` 下的 `cache/download`。

```powershell
npm run compose:full:stop
pwsh -File deploy/local/compose-rebuild.ps1 -Action Build
docker compose -f deploy/local/compose.yaml up -d postgres
pwsh -File deploy/local/compose-rebuild.ps1 -Action Migrate
$env:GOOS = 'linux'; $env:GOARCH = 'amd64'; $env:CGO_ENABLED = '0'
go -C apps/node-agent build -o "$env:LOCALAPPDATA/DeosFormalRuntime/xunxing-v0/artifacts/node-agent" ./cmd/node-agent
Remove-Item Env:GOOS, Env:GOARCH, Env:CGO_ENABLED
npm run compose:full
```

节点制品目录可用 `DEOS_LOCAL_NODE_ARTIFACTS` 覆盖；替换 `node-agent` 后重启节点容器才会生效。

<details>
<summary>首次接管已有本地开发环境</summary>

准备运行 Linux amd64 容器的 Docker Desktop 和 PowerShell 7.4。接管脚本需要现有的 PostgreSQL、工作区和巡星配置卷、适用的节点制品、本地 Docker 网络以及旧 API 容器。节点制品默认读取 `%LOCALAPPDATA%/DeosFormalRuntime/xunxing-v0/artifacts`，可用 `DEOS_LOCAL_NODE_ARTIFACTS` 指定已准备的目录。新机器从 [干净检出验收](#干净检出验收) 启动隔离环境。

先确认巡星无在途任务，退出占用 5173 的旧 Vite。停止旧的 API 转发、巡星、控制面与网关、真实节点、数据库和供应商出口，保留旧容器及数据卷。切换时终端连接会断开。仓库根目录执行下面两步。

```powershell
pwsh -File deploy/local/compose-adopt.ps1
docker compose -f deploy/local/compose.yaml up -d --wait --build
```

接管脚本通过 Docker 把已有 API 的配置和二进制复制到受限的本地持久卷，原容器保持可用作回退。Compose 继续挂载原数据库、节点和巡星配置卷。任一时刻仅运行一套共享这些卷的服务。回退时先停整组 Compose，再启动原数据库、节点、供应商出口和 API 容器。旧 API 的容器入口只需保活，还要按原方式执行容器内 `/app/start-service.sh gateway` 与 `/app/start-service.sh control`，然后恢复旧巡星、API 转发和宿主 Vite。

</details>

<details>
<summary>更新代码和本地数据库</summary>

前端由 Vite 在容器内热更新。控制面、网关或巡星 Go 源码变更后，按下面顺序重建本地二进制。节点二进制及镜像按真实工作区手册更新节点制品后再启动。

```powershell
docker compose -f deploy/local/compose.yaml stop web relay dialog-worker api
pwsh -File deploy/local/compose-rebuild.ps1
docker compose -f deploy/local/compose.yaml up -d --wait --build
```

重建会复用 Docker 本地卷 `qiyao-local-dev-go-build-cache` 中的 Go 编译缓存，首次编译会填充缓存。

本次变更含数据库迁移时，重建后、启动 API 之前运行 `pwsh -File deploy/local/compose-rebuild.ps1 -Action Migrate`。PostgreSQL 需保持运行，迁移沿用已有本地调度配置提供的数据库连接。离线编译可用 `DEOS_LOCAL_GO_MODULE_DOWNLOAD` 指向本机 Go 模块下载缓存。

个人应用首启需要迁移 0043 至 0045。计费的滞留预扣查询使用迁移 0046 的索引。Compose 会对 API 和巡星工作器使用同一个 `DEOS_PERSONAL_APP_BUILD_ENABLED` 开关，本地默认开启。在普通会话中明确要求制作的应用首次完成后可从桌面打开。在原会话中续改会生成同一应用的候选版本；发布后原图标打开新版。启动台中的「我的应用」提供预览和版本管理。在新的普通会话中按名称打开已发布的应用，与双击桌面图标使用同一发布记录。[个人应用说明](qiyao-xunxing-personal-apps.md)

基础 Compose 的巡星工作器已带 Node.js 24。普通巡星对话选用声明 `tools` 能力的模型时直接使用桌面 Pi 引擎。要在制作个人应用时也启用 Pi，先核对巡星模型的 `tools` 能力，再按上文重建 Go 二进制并启用下列叠加配置。工具探测与构建测试的付费调用先取得授权。

```powershell
docker compose -f deploy/local/compose.yaml -f deploy/local/compose-qiyao-ai-engine.yaml up -d --wait --build
```

后续使用同一组 Compose 文件。要恢复单轮构建，使用基础 Compose 文件重新创建巡星工作器。

叠加配置把 `DEOS_QIYAO_AI_ENGINE_MODE` 默认设为 `workspace`，让个人应用构建在用户启用了 AI 引擎的工作区容器内执行。未启用时提示「请先在工作区设置中启用 AI 引擎。」工作区忙、启动中或引擎不可用时显示对应原因。`worker` 让巡星工作器运行构建引擎，`off` 使用基础构建流程。显式模式优先。未设置时，`DEOS_QIYAO_AI_ENGINE_ENABLED=true` 对应 `worker`，其余情况使用 `off`。个人工作区的「AI 引擎」开关默认关闭，仅所有者可在 `workspace` 模式下开启。[每用户 AI 引擎验收](runbooks/linux-workspace-local-acceptance.md#2026-年-12-月-6-日-每用户-ai-引擎)

本地验证 Linux Web 程序时，先更新节点制品，并在节点的 nerdctl/containerd 导入 `python:3.12-alpine`。等待现有个人应用构建结束后，在七曜AI引擎配置后叠加程序配置。它为 API 和巡星使用同一个预装运行镜像。保留相同的 Compose 项目、数据库和持久卷。

```powershell
docker compose -f deploy/local/compose.yaml -f deploy/local/compose-qiyao-ai-engine.yaml -f deploy/local/compose-qiyao-programs.yaml up -d --wait --build
```

程序的预览和启动台入口默认使用 `http://ws-{id}.localhost:18981`。本地 API 转发保留浏览器请求的 `Host`，控制面据此访问对应应用。WebOS 默认从 `http://127.0.0.1:5173/console/os` 打开，程序窗口只允许该工作台来源嵌入程序。调整 WebOS 的主机名或端口时，同步设置 `PERSONAL_PROGRAM_FRAME_ORIGIN`。调整程序来源时，通过 `DEOS_LOCAL_WORKSPACE_WEB_ORIGIN` 保留地址中的 `{id}` 占位符。

巡星此时可以从对话生成 Linux Web 程序。候选绑定通过入口检查的源码版本。预览使用临时数据目录，正式版使用应用独立的 Linux 持久卷。旧记录型应用也从「我的应用」打开。[松墨账本验收](qiyao-xunxing-personal-apps.md#松墨账本验收)

</details>

<details>
<summary>查看服务状态与日志</summary>

```powershell
docker compose -f deploy/local/compose.yaml ps -a
docker compose -f deploy/local/compose.yaml logs --tail 100 web api node dialog-worker wanyou-egress
```

「获取模型失败」时先看 `api` 和 `wanyou-egress` 的状态。供应商目录查询经专用出口走 HTTPS。页面的「已保存」表示凭据已存储，网络和凭据是否可用以目录查询结果为准。模型推理、路由测试和点数结算分别按 [模型配置说明](qiyao-model-settings.md#平台-web-后台) 验证。

</details>

独立的真实 Linux 工作区验收按 [工作区验收手册](runbooks/linux-workspace-local-acceptance.md) 运行。

## 验证入口

- Web 工作台运行 `npm run check`，接口契约可单独运行 `npm run test:contracts`。桌面使用的 `/v1` 发布兼容性运行 `npm run test:contracts:compatibility`，安装与基线规则见 [契约检查说明](../packages/contracts/README.md)。生态套件契约 v1（清单、包格式与冻结版本）见 [生态接入契约](ecosystem-contract-v1.md)。
- 在 Linux 或 WSL 运行 `npm run check:repo`，检查 Web、Go 和仓库静态规则，包括本地文档链接与导航锚点。只需检查文档时可单独运行 `npm run check:docs`。改变模块入口、用户操作、契约、配置或验收方式时，同步更新任务索引指向的现有文档。
- WebOS 交互回归运行 `npm run test:e2e`（Playwright + Chromium），使用前端夹具。涉及真实工作区生命周期、终端、持久卷或权限时补跑 [真实工作区验收](runbooks/linux-workspace-local-acceptance.md)。
- 真实栈浏览器冒烟运行 `npm run test:e2e:real-stack`：脚本创建一次性 PostgreSQL、应用迁移、启动真实控制面，再用 Chromium 完成登录、目录、身份与审计读取；同一用例把桌面收到的每个 `/v1` JSON 响应对照 `packages/contracts/openapi/control-plane.v1.yaml` 校验，未登记的操作或字段漂移直接失败。需要本机 Docker 与已安装的开发依赖。
- 模块边界由 `npm run lint` 和 `go test ./scripts/check-module-boundaries_test.go` 检查。两项检查均接入 [CI](../.github/workflows/ci.yml)。
- Go 全量检查在 Linux 环境运行 `npm run check:go`。涉及鉴权、会话、租户边界、迁移或计费时再运行 [Postgres 集成验证](#postgres-集成验证)。
- `npm run check:full` 包含仓库、Web、Go、Postgres、浏览器和性能验证。运行时变更另按 [真实工作区验收](runbooks/linux-workspace-local-acceptance.md) 补充验证。
- 云端 OS 默认界面见 [OS 工作区骨架](qiyao-os-workspace.md)。旧验证入口与简报地址都重定向到 `/console/os`。
- 官网 DLC 示例发布运行 `python -B -m unittest discover -s deploy/cloud -p test_catalog.py`。本地联调用 `python deploy/cloud/catalog.py --root <本地发行目录> publish-examples` 上架，并把控制面的 `QIYAO_CATALOG_DIR` 指向同一目录。Compose 部署的目录设置见 [上架官网示例](../deploy/cloud/README.md#上架官网示例)。
- 涉及七曜的跨仓库功能先验证 OS 接口，再用明确的桌面提交构建 Windows 客户端。按受影响入口核对授权回跳、组织权限、模型调用和点数结算，并记录两端提交、验证环境和待验事项。[桌面联调手册](qiyao-desktop-pilot-runbook.md) · [七曜桌面接入文档](qiyao-desktop-integration.md)

### Postgres 集成验证

在 Linux 或 WSL 的仓库根目录使用 `npm run check:postgres` 运行控制面集成套件。要定位具体回归，给同一个启动器传 Go 测试参数，并选择当前操作系统支持的包：

```bash
go -C apps/control-plane run ./cmd/test-postgres ./internal/store -run TestPostgresBillingRecoversExpiredHolds -count=1 -v
```

需要可用的本机 Docker 和与 CI 一致的 Go 工具链。启动器为本次运行创建专用临时 PostgreSQL，给同一临时库提供迁移角色和受 RLS 约束的应用角色，再执行测试。集成测试会清理应用表，日常开发库、验收实例库和服务部署库各自独立。应用连接角色会在启动时校验：超级用户、带 `BYPASSRLS` 或拥有租户关键表的角色会被拒绝启动；迁移与员工调度的高权限连接不与对外服务共用。验收记录写明实际通过和跳过的场景。

官方内置应用用 [用户状态接口](../packages/contracts/openapi/control-plane.v1.yaml) 保存每个组织账号的 JSON 对象。提交时携带读取到的版本号，冲突时重新读取后再编辑。请求上限为 256 KiB。已有安装在市场隐藏后仍可访问，卸载后暂停访问，重装后恢复原状态。验证命令为 `go -C apps/control-plane run ./cmd/test-postgres ./internal/httpapi -run '^TestPostgresOfficialAppStateAPI$' -v`，覆盖账号与组织隔离、并发写入、请求限制和撤权。

协作室白板由房间成员共享。首次读取返回版本 `0` 和空对象，第一次保存后才持久化。保存时携带读取到的 `revision`，冲突后重新读取房间版本。请求上限为 256 KiB。运行 `go -C apps/control-plane run ./cmd/test-postgres ./internal/httpapi -run '^TestPostgresCollaborationRoomAPI$' -v` 验证两人同时保存、提交途中撤销成员权限和组织隔离。[协作室白板处理器](../apps/control-plane/internal/httpapi/collaboration_whiteboard.go)

PPT 生成器首次保存时随请求发送 `Idempotency-Key`。在同一组织账号下重试相同内容会返回原创建回执。编辑已保存文稿时使用读取到的 `version` 组成 `If-Match`。如果另一会话已保存，新提交会返回 `412`。用户仍可编辑或导出本地内容，确认后可重新载入已保存版本。两个请求头都是可选的，既有调用方式继续可用。运行 `go -C apps/control-plane run ./cmd/test-postgres ./internal/httpapi -run '^TestPostgresDeckSaveConcurrency$' -count=3 -v` 验证一次创建和审计、账号与组织隔离，以及并发竞争只落库一份修改。

改动迁移时，在提交后运行 `node scripts/check-migrations.mjs <已核对的基线提交>` 检查历史文件和新编号。涉及旧版 0042 时，由独立临时库运行 `go -C apps/control-plane run ./cmd/test-postgres ./internal/db -run '^TestMigrationReconcilesLegacyConversationRuns$' -v`，核对原有记录、索引、角色权限及重复升级。

## 凭据与生产发布

- 使用受管凭据存储、GitHub Actions Secrets 或主机权限受限的配置提供最小权限凭据。生产 Git 拉取使用只读 Deploy Key，私有 GHCR 镜像拉取使用独立的包读取凭据。避免将真实凭据写入仓库、聊天、PR、命令行参数或日志。凭据泄露后立即撤销并轮换。
- 发布前确认备份覆盖数据库、发行目录、模型适配卷和环境配置，并记录上一版成功 SHA。核对 `main` 目标 SHA 对应的推送 CI 已成功。CI 构建并扫描生产镜像，把通过验证的镜像推送至私有 GHCR。由 `Promote production` 核验同次 CI 的镜像摘要，把对应 SHA 晋级到 `deploy/production`。生产主机拉取选定镜像，执行迁移和健康检查。[生产发布手册](../deploy/cloud/GITHUB-DEPLOYMENT.md)
- 发布后核对主机记录的 `last-successful-sha` 与晋级 SHA 一致，迁移退出码为 0，公网 HTTPS `/readyz` 返回 `200` 且状态为 `ready`。验证本次受影响的用户入口或接口，记录 CI、晋级和验收结果。失败时保留已有成功记录：可修复时按发布手册通过经验证的新提交前进；已上线版本出现可复现回归且目标版本有批准记录时，按[回滚流程](../deploy/cloud/GITHUB-DEPLOYMENT.md#回滚)显式退回，不移动生产分支、不撤销迁移。确需恢复数据时按备份独立处理。[生产上线验收](../deploy/cloud/GITHUB-DEPLOYMENT.md#上线验收)

## 历史交接与验收

### 2026-12-10 桌面任务产物与候选工作区镜像

- 基线 `95a0224`，产物写入重构 `c1b927d`，四个候选镜像均从 `3f999ff` 构建并携带该提交的完整 revision。环境为 Windows、Go 1.27.5、Docker Desktop 的 Linux amd64 容器，以及隔离的 PostgreSQL 和模拟模型网关。
- 用登录后的控制面 API 创建并启动工作区，从容器内写入随机内容；停止后检查实际容器已退出，通过文件 API 读回原内容。再次启动后从容器内读回相同字节，随后停止。两次启动及中途停止返回的工作区、工作负载和卷 ID 均保持为 `（验证环境 ID 已省略）`。节点使用候选 services 镜像中的 node-agent、nerdctl 和 CNI，以及校验过的 containerd 2.2.0 归档。
- 控制面 HTTP 与 workspace 包全量测试及 `go vet`、37 项候选演练测试、镜像摘要固定检查、文档链接和 OpenAPI 契约检查通过。候选栈迁移、代理就绪、版本、WebOS 页面及匿名拒绝也通过。本次只作本地整栈验收，GitHub 托管 CI、GHCR 发布及生产主机部署待相应流程执行。

### 2026-12-10 桌面任务中断恢复与确认一致性

基线 `d5f8e03`。在 Windows、Go 1.27.5 和 Docker Desktop 的一次性 PostgreSQL 16 数据库中验证了两种配置：有调度连接时重复扫描，无调度连接时按用户读取恢复。覆盖有效租约保留、过期租约与超时排队任务转失败、用户之间的隔离，以及旧任务缺失确认单的收尾。通过数据库约束拒绝确认单写入，验证任务状态回滚；通过模拟网关的 HTTP 测试验证用户最终看到失败状态。生产实例重启和真实模型调用未在本次本地验收中执行。

以下记录对应各自的日期、提交与环境。首段为 2026 年 11 月 28 日的核对结果。

- 镜像部署切换前已核实的生产基线为 `572d8eb`。数据库迁移成功，公网 `/readyz` 返回 200，官网登录和七曜授权回调均已验收。
- 官网首页与账号入口已实现，代码提交为 `d48325c`。首页保留白矮星视觉，在常用屏幕尺寸内整页单屏显示。登录入口位于页头最右，登录后显示当前会话的账号名称，点击可进入控制台。

首页代码通过 ESLint、TypeScript、59 项 Web 单测和生产构建。使用本地演示会话在 Chrome 核验了 1440×960、1280×800、390×844 和 320×560 的首屏与入口位置，并在桌面和手机尺寸核验登录、显示账号名称及进入控制台。

当时的官网导航为「首页、DLC、更新日志」。更新日志在 `/news` 按日期展示桌面端和 Web 工作台的更新，旧入口 `/announcements` 会跳转到更新日志。从页头登录后默认进入个人信息页，DLC 页登录后显示当前组织可用的发行版。控制台的桌面端下载入口位于 `/console/download`。

登录页使用独立的 `/login` 路由。桌面端采用全屏双栏布局，左侧铺满首页白矮星的静态近景，右侧在深蓝背景上居中放置登录表单，主按钮沿用首页的冰蓝色。窄屏将登录表单排在全宽白矮星横幅下方。

### 七曜官方模型与桌面对接

- OS 的官方模型管理、路由和点数已由 PR #10 合入 `main`（`968c5ba`），OpenAI、智谱 GLM 与通义千问的协议和计量修复由 PR #11 合入（`4611b36`）。平台可配置 DeepSeek、智谱 GLM、OpenAI 和通义千问的地址、凭据与能力。[供应商接口与验证边界](official-provider-api.md) · [官方模型运营](../deploy/cloud/README.md#七曜官方模型)
- 官方模型调用按点数结算，人民币 1 元等于 100 点。运营签发时可调整首笔点数，团队成员共享组织钱包。用专用账号核对发放、预扣、实际用量、客户售价和运营侧供应商成本。[七曜邀请制内测](qiyao-pilot.md) · [桌面联调手册](qiyao-desktop-pilot-runbook.md)
- 七曜桌面在本地 `main` 的 `7b37135` 整合官方模型设置与调用，随后在 `ce6c78a` 将登录窗简化为官网浏览器授权入口。这批桌面改动列在 `v0.21.11` 的「未发布」。
- Windows 跨仓库验收使用 OS 控制面 `2e24115`、隔离 PostgreSQL 和模拟网关，覆盖设备续签、目录、流式回复、团队钱包扣点、余额不足和组织隔离。PR #11 的供应商修复有模拟上游验证记录。正式供应商、目标部署与拟发布 Windows 包的联合验收仍待完成。
- OS 的公开 OpenAPI 是桌面目录、钱包与模型调用的契约。桌面已通过原生宿主适配消费这些接口。SDK 生成、契约版本锁定与两边 CI 的兼容验证按 ADR 推进。[控制面 OpenAPI](../packages/contracts/openapi/control-plane.v1.yaml) · [桌面 API 契约](adr/0012-desktop-api-contract.md)

### 2026-11-29 七曜官方模型上下文窗口联调

- OS 变更提交为 `4055b3b`，联调构建为 `0585e39`。桌面显示变更为 `87964e2`。桌面旧版构建为 `e0068ee`，OS 旧版控制面与网关构建为 `e533eeb`。
- 运营端可以为官方模型填报总上下文窗口。两个 V1 契约新增可选整数 `contextTokens`，范围为 1 至 4,194,304 Token。原有模型可省略该字段。核对新旧 OpenAPI，移除此新增字段后结构相同。 [控制面 OpenAPI](../packages/contracts/openapi/control-plane.v1.yaml) · [网关 OpenAPI](../packages/contracts/openapi/ai-gateway.v1.yaml)
- 本机使用真实控制面、网关、PostgreSQL 16 和 Windows WebView2 客户端，测试账号走授权码交换及设备续签。新桌面连接新 OS 时，带字段的测试模型显示「上下文窗口 65,536 Token」，另一个模型省略该字段时照常显示。旧桌面连接新 OS 可读取原目录，新桌面连接旧 OS 也可读取目录。匿名读取返回 401，跨组织返回 403。目录样本和账号均为本机验收数据。
- 网关与控制面 Linux Go 全量测试、OS Web 的 69 项单测、类型检查、本地构建及契约验证通过。桌面回归同时覆盖有效值、缺省和零。两端源码合入各自的本地 `main`，待发布环境验证。 [目录代理回归](../apps/control-plane/internal/httpapi/official_models_test.go) · [网关目录回归](../apps/ai-gateway/internal/gateway/official_test.go)

### 2026-12-02 OS 模型配置

- 供应商接入与模型映射在本地 `main` 的 `c9829de` 整合，包含上游模型的共享并发、成本和市场模型模板。`9e015f2` 增加逐项能力测试及费率发布检查，`a672f7c` 将客户定价调整为全宽的常用定价和高级费率界面。
- `npm run check` 通过，覆盖 182 项 Web 测试、契约验证和生产构建。本机 `127.0.0.1:4276/console/models` 可预览。本轮改动待推送和发布，生产环境待验收。[模型配置操作说明](qiyao-model-settings.md#平台-web-后台)

### 2026-12-03 本地 Docker 整组启停

- `9481f06` 将七个本地服务归入 `qiyao-local-dev`。实测项目级停止后运行服务为 0，启动后七个服务均通过健康检查。真实 nerdctl 节点恢复原工作区，同一工作区、工作负载和卷标识保持一致，验收文件逐字节一致并已清理。模型配置版本保持一致，供应商真实目录仍返回 41 项。

### 2026-12-03 供应商接入与巡星

- 模型供应商列表和连接详情调整在本地 `main` 的 `8d3d916`、`cb8d90b`。添加和删除入口已在本地浏览器核验。删除需确认，存在映射引用时列出受影响的模型。201 项 Web 单测通过。[模型配置操作说明](qiyao-model-settings.md#平台-web-后台)
- 本地网关在 `df03518` 包含巡星运行固定平台模型、同模型等价链路重试以及稳定的模型目录。沿用已配置的模型凭据经本机专用出口查询供应商模型目录，返回 41 项，包含 `deepseek/deepseek-flash`。本次供应商验证覆盖目录查询。

### 2026-12-04 本地验收

本地 `main` 的 `164d43c` 在 Docker Compose、真实 PostgreSQL 与 nerdctl 节点上验收。松墨账本预览可写入临时数据，正式版仍可读到原记录。壁纸刷新后恢复。300 项 Web 单测、37 项浏览器回归、控制面与网关 Linux Go 全量测试、隔离 PostgreSQL 计费回归和接口契约通过。node-agent 全量测试因缺少本地离线依赖待复跑。该提交的生产部署与真实供应商 Key 轮换待验。

### 2026-12-04 已发布 OpenAPI 兼容检查

变更基线为 `63f1123`，验收代码为 `e8f89e0`。官方模型提交和查询补齐 `502`、`504`。Linux Go 1.26.11 的控制面 HTTP 套件与假网关回归通过，覆盖无效网关响应、网关鉴权错误、上游失败和请求超时。`npm run check` 和 11 项兼容用例通过。

Windows Node 24 和 oasdiff 1.41.0 对照有生产验收记录的 `572d8eb`。控制面列出 53 项既有差异，两份契约均无新增差异。严格模式按预期以非零退出。当前生产 SHA、GitHub CI 实跑和桌面打包回放仍待核验。[兼容检查入口与冻结规则](../packages/contracts/README.md)

### 2026-12-04 七曜正式桌面包本地回放

已发布 Windows 包 `v1.0.0`（桌面 `2d9ce5e`）连接本地 OS `0b9320c`。浏览器授权与续签、官方模型目录、余额、SSE、提交及查询的 `502`、`504` 和同键计费重试通过。以隔离 PostgreSQL 账本和模拟供应商次数核对，首个成功响应丢失后的重试只结算一次。[版本、摘要及实际结果](qiyao-desktop-pilot-runbook.md#2026-12-04-正式桌面包与本地-os-回放)

### 2026-12-04 团队工作区所有者保护与审计筛选

基线为 `82c8935`，验收代码为 `435321f`。Windows Docker Desktop 使用独立 Linux amd64 实例 `smoke-2eceea7187e5`、PostgreSQL 16.16、nerdctl/containerd 2.2.0 和 Chrome 158.0.8127.107。Docker 默认地址池耗尽后，验收实例使用了独立的本地桥接网段。

- **团队工作区所有者保护**。最后一名本组织所有者的移除、显式降级和省略角色的降级均返回 `409`。先提升另一名本组织成员后可以完成交接。尝试授予外组织账号所有者角色返回 `404`。实测 18 轮并发自降级或移除均只有一个请求成功，另一个返回 `409`。隔离 PostgreSQL 回归覆盖两条数据库连接竞争同一工作区、外组织历史所有者记录和应用角色的租户隔离。[工作区验收步骤](runbooks/linux-workspace-local-acceptance.md)
- **审计筛选**。通过真实控制面安装和卸载种子应用，生成两类 PostgreSQL 审计记录。Chrome 在筛选结果显示后才接收旧的未筛选 `200` 响应。筛选条件和行内容保持为 `app.install`，重新打开菜单时沿用该条件。会话回归覆盖旧成功响应、旧 `500`、旧 `401` 和当前请求失败，浏览器回归覆盖乱序、重开和重置。[会话浏览器测试](../tests/e2e/session.spec.ts)
- 正式本地环境共通过 8 项检查，另覆盖工作区重启后的数据读回、团队撤权后旧终端关闭和个人应用切换与回退时正式卷保持单写者。验收实例的容器和网桥已清理，保留两个专用诊断卷。
- 四个 Linux Go 模块的 `vet` 和测试、隔离 PostgreSQL 控制面全量、304 项 Web 单测、39 项使用 API 替身的 Chromium 回归、生产构建和文档链接检查均通过。OpenAPI `0.35.2` 通过已发布版本兼容检查，原有 53 项差异均保留，新增 0 项。验收限于本地，生产环境待验，未推送或发布。

### 2026-12-04 模型映射与网关连接隔离

基线为本地 `main@e5cb5c9`，验收代码为 `a5708ab`。前端变更见 `924a489`、`d189a82`、`2f06e2e`，控制面连接隔离见 `0194a44`。

- Windows Node 24 的 `npm run check` 完整复跑通过，覆盖 316 项 Web 测试、OpenAPI 检查和生产构建。首次运行的供应商删除焦点断言复跑通过。本地 Chrome 使用模拟 API，在桌面及 390px 窄屏核对了同名供应商、同地址和模型下的不同 Key、确认页，以及取消离开或刷新后保留未保存的输入。[模型配置说明](qiyao-model-settings.md#模型映射)
- Linux Go 1.26.11 上的控制面和 AI 网关测试通过。模拟网关保持 16 条 SSE 连接时，模型目录和任务状态仍可查询，原流式数据完整送达。该并发用例通过 20 次竞态检测。Windows Docker Desktop 的独立 PostgreSQL 16 验证了运营权限、写入凭据返回空响应和模型目录查询。[代理回归](../apps/control-plane/internal/httpapi/official_models_test.go)
- 验收覆盖本地模拟供应商与隔离数据库。真实供应商、生产流量和发布版本待验收。

### 2026-12-04 官方模型任务恢复与运营检查

基线为本地 `main@c40e341`，验收代码为 `29f396d`。流式发布验证为 `22fb1ff`，运营后台为 `c8145cc`，任务恢复与结算为 `b841ab7`。

- Linux Go 1.26.11 的网关 `vet`、全量竞态测试及控制面全量测试通过。以模拟服务验证重开原加密日志、已保存结果继续结算、未知结果明确中断、跨账号查询拒绝、同键重放、预扣释放后转对账和流式发布拒绝异常响应。隔离 PostgreSQL 16 的预扣过期、同键重放、并发结算与运营权限用例通过。[任务恢复回归](../apps/ai-gateway/internal/gateway/official_journal_test.go) · [流式验证回归](../apps/ai-gateway/internal/gateway/official_route_probe_test.go)
- Windows Node 24 完成 323 项 Web 测试，使用两个 worker 和 15 秒测试上限。类型、Lint、格式、生产构建、文档链接及两份 OpenAPI 验证通过。对照已发布基线，控制面 `0.36.0` 与网关 `0.8.0` 均无新增破坏性变更。Chrome 在 390px 宽度使用模拟 API 核对草稿与线上观测、旧 Key 和地址的确认清理、目录限流提示及兼容设置。[模型配置](qiyao-model-settings.md#平台-web-后台)
- 对照七曜桌面本地 `aa5a15b` 的媒体调用实现，查询继续使用 `running`、`completed`、`failed` 和 `Retry-After`。本次验收限于单网关实例与原配置卷。桌面运行包、跨实例恢复、真实供应商、生产流量和发布版本待验。

### 2026-12-04 Token 计量与 Key 轮换

基线为本地 `main@597982a`，验收代码为 `9fefc22`。跨渠道 Key 轮换为 `5a360a8`，Token 计量为 `b9f6ae5`。

- Linux Go 1.26.11 完成 AI 网关 `vet`、全量竞态测试及控制面全量测试。模拟普通回包和 SSE 核对原生渠道缺失和零值、配价所需用量、失败时释放预扣、发布验证和文件解析。兼容渠道的正总量检查及零总量占位回归通过。跨渠道共享旧 Key 会阻止缺少独立备用的轮换，不同 Key 的已验证备用链路可通过。[计量回归](../apps/ai-gateway/internal/gateway/official_token_usage_test.go) · [凭据回归](../apps/ai-gateway/internal/config/official_models_test.go)
- Windows Docker Desktop 上的隔离 PostgreSQL 16 验证同键重放、并发结算和模型运营权限。Windows Node 24 的 OpenAPI 校验、与已发布版本的兼容检查和文档链接检查通过。真实供应商计量、生产流量及发布版本待验。[供应商验收](official-provider-api.md#验收)

### 2026-12-04 线路健康计量采样

基线为本地 `main@ea08a6f`，验收代码为 `1284fb4`。

- 断网 Linux Go 1.26.11 的网关 `vet`、全量竞态测试及控制面官方模型代理回归通过。模拟普通对话、SSE 和媒体的 50 个计量失败场景，核对缺少配置用量和超出预扣均计为线路失败、释放容量和预扣，保留 `502` 错误。一次失败后再成功时，样本成功率为 50%。半开连接仍可恢复，账本结算故障走原有错误路径。[对话与 SSE 回归](../apps/ai-gateway/internal/gateway/official_token_usage_test.go) · [媒体回归](../apps/ai-gateway/internal/gateway/official_media_routing_test.go)
- Windows Node 24 的 33 项模型管理页面测试、OpenAPI 校验及文档链接检查通过。真实供应商流量和生产状态待验。[运行状态说明](qiyao-model-settings.md#运行状态)

### 2026-12-05 内测通行证页面

基线为本地 `main@16256bd`，页面改版为 `6309042`。

- 内测通行证改为通行证卡片，按状态使用品牌、成功或失败色展示资格，集中显示档位、到期时间、席位与测试额度，并保留手动刷新。邀请码兑换改为独立卡片，页面标题补充说明。[设计规范](../DESIGN.md)
- 本机 Windows 11 的 Vite 预览使用演示账号在深色主题核验 `/console/pilot`：状态胶囊、卡片指标、刷新按钮和兑换表单渲染正常。`tsc --noEmit`、ESLint 和 Prettier 检查通过。浅色主题、手机宽度和键盘焦点未逐项核验；改动仅在本地 `main`，未推送、未发布。

### 2026-12-05 工作区启动动画时长

基线为本地 `main@694b5c0`，动画调整为 `d6b943e`。

- 已登录进入 `/console/os` 的七曜启动动画门控由 5 秒缩短为 3 秒；标志、光晕、进度条、动画期间的资源预热和减少动态效果下的静态展示保持不变。[OS 工作区](qiyao-os-workspace.md#fluent-视觉层)
- 本机 Windows 11 / Node 24 通过 `npm run typecheck` 与 Prettier 检查；Playwright Chromium 1440×900 使用模拟控制面和假时钟通过 `desktop-shortcuts.spec.ts` 4 项：完整展示三秒、动画期间预加载桌面包、非工作区路由不等待门控、减少动态效果下静态展示三秒。全量浏览器回归、性能套件和生产构建未在本轮重跑；改动合入本地 `main`，未推送、未发布。

### 2026-12-05 门户使用统计与用量仪表盘

基线为本地 `main@9b3dcb8`，工作分支 `feat/portal-usage-statistics`。改动未提交、未推送。

- 门户控制台新增 `/console/usage`「使用统计」：今天 / 近 7 天 / 近 30 天切换，花费、请求数、Token 数三张卡片，每日柱状图、前三模型和按模型明细表。「使用与额度」页改为近 30 天用量概览，包含汇总指标、每日花费折线图和快捷入口。[设计](superpowers/specs/2026-12-05-portal-usage-statistics-design.md) · [实施计划](superpowers/plans/2026-12-05-portal-usage-statistics.md)
- `GET /v1/orgs/{orgId}/billing/summary` 的 `daily` 新增 `promptTokens`、`completionTokens`；`byModel`/`byApp`/`byAgent`/`byRun` 改为按 `days` 窗口聚合。`today`、`month`、成本与毛利口径不变。OpenAPI 契约已同步。
- 本机 Windows 11 / Node 24.20.0：`npm run typecheck`、`npm run build`、ESLint（0 error，11 个既有或库内 warning）、`npm run test:contracts`、`go -C apps/control-plane test ./internal/store ./internal/httpapi` 通过。新增前端回归 41 项通过；全量 Web 测试 1095/1097 通过，`src/App.test.tsx` 的 2 项历史测试在并行满载时超时，单独运行 20/20 通过，与本轮改动无关。
- 本机 Vite 预览使用只读模拟 API 核对 `/console/usage` 与 `/console/credits`：深色/浅色、1440×1000 与 390×844、三种时间范围切换和图表刷新正常。未连接真实控制面与 PostgreSQL；生产构建产物、真实计费数据和发布状态待验。

### 2026-12-05 曜石玻璃外壳

基线为本地 `main@fbbce7a`，工作分支 `feat/obsidian-glass-shell`，最终提交 `d5068b6`。已快进合入本地 `main` 并复验（typecheck、外壳单测 235 项），未推送、未发布。

- OS 工作台换成「曜石玻璃」暗色外壳：矿物黑曜石壁纸、磨砂玻璃任务栏与面板、聚焦窗口的虹彩描边，启动台按应用色调上色，通知中心与账户菜单改为贴边玻璃浮层。桌面首屏改为大号时钟、问候、在岗数字员工名册和右侧快捷方式栏；快捷方式栏从右向左排列，拖动和本地保存保持原行为。[设计](superpowers/specs/2026-12-05-obsidian-glass-shell-design.md) · [实施计划](superpowers/plans/2026-12-05-obsidian-glass-shell.md) · [预览稿](superpowers/mockups/2026-12-05-obsidian-glass-shell.html)
- 「在岗数字员工」读取现有 `GET /v1/orgs/{orgId}/employees` 与 `/desktop/tasks`，按最新任务显示在忙、等待确认、失败或待命，每 30 秒刷新；接口失败、加载中或没有启用员工时整块不显示。点击行打开七曜巡星。未新增接口或契约。
- 已知取舍：窗口不做背景模糊（沿用拖动性能预算），用近乎不透明的曜石表面加描边；名册第一版不显示进度条；亮色主题保留可用，桌面文字在两种主题下都按深色壁纸用浅色字。
- 本机 Windows 11 / Node 24：`npm run typecheck`、`npm run lint`（0 error）、`npm run build`、`npm run format:check` 通过；外壳单测 235 项通过（`src/App.test.tsx` 单独运行 20/20，全量并行时 1 项历史用例超时，与本轮无关）。`npm run test:e2e` 49 项通过、1 项失败（`official-policy-intelligence`，在基线 `fbbce7a` 上同样失败，与本轮无关）。
- 视觉验收使用只读模拟 API：1440×900 的桌面、窗口、启动台、通知中心、账户菜单，390×844 窄屏，以及亮色与低性能模式截图。未连接真实控制面验证名册数据；真实 Linux 工作区、正式发布与生产状态待验。

### 2026-12-06 网页访问本地验收

基线为本地 `main@2ef0000`（`feat/web-access-phase1` 已快进合入）。环境为 Windows 11、Docker Desktop 的 `qiyao-local-dev` 栈（真实控制面、PostgreSQL 16、Linux 节点与 Vite），演示账号 `demo@deos.local`。

- 通过：登录与个人工作区创建；运行策略返回 `webAccessEnabled`、`webAccessAvailable`；`http://127.0.0.1:18981/readyz` 抓取返回 `400 URL_NOT_ALLOWED`；关闭工作区开关后抓取返回 `403 WEB_ACCESS_DISABLED`，重新开启返回 `200`；保存返回 `web/网页验收示例.md`（149 字节），文件列表与读回内容包含「来源」「抓取时间」两行。隔离 PostgreSQL 的 `TestPostgresWorkspaceRuntimePolicyAPI` 通过，覆盖网页开关读写、部分字段更新不扰动其他字段、修订冲突，以及停用部署拒绝真实的关闭到开启迁移。
- 未验证：公网页面抓取返回 `502 FETCH_FAILED`。本地栈 `backend` 网络为 `internal=true`，`wanyou-egress` 只放行 当时指定的 HTTPS 模型服务，容器内无法解析外网域名；新闻列表和招标公告页需在有公网出口的环境复验。浏览器交互因本机未启用应用内浏览器预览而未执行，仅确认 Vite 正常提供含新文案的 `SystemWeb.tsx` 模块。
- 本轮仅本地验收，未推送、未发布；生产状态待验。

### 2026-12-07 桌面快捷方式拖拽区

基线为本地 `main@c58ab54`，工作分支 `feat/desktop-shortcut-drag-area`，提交 `de178b3`、`4191183`。已快进合入本地 `main`，未推送、未发布。

- 桌面快捷方式网格由右侧固定 216px 三列栏，扩大为左侧 372px 信息列右侧到窗口右边缘的整个区域；`≤900px` 宽窗口从左侧 44px 起，避免列数少于原来的三列。仍按镜像列优先（从右向左）排列，拖拽吸附与按账号持久化的算法不变。[桌面与工作区](qiyao-os-workspace.md)
- 本机 Windows 11 / Node 24：`npm run typecheck`、`npm run lint -- --quiet` 通过；桌面相关单测（`DesktopSurface`、`shortcutLayout`、`desktopStore`）53 项通过；`tests/e2e/desktop-shortcuts.spec.ts` 5 项 Chromium 用例（1440×900）通过，新增用例验证图标可拖到网格最左列并持久化为最左逻辑列。
- 未验证：视觉快照与 macOS/Windows 真实指针差异；本轮未重跑全量 Web 与浏览器回归（前一轮全量 Web 1130/1131，唯一失败为 `src/App.test.tsx` 历史用例并行满载超时，隔离复跑通过）。

### 2026-12-07 工作区 AI 接入（阶段 1）

工作分支 `feat/workspace-ai-access` 基于 `main@abc84f7`；阶段 0 在 `f65e9a4` 结束。阶段 1 提交为 `94c5eae`（真实程序容器验收）、`f1e63b4`（AI 出网说明）、`dd1a21b`（按叠加文件选择 AI 接线），以及本次修复波次提交：`fix: converge workspace AI env across key changes`、`fix: restrict and rate-limit the AI proxy`、`fix: validate AI config and key ids`、`test: cover workspace AI env and raise the slow App timeout`、`fix: tell users AI key changes need a workspace restart`、`docs: correct the Phase 1 delivery baseline`。本次交付工作区 AI 访问令牌、控制面 OpenAI 兼容代理和容器环境注入，控制面 OpenAPI 升至 `0.50.0`。

- 个人工作区可在门户 `/console/api-keys` 创建、轮换和吊销 `dwk_` 令牌。管理接口为 `/v1/orgs/{orgId}/workspaces/{workspaceId}/ai-keys` 的 GET/POST，以及 `/{keyId}` 的 DELETE 和 `/{keyId}/rotate` 的 POST。团队工作区返回 `400 AI_KEYS_PERSONAL_ONLY`，未配置服务返回 `503 AI_KEYS_UNAVAILABLE`。令牌原文只在创建或轮换响应出现一次，服务端只保存哈希和用于容器注入的密文。[模型配置](qiyao-model-settings.md#工作区与程序的-ai-接入)
- 独立监听的 `POST /ai/v1/chat/completions` 与 `GET /ai/v1/models` 只接受 `dwk_` 令牌，流式和非流式调用都在响应结束后记账。工作区和个人程序容器注入 `DEOS_AI_BASE_URL`、`DEOS_AI_API_KEY` 与可选的 `DEOS_AI_MODEL`；个人程序容器另外注入 `DEOS_PROGRAM_ID`。程序容器只允许访问 `PROGRAM_AI_EGRESS` 指定的代理地址，其余出网保持拒绝。[个人应用](qiyao-xunxing-personal-apps.md#程序中的-ai-调用)
- 本次文档与契约任务通过 `npm run test:contracts` 和 `npm run check:docs`，契约校验报告 `control-plane.v1.yaml (frozen 0.50.0)` 且无路由覆盖错误。实现阶段的 Go、Web 与程序构建测试结果见各任务报告。
- 本次修复波次在 Windows 11 本机（Go 控制面测试、Node/Vitest）验证：`go -C apps/control-plane test ./...` 全部通过；`npm test --workspace @deos/shell` 150 个文件、1151 项通过；`npm run typecheck`、`npm run lint`（0 error）、`npm run test:contracts`、`npm run test:contracts:compatibility`、`npm run check:docs` 通过；`compose:full` 与 `compose:ai` 配置集的 `docker compose config --quiet` 通过。Postgres 集成用例因本机无法拉取 `postgres:16-alpine` 镜像而未执行。
- 真实 Linux 工作区的端到端验收（令牌注入、代理出网、程序容器只放行代理、轮换与吊销）按[真实 Linux 工作区本地验收](runbooks/linux-workspace-local-acceptance.md)单独记录（阶段 1 Task 15），本记录发布时尚未验收。改动未推送、未发布。

### 2026-12-07 数字员工工作台真实控制面验收

基线为本地 `main@fb48257`。环境为本机 Windows 11：Docker Desktop 的 PostgreSQL 16 容器、原生 Go 控制面（`apps/control-plane/cmd/server`）与 Vite（`apps/shell`，`DEOS_API_TARGET=http://127.0.0.1:15381`），演示账号 `demo@deos.local`。模型调用走本地模拟网关（固定返回 `deos-fast` 夹具），未使用付费供应商。`deploy/local/formal-linux.ps1` 因 Docker Hub 直连不可达未启动，本记录不是正式本地容器栈验收。

- API 通过：owner 登录（含 `employee.manage` 与 `employee.read`）；创建员工、列表与汇总；`POST /run` 返回 202 并在轮询后成功，输出、8/8 tokens、200 micros、`manual` 触发与起止时间正确；运行记录列表；停用后刷新保持；同组织 viewer 可读、创建返回 403；删除后列表移除。
- 调度通过：cron `* * * * *` 员工返回 `nextRunAt`；控制面调度器在等待窗口内产生 `schedule` 触发且成功的运行，用量与汇总同步。
- 前端通过：启动台进入「数字员工」，新建员工、卡片展示、立即运行提示、10 秒轮询到成功、运行详情输出均正常。演示账号无模型目录权限，`GET /v1/model-adapters` 返回 403，界面按设计回退为手动填写模型 ID；除此之外无失败请求或控制台错误。
- 同提交 `fb48257` 的 `npm run check`、Playwright 63/63（含 `employees.spec.ts`）与 `check:docs` 此前已通过。
- 未验证：真实 AI 网关与供应商计费、正式 `formal-linux.ps1` 容器栈、生产环境；本轮未推送、未发布。

### 2026-12-08 安全审计 P1 剩余项本地验收

基线为本地 `main@45b8b26`，验收代码提交为 `08956a9`。环境为 Windows 11（Node 24、Go 1.27.3 主机与 go.work 工具链 1.26.11、Docker Desktop）；WSL 用于运行 POSIX 部署测试。未推送 GitHub、未发布。

- P1-5 通过：`DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS=1` 时，控制面、cloud-agent worker、ai-gateway 与 node-agent 要求边界令牌独立配置且不同于共享令牌；四个配置包测试通过，实跑控制面仅配置共享令牌时按预期以配置错误退出。默认 `0` 保留回退。
- P1-7 通过（发布门禁仍需下一次发布重基线）：兼容检查覆盖 control-plane、ai-gateway、node-agent、agentd 四份契约，冻结指纹必须精确且仅限新增类；22 项单元测试通过，常规检查 0 项新增，node-agent 破坏性变更以 `2.0.0` 主版本逐条接受 14 项；`--strict` 仅因控制面 53 项历史冻结差异返回非零。
- P1-9 通过：`npm run test:e2e:real-stack` 使用一次性 PostgreSQL、真实迁移与真实控制面运行 Chromium 用例 1/1（31.2s），覆盖登录、目录、身份与审计读取；结束后无残留容器或 8081/4173 监听。
- P1-10 通过：`deos-deploy rollback <sha>`、rollback hold、`resume` 与发布历史实现；Windows 部署套件 86 项通过（40 项 POSIX 用例跳过），WSL `ProductionDeployTest` 40 项全部通过（含 14 项回滚用例），`bash -n` 通过。
- 同提交通过：隔离 PostgreSQL 控制面全量 33 个包；mock Playwright 63/63；`npm run lint`（0 error、11 warning）、`npm run typecheck`、`npm run format:check`、`npm run check:docs`（88 个 Markdown 文件）、`npm run test:contracts`（控制面 256 个操作）与三个 Go 模块构建。
- 未验证：新增 CI 任务未在 GitHub 实跑；真实 GHCR 拉取、生产主机回滚与季度演练未执行；`--strict` 发布门禁需在下次发布重基线后清零控制面 53 项冻结差异；真实 Linux 工作区验收未重跑。

### 2026-12-08 安全审计 P2 清理本地验收

基线为本地 `main@19aad73`，修复提交为 `7d45216..6e57bc4`（本记录另行提交）。环境为 Windows 11（Node 24、Go 1.27.3 主机与 go.work 工具链 1.26.11、Docker Desktop 与 `docker.m.daocloud.io` 镜像）。未推送 GitHub、未发布，未调用付费模型。

- P2-1 通过：`statusRecorder` 暴露 `Unwrap`，流式响应可清除服务器写超时；大上传在小请求仍受 `ReadTimeout` 保护的前提下延长读窗口。新增两项端到端测试分别验证流在短 `WriteTimeout` 后仍能续写、慢速大请求在短 `ReadTimeout` 后仍能读完。
- P2-2 通过：`/v1/version` 返回 ldflags 注入的构建版本；本地 `go build` 保留 `dev` 默认值，镜像构建传入 `DEOS_BUILD_VERSION`/`DEOS_BUILD_COMMIT`，新增处理器测试。
- P2-4 通过：清理过的输入框补回 `:focus-visible` 焦点环（启动台搜索、命令面板、聊天输入、审批工具栏与卡片字段），命令面板由外层容器显示焦点；保留已有容器 `:focus-within` 指示的自定义控件不改动。
- P2-6 通过：`services/tool-runner` 与 `services/workers` README 明确标注为占位说明，目录内无部署代码；架构文档未宣称其已实现。
- P2-7 通过：旧 `qiyao/tasks` 路由写入 `Deprecation` 与 `Link: rel="successor-version"`，新 `desktop/tasks` 行为不变；新增测试覆盖两条路由。
- P2-8 部分通过：三份 GitHub Actions 工作流中的远程 action 全部固定到经 API 核对的提交 SHA（Trivy 沿用已固定的 `v0.36.0` SHA），YAML 解析通过。基础镜像摘要固定、全历史 gitleaks 与 `-race` 未执行：本机无法访问镜像仓库/缺少安全工具与 C 工具链，待具备环境后另验。
- P2-9 通过：新增共享的可见性轮询助手与 800ms/10s/30s 档位；巡星 Agent、模型运营台与桌面花名册在隐藏标签页停止请求、回到标签页立即刷新。员工运行/工作台原有可见性逻辑保持不变。新增 5 项单元测试。
- P2-11 通过：node-agent 支持 `NODE_AGENT_TLS_CERT_FILE`/`NODE_AGENT_TLS_KEY_FILE` 成对配置，缺少其一时启动报错；README 记录 https 用法与明文仅限内网/VPN。
- P2-12 通过：核对架构文档与权限矩阵，无需改动。
- 额外修复：ai-gateway 在粗粒度时钟下把 0 时长响应当作“未观测”，导致路由健康丢失首次响应观测；已下限为 1ns 并新增回归断言。真实栈启动器的 `pg_isready` 原先探测默认 socket，initdb 临时实例会让它假就绪，迁移连接发布端口随即 EOF；改为 TCP 探活后稳定通过。
- 同分支通过：`npm run test:web` 1307/1307；mock Playwright 63/63；真实栈 Playwright 1/1（29.5s，一次性 PostgreSQL、真实迁移与控制面）；`npm run lint`（0 error、11 warning）、`typecheck`、`format:check`、`check:docs`（88 个 Markdown）、`test:contracts`（256 个操作）、`check:artifacts` 与源码密钥扫描；隔离 PostgreSQL 控制面全量包通过；ai-gateway 除下述 Windows 限制外全部包通过；node-agent/agentd 通过 `GOOS=linux` vet。
- 未验证：`TestGatewayHandles1000ConcurrentChats` 在本机 Windows 因本地监听 backlog 返回 connection refused，Linux CI 覆盖情况待实跑；node-agent 单元测试依赖 Linux 运行时，本次未在主机重跑；GitHub CI 未实跑；基础镜像摘要固定、全历史密钥扫描与 Go `-race` 仍待环境。
- 未修复（需产品或基础设施决策）：P2-3 控制面部分处理器体积与响应体契约校验、P2-5 应用数量与投入比例、P2-10 KMS/Vault 托管密钥接入。

### 2026-12-08 安全审计 P2 决策项本地验收

基线为本地 `main@6f689d4`，修复提交为 `e2ca731..8e94246`（本记录另行提交）。环境为 Windows 11（Node 24、Go 1.27.3 主机与 go.work 工具链 1.26.11、Docker Desktop、`docker.m.daocloud.io` 镜像）。未推送 GitHub、未发布，未使用付费模型。

- P2-10 通过（Vault 以本地假服务验证）：网关新增 Vault Transit 托管，环境为 `AI_GATEWAY_VAULT_ADDR`、`AI_GATEWAY_VAULT_TRANSIT_KEY`、`AI_GATEWAY_VAULT_TOKEN` 或 `AI_GATEWAY_VAULT_TOKEN_FILE`，可选 `AI_GATEWAY_VAULT_NAMESPACE`/`AI_GATEWAY_VAULT_TIMEOUT`。新写入的供应商 Key 由 Transit 加密；配置主密钥时仍可读取既有本地 AES-GCM 密文，逐条重存后迁移。只有 Vault、没有主密钥时，遇到旧本地密文启动失败而不是当作明文。调用记录日志使用 Transit 包裹的本地数据密钥（`<配置文件>.journal-key`），每次启动解包一次，结算读写不逐条访问 Vault。客户端禁用重定向、响应限 1 MiB、默认 5s 超时，令牌不写日志。测试覆盖环境校验（含令牌文件、缺失/冲突、非法地址与超时）、加解密往返、绑定不匹配、混合迁移、日志密钥跨重启读取与 Vault-only 拒绝旧密文。
- P2-3 部分通过（响应契约门禁与处理器收敛）：真实栈 Playwright 现在拦截桌面收到的每个 `/v1` JSON 响应，按方法与路径匹配 `control-plane.v1.yaml` 的操作，用 Ajv 校验响应结构；未登记操作或字段漂移直接失败。首次运行发现应用详情把空 `reviews` 序列化为 `null`（契约要求数组），已在处理器归一化 `versions`/`reviews`/`grantedScopes` 并新增回归断言。新增 Go AST 棘轮冻结 57 个函数中的 62 处匿名 `writeJSON` map，新增一处即失败，需改类型化响应或显式审查白名单。`Handlers` 顶层 46 个字段收敛为 core/desktop/workspace 三个嵌入组；358 个方法与 181 个方法的 `Store` 接口拆分属于更大重构，本次未做。
- P2-5 通过（产品口径固定）：8 个演示应用（3 个游戏、3 个休闲、2 个生活）显式标记 `tier: 'demo'`，注册表测试冻结 ID 清单；应用市场「全部」列表把它们排在业务应用之后。应用未删除，保留桌面演示能力，新增演示应用需要显式修改清单与测试。
- 同分支通过：`npm run test:web` 1308/1308；mock Playwright 63/63；真实栈 Playwright 1/1（含 OpenAPI 响应校验，35.9s）；隔离 PostgreSQL 控制面全量包；`npm run lint`（0 error、11 warning）、`typecheck`、`format:check`、`check:docs`（88 个 Markdown）、`test:contracts`（256 个操作）、`check:artifacts` 与源码密钥扫描；ai-gateway 除下述 Windows 限制外全部包通过；node-agent/agentd 通过 `GOOS=linux` vet。
- 未验证：真实 Vault 集群、策略、令牌续期与轮换；GitHub CI 未实跑；node-agent 单元测试未在主机重跑（Linux 运行时）；`TestGatewayHandles1000ConcurrentChats` 在本机 Windows 因监听 backlog 返回 connection refused，待 Linux CI 覆盖。

### 2026-12-08 安全审计 P2-3 模块拆分本地验收

基线为本地 `main@e6f25d1`，代码提交为 `af13a4d..3846b55`（本记录另行提交）。环境为 Windows 11（Node 24、Go 1.27.3 主机与 go.work 工具链 1.26.11、Docker Desktop、`docker.m.daocloud.io` 镜像）。未推送 GitHub、未发布，未使用付费模型。

- Store 拆分通过：[domains.go](../apps/control-plane/internal/store/domains.go) 把原来直接声明 181 个方法的 `Store` 拆成 22 个域接口（账号、应用市场、审计、招投标、商机、审批、演示文稿、Copilot、计费、汇报、员工、员工运行、桌面任务、桌面回调、WorkBuddy、浏览器、工作区、个人应用、确认、通知，以及既有的协作室与工作区 AI 密钥接口），`Store` 只做组合并保留 `Ping`。`Memory`/`Postgres` 增加编译期断言；反射测试校验域接口方法之和与 `Store` 完全一致。员工执行器改为只依赖 `EmployeeRunStore`。
- Handler 拆分通过：359 个业务处理器中的 344 个按产品模块拆到 auth（29）、app（57）、workspace（66）、desktop（116）、governance（44）、employee（18）、billing（14）七个类型；根 `Handlers` 保留 15 个跨模块方法（鉴权、权限、租户校验、错误映射、健康检查、审计/限流辅助）与 `initModules`。`modules.go` 中的模块类型嵌入根类型，现有路由与测试调用点不变；`workspaceDeps`/`desktopDeps` 等模块专属依赖随模块结构保存，不再挂在根类型上。AST 棘轮测试冻结各模块方法数量与嵌入关系，新增方法必须落到对应模块。
- 同分支通过：`go test ./...`（控制面全部包，含新增 `TestStoreInterfaceStaysDomainComposed` 与 `TestHandlerMethodsStayInModules`）、`go vet ./...`、`npm run test:web` 1308/1308、mock Playwright 63/63（首轮在 PostgreSQL 套件并行时设置页打开超时，空闲后全量复跑 63/63）、真实栈 Playwright 1/1（34.8s，一次性 PostgreSQL、真实迁移与控制面，含 OpenAPI 响应校验）、隔离 PostgreSQL 控制面全量包、`npm run build`、`npm run lint`（0 error、11 warning）、`typecheck`、`format:check`、`check:docs`（88 个 Markdown）、`test:contracts`（256 个操作）、`test:contracts:compatibility`、`check:artifacts` 与源码密钥扫描。
- 未验证：GitHub CI 未实跑；`check:go` 需要 Linux 原生 Go 工具链，本次在 Windows 上直接运行 Go 测试与 vet；真实 Vault 集群、node-agent Linux 单元测试与真实 Linux 工作区验收未重跑（本次未改动这些模块）。

### 2026-12-08 安全审计 P2-8 供应链剩余项本地验收

基线为本地 `main@811ee4d`，代码提交为 `da2fbec`（本记录另行提交）。环境为 Windows 11（Node 24、Go 1.27.3 主机与 go.work 工具链 1.26.11、Docker Desktop、`docker.m.daocloud.io` 镜像）与 WSL `dsh-superagent`。未推送 GitHub、未发布，未使用付费模型。

- 基础镜像摘要通过：`deploy/` 下 Dockerfile 与 compose 的外部基础镜像全部改为 `tag@sha256:...`，覆盖 golang 1.26.11（bookworm/alpine）、node 24（bookworm-slim/alpine）、debian bookworm-slim、caddy 2.11.9（builder/final）、postgres 16-bookworm、redis 7-alpine、python 3.12-alpine、docker 29-dind，以及既有的 alpine 与 Playwright 镜像。新增 `scripts/check-pinned-images.mjs` 与 `npm run check:images`，`npm run security` 遇到未固定镜像即失败。`docker compose config` 对 `deploy/compose/docker-compose.yml` 与 `deploy/local/compose.yaml` 通过。
- 未使用依赖清理：本地 compose 删除 MinIO 服务。`minio/minio:latest` 在 Docker Hub、Quay、GHCR 与可用镜像站均无法获取或返回拒绝，仓库内也没有 S3 配置与调用；`deploy/compose/README.md` 同步移除该条目。
- 全历史密钥扫描通过：gitleaks 8.30.1 扫描完整 Git 历史 0 findings。历史中 3 处测试幂等键（两处文档示例、一处旧测试固定 UUID）被 `generic-api-key` 误报，已记录到 `.gitleaksignore`，当前代码已改为运行时生成。`scripts/security-check.sh` 增加 `gitleaks git`，CI `security` job 改为 `fetch-depth: 0`；以合成的 GitHub token 验证泄漏时退出码为 1，当前仓库为 0。
- Go 竞态检测通过（Linux `golang:1.26.11-bookworm` 容器）：control-plane、ai-gateway、node-agent 全部包 `go test -race -count=1` 通过；agentd 的 `internal/agent`、`internal/config`、`internal/httpapi` 通过。agentd `internal/acceptance` 在普通容器内即使不加 `-race` 也无法启动 node-agent（返回 `timed out waiting for node-agent health`），该包需要真实 Linux 验收节点，按原方式另行验收。新增 CI `race` job 覆盖上述包。
- 同分支通过：`npm run check:images`、`docker compose config`（dev 与 local）、CI YAML 解析、gitleaks 工作区与全历史 0、四个模块 race（除 agentd acceptance）、`npm run test:web` 1308/1308、`npm run lint`（0 error、11 warning）、`typecheck`、`format:check`、`check:docs`（88 个 Markdown）、`test:contracts`（256 个操作）。
- 未验证：GitHub CI 未实跑；真实镜像构建与拉取受本机 Docker Hub 网络限制，摘要经镜像站解析并核对（redis 摘要与 AWS ECR Public 一致）；agentd acceptance 未在真实 Linux 节点重跑；Trivy/govulncheck/gosec 全量安全门禁未在本轮重跑（本轮未改依赖与 Go 代码，此前记录仍有效）。

### 2026-12-09 agentd 验收 CI 修复与 Go 1.27.5 升级

基线为 `origin/main@25213c6`，代码提交为 `f9f2163`、`7500419`、`6cdcc58`、`918e86c`、`206b941`（本记录另行提交）。环境为 GitHub Actions `ubuntu-latest`、setup-go 1.27.5 与 Linux `golang:1.27.5-bookworm` 容器。本轮推送使用既有授权，未发布生产。

- agentd 验收恢复：托管 runner 没有 `nerdctl`，node-agent 默认容器后端启动失败，`go` job 以 `timed out waiting for node-agent health` 超时。`startNodeAgent` 仅在 `nerdctl` 缺失时改用 host-exec 后端（`NODE_RUNTIME_BACKEND=exec`、`NODE_ALLOW_HOST_EXEC=true`、`NODE_CGROUP_MODE=off`），真实 Linux 验收节点仍走容器后端。容器内 `TestAgentdRunsUnderNodeAgent` 12.4s、冷启动 52.2ms，40 进程密度 p95 90.6ms、最大 RSS 11.7MB，`go` job 与新增的 node-agent 构建均通过。
- Go 1.27.5：Trivy 漏洞库在 2026-12-09 更新后，Go 1.26.11 标准库命中 6 条已修复公告，其中 `encoding/json` 一条只在 1.27.5 修复。`go.mod`/`go.work`、CI 的 `go-version`、部署 Dockerfile/compose、`scripts/security-check.sh` 与当前状态文档统一升级；镜像固定为 `golang:1.27.5-bookworm@sha256:d4287285014a0f2664e06158c254c19ac707abbdc2120e66cf6a5b6b6d29ed8f` 与 `golang:1.27.5-alpine@sha256:373193bcdbf03ded14f4fce730caddd5fd877bebf719d7829c50a75589e45c8d`，`npm run check:images` 通过。
- 安全工具兼容：govulncheck v1.1.4 在 Go 1.27.5 下 SSA 构建器 panic（`unexpected expr: *ast.KeyValueExpr`），升级到 v1.10.0，control-plane 0 漏洞；gosec v2.22.3 报 `internal error`，升级到 v2.30.0。新版污点分析报出的 16 处告警均来自部署者配置的内部网关地址、存储路径或本地测试命令，逐处添加带理由的 `#nosec G702/G703/G704`，两个服务 high/high 为 0。
- CI 通过：run 48240555733（`206b941`）全部 job 成功，覆盖 `web`、`contracts`、`published-openapi`、`go`、`race`、`integration`、`security`、`image`、`production-images / build-scan`、`base-images`、`e2e` 与 `e2e-real-stack`；`migration-history` 与 `production-images-pr` 按设计在 push 上跳过。
- 未验证：真实 Linux 验收节点上的容器后端本轮未重跑；本记录提交后的 CI 结果见后续运行。

### 2026-12-09 桌面窗口描边调整

基线为本地 `main@7677ccb`，提交 `ed9bdee`（本记录另行提交）。环境为 Windows 11 / Node 24，Playwright Chromium 1440×900 与只读模拟控制面。

- 聚焦窗口原先叠加 `hallmark.css` 的亮色活动描边和 `fluent.css` 的 1px 虹彩渐变光边，视觉上形成一圈白边。现统一保留 `--fluent-border` 发丝边（暗色 8% 白），删除虹彩光边；窗口其余样式与 `hallmark.css` 规则不变。[OS 工作区](qiyao-os-workspace.md#fluent-视觉层)
- 实测活动窗口计算样式为 `border: 1px solid rgba(255,255,255,0.075)`、`::before` 为 `none`；系统设置与终端窗口截图确认无白边。`npm run build`（tsc + Vite 生产构建）通过。浅色主题、低性能模式与真实控制面未逐项复验；未推送、未发布。

### 2026-12-09 曜石壁纸缩略图白边修复

基线为本地 `main@9e439fc`，提交 `6c639ef`（本记录另行提交）。环境为 Windows 11 / Node 24，Vite 开发服务器与本地控制面演示账号 `demo@deos.local`。

- 白边原因：曜石是无图片的内建背景，[壁纸清单](../apps/shell/src/shell/wallpapers.ts) 中 `url` 为空，但[系统设置](../apps/shell/src/shell/SystemSettings.tsx) 仍渲染 `src` 为空的 `<img>`；Chromium 按加载失败的图片绘制浅色占位边框，在深色桌面上表现为一圈白边。
- 修复：无图片的壁纸不再渲染 `<img>`，缩略图改用桌面 `wallpaper--obsidian` 的同一套渐变并保持 16:9；有图片的壁纸维持原样。
- 实测：设置页曜石缩略图无 `<img>`，计算样式 `border: 0px`、`aspect-ratio: 16/9`，截图为渐变底色，控制台无错误。`tsc --noEmit`、`wallpapers.test.ts` 与 `desktopStore.test.ts` 共 21 项、ESLint、Prettier 通过。
- 未验证：未推送、未发布；浅色主题和打包后的桌面端未单独复验。

### 2026-12-09 设置页扁平化

基线为本地 `main@5c8f02f`，改动合入本地 `main`（同一工作区另有并行的外观与窗口改动，未纳入本次提交）。环境为 Windows 11 / Node 24，Vite 开发服务器、Playwright Chromium 1440×900 与模拟控制面。

- 个人工作区、团队工作区策略与关于页去掉组级卡片，改为 1px 分隔线的扁平分区；运行策略的保存按钮移到标题右侧，设置项统一左文案右控件，布尔项改为开关；关于页改为两栏键值加全宽运行环境。[OS 工作区](qiyao-os-workspace.md#fluent-视觉层)
- 删除 `.settings-pane:focus-visible` 的整块焦点描边；控件自身的焦点样式保留。`SystemSettings.test.tsx` 23/23、全量 Web 1308/1308、`typecheck`、Prettier 通过；真实开发服务器截图已核对。未推送、未发布；浅色主题与真实控制面未逐项复验。

### 2026-12-09 焦点样式统一与系统应用表面

基线为本地 `main@1801409`，分支 `fix/focus-unify-main`。环境为 Windows 11 / Node 24，Vite 开发服务器、真实本地控制面与 Playwright Chromium 1440×900。

- 焦点令牌统一：桌面内 `--color-focus` 与 `--focus-ring` 均指向 `--fluent-accent`，按钮、任务栏与快捷方式的焦点环由琥珀、浅蓝与紫色混用改为统一的 Fluent 蓝 2px。
- 标题栏焦点不再绘制整圈描边（原 `.window-titlebar:focus-visible` 的紫色 2px 外框），改为标题文字下方 2px 强调线；该描边是深色窗口上出现白边的直接来源。
- 网页与文件等系统应用在个人桌面打开时，补齐 `--system-*` 到 Fluent 表面的映射，地址栏、分栏与弹层恢复底色和描边。
- 网页窗口在缺少会话时显示「请先登录后使用网页。」，不再渲染为纯黑空窗口。
- 实测：标题栏聚焦时 `outline: none`、标题 `border-bottom: 2px solid rgb(169,205,255)`；最小化按钮与任务栏按钮焦点环 `2px solid rgb(169,205,255)`；网页窗口 `.system-web` 背景 `rgb(15,19,27)`、地址输入框边框 `rgba(255,255,255,0.15)`。`SystemWeb.test.tsx` 10/10、`tsc --noEmit`、ESLint、Prettier 通过。
- 未验证：浅色主题、团队系统工作区、打包桌面端与真实 Linux 工作区未逐项复验；未推送、未发布。

### 2026-12-09 外观颜色模式与容器焦点环

基线为本地 `main@c8e3f38`，分支 `fix/appearance-focus`。环境为 Windows 11 / Node 24，Playwright Chromium 1440×900 与只读模拟控制面。

- 复验外观页颜色模式：点击「浅色」后 `.desktop` 的 `data-theme` 由 `dark` 变为 `light`，设置窗口背景为 `#ffffff`；切回「深色」恢复 `#0f131b`，鼠标与键盘 `Enter` 激活均生效。
- 分段按钮不再绘制焦点外框（此前命中 `hallmark.css` 的全局 `:focus-visible` 规则），键盘焦点改用 `--fluent-accent-soft` 底色提示；选中项文字改用 `--fluent-accent-ink`，修正深色下浅蓝底白字对比度不足。
- 窗口内容区 `.window-content` 与设置面板 `.settings-pane` 的容器焦点环改为 `outline: none`；此前焦点环被窗口裁切，表现为标题栏下方一条整宽的黄色（焦点令牌统一后为蓝色）横线。按钮等可交互控件保留焦点提示。
- [设置用例](../tests/e2e/settings.spec.ts) 新增「切换浅色且无焦点外框」，并断言两个容器 `:focus-visible` 为真时 `outline-style` 为 `none`；`npx playwright test tests/e2e/settings.spec.ts` 4 项通过（生产构建）。未推送、未发布；真实控制面未复验。

### 2026-12-09 窗口标题栏压缩与终端滚动条

基线为本地 `main@58dbac1`，提交 `59ee9df`（本记录另行提交）。环境为 Windows 11 / Node 24，生产构建、只读模拟控制面与有头 Playwright Chromium 1440×900。

- 个人桌面窗口标题栏由 44px 压缩为 28px：标题字号 12px、应用图标块 20px、右侧控制按钮 28×22px，按钮胶囊同步收紧；文件、设置、终端与巡星等桌面窗口共用同一套窗口外壳。[OS 工作区](qiyao-os-workspace.md#fluent-视觉层)
- 终端滚动条从原生样式改由 `fluent.css` 接管：重置 `.xterm-viewport` 继承的 `scrollbar-color`，改用 8px 叠加式圆角滑块，常态 24% 白、悬停 42%，无轨道与箭头。原有规则写在已不生效的 `system-workspace.css`（当前桌面没有 `system-workspace` 类），滚动条因此回退为带箭头的系统样式。[fluent.css](../apps/shell/src/shell/fluent.css)
- 实测：有头 Chromium 打开终端窗口，标题栏 `height` 为 `28px`，`.xterm-viewport` 的 `offsetWidth-clientWidth` 为 8px、`scrollbar-color` 为 `auto`，截图确认圆角滑块；`npm run build`（tsc + Vite）与 `WindowFrame.test.tsx` 8/8 通过。
- 未验证：真实 Linux 工作区终端的内容滚动、打包桌面端与触控设备未复验；模拟后端在截图中显示「管理员已停用工作区终端」。未推送、未发布。

### 2026-12-09 数字员工编辑器 Fluent 重做

基线为本地 `main@23c47f8`，提交 `c952634`（本记录另行提交）。环境为 Windows 11 / Node 24，生产构建预览、Playwright Chromium 1440×900 与模拟控制面。

- 新建/编辑员工改为 Fluent 命令栏：返回、标题、取消与保存在顶部常驻；基本信息、提示词、运行三段两列排布；输入框 4px 圆角与底部加深描边，班次用分段控件，启用改为 Win11 开关；右侧 272px 预览卡随草稿实时更新，900px 以下隐藏。[员工编辑器](../apps/shell/src/employees/EmployeeEditor.tsx)
- 修复原表单字段沿用 `.settings-field` 的 `flex: 1 1 150px` 被撑到 150px 高、标签与输入框脱节的问题；编辑视图隐藏应用级标题，保存按钮不再随表单滚出视口。
- 验证：员工编辑器与应用的 18 项单测（含新增预览用例）、全量 Web 1310 项、`typecheck`、`npm run build`、`npx playwright test tests/e2e/employees.spec.ts` 通过；生产构建截图 `.claude/tmp/employee-editor-implemented.png`。未推送、未发布；浅色主题与真实控制面未逐项复验。

### 2026-12-09 我的应用磁贴化

基线为本地 `main@1801409`，提交 `9eca60a`，已合入本地 `main`（同一工作区另有并行的设置与窗口改动，未纳入本次提交）。环境为 Windows 11 / Node 24，Vite 开发服务器、真实本地控制面与 Playwright Chromium 1440×900。

- 「我的应用」目录由单列文本列表改为两列 Fluent 磁贴：44px 单色字标取应用名首字（跳过「个人/我的」前缀），名称 14px、描述最多两行；磁贴默认无边框，悬停只显示浅色底。[个人应用宿主](../apps/shell/src/personal-apps/PersonalAppsHost.tsx)
- 工具栏不再重复窗口标题，改为左侧「N 个应用」、右侧制作与刷新图标按钮；新增「制作新应用」磁贴，点击直接打开七曜巡星。网格按 280px 最小列宽自适应，窗口缩到 377px 时变为单列；空目录只保留制作入口。
- 验证：`typecheck`、ESLint、Prettier、`PersonalAppsHost.test.tsx` 4/4（新增制作入口用例）与全量 Web 1315/1315（合入 `main` 后复验）通过；真实控制面截图核对浅色、深色、悬停与 377px 窄窗口。未推送、未发布；团队工作区、显示缩放与其他应用数量未逐项复验。

### 待确认设计

- 2026 年 11 月 29 日同步七曜桌面 Agent、官方 DLC 与云端数字员工 v0.1 讨论稿。从桌面本地 `56a4a16` 和 OS 本地 `9253732` 整理，两仓保存同版。云端首期拟以每日新闻邮件验证关机后运行、回执和恢复。Agent 间协作待场景验证。 [七曜桌面与云端 Agent 讨论稿](qiyao-agent-platform-design.md)
- 本轮整合 [共享设计规范](../DESIGN.md) 和模型与价格、公告、下载页的视觉更新。控制台视觉稿仍保留在独立工作树，等待单独验收。

### 组织额度

- 具备目标组织 `billing.write` 权限的管理员可在用户中心「使用与额度」手工入账，确认步骤和重试规则见 [云部署操作说明](../deploy/cloud/README.md#官网与客户端下载)。服务端还按 `DEOS_BILLING_TOPUP_MODE` 控制入口：默认 `operators` 仅允许 `DEOS_BILLING_OPERATOR_IDS` 中的运营账号，`disabled` 关闭人工充值，`tenant_admins` 保持 `billing.write` 管理员可用；非法模式或非 UUID 白名单拒绝启动。
- 礼包码作为后续额度发放方式待设计。当前不接入在线支付和用户自助充值接口。
