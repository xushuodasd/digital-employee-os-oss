# Workspace Runtime Distribution and Installer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让发布产物自带工作区运行时（nerdctl、CNI、node-agent）与工作区镜像，新服务器用一条 `deos-deploy workspace-node install --apply` 完成安装和接入。

**Architecture:** 把运行时文件打进已有的 `services` 镜像（不新增镜像种类）；CI 额外构建并发布 `linux-workspace` 镜像，写进 release.json 的可选 `workspace` 条目；`deos-deploy` 的 manifest 校验接受 3 个或 4 个镜像，并新增 `workspace-node install` 子命令，从 services 镜像提取运行时、从 GHCR 拉取工作区镜像并导入 containerd。

**Tech Stack:** Docker 多阶段构建、GitHub Actions、Bash 部署器、Python 部署器测试、nerdctl 2.4.3、CNI plugins 1.10.0、Go 1.27.5。

**Spec:** [deploy/cloud/README.md](../../../deploy/cloud/README.md)（私有 Linux 工作区节点）与 [GITHUB-DEPLOYMENT.md](../../../deploy/cloud/GITHUB-DEPLOYMENT.md)；本计划落地 2026-12-09 生产事故的部署侧修复。

## Global Constraints

- `services` 镜像内运行时固定为 nerdctl `2.4.3`（SHA-256 `d1a82bae6efc4f69bc00e891d958ff7b477b51d4b3c07ea257c00f35acfa1ddd`）与 CNI plugins `1.10.0`（SHA-256 `ce8603d6a1bd448efba5bd6dc44f38dce349f821aa57e1bb354b52628ebf1853`）。
- node-agent 二进制必须与同一提交的 services 镜像一起构建，不单独版本化。
- release.json 里的 `workspace` 条目可选；只有 `postgres`、`services`、`web` 的旧 release 标签必须继续可用（回滚路径）。
- 安装脚本必须幂等：已有 `/etc/deos/node-agent.env` 默认不覆盖，只有显式 `--force` 才重写。
- node-agent 默认只监听 compose `deos-cloud_backend` 网络的网关地址，不监听 `0.0.0.0`。
- 令牌只从 `/etc/deos/cloud.env` 的 `DEOS_INTERNAL_TOKEN` 读取，不新增凭据，不写日志。
- 所有安装文件的权限：二进制 `0755`、env 与 unit `0600`/`0644`，env 目录 `0700`。
- 镜像与归档全部来自 GHCR 或镜像内固定文件；安装过程不得依赖目标机访问 GitHub。

## Review Focus

- 旧 release（3 镜像）执行正常发布与回滚时，部署器不能因缺少 `workspace` 条目失败。
- 新 release 的 manifest 中 `workspace` 摘要格式错误或指向别的仓库时必须失败。
- 第二次执行 install 不能覆盖已有节点 ID、监听地址或内部令牌。
- 安装失败时不能留下半写入的 `/etc/deos/node-agent.env` 或半启动的 systemd 服务。
- `--apply` 重启控制面后，如果 node-agent 未就绪，必须明确报错而不是静默成功。

---

### Task 1: services 镜像内置工作区运行时

**Files:**
- Modify: `deploy/cloud/services.Dockerfile`

**Interfaces:**
- Produces: 镜像内固定路径
  - `/usr/local/lib/deos/workspace-runtime/nerdctl`
  - `/usr/local/lib/deos/workspace-runtime/node-agent`
  - `/usr/local/lib/deos/workspace-runtime/cni/<plugin>`
- Consumes: `DEOS_BASE_IMAGE_PREFIX` 仍作用于所有基础镜像。

- [ ] **Step 1: 增加 node-agent 构建**

在 `build` 阶段（`deploy/cloud/services.Dockerfile:1-22`）加入 `COPY apps/node-agent apps/node-agent`（现有只复制了 `go.mod`），并在同一 `RUN go build ...` 链里追加：

```
go build -trimpath -s -w -o /out/node-agent ./apps/node-agent/cmd/node-agent
```

- [ ] **Step 2: 增加固定版本的运行时下载阶段**

新增 `runtime-fetch` 阶段，基础镜像使用 `alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2`（保留 `${DEOS_BASE_IMAGE_PREFIX}` 前缀），`apk add --no-cache curl` 后下载并校验两个归档：

```
https://github.com/containerd/nerdctl/releases/download/v2.4.3/nerdctl-2.4.3-linux-amd64.tar.gz
https://github.com/containernetworking/plugins/releases/download/v1.10.0/cni-plugins-linux-amd64-v1.10.0.tgz
```

