# agentd（M5.2）

租户容器内的轻量守护进程。M5.2 已实现租户配置、短期令牌、员工/技能清单、本地缓存与只读状态接口；工具代理、会话上下文与容器镜像在 M5.3+。

## 已实现

- 配置加载：JSON 文件 + `AGENTD_*` 环境变量覆盖；仅允许绑定回环地址；配置文件大小上限 4MB。
- 清单校验：员工/技能 ID 唯一、员工引用的技能必须存在、提示词与描述长度限制。
- 短期租户令牌：启动时校验有效期，运行期过期后 `/readyz` 返回 503；令牌值不出现在 API、日志或缓存快照。
- 本地缓存：技能提示词/描述与员工描述预热到内存，统计条目与字节数；快照只写提示词摘要，不写提示词与令牌。
- 只读 HTTP：`/healthz`、`/readyz`、`/v1/info`、`/v1/manifest`；无变更接口，避免半成品能力。
- 内存自检：通过 `getrusage` 上报进程峰值 RSS，供容器内存预算与本地验收。
- 端口 0 + ready 文件：监听实际地址写入 `readyFile`，便于密度测试并发分配端口。

未实现：

- 工具调用代理与节点代理通道（等 tool-runner 就绪）。
- 会话上下文缓存、热更新与令牌刷新。
- 容器镜像与 cgroup 硬限制（M5.3）。

## 运行

```bash
export AGENTD_TENANT_TOKEN=dev-tenant-token
cd apps/agentd

# 复制并修改示例配置；示例中的 expiresAt 需晚于当前时间
cp ../../packages/contracts/examples/agentd-config.example.json ./agentd.json
go run ./cmd/agentd -config ./agentd.json

curl -s http://127.0.0.1:18081/healthz
curl -s http://127.0.0.1:18081/readyz
curl -s http://127.0.0.1:18081/v1/info | jq
curl -s http://127.0.0.1:18081/v1/manifest | jq
```

## 配置

| 字段 / 环境变量                                     | 必填 | 说明                                                          |
| --------------------------------------------------- | ---- | ------------------------------------------------------------- |
| `tenantId` / `AGENTD_TENANT_ID`                     | 是   | 租户 ID，最长 128                                             |
| `employeeSet` / `AGENTD_EMPLOYEE_SET`               | 否   | 员工集名称，默认 `default`                                    |
| `httpAddr` / `AGENTD_HTTP_ADDR`                     | 是   | 必须为 `127.0.0.1`、`localhost` 或 `::1`；端口 0 表示系统分配 |
| `cacheDir` / `AGENTD_CACHE_DIR`                     | 否   | 快照目录，默认 `.agentd-cache`                                |
| `readyFile` / `AGENTD_READY_FILE`                   | 否   | 写入实际监听地址，供调度/测试读取                             |
| `tenantToken.value` / `AGENTD_TENANT_TOKEN`         | 是   | 短期租户令牌；建议只走环境变量                                |
| `tenantToken.expiresAt` / `AGENTD_TOKEN_EXPIRES_AT` | 是   | RFC3339，必须晚于启动时间                                     |
| `employees`                                         | 是   | 1–100 个员工，每个至少 1 个技能                               |
| `skills`                                            | 是   | 1–200 个技能，提示词 1–32KB                                   |

契约：[`packages/contracts/schemas/agentd-config.schema.json`](../../packages/contracts/schemas/agentd-config.schema.json) 与 [`packages/contracts/openapi/agentd.v1.yaml`](../../packages/contracts/openapi/agentd.v1.yaml)。

## 容器镜像

- 生产多阶段镜像：[`deploy/images/agentd.Dockerfile`](../../deploy/images/agentd.Dockerfile)，从仓库根目录构建：
  ```bash
  docker build -f deploy/images/agentd.Dockerfile -t deos/agentd:dev .
  # 或 nerdctl build -f deploy/images/agentd.Dockerfile -t deos/agentd:dev .
  ```
