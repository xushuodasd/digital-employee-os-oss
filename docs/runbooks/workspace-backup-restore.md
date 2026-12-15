# 工作区卷与控制面数据库备份恢复

本手册对应 [容量与封闭试点清单](../linux-workspace-capacity-checklist.md) 的备份与回滚项。它在本地 Docker Desktop 实例上对工作区持久卷和控制面数据库取同一时间点快照，恢复到隔离卷后核对字节、配额、所有者和权限，并验证停止/重建不会删除用户目录。生产环境应把同样的检查映射到目标主机的卷快照和数据库备份工具。

示例实例 `ws-capacity-1`：数据库容器 `deos-formal-db-ws-capacity-1`，节点容器 `deos-formal-node-ws-capacity-1`，持久卷 `deos-formal-state-ws-capacity-1` 和 `deos-formal-db-data-ws-capacity-1`。备份目录使用 `%LOCALAPPDATA%\DeosFormalRuntime\ws-capacity-1\backup-drill\<时间戳>`，不提交到仓库。凭据从实例运行目录的 env 文件读取，不复制到备份目录，也不写入本文。

## 1. 前置条件

- 实例已启动且工作区可读写；记录提交、实例、端口和目录。
- 本机有 `docker`、`sha256sum`，并已缓存 `golang:1.26.11-bookworm`（用于 `tar` 和校验）与 `deos/postgres:16-hardened`（用于恢复数据库）。
- 暂停其他会修改该实例的容量测试或验收。快照期间实例服务会停止，浏览器入口不可用。
- 选择演练专用工作区，避免使用他人正在编辑的数据。

## 2. 准备可核对的数据

在演练工作区内写入固定内容，并记录哈希、大小、模式、所有者和目录结构。以下命令通过节点容器直接执行，等价于工作区内的 Shell 操作：

```bash
NODE=deos-formal-node-ws-capacity-1
WORKLOAD=deos-<workloadId>
docker exec "$NODE" /opt/nerdctl/nerdctl exec "$WORKLOAD" sh -c '
  mkdir -p /workspace/drill-20261201/nested
  head -c 131072 /dev/urandom > /workspace/drill-20261201/alpha.bin
  printf "beta\n" > /workspace/drill-20261201/nested/beta.txt
  chmod 750 /workspace/drill-20261201
  chmod 640 /workspace/drill-20261201/alpha.bin
  chmod 600 /workspace/drill-20261201/nested/beta.txt
  cd /workspace/drill-20261201
  sha256sum alpha.bin nested/beta.txt
  stat -c "%u:%g %a %s %n" . alpha.bin nested nested/beta.txt
'
```

同时通过文件 API 读回 `alpha.bin` 并比对哈希，确认产品路径与直接读写一致。记录工作区 `id`、`workloadId`、`volumeId` 和工作区的 `desiredState`/`observedState`。

## 3. 验证停止与重建不删除用户目录

1. 停止工作区，等待 `observedState=stopped`。用文件 API 读取 `drill-20261201/alpha.bin`，哈希应与写入时一致。
2. 再次启动工作区，等待 `ready`。用文件 API 或终端读回同一文件，哈希一致；记录工作区、工作负载和卷标识在停止/启动前后保持稳定。
3. 若改动 node-agent 或卷实现，另做一次 `-Action RestartNode`，再读回文件。

## 4. 同一时间点快照

先停止控制面、Web、节点和数据库，确保没有新的写入；PostgreSQL 会执行正常关闭。然后分别打包两个卷：

```bash
docker stop deos-formal-web-ws-capacity-1 deos-formal-api-ws-capacity-1 \
  deos-formal-node-ws-capacity-1 deos-formal-db-ws-capacity-1

STAMP=20261201T120000Z
BACKUP="$LOCALAPPDATA/DeosFormalRuntime/ws-capacity-1/backup-drill/$STAMP"
mkdir -p "$BACKUP"

docker run --rm \
  -v deos-formal-state-ws-capacity-1:/src:ro \
  -v "$BACKUP":/backup \
  golang:1.26.11-bookworm \
  sh -c 'tar -C /src --numeric-owner -cpf /backup/state.tar .'

docker run --rm \
  -v deos-formal-db-data-ws-capacity-1:/src:ro \
  -v "$BACKUP":/backup \
  golang:1.26.11-bookworm \
  sh -c 'tar -C /src --numeric-owner -cpf /backup/db.tar .'
```

