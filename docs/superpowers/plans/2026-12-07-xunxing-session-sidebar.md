# 七曜巡星会话侧边栏与目录绑定 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把巡星窗口重构为参考图风格的常驻会话侧边栏，支持搜索、日期分组、归档/恢复/永久删除，并让新会话绑定个人工作区内的目录。

**Architecture:** 会话管理落在 PostgreSQL 与 Go 控制面：`agent_conversations` 增加 `archived_at`、`directory`、`kind`，新增列表过滤、创建目录、PATCH、DELETE；执行器把会话目录作为文件工具的根。Shell 端在 `XunxingAgent` 外新增会话栏与目录选择器组件，API 客户端同步新接口。契约按新增字段和新增 operation 维护，不删除任何已发布内容。

**Tech Stack:** Go 1.24+、pgx/PostgreSQL、React 19、TypeScript、Vitest、Playwright、OpenAPI 3.1、oasdiff。

**Spec:** `docs/superpowers/specs/2026-12-07-xunxing-session-sidebar-design.md`

## Global Constraints

- 会话只属于调用者拥有的个人工作区；非本人、团队工作区、跨租户统一返回 404，不泄露存在性。
- 目录必须是工作区相对路径：≤1024 字节、UTF-8、无控制字符、无反斜杠、非绝对路径、无 `..` / `.` / 空段，`path.Clean(value) == value`；空串表示工作区根目录。
- 列表默认 `status=active`，单次请求上限 100 条，默认 30 条；归档列表单独请求，不在首屏预取。
- 归档、恢复、改绑、删除必须写审计：`cloud_agent.conversation.archive`、`cloud_agent.conversation.unarchive`、`cloud_agent.conversation.directory`、`cloud_agent.conversation.delete`。
- 删除只在存在 `queued` 回合计或租约仍有效的 `running` 回合时返回 409 `AGENT_TURN_ACTIVE`；租约过期的 `running` 不阻塞。
- 向已归档会话追加消息返回 409 `AGENT_CONVERSATION_ARCHIVED`，不自动恢复。
- 个人应用构建会话 `kind='personal_app_build'`：显示为「个人应用项目」，禁止设置或改绑目录，归档/删除照常。
- 创建会话的幂等哈希：目录非空时 `sha256(directory + "\x00" + message)`，目录为空时保持 `sha256(message)`。
- 界面文案使用中文；不新增服务端搜索、团队工作区会话、重命名或置顶。
- 不推送远端、不合并、不发布；本地验证为准。
- 入口命令：Go 集成测试用 `go -C apps/control-plane run ./cmd/test-postgres ...`；否则 `testdb.Open` 会跳过。

## Review Focus

- 会话目录被删除或改名后，用户必须能改绑目录；错误的实现会让会话永久失败。测试落在 Task 2（执行器失败原因）与 Task 7（改绑）。
- 运行中的会话被归档后，消息必须完整保留且恢复可见；错误的实现会丢回合或让追加消息静默写回活跃视图。测试落在 Task 1（归档期间不阻塞、追加 409）。
- 删除与工作器写租约竞争时不能留下孤儿写入；过期租约应允许删除。测试落在 Task 1（live 判定）。
- 用户在重试前切换了待选目录，不能拿回旧目录的会话；错误的哈希会静默错绑。测试落在 Task 1（幂等冲突）与 Task 7（重置重试键）。
- 标题很长、含引号或搜索词为空时，会话栏不能撑破或报错；测试落在 Task 6（分组/搜索）。

---

### Task 0: 分支与文档基线

**Files:**
- Create: `docs/superpowers/specs/2026-12-07-xunxing-session-sidebar-design.md`（已存在）
- Create: `docs/superpowers/plans/2026-12-07-xunxing-session-sidebar.md`（本文件）

- [ ] **Step 1: 核对基线**

Run: `git status --short --branch && git log -1 --oneline main`

Expected: 分支为本地 `main`；记录最终基线提交。保留 `docs/architecture/` 与另外两份未跟踪设计文档，不加入本次提交。

- [ ] **Step 2: 建分支并提交文档**

```bash
git switch -c feat/xunxing-session-sidebar
git add docs/superpowers/specs/2026-12-07-xunxing-session-sidebar-design.md \
  docs/superpowers/plans/2026-12-07-xunxing-session-sidebar.md
git commit -m "docs: add xunxing session sidebar design and plan"
```

---

### Task 1: 会话管理存储层与迁移

**Files:**
- Create: `apps/control-plane/migrations/0067_agent_conversation_management.sql`
- Modify: `apps/control-plane/internal/cloudagent/dialogstore/dialogstore.go`
- Modify: `apps/control-plane/internal/cloudagent/dialogstore/store.go`
- Modify: `apps/control-plane/internal/cloudagent/dialogstore/worker.go`
- Modify: `apps/control-plane/internal/cloudagent/dialogstore/personal_app.go:269-298`
- Modify: `apps/control-plane/internal/cloudagent/dialogstore/store_postgres_test.go:62-129`
- Modify: `apps/control-plane/internal/cloudagent/dialogstore/personal_app_postgres_test.go:55`
- Modify: `apps/control-plane/internal/httpapi/dialog.go:102`, `:128`（只补齐新参数，保持现有行为；新 handler 留给 Task 3）
- Create: `apps/control-plane/internal/cloudagent/dialogstore/store_management_postgres_test.go`