- 离线验证镜像：[`deploy/images/agentd-scratch.Dockerfile`](../../deploy/images/agentd-scratch.Dockerfile)，构建上下文只需 Linux `agentd` 二进制；M5.3 的 40 容器验收使用该镜像（scratch + UID 65532，镜像约 13.6MB）。
- 运行约束：配置只读挂载到 `/etc/deos/agentd.json`，缓存目录放在可写 tmpfs（容器 `--read-only` + `--tmpfs /tmp:rw,size=8m,mode=1777`）；agentd 只绑定容器回环地址，节点代理通过 host 网络或服务网格探测 `/readyz`。
- 容器内不包含 shell/curl，健康检查由外部节点代理完成，镜像不设置 `HEALTHCHECK`。

## 验证

```bash
cd apps/agentd
GOWORK=off GOPROXY=off go test ./...
```

覆盖：

- 配置校验、环境变量覆盖、过期令牌、重复 ID、未知技能引用、未知字段。
- 缓存预热、快照不含令牌/提示词、`/v1/info` 与 `/v1/manifest` 不泄漏敏感内容。
- 令牌过期时 `/readyz` 返回 503、`/healthz` 保持存活。
- node-agent 集成：真实 agentd 作为工作负载，HTTP 就绪测冷启、删除后进程退出。
- 40 进程密度：并发启动、冷启 P50/P95、每进程自报 RSS。

本机 macOS 结果（2026-11-24，进程级）：

- node-agent 观测首次冷启在 Go 1.26/macOS 上约 0.9s（含系统首次 exec 校验）；预热后约 57ms，低于 800ms。
- 预热后 40 进程：冷启 P50 约 63ms、P95 约 120ms、Max 约 125ms。
- 每进程峰值 RSS 约 25MB（最大 25.3MB），低于 40MB；40 进程 MaxRSS 求和约 993MB，但共享页不可简单相加。

Linux 4C8G 结果（2026-11-24，Lima 4 vCPU / 7.9GiB / cgroup v2）：

- `exec + cgroup v2` 40 工作负载：冷启 P50 52.9ms / P95 62.3ms / Max 74.1ms；每工作负载 RSS Max 6.09MB；崩溃重启 183ms；OOM 隔离；node-agent 重启恢复 39 个在 125ms 内完成。
- OCI 容器 40 个（`--memory 40m --cpus 0.1 --pids-limit 128`）：冷启 P50 421ms / P95 502ms / Max 529ms；容器内 RSS Max 10.24MB；OOM 隔离；容器 kill 后重启并就绪 439ms。
- node-agent 容器后端（M5.4）40 个 agentd：冷启 P50 460.9ms / P95 581.3ms / Max 632.7ms；RSS Max 5.66MB；崩溃容器按策略重建；OOM 隔离；node-agent 重启后 39 个容器在 18.2s 内重建并就绪。
- 复现：[`deploy/scripts/linux-density.sh`](../../deploy/scripts/linux-density.sh)、[`deploy/scripts/linux-container-density.sh`](../../deploy/scripts/linux-container-density.sh) 与 [`deploy/scripts/linux-container-backend.sh`](../../deploy/scripts/linux-container-backend.sh)。

边界（不夸大）：

- macOS 数字包含首次 exec 系统校验，不能直接作为 Linux 生产承诺；Linux 数字来自带其他服务的共享 VM，仍需在独立 4C8G 节点复测。
- M5.4 已由 node-agent 管理容器并验证重启恢复；容器恢复为串行重建，39 个约 18s。node-agent 通过 nerdctl CLI 访问容器运行时，后续可替换为 containerd API。
- macOS 沙箱内 node-agent 外部 `ps` 读数为 0，因此以 agentd 自报 `getrusage` 为准；Linux 上 node-agent 会读取 `/proc` 并与 cgroup `memory.current` 取较大值。
