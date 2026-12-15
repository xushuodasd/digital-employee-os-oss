# 远程应用运行时试点接入

状态：试点（2026-12-01）。本文件描述受邀作者如何把一个远程应用放进 OS 应用市场，并在桌面沙箱中打开。它**不属于**已冻结的生态契约 v1；v1 只覆盖客户端套件（DLC）。试点稳定后再形成独立运行契约。

## 1. 能做什么

- 应用以独立来源的 HTML/JS 页面提供，在 OS 桌面的隔离 iframe 中打开。
- 通过受限消息桥调用宿主能力（当前仅 `host.notify`、`host.close`）。
- 应用安装、订阅、审计沿用现有应用市场。
- 试点不支持：文件、模型、网络能力桥，第三方上传/自助上架，签名校验，远程托管，资源配额，启动台与快捷方式入口。

## 2. 入口 URL 要求

- 必须为绝对 HTTPS URL，使用公网域名和默认端口 `443`。
- 不接受 IP、单标签主机、`.local`/`.internal`、userinfo、IDN 主机。
- 本地开发可临时使用回环 HTTP（仅 `127.0.0.1`/`::1`，`localhost` 名称一律拒绝），需在控制面设置 `REMOTE_APP_ALLOW_LOOPBACK=1`。
- 入口页面必须允许被 OS 来源嵌入，至少发送：

```http
Content-Security-Policy: frame-ancestors https://<os-host>
Referrer-Policy: no-referrer
```

- 应用页面只应加载自己的静态资源；试点不提供外网能力。

## 3. 目录与安装

应用目录沿用现有字段：

| 字段 | 试点约定 |
|---|---|
| `distribution` | `remote` |
| `entry` | 上文要求的绝对 URL |
| `permissions` | 当前支持 `host.notify`、`host.close` |
| `plan` / `priceCents` | 付费应用必须订阅有效后才能打开 |

打开流程：桌面调用 `POST /v1/orgs/{orgId}/apps/{appId}/session`，控制面校验发布状态、安装状态和订阅有效期，返回 15 分钟内的入口、规范化来源与权限；应用市场详情页的「打开」随后创建沙箱窗口。

## 4. 消息桥协议

宿主加载 iframe 后发送握手：

```json
{
  "type": "deos.handshake",
  "nonce": "<每次加载轮换>",
  "appId": "your.app",
  "name": "应用名称",
  "permissions": ["host.notify"],
  "theme": "dark"
}
```

应用回复 `{"type":"deos.ready","nonce":"<同一 nonce>"}` 后，宿主才开始处理请求。请求与响应：

```json
{ "type": "deos.request", "nonce": "<same>", "id": "<unique>", "method": "host.notify",
  "params": { "title": "标题", "body": "内容" } }
{ "type": "deos.response", "nonce": "<same>", "id": "<same>", "ok": true, "result": null }
```

规则：

- 请求只在 `deos.ready` 之后处理；nonce 每次 iframe 加载都会轮换。
- 消息序列化后不超过 64 KiB（UTF-8 字节），每窗口最多 20 次/分钟。
- 未登记的方法返回 `METHOD_NOT_ALLOWED`，未授权的方法返回 `PERMISSION_DENIED`。
- 宿主不会把账号令牌、Cookie 或本地存储提供给 iframe。
- 主题变化通过 `{"type":"deos.event","event":"theme","theme":"light|dark"}` 推送。

## 5. 沙箱与来源模型

- 跨来源应用：`sandbox="allow-scripts allow-same-origin"`。`allow-same-origin` 保留应用自身来源，使宿主能要求 `event.origin` 精确匹配；应用与 OS 仍是跨来源，不能读取宿主 DOM 或存储。
- 同源演示：仅本地演示使用 `sandbox="allow-scripts"`（不透明源），宿主以 `event.source` + nonce 校验。此模式不能证明跨来源信任。
- `allow-popups`、表单、顶层导航、下载等能力均未授予。

## 6. 本地演示

1. 启动本地栈（控制面、网关、Shell）。
2. 以表所有者身份执行 `deploy/local/seed-remote-demo.sql`。
3. 用 `http://localhost:5173` 打开 OS 桌面，启动开发服务器时加 `--host 127.0.0.1`（例如 `npm run dev --workspace @deos/shell -- --host 127.0.0.1`），使演示入口所在来源可访问。演示入口固定指向 `http://127.0.0.1:5173/remote-apps/demo/index.html`：它与桌面页不同源，因此走严格来源模式。不要使用目录地址，Vite 开发服务器会把目录请求回退到 SPA；带 `allow-scripts` 不带 `allow-same-origin` 的不透明沙箱也可能被内嵌预览浏览器拦截。登录后在应用市场安装并打开「远程演示」。
4. 点击「发送通知」验证权限桥；点击「尝试读取父页面」验证隔离。

## 7. 验证与限制

- 契约校验：`npm run test:contracts`。
- Shell 单元测试：`npm run test:web`。
- E2E：`npx playwright test tests/e2e/remote-app.spec.ts`。
- 已知限制：无一次性票据与独立来源代理、无签名校验、无文件/AI/网络桥、无第三方上传、IDN 与非默认端口暂不接受。解析到私网地址的域名（例如内网域名或 DNS rebinding）无法仅靠发布时校验消除，正式开放前必须增加来源允许列表、发布审核和网络侧限制。下一版本再形成正式的运行契约和外部接入流程。