**Interfaces:**
- Produces:
  - `type ConversationStatus string`，常量 `ConversationStatusActive = "active"`、`ConversationStatusArchived = "archived"`
  - 常量 `ConversationKindConversation = "conversation"`、`ConversationKindPersonalAppBuild = "personal_app_build"`
  - `ConversationSummary` 增加 `Directory string \`json:"directory,omitempty"\``、`Kind string \`json:"kind"\``、`ArchivedAt *time.Time \`json:"archivedAt,omitempty"\``
  - `Conversation` 增加 `Directory string \`json:"directory,omitempty"\``、`Kind string \`json:"kind"\``
  - `type ConversationPatch struct { Archived *bool; Directory *string }`
  - `Job` 增加 `Directory string`
  - `func (s *Store) ListConversations(ctx context.Context, orgID, workspaceID, userID string, limit int, status ConversationStatus) ([]ConversationSummary, error)`
  - `func (s *Store) CreateConversation(ctx context.Context, orgID, workspaceID, userID, actorID, traceID, clientKey, message, directory string) (Turn, error)`
  - `func (s *Store) PatchConversation(ctx context.Context, orgID, workspaceID, userID, actorID, traceID, conversationID string, patch ConversationPatch) error`
  - `func (s *Store) DeleteConversation(ctx context.Context, orgID, workspaceID, userID, actorID, traceID, conversationID string) error`
  - 新 sentinel：`ErrConversationArchived = errors.New("agent conversation is archived")`
  - `func normalizeDirectory(raw string) (string, error)`（包内可见）

- [ ] **Step 1: 写迁移**

创建 `0067_agent_conversation_management.sql`，内容即最终 SQL：

```sql
ALTER TABLE agent_conversations
    ADD COLUMN archived_at timestamptz,
    ADD COLUMN directory text NOT NULL DEFAULT ''
        CHECK (char_length(directory) <= 1024),
    ADD COLUMN kind text NOT NULL DEFAULT 'conversation'
        CHECK (kind IN ('conversation', 'personal_app_build'));

UPDATE agent_conversations c
SET kind = 'personal_app_build'
WHERE EXISTS (
    SELECT 1 FROM agent_conversation_runs r
    WHERE r.conversation_id = c.id AND r.purpose = 'personal_app_build'
);

GRANT DELETE ON agent_conversations, agent_conversation_runs, agent_conversation_messages TO deos_app;
```

- [ ] **Step 2: 写失败的存储层测试**

新建 `store_management_postgres_test.go`，复用 `testdb.Open`、`bootstrap.Run`、`createPersonalWorkspace`。测试函数 `TestPostgresConversationManagement` 依次断言：

1. `CreateConversation(..., "projects/账本")` 后，`ListConversations(..., ConversationStatusActive)` 的对应条目 `Directory == "projects/账本"` 且 `Kind == ConversationKindConversation`；`GetConversation` 的 `Directory` 相同。
2. 非法目录 `"../escape"` 返回 `errors.Is(err, ErrValidation)`。
3. 相同 key、相同消息、不同目录返回 `ErrIdempotencyConflict`；相同目录重放返回同一个 `Turn`。
4. 归档：`PatchConversation(..., ConversationPatch{Archived: boolPtr(true)})` 后，活跃列表不含该 id，归档列表含该 id 且 `ArchivedAt != nil`；恢复后回到活跃列表。
5. 已归档会话 `AppendMessage` 返回 `ErrConversationArchived`。
6. 进行中回合（创建后默认 queued）上 `PatchConversation{Directory: ...}` 与 `DeleteConversation` 均返回 `ErrTurnActive`。
7. 用 ownerPool 将回合改为 `status='succeeded'` 后，改绑目录成功，`GetConversation` 返回新目录。
8. 将回合改为 `status='running', lease_until=now()-interval '1 minute'` 后，`DeleteConversation` 成功；随后 `GetConversation` 返回 `ErrConversationNotFound`。
9. `PatchConversation` 同时传 `Archived` 与 `Directory` 时两者都生效。
10. 空的 `ConversationPatch{}` 返回 `ErrValidation`。

同时给 `personal_app_postgres_test.go` 增加断言：`EnqueuePersonalAppTurn` 创建的会话 `GetConversation` 的 `Kind == ConversationKindPersonalAppBuild`，且 `Directory == ""`。

- [ ] **Step 3: 运行测试确认失败**

Run: `go -C apps/control-plane run ./cmd/test-postgres -run TestPostgresConversationManagement -v ./internal/cloudagent/dialogstore`

Expected: 编译失败，`ConversationStatus`、`ConversationPatch`、新参数未定义。

- [ ] **Step 4: 实现类型、校验与哈希**

在 `dialogstore.go`：
- 加状态/kind 常量、`ConversationPatch`、新 sentinel、`MaxDirectoryBytes = 1024`。
- 实现 `normalizeDirectory`：`strings.TrimSpace`；空串返回 `""`；长度/UTF-8/控制字符/反斜杠/绝对路径/盘符/`path.Clean` 不一致/空段检查，失败返回 `invalid(...)`，成功返回原值。
- 实现 `createRequestHash(directory, message string) string`：目录非空时使用 `directory + "\x00" + message`，否则只用 `message`。
- `ConversationSummary` / `Conversation` / `Job` 增加字段。

