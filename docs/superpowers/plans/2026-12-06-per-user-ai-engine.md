# 每用户 AI 引擎实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让每个启用 AI 引擎的个人工作区在自己的容器内执行引擎任务，开关、隔离、并发和失败语义完整。

**Architecture:** 控制面只做编排（开关、队列、租约、锁、审计）；node-agent 在用户工作区容器内以 `65532` 用户启动 `node --permission` 引擎进程并通过 WebSocket 流转 stdio；引擎源码由节点以 root 写入容器内 `/run/deos-engine/`，不经用户可写卷。

**Tech Stack:** Go（control-plane、node-agent）、PostgreSQL 迁移、coder/websocket、React + Vitest、Docker/nerdctl。

**Spec:** `docs/superpowers/specs/2026-12-06-per-user-ai-engine-design.md`

## Global Constraints

- 引擎命令固定为 `node --permission --allow-fs-read=<entry> <entry>`，用户 `65532:65532`，工作目录 `/workspace`，不注入任何凭据。
- 引擎源码由节点以 root 写入 `/run/deos-engine/<hex>.cjs`，权限 `0444`，运行结束删除；不得写入用户可写卷。
- 单条引擎消息上限 4MB；源码上限 8MB；运行预算 1–3600 秒。
- 工作区开关默认 `false`；只有 `DEOS_QIYAO_AI_ENGINE_MODE=workspace` 时可开启；P1 仅个人工作区。
- 模式推导：显式 `DEOS_QIYAO_AI_ENGINE_MODE` 优先；未设置时 `DEOS_QIYAO_AI_ENGINE_ENABLED=true` 为 `worker`，否则 `off`。
- 同一工作区同时只允许一个引擎运行；运行期间持有 `ActivityTask` 租约。
- 日志不得记录 prompt、模型输出或文件内容。
- 每个任务结束运行对应测试并提交；提交信息结尾带 `Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>`。

## Review Focus

- 工作区所有者在运行前后替换引擎源码：节点写入 root 所有、`0444`、容器内 `/run/deos-engine/`，用户 shell 不可写（Task 4 测试）。
- 构建途中被空闲回收停容器：运行期间持有并续租 `ActivityTask`（Task 7 测试）。
- 同一用户两个构建并发：advisory lock 只放行一个（Task 7 测试）。
- 旧节点镜像没有 node：返回 `AI_ENGINE_UNAVAILABLE`，不回退共享进程（Task 4/7 测试）。
- 超大源码或超大单条消息：请求被拒绝，连接关闭，不进入模型调用（Task 4/5 测试）。

---

### Task 1: 工作区策略列与存储

**Files:**
- Create: `apps/control-plane/migrations/0066_workspace_ai_engine.sql`
- Modify: `apps/control-plane/internal/workspace/idle.go:22-28`
- Modify: `apps/control-plane/internal/store/postgres_workspace_idle.go:22-30,73-105`
- Test: `apps/control-plane/internal/store/postgres_workspace_idle_test.go`

**Interfaces:**
- Produces: `workspace.RuntimePolicy.AIEngineEnabled bool`（JSON `aiEngineEnabled`）；`GetWorkspaceRuntimePolicy`/`SetWorkspaceRuntimePolicy` 返回值包含该字段。

- [ ] **Step 1: 写失败测试**

在 `postgres_workspace_idle_test.go` 末尾添加：

```go
func TestPostgresWorkspaceAIEnginePolicy(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	ws, _, err := st.EnsureTeamWorkspace(ctx, testOrgID, testUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}
	policy, err := st.GetWorkspaceRuntimePolicy(ctx, testOrgID, ws.ID)
	if err != nil || policy.AIEngineEnabled || policy.Revision != 0 {
		t.Fatalf("default ai engine policy = %+v, %v", policy, err)
	}
	saved, err := st.SetWorkspaceRuntimePolicy(ctx, testOrgID, ws.ID, testUserID, workspace.RuntimePolicy{
		NetworkMode: workspace.NetworkDeployment, WebAccessEnabled: true, AIEngineEnabled: true,
	})
	if err != nil || !saved.AIEngineEnabled || saved.Revision != 1 {
		t.Fatalf("enabled ai engine policy = %+v, %v", saved, err)
	}
}
```

- [ ] **Step 2: 运行测试确认失败**

```bash
go -C apps/control-plane run ./cmd/test-postgres ./internal/store -run TestPostgresWorkspaceAIEnginePolicy -count=1 -v
```

Expected: FAIL，提示 `unknown field AIEngineEnabled` 或列 `ai_engine_enabled` 不存在。

- [ ] **Step 3: 实现**

迁移文件：

