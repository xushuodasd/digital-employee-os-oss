# 系统架构

本文件是可维护的架构总览。图使用 Mermaid 源码，随代码评审；跨模块的设计取舍记录在 [架构决策记录](adr/README.md)。

## 组件与边界

| 组件 | 代码入口 | 职责 | 运行形态 |
| --- | --- | --- | --- |
| WebOS Shell | [apps/shell](../apps/shell) | 桌面、窗口、应用注册表、会话与权限门禁、数字员工工作台 | 浏览器静态资源；开发时由 Vite 提供 |
| 控制面 | [apps/control-plane](../apps/control-plane) | 模块化单体的 HTTP API、租户与权限、数字员工运行与调度、工作区编排、计费与审计 | Go 服务；生产由 `control-plane`、`cloud-agent-worker` 与可选的 `qiyao-worker` 组成 |
| AI 网关 | [apps/ai-gateway](../apps/ai-gateway) | OpenAI 兼容接口、官方渠道路由、重试与熔断、内容安全、计量 | 独立 Go 服务 |
| 节点运行时 | [apps/node-agent](../apps/node-agent)、agentd | 工作区启停、进程或 nerdctl/containerd 后端、cgroup 限额、持久卷 | Linux 节点上的常驻代理与租户守护进程 |
| 数据库 | [migrations](../apps/control-plane/migrations) | 共享库 + RLS 多租户、账户、员工运行、计费与审计 | PostgreSQL |
| API 契约 | [packages/contracts/openapi](../packages/contracts/openapi) | 与控制面同步的版本化 OpenAPI，七曜桌面共用 | 仓库内契约与兼容检查 |
| 部署 | [deploy](../deploy) | 本地 compose、生产 compose、Caddy、主机发布脚本 | 容器与主机脚本 |

### 控制面代码结构

控制面是模块化单体，内部按业务域收敛依赖：

- 存储契约：[store.go](../apps/control-plane/internal/store/store.go) 的 `Store` 由 [domains.go](../apps/control-plane/internal/store/domains.go) 中 22 个域接口组合而成（账号、应用市场、审计、招投标、商机、审批、演示文稿、Copilot、计费、汇报、员工、员工运行、桌面任务、桌面回调、WorkBuddy、浏览器、工作区、个人应用、确认、通知、协作室、工作区 AI 密钥），`Memory` 与 `Postgres` 在编译期断言满足完整契约。后台执行器只声明自己使用的窄接口，例如员工执行器依赖 `EmployeeRunStore`。
- HTTP 处理器：[modules.go](../apps/control-plane/internal/httpapi/modules.go) 按产品模块拆为 auth、app、workspace、desktop、governance、employee、billing 七组，根 `Handlers` 只保留租户鉴权、权限校验、错误映射、健康检查与模块初始化等跨模块能力；模块专属依赖随模块结构保存。
- 拆分由 `handler_modules_test.go` 与 `domains_test.go` 冻结：新增处理器方法必须落到对应模块，新增存储方法必须加入对应域接口。处理器响应由真实栈 E2E 按 `control-plane.v1.yaml` 校验。

```mermaid
flowchart LR
  subgraph Client["客户端"]
    Web["WebOS Shell<br/>apps/shell"]
    Desktop["七曜桌面<br/>qiyao-desktop 仓库"]
  end

  subgraph Control["控制面"]
    API["HTTP API /v1<br/>鉴权 · 租户 · 权限"]
    Runner["员工运行与调度<br/>cloud-agent-worker"]
    Store["Postgres<br/>共享库 + RLS"]
  end

  Gateway["AI 网关<br/>apps/ai-gateway"]
  Upstream["官方模型渠道"]

  subgraph Linux["Linux 工作区节点"]
    NodeAgent["node-agent"]
    Agentd["agentd"]
    Volume["工作区容器 + 持久卷"]
  end

  Web -->|"HTTPS /v1 + JWT"| API
  Desktop -->|"版本化 OpenAPI"| API
  API --> Store
  Runner --> Store
  Runner -->|"/v1/chat/completions"| Gateway
  Gateway --> Upstream
  API -->|"工作区启停与终端"| NodeAgent
  NodeAgent --> Agentd
  Agentd --> Volume
```