- [ ] **Step 5: 实现 store 方法**

在 `store.go`：
- `ListConversations` 增加 `status` 参数：`""`/active 用 `archived_at IS NULL`，archived 用 `archived_at IS NOT NULL`，其他返回 `invalid("status must be active or archived")`；SELECT 增加 `COALESCE(directory,'')`、`kind`、`archived_at`。
- `CreateConversation` 增加 `directory` 参数并调用 `normalizeDirectory`；`request_hash` 改用 `createRequestHash(directory, normalized)`；INSERT 增加 `directory` 和 `kind='conversation'`。
- `AppendMessage` 在 `SELECT ... FOR UPDATE` 中同时取 `archived_at`；非空返回 `ErrConversationArchived`。
- `GetConversation` SELECT 增加 `COALESCE(directory,'')`、`kind`。
- 新增 `liveActiveRun(ctx, tx, ...)`，SQL 为 `status='queued' OR (status='running' AND lease_until > now())`。
- `PatchConversation`：校验 UUID → `WithTenant` → `requireOwnedWorkspace` → `pg_advisory_xact_lock(hashtextextended($1,0))`（键 `workspaceID+"|agent-dialog"`）→ 锁会话行取 `kind`；空 patch 返回 `invalid`；目录分支校验、拒绝 `personal_app_build`、检查 `liveActiveRun`（有则 `ErrTurnActive`）、更新 `directory`；归档分支更新 `archived_at = now()` / `NULL`；分别写审计。
- `DeleteConversation`：同样的锁与所有权检查；`liveActiveRun` 有则 `ErrTurnActive`；`DELETE FROM agent_conversations`；写审计。

在 `worker.go` 的 claim 查询 `RETURNING` 追加 `COALESCE((SELECT c.directory FROM agent_conversations c WHERE c.id=r.conversation_id), '')`，并扫描到 `job.Directory`。

在 `personal_app.go` 的会话 INSERT 增加 `kind` 列，值为 `ConversationKindPersonalAppBuild`。

更新现有调用点，保证本任务结束时整个 Go 模块仍可编译：
- `store_postgres_test.go` 与 `personal_app_postgres_test.go` 的 `CreateConversation` 增加目录参数 `""`。
- `store_postgres_test.go` 的 `ListConversations` 增加 `ConversationStatusActive`。
- `httpapi/dialog.go` 的列表调用传 `dialogstore.ConversationStatusActive`，创建调用在消息后传 `""`；不改变接口行为，Task 3 再接入请求字段。

- [ ] **Step 6: 运行测试确认通过**

Run: `go -C apps/control-plane run ./cmd/test-postgres -run TestPostgresConversationManagement -v ./internal/cloudagent/dialogstore`

Expected: PASS；若环境没有测试 PostgreSQL，测试显示 `SKIP`，记录为未验证而不是通过。

- [ ] **Step 7: 提交**

```bash
git add apps/control-plane/migrations/0067_agent_conversation_management.sql \
  apps/control-plane/internal/cloudagent/dialogstore
git commit -m "feat: add xunxing conversation archive, delete, and directory"
```

---

### Task 2: 执行器按会话目录限制文件工具

**Files:**
- Modify: `apps/control-plane/internal/cloudagent/dialog/files.go`
- Modify: `apps/control-plane/internal/cloudagent/dialog/worker.go`
- Modify: `apps/control-plane/internal/cloudagent/dialog/runner.go`
- Modify: `apps/control-plane/internal/cloudagent/dialog/prompt.go`
- Modify: `apps/control-plane/internal/cloudagent/dialog/files_test.go`
- Modify: `apps/control-plane/internal/cloudagent/dialog/worker_test.go`

**Interfaces:**
- Consumes: `Job.Directory`（Task 1）。
- Produces:
  - `func NewFiles(volumes nodeagent.Volumes, volumeID, orgID, runID, root string) (*Files, error)`（新增第 5 个参数）
  - `func (f *Files) VerifyRoot(ctx context.Context) error`
  - sentinel `ErrConversationDirectory = errors.New("conversation directory is not available")`
  - `RunnerConfig` 增加 `WorkingDir string`
  - `systemPrompt(artifactPath, workingDir, editPath, programPath string, search, browse bool) string`

- [ ] **Step 1: 写失败的测试**

