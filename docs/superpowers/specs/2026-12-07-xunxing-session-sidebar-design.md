# 七曜巡星会话侧边栏与目录绑定设计

日期：2026-12-07
状态：待评审
范围：`apps/shell`（巡星窗口）、`apps/control-plane`（巡星会话 API 与执行器）、`packages/contracts`

## 背景与动机

巡星窗口现在是「顶栏 + 可收起的历史浮层 + 对话流」的版式：会话只能点开，不能搜索、分组、归档或删除；新会话固定使用个人工作区根目录，用户无法指定工作目录。用户要求参考 Claude Code 桌面端的会话侧边栏重做，并补齐会话管理与会话目录。

目标用户是个人工作区的所有者，日常在巡星里让代理整理文件、生成应用和报告。

## 目标

1. 左侧改为常驻会话栏（窄窗口为抽屉）：新建会话、搜索、按日期分组、悬停菜单、已归档视图。
2. 会话支持归档、恢复和永久删除；归档不丢失消息，删除不可恢复。
3. 新会话可以选择个人工作区内的目录；会话创建后，巡星的文件工具与该会话绑定，读写限定在所选目录。
4. 视觉贴近参考图：石墨深色、细边框、低饱和、克制的强调色；保留七曜的紫色作为选中态与主按钮。
5. 新接口同步进入版本化 OpenAPI，并通过路由契约测试与兼容性测试。

## 非目标

- 不改巡星对话的模型、计费、内测准入和权限模型。
- 不开放团队工作区的巡星会话；会话仍只属于个人工作区。
- 不改变「制作应用」的项目目录规则（`personal-apps/` 由平台管理）。
- 不做服务端全文搜索；搜索只在当前已加载的会话标题上过滤（上限 100 条）。
- 不重命名会话，不做会话置顶或拖拽排序。
- 不改「计划与运行」「对话产物」的功能范围。

## 反目标

- 只做视觉、不落数据：归档/删除刷新后复活，或目录选择只显示不生效。
- 为了目录选择放松路径校验，让模型或用户越过工作区边界。
- 删除仍有进行中回合的会话，导致工作器写入失败或租约悬空。
- 在日志、审计或错误响应中写入会话内容、目录之外的路径或凭据。

## 现状与约束

- 会话表 `agent_conversations` 只有 `org_id`、`owner_user_id`、`workspace_id`、`title`、时间戳；列表按 `updated_at DESC`。
- API 只有列表、详情、新建、追加消息；没有删除、归档或目录字段。
- 执行器 `dialog.Worker.execute` 通过 `NewFiles(volumes, volumeID, orgID, runID)` 绑定工作区卷，文件工具以工作区根为根；系统提示声明 `.` 是工作区根。
- 会话创建只允许个人工作区，`requireOwnedWorkspace` 已做租户与所有权校验。
- 路由契约测试要求 `router.go` 注册的每个方法+路径都在 `control-plane.v1.yaml` 中。
- 迁移编号已到 `0066`；`deos_app` 对会话表只有 SELECT/INSERT/UPDATE。
- Shell 端已有 `listWorkspaceFiles`、`createWorkspaceFolder` 两个接口，可直接用于目录选择器。
- 巡星窗口宽度小于断点时使用抽屉；现有 `isNarrowXunxingLayout` 与 CSS 断点需要保持一致。

## 方案比较

- **路线 1：一次做到位（采用）**。常驻侧边栏 + 搜索/分组/归档/删除 + 会话目录绑定。改动覆盖数据库、API、执行器和界面，但三块共享同一份会话模型，一次交付不会留下中间态。
- **路线 2：先视觉后功能**。先只改版式和搜索，归档/删除与目录放下一期。上手快，但会出现「菜单看着有、点了没反应」的缺口。
- **路线 3：只加功能**。保留浮层只补删除和目录，达不到参考图观感。

选择路线 1：用户明确要求整体观感与功能一起补齐，且会话管理与会话目录都需要后端字段，拆开反而增加两次迁移与两次契约变更。

## 设计

### 1. 视觉与会话栏结构

宽窗口（`> NARROW_LAYOUT_MAX_WIDTH`）下左侧 232–252px 常驻；窄窗口下改为覆盖式抽屉，由顶栏的历史按钮打开，点击遮罩或 `Escape` 关闭。侧边栏自上而下：

