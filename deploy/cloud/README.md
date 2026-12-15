# 七曜云工作台部署

同一个 HTTPS 地址提供 Digital Employee OS Web 工作台和七曜桌面 API。Postgres 持久化成员、角色、任务、账本和审计。七曜提交的文本任务由独立 worker 容器执行，模型调用经 AI 网关计量。控制面与 Web 客户端仍可使用原有的数字员工功能。

## 启动

生产发布通过 GitHub Actions 构建和扫描镜像。生产主机按摘要拉取已验证的镜像，执行迁移和健康检查。以下命令用于独立环境启动和 Compose 配置参考。[生产发布流程](GITHUB-DEPLOYMENT.md)

生产主机专用于 Digital Employee OS 和七曜云工作台。准备 Docker Compose、域名和 TLS 所需的 80/443 端口。发布目录和数据库卷需要持久磁盘。同一套部署先用单控制面实例运行。

在本目录执行以下命令，随后配置 `.env` 中的域名、模型密钥以及各自独立的 32 字节随机密钥。用于数据库 URI 的两个密码采用 64 位十六进制字符。网关示例启用预算扣费，可根据租户采购合同调整模型、价格和上游。

```sh
cp .env.example .env
chmod 600 .env
cp gateway.example.json gateway.json
python3 catalog.py init
docker compose config --quiet
docker compose up -d --build --wait
```

迁移服务关闭内置演示账号，并把应用数据库角色切换到部署密码。控制面通过应用角色和租户 RLS 访问数据。生产配置的模型没有模拟回退，租户开通后按既有钱包充值接口配置额度。默认 Compose 运行七曜交互任务。需要已有的员工定时调度、汇报任务或陈旧任务回收时，配置 `DEOS_SCHEDULER_DATABASE_URL`。当前调度器需要可跨租户访问相关表的连接，详见仓库根目录的调度说明。

## 官网与客户端下载

官网提供首页、DLC 和更新日志。更新日志位于 `/news`，按日期展示桌面端和 Web 工作台的更新。DLC 页公开提供可下载的工作流示例，可在七曜桌面端预览 `.qydlc` 并导入为工作流草稿。用户从页头登录后进入个人信息页，登录后也可查看和下载当前组织可用的 DLC 发行版。

从控制台概览选择「下载七曜桌面端」打开安装页。安装页从同源 `GET /v1/public/portal` 读取下载地址。部署时通过 `DEOS_PORTAL_DESKTOP_DOWNLOAD_URL` 配置安装包或正式发布页的 HTTPS 地址，留空时显示未发布状态。

线下收款确认后，具备目标组织 `billing.write` 权限且通过服务端充值模式校验的操作者可在用户中心「使用与额度」填入人民币金额，依次选择「核对金额」和「确认加款」。入账结果和当前余额会显示在该页。默认 `DEOS_BILLING_TOPUP_MODE=operators` 仅允许 `DEOS_BILLING_OPERATOR_IDS` 中的运营账号；`tenant_admins` 恢复为账单写权限管理员可用，`disabled` 关闭人工充值。

通过 API 操作时使用 `POST /v1/orgs/{orgId}/billing/topup`。请求体提供正整数 `amountMicros`（一元等于 1,000,000 微单位），并在 `Idempotency-Key` 头中提供本次操作的唯一值。同一操作者重试同一笔充值时复用该键和金额。服务端按上述充值模式拒绝时返回 403 `TOPUP_DISABLED` 或 `TOPUP_FORBIDDEN`。

## 用户和组织

由运维为首个组织开通所有者。在部署终端通过 `BOOTSTRAP_PASSWORD` 注入密码，避免放进命令参数和历史记录。下例用于独立环境。生产首次成功发布后，将下例的 `docker compose` 改为 `/usr/local/sbin/deos-deploy compose`，以使用当前已发布的镜像。

```sh
read -rsp 'Owner password: ' BOOTSTRAP_PASSWORD
export BOOTSTRAP_PASSWORD
docker compose run --rm --no-deps -e BOOTSTRAP_PASSWORD migrate bootstrap \
  -org-name 'Acme' -org-slug acme -email owner@example.com -display-name '组织管理员'
unset BOOTSTRAP_PASSWORD
```