在 `files_test.go`：
- 把 `newTestFiles` 改为调用 `NewFiles(..., "")`；新增 `newTestFilesAt(t, root)`。
- `TestFilesConversationRoot`：根为 `projects/账本`，写入 `volumes.Files["vol"]["projects/账本/ledger.txt"]`，断言 `Read("ledger.txt")` 返回内容、`List(".")` 只含 `ledger.txt`、`List("..")` 失败、`Read("../outside.txt")` 失败。
- `TestFilesVerifyRoot`：用内嵌 `*nodeagent.FakeVolumes` 的测试类型，对路径 `missing` 返回 `nodeagent.ErrNotFound`；`NewFiles(..., "missing")` 后 `VerifyRoot` 返回 `ErrConversationDirectory`；正常根返回 nil。
- `TestFailureContentConversationDirectory`：`failureContent(ErrConversationDirectory)` 等于 `会话工作目录不存在或已被删除，请恢复目录后重试。`

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/cloudagent/dialog -run 'TestFilesConversationRoot|TestFilesVerifyRoot|TestFailureContentConversationDirectory' -v`

Expected: 编译失败或断言失败。

- [ ] **Step 3: 实现文件根**

在 `files.go`：
- `Files` 增加 `root string`。
- `NewFiles` 校验 `root`：非空时 `cleanPath(root, false)`，失败返回该错误；存入 `f.root`。
- `List`：`cleaned` 仍按现有规则生成给模型看的相对路径；调用卷时使用 `f.withRoot(cleaned)`；`withRoot("." )` 返回 `f.root`，`f.root == ""` 时原样返回。
- `Read`：`Download` 使用 `f.withRoot(cleaned)`。
- `ArtifactPath`、`WriteReport`、`WriteEditedCopy` 保持工作区根下的 `agent-runs/`，不加根。
- `VerifyRoot`：`root == ""` 返回 nil；`ListFiles(root)`；`nodeagent.ErrNotFound` → `ErrConversationDirectory`；`ctx.Err()` 透传；其他 → `errStorage`。

- [ ] **Step 4: 接线 worker 与提示词**

- `worker.go` 的 `execute`：`NewFiles(w.volumes, volume.ID, job.OrgID, job.RunID, job.Directory)`；随后 `files.VerifyRoot(ctx)`，错误直接返回。
- `failureContent` 增加 `ErrConversationDirectory` 分支，返回 `会话工作目录不存在或已被删除，请恢复目录后重试。`
- `RunnerConfig` 增加 `WorkingDir`；`worker.go` 传入 `job.Directory`。
- `Run` 调用 `systemPrompt(artifact, cfg.WorkingDir, ...)`。
- `prompt.go`：`workingDir == ""` 时保持 `"." is the workspace root`；非空时在工具说明前加一行 `The conversation working directory is %q. All relative paths resolve inside it.`，并把 list 工具说明改为 `"." is the conversation working directory`。

- [ ] **Step 5: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/cloudagent/dialog`

Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add apps/control-plane/internal/cloudagent/dialog
git commit -m "feat: root xunxing file tools at the conversation directory"
```

---

### Task 3: HTTP 接口与路由

**Files:**
- Modify: `apps/control-plane/internal/httpapi/dialog.go`
- Modify: `apps/control-plane/internal/httpapi/router.go:210-213`
- Create: `apps/control-plane/internal/httpapi/dialog_management_postgres_test.go`

**Interfaces:**
- Consumes: Task 1 的 store 方法与类型。
- Produces:
  - `GET` 支持 `status=active|archived`
  - `POST` 请求体支持 `directory`
  - `PATCH /v1/orgs/{orgId}/workspaces/{workspaceId}/agent/conversations/{conversationId}`，body `{ "archived"?: boolean, "directory"?: string }`
  - `DELETE /v1/orgs/{orgId}/workspaces/{workspaceId}/agent/conversations/{conversationId}`

- [ ] **Step 1: 写失败的 HTTP 集成测试**

新建 `dialog_management_postgres_test.go`，复用 `TestPostgresAgentDialogAPI` 的建号/建工作区方式。测试函数 `TestPostgresAgentDialogManagementAPI` 断言：
1. `GET .../agent/conversations?status=archived` 返回 200 且 `items` 为空数组。
2. `GET ...?status=bogus` 返回 400。
3. `POST` 带 `{"message":"...","directory":"projects/账本"}` 返回 202；随后 `GET` 列表条目 `directory` 为该值、`kind=="conversation"`。
4. `PATCH` 带 `{"archived":true}` 返回 204；活跃列表不含、归档列表含。
5. `PATCH` 带 `{"directory":"projects/other"}` 在有 queued 回合时返回 409 `AGENT_TURN_ACTIVE`。
6. `DELETE` 在 queued 回合时返回 409；把回合改为 succeeded 后 `DELETE` 返回 204，`GET` 详情返回 404。
7. 非本人账号 `PATCH`/`DELETE` 返回 404；未登录返回 401。
8. `PATCH` 空 body 返回 400。

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane run ./cmd/test-postgres -run TestPostgresAgentDialogManagementAPI -v ./internal/httpapi`

Expected: 404 或编译失败（PATCH/DELETE 未注册）。

- [ ] **Step 3: 实现 handler**

在 `dialog.go`：
- `agentDialogMessageInput` 增加 `Directory string \`json:"directory"\``。
- `agentConversations` 的 POST 调用 `CreateConversation(..., input.Directory)`；GET 读取 `status`，只接受空串、`active`、`archived`，其他值直接返回 400 `VALIDATION_ERROR`，文案 `status must be active or archived`。
- 新增 `agentConversationPatch`：`cloudAgentDialogAccess` → `decodeJSON` 到 `{Archived *bool; Directory *string}` → 两者皆 nil 返回 400 `BAD_REQUEST` → 调 `PatchConversation` → 204。
- 新增 `agentConversationDelete`：`cloudAgentDialogAccess` → `DeleteConversation` → 204。
- `writeAgentDialogError` 增加 `ErrConversationArchived` → 409 `AGENT_CONVERSATION_ARCHIVED`，文案 `该会话已归档，请先恢复后再发送`。

在 `router.go` 注册：