```
┌ 七曜巡星                    [收起/关闭] ┐
│ [＋ 新建会话]                            │
│ [🔍 搜索会话…]                           │
│ 今天                                     │
│   · 松墨账本需求           12:40   [⋯]  │  ← 悬停/聚焦出现
│   · 周报整理               09:12   [⋯]  │
│ 昨天                                     │
│   · 客户名单核对           昨天 18:02    │
│ 更早                                     │
│   · …                                    │
│ ▸ 已归档 3                               │
│ ─────────────────────────────────────── │
│ 工作目录：projects/账本   ·  demo-user       │
└──────────────────────────────────────────┘
```

- 日期分组：今天、昨天、最近 7 天、更早；组内按更新时间倒序。
- 会话行：单行标题省略，第二行显示相对时间；悬停或键盘聚焦时显示「⋯」；选中行使用低饱和紫色底 + 1px 边框。
- 「⋯」菜单：`归档`、`删除…`；删除二次确认（菜单内展开「删除后不可恢复」+ 取消/删除），不弹系统对话框。
- 「已归档」分组默认折叠，展开后每行提供 `恢复` 与 `删除…`。
- 空状态：无会话时显示「还没有会话，点上方新建会话开始」；搜索无结果时显示「没有匹配的会话」。
- 底部：当前工作目录（新会话为待选目录，已有会话为其绑定目录）与用户名；窄窗口抽屉中同样保留。
- 顶栏保留会话标题、`制作应用`、`产物`、`计划与运行`；宽窗口不再显示「对话历史」按钮，窄窗口显示。
- 配色：画布 `#15171c`、侧栏 `#191c22`、边框 `rgb(255 255 255 / 8%)`、正文 `#e7eaf0`、次要 `#98a1b2`；紫色 `#d3c4ff` 仅用于选中态、主按钮和焦点环。字体与圆角沿用现有 CSS 变量。
- 线程与输入区只做配套收紧：消息字号与行距保持现状，输入框底部增加「工作目录」芯片。新会话可点击修改；已有会话在没有进行中回合时可通过菜单改绑，制作应用会话显示「个人应用项目」且不可修改。

### 2. 会话目录

- `agent_conversations` 新增 `directory text NOT NULL DEFAULT ''`，表示工作区相对目录；空串代表工作区根目录。
- 新建会话请求体新增可选 `directory`；服务端用现有 `cleanPath(value, false)` 规则校验：非空、≤1024 字节、无控制字符、无反斜杠、非绝对路径、无 `..`、无空段。
- 选择器通过 `GET files?path=` 逐级浏览目录，提供「上一级」「新建文件夹」「选择当前目录」；只允许选择目录。
- 会话详情与列表返回 `directory`，界面显示目录芯片。目录对进行中的回合不可变；没有进行中回合时允许通过 `PATCH` 改绑（见第 3 节），用于目录被删除或改名后的恢复。改绑只影响后续回合，已写入的消息和产物不变。
- 通过「制作应用」产生的会话 `kind='personal_app_build'`，目录固定为空并显示为「个人应用项目」，不显示目录选择器，也不允许改绑；普通会话 `kind='conversation'`。
- 执行器把目录作为文件工具的根：
  - `Job` 增加 `Directory`，认领会话时一并取出。
  - `NewFiles` 增加根参数；`List`、`Read`、`WriteEditedCopy` 在调用卷之前把会话目录拼到相对路径前，拼完仍走 `cleanPath` 复核。
  - 卷根仍由 `workspace.EnsureVolume` 决定，目录只能是卷内的子目录。
  - 报告与编辑副本仍写入工作区根下的 `agent-runs/`，避免改变产物索引与下载路径的语义。
- 运行开始前校验目录存在：`execute` 先对根目录做一次受限 `ListFiles`；不存在或不可读时以新的失败原因「会话工作目录不存在或已被删除，请恢复目录后重试。」结束回合，不把内部路径写进错误。
- 系统提示改为：工作目录为该会话目录，所有相对路径相对它解析；`. ` 表示该目录。工具描述与 `approvedWorkspacePath` 的行为保持不变。

### 3. 归档与删除