```sql
ALTER TABLE workspaces
    ADD COLUMN ai_engine_enabled boolean NOT NULL DEFAULT false;
```

`workspace.RuntimePolicy` 增加：

```go
AIEngineEnabled bool `json:"aiEngineEnabled"`
```

`postgres_workspace_idle.go` 的列常量追加 `ai_engine_enabled`，scanner 追加 `&item.AIEngineEnabled`；`UPDATE` 增加 `ai_engine_enabled = $7`，参数追加 `policy.AIEngineEnabled`，`runtime_policy_revision` 的 `CASE` 条件加入 `ai_engine_enabled IS DISTINCT FROM $7`，`RETURNING` 使用更新后的列常量。

- [ ] **Step 4: 运行测试确认通过**

```bash
go -C apps/control-plane run ./cmd/test-postgres ./internal/store -run TestPostgresWorkspaceAIEnginePolicy -count=1 -v
```

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/migrations/0066_workspace_ai_engine.sql apps/control-plane/internal/workspace/idle.go apps/control-plane/internal/store/postgres_workspace_idle.go apps/control-plane/internal/store/postgres_workspace_idle_test.go
git commit -m "feat: add workspace AI engine policy column" -m "Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 2: 运行时策略接口与 OpenAPI

**Files:**
- Modify: `apps/control-plane/internal/httpapi/workspace_runtime_policy.go:17-30,105-160,170-215`
- Modify: `apps/control-plane/internal/httpapi/handlers.go`（新增字段）
- Modify: `packages/contracts/openapi/control-plane.v1.yaml:13780-13810`
- Test: `apps/control-plane/internal/httpapi/workspace_runtime_policy_test.go`

**Interfaces:**
- Consumes: Task 1 的 `RuntimePolicy.AIEngineEnabled`。
- Produces: `func WithAIEngineMode(mode string) Option`；视图字段 `aiEngineAvailable`；请求字段 `aiEngineEnabled`。

- [ ] **Step 1: 写失败测试**

在 `workspace_runtime_policy_test.go` 添加三个用例（沿用文件里的 store fake 与请求辅助）：

```go
func TestWorkspaceAIEngineOnlyAvailableInWorkspaceMode(t *testing.T) {
	// GET 在 mode=worker 时 aiEngineAvailable=false；
	// PUT aiEngineEnabled=true 返回 503 AI_ENGINE_UNAVAILABLE。
}

func TestWorkspaceAIEngineRejectsTeamWorkspace(t *testing.T) {
	// mode=workspace、团队工作区 PUT aiEngineEnabled=true 返回 400 VALIDATION_ERROR。
}

func TestWorkspaceAIEngineEchoesStoredValue(t *testing.T) {
	// 已存 true 时，mode=off 的 PUT 回显 true 仍返回 200。
}
```

用现有测试文件的辅助函数构造请求；断言状态码和 JSON 字段。

- [ ] **Step 2: 运行测试确认失败**

```bash
go -C apps/control-plane test ./internal/httpapi -run 'TestWorkspaceAIEngine' -count=1 -v
```

Expected: FAIL，字段未定义或状态码不符。

- [ ] **Step 3: 实现**

`handlers.go` 增加 `aiEngineMode string`；`WorkspaceRuntimePolicy` 解码增加：

```go
AIEngineEnabled json.RawMessage `json:"aiEngineEnabled"`
```

输入结构增加 `AIEngineEnabled bool`、`AIEngineSet bool`。视图增加：

```go
AIEngineAvailable bool `json:"aiEngineAvailable"`
```

在 `workspaceRuntimePolicyView` 中：`available := h.aiEngineMode == "workspace" && ws.Kind == domain.WorkspaceKindPersonal`。注意该函数当前只接收 policy 和 manage，需要把 `ws.Kind` 或 `available` 作为参数传入。

`updateWorkspaceRuntimePolicy` 在合并前校验：

- `input.AIEngineSet && input.AIEngineEnabled && !current.AIEngineEnabled` 时：
  - 团队工作区 → `writeError(400, "VALIDATION_ERROR", ...)`；
  - `h.aiEngineMode != "workspace"` → `writeError(503, "AI_ENGINE_UNAVAILABLE", ...)`。

合并：`if input.AIEngineSet { merged.AIEngineEnabled = input.AIEngineEnabled }`。

OpenAPI 的 `WorkspaceRuntimePolicy` 增加 `aiEngineEnabled: {type: boolean}`；`WorkspaceRuntimePolicyView` 增加 `aiEngineAvailable: {type: boolean}`。

- [ ] **Step 4: 运行测试**