```go
mux.HandleFunc("PATCH /v1/orgs/{orgId}/workspaces/{workspaceId}/agent/conversations/{conversationId}", h.requireAuth(h.agentConversationPatch))
mux.HandleFunc("DELETE /v1/orgs/{orgId}/workspaces/{workspaceId}/agent/conversations/{conversationId}", h.requireAuth(h.agentConversationDelete))
```

- [ ] **Step 4: 运行测试确认通过**

Run: `go -C apps/control-plane run ./cmd/test-postgres -run TestPostgresAgentDialogManagementAPI -v ./internal/httpapi`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/httpapi
git commit -m "feat: expose xunxing conversation archive, delete, and directory API"
```

---

### Task 4: OpenAPI 与契约

**Files:**
- Modify: `packages/contracts/openapi/control-plane.v1.yaml:4901-5060`, `:13271-13320`

**Interfaces:**
- Consumes: Task 3 的路由与字段。
- Produces: 契约中新增 `status` 参数、`AgentConversationPatchInput`、PATCH/DELETE operations 与会话字段。

- [ ] **Step 1: 更新契约**

- 会话列表 GET 增加 query 参数 `status`（enum `active`/`archived`，default `active`）。
- `AgentConversationSummary` 增加 `directory`（string，maxLength 1024）、`archivedAt`（date-time，nullable）、`kind`（enum，optional）；不要新增 `required` 字段。
- `AgentConversation` 增加 `directory`、`kind`。
- `AgentConversationCreateInput` 增加可选 `directory`（maxLength 1024）；`AgentConversationMessageInput` 保持只有 `message`。
- 新增 schema `AgentConversationPatchInput`：`archived` boolean、`directory` string，`additionalProperties: false`，至少一个字段由服务端校验。
- 新增 `PATCH` operation（`operationId: patchAgentConversation`）与 `DELETE` operation（`operationId: deleteAgentConversation`），`204` 成功；登记 400/401/403/404/409/503；`POST /messages` 的 409 描述补充 `AGENT_CONVERSATION_ARCHIVED`。

- [ ] **Step 2: 运行契约测试**

Run: `npm run test:contracts`

Expected: PASS（路由契约与 OpenAPI 一致）。

Run: `npm run test:contracts:compatibility`

Expected: PASS；如果本机没有 `oasdiff 1.41.0`，记录为未验证，不要把它算作通过。

- [ ] **Step 3: 提交**

```bash
git add packages/contracts/openapi/control-plane.v1.yaml
git commit -m "docs: document xunxing conversation management contract"
```

---

### Task 5: Shell API 客户端与类型

**Files:**
- Modify: `apps/shell/src/api/client.ts:3815-3883`, `:4086-4117`
- Modify: `apps/shell/src/shell/XunxingAgent.tsx:954-961`（只补齐 `directory` 实参，传 `''`；Task 7 再接线）
- Create: `apps/shell/src/api/client.xunxingConversations.test.ts`

**Interfaces:**
- Produces:
  - `ApiXunxingConversationKind = 'conversation' | 'personal_app_build'`
  - `ApiXunxingConversationSummary` 增加 `directory?: string`、`archivedAt?: string`、`kind?: ApiXunxingConversationKind`（可选，兼容旧夹具）
  - `ApiXunxingConversation` 增加 `directory?: string`、`kind?: ApiXunxingConversationKind`
  - `listXunxingConversations(token, orgId, workspaceId, signal?, status: 'active' | 'archived' = 'active')`
  - `startXunxingConversation(token, orgId, workspaceId, message, directory, idempotencyKey, signal?)`
  - `updateXunxingConversation(token, orgId, workspaceId, conversationId, patch: { archived?: boolean; directory?: string }, signal?)`
  - `deleteXunxingConversation(token, orgId, workspaceId, conversationId, signal?)`

- [ ] **Step 1: 写失败的客户端测试**

新建 `client.xunxingConversations.test.ts`，stub `fetch` 并断言：
1. 默认列表 URL 含 `status=active`；传 `'archived'` 时含 `status=archived`。
2. 新建请求体为 `{ message, directory }`，URL 以 `/agent/conversations` 结尾，带 `Idempotency-Key`。
3. PATCH 使用 `method: 'PATCH'`，body 为 `{ archived: true }`；204 返回 `undefined`。
4. DELETE 使用 `method: 'DELETE'`，204 返回 `undefined`。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm run test --workspace @deos/shell -- src/api/client.xunxingConversations.test.ts`

Expected: FAIL，类型或方法不存在。

- [ ] **Step 3: 实现客户端**

按上面的签名修改 `client.ts`；`request<void>` 对 204 已返回 `undefined`，无需特殊处理。`startXunxingConversation` 的 body 增加 `directory`（空串也发送，服务端按根目录处理）。把 `XunxingAgent.tsx` 中唯一的调用点补上 `''` 作为目录实参，保证本任务结束时 `npm run typecheck` 通过。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm run test --workspace @deos/shell -- src/api/client.xunxingConversations.test.ts`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/shell/src/api/client.ts apps/shell/src/api/client.xunxingConversations.test.ts
git commit -m "feat: add xunxing conversation management client"
```

---

### Task 6: 会话栏组件、分组与搜索

