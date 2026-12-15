# 每用户 AI 引擎（工作区内置运行时）设计

- 日期：2026-12-06
- 状态：待确认
- 基线：本地 `main@5f0bc8b`（另有本次未提交的一键启动改动）
- 关联：[开发约定](../../../AGENTS.md)、[云端 Agent 引擎设计](../../qiyao-cloud-agent-engine-design.md)、[巡星个人应用](../../qiyao-xunxing-personal-apps.md)、[真实 Linux 工作区验收](../../runbooks/linux-workspace-local-acceptance.md)

## 意图

产品形态是 7×24 的 WebOS：每个用户有自己的工作区容器和持久卷。AI 引擎应当跟着用户走，而不是全平台共用一个进程。

当前实现中，七曜AI引擎是巡星工作器里的子进程：一个开关控制整台工作器，所有用户的构建任务都在同一个进程里排队执行。20 个用户里 10 个需要引擎时，目标是这 10 个用户各自在自己的工作区容器内执行，另外 10 个不承担任何引擎资源。

## 目标

1. 启用引擎的个人工作区，构建类任务在该用户自己的工作区容器内执行。
2. 工作区级开关，默认关闭；工作区所有者（团队工作区为所有者角色）可以开关。
3. 复用现有工具回调、模型路由、点数结算、租户隔离与审计。
4. 同一工作区同一时刻最多执行一个引擎任务，第二个请求可重试失败。
5. 启用引擎的工作区默认空闲休眠；任务到来时唤醒后执行，唤醒期间任务等待并可重试。
6. 不改变现有对话、桌面、程序预览和发布行为；旧部署保持兼容。

## 非目标

- 不做每人常驻引擎容器或引擎守护进程。引擎进程仍按任务启动、任务结束退出。
- 不做跨节点调度、引擎迁移和容量预测。
- 不改变模型路由、点数结算和供应商配置。
- 定时简报沿用现有执行器，不接入本引擎。
- P1 不支持团队工作区启用引擎：工作器目前只为个人工作区构建。
- P1 不做失败任务自动重排，采用带可重试错误码的失败结果。
- 不提供通用的“在容器里执行任意命令”接口。

## 已考虑方案

1. **每人一个独立常驻引擎容器**：隔离最彻底，可独立限额；但 20 个启用用户就多 20 个常驻容器，需要新的创建/回收/状态编排，空闲成本高。排除。
2. **每次任务临时起引擎容器**：隔离强、无空闲成本，符合云端 Agent 引擎设计的长期方向；但每次任务有容器冷启动，且不是“每人一个引擎”的形态。排除。
3. **选定：工作区容器内置 node，任务时在用户自己的容器内执行**。工作区本来就是每人一个、24h 在线、带持久卷；复用其生命周期、卷和隔离，新增编排最少。代价是工作区镜像变大、引擎与终端共用该用户的容器资源。

## 现状

- **引擎**：[qiyaoengine](../../../apps/control-plane/internal/cloudagent/qiyaoengine/engine.go) 把桌面 Pi 循环作为子进程运行，要求 PATH 里有 `node`；输入输出是逐行 JSON，模型与工具回调都由调用方（工作器）提供，引擎本身没有凭据。
- **工作器**：[dialog worker](../../../apps/control-plane/internal/cloudagent/dialog/worker.go) 按节点领取对话和个人应用构建任务，任务带 `OrgID`/`OwnerID`/`WorkspaceID`/`RunID`；`Directory.GetWorkspace` 在每次运行前复核归属。
- **工作区**：每人一个 workload 和持久卷，`domain.Workspace` 带 `WorkloadID`、`VolumeID`；[reconcile](../../../apps/control-plane/internal/workspace/reconcile.go) 负责启动、休眠和网络策略。
- **节点**：node-agent 已有工作区 PTY（`OpenShell`，通过 `nerdctl exec -i -t` 进入容器）、卷文件读写和 workload 生命周期接口；没有非交互的流式 exec 接口。
- **开关先例**：`workspaces` 表的运行时策略列（`web_access_enabled` 等）、`GET/PUT /v1/orgs/{orgId}/workspaces/{workspaceId}/runtime-policy`、[WorkspaceRuntimePolicySettings.tsx](../../../apps/shell/src/shell/WorkspaceRuntimePolicySettings.tsx) 已形成完整模式，可直接扩展。
- **部署形态**：本地 compose 用 `compose-qiyao-ai-engine.yaml` 给工作器镜像加 node；`deploy/cloud` 的生产 services 镜像不含 node，引擎开关未启用。

## 设计