在 Web 工作台的「权限中心」创建成员、分派角色、设置部门和数据范围，或停用账号。首次使用时可以从应用市场安装权限中心。平台按请求核对账号状态和当前授权。停用后该账号的现有会话不能新发起请求。已交付给执行器的任务仍按任务自己的状态运行。七曜的任务列表按账号隔离。

七曜启动时填写同一个 HTTPS 地址并打开系统浏览器。使用官网默认登录页登录，或复用已有网页会话进入个人信息页。页面弹出桌面授权确认，显示当前账号、组织和设备。确认后点击「授权并返回七曜」。点击「取消」会关闭弹窗并保留网页登录，七曜不会收到授权码。首次完成授权后，七曜会在下次启动后台续签这台设备的会话。账号菜单与「扩展中心 → 云工作台」共用该会话。云任务结果保存在平台。

成员可在七曜「账号 → 管理已登录设备」查看并撤销设备。组织管理员可在网页「权限中心 → 成员 → 设备」撤销成员的设备会话。停用账号后，该账号的会话会被撤销。

默认允许通过验证的设备在最多 24 小时内离线打开本机工作区。将 `DEOS_DESKTOP_OFFLINE_HOURS` 设为 `0` 可要求桌面在线验证。使用固定的 HTTPS 域名发布客户端，迁移服务器时保留域名及账号和组织 ID。

## 模型接入与参数适配

### 七曜官方模型

在控制面设置 `DEOS_MODEL_OPERATOR_USER_IDS`，填入获准管理官方模型的账号 UUID。为网关设置 `AI_GATEWAY_OFFICIAL_MODELS_FILE=/var/lib/deos-gateway/official-models.json`，使用现有 `model-adapters` 持久卷。每套配置文件由一个网关实例写入。供应商 API Key 有两种保护方式：

- 本地主密钥：将 32 字节随机值按 Base64 编码，通过部署凭据存储注入 `AI_GATEWAY_OFFICIAL_MODEL_MASTER_KEY`，网关使用 AES-256-GCM 加密凭据。
- Vault Transit：配置 `AI_GATEWAY_VAULT_ADDR`、`AI_GATEWAY_VAULT_TRANSIT_KEY`，以及 `AI_GATEWAY_VAULT_TOKEN` 或 `AI_GATEWAY_VAULT_TOKEN_FILE`；可选 `AI_GATEWAY_VAULT_NAMESPACE`、`AI_GATEWAY_VAULT_TIMEOUT`（默认 5s）。新写入的凭据由 Transit 加密。卷内已有本地密文时启动仍需主密钥读取，逐条重新保存后会转为 Vault 密文。Vault 模式还会用 Transit 包裹一个本地日志数据密钥（`<配置文件>.journal-key`），账本与调用记录的高频读写不逐条访问 Vault；该文件必须与配置卷一并备份。

网关启动时检查官方模型文件路径与凭据配置，路径留空时继续使用部署内的模型配置。备份持久卷时单独保管主密钥或 Vault Transit 密钥，并在隔离环境演练恢复。Vault 令牌只从受管凭据存储或受限权限文件注入，禁止写入仓库、Compose 明文字段或日志。

1. 运营用获准账号登录同源网页，在用户中心打开「模型配置」。添加 DeepSeek、智谱 GLM、OpenAI 或百炼 Qwen 渠道，为每个渠道配置官方接入地址及对应的 API Key。Qwen 按百炼工作空间和地域选择地址。[供应商接口与验收边界](../../docs/official-provider-api.md)
2. 创建官方模型，配置能力、客户点数价目、上游成本和一个或多个模型链路。每条链路关联渠道、地址、Key 和上游模型。验证所选能力后发布模型，并确认桌面目录显示的能力和价格。
3. 用专用组织的桌面身份验证目录与模型调用。在「使用与额度」核对点数冻结、结算和释放。平台运营在有权限的入口核对实际链路、供应商成本及客户售价。
4. 渠道异常时查看链路健康、容量、最近错误和熔断状态。替换 Key 或变更服务地址后重新验证链路。将配置文件、加密凭据及版本记录纳入备份。

七曜点数以 `1 元人民币 = 100 点`换算。在「内测运营」签发邀请码时，各档默认点数为 200、2,000 和 8,000，可在签发时调整。兑换后同一组织的首笔额度只入账一次，团队成员使用组织钱包。[接入、点数和验收设计](../../docs/qiyao-model-settings.md)