## 关键数据流

### 登录与租户边界

Shell 调用 `POST /v1/auth/login` 取得 JWT，后续请求携带 `Authorization: Bearer <token>`。页面打开期间，Shell 在访问令牌到期前用同源网页会话调用 `POST /v1/auth/browser/restore`。切回页面时也检查有效期。续签只接纳同一用户和组织的令牌。网页会话失效时，Shell 返回登录页。控制面从令牌解析组织与用户，所有查询按租户过滤，数据库再用 RLS 约束访问。前端核对组织、用户和令牌，避免把旧账号响应写入当前会话。

### 桌面任务恢复与操作确认

控制面先持久化桌面任务，再由执行协程运行。服务重启会中断协程。配置调度数据库连接时，控制面在启动时及随后每分钟检查中断任务。任务租约到期，或无租约且创建已超过 30 分钟时，会转为失败。有效租约优先于任务年龄，以保留其他实例仍在执行的任务。

默认部署也会在读取详情、列表及幂等重放结果时，按相同条件回收当前租户、当前用户的任务。调用方可以根据失败状态决定是否重新提交，避免自动重放工具操作产生重复副作用。

任务进入 `awaiting_confirmation` 时，存储层在同一次提交中写入任务状态和待决定的确认单。在 PostgreSQL 中两者共享一个事务，确认单写入失败会回滚状态变更。用户仍通过已有的批准和拒绝接口处理确认单。

### 巡星对话与工作区技能

巡星工作器按当前账号的官方模型目录选择协议，并在一次运行内固定模型。支持原生工具的模型由工作器内的 Node.js 子进程运行七曜桌面端的 Pi 引擎，负责组织模型回合、传递工具结果和整理上下文。子进程通过标准输入和输出请求模型与工具，官方网关身份、计费、租约、工作区授权和工具记录由 Go 工作器处理。模型生成的普通正文和工作区文件内容均不能直接触发执行。只提供聊天能力的模型使用 JSON 动作访问同一组技能。

控制面和工作器使用同一 `DEOS_CLOUD_AGENT_ENABLED` 开关。开启计划接口后，普通会话可按用户要求调用只读工具 `list_plans_and_runs`。工作器从运行记录绑定租户、个人工作区和所有者，调用 WebOS 计划与运行列表，向模型返回计划时间和最近八次执行的状态。查询成功后，工作器写入固定的工具回执，Shell 据此提供按需打开管理视图的入口。计划修改仍通过现有 WebOS 接口提交。

个人应用制作复用既有构建队列、候选版本及预览流程。普通会话有可续改的关联项目时，工作器向模型提供无参数工具 `revise_personal_app`。平台用已入队的父子回合、租户、工作区和所有者定位原项目，写入原制作会话并返回进度入口。首次普通会话制作成功后可自动私人发布，明确要求仅预览的请求保留草稿。桌面按应用 ID 展示已发布项目，启动时检查当前发布指针。新会话可按名称定位本租户、所有者和工作区的正式版；已有制作关联的会话还支持管理候选。工作器根据本轮用户消息校验操作和版本，数据库将发布动作与可信回执写在同一事务中。桌面从回执打开相应的正式版或预览。删除请求只生成待确认的应用引用。Shell 从当前所有者的目录核实目标，由桌面和巡星共用的确认框展示数据范围；用户确认后，Shell 使用当前账号调用个人应用删除接口。向原制作会话发送消息时，控制面按会话绑定的应用与项目入队，并记录当时的发布版本，候选保存时再检查该版本。已有记录型应用的网页改版可在同一构建中选择 Linux 程序候选。该候选复用应用标识和同一模型调用序列，源码与正式版、平台记录存储隔离。个人工作区的 AI 引擎开关控制制作任务的运行位置。[巡星运行手册](runbooks/xunxing-dialog.md) · [个人应用](qiyao-xunxing-personal-apps.md)

### 数字员工运行