分层保持“轻控制面、执行下沉”：控制面只负责身份、开关、队列、调度、模型网关计费、审计和卷文件接口；执行发生在用户自己的工作区容器内。前端页面关闭不影响任务排队和执行。

### 1. 工作区开关

- 迁移 `0066_workspace_ai_engine.sql`：`ALTER TABLE workspaces ADD COLUMN ai_engine_enabled boolean NOT NULL DEFAULT false`。
- [workspace.RuntimePolicy](../../../apps/control-plane/internal/workspace/idle.go) 增加 `AIEngineEnabled bool`；`workspaceRuntimePolicyColumns` 和 scanner 同步。
- 沿用现有运行时策略接口，请求/响应增加 `aiEngineEnabled`。开关变更写审计，动作沿用 `workspace.runtime_policy.update`，payload 带新值。
- 仅工作区所有者（团队为所有者角色）可改；其他成员只读。
- Web 端在 `WorkspaceRuntimePolicySettings` 增加“AI 引擎”开关，文案说明“启用后，巡星的个人应用构建在你自己的工作区容器中执行”。
- 部署级开关 `DEOS_QIYAO_AI_ENGINE_MODE`：
  - `workspace`：按用户的执行路径。新部署和本地完整叠加配置使用该值。
  - `worker`：现状，共享工作器进程。
  - `off`：完全关闭。
  - 未设置时按兼容规则推导：`DEOS_QIYAO_AI_ENGINE_ENABLED=true` 为 `worker`，否则为 `off`。
- 工作区开关只在 `workspace` 模式下可编辑；其他模式策略视图返回 `aiEngineAvailable=false`，开关只读并保持 false。
- 团队工作区的策略视图不展示该开关；P1 仅个人工作区生效。

### 2. 执行路径（`workspace` 模式）

个人应用构建运行前，工作器依次执行：

1. 现有归属、租约、pilot 校验。
2. `GetWorkspace`，检查 `ai_engine_enabled`。未启用时任务失败，消息为“请先在工作区设置中启用 AI 引擎”。
3. 取 `WorkloadID`。通过现有 `ActivityStore` 获取 `ActivityTask` 租约：工作区空闲休眠或停止时由同一路径唤醒，沿用 generation fencing 和网络策略；运行期间续租，结束后释放，空闲回收不会在构建途中停止容器。唤醒预算默认 20 秒，超时返回可重试的“工作区未就绪”，任务留在队列中，不丢弃。
4. 通过 node-agent 会话提交引擎源码。节点以 root 写入 `/run/deos-engine/<runID>.cjs`（0444、根用户所有，不在用户可写卷内），再以 65532 启动进程；工作区所有者无法替换该文件。工作区 profile 为 `/run/deos-engine` 挂载 root-only tmpfs（`mode=0711`），因为工作区根文件系统是只读的。
5. 打开执行流，发送初始消息，复用现有逐行 JSON 交换逻辑。
6. 任务结束（成功、失败、超时、断连）后删除 entry 文件；进程由节点侧终止。

引擎进程固定为：

```
node --permission --allow-fs-read=<entry> <entry>
```

工作目录 `/workspace`，用户 `65532:65532`，不注入凭据。模型和工具回调仍由工作器执行，权限与计费不变。

#### 生命周期：休眠 + 唤醒

- 启用引擎不会让容器常驻。工作区沿用现有空闲休眠策略，空闲后停止或休眠以节省内存。
- 任务到来时先唤醒工作区，再执行；唤醒延迟（秒级）计入任务等待，不设“24 小时常驻进程”。
- 定时类任务在计划触发时由调度方提前唤醒；唤醒失败按可重试处理，不把任务标记为成功。
- 关闭引擎开关不会影响工作区自身生命周期；关闭后不再接受新的引擎任务。
- “24 小时服务”由持久化队列、调度和磁盘上的工作区卷保证：用户关掉前端，任务仍会排队并在用户容器内执行。

### 3. node-agent 执行接口

- 新增 `POST /v1/workloads/{id}/ai-engine`，WebSocket。二进制帧承载 stdin/stdout，文本帧承载 `exit` 和控制信息。
- 请求携带引擎源码和本次运行预算，不接受任意 argv。节点以 root 写入 `/run/deos-engine/<runID>.cjs`（0444），结束删除；服务端校验 workload 归属和运行状态。
- 固定用 `nerdctl exec -i -u 65532:65532 -w /workspace ... node --permission --allow-fs-read=<entry> <entry>` 启动，不使用 PTY，避免回显和换行改写。
- 连接断开或预算到期即终止进程；读取上限沿用引擎的 4MB 单消息上限。预算由工作器按任务剩余租约计算并随请求传入。
- 明确错误码：工作区未运行、entry 非法、引擎运行时缺失。
- 保留现有 PTY 和卷接口不变。