用 `echo "<sha256>  <file>" | sha256sum -c -` 校验；把 `nerdctl` 解到 `/out/nerdctl`，CNI 插件解到 `/out/cni/`。

- [ ] **Step 3: 复制到最终镜像**

最终阶段（`debian:bookworm-slim`）增加：

```
COPY --from=runtime-fetch /out/nerdctl /usr/local/lib/deos/workspace-runtime/nerdctl
COPY --from=runtime-fetch /out/cni/ /usr/local/lib/deos/workspace-runtime/cni/
COPY --from=build /out/node-agent /usr/local/lib/deos/workspace-runtime/node-agent
```

- [ ] **Step 4: 构建并验证**

Run:

```bash
docker build -f deploy/cloud/services.Dockerfile -t deos/services:runtime-check .
docker run --rm --entrypoint /usr/local/lib/deos/workspace-runtime/nerdctl deos/services:runtime-check --version
docker run --rm --entrypoint /usr/local/lib/deos/workspace-runtime/node-agent deos/services:runtime-check 2>&1 | grep -q INTERNAL_API_TOKEN
docker run --rm --entrypoint /usr/local/lib/deos/workspace-runtime/cni/bridge deos/services:runtime-check 2>&1 | grep -q CNI_COMMAND
```

Expected: nerdctl 输出 `2.4.3`；node-agent 因缺少令牌报 `INTERNAL_API_TOKEN`；bridge 插件报缺少 `CNI_COMMAND` 环境变量。

- [ ] **Step 5: 提交**

```bash
git add deploy/cloud/services.Dockerfile
git commit -m "build: bundle the workspace runtime in the services image"
```

---

### Task 2: CI 构建并发布工作区镜像

**Files:**
- Modify: `.github/workflows/production-images.yml`
- Modify: `deploy/cloud/test_deploy.py`（新增 manifest fixtures，不改旧 fixtures）
- Modify: `deploy/cloud/rehearse_candidate.py` 仅在候选预演需要时（见 Step 4）

**Interfaces:**
- Consumes: Task 1 的 services 镜像。
- Produces: 工作区镜像发布在已有的 GHCR `services` 包内（标签前缀 `workspace-`）；release.json 增加键 `workspace: ghcr.io/<repo>/services@sha256:<64hex>`。

- [ ] **Step 1: 构建并扫描工作区镜像**

在 `build-scan` 的 build 步骤追加：

```bash
"${build[@]}" -f deploy/images/linux-workspace.Dockerfile \
  --build-arg DEOS_BASE_IMAGE_PREFIX="${DEOS_BASE_IMAGE_PREFIX:-}" \
  -t deos/release-workspace:ci deploy/images
docker run --rm --entrypoint /usr/local/bin/node deos/release-workspace:ci --version
```

新增一次 trivy 扫描 `deos/release-workspace:ci`，输出 `artifacts/trivy-workspace.sarif`。

- [ ] **Step 2: 发布并写入 release.json**

在 `publish` 步骤新增 `workspace=$(publish workspace services workspace)`：该账号的 `GITHUB_TOKEN` 可以推已有包、但新建包在 manifest 阶段被拒，因此把构建标签 `deos/release-workspace:ci` 推到已有 `services` 包的 `workspace-<tag>` 标签，再取该镜像的摘要。`jq` 的 `images` 对象扩展为 `{postgres, services, web, workspace}`；`workspace` 是 release.json 的键，指向 `services` 包内的摘要，部署器与晋级校验按这个前缀核对。

- [ ] **Step 3: 新增 manifest fixture 测试**

在 `deploy/cloud/test_deploy.py` 顶部新增：

```python
WORKSPACE_IMAGES = dict(IMAGES, workspace='ghcr.io/example/deos/services@sha256:' + 'a' * 64)
```

新增测试：

- `test_manifest_accepts_workspace_image`：用 `WORKSPACE_IMAGES` 打 tag，部署成功。
- `test_manifest_rejects_workspace_image_from_another_repository`：把 `workspace` 指向 `ghcr.io/example/other/services@sha256:...`，断言 `release manifest` 错误。
- `test_manifest_rejects_workspace_image_in_its_own_package`：把 `workspace` 指向 `ghcr.io/example/deos/workspace@sha256:...`，断言 `release manifest` 错误。
- `test_manifest_rejects_partial_workspace_entry`：4 个键里把 `workspace` 换成非法值，断言失败。

- [ ] **Step 4: 检查候选预演**

Run: `python3 -B deploy/cloud/test_deploy.py -k manifest`
Expected: 新增测试按 Step 3 的预期失败（Task 3 实现后通过）。