```bash
go -C apps/control-plane test ./internal/httpapi -run 'TestWorkspaceAIEngine' -count=1 -v
npm run test:contracts
```

Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/httpapi/workspace_runtime_policy.go apps/control-plane/internal/httpapi/handlers.go apps/control-plane/internal/httpapi/workspace_runtime_policy_test.go packages/contracts/openapi/control-plane.v1.yaml
git commit -m "feat: expose workspace AI engine policy" -m "Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 3: 工作区设置开关

**Files:**
- Modify: `apps/shell/src/api/client.ts:3918-3931`
- Modify: `apps/shell/src/shell/WorkspaceRuntimePolicySettings.tsx:60-120`
- Test: `apps/shell/src/shell/SystemSettings.test.tsx`

**Interfaces:**
- Consumes: Task 2 的 `aiEngineEnabled` / `aiEngineAvailable`。
- Produces: 设置页“AI 引擎”开关；请求体在有改动时带 `aiEngineEnabled`。

- [ ] **Step 1: 写失败测试**

在 `SystemSettings.test.tsx` 增加用例：`aiEngineAvailable: true` 时显示“AI 引擎”开关，切换后 `updateWorkspaceRuntimePolicy` 收到 `{ aiEngineEnabled: true }`；`aiEngineAvailable: false` 时开关禁用。断言使用现有渲染与 mock API 模式。

- [ ] **Step 2: 运行测试确认失败**

```bash
npm test --workspace @deos/shell -- src/shell/SystemSettings.test.tsx
```

Expected: FAIL，找不到“AI 引擎”文本。

- [ ] **Step 3: 实现**

`client.ts`：

```ts
export type ApiWorkspaceRuntimePolicy = {
  // ...existing
  aiEngineEnabled?: boolean;
};
export type ApiWorkspaceRuntimePolicyView = ApiWorkspaceRuntimePolicy & {
  // ...existing
  aiEngineAvailable?: boolean;
};
```

`WorkspaceRuntimePolicySettings.tsx`：读取 `aiEngineAvailable` 和已存储值（默认 false），渲染开关；切换时把 `aiEngineEnabled` 放入更新请求（仅在变化时）；不可用时禁用并显示说明“当前部署未启用按工作区 AI 引擎”。

- [ ] **Step 4: 运行测试**

```bash
npm test --workspace @deos/shell -- src/shell/SystemSettings.test.tsx
```

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/shell/src/api/client.ts apps/shell/src/shell/WorkspaceRuntimePolicySettings.tsx apps/shell/src/shell/SystemSettings.test.tsx
git commit -m "feat: add workspace AI engine setting" -m "Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 4: node-agent 容器内引擎执行

**Files:**
- Modify: `apps/node-agent/internal/containerruntime/nerdctl.go:74-100`
- Create: `apps/node-agent/internal/runtime/engine.go`
- Create: `apps/node-agent/internal/httpapi/engine.go`
- Modify: `apps/node-agent/internal/httpapi/router.go:51`
- Modify: `apps/control-plane/internal/workspace/reconcile.go:28-50`（为引擎入口增加 root-only tmpfs）
- Test: `apps/node-agent/internal/httpapi/engine_test.go`
- Test: `apps/control-plane/internal/workspace/reconcile_test.go`
- Modify fakes: `apps/node-agent/internal/httpapi/web_test.go`（新增 `Exec`）、`apps/node-agent/internal/runtime/manager_container_test.go`（新增 `Exec`）

**Interfaces:**
- Produces:
  - `containerruntime.ExecOptions{User, WorkDir string; Command []string; Stdin io.Reader}`
  - `containerruntime.ExecSession interface { io.Writer; io.Reader; Close() error; Wait() error }`
  - `containerruntime.Runtime.Exec(ctx, name string, opts ExecOptions) (ExecSession, error)`
  - `runtime.Manager.OpenEngine(ctx, id, orgID string, source []byte) (containerruntime.ExecSession, error)`
  - `POST /v1/workloads/{id}/ai-engine`（WebSocket）

- [ ] **Step 1: 写失败测试**

`engine_test.go`：用现有 `newWebTestStack` 的 fake runtime，升级 WebSocket，发送源码二进制帧，断言 fake 收到四次 exec：

1. 写文件命令包含 `mkdir -p /run/deos-engine`、`cat > /run/deos-engine/`、`chmod 0444`，`User == "0:0"`，且 `Stdin` 内容等于源码；
2. 运行命令为 `node --permission --allow-fs-read=<entry> <entry>`，`User == "65532:65532"`、`WorkDir == "/workspace"`；
3. 关闭会话后再收到两次 `User == "0:0"` 的清理命令：第一次为括号模式 `pkill -f '[n]ode --permission --allow-fs-read=<entry>'`，第二次为 `rm -f <entry>`。

