# 打包七曜 DLC SDK

SDK 源码在桌面仓库的 `tools/dlc-sdk`。本仓库提供 [打包脚本](../scripts/package-dlc-sdk.mjs) 和 [生态契约 v1](ecosystem-contract-v1.md)。打包只生成本地文件，保留 `private: true`，不向 npm 发布。

## 准备

使用 Node.js 24 和 npm 11。在 OS 仓库根目录执行 `npm ci`。将桌面开源仓库检出到相邻的 `../qiyao-desktop-oss` 目录，或通过 `QIYAO_SDK_DIR`、`--sdk` 指定 SDK 目录。脚本优先使用命令行选项，其次使用环境变量，最后查找相邻仓库和旧版工作树位置。

```powershell
npm run package:dlc-sdk
# 目录名不同的情况下使用下面的命令
npm run package:dlc-sdk -- --sdk ..\qiyao-desktop-oss\tools\dlc-sdk
```

## 验证与安装

脚本在临时目录中处理换行符，核对 SDK 清单的 `AGPL-3.0-only` 声明和 `LICENSE` 文件，加入两个冻结的 JSON Schema，执行 `npm pack`。生成的 `.tgz` 位于 `dist/dlc-sdk/`。请保留授权文件、版本、对应源码和输出的 SHA-256 摘要。旧邀请制包不参与本流程。

打包脚本会在临时项目安装生成的包，执行 `validate`、`pack`、`inspect`，检查示例、换行符和 Schema。要在自己的项目中使用，请将安装包复制到该项目，按实际版本执行下列命令。

```powershell
npm install .\qiyao-dlc-sdk-0.1.0.tgz
npx --no-install qiyao-dlc validate .\my-suite
npx --no-install qiyao-dlc pack .\my-suite .\my-suite.qydlc
npx --no-install qiyao-dlc inspect .\my-suite.qydlc
```

如果脚本未找到 SDK 或提示许可信息不完整，检查指定目录是否包含开源版的 `package.json` 和 `LICENSE`。升级 SDK 时同时复核 [契约文件](../packages/contracts/) 及生成包的验证结果。
