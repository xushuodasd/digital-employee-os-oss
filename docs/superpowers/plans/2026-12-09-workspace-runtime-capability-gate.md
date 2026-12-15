# Workspace Runtime Capability Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 当控制面没有配置 node-agent 时，控制台把工作区显示为「未启用」而不是「异常」，启动/停止请求在落库前被拒绝，部署时明确提示未启用。

**Architecture:** 在现有 `GET /v1/orgs/{orgId}/workspaces` 响应里增加可选的 `runtimeConfigured` 布尔值；`start/stop` 在 `Runtime == nil` 时直接返回 409，不再写 `last_error`；Portal 依据该字段渲染中性空状态；`deos-deploy` 在发布成功后打印一次警告。不新增端点、不新增环境变量。

**Tech Stack:** Go 1.27.5、React + TypeScript + Vitest、OpenAPI 3、Bash 部署器 + Python 部署器测试。

**Spec:** [deploy/cloud/README.md](../../../deploy/cloud/README.md)（私有 Linux 工作区节点）与 [linux-workspace-local-acceptance.md](../../runbooks/linux-workspace-local-acceptance.md)；本计划落地 2026-12-09 生产事故的直接修复。

## Global Constraints

- `runtimeConfigured` 只允许作为**可选**响应字段加入；旧客户端缺失该字段时按可用处理。
- 控制面 OpenAPI 版本从 `0.51.0` 升到 `0.52.0`，同步更新 `packages/contracts/versions.json`。
- `Runtime == nil` 时 `start` / `stop` 必须在 `SetWorkspaceDesiredState` 之前返回 `409 WORKSPACE_RUNTIME_UNAVAILABLE`，不得修改 `desired_state`、`generation`、`last_error`。
- 已配置 node-agent 的部署行为保持不变。
- 用户可见文案使用中文，不展示 `node agent is not configured` 这类原始英文错误。
- 不新增环境变量。

## Review Focus

- 工作区已处于 `observed_state=error` 且 `runtimeConfigured=false` 时，控制台应显示「未启用」，不能继续显示「异常 1」。
- 未配置运行时点击启动/停止后，数据库行必须逐字段不变（desired、generation、last_error）。
- 旧服务端响应缺少 `runtimeConfigured` 时，新前端必须按可用渲染，不能误隐藏入口。
- 桌面端消费的控制面契约兼容测试必须通过（只允许追加可选字段）。
- 部署器警告不能把一次成功的发布变成失败。

---

### Task 1: 列表接口返回运行时能力

**Files:**
- Modify: `apps/control-plane/internal/httpapi/workspaces.go:30-42`
- Modify: `apps/control-plane/internal/httpapi/workspaces_test.go`
- Modify: `packages/contracts/openapi/control-plane.v1.yaml:13468-13475`（`WorkspaceList`）
- Modify: `packages/contracts/openapi/control-plane.v1.yaml:4` 与 `packages/contracts/versions.json:5`
- Modify: `apps/shell/src/api/client.ts:3364-3369`

**Interfaces:**
- Consumes: `workspaceHandlers.workspaceReconciler`（已有字段，默认实例的 `Runtime` 为 nil）。
- Produces: `func (m *workspaceHandlers) workspaceRuntimeConfigured() bool`；列表响应 `{"items": ..., "runtimeConfigured": bool}`；TypeScript 返回类型 `{ items: ApiWorkspace[]; runtimeConfigured?: boolean }`。

- [ ] **Step 1: 写失败测试**

在 `workspaces_test.go` 新增 `TestListWorkspacesReportsRuntimeConfigured`：构造不带 `WithWorkspaceRuntime` 的 `NewRouter(...)`，用 `issueWorkspaceToken` 取 token，`GET /v1/orgs/{org}/workspaces`，断言响应 JSON 的 `runtimeConfigured == false`；再用 `WithWorkspaceRuntime(fake, volumes, profile, "node-a", "")` 构造第二个 router，断言 `true`。

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/httpapi -run TestListWorkspacesReportsRuntimeConfigured -count=1`
Expected: FAIL，`runtimeConfigured` 字段不存在或为 nil。

- [ ] **Step 3: 实现能力字段**

`listWorkspaces` 改为 `writeJSON(w, http.StatusOK, map[string]any{"items": items, "runtimeConfigured": m.workspaceRuntimeConfigured()})`；新增方法：

```go
func (m *workspaceHandlers) workspaceRuntimeConfigured() bool {
	return m != nil && m.workspaceReconciler != nil && m.workspaceReconciler.Runtime != nil
}
```

OpenAPI `WorkspaceList` 增加可选属性 `runtimeConfigured: {type: boolean, description: 节点运行时是否已配置；缺省视为已配置}`，`required` 保持为 `[items]`。同步把 `info.version` 与 `packages/contracts/versions.json` 升到 `0.52.0`。`client.ts` 的 `listWorkspaces` 返回类型加上 `runtimeConfigured?: boolean`。

- [ ] **Step 4: 运行测试与契约检查**

Run: `go -C apps/control-plane test ./internal/httpapi -run TestListWorkspacesReportsRuntimeConfigured -count=1`
Expected: PASS
Run: `npm run test:contracts`
Expected: 全部通过。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/httpapi/workspaces.go apps/control-plane/internal/httpapi/workspaces_test.go packages/contracts/openapi/control-plane.v1.yaml packages/contracts/versions.json apps/shell/src/api/client.ts
git commit -m "feat(workspace): report runtime availability on workspace list"
```

