# 七曜 OS 完整本地交付实施计划

> 使用 Superpowers subagent-driven-development 实施，独立工作树、逐项复核并随合入复验。

**目标**是交付一个可运行的本地 WebOS，覆盖设计所列的 47 个项目。**实现**沿用 React WebOS、Go 控制面及网关、PostgreSQL、nerdctl/containerd 和 Playwright。**验收依据**见[完整本地交付设计](../specs/2026-12-04-qiyao-os-full-design.md)。

## 约束与共享接口

- 本地 `main@838bb24` 为起点。原工作树的已有暂存及未提交文件保留。按任务主题提交。仅使用本地模型替身和合成数据，无推送或部署。
- 官方内置应用使用现有目录 `distribution=builtin`、组织安装、应用市场和窗口机制。应用 ID 是设计表中的稳定 `official-*`。每项目录 `apps/shell/src/official-apps/<slug>/` 独占其 `App.tsx`、`manifest.ts`、样式和测试。`manifest.ts` 用默认导出，字段与 `AppDefinition` 同形。组件由 `lazy(() => import('./App'))` 注册。宿主通过 `import.meta.glob('../official-apps/*/manifest.ts', { eager: true, import: 'default' })` 收集。已安装目录条目授权首次打开和会话恢复；切换组织、卸载或丢失权限时收回窗口。目录发布记录由指定集成者统一修改。
- 政策简报先消费现有 `GET /v1/orgs/{orgId}/workspaces/{workspaceId}/agent/plans`、`PUT .../agent/plans/daily-brief`、`GET .../agent/runs`，以及工作区文件内容 GET。计划输入 `enabled`、`time` (`HH:MM`)、`timezone` (IANA)、`spec: {topic}`。复用 `ApiCloudAgentPlan` 和 `ApiCloudAgentRun`。运行结果的产物路径使用现有 `result.path`，失败显示真实状态与可用恢复动作。
- 官方应用的用户私有可编辑记录使用 `GET/PUT /v1/orgs/{orgId}/apps/{appId}/user-state`。GET 返回 `{revision: number, data: object}`，首次是 `{revision: 0, data: {}}`。PUT 同形并携带读取到的版本，成功返回新版本，过时版本返回 `409`。仅目录已安装且主题有访问权限可读写。服务端匹配组织、主题与应用，最大 JSON 请求 256 KiB。大媒体及报告沿用工作区文件与显式下载入口，单据仅保存引用。每个应用管理自身 `data` 的 schema 版本及兼容读取。
- 协作房间以现有可用实现优先。若本仓找不到源，建立独立房间挂接层，以组织和成员权限控制 `rooms`、`messages`、`artifacts`；消息和产物列表以房间 ID 隔离。引用工作区产物时显式复制获授权内容到房间范围，保持原文来源与作者，不向成员授予报告作者的私人文件权限。
- 云端计划使用现有工作区、队列、受控工具和官方网关，复用组织钱包与账号准入。扩展工具运行身份包含 `orgId`、`subject`、`workspaceId`、`runId` 及权限快照。每次外部工具调用重新验证授权。首次主流程可用本地 RSS 提供受控资料，联网工具增加后仍走同一授权核对。
- HTTP 共享契约、路由和迁移的交叉修改排队整合。开发分支只改分配的文件。涉及租户数据、工作区运行时和额度的任务执行隔离 PostgreSQL、真实 Linux 及兼容检查。

## 第一批

### Task 1. 应用市场及窗口接入

**文件** `apps/shell/src/shell/{types,appRegistry,launcher,desktopStore}.ts`、`apps/shell/src/apps/AppStoreApp.tsx` 与对应现有测试。可新建 `apps/shell/src/shell/officialApps.ts` 维护 manifest 加载。保持各应用组件在自己的目录，保持 system/remote 路径及既有 AppId 行为。

