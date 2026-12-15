# WebOS 网页访问能力设计（第一阶段：网页阅读）

- 日期：2026-12-05
- 状态：待确认
- 基线：本地 `main@f43a685`
- 关联：[开发约定](../../../AGENTS.md)、[OS 工作区](../../qiyao-os-workspace.md)、[控制面 OpenAPI](../../../packages/contracts/openapi/control-plane.v1.yaml)

## 意图

企业客户需要数字员工 7×24 盯着新闻、招标公告等公开站点，发现新消息后通知；人也需要一个入口随时看网页、取数据。当前 WebOS 没有网页入口，工作区容器也没有浏览器。

资源约束是硬性的：目标机器 2 核 2GB，还要承载约 20 个工作区容器（单容器默认 128MB）。服务端不能为每次抓取启动无头 Chromium，也不能做会解密用户流量的 HTML 改写代理。

## 目标（第一阶段）

1. 任意公网 `http(s)` 网址都可以在 WebOS「网页」应用中提交和尝试读取。
2. 服务端只做轻量 HTTP 抓取与正文提取，返回标题、正文、链接和表格；不执行 JavaScript，不加载页面图片和第三方资源。
3. 工作区所有者可以开关该工作区的「网页访问」；关闭后服务端拒绝抓取。
4. 保存到工作区文件时，服务端强制 20MB 上限。
5. 所有失败都有明确状态，不静默成功；抓取元数据进入审计，正文不写日志、不落库。
6. 新接口写入版本化 OpenAPI，保持向后兼容。

## 非目标（第一阶段）

- 不执行页面 JavaScript，不渲染页面原样，不保存截图。
- 不处理登录、Cookie、验证码、二次验证。
- 不支持页面内文件下载；只保存提取后的文本。
- 不做定时监控、变更检测和邮件投递（后续阶段）。
- 不改变工作区容器的网络模式，不提供容器级公网出口（后续阶段）。
- 不做按站点配置、抓取缓存或客户端扩展。

## 已考虑方案

1. **服务端无头 Chromium 抓取/截图**：覆盖 JS 页面，但单个实例常驻 200–300MB、打开页面更高，2C2G 上不可行；排除。
2. **服务端 HTML 改写代理 + 客户端 iframe**：能在窗口内原样渲染，但必须终止 TLS 才能改写页面，等于平台可读用户密码；CSP、反爬、WebSocket、下载和来源隔离都会碎；企业安全评审不可接受；排除。
3. **纯客户端 iframe / 浏览器扩展**：iframe 被 X-Frame-Options/CSP 拦截且跨域读不到内容；扩展需要用户安装和授权；不作为第一阶段基础；后续用受管桌面端 WebView 承担真实渲染。
4. **选定：服务端轻量抓取 + 客户端阅读/真实渲染分离**。服务端只处理可直接读取的公开内容；真实页面由用户自己的浏览器或七曜桌面端渲染。后续登录站点由客户端登录后导出该域会话，服务端用加密 Cookie 回放，客户端关机也能继续跑。这套分工资源占用最低，安全边界清晰，接口在后续阶段保持不变。

## 分阶段路线

- **第一阶段（本文）**：网页阅读 + 抓取 + 开关 + 20MB 保存上限。覆盖公开、服务端可读的站点。
- **第二阶段**：客户端真实渲染（系统浏览器/桌面端 WebView）+ 站点会话导出与加密存储 + 服务端回放 + 过期提示。
- **第三阶段**：监控计划、条目指纹、变更检测、邮件投递。
- **后续可选**：独立浏览器服务节点，只服务必须 7×24 且无法回放的站点，不部署在 2C2G 主机上。

## 第一阶段设计

### 接口

两个工作区级接口，沿用现有鉴权和租户隔离：

#### `POST /v1/orgs/{orgId}/workspaces/{workspaceId}/web/fetch`

请求：

```json
{ "url": "https://example.com/news" }
```

响应（成功 200）：