再加用例：源码超过 8MB → 连接关闭且没有 exec；orgId 不匹配 → 调用失败；fake 的 `Exec` 返回启动错误 → 客户端收到 `{"type":"error","code":"engine_unavailable"}` 文本帧；单条 stdio 消息超过 4MB → 连接关闭。`reconcile_test.go` 断言默认 profile 的 tmpfs 包含 `/run/deos-engine`。

fake runtime 的 `Exec` 返回一个内存 session：第二次调用时把假的引擎输出写入，供 handler 回传。

- [ ] **Step 2: 运行测试确认失败**

```bash
go -C apps/node-agent test ./internal/httpapi -run 'TestWorkloadAIEngine' -count=1 -v
```

Expected: FAIL，路由或 `Exec` 未定义。

- [ ] **Step 3: 实现**

`containerruntime`：

```go
type ExecOptions struct {
	User    string
	WorkDir string
	Command []string
	Stdin   io.Reader
}

type ExecSession interface {
	io.Writer
	io.Reader
	Close() error
	Wait() error
}
```

`Nerdctl.Exec`：构造 `exec -i [--user user] [--workdir dir] name command...`，设置 `Stdin`（若提供）或 `StdinPipe`，`StdoutPipe`，`Stderr` 丢弃；返回包装 session（`Write`→stdin、`Read`→stdout、`Wait`→cmd.Wait、`Close`→关闭管道并终止进程）。

`runtime.Manager.OpenEngine`：

- 按 `OpenShell` 的方式查 workload，要求运行中；
- 生成 `entry := "/run/deos-engine/" + hex(16 bytes) + ".cjs"`；
- 校验 `len(source) <= 8<<20`；
- 写文件：`Exec(ctx, name, ExecOptions{User: "0:0", Command: []string{"sh", "-c", "mkdir -p /run/deos-engine && cat > " + entry + " && chmod 0444 " + entry}, Stdin: bytes.NewReader(source)})`，`Wait` 并关闭；
- 启动：`Exec(ctx, name, ExecOptions{User: "65532:65532", WorkDir: "/workspace", Command: []string{"node", "--permission", "--allow-fs-read=" + entry, entry}})`；
- 返回包装：`Close` 时先关闭会话，再用 `User: "0:0"` 分两次 `Exec` 清理：先用括号模式 `pkill -f '[n]ode --permission --allow-fs-read=<entry>' || true`（避免匹配清理命令自身），再单独执行 `rm -f <entry>`；均忽略错误。这样断连和预算到期时容器内进程退出，入口文件不泄漏。

工作区 profile 增加 root-only tmpfs，使 `/run` 在只读根文件系统下可写：

```go
"/run/deos-engine:rw,nosuid,nodev,size=8m,mode=0711",
```

HTTP handler 在读取源码帧后把 WebSocket 读上限从 8MB 降到 4MB，并拒绝超过 4MB 的单条二进制帧。

`httpapi/engine.go`：

- 读取 `orgId` 查询参数与 `X-Deos-Engine-Budget-Seconds`（1–3600，默认 300）；
- 升级 WebSocket，读取第一条二进制消息作为源码（超过 8MB 直接关闭）；
- 调用 `OpenEngine`，双向转发二进制帧；引擎结束发送 `{"type":"exit"}`；启动失败或引擎在协议前退出时发送 `{"type":"error","code":"engine_unavailable"}` 后关闭。
- 连接断开时关闭 session。

路由：`mux.HandleFunc("POST /v1/workloads/{id}/ai-engine", h.requireToken(h.workloadAIEngine))`。

- [ ] **Step 4: 运行测试**

```bash
go -C apps/node-agent test ./internal/httpapi -run 'TestWorkloadAIEngine' -count=1 -v
go -C apps/node-agent test ./internal/runtime ./internal/containerruntime -count=1
```

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/node-agent/internal/containerruntime/nerdctl.go apps/node-agent/internal/runtime/engine.go apps/node-agent/internal/httpapi/engine.go apps/node-agent/internal/httpapi/router.go apps/node-agent/internal/httpapi/engine_test.go apps/node-agent/internal/httpapi/web_test.go apps/node-agent/internal/runtime/manager_container_test.go
git commit -m "feat: run AI engine inside workspace container" -m "Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 5: 控制面节点客户端引擎会话

**Files:**
- Modify: `apps/control-plane/internal/nodeagent/client.go`
- Test: `apps/control-plane/internal/nodeagent/engine_test.go`

**Interfaces:**
- Consumes: Task 4 的 WebSocket 路径与帧格式。
- Produces: `func (c *Client) OpenEngine(ctx context.Context, workloadID, orgID string, source []byte, budget time.Duration) (EngineSession, error)`；`type EngineSession interface { io.Writer; io.Reader; Close() error; Wait() error }`；`var ErrEngineUnavailable = errors.New("ai engine runtime unavailable")`。

