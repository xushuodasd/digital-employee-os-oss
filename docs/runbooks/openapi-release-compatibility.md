# OpenAPI 发布兼容检查

本手册适用于发布或变更 `packages/contracts/openapi/` 中任一已发布契约之前。检查器以 `packages/contracts/published-openapi.json` 固定的提交为基线，比较基线与当前工作树，当前覆盖 `control-plane.v1.yaml`、`ai-gateway.v1.yaml`、`node-agent.v1.yaml`、`agentd.v1.yaml`。`daily-brief-runner.v1.yaml` 在当前基线提交（`572d8eb`）尚不存在，暂不比较；它进入基线或出现未分类契约时，覆盖守卫会失败并要求更新清单。

背景与冻结规则见 [桌面 API 契约](../adr/0012-desktop-api-contract.md)。

## 前置条件

- 安装 `oasdiff 1.41.0` 并加入 `PATH`。
- 检出准备发布的提交，确认工作树只包含本次发布改动。
- 检查器只读取本地 Git 历史，不访问网络。

## 发布步骤

1. 运行常规检查：

   ```bash
   node scripts/published-openapi-compatibility.mjs
   ```

   确认每个契约都报告 `0 new breaking findings`。已知漂移会逐条列出，供审查。

2. 审查契约差异和输出。只有向后兼容的新增类可以冻结：响应属性新增枚举值、响应属性变为可选、响应枚举约束放宽。其他发现必须修复，或按新的主版本发布，不得加入已知漂移。

   破坏性变更必须提升该契约的 `info.version` 主版本。候选主版本严格高于基线时，检查器会把破坏性发现标记为按主版本接受并逐条打印，不计新增漂移，也不因此触发 `--strict`；同主版本或更低版本仍完全严格。核对 accepted 列表与本次变更一致，并在 `packages/contracts/versions.json` 同步新版本。主版本提升后，下一次发布重基线固定新的主版本。

3. 需要把基线推进到发布提交时，在确认差异后运行：

   ```bash
   node scripts/published-openapi-compatibility.mjs --rebaseline <40位发布提交SHA>
   ```

   提交必须是本地可解析、且为当前 `HEAD` 祖先的完整 40 位 SHA。命令会从新基线到工作树重算所有已检查契约的已知漂移，并以固定格式写入 `packages/contracts/published-openapi.json`。`knownDriftCommit` 记录执行冻结时的本地 `HEAD`，仅用于说明指纹来源，不参与兼容比较。不要手工编辑指纹；发现不允许冻结的破坏性变更时命令会拒绝写入。

4. 运行严格门禁：

   ```bash
   node scripts/published-openapi-compatibility.mjs --strict
   ```

   要求退出码为 `0`。只要还有任何未冻结漂移，`--strict` 就返回非零。

5. 将 `packages/contracts/published-openapi.json` 作为本次发布的一部分提交。验收记录写明基线提交、执行命令、各契约漂移数量和结果。

## 约束

- `--rebaseline` 只接受一个完整 SHA，不能与 `--strict` 或其他参数组合。
- 日常 CI 运行非严格检查；严格门禁当前由本手册在发布时执行，CI 接入后由其自动化。
- 覆盖清单必须显式：新增契约先加入 `checkedSpecs` 或带理由加入 `skippedSpecs`；显式跳过项在基线中存在时检查会失败。
