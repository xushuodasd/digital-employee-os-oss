# 七曜桌面版接入 Digital Employee OS

本文供七曜桌面开发组联调 Windows 客户端的账号登录和 DLC 下载。Digital Employee OS 提供账号、组织发行目录和套件文件，桌面版负责会话、下载校验、预览和用户确认后的导入。

## 快速联调

- 填写自建站点根地址，例如 `https://qiyao.example.com`。请用实际部署的域名替换示例，无需添加 `/v1` 或 `/login`。联调前可访问该站点的 `/readyz` 和 `/dlc` 检查服务和示例。
- 在七曜的「登录七曜」窗口填写服务地址，点击「在浏览器登录」，使用目标组织的 Digital Employee OS 账号完成授权并返回客户端。
- 打开「扩展中心 → 云工作台 → DLC 与扩展」，刷新列表，点击「打开套件」。现有的 `cloud.releases` 和 `cloud.package` 已支持该流程。打开套件进入预览，用户确认后才导入工作流。
- 同一台开发机本地联调时可填写 `http://127.0.0.1:5173`，由 Web 开发服务将 `/v1` 转发到本地控制面。请先按开发文档配置服务并上架示例。[本地开发与验证](development.md#验证入口)

## 桌面设备登录

客户端沿用系统浏览器授权和 PKCE `S256`。生产网络请求使用 HTTPS 并校验服务端证书。本机回调绑定 `127.0.0.1` 的临时端口，路径为 `/qiyao/callback`，端口范围为 `1024–65535`。

1. 打开 `GET /v1/auth/desktop/authorize`。传入 `client_id=qiyao-desktop`、`response_type=code`、`code_challenge_method=S256`、`code_challenge`、`state` 和 URL 编码后的 `redirect_uri`。用户在浏览器登录或确认已有会话，授权页完成表单和 CSRF 校验。
2. 收到回环回调后，客户端先核对 `state`，再向 `POST /v1/auth/desktop/token` 发送 JSON，字段为 `client_id`、`grant_type=authorization_code`、`code`、`code_verifier` 和与授权时一致的 `redirect_uri`。
3. 响应的 `token` 用作后续接口的 Bearer 访问令牌，`user.orgId` 用作组织路由参数。客户端按 `expiresAt` 判断续签，通过同一 token 接口提交 `grant_type=refresh_token`、`client_id` 和 `refresh_token`，并用响应中的新 `refreshToken` 替换旧值。桌面客户端使用 Windows DPAPI 保存会话。`offlineUntil` 对应桌面离线使用，云目录和下载仍需联网验证。
4. 用 `GET /v1/me` 核对当前账号和组织。退出时通过 `POST /v1/auth/desktop/revoke` 提交 `refresh_token`，撤销设备会话并清理本地登录状态。

完整字段和状态码见 [控制面 OpenAPI](../packages/contracts/openapi/control-plane.v1.yaml)。排查日志只记录状态码、服务地址、包标识、版本和脱敏请求标识。账号密码、授权码、访问令牌及续签令牌留在受管凭据或本地会话中。

## 发行目录和下载

两个接口都带请求头 `Authorization: Bearer <token>`，并使用当前已验证会话的 `user.orgId`。

| 方法与路径 | 响应 |
| --- | --- |
| `GET /v1/orgs/{orgId}/qiyao/releases` | `200`，JSON 对象 `{"items": [...]}`。每项包含 `id`、`version`、`kind`、`name`、`description`、`sha256`。`kind` 为 `dlc` 或 `extension`，空目录返回 `items: []`。 |
| `GET /v1/orgs/{orgId}/qiyao/releases/{id}/{version}` | `200`，原始 `.qydlc` 文件字节，媒体类型为 `application/vnd.qiyao.dlc+json`。包体上限为 12 MiB。 |

目录只返回当前组织可见的发行版，每个 `id` 提供一个当前版本。下载时使用同一目录项的 `id`、`version` 和 `sha256`。客户端先对原始响应字节计算 SHA-256，与目录中的小写十六进制摘要比较，再解码 UTF-8 并核对包内 `manifest.id` 和 `manifest.version`。任一检查失败时停止预览和导入并刷新目录。切换账号、服务地址或组织后重新加载目录。

| 状态 | 处理方式 |
| --- | --- |
| `401` | 重新验证设备会话。续签不可用时，引导用户重新在浏览器登录。 |
| `403` | 核对登录账号是否仍是路径所指组织的有效成员。 |
| `404` | 当前版本已替换、下架或对组织不可见。刷新目录后按新目录选择。 |
| `503` | 服务或发行目录暂不可用。保留错误状态，允许稍后刷新。 |

官网公开示例也用于桌面联调。桌面版继续通过组织接口下载，沿用账号鉴权和包校验。

| 示例 | `id` | 版本 |
| --- | --- | --- |
| 会议行动项 | `qiyao-demo.meeting-actions` | `0.1.0` |
| 周报提纲 | `qiyao-demo.weekly-outline` | `0.1.0` |
| 客户跟进纪要 | `qiyao-demo.customer-follow-up` | `0.1.0` |

## 接入验收

1. 用目标组织的测试账号完成浏览器授权，确认客户端显示的账号与组织正确。
2. 刷新目录并打开以上三个套件。检查 SHA-256、包清单标识和版本通过校验，确认进入预览后仍有明确的导入操作。
3. 验证无令牌时目录请求返回 `401`。用组织 A 的令牌访问组织 B 的路径应返回 `403`。有两个测试组织时，用各自账号确认都能读取公共示例，且各自组织专属发行版只对授权组织可见。
4. 在测试环境验证已下架版本返回 `404`，错误摘要或包内标识不一致时客户端阻止导入。切换账号后刷新目录，核对旧组织的条目不再显示。

服务端发布示例与排查生产目录见 [上架官网示例](../deploy/cloud/README.md#上架官网示例)。
