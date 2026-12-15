# 供应链与镜像二进制扫描

> 版本：v1.4（2026-12-08）
> 性质：内部供应链基线，不替代第三方渗透测试、镜像签名或准入控制。

## 1. 范围

| 检查 | 工具 | 覆盖对象 | 门禁 |
| --- | --- | --- | --- |
| 密钥扫描（自研） | `scripts/scan-secrets.mjs` | 业务代码、配置、脚本、文档 | `npm run security` |
| 密钥扫描（独立） | gitleaks v8.30.1 | 同上；同时扫描完整 Git 历史（CI `fetch-depth: 0`） | `npm run security` |
| 基础镜像摘要 | `scripts/check-pinned-images.mjs` | `deploy/` 下 Dockerfile 与 compose 的外部镜像 | `npm run security` / `npm run check:images` |
| 依赖漏洞 | npm audit / govulncheck v1.10.0 / gosec v2.30.0 | npm 与 4 个 Go 模块 | `npm run security` |
| SBOM | CycloneDX（npm + Go） | 全部生产依赖 | `npm run security` |
| SBOM 完整性 | SHA-256 | `artifacts/sbom.cdx.json` | `npm run security` |
| 镜像可执行代码 | govulncheck `-mode=binary` | agentd Linux 静态二进制（scratch 镜像的唯一内容） | `npm run security` |
| 配置扫描 | Trivy v0.76.2 config | `deploy/` Dockerfile 与 compose | `npm run security` |
| 镜像漏洞 | Trivy v0.76.2 image | agentd 镜像 tar（vuln + secret，HIGH/CRITICAL，忽略未修复） | `npm run security`（存在 tar 时）/ CI image job |
| 镜像运行身份 | `docker image inspect` | `deploy/images/agentd-scratch.Dockerfile` | CI `image` job |
| 镜像构建 | Docker / nerdctl | agentd scratch、加固 Postgres、应用服务和 Web 最终镜像 | CI `image` 及生产镜像作业 |
| 外部基础镜像 | Trivy v0.76.2 image（报告模式） | Postgres/Redis 上游镜像 tar | `npm run security:base-images` |
| 生产镜像漏洞 | Trivy image（阻断模式） | 加固 Postgres、应用服务和 Web 最终镜像 | CI `production-images-pr` / `production-images` |
| 加固 Postgres | Trivy v0.76.2 image（阻断模式） | `deos/postgres:16-hardened` tar | `npm run security:base-images` |

### 基础镜像扫描结果（2026-11-25）

| 镜像 | HIGH/CRITICAL（已修复） | 说明 |
| --- | --- | --- |
| `redis:7-alpine` | 0 | Alpine 3.22.8，20 个包，无 HIGH/CRITICAL |
| `postgres:16-alpine` | 27 | Alpine 3.24.4；26 条来自 `gosu` 内嵌 Go 1.24.6 标准库（crypto/tls、net/http 等），1 条 `libxml2 2.13.9-r2` |
| `postgres:16-bookworm` | 26 | 仅 `gosu` 内嵌 Go 1.24.6 标准库，Debian 12.15 系统包 0 |
| `postgres:17-alpine` | 27 | 同样受 `gosu` 内嵌 Go 标准库影响，另有 `libxml2` |
| `deos/postgres:16-hardened` | **0** | Postgres 16.16（Debian 12.15）+ gosu 1.20 用 Go 1.27.5 重建；vuln 0 / secret 0 |

上游镜像的问题来自官方镜像内嵌的 `gosu` 二进制与 libxml2，不能通过升级 Postgres 小版本消除。`deploy/compose/docker-compose.yml` 与 `deploy/images/postgres-hardened.Dockerfile` 改为基于 `postgres:16-bookworm`，在构建阶段用 `golang:1.27.5-alpine` 从 gosu 1.20 源码重新编译并覆盖 `/usr/local/bin/gosu`，最终镜像只保留运行时需要的 Postgres 与静态 gosu。上游 `postgres:16-alpine` 仍由报告模式跟踪，等待官方重建。

Trivy config 对 `postgres-hardened.Dockerfile` 的 `DS-0002`（镜像未声明非 root USER）做了**文件级精确豁免**，原因见 `.trivyignore.yaml`：官方入口脚本必须以 root 启动完成数据目录初始化，再通过 gosu 降权到 `postgres` 运行数据库；镜像内不含业务代码。豁免不影响其他 Dockerfile 的 root 检查。

## 2. 本地证据（2026-11-25）