生成清单并记录：

```bash
cd "$BACKUP"
sha256sum state.tar db.tar > SHA256SUMS
ls -l state.tar db.tar
```

清单只包含哈希、大小和实例标识，不含凭据和用户文件内容。

## 5. 恢复到隔离卷

使用新卷名，不覆盖源卷：

```bash
STAMP=20261201T120000Z
SRC="$LOCALAPPDATA/DeosFormalRuntime/ws-capacity-1/backup-drill/$STAMP"
docker volume create deos-restore-state-$STAMP
docker volume create deos-restore-db-$STAMP

docker run --rm -v deos-restore-state-$STAMP:/dst -v "$SRC":/backup:ro \
  golang:1.26.11-bookworm sh -c 'tar -C /dst --numeric-owner -xpf /backup/state.tar'

docker run --rm -v deos-restore-db-$STAMP:/dst -v "$SRC":/backup:ro \
  golang:1.26.11-bookworm sh -c 'tar -C /dst --numeric-owner -xpf /backup/db.tar'
```

用实例运行目录的 `db.env` 启动隔离数据库，端口使用未占用的 `17580`：

```bash
RUNTIME="$LOCALAPPDATA/DeosFormalRuntime/ws-capacity-1"
docker run -d --rm --name deos-restore-db-$STAMP \
  -p 127.0.0.1:17580:5432 \
  --env-file "$RUNTIME/db.env" \
  -v deos-restore-db-$STAMP:/var/lib/postgresql/data \
  deos/postgres:16-hardened
docker exec deos-restore-db-$STAMP pg_isready -h 127.0.0.1 -U deos -d deos
```

## 6. 恢复核对

### 数据库

```bash
docker exec deos-restore-db-$STAMP psql -X -U deos -d deos -c \
  "SELECT count(*) AS workspaces FROM workspaces;"
docker exec deos-restore-db-$STAMP psql -X -U deos -d deos -c \
  "SELECT id, org_id, desired_state, observed_state, workload_id, volume_id, generation
     FROM workspaces WHERE id='<workspaceId>';"
```

与快照前记录的数量和字段逐项比对，至少包括工作区行、卷标识、代次、期望/观测状态，以及用户与成员数量。数据库恢复后不要直接接管源实例的端口；只读核对后停止隔离数据库。

### 工作区卷

```bash
docker run --rm -v deos-restore-state-$STAMP:/data:ro \
  golang:1.26.11-bookworm sh -c '
  cd /data/workspaces/<orgId>/<volumeId>
  sha256sum drill-20261201/alpha.bin drill-20261201/nested/beta.txt
  stat -c "%u:%g %a %s %n" . drill-20261201 drill-20261201/alpha.bin \
    drill-20261201/nested drill-20261201/nested/beta.txt
  cat ../<volumeId>.meta.json
  du -sb .
'
```

核对：

- 文件哈希与大小与快照前一致，目录和文件模式一致。
- 文件所有者与权限为非 root 用户 `65532:65532`；卷根目录为 `700`。
- `*.meta.json` 的 `projectId`、`byteLimit`、`inodeLimit`、`hardQuota`/`quotaMode` 与源一致。
- 实际占用字节不超过字节上限；如启用 XFS 项目配额，另用 `xfs_quota -x -c "report -p -h"` 核对项目用量。

### 配额与权限

本地 Docker Desktop 没有 XFS 项目配额，工作区卷记录 `hardQuota=false`、`quotaMode=soft`，由文件 API 在应用层拒绝超额。恢复后的核对以 `meta.json` 和实际占用为准，不能把本地结果当作硬配额已验证。目标主机启用项目配额后，必须重复本节并核对 `xfs_quota` 的项目字节和 inode。

## 7. 清理与恢复源实例

```bash
docker stop deos-restore-db-$STAMP
docker volume rm deos-restore-state-$STAMP deos-restore-db-$STAMP
pwsh -File deploy/local/formal-linux.ps1 -Action Start -Instance ws-capacity-1 \
  -WebPort 17375 -ApiPort 17381 -NodePort 17383 -DatabasePort 17579
```

启动后用文件 API 读回演练文件，确认源实例数据未受影响；保留备份 tar 和 `SHA256SUMS` 供复盘，按保留策略清理。

