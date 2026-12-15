# 七曜巡星 V0 本地验收

本手册在隔离的本地实例验收七曜巡星 V0：控制面保存计划，受信的云端 Agent worker 认领排队运行，在 containerd 节点拉起短生命周期的 Linux 容器，由工具层代理模型、来源、工作区文件和邮件，结果写入工作区。验收环境为 Windows 11 上 Docker Desktop 的 Linux amd64 引擎，节点使用真实的 nerdctl/containerd，数据库为本地 PostgreSQL。本文只覆盖本地隔离实例，不涉及生产部署。[引擎设计](../qiyao-cloud-agent-engine-design.md)

默认工作区冒烟不会启动巡星 worker，计划接口返回 `503 CLOUD_AGENT_UNAVAILABLE`。使用定时简报验收入口会启用控制面计划和运行接口，并在独立节点中启动 worker。也可按下文手动配置 V0 环境。

## 本地整版发布体验与验收

本节给出一条完全本地、使用合成数据的整版体验与验收路径。47 项应用矩阵以[完整本地交付设计](../superpowers/specs/2026-12-04-qiyao-os-full-design.md#逐项验收)为准，本文不重复逐项计划。

### 现场演示（本机模拟 WebOS）

本节给出一条面向客户的现场点击路径，演示数据只使用本机隔离 WebOS、本地种子账号和本地模型/来源/媒体夹具，覆盖三条场景。它不新增验收状态，也不重复历史检查点或逐项矩阵结果（矩阵见 [47 项发布验收矩阵](./qiyao-release-acceptance-matrix.md)）；最终结论以完成当日精确最终 SHA 的实测记录为准。现场演示用下面的 `formal-linux.ps1` 启动专用实例；自动化整版验收仍按[准备](#准备)使用 `formal-workspace-smoke.ps1`。启动参数见 [`formal-linux.ps1`](../../deploy/local/formal-linux.ps1)，`-WorkspaceIdle` 的独立说明见 [Linux 工作区验收](./linux-workspace-local-acceptance.md)，定时与媒体夹具说明见[官方模型与定时简报](#官方模型与定时简报)。

**启动。** 在仓库根目录执行（PowerShell 7、Node.js 24 和 Docker Desktop Linux amd64 已就绪）：

```powershell
pwsh -File deploy/local/formal-linux.ps1 -Action Start -Instance qiyao-local-mock-demo-dec05 `
  -ScheduledBrief -WorkspaceIdle -VideoFixture -TranscriptionFixture `
  -WebPort 56241 -ApiPort 56242 -NodePort 56243 -DatabasePort 56244 -GatewayPort 56245 `
  -NetworkSubnet 10.247.130.0/24
```

首发演示使用预留实例名 `qiyao-local-mock-demo-dec05`；Web、API、节点、数据库和网关均为本机回环端口，网络为 `10.247.130.0/24` 的隔离网络。`-VideoFixture -TranscriptionFixture` 需要 `-ScheduledBrief`，本例一并启用；E1–E3 不依赖媒体夹具，`-ProgramImage` 不需要。若 Docker 报告网段重叠，按启动器提示只改用不重叠的私有 `-NetworkSubnet`，首次演示的实例名和端口保持不变。

启动完成后打开 [http://127.0.0.1:56241/console/os](http://127.0.0.1:56241/console/os)。就绪检查：[API /readyz](http://127.0.0.1:56242/readyz) 返回 `ready`，[节点 /readyz](http://127.0.0.1:56243/readyz) 返回 `ready` 且 `backend=nerdctl`，[网关 /readyz](http://127.0.0.1:56245/readyz) 返回 `ok`；`-Action Status` 可列出本实例容器与端口，数据库只监听 `127.0.0.1:56244`。演示与运行时访问全部走本机回环和本地种子登录，不使用远程 SSO、真实账号或真实凭据；不要配置 SMTP、真实邮件或其他外部渠道。首次准备可能下载公共依赖和固定摘要的运行时镜像；之后可用启动器的缓存参数（如 `-ArtifactCacheDirectory`、`-GoModuleCache`）复用已核验的本地产物以离线运行。

**停止。** 演示结束只按精确实例名停止，并保留数据卷；重复演示必须使用本次实际选定的新实例名：

```powershell
pwsh -File deploy/local/formal-linux.ps1 -Action Stop -Instance qiyao-local-mock-demo-dec05 -ScheduledBrief
```

只有同时传入 `-ScheduledBrief` 才会清理该实例的隔离网络；数据库、节点和网关卷保留。不要用前缀、通配或相似实例名停止。重复演示需要干净的空夹具：先按上一轮的精确名称执行 Stop，确认该实例已停止后，才复用空闲的回环端口，并为新一轮选择新的唯一本地实例名；Stop 始终使用同一选定名称。旧实例的数据卷保留，不自动清理。

**合成身份。** 仅在该隔离实例中使用：所有者 `demo@deos.local` / `demo1234`，同组织非所有者 `viewer@deos.local` / `viewer1234`，另一组织 `other@deos.local` / `other1234`。口令来自本地种子迁移，只适用于该实例，不对应真实账号或客户。

#### E1 · 夜间订单演练与本地放行

1. 以 `demo@deos.local` 登录，从应用市场安装并打开「订单追踪助手」，进入「夜间值守演练」，点击「载入夜间合成夹具」。
2. 在「接单回执」核对：`收到 7 条事件`；`库存不足：SKU-COFFEE-12 需 60，现有 48。`；`未知 SKU：SKU-GHOST-99。`；重复事件显示 `重复回放已忽略`。再点一次「载入夜间合成夹具」，摘要显示 `重复忽略 6`，不新增草稿。
3. 在「待放行草稿」打开一份 `SHP-…` 的「查看放行草稿」；「草稿详情」含 `SKU-COFFEE-12`。展开「本地演示审批草稿（无执行）」核对载荷；页面同时标明「实际运行态」「未接入外部系统」。点「保存订单工作台」，看到 `订单工作台已保存`。
4. 在「放行审批」点「准备真实本地审批」，在「审批人」中选择选项 `Demo Viewer（只读成员）`（`viewer@deos.local`），点「创建并提交审批」，看到 `已提交真实本地审批 <审批编号>，状态：待审批`；此时「登记演练放行（不执行外部作业）」保持禁用。
5. 另开无痕窗口或独立浏览器配置文件（复核人可自行安装该应用），以 `viewer@deos.local` 登录并打开同一应用与「夜间值守演练」，点「刷新收件箱」；在「审批收件箱」找到该审批，点「批准」，看到 `已批准审批 <审批编号>（已通过）`。
6. 回到所有者会话，点「读取审批结果」，看到 `审批已通过，且已读取并核对放行内容。可在本轮会话登记本地演练放行。`；再点「登记演练放行（不执行外部作业）」，看到 `已在本地登记演练放行。未调用 ERP、库存或支付接口；请保存订单工作台以保留记录。` 与 `本地演练放行已登记：…`，随后保存。刷新并重开应用，草稿与本地放行记录仍在，同一草稿只有一条放行。
7. 本场景不触发真实订单、库存、物流、支付或客户通知；`other@deos.local` 不参与该同组织审批。

#### E2 · 关闭浏览器后的定时简报

1. 以 `demo@deos.local` 登录，从应用市场安装并打开「政策、情报员工」。
2. 在「关注主题」填写 `巡星验收通讯`（与本地 RSS 夹具同名），「时区」填 `Asia/Shanghai`，选择「每天」并勾选「启用每日计划」；「每天时间」填当前 `Asia/Shanghai` 时间 +2 分钟。全新隔离种子实例的默认投递仍为站内通知；若计划已有配置过的收件地址，界面会遮蔽显示该地址，勾选「保存后只保留站内通知」并保存计划，才会对后续定时显式移除；仅勾选而不保存不会提交，也不会改动旧计划。干净演示请继续使用新的空夹具实例。保存前记录运行、通知与账单的当前基线。点「保存计划」，看到 `计划已保存。`，并核对「下次生成」显示预期的时间与日期。
3. 关闭所有演示标签页，不保留页面；保留本实例自身的 worker 栈持续运行，并留出短暂的完成时间。交互工作区保持停止（本演示不需要启动它）。到点后由本实例的两个本地调度 worker 领取。可用下面的命令取北京时间：

   ```powershell
   [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId((Get-Date).ToUniversalTime().AddMinutes(2), 'China Standard Time').ToString('HH:mm')
   ```

4. 到点后重新打开 WebOS，对照保存计划前记录的基线，只核对本次新增的精确运行、通知与扣费增量（本次到期相对基线只新增一份运行，刷新不新增；核对后可取消勾选「启用每日计划」并保存）：
   - 「通知」→「通知中心」相对基线只新增一条 `政策简报已生成` / `定时政策简报已完成，可在应用内查看。`；点「查看运行」→「运行详情」状态 `已完成`、触发 `定时`；再点「下载简报」，得到与本条实际运行对应的同一份 Markdown 文件，读取或下载不新增运行，也不扣费。下载完成后，复核人按一次 Esc 从「运行详情」返回原「查看运行」按钮，再按一次 Esc 关闭通知中心并让焦点回到任务栏入口。
   - 打开「政策、情报员工」→「最近运行结果」显示 `巡星验收通讯`、`已完成`、`定时触发`；点「查看最近简报」看到标题 `巡星本地定时简报` 和链接 `巡星验收通讯`。该链接是本地 RSS 夹具生成的合成原文地址，不做外部下载。
5. 返回控制台 →「使用与额度」→「最近账单」（`/console/credits`）：相对基线只新增一条模型 `formal-brief` 的 `扣费`，核对只有一笔结算，且请求 ID 与该运行、摘要步骤对应；实际发出的合成调用次数只在测试夹具中统计，账本界面不显示该计数。刷新或重开不新增第二条，余额只减一次。该账本是本地模拟账单，不是真实供应商结算。
6. 用 `viewer@deos.local` 打开「政策、情报员工」，看不到本次新增运行或产物；`other@deos.local` 属另一组织，不能读取。只有所有者个人工作区可读。

#### E3 · 知识问答、原文引用与转人工

1. 以 `demo@deos.local` 登录，安装并打开「人机协作室」，在「房间名称」填合成名称（如 `巡星现场演示-<当日>`），点「创建房间」；点「添加成员」在「组织成员」中选择 `Demo Viewer`（`viewer@deos.local`），点「确认添加」，应出现「移除 Demo Viewer」。
2. 打开「企业知识问答助手」，在「制度标题」填 `财务须知`，「制度正文」填 `差旅报销须先开具发票，再填报申请。`，点「添加制度」。
3. 在「查找制度依据」问 `报销怎么走？`，点「查找」；答复显示原文 `差旅报销须先开具发票，再填报申请。`。点 `财务须知 · 第 1 行` 引用，打开「制度原文」，核对其中包含 `再填报申请`。
4. 再添加一条合成私有制度（标题如 `合成机密制度`，正文含唯一标记，如 `合成机密原文-<随机>，不得写入转人工消息。`）。问 `玄武七号通行证如何办理？`，点「查找」，看到 `没有找到直接相关的条款。`；点「转人工」。
5. 在「转人工」选择目标协作室；「转人工消息预览」只含问题、转人工原因和固定说明，不含制度标题、正文或标记。「确认发送」在勾选「我已核对」前保持禁用；勾选后发送，看到 `已转人工：消息已发送到「<房间名>」`。回到「人机协作室」点「刷新房间」，消息同样不含制度标题、正文或标记；`other@deos.local` 属另一组织，不能读取该房间或消息。
6. 真实授权共享与撤销不在此现场路径中重复。其产品验收标签见 [`scheduled-brief.spec.ts`](../../tests/formal-workspace/scheduled-brief.spec.ts)（`分享到协作室`、`确认分享`、`已分享到「…」。`、`移除 <成员>`，撤销后读取返回 `404`）和 [`enterprise-qa-shared.spec.ts`](../../tests/formal-workspace/enterprise-qa-shared.spec.ts)（`共享制度来源`、`第 1 行`、`无权/已撤销` 等），以及 [47 项发布验收矩阵](./qiyao-release-acceptance-matrix.md) 第 2、5、7、17 项。

**边界。** 本节只覆盖上述三条本地点击路径；不声称已逐项演示 47 项，也不声称真实客户、真实账号、真实供应商、外部来源下载、真实邮件或生产环境通过。本地审批、本地演练放行和本地模拟账本只写隔离 PostgreSQL 与本地工作区，不调用 ERP、库存、支付、物流或真实模型供应商。完成后在最终精确 SHA 上记录日期、实例名、三条场景结果与日志链接；在该记录出现前，不把现场演示写成“已通过”。

#### 现场补充经验（本地实测）

以下只记录上述三条本地路径的操作经验，不新增场景或判定。它们来自新增控件之前、精确 `01de365` 在自有实例 `qiyao-scheduled-dryrun-01de365c` 上使用实际 Chrome 完成的用户操作复跑；仍只适用于本机隔离 mock，不改变上文步骤与判定，也不代表生产。

- **复核期间关闭所有者标签页。** 若所有者在等待复核时关闭标签页，重新打开同一份仍显示待审批的草稿、选择同一复核人，并沿用现有表单重新准备和提交，会重新关联到同一审批（实测新增审批 POST 为 0）；随后只登记一次放行。换用另一份不同草稿则可能合理地需要另一条审批，不能据此当作重复提交。
- **全新检出先安装依赖。** 全新检出先执行 `npm ci`；当 lockfile 中全部 tarball 已在本机 npm 缓存中时，可条件性加 `--offline`（精确 `928e6c3` 的干净离线安装装入 419 个包并完成本地构建）。
- **E2 账本可选对账。** 当前 E2 账本（`f5f33ef`）的「导出本页筛选结果」可用于可选对账，但只包含当前显示与筛选结果，不是全部页面；导出本身不新增请求。

### 准备

- Windows 11 上的 PowerShell 7、Node.js 24 和 npm。
- Docker Desktop 使用 Linux amd64 引擎和本机命名管道上下文。
- 首次运行安装前端依赖和 Playwright Chromium。启动器按固定摘要下载运行时与镜像，已有缓存时可复用；验收运行只使用本地夹具和合成数据。
- 每次运行使用独立实例、回环端口、数据库和卷。Docker 默认地址池耗尽时，用 `-NetworkSubnet` 选择不重叠的私有网段。

在仓库根目录执行：

```powershell
npm ci
npx playwright install chromium
pwsh -File deploy/local/formal-workspace-smoke.ps1 -VerifyScheduledBrief
```

默认套件从当前检出构建真实控制面、两个调度 worker、AI 网关和 nerdctl/containerd 节点，并启动隔离 PostgreSQL。默认应用列表包含定时简报、文档、日用、知识、运营、练习、白板、团队、`creative-apps.spec.ts`、`workflow-apps.spec.ts`、`final-apps.spec.ts` 和媒体互操作。视频生成与会议纪要需要对应夹具：

```powershell
pwsh -File deploy/local/formal-workspace-smoke.ps1 -VerifyScheduledBrief -VideoFixture -TranscriptionFixture
```

只复跑指定应用时传入 `-OfficialAppSpec`，该参数替换默认应用列表：

```powershell
pwsh -File deploy/local/formal-workspace-smoke.ps1 -VerifyScheduledBrief -OfficialAppSpec creative-apps.spec.ts,workflow-apps.spec.ts,final-apps.spec.ts
```

已有浏览器、运行时或 Go 模块缓存时，可加 `-ChromiumExecutable`、`-ArtifactCacheDirectory` 和 `-GoModuleCache`。

### 企业演示门禁

企业演示门禁在默认定时简报应用套件通过后，使用同一个隔离实例追加第二组 Playwright 用例。它不改变默认应用列表；第一组仍先运行（使用 `-OfficialAppSpec` 时即所选子集），第二组随后复用同一实例，首次安装类用例因此仍从新实例开始：

```powershell
pwsh -File deploy/local/formal-workspace-smoke.ps1 -VerifyScheduledBrief -VerifyEnterpriseDemo
```

`-VerifyEnterpriseDemo` 必须和 `-VerifyScheduledBrief` 一起使用；`-EnterpriseDemoSpec` 需要同时启用 `-VerifyEnterpriseDemo`。第二组默认运行 `first-run.spec.ts`、`enterprise-qa-escalation.spec.ts` 和 `night-order.spec.ts`；可用 `-EnterpriseDemoSpec` 选择其中部分用例，重复的选择合并为一次执行，指定的文件缺失时会给出明确错误。实例、本地模型替身、视频/转写夹具、种子账号和停止后保留数据卷的清理流程都与上文相同。`night-order.spec.ts` 由 root 合并引入；缺少它时，不把订单场景记为通过。

演示只使用合成账号、合成材料和本地 `formal_local` 模型替身，不调用真实商品模型，也不向真实用户或外部渠道发送消息：

1. **订单重放与发货草稿等待审批。** `night-order.spec.ts` 重放同一签名合成订单事件，核对只处理一次；库存和发货草稿保持等待审批的 drafthold 状态，审批前不写入订单或发货变更。审批后的状态变更只发生在隔离 PostgreSQL，不触发真实物流、支付或客户触达。
2. **浏览器关闭的定时简报。** 默认定时简报用例在关闭 WebOS、交互工作区保持停止后由计划触发；核对只领取一次、只结算一次、只写入一条持久收件箱通知，节点重启后简报 Markdown 和原文链接字节稳定，同组织其他账号与另一租户仍不可读取。详见[官方模型与定时简报](#官方模型与定时简报)。
3. **权限范围内的知识问答与转人工。** `enterprise-qa-escalation.spec.ts` 核对有依据时的原文行引用；没有直接依据时保留问题、显示转人工原因，发送按钮在勾选「我已核对」前保持禁用。预览和实际消息只含问题与转办原因，不含制度标题、正文或引用行，并且只发送到当前账号可访问的已批准合成协作室。

**计划项。** 使用两个实际本地账号（所有者发起、复核人处置）的演示复核仍待执行；当前记录不把双账号流程写成已通过。真实供应商模型、真实邮件/短信或其他外部消息、生产环境和生产硬件也未纳入本地验收。快照克隆的本地启动仍待实际数据验证；本演示与验收不发起真实支付或网络写入。

**01:37 检查点待办（历史）。**

- **E1**：模拟付费市场结账不涉及；同源重复事件只消费一次；库存检查/告警；草稿与已拥有分离且其他组织不可见；人工审计与角色检查后一次演练放行；每草稿多订单重放修复在 `.tools/night-approval-ledger`，未证明部分如实披露。
- **E2**：关闭 Chrome、两个调度 worker；一次请求/一次结算；持久产物与一条应用内通知；节点真实重启后仍可读，交互工作区停止。已知新 503 为刻意注入（`formal-scheduled-retry.log`）：run `b829fa58-18c9-47f7-92d1-8d1e3801018e` 以 failed 结束，队列 attempts 3，但仅 1 次供应商调用且无成功结果；安全同 hold 重试进行中。
- **E3**：真实账号范围文档与人工升级流程；精确 5 个浏览器用例含首用、知识库与 3 条夜间订单测试断言；租户/组织级 RAG、真实 BI/ERP/信号、物理外设与外部通知仍待验。
- **其他**：每周工作日 typed/OpenAPI/真实 PG 已在 worker 完成，原生浏览器证明在测试专用状态属性修复后复跑中，尚未合并；自 00:00 起观察 `7dfa7d0` 部署的 7 小时进程，区间采样仍在进行，计划于 01:45/04:45 在自有测试账号上到期，不宣称完成；此前配对备份（独立源 `c2756d6`）已还原本地 PG+state 并在原实例保持稳定 ID，当前候选的新配对准备中；8-level-start 实测 4219ms p95，高于 3000ms 目标，已拒绝不安全的并发补丁，单启动夹具别名改进另立范围；原生精确 `3378a8b` 的 Windows Docker Desktop 生产 Dockerfile 六个服务本地核验（全新迁移、公共 shell 就绪、匿名 401、无外部发布），独立官方 Trivy 0.76.2 JSON 扫描 3 个镜像 0 个可修复 high/critical（未修复项有意排除），Docker 审计留存为按 SHA 键控的单独导出日志，不声明最新。

**01:54 检查点（历史）。**

- **组合候选**：`73c29df` 正在运行 47 + 企业演示 + Linux 生命周期组合，完成前不宣称通过；weekly 证明与默认企业 runner 已整合至 `b5e5eca`（`3283b7b`）。
- **访问切换/撤销**：`.tools/rc-enterprise-sweep` 在 `qiyao-scheduled-a93fa92761f8` 通过精确一次定时（Chrome 关闭）、两项访问切换/回滚、节点中断停止恢复与 2 个撤销用例（终端 24ms、禁用账号 11ms、团队 websocket 23ms）；守卫接受精确 `qiyao-scheduled` 前缀后通过，已合并 `2249494`。
- **升级与桌面**：精确 `73c29df` 真实 PostgreSQL 升级通过，保留旧数据与测试角色（`candidate-pg-upgrade-73c29df.log`）；桌面 `aa5a15b` 不调用这些 OS 路由，仅本地 `WorkflowChecks` 通过，原生二进制实时互操作待验。
- **配对恢复**：精确 `bade473`（`smoke-01a242205740`）克隆离线 PG/state 身份、文件 SHA/模式与 fence 5 一致；源重启 API 为 owner 200、同组织非 owner 404、异组织 403 且 ID 不变，generation 5→6→7；克隆 API 未运行，快照本地启动仍待实际数据，不涉及真实支付或网络写入。
- **生产镜像演练**：精确 `3378a8b` 三镜像演练助手在本机 Windows 源 `D9DCF92D` 通过 33 个单元测试、命名管道上六个服务及精确索引/平台 manifest 检查；正常本地 CLI 已并入 `73c29df`；无真实生产或 Linux 独立运行。
- **定时观察**：`7dfa7d0` 01:45 首次因种子合成主题不匹配 fixture RSS，源检查点无匹配、0 次模型调用计数（fixture 在计数前拒绝）、3 次通用失败尝试且无产物/无扣费；01:50 修正后首次成功，用户浏览器与交互工作负载均停止（run `3f48a626-cf0c-4028-aa56-71203f438fd8`），attempts 1、一次扣费、持久 MD 精确；04:45 第二次仍已计划。
- **修复与增量**：真实零匹配 → 确定性无模型/无扣费在 `.tools/empty-brief`；实际 modeled 503 同 hold 修正初审；生产默认 opt-in 关闭，待供应商预验收契约，仅 mock。I1 精确通知运行（optional `0.47` + `0064` pipeline）在 `.tools/notice-run-contract`、`.tools/notice-run-view` 开发中；E1 每草稿应用与 DB 去重守卫并行不同文件，当前 21 个单元测试，桌面待续；E3 窄屏 focus/reveal clipped 待修，live permission source reader worker 已隔离且未写共享房间。
- **只读参考**：外部投递验签/去重参考 [Shopify delivery verification](https://shopify.dev/docs/apps/build/events/verify-deliveries)，查询时文档级 ACL 参考 [Microsoft document-level access](https://learn.microsoft.com/en-us/AZURE/search/search-document-level-access-overview)；仅作机制对照，未复制或接入外部服务。

**02:52 检查点（当前，北京时间）。** 精确 `a1d6e1bb2221a2fa84e288e5da2956df6eb353e0` 正式 `qiyao-scheduled-25578cfd102b` exit 0 并已停止（`full-release-notice-rc-a1d6e1b.log`）：47 项矩阵对应官方浏览器 44/44、企业演示 7/7、访问切换/程序/单写者/回滚 2/2、真实中断停止恢复 1/1、2 个账号/团队撤销。`a1d6` 选择集 3/3：通知打开返回 EXACT run 且返回焦点；503 场景单 worker claim、2 次供应商调用/1 笔扣费/一条已投递；无匹配 RSS 0 供应商/0 扣费。v0.46→0.47 OASDiff `[]` breaking；真实 PG 队列/API 通知、旧 PAT 403、owner+tenant、fenced cancel 通过；精确 `0064` 旧库升级 PASSED；配对离线克隆审计 `notice-paired-rescue-a1d6e1b.json` 证明 3 个运行/通知/产物、一个 owner 读取且 peer/跨租户被拒，无 live clone API。原生 73 精确 idle + network PASS，数据保留且禁用出口时新的授权入站仍可访问。Node trace 分支 `a4fb4d4`：真实 45/45 上传/mock task/0 OOM，1/2/4/8 并发 p95 572/1065/2211/4306ms；8-stage lock p95 3122.86ms 仍高于 3s 阈值；无启动行为变化。Chrome 视觉样本精确 `66f3f0a`：17 个官方应用加 shell；窄表格 `e34d7f0`、合同保存 `8d213a2`、流程图 `ee239f1` 修复在桌面/窄屏验证；任务栏五窗口固定控件修复待真实截图。E1 `78eb077` 组合 4/4 独立发布分支，原子去重真实 PG `870d3d7`。精确隔离断网定时安全失败 `f26d1256…` 通过：固定中文原因、attempts 3、0 供应商/0 扣费；cleanup recheck 仍在 premerge。应用共享来源 bounded/revoked 原型尚未接线。仅本地一次合成订单到达试点，enqueue 预期计划快照守卫 `0.48` 待做；无外部事件、ERP 或真实财务。Soak `7dfa7d0` 02:52 sample 172 ok，01:50 修正后成功，04:45 待观察。生产精确 `3378` 全 high 扫描未含所列修复（services 83H/1C、web 1H、PG 91H/3C），MiniZip 不在 vendor 证据中；PostgreSQL 链接 libxml2 未解决，SQLite 未链接进主可执行文件。Web Caddy 隔离复核 `9033b17` 构建通过，未链接 go-jose/v3，两个 Caddy 配置离线校验通过（上游 [PR 8368](https://github.com/caddyserver/caddy/pull/8368)、libxml2 [CVE-2026-6653](https://security-tracker.debian.org/tracker/CVE-2026-6653)）；完整三镜像最终版未做。最新安全工作仅本地，无 push/deploy/真实费用。

**02:52 归属与待证。** T15/C15 正式组合（本文件，`.tools/proof-checkpoint`）；I1（T7/T6）C12（`.tools/notice-run-contract`、`.tools/notice-run-view`）；E1 C13（`.tools/night-approval-ledger`）；T14 C12（`.tools/table-mobile-start`）；T16 C15（`feat/qiyao-production-wiring`）；T1 C01 soak；E2 C14 / T11 C05（`.tools/empty-brief`）；配对克隆 T12 C10。剩余证明：同候选 47 全绿（44/44 官方用例仅对应 47 矩阵）、04:45 soak、`f26d1256…` cleanup recheck、任务栏真实截图、共享来源接线、计划快照守卫 `0.48`、live clone API/本地启动、8-stage p95≤3s、生产所列修复与完整三镜像、真实生产/Linux 独立运行。优先级变化：仅新增 `f26d1256…` cleanup recheck 与 04:45 soak 为冻结前收尾项，其余按原优先级保留。本块为最新；01:54 及更早记录保留为历史。

**宽度与键盘。** 演示界面按桌面 1440×900 和窄屏 390×844 核对；键盘路径检查 Tab 顺序、可见焦点、Esc 关闭、模态关闭后的焦点恢复，且无键盘陷阱。未实际覆盖的宽度不记为通过。

**环境。** Windows 11、PowerShell 7、Node.js 24、Docker Desktop Linux amd64、本地 PostgreSQL、真实 nerdctl/containerd 和 Playwright Chromium；账号、材料、来源、菜单、视频和转写均为本地夹具或合成数据。

**当前证据（2026-12-05 01:37 检查点，历史）。** 精确候选 `35b6291` 在夹具 `qiyao-scheduled-4ab01242eaf3` 中实际通过 44/44 项官方浏览器用例（对应 47 应用矩阵，含共享分组）和 5/5 企业演示，环境为真实 Docker Desktop Linux nerdctl/containerd、PostgreSQL 16 和 Chrome；企业演示日志为 `full-release-enterprise.log`。早前 `953b631` 为 44/44 加 4 个 Go 模块通过；`bade473` 仅格式化浏览器脚本并通过固定 GET 测试，尚未精确全量 sweep。访问切换附加套件在该次执行中于过时的实例名校验处中止，早于 API 调用；停止/恢复与撤销未执行，该独立门禁由 Claude 在 `.tools/rc-enterprise-sweep` 修复。`35b6291` 的 44/44 与 5/5 仍不等同于同候选 47 全绿。

**当前证据（2026-12-05 01:54 检查点，历史）。** 当前候选 `73c29df` 正在运行 47 + 企业演示 + Linux 生命周期组合，完成前不宣称通过；weekly 证明与默认企业 runner 已整合至 `b5e5eca`（`3283b7b`）。`.tools/rc-enterprise-sweep` 在 `qiyao-scheduled-a93fa92761f8` 通过精确一次定时（Chrome 关闭）、两项访问切换/回滚、节点中断停止恢复与 2 个撤销用例（终端 24ms、禁用账号 11ms、团队 websocket 23ms），守卫 `2249494` 已合并。精确 `73c29df` 真实 PostgreSQL 升级通过，保留旧数据与测试角色（`candidate-pg-upgrade-73c29df.log`）；桌面 `aa5a15b` 不调用这些 OS 路由，仅本地 `WorkflowChecks` 通过，原生二进制实时互操作待验。精确 `bade473`（`smoke-01a242205740`）克隆离线 PG/state 身份、文件 SHA/模式与 fence 5 一致；源重启 API 为 owner 200、同组织非 owner 404、异组织 403 且 ID 不变，generation 5→6→7；克隆 API 未运行，快照本地启动仍待实际数据，不涉及真实支付或网络写入。`3378a8b` 三镜像演练助手在本机 Windows 源 `D9DCF92D` 通过 33 个单元测试、命名管道上六个服务及精确索引/平台 manifest 检查；正常本地 CLI 已并入 `73c29df`；无真实生产或 Linux 独立运行。`7dfa7d0` 01:45 首次因种子合成主题不匹配 fixture RSS，源检查点无匹配、0 次模型调用计数（fixture 在计数前拒绝）、3 次通用失败尝试且无产物/无扣费；01:50 修正后首次成功，用户浏览器与交互工作负载均停止（run `3f48a626-cf0c-4028-aa56-71203f438fd8`），attempts 1、一次扣费、持久 MD 精确；04:45 第二次仍已计划。真实零匹配修复在 `.tools/empty-brief` 进行中；实际 modeled 503 同 hold 修正初审；生产默认 opt-in 关闭，待供应商预验收契约，仅 mock。I1 在 `.tools/notice-run-contract`、`.tools/notice-run-view` 开发中；E1 每草稿应用与 DB 去重守卫并行不同文件，当前 21 个单元测试，桌面待续；E3 窄屏 focus/reveal clipped 待修，live permission source reader worker 已隔离且未写共享房间。外部投递验签/去重与文档级 ACL 仅作只读机制参考：[Shopify](https://shopify.dev/docs/apps/build/events/verify-deliveries)、[Microsoft](https://learn.microsoft.com/en-us/AZURE/search/search-document-level-access-overview)；未复制或接入外部服务。仍不宣称同候选 47 全绿或生产就绪。

### 合成账号与演示流程

隔离实例的种子账号均为合成数据：所有者 `demo@deos.local`、同组织非所有者 `viewer@deos.local`、另一组织 `other@deos.local`。口令由本地种子迁移提供，仅用于该实例。

1. 登录 WebOS，从应用市场安装并打开目标应用。录入合成材料，保存后刷新并重新打开，核对保存结果和导出文件。
2. 打开「政策、情报员工」，填写主题、每日时间和时区并启用计划，然后关闭页面。交互工作区保持停止，由服务端领取计划，经本地 `formal_local` 网关夹具调用模型替身，结果写入个人工作区。
3. 重新登录，打开简报核对原文链接和运行记录，并显式分享到同组织「人机协作室」。受邀的同组织账号可读取副本；异组织账号和被移除成员不可访问。
4. 用 `-OfficialAppSpec` 复跑需要重点核对的应用和失败恢复场景。

### 范围与限制

- 验收范围限于本机 Windows Docker Desktop Linux amd64、本地 PostgreSQL、真实 nerdctl/containerd 和 Chromium。
- 模型、来源、视频、转写、账号均为本地夹具或合成数据。真实供应商协议与输出质量、真实邮件、外部硬件和生产环境不在本路径内。
- 没有带日期的实测记录时，不声称其他浏览器、其他操作系统或 24 小时连续运行通过。
- 最终六个应用、完整 47 项发布和生产硬件或供应商结果须以实测证据另行确认。本节不把未观察到的项目记为通过，发布状态在证据齐备后确定。

### 专用本地合成订单到达演示（可选）

本节在独立本地实例中，用专用生产者把一份合成订单 CSV 投递到当前所有者个人工作区的 `qiyao-local-order-events/`，再由实际产品「七曜巡星」的「计划与运行」→ CSV 汇总计划产出结果，不新建演示应用或演示界面。测试使用本地合成数据，订单汇总全程零模型调用、零邮件投递。验收先通过隔离的本地模型夹具创建一条计划查询回执，再记录订单汇总的计数与账本基线。浏览器直接从这条历史消息打开计划详情。生产者合并于集成根 `dd8401c`，夹具测试为 `9af8de5`；证据日志为 `formal-local-order-arrival-v2.log`，初版暂存源约为 `90f50c8`，最终结论以最终源码上的复跑结果为准。

**准备。** 复用与定时简报相同的独立实例（真实控制面、worker、nerdctl/containerd 和隔离 PostgreSQL），取得合成所有者账号的 API 地址、组织 ID 和个人工作区 ID。临时令牌只从该隔离实例的合成所有者取得，仅存在于本次进程内存的 `DEOS_LOCAL_ORDER_DEMO_TOKEN`；不要把它写进命令行、脚本、日志或文档。

```bash
API='http://127.0.0.1:<ApiPort>'
ORG='<组织 UUID>'
WS='<所有者个人工作区 UUID>'
EVENT_ID='<事件 UUID>'
# 从本次隔离实例输入临时令牌；read -s 不回显，也不写入历史、命令或日志。
read -r -s DEOS_LOCAL_ORDER_DEMO_TOKEN
export DEOS_LOCAL_ORDER_DEMO_TOKEN
```

先由操作者为当前所有者预置一个**停用**的 `csv-summary` 计划；`sourcePath` 指向本次事件 UUID 对应的文件，且不设置 `topic` 或 `recipient`：

```bash
curl -sS -X PUT \
  "$API/v1/orgs/$ORG/workspaces/$WS/agent/plans/csv-summary" \
  -H "Authorization: Bearer $DEOS_LOCAL_ORDER_DEMO_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"enabled":false,"time":"08:00","timezone":"Asia/Shanghai","spec":{"sourcePath":"qiyao-local-order-events/<UUID>.csv"}}'
```

`<UUID>` 必须等于传入生产者的 `--event-id`。投递使用内置的精确合成 CSV 字节；`--sample` 只写入所有者自己的私有 spool，`--watch` 则持续监听该 spool 并原子交付新事件：

```bash
node scripts/local-order-report.mjs \
  --origin "$API" \
  --org "$ORG" \
  --workspace "$WS" \
  --event-id "$EVENT_ID" \
  --spool '<仅所有者可读写的私有目录>' \
  --watch
```

一次性演示改用下面的一次性命令；`--sample` 使用内置合成字节并只写入该私有 spool，省略 `--sample` 时只处理 spool 中已有的事件：

```bash
node scripts/local-order-report.mjs \
  --origin "$API" \
  --org "$ORG" \
  --workspace "$WS" \
  --event-id "$EVENT_ID" \
  --spool '<仅所有者可读写的私有目录>' \
  --once --sample
```

生产者不读取其他工作区或目录，也不访问真实订单系统。完成后在进程中清除该令牌：

```bash
unset DEOS_LOCAL_ORDER_DEMO_TOKEN
```

**核对。** 在「七曜巡星」询问「查看我的计划与运行」，从消息里的「查看计划详情」进入 CSV 汇总，核对运行状态与结果文件 `agent-runs/<runId>.md`：

- 结果与内置合成 CSV 的行和列一致；同一 `--event-id` 重放保持稳定，不产生重复运行或重复产物。
- 被篡改的 CSV 字节被拒绝，不写入工作区，也不产生成功结果。
- 运行不调用模型、不发送邮件；不出现真实订单、供应商或外部通知。

「订单追踪助手」的夜间值守演练和真实审批流仍是独立的用户流程，不由本演示代替。

#### 双 worker 中断恢复验证（可选）

需要验证两个调度 worker 同时中断后的恢复时，直接启动一个全新的 `qiyao-scheduled-outage-*` 实例。通用随机包装器的 `smoke-<...>` 前缀不满足该用例的实例名守卫，因此使用下面的专用名称。`-ScheduledBrief` 要求隔离网络和 5 个互不相同的端口：

```powershell
pwsh -File deploy/local/formal-linux.ps1 -Action Start `
  -Instance 'qiyao-scheduled-outage-<12位十六进制>' `
  -ScheduledBrief `
  -WebPort <WebPort> -ApiPort <ApiPort> -NodePort <NodePort> `
  -DatabasePort <DatabasePort> -GatewayPort <GatewayPort>
```

按既有指南设置夹具账号、Chrome 和实例地址，再运行中断恢复用例：

```powershell
$env:DEOS_FORMAL_SCHEDULED_INSTANCE = 'qiyao-scheduled-outage-<12位十六进制>'
$env:DEOS_WORKSPACE_E2E_URL = 'http://127.0.0.1:<WebPort>'
$env:DEOS_WORKSPACE_E2E_NODE_URL = 'http://127.0.0.1:<NodePort>'
$env:DEOS_WORKSPACE_E2E_EMAIL = 'demo@deos.local'
$env:DEOS_WORKSPACE_E2E_PASSWORD = 'demo1234'
$env:DEOS_FORMAL_WORKSPACE_CHROMIUM_EXECUTABLE = '<Chromium 可执行文件，可选>'
node node_modules/@playwright/test/cli.js test `
  --config=playwright.formal-workspace.config.ts `
  scheduled-worker-outage.spec.ts
```

验证结束用同一实例名并再次带上 `-ScheduledBrief` 停止实例，以清理该计划的网络：

```powershell
pwsh -File deploy/local/formal-linux.ps1 -Action Stop `
  -Instance 'qiyao-scheduled-outage-<12位十六进制>' -ScheduledBrief
```

证据日志为 `formal-worker-outage-v2.log`。该可选项只使用合成账号和本地夹具；两条证据日志都应在最终源码上复跑后再记为通过，`90f50c8` 附近的初版暂存源不作为最终结论。不涉及真实订单、供应商、令牌或部署。

#### 过期租约恢复验证（可选）

需要验证已持久化的过期 running 租约由真实 worker 回收时，启动全新的 `qiyao-scheduled-lease-*` 实例（同样带 `-ScheduledBrief`），按上一节设置相同的 `DEOS_FORMAL_SCHEDULED_INSTANCE`、`DEOS_WORKSPACE_E2E_*` 环境变量，再运行 `scheduled-expired-lease.spec.ts`。该用例只用合成账号和本地数据：A 以停用 CSV 计划的小型私有合成输入模拟已过期 attempt 1，B 以停用每日简报模拟在途 `sending` 邮件状态，由重启后的真实 worker 分别恢复为成功或待核查，不触发真实模型调用、计费或邮件；结束用同一实例名并再次带上 `-ScheduledBrief` 停止实例。

## 官方模型与定时简报

准备 PowerShell 7、Docker Desktop Linux amd64、Node.js 24 和 Chromium。在仓库根目录运行：

```powershell
npm ci
npx playwright install chromium
pwsh -File deploy/local/formal-workspace-smoke.ps1 -VerifyScheduledBrief
```

该入口从当前检出构建真实控制面、定时 worker、AI 网关和执行镜像，启动独立的 PostgreSQL、两个调度 worker 和 nerdctl/containerd 节点。网关以 `formal_local` 构建，仅信任该实例生成的 TLS 证书，并只连接固定的本地上游。开启真实计费流程，以种子账号余额完成预扣与结算。RSS 源和上游响应均由固定夹具提供。普通网关构建使用原有出站策略。

可用 `-ArtifactCacheDirectory`、`-GoModuleCache` 和 `-ChromiumExecutable` 复用已准备的运行时、Go 模块及浏览器。Docker 自动地址池用尽时，用 `-NetworkSubnet` 指定与本机和现有 Docker 网络不重叠的私有 CIDR。容器与回环端口仅属于本次实例，完成后停止实例并保留数据库、节点和网关数据卷。

在 WebOS 应用市场安装并打开「政策、情报员工」，选择主题、时间和时区，保存启用的每日计划。自动验收用下一次 UTC 分钟触发，在执行前关闭浏览器会话。用例检查交互工作区保持停止、一次调度领取、官方模型一笔结算、Markdown 中的可信原文链接，以及同组织其他账号和另一租户无法读取运行或产物。重启节点容器和其中的 worker 后，重新登录七曜并在同一个应用中查看简报。

从同一个市场安装「人机协作室」，创建任务房间并邀请同组织成员。在简报中选择「分享到协作室」，选择房间并确认。刷新房间后，可在「共享产物」看到报告副本并核对原文链接。组织内的受邀账号可以访问副本，移除成员后该账号失去访问。简报的原始文件仍受个人工作区权限保护。

该入口也验证市场中的「方案报价生成器」和「PPT 生成器」。报价输入服务项、数量和单价，保存后重新打开，从预览与 HTML 文件核对人民币合计。PPT 输入主题与材料生成初稿，编辑页面和备注，保存后重新打开并导出 PPTX。使用隔离实例中的样例材料。

定时 worker 使用 `DEOS_CLOUD_AGENT_MODEL_ROUTE=official` 选择内部官方入口，并要求显式设置 `AI_GATEWAY_URL` 和 `DEOS_CLOUD_AGENT_MODEL_ID`。worker 的官方模型客户端以租户、所有者、运行 ID 与固定摘要步骤号派生幂等键，重试同一运行沿用该键。既有 V0 配置默认采用 `legacy` 路由。

### 计划时区与夏令时

每日和每周计划共用同一 cron 求值器，按计划配置的 IANA 时区本地墙上时间触发；权威实现见 [`apps/control-plane/internal/schedule/cron.go`](../../apps/control-plane/internal/schedule/cron.go)。夏令时前跳导致某本地时刻不存在时，该次触发跳过而不就近改写；回拨导致同一本地时刻重复时，只在较早的绝对时刻触发一次；整天不存在的民用日期同样跳过。以 `America/New_York` 为例，2027-03-14 的 02:30 不存在，该日不触发，下一次为 2027-03-15 02:30（EDT）。精确断言见 [`cron_test.go`](../../apps/control-plane/internal/schedule/cron_test.go) 的 `TestNextSkipsNonexistentSpringForwardWallTime`、`TestNextUsesFirstRepeatedWallTime` 和 `TestNextSkipsAbsentCivilDate`，以及 [`recurrence_test.go`](../../apps/control-plane/internal/cloudagent/queue/recurrence_test.go) 中每日/每周共用的 `TestNextOccurrenceWallTimeAcrossDST` 与 `TestNextOccurrenceFoldDoesNotRepeat`。

升级或保存计划时，已持久化的 `next_run_at` 会保留，以免跳过或重复原有到期任务；升级不批量重写或统一纠正该字段，未改变时间、时区、星期掩码的同计划编辑（例如只改主题）也保留原槽位。只有明确更改时间、时区、星期，或停用后重新启用，才按新语义重新计算。

升级前按旧语义写入的持久槽位可能仍是遗留异常值（例如前跳日被归一化到 01:30/03:30，或回拨日的较晚实例），并会按该槽位触发一次；这是保留旧值所致，不是新计算。生产前应检查现有计划的 `next_run_at`，结合待处理任务和复核安排处理。停用/重新启用会改变原定到期时间，可能跳过或合并待处理槽位，只应在已知待处理工作并安排复核时使用，不应作为普遍清理建议。

### 2026-12-04 定时简报实跑

基线 `645fb8f`，验收源码 `4f2a23a`。Windows 上使用 Docker Desktop 29.9.2 Linux amd64、PostgreSQL 16.16、nerdctl/containerd 2.2.0 和 Chromium 159.0.8154.6。实例 `qiyao-scheduled-996508d1dbcb` 使用独立网段及回环端口。

- `formal-workspace-smoke.ps1 -VerifyScheduledBrief` 通过，运行 `6f3be655-5579-4dc4-bdf2-8e046648bab9` 在页面关闭、交互工作区停止后由计划触发，两名 worker 只领取一次。
- 真实官方网关向本地 TLS 夹具发出一次模型调用。8 个输入 token 与 4 个输出 token 产生一笔 120 微元扣费，账本请求 ID 与该运行和摘要步骤对应。
- Markdown 含固定 RSS 条目的原文链接。同组织其他账号和另一租户均无法读取运行或产物。重启 nerdctl 节点及其中两个 worker 后，读回相同 Markdown 字节，运行和扣费未重复。
- Linux 网关、控制面和节点 Go 测试通过，网关的标准构建和 `formal_local` 构建均通过。公开 OpenAPI 校验和已发布版本兼容检查通过，新增破坏性差异为 0。

验收结束后停止该实例，回收临时 Docker 网络，并保留数据库、节点和网关数据卷。真实供应商、SMTP 和生产环境未纳入本次本地验收。

### 2026-12-04 应用市场到简报实跑

集成基线 `5649f19`，验收提交 `598a4f5`。Windows Docker Desktop Linux amd64、隔离 PostgreSQL、实际官方网关与 nerdctl/containerd，Chrome 使用本地夹具账号和模型替身。

- 实例 `qiyao-scheduled-eb35660eff05` 通过 `formal-workspace-smoke.ps1 -VerifyScheduledBrief`。Chromium 从市场真实安装应用，保存计划并关闭会话。运行 `eb3bcf92-6bbf-4203-806a-db78584dad89` 仅执行一次，只有一笔模拟模型结算。
- 重启节点及其 worker 后，两条隔离拒绝和持久内容检查通过。重新从启动台打开应用，简报正文与原文链接均可读取。验收结束已停止实例，保留隔离数据卷。

### 2026-12-04 简报交接到人机协作室

集成源码 `d90a4d5`，运行在 Windows Docker Desktop Linux amd64、活跃的 nerdctl/containerd、隔离 PostgreSQL 及本地 Chrome 中。Chrome 使用两个同组织账号和一个异组织测试账号，官方网关使用本地模型替身。

- 实例 `qiyao-scheduled-37b8464b794c` 验收通过。简报 `017e2809-48ca-4f9e-8f35-ec6ccae8b7cb` 在浏览器关闭、工作区等待期间只调用上游一次，只结算一笔。节点重启后，Chrome 从市场真安装协作室，在窗口创建房间、邀请成员并分享简报。
- 共享副本保留来源运行 ID、Markdown 与原文链接。受邀账号可以读取同一份内容，异组织账号及刚被移除的成员得到 `404`。用例结束后停止隔离实例并保留数据卷。
- 公开契约校验覆盖控制面 242 条操作。对照发布基线没有新增破坏性差异，节点 `1.3.0` 对照 `1.2.0` 兼容。真实模型服务与生产环境在本次记录之外。

### 2026-12-04 报价和演示文稿

应用源码 `d90a4d5`。实例 `qiyao-scheduled-08c34df27fdb` 使用 Windows Docker Desktop、PostgreSQL 及 Chrome，应用通过实际市场安装。

- 方案报价生成器拒绝三位小数并保留原输入。改为 19.99 元、数量 3 后保存重开，预览与下载的 HTML 均显示 59.97 元。
- PPT 生成器从材料生成初稿，编辑标题和演讲备注后保存。重新打开文稿，备注保留，浏览器下载 PPTX 文件。OOXML 的页数和文本另由演示文稿导出测试核对。PPT 的保存重试与并发更新在后续用例验收。
- 同一实例的简报及协作室用例复验通过，运行 ID 为 `9a54a8fb-62fd-4f9c-9e02-63d35b5782e0`。启动脚本报告 2 项浏览器用例通过，实例已停止并保留隔离卷。

### 2026-12-04 PPT 保存重试和并发复验

集成源码 `3cc6f03`。实例 `qiyao-scheduled-2da8bad7f566` 使用真实 PostgreSQL 和 Chrome。测试将数据库已提交的第一次保存回执替换为空响应。页面保留编辑，重试后只出现一份文稿。

- 另一会话成功更新为第 2 版后，窗口提交旧版本。控制面拒绝过时保存，窗口保留未提交的备注，服务端仍是另一个会话保存的版本。
- 报价导出和定时简报分享同时复验通过，简报运行 `3080f431-c1ae-4a3d-8aad-3dfa11ff77c1`。启动脚本报告 2 项浏览器用例通过，实例已停止并保留隔离卷。
- OpenAPI 校验通过，控制面 0.39.0 共 242 条操作，对照发布基线无新增破坏性差异。

### 2026-12-04 选餐、奶茶和伴奏

集成源码 `fa431d3`。实例 `qiyao-scheduled-2640530e7605` 中的三款日用应用均从真实市场安装。状态存储使用 PostgreSQL，Chrome 使用该实例的测试账号和菜单夹具。

- 北理工园区吃什么通过实际文件导入。选餐只从符合园区及预算的数据中取值，收藏、筛选和选择记录在重开后保留。
- 奶茶选择器的菜单连接返回 `503` 时保留先前候选，重试后成功加载夹具。收藏含糖度、冰量及加料的配方，重开仍显示 15.00 元。
- 赛博伴奏器拒绝低于范围的速度，设置为 112 BPM 和 6/8 拍后可播放、停止并保存。重开读回原设置。定向浏览器验证另检查了实际音频信号和关闭后的音频资源。
- 该实例共通过 5 项浏览器用例，同时复验了 PPT 竞态、报价导出和简报协作。简报运行 ID `b7331347-f526-40db-9a53-7121c7fef46b`。验收完成后停止实例并保留隔离卷。

### 2026-12-04 知识应用从市场到成果

集成源码 `0b79f25`。实例 `qiyao-scheduled-d184fd959f08` 使用 Windows 上的本地 Chrome、Docker Desktop Linux 和 PostgreSQL。三款应用均通过正常市场入口安装。

- 工作交接助手对照两份原样例会记录，在原文第 2 行标注同一个事项。确认决定后保存重开，导出的交接包含接手人、原文和被替代的决定。
- 企业知识问答助手从未加标签的制度文本找到报销要求，能打开原文和第 1 行出处。移除原文后查询失去依据，重开仍显示未找到相关条款。
- SOP 规范过滤器修改核对项后重新计算两个版本的结果。正式版修订意见保存重开后保留，导出文件含原文行号、原句和意见。
- 同一实例的 8 项浏览器用例通过，含定时简报和协作室复验，运行 `5203f9d3-5d30-4c1c-a25e-3b4b8ee0bdf1`。使用本地模型和合成材料。

### 2026-12-04 订单、财务和经营分析

集成源码 `0e298e7`。实例 `qiyao-scheduled-477f28bb0752` 使用 Windows 上的 Chrome、Docker Desktop Linux、隔离 PostgreSQL、真实 nerdctl/containerd 节点和本地模型夹具。

- 订单追踪助手导入订单及物流轨迹，通过核查日期筛选逾期异常，保存跟进人和备注。重开保留物流原文与备注，下载的清单包含运单和处理记录。
- 财务 AI 数字员工按分核对两笔合计为 0.30 元的回款，拒绝 0.001 元的错误精度，保存并导出另一订单少收 0.05 元的复核记录。
- 企业数据分析数字员工从低于阈值的分组下钻到来源行，导出同时记录异常、无效值和「未判定」分组。重新打开后仍可核对原始明细和分析说明。
- 该实例共通过 11 项浏览器用例。定时简报运行 `8ca69ce7-064f-4761-b0f9-fc9ad214b988` 只调用模型替身一次并结算一次，节点重启后同组织受邀成员仍可从协作室读取报告。验收完成后停止实例并保留隔离卷。

### 2026-12-04 训练场、流程图、活动跟进、公文与合同

集成源码 `4f31c0c`。实例 `qiyao-scheduled-f634a5400f25` 使用 Windows 上的 Chrome、Docker Desktop Linux 与本地 PostgreSQL。五项应用市场用例通过。

- 训练场先回放带差异的样例，再用实际夹具修正期望。保存重开后仍能查看修正的参数，下载的复核记录含原始路径及一致步骤数。
- 流程图由文本生成，方向键移动节点后保存。重开仍是同一坐标，下载的 SVG 可独立解析并保留文字。
- 活动跟进依次验证邮件地址需对应邮件渠道、邀约需下次动作时间。补齐后可记录邀约，将队列和负责人保存重开，并下载待办清单。
- 公文保存了核定正文和版本，导出的 HTML 正确保留字符。合同审阅可定位两版付款条款和原文行，保存并导出人工复审动作。

### 2026-12-04 共享白板双账号

应用源码 `4f31c0c`，验收脚本修正 `529884f`。独立实例 `qiyao-scheduled-cd3a3be01706` 使用 Chrome 158.0.8127.107、PostgreSQL 16.16 和 Docker Desktop Linux。

受邀成员与房间所有者分别登录，从真实市场安装白板。用例覆盖拖动、连线和可解析的 SVG 导出，复核冲突前的本地草稿、共享版本对比和再发布。移除成员后，真实只读接口返回不缓存的 `404`，退出并重进后该成员仍无法下载白板。该实例的白板用例通过，实例已停止并保留数据卷。

### 2026-12-04 本地视频生成与扣点

集成源码 `146cea2`，实例 `qiyao-scheduled-c5751b025d23` 使用 Chrome、Docker Desktop Linux 及隔离 PostgreSQL。用 `-VerifyScheduledBrief -VideoFixture -OfficialAppSpec video-generation-app.spec.ts` 验收。

Chrome 从应用市场安装「AI 视频生成」，提交固定样例并刷新页面。应用使用已保存的任务编号继续查询，页面发起一次生成请求。下载的 MP4 与隔离夹具字节一致，Chrome 实际播放并读出帧尺寸和时长。账本记录一笔 50,000 微元的模拟扣点，对应五秒 768P 用量。官方网关的标准构建仍按供应商下载域名限制出站。此用例的本地构建将该域名映射到固定证书的隔离夹具。

### 2026-12-04 会议转写和复核

集成源码 `9a80263`。实例 `qiyao-scheduled-f37c2334e0d0` 使用 Windows 上的 Chrome、隔离 PostgreSQL 与本地语音模型夹具。用 `-VerifyScheduledBrief -TranscriptionFixture -OfficialAppSpec meeting-app.spec.ts` 验收。

用户从市场安装会议纪要，打开一段两秒 WAV，查看模型和点数后发起转写。真实官方网关调用本地夹具并返回带两位发言人的文字。确认采用前，应用保留原有文字稿。确认、保存和重开后，复核文字仍可读取。账本只记录一笔转写扣点，按 WAV 时长计量。用例通过，隔离实例已停止并保留数据卷。真实供应商识别效果仍待验证。

### 2026-12-04 录屏接到视频剪辑

集成源码 `9a80263`。实例 `qiyao-scheduled-4c98e113420e` 使用 Chrome 158、真实 Linux 与 PostgreSQL。通过市场安装画板录屏和视频剪辑。

浏览器仅录制合成画布。原生 WebM 可以播放和定位，暂停期间不计入录像时长。拒绝再次共享时，前一段视频仍可下载，字节一致。把录像导入剪辑后设置裁剪区间，保存并重开项目，重新关联原文件即可导出。下载的 160 × 90 MP4 可以播放，验证了裁剪时长以及红绿画面的顺序。实例已停止并保留数据卷。

### 2026-12-04 首批 8 项团队应用

基线 `146cea2`，定位修正 `6dfcc49`。Windows Docker Desktop Linux amd64 实例 `qiyao-scheduled-0410dd44884c` 使用 Chrome 158.0.8127.107 和 PostgreSQL 16.16。`team-apps.spec.ts` 的 8 项用例全部通过，应用均从真实市场安装：AI 问卷、招标助手、内容员工、增值服务员工、客服员工、项目任务看板、GEO 员工、人事管理系统。用例使用合成材料，覆盖保存、导出，并在适用用例中重开核对。最终六个应用、完整 47 项和生产环境不在本条记录内。

### 2026-12-04 五项流程应用

基线 `9a80263`，验收提交 `0f68c61`。同一 Windows Docker Desktop 环境的实例 `qiyao-scheduled-b783b89f96b1` 使用 Chrome 158.0.8127.107 和 PostgreSQL 16.16。`workflow-apps.spec.ts` 的 5 项用例全部通过，应用均从真实市场安装：发票报销工具、AI 多维表格、睡眠监测器、手势交互圣诞树、专家经验蒸馏器。用例使用合成材料，覆盖计算或权限拒绝后的恢复、保存、重开和导出。创意应用、最终应用和生产环境不在本条记录内。

## 环境与准备

### 本地实例

- 使用独立的实例名、端口、数据库、节点状态目录和卷，保留其他工作区。
- 本次验收使用实例 `xunxing-v0`：Web `21375`、API `21381`、node-agent `21383`、PostgreSQL `21579`。
- 节点后端必须是 `nerdctl`，在节点 `GET /v1/node` 核对 `backend`。

基础栈可用现有本地启动器启动：

```powershell
pwsh -File deploy/local/formal-linux.ps1 -Action Start -Instance xunxing-v0 `
  -WebPort 21375 -ApiPort 21381 -NodePort 21383 -DatabasePort 21579
```

启动器会执行迁移。手动验收 V0 时，在控制面进程环境中加入 `DEOS_CLOUD_AGENT_ENABLED=true` 并重建本次实例的控制面容器。定时简报入口已设置该开关。只验收对话接口时，设置控制面的 `DEOS_CLOUD_AGENT_DIALOG_ENABLED=true` 并启动同栈对话 worker。对话使用当前账号的个人工作区，计划接口与运行记录接口返回 `503`。

### 数据库角色

| 用途 | 角色与连接 | 说明 |
| --- | --- | --- |
| 迁移、种子、worker | 表所有者（`SCHEDULER_DATABASE_URL`，未设置时回落到 `MIGRATION_DATABASE_URL`） | worker 需要跨租户认领运行，绕过 RLS。 |
| 控制面 API | 应用角色（`DATABASE_URL`，本地为 `deos_app`） | 受 RLS 约束，不得换成表所有者连接。 |
| 验收身份 | 种子账号：所有者、同组织非所有者（如 viewer）、另一组织账号 | 用于所有权与租户隔离核对。 |

worker 不读取 `DATABASE_URL`，只在 `SCHEDULER_DATABASE_URL` 为空时回落到 `MIGRATION_DATABASE_URL`。API 与 worker 使用不同数据库连接：API 不持有表所有者连接或容器运行时套接字。

迁移：

```bash
cd apps/control-plane
MIGRATION_DATABASE_URL='<表所有者 DSN>' go run ./cmd/migrate
```

确认云端 Agent 表已建立（`0041_cloud_agent`）：

```sql
SELECT version FROM schema_migrations WHERE version LIKE '0041%';
SELECT count(*) FROM cloud_agent_runs;
```

第二条查询分别用应用角色与表所有者执行：应用角色可以查询，但未设置租户上下文时受 RLS 约束返回 0 行；表所有者可跨租户读取。

### 执行镜像

执行镜像由 [`deploy/images/cloud-agent-runner.Dockerfile`](../../deploy/images/cloud-agent-runner.Dockerfile) 定义，构建上下文是仓库根目录。镜像基于 `scratch`，入口为 `/cloud-agent-runner`，镜像用户 `65532:65532`。在节点可用的构建器上构建并确认同一 containerd 中存在该镜像：

```bash
nerdctl build --platform linux/amd64 \
  -f deploy/images/cloud-agent-runner.Dockerfile \
  -t deos/cloud-agent-runner:xunxing-v0 .

nerdctl image inspect deos/cloud-agent-runner:xunxing-v0
```

记录镜像 ID、大小与 `Config.User`。若使用镜像仓库前缀，给 Dockerfile 传入 `DEOS_BASE_IMAGE_PREFIX`。`DEOS_CLOUD_AGENT_IMAGE` 必须指向该节点已安装的镜像。

### 夹具

**简报来源。** 准备两个本地 RSS/Atom 文件，在与 worker 相同的节点或网络命名空间内用只绑定回环地址的静态服务提供；这是 worker 侧工具读取的地址，不由计划注入。

```bash
mkdir -p /tmp/xunxing-fixture
# 写入 feed-a.xml 与 feed-b.xml
python3 -m http.server 21390 --bind 127.0.0.1 --directory /tmp/xunxing-fixture
```

worker 设置 `DEOS_CLOUD_AGENT_ALLOW_HTTP=1` 后才允许 `http://` 来源：

```bash
DEOS_CLOUD_AGENT_SOURCES='[
  {"name":"fixture-a","url":"http://127.0.0.1:21390/feed-a.xml"},
  {"name":"fixture-b","url":"http://127.0.0.1:21390/feed-b.xml"}
]'
```

来源最多 8 个，名称不超过 80 字符，URL 不得重复或包含凭据。

**CSV 夹具。** 通过工作区内容接口上传，验收结束前不删除（`API`、`ORG`、`WS`、`TOKEN` 的取值见「接口」一节）：

```bash
printf 'name,value\nalpha,1\nbeta,2\ngamma,3\n' > /tmp/accept.csv
curl -sS -o /dev/null -w '%{http_code}\n' -X PUT \
  "$API/v1/orgs/$ORG/workspaces/$WS/content?path=fixtures/accept.csv" \
  -H "Authorization: Bearer $TOKEN" \
  --data-binary @/tmp/accept.csv
```

**邮件。** 需要核对投递时，把 `DEOS_BRIEF_SMTP_ADDR`、`_FROM`、`_USERNAME`、`_PASSWORD`、`_ALLOW_INSECURE` 指向本地 SMTP 接收器；地址、发件人与用户名/密码都未设置时不投递。用户名与密码必须成对出现。不要使用真实邮件服务或真实凭据。

### 在节点上启动 worker

worker 是独立受信进程，必须在与 node-agent 相同的节点上运行，能调用该节点的 `nerdctl`，并连接 node-agent。构建 Linux amd64 二进制后复制到节点：

```bash
cd apps/control-plane
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o deos-cloud-agent-worker ./cmd/cloud-agent-worker
```

启动前设置以下变量。值从本次实例的本地运行时环境读取，不回显、不记录：

```bash
set -a
SCHEDULER_DATABASE_URL='<表所有者 DSN>'
NODE_AGENT_URL='http://127.0.0.1:21383'   # 在节点内改用 node-agent 实际监听地址
INTERNAL_API_TOKEN='<节点内部令牌>'
JWT_SECRET='<与 API 相同的 JWT 密钥>'
AI_GATEWAY_URL='http://<模型替身地址>:8082'
DEOS_CLOUD_AGENT_MODEL_ID='<已配置的模型标识>'
DEOS_CLOUD_AGENT_IMAGE='deos/cloud-agent-runner:xunxing-v0'
DEOS_CLOUD_AGENT_RUNTIME='nerdctl'
DEOS_CLOUD_AGENT_ALLOW_HTTP='1'
DEOS_CLOUD_AGENT_SOURCES='<上文来源 JSON>'
set +a
./deos-cloud-agent-worker
```

worker 启动时会连接数据库、读取 node-agent 身份并检查运行时命令，任一失败即退出。`DEOS_CLOUD_AGENT_RUNTIME` 默认 `nerdctl`；执行容器由 worker 以 `--network none`、`--read-only`、`--user 65532:65532`、`--memory 128m`、`--pids-limit 64`、`--cap-drop ALL` 和 16 MiB `noexec` tmpfs 启动，不挂载运行时套接字。执行容器不获得数据库连接、内部令牌、JWT、SMTP 凭据或工作区卷句柄；所有工具调用都经 worker 重新授权。

## 接口

启用后，路由均位于 `/v1/orgs/{orgId}/workspaces/{workspaceId}/agent`：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/agent/plans` | 列出当前用户的计划。 |
| `PUT` | `/agent/plans/{skill}` | 创建或更新计划，`skill` 只能是 `daily-brief` 或 `csv-summary`。 |
| `GET` | `/agent/runs?skill=&limit=` | 列出运行，`limit` 为 1–100。 |
| `POST` | `/agent/runs` | 立即试跑，必须携带 `Idempotency-Key`，请求体为 `{"skill":"..."}`。 |
| `GET` | `/agent/runs/{runId}` | 读取运行、结果与错误。 |
| `POST` | `/agent/runs/{runId}/cancel` | 取消排队或运行中的任务。 |

前端工作区只能是调用者本人拥有的个人工作区；其他情况返回 `404 WORKSPACE_NOT_FOUND`。没有已保存的计划时试跑返回 `409 CLOUD_AGENT_PLAN_REQUIRED`。

登录并定位工作区。观察 `observedState`：云端 Agent 使用工作区卷，不需要启动交互容器，运行前后都可以是 `stopped`。

```bash
API=http://127.0.0.1:21381
LOGIN=$(curl -sS -X POST "$API/v1/auth/login" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$OWNER_EMAIL\",\"password\":\"$OWNER_PASSWORD\"}")
TOKEN=$(jq -r .token <<<"$LOGIN")
ORG=$(jq -r .user.orgId <<<"$LOGIN")

curl -sS "$API/v1/orgs/$ORG/workspaces" -H "Authorization: Bearer $TOKEN" \
  | jq '.items[] | select(.kind=="personal") | {id,observedState,nodeId}'
WS='<选定工作区 ID>'

curl -sS "$API/v1/orgs/$ORG/workspaces/$WS" -H "Authorization: Bearer $TOKEN" \
  | jq '{id,kind,nodeId,observedState}'
```

保存两个计划。`time` 与 `timezone` 无论是否启用都必须给出；这里设为不启用，只用立即试跑，避免定时任务干扰。需要核对邮件投递时，在 `daily-brief` 的 `spec` 中加入 `recipient`，值必须等于工作区所有者账号邮箱；不设置时不执行 `mail.send`，运行只写产物。设置 `recipient` 时必须同时给 worker 配置本地 SMTP，否则邮件工具不可用并导致运行失败。

```bash
curl -sS -X PUT "$API/v1/orgs/$ORG/workspaces/$WS/agent/plans/daily-brief" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "enabled": false,
    "time": "09:00",
    "timezone": "Asia/Shanghai",
    "spec": {"topic": "news"}
  }'

curl -sS -X PUT "$API/v1/orgs/$ORG/workspaces/$WS/agent/plans/csv-summary" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "enabled": false,
    "time": "09:30",
    "timezone": "Asia/Shanghai",
    "spec": {"sourcePath": "fixtures/accept.csv"}
  }'
```

立即试跑。请求体只带技能名，规格在入队时从已保存计划快照。`Idempotency-Key` 必填，同一工作区、同一技能、同一键重复提交返回同一条运行。

```bash
curl -sS -X POST "$API/v1/orgs/$ORG/workspaces/$WS/agent/runs" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: demo-brief' \
  -d '{"skill":"daily-brief"}'

curl -sS -X POST "$API/v1/orgs/$ORG/workspaces/$WS/agent/runs" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: demo-csv' \
  -d '{"skill":"csv-summary"}'
```

读取运行与产物。成功结果为 `{"path":"agent-runs/<runId>.md","deliveryStatus":"..."}`：

```bash
RUN='<运行 ID>'
curl -sS "$API/v1/orgs/$ORG/workspaces/$WS/agent/runs/$RUN" \
  -H "Authorization: Bearer $TOKEN" | jq '{id,status,result,error,deliveryStatus,attempts}'

curl -sS "$API/v1/orgs/$ORG/workspaces/$WS/content?path=agent-runs/$RUN.md" \
  -H "Authorization: Bearer $TOKEN"
```

在「政策、情报员工」工作台中，最近运行处于 `queued` 或 `running` 时会显示「取消这次运行」。首次点击只展开确认说明，不发送请求；选择「返回」也不会调用接口。确认后只对当前账号、当前个人工作区和当前运行 ID 发送一次 `POST .../agent/runs/{runId}/cancel`，订阅计划保持不变。返回 `canceled` 时显示已取消；若外部投递已在途，服务端返回 `needs_review` 且 `deliveryStatus=unknown`，界面显示待核查并说明结果可能已经发生，不会声称干净取消，也不会自动重发或退回已产生的工作/费用。若运行已进入终态，接口返回 `409 CLOUD_AGENT_RUN_TERMINAL`，界面只刷新当前作用域的运行记录，不重试取消，也不创建新运行。

## 冒烟核对

- 控制面与节点 `/readyz` 均为 200；节点 `/v1/node` 返回 `backend=nerdctl`。
- 关闭开关时 `GET /v1/orgs/{orgId}/workspaces/{workspaceId}/agent/plans` 返回 `503 CLOUD_AGENT_UNAVAILABLE`；打开开关并重启控制面后返回 200。
- 只设置 `DEOS_CLOUD_AGENT_DIALOG_ENABLED=true` 时，`GET .../agent/conversations` 使用所有者的个人工作区返回 200，`GET .../agent/plans` 仍返回 `503 CLOUD_AGENT_UNAVAILABLE`；旧的 `DEOS_CLOUD_AGENT_ENABLED=true` 仍同时启用两类接口。
- 未启动 worker 时，两次使用同一 `Idempotency-Key` 的 `POST .../agent/runs` 均返回 202、同一运行 ID，状态保持 `queued`；启动 worker 后运行完成。
- 运行前 `nerdctl inspect` 的镜像摘要与 `DEOS_CLOUD_AGENT_IMAGE` 一致；运行结束或取消后 `nerdctl ps -a --filter name=deos-cloud-agent-` 无残留；产物可从文件接口读回。

在仓库根目录运行 [Postgres 集成验证](../development.md#postgres-集成验证) 和契约校验。数据库测试使用单独的临时实例，巡星验收实例保留自己的持久卷。

```bash
go -C apps/control-plane run ./cmd/test-postgres ./internal/cloudagent/queue -run TestPostgresCloudAgentQueue -v
go -C apps/control-plane run ./cmd/test-postgres ./internal/httpapi -run TestPostgresCloudAgentAPI -v
go -C apps/control-plane test ./...
npm run test:contracts
```

完整套件若出现既有 `TestOpportunityStageAndActivities` 偶发失败，先单独重跑，并在基线提交上复现后再判断是否与改动相关。

## 验收判定

以下为验收标准，与下方的实测记录分开记录。只把实际执行并观察到的结果写入实测记录。

1. **开关与信任边界。** 未设置 `DEOS_CLOUD_AGENT_ENABLED` 或设为 `false` 时，Agent 接口返回 `503 CLOUD_AGENT_UNAVAILABLE`，节点没有新增容器，模型替身没有收到请求。启用但未启动 worker 时，计划可保存，试跑保持在 `queued`，仍不产生容器。核对 API 与 worker 是不同进程，API 环境不含运行时套接字和表所有者连接；执行容器内不含数据库 URL、内部令牌、JWT、SMTP 凭据或运行时套接字。
2. **计划、运行与幂等。** 所有者可保存两类计划并立即试跑；运行依次经历 `queued`、`running`、`succeeded`。同一 `Idempotency-Key` 重复提交返回同一运行 ID。同一工作区同一时刻最多一条 `running`；排队上限为 20，超出返回 `429 CLOUD_AGENT_QUEUE_FULL`。启用定时计划后，按计划时间和 UTC 时段去重，重复扫描不产生第二次运行。
3. **真实容器。** 运行期间用 `nerdctl inspect` 核对：镜像为 `DEOS_CLOUD_AGENT_IMAGE`，用户 `65532:65532`，根文件系统只读，`--network none`，内存上限 128 MiB，pids 上限 64，capabilities 全部丢弃，仅 `/tmp` 为 16 MiB `noexec` tmpfs，没有运行时套接字挂载。运行结束或取消后容器被删除，`deos-cloud-agent-*` 残留计数为 0。
4. **简报技能。** 运行只读取 worker 配置的来源，按内容或链接去重，生成带来源和日期的 Markdown，写入 `agent-runs/<runId>.md`，文件接口可读回。计划配置收件人且本地 SMTP 可用时收到一封邮件，收件人必须等于所有者账号邮箱；重复触发不重复投递。取消或失败不会补发。
5. **CSV 汇总技能。** 运行只读取计划中的工作区相对路径，产物固定为 `agent-runs/<runId>.md`，文件接口可读回。绝对路径、`..` 逃逸、反斜杠路径和越权目录在工具层被拒绝；产物写入不会覆盖其他运行的文件。
6. **角色与租户。** 所有者查询计划、运行和产物成功；同组织非所有者读取同一运行或文件返回 `404`；另一组织账号返回 `403`；匿名请求返回 `401`；非所有者不能触发或取消。审计记录包含计划保存、运行入队与运行取消动作。
7. **取消、失败与恢复。** 取消排队和运行中的任务后不再写产物且容器被回收；投递结果无法确认时运行进入 `needs_review`、投递状态为 `unknown`，产物保留；模型超时使运行失败且不自动重发。worker 重启后可从检查点恢复，租约过期的运行被回收。

## 实测记录 2026-12-02

源码提交 `cca47fc`，基线 `1cb4ebb`。实例 `xunxing-v0` 运行在 Windows 11 上的 Docker Desktop（Docker Engine 29.9.2，Linux amd64），节点使用 `nerdctl`/containerd。本地端口为 Web `21375`、API `21381`、node-agent `21383`、PostgreSQL `21579`。

- 未设置开关时，隔离控制面的计划读取接口实测返回 `503 CLOUD_AGENT_UNAVAILABLE`。
- 修正来源链接后的执行镜像经 `nerdctl image inspect` 测得 ID 为 `sha256:352fcfd7fab67219940c05b21b0ec821518ee2fce105ab4df655993db1407b72`，大小 `2899968` 字节（约 2.8 MiB），镜像用户 `65532:65532`。
- CSV 汇总通过 HTTP 手动触发。使用相同 `Idempotency-Key` 返回同一运行 ID，读回的 Markdown 报告列出 3 行、2 列。
- 每日简报在北京时间 23:24 按计划运行一次，产出含 RSS 原文链接的 Markdown。模拟 SMTP 接收一封邮件，投递状态为 `sent`。模型、来源和 SMTP 均使用本地夹具。
- 两次技能验收中，个人工作区的 `observedState` 保持 `stopped`。执行结束后，节点上没有残留的执行容器。临时计划已关闭。
- 真实 PostgreSQL 上的 `TestPostgresCloudAgentQueue` 与 `TestPostgresCloudAgentAPI` 通过，覆盖数据库角色与租户隔离、租约与重试、投递结果不确定；`npm run test:contracts` 通过。
- 控制面完整测试除既有 `TestOpportunityStageAndActivities` 外通过。该用例本轮偶发失败，在基线 `1cb4ebb` 上以相同方式复现，判断与本次改动无关。
- 未覆盖：24 小时长稳；真实邮件投递与真实模型网关；实际 Docker 栈中的崩溃恢复（崩溃、租约和投递不确定等恢复语义只在单元测试与 PostgreSQL 场景验证）。