| 项目 | 结果 |
| --- | --- |
| 自研密钥扫描 | 0 findings |
| gitleaks 8.30.1（业务代码） | 0 findings |
| govulncheck（源码，control-plane / ai-gateway） | 0 vulnerabilities |
| gosec high/high | 0 issues |
| agentd 二进制 govulncheck | 0 vulnerabilities |
| Trivy config（deploy/） | 0 misconfigurations（HIGH/CRITICAL） |
| Trivy image（agentd tar） | 0 vulnerabilities / 0 secrets（HIGH/CRITICAL，忽略未修复） |
| Trivy image（hardened Postgres tar） | 0 vulnerabilities / 0 secrets（HIGH/CRITICAL，忽略未修复） |
| 加固 Postgres 运行验证 | `postgres --version` 为 16.16；`gosu postgres id` 返回 `uid=999(postgres)` |
| SBOM | 343 components，sha256 `37fa0c133c019949f93d28c37f3bfefbb898fbe649e9146eb571a1b97017b48e` |
| agentd scratch 镜像 | 构建成功；`User=65532:65532`；`/agentd -h` 可执行 |

镜像构建在 Linux arm64 验收节点（Lima / nerdctl）完成；agentd 最终镜像只包含静态 Go 二进制，无 OS 包管理器与 shell。加固 Postgres 镜像保留官方入口脚本与运行用户，仅替换 gosu。

### 2026-12-08 更新：摘要固定、全历史扫描与竞态测试

- `deploy/` 下所有外部基础镜像改为 `tag@sha256:...`：golang、node、debian、caddy、postgres、redis、python、docker:dind、alpine 与 Playwright 基础镜像均固定到经镜像站核对的索引摘要。新增静态门禁 `npm run check:images`，`npm run security` 会在出现未固定镜像时失败。本地 compose 删除未使用的 MinIO 服务：`minio/minio:latest` 在公共仓库已无法获取，仓库内也没有 S3 依赖。
- gitleaks 8.30.1 增加完整历史扫描；原开发历史中有 3 处测试幂等键误报，当前代码已改为运行时生成。开源仓库未携带历史忽略清单。CI `security` job 使用 `fetch-depth: 0`。
- `go test -race` 在 Linux `golang:1.26.11-bookworm` 容器中执行：control-plane、ai-gateway、node-agent 全部包通过；agentd 的 `internal/agent`、`internal/config`、`internal/httpapi` 通过。`internal/acceptance` 需要启动 node-agent，现在缺少 nerdctl 时会自动改用 host-exec 后端，普通 Linux 容器已可运行；CI `go` job 覆盖该包。新增 CI `race` job 覆盖上述非 acceptance 包。

### 2026-12-09 更新：Go 1.27.5

- Trivy 漏洞库在 2026-12-09 更新后，Go 1.26.11 标准库命中 6 条已修复公告（`net/http` IDNA CPU 消耗、ReverseProxy trailer 转发、媒体类型解析分配、`Content-Disposition` 内存占用、`encoding/json` 解码内存、HTTP/2 代理连接池）。前 5 条在 1.26.12 修复，`encoding/json` 一条只在 1.27.5 修复，因此全仓库工具链统一升级到 `go1.27.5`：go.mod/go.work、CI 的 `go-version`、`scripts/security-check.sh` 与文档中的当前版本；镜像同步为 `golang:1.27.5-bookworm@sha256:d4287285014a0f2664e06158c254c19ac707abbdc2120e66cf6a5b6b6d29ed8f` 与 `golang:1.27.5-alpine@sha256:373193bcdbf03ded14f4fce730caddd5fd877bebf719d7829c50a75589e45c8d`，`npm run check:images` 通过。
- agentd 验收在托管 CI 上缺少 nerdctl 时回退到 host-exec 后端；真实 Linux 验收节点有 nerdctl 时仍使用容器后端。
- `govulncheck` 与 `gosec` 的旧固定版本在 Go 1.27.5 下不可用：govulncheck v1.1.4 的 SSA 构建器 panic（`unexpected expr: *ast.KeyValueExpr`），gosec v2.22.3 报 `internal error`。升级到 govulncheck v1.10.0 与 gosec v2.30.0；新版 gosec 污点分析对部署者配置的内部网关地址、存储路径和测试工具报出 16 处告警，逐处用 `#nosec G702/G703/G704` 注明理由后，两个服务 high/high 为 0。

## 3. 命令