- [x] 添加回归，已安装的 `official-*` 走应用市场「打开」，缺少目录项或刚卸载的官方应用既不能直接启动也不能在新会话恢复窗口。用官方应用的真实 manifest 或测试模块注入验证注册，测试不得引入生产占位应用。
- [x] 将 `AppId` 扩展为接受 `official-${string}`，从各 manifest 收集定义。运行时用 `isKnownApp` 校验。已安装官方应用显示可用的「打开」按钮，调用现有 `launchApp`。保持非官方和远程应用的安装、订阅行为。
- [x] 验证窗口、注册表和市场测试，运行 `npm run typecheck` 与 `npm run test:web`，提交本任务文件。

### Task 2. 政策、情报员工

**文件** `apps/shell/src/official-apps/policy-intelligence/{App,App.test}.tsx`、`manifest.ts`、样式、`apps/shell/src/api/client.ts` 中的新增方法、`apps/control-plane/migrations/0048_official_policy_intelligence.sql` 和配套内存市场目录。图标、中文名字和布局属于情报订阅与结果浏览。

- [x] 加测试，具名个人工作区可读旧计划，以有效主题、时间、时区保存启用或暂停，未保存失败不显示成功，切换账号时清空先前计划和结果。成功运行能从其已有路径读取简报，文件失败可重试。
- [x] 加 `api.upsertCloudAgentPlan(token, orgId, workspaceId, skill, input, signal?)`，返回 `Promise<{plan: ApiCloudAgentPlan}>`，扩展旁边输入类型。应用只读写 `daily-brief`，用新的窄窗口时仍可配置和阅读。按权限取个人工作区；遮蔽未授权、服务关闭和网络失败的不同状态。
- [x] 使用正式启用的 `builtin` 目录记录及稳定 `official-policy-intelligence`，在 Postgres 和本地内存目录使用同一 ID。按模板加入 manifest；在独立分支避免依赖尚未合入的 AppId 类型扩展。
- [x] 运行定向单测、`npm run typecheck` 和受影响后端检查，提交本任务文件。

### Task 3. 本地官方模型和定时运行闭环

**文件** `deploy/local/` 隔离实例启动器、`tests/formal-workspace/` 新简报验证、对应文档，以及仅为接入官方模型所需的 `apps/control-plane/cmd/cloud-agent-worker` 和 `internal/cloudagent/tools` 窄改动。禁止隐式连接现有本地数据库、默认提供商或真实凭据。

- [x] 在独立容器/端口/卷中启动真实控制面、网关、worker、PostgreSQL 和节点。复用正式 Linux 的构建入口、镜像及工作区网络。固定本地模型上游和 RSS 样例，不允许调用付费供应商。
- [x] 在本地模式下复用 `dialogofficial.Client` 官方调用，租户、所有者、运行 ID 及稳定步骤号传到底，现有 V0 兼容配置保持可用。编写测试，重试时同一幂等键、另一运行不同键，网关失败不会绕出 mock 环境。若某段采用旧路由作为临时开发检查，记录为该段的未验，不冒充正式闭环。
- [x] 端到端用已有计划 PUT 保存近时触发，关闭页面并保持交互工作区停止，检查 `trigger=schedule`、`succeeded`、持久 Markdown 和可信原文来源、余额或账本一次性结算。负例覆盖重复领取和跨账号访问。节点和进程停机后按真实运行时要求保留产物。
- [x] 按 Go 包、版本化契约和真实 Docker 环境检查，提交实际通过及待验项。

## 后续任务和集成顺序

### Task 4A. 用户应用状态

**文件** `apps/control-plane/internal/{domain/official_app_state.go,store/official_app_state.go,store/memory_official_app_state.go,store/postgres_official_app_state.go,httpapi/official_app_state.go}` 和对应测试、`store/store.go`、`httpapi/router.go`、`apps/control-plane/migrations/0049_official_app_user_state.sql`、`packages/contracts/openapi/control-plane.v1.yaml`。客户端追加 `getOfficialAppState` 和 `saveOfficialAppState` 到 `apps/shell/src/api/client.ts`，排在 Task 2 的客户端合入后。可在独立分支先做控制面与数据库部分。