- [ ] **Step 1: 写失败测试**

用 `httptest.NewServer` + `websocket.Accept` 模拟节点：读取第一条二进制帧并断言等于源码；写回一条文本帧 `{"type":"exit"}` 后关闭。断言：

- 请求路径为 `/v1/workloads/w1/ai-engine?orgId=o1`；
- 携带 token 头和预算头；
- `Read` 能读到节点返回的帧，关闭后返回 `io.EOF`；
- 预算超时后连接关闭；
- 节点发送 `{"type":"error","code":"engine_unavailable"}` 时，`Wait()` 返回 `ErrEngineUnavailable`。

- [ ] **Step 2: 运行测试确认失败**

```bash
go -C apps/control-plane test ./internal/nodeagent -run TestOpenEngine -count=1 -v
```

Expected: FAIL，未定义。

- [ ] **Step 3: 实现**

`OpenEngine` 将 `baseURL` 的 `http(s)` 换成 `ws(s)`，拼接路径并带 `orgId`；`websocket.Dial` 带 `Authorization: Bearer <token>` 和 `X-Deos-Engine-Budget-Seconds`；发送源码为第一条二进制帧；返回 session：

```go
type engineSession struct {
	conn *websocket.Conn
	ctx  context.Context
	buf  []byte
}
```

`Write` 用 `websocket.MessageBinary`；发送源码后把读上限设为 4MB，并拒绝超过 4MB 的写入（返回明确错误）；`Read` 读取二进制帧并缓存，连接关闭返回 `io.EOF`；文本帧解析 `{"type":"error","code":"engine_unavailable"}` 并记录；`Wait` 读到关闭为止，记录过错误码时返回 `ErrEngineUnavailable`；`Close` 以正常状态关闭连接。

- [ ] **Step 4: 运行测试**

```bash
go -C apps/control-plane test ./internal/nodeagent -run TestOpenEngine -count=1 -v
```

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/nodeagent/client.go apps/control-plane/internal/nodeagent/engine_test.go
git commit -m "feat: add node engine session client" -m "Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 6: 引擎流式运行接口

**Files:**
- Modify: `apps/control-plane/internal/cloudagent/qiyaoengine/engine.go`
- Test: `apps/control-plane/internal/cloudagent/qiyaoengine/engine_test.go`

**Interfaces:**
- Produces:
  - `func Source() ([]byte, error)`：返回与本地写入文件相同的拼接源码。
  - `type Stream interface { io.Reader; io.Writer; Close() error }`
  - `func RunStream(ctx context.Context, cfg Config, stream Stream) (Result, error)`

- [ ] **Step 1: 写失败测试**

```go
func TestRunStreamUsesProvidedStream(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	go func() {
		// 读初始消息一行后返回 done。
		reader := bufio.NewReader(server)
		if _, err := reader.ReadString('\n'); err != nil {
			return
		}
		_, _ = server.Write([]byte(`{"method":"done","id":0,"result":{"text":"streamed","finish":"stop"}}` + "\n"))
	}()
	result, err := RunStream(context.Background(), Config{Messages: json.RawMessage(`[{"role":"user","content":"hi"}]`)}, pipeStream{client})
	if err != nil || result.Text != "streamed" {
		t.Fatalf("RunStream = %+v, %v", result, err)
	}
}
```

`pipeStream` 实现 `Stream`（Read/Write 委托，Close 关闭管道）。另加 `TestSourceMatchesLocalEntry`：`Source()` 含 `runtime.cjs` 与 `pi-engine.js` 内容片段，长度大于 0。

- [ ] **Step 2: 运行测试确认失败**

```bash
go -C apps/control-plane test ./internal/cloudagent/qiyaoengine -run 'TestRunStream|TestSource' -count=1 -v
```

Expected: FAIL，未定义。

- [ ] **Step 3: 实现**

抽出 `normalizeConfig(cfg) (Config, map[string]Tool, error)`（现有 Run 的校验与默认值逻辑）。`RunStream` 调用 `normalizeConfig` 后执行现有 `exchange`，错误时关闭 stream；`Stream` 只有 Read/Write/Close。`Run` 保留本地子进程逻辑，改为：校验 → 启动 → 调用 `RunStream` → 关闭 stdin → `Wait`。`Source` 复用 `writeRuntime` 的拼接逻辑，改为返回 `[]byte`，`writeRuntime` 调用它写文件。

- [ ] **Step 4: 运行测试**