```json
{
  "url": "https://example.com/news",
  "finalUrl": "https://example.com/news/",
  "title": "示例新闻",
  "text": "正文纯文本……",
  "links": [{ "text": "下一条", "url": "https://example.com/news/2" }],
  "tables": [{ "headers": ["标题", "日期"], "rows": [["……", "2026-12-05"]] }],
  "contentType": "text/html",
  "notice": "none",
  "truncated": false,
  "fetchedAt": "2026-12-05T12:00:00Z"
}
```

`notice` 为 `none`、`login_required`、`script_required` 或 `empty_content`：登录页特征（密码输入框、跳转登录地址）、脚本空壳或提取不到正文时给出明确信号，不伪造成空成功。判定保持保守，只作为提示，不阻断响应。

限制：正文 200KB、链接 200 条、表格 5 张 × 100 行 × 20 列、单元格 500 字；超出置 `truncated`。

错误码：

- `WEB_ACCESS_DISABLED`（403）：工作区开关关闭。
- `WEB_ACCESS_UNAVAILABLE`（503）：部署方关闭了网页访问。
- `URL_NOT_ALLOWED`（400）：协议、端口、凭据、私网地址等不允许。
- `FETCH_FAILED`（502）：连接失败、超时、TLS 错误、上游 5xx。
- `UNSUPPORTED_CONTENT`（415）：非文本/HTML/RSS/JSON 内容。
- `FETCH_TOO_LARGE`（413）：响应超过 2MB，或解析前统计到的节点数超过上限。
- `WEB_BUDGET_EXCEEDED`（429）：工作区当日抓取字节预算用尽。
- `RATE_LIMITED`（429）：请求频率超限。

#### `POST /v1/orgs/{orgId}/workspaces/{workspaceId}/web/save`

请求：

```json
{ "url": "https://example.com/news", "title": "示例新闻", "content": "Markdown 或纯文本" }
```

服务端写入 `web/<安全文件名>.md`，同名追加 `-2`、`-3`。请求体读取上限为 20MB + 64KiB（正文额度加上 url、标题与 JSON 转义的信封余量），最终写入字节（来源块 + 正文）不得超过 20MB（`WEB_SAVE_MAX_BYTES`），超过返回 413。文件通过现有工作区卷接口写入，不启动工作区。

- `save` 只做工作区文件写入，不受 `webAccessEnabled` 约束；关闭网页访问后仍可保存已有内容。
- 文件名：取 `title` 规范化（NFC、去控制字符、路径分隔符替换为 `-`、压缩空白），最多 60 个字符；为空时用 `page-YYYYMMDD-HHmmss`。扩展名固定 `.md`，冲突按 `-2`、`-3` 递增。被清洗后的名字不得为 `.`、`..` 或空。
- 文件内容前加两行来源块：`> 来源：<url>` 和 `> 抓取时间：<RFC3339>`，再接正文；URL 只写入文件，不写日志。
- 错误面沿用工作区文件接口：`413 PAYLOAD_TOO_LARGE`、`400 VALIDATION_ERROR`、`409 CONFLICT`、`503 VOLUMES_UNAVAILABLE`、`507 QUOTA_EXCEEDED`；不新增错误语义。

### 网页访问开关

- 工作区运行时策略新增 `webAccessEnabled`（布尔，默认 `true`），所有者可改，成员只读；个人工作区所有者即本人。
- 部署级环境变量 `WEB_ACCESS_DISABLED` 由平台运营方控制，是整机总开关；它不做成每租户设置，第一阶段不引入组织设置表和管理界面。
- `GET /runtime-policy` 的视图新增 `webAccessAvailable`，表示当前部署是否开放网页访问。`webAccessEnabled` 为工作区选择，`webAccessAvailable` 为部署能力；客户端据此显示可用、已关闭或部署未开放。
- 部署未开放时，只有把网页访问从「停用」改为「开启」的真实迁移才返回 503 `WEB_ACCESS_UNAVAILABLE`；回显已存储的 `true`（全量 PUT、重新读取后保存，或只改其他字段）照常成功，已有值保持不变。
- 读取、修改与现有 `GET/PUT /runtime-policy` 合并。PUT 中 `webAccessEnabled`、`idleTimeoutSeconds`、`networkMode` 都可省略，省略表示保持不变；`revision` 仍必填。旧客户端行为不变。
- 新增迁移 `0065_workspace_web_access.sql`。
- 设置界面放在现有 `WorkspaceRuntimePolicySettings` 组件中，个人和团队工作区都提供；关闭时「网页」应用显示停用状态和入口。
- 开关只控制平台网页访问，不改变容器网络模式。