- [x] 先为 HTTP 和 PostgreSQL 添加测试。未安装、草稿或不存在的应用不可读写，已安装的下架应用按现有市场行为可继续使用。同一组织另一成员首次读到空对象，跨组织访问拒绝。两个相同 `revision` 的并发写只有一个成功。账户停用和卸载后写入拒绝。超限、数组或非整数版本是 `400` 或 `413`。
- [x] 新增数据类型 `OfficialAppUserState`，字段为 `Revision int64`、`Data json.RawMessage`。存储以 `(org_id, owner_user_id, app_id)` 为主键，复合外键引用账号，表启用与 `personal_app_records` 同样的双维 RLS；复用 `db.WithPersonalAppOwner`。查询和更新在同一事务校验市场条目（发布或下架）、已安装、内置 `official-*` 与有效账号及订阅。更新以数据库条件比较 revision，初建用 insert-on-conflict-do-nothing 匹配 revision 0。
- [x] 路由注册同一 handler 的 `GET/PUT /v1/orgs/{orgId}/apps/{appId}/user-state`。使用 `requireOrg` 取账号，始终从会话确定 owner。PUT 限制整个 JSON 请求为 256 KiB，严格解析对象和恰好一个 JSON 值。形状、返回及错误进 OpenAPI，增量升级版本并同步 `packages/contracts/versions.json`。数据被更新时返回 `409` 和 `APP_STATE_CONFLICT`，浏览器可刷新现值后重新编辑。
- [x] 客户端 `getOfficialAppState(token, orgId, appId, signal?)` 与 `saveOfficialAppState(token, orgId, appId, state, signal?)` 都返回 `Promise<ApiOfficialAppUserState>`，状态是 `{revision: number, data: Record<string, unknown>}`。应用检查自己的数据版本和字段，应用切换身份时中止旧请求、清理旧数据显示。状态请求及编辑错误有独立反馈，支持刷新后重新保存。
- [x] 跑 HTTP、存储和真实隔离 PostgreSQL 用例，核对迁移链、OpenAPI 路由一致与发布兼容，提交本任务文件。

### Task 4B. 人机协作室

本地 `digital-employee-os@838bb24` 和 `qiyao-desktop@aa5a15b` 未找到清单所述同名模块的入口。继续复用现有组织成员、巡星运行、持久卷及已授权文件访问，从最小房间路径补齐集成。先在新文件中完成存储和授权，再排队注册共享路由与客户端方法。

- [x] `GET/POST /v1/orgs/{orgId}/collaboration-rooms` 列出当前账号加入的房间或创建 `{name}`。房间需要 UUID、名称、创建人和日期。`PUT/DELETE .../{roomId}/members/{userId}` 由房主管理同一组织的活跃成员。移除成员后，房间列表、消息及文件下载都不能继续访问。
- [x] `GET/POST .../{roomId}/messages` 分页读取消息或追加 `{body, clientId}`。客户端键按房间和账号去重。作者由服务端会话决定。消息保持纯文本。成员授权和写入在同一事务中验证。
- [x] `GET/POST .../{roomId}/artifacts` 列出或分享 `{workspaceId,path,clientId,runId?}`。服务端先校验当前账号对源文件的读权限，再把内容存入房间专属卷。同一房间和账号使用相同键重试原始请求时复用同一份文件。尚未完成的分享只允许授权作者读取或重试，成功发布后记录名称、来源和作者。`GET .../{roomId}/artifacts/{artifactId}/content` 每次鉴权，请求以固定 ID 寻址。数字员工运行结果作为有来源的房间产物分享，可以同一房间查看多个运行的结果。
- [x] `official-collaboration` 桌面应用支持房间、成员、线程和产物面板。政策简报的分享操作使用同一路径，成功后保留原简报和任务回执。常规应用与任务分支不能写入其他房间。
- [x] 用两个同组织账号和一个异组织账号，在隔离环境核对并发消息、文件内容、移除成员与关闭后重开。验收使用真实 PostgreSQL RLS 和真实 Linux 卷权限。

