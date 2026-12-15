# 待办：本地开发栈 `/v1/model-adapters` 返回 503

> 状态：已修复。2026-12-06 在本地 `qiyao-local-dev` 栈复验通过，记录见文末。
> 原记录于 2026-12-05，本地 `main@fb7bb53`，`qiyao-local-dev` Compose 栈。
> 处理前先按 [开发约定](../../../AGENTS.md) 核对 Git 状态与基线。

## 现象

模型配置页 `http://127.0.0.1:5173/console/models` 加载时，`GET /v1/model-adapters` 返回 503。控制面日志中同一请求的内部调用 `GET /internal/v1/model-adapters` 也是 503。登录后的其他页面正常。

## 已确认的根因

AI 网关进程没有配置 `AI_GATEWAY_MODEL_ADAPTERS_FILE`，`config.Load()` 因此不打开适配器存储，`cfg.ModelAdapters` 为 `nil`，网关对该接口直接返回 503 `model_adapters_unavailable`。

证据：

- 网关与控制面进程的环境变量中都有 `INTERNAL_API_TOKEN`，但都没有 `AI_GATEWAY_MODEL_ADAPTERS_FILE`。
- 网关只在 `AI_GATEWAY_MODEL_ADAPTERS_FILE` 非空时调用 `OpenModelAdapters`。[网关配置加载](../../../apps/ai-gateway/internal/config/config.go)
- `nil` 存储在处理函数中返回 503。[网关模型适配接口](../../../apps/ai-gateway/internal/httpapi/model_adapters.go)
- 控制面把网关的非 200 响应统一转成 503。[控制面模型适配代理](../../../apps/control-plane/internal/httpapi/model_adapters.go)
- 云端 Compose 设置了该变量并挂载命名卷，本地脚本没有。[云端 compose.yaml](../../../deploy/cloud/compose.yaml)
- 在 `deploy/local` 全目录检索 `MODEL_ADAPTER` 无任何命中。

## 影响

前端在 `models.status === 'error'` 时改用模型运营接口兜底，因此「模型映射」页签仍能显示已发布映射，页面其余部分可用；受影响的是「模型适配」区块显示错误状态，本地无法管理网关侧模型适配。[PortalConsole.tsx](../../../apps/shell/src/portal/PortalConsole.tsx)

## 未决问题

- 旧 API 容器 `deos-local-dev-api-df03518` 已不存在，无法判断它原本是否设置了该变量，因此不能确定是「本地从未配置」还是「接管时丢失」。接管脚本只复制 `runtime.env`、`gateway.json`、`official-models.json`、`model-operator-id`。[compose-adopt.ps1](../../../deploy/local/compose-adopt.ps1) · [compose-adopt-api.py](../../../deploy/local/compose-adopt-api.py)
- 修复应落在哪一层尚未决定：启动脚本 [compose-api.sh](../../../deploy/local/compose-api.sh)（对已有环境立即生效）、[compose.yaml](../../../deploy/local/compose.yaml) 的 `api` 环境变量，或接管脚本（只影响新接管的环境）。
- 适配器文件的存放位置需满足：位于持久卷 `qiyao-local-dev-api-state` 内、网关进程可读写、重建二进制后不被覆盖。
- 是否需要把该配置同步写入 `docs/development.md` 的本地开发说明，待定。

## 验证方式

修复后按下列顺序核对，全部通过才算完成：

1. 网关进程环境变量中出现 `AI_GATEWAY_MODEL_ADAPTERS_FILE`，且文件所在目录可写。
2. `GET /v1/model-adapters`（带登录令牌）返回 200，响应含 `providers` 与 `models`。
3. 浏览器打开 `/console/models`，「模型适配」区块不再显示错误状态，控制台无 503。
4. 重启 Compose 栈后再次执行第 2、3 步，确认配置持久。
5. 本地重建 Go 运行时后再次执行第 2、3 步，确认文件未被覆盖。

## 备注

- 排查时在 `.claude/tmp` 建的临时脚本和截图（`probe-range.mjs`、`billing-summary-contract.mjs`、`verify-usage.mjs`、`verify.mjs` 等）不是交付物，可随时删除。
- 同一环境下已修复的另一个问题（使用统计页 Token 数显示 `NaN`）根因是本地二进制早于 `096cd3d`，与本待办无关；重建 Go 运行时后已恢复正常。离线重建需设置 `DEOS_LOCAL_GO_MODULE_DOWNLOAD` 指向本机 Go 模块缓存，参见 [本地开发一键启动](../../development.md#本地开发一键启动)。

## 修复记录（2026-12-06）

- 基线为本地 `main@3b117d7`，分支 `fix/local-model-adapters`。修复层选择 Compose 声明式配置，对新建和已有环境都生效。
- 修复落在 [compose.yaml](../../../deploy/local/compose.yaml) 的 `api` 环境变量：`AI_GATEWAY_MODEL_ADAPTERS_FILE=/local-state/runtime/config/model-adapters.json`。文件位于现有持久卷 `qiyao-local-dev-api-state` 的 `runtime/config` 目录，网关进程可写；重建脚本只替换同卷的 `runtime/bin`，不会覆盖它。
- 环境为 Windows 11、Docker Desktop 的 `qiyao-local-dev` 三层 Compose（Web、控制面与网关、PostgreSQL、Linux 节点、巡星工作器、API 转发、供应商出口），演示账号 `demo@deos.local`。
- 通过：重建 `api` 后 7 项服务 healthy；网关进程环境变量包含该路径，目录可写；网关内部接口与控制面 `GET /v1/model-adapters`（登录后）均返回 200，响应含 `providers` 与 `models`；`/console/models` 的「模型适配」区块展开后显示正常空状态，控制台无 503。整组停止后 `up -d --wait` 重启复验，接口仍为 200。
- 未验证：未执行 Go 运行时重建；本地采纳的网关配置未启用 OpenAI 兼容上游，因此「模型适配」为空状态，保存适配器未实测。
- 文档：本地持久化说明已补充到 [本地开发一键启动](../../development.md#本地开发一键启动)。