**Files:**
- Create: `apps/shell/src/shell/xunxingSessionGroups.ts`
- Create: `apps/shell/src/shell/xunxingSessionGroups.test.ts`
- Create: `apps/shell/src/shell/XunxingSidebar.tsx`
- Create: `apps/shell/src/shell/XunxingSidebar.test.tsx`
- Modify: `apps/shell/src/shell/XunxingAgent.tsx:1164-1329`
- Modify: `apps/shell/src/shell/xunxing-agent.css:204-360`
- Modify: `apps/shell/src/shell/XunxingAgent.test.tsx`

**Interfaces:**
- Consumes: Task 5 的 `ApiXunxingConversationSummary`。
- Produces:
  - `groupXunxingSessions(items, now?): XunxingSessionGroup[]`，组顺序 `today`、`yesterday`、`week`、`earlier`，空组不返回
  - `filterXunxingSessions(items, query): ApiXunxingConversationSummary[]`
  - `formatSessionTime(value, now?): string`
  - `XunxingSidebar` 组件，props 见 Step 3

- [ ] **Step 1: 写失败的分组/搜索测试**

`xunxingSessionGroups.test.ts`：
- 固定 `now = 2026-12-07T12:00:00+08:00`；构造今天、昨天、5 天前、10 天前各一条，断言组标签与条数。
- 标题含大写/小写英文时搜索不区分大小写；空查询返回全部；只匹配标题，不匹配时间。
- `formatSessionTime`：今天返回 `HH:mm`，昨天返回 `昨天`，本周返回 `M月D日`，更早返回 `YYYY/M/D`。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm run test --workspace @deos/shell -- src/shell/xunxingSessionGroups.test.ts`

Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现分组与搜索**

`xunxingSessionGroups.ts` 用本地日期边界计算；`filter` 使用 `toLocaleLowerCase('zh-CN')` 且 `trim()` 后为空返回全部；时间格式化用 `Intl.DateTimeFormat('zh-CN', ...)`。

- [ ] **Step 4: 写失败的会话栏测试**

`XunxingSidebar.test.tsx` 用纯 props 渲染（不 stub fetch），断言：
1. 今天/昨天分组标题与行顺序；活跃行有 `aria-current="true"`。
2. 搜索框输入「风险」后只显示匹配项；清空恢复。
3. 点击行内 `⋯` 出现 `归档`、`删除…`；点 `删除…` 出现「删除后不可恢复」；点 `删除` 调用 `onDelete(id)` 一次；点 `取消` 不调用。
4. 点 `已归档` 调用 `onLoadArchived()` 一次；`archivedLoading` 时显示读取状态；有归档项时显示 `恢复`，点击调用 `onUnarchive`。
5. 底部显示工作目录标签与用户名；点击目录按钮调用 `onOpenCurrentDirectory`。
6. 超长标题（120 字）渲染为单行，不报错。

- [ ] **Step 5: 运行测试确认失败**

Run: `npm run test --workspace @deos/shell -- src/shell/XunxingSidebar.test.tsx`

Expected: FAIL，组件不存在。

- [ ] **Step 6: 实现 `XunxingSidebar`**

Props：

```tsx
type XunxingSidebarProps = {
  activeId: string | null;
  items: ApiXunxingConversationSummary[];
  archived: ApiXunxingConversationSummary[];
  archivedLoading: boolean;
  busy: boolean;
  error: string;
  narrow: boolean;
  userName: string;
  currentDirectory: string;
  directoryEditable: boolean;
  onNew: () => void;
  onSelect: (id: string) => void;
  onArchive: (id: string) => void;
  onUnarchive: (id: string) => void;
  onDelete: (id: string) => void;
  onChangeDirectory: (id: string) => void;
  onLoadArchived: () => void;
  onOpenCurrentDirectory: () => void;
  onClose: () => void;
};
```

- 根元素保留 `className="xunxing-history"`，新增 `data-narrow`。
- 顶部品牌行「七曜巡星」+ 窄窗口关闭按钮；`新建会话` 主按钮；搜索框 `aria-label="搜索会话"`。
- 活跃列表按分组渲染；行结构为 `<div class="xunxing-session-row">` 包含主按钮与 `aria-label="会话操作"` 的 `⋯` 按钮，避免按钮嵌套。
- 菜单 `role="menu"`、`menuitem`；删除二次确认；`Escape` 与外部 `pointerdown` 关闭；焦点回到触发按钮。
- 已归档分组：`aria-expanded`，首次展开调用 `onLoadArchived`，用 ref 防重复。
- 底部：目录按钮 `工作目录：<label>`（根目录显示 `工作区根目录`）+ 用户名。

- [ ] **Step 7: 接入 `XunxingAgent`**

- 删除旧的 `<aside className="xunxing-history">…</aside>` 整块，替换为 `<XunxingSidebar … />`，保留 `id={historyId}`、`ref`、`tabIndex`、`aria-label="对话历史"`。
- 新增 archived 状态：`archived`、`archivedLoading`；`loadArchived()` 调 `api.listXunxingConversations(..., signal, 'archived')`。
- 归档：`api.updateXunxingConversation(..., { archived: true })`；从 `summaries` 移除，若归档已加载则加入 `archived`；递增 `listRevision`。
- 恢复：`{ archived: false }`；从 `archived` 移除并加入 `summaries`。
- 删除：`api.deleteXunxingConversation`；从两个列表移除；若删除的是当前会话，调用 `startNewConversation()`。
- 顶栏：宽窗口移除「对话历史」与「新对话」按钮；窄窗口保留「显示会话」与「新建会话」。
- 宽度断点保持 720px；`xunxing-chat[data-history]` 的侧栏宽度改为 `clamp(232px, 24cqi, 268px)`。

- [ ] **Step 8: 样式**

在 `xunxing-agent.css` 调整：
- 画布 `#15171c`、侧栏 `#191c22`、边框 `rgb(255 255 255 / 8%)`、正文 `#e7eaf0`、次要 `#98a1b2`；强调色 `#d3c4ff`。
- 行高约 52–56px，圆角 8px；悬停背景 `rgb(255 255 255 / 5%)`；活跃行 `rgb(211 196 255 / 12%)` + 1px 边框。
- 菜单绝对定位、带边框和阴影；`z-index` 高于会话行。
- 窄窗口下侧栏为覆盖层，带半透明遮罩；关闭时对话区保持 `inert` 逻辑。

