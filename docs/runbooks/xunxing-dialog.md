# 七曜巡星对话

从 OS 桌面打开「七曜巡星」，在输入框直接描述要做的事。每条消息会创建一次后台运行。继续在同一会话发送消息，巡星会结合最近的对话和工具结果处理追问。

可以在普通会话里制作个人应用、续改本会话关联的应用，或在新会话里说「打开我的七曜作品集」。按完整名称提出删除时，巡星会打开确认框，由用户核对应用和数据范围后确认。[个人应用操作](../qiyao-xunxing-personal-apps.md)

例如，在有 CSV 文件的个人工作区发送「找出工作区里的 CSV，读一下内容，写一份给同事看的摘要，告诉我报告放在哪里」。这次任务不需要先保存计划。宽窗口左侧显示会话栏，窄窗口点「对话历史」打开抽屉。已生成的文件可以直接从消息预览或下载，技术步骤可展开「执行记录」查看。要查看每日简报和 CSV 汇总的计划，直接问「查看我的计划和最近运行」。巡星读取当前工作区的计划和运行记录后，可以点消息里的「查看计划详情」进入管理面板。

编辑文本时，首行输入 `/edit 文档/纪要.md`，下一行描述修改。巡星会重新读取指定文件，将修改后的副本保存到 `agent-runs/`，并在工具记录中附上原文件路径和原文 SHA-256。对单个文件的授权仅适用于这次消息，原文件保留。源文本和编辑副本各限 12 KiB。

配置新闻订阅的环境可以询问巡星「在已批准的新闻源里查一下 AI 更新」。巡星只读取 `DEOS_CLOUD_AGENT_SOURCES` 中配置的 RSS 和 Atom 订阅，按主题筛选并返回出处。私网模式还要求源地址使用管理员白名单内的私网地址和端口。关闭联网或策略待生效期间，搜索会返回拒绝原因。

启用 Linux 个人程序运行时的环境可发送 `/check-program 项目/main.py`，授权检查指定的独立 Python Web 入口。程序需在 `0.0.0.0:8000` 提供返回 200 的 `/healthz` 和返回非空 HTML 的首页。巡星用同一隔离运行时检查这两个地址，记录源码路径和 SHA-256。临时负载无出站网络，只挂载本次源码快照，检查结束后清理。普通对话的授权仅对这一条消息有效。

已启用浏览器快照的环境可在首行输入 `/browse https://fixture.example.test/report`，并在下一行描述要查找的信息。巡星使用隔离的 Chromium 返回当前页面的可见文本、标题和来源，执行单次受控 GET。页面脚本和子资源保持关闭，重定向会被拒绝。该授权只适用于当前消息请求的完整 URL。