- 迁移新增 `archived_at timestamptz`（空表示未归档）和 `kind text NOT NULL DEFAULT 'conversation'`（`conversation` / `personal_app_build`）。存量行按是否存在 `purpose='personal_app_build'` 的回合回填 `kind`。
- `GET /agent/conversations` 新增 `status=active|archived`，默认 `active`；每次请求各自受 100 条上限约束。侧边栏展开「已归档」时才请求 `status=archived`，不在首屏预取，也不显示未加载的计数。条目增加 `archivedAt`（可空）和 `kind`。
- `PATCH /agent/conversations/{conversationId}`，请求体 `{ "archived"?: boolean, "directory"?: string }`，至少一个字段，返回 204；幂等。归档允许在回合进行中执行：会话从默认列表隐藏，工作器继续完成回合，恢复后可见完整消息。改绑目录仅在不存在进行中回合时允许，否则 409 `AGENT_TURN_ACTIVE`；`kind='personal_app_build'` 的会话拒绝改绑。
- `DELETE /agent/conversations/{conversationId}`，返回 204；只有 `queued` 回合或租约仍有效的 `running` 回合才返回 409 `AGENT_TURN_ACTIVE`，租约已过期的 `running` 不再阻塞（工作器在下一次检查时已无法续租）。删除级联移除回合与消息；不删除个人应用记录，构建会话删除后应用仍可打开和更新。
- 向已归档会话追加消息（`POST /messages`）返回 409 `AGENT_CONVERSATION_ARCHIVED`，前端提示「会话已归档，恢复后继续」。归档不自动解除，避免旧标签页悄悄把会话重新带回列表。
- 归档、恢复、改绑、删除都复用 `requireOwnedWorkspace` 与租户事务；非本人、非个人工作区或不存在统一 404。审计动作：`cloud_agent.conversation.archive`、`cloud_agent.conversation.unarchive`、`cloud_agent.conversation.directory`、`cloud_agent.conversation.delete`。
- 迁移补充 `GRANT DELETE`：`deos_app` 需要 `agent_conversations`、`agent_conversation_runs`、`agent_conversation_messages` 的 DELETE 权限，才能完成级联删除。
- 创建会话的幂等哈希纳入目录：目录非空时按 `directory + "\x00" + message` 计算，目录为空时保持只哈希消息，使存量以根目录创建的会话重放行为不变。前端切换待选目录时丢弃旧的待重试键，避免用旧目录的响应覆盖新选择。

### 4. API 与类型

- `AgentConversationSummary`：新增 `directory`（string，可省略）、`archivedAt`（date-time，可空）、`kind`（`conversation` / `personal_app_build`）。
- `AgentConversation`：新增 `directory`、`kind`。
- `AgentConversationCreateInput`：`message` + 可选 `directory`（仅创建会话时生效）。`AgentConversationMessageInput` 保持只有 `message`，供追加消息与个人应用构建使用。
- 新增 `AgentConversationPatchInput`：`{ archived?: boolean, directory?: string }`，至少一个字段。
- `GET` 新增 `status` 查询参数（`active` 默认 / `archived`）。
- 新增 `PATCH` 与 `DELETE` 两个 operation，登记 204、400、401、403、404、409、503；追加消息补充 409 `AGENT_CONVERSATION_ARCHIVED`。
- Shell 类型同步：`ApiXunxingConversationSummary` 增加 `directory?`、`archivedAt?`、`kind`；新增 `archiveXunxingConversation`、`deleteXunxingConversation`、`updateXunxingConversation`；`startXunxingConversation` 增加 `directory` 参数。

### 5. 前端状态与交互

- `XunxingAgent` 新增：`search`、`archivedOpen`、`archivedItems`、`archivedLoading`、`menuFor`（当前打开菜单的会话 id）、`rowAction`（进行中的归档/删除/改绑）、`rowError`、`newDirectory`（新会话待选目录）、`directoryPickerOpen`。
- 首屏只请求 `status=active`；展开「已归档」时再请求 `status=archived`，加载完成前折叠标签只显示「已归档」，加载后显示数量。
- 新建会话时 `newDirectory` 默认空（工作区根）；首次发送成功后清空。切换已有会话时以会话的 `directory` 展示芯片；制作应用会话显示「个人应用项目」。
- 归档/删除/改绑成功后更新本地列表并递增 `listRevision` 与服务端对齐。失败在侧栏内显示可重试的错误，不清空列表。
- 会话行的「⋯」菜单包含：活跃会话 `归档`、`删除…`；普通会话额外提供 `更换目录…`（无进行中回合时可用，工作区根目录也可改绑到子目录）。已归档行提供 `恢复`、`删除…`。
- 目录选择器抽成 `XunxingDirectoryPicker` 组件：面包屑、目录列表、上一级、新建文件夹、确认；`Escape` 关闭并把焦点还给触发按钮；加载与空目录状态明确。同一组件同时服务新会话的目录选择与会话改绑。
- 键盘：菜单用 `role="menu"`/`menuitem`，方向键移动，`Escape` 关闭并回到行按钮；删除确认聚焦到「取消」。
- 窄窗口抽屉打开时，对话区 `inert`（沿用现有逻辑）；关闭后焦点回到历史按钮。