- [ ] **Step 9: 更新并运行测试**

更新 `XunxingAgent.test.tsx` 中引用「新对话」「对话历史」的断言与新按钮/文案一致；新增集成断言：
- 归档后活跃列表移除该行，展开已归档出现该行。
- 删除需二次确认，确认后行消失。

Run: `npm run test --workspace @deos/shell -- src/shell/XunxingAgent.test.tsx src/shell/XunxingSidebar.test.tsx src/shell/xunxingSessionGroups.test.ts`

Expected: PASS。

- [ ] **Step 10: 提交**

```bash
git add apps/shell/src/shell/XunxingSidebar.tsx apps/shell/src/shell/XunxingSidebar.test.tsx \
  apps/shell/src/shell/xunxingSessionGroups.ts apps/shell/src/shell/xunxingSessionGroups.test.ts \
  apps/shell/src/shell/XunxingAgent.tsx apps/shell/src/shell/XunxingAgent.test.tsx \
  apps/shell/src/shell/xunxing-agent.css
git commit -m "feat: rebuild the xunxing conversation sidebar"
```

---

### Task 7: 目录选择器与会话目录绑定

**Files:**
- Create: `apps/shell/src/shell/XunxingDirectoryPicker.tsx`
- Create: `apps/shell/src/shell/XunxingDirectoryPicker.test.tsx`
- Modify: `apps/shell/src/shell/XunxingAgent.tsx`
- Modify: `apps/shell/src/shell/XunxingAgent.test.tsx`
- Modify: `apps/shell/src/shell/xunxing-agent.css`

**Interfaces:**
- Consumes: `api.listWorkspaceFiles`、`api.createWorkspaceFolder`、Task 5 的创建/PATCH 方法。
- Produces: `XunxingDirectoryPicker` 组件，props 见 Step 2。

- [ ] **Step 1: 写失败的选择器测试**

`XunxingDirectoryPicker.test.tsx` stub `fetch`，断言：
1. 根目录列出文件夹 `projects`、`docs`，不列普通文件。
2. 点 `projects` 后请求 `?path=projects` 并显示子目录。
3. `选择当前目录` 调用 `onSelect('projects')`；根目录调用 `onSelect('')`。
4. `新建文件夹` 输入 `账本` 后 POST `/files/mkdir` body `{ path: 'projects/账本' }`，随后重新列出。
5. 读取失败显示「无法读取工作区目录」并允许重试。
6. `Escape` 调用 `onClose`。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm run test --workspace @deos/shell -- src/shell/XunxingDirectoryPicker.test.tsx`

Expected: FAIL，组件不存在。

- [ ] **Step 3: 实现选择器**

```tsx
export default function XunxingDirectoryPicker({
  token, orgId, workspaceId, initialPath, onSelect, onClose,
}: {
  token: string;
  orgId: string;
  workspaceId: string;
  initialPath: string;
  onSelect: (path: string) => void;
  onClose: () => void;
})
```

- `role="dialog"`、`aria-label="选择工作目录"`、`aria-modal="true"`。
- 面包屑：`工作区根目录` + 当前路径分段按钮。
- 目录列表只渲染 `isDir` 的项；`上一级` 用 `path.split('/').slice(0,-1).join('/')`。
- `新建文件夹` 内联输入；成功后刷新当前目录。
- `Escape` 关闭；打开时聚焦「选择当前目录」或关闭按钮。

- [ ] **Step 4: 接入 `XunxingAgent`**

- 新状态 `newDirectory: string`、`directoryPicker: { mode: 'new' } | { mode: 'rebind'; conversationId: string; path: string } | null`。
- 输入区上方新增 `.xunxing-workdir` 行：新会话显示 `工作目录：<label>` 可点击；当前会话显示 `active.directory` 的标签；`kind === 'personal_app_build'` 显示 `个人应用项目` 且按钮禁用。
- `submit()` 在 `conversationId === null` 时把 `newDirectory` 传给 `startXunxingConversation`；成功后 `setNewDirectory('')`。
- 目录选择回调：
  - `mode === 'new'` → `setNewDirectory(path)`，并清空 `pendingSend.current`（防止旧目录的重试键复用）。
  - `mode === 'rebind'` → `api.updateXunxingConversation(..., { directory: path })`；成功后更新 `summaries` 与 `active`；失败提示，不关闭选择器。
- 会话栏 `onChangeDirectory(id)` 打开改绑；`runActive` 或 `personal_app_build` 时菜单项禁用。
- `onOpenCurrentDirectory`：无活跃会话时打开新会话目录选择；有活跃会话且可编辑时打开改绑；不可编辑时不响应。
- `directoryEditable` = 当前会话没有进行中回合且不是应用构建。

- [ ] **Step 5: 样式**

选择器使用与侧栏一致的深色面板；宽 360–420px；窄窗口下全宽；目录行 40px；选中/悬停态与侧栏一致。

- [ ] **Step 6: 更新并运行测试**

在 `XunxingAgent.test.tsx` 的 `xunxingServer` 增加 `/files?path=` 与 `/files/mkdir` 处理，并新增：
1. 新会话选择 `projects/账本` 后发送，断言 POST body 含 `directory: "projects/账本"`。
2. 详情带 `directory` 时输入区显示该目录标签。
3. 改绑请求使用 PATCH 与 `{ directory }`。

Run: `npm run test --workspace @deos/shell -- src/shell/XunxingAgent.test.tsx src/shell/XunxingDirectoryPicker.test.tsx`

Expected: PASS。

- [ ] **Step 7: 提交**

```bash
git add apps/shell/src/shell/XunxingDirectoryPicker.tsx apps/shell/src/shell/XunxingDirectoryPicker.test.tsx \
  apps/shell/src/shell/XunxingAgent.tsx apps/shell/src/shell/XunxingAgent.test.tsx \
  apps/shell/src/shell/xunxing-agent.css
