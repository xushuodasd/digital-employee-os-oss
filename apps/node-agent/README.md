# node-agent（M5）

计算节点上的租户运行时。M5.1 已实现进程后端（`exec`）的运行时核心；M5.2 用真实 agentd 验证 HTTP 就绪与冷启；M5.3 增加 Linux cgroup v2 资源硬限制；M5.4 增加 OCI 容器后端（nerdctl），由 node-agent 管理容器生命周期并在重启后重建。M5 的 4C8G / 40 容器、冷启、RSS、OOM/崩溃隔离与重启恢复均已验收。

已实现：

- 工作负载注册、校验与节点容量准入（默认 4C8G / 40 工作负载，按内存上限预留）。
- 生命周期：启动、优雅停止（SIGTERM → 超时 SIGKILL）、休眠（SIGSTOP）、唤醒（SIGCONT）、删除。
- 进程组信号：每个工作负载独立进程组，停止/杀进程覆盖整棵子进程树；Linux 下设置 `Pdeathsig`。
- 健康检查：退出检测 + 可选 HTTP 就绪探测（启动就绪测量冷启，运行期连续失败触发重启）。
- 故障恢复：`always` / `on-failure` / `never` 重启策略、指数退避、重启预算；OOM 与崩溃仅影响本工作负载。
- 内存上限：Linux cgroup v2 硬限制 `memory.max` / `memory.swap.max`，无 cgroup 时回退 RSS 采样；OOM 通过 `memory.events` 的 `oom_kill` 计数识别。
- CPU 与进程数限制：`cpu.max`（milliCPU 配额）与 `pids.max`；节点按工作负载 CPU 配额做准入，40 × 100m = 4000m。
- 状态持久化：每次状态变更原子写 `node-state.json`（临时文件 + rename）；节点重启后按 desired 状态恢复运行/休眠，保留规格、重启计数与租户归属。
- 指标：节点用量、每工作负载状态/PID/RSS/冷启、冷启 P50/P95/Max（最近 200 次）。
- 内部 HTTP API：服务间令牌鉴权、`orgId` 必填与归属校验、trace_id、统一错误包。
- 容器后端（M5.4）：`NODE_RUNTIME_BACKEND=nerdctl` 时按 `container` 规格启动 OCI 容器，支持镜像、挂载、只读根文件系统、tmpfs、host/none/bridge 网络、用户与内存/CPU/pids 限制；轮询容器状态、`pause/unpause`、崩溃重启、节点重启后按 desired 状态重建。
- 容器级恢复：node-agent 重启后 39 个 agentd 容器在约 18s 内重建并就绪（串行创建，受 nerdctl 启动耗时限制）。

未实现：

- 直连 containerd API（当前通过 nerdctl CLI，后续可替换为 containerd 客户端）。
- 镜像拉取/分发、跨节点调度、容器网络插件与长稳压测（M6/M7）。

## 运行

```bash
cd apps/node-agent
export INTERNAL_API_TOKEN=dev-internal-token
export NODE_AGENT_HTTP_ADDR=:8083
export NODE_AGENT_STATE_DIR=./.node-agent
go run ./cmd/node-agent
```

创建并操作工作负载：

```bash
BASE=http://127.0.0.1:8083
TOKEN=dev-internal-token

curl -s -X POST $BASE/v1/workloads \
  -H "X-Deos-Internal-Token: $TOKEN" -H 'content-type: application/json' \
  -d '{"orgId":"org-a","appId":"copilot","command":["sleep","60"],"memoryLimitMb":32}' | jq

curl -s $BASE/v1/workloads?orgId=org-a -H "X-Deos-Internal-Token: $TOKEN" | jq
curl -s -X POST $BASE/v1/workloads/<id>/sleep?orgId=org-a -H "X-Deos-Internal-Token: $TOKEN" | jq
curl -s -X POST $BASE/v1/workloads/<id>/wake?orgId=org-a -H "X-Deos-Internal-Token: $TOKEN" | jq
curl -s -X POST $BASE/v1/workloads/<id>/stop?orgId=org-a -H "X-Deos-Internal-Token: $TOKEN" | jq
curl -s $BASE/v1/metrics -H "X-Deos-Internal-Token: $TOKEN" | jq
```

## 配置