---

### Task 2: 未配置运行时拒绝启动/停止且不落错误

**Files:**
- Modify: `apps/control-plane/internal/httpapi/workspaces.go:222-255`（`mutateWorkspaceDesired`）
- Test: `apps/control-plane/internal/httpapi/workspaces_test.go`

**Interfaces:**
- Consumes: Task 1 的 `workspaceRuntimeConfigured()`。
- Produces: `409` 响应体 `{"error":{"code":"WORKSPACE_RUNTIME_UNAVAILABLE","message":"工作区运行时未配置，请联系管理员启用工作区节点"}}`（沿用现有 `writeError` 结构）。

- [ ] **Step 1: 写失败测试**

新增 `TestWorkspaceMutationsRequireConfiguredRuntime`：无运行时 router 中先 `POST /workspaces` 创建个人工作区（201），记录返回的 `generation`、`desiredState`、`lastError`；随后 `POST /workspaces/{id}/start` 与 `/stop`，断言两次都是 `409` 且 `code` 为 `WORKSPACE_RUNTIME_UNAVAILABLE`；再从 `store.NewMemory()` 读取同一工作区，断言 `desired_state`、`generation`、`last_error` 与创建后完全一致。

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/httpapi -run TestWorkspaceMutationsRequireConfiguredRuntime -count=1`
Expected: FAIL，当前返回 200 并把 `observed_state` 写成 `error`。

- [ ] **Step 3: 实现前置检查**

在 `mutateWorkspaceDesired` 中 `requireOrg` 与 UUID 校验之后、`SetWorkspaceDesiredState` 之前加入：

```go
if !m.workspaceRuntimeConfigured() {
	writeError(w, r, http.StatusConflict, "WORKSPACE_RUNTIME_UNAVAILABLE",
		"工作区运行时未配置，请联系管理员启用工作区节点", traceIDFrom(r.Context()))
	return
}
```

- [ ] **Step 4: 运行测试**

Run: `go -C apps/control-plane test ./internal/httpapi -run 'TestWorkspace' -count=1`
Expected: PASS，且原生命周期测试仍然通过。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/httpapi/workspaces.go apps/control-plane/internal/httpapi/workspaces_test.go
git commit -m "fix(workspace): reject lifecycle changes without a node runtime"
```

---

### Task 3: 控制台「未启用」状态

**Files:**
- Modify: `apps/shell/src/portal/PortalConsole.tsx:215-340`
- Create: `apps/shell/src/portal/PortalConsole.test.tsx`

**Interfaces:**
- Consumes: `listWorkspaces` 返回的 `runtimeConfigured?: boolean`。
- Produces: 未配置时 `ConsoleOsSystem` 只渲染标题与一行「工作区未启用」，不渲染指标、启动/停止按钮和「进入七曜 OS」入口；`runtimeConfigured !== false` 时保持现有渲染。

- [ ] **Step 1: 先出 3 个 mockup 并等用户选定（界面改动前置）**

用本仓现有 Portal 深色样式渲染并排截图：

- A（推荐）：保留「系统容器」标题，下面只显示一行「工作区未启用」，悬停显示「管理员尚未配置工作区节点」；不显示指标和按钮。
- B：整块「系统容器」隐藏，页面只剩上方标题。
- C：保留指标与卡片，状态改为「未启用」，启动/停止置灰。

推荐 A：保留位置让用户知道功能存在，同时不制造「异常」信息。把三张图与取舍发给用户，选定后再进入 Step 2。

- [ ] **Step 2: 写失败测试**