git commit -m "feat: bind xunxing conversations to workspace directories"
```

---

### Task 8: 端到端、文档与整体验证

**Files:**
- Modify: `tests/e2e/xunxing-agent.spec.ts`
- Modify: `docs/runbooks/xunxing-dialog.md`
- Modify: `docs/superpowers/specs/2026-12-07-xunxing-session-sidebar-design.md`（如实现与设计有偏差，补记）

- [ ] **Step 1: 更新 e2e mock 与用例**

在 `tests/e2e/xunxing-agent.spec.ts` 的 conversations 路由中按方法分支：
- `GET` 读取 `status` 查询，分别返回活跃/归档。
- `PATCH` 更新 mock 的 `archivedAt`/`directory`。
- `DELETE` 删除 mock 条目。
- 新增 `/files?path=` 与 `/files/mkdir` 路由，返回 `projects`、`projects/账本`。

新增用例 `archives, restores, deletes, and starts a session in a chosen folder`：
1. 打开新会话，点工作目录，进入 `projects`，选择 `账本`，发送消息；断言请求体 `directory === 'projects/账本'`。
2. 对会话行执行归档；断言行从默认列表消失；展开「已归档」出现；恢复后回到默认列表。
3. 删除并确认；断言行消失。
4. 窄窗口（390px）打开抽屉，断言无横向滚动且抽屉可关闭。

- [ ] **Step 2: 运行 e2e**

Run: `npm run test:e2e -- tests/e2e/xunxing-agent.spec.ts`

Expected: PASS。若本机缺少 Playwright 浏览器，先运行 `npx playwright install chromium`，仍不可用则记录为未验证。

- [ ] **Step 3: 更新运行手册**

在 `docs/runbooks/xunxing-dialog.md`：
- 把「历史在时钟图标下」改为左侧常驻会话栏的描述。
- 新增「会话管理」段落：搜索、日期分组、归档/恢复/删除、目录绑定与改绑、制作应用会话不可改目录、已归档会话需恢复后继续。
- 新增「本地验收记录」：日期 `2026-12-07`、分支、基线提交、通过的命令与结果、未验证项（真实 PostgreSQL 未运行时、oasdiff 缺失时、真实浏览器 E2E 未执行时）。

- [ ] **Step 4: 全量检查**

Run:

```bash
npm run typecheck
npm run test --workspace @deos/shell
go -C apps/control-plane test ./internal/cloudagent/dialog ./internal/cloudagent/dialogstore
npm run test:contracts
npm run build
```

Expected: 全部 PASS；跳过或缺少依赖的测试单独写入验收记录，不冒充通过。

- [ ] **Step 5: 提交**

```bash
git add tests/e2e/xunxing-agent.spec.ts docs/runbooks/xunxing-dialog.md \
  docs/superpowers/specs/2026-12-07-xunxing-session-sidebar-design.md
git commit -m "test: cover xunxing session sidebar and document acceptance"
```

---

## 自检记录

- **Spec coverage:** 侧边栏版式（Task 6）、搜索/分组（Task 6）、归档/恢复/删除（Task 1、3、6）、目录绑定与改绑（Task 1、2、3、7）、制作应用会话区分（Task 1、6、7）、契约（Task 4）、验收（Task 8）均有对应任务。
- **Type consistency:** `ConversationStatus`、`ConversationPatch`、`Job.Directory`、`NewFiles` 第 5 参数、`ApiXunxingConversationKind` 在各任务中命名一致。
- **Review Focus:** 五个失败模式各有测试任务：目录丢失（Task 2/7）、归档期间保留消息（Task 1）、删除/租约（Task 1）、切目录重试（Task 1/7）、长标题与空搜索（Task 6）。
- **Proportion:** 计划只固定签名、SQL、URL、文案和断言，不写实现体；CSS 只给数值与结构。
