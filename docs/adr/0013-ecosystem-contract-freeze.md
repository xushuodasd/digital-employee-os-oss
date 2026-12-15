# 0013 生态接入契约 v1 冻结

- **状态** Accepted
- **日期** 2026-12-01
- **实施基线** 本地 `main` 的 `7454315`；契约版本以 [versions.json](../../packages/contracts/versions.json) 为准

## 背景

平台底座已完成：账号与租户、权限、审计、计费、AI 网关、Web 桌面与 Linux 工作区。接下来的生态内容由其他开发者并行开发，基座源码保持冻结。此前套件清单只在桌面仓库的 DLC SDK 中以代码校验实现，OS 仓库没有可版本化的清单 Schema，发布侧 `catalog.py` 也只校验格式、ID、版本和名称。外部作者没有单一权威规范，两个仓库的规则可能漂移。

## 决策

1. **冻结外部作者可见的 v1 契约。** 在 `packages/contracts/schemas/` 增加 `dlc-manifest.schema.json` 与 `dlc-package.schema.json`，覆盖七曜套件清单（`qiyao.dlc.json`）和包（`.qydlc`）。字段、枚举和约束与 DLC SDK 0.1 的 `validateManifest`/`readDlc` 一致，并补充 JSON Schema 无法表达的唯一性、命名空间和文件摘要规则。
2. **记录冻结版本。** `packages/contracts/versions.json` 固定各 OpenAPI 的 `info.version`、清单 `schemaVersion` 和包格式版本。`npm run test:contracts` 在版本不一致时失败，要求把版本变化作为一次有意识的决定提交。
3. **发布侧执行同一套校验。** `deploy/cloud/catalog.py` 在写入前校验清单、权限、依赖、入口、文件集合与 SHA-256，避免外部包绕过 SDK 直接上架。
4. **兼容规则。** 只做加法；删除或改变语义提升 `schemaVersion`/`sdkMajor` 并按新协议评审；已发布版本内容固定，修复发新版本；套件通过 `compatibility.minQiyaoVersion` 声明最低客户端版本。
5. **责任边界。** OS 仓库维护清单与包 Schema、目录服务和发布校验；桌面仓库维护 SDK 与客户端执行。契约变更先在 OS 落 Schema 和用例，再与桌面/SDK 核对兼容后发布。外部接入说明见 [生态接入契约 v1](../../docs/ecosystem-contract-v1.md)。

## 后果

- 外部作者可以只依赖公开 Schema 和 SDK 开发、校验、打包套件，不必阅读 OS 源码。
- 目录发布与 SDK 校验使用同一套字段和约束，减少两端漂移。
- OpenAPI 版本变化必须更新冻结记录，兼容性变化在 CI 可见。
- v1 不包含第三方代码执行、OS 应用市场第三方上传与分成、远程托管和包内签名。这些能力不在基座冻结范围内，需要时另立契约版本。
- SDK 的分发是外部作者开工的前置条件；当前 SDK 0.1 仍需七曜单独交付。

## 备选方案

- **只保留 SDK 代码校验。** 外部作者必须安装并阅读 SDK 源码，OS 与桌面各自演进，容易出现规则漂移。未采用。
- **只写文档不落 Schema。** 约束无法在 CI 和发布侧执行，错误只能在运行时暴露。未采用。
- **v1 立即要求包内签名。** 现有三个官方示例和 SDK 0.1 都不带签名字段，会破坏既有包和发布流程。延后到签名分发落地时以新版本引入。