新建 `PortalConsole.test.tsx`：mock `global.fetch` 返回 `{items:[{kind:'personal',observedState:'error',lastError:'node agent is not configured',...}], runtimeConfigured:false}`，渲染导出的 `ConsoleOsSystem`（需要 `export` 该函数），断言页面出现「工作区未启用」、不出现「异常」或 `node agent is not configured`，且不存在「启动个人容器」「启动」「停止」按钮；再加一个用例返回缺少 `runtimeConfigured` 的 `{items:[...]}`，断言仍按现有可用状态渲染。

- [ ] **Step 3: 运行测试确认失败**

Run: `npm run test --workspace @deos/shell -- PortalConsole`
Expected: FAIL，当前会渲染「启动个人容器」。

- [ ] **Step 4: 实现选定方案**

在 `ConsoleOsSystem` 解构 `runtimeConfigured = true`；`workspaces.status === 'ready' && !runtimeConfigured` 时返回选定方案的 JSX。其余分支不动。

- [ ] **Step 5: 运行测试与类型检查**

Run: `npm run test --workspace @deos/shell -- PortalConsole`
Run: `npm run typecheck`
Expected: 均通过。

- [ ] **Step 6: 提交**

```bash
git add apps/shell/src/portal/PortalConsole.tsx apps/shell/src/portal/PortalConsole.test.tsx
git commit -m "feat(portal): show workspaces as not enabled without a node runtime"
```

---

### Task 4: 部署器提示未启用工作区

**Files:**
- Modify: `deploy/cloud/host/deos-deploy:440-500`（成功路径）
- Test: `deploy/cloud/test_deploy.py`

**Interfaces:**
- Consumes: rendered compose config 中 `services.control-plane.environment.NODE_AGENT_URL`。
- Produces: 成功部署后，当该值为空时向 stderr 打印一行 `deos-deploy: workspace runtime is not configured; personal workspaces stay disabled`，退出码仍为 0。

- [ ] **Step 1: 写失败测试**

新增 `test_unconfigured_workspace_runtime_warns_after_deploy`：在 `cloud.env` fixture 不含 `NODE_AGENT_URL` 时执行一次成功发布，断言 `returncode == 0` 且 stderr 含 `workspace runtime is not configured`；再新增 `test_configured_workspace_runtime_does_not_warn`，在 `cloud.env` 写入 `NODE_AGENT_URL=http://10.42.0.8:8083`，断言 stderr 不含该行。

- [ ] **Step 2: 运行测试确认失败**

Run: `python3 -B deploy/cloud/test_deploy.py -k workspace_runtime`
Expected: FAIL，当前没有该提示。

- [ ] **Step 3: 实现提示**

在发布成功、写入 `last-successful-sha` 之前，用已渲染的 compose 配置读取 `NODE_AGENT_URL`：

```bash
workspace_url=$("${compose[@]}" config --format json | python3 -c 'import json,sys; print((json.load(sys.stdin)["services"]["control-plane"].get("environment") or {}).get("NODE_AGENT_URL",""))')
if [[ -z $workspace_url ]]; then
  printf 'deos-deploy: workspace runtime is not configured; personal workspaces stay disabled\n' >&2
fi
```

- [ ] **Step 4: 运行部署器测试**

Run: `python3 -B deploy/cloud/test_deploy.py`
Expected: 全部通过。

- [ ] **Step 5: 提交**

```bash
git add deploy/cloud/host/deos-deploy deploy/cloud/test_deploy.py
git commit -m "feat(deploy): warn when the workspace runtime is not configured"
```

---

### Task 5: 文档与整体验证

**Files:**
- Modify: `deploy/cloud/README.md`（「私有 Linux 工作区节点」开头）
- Modify: `deploy/cloud/GITHUB-DEPLOYMENT.md`（验收项）
- Modify: `docs/runbooks/linux-workspace-local-acceptance.md`（故障排查）

**Interfaces:** 无代码接口。

- [ ] **Step 1: 文档补一句行为说明**

在 README 工作区节点章节开头写明：未设置 `NODE_AGENT_URL` 时控制台显示「工作区未启用」，启动请求返回 409，不会产生异常记录；部署器成功发布会打印提示。

- [ ] **Step 2: 运行相关检查**

Run: `go -C apps/control-plane test ./internal/httpapi -count=1`
Run: `npm run test:web`
Run: `npm run typecheck`
Run: `python3 -B deploy/cloud/test_deploy.py`
Run: `npm run check:docs`
Expected: 全部通过。

- [ ] **Step 3: 提交**

```bash
git add deploy/cloud/README.md deploy/cloud/GITHUB-DEPLOYMENT.md docs/runbooks/linux-workspace-local-acceptance.md
git commit -m "docs: explain workspace runtime availability states"
```
