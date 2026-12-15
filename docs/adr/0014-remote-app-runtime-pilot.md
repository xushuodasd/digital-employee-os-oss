# 0014 远程应用运行时最小沙箱试点

- **状态** Accepted（试点）
- **日期** 2026-12-01
- **实施基线** 本地 `main` 的 `d74252f`；控制面 OpenAPI `0.30.0`

## 背景

[ADR 0013](0013-ecosystem-contract-freeze.md) 冻结的生态契约 v1 只覆盖客户端套件（DLC）的开发与分发，明确不包含第三方代码执行、远程托管和 OS 应用市场第三方上架。OS 桌面目前只注册内置应用，外部开发者没有可运行的应用载体。

用户决定先做一个最小沙箱试点：在 OS 桌面里以隔离 iframe 打开一个远程应用，通过受控消息桥使用少量宿主能力，验证来源隔离、权限和审计模型后再决定是否扩大。

## 决策

1. **应用目录复用现有 `apps` 表。** 远程应用使用 `distribution='remote'` 和绝对 `entry` URL，不新增迁移列。入口必须满足：HTTPS、公网域名、默认端口（`443`）、非 IP、非单标签、非 `.local`/`.internal`、无 userinfo；IDN 主机暂不接受。本地开发允许回环 HTTP，仅在 `REMOTE_APP_ALLOW_LOOPBACK=1` 时开启。
2. **控制面签发短期会话描述。** `POST /v1/orgs/{orgId}/apps/{appId}/session` 校验应用已发布、已安装、订阅有效（试用与付费周期必须未过期），返回 15 分钟有效的 `AppSession`（入口、规范化来源、权限）。按 org+user+app 限流 10 次/分钟；成功与拒绝分别写入 `app.session.create` / `app.session.denied` 审计，拒绝原因只落哈希。试点**不**签发一次性票据、不代理流量、不向 iframe 注入凭证。
3. **Shell 使用通用远程宿主窗口。** 远程应用不注册独立的 `AppId`，统一由 `remote-app` 窗口承载，应用身份放在窗口载荷里；试点只从应用市场详情页的「打开」进入。
4. **双模式 iframe 沙箱。**
   - 跨来源应用：`sandbox="allow-scripts allow-same-origin"`，只接受 `event.origin` 与审核来源完全一致的消息，拒绝 `null` 和其他来源。
   - 同源演示（仅本地）：`sandbox="allow-scripts"` 形成不透明源，以 `event.source === iframe.contentWindow` + 每次加载轮换的 nonce 校验；该模式不能证明跨来源信任，只用于演示。
5. **消息桥最小权限。** 显式方法表：`host.notify`、`host.close`，且目录必须声明同名权限；未知方法默认拒绝。完成 `deos.ready` 前不处理能力请求；消息按 UTF-8 字节限制 64 KiB；每窗口 20 次/分钟；不向 iframe 发送会话令牌。
6. **契约同步。** 控制面 OpenAPI 升 `0.30.0` 并更新 `packages/contracts/versions.json`；`app-manifest.schema.json` 对 `distribution=remote` 增加绝对 URL 约束（该字段在 v1 中已标注预留）。

## 后果

- 外部应用可以在受控边界内被真实打开、授权和审计，为后续运行契约提供可验收样本。
- 真实第三方应用必须配置 `frame-ancestors`（允许 OS 来源）、`Referrer-Policy` 和 HTTPS；试点文档写明这些前提。
- 当前仍不包含：一次性票据与独立来源代理、第三方上传/自助上架、签名校验、文件/AI/网络能力桥、资源配额、启动台与快捷方式集成。
- 控制面拒绝 IDN 与非默认端口，避免在未引入 IDNA 规范化前产生来源混淆；需要时在下一版本补齐。

## 备选方案

- **直接做完整运行时（票据 + 反代 + HttpOnly Cookie）。** 安全边界更完整，但工作量和部署复杂度高，不适合作为第一版验证。未采用。
- **允许同源 iframe 直接渲染第三方内容。** 无法隔离 DOM/存储，风险不可接受。未采用。
- **只做 DLC 套件，不做应用运行。** 无法验证可交互应用的权限与来源模型。未采用。