```bash
# 全量安全门禁：npm audit + 密钥扫描 + gitleaks + Trivy config + govulncheck + gosec + SBOM + 镜像扫描
npm run security

# 单独执行镜像二进制扫描（构建 Linux amd64 agentd、govulncheck + Trivy 镜像 tar）
bash scripts/scan-image-binary.sh

# 单独执行 gitleaks（工作区）
bash scripts/install-security-tools.sh
.tools/security/gitleaks detect --no-git --redact --max-target-megabytes 2 \
  --config .gitleaks.toml --report-format json \
  --report-path artifacts/gitleaks.json --exit-code 1

# 单独执行 gitleaks（完整 Git 历史）
.tools/security/gitleaks git --redact --max-target-megabytes 2 \
  --config .gitleaks.toml --report-format json \
  --report-path artifacts/gitleaks-history.json --exit-code 1 .

# 校验基础镜像是否全部按摘要固定
npm run check:images

# Go 竞态检测（Linux 容器或 Linux 主机）
docker run --rm -v "$PWD:/src" -w /src/apps/control-plane \
  -e GOWORK=off golang:1.27.5-bookworm go test -race -count=1 ./...

# 构建并验证最终 scratch 镜像（Linux 节点）
cd apps/agentd
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o ../../deploy/images/agentd ./cmd/agentd
docker build -f ../../deploy/images/agentd-scratch.Dockerfile -t deos/agentd:ci ../../deploy/images
test "$(docker image inspect --format '{{.Config.User}}' deos/agentd:ci)" = "65532:65532"

# 构建并验证加固 Postgres（Docker/BuildKit；基础镜像与 gosu 源码需要网络）
docker build -f deploy/images/postgres-hardened.Dockerfile -t deos/postgres:16-hardened deploy/images
docker run --rm --entrypoint postgres deos/postgres:16-hardened --version
docker run --rm --entrypoint gosu deos/postgres:16-hardened postgres id

# 基础镜像扫描：*-hardened 阻断，其余外部镜像报告模式
nerdctl save -o artifacts/images/postgres-16-hardened.tar deos/postgres:16-hardened
npm run security:base-images
```

## 4. CI

- `security` job：`npm run security`，上传 `artifacts/`（gitleaks 工作区与历史、Trivy config、SBOM 与 `.sha256`、镜像扫描日志）。gitleaks/Trivy 二进制按版本缓存；checkout 使用完整历史以扫描所有提交。
- `image` job：构建 agentd 静态二进制与 scratch 镜像，断言运行用户为 `65532:65532`，并用 `aquasecurity/trivy-action` 扫描镜像（HIGH/CRITICAL，忽略未修复）。
- `race` job：对 control-plane、ai-gateway、node-agent 全包及 agentd 非 acceptance 包执行 `go test -race`；agentd acceptance 由 `go` job 通过 host-exec 回退运行。
- `production-images-pr` 和 `production-images` 分别在 PR 与 `main` 推送中构建加固 Postgres、应用服务和 Web 的最终镜像。Postgres 构建验证 `postgres --version` 与 `gosu postgres id`。Trivy 扫描发现已有修复的 HIGH 或 CRITICAL 漏洞时失败，扫描报告作为产物保留。
- 主分支镜像作业推送扫描通过的同一批镜像至私有 GHCR，并记录镜像摘要。晋级工作流核对同一提交、同次 CI 的清单后，将摘要写入正式发布标签。生产按摘要拉取镜像。 [生产发布手册](../../deploy/cloud/GITHUB-DEPLOYMENT.md)
- `base-images` job：对 `postgres:16-alpine` 与 `redis:7-alpine` 做报告式 Trivy 扫描（`exit-code: 0`），SARIF 作为产物保留，便于跟踪上游修复。
- `integration` job 使用官方 `postgres:16-alpine` 服务容器跑迁移与集成测试。生产镜像由上述镜像作业单独验证。
- 生产 `deploy/images/agentd.Dockerfile` 默认使用 `golang:1.27.5-alpine`；如私有仓库缺少该补丁 tag，可用 `--build-arg GO_IMAGE=...` 覆盖，模块 `toolchain go1.27.5` 仍会固定实际编译版本。

## 5. 未覆盖 / 后续

- **上游基础镜像**：`postgres:16-alpine` 仍有 27 条上游 HIGH/CRITICAL，报告模式跟踪；部署已切换到自建 `deos/postgres:16-hardened`（0）。官方镜像重建后应复查并评估是否回到上游。
- Trivy 漏洞库来自 `ghcr.io/aquasecurity/trivy-db:2`；离线环境需预置缓存或使用内部镜像源。
- **镜像未签名**：未接入 cosign/Notary，未配置镜像仓库准入校验。
- **SBOM 只有 SHA-256 校验和，未签名**：校验和可发现意外篡改，但不能证明发布者身份；需接入 cosign/Sigstore 或企业签名服务。
- 加固镜像构建依赖 GitHub 上的 gosu 源码；离线构建需把源码或构建产物镜像到内部仓库，并固定 commit/校验和。
- gitleaks 允许列表排除了本地工具链、依赖与构建产物；业务代码仍全量扫描。若未来在测试数据中引入真实凭据，仍应使用 `gitleaks:allow` 精确豁免，而不是扩大目录白名单。
- 未做第三方渗透测试、等保/密评/信创认证；本文件不构成合规结论。