| 环境变量                          | 默认值           | 说明                                                                                                     |
| --------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------- |
| `NODE_AGENT_HTTP_ADDR`            | `:8083`          | HTTP 监听地址                                                                                            |
| `NODE_AGENT_TLS_CERT_FILE`        | 未设置           | HTTPS 证书路径；与 `NODE_AGENT_TLS_KEY_FILE` 同时设置时改用 HTTPS 监听                                   |
| `NODE_AGENT_TLS_KEY_FILE`         | 未设置           | HTTPS 私钥路径；只设置其中一项时配置加载失败                                                             |
| `NODE_AGENT_STATE_DIR`            | `./.node-agent`  | 状态文件目录                                                                                             |
| `INTERNAL_API_TOKEN`              | 必填             | 服务间令牌                                                                                               |
| `NODE_ID`                         | 主机名           | 节点标识                                                                                                 |
| `NODE_CPU_MILLIS`                 | `4000`           | 节点 CPU 容量（毫单位）                                                                                  |
| `NODE_MEMORY_MB`                  | `8192`           | 节点可预留内存                                                                                           |
| `NODE_MAX_WORKLOADS`              | `40`             | 最大并发工作负载                                                                                         |
| `NODE_DEFAULT_MEMORY_LIMIT_MB`    | `64`             | 未指定时的内存上限                                                                                       |
| `NODE_HEALTH_INTERVAL`            | `2s`             | 运行期健康检查间隔                                                                                       |
| `NODE_MEMORY_SAMPLE_INTERVAL`     | `2s`             | RSS 采样间隔                                                                                             |
| `NODE_STARTUP_TIMEOUT`            | `10s`            | HTTP 就绪超时                                                                                            |
| `NODE_STOP_TIMEOUT`               | `5s`             | SIGTERM 到 SIGKILL 的等待                                                                                |
| `NODE_RESTART_BACKOFF`            | `200ms`          | 重启退避基数（按次数线性，封顶 2s）                                                                      |
| `NODE_CGROUP_MODE`                | `auto`           | `off` / `auto` / `enforce`                                                                               |
| `NODE_CGROUP_ROOT`                | `/sys/fs/cgroup` | cgroup v2 根或已委派的子树                                                                               |
| `NODE_WORKLOAD_CPU_MILLIS`        | `100`            | 每工作负载默认 CPU 配额（milliCPU）                                                                      |
| `NODE_WORKLOAD_PIDS_MAX`          | `256`            | 每工作负载最大进程/线程数                                                                                |
| `NODE_RUNTIME_BACKEND`            | `nerdctl`        | `nerdctl` 或 `exec`；`exec` 在宿主直接运行工作负载，仅限本地开发，需同时设置 `NODE_ALLOW_HOST_EXEC=true` |
| `NODE_ALLOW_HOST_EXEC`            | `false`          | 显式允许 `exec` 后端；未开启时 `NODE_RUNTIME_BACKEND=exec` 启动失败                                      |
| `NODE_CONTAINER_BIN`              | `nerdctl`        | 容器 CLI 路径                                                                                            |
| `NODE_CONTAINER_POLL_INTERVAL`    | `1s`             | 容器状态轮询间隔                                                                                         |
| `PROGRAM_AI_EGRESS`               | 未设置（零出网） | 程序容器唯一出站目标，格式 `<IPv4>/32:<port>`；未设置时程序容器保持零出网                                |
| `DEOS_NODE_WORKSPACE_START_TRACE` | 未设置（关闭）   | 设为 `1` 时记录普通工作区容器启动阶段 JSON trace（节点本地，不含标识、路径或命令）                       |

未配置 TLS 时 node-agent 以明文 HTTP 监听，只应在私网或 VPN 内使用；启用 TLS 后，控制面的 `NODE_AGENT_URL` 应改为 `https://` 地址，并由主机信任链校验证书。

工作负载规格可显式传 `cpuQuotaMillis`；节点按 `memoryLimitMb` 与 `cpuQuotaMillis` 的双重预留做准入。容器后端由运行时执行这些限制，cgroup 字段自动关闭。交互终端与 `nerdctl exec` 客户端进程使用同一份最小化宿主环境，不继承 `INTERNAL_API_TOKEN`、`*_SECRET`、`*_KEY` 等变量；容器内环境仍由 `nerdctl exec` 决定，节点不额外注入。