- [ ] **Step 5: 提交**

```bash
git add .github/workflows/production-images.yml deploy/cloud/test_deploy.py
git commit -m "build: publish the workspace image with the release"
```

---

### Task 3: manifest 校验接受可选的 workspace 条目

**Files:**
- Modify: `deploy/cloud/host/deos-deploy:133-175`（`set_release_images`）
- Test: `deploy/cloud/test_deploy.py`

**Interfaces:**
- Consumes: Task 2 的 4 键 release.json。
- Produces: 环境变量 `DEOS_RELEASE_WORKSPACE_IMAGE`（存在时为摘要引用，不存在时为空字符串）。

- [ ] **Step 1: 写失败测试**

保留现有 3 镜像测试不变；新增 `test_old_three_image_manifest_still_deploys`（使用现有 `IMAGES`）与 `test_four_image_manifest_exports_workspace_image`（使用 `WORKSPACE_IMAGES`，在部署器的 mock `docker compose config` 里断言 `DEOS_RELEASE_WORKSPACE_IMAGE` 已导出，可通过日志或新增一个 `--images` 输出项检查）。

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -B deploy/cloud/test_deploy.py -k 'manifest or workspace_image'`
Expected: 4 镜像用例失败（当前要求恰好 3 个）。

- [ ] **Step 3: 实现可选校验**

`set_release_images` 中的 Python 校验改为：

```python
packages = ("postgres", "services", "web")
optional = ("workspace",)
if set(images) not in (set(packages), set(packages) | set(optional)):
    sys.exit(1)
for package in packages + tuple(p for p in optional if p in images):
    prefix = f"ghcr.io/{repository.lower()}/{package}@sha256:"
    ...
    print(image)