### Task 4C. 官方应用的保存与重开

**文件** `apps/shell/src/official-apps/useOfficialAppState.ts` 与相邻测试。Task 4A 合入后开始，从统一 API 客户端读取和保存应用状态。各应用的校验或升级函数放在自己的目录，已复用专业存储的应用继续使用专用 API。

- [x] 定义 `useOfficialAppState<T extends Record<string, unknown>>(appId, decode)`，其中 `decode(data)` 返回版本化的应用数据，初始默认数据由应用解码空对象。提供带阶段的 `data`、`save(data)`、`reload()`、`error`，只在当前账号和当前目录权限下保留已读取状态。
- [x] 先测试跨账号切换期间收到旧 GET 或 PUT、同版本写入冲突、首次读空和重开后访问已保存数据。写冲突保留页面的当前编辑和服务端版本标识，用户可显式重载，重复保存同一意图时排队处理。
- [x] 使用同一个 `AbortSignal` 和账号快照约束读取、写入和 UI 结果，使用现有 sessionStore 和 ApiError。限制作用域到应用状态，文件内容继续用文件 API。运行 hook 测试、类型和全 Web 兼容检查。

### Task 5. 按需运行和网络授权

- [ ] 定义 `GET/PUT /v1/orgs/{orgId}/workspaces/{workspaceId}/runtime-policy`。客户端可读 `{idleTimeoutSeconds: number | null, networkMode: string, revision: number}`。PUT 提交同形，版本过时返回 `409`。显式 `null` 保持手动启停，自动休眠时长为有效秒数。已有工作区缺少策略记录时读出手动模式及部署网络策略。只允许工作区管理者修改。添加版本化 OpenAPI 及适配现有桌面消费行为，待 Task 4A 已合入后编辑共享路由与规格。
- [ ] 工作区空闲策略复用现有期望状态、代次和 `workspace.Reconciler`。为现有工作区保留显式启停习惯。给启用自动休眠的工作区记录会话活动租期，终端、Web 应用会话和需要该交互容器的任务分别登记。浏览器关闭或异常中断后租期到期。调度 worker 的独立执行器只在运行期间占资源。
- [ ] 用事务比较当前工作区代次和活动租期，仅在当前策略允许且所有相关租期已过时才提交新的停止意图。任意活跃使用触发或续期，不清除更晚的启动决定。使用同一工作区、负载和持久卷标识。覆盖两个控制面同时领取、节点离线、事件重排、用户主动停止和重启恢复。
- [ ] 工作区选项 `networkMode` 取 `deployment`、`private`、`disabled`，其有效权限只可收窄部署白名单。`deployment` 沿用部署许可，`private` 使用管理员配置的内网连接，`disabled` 禁止对外工具连接。已有共享网络配置若不能执行单工作区收敛，返回可操作的设置错误。工具返回中显示拒绝原因。切换时中断已有不再合规的连接，并按同一授权限制模型服务端联网工具。浏览器使用独立短时执行环境并测量实际资源；复用既有声明的会话鉴权，默认临时浏览器配置。
- [ ] 巡星工具入口公布受控的文件读取与编辑、工作区代码执行、搜索和浏览器能力。浏览器、执行工作负载和平台工具分别受工作区策略管束。工具运行身份不能由模型请求重写。网络目标按部署模式校验；各连接和任务产物以租户、工作区及用户身份绑定。
- [ ] 在真实 nerdctl/containerd 验证终端与 Web 会话保活、闲置释放、到点恢复、相同持久卷、报告可读、公网禁用、获准内网可达和撤权后停止。记录运行时、提交、资源实测及尚未验证的拓扑。