## cgroup v2 资源硬限制

- `off`：完全关闭 cgroup，使用进程组 + RSS 采样。
- `auto`：Linux 上检测 `<root>/cgroup.controllers` 是否包含 `memory` 与 `pids`；可用则在 `<root>/deos-workloads/<id>` 创建 cgroup 并启用 `+memory +pids +cpu`，不可用则记录日志并降级到 RSS 采样。
- `enforce`：任何 cgroup 能力缺失都会让 node-agent 启动失败或工作负载启动失败，适合生产。
- 每个 cgroup 写入 `memory.max`（`memoryLimitMb`）、`memory.swap.max=0`、`pids.max`、`cpu.max`（`cpuQuotaMillis×100` 微秒 / 100ms 周期）。
- 需要 root，或使用 systemd 委派的可写子树。例如：
  ```bash
  sudo mkdir -p /sys/fs/cgroup/deos.slice
  echo '+cpu +memory +pids' | sudo tee /sys/fs/cgroup/deos.slice/cgroup.subtree_control
  sudo chown -R deos:deos /sys/fs/cgroup/deos.slice
  NODE_CGROUP_ROOT=/sys/fs/cgroup/deos.slice NODE_CGROUP_MODE=enforce ...
  ```
- 进程在加入 cgroup 前已分配的页可能仍记在父 cgroup；因此指标取 `max(memory.current, /proc/<pid> 的 RSS)`，但硬限制与 OOM 判定始终由内核 cgroup 完成。
- cgroup 不可用时 `/v1/node` 返回 `cgroupMode` 与 `cgroupActive=false`，避免误以为已启用硬限制。

## 容器后端（nerdctl）

运行时默认使用 `nerdctl` 后端。`NODE_RUNTIME_BACKEND=nerdctl` 时，工作负载必须携带 `container` 规格：

```json
{
  "orgId": "org-a",
  "command": ["-config", "/etc/deos/agentd.json"],
  "memoryLimitMb": 40,
  "cpuQuotaMillis": 100,
  "restartPolicy": "on-failure",
  "healthCheck": { "type": "http", "url": "http://127.0.0.1:19601/readyz" },
  "container": {
    "image": "deos/agentd:m53",
    "network": "host",
    "readOnlyRootfs": true,
    "tmpfs": ["/tmp:rw,size=8m,mode=1777"],
    "mounts": [
      {
        "source": "/var/lib/deos/w1/agentd.json",
        "target": "/etc/deos/agentd.json",
        "readOnly": true
      }
    ]
  }
}
```

行为：

- 启动：`nerdctl run -d --name deos-<id> --memory <mb>m --memory-swap <mb>m --cpus <milli/1000> --pids-limit <n> ...`，随后 `inspect` 获取容器 ID 与宿主 PID。
- 退出检测：按 `NODE_CONTAINER_POLL_INTERVAL` 执行一次 `nerdctl ps`，非 `Up/Paused` 的状态再 `inspect` 获取退出码；退出码 137 记为 OOM（CLI 无法区分手动 SIGKILL，属已知限制）。
- 睡眠/唤醒：`nerdctl pause` / `unpause`；停止：`nerdctl stop --time <s>` 后 `rm -f`。
- 重启：按策略重建同名容器；节点重启后按 desired 状态重建，容器内临时状态不保留（agentd 通过只读配置挂载保持无状态）。
- `exec` 后端会拒绝 `container` 规格；`nerdctl` 后端要求镜像已存在，不做镜像拉取。`exec` 会以宿主权限运行工作负载，仅用于本地开发，必须显式设置 `NODE_ALLOW_HOST_EXEC=true`。

## Linux 4C8G 验收

2026-11-24 在 Linux 5.15 / 4 vCPU / 7.9GiB / cgroup v2 的 Lima 节点上：