### 部署配置中的模型适配

运维在受管网关配置的 `upstreams` 中登记 OpenAI 兼容供应商的 ID、`base_url` 和 `api_key_env`。将实际密钥注入 AI 网关进程的环境，再重启网关以加载供应商。默认 Compose 已注入 `DEEPSEEK_API_KEY`。其他密钥可通过部署侧 Compose 覆盖配置或受管凭据注入。

在控制面部署配置中设置 `DEOS_MODEL_OPERATOR_USER_IDS`，填入获准操作的账号 UUID，多个用逗号分隔。操作员在同源浏览器登录控制台，打开「模型适配」，填写逻辑模型 ID、供应商模型名、输出上限、输出参数字段和温度处理方式，以及输入、输出价格。逻辑 ID 新建后进入模型目录，使用已有逻辑 ID 保存会替换该模型的有效路由。保存后新请求立即使用新配置，按同一输出上限预扣和调用供应商。网关生成的模型目录同步更新。

默认 Compose 将设置保存到 AI 网关的 `model-adapters` 命名卷。备份时一并保存该卷。独立部署可设置 `AI_GATEWAY_MODEL_ADAPTERS_FILE` 指向网关 UID 可读写的持久目录下的文件。每套配置文件由一个 AI 网关实例写入。运营时，先通过测试组织验证模型请求成功、参数兼容和计费流水，再供内测组织使用。

## 发布 DLC 和扩展

由运维将审核通过的 `.qydlc` 包发布到挂载目录。包由七曜 SDK 生成，DLC 与扩展共用版本目录和校验规则，在客户端按类别标记。发布命令按 [生态接入契约 v1](../../docs/ecosystem-contract-v1.md) 校验清单、权限、入口、依赖和包内文件摘要，不符合冻结契约的包会被拒绝。

```sh
python3 catalog.py publish /path/to/workbench-1.0.0.qydlc --kind dlc --all-orgs
python3 catalog.py publish /path/to/team-brief-1.0.0.qydlc --kind extension --org "$ORGANIZATION_ID"
```

每个包标识只公布一个当前版本。发布新版本后，客户端刷新目录即可看到。已发布文件的内容固定。需要回滚时用同一个命令重新公布旧版本。需要下架时运行 `python3 catalog.py unpublish PACKAGE_ID`。目录原子切换，无需重启服务。客户端核对 SHA-256 和包内清单，用户可从预览确认导入工作流。

### 上架官网示例

运维可将官网 DLC 页的三个示例包原样上架，供所有组织的成员登录七曜后在「扩展中心 → 云工作台 → DLC 与扩展」刷新列表并下载。使用默认 Compose 目录时，在 `deploy/cloud` 执行以下命令。

```sh
python3 catalog.py publish-examples
```

在生产主机从已部署的 `/opt/deos/source` 读取示例包，并将它们发布到控制面挂载的持久目录。使用 `umask 022` 让以非 root 身份运行的控制面可以读取新建的发行目录。独立部署若配置了 `DEOS_CATALOG_DIR`，将 `--root` 设为对应目录。

```sh
(
  umask 022
  python3 /opt/deos/source/deploy/cloud/catalog.py --root /var/lib/deos/catalog publish-examples
)
```

三个示例在一次目录更新中上架。相同发行版可重复执行。任一示例标识的当前发行版、可见范围或同版本文件发生冲突时，命令报错，由运维核对现有记录后处理。上架无需重启服务。

## 私有 Linux 工作区节点

