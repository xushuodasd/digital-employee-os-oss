# 通过 GitHub 发布到生产主机

GitHub Actions 构建并扫描 Postgres、应用服务、Web 和工作区四个 `linux/amd64` 镜像。通过扫描的主分支镜像发布到私有 GitHub Container Registry（GHCR）。生产主机从 `deploy/production` 获取已批准的配置，按发布清单中的 SHA-256 摘要拉取镜像，执行数据库迁移和健康检查。主机配置、凭据和持久化目录位于 Git 工作区外。

## GitHub 侧发布

以下为自建环境的操作模板。请将 `YOUR-OWNER/YOUR-REPOSITORY` 换成自己的部署仓库，核对仓库权限、GHCR 访问和目标主机后再启用自动化。向主分支推送会触发镜像发布流程。

1. 在 PR 上核对 `production-images-pr` 的构建、扫描和 [候选镜像演练](#候选镜像演练)。Trivy 发现已有修复的 HIGH 或 CRITICAL 漏洞时，检查失败。通过 PR 审查和 CI 后，将变更合并到 `main`。
2. 等待合入提交的 `ci` 推送检查通过。该运行的 `production-images` 作业将扫描及演练通过的镜像推送到私有 GHCR，并为当前 SHA 和运行尝试上传 `production-images-<sha>-<attempt>` 清单产物。
3. 在 **Actions → Promote production → Run workflow** 选择 `main` 并运行。工作流核对触发时的 `main` SHA、该 SHA 的最新推送 CI 和同一次运行尝试的清单，先创建指向该提交的附注标签 `deos-release/<sha>`，再把 `deploy/production` 快进到同一提交。期间 `main` 已前进时，从最新的 `main` 重新触发。
4. 核对晋级摘要中的 SHA。主机每五分钟检查一次。上线后核对 `last-successful-sha`、数据库迁移、外部 HTTPS 和七曜桌面登录，详见 [上线验收](#上线验收)。

发布清单首次包含工作区镜像（第 4 个键），或本次发布首次引入 `workspace-node` 子命令时，主机上的旧部署器会拒绝 4 键清单。晋级后、主机首次拉取该发布前，须按[后续操作](#后续操作)先从同一个已批准 SHA 安装 `/usr/local/sbin/deos-deploy`。

当清单缺失或过期时，在对应的主分支推送 CI 中选择 **Re-run all jobs**，让本次运行尝试重新构建镜像。仅重跑失败作业可能不会生成当次清单。已晋级的标签记录该 SHA 首次批准的镜像摘要。已存在且内容相同的标签可重复使用。标签冲突时查明原因，通过新 PR 生成新的提交和发布记录。

限制可修改仓库与 Actions 的维护者。仓库套餐支持时，核实 `main`、生产分支和发布标签的保护规则已生效，限制标签创建并禁止覆盖和删除，同时允许晋级作业创建标签、快进生产分支。在规则未启用或无法核实时，主机首次看到某个发布标签时信任有权更新生产分支和标签的仓库写入者。主机记录标签对象后可拒绝标签移动。PR 镜像检查只读，主分支镜像发布作业使用 `packages: write`，晋级作业使用 `contents: write`。GHCR 包应关联私有源码仓库并保持私有。 [GitHub 包权限](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility) · [GitHub Git 引用 API](https://docs.github.com/en/rest/git/refs)

## 候选镜像演练

CI 在镜像扫描通过后，用同次构建的 Postgres、services 和 web 镜像启动默认生产 Compose 服务，并用第四个 workspace 镜像验收真实 Linux 工作区。默认栈使用临时数据库、模拟网关和内部网络，通过 Web 镜像核对迁移退出状态、`/readyz`、`/v1/version`、WebOS HTML 与 JavaScript，以及匿名访问 `/v1/me` 返回 401。

工作区验收使用 services 候选镜像中的 node-agent、nerdctl 和 CNI，在一次性 Linux 节点中运行 containerd。通过控制面创建并启动工作区，在持久卷写入本次验收数据，再停止并启动同一工作区。只有标识与文件内容均通过校验才继续发布镜像、生成发布清单。运行本地完整演练前，先准备下列固定摘要的节点宿主镜像。Docker 需支持 Linux amd64 特权容器。

同一脚本也可在本机运行。省略 `--workspace-image` 时仅检查默认栈。传入该参数时，脚本另建临时镜像标签，将指定的工作区候选镜像导入节点内的 containerd，并在演练结束后清理。Linux 默认使用本机 `/var/run/docker.sock`；Windows Docker Desktop 必须显式传入本机命名管道（如 `npipe:////./pipe/docker_engine`，也可用 `npipe:////./pipe/dockerDesktopLinuxEngine`）。只接受本机 Unix socket 或这两个本机命名管道，显式 `--docker-host` 必须匹配；TCP、SSH 等远程 Docker 主机和远程上下文一律拒绝。Windows 子进程只继承 PATH 与必要的系统目录，并显式使用空的临时 Compose env 文件；不继承调用方的 `DOCKER_HOST`、`DOCKER_CONTEXT`、凭据或 Compose profile，只把已校验的本机端点写入子进程 `DOCKER_HOST`。Windows 上隔离的 `DOCKER_CONFIG` 默认找不到 Docker Desktop 的 Compose v2 插件；脚本只从实际执行的 `docker.exe` 安装目录查找其 `cli-plugins` 同级目录，并在访问文件系统前拒绝 UNC、设备和相对路径，不再接受任意自定义插件目录。找到后只把该目录写入临时 `config.json` 的 `cliPluginsExtraDirs`，不读取或复制调用方配置、上下文和凭据。

Linux 使用 CI 的固定 `:ci` 标签：

```bash
docker pull docker:29-dind@sha256:fbbc96e0af32cdc190aff92ba97a1281a115351a723afe21af78879cc55126b0
curl -fL https://github.com/containerd/containerd/releases/download/v2.2.0/containerd-static-2.2.0-linux-amd64.tar.gz -o /tmp/deos-containerd-2.2.0.tar.gz
python3 -B deploy/cloud/rehearse_candidate.py "$(git rev-parse HEAD)" --workspace-image deos/release-workspace:ci --containerd-archive /tmp/deos-containerd-2.2.0.tar.gz
```

Windows Docker Desktop 本地模拟演练（需使用 Linux 容器模式）需显式指定本机命名管道，`docker_engine` 不存在时改用 `npipe:////./pipe/dockerDesktopLinuxEngine`；若本地镜像使用其他精确标签，分别传入四个镜像引用。Docker Desktop 默认地址池耗尽时，可再加 `--network-subnet`（别名 `--network-cidr`）传入一个未使用的 RFC1918 IPv4 `/24`；脚本仅通过临时目录中的 Compose JSON 覆盖文件把该 `/24` 划成四个 `/28`，分别固定给 backend、frontend、egress、node 网络，仍要求渲染出的网络为内部 bridge，不改动其他项目或网络。默认 profile 不启动巡星对话 worker 时，Compose 会省略未使用的 node 网络；脚本按实际渲染的 backend、frontend、egress 校验对应固定网段，只有 node 仍被渲染时才额外校验其固定网段，其他网络一律拒绝。默认 Linux CI 演练不设置该参数。

```powershell
python -B deploy/cloud/rehearse_candidate.py REPLACE_WITH_FULL_SHA `
  --docker-host npipe:////./pipe/docker_engine `
  --postgres-image deos/release-postgres:local-baseline `
  --services-image deos/release-services:local-baseline `
  --web-image deos/release-web:local-baseline `
  --workspace-image deos/release-workspace:local-baseline `
  --containerd-archive C:/path/to/containerd-static-2.2.0-linux-amd64.tar.gz `
  --network-subnet 10.213.7.0/24
```

将示例中的归档路径替换为本地文件。也可以复用真实工作区启动器保存的 `DeosFormalRuntime/<实例>/artifacts/containerd.tar.gz`。节点会在解包前核对归档的 SHA-256，使用同一版本的 containerd、shim 和 ctr。脚本从实际执行的 `docker.exe` 所在安装目录查找 Compose v2 插件。

传入的候选镜像都必须已存在于本机，且为 `linux/amd64`、标签 `org.opencontainers.image.revision` 等于完整 SHA 的候选镜像（本地构建时带上与 CI 相同的该标签）；脚本只做本机 `image inspect --platform linux/amd64`，核对 OS、架构与 revision 标签。镜像引擎返回平台清单 `Descriptor` 时，脚本用其摘要精确匹配容器 `inspect` 报告的 `ImageManifestDescriptor`，不会仅凭顶层 OCI index 或标签接受镜像，索引存储报告清单时容器也必须报告同一清单；没有索引存储的旧版 Linux 引擎则严格要求容器镜像 ID 等于被检查的本地镜像 ID。演练使用唯一项目、仅内部网络、只读模拟网关和空发行目录挂载、隔离临时目录，结束后只清理本次项目容器和卷，不删除其他路径。生产 HTTPS、现有数据库升级、供应商、可选巡星工作器和 Windows 客户端仍按各自的验收流程验证。

## 首次设置主机

需要 Linux x86_64、systemd、Docker Engine、Docker Compose v2、Git、OpenSSH、curl、Python 3 和 `flock`。Compose 需支持 `!reset` 和 `up --wait`，已使用 v2.26.1 验证生产配置。主机需要访问 GitHub SSH 和 GHCR，生产端点应已配置 HTTPS。以下命令在主机的 root shell 执行。

### 1. 配置只读访问

```sh
umask 077
install -d -m 0700 /etc/deos /opt/deos/source
ssh-keygen -t ed25519 -N '' -C deos-production -f /etc/deos/github_ed25519
```

把 `/etc/deos/github_ed25519.pub` 的公钥添加到该私有仓库 **Settings → Deploy keys**，保持 **Allow write access** 未勾选。私钥留在主机，权限为 `0600`。服务器不能走 SSH 22 端口时，使用 GitHub 官方的 `ssh.github.com:443`。 [GitHub Deploy Keys](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys) · [通过 HTTPS 端口使用 SSH](https://docs.github.com/en/authentication/troubleshooting-ssh/using-ssh-over-the-https-port)

从 GitHub 官方指纹页面核对 Ed25519 公钥，保存到主机的专用 `known_hosts`。下面的公钥需要与官方页面当前公布的值一致。后续如果 GitHub 轮换主机密钥，核对新的官方指纹后再更新固定密钥。 [GitHub SSH 主机密钥指纹](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints)

```sh
printf '%s\n' '[ssh.github.com]:443 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl' \
  >/etc/deos/github_known_hosts
chmod 0600 /etc/deos/github_known_hosts
ssh-keygen -lf /etc/deos/github_known_hosts -E sha256
```

使用 SSH 22 端口时，采用官方 `github.com` 的主机密钥行，并将下面示例及 `/etc/deos/deploy.env` 的 SSH 端点设为 `github.com:22`。

GHCR 镜像读取使用专用 GitHub 身份，授予四个私有镜像包（含工作区镜像）的读取权限，并提供仅包含 `read:packages` 的 classic PAT。通过受管凭据交付令牌。Git Deploy Key 仅用于 Git，生产主机的镜像凭据只需要读取权限。首次登录或轮换时通过标准输入交付令牌。 [GitHub Container Registry 登录说明](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)

```bash
(
  set -euo pipefail
  umask 077
  registry_reader=REPLACE_WITH_REGISTRY_READER
  install -d -o root -g root -m 0700 /etc/deos/registry
  read -rsp 'GHCR read token: ' registry_token
  printf '\n'
  test -n "$registry_token"
  printf '%s\n' "$registry_token" |
    DOCKER_CONFIG=/etc/deos/registry docker login ghcr.io --username "$registry_reader" --password-stdin
  unset registry_token
  chmod 0600 /etc/deos/registry/config.json
)
```

### 2. 从已晋级分支安装

先完成首次 GitHub 晋级，确认 Actions 摘要中的 SHA。将示例中的仓库名与 SHA 替换为实际值。拉取只使用已固定的主机密钥。

```sh
repo=YOUR-OWNER/YOUR-REPOSITORY
endpoint=ssh.github.com:443
approved_sha=REPLACE_WITH_APPROVED_SHA
checkout=/opt/deos/source
(
  set -eu
  export GIT_TERMINAL_PROMPT=0
  export GIT_SSH_COMMAND='ssh -F /dev/null -i /etc/deos/github_ed25519 -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o UserKnownHostsFile=/etc/deos/github_known_hosts -o GlobalKnownHostsFile=/dev/null -o HostKeyAlgorithms=ssh-ed25519'
  git -C "$checkout" init
  git -C "$checkout" fetch --no-tags --no-recurse-submodules \
    "ssh://git@$endpoint/$repo.git" refs/heads/deploy/production
  test "$(git -C "$checkout" rev-parse 'FETCH_HEAD^{commit}')" = "$approved_sha"
  git -C "$checkout" switch --detach "$approved_sha"
  git -C "$checkout" update-ref refs/deos/accepted "$approved_sha"
)
```

仅从该 checkout 内已审核的源文件安装部署器。

```sh
install -m 0755 "$checkout/deploy/cloud/host/deos-deploy" /usr/local/sbin/deos-deploy
install -m 0644 "$checkout/deploy/cloud/host/deos-deploy.service" /etc/systemd/system/deos-deploy.service
install -m 0644 "$checkout/deploy/cloud/host/deos-deploy.timer" /etc/systemd/system/deos-deploy.timer
```

### 3. 准备配置并启动

配置文件和数据位于 checkout 外。首次设置时从示例初始化已有目录和文件，已有环境沿用当前密钥、网关配置及目录。

```sh
install -m 0600 "$checkout/deploy/cloud/.env.example" /etc/deos/cloud.env
install -m 0644 "$checkout/deploy/cloud/gateway.example.json" /etc/deos/gateway.json
install -d -m 0755 /var/lib/deos/catalog
(
  umask 022
  python3 "$checkout/deploy/cloud/catalog.py" --root /var/lib/deos/catalog init
)
```

编辑 `/etc/deos/cloud.env`，填写实际 HTTPS 入口和独立密钥。数据库 URI 的两个密码使用 64 位十六进制字符。模型凭据配置在 `cloud.env`，运行于非 root UID 的网关只挂载可读的 `gateway.json`。应用目录位于 `/var/lib/deos/catalog`。生产服务复用 Compose 项目 `deos-cloud` 和原持久化卷。

将以下内容按 Shell 的 `NAME=value` 语法写入 `/etc/deos/deploy.env`，设为 root 所有、权限 `0600`。健康检查以 HTTPS 访问 `/readyz`，在使用私有 CA 的受管环境中可另外设置 `DEOS_DEPLOY_CA_FILE` 指向主机上的 CA 证书。

```dotenv
DEOS_GITHUB_REPOSITORY=YOUR-OWNER/YOUR-REPOSITORY
DEOS_GITHUB_SSH_ENDPOINT=ssh.github.com:443
DEOS_DEPLOY_HEALTH_URL=https://os.example.com/readyz
# DEOS_DIALOG_WORKER_ENABLED=1
```

默认 `DEOS_DIALOG_WORKER_ENABLED=0`，发布的 Compose 不启动巡星对话 worker，服务行为与现有安装一致。需要同栈对话部署时，在 `/etc/deos/cloud.env` 设置 `DEOS_CLOUD_AGENT_DIALOG_ENABLED=true`、配置私网 `NODE_AGENT_URL`，并在 `/etc/deos/deploy.env` 设置 `DEOS_DIALOG_WORKER_ENABLED=1`。该 profile 只支持 `DEOS_DIALOG_WORKER_MODE=dialog`；已批准的 51 生产 services 镜像不含 `nerdctl`/`docker` 命令或容器运行时套接字，both 启动时对 `DEOS_CLOUD_AGENT_RUNTIME` 的 `exec.LookPath` 探测必然失败。显式配置 both 会在新发布/对账、同一 SHA 的已启用健康快速路径以及本地拉取/启动前的手动 `deos-deploy compose` 入口被拒绝。该值只接受 `0` 或 `1`。预检还要求渲染后的控制面 `DEOS_CLOUD_AGENT_DIALOG_ENABLED`（或旧的 `DEOS_CLOUD_AGENT_ENABLED`）与 worker 开关一致：启用 worker 时控制面必须开放对话，未启用时控制面不得仅凭对话开关保持开放；旧的 `DEOS_CLOUD_AGENT_ENABLED=true` 仍兼容外部 worker。不一致会在拉取镜像前失败。部署器校验渲染后的服务集合与开关精确一致：启用时必须包含发布清单 services 镜像的 `cloud-agent-worker`，未启用时必须不包含；任一不符都会在拉取镜像前失败。这要求 Compose 在未启用 profile 时从 `config` 中省略该服务。启用时部署器还要求 worker 容器达到 `running healthy` 才记录发布成功，同一 SHA 的健康快速路径也先核对 worker 状态。关闭开关只停止名为 `cloud-agent-worker` 的服务，不使用 `--remove-orphans` 或项目级清理。同一 SHA 下修改开关后，下一次 `deos-deploy`（或 `systemctl start deos-deploy.service`）会核对并启动或停止 worker；也可用 `/usr/local/sbin/deos-deploy compose ps -a` 确认。同一 SHA 下修改 `/etc/deos/cloud.env` 中的对话开关、`NODE_AGENT_URL` 或 `DEOS_DIALOG_MODEL_ID` 不会产生新的发布记录，必须显式应用：控制面执行 `/usr/local/sbin/deos-deploy compose up -d --no-deps control-plane`，启用 profile 后的 worker 执行 `/usr/local/sbin/deos-deploy compose up -d --no-deps cloud-agent-worker`。回滚时只关闭控制面对话开关并停止该 worker，不删除其他容器或卷。限制：同一 SHA 的已启用健康快速路径仍会重新渲染并执行预检，因此 both 会在直接返回前被拒绝；仅关闭 profile 的退出路径只停止命名 worker，不重新渲染预检。调整开关前仍应同时设置 `/etc/deos/cloud.env` 中的控制面对话开关，不得只改一侧。需要 both 的每人定时计划/运行时，使用受信的独立 Linux node-host worker：节点使用本机已安装的 `nerdctl`/`containerd` 和执行镜像，worker 设置 `DEOS_CLOUD_AGENT_MODE=both`，控制面设置 `DEOS_CLOUD_AGENT_ENABLED=true` 并保持本栈 profile 关闭；该 worker 使用私有调度数据库连接、节点身份与内部官方网关，凭据和数据库连接只经受管环境提供，不暴露数据库或运行时套接字，发布前单独验收该生产 node-host 服务。旧部署器的服务集合校验不认识新增服务，因此首次发布包含本变更的提交前，应先按[更新主机部署器](#后续操作)安装同提交的 `/usr/local/sbin/deos-deploy`。

只有公网 IPv4 时，将 `/etc/deos/cloud.env` 中的 `DEOS_SITE` 设为裸 IP，并选择 IP 专用的 Caddy 配置。将示例地址替换为该主机的公网 IPv4，并让公网 TCP 80 和 443 直达 Caddy。Caddy 自动申请和续签 Let’s Encrypt 短期 IP 证书，保留 Compose 的 `certificates` 卷。 [Let’s Encrypt IP 地址证书](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability/)

```dotenv
DEOS_SITE=203.0.113.10
DEOS_CADDYFILE=Caddyfile.public-ip
```

将 `/etc/deos/deploy.env` 中的健康检查地址改为公网 HTTPS 地址。如果主机因 NAT 无法访问自己的公网 IP，再启用下方第二项，让探测直连主机的 443 端口，同时继续校验公网 IP 对应的证书。此方式要求 Compose 在本机回环地址上也能访问 HTTPS。 [curl 连接地址配置](https://curl.se/libcurl/c/CURLOPT_CONNECT_TO.html)

```dotenv
DEOS_DEPLOY_HEALTH_URL=https://203.0.113.10/readyz
# DEOS_DEPLOY_PROBE_CONNECT_TO=203.0.113.10:443:127.0.0.1:443
```

```sh
systemctl daemon-reload
systemctl start deos-deploy.service
systemctl enable --now deos-deploy.timer
cat /var/lib/deos-deploy/last-successful-sha
```

## 从主机构建切换到镜像拉取

已有生产主机只需执行一次切换。先确认官网可用、上一版成功 SHA 已记录，并核验数据库、发行目录、模型适配卷和环境配置的备份。保留现有 Compose 项目及持久卷。在等候主分支 CI 时，可按上面的方式准备 GHCR 读取凭据。

在第一次晋级镜像拉取版本前，暂停旧定时器并等待当前发布任务退出。暂停定时器期间，现有应用容器继续运行。

```sh
systemctl disable --now deos-deploy.timer
systemctl show deos-deploy.service --property=ActiveState,SubState,Result
```

确认部署服务处于 `inactive` 再继续。在运维工作站记录通过的 `main` 推送 CI 运行 ID、尝试号和完整提交 SHA，再手动晋级。首次切换前核对以下信息。

1. 在 Actions 确认 `Promote production` 成功运行于该 `main` 提交，且摘要指向相同的 SHA 和 `deos-release/<sha>`。通过 `gh api repos/<owner>/<repo>/git/ref/heads/deploy/production` 确认分支当前的 `.object.sha` 与之相同。
2. 通过 `gh api repos/<owner>/<repo>/git/ref/tags/deos-release/<sha>` 确认 `.object.type` 为 `tag`，记下标签对象 SHA。再用 `gh api repos/<owner>/<repo>/git/tags/<tag-object-sha>` 确认标签名正确、`.object.type` 为 `commit`，且 `.object.sha` 为已批准的提交。
3. 在记录的 CI 运行中下载 `production-images-<sha>-<attempt>`，取出 `release.json`。去掉文件末尾换行后，与标签对象的 `.message` 逐字比对。匹配才继续安装。

用已固定的 GitHub 主机密钥拉取晋级分支，在主机记录刚核对的标签对象，再原子安装该提交中的部署脚本。用实际仓库名、晋级 SHA 和标签对象 SHA 替换示例值。

```bash
(
  set -euo pipefail
  umask 077
  repo=YOUR-OWNER/YOUR-REPOSITORY
  endpoint=ssh.github.com:443
  approved_sha=REPLACE_WITH_APPROVED_SHA
  approved_tag_object=REPLACE_WITH_APPROVED_TAG_OBJECT_SHA
  checkout=/opt/deos/source
  release_ref=refs/tags/deos-release/$approved_sha
  export GIT_TERMINAL_PROMPT=0
  export GIT_SSH_COMMAND='ssh -F /dev/null -i /etc/deos/github_ed25519 -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o UserKnownHostsFile=/etc/deos/github_known_hosts -o GlobalKnownHostsFile=/dev/null -o HostKeyAlgorithms=ssh-ed25519'
  old_sha=$(cat /var/lib/deos-deploy/last-successful-sha)
  test "$(git -C "$checkout" rev-parse HEAD)" = "$old_sha"
  test -z "$(git -C "$checkout" status --porcelain=v1 --untracked-files=all --ignored=matching)"
  git -C "$checkout" fetch --no-tags --no-recurse-submodules \
    "ssh://git@$endpoint/$repo.git" refs/heads/deploy/production
  test "$(git -C "$checkout" rev-parse 'FETCH_HEAD^{commit}')" = "$approved_sha"
  git -C "$checkout" merge-base --is-ancestor "$old_sha" "$approved_sha"
  git -C "$checkout" fetch --no-tags --no-recurse-submodules \
    "ssh://git@$endpoint/$repo.git" "$release_ref"
  test "$(git -C "$checkout" rev-parse 'FETCH_HEAD^{tag}')" = "$approved_tag_object"
  test "$(git -C "$checkout" rev-parse 'FETCH_HEAD^{commit}')" = "$approved_sha"
  if pinned_tag=$(git -C "$checkout" rev-parse --verify --quiet "$release_ref"); then
    test "$pinned_tag" = "$approved_tag_object"
  else
    git -C "$checkout" update-ref "$release_ref" "$approved_tag_object" ''
  fi
  staged_deployer=$(mktemp /usr/local/sbin/deos-deploy.XXXXXX)
  trap 'rm -f -- "$staged_deployer"' EXIT
  git -C "$checkout" show "$approved_sha:deploy/cloud/host/deos-deploy" >"$staged_deployer"
  chmod 0755 "$staged_deployer"
  mv -fT -- "$staged_deployer" /usr/local/sbin/deos-deploy
)
```

启动发布服务，核对成功记录和下方验收项。首次切换出错时保留定时器暂停状态，并按后续操作排查。[后续操作](#后续操作)

```sh
systemctl start deos-deploy.service
cat /var/lib/deos-deploy/last-successful-sha
```

首次切换验收通过后，执行 `systemctl enable --now deos-deploy.timer` 恢复定时发布。

## 上线验收

- 比对 GitHub 晋级 SHA 与 `/var/lib/deos-deploy/last-successful-sha`。核对发布标签中的已批准镜像摘要（含工作区镜像时一并核对）、Compose 使用的摘要及容器状态。发布日志应记录迁移成功和应用就绪。
- 从主机之外访问生产首页和 `/readyz`，核对 HTTPS 证书、HTTP 200 和 `status: ready`。
- 用隔离的测试账号验证官网默认登录，以及七曜从系统浏览器登录、显示当前账号和组织、取消后留在官网、授权后返回客户端并建立会话。验收后撤销测试会话或停用测试账号。记录对应 CI、晋级和验收结果。
- 启用同栈巡星对话后，用现有七曜登录会话在默认个人工作区完成一次报告任务。核对 `cloud-agent-worker` 的健康状态和 `mode=dialog` 日志、报告可读性及该账号的官方点数流水。
- 核对工作区运行时状态。新发布时未设置 `NODE_AGENT_URL`，控制台「系统容器」显示「工作区未启用」，且发布日志包含 `deos-deploy: workspace runtime is not configured; personal workspaces stay disabled`；同一 SHA 的健康快速路径不重复打印。需要启用时，在控制面部署主机执行 `deos-deploy workspace-node install --apply`（见[私有 Linux 工作区节点](README.md#私有-linux-工作区节点)），随后节点 `/readyz` 返回 200，携带内部令牌的 `/v1/node` 返回 200，且 `backend=nerdctl`、`workspaceGenerationFence=true`；控制台个人容器可启动到「运行中」。发布清单首次包含工作区镜像（第 4 个键），或本次发布首次引入 `workspace-node` 时，须先从同一个已批准 SHA 安装 `/usr/local/sbin/deos-deploy`（见[后续操作](#后续操作)）。`workspace-node install` 也是节点运行时与工作区镜像的升级路径：发布变更 node-agent、nerdctl 或 CNI 载荷，或变更工作区镜像后，重新执行 `deos-deploy workspace-node install --apply`；命令幂等，保留 env/unit 并重启 agent。`compose config --images` 只列 Compose 服务镜像，不包含工作区镜像，不能作为工作区运行时的验收证据。

```sh
deployed_sha=$(cat /var/lib/deos-deploy/last-successful-sha)
git -C /opt/deos/source for-each-ref --format='%(contents)' "refs/tags/deos-release/$deployed_sha"
/usr/local/sbin/deos-deploy compose config --images
/usr/local/sbin/deos-deploy compose ps -a
journalctl -u deos-deploy.service -n 100 --no-pager
```

## 回滚

回滚只把**代码和镜像**退回到已批准的历史版本，不撤销数据库迁移，也不移动 Git 生产分支或 `refs/deos/accepted`。日常发布仍只前进；仅在已上线版本出现可复现的回归、且目标版本已有批准记录时使用本流程。

### 适用条件

- 目标是完整 40 位十六进制 SHA，必须严格早于 `/var/lib/deos-deploy/last-successful-sha`，且是 `refs/deos/accepted` 的祖先。当前版本、前进提交和旁支提交都会被拒绝。
- 目标 SHA 存在附注标签 `deos-release/<sha>`，其清单和已批准镜像摘要通过与发布时相同的校验；清单含工作区镜像时一并核对，3 键旧清单仍然有效。标签不在本机时从 GitHub 拉取；已固定的本地标签可直接用于离线回滚。
- 迁移只前进。回滚前确认目标版本能读取当前数据库结构，即迁移使用 expand/contract、旧代码兼容新列和新表。不得用回滚撤销破坏性迁移；需要恢复数据时按独立的数据恢复流程处理，本流程不代替数据恢复。
- 回滚开始前 checkout 必须等于 `last-successful-sha`，且工作区干净。
- 已备份数据库、发行目录、模型适配卷和环境配置。

### 执行

确认目标 SHA 和标签后，在主机的 root shell 执行。`DEOS_DEPLOY_ROLLBACK_CONFIRM` 必须与目标 SHA 完全一致，否则在拉取镜像或改动服务前失败：

```sh
target_sha=REPLACE_WITH_APPROVED_ANCESTOR_SHA
DEOS_DEPLOY_ROLLBACK_CONFIRM=$target_sha /usr/local/sbin/deos-deploy rollback "$target_sha"
```

部署器依次核对目标标签和镜像摘要，按目标提交暂存并校验 Compose，原子写入 `/var/lib/deos-deploy/rollback-hold`（含目标 SHA 和 UTC 时间），拉取清单中的全部已批准镜像（含工作区镜像时一并拉取），切换 checkout，启动服务、执行迁移容器并等待 `/readyz` 通过；启用巡星 worker 时还要求其达到 `running healthy`。成功后把目标 SHA 写入 `last-successful-sha`，并向 `/var/lib/deos-deploy/release-history`（权限 `0600`）追加一行 `UTC时间 SHA`。普通发布成功也会追加同一历史。

从写入 hold 起，定时发布保持暂停；回滚成功后也不自动恢复。`rollback-hold` 存在时，默认 `deos-deploy` 会拒绝执行并指出 hold 文件，避免定时器在排查期间重新上线较新版本。

### 验证

```sh
cat /var/lib/deos-deploy/last-successful-sha   # 应等于目标 SHA
cat /var/lib/deos-deploy/rollback-hold         # 目标 SHA 与时间
cat /var/lib/deos-deploy/release-history       # 每次成功发布或回滚一行
/usr/local/sbin/deos-deploy compose ps -a
/usr/local/sbin/deos-deploy compose config --images
curl -fsS https://os.example.com/readyz        # HTTP 200 且 status: ready
```

同时从主机外核对 HTTPS 证书和登录流程，并记录回滚前后的 SHA、标签对象、镜像摘要和验收结果。

### 失败处理

- 标签、清单、Compose 或前置校验失败：发生在写入 hold 和拉取之前，运行中的版本不变。
- 镜像拉取失败：hold 已写入，checkout 和服务未切换，`last-successful-sha` 保持原值。
- 启动后迁移或就绪检查失败：checkout 可能已切到目标提交，但 `last-successful-sha` 仍指向上一个已验证版本，hold 保留。先查看 `journalctl -u deos-deploy.service` 和容器状态，修复后重新执行回滚或按备份恢复；不要直接删除 hold 让定时器重试。
- 目标版本本身不可用时，改选更早且 schema 兼容的已批准祖先重试；本流程不接受前进或旁支目标。

### 恢复常规发布

排查完成并决定继续前进后，显式恢复定时发布：

```sh
DEOS_DEPLOY_RESUME_CONFIRM=yes /usr/local/sbin/deos-deploy resume
```

该命令只在确认值为 `yes` 时删除 `rollback-hold`，并打印删除的路径。下一次定时发布会按当前生产分支重新上线较新版本；恢复前确认数据库结构和配置已与将要上线的版本兼容。

### 季度演练（staging 主机）

每季度至少一次在 staging 主机演练代码回滚，不连接生产数据库或运行时：

1. 选择 staging 上相邻的两个已批准发布 SHA：当前版本 `current` 和它的严格祖先 `previous`。
2. 记录 `current` 上线后的 `last-successful-sha`、`release-history`、容器镜像摘要和 `/readyz`。
3. 执行 `DEOS_DEPLOY_ROLLBACK_CONFIRM=$previous /usr/local/sbin/deos-deploy rollback "$previous"`，核对 checkout、容器和 `last-successful-sha` 已切换到 `previous`，hold 存在且历史新增一行。
4. 触发一次计划内发布，确认 hold 使默认部署失败并给出 resume 指引；再执行 `DEOS_DEPLOY_RESUME_CONFIRM=yes /usr/local/sbin/deos-deploy resume`，确认定时发布恢复。
5. 演练破坏性迁移时只使用一次性 staging 数据库，结束后按 staging 流程重建；不得对生产或共享数据库执行。记录日期、两个 SHA、标签对象、通过项和未验证项。

## 后续操作

- 查看结果用 `journalctl -u deos-deploy.service -n 100 --no-pager` 和 `systemctl list-timers deos-deploy.timer`。需要立刻检查时执行 `systemctl start deos-deploy.service`。
- 如果旧版本曾以 root 运行 Caddy，切换前检查现有 Caddy 卷的权限。需要迁移权限的主机先停止发布定时器并备份现有 Caddy 卷，再沿用当前版本的 Compose 配置停止 `web`，并执行 `run --rm --no-deps --user 0:0 --entrypoint chown web -R 65532:65532 /data /config`。权限处理完成后继续发布。
- 常规发布只前进：主机拒绝生产分支回退和 Git 工作区改动，并校验候选提交、发布标签、清单及 Compose 镜像。清单中的已批准镜像全部准备完成后，才启动数据库和迁移，随后启动依赖这些服务的应用。HTTPS 返回 HTTP 200 和 `status: ready` 后才记录成功 SHA。需要回退已上线代码时使用[回滚](#回滚)，该流程只选择已批准的历史提交，不移动生产分支或 `refs/deos/accepted`。
- 镜像清单无效或 GHCR 拉取失败时，现有容器继续运行。先检查 GitHub 晋级、私有包读权限、凭据有效期与主机到 GHCR 的网络。恢复后等待定时器重试，或手动启动发布服务。清理 GHCR 包版本前，应保留仍供生产拉取和恢复的镜像摘要。
- 发布前备份数据库、发行目录、模型适配卷和环境配置。迁移或健康检查失败时，运行中的容器可能已经切换，数据库也可能已有变更。保留上一版成功记录，通过审核后的新提交前进修复。数据库恢复由运维根据备份独立执行。
- 工作流变更通过 PR 合入 `main`。通过该 SHA 的推送 CI 后，下一次手动晋级使用更新后的规则。
- 更新主机部署器或 systemd 单元时，停止定时器并等待运行中的部署结束。确认 checkout 的 `HEAD` 等于 `last-successful-sha`，从该已上线版本重复上面的安装命令，再执行 `systemctl daemon-reload` 和 `systemctl enable --now deos-deploy.timer`。
- 完成发布后，使用 `/usr/local/sbin/deos-deploy compose` 执行账号初始化、查日志和备份等 Compose 操作，例如 `/usr/local/sbin/deos-deploy compose ps -a`。该入口使用已成功发布的镜像和相同的持久卷。若 checkout 已切换但未通过发布，该入口会拒绝执行。此时可通过 `docker ps` 和 `journalctl` 查看现场，待发布成功再恢复常规操作。

## 选择性启用与回滚演练（本地观察）

以下两项来自本地或隔离环境中的独立观察，尚未在现网执行，也不构成生产验收记录。模型调用、快照和节点行为均为模拟；不得据此声称已合入、已发布或已完成线上切换。

### H3 快照与旧网关兼容性

本地合成 H3 映射在 `c2756d6` 写入 `snapshot.channels` 的一项 `{protocol:"minimax"}`，渠道没有凭据时候选网关仍可启动；同一快照交给 `838bb24` 网关时进程退出 1，报 `invalid or duplicate channel`。Compose 的 `model-adapters` 命名卷保留 `official-models.json`，只回退镜像不会清除已写入的新快照。

启用 H3/MiniMax 前，按以下顺序采集并封存：

1. 记录已批准的候选 SHA、`deos-release/<sha>` 标签对象和 `production-images-<sha>-<attempt>` 中已批准镜像的摘要（工作区镜像可选）。
2. 从受管存储采集网关数据：`model-adapters` 卷中的官方模型文件、`gateway.json` 及相关 `cloud.env`。原文件保持只读，不打印内容。
3. 记录主密钥的保管位置与版本标识，不输出、复制或记录明文密钥；确认快照、加密凭据和该密钥版本来自同一状态。
4. 对采集物记录 SHA-256 摘要。采集物单独封存，后续只在隔离目录或隔离卷中使用。

本地演练只在副本上进行：复制采集物到隔离环境，用 `sha256sum` 核对副本摘要与记录一致；用 `838bb24` 基线对副本启动，记录预期的退出 1 和错误文本；再用候选提交对同一副本启动并记录成功结果。原始快照、原卷和原密钥均不得改动。不得通过删除渠道或凭据、改写快照、删除或重建卷来绕过兼容性检查。

日常晋级仍遵循“只前进”：主机拒绝较旧的晋级 SHA，正常生产修复走现有 PR、CI、晋级和主机发布流程。需要把已上线代码退回到已批准的历史提交时，使用[回滚](#回滚)；该流程不移动生产分支或 `refs/deos/accepted`，也不撤销数据库迁移。数据回退与镜像回退分开处理，只在获得授权的恢复流程中、使用已校验的副本和匹配的主密钥版本执行；批准前不改动原快照。本文不提供删除渠道、凭据、快照或卷的操作。

### 工作区代次保护与运行策略启用

候选控制面通过 `PUT /v1/workloads/{id}/workspace-generation` 提交代次，请求带 `orgId` 查询参数和 `X-Deos-Workspace-Generation` 头。旧节点没有该入口，返回 404 即视为不支持；节点一旦保存过代次，后续未携带代次的生命周期修改会被拒绝。兼容门禁以 `node-agent.v1.yaml` 的 `1.5.0` 声明和 `NodeInfo.workspaceGenerationFence` 为准，不调用未记录的版本端点。

先升级外置 node-agent 到 1.4，再按 [私有 Linux 工作区节点](README.md#私有-linux-工作区节点)中已验证的受控路径核对：节点 `/readyz` 返回 200，携带内部令牌的 `/v1/node` 返回 200，且 `workspaceGenerationFence` 为 `true`、`backend=nerdctl`、`nodeId` 与配置一致。任一项不满足时，该工作区保持原有手动启停模式，不启用运行策略或网络策略。

顺序与灰度：

1. 节点先升级并完成上述门禁。
2. 所有控制面实例先升级到候选版本，再为任何工作区保存代次；首个代次保存后，旧的未携带代次调用会被拒绝。
3. 选一个测试租户的单个工作区灰度。记录工作区、工作负载和卷标识及当前代次，执行启动、停止和重试，确认代次按预期递增、重复请求可接受、旧代次被拒绝，且三个标识保持不变。
4. 逐个工作区扩大范围。未启用策略的工作区保持原有手动启停；保留 `NODE_ID`、`NODE_AGENT_STATE_DIR`、工作区卷目录和持久标识，不因升级重建工作负载或卷。

运行策略的显式启用，以及与之配套的两处调度配置（部署侧 `DEOS_SCHEDULER_DATABASE_URL`、控制面 `SCHEDULER_DATABASE_URL`）的启用，仍是待办项；本文不表示运行策略或该启用已合入、已发布或已上线。灰度失败时停止扩大范围，保持旧的手动模式，不把新旧节点或控制面混用于已保存代次的工作区；不清空节点状态、工作负载或卷。
