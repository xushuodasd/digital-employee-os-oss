# 七曜 OS 桌面基础能力 TODO

本表以本地提交 `5636237` 为基线。按验收条件更新状态。`/console/os` 直接展示 Fluent 桌面，旧验证地址与旧简报地址都重定向到该地址。

| 顺序 | 能力 | 状态 | 验收条件 |
| --- | --- | --- | --- |
| 1 | 桌面壳 | 已实现 | 任务栏、启动台和命令面板可用。任务栏只列出正在运行的应用。窗口可拖动、缩放、贴靠、最小化和恢复。键盘能切换窗口。宽屏和窄屏保留可用的系统入口。 |
| 2 | 工作区与外观 | 已实现本地部分 | 个人和团队桌面各自恢复布局，浅色和深色按账号保存。真实团队成员、数据归属和共享权限见第 8 项。 |
| 3 | Agent 状态与通知 | 云端任务后端已接入，独立通知中心待接入 | 服务端 `GET /notifications` 游标列表与幂等已读保留；完成/失败/等待确认/取消会落库。任务进度、结果和待确认操作由服务端接口提供；桌面「云端任务」窗口已移除。 |
| 4 | Linux 终端预览 | 已实现本地预览 | 在浏览器打开个人工作区的终端，连接真实 Linux 容器。可交互输入、调整终端大小、运行程序、写入临时工作目录，关闭窗口后结束会话。容器以非 root 用户启动。 |
| 5 | 持久文件与任务产物 | 持久卷、桌面文件窗与任务产物已接通 | node-agent 按工作区分配持久卷目录，启动时绑定挂载 `/workspace`；控制面代理列表/上传/下载/重命名/删除与用量。默认 256MiB/8192 inode，单文件上传 32MiB。有 XFS 项目配额时记 `hardQuota=true`，否则为 `soft` 并在文件 API 拒绝超额。桌面文件窗支持预览和下载，任务产物文件可通过授权路径在文件窗中获取。 |
| 6 | 工作区运行时管理 | P0-1 完成（本地 Linux 节点，目标主机待验） | 控制面个人工作区记录与启停 API 已落地；稳定 `workloadId`/`volumeId` 协调 node-agent。启动前 Ensure 卷并绑定 `/workspace`。真实 Linux 节点联调需 `NODE_AGENT_URL`、`NODE_VOLUME_ROOT`、`WORKSPACE_IMAGE`。正式终端见第 8 项。 |
| 7 | 后台任务、通知与恢复 | 后端已接通，桌面云端任务入口已移除 | 高风险工具进入 `awaiting_confirmation`；确认只消费一次。任务 lease/attempt 与启动回收已落地。持久通知游标与已读已落地；任务结果写入个人卷，桌面可通过授权路径打开文件。 |
| 8 | 多租户终端和团队共享 | P0-3/P1-3 已接通 | 正式终端与个人工作区入口已落地。团队成员 ACL 已落地。受控 Web：端口注册、一次性票据、独立来源 Cookie 与 node-agent HTTP/WS 代理已落地；容器内真实服务与跨租户验收已通过（2026-11-30，`webentry-1`）。 |
| 9 | Linux 程序与 Web 应用 | Web 入口最小闭环已验收 | 允许注册容器内端口并在独立来源打开。桌面窗口内嵌、端口发现、包安装治理仍待联调。 |
| 10 | 容量与运营 | 本地实测与备份演练已记录，待目标主机 | 见 `docs/linux-workspace-capacity-checklist.md`。2026-12-01 在 Docker Desktop 完成 1/2/4/8 并发实测（8 并发冷启 P95 4.5 s，建议并发冷启限 4）、同一时间点快照与隔离恢复、Web 关闭开关验证。终端与 Web 开关已在本地验证。`no-new-privileges`/cap-drop、XFS 硬配额、2 核 2 GiB 目标主机实测与 HTTPS/SHA 核对仍待完成。 |
| 11 | 工作区网络隔离 | 已实现并实机验收 | 每工作区独立 /30 与 `deosws*` 网桥，默认拒绝出站；`WORKSPACE_EGRESS_ALLOWLIST` 按 CIDR/协议/端口放行；`WORKSPACE_NETWORK_MODE=shared` 可回滚。生产仍需每工作区 NetworkPolicy、域名/DNS 白名单、ICMP 与 cap-drop。 |

## Linux 的运行分工