## 8. 回滚

- 数据回滚时，先停止实例，按第 5 节恢复到新卷，再以新卷替换源卷（保留原卷直到核对通过）。不要在原卷上直接解包覆盖。
- 数据库回滚后核对工作区、任务、确认和通知行数；如只需恢复单个工作区，优先使用卷快照，避免覆盖整库。
- 回滚后重建工作负载即可，卷标识保持不变。记录实例、提交、快照时间、恢复卷名和核对结果。

## 本次演练记录（2026-12-01）

- 实例 `ws-capacity-1`，源码分支 `docs/workspace-capacity-pilot`（基线 `a37cb9e`），端口 Web 17375 / API 17381 / Node 17383 / DB 17579。快照时间 `2026-12-01T11:37:00Z`，备份目录 `%LOCALAPPDATA%\DeosFormalRuntime\ws-capacity-1\backup-drill\20261201T113700Z`。
- 演练数据：工作区 `846497f0-62d1-4053-abd0-0c85cc6f80b0`（演示账号），`/workspace/drill-20261201/alpha.bin` 131,072 字节，SHA-256 `fb45e038…6232d7`；`nested/beta.txt` 5 字节，SHA-256 `f2c82dec…f151ad`。所有者和权限为 `65532:65532`，模式 `750/640/755/600`，卷根 `700`。
- 停止与重建：文件 API 在运行、停止、再次启动后均返回 200，大小和 SHA 一致；工作区、工作负载和卷标识保持 `846497f0…`，代次 5。
- 快照：`state.tar` 65,187,840 字节，SHA-256 `1389cd11…37cb0c`；`db.tar` 70,963,200 字节，SHA-256 `c01a9bfc…bd6593`；`SHA256SUMS` 已写入备份目录。快照前数据库计数：workspaces 9、users 13、user_roles 13、desktop_tasks 94、task_confirmations 0、user_notifications 94、audit_log 388。
- 恢复：新卷 `deos-restore-state-20261201T113700Z` 与 `deos-restore-db-20261201T113700Z`；恢复数据库在 17580 就绪。全部计数与工作区行（id、org、期望/观测状态、workloadId、volumeId、generation）与源一致。
- 卷核对：两个文件哈希与源一致；所有者为 `65532:65532`；模式与源一致；`meta.json` 的 `projectId=338301239`、`byteLimit=268435456`、`inodeLimit=8192`、`hardQuota=false`、`quotaMode=soft`；实际占用 544,061 字节、96 个文件，源卷同为 544,061 字节 / 96 个文件。组织目录为 `root:root 700`，卷目录为 `65532:65532 700`。
- 清理与重启：停止恢复数据库并删除两个恢复卷。用同一卷重启源实例后，containerd 恢复工作区容器，文件 API 返回相同哈希，终端往返 16 ms。
- 未覆盖：XFS 项目硬配额与 `xfs_quota` 核对（本机只有软配额）、生产卷快照工具、跨节点恢复、误删对象保留策略、备份保留与加密、数据库角色与凭据轮换。

## 本次配对快照记录（2026-12-05）

对应[夜间发布候选 TODO](../superpowers/plans/2026-12-04-qiyao-release-overnight.md)的配对快照行。以下仅为本地合成演练，不构成生产就绪结论。

- 快照对象为本地实际产品 `c2756d6` 的合成 fixture `qiyao-backup-5a72dcb318ef`。源工作区在 generation 2 时仍可写；随后对源执行隔离数据库正常关闭并取配对快照。
- 归档哈希（截断）：`state.tar` `b66935f1…`，`db.tar` `06767432…`；完整哈希保留在本地 `SHA256SUMS`，不写入本文。
- 恢复克隆使用 PostgreSQL 16.16。与源逐项一致：workspace UUID、workload UUID、volume ID、generation、owner、tenant；文件哈希、UID/GID、mode；节点 fence 为 generation 2。
- 源实例原样重启后无损坏；真实产品 API 读回两个文件哈希一致；同组织非 owner 返回 404，跨租户返回 403。随后 start/stop 保持相同 workspace/workload/volume ID，generation 依次为 3 和 4。
- 核对后删除临时克隆卷，保留源卷、源实例与归档。本轮只有 soft-quota 元数据，没有 live XFS；硬配额与 `xfs_quota` 仍未验证。