`0050` 已提供策略、代次和租期数据库事务。节点协议 `1.3.0` 提供可选的代次保护。服务端为每个终端或实际依赖交互工作负载的 Web 会话生成租期 ID，由 `workspace.ActivityStore` 获取并续期。唤醒时使用返回的工作负载及新代次。停止扫查通过 `workspace.IdleSweeper` 逐租户执行，重试使用同一工作负载。定时简报和个人程序已有独立执行负载，两者不占交互容器租期。服务接入与策略 HTTP 注册依次整合，公开联网选项前完成运行时和工具的权限收窄。

### Task 6. 桌面窗口与个人程序体验

- [x] 沿用 `WindowFrame`、`desktopStore` 的拖拽、贴靠、层级和工作区隔离。巡星内容拆成会话列表、任务主区及可折叠的产物区。窄窗口优先保留输入与主要操作。补键盘焦点、窗口缩放、历史对话与后台运行状态的浏览器回归。
- [ ] “我的应用”在已有网页打开动作旁增加窗口打开。通过既有个人程序会话添加可选打开模式，默认网页。窗口会话仍指向独立应用来源。服务端只为该会话允许配置的七曜 OS 来源嵌入，拒绝同源应用及未授权框架来源。客户端复用已隔离的应用宿主策略，凭据保留在宿主和受鉴权的短时会话内。
- [ ] 保持预览用临时数据、正式发布用稳定持久卷的既有生命周期。通过真实 Linux 从“制作应用”取得具体程序，编辑和预览后发布，在窗口及独立网页打开，重启仍持久。负例包含预览和正式串数据、账号退出后访问、未授权来源嵌入。

### Task 7A. MiniMax 语言模型配置建议

**文件** `apps/shell/src/portal/ModelQuickOnboarding.tsx`、`modelMappingPresets.ts`、相邻接入和映射测试、`docs/qiyao-model-settings.md`。沿用 `modelOperations` 接入、目录和发布逻辑。