- 进程 + cgroup（40 × agentd，memory 40MB、CPU 100m）：全部就绪，冷启 P50 52.9ms / P95 62.3ms / Max 74.1ms；每工作负载 RSS Max 6.09MB / Avg 5.20MB；崩溃自动重启 183ms；64MB 分配器在 16MB 限制下 OOM 且 39 个 peer 正常；node-agent 重启后 39 个工作负载在 125ms 内恢复，`cgroupActive=true`。
- OCI 容器（40 × agentd，`--memory 40m --cpus 0.1 --pids-limit 128`，只读根文件系统）：冷启 P50 421ms / P95 502ms / Max 529ms；容器内 RSS Max 10.24MB / Avg 9.81MB；8MB 限制的 64MB 分配器被 OOM 且 40 个 peer 正常；`nerdctl kill` 后重启并就绪 439ms。
- **node-agent + nerdctl 容器后端（M5.4）**：40 个 agentd 容器全部就绪，冷启 P50 460.9ms / P95 581.3ms / Max 632.7ms；RSS Max 5.66MB / Avg 5.14MB；崩溃容器按策略重建（新容器）；8MB 限制的 64MB 分配器 OOM 且 39 个 peer 正常；node-agent 重启后 **39 个容器在 18.2s 内重建并就绪**，`recovered=true`。
- 复现脚本：[`deploy/scripts/linux-density.sh`](../../deploy/scripts/linux-density.sh)、[`deploy/scripts/linux-container-density.sh`](../../deploy/scripts/linux-container-density.sh) 与 [`deploy/scripts/linux-container-backend.sh`](../../deploy/scripts/linux-container-backend.sh)；镜像见 [`deploy/images/agentd.Dockerfile`](../../deploy/images/agentd.Dockerfile)。
- 边界：native 验收为 `exec + cgroup`；容器级 M5.3 脚本直接由 nerdctl 管理，M5.4 已由 node-agent 管理容器并验证节点重启恢复。容器恢复为串行重建，39 个约 18s，后续可并行化；数字来自共享 4C8G VM，生产需独立节点复测。

## 状态与恢复语义

- 状态文件只保存规格、desired 状态、重启次数与创建时间，不保存 PID。
- 节点进程重启后，`desired=running` 的工作负载重新拉起，`desired=sleeping` 拉起后立即 SIGSTOP，`desired=stopped` 不启动；恢复的工作负载标记 `recovered=true`。
- 崩溃/OOM 且重启预算耗尽后，状态进入 `crashed`/`oom`，desired 置为 `stopped`，避免无限重启；人工 `POST /start` 会重置重启预算。
- 优雅关闭会先 SIGCONT 再 SIGTERM 所有子进程，并保留 desired 状态供下次启动恢复；Linux 下进程级崩溃由 `Pdeathsig` 兜底。

## 验证边界（重要）

- macOS 本机沙箱内 `ps` 可能返回 0，RSS 采样在 Linux `/proc` 或正常终端下有效；测试通过注入 RSS 采样器验证 OOM 逻辑，另有平台采样测试在不可用时跳过。
- 冷启指标是“进程 spawn/容器 start → 就绪”的耗时；agentd 真实冷启在 M5.2（进程）、M5.3（外部容器）与 M5.4（node-agent 容器）测量。
- Linux 验收在 Lima VM 完成，宿主机同时运行其他服务；容器脚本带内存保护，但生产数字仍需在独立 4C8G 节点复测。
- 容器后端通过 nerdctl CLI，退出码 137 会归类为 OOM，无法区分外部 SIGKILL；需要更强语义时改用 containerd API 与 `memory.events`。
- cgroup 直接放置在可写子树；生产建议由 systemd 创建 `deos.slice` 并委派，不要让 node-agent 写 cgroup 根。

## 测试

```bash
cd apps/node-agent
GOWORK=off GOPROXY=off go test ./...

# 重点用例
go test ./internal/cgroup ./internal/containerruntime -v
go test ./internal/runtime -run 'TestCgroup|TestContainer|TestDensity40ProcessWorkloads|TestOOMKillIsolation|TestRestoreAfterShutdown' -v
```

覆盖：生命周期、睡眠/唤醒、HTTP 就绪与冷启、崩溃隔离、重启预算、OOM 隔离、cgroup 限制文件与 OOM 事件、容器运行时参数与状态解析、容器生命周期/重启/恢复、CPU/内存容量准入、租户归属、40 工作负载进程级密度、优雅关闭与状态恢复、HTTP API 鉴权/校验/错误码。

契约见 [`packages/contracts/openapi/node-agent.v1.yaml`](../../packages/contracts/openapi/node-agent.v1.yaml)。