本地启用时构建并导入浏览器镜像，在 worker 配置 `DEOS_QIYAO_BROWSER_IMAGE` 和 `DEOS_QIYAO_BROWSER_TARGETS`，后者为 `[{"url":"https://fixture.example.test/report","ip":"10.70.0.5"}]` 格式。现有 `WORKSPACE_EGRESS_ALLOWLIST` 也必须允许该地址和端口。节点从固定路径 `/etc/deos/playwright-seccomp-v1.65.1.json` 读取校验过的 Playwright 配置，保留 Chromium 沙箱。私网模式只允许有效私网规则中的目标，关闭联网和策略待生效期间拒绝快照。[浏览器镜像](../../deploy/local/browser-snapshot/Dockerfile) · [Playwright Docker](https://playwright.dev/docs/docker) · [固定配置来源](https://github.com/microsoft/playwright/blob/v1.65.1/utils/docker/seccomp_profile.json)

最新失败的原因只显示在失败卡片。开始后续运行后，仍可在历史消息中查看之前的失败原因。「重用原输入」只将原消息填回草稿，点击发送才会开始下一次运行。

## 会话管理

巡星窗口宽于断点时左侧常驻会话栏，窄窗口下改为覆盖式抽屉，可由遮罩、`Escape` 或关闭按钮收起。会话栏自上而下提供：

- **搜索**：只过滤当前已加载的会话标题，不做服务端全文搜索。
- **日期分组**：今天、昨天、最近 7 天、更早，组内按更新时间倒序；无会话和搜索无结果各有空状态文案。
- **归档与恢复**：会话行的「⋯」菜单提供「归档」；归档后从默认列表消失，展开「已归档」后可「恢复」。归档不丢失消息。已归档会话不能直接继续发消息，需先恢复。
- **删除**：菜单内二次确认「删除后不可恢复」后永久删除会话及其消息；存在排队中或租约仍有效的运行中回合时服务端返回 409，需等待回合结束。删除制作应用会话不影响已生成的应用记录。
- **目录绑定**：新会话可在输入框上方的「工作目录」芯片选择个人工作区内的目录，发送时随创建请求写入该会话；已有普通会话在没有进行中回合时可通过菜单「更换目录…」改绑，改绑只影响后续回合。
- **制作应用会话**：目录固定显示为「个人应用项目」，不提供目录选择或改绑；归档与删除照常可用。
- 展开「已归档」时才请求归档列表；首屏只加载活跃会话，加载完成前不显示归档数量。

## 政策、情报员工

在 OS「应用市场」安装并打开「政策、情报员工」。填写关注主题、每天时间和 IANA 时区，例如 `Asia/Shanghai`。开启「启用每日计划」并保存后，界面会显示计划状态和下次生成时间。组织的简报服务开启时，计划由服务器执行，保存后可以关闭页面。清除「启用每日计划」并保存可以暂停，每次手动生成都使用已保存的主题。

在「简报与运行」可刷新进度，区分定时和手动触发。完成后点击「阅读」，在正文中打开原文链接，或下载 Markdown 原文件。简报保存在当前账号的个人工作区。已有每日简报计划可从这个应用继续编辑。

应用目录由控制面迁移 `0048_official_policy_intelligence.sql` 上架。计划与运行接口由 `DEOS_CLOUD_AGENT_ENABLED` 开启。运行仍需要处理计划队列的 worker。验证界面使用 `npm run test --workspace @deos/shell -- src/official-apps/policy-intelligence/App.test.tsx`，验证 PostgreSQL 目录迁移和安装隔离使用 `go -C apps/control-plane run ./cmd/test-postgres -run TestPostgresPolicyIntelligenceCatalog -v ./internal/store`。

## 执行路径

1. 控制面核对账号、组织、个人工作区和模型使用权限，保存用户消息和排队运行。重复发送相同幂等键会取回原有运行。
2. 节点上的巡星 worker 认领运行，把用户目标、最近历史和可用工具交给七曜模型网关。模型可以回答、追问，也可以请求一次工具操作。
3. worker 核验当前权限和租约，执行工作区文件读取、写入报告、生成获准文件的编辑副本、按当前联网策略查询管理员批准的新闻源或读取浏览器快照，或者检查本轮获准的 Python Web 入口。工具观察保存到会话，作为下一次模型决策的输入。报告和编辑副本写入个人工作区的 `agent-runs/`。
4. 助手提交最终回复或达到运行上限时，worker 写入终态。重新打开会话可查看已保存的消息。失去租约的运行标记失败，用户可查看已有产物，再决定是否开始新一轮。

工作器从当前账号的官方目录选择并固定本轮模型。模型声明 `tools` 时，工作器在受限的 Node.js 24 子进程中运行七曜桌面端 Pi 引擎。引擎取得原生工具声明，将工具结果按调用 ID 回传，并处理多轮模型请求。模型可以直接用正文答复或追问。只有结构化调用可以执行工具。工作器核验每次模型请求和工具调用的权限，使用现有网关计费，并持久化工具结果。只提供聊天能力的模型沿用单动作 JSON 协议，使用同一组宿主技能，继续兼容缺少 JSON 闭围栏的完整 `final`、`ask`。

普通对话的 Pi 引擎随巡星工作器运行，对话可在个人工作区容器停止时使用。工作区设置中的「AI 引擎」开关用于个人应用构建。直接在独立 Linux 节点上运行巡星工作器时，服务的 `PATH` 需包含 Node.js 24，并提供可写的临时目录。随仓库交付的 Compose 工作器已包含运行时。

在普通对话中说明目标即可，例如「列一下工作目录」或「做一个个人记账应用」。像单独的「md」这样只给出文件格式、尚未说明要找、读还是创建文件的输入，会先得到澄清问题。回复中指定文件和操作后，巡星再根据当前用户权限调用工具。

2026-12-10 在 Windows 以 `d5f8e03` 为基线回放第二轮问候的完整模型正文。`TestRunnerFollowUpWithUnclosedJSONFence` 验证一次模型调用、零工具调用并返回原文。直接响应和回放信封的异常结束分支使用本地响应替身验证。该异常响应在真实模型和部署后的端到端复验仍待执行。

**2026-12-10 协议迁移验收。** Windows 11、Go、本地 Chromium 与一次性 PostgreSQL 16，基线 `95a0224`，整合代码 `ba4e563`。本机默认模型 `deepseek-flash` 的账号目录声明了 `chat` 和 `tools`。现场记录在工作器入口离线回放：

| 样本 | 观察结果 |
| --- | --- |
| 20:12 第二轮「哈喽」 | 旧 JSON 回放使用实际的 385 字节响应，恢复完整中文答复，一次模型替身调用，零工具调用。 |
| 20:31「md」 | 旧记录的三次返回依次是列根目录、列子目录和 DSML 正文。新工作器在读取消息及核验授权后直接追问，零模型调用、零工作区操作。单独校验 DSML 正文无法执行 `read_file`。 |
| 明确列目录 | 两个官方适配器均通过本地 HTTP 替身返回结构化调用，工作器执行技能，按相同调用 ID 回传观察，保存最终自然语言答复。 |
| 明确制作个人应用 | 工作器选择制作技能，数据库验证同一父回合并发提交只生成一个子构建及一条回执，回执可从原会话打开。跨所有者及失效租约请求被拒绝。 |

复验通过巡星工作器及 cloudagent 的八个 Go 包、隔离 PostgreSQL 对话存储全包、61 项界面组件测试、8 项 Chromium 场景、类型检查、Go vet 和文档链接检查。付费上游实调及新应用完整生成未在本次回放中执行。

会话与工具反馈的设计参考 [WorkBuddy 的任务对话](https://cloud.tencent.cn/document/product/1831/134389)、[OpenClaw Agent loop](https://docs.openclaw.ai/concepts/agent-loop) 和 [Anthropic Building effective agents](https://www.anthropic.com/research/building-effective-agents)。对外接口以[控制面 OpenAPI](../../packages/contracts/openapi/control-plane.v1.yaml) 为准。

## 模型和本地预览

对话使用七曜官方模型目录和调用接口，沿用组织、账号与模型额度。使用真实模型时，模型会收到本轮必要的工作区文本和工具结果。独立本地预览的演示账号与云端账号属于不同的身份环境。仅能返回固定文本的本地简报夹具无法完成模型驱动的对话验收。

每次运行首轮选定一个平台模型 ID。设置了 `DEOS_DIALOG_MODEL_ID` 时使用指定模型，否则使用目录的默认聊天模型。后续轮次继续使用该 ID。网关可在该模型的等价链路之间切换，链路全部暂时不可用时提示稍后重试。所选模型停用或账号失去调用权限时，运行结束并报告失败。

## 个人账号绑定官方模型（仅兼容 `both` 模式）

该可选的个人账号绑定只在独立 node-host 的旧 `DEOS_CLOUD_AGENT_MODE=both` worker 中保留，用于兼容既有本地部署。同栈 profile 不向 worker 注入 `DEOS_DIALOG_ACCOUNT_FILE`；若在独立进程中以 dialog 模式设置该变量，worker 启动失败。同栈对话模式也不提供公共账号或 OAuth/PKCE 回退，见下节。

一个本机个人账号可以绑定一个官方模型，绑定只作用于该 worker 的对话路由。worker 在云端同网运行时，受信任的内部网关路径仍然有效，设置账号文件后才会改用公共官方接口，两条路径之间没有回退。

本地可选设置 `DEOS_DIALOG_ACCOUNT_FILE`，它指向节点受管状态目录下、工作区卷之外的 JSON 文件。文件必须是普通文件并保持 0600 所有者可读。安全占位示例为 `DEOS_DIALOG_ACCOUNT_FILE=/var/lib/deos/node-state/qiyao-account.json`，实际路径以节点状态目录为准。

绑定通过官方浏览器桌面授权流程完成，与普通桌面登录一致。access token 和 refresh token 必须严格保护，不要提交、发布、复制到工作区或写入日志。官方基址取自绑定内容并按 HTTPS 校验，只接受无凭据、无路径、无查询的地址，重定向会被拒绝。

只有绑定精确映射的本地 owner 能使用远程租户的模型和点数，其他 owner 在请求发出前被拒绝。此模式下 worker 直接调用官方公共接口，不经过本地网关或模型替身。

外部官方绑定模式的付费调用仍以账号所有者同意为前提，其真实计费待单独验收。本机同栈模式已有实际结算记录。[同栈运行框架本地验收](#2026-12-11-巡星运行框架本地验收)

## 同栈部署（仅对话）

同栈部署让已登录的七曜 Web/OS 账号直接使用本部署的官方租户、账号和点数，不需要另外的桌面设备授权。控制面设置 `DEOS_CLOUD_AGENT_DIALOG_ENABLED=true` 只开放对话接口；旧的 `DEOS_CLOUD_AGENT_ENABLED=true` 仍同时启用计划/运行和对话接口。两个开关默认关闭，非法布尔值使控制面启动失败。

对话 worker 与 Web/OS、Postgres、AI 网关在同一 Compose 栈中，通过 Compose profile `xunxing-dialog` 按需启动，默认不运行。独立环境：

```sh
docker compose --profile xunxing-dialog up -d --wait
docker compose --profile xunxing-dialog logs --tail=100 cloud-agent-worker
docker compose --profile xunxing-dialog stop cloud-agent-worker
```

停止只作用于 `cloud-agent-worker`；不要使用 `--remove-orphans` 等会清理其他容器的全局选项。

worker 以 `DEOS_CLOUD_AGENT_MODE=dialog` 运行。该模式只要求表所有者数据库连接（Compose 从 `DEOS_DB_PASSWORD` 生成 `SCHEDULER_DATABASE_URL`，不复用可选的 `DEOS_SCHEDULER_DATABASE_URL`）、`NODE_AGENT_URL`、内部令牌和内部官方网关；不要求执行镜像、容器运行时套接字、SSH 凭据或平台 JWT 密钥，容器内没有运行时套接字和对外端口。同栈模式不读取 `DEOS_DIALOG_ACCOUNT_FILE`，不提供公共账号绑定或 OAuth/PKCE 路由，模型调用固定走 `AI_GATEWAY_URL` 的内部官方接口。生产主机在 `/etc/deos/deploy.env` 设置 `DEOS_DIALOG_WORKER_ENABLED=1`，由更新后的部署器加上同一 profile；设为 `0` 时部署器只停止该命名服务。渲染结果必须与开关一致：启用时缺少 worker、未启用时出现 worker 都会使预检失败。本轮测试的本地候选 services 镜像 `51b1372`（尚未获准作为生产发布）不含 `nerdctl`/`docker` 命令或容器运行时套接字，both 启动时对 `DEOS_CLOUD_AGENT_RUNTIME` 的 `exec.LookPath` 探测必然失败，因此该 profile 只支持 dialog；显式 both 会在新发布/对账、同一 SHA 的已启用健康快速路径和本地拉取/启动前的手动 `deos-deploy compose` 入口被拒绝。同一 SHA 下修改开关后，下一次 `deos-deploy` 会核对并启动或停止 worker；已启用健康路径会先重新渲染并执行预检，再核对 worker 健康状态；关闭 profile 只停止命名 worker。修改 `cloud.env` 中的对话开关、`NODE_AGENT_URL`、`DEOS_DIALOG_MODEL_ID` 或 `DEOS_CLOUD_AGENT_SOURCES` 不会产生新发布，需显式执行 `deos-deploy compose up -d --no-deps control-plane` 或（启用 profile 时）`deos-deploy compose up -d --no-deps cloud-agent-worker`。旧部署器不认识新增服务集，应在首次发布该 Compose 变更前先安装同提交的部署器。既有按默认 `DEOS_CLOUD_AGENT_MODE=both` 运行的独立 node-host worker 不受影响，仍同时处理计划/运行和对话队列；本 Compose 服务固定为仅对话模式。

需要每人定时计划/运行（both）时，不在本栈 profile 中启用：在受信的独立 Linux node-host 上运行既有 worker 进程，使用该节点已安装的 `nerdctl`/`containerd` 和执行镜像、私有调度数据库连接、节点身份与内部官方网关；worker 设置 `DEOS_CLOUD_AGENT_MODE=both`，控制面设置 `DEOS_CLOUD_AGENT_ENABLED=true`，并保持本栈 `xunxing-dialog` profile 关闭。凭据和数据库连接只通过节点受管环境提供，不暴露数据库或运行时套接字；发布前单独验收该生产 node-host 服务。合成数据的本地 both 流程沿用[七曜巡星 V0 本地验收](xunxing-local-acceptance.md)。

worker 内置 `cloud-agent-worker healthcheck`，探测数据库连接和 node-agent 身份接口。启用 profile 时部署器要求容器达到 `running healthy`，同一 SHA 的健康快速路径也会先重新渲染并执行预检，再核对 worker 健康状态后直接返回。

失败时保持关闭：`NODE_AGENT_URL` 为空、节点身份不可读、`AI_GATEWAY_URL` 为空或数据库配置无效时 worker 启动失败并退出；内部网关不可用时回合失败，不会回退到本地模型或公共账号。仅打开控制面开关而未启动 worker 时，新回合保持 `queued`。默认未启用 profile 的 Compose 配置仍可校验和启动，现有安装行为不变。

恢复时先停止 `cloud-agent-worker`，按现有流程恢复 Postgres 与节点工作区卷，确认节点 ID 和卷 ID 与备份一致，再运行迁移并启动 worker。回滚只关闭控制面对话开关并停止 `cloud-agent-worker`，不影响其他服务、容器或卷。中断回合在租约到期后标记失败，不自动重放；由用户重新发送。桌面端的对话、历史和文件预览独立于计划管理。计划管理面板需要启用计划与运行接口。

## 本地验收

2026-12-03 在本机 Docker Desktop 的 Linux 节点与真实 PostgreSQL 上，通过独立数据库和合成文件验证了整条流程。个人工作区保持停止，没有预设计划。同一提交键返回同一运行。模型替身先要求列文件，再读取实际证据，最后由节点写入 Markdown。通过受鉴权的文件接口读回证据，下一轮追问可复用对话上下文。

该次验收通过前端 190 项测试、Chromium 对话回归和控制面 OpenAPI 0.32.0 校验，真实模型推理与实际扣点在当时待验。官方模型客户端和计费身份的请求契约有独立测试。[后续本地验收](../development.md#2026-12-04-本地验收)

## 本地验收记录

### 2026-12-11 巡星运行框架本地验收

在 Windows Docker Desktop 的同栈 WebOS 实例上验证。应用桌面联动以 `c890518` 为基线，验收实现为 `5e9c825`。删除整合以 `b0b8e10` 为基线，验收实现为 `62e739e`。在本地 `main@0cdabad` 复查时，巡星、控制面和其余 5 个本地服务均健康，`npm run test:xunxing` 的对话工作器、官方模型适配和 Pi 引擎三组测试通过。

- **真实模型与工具回执**。在全新会话中，`deepseek-flash` 按名称找到已发布的「七曜作品集」，以工具回执打开 v2。另用一次真实模型请求为临时应用发起删除确认，用户确认前应用和测试记录仍在。两次调用均完成结算。[个人应用现场验收](../qiyao-xunxing-personal-apps.md)
- **制作、续改与桌面**。本地浏览器验证了刷新后从桌面和启动台打开正式版。隔离 PostgreSQL 与 Shell 回归覆盖首次成功自动发布、显式草稿保留、续改绑定原应用及发布后复用图标。跨会话名称查找覆盖同名冲突和账号隔离。[数据库回归](../../apps/control-plane/internal/cloudagent/dialogstore/app_build_skill_postgres_test.go) · [桌面回归](../../apps/shell/src/shell/releasedPersonalApps.test.tsx)
- **验收边界**。生产环境整体验收待执行。作品集内的「AI 润色简介」需要单独启用程序内 AI 接入，本机实测时该按钮处于禁用状态。[程序中的 AI 调用](../qiyao-xunxing-personal-apps.md#程序中的-ai-调用)

### 此前的本地验收

**2026-12-11 网页会话续签。** WebOS 基线 `cb98d11`。日志记录访问令牌在页面打开期间到期，巡星读取会话列表和消息时收到 401。修复前，缩短浏览器收到的令牌有效期可在隔离 Chromium 复现页面未发起续签。修复后，本机控制面通过已有网页会话成功签发新令牌。巡星用新令牌读取同一对话，未发送草稿保留。验收未发送模型请求。[会话回归](../../apps/shell/src/session/sessionStore.test.ts) · [巡星回归](../../apps/shell/src/shell/XunxingAgent.test.tsx)

**2026-12-10 桌面 Pi 引擎接入。** WebOS 基线 `e955a9c`，内嵌 Pi 源码与桌面端 `aa5a15b` 一致。Windows 11 使用 Node.js 24 和隔离 PostgreSQL 16，Linux 候选镜像使用与生产对话工作器相同的非特权账号、只读根文件系统和临时挂载。控制面 Go 全量测试、巡星对话和 HTTP 的 PostgreSQL 回归、61 项巡星组件测试及 8 项 Chromium 场景通过。Linux 候选中的工作器测试覆盖两条官方网关路径，分别验证 503 后复用幂等键、工具调用 ID 回传和会话追问，也验证报告写入后重试只产生一次写入。当次模型请求使用本地响应替身。[工作器回归](../../apps/control-plane/internal/cloudagent/dialog/native_dialog_test.go)

2026-12-07，分支 `feat/xunxing-session-sidebar`，基线提交 `abc84f7`，验收时工作分支最新提交 `d3381e8`。环境：Windows 11 Pro、Docker Desktop、Playwright Chromium。

通过的命令与结果：

- `npm run test:e2e -- tests/e2e/xunxing-agent.spec.ts`：7 项全部通过，包含新增的「archives, restores, deletes, and starts a session in a chosen folder」。
- `npm run typecheck`：通过。
- `npm run test --workspace @deos/shell`：1173 项通过；`src/App.test.tsx` 中 2 项映射编辑测试在默认 5 秒超时下因全量并发超时。单独运行 `npx vitest run src/App.test.tsx` 为 20/20 通过；以 `npx vitest run --root apps/shell --testTimeout=15000` 运行全量为 1175/1175 通过。该超时与本功能改动无关。
- `DEOS_TEST_POSTGRES_IMAGE=docker.m.daocloud.io/library/postgres:16-alpine go -C apps/control-plane run ./cmd/test-postgres ./internal/cloudagent/dialog ./internal/cloudagent/dialogstore`：两个包均在一次性 PostgreSQL 容器上通过（dialog 3.824s，dialogstore 3.090s）。
- `DEOS_TEST_POSTGRES_IMAGE=docker.m.daocloud.io/library/postgres:16-alpine go -C apps/control-plane run ./cmd/test-postgres ./internal/httpapi -run TestPostgresAgentDialogManagementAPI`：`internal/httpapi` 在一次性 PostgreSQL 容器上通过（2.251s），覆盖会话管理接口。
- `npm run test:contracts`：6 项路由与 OpenAPI 契约测试通过，附带契约校验全部通过。
- `npm run test:contracts:compatibility`：通过；`control-plane.v1.yaml` 53 项已知漂移、0 项新增破坏性变更，`ai-gateway.v1.yaml` 0 项。
- `npm run build`：通过。

未验证项：spec 中的手动 `npm run dev` 验收未执行，刷新后会话持久化和真实 390px 宽度下的抽屉表现未经人工目测（本次 E2E 在 390px 视口自动验证了抽屉打开后不横向溢出）。真实模型付费调用与生产发布不在本次验收范围。