- [x] 用模拟目录验证 `MiniMax-M3` 精确匹配，以及相似后缀或其他厂商名称不会被自动选中。已有 DeepSeek 接入、映射命名和价格保留。
- [x] 以 [MiniMax Chat Completions 官方文档](https://platform.minimax.io/docs/api-reference/text-chat-openai.md) 配置 `MiniMax-M3` 在既有 OpenAI 兼容路径的可编辑建议。实际 provider ID 保留大小写，建议最大输出用 `131072`。聊天、工具和图片理解只能在适用连接上建议，验证结果是发布依据。视频输入留给完成现有协议验证的路径。
- [x] 确认 `MiniMax-H3` 不会进入普通聊天映射快捷入口。H3 视频适配归 Task 7B。运行模型操作的定向单测、全 Web 单测与类型检查。

### Task 7B. MiniMax H3 视频生成适配

**文件** `apps/ai-gateway/internal/{config,gateway,httpapi}` 中的官方媒体路径、两份相关 OpenAPI、模型配置界面的能力选项和文档。按路径负责人顺序整合，避免 Task 7A 同时修改同一映射文件。

- [ ] 用 mock HTTP 依次验证[提交任务](https://platform.minimax.io/docs/api-reference/video-generation-v2-create)与[查询状态](https://platform.minimax.io/docs/api-reference/video-generation-v2-query)。`MiniMax-H3` API 在 `/v2/video_generation` 创建任务，按原 ID 查询，成功读取 `content.url`。测试覆盖上游超时、失效结果及重启后不重复提交。
- [ ] 将模型的实际能力 `video_generation` 作为增量加入现有官方网关能力与媒体结果路径。使用现有受管密钥、路由、调用幂等键和计量；保存上游任务标识后再等待结果。生产视频费用按经验证的时长和版本化费率结算。[MiniMax 视频指南](https://platform.minimax.io/docs/guides/video-generation)
- [ ] 先定含安全下载和续跑的媒体结果契约，再连视频应用入口。隔离 mock 中验证能力上线、任务查询、可播放输出及结算。

H3 服从现有 `POST /internal/v1/official/model-invocations` 与按 ID 查询的作业契约。服务端从租户、主体及幂等键取得作业。提交前记录提交状态，取得上游 ID 后存入作业记录并用同一 ID 重启续查。供应商创建接口未声明幂等键，提交结果未知且无上游 ID 时保留原作业供用户核对，禁止自动补发。输入与实际输出的元信息和计费单位由适配器验证，旧客户端继续使用现有能力与结算。 [创建文档](https://platform.minimax.io/docs/api-reference/video-generation-v2-create) · [状态与用量](https://platform.minimax.io/docs/api-reference/video-generation-v2-query)

### Task 8A. 工作交接、知识问答和规范扫描

各产品使用独立 manifest、编辑界面和状态。文本来源在本应用工作集内带标题和稳定段落锚点，文本仍可检查。处理本地文本和样例，查看草稿如何引用原文，并提供无证据时的反馈。

- [x] **工作交接助手。** 导入至少两版有日期的项目材料，根据原文标出最终决定、被替代内容和待办。允许改目标接手人、负责人和期限，导出包含来源的交接包。验收一条决策在不同版本改变的记录，草稿恢复后保留人工确认。
- [x] **企业知识问答助手。** 导入多份制度文档，按用户问题检索相关段落。回答展示原文规定、适用条件和来源位置。遇到相互冲突或找不到相关制度时，保留待确认事项与咨询路径。验证移除文档后旧答案不继续当作当前依据。
- [x] **SOP 规范过滤器。** 定义核对项，在多份材料中逐项检查和标注来源。区分缺失、措辞差异和人工检查，能编辑并导出修订清单。验证按相同检查项复查不同版本，修改规则后更新扫描结果。

### Task 8B. 订单跟进、分笔对账与经营分析

录入、导入和计算在客户端执行。使用受限的文本或 CSV 导入、实际字段校验和明确的未知值。沿用账号私有应用状态保存，不需要外部业务账号。三个项目独立窗口、样例、检查结果和文件导出。

- [ ] **订单追踪助手。** 从本地订单和物流清单检查逾期、停滞及缺少跟踪信息，定位订单和原始物流，分配责任人并保存跟进。检查重复或无效的订单编号及不同条件下的正常订单。
- [ ] **财务 AI 数字员工。** 导入应收与实收，用整数分聚合一笔或多笔收款。区分匹配、少收、多收和无法匹配，并留下原始明细。核销差异处理由用户明确确认，保存并导出对账结果。验证小数金额无误差、重复行有提示且不会误算。
- [ ] **企业数据分析数字员工。** 从业务表格定义数值、维度和汇总指标，按实际阈值或参考条件标记异常。选择异常可下钻到对应明细，能保存指标和分析，并导出可复核的数据。验证缺字段、无效数值及更换数据后的结果刷新。

### Task 9A. PPT 生成器

**文件** `apps/shell/src/official-apps/presentation/` 的 `manifest.ts`、`App.tsx`、导出、样式与测试。平台目录由集成者汇总。复用现有 `api.decks`、`api.deck`、`api.createDeck`、`api.updateDeck` 和 `ApiDeckInput`，按需引入已有依赖 `pptxgenjs`。历史 `5f3d66b^` 的 `apps/shell/src/apps/DeckApp.tsx` 与 `deckExport.ts` 可复用其仍符合现有契约的逻辑。

- [x] 验证给定汇报主题和材料可生成标题、主要论点、证据及行动项，经过用户编辑、移动任一页面和保存后，可以从现有权限受控的服务端目录重新打开。空材料提示所需操作。请求失败保留当前草稿。
- [x] 在贴靠窗口里仍能进入页列表、编辑区和预览。以汇报材料为重点设计页面，编辑中保留清晰的保存、移动和导出操作。用 `official-presentation` 为稳定 ID。
- [x] 用浏览器端可重放的材料归类生成初稿。所有结果可编辑，输出内容从用户输入派生。使用 `pptxgenjs` 生成真实演示文件，验证 OOXML 的页数量和编辑后的文本。含无效 XML 字符的正文或备注不能产生损坏文件。保持既有演示文稿可访问。
- [x] 运行应用单测、文件导出校验和类型检查，记录包含源数据、生成、编辑、保存、重开、导出的浏览器流程，提交本任务文件。

### Task 9A-2. PPT 保存重试与并发编辑

- [x] 在现有 Deck API 增加可选入口。创建可提交 `Idempotency-Key`，以组织、操作人、键和实际提交内容绑定一次创建。相同键和内容重取已创建文稿，键相同内容不同返回 `409`。更新可提交 `If-Match` 对应当前文稿 `version`，原子拒绝过时写入。未发送新增参数的旧客户端沿用原有请求语义。
- [x] 加入真实 PostgreSQL 并发和失去响应后重试回归，验证一次创建和一次审计。对两个会话更新同一版本，必须只成功一次并保留胜出内容。复核跨租户请求、错误返回与 OpenAPI。共享路由、规格及客户端由协作室任务释放后依次修改。
- [x] PPT 应用重试同一创建使用同一个请求键。新建、改动输入及打开其他文稿按当前意图管理键。已保存文稿带上其版本。提交冲突时保留编辑并提供重新载入，禁止静默覆盖。

### Task 9B. 房间共享白板

每个协作室有一张共享白板。沿用房间成员身份与撤权规则，新增 `GET/PUT /v1/orgs/{orgId}/collaboration-rooms/{roomId}/whiteboard`。返回 `{revision, data}`，首次读取的空板为版本 0。提交带读取到的版本及有限制的画布对象。房间授权与版本比较在同一数据库事务内执行，失去权限返回 `404`，版本冲突返回 `409`。只有该路由写当前白板，导出到房间的其他产物仍按原规则只读。

- [ ] 窗口中可选已加入的房间，绘制、移动和连接元素，保存、重开并导出可查看的图稿。用服务端版本通知成员显示远端变化。刷新或遇到版本冲突时保留本地编辑，提供明确的保留或载入操作。
- [ ] 在真实隔离 PostgreSQL 和两个浏览器身份中检查同一版本的并发保存、移除成员后的读取和修改、异组织拒绝及已保存白板重开。等发布契约文件腾出后注册路由与规格。

### Task 10A. 校园餐饮、奶茶与陪练伴奏

各应用独占本身目录和 manifest，复用 Task 4C 保存及重开。应用市场由目录集成统一接入。以本地样例验证操作，在界面标明样例菜单的来源。

- [x] **北理工园区吃什么。** 用园区、预算、餐别与口味过滤可筛选餐单。可导入自己的菜单，随机选择只能从过滤后结果中取值，空结果解释限制。收藏与历史按账号保存。验证重开保留过滤偏好和收藏。
- [x] **奶茶选择器。** 通过可替换菜单来源加载饮品、价位、糖度、冰量及配料。用数值和选项过滤，从候选形成一份可保存的配方。来源失败应保留已加载数据并可重新连接。测试本地来源失败、换新菜单及重新打开收藏。
- [x] **赛博伴奏器。** 以 Web Audio 在用户点击后播放可听伴奏。提供速度、拍号、调式与节奏选择，演奏时可停止，无窗口访问后释放音频节点。可试听修改并保存和恢复配置。测试节拍计算、停止资源释放和存档。

| 任务 | 负责路径 | 消费与产出 | 验证门槛 |
| --- | --- | --- | --- |
| 4B. 人机协作室 | 控制面 HTTP、store、迁移、OpenAPI、房间应用目录 | 先核对已有协作室来源。房间、消息及产物授权契约可以被白板与其他应用消费 | 两账号及两组织隔离，移除成员后访问拒绝，分享只授权房间内产物 |
| 4C. 应用保存 | `official-apps/useOfficialAppState.ts` | 版本化应用状态客户端 | 会话切换、冲突和重开回归 |
| 5. 容器生命周期、工具与网络 | control-plane workspace、cloudagent、node-agent、OpenAPI | 活动计数与有界租期，稳定工作区标识，受权限约束的工具目录、搜索、编码、按需浏览器 | 任务和 Web 会话不被误停，空闲释放，重启保卷，公网开关、内网与撤权测试 |
| 6. 桌面体验与个人 Linux 应用 | Shell 窗口、巡星布局、个人应用宿主 | 窗口交互和窄屏体验；现有稳定卷及鉴权来源下发布、在窗口或网页打开 | 控件键盘可达，窗口恢复，隔离来源，预览与正式数据隔离 |
| 7A–7B. 厂商配置建议 | Web 模型运营端及必要的网关适配 | 真实供应商、协议、上游模型 ID 匹配建议。保留已有映射和已发布实际能力 | mock 目录、别名保留、M3/H3/DeepSeek 能力测试与发布检查 |
| 8. 数字员工项目 | 独立 `official-apps` 目录，目录集成者统一发布 | 实现设计表中人工协作、知识和岗位数字员工的产物路径 | 每项独立数据、重点失败、产物复查和浏览器验收 |
| 9. ToB/G 应用 | 独立 `official-apps` 目录与共用文件能力 | 公文、演示、会议、表格、协作、营销、媒体和人事 | 原生编辑状态、真实本地产物导出与再打开，模拟外部媒体服务 |
| 10. 内部、消费与个人项目 | 独立 `official-apps` 目录与必要本地连接器 | 报销、语言、选餐、硬件替身、原创游戏、论文和 3D 等项目 | 完整主操作、实际保存或输出、媒体及输入设备的本地可重放 |
| 11. 整版整合 | 应用目录、验收、开发文档 | 47 项索引与启动体验一次交付 | 各项目和主流程有证据，仓库前后端、契约兼容和真实 Linux 回归 |

### Task 11. 目录整合与逐项开箱验收

- [ ] 各应用任务提交 manifest 和自己的验收用例，目录集成者确认应用已实现并独立复核后，再按固定 ID 批量注册 Postgres 迁移及内存目录。先做应用测试再注册，防止市场出现只有入口的项目。目录中的名称与窗口标题一致，使用业务类别、真实应用摘要和权限提示。
- [ ] 用普通成员与组织管理员从市场核对全部 47 项的发现、安装与打开。逐项走设计表中的主操作和至少一个恢复场景，复核关键界面与产物。随整合运行现有浏览器回归、API 与桌面兼容、PostgreSQL、真实 Linux、工作区资源和模型计费验证。
- [ ] 更新开发任务索引与验收文档。交接包括基线和最终 SHA、启动和体验步骤、实际通过项和待验真实外部依赖、本地主线整合状态。最终合入前重新核对主线以及原工作树已有暂存与未提交文件。

## 复核重点

1. 服务中断、重试或刷新不会丢失已写入的产物和用户状态，也不会重复结算。
2. 客户端恢复窗口和后台续跑均尊重停用账号与撤权结果。
3. 容器休眠判断能区分浏览器已关闭与仍有运行、终端、Web 会话。
4. 模型别名映射会保留真实上游能力，网络关闭时也约束供应商侧联网工具。
5. 所有用户从实际安装和窗口入口打开应用，正常路径能取得具体产物或业务状态，失败场景能恢复或退出。