### 抓取与提取

- 仅允许 `http`/`https`；默认拒绝 `http`，本地联调可用配置放行。
- URL 不得包含用户名密码；端口只允许 80/443（可配置）。
- 自定义 `DialContext`：先解析域名，拒绝回环、私网、链路本地、IPv6 ULA、组播、未指定地址和云元数据地址，再按解析出的 IP 直连；重定向每次都重新校验，最多 3 次；不使用环境代理。
- 响应：2MB 上限，10 秒总超时，gzip 解压同样受限；只接受 HTML/XHTML/RSS/Atom/JSON/纯文本。
- 使用 `golang.org/x/net/html`（v0.62.0，已在本机模块缓存）配合 `x/net/html/charset` 解码；移除 script/style/noscript/template/svg，优先取 `article`/`main`，否则取 `body` 块级文本。
- 不加载图片、CSS、字体、脚本；不执行页面脚本；链接只保留 `http(s)` 并去重。
- 各内容类型映射：
  - HTML/XHTML：`title` 取 `<title>` 或首个 `<h1>`；`text` 取主正文；`links` 取页面链接；`tables` 取表格。
  - RSS/Atom：`title` 取频道标题；`text` 按条目输出「标题、链接、摘要」，最多 100 条；`links` 为条目链接；`tables` 为空。
  - JSON：`title` 为空；`text` 为格式化 JSON，超出正文上限即截断并置 `truncated`；链接和表格为空。
  - 纯文本：`title` 为空；`text` 为原文；链接和表格为空。
- `notice` 判定：HTTP 200 且正文为空、HTML 中无有效块级文本时，有密码输入框或最终地址像登录页则 `login_required`，否则 `script_required`；正文为空且无法归类时 `empty_content`。提取正常时为 `none`。判定只用于提示，不影响状态码。
- 全局并发 4；单用户 30 次/分钟，单工作区 120 次/分钟；单工作区每日 50MB 抓取预算。限流和预算都是进程内状态，按 UTC 日界重置，进程重启清零；当前控制面为单实例部署，第一阶段不落库。
- 审计只记录组织、用户、工作区、域名、状态、字节数、耗时，不记录 URL 路径和正文。

### WebOS「网页」应用

- 新系统应用 `system-web`，名称「网页」，单例，默认 900×640，最小 360×300；个人和团队工作区都提供。
- 顶部工具栏：后退、前进、刷新、地址栏、在系统浏览器打开、保存到文件。
- 正文区：标题、正文、链接列表、表格；加载中、停用、拦截、失败、超限、预算用尽均有明确文案和下一步。
- 历史仅保存在当前窗口内，关闭即清空；不记录访问历史。
- 链接点击在当前窗口发起新的抓取；只接受 `http(s)`，拒绝 `javascript:`、`data:`。
- 「保存到文件」调用 `web/save`，成功后提示路径并可跳转「文件」应用。
- 键盘：`Ctrl/Cmd+L` 聚焦地址栏，回车抓取，`Esc` 取消本次请求。
- 空状态说明：公开页面可读；需要登录或强 JavaScript 的站点会提示「需要真实浏览器」，并提供在系统浏览器打开。

### 配置

- `WEB_ACCESS_DISABLED`：部署级总开关，默认关闭（即允许）。
- `WEB_FETCH_ALLOW_HTTP`：默认 `false`，本地联调可开。
- `WEB_FETCH_ALLOWED_PORTS`：默认 `80,443`。
- `WEB_FETCH_MAX_BYTES`：默认 2MB。
- `WEB_FETCH_TIMEOUT`：默认 10s。
- `WEB_FETCH_CONCURRENCY`：默认 4。
- `WEB_FETCH_DAILY_BYTES_PER_WORKSPACE`：默认 50MB。
- `WEB_SAVE_MAX_BYTES`：默认 20MB。
- `WEB_FETCH_USER_AGENT`：默认带平台标识的描述性 UA。