### 4. 工作区镜像

- `deploy/images/linux-workspace.Dockerfile` 从 `node:24-alpine` 复制 `/usr/local/bin/node` 到最终镜像（musl 兼容），固定版本与 digest。
- 同步更新节点制品、本地 compose 和真实工作区验收手册。
- 未更新镜像的节点在 `workspace` 模式下返回 `AI_ENGINE_UNAVAILABLE`，不回退到共享进程。

### 5. 并发与租约

- 同一工作区同时只跑一个引擎任务。存储层新增 `AcquireWorkspaceEngineLock(ctx, orgID, workspaceID)`，基于 PostgreSQL 会话级 advisory lock，连接关闭自动释放。
- 运行期间持有 `ActivityTask` 租约并续租，空闲回收不会停掉正在构建的容器；锁保证单任务，租约保证容器在线，两者结束一并释放。
- 拿不到锁的请求返回可重试失败，并记录任务结果。
- 锁的持有范围覆盖一次引擎运行，不跨任务缓存。

### 6. 失败与兼容

- `mode=worker` 与现有行为完全一致，作为默认值保证升级安全。
- `mode=workspace` 下所有不可用情况都返回明确错误，不静默回退。
- 引擎执行失败沿用现有任务失败语义和错误码；新增 `AI_ENGINE_DISABLED`、`AI_ENGINE_UNAVAILABLE`、`WORKSPACE_NOT_READY`。
- 锁竞争和工作区未就绪按可重试错误码返回失败结果，由用户重发；自动重排留到 P2。
- 工作区空闲休眠时由任务租约唤醒；引擎开关关闭时不发起唤醒，也不改变工作区自身状态。

### 7. 安全

- 引擎进程无凭据；文件读写经工作器工具回调，按任务重新校验归属。
- 节点侧只接受固定命令和 `.deos-engine/` 下的 entry，不暴露通用命令执行。
- 引擎源码经节点会话写入容器内 `/run/deos-engine/`（root 所有、0444），不经用户可写卷，工作区内的 shell 无法替换；运行后删除。
- 日志不记录 prompt、模型输出或文件内容。
- 开关变更审计；跨组织访问由现有 `orgId` 校验拒绝。

### 8. 观测

- 工作器日志记录模式、组织、工作区、运行标识和结果，不记录内容。
- 节点日志记录 exec 开始、退出码和时长。
- 验收记录按 [AGENTS.md](../../../AGENTS.md) 写明日期、提交、环境、通过项和待验项。

## 影响面

- `apps/control-plane`：`qiyaoengine` 运行器抽象、dialog worker 执行路径、nodeagent 客户端、store、迁移、HTTP 策略接口、OpenAPI。
- `apps/node-agent`：runtime exec 会话、HTTP 路由与测试。
- `apps/shell`：运行时策略设置里的开关与文案。
- `deploy`：工作区镜像、本地 compose 叠加配置、节点制品说明。
- `docs`：任务索引、工作区验收手册、OpenAPI 说明。

## 验收

1. 两个用户 A/B：A 启用、B 未启用。A 的构建在 A 的工作区容器内执行（节点侧可看到进程）；B 的构建明确失败并提示开启。
2. A 关闭开关后构建被拒绝；重新开启后恢复。
3. 任务结束后引擎进程退出；工作区容器重启后仍能执行。
4. 工作区空闲休眠后发起构建，任务唤醒容器后成功执行；唤醒超时按可重试失败处理。
5. 同一用户并发两个构建，只有一个执行，另一个可重试失败。
6. 未更新镜像的节点在 `workspace` 模式下返回 `AI_ENGINE_UNAVAILABLE`。
7. `worker` 模式的既有回归不变。
8. 单元测试、PostgreSQL 隔离测试和真实 Linux 工作区验收通过。
9. 工作区所有者无法在运行前后替换引擎源码；团队工作区不出现该开关。

## 分阶段

- **P1（本文）**：工作区开关、镜像内置 node、node-agent 执行接口、工作器按用户执行、并发锁、验收。
- **P2**：失败任务自动重排、节点能力上报（`NodeInfo.aiEngine`）、团队工作区接入，以及定时任务和云端 Agent 统一走用户工作区执行。
- **P3**：用户级配额、引擎进程独立限额和用量观测。

## 留待计划的细节

- WebSocket 帧格式与错误码命名。
- 迁移编号（0066）与 OpenAPI 版本号。
- 开关的 UI 文案和位置。
- 工作区镜像的 node 版本与 digest 固定方式。