节点已有通过 containerd 和 nerdctl 管理的 Linux OCI 后端。原有 `agentd` 与简报镜像只装执行程序，适合批量启动和回收。交互工作区用独立 Linux 镜像，给用户提供 shell 和工作目录。桌面壳和终端排版由浏览器渲染，Linux 运行命令和程序。浏览器可通过代理打开容器中的 Web 应用。原生 Linux 图形应用需要额外的显示通道，列为独立能力。 [节点容器验收](runbooks/m5.4-container-backend.md) · [Docker 交互进程说明](https://docs.docker.com/reference/cli/docker/container/exec) · [ttyd 官方说明](https://github.com/tsl0922/ttyd/blob/main/man/ttyd.1)

交互终端、包管理器和用户程序走自己的资源预算与验收。先以小工作区开工，用户文件持久化以后再按实际占用扩容。

## 本地终端预览

开发预览运行一个仅有回环网络接口、没有宿主文件挂载的 Alpine 工作区。工作区以非 root 用户运行，根文件系统只读。容器上限 128 MiB 内存、0.5 核和 64 个进程。`/workspace` 限额 64 MiB，`/tmp` 限额 16 MiB，两者随容器停止而清空。本机 Docker Desktop 上镜像约 17.6 MiB，容器空闲时约 21 MiB。宿主上的转发器只监听 `127.0.0.1:15176`，通过固定容器和固定进程转发 ttyd 流量。Vite 开发服务验证浏览器请求同源后向宿主转发器发送凭据。转发器验证并移除凭据，只将终端请求交给容器。

启动需要 Docker Desktop 的 Linux 容器、正在运行的本地控制面和前端依赖。为宿主转发器和 Vite 在各自进程环境配置同一个 `DEOS_LOCAL_TERMINAL_AUTH`，格式为 `deos:` 加32 至 128 位随机字母数字。两个进程通过受管环境取值，凭据保存在开发机上。

```powershell
docker compose -f deploy/linux-workspace-local.compose.yml up -d --build
node deploy/scripts/linux-workspace-relay.mjs
```

在另一个已配置凭据的进程环境中运行前端。控制面使用 8081 以外的端口时，同时设置 `DEOS_API_TARGET`。

```powershell
npm run dev --workspace @deos/shell -- --host 127.0.0.1 --port 15175 --strictPort
```

登录 `http://127.0.0.1:15175/console/os` 后，从桌面或启动台打开「终端」。可用 `uname -s`、`id -u`、`pwd` 和 `bash --version` 验证。终端会话供本机操作者开发验收，信任本机进程，预览端口仅供回环访问。关闭窗口会断开该会话。工作区持久文件与正式租户会话列在 TODO 的第 5 项和第 8 项。

## 验收记录

2026 年 11 月 29 日本地以 Windows 和 Docker Desktop 的 Linux 容器验证。通过 Chromium 登录真实本地控制面，在个人工作区连接终端。验证非 root 身份、PTY 命令输入、临时文件读写、最大化后的 PTY 尺寸和关闭窗口后的断开。普通开发入口和团队工作区未出现终端。通过 91 项 Web 单测、API 契约校验、生产构建和 62 项 Chromium 回归。交互工作区容量尚待目标机器验证。

2026 年 11 月 30 日在本地分支 `feat/workspace-web-entry` 实现受控 Web 入口最小闭环：控制面一次性票据与独立来源、node-agent 容器地址代理、桌面端口登记与独立窗口打开。`npm run lint`、`npm run typecheck`、95 项 Web 单测、生产构建、契约校验与两端 `go test ./...` 通过，并在 Windows Docker Desktop 的 `webentry-1` 实例完成真实容器与 Chromium 端到端验收；详见[本地验收手册](runbooks/linux-workspace-local-acceptance.md)。

2026 年 12 月 1 日在本地 `docs/workspace-capacity-pilot` 完成容量、备份恢复与运营准备（合入本地 `main` 的 `fcf8ece`、`d6d8349`、`c86c455`）。实例 `ws-capacity-1` 上 1/2/4/8 并发各 3 轮：零启动失败、零 OOM；4 并发冷启 P95 2.4 秒，8 并发 4.5 秒，建议并发冷启上限 4。同一时间点快照恢复后数据库计数、文件哈希、所有者、权限和配额元数据一致；停止/重建与完整实例重启后文件可读。Web 入口关闭开关验证通过，终端关闭开关仍缺。详见[容量清单](linux-workspace-capacity-checklist.md)与[运营手册](runbooks/workspace-ops.md)。