### 存储与资源

- 不落库页面内容；不引入缓存。
- 单次响应上限 2MB。HTML 解析在建立 DOM 之前先做一次流式 token 计数，统计所有会创建节点的 token（开始/自闭合标签、文本、注释、doctype，结束标签不建节点故不计），超过 `maxHTMLNodes`（40000）即按过大拒绝，从而约束解析内存：实测元素、注释或文本密集的 2MB 正文未加限制时会占用约 32–60MB 常驻内存，加上节点上限后最坏情况约 4.6MB。
- 单次抓取内存约 2MB 响应 + 约 4.6MB 解析，合计约 6.6MB；并发 4 时约 16–27MB。
- 限流和每日预算为进程内状态，重启清零，按 UTC 日界重置；若后续需要跨重启和多实例一致，再落库。
- 保存文件受工作区卷配额和 20MB 单文件上限约束。
- 20 个监控按 10 分钟一轮约 2 请求/分钟，控制在上述并发和预算内。

### 契约与文档

- `packages/contracts/openapi/control-plane.v1.yaml` 升至 `0.49.0`，新增两个路径与 `WebPage`、`WebPageLink`、`WebPageTable`、`WebSaveRequest`、`WebSaveResult` 模式；`WorkspaceRuntimePolicy` 增加可选 `webAccessEnabled`，视图增加 `webAccessAvailable`，`WebPage` 增加 `notice` 枚举；只增不改。
- 同步更新 `packages/contracts/versions.json` 冻结记录。
- 新增迁移 `0065_workspace_web_access.sql`，在 `workspaces` 表加 `web_access_enabled boolean NOT NULL DEFAULT true`。
- 路由在 `NewRouter` 用带方法的字面量注册，满足契约路由双向检查。
- 运行 `npm run test:contracts` 和 `npm run test:contracts:compatibility`。
- 更新 `docs/development.md` 任务索引、`docs/qiyao-os-workspace.md` 应用与操作说明；写明第一阶段的覆盖范围和失败状态。
- 验收记录写明日期、提交、环境、真实站点结果和未验证项。

### 验证

- Go 单测：URL 校验、私网/IPv6 映射/重定向到私网/DNS 重绑定、超时、大小、gzip、字符集、正文/链接/表格提取、RSS/Atom/JSON/纯文本映射、`notice` 判定、开关、频率、预算、保存上限、文件名清洗与冲突、save 错误映射。
- Handler 测试：鉴权、租户隔离、错误码、审计字段、旧 PUT 请求兼容、只提交 `webAccessEnabled` 与 `revision` 的部分更新、部署关闭时拒绝开启。
- Web 单测：抓取、错误状态、`notice` 提示、历史、链接过滤、保存、快捷键、停用态。
- 浏览器回归：模拟 API 下的抓取、失败、保存、开关；真实本地栈用新闻/招标类公开站点和私网地址做手工验收。
- 检查：`npm run typecheck`、`npm run lint`、`npm run build`、相关 Go 包测试、契约检查。

## 风险与待定

- 正文提取质量因站点而异，第一阶段用通用规则；后续可按客户站点补规则。
- 反爬、403、验证码会表现为 `FETCH_FAILED`，需要客户改走第二阶段客户端渲染。
- robots.txt 与站点条款的合规处理尚未定；第一阶段限制频率、标识 UA，不做自动规避。
- 2MB 上限对部分长页面可能偏小，按实际站点调整。
- `notice` 是启发式提示，可能误判；不影响成功响应，客户端仍以正文为准。
- 限流和每日预算在重启后清零，不构成严格账务；需要严格额度时再落库。
- 登录站点的 IP 绑定、JS 签名等限制属于第二阶段能力边界，需要真实站点验证。
- 容器级公网出口是独立工作流，涉及节点网络策略和真实 Linux 验收，不在本阶段。