```bash
go -C apps/control-plane test ./internal/cloudagent/qiyaoengine -count=1 -v
```

Expected: 全部 PASS（含现有 Node 用例）。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/cloudagent/qiyaoengine/engine.go apps/control-plane/internal/cloudagent/qiyaoengine/engine_test.go
git commit -m "feat: stream AI engine over a provided transport" -m "Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 7: 工作区引擎宿主、活动租约与并发锁

**Files:**
- Create: `apps/control-plane/internal/cloudagent/dialog/workspace_engine.go`
- Create: `apps/control-plane/internal/store/postgres_workspace_engine.go`
- Modify: `apps/control-plane/internal/workspace/idle.go`（新增 `EngineLockStore`）
- Modify: `apps/control-plane/internal/cloudagent/dialog/worker.go`（配置与分支）
- Test: `apps/control-plane/internal/cloudagent/dialog/workspace_engine_test.go`
- Test: `apps/control-plane/internal/store/postgres_workspace_idle_test.go`

**Interfaces:**
- Consumes: Task 1 的 `RuntimePolicy.AIEngineEnabled`；Task 5 的 `OpenEngine`；`workspace.ActivityStore`/`ActivityReleaser`；`workspace.RuntimePolicyStore`。
- Produces:
  - `workspace.EngineLockStore`：
    ```go
    TryWorkspaceEngineLock(ctx context.Context, orgID, workspaceID string) (release func(), acquired bool, err error)
    ```
  - dialog 包：
    ```go
    type EngineHost interface {
        Open(ctx context.Context, job Job, source []byte, budget time.Duration) (qiyaoengine.Stream, error)
    }
    type WorkspaceReconciler interface {
        Reconcile(ctx context.Context, orgID, workspaceID string) (domain.Workspace, error)
    }
    type WorkspaceEngineHost struct {
        Directory  Directory
        Policies   workspace.RuntimePolicyStore
        Activities workspace.ActivityStore
        Releaser   workspace.ActivityReleaser
        Reconciler WorkspaceReconciler
        Locks      workspace.EngineLockStore
        Runtime    interface {
            OpenEngine(ctx context.Context, workloadID, orgID string, source []byte, budget time.Duration) (nodeagent.EngineSession, error)
        }
        LeaseTTL time.Duration
    }
    ```
  - 错误：`ErrAIEngineDisabled`、`ErrEngineBusy`、`ErrWorkspaceNotReady`、`ErrAIEngineUnavailable`。
  - `WorkerConfig.EngineHost EngineHost`、`WorkerConfig.AIEngineMode string`。

- [ ] **Step 1: 写失败测试**

`workspace_engine_test.go` 用 fake 依赖覆盖：

1. 策略 `AIEngineEnabled=false` → `Open` 返回 `ErrAIEngineDisabled`，不调用锁与运行时；
2. 锁未获取 → `ErrEngineBusy`，不获取活动租约；
3. `AcquireWorkspaceActivity` 返回 `ErrConflict` → `ErrWorkspaceNotReady`，释放锁；
4. 成功路径：依次调用 `AcquireWorkspaceActivity`（Kind=ActivityTask、ID=job.RunID）、`Reconcile`、`OpenEngine`（workloadID 取自 reconcile 返回值、源码、预算），返回的 stream 关闭时调用 `ReleaseWorkspaceActivity` 与 release 锁；
5. `OpenEngine` 返回 `nodeagent.ErrNotFound` 或 `nodeagent.ErrEngineUnavailable` → `ErrAIEngineUnavailable`；
6. Worker 在 `AIEngineMode="workspace"` 时调用 `EngineHost.Open`，fake host 返回 `ErrAIEngineDisabled` 时任务以该错误结束，且不调用模型。

Postgres 测试 `TestPostgresWorkspaceEngineLock`：同一工作区第二次获取 `acquired=false`；release 后可再次获取；不同组织同名工作区互不影响。

- [ ] **Step 2: 运行测试确认失败**

```bash
go -C apps/control-plane test ./internal/cloudagent/dialog -run TestWorkspaceEngine -count=1 -v
go -C apps/control-plane run ./cmd/test-postgres ./internal/store -run TestPostgresWorkspaceEngineLock -count=1 -v
```

Expected: FAIL，未定义。

- [ ] **Step 3: 实现**

`WorkspaceEngineHost.Open` 顺序：