```mermaid
sequenceDiagram
  participant U as WebOS 用户
  participant CP as 控制面
  participant DB as Postgres
  participant GW as AI 网关
  participant M as 模型渠道

  U->>CP: POST /v1/orgs/{orgId}/employees/{id}/run
  CP->>DB: 写入运行记录（queued）
  CP-->>U: 202 Accepted
  CP->>GW: /v1/chat/completions（携带用户令牌）
  GW->>M: 路由到模型渠道
  M-->>GW: 输出与 usage
  GW-->>CP: 输出、token 与成本
  CP->>DB: 更新运行记录（succeeded / failed）
  U->>CP: GET .../employees/{id}/runs
  CP-->>U: 运行记录与结果
```

手动运行与定时运行写入同一套运行记录；前端轮询列表并在页面不可见时暂停。运行失败保留错误信息，成功记录 token 与成本，便于汇总和计费核对。

### 工作区生命周期

桌面任务成功结束或确认通过后，桌面处理器把任务交给工作区的[任务产物写入器](../apps/control-plane/internal/workspace/task_artifacts.go)。写入器按任务的组织和所有者定位个人工作区，取得持久卷并写入 `tasks/<taskId>/output.txt`。写入文件不要求启动工作区。

Shell 通过控制面发起启停，控制面把期望状态交给 `node-agent`，由 `agentd` 在进程或 nerdctl/containerd 后端中运行工作负载。启停和重试保持工作区、工作负载与持久卷标识稳定，数据不因重启丢失。

发布候选在隔离的 Linux 节点上用同批 services 和 workspace 镜像验证该链路。验收从运行中的容器写文件，通过控制面停止工作区并读取文件，然后再次启动并核对容器挂载的卷内容。[生产候选镜像演练](../deploy/cloud/GITHUB-DEPLOYMENT.md#候选镜像演练)

## 安全与数据边界

- 多租户共用数据库，查询按组织过滤，并由 RLS 提供第二道隔离；迁移使用管理角色，业务服务使用受限的 `deos_app` 角色。应用连接启动时校验角色不是超级用户、无 `BYPASSRLS` 且不拥有租户关键表。
- 审计与计费账本对应用角色为追加式：只允许 INSERT/SELECT，禁止 UPDATE/DELETE。
- 节点接口要求 `orgId` 非空并按组织校验；工作负载列表与操作不接受空租户通配，缺失时返回 400 `ORG_REQUIRED`。
- 角色与权限由控制面统一判定；前端只做展示层门禁，最终授权以接口返回为准。
- 凭据通过受管凭据存储或部署环境注入，不进入仓库、日志与运行记录。生产 Web 入口由 Caddy 下发 CSP，限制脚本来源与嵌入；内部服务令牌支持按 AI 网关和节点边界拆分，并可在 `DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS=1` 时失败关闭——边界令牌缺失、彼此相同或等于共享 `INTERNAL_API_TOKEN` 即拒绝启动，默认保留回退行为。
- 高风险操作走审批与审计；审计记录按租户形成哈希链，可校验链头。
- 桌面与 OS 共用版本化 OpenAPI；接口变更同时核对契约、桌面消费行为和兼容性。

## 部署拓扑

- 生产：Postgres、迁移任务、控制面、AI 网关、巡星 worker、云 Agent worker 与 Web 静态站点由 [生产 compose](../deploy/cloud/compose.production.yaml) 编排，Caddy 提供 HTTPS；`node-agent` 运行在独立的 Linux 工作区节点。
- 本地：优先使用 [本地 compose](../deploy/local/compose.yaml)；不具备 Docker 完整拉取条件时，可用本机 Postgres、原生控制面、模拟模型网关和 Vite 组合验证。具体命令见[本地开发一键启动](development.md#本地开发一键启动)。

## 维护规则

- 新增或删除服务、改变跨仓接口、数据流、鉴权边界或部署拓扑时，在同一个 PR 更新本文件。
- 架构图只保留 Mermaid 源码，不提交导出的 PNG/SVG；需要演示图时临时导出，不进入仓库。
- 可逆的实现选择写在代码和 PR 里；不可逆或影响多团队的决策新增 ADR，并在上表补充入口。
