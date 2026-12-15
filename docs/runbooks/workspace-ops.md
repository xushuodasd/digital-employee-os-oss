# Linux 工作区运营信号与告警

本手册对应 [容量与封闭试点清单](../linux-workspace-capacity-checklist.md) 的监控与告警项，适用于单控制面、单 PostgreSQL、单 node-agent 的封闭试点。它列出每类信号的现有来源、建议阈值、当前埋点缺口和处置步骤。阈值是首轮建议值，应结合[容量实测记录](../linux-workspace-capacity-checklist.md#本地容量实测记录2026-12-01)调整。

示例命令以本地实例 `ws-capacity-1` 为例：Web 17375、API 17381、节点 17383、数据库 17579，节点容器 `deos-formal-node-ws-capacity-1`。生产环境替换为对应主机、容器名和受管日志/指标后端。命令只读取指标，不写数据；节点内部令牌从受管环境读取，不写入仓库或告警正文。

## 1. 指标来源

| 信号 | 现有来源 | 采集方式 | 粒度 |
| --- | --- | --- | --- |
| 节点容量与工作负载状态 | node-agent `GET /v1/node` | `X-Deos-Internal-Token` 请求；`capacity` 与 `usage`（workloads/starting/running/stopped/oom/restarts 等） | 节点 |
| 冷启统计与单工作负载 | node-agent `GET /v1/metrics` | 同上；`coldStart{p50Ms,p95Ms,maxMs}` 与 `workloads[]{status,rssBytes,coldStartMs,ready}` | 节点 / 工作负载 |
| 工作区期望/观测状态 | PostgreSQL `workspaces` | `desired_state`、`observed_state`、`generation`/`observed_generation`、`last_error`、`lease_owner`、`lease_until` | 工作区 |
| 工作区启停审计 | PostgreSQL 审计表 | 当前只有终端与 Web 会话审计（`terminal.open`、`terminal.close`、`workspace.web_session.create`）；启停未落审计 | 事件 |
| 租约过期回收 | PostgreSQL `desktop_tasks`、`workbuddy_tasks`、`daily_brief_runs`、`task_confirmations` | `status` 与 `lease_until` 查询；`workspaces.lease_until` 列已建但协调器尚未使用 | 任务 / 定时任务 |
| 终端拒绝 | 控制面 HTTP 响应（401/403/409/503） | 目前只有访问日志中的状态码，无结构化计数或审计 | 请求 |
| 通知失败与确认过期 | `user_notifications`、`task_confirmations` | 写入失败仅体现在 5xx 与日志；过期确认可按 `status='expired'` 查询 | 事件 |
| 磁盘与 inode | 节点文件系统 | `docker exec <node> df -P /var/lib/deos`、`df -i` | 节点 |
| 工作区内存/CPU/swap/OOM | cgroup v2 | `nerdctl exec` 读取 `memory.current`、`memory.peak`、`memory.events`、`memory.swap.current`、`cpu.stat` | 工作负载 |
| 实例容器资源 | Docker Desktop / 主机 | `docker stats --no-stream`（web/api/node/db）、`docker info` | 实例 |

节点接口的令牌只从受管凭据或部署环境注入。查询控制面数据库时使用只读监控角色或受管连接，不在仓库、工单或告警正文写连接串。

单个控制面进程按工作区串行调用节点启停。每次观测更新均核对工作区当前代次。过期结果返回最新记录，不改写状态、资源标识、错误和更新时间。若请求中断或节点暂不可用导致代次持续落后，待节点恢复后重试最近一次启停意图。交错启停、工作负载与卷标识、持久文件内容按[真实 Linux 工作区验收](linux-workspace-local-acceptance.md)复核。

## 2. 查询与采样示例

```bash
# 节点状态与容量（令牌从受管环境读取）
curl -s -H "X-Deos-Internal-Token: $DEOS_NODE_TOKEN" http://127.0.0.1:17383/v1/node
curl -s -H "X-Deos-Internal-Token: $DEOS_NODE_TOKEN" http://127.0.0.1:17383/v1/metrics

# 节点磁盘与 inode
docker exec deos-formal-node-ws-capacity-1 sh -c 'df -P /var/lib/deos; df -i /var/lib/deos'

# 工作区状态分布、错误与代次落后
docker exec deos-formal-db-ws-capacity-1 psql -X -U deos -d deos -c \
  "SELECT desired_state, observed_state, count(*) FROM workspaces GROUP BY 1,2 ORDER BY 1,2;"
docker exec deos-formal-db-ws-capacity-1 psql -X -U deos -d deos -c \
  "SELECT id, org_id, left(last_error,120) AS err, updated_at FROM workspaces WHERE observed_state='error' ORDER BY updated_at DESC LIMIT 10;"
docker exec deos-formal-db-ws-capacity-1 psql -X -U deos -d deos -c \
  "SELECT count(*) AS lagging FROM workspaces WHERE desired_state='running' AND observed_generation < generation;"

# 租约未回收与确认过期
docker exec deos-formal-db-ws-capacity-1 psql -X -U deos -d deos -c \
  "SELECT count(*) AS stale_desktop FROM desktop_tasks WHERE status IN ('queued','running') AND lease_until IS NOT NULL AND lease_until < now();"
docker exec deos-formal-db-ws-capacity-1 psql -X -U deos -d deos -c \
  "SELECT count(*) AS stale_workbuddy FROM workbuddy_tasks WHERE status='running' AND lease_until IS NOT NULL AND lease_until < now();"
docker exec deos-formal-db-ws-capacity-1 psql -X -U deos -d deos -c \
  "SELECT count(*) AS expired_confirmations FROM task_confirmations WHERE status='expired' AND created_at > now() - interval '1 hour';"

# 单个工作区的 cgroup 指标（workloadId 来自 /v1/metrics 或工作区详情）
docker exec deos-formal-node-ws-capacity-1 /opt/nerdctl/nerdctl exec deos-<workloadId> sh -c \
  'cat /sys/fs/cgroup/memory.current /sys/fs/cgroup/memory.peak; cat /sys/fs/cgroup/memory.events; cat /sys/fs/cgroup/memory.swap.current; grep -E "^(nr_throttled|throttled_usec) " /sys/fs/cgroup/cpu.stat'
```

`scripts/workspace-capacity.mjs` 按同样的来源采集采样值并保留原始 JSON，可作为容量复核和告警阈值标定的输入。

## 3. 建议阈值（首轮）

按 15 分钟窗口评估，除非另注。

| 告警 | 条件 | 级别 | 处置 |
| --- | --- | --- | --- |
| 节点磁盘高 | `/var/lib/deos` 使用率 ≥ 75% 持续 15 分钟 | 警告 | 清理已停止工作区快照、扩容前暂停新工作区准入 |
| 节点磁盘满 | 使用率 ≥ 85% 或可用 < 5 GiB | 严重 | 停止新工作区启动，按备份手册清理 |
| inode 高 | 使用率 ≥ 70% 持续 15 分钟 | 警告 | 排查小文件与临时目录 |
| inode 满 | 使用率 ≥ 85% | 严重 | 同磁盘满处置 |
| 工作区启动失败 | `observed_state='error'` 占 `desired_state='running'` 的比例 > 5% | 严重 | 查 `last_error`、节点 `/v1/node`、容器事件；必要时停止新启动 |
| 冷启变慢 | 节点 `coldStart.p95Ms` > 3000 持续 15 分钟 | 警告 | 对比容量记录，检查节点 CPU/内存与镜像拉取 |
| 协调代次落后 | `observed_generation < generation` 且持续 > 5 分钟 | 警告 | 查发起启停的控制面请求日志和节点连通性，恢复后重试 |
| 租约未回收 | `desktop_tasks`/`workbuddy_tasks` 过期租约 > 3 个，或每小时新增回收 > 3 次 | 警告 | 检查 worker 存活、数据库锁与任务重试 |
| 确认过期 | 每小时 `task_confirmations.status='expired'` > 10 | 警告 | 通知延迟或审批人不足；核对通知送达 |
| 终端拒绝 | 每分钟 401/403/409 类拒绝 > 20 持续 5 分钟 | 警告 | 检查 Origin、票据过期、跨租户访问；> 100/分钟按安全事件处理 |
| 通知失败 | 通知写入 5xx > 0 持续 5 分钟 | 警告 | 查控制面日志与数据库写入；超过 5 次/5 分钟升级为严重 |
| 工作区内存 | `memory.peak` ≥ 容器上限的 80%（默认 128 MiB 中约 102 MiB） | 警告 | 降低并发或调整档位；接近上限时按 OOM 处理 |
| 工作区 OOM | `memory.events` 的 `oom_kill` 增加 | 严重 | 记录工作区与操作，复核档位；零全节点 OOM 是准入底线 |
| 节点内存余量 | 节点可用内存 < 总内存 20% | 警告 | 暂停新工作区启动；< 10% 升级为严重 |
| swap 使用 | 工作区或节点 swap > 0 持续 5 分钟 | 警告 | 降低并发，检查内存档位与泄漏 |

容量准入默认按“保留约 20% 内存余量、零全节点 OOM、P95 冷启 ≤ 3 秒”执行；超过并发上限时应排队或返回可重试状态，而不是让节点进入换页或 OOM。

## 4. 当前埋点缺口

以下为本次核查确认的缺口，不在本会话修改运行时代码：

1. **控制面无 `/metrics` 与计数器**。启动失败率、终端拒绝、通知写入失败都没有结构化计数，只能由数据库状态和 HTTP 访问日志近似。
2. **工作区启停未落审计**。`workspaces` 只有最终状态；失败次数和重试次数没有事件序列，无法直接计算失败率分母。
3. **终端拒绝未持久化**。`terminal.go` 对未授权、过期、代次不匹配等只返回错误码，没有审计或指标；无法按组织/原因统计。
4. **节点不暴露磁盘与 inode**。`/v1/node` 的 `capacity`/`usage` 只有 CPU、内存和工作负载数；磁盘/inode 需在主机侧采集。
5. **租约回收无计数**。任务和定时任务的过期租约只能查当前积压，无法直接得到回收频率。
6. **通知写入失败无表**。仅体现为请求 5xx 和日志，不能按账号统计失败。建议在通知写入路径增加失败计数与告警标签（不含正文和个人数据）。
7. **工作区 `lease_owner`/`lease_until` 列未使用**。协调器目前没有基于租约的认领/回收；如后续启用，应同时补过期回收计数。
8. **网络拒绝不可观测**。每工作区隔离网络的 `DROP` 没有计数；出站拒绝只能通过探针或 `iptables -v` 人工查看。

建议优先补齐第 1、3、4 项：控制面结构化计数器、终端拒绝审计（只记原因和标识，不记票据）、节点磁盘/inode 指标。它们直接对应封闭试点的准入信号。

## 5. 关闭开关与回退

| 能力 | 独立开关 | 当前状态 | 关闭后的行为 |
| --- | --- | --- | --- |
| 受控 Web 入口 | `WORKSPACE_WEB_ORIGIN` 置空（启动时读取） | 已有，2026-12-01 本地验证 | `/web-sessions` 返回 503 `WEB_ENTRY_DISABLED`；旧入口不可用；文件、终端和任务不受影响 |
| 终端 | `WORKSPACE_TERMINAL_ENABLED=false`（控制面启动时读取，默认开启） | 2026-12-02 独立实例验证 | 控制面拒绝创建和新 WebSocket 连接，返回 503 `TERMINAL_DISABLED`。文件 API 和已存在会话的关闭处理继续可用。 |
| 每工作区网络策略 | `WORKSPACE_NETWORK_MODE=shared` | 已有（回退到共享网桥） | 回退到旧共享网络，见[本地验收手册](linux-workspace-local-acceptance.md) |

Web 入口关闭的验证步骤（本地）：

1. 从实例运行目录的 `control.env` 移除 `WORKSPACE_WEB_ORIGIN`，用同一卷和同一节点重建 API 容器。
2. 调用 `POST /v1/orgs/{orgId}/workspaces/{workspaceId}/web-sessions`，应返回 503 `WEB_ENTRY_DISABLED`。
3. 用文件 API 读取工作区文件、创建终端会话，确认二者仍可用。
4. 恢复 `control.env` 并重建 API，确认新会话恢复。

在部署环境把 `WORKSPACE_TERMINAL_ENABLED` 设为 `false` 并重建控制面。进程退出时已有终端连接断开；节点状态和文件卷由节点端保留。使用有权限的工作区账号复核新会话返回 503，再通过文件窗口读取已保存的文件。恢复为 `true` 并重建控制面后，用户可以申请新的会话票据。节点 PTY 是受内部令牌保护的私网服务，仅允许控制面访问。

## 6. 本次核查结果（2026-12-01）

在实例 `ws-capacity-1`（Web 17375 / API 17381 / Node 17383 / DB 17579）上验证：

- 移除 `WORKSPACE_WEB_ORIGIN` 并重建 API 后，`POST …/web-sessions` 返回 503 `WEB_ENTRY_DISABLED`。
- 关闭前后同一旧入口（已兑换票据并持有 host-only Cookie）从 502（无后端服务，鉴权通过）变为 404，确认旧入口不可再用。
- 同一配置下文件列表返回 200，终端会话创建返回 201，任务接口不受影响。
- 恢复 `WORKSPACE_WEB_ORIGIN` 并重建 API 后，`POST …/web-sessions` 恢复 201。
- 2026-12-01 的终端基线：控制面没有配置开关，node-agent 也没有禁用 `/pty` 的入口，确认为缺口；未做关闭验证，避免修改运行时代码。
- 控制面计数器、终端拒绝审计、节点磁盘/inode 指标仍未提供，维持第 4 节的缺口清单。

## 7. 处置顺序

1. 先确认影响范围：节点 `/v1/node`、工作区状态分布、失败工作区的 `last_error`。
2. 内存或 OOM 告警：暂停新工作区启动，停止非关键运行工作区，保留卷；不要删除用户目录。
3. 磁盘或 inode 告警：按[备份与恢复](workspace-backup-restore.md)先确认最新可恢复点，再清理可丢弃的临时数据。
4. 终端拒绝突增：核对来源、账号与工作区，检查是否票据重放、跨租户或 Origin 异常；必要时关闭 Web 入口并停止对外暴露。
5. 通知失败：检查数据库写入和事件循环，确认确认单不会在无通知的情况下过期。
6. 任何回退操作都记录时间、实例、提交和受影响工作区，便于封闭试点复盘。

## 8. 工作区启动阶段 trace（可选，默认关闭）

需要定位工作区容器启动耗时构成时，可在 node-agent 环境变量中设置 `DEOS_NODE_WORKSPACE_START_TRACE=1` 后重建节点容器。该开关默认关闭，仅建议在受控节点或一次性验收环境中临时开启；关闭后 node-agent 不再输出此类日志，原有 `/v1/metrics` 冷启统计保持不变。

trace 只在容器引擎（nerdctl）的同步启动入口记录：开启开关后，普通工作区容器以及经同一入口直接启动的程序容器（`isolated-program`）各最多输出一条 JSON 日志；一次性浏览器快照和 `exec` 后端工作负载不记录。trace 在启动请求返回时结束，不包含异步就绪探测（HTTP health check），也不包含控制面发起启动、等待就绪或后续任务。

每次符合条件的启动最多输出一条 JSON 日志，`msg` 为 `workspace container start trace`，字段固定为：

| 字段 | 含义 |
| --- | --- |
| `lock_wait_ms` | 等待 node-agent 运行时管理器锁的时间 |
| `cni_ensure_ms` | 隔离网络 `Ensure` 耗时；未使用隔离网络或未执行时为 `-1` |
| `container_start_ms` | 容器后端 `Start`（nerdctl 创建并启动）耗时；未执行时为 `-1` |
| `total_ms` | 从进入启动请求（锁前）到启动请求返回的总耗时；不含控制面发起启动、异步就绪探测与后续任务 |
| `outcome` | 固定值：`started`、`rejected`、`cni_failed`、`start_failed` |

trace 不包含工作区/租户标识、镜像、挂载路径、命令或环境变量正文，只用于节点本地阶段耗时归因。需要跨请求聚合时，从节点日志中按 `msg` 过滤后对 `*_ms` 字段聚合；它不替代 `/v1/metrics` 的 P50/P95 冷启指标，也不改变启停、重试、网络或清理行为。

本地一次性实例使用现有 `deploy/local/formal-linux.ps1` 的 `-WorkspaceStartTrace` 开关，不要手工编辑生成的 `node.env`。在原 `Start` 命令上追加该开关，脚本会把 `DEOS_NODE_WORKSPACE_START_TRACE=1` 写入生成的 `node.env` 并据此创建节点容器；复测完成后先 `Stop`，再不带该开关执行 `Start`，让脚本重新生成 `node.env` 并重建节点容器，恢复默认关闭。

### 本地阶段报告（2026-12-05）

在本地自有实例上以 `-WorkspaceStartTrace` 开启 trace，按真实容器容量阶梯 1/2/4/8 并发各 3 轮复测，共 45 条波次记录。源码基线 `66f3f0a`，源码清单 SHA-256 `5ee6f3ca85f436efe5d7fc853159cc2d78536ff7f4291e904f990d1273190f48`；该 trace 分支已通过 Linux Go 测试。原始报告与清单不提交，采集方法与波次定义见[本地容量清单](../linux-workspace-capacity-checklist.md)。

| 并发 | 冷启 P95 (ms) |
| ---: | ---: |
| 1 | 572 |
| 2 | 1,065 |
| 4 | 2,211 |
| 8 | 4,306 |

- 45/45 模拟任务完成，45/45 512 KiB 上传成功；全档 0 OOM、0 启动错误。
- 8 并发 trace 阶段 P95：等待管理器锁 3,122.86 ms、CNI `Ensure` 61.56 ms、容器后端 `Start` 638.09 ms、管理器启动请求总耗时 3,685.33 ms。
- 表中冷启 P95 与阶段值分别独立汇总；阶段计时止于同步启动路径返回，不含控制面发起启动、异步就绪探测与后续任务。
- 本节只记录 trace 的测量范围与结果，不构成性能结论；8 并发冷启 P95 仍高于 3 秒候选门槛。
