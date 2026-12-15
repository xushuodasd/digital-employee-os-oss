# 七曜生态接入契约 v1

冻结日期：2026-12-01。适用于外部开发者、工坊作者和内部官方套件团队。基座代码冻结后，生态内容按本契约独立开发和发布；本文件与 [JSON Schema](../packages/contracts/schemas/) 共同构成契约来源。

## 1. 这个版本能做什么

v1 的扩展载体是 **七曜客户端套件（DLC，`.qydlc`）**。套件可以携带：

- 工作流（`workflow`）：七曜导出的流程 JSON；
- 隔离页面（`page`）：套件内的 HTML 页面；
- 模板（`template`）、资源（`asset`）；
- Agent 配置（`agent`）：JSON 配置对象；
- 已登记工具引用（`tool`）：只引用平台已登记的工具 ID，不携带代码。

套件安装、授权、运行和产物由七曜客户端及运行端负责。OS 负责目录发布、版本审核和组织可见范围。

v1 **不包含**：

- 第三方代码、脚本或原生模块的执行；OS Web 工作台不运行第三方应用代码；
- OS 应用市场的第三方上传、分成结算和自助上架；
- 远程包托管、多租户托管和任意网络访问；
- 套件签名校验。签名由发布端在审核上架流程中处理，v1 包内不含签名字段。

需要这些能力的场景先按 [ADR 0013](adr/0013-ecosystem-contract-freeze.md) 的边界另行评审，不在本契约内承诺。

OS 桌面中的第三方远程应用另有一个**试点**运行面（隔离 iframe + 权限桥 + 审计），不属于本 v1 契约，见 [远程应用运行时试点接入](ecosystem-app-runtime-pilot.md)。

## 2. 包结构

`.qydlc` 是 UTF-8 JSON 文件：

```json
{
  "format": "qiyao.dlc/1",
  "manifest": { "...": "见第 3 节" },
  "files": [
    { "path": "workflows/briefing.json", "sha256": "<64 位十六进制>", "data": "<base64>" }
  ]
}
```

约束：

- `files` 必须与清单中所有非 `tool` 内容一一对应，不能多、不能少、不能重复；
- `sha256` 是文件原始字节的摘要，`data` 是原始字节的规范 base64；
- 包总大小不超过 12 MiB，源文件合计不超过 8 MiB，清单不超过 64 KiB；
- 路径使用正斜杠，只能包含 `A-Za-z0-9._-`，不能用 `..`、反斜杠、保留设备名或覆盖 `qiyao.dlc.json`。

完整示例：[dlc-package.example.json](../packages/contracts/examples/dlc-package.example.json)。

## 3. 清单字段

清单文件名为 `qiyao.dlc.json`，`schemaVersion` 为 `1`。

| 字段 | 约束 |
|---|---|
| `id` | 全局唯一，必须带命名空间并以 `{publisher}.` 开头，例如 `studio.briefing` |
| `version` | 语义化版本，允许 `v` 前缀和预发布后缀；同一 ID 的已发布版本不可覆盖 |
| `name` / `description` | 非空；名称 ≤160 字符，描述 ≤2000 字符 |
| `publisher` | 发布者标识；套件 ID 必须以它加句点开头 |
| `license` | 非空，≤160 字符 |
| `compatibility.minQiyaoVersion` | 要求的最低七曜客户端版本 |
| `compatibility.sdkMajor` | 固定为 `1` |
| `compatibility.runtimeMajor` | 可选，当前只能为 `1` |
| `compatibility.requiredCapabilities` / `optionalCapabilities` | 各 ≤32 项，全局不重复 |
| `content` | 1–128 项，见第 4 节 |
| `entrypoints` | 1–24 项，必须引用 `content` 中 `kind` 为 `page` 或 `workflow` 的项 |
| `dependencies` | ≤64 项，每项 `{id, version}`，固定版本，不能依赖自身或重复 |
| `permissions` | ≤64 项，见第 5 节 |
| `dataVersion` | 正整数；大于 1 时必须提供 `migration` |
| `migration` | `{upgrade, rollback}`，各 ≤2000 字符，说明升级和回退方式 |

清单不允许未知字段。

## 4. 内容项

| `kind` | 附加字段 | 文件要求 |
|---|---|---|
| `workflow` | `path` | `.json`，`qiyao.workflow` v1，含 `name`、`flowMode`（`chat`/`task`）、`graph.nodes`、`graph.edges` |
| `page` | `path` | `.html` |
| `template` / `asset` | `path` | 普通文件 |
| `agent` | `path` | `.json` 对象 |
| `tool` | `ref` | 不携带文件，只引用已登记工具 ID |

内容 ID 唯一；文件路径大小写不敏感唯一。

## 5. 权限

每项权限必须完整声明五元组，不允许省略字段：

| 字段 | 取值 |
|---|---|
| `action` | `read` / `write` / `send` / `run` / `background` |
| `resource` | `file` / `task` / `connector` / `model` |
| `scope` | 资源范围，非空，≤160 字符 |
| `execution` | `desktop` / `node` |
| `destination` | 数据去向，非空，≤160 字符 |

读、写、对外发送和后台运行分别授权；权限扩大时重新取得授权。

## 6. 兼容与版本

- 新增可选字段属于兼容变更，提升清单/SDK 小版本说明即可；
- 删除或改变字段语义属于破坏性变更，提升 `schemaVersion` 或 `sdkMajor`，并按新协议评审；
- 客户端按 `minQiyaoVersion` 拒绝安装低版本套件；
- 下架只影响新安装与目录可见性，已安装租户按目录策略继续使用已有版本；
- 已发布版本的内容固定，修复必须发布新版本。

## 7. 本地校验与打包

使用[七曜 DLC SDK 0.1](sdk-distribution.md) 自行打包并校验套件。

```powershell
npx --no-install qiyao-dlc validate .\my-suite
npx --no-install qiyao-dlc pack .\my-suite .\my-suite.qydlc
npx --no-install qiyao-dlc inspect .\my-suite.qydlc
```

本仓库同时提供契约校验，外部作者可用同一 Schema 自检：

```bash
npm run test:contracts
```

校验会检查清单字段、命名空间、入口引用、权限五元组、依赖、文件摘要与工作流内容。

## 8. 发布与审核

1. 开发者提交 `.qydlc`、清单说明和权限用途；
2. 发布端核对内容摘要、权限与兼容范围，安排签名和上架；
3. 通过后按组织范围或全组织发布，记录套件 ID、版本和 SHA-256；
4. 下架和版本撤销由发布端执行；已安装用户的运行按客户端策略处理。

发布命令与目录布局见 [云部署说明](../deploy/cloud/README.md)；发布侧会在写入前执行同一套冻结核验（见 [catalog.py](../deploy/cloud/catalog.py)）。

## 9. 契约变更

本契约由 OS 仓库维护。变更流程：

1. 先改 Schema 和 `versions.json`，补合法/非法用例；
2. 同步更新本文件与 [ADR 0013](adr/0013-ecosystem-contract-freeze.md) 记录；
3. 与桌面客户端/SDK 维护方核对兼容性，再发布新版本。

兼容检查在 `npm run test:contracts` 中执行；版本号与冻结记录不一致会直接失败。