### 6. 失败、兼容与边界

- 旧客户端不传 `directory` 时按根目录创建；旧会话 `directory=''`，行为不变。
- 旧客户端不传 `status` 时默认只看活跃会话，符合默认视图预期。
- 旧客户端向已归档会话发消息会收到 409 `AGENT_CONVERSATION_ARCHIVED`，需要在界面上给出「恢复后继续」的提示。
- 目录不存在、被删除或越界：执行器失败并给出固定中文提示，不泄露路径；用户可通过「更换目录」恢复该会话。
- 会话目录不允许是符号链接穿越：`cleanPath` 拒绝 `..`，卷层拒绝符号链接越界。
- 目录选择器读不到卷时（工作区未启动等）显示「无法读取工作区目录」，允许重试，不阻塞新建会话（可回退到根目录）。
- 个人应用构建会话的删除只影响对话历史，`personal_apps` 与版本记录不受影响；删除前仍需没有进行中的构建回合。

## 评审后的实现决定

评审提出的 6 个问题均已在本文收敛，下面是直接拍板的实现口径：

1. 归档列表单独请求：`GET ...?status=archived`，展开「已归档」时才加载；首屏不预取，加载前不显示计数。活跃列表与归档列表各自受 100 条上限约束。
2. 制作应用会话保留在侧边栏，用 `kind='personal_app_build'` 区分：显示「个人应用项目」，不提供目录选择或改绑；归档与删除照常可用，删除不影响应用记录。
3. 目录允许在有需要时改绑：`PATCH` 支持 `directory`，仅在没有进行中回合时允许；界面的「更换目录…」复用同一选择器，用于目录被删除或改名后的恢复。
4. 删除只被「排队的回合」或「租约仍有效的运行中回合」阻塞；租约已过期的运行中回合不再阻塞，避免工作器离线时会话永久无法删除。
5. 向已归档会话发消息返回 409 `AGENT_CONVERSATION_ARCHIVED`；界面提示恢复后继续，不自动解除归档。
6. 创建会话的幂等哈希在目录非空时纳入目录（`directory + "\x00" + message`），目录为空时保持原哈希；前端切换目录会丢弃旧的待重试键。

## 实现顺序

1. 迁移 `0067_agent_conversation_management.sql`：`archived_at`、`directory`、`kind`、存量 `kind` 回填、DELETE 授权。
2. `dialogstore`：类型、列表过滤、创建目录、归档/恢复、改绑、删除与测试。
3. `dialog` 执行器：Job 目录、文件工具根、存在性校验、系统提示与测试。
4. `httpapi`：PATCH/DELETE 与新字段、路由注册、Postgres 集成测试。
5. OpenAPI 与契约测试。
6. Shell API 客户端与类型。
7. `XunxingDirectoryPicker`、会话栏重构、样式、单元测试。
8. e2e 与文档（`docs/runbooks/xunxing-dialog.md`、任务索引）。

## 验收

- Go：`go -C apps/control-plane test ./internal/cloudagent/dialogstore ./internal/cloudagent/dialog ./internal/httpapi`；覆盖归档过滤、恢复、删除拒绝活跃回合、目录路径校验、文件工具根限制、目录不存在失败提示。
- 契约：`npm run test:contracts`、`npm run test:contracts:compatibility`。
- Shell：`npm run test --workspace @deos/shell`；覆盖搜索、分组、菜单、归档视图、删除确认、目录选择与目录芯片。
- e2e：`npm run test:e2e -- tests/e2e/xunxing-agent.spec.ts`；覆盖新建会话选择目录、归档后从默认列表消失、恢复、删除、窄窗口抽屉。
- 本地手动：`npm run dev` 打开巡星，验证发送消息、切换目录、归档/恢复/删除、刷新后状态保持、390px 宽度无横向滚动。

## 留给实现者的决定

- 索引策略：是否为已归档列表增加部分索引，按实际查询计划决定。
- 目录选择器是否需要记住上次选择：默认不记住，保持根目录为默认。
- 会话行的相对时间文案具体粒度（分钟/小时/昨天）按现有 `formatDateTime` 风格微调。
- 菜单与确认层的具体间距、阴影和动效沿用 `xunxing-agent.css` 现有变量。