```

Bash 侧按固定顺序读取输出，并显式导出：

```bash
export DEOS_RELEASE_POSTGRES_IMAGE=${images[0]}
export DEOS_RELEASE_SERVICES_IMAGE=${images[1]}
export DEOS_RELEASE_WEB_IMAGE=${images[2]}
export DEOS_RELEASE_WORKSPACE_IMAGE=${images[3]:-}
```

- [ ] **Step 4: 运行测试**

Run: `python3 -B deploy/cloud/test_deploy.py`
Expected: 全部通过（旧 3 镜像与新增 4 镜像用例均通过）。

- [ ] **Step 5: 提交**

```bash
git add deploy/cloud/host/deos-deploy deploy/cloud/test_deploy.py
git commit -m "feat(deploy): accept an optional workspace image in the release manifest"
```

---

### Task 4: `workspace-node install` 子命令

**Files:**
- Modify: `deploy/cloud/host/deos-deploy`（新增 mode、函数与 usage）
- Test: `deploy/cloud/test_deploy.py`（扩展 `MOCK_DOCKER`，新增 `nerdctl`、`systemctl` mock）

**Interfaces:**
- Consumes: `set_release_images` 导出的 `DEOS_RELEASE_SERVICES_IMAGE` 与 `DEOS_RELEASE_WORKSPACE_IMAGE`；`/etc/deos/cloud.env` 的 `DEOS_INTERNAL_TOKEN`。
- Produces:
  - `deos-deploy workspace-node install [--node-id ID] [--bind ADDR] [--force] [--apply]`
  - 安装文件：`/usr/local/bin/nerdctl`、`/usr/local/bin/deos-node-agent`、`/opt/cni/bin/*`、`/etc/deos/node-agent.env`、`/etc/systemd/system/deos-node-agent.service`
  - `--apply` 时更新 `/etc/deos/cloud.env` 的 `NODE_AGENT_URL`、`WORKSPACE_NODE_ID`、`WORKSPACE_IMAGE` 并执行 `compose up -d --no-deps control-plane`。

- [ ] **Step 1: 写失败测试**

新增测试：

- `test_workspace_node_install_requires_workspace_image`：3 镜像 release 执行 install，断言退出非 0 且 stderr 含 `workspace image`。
- `test_workspace_node_install_extracts_and_imports`：4 镜像 release，断言 mock 收到 `docker create`、三次 `docker cp`、`docker save`、`nerdctl load`，且写入的文件在临时根目录下（测试需把 `/usr/local/bin`、`/opt/cni/bin`、`/etc/deos`、`/etc/systemd/system` 替换为临时路径，参照现有脚本替换方式）。
- `test_workspace_node_install_is_idempotent`：连续执行两次，断言第二次没有覆盖已有 env 中的 `NODE_ID`/`NODE_AGENT_HTTP_ADDR`。
- `test_workspace_node_install_failure_leaves_no_config`：让 mock `docker cp` 失败，断言退出非 0 且 `/etc/deos/node-agent.env` 与 systemd unit 都没有被创建。
- `test_workspace_node_install_apply_aborts_when_node_unhealthy`：让 mock `/readyz` 返回失败，断言 `--apply` 不会修改 `cloud.env`、不会调用 `compose up`。
- `test_workspace_node_install_apply_updates_env_and_restarts_control_plane`：带 `--apply`，断言 cloud.env 出现三项配置且 mock 收到 `up -d --no-deps control-plane`。

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -B deploy/cloud/test_deploy.py -k workspace_node_install`
Expected: FAIL，`workspace-node` 不是已知命令。

- [ ] **Step 3: 实现安装流程**

在 `deos-deploy` 的参数解析里新增 `workspace-node` 模式；`install` 分支按顺序执行：

1. 校验 `DEOS_RELEASE_WORKSPACE_IMAGE` 非空。
2. `docker create --name deos-workspace-runtime-$$ "$DEOS_RELEASE_SERVICES_IMAGE" /bin/true`，用 `trap` 保证清理。
3. `docker cp` 提取 `nerdctl`、`node-agent`、`cni/.`，安装到固定路径并 `chmod 0755`。
4. `docker pull --platform linux/amd64 "$DEOS_RELEASE_WORKSPACE_IMAGE"`，`docker save` 到临时文件，`nerdctl --address /run/containerd/containerd.sock --namespace default load -i <tmp>`。
5. 绑定地址：`--bind` 优先；否则 `docker network inspect deos-cloud_backend --format '{{range .IPAM.Config}}{{.Gateway}}{{end}}'` 加 `:8083`。
6. 节点 ID：`--node-id` 优先，否则 `hostname -s`。
7. 若 `/etc/deos/node-agent.env` 不存在或 `--force`，先在 `mktemp` 文件中用 `umask 077` 写完整内容，校验后再 `mv -f` 到目标路径；unit 同理，确保失败时不留半成品。
8. 若 unit 不存在，写入与 [README 示例](../../../deploy/cloud/README.md)一致的 systemd unit；`systemctl daemon-reload && systemctl enable --now deos-node-agent`。
9. `curl -fsS --max-time 5 "http://$bind/readyz"` 验证；失败则 `die`，且此时不得修改 `cloud.env`。
10. `--apply` 时备份 cloud.env，upsert `NODE_AGENT_URL`、`WORKSPACE_NODE_ID`、`WORKSPACE_IMAGE=deos/linux-workspace:local`，执行 `select_compose`、`validate_compose`、`${compose[@]} up -d --no-deps control-plane`。
11. 输出摘要：节点 ID、监听地址、镜像摘要、下一步提示。

- [ ] **Step 4: 运行测试**

Run: `python3 -B deploy/cloud/test_deploy.py`
Expected: 全部通过。

- [ ] **Step 5: 提交**

```bash
git add deploy/cloud/host/deos-deploy deploy/cloud/test_deploy.py
git commit -m "feat(deploy): install the workspace node from the approved release"
```

---

### Task 5: 文档与验收

**Files:**
- Modify: `deploy/cloud/README.md`
- Modify: `deploy/cloud/GITHUB-DEPLOYMENT.md`
- Modify: `docs/runbooks/linux-workspace-local-acceptance.md`

**Interfaces:** 无代码接口。

- [ ] **Step 1: README 改为一键安装**

把「私有 Linux 工作区节点」手工步骤改为：先正常发布，再执行 `deos-deploy workspace-node install --apply`；保留手工步骤作为排障附录。写明脚本从 GHCR 拉取 services 镜像内的工作区运行时与 `workspace` 镜像，不访问 GitHub。

- [ ] **Step 2: 发布手册增加验收项**

在发布验收里增加：`deos-deploy workspace-node install --apply` 后 `GET /v1/node` 返回 `backend=nerdctl`、`workspaceGenerationFence=true`；控制台个人容器可启动到「运行中」。

- [ ] **Step 3: 运行检查**

Run: `python3 -B deploy/cloud/test_deploy.py`
Run: `npm run check:docs`
Run: `docker build -f deploy/cloud/services.Dockerfile -t deos/services:runtime-check .`
Expected: 全部通过。

- [ ] **Step 4: 提交**

```bash
git add deploy/cloud/README.md deploy/cloud/GITHUB-DEPLOYMENT.md docs/runbooks/linux-workspace-local-acceptance.md
git commit -m "docs: install the workspace node from the release artifacts"
```
