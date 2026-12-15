# 贡献指南

先用一个 Issue 说明希望解决的问题、复现步骤和期望行为。小修正可以直接发起 Pull Request。涉及隐私或安全的内容请走[私密反馈渠道](SECURITY.md)。

1. 从当前 `main` 创建分支。每个 Pull Request 尽量只解决一个问题。
2. 修改行为时补充回归测试和使用说明。使用 Node.js 24 执行 `npm ci`、`npm run test:contracts` 和 `npm run build`。根据[开发索引](docs/development.md)运行改动模块的测试。修改 HTTP 接口时一并更新 OpenAPI 和兼容性测试。
3. 在 Pull Request 里说明变更、运行环境、已执行的检查和仍未验证的部分。请使用合成样例，检查提交中没有真实配置、账号数据、访问令牌或构建输出。

提交前请确认有权按[项目许可证](LICENSE)提供自己的贡献。引入第三方内容时，请标注来源、版本和许可，并更新[第三方声明](THIRD_PARTY_NOTICES.md)。
