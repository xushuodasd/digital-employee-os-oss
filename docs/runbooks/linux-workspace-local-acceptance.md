# 七曜 OS 真实 Linux 工作区本地验收

本手册适用于工作区启停、Linux 终端、持久文件和授权的本地验收。通过浏览器 `/console/os` 操作，由控制面授权和管理工作区，node-agent 通过 nerdctl/containerd 运行 Linux 容器。浏览器渲染桌面与终端，容器提供运行环境和 `/workspace` 持久目录。

生产部署在控制面部署主机上执行 `deos-deploy workspace-node install --apply` 安装节点运行时并写入 `cloud.env`，见 [私有 Linux 工作区节点](../../deploy/cloud/README.md#私有-linux-工作区节点)。本手册的 Windows 本地验收不使用该安装器，仍由 `formal-linux.ps1` 导入镜像并启动 node-agent；无法使用启动器时按「手动配置」接入。

`ttyd` 开发预览适合检查桌面和终端交互。模拟接口、单测和开发预览各自保留结果，真实运行时的通过项以控制面到实际容器的实测为准。[开发预览](../linux-desktop-todo.md#本地终端预览) · [工作区设计](../linux-workspace-implementation-handoff.md)

## 准备本地环境

验证生产候选镜像时使用[候选镜像演练](../../deploy/cloud/GITHUB-DEPLOYMENT.md#候选镜像演练)，传入同一提交的 workspace 镜像。该入口验证打包后的节点运行时、工作区启停与持久卷。下面的本地启动器用于浏览器、终端和其他工作区场景的开发与验收。

- 核对当前提交、工作树和暂存区。使用本地专用数据库、节点状态目录、卷目录和验收账号。保留现有工作区及暂存改动。
- 从受管环境读取凭据和内部节点令牌。本地测试服务绑定回环地址，使用本地测试数据。对外推送和生产发布按 [仓库约定](../../AGENTS.md) 分别取得明确授权。

### Windows 本地启动

准备处于 Linux amd64 容器模式的 Docker Desktop，以及 Go、Node.js 和 PowerShell 7。使用目标提交的检出，在仓库根目录启动独立验收实例。

首次接手或只需运行真实工作区冒烟时，使用 [干净检出验收](../development.md#干净检出验收) 的一键入口。以下命令适合需要保持实例运行、交互调试或补充验证的任务。

```powershell
pwsh -File deploy/local/formal-linux.ps1 -Action Start -Instance 3f11b17
```

服务就绪后用 Chromium 打开 `http://127.0.0.1:15375/console/os`。实例标识 `-Instance` 隔离验收数据库、节点状态和持久文件卷。沿用该标识，将 `-Action` 改为 `Status`、`RestartNode` 或 `Stop`，分别查看状态、重启 node-agent 或停止实例。停止操作保留该实例的卷。

启动器只接受本机 Docker 命名管道。默认复用宿主机已有的验收镜像。修改镜像 Dockerfile 后，使用新的实例名和空闲端口，并用 `-WorkspaceImage` 或 `-DatabaseImage` 指定尚未使用的本地镜像标签。启动器会从当前检出构建缺失的标签，节点启动时会导入选定的工作区镜像。

已有镜像和本地依赖的环境可以为冒烟命令提供缓存与浏览器路径。先准备当前检出的 Node 依赖，并确认验收使用的镜像已加载到本机 Docker Desktop。缓存目录提供 `containerd.tar.gz`、`nerdctl.tar.gz` 和 `cni-plugins.tgz`，文件必须符合启动器固定的 SHA-256。节点制品默认读取 `%LOCALAPPDATA%/DeosFormalRuntime/xunxing-v0/artifacts`；使用其他已准备目录时设置 `DEOS_LOCAL_NODE_ARTIFACTS`。Go 模块目录以只读方式挂载，构建容器使用 `GOPROXY=off` 且停用网络。

```powershell
pwsh -File deploy/local/formal-workspace-smoke.ps1 `
    -ArtifactCacheDirectory 'C:\local-cache\formal-artifacts' `
    -GoModuleCache (go env GOMODCACHE) `
    -ChromiumExecutable 'C:\Program Files\Google\Chrome\Application\chrome.exe'
```

验证团队终端撤权和个人程序窗口时，在上述命令追加 `-VerifyAccessAndProgramSwitch`，并提前在 Docker Desktop 准备 Linux amd64 的 `python:3.12-alpine` 镜像。用例在独立 PostgreSQL 中准备两个程序版本，通过 Chrome 在窗口预览、发布及打开程序，验证窗口预览、发布、窗口打开、重开窗口、来源限制、退出登录以及真实容器的数据卷交接。源代码采用验收夹具，过程不调用模型。

验证组织账号停用与团队应用连接撤权时，追加 `-VerifyRevocation`。在独立工作区打开真实终端和应用 WebSocket。停用账号后核对旧终端和应用连接关闭，确认原 Web Cookie 与未兑换票据失效。移除团队成员后核对其应用连接关闭，其他成员的连接仍可用。重新启用账号或重新加入团队后，原会话仍失效。

验证节点在停止过程中中断后的恢复时，追加 `-VerifyStopRecovery`。用例在独立节点中留下带停止意图的工作负载和仍运行的容器，只重启 node-agent。复验时从 nerdctl 核对实际容器已退出，再检查工作负载和卷标识，并重新启动读取原文件。

### 工作区镜像准备

个人 AI 引擎在工作区容器内运行 `node`，镜像由 `deploy/images/linux-workspace.Dockerfile` 构建。生产发布由工作流构建该镜像，并由 `workspace-node install` 从发布清单导入；本节用于本地重建。修改 Dockerfile 后，从当前检出重建 `deos/linux-workspace:local`，导出到节点制品目录，再用 `npm run compose:full` 启动；节点启动时会执行 `nerdctl load -i /artifacts/workspace.tar` 导入该镜像。使用镜像仓库前缀时传入 `DEOS_BASE_IMAGE_PREFIX`，不使用前缀时省略 `--build-arg`。

```powershell
docker build --build-arg DEOS_BASE_IMAGE_PREFIX='<镜像仓库前缀>/' -f deploy/images/linux-workspace.Dockerfile -t deos/linux-workspace:local deploy/images
docker save deos/linux-workspace:local -o "$env:LOCALAPPDATA/DeosFormalRuntime/xunxing-v0/artifacts/workspace.tar"
```

启动工作区后在终端执行 `node --version`，确认输出 `v24.23.0`。Dockerfile 使用固定的 `node:24-alpine` 摘要，当前摘要对应 `v24.23.0`；升级 Node 版本时同步更新固定摘要和本节核对版本。

### 工作区空闲停止

用独立的本地实例启动 `formal-linux.ps1 -Action Start -WorkspaceIdle`。该开关为本次控制面提供调度数据库连接。部署环境沿用 `SCHEDULER_DATABASE_URL`。没有调度数据库连接时，控制面记录自动停止不可用，手动启停仍可使用。

真实工作区冒烟可追加 `-VerifyWorkspaceIdle`，普通模式与 `-VerifyScheduledBrief` 组合均可。该开关只把 `-WorkspaceIdle` 传给启动器，沿用本次新建实例、种子账号和回环地址；`workspace-idle.spec.ts` 在其他浏览器、访问与程序切换、停止恢复和撤权用例之后运行，失败时仍进入原有的停止流程并保留诊断卷。该用例不自动执行网络探针，网络访问仍按「工作区网络访问」单独验收。实例名普通模式为 `smoke-<12 位十六进制>`，定时简报模式为 `qiyao-scheduled-<12 位十六进制>`。

需要单独调试时，用 `formal-linux.ps1 -Action Start -WorkspaceIdle` 启动上述实例，把 `DEOS_FORMAL_INSTANCE`、`DEOS_WORKSPACE_E2E_URL` 和 `DEOS_WORKSPACE_E2E_NODE_URL` 设为该实例及其回环地址。沿用本地浏览器验收配置的种子账号与 Chrome 路径。在仓库根目录运行 `npm run test:e2e:formal-workspace -- workspace-idle.spec.ts`，结束后对该实例执行 `formal-linux.ps1 -Action Stop`。

个人工作区的设置位于「系统设置 → 容器 → 运行策略」。团队桌面在「系统设置 → 工作区策略」选择目标工作区。成员可以查看，工作区所有者可启用空闲停止或恢复手动启停。修改前使用读取到的策略版本。若其他会话先保存，设置窗口提示重新读取。

终端对浏览器连接探活，工作区 Web 入口依据受授权的请求和长连接续租。没有网络活动的静态页面在短期租约到期后可以休眠。已停止的工作区需要从七曜重新打开入口。终端连接和 Web 入口的旧代次不能唤醒工作区。定时任务和独立的个人程序运行时不占用交互工作区的租期。

如果打开请求在提交启动意图后断开，重新打开会继续核对同一代次。节点确认工作区就绪后，控制面才会签发新票据。

2026-12-04 在 `d90a4d5` 的集成基线上，通过 Windows Docker Desktop 实例 `smoke-7b52a9013106` 及本地 Chrome 验证。真实终端和 WebSocket 各自续租，断开后停止。nerdctl 显示容器已退出，再次打开终端沿用原工作负载 ID 和卷 ID，读回原文件。签发唤醒票据前额外续租的断言由控制面测试覆盖。空闲设置界面和部署网络权限另行验收。

2026-12-04 集成提交 `3a875c6` 在 Windows Docker Desktop 实例 `smoke-52e70b0dfee8` 通过 `formal-workspace-smoke.ps1 -VerifyAccessAndProgramSwitch -VerifyStopRecovery -VerifyRevocation` 的六项用例。真实终端文件、团队撤权、单个 Linux 程序写入者、发布回滚、停止中断恢复和实时会话撤权均已验证。实例已停止，数据卷保留。

2026-12-04 提交 `36a53ed` 在 Windows Docker Desktop 实例 `smoke-5c902c140117` 通过 Chrome 和 nerdctl 验证。个人自动停止设置保存后可重开，团队策略通过真实 API 更新，终端和 WebSocket 保持活跃时可继续续租。断开后停止，重新打开终端可读原文件。实例已停止，数据卷保留。

### 工作区网络访问

「运行策略 → 网络访问」可沿用部署设置，仅保留部署白名单中明确属于 RFC 1918 网段的规则，或关闭容器出站连接。端口和协议沿用白名单。共享网络部署可保留部署模式。切换模式会更换容器的网络配置和会话代次，工作负载及持久卷 ID 保持稳定。

若节点没有完成应用，窗口显示「网络策略待生效」。在节点恢复后，使用「重试应用网络策略」重新提交当前版本。运行中的工作区需要节点确认容器已使用新规则；已停止的工作区需要节点确认停止，并在下次启动前校验新规则。运行策略管理交互容器出站流量。旧终端和应用会话受新代次限制，同一控制面进程立即撤权，其他进程在连接探活时撤权。

真实出站用例使用 `workspace-network.spec.ts`。为新的 `smoke-<12 位十六进制>` 实例，在该实例的 Docker 网络中运行两个 HTTP 测试服务，均无需映射宿主端口。两个夹具与节点使用同一条 Docker 出口，一条探测使用 RFC 1918 地址，另一条探测使用 `198.18.0.0/15` 中的本地基准测试地址。

- 启动时指定独立 Docker 网段，例如 `-NetworkSubnet '10.249.117.0/24' -EgressAllow '10.249.117.42/32:tcp:8080,198.18.117.42/32:tcp:8080'`，并设置回环端口。
- 分别将夹具命名为 `deos-formal-egress-private-<实例>` 和 `deos-formal-egress-public-<实例>`，带 `deos.formal.instance=<实例>` 标签，接入 `deos-formal-net-<实例>`。前者使用 `10.249.117.42`，后者使用 `10.249.117.43`。两个容器可用本地镜像 `python:3.12-alpine` 运行 `python -m http.server 8080 --bind 0.0.0.0 --directory /tmp`。
- 为第二个夹具容器提供 `NET_ADMIN`，用 `ip addr add 198.18.117.42/32 dev eth0` 添加专用别名。在实例的节点容器中加入 `ip route add 198.18.117.42/32 via 10.249.117.43 dev eth0`。从该节点确认两个探测地址都可访问。
- 设置 `DEOS_FORMAL_NETWORK_INSTANCE` 并运行 `npm run test:e2e:formal-workspace -- workspace-network.spec.ts`。结束后停止本次夹具和正式实例。

2026-12-04 提交 `06f2164` 通过 Windows Docker Desktop 实例 `smoke-5c902c140123` 的真实 nerdctl 验收。部署模式可连接两个测试地址，仅内网模式保留明确允许的内网连接，关闭出站后两条连接均失败。每次切换后工作负载和卷标识保持一致，原文件内容可读回。

同日，同一实现使用实例 `smoke-5c902c140124` 补跑 Chrome 验收。个人桌面的网络模式可通过系统设置切换和重新读取。关闭出站后，浏览器仍能通过已授权的工作区 Web 入口访问容器内应用。两个实例已停止，数据卷保留。

### 手动配置

- 启动本地数据库、控制面、node-agent 和 Web。确认 Git 检出与实际运行的构建对应。控制面和节点的 `/readyz` 应返回 200。Web 的同源 API 代理通过 `DEOS_API_TARGET` 指向该控制面。
- 配置节点 `NODE_RUNTIME_BACKEND=nerdctl` 与 `NODE_VOLUME_ROOT`，控制面使用 `NODE_AGENT_URL` 和 `WORKSPACE_IMAGE`。节点默认使用 nerdctl 后端；`exec` 会在宿主直接运行工作负载，仅限本地开发，需显式设置 `NODE_ALLOW_HOST_EXEC=true`。交互镜像应在同一 containerd 环境可用。查看节点 `/v1/node` 的 `backend`，确认值为 `nerdctl`。采用默认「终端」入口时保持 `DEOS_LOCAL_TERMINAL_AUTH` 未设置，以走受控 PTY 会话。

运行时安装与诊断见 [节点容器后端手册](m5.4-container-backend.md)。鉴权、标识和请求范围沿用 [控制面 OpenAPI](../../packages/contracts/openapi/control-plane.v1.yaml) 与 [节点 OpenAPI](../../packages/contracts/openapi/node-agent.v1.yaml)。

## 浏览器自动验收

向本地测试进程提供测试账号的 `DEOS_WORKSPACE_E2E_EMAIL` 和 `DEOS_WORKSPACE_E2E_PASSWORD`。`DEOS_WORKSPACE_E2E_URL` 默认指向 `http://127.0.0.1:15375`，可设为本次专用 Web 入口。`DEOS_WORKSPACE_E2E_NODE_URL` 默认指向 `http://127.0.0.1:15383`。使用自定义 `-NodePort` 启动实例时，将此变量设为对应的回环地址。服务就绪后从仓库根目录运行下面的命令。

```bash
npm run test:e2e:formal-workspace
```

此入口走真实 Chromium 登录，运行终端写入、文件窗口读取及停止和恢复。用下文核对节点证据与本次变更涉及的授权边界。

## 验收顺序

1. **启动并重试**。登录 `/console/os`，进入个人工作区，从「系统设置 → 容器」启动。等待观测状态到达 `ready`，在节点核实对应 Linux 容器。记录 `id`、`workloadId` 与 `volumeId`。重新获取工作区状态并重试相同的启动操作，确认复用原记录、运行实例和卷。
2. **验证终端和文件**。打开「终端」，确认经控制面创建并连接 PTY 会话。运行 `uname -s` 和 `id -u`，检查输出为 Linux 和非零 UID。在 `/workspace` 写入此次验收专用的文本文件，用「文件」预览或下载并对比内容。关闭终端窗口，确认该会话结束。
3. **停止后恢复**。在「系统设置 → 容器」停止，等待观测状态到达 `stopped`，在节点核对实例已停止。若 node-agent 在停机期间中断，节点在确认原容器退出前保持 `stopping`。通过「文件」再次读取验收文件。重新启动并打开终端，用 `cat` 核对文件内容，确认前后的工作区、工作负载和卷标识一致。
4. **核对登录和隔离**。按接口契约验证未登录请求、同组织其他账号和不同组织账号。控制面应拒绝这些主体对该个人工作区的读取、启停和终端会话创建。改动终端授权时，同时验证无效或过期会话票据会被拒绝。在团队工作区中由成员建立终端连接，再由所有者移除该成员。确认旧连接随撤权断开，成员无法继续使用终端或新建会话。团队工作区至少保留一名本组织的所有者。直接移除或降级最后一名本组织所有者均应返回 `409`，尝试将外组织账号升为所有者应返回 `404`。交接时先将另一名本组织成员升为所有者，再降级或移除原所有者。并发降级或移除后核对仍至少有一名本组织所有者。
5. **受控 Web 入口**。工作区为 `running/ready` 后在「系统设置 → 容器」登记容器内端口（例如 8080），点「打开」。也可在容器终端启动一个测试服务（Alpine 3.23 的 busybox 不再包含 `httpd`，使用镜像已安装的 `socat`；工作区把 `/tmp` 以 `noexec` 挂载，辅助脚本放在 `/workspace`）：

   ```bash
   printf '%s' '<p id="deos-web-marker">LOCAL_WEB_OK</p>' > /workspace/deos-web-accept.html
   printf '%s\n' '#!/bin/sh' 'printf "HTTP/1.0 200 OK\r\nContent-Type: text/html\r\n\r\n"' "cat '/workspace/deos-web-accept.html'" > /workspace/deos-web-accept.sh
   chmod +x /workspace/deos-web-accept.sh
   (socat TCP-LISTEN:8080,fork,reuseaddr SYSTEM:/workspace/deos-web-accept.sh >/tmp/deos-web.log 2>&1 &)
   ```

   验收要点：新窗口来源为 `http://ws-<sessionId>.localhost:<WebPort>`，与桌面来源主机不同；页面内容可读，`deos_web_session` 只出现在该主机且为 HttpOnly；重复使用 `entryUrl` 返回 401，未带 Cookie 访问返回 401；未注册端口创建会话返回 404；停止或重启工作区后旧入口返回 409；同组织其他账号与跨租户创建会话分别返回 404 和 403。登记端口写入 `workspace_web_apps`，审计动作 `workspace.web_session.create` 可查。账号停用或成员被移除后，旧 Cookie 和未兑换票据均返回 `401`，已有应用 WebSocket 关闭。

   工作区容器使用节点本地 CNI 网络 `deos-workspaces`（10.88.0.0/16，无默认路由）。启动器把 `cni-plugins` v1.7.1 解压到 `/opt/cni/bin` 并写入 `/etc/cni/net.d/10-deos-workspaces.conflist`；自定义部署需自行提供同等网络，否则容器启动会报网络不存在。启动器还用 iptables 阻断同一网桥上的容器互访和容器到节点的新建连接，作为本地护栏；生产环境仍需按工作区实施网络策略，不能依赖单一共享网桥。

6. **每工作区网络隔离与出站白名单**。用 `-NetworkMode isolated` 启动；每个工作区在节点上有独立的 `deos-ws-*` 网络、`/30` 子网和 `deosws*` 网桥，默认没有默认路由。验收：
   - 两个工作区 `nerdctl inspect` 显示不同网段；从 A 访问 B 的容器地址超时。
   - 未列入 `WORKSPACE_EGRESS_ALLOWLIST` 的互联网地址、节点服务地址和本网桥网关超时；白名单内的探针地址成功。
   - 停止/启动和 `-Action RestartNode` 后网段保持不变，Web 入口仍可用。
   - `iptables -S` 可见 `DW-*` 链（允许回应节点发起的连接，再检查出站白名单，最后丢弃其余流量），以及 `FORWARD`/`INPUT` 跳转和按白名单的 `MASQUERADE`。节点状态目录的 `networks.json` 记录分配。
   - `WORKSPACE_NETWORK_MODE=shared` 回滚到 `deos-workspaces`，旧隔离网络被释放；随后可切回 isolated。
   - 探针可放在启动器创建的平台网络上：`socat TCP-LISTEN:9090,fork,reuseaddr EXEC:'/bin/cat /probe-response'`，响应文件包含完整 HTTP 头和标记。

涉及 Web 改动时，补跑 [开发文档](../development.md#验证入口) 中受影响的检查。排查启动或停止失败时，先核对控制面的期望状态与节点观测，再检查镜像、容器和卷配置。启动或停止返回 `409 WORKSPACE_RUNTIME_UNAVAILABLE` 表示控制面未配置工作区节点，先核对 `NODE_AGENT_URL` 与控制台的「工作区未启用」状态，而不是当作容器故障。保留验收文件和卷至恢复验证完成。清理范围限于此次单独创建的验收数据和服务。

## 本地 Python 程序运行镜像

启用巡星的 Python Web 程序路径前，先更新本地 node-agent 至支持 `isolated-program` 的版本。用 PowerShell 7.4 或更高版本将已缓存的 Linux amd64 镜像导入运行中的节点。管道传输镜像的原始字节。

```powershell
docker image inspect --format '{{.Os}}/{{.Architecture}}' python:3.12-alpine
docker image save python:3.12-alpine | docker compose -f deploy/local/compose.yaml exec -T node /opt/nerdctl/nerdctl load
docker compose -f deploy/local/compose.yaml exec -T node /opt/nerdctl/nerdctl image inspect python:3.12-alpine
```

程序使用独立的节点工作负载。启动检查只挂载只读源代码，数据写入本次检查的临时内存文件系统。通过检查后，已验证的源码版本仍以只读方式打开，应用数据保存到独立的持久卷。工作负载采用固定的非 root 用户、无出站白名单的隔离网络和本地镜像。版本切换验收应检查真实容器的运行状态和 `/data` 挂载，并在回退后读取同一卷的已保存内容。

## 验收记录

记录本地提交、运行环境与入口、后端类型、上述各项结果和未覆盖的范围。启停和恢复记录包括三项标识的前后对照以及文件内容校验结果。浏览器和节点证据剔除令牌、会话票据和个人数据。容量或生产部署按 [容量与试点清单](../linux-workspace-capacity-checklist.md) 独立验收。

### 2026 年 11 月 30 日

源码基线为 `3f11b17`。本机在 Docker Desktop 的 Linux 环境中运行 nerdctl/containerd，由 Windows Chromium 通过 `http://127.0.0.1:15375/console/os` 验收。

- 浏览器验收连续两次通过。非 root 终端能在 `/workspace` 写入和读取验收文件。Files API 在停止前、停止期间和再次启动后读到相同字节，文件窗口在停止前和再次启动后均能预览。两次启动间工作区、工作负载和卷标识一致，容器 PID 1 的内核启动时钟值变化。
- 另行在本地 15375/15383 环境登录后对已就绪的实际工作区重复启动，Docker 容器 ID、工作区 ID、工作负载 ID、卷 ID 与代次均保持一致。
- 单独重启 node-agent 时保持 containerd 与持久卷。node-agent 的 PID 从 72 变为 1197。节点重新就绪后，工作区在停止期间和启动后均可通过 Files API 读回原有字节。
- Linux Go 测试通过，覆盖控制面的 `internal/workspace`、`internal/httpapi` 和节点的 `internal/containerruntime`、`internal/runtime`。本次 Chromium 场景使用单一测试账号。

### 2026 年 11 月 30 日 受控 Web 入口（Linux 侧自动化）

源码在本地分支 `feat/workspace-web-entry`，基线 `e7e2486`。以下为合入前的 Linux 侧结果；Windows 实机验收见下一节。

- `npm run lint`、`npm run typecheck`、95 项 Web 单测、生产构建与契约校验通过。`npm run format:check` 因当前 CRLF 工作树对 165 个既有文件报格式差异，本轮改动文件单独检查通过。
- 控制面与节点的 `go test ./...` 通过。新增用例覆盖票据过期与重复兑换、未知会话、未注册端口、跨账号与跨租户拒绝、工作区停止后代次变化、平台 Cookie 不进入容器、节点代理路径前缀与内部令牌不泄露。
- 未覆盖：真实容器内 HTTP 服务、Chromium 对 `*.localhost` 的解析、CNI 网络创建、node-agent 从容器运行时解析地址。需按第 5 项在 Windows 新实例执行后补充。

### 2026 年 11 月 30 日 受控 Web 入口（Windows 实机）

源码在 `feat/workspace-web-entry`，实跑提交 `daa0fae`（基线 `e7e2486`）。Windows 11 + Docker Desktop 29.9.2（Linux amd64），PowerShell 7.7.0，新实例 `webentry-1`，端口 Web 16375 / API 16381 / Node 16383 / Database 16579，节点后端 `nerdctl`。

- 正式 Chromium 用例 `npm run test:e2e:formal-workspace` 连续通过（含一次带诊断的运行）；最后一次 5.2s 与 6.1s 两次连续通过。用例在容器内由 socat 提供页面、登记 8080、打开 `http://ws-<sessionId>.localhost:16375`，校验页面标记、票据重放 401、匿名 401、未注册端口 404。
- 接口与手工复核：系统设置 → 容器点「打开」在新窗口打开 `ws-<sessionId>.localhost:16375`，页面内容为 `LOCAL_WEB_OK`；`deos_web_session` 为该主机 host-only 且 HttpOnly，桌面来源没有该 Cookie。同组织其他账号创建会话 404，跨租户 403，匿名 401，未注册端口 404；停止并重启工作区后旧入口 409；票据首次兑换 302、页面 200、重放 401。
- 节点证据：工作区容器 eth0 为 `10.88.0.18/16`，节点存在 `deosws0`，`FORWARD -i deosws0 -o deosws0 -j DROP` 与 `INPUT -i deosws0 --ctstate NEW -j DROP` 生效。工作区、工作负载、卷标识一致，代次随重启递增。登记端口 8080 写入 `workspace_web_apps`，审计动作 `workspace.web_session.create` 可查。
- 环境适配：本机仅有 PowerShell 5.1，使用官方 7.7.0 zip 做用户级安装；构建期 `proxy.golang.org` 不可达，临时在启动器的 Go 构建容器注入 `GOPROXY=https://goproxy.cn,direct`，验收后已还原，源码未改。Alpine 3.23 的 busybox 不含 `httpd`，且工作区 `/tmp` 为 `noexec`，用例与本节命令改用 `/workspace` 上的 socat 辅助脚本。
- 自动化：控制面与节点 `go test ./...`（Go 1.26.11 Linux）通过；`npm run lint`、`npm run typecheck`、95 项 Web 单测、契约校验、生产构建及改动文件 `prettier --check` 通过。
- 未覆盖：生产网络策略下的每工作区隔离（本地为共享网桥加 iptables 护栏）、容量与长稳、其他浏览器、真实公网域名与 TLS。`npm run format:check` 在当前 CRLF 工作树仍会列出既有文件差异。

### 2026 年 11 月 30 日 每工作区网络隔离与出站白名单

源码在 `feat/workspace-network-isolation`，代码提交 `48f0e83`、`5eb702e`，基线 `adfeee3`。实例 `webentry-1`，端口 Web 16375 / API 16381 / Node 16383 / Database 16579，启动参数 `-NetworkMode isolated -EgressAllow "172.16.0.0/12:tcp:9090"`。

- 两个工作区（demo、viewer）分别获得 `10.89.56.24/30` 与 `10.89.250.236/30`，网桥 `deoswsab054e06`、`deosws04757ebb`，容器地址 `.26`、`.238`。
- 从 demo 工作区执行：白名单探针 `172.24.0.6:9090` 返回 `PROBE_OK`；`1.1.1.1:9090`、节点 `172.24.0.3:8083`、本网桥网关和 viewer 的 `.238:9090` 均超时。
- 节点 `iptables -S` 可见每个网络的 `DW-*` 链（ESTABLISHED→白名单→DROP）、`FORWARD`/`INPUT` 跳转与 `POSTROUTING ... MASQUERADE`；`networks.json` 记录分配，`deos-ws-*` conflist 与 `deosws*` 网桥存在。
- 停止/启动和 `-Action RestartNode -NodePort 16383` 后，两个工作区恢复到原 /30；Web 入口代理仍返回 `LOCAL_WEB_OK`。正式 Chromium 的 `workspace.spec.ts` 与 `network.spec.ts` 通过。
- `WORKSPACE_NETWORK_MODE=shared` 回滚：demo 工作区回到 `deos-workspaces` 的 `10.88.0.2/16`，旧的 `DW-*` 链、网桥和 conflist 被释放；随后切回 isolated，恢复 `10.89.56.26/30`。
- 自动化：两端 `go test ./...`、契约校验、`npm run lint`、`typecheck`、95 项 Web 单测、生产构建及改动文件 prettier 通过。
- 环境适配：构建期 `proxy.golang.org` 不可达，临时给启动器的 Go 构建容器注入 `GOPROXY=https://goproxy.cn,direct`，验收后已还原，源码未改。探针使用平台网络上的 socat。
- 未覆盖：生产 Kubernetes/NetworkPolicy、域名/DNS 白名单、ICMP、cap-drop、IPv6 出站、容量长稳；`shared` 模式仍是共享网桥加 iptables 护栏。

### 2026 年 12 月 1 日 本地工作区运行时复验

源码基线为本地 `main` 的 `a37cb9e`，工作分支 `fix/workspace-local-runtime`；测试入口适配提交 `3e6d4c8`。Windows 11 + Docker Desktop（Linux amd64），PowerShell 7.7.0（既有用户级安装），新实例 `ws-local-1`，端口 Web 15375 / API 15381 / Node 15383 / Database 15579，默认 `-NetworkMode isolated`，节点后端 `nerdctl`。构建期模块代理可用，未注入 `GOPROXY`，源码未改。

- 就绪：控制面与节点 `/readyz` 均 200，节点返回 `backend=nerdctl`，`/console/os` 返回 200；迁移种子账号 `demo@deos.local` 登录成功。
- 启动与重试：`POST …/workspaces` 返回 201；`start` 返回 200 并到达 `ready`。重复 `start` 返回 200，`id`、`workloadId`、`volumeId` 同为 `d741830b-0e8b-48f2-89e7-b6319dbac05c`，代次保持 1。节点容器 `40563dc7…` 为 `running`，用户 `65532:65532`，隔离网络 `deos-ws-66068713`，地址 `10.89.28.78`，`/workspace` 绑定该工作区的持久目录。验收期间 Docker Desktop 引擎重启一次；重新启动同一实例后，数据库与卷中仍读回同一工作区与代次。
- 终端与文件：正式 Chromium 用例经控制面 PTY 执行 `uname -s`（Linux）与 `id -u`（65532），在 `/workspace` 写入验收文件；文件 API 与文件窗口读回相同字节。独立 WebSocket 复核输出 `Linux 65532 /workspace`；关闭终端窗口后会话结束，同一票据重连被拒绝。
- 停止与恢复：`stop` 返回 200，代次 2，节点容器移除；停止期间文件 API 仍返回原字节。重新 `start` 返回 200，代次 3，工作区、工作负载与卷标识不变，新容器 `b6ead222…`，PID 1 启动时刻更新，文件和 `cat` 均读回原内容。
- 受控 Web 入口：登记 8080 返回 201，未注册 8081 返回 404；创建会话 201，来源为 `http://ws-<sessionId>.localhost:15375`。`entryUrl` 首次兑换 302，写入仅该主机、`HttpOnly`、`SameSite=Lax` 的 `deos_web_session`；页面返回 `LOCAL_WEB_OK`。票据重放与匿名访问均 401；同组织 viewer 读取工作区与创建会话均 404，跨租户创建 403，匿名创建 401；停止后旧入口与新建会话均 409，重启后新会话 201。`workspace_web_apps` 记录端口 8080，审计包含 `workspace.web_session.create`、`terminal.open` 与 `terminal.close`。
- 自动化：`npm run test:e2e:formal-workspace` 通过（`workspace.spec.ts` 1 passed / 1 skipped，11.7s）；`network.spec.ts` 因未设置 `DEOS_WORKSPACE_E2E_EGRESS_PROBE` 跳过。控制面与节点 `go test ./...` 在 Go 1.26.11 Linux 容器内通过。改动测试文件通过 ESLint 和 `prettier --end-of-line crlf`；`npm run format:check` 在 CRLF 工作树仍列出既有文件差异。
- 测试入口适配（仅测试，产品代码未改）：桌面精简后快捷方式可访问名为 `打开<应用>`，由键盘或双击启动；设置页“已停止”“运行中”各有两个同文本节点；顶层系统设置会遮挡终端关闭按钮。用例改为用 `打开<应用>` 与 Enter 启动、读取首个状态节点，并先关闭设置再关闭终端后重新打开设置执行启动。
- 未覆盖：每工作区网络隔离与出站白名单（本轮未设探针）、容量与长稳、其他浏览器、生产网络策略、域名与 TLS。
- 验收结束后用 `-Action Stop -Instance ws-local-1` 停止实例，卷保留。

### 2026 年 12 月 1 日 容量、备份恢复与关闭开关

实例 `ws-capacity-1`（Web 17375 / API 17381 / Node 17383 / DB 17579），源码合入本地 `main` 的 `fcf8ece`、`d6d8349`、`c86c455`。

- 容量：`scripts/workspace-capacity.mjs` 跑 1/2/4/8 并发各 3 轮。零启动失败、零 OOM、零上传/任务失败；冷启 P50/P95 为 460/570、667/1,234、1,203/2,365、2,271/4,513 ms；终端往返 P95 19–20 ms；停止 P50 142/192/290/559 ms。8 并发冷启 P95 超过 3 秒候选门槛，建议并发冷启上限 4。详见[容量清单](../linux-workspace-capacity-checklist.md#本地容量实测记录2026-12-01)。
- 备份恢复：同一时间点快照 `state.tar` 65,187,840 字节、`db.tar` 70,963,200 字节；恢复到隔离卷后数据库计数与工作区行一致，文件哈希、字节、`65532:65532` 所有者、权限和配额元数据一致。停止/重建与完整实例重启后文件可读，终端往返 16 ms。详见[备份恢复手册](workspace-backup-restore.md)。
- 关闭开关：移除 `WORKSPACE_WEB_ORIGIN` 并重建 API 后，新 Web 会话 503 `WEB_ENTRY_DISABLED`、旧入口 404，文件 200、终端 201；恢复配置后 201。终端没有配置级关闭开关，记录为缺口。详见[运营手册](workspace-ops.md#6-本次核查结果2026-12-01)。
- 未覆盖：2 核 2 GiB 目标主机、XFS 硬配额、12/16 并发、24 小时长稳、团队权限矩阵、HTTPS/成功 SHA、`no-new-privileges`/cap-drop 和更强沙箱。

### 2026 年 12 月 2 日 外置节点与终端开关

以 `8512234` 为基线，Windows Docker Desktop 的独立实例 `os-runtime-delivery` 使用 Linux amd64、nerdctl、隔离网络和 PostgreSQL。Web、控制面、节点分别绑定本机端口 19375、19381、19383。正式 Chromium 工作区用例通过，覆盖真实终端写入、停机读回、重启后标识和内容核对，以及容器 Web 入口。

使用同一节点、数据库和控制面二进制另起控制面，设置 `WORKSPACE_TERMINAL_ENABLED=false`。授权用户新建终端与 WebSocket 接入返回 503，匿名创建返回 401，文件列表返回 200。开启的控制面创建和关闭会话分别返回 201 和 200。Go 回归验证关闭开关后可显式关闭同一进程内已有会话。使用三组本地账号另验团队文件访问，同组织非成员返回 404，加入成员后 200，移除后 404，跨组织账号 403。生产主机的实际路由、容量和部署 SHA 仍须在目标环境验收。

### 2026 年 12 月 4 日 团队终端撤权与个人程序版本切换

基线 `fdeaa27`，验收代码 `9c0a14d`。Windows Docker Desktop 的独立实例 `smoke-0d1ef5e1d5aa` 使用 Linux amd64、单控制面、PostgreSQL 16 和 nerdctl/containerd 2.2.0，以 Chrome 158 执行 `formal-workspace-smoke.ps1 -VerifyAccessAndProgramSwitch`。

- 旧基线复核了两处缺陷。团队成员被移除后终端连接仍打开，应用切换时两个运行容器同时以读写方式挂载同一正式卷。
- 修复后，Chromium 正式工作区冒烟通过 1 项，覆盖终端写入、文件核对、停启和稳定卷标识。团队成员撤权后实测 9 毫秒观测到旧 WebSocket 关闭，随后新建终端返回 `404`。
- 个人应用从 v1 切换到 v2，两次并发打开后回退到 v1。节点只观测到一个容器以读写方式挂载原正式卷。预览使用独立临时数据，回退读到 v2 保存的记录。
- 四个 Go 模块的测试和 `vet`、终端与节点并发回归的竞态检测、隔离 PostgreSQL 控制面全量及正式版本行锁回归、`npm run check` 与契约校验均通过。验收实例已停止，保留本次专用卷。生产发布和跨控制面实例的终端撤权未验收。

### 2026 年 12 月 4 日 节点重启后的容器停止确认

基线 `63f1123`，验收代码 `e8f89e0`。Windows Docker Desktop 的独立实例 `smoke-a39d9b299eae` 使用 Linux amd64、隔离 PostgreSQL 16、nerdctl/containerd 2.2.0 和 Chrome 158。运行 `formal-workspace-smoke.ps1 -VerifyStopRecovery -VerifyAccessAndProgramSwitch`，工作区浏览器冒烟、节点停止恢复和两个 P1 回归共 4 项通过。

- 旧基线复现了停止意图已持久化、容器仍在运行时中断 node-agent 的场景。节点重启后报告 `stopped`，真实 nerdctl 仍列出运行容器。
- 修复后，以同一方式中断 node-agent，containerd PID 保持不变。节点报告已停止时，nerdctl 已确认旧容器退出，控制面也报告已停止。重新启动工作区后容器 ID 更新，工作区、负载和卷标识一致，Files API 和新容器内均读回相同数据。
- Linux 上四个 Go 模块的测试与 `vet` 通过，定向竞态检测覆盖停止确认失败及旧回调。验收实例已停止并保留独立卷。生产发布与多控制面故障恢复未验收。

### 2026 年 12 月 4 日 账号停用与团队应用连接撤权

基线为 `db76c4b`，真实验收检出为 `a42d398`。Windows Docker Desktop 上的隔离实例 `smoke-707292ce3a6a` 使用 Linux amd64、单控制面、PostgreSQL 16.16、nerdctl/containerd 2.2.0 和 Chrome 158.0.8127.107。两名测试账号独立登录，应用隔离域名上的 Cookie 和待用票据由 Chromium 直接验证。

- **账号停用**。从发出请求起，14 毫秒观测到旧终端关闭，35 毫秒观测到已有应用 WebSocket 关闭。停用后旧 Cookie 返回 `401`。重新启用后，原 Cookie 和未兑换票据均返回 `401`，新会话可用。Go 回归同时覆盖待用终端票据、单条和批量审批、签发与停用并发。
- **移除团队成员**。从发出请求起，26 毫秒观测到该成员的应用 WebSocket 关闭。所有者仍能在已有连接上输入并读取回显。成员重新加入后，旧 Cookie 仍返回 `401`，新会话可用。
- 真实 Chromium 验收共 3 项通过，另实跑原有终端撤权和个人应用单写交接 2 项。四个 Linux Go 模块的测试与 `vet`、终端与 Web 撤权的三轮竞态检测、隔离 PostgreSQL 控制面全量、304 项 Web 单测和生产构建均通过。OpenAPI `0.35.3` 兼容门禁仍为原有 53 项差异、0 项新增，差异清单保留。
- 验收容器和专用网桥已清理，保留诊断卷。本轮验证覆盖单控制面本地环境，未推送或发布。

### 2026 年 12 月 4 日 人机协作室持久卷与撤权

基线 `be3a594`，控制面验收提交 `040a486`，桌面应用提交 `920c53f`。Windows Docker Desktop 上的隔离实例 `qiyao-room-a41bf0` 使用 PostgreSQL 16、Linux amd64、nerdctl/containerd 2.2.0。使用同组织房主和普通成员、一个异组织账号以及合成文件。Playwright 的 HTTP 验收经过本地 WebOS 代理和真实 node-agent。

- 同组织成员加入后可讨论和下载。同一作者并发重试同一消息只保留一条。异组织账号读取房间返回 `404`。房主移除成员后，该成员的房间列表移除该房间，原消息、产物列表和固定文件链接均返回 `404`。
- 同一次文件分享重试返回相同产物和文件 ID，节点卷只存在一份副本。修改原文件并重启 node-agent 后，成员仍读到原始副本，成员账户读取作者个人工作区文件继续返回 `404`。
- 隔离 PostgreSQL 的应用角色用例覆盖无身份和跨组织的 RLS 拒绝、节点写入成功后应答丢失、重试冲突以及两份实际运行记录的来源校验。桌面组件测试覆盖关闭后重开、成员变更、多个产物及简报分享重试。
- 应用市场发布、从已注册目录启动的浏览器验收和生产发布由整版交付统一验收。本次验收使用独立本地容器与卷，实例已停止。

复跑时用 [本地正式 Linux 启动器](../../deploy/local/formal-linux.ps1) 创建名为 `qiyao-room-<标识>` 的独立实例，使用独立端口并设置 `DEOS_FORMAL_COLLABORATION_INSTANCE`、`DEOS_WORKSPACE_E2E_URL`、`DEOS_WORKSPACE_E2E_NODE_URL` 及本地测试账号环境变量。运行 `npm run test:e2e:formal-workspace -- collaboration-room.spec.ts`。用例重启该实例的 node-agent 并保留节点状态卷。

### 2026 年 12 月 6 日 每用户 AI 引擎

工作分支为 `feat/per-user-ai-engine`，验收代码 `585e1b1`（基线本地 `main@5f0bc8b`）。Windows 11 + Docker Desktop（Linux amd64），Compose 项目 `qiyao-local-dev`，使用 `compose.yaml`、`compose-qiyao-ai-engine.yaml` 与 `compose-qiyao-programs.yaml` 三层配置；PostgreSQL 16、node-agent nerdctl/containerd 后端、工作区镜像内 `node v24.23.0`。API 与巡星工作器均由 `api-state` 卷中的 Go 二进制运行。

准备步骤：`npm run compose:full:stop` 停止服务并保留卷；`pwsh -File deploy/local/compose-rebuild.ps1 -Action Build` 重建控制面、网关、巡星工作器和迁移二进制（构建期 `proxy.golang.org` 不可达，使用 `DEOS_LOCAL_GO_MODULE_DOWNLOAD` 指向本机 Go 模块下载缓存）；启动 PostgreSQL 后运行同一脚本的 `-Action Migrate`，应用 `workspaces.ai_engine_enabled`；用 `GOOS=linux GOARCH=amd64 CGO_ENABLED=0` 将 `apps/node-agent` 交叉编译到 `%LOCALAPPDATA%/DeosFormalRuntime/xunxing-v0/artifacts/node-agent`；工作区镜像按上文「工作区镜像准备」重建并导出 `workspace.tar`，节点启动时通过 `nerdctl load` 导入；`npm run compose:full` 启动全部服务。节点启动日志显示 `Loaded image: deos/linux-workspace:local`，容器内 `node --version` 为 `v24.23.0`。

本实例只播种 `demo@deos.local`；验收在同组织新建 `viewer@deos.local` 及其个人工作区作为启用账号，demo 工作区作为未启用账号。两者均为个人工作区，各自只有自己的所有者可管理。

1. **执行位置与未启用拒绝**。viewer 工作区开启「AI 引擎」后发起个人应用构建，运行期间在节点执行 `nerdctl exec deos-b5c78c05-… ps` 可见 `node --permission --allow-fs-read=/run/deos-engine/<hash>.cjs /run/deos-engine/<hash>.cjs`，会话状态由 `running` 变为 `succeeded`；同一时刻巡星工作器容器内没有该 `node --permission` 进程。demo 工作区保持默认关闭，构建被接受后以 `failed` 结束，正文为 `请先在工作区设置中启用 AI 引擎`。两项均符合预期。
2. **开关关闭与恢复**。在 viewer 工作区关闭开关后，新构建以相同提示失败；重新开启后新构建再次成功。策略更新分别返回 200。
3. **进程退出与重复构建**。首个构建结束后，工作区容器内 `ps` 只剩 `ttyd` 和 `ps`，不再有引擎进程；随后同一容器完成第二次成功构建，工作区、工作负载与卷标识保持不变。
4. **唤醒（替代自动空闲回收）**。本机 Compose 未设置 `SCHEDULER_DATABASE_URL`，控制面报告 `idleAvailable=false`，自动空闲回收器未启用；同时运行时策略接口会以 `WORKSPACE_IDLE_POLICY_UNAVAILABLE` 拒绝设置空闲超时。验收直接在本地数据库中把 viewer 工作区的 `idle_timeout_seconds` 设为 600，再通过 `POST …/stop` 手动停止工作区（代次 2、`stopped/stopped`）。随后发起构建，工作区被唤醒为 `running/ready`（代次 3），容器内再次出现引擎进程并以 `succeeded` 结束。该步骤替代自动空闲停止后的唤醒路径，自动回收器本身未运行。
5. **并发同一工作区**。额外启动一个使用同一队列、同一 `api-state` 与对话框配置卷的巡星工作器实例，随后并行提交两个使用不同 `Idempotency-Key` 的构建。两个运行中一个保持 `running` 并最终 `succeeded`，另一个在数秒内 `failed`（工作区引擎锁被占用，可重试）。验收后已移除临时工作器实例。
6. **`worker` 模式回归**。未再启动整套 `worker` 模式栈；该模式由 `go -C apps/control-plane test ./internal/config` 的模式推导与 `AIEngineEnabled` 用例，以及工作器既有单元测试覆盖。源码未改变 `worker` 的本地进程路径。
7. **团队工作区限制**。团队工作区的策略视图返回 `aiEngineAvailable=false`；尝试开启返回 HTTP 400 `VALIDATION_ERROR`，说明只能为个人工作区启用。个人工作区在 `workspace` 模式下返回 `aiEngineAvailable=true`。

回归检查（Windows，除注明外）：`go -C apps/control-plane test ./internal/httpapi ./internal/cloudagent/... -count=1` 与 `go -C apps/control-plane test ./internal/config -count=1` 通过。`go -C apps/node-agent test ./... -count=1` 在 Windows 无法构建 `internal/runtime`、`internal/httpapi`、`cmd/node-agent`（依赖 `syscall.Setpgid`、`syscall.Kill`、`SIGSTOP`/`SIGCONT`），`internal/cgroup` 因 Windows 临时目录清理语义失败；改在 `golang:1.26.11-bookworm` Linux 容器内执行，全部包通过。`npm run test:contracts`、`npm run typecheck` 通过。`npm run test:web` 1129 项中 2 项超时（`src/App.test.tsx` 的历史导航用例，默认 5 秒上限下耗时约 5.5 秒）；该文件本轮未改动，使用 `--testTimeout=20000` 后 20 项全部通过，判定为与本变更无关的既有时序问题。验收共发起 4 次实际调用模型的成功构建，未做压力测试。

已知限制与未验证项：本机自动空闲回收器未启用，唤醒通过手动停止验证；旧实例中已存在的工作区容器在控制面升级后的下一次启动或构建时，由 reconciliation 比较当前 profile 的镜像、`tmpfs`、挂载与资源限制并删除重建容器，持久卷在宿主侧保留，重建发生在该次启动或构建时；并发失败沿用通用失败文案，没有单独的「引擎忙」提示；Web 设置页开关的浏览器交互未单独执行，开关可用性与团队限制由 API 和策略视图核对；云端 `deploy/cloud` 的 services 镜像未包含 node，生产尚未启用该模式。

### 2026 年 12 月 6 日 修复后重建与启动

本地 `main@faddfdc`（每用户 AI 引擎修复波合并后的提交）。环境与持久卷沿用上一条记录；工作区镜像未变化，继续使用已导出的 `workspace.tar`。

按 [本地开发一键启动](../development.md#本地开发一键启动) 的重建步骤执行：`npm run compose:full:stop`，`compose-rebuild.ps1 -Action Build`（`DEOS_LOCAL_GO_MODULE_DOWNLOAD` 指向本机模块下载缓存），启动 PostgreSQL 后执行 `-Action Migrate`，交叉编译 `node-agent` 到节点制品目录，最后 `npm run compose:full`。节点启动日志显示 `Loaded image: deos/linux-workspace:local`。

- 七个服务全部 `healthy`；`api` 与 `dialog-worker` 的 `DEOS_QIYAO_AI_ENGINE_MODE` 均为 `workspace`，卷内 `control-plane`、`cloud-agent-worker` 二进制时间与本次构建一致（`Dec 6 08:44` UTC）。
- 数据库存在 `workspaces.ai_engine_enabled` 列。
- 节点镜像内 `node --version` 为 `v24.23.0`。
- demo 个人工作区的运行时策略返回 `aiEngineAvailable=true`、`aiEngineEnabled=true`；团队工作区返回 `aiEngineAvailable=false`、`aiEngineEnabled=false`。
- 节点恢复的 demo 工作区容器已按当前 profile 重建：`/proc/mounts` 中 `/run/deos-engine` 为 `tmpfs rw,nosuid,nodev,noexec,size=8192k,mode=711`，容器内 `node --version` 为 `v24.23.0`。

未验证项：本轮未发起模型构建；引擎端到端结果沿用上一条验收记录，修复波只调整了失败文案、日志与工作区 profile 一致性。自动空闲回收器在本机 Compose 中仍未启用；云端 `workspace` 模式尚未开启。

### 2026 年 12 月 7 日 工作区与程序 AI 接入（本地 Compose 布线已验，真实实例待验）

基线 `c23ee77`，实现提交 `94c5eae`、`f1e63b4`，本修复提交为 `fix: make workspace AI compose opt-in by overlay`（工作分支 `feat/workspace-ai-access`）。Windows 11 + Docker Desktop（Linux amd64）的现有 Compose 项目 `qiyao-local-dev`，节点后端 `nerdctl`。本轮不调用付费模型。

**启用方式（默认关闭，按叠加文件选择）**。`npm run compose:full` 与 `npm run compose:full:stop` 仍只加载 `compose.yaml`、`compose-qiyao-ai-engine.yaml`、`compose-qiyao-programs.yaml`，不声明任何 AI 网络或 AI 变量，运行时行为与之前完全一致。需要本地 AI 接入时改用独立的第四层配置：

```bash
# 可选：export AI_DEFAULT_MODEL=<已发布的 chat 模型 ID>
npm run compose:ai
# 停止同一文件集：npm run compose:ai:stop
```

`compose:ai` 在 `compose:full` 的三层之后追加 `deploy/local/compose-qiyao-workspace-ai.yaml`。该叠加文件设置 `DEOS_LOCAL_WORKSPACE_AI='1'` 与 `DEOS_LOCAL_AI_PROXY_HOST=172.31.240.10`（api、dialog-worker、node 均可见，因此无需在 shell 中设置开关），声明项目本地 `ai` 网络（子网 `172.31.240.0/24`，api `172.31.240.10`、node `172.31.240.11`），并给 api/node 的 backend 连接加 `gw_priority: 100` 以保留原默认路由。`compose-node.sh` 用 `ip route get 172.31.240.10` 找到到达代理的接口并设为 `NODE_EGRESS_UPLINK`，使程序与工作区的出站 MASQUERADE 走该接口；开启 AI 时节点的出站 NAT 与白名单出口固定到该接口，若同时使用工作区出站白名单，仅能经该接口路由的目标可用，位于其他 Docker 子网内的目标可能被拒绝（不加载该叠加文件时不受影响）。脚本内的开关判断保留为第二道防线：`compose-api.sh` 导出 `AI_PROXY_ADDR=172.31.240.10:18983`、`AI_PROXY_URL=http://172.31.240.10:18983/ai/v1`、工作区 allowlist 追加 `172.31.240.10/32:tcp:18983` 和主密钥；`compose-dialog-worker.sh` 导出同一 `AI_PROXY_URL`、可选 `AI_DEFAULT_MODEL`、同一主密钥与 allowlist；`compose-node.sh` 导出 `PROGRAM_AI_EGRESS=172.31.240.10/32:18983`。主密钥在缺失时生成到 `api-state` 卷的 `runtime/workspace-ai-master.key`（`0600`），不打印、不入库、不写入仓库。**丢失该卷后已封存的令牌无法解密，需要重新创建密钥。**

**本轮已通过（本地布线，不启动新整版）**

- `docker compose -f deploy/local/compose.yaml -f deploy/local/compose-qiyao-ai-engine.yaml -f deploy/local/compose-qiyao-programs.yaml config --quiet`（`compose:full` 文件集）通过；该文件集的合并配置与 `--dry-run up -d --no-build` 均未出现 `qiyao-local-dev_ai` 网络。
- 追加 `-f deploy/local/compose-qiyao-workspace-ai.yaml` 后 `config --quiet` 通过；合并配置含 `ai` 网络 `172.31.240.0/24`、api `172.31.240.10`、node `172.31.240.11`、`DEOS_LOCAL_WORKSPACE_AI=1`、`DEOS_LOCAL_AI_PROXY_HOST=172.31.240.10` 与 backend `gw_priority: 100`；`--dry-run up -d --no-build` 输出 `Network qiyao-local-dev_ai Creating`。
- `bash -n deploy/local/compose-api.sh`、`bash -n deploy/local/compose-dialog-worker.sh`、`sh -n deploy/local/compose-node.sh` 通过。
- 在 `golang:1.26.11-bookworm` Linux 容器内执行 `compose-api.sh` 的同一段导出逻辑（临时脚本，不入库）：空 allowlist 追加为 `172.31.240.10/32:tcp:18983`，已含该项时去重，已有其他项时追加；生成的密钥为 44 字符 base64（32 字节），文件权限 `0600`。
- 本机残留的 Docker 网络 `deos-formal-net-app-market-preview` 使用 `172.31.0.0/16`，与叠加文件中的 `172.31.240.0/24` 重叠。`compose:full` 不加载该叠加文件，不受影响；在本机运行 `compose:ai` 前需先处理该过期网络（本轮未删除，需确认其归属）。其余现有网络无重叠。

**真实实例验收（待验）**。用例为 `tests/formal-workspace/workspace-ai.test.mjs`，是 `node:test` 套件而非 Playwright 规格，Playwright 配置已忽略 `*.test.mjs`。未设置 `DEOS_FORMAL_INSTANCE` 时只登记一条跳过用例。在具备以下环境后运行：

```bash
DEOS_FORMAL_INSTANCE=smoke-<12 位十六进制> \
DEOS_WORKSPACE_E2E_URL=http://127.0.0.1:<Web 端口> \
DEOS_WORKSPACE_E2E_NODE_URL=http://127.0.0.1:<Node 端口> \
DEOS_WORKSPACE_E2E_EMAIL=... DEOS_WORKSPACE_E2E_PASSWORD=... \
node --test tests/formal-workspace/workspace-ai.test.mjs
```

前置条件：

- Linux amd64 Docker Desktop，节点后端 `nerdctl`，节点已导入 `python:3.12-alpine`；`LOCALAPPDATA/DeosFormalRuntime/<实例>/runtime.env` 由实例启动器生成并存在。
- 该实例的控制面带 `AI_PROXY_ADDR`、`AI_PROXY_URL`（字面量 `http://<IPv4>:<port>/ai/v1`）、`WORKSPACE_AI_KEY_MASTER_KEY`，可选 `AI_DEFAULT_MODEL`；节点带 `PROGRAM_AI_EGRESS=<同一 IPv4>/32:<同一端口>`；个人工作区的 `WORKSPACE_EGRESS_ALLOWLIST` 含同一地址与端口。
- 上面的 `172.31.240.10` 仅适用于 `compose:ai` 栈。正式实例必须使用该实例控制面实际绑定的 IPv4，并让 `AI_PROXY_URL`、`PROGRAM_AI_EGRESS` 与工作区 allowlist 指向同一地址；或在实例中挂载 `172.31.240.0/24` 网络并给控制面静态地址 `172.31.240.10`。只把示例地址写入配置而不存在该网络会导致控制面 AI 代理绑定失败。
- 控制面的 AI 网关需至少发布一个启用、具备 `chat` 能力且有 chat 计价的 official 模型，`GET /ai/v1/models` 才非空。
- 当前 `deploy/local/formal-linux.ps1` 尚未透传上述 AI 变量（本轮未修改启动器）。启动实例后需在 `control.env`、`node.env` 等实例环境文件中注入对应变量并重启相应容器，再执行用例；缺少变量时用例会在工作区容器或程序容器的 `DEOS_AI_BASE_URL` 断言处明确失败，不会误报通过。
- `DEOS_AI_MODEL` 只在部署配置了 `AI_DEFAULT_MODEL` 时注入。需要断言精确模型值时，部署设置 `AI_DEFAULT_MODEL=<模型 ID>`，并给用例设置 `DEOS_FORMAL_AI_MODEL=<同一模型 ID>`；未配置 `AI_DEFAULT_MODEL` 时容器可以没有 `DEOS_AI_MODEL`，程序容器只校验 `DEOS_AI_BASE_URL`、`DEOS_AI_API_KEY`、`DEOS_PROGRAM_ID` 三项，工作区容器只校验 `DEOS_AI_BASE_URL`、`DEOS_AI_API_KEY` 两项；若该变量存在则要求非空。

用例通过标准：个人工作区容器 `Env` 含 `DEOS_AI_BASE_URL`、`dwk_` 前缀的 `DEOS_AI_API_KEY`，配置了 `AI_DEFAULT_MODEL` 时还含非空 `DEOS_AI_MODEL`，且不含 `DEOS_PROGRAM_ID`；程序容器 `Env` 含 `DEOS_AI_BASE_URL`、`dwk_` 前缀的 `DEOS_AI_API_KEY`、`DEOS_PROGRAM_ID`，配置了 `AI_DEFAULT_MODEL` 时还含非空 `DEOS_AI_MODEL`（设置 `DEOS_FORMAL_AI_MODEL` 时须等于该值）；容器内 `GET $DEOS_AI_BASE_URL/models` 返回 `200` 且模型列表非空；容器内连接字面量外部地址 `1.1.1.1:80` 超时或被拒；程序首页与 `/healthz` 经窗口入口返回成功；通过管理接口吊销默认密钥后同一 `/models` 调用返回 `401`，容器保持运行且健康检查仍成功。全程不调用付费模型。

本轮未执行真实实例验收：当前没有已注入 AI 变量的可用正式实例和对应凭据，且按任务约束不为声称已运行而重建整套 Compose 或伪造结果。上述布线检查为本轮实际输出，真实容器结果待具备环境后补齐。