1. `Policies.GetWorkspaceRuntimePolicy` → 未启用返回 `ErrAIEngineDisabled`；
2. `Locks.TryWorkspaceEngineLock` → 未获取返回 `ErrEngineBusy`；
3. `Directory.GetWorkspace` 取当前 `WorkloadID`/`Generation`；
4. `Activities.AcquireWorkspaceActivity(ctx, workspace.ActivityLease{OrgID, WorkspaceID, WorkloadID, Generation, Kind: workspace.ActivityTask, ID: job.RunID}, LeaseTTL)`，用返回值更新 lease；错误返回 `ErrWorkspaceNotReady`；
5. `Reconciler.Reconcile`，用返回的 `WorkloadID` 打开 `Runtime.OpenEngine`；
6. 任一失败按逆序释放租约与锁；
7. 成功返回包装 stream，`Close` 先关闭底层会话，再用 `context.WithoutCancel` 释放租约和锁（各一次）。
8. `Runtime.OpenEngine` 返回 `nodeagent.ErrNotFound` 或 `nodeagent.ErrEngineUnavailable` 时，按第 6 步释放资源并返回 `ErrAIEngineUnavailable`。

Postgres 锁：

```go
conn, err := p.pool.Acquire(ctx)
var ok bool
err = conn.QueryRow(ctx, `SELECT pg_try_advisory_lock(hashtextextended($1, 0))`, orgID+":"+workspaceID).Scan(&ok)
```

获取失败时 `conn.Release()`；release 执行 `pg_advisory_unlock` 后 `Release()`。

Worker：`runPersonalAppToolEngine` 在 `AIEngineMode == "workspace"` 时调用 `EngineHost.Open(ctx, job, source, budget)`，`defer stream.Close()`，然后 `qiyaoengine.RunStream`；否则保持 `qiyaoengine.Run`。`source` 用 `qiyaoengine.Source()`。预算取 `w.maxRuntime`。`NewWorker` 在 `AIEngineMode == "workspace"` 且 `EngineHost == nil` 时返回配置错误。个人应用失败内容把 `ErrAIEngineDisabled` 映射为“请先在工作区设置中启用 AI 引擎”。

- [ ] **Step 4: 运行测试**

```bash
go -C apps/control-plane test ./internal/cloudagent/dialog -run TestWorkspaceEngine -count=1 -v
go -C apps/control-plane run ./cmd/test-postgres ./internal/store -run TestPostgresWorkspaceEngineLock -count=1 -v
```

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/cloudagent/dialog/workspace_engine.go apps/control-plane/internal/cloudagent/dialog/workspace_engine_test.go apps/control-plane/internal/cloudagent/dialog/worker.go apps/control-plane/internal/store/postgres_workspace_engine.go apps/control-plane/internal/store/postgres_workspace_idle_test.go apps/control-plane/internal/workspace/idle.go
git commit -m "feat: run AI engine in the user workspace" -m "Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 8: 模式配置与工作器装配

**Files:**
- Modify: `apps/control-plane/internal/config/config.go`（新增 `AIEngineMode`）
- Modify: `apps/control-plane/cmd/cloud-agent-worker/main.go:211-230`
- Modify: `apps/control-plane/cmd/server/main.go`（传入 `WithAIEngineMode`）
- Test: `apps/control-plane/internal/config/config_test.go`

**Interfaces:**
- Consumes: Task 7 的 `WorkspaceEngineHost` 与 `AIEngineMode`。
- Produces: `config.Config.AIEngineMode string`，取值为 `off|worker|workspace`。

- [ ] **Step 1: 写失败测试**

在 `config_test.go` 增加表驱动用例：显式 `DEOS_QIYAO_AI_ENGINE_MODE=workspace` → `workspace`；未设置且 `DEOS_QIYAO_AI_ENGINE_ENABLED=true` → `worker`；都未设置 → `off`；非法值 → 加载失败。

- [ ] **Step 2: 运行测试确认失败**

```bash
go -C apps/control-plane test ./internal/config -run TestAIEngineMode -count=1 -v
```

Expected: FAIL，字段不存在。

- [ ] **Step 3: 实现**

`config.go` 增加字段与解析（`envOr` 与显式校验），非法值返回错误。

worker main：当模式为 `workspace` 时构造 `workspace.Reconciler`（`store.NewPostgres(pool)`、`nodeClient`、`workspace.DefaultInteractiveProfile(cfg.WorkspaceImage)` + `ApplyNetworkConfig`、`nodeInfo.NodeID`），并构造 `WorkspaceEngineHost` 传给 `dialog.WorkerConfig{EngineHost, AIEngineMode}`。`pgStore` 同时用于 `Activities` 和 `Releaser`（`store.Postgres` 已实现 `ReleaseWorkspaceActivity`）。`workspace` 模式同时把 `QiyaoAIEngineEnabled` 置为 true，确保引擎注册。

server main：`httpapi.WithAIEngineMode(cfg.AIEngineMode)`。

- [ ] **Step 4: 运行测试与编译**

