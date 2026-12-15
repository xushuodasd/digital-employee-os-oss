# Contracts

契约先行：前后端、AI 网关、应用 manifest、DLC 套件与工作流都以下面的 Schema 为准。

## 内容

```text
openapi/control-plane.v1.yaml   控制面 OpenAPI
openapi/ai-gateway.v1.yaml      AI 网关 OpenAPI
openapi/node-agent.v1.yaml      节点 OpenAPI
openapi/agentd.v1.yaml          租户守护进程 OpenAPI
openapi/daily-brief-runner.v1.yaml 简报执行器 OpenAPI
schemas/app-manifest.schema.json   OS 应用清单
schemas/dlc-manifest.schema.json   七曜套件清单（qiyao.dlc.json）
schemas/dlc-package.schema.json    七曜套件包（.qydlc）
schemas/ai-action.schema.json
schemas/workflow.schema.json
schemas/event.schema.json
examples/                       可校验的示例
versions.json                   冻结版本记录
```

## 校验

```bash
npm run test:contracts
```

校验内容：

- 所有 Schema 能被 Ajv 注册。
- 示例符合对应 Schema。
- DLC 包的跨字段规则：命名空间、入口引用、权限五元组、依赖唯一性、文件集合与 SHA-256、工作流内容。
- OpenAPI 能被 Swagger Parser 解析和校验。
- 控制面 OpenAPI 的 `/v1` 与 `/ai/v1` HTTP 方法和路径分别与 [NewRouter 中的注册](../../apps/control-plane/internal/httpapi/router.go) 和 [工作区 AI 代理注册](../../apps/control-plane/internal/httpapi/ai_proxy.go) 双向一致。新增公开路由时在对应入口使用带方法的路径字面量，并同步更新 OpenAPI。
- 各 OpenAPI 的 `info.version` 与 `versions.json` 冻结记录一致。
- 清单与包格式版本与冻结记录一致。

外部作者接入说明见 [生态接入契约 v1](../../docs/ecosystem-contract-v1.md)。

路由检查比较本次检出的公开操作。桌面消费场景按 [共享 API 契约](../../docs/adr/0012-desktop-api-contract.md) 检查。

### 已发布 OpenAPI 兼容性

使用保留完整 Git 历史的检出。在 Windows 或 Linux 上安装固定版本的 oasdiff 并将 Go 的可执行文件目录加入 `PATH` 后运行：

```text
go install github.com/oasdiff/oasdiff@v1.41.0
npm run test:contracts:compatibility
npm run test:contracts:compatibility -- --strict
```

CI 的 `published-openapi` 作业运行同一门禁。它分别比较已发布的控制面和 AI 网关 `/v1` 规格，检查操作、状态码、媒体类型、字段类型、必填约束及枚举。已发布基线与已有差异均固定在 [提交记录](published-openapi.json)。常规门禁会列出全部仍存在的已知差异，禁止新增差异。严格模式也将已知差异计作失败。

基线 `572d8eb` 的发布证据见 [开发验收记录](../../docs/development.md#历史交接与验收)。交接提交 `63f1123` 已有任务确认相关响应枚举扩展，以及账单摘要中 4 个原有必填成本字段变成可选字段。提交记录按具体操作、状态、字段和值冻结已有差异的指纹。更新已发布基线时，记录成功发布 SHA，并核对原有受支持版本和差异审查结论。字段单位、SSE 事件顺序和幂等行为走独立的 API 回归及桌面联调。

## 版本规则

- API 版本放在 URL：`/v1`。
- 只做加法；删除字段必须走弃用流程，提前 90 天通知。
- App manifest 用 `manifestVersion` 区分破坏性变更。
- DLC 清单用 `schemaVersion`、SDK 用 `sdkMajor` 区分破坏性变更；套件包格式用 `qiyao.dlc/1`。
- 同一套件 ID 的已发布版本内容固定，不覆盖；修复以新版本发布。
- 事件用 `<domain>.<action>` 命名，例如 `bid.matched`。
- 计费相关字段变更必须同步更新 ADR 0006 和账单测试。

`versions.json` 是冻结记录：任何 OpenAPI 或清单版本变化都必须同步更新它。CI 在版本不一致时失败，要求把变化作为一次有意识的兼容性决定提交。

## 新增 Schema

1. 在 `schemas/` 新增文件，必须有 `$id`。
2. 在 `scripts/validate-contracts.mjs` 注册。
3. 增加至少一个合法示例和一个非法用例。
4. 更新本 README 与 `versions.json`。