默认部署可独立运行。启用 Linux 工作区时，控制面通过私网访问 node-agent。生产发布成功后，在控制面部署主机上执行一条命令即可安装节点运行时；node-agent 需要运行在独立主机时，按[附录](#附录专用节点手工接入)手动接入。

未设置 `NODE_AGENT_URL` 时，控制面把工作区视为未配置：控制台「系统容器」显示「工作区未启用」，启动或停止请求返回 `409 WORKSPACE_RUNTIME_UNAVAILABLE`，不改变工作区状态，也不会产生「异常」记录。此时部署器发布成功后会向 stderr 打印 `deos-deploy: workspace runtime is not configured; personal workspaces stay disabled`。配置并应用 `NODE_AGENT_URL` 后恢复正常。

### 一键安装

安装器在控制面部署主机上以 root 运行，沿用部署预检：`/etc/deos/deploy.env`、上次成功发布、`gateway.json`、发行目录、GHCR 凭据和 `/opt/deos/source`。它解析上次成功发布及其本地批准标签，不拉取 Git 仓库；检出须与上次成功发布一致且无本地改动。主机需已有运行中的 Docker Engine、containerd 和 systemd。

发布清单首次包含工作区镜像（第 4 个键），或本次发布首次引入 `workspace-node` 子命令时，主机上的旧部署器会拒绝 4 键清单。执行安装前，须按[生产发布手册](GITHUB-DEPLOYMENT.md#后续操作)先从同一个已批准 SHA 安装 `/usr/local/sbin/deos-deploy`。

```sh
/usr/local/sbin/deos-deploy workspace-node install --apply
```

可选参数：`--node-id ID`（默认短主机名）、`--bind ADDR`（默认 `deos-cloud_backend` 网关的 8083 端口，只接受字面单播地址）和 `--force`（重写既有环境和 unit）。重复执行是幂等的；未指定 `--force` 时保留已有的 `/etc/deos/node-agent.env` 和 unit。

`workspace-node install` 同时是节点运行时和工作区镜像的升级路径。发布变更了 services 镜像中的 node-agent、nerdctl 或 CNI 载荷，或变更了工作区镜像后，重新执行 `workspace-node install --apply`：命令幂等，未指定 `--force` 时保留现有 env 与 unit，并重启 node-agent。

安装器从本次批准的 services 镜像提取 `nerdctl`、`node-agent` 和 CNI 插件，从 GHCR 拉取发布清单中的工作区镜像，标记为 `deos/linux-workspace:local` 并导入 containerd。随后写入节点环境文件和 `deos-node-agent.service`，重启 `deos-node-agent`，并在改动 `cloud.env` 之前探测 `/readyz`。`--apply` 备份 `/etc/deos/cloud.env`，设置 `NODE_AGENT_URL`、`WORKSPACE_NODE_ID` 和 `WORKSPACE_IMAGE`，重建控制面；`DEOS_DIALOG_WORKER_ENABLED=1` 时一并重建对话 worker。`--apply` 先替换 `cloud.env`，再渲染和预检 Compose 并重建控制面；因此 Compose 预检失败时配置已经更新。替换前生成的 `/etc/deos/cloud.env.bak.<UTC 时间戳>`（权限 0600）是恢复路径，确认后从该文件还原。安装器使用 http，不处理已启用 TLS 的节点环境。

发布清单须包含工作区镜像。部署器仍接受不含该镜像的 3 键旧清单，但 `workspace-node install` 会拒绝执行。

`WORKSPACE_NODE_ID` 填节点的稳定 `NODE_ID`，留空时控制面在启动时通过节点接口读取 ID。`--apply` 只写入节点地址、节点 ID 和工作区镜像；控制面与同栈 worker 还读取同一组 `WORKSPACE_NETWORK_MODE`（默认 `isolated`）和 `WORKSPACE_EGRESS_ALLOWLIST`；白名单只允许在 `isolated` 模式下使用。启用个人 Linux Web 程序时，`DEOS_QIYAO_PROGRAM_IMAGE` 同时传给控制面和 worker，`WORKSPACE_WEB_ORIGIN`（须包含 `{id}`）和 `PERSONAL_PROGRAM_FRAME_ORIGIN` 传给控制面。`DEOS_PERSONAL_APP_BUILD_ENABLED`（默认 `false`）也同时传给控制面和 worker，只有显式设为 `true` 才接受个人应用构建请求。未设置这些变量时保持既有默认行为，不开放个人程序入口。本栈 profile 向对话 worker 传递 `DEOS_CLOUD_AGENT_SOURCES` 和 `DEOS_DIALOG_MODEL_ID`；`DEOS_CLOUD_AGENT_RUNTIME`、执行镜像与 both 模式模型设置不在本栈读取，它们属于独立 node-host 的 both worker。

终端默认开启，将 `WORKSPACE_TERMINAL_ENABLED` 设为 `false` 并应用配置会拒绝新建会话及 WebSocket 接入，仍可关闭会话和使用文件 API。控制面与同栈 worker 读取同一 `NODE_AGENT_URL`；worker 通过节点接口读取节点 ID，不读取 `WORKSPACE_NODE_ID`。两者读取同一 `WORKSPACE_IMAGE`，因此 worker 在 `workspace` 模式按漂移重建工作区容器时使用的镜像与控制面下发的一致。

### 验证

控制面自身的 `/readyz` 只反映控制面就绪状态。在控制面容器内验证实际私网连通与鉴权；生产部署将下面的 `docker compose` 替换为 `/usr/local/sbin/deos-deploy compose`。令牌通过标准输入传给 curl。

```sh
docker compose exec -T control-plane sh -eu <<'CHECK'
curl -fsS --max-time 5 "$NODE_AGENT_URL/readyz"
printf 'X-Deos-Internal-Token: %s\n' "${NODE_AGENT_TOKEN:-$INTERNAL_API_TOKEN}" |
  curl -fsS --max-time 5 -H @- "$NODE_AGENT_URL/v1/node"
CHECK
```

两个请求都应返回 200。确认 `backend=nerdctl`、`workspaceGenerationFence=true`、两处 `nodeId` 与配置一致，并检查第二个响应的容量。使用测试租户启停工作区，控制台个人容器应能启动到「运行中」，并核对工作区、工作负载、卷标识和文件内容跨重启保持一致。

停用节点前先停止工作区，保留原节点的 ID、状态目录和卷目录。清空 `NODE_AGENT_URL` 并重新应用控制面配置即可解除连接。重新接入同一节点后核对原工作区文件。[卷备份与恢复](../../docs/runbooks/workspace-backup-restore.md)

### 附录：专用节点手工接入

node-agent 需要运行在与控制面不同的主机时，使用以下手工流程。防火墙只允许控制面的私网出口访问节点的 TCP 8083；跨主机链路使用受管加密私网或 VPN，节点接口携带内部令牌。下面以一台专用 Linux 节点为例，使用前请替换示例私网地址和节点 ID。

#### 准备节点

在与控制面相同发布提交的检出根目录，使用仓库指定的 Go 工具链构建节点二进制。在节点上准备运行中的 containerd、nerdctl、cgroup v2、CNI bridge、host-local、portmap、firewall、tuning 插件及 iptables/ip6tables。隔离网络的地址池须避开现有 VPC、服务和宿主网络。用同一节点运行时导入已核对的工作区镜像归档，确保镜像名称和下面的 `WORKSPACE_IMAGE` 一致。[Linux 工作区本地验收](../../docs/runbooks/linux-workspace-local-acceptance.md)

```sh
go build -o /tmp/deos-node-agent ./apps/node-agent/cmd/node-agent
sudo install -m 0755 /tmp/deos-node-agent /usr/local/bin/deos-node-agent
sudo nerdctl load -i /path/to/approved-linux-workspace.tar
sudo nerdctl image inspect deos/linux-workspace:local >/dev/null
sudo install -d -m 0700 /etc/deos /var/lib/deos/node /var/lib/deos/workspaces
```

用部署凭据系统写入仅 root 可读的 `/etc/deos/node-agent.env`（0600），其中 `INTERNAL_API_TOKEN` 取控制面受管的 `DEOS_INTERNAL_TOKEN`，轮换时同步更新两端。如按信任边界拆分令牌，节点可设置 `NODE_AGENT_TOKEN`，取值与控制面/worker 的 `NODE_AGENT_TOKEN` 一致；未设置时回退 `INTERNAL_API_TOKEN`。节点其余变量如下。节点私网地址须已分配在本机。

```dotenv
NODE_AGENT_HTTP_ADDR=10.42.0.8:8083
NODE_ID=deos-node-1
NODE_RUNTIME_BACKEND=nerdctl
NODE_VOLUME_ROOT=/var/lib/deos/workspaces
NODE_AGENT_STATE_DIR=/var/lib/deos/node
```

节点默认使用 `nerdctl` 后端。`exec` 后端会在宿主直接运行工作负载，仅限本地开发，需显式设置 `NODE_ALLOW_HOST_EXEC=true`；生产节点不要开启。

将以下服务保存为 `/etc/systemd/system/deos-node-agent.service`。在专用节点上该服务以 root 运行，以便操作本机 containerd、网络和工作区挂载。持久磁盘须在服务启动前挂载。

```ini
[Unit]
Description=Digital Employee OS workspace node
After=network-online.target containerd.service
Wants=network-online.target
Requires=containerd.service
RequiresMountsFor=/var/lib/deos/node /var/lib/deos/workspaces

[Service]
EnvironmentFile=/etc/deos/node-agent.env
ExecStart=/usr/local/bin/deos-node-agent
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

执行 `sudo systemctl daemon-reload`、`sudo systemctl enable --now deos-node-agent`，确认服务为 active。

#### 接入

独立环境在 `deploy/cloud/.env` 中配置以下变量。生产使用 `/etc/deos/cloud.env`，修改后用 `/usr/local/sbin/deos-deploy compose up -d --no-deps control-plane` 应用；`DEOS_DIALOG_WORKER_ENABLED=1` 时同样重建 `cloud-agent-worker`。独立环境用 `docker compose up -d --no-deps control-plane` 应用配置。

```dotenv
NODE_AGENT_URL=http://10.42.0.8:8083
WORKSPACE_NODE_ID=deos-node-1
WORKSPACE_IMAGE=deos/linux-workspace:local
WORKSPACE_TERMINAL_ENABLED=true
```

各变量含义见上文「一键安装」后的配置说明，按上文「验证」核对节点和 `/v1/node`。

## 七曜巡星对话（同栈部署）

巡星对话默认关闭，原有安装升级后行为不变。只启用对话接口时，在 `deploy/cloud/.env` 或生产 `/etc/deos/cloud.env` 设置 `DEOS_CLOUD_AGENT_DIALOG_ENABLED=true`；计划与运行接口继续返回 `503 CLOUD_AGENT_UNAVAILABLE`。设置旧的 `DEOS_CLOUD_AGENT_ENABLED=true` 仍同时启用计划/运行和对话接口。两个值都只接受布尔值，非法值使控制面启动失败。

同栈 worker 固定以 `mode=dialog` 运行，未设置 `DEOS_DIALOG_WORKER_MODE` 时保持该默认值。本轮测试的本地候选 services 镜像 `51b1372`（尚未获准作为生产发布）内不含 `nerdctl`/`docker` 命令或容器运行时套接字，both 模式启动时对 `DEOS_CLOUD_AGENT_RUNTIME` 的 `exec.LookPath` 探测必然失败，因此本栈 profile 只支持 dialog；显式设置 `DEOS_DIALOG_WORKER_MODE=both` 会被生产预检拒绝。需要每人定时计划/运行（`mode=both`）时，改用受信的独立 Linux node-host worker：在该节点运行既有 worker 进程，使用节点上安装的 `nerdctl`/`containerd` 和执行镜像、私有调度数据库连接、节点身份与内部官方网关；worker 设置 `DEOS_CLOUD_AGENT_MODE=both`，控制面设置 `DEOS_CLOUD_AGENT_ENABLED=true`，并保持本栈的 `xunxing-dialog` profile 关闭。该路径不在本栈 Compose 内运行，凭据和数据库连接只通过节点受管环境提供；合成数据的本地 both 流程见[七曜巡星 V0 本地验收](../../docs/runbooks/xunxing-local-acceptance.md)。

对话 worker 是同一 Compose 栈中的可选服务，使用 Compose profile `xunxing-dialog`，默认不启动，且只接受 `DEOS_DIALOG_WORKER_MODE=dialog`。生产主机在 `/etc/deos/deploy.env` 设置 `DEOS_DIALOG_WORKER_ENABLED=1` 后由 `deos-deploy` 启用同一 profile；设为 `0` 时部署器只停止名为 `cloud-agent-worker` 的服务，不删除其他容器。渲染结果必须与开关一致：启用时缺少 worker、未启用时出现 worker 都会使预检失败，部署器不会继续；这要求 Compose 在未启用 profile 时从 `config` 中省略该服务。预检还会核对渲染后的控制面 `DEOS_CLOUD_AGENT_DIALOG_ENABLED`（或旧的 `DEOS_CLOUD_AGENT_ENABLED`）是否与 worker 开关一致：启用 profile 但控制面未开放对话、或未启用 profile 而控制面仍开放对话（且未使用旧开关）都会在拉取镜像前失败。显式配置 `both` 会在新发布/对账、同一 SHA 的已启用健康快速路径，以及本地拉取/启动前的手动 `deos-deploy compose` 入口被拒绝，错误会指向独立 node-host 路径。仅设置 `dialog` 且关闭 profile 时，旧的 `DEOS_CLOUD_AGENT_ENABLED=true` 仍可兼容外部 worker 并保持对话开放。同一 SHA 下修改该开关后，下一次 `deos-deploy`（可执行 `systemctl start deos-deploy.service` 立即触发）会核对并启动或停止 worker；关闭 profile 只停止命名 worker。

同一 SHA 下修改 `/etc/deos/cloud.env` 中的 `DEOS_CLOUD_AGENT_DIALOG_ENABLED`、`DEOS_DIALOG_WORKER_MODE`、`NODE_AGENT_URL`、`DEOS_DIALOG_MODEL_ID` 或 `DEOS_CLOUD_AGENT_SOURCES` 不会产生新的发布记录，必须显式应用配置：控制面用 `/usr/local/sbin/deos-deploy compose up -d --no-deps control-plane`，启用 profile 后的 worker 用 `/usr/local/sbin/deos-deploy compose up -d --no-deps cloud-agent-worker`。显式 Compose 操作会先重新渲染并执行预检，因此同样会在本地拉取或启动前拒绝 `both`。首次发布包含该服务的提交前，应按[生产发布手册](GITHUB-DEPLOYMENT.md#后续操作)先安装同提交的 `/usr/local/sbin/deos-deploy`；旧部署器的服务集合校验不认识新增服务。限制：同一 SHA 的已启用健康快速路径仍会先重新渲染并执行预检，因此 `both` 会在直接返回前被拒绝；仅关闭 profile 的退出路径只停止命名 worker，不重新渲染预检。调整 worker 开关前仍应同时设置 `/etc/deos/cloud.env` 中的控制面与 worker 设置，避免只改一侧。

独立环境用下面的命令启动或停止；停止只作用于命名的 worker。不要使用 `--remove-orphans` 等会清理其他容器的全局选项。

```sh
docker compose --profile xunxing-dialog up -d --wait
docker compose --profile xunxing-dialog stop cloud-agent-worker
```

同栈对话部署要求一台已接入的私网 Linux 节点：配置 `NODE_AGENT_URL`、节点内部令牌和稳定的 `WORKSPACE_NODE_ID`，节点上的 node-agent 提供工作区卷 API。本栈 profile 的 `SCHEDULER_DATABASE_URL` 由 Compose 从 `DEOS_DB_PASSWORD` 生成，无需另行配置调度数据库连接。worker 通过内部地址访问该节点，不挂载容器运行时套接字，也不需要 SSH 凭据或平台 JWT 密钥。dialog 模式不需要执行镜像或运行时命令。独立 node-host 的 both worker 另行要求节点已安装 `DEOS_CLOUD_AGENT_IMAGE` 指定的执行镜像（在节点上执行 `sudo nerdctl image inspect "$DEOS_CLOUD_AGENT_IMAGE"` 确认），并使用节点已安装的 `nerdctl`/`containerd`；它通过私有调度数据库连接、节点身份和内部官方网关工作。`DEOS_CLOUD_AGENT_SOURCES` 同时供本栈 profile 的对话搜索和独立 node-host 的 both worker 使用；生产 Compose 不注入 `DEOS_CLOUD_AGENT_ALLOW_HTTP`，因此来源地址必须使用 HTTPS。同栈对话与独立 node-host 的定时运行都使用同一部署的官方租户、账号和点数，经栈内 `ai-gateway` 的官方内部接口计量与结算。同栈模式不读取 `DEOS_DIALOG_ACCOUNT_FILE`，不提供公共账号绑定或 OAuth/PKCE 路由，只使用内部官方网关。

worker 内置健康检查 `cloud-agent-worker healthcheck`，它会在启动初始化完成后探测数据库连接和 node-agent 身份接口；容器不发布任何端口。启用 profile 时，部署器要求容器达到 `running healthy` 才记录发布成功，同一 SHA 的健康快速路径也会先重新渲染并执行预检，再核对 worker 健康状态后直接返回。独立 node-host 上既有默认 `DEOS_CLOUD_AGENT_MODE=both` 的 worker 行为不变，仍同时消费计划/运行和对话队列；本 Compose 服务固定为仅对话模式，显式 `both` 会被预检拒绝。

普通对话使用声明 `tools` 的模型时，工作器通过随镜像交付的 Node.js 24 运行桌面 Pi 引擎，并在 `/tmp` 的 tmpfs 暂存内嵌脚本。独立 Linux node-host 运行的工作器需要在服务的 `PATH` 中提供 Node.js 24 和可写的临时目录。

失败时保持关闭：`NODE_AGENT_URL` 为空、节点身份不可读、数据库或内部网关配置无效时，worker 启动失败并退出；运行中的网关故障使回合失败，不会回退到本地模型或公共账号。只启用控制面开关但未启动 worker 时，回合保持 `queued`。默认 Compose（未启用 profile）仍可通过 `docker compose config --quiet`，不启动 worker。

备份与恢复使用同一套 Postgres 和工作区卷。恢复前先把 `DEOS_CLOUD_AGENT_DIALOG_ENABLED` 设为 `false`（独立 node-host 的 both worker 同时把 `DEOS_CLOUD_AGENT_ENABLED` 设为 `false` 并停止该 worker）并重新应用控制面配置，拒绝新回合和新计划；再停止 profile 中的 worker。按[工作区备份与恢复](../../docs/runbooks/workspace-backup-restore.md)恢复节点卷和数据库，确认节点 ID、工作区卷 ID 与备份一致后，先启动 `migrate`，再恢复控制面开关并启动 worker：

```sh
docker compose --profile xunxing-dialog stop cloud-agent-worker
docker compose up -d migrate
docker compose --profile xunxing-dialog up -d --wait
```

中断的运行在租约到期后标记失败，不自动重放可能已产生外部效果的回合；由用户在桌面端重新发送。恢复后先在隔离环境核对历史会话、产物和点数流水，再开放真实账号。

回滚只处理 worker：先关闭控制面 `DEOS_CLOUD_AGENT_DIALOG_ENABLED`（独立 node-host 的 both worker 同时关闭 `DEOS_CLOUD_AGENT_ENABLED` 并停止该 worker）并应用配置，然后执行 `/usr/local/sbin/deos-deploy compose stop cloud-agent-worker`（独立环境使用上面的 profile 停止命令）。不要回滚整个栈或删除其他容器、卷；worker 退出后不影响计划/运行、Web 与既有工作区。

仅启用对话接口时，桌面端可打开历史会话、发送消息和预览产物。需要从对话查询计划与运行时，控制面与工作器都需设置 `DEOS_CLOUD_AGENT_ENABLED=true`。工作器向模型提供只读的计划和运行摘要，查询成功后用户可在对话中打开管理视图。运行定时计划仍使用上述独立 node-host 的 both worker（本栈 profile 保持关闭），按[七曜巡星 V0 本地验收](../../docs/runbooks/xunxing-local-acceptance.md)准备节点执行镜像与来源。

## 运维

- 独立环境用 `docker compose ps` 查看服务，生产使用 `/usr/local/sbin/deos-deploy compose ps`。查看相关服务日志时，可在相应入口后使用 `logs --tail=100 control-plane ai-gateway qiyao-worker`；启用对话 profile 后加入 `cloud-agent-worker`。
- 提交 f04b1ee 的租约回收在事务提交后输出 `cloud_agent_lease_recovery` 计数：`requeued`、`attempts_exhausted`、`needs_review`；有回收时 info，`attempts_exhausted` 或 `needs_review` 非零时 warn，不记录运行内容，无到期租约时保持静默。核对独立 node-host worker 日志中的该键即可确认回收结果。
- 升级前备份 Postgres、发行目录和配置。数据库可用 `docker compose exec -T postgres pg_dump -U deos -Fc deos > deos.dump` 导出。发行目录包含目录索引和历史版本，两者一起备份。
- 生产主机按 [GitHub 发布流程](GITHUB-DEPLOYMENT.md) 使用已批准的镜像摘要。上线前在隔离环境恢复一次备份，再验证成员登录、账本、任务和发行目录。服务凭据通过部署环境配置。

当前 `qiyao-worker` 容器服务按任务处理文本请求。巡星 worker 是独立的可选服务，默认不启动，只在启用 `xunxing-dialog` profile 后消费对话回合；每人定时计划的 both 执行由独立 node-host worker 承担，本栈 profile 保持关闭。租户授权、记录和账单由平台隔离。每租户独享 OCI 容器、云端执行完整七曜工作流、客户端自动升级和第三方在线送审属于后续接入。