```bash
go -C apps/control-plane test ./internal/config -count=1
go -C apps/control-plane build ./...
```

Expected: PASS，编译通过。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/config/config.go apps/control-plane/internal/config/config_test.go apps/control-plane/cmd/cloud-agent-worker/main.go apps/control-plane/cmd/server/main.go
git commit -m "feat: wire per-user AI engine mode" -m "Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 9: 工作区镜像内置 Node

**Files:**
- Modify: `deploy/images/linux-workspace.Dockerfile`
- Modify: `deploy/local/compose-qiyao-ai-engine.yaml`（设置 `DEOS_QIYAO_AI_ENGINE_MODE=workspace`）
- Modify: `deploy/local/compose-qiyao-programs.yaml`（保持同一模式）
- Modify: `docs/runbooks/linux-workspace-local-acceptance.md`（镜像准备步骤）

**Interfaces:**
- Produces: `deos/linux-workspace:local` 内含 `node` 可执行文件；完整叠加配置以 `workspace` 模式启动工作器。

- [ ] **Step 1: 构建镜像并写验证命令**

先固定 Node 基础镜像 digest（`docker buildx imagetools inspect node:24-alpine` 取 `Digest`），Dockerfile 顶部增加：

```dockerfile
FROM node:24-alpine@sha256:<digest> AS node
```

最终镜像中复制：

```dockerfile
COPY --from=node /usr/local/bin/node /usr/local/bin/node
```

- [ ] **Step 2: 构建并验证**

```powershell
docker build -f deploy/images/linux-workspace.Dockerfile -t deos/linux-workspace:local deploy/images
docker run --rm deos/linux-workspace:local node --version
```

Expected: 输出 `v24.x`。

- [ ] **Step 3: 更新节点制品**

按验收手册把新镜像导出为 `workspace.tar` 放入节点制品目录（默认 `%LOCALAPPDATA%/DeosFormalRuntime/xunxing-v0/artifacts`），重启节点容器后：

```bash
MSYS_NO_PATHCONV=1 docker exec qiyao-local-dev-node-1 /opt/nerdctl/nerdctl images | grep linux-workspace
```

Expected: 镜像存在。

- [ ] **Step 4: 更新叠加配置与文档**

两个叠加文件给 `dialog-worker` 和 `api` 增加 `DEOS_QIYAO_AI_ENGINE_MODE: workspace`（api 用于策略可用性）。验收手册写明镜像准备和 `node --version` 核对。

- [ ] **Step 5: 提交**

```bash
git add deploy/images/linux-workspace.Dockerfile deploy/local/compose-qiyao-ai-engine.yaml deploy/local/compose-qiyao-programs.yaml docs/runbooks/linux-workspace-local-acceptance.md
git commit -m "feat: include node runtime in workspace image" -m "Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

### Task 10: 端到端验收与文档

**Files:**
- Modify: `docs/development.md`（任务索引与本地启动说明）
- Modify: `docs/qiyao-xunxing-personal-apps.md`（AI 引擎开关与执行位置）
- Modify: `docs/runbooks/linux-workspace-local-acceptance.md`（验收步骤与记录）

**Interfaces:**
- Consumes: Task 1–9 的全部行为。

- [ ] **Step 1: 本地全栈验证**

```powershell
npm run compose:full
```

登录两个种子账号（`demo@deos.local` / `viewer@deos.local`），各打开一次 OS 工作区以获得个人工作区；给其中一个工作区设置非空空闲超时并启用 AI 引擎，发起个人应用构建；验证：

- 启用账号的构建在 `qiyao-local-dev-node-1` 内可见 `node` 进程；
- 未启用账号的构建失败并提示开启；
- 关闭开关后构建被拒绝；
- 同时发起两个构建只有一个执行；
- 工作区空闲休眠后构建能唤醒并完成。

- [ ] **Step 2: 回归检查**

```bash
go -C apps/control-plane test ./internal/httpapi ./internal/cloudagent/... -count=1
go -C apps/node-agent test ./... -count=1
npm run test:web
npm run test:contracts
npm run typecheck
```

Expected: 全部 PASS。node-agent 的容器用例在 Linux 环境运行。

- [ ] **Step 3: 更新文档**

在 `docs/development.md` 的任务索引补充“每用户 AI 引擎”一行，指向设计、计划和验收手册；说明 `DEOS_QIYAO_AI_ENGINE_MODE` 与工作区开关；在验收手册记录日期、提交、环境和实际结果。

- [ ] **Step 4: 提交**

```bash
git add docs/development.md docs/qiyao-xunxing-personal-apps.md docs/runbooks/linux-workspace-local-acceptance.md
git commit -m "docs: record per-user AI engine acceptance" -m "Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```
