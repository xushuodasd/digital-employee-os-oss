# 工作区 AI 接入（阶段 1）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为每个个人工作区签发可吊销的 AI 令牌，注入工作区和程序容器；控制面提供 OpenAI 兼容 AI 代理，让巡星生成的应用可以真正调用平台模型。

**Architecture:** 令牌与加密放在新的 `workspaceai` 服务；表带 `org_id` 和 RLS，哈希解析复用 PAT 的 `SECURITY DEFINER` 模式。控制面用独立监听提供 `/ai/v1`，鉴权后签短时 JWT 调现有 AI 网关，网关继续负责安全过滤、pilot 准入和积分结算。工作区沿用部署白名单出网，程序容器只放行与节点 `PROGRAM_AI_EGRESS` 完全一致的单一 `/32` + 端口。

**Tech Stack:** Go 1.24（`apps/control-plane`、`apps/ai-gateway`、`apps/node-agent`）、PostgreSQL 16 + pgx、React 19 + TypeScript + Vitest（`apps/shell`）、OpenAPI 3.1（`packages/contracts/openapi`）。

**Spec:** `docs/superpowers/specs/2026-12-07-workspace-ai-access-design.md`

## Global Constraints

- 令牌格式 `dwk_` + 32 字节 base64url；只在创建时展示一次；只存 SHA-256 哈希；明文用 AES-256-GCM 加密后入库，仅用于注入容器。
- 新表必须带 `org_id` 并启用 RLS；令牌哈希解析使用 `SECURITY DEFINER`，应用层再校验 `org_id`。
- 容器永远不接触上游供应商 key；BYOK 不在本阶段实现。
- `/ai/v1` 使用独立监听 `AI_PROXY_ADDR`，不复用管理 API 端口；`DEOS_AI_BASE_URL` 使用 `http://<IPv4>:<port>/ai/v1` 字面量。
- 只暴露已发布的 official chat 模型；不使用 legacy/adapter 模型。
- 程序容器保持 `isolated-program` 的固定用户、只读根文件系统和隔离网络；唯一的出网规则必须与节点 `PROGRAM_AI_EGRESS` 完全一致。
- 未配置 AI 代理或节点不支持时，不注入 AI 环境变量，明确提示，不静默降级。
- 不新增第三方依赖。
- 所有测试命令在对应模块目录运行；node-agent 测试在 Linux 上运行。

## Review Focus

- 吊销、过期、停用的令牌返回 401，且请求不会到达网关。
- 配额耗尽返回 429，且不调用网关。
- 跨组织或跨工作区的令牌、工作区和应用ID返回 404。
- 未配置 AI 代理的部署不注入环境变量，程序容器保持零出网。
- 程序容器只能访问精确配置的 AI 代理地址，其他目的地仍然被 DROP。
- 流式响应结束后记录的 token 用量与非流式一致；轮换后旧令牌立即失效。

---

### Task 1: 令牌生成、哈希与加密

**Files:**
- Create: `apps/control-plane/internal/workspaceai/token.go`
- Test: `apps/control-plane/internal/workspaceai/token_test.go`

**Interfaces:**
- Produces:
  - `const TokenPrefix = "dwk_"`
  - `func GenerateToken() (plaintext, hash, prefix string, err error)`
  - `func HashToken(plaintext string) string`
  - `func TokenPrefixOf(plaintext string) string`
  - `type Sealer struct { ... }`
  - `func NewSealer(masterKey string) (*Sealer, error)`
  - `func (s *Sealer) Seal(plaintext string) (string, error)`
  - `func (s *Sealer) Open(ciphertext string) (string, error)`

- [ ] **Step 1: 写失败测试**

覆盖：生成的令牌以 `dwk_` 开头且长度固定；`HashToken` 稳定且不等于明文；`TokenPrefixOf` 返回前 12 字符；`Seal`/`Open` 往返一致；错误主密钥、篡改密文和空密文返回错误。

```go
func TestGenerateAndHashToken(t *testing.T) {
	plain, hash, prefix, err := GenerateToken()
	if err != nil || !strings.HasPrefix(plain, TokenPrefix) || len(prefix) != 12 {
		t.Fatalf("GenerateToken() = %q %q %q %v", plain, hash, prefix, err)
	}
	if hash != HashToken(plain) || hash == plain {
		t.Fatalf("hash mismatch")
	}
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/workspaceai -run TestGenerateAndHashToken`

Expected: FAIL，包或函数不存在。

- [ ] **Step 3: 实现 token.go**

`GenerateToken` 用 `crypto/rand` 生成 32 字节，`base64.RawURLEncoding` 编码；`HashToken` 用 SHA-256 十六进制；`NewSealer` 用 `base64.StdEncoding` 解码 32 字节主密钥并构造 AES-GCM；`Seal` 生成随机 nonce 并把 nonce 前置，整体 base64url 编码；`Open` 反向处理并校验长度。

- [ ] **Step 4: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/workspaceai`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/workspaceai/token.go apps/control-plane/internal/workspaceai/token_test.go
git commit -m "$(cat <<'EOF'
feat: add workspace AI token primitives

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: 迁移、领域类型与内存存储

**Files:**
- Create: `apps/control-plane/migrations/0068_workspace_ai_keys.sql`（整合时因主线已有 0067 顺延；后续同段迁移顺延为 0069、0070）
- Create: `apps/control-plane/internal/domain/workspace_ai_keys.go`
- Create: `apps/control-plane/internal/store/workspace_ai_keys.go`
- Create: `apps/control-plane/internal/store/memory_workspace_ai_keys.go`
- Modify: `apps/control-plane/internal/store/store.go`（在 `Store` 接口加入方法）
- Test: `apps/control-plane/internal/store/memory_workspace_ai_keys_test.go`

**Interfaces:**
- Produces:
  - `domain.WorkspaceAIKey` 字段：`ID, OrgID, UserID, WorkspaceID, Name, Prefix, Status string`；`AllowedModels []string`；`MonthlyTokenLimit, TokensUsed int64`；`QuotaResetAt, ExpiresAt, LastUsedAt *time.Time`；`CreatedAt, RotatedAt time.Time`；`SecretCiphertext string`（`json:"-"`）。
  - `store.Store` 新增：`InsertWorkspaceAIKey`、`FindActiveWorkspaceAIKeyByName`、`ListWorkspaceAIKeys`、`GetWorkspaceAIKey`、`RotateWorkspaceAIKeySecret`、`RevokeWorkspaceAIKey`、`ResolveWorkspaceAIKeyHash`、`ConsumeWorkspaceAIKeyTokens`。
  - `store.ErrQuotaExceeded` 已在 `store.go` 定义，直接复用。

- [ ] **Step 1: 写迁移**

```sql
CREATE TABLE IF NOT EXISTS workspace_ai_keys (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name text NOT NULL,
    prefix text NOT NULL,
    token_hash text NOT NULL UNIQUE,
    secret_ciphertext text NOT NULL,
    status text NOT NULL DEFAULT 'active',
    allowed_models jsonb NOT NULL DEFAULT '[]'::jsonb,
    monthly_token_limit bigint NOT NULL DEFAULT 0,
    tokens_used bigint NOT NULL DEFAULT 0,
    quota_reset_at timestamptz,
    expires_at timestamptz,
    last_used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    rotated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS workspace_ai_keys_workspace_name_idx
    ON workspace_ai_keys (org_id, workspace_id, name) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS workspace_ai_keys_workspace_idx
    ON workspace_ai_keys (org_id, workspace_id, created_at DESC);

ALTER TABLE workspace_ai_keys ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON workspace_ai_keys;
CREATE POLICY tenant_isolation ON workspace_ai_keys
    USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
    WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_ai_keys TO deos_app;

CREATE OR REPLACE FUNCTION deos_resolve_workspace_ai_key(p_token_hash text)
RETURNS TABLE (
    id uuid, org_id uuid, user_id uuid, workspace_id uuid, name text, prefix text,
    status text, allowed_models jsonb, monthly_token_limit bigint, tokens_used bigint,
    quota_reset_at timestamptz, expires_at timestamptz, last_used_at timestamptz,
    created_at timestamptz, rotated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    RETURN QUERY
    WITH touched AS (
        UPDATE workspace_ai_keys k
        SET last_used_at = now()
        WHERE k.token_hash = p_token_hash
        RETURNING k.*
    )
    SELECT t.id, t.org_id, t.user_id, t.workspace_id, t.name, t.prefix, t.status,
           t.allowed_models, t.monthly_token_limit, t.tokens_used, t.quota_reset_at,
           t.expires_at, t.last_used_at, t.created_at, t.rotated_at
    FROM touched t;
END;
$$;
GRANT EXECUTE ON FUNCTION deos_resolve_workspace_ai_key(text) TO deos_app;
```

- [ ] **Step 2: 写领域类型和接口**

在 `domain/workspace_ai_keys.go` 定义 `WorkspaceAIKey`。在 `store/workspace_ai_keys.go` 定义 `WorkspaceAIKeyStore` 接口并在 `store.go` 的 `Store` 内嵌它。方法签名：

```go
InsertWorkspaceAIKey(ctx context.Context, key domain.WorkspaceAIKey) (domain.WorkspaceAIKey, error)
FindActiveWorkspaceAIKeyByName(ctx context.Context, orgID, workspaceID, name string) (domain.WorkspaceAIKey, error)
ListWorkspaceAIKeys(ctx context.Context, orgID, workspaceID string) ([]domain.WorkspaceAIKey, error)
GetWorkspaceAIKey(ctx context.Context, orgID, workspaceID, keyID string) (domain.WorkspaceAIKey, error)
RotateWorkspaceAIKeySecret(ctx context.Context, orgID, workspaceID, keyID, hash, prefix, ciphertext string, rotatedAt time.Time) (domain.WorkspaceAIKey, error)
RevokeWorkspaceAIKey(ctx context.Context, orgID, workspaceID, keyID string) error
ResolveWorkspaceAIKeyHash(ctx context.Context, hash string) (domain.WorkspaceAIKey, error)
ConsumeWorkspaceAIKeyTokens(ctx context.Context, keyID string, tokens int64) error
```

- [ ] **Step 3: 写内存实现和失败测试**

内存实现放在 `memory_workspace_ai_keys.go`，用 `sync.Mutex` 保护 `map[string]domain.WorkspaceAIKey`。测试覆盖：插入后可查；同名 active 唯一冲突返回 `store.ErrConflict`；列表按创建时间倒序；轮换后旧哈希查不到、新哈希可查；吊销后 `ResolveWorkspaceAIKeyHash` 返回 `store.ErrNotFound`；`ConsumeWorkspaceAIKeyTokens` 累加并在超过限额时返回 `store.ErrQuotaExceeded`。

- [ ] **Step 4: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/store -run WorkspaceAIKey`

Expected: FAIL，方法未实现或未编译。

- [ ] **Step 5: 实现内存方法并让测试通过**

Run: `go -C apps/control-plane test ./internal/store -run WorkspaceAIKey`

Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add apps/control-plane/migrations/0068_workspace_ai_keys.sql apps/control-plane/internal/domain/workspace_ai_keys.go apps/control-plane/internal/store/workspace_ai_keys.go apps/control-plane/internal/store/memory_workspace_ai_keys.go apps/control-plane/internal/store/memory_workspace_ai_keys_test.go apps/control-plane/internal/store/store.go
git commit -m "$(cat <<'EOF'
feat: add workspace AI key storage

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: PostgreSQL 存储实现

**Files:**
- Create: `apps/control-plane/internal/store/postgres_workspace_ai_keys.go`
- Test: `apps/control-plane/internal/store/postgres_workspace_ai_keys_test.go`

**Interfaces:**
- Consumes: Task 2 的 `WorkspaceAIKeyStore` 接口和迁移。
- Produces: `*Postgres` 实现全部方法；`ResolveWorkspaceAIKeyHash` 调 `deos_resolve_workspace_ai_key`。

- [ ] **Step 1: 写集成测试**

沿用 `postgres_personal_apps_test.go` 的连接和租户夹具模式。覆盖：插入、按名称查、列表、轮换、吊销、哈希解析、用量累加与配额、跨组织不可见。

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/store -run PostgresWorkspaceAIKey`

Expected: FAIL（需要 `DATABASE_URL`/集成开关时按现有测试跳过规则记录）。

- [ ] **Step 3: 实现 postgres 方法**

`InsertWorkspaceAIKey` 用 `ON CONFLICT DO NOTHING` + 重新查询处理同名 active；`ResolveWorkspaceAIKeyHash` 调 SQL 函数；`ConsumeWorkspaceAIKeyTokens` 用单条 `UPDATE`，在 `monthly_token_limit > 0` 且累加超限时返回 `store.ErrQuotaExceeded`，并在 `quota_reset_at <= now()` 时先重置。

- [ ] **Step 4: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/store -run PostgresWorkspaceAIKey`

Expected: PASS（集成环境）。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/store/postgres_workspace_ai_keys.go apps/control-plane/internal/store/postgres_workspace_ai_keys_test.go
git commit -m "$(cat <<'EOF'
feat: persist workspace AI keys in postgres

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 4: 工作区 AI 密钥服务

**Files:**
- Create: `apps/control-plane/internal/workspaceai/service.go`
- Test: `apps/control-plane/internal/workspaceai/service_test.go`

**Interfaces:**
- Consumes: Task 1 的 token/sealer；Task 2 的 store；`store.Store.GetWorkspace`。
- Produces:
  - `type KeyStore interface { ... }`（Task 2 方法的子集）
  - `type WorkspaceLookup interface { GetWorkspace(ctx context.Context, orgID, workspaceID string) (domain.Workspace, error) }`
  - `type Service struct { ... }`
  - `func NewService(keys KeyStore, workspaces WorkspaceLookup, sealer *Sealer) *Service`
  - `func (s *Service) EnsureDefault(ctx context.Context, orgID, workspaceID string) (string, error)`
  - `func (s *Service) Create(ctx context.Context, orgID, workspaceID, name string, allowedModels []string, monthlyTokenLimit int64, expiresAt *time.Time) (domain.WorkspaceAIKey, string, error)`
  - `func (s *Service) Rotate(ctx context.Context, orgID, workspaceID, keyID string) (domain.WorkspaceAIKey, string, error)`
  - `func (s *Service) List(ctx context.Context, orgID, workspaceID string) ([]domain.WorkspaceAIKey, error)`
  - `func (s *Service) Revoke(ctx context.Context, orgID, workspaceID, keyID string) error`
  - `func (s *Service) Resolve(ctx context.Context, tokenHash string) (domain.WorkspaceAIKey, error)`
  - `func (s *Service) Consume(ctx context.Context, keyID string, tokens int64) error`

- [ ] **Step 1: 写失败测试**

覆盖：个人工作区首次 `EnsureDefault` 创建 `default` 并返回可解密的明文；再次调用返回同一令牌；团队工作区返回 `workspaceai.ErrNotPersonal`；`Create` 只返回一次明文；`Rotate` 后旧哈希失效；`Revoke` 后 `Resolve` 返回 `store.ErrNotFound`。

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/workspaceai -run Service`

Expected: FAIL，`Service` 未定义。

- [ ] **Step 3: 实现 Service**

`EnsureDefault` 先 `GetWorkspace`，检查 `Kind == domain.WorkspaceKindPersonal` 且 `OwnerUserID != ""`；查找 active `default`，存在则 `Sealer.Open` 返回明文；不存在则生成令牌、`Seal`、`Insert`；遇到 `ErrConflict` 重新查找。`Create`/`Rotate` 使用同样流程。`Resolve` 只按哈希查，不做状态判断（由代理判断）。错误用 `var ErrNotPersonal = errors.New("workspace AI keys require a personal workspace")`。

- [ ] **Step 4: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/workspaceai`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/workspaceai/service.go apps/control-plane/internal/workspaceai/service_test.go
git commit -m "$(cat <<'EOF'
feat: add workspace AI key service

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 5: 网关调用用的短时 JWT

**Files:**
- Modify: `apps/control-plane/internal/auth/auth.go`
- Test: `apps/control-plane/internal/auth/auth_test.go`

**Interfaces:**
- Produces: `func (m *Manager) IssueWorkspaceAI(orgID, userID string, roles []string) (string, time.Time, error)`，有效期 5 分钟，claims 含 `iss=deos-control-plane`、`sub`、`org`、`roles`、`exp`。

- [ ] **Step 1: 写失败测试**

断言签发的令牌可被 `Parse` 解析，`OrgID`/`Subject`/`Roles` 正确，`ExpiresAt` 在 4–6 分钟内，且 `IssueWorkspaceAI` 不设置 `SessionID`。

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/auth -run IssueWorkspaceAI`

Expected: FAIL。

- [ ] **Step 3: 实现方法**

复用 `issue` 的 claim 构造，新增 `const workspaceAITokenTTL = 5 * time.Minute`，不传 audience，`SessionID` 为空。

- [ ] **Step 4: 运行测试确认通过并提交**

Run: `go -C apps/control-plane test ./internal/auth`

```bash
git add apps/control-plane/internal/auth/auth.go apps/control-plane/internal/auth/auth_test.go
git commit -m "$(cat <<'EOF'
feat: issue short-lived workspace AI gateway tokens

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 6: 控制面 AI 代理

**Files:**
- Create: `apps/control-plane/internal/httpapi/ai_proxy.go`
- Test: `apps/control-plane/internal/httpapi/ai_proxy_test.go`

**Interfaces:**
- Consumes: Task 4 `workspaceai.Service`；Task 5 `IssueWorkspaceAI`；现有 `gatewayChatPayload`/`gatewayMessage`（`copilot.go`）；`store.Store`。
- Produces:
  - `func NewAIProxyRouter(logger *slog.Logger, st store.Store, authManager *auth.Manager, keys *workspaceai.Service, internalToken, gatewayURL, defaultModel string) http.Handler`
  - 路由 `POST /ai/v1/chat/completions`、`GET /ai/v1/models`。

- [ ] **Step 1: 写失败测试**

用 `httptest.Server` 冒充网关，内存 store + 服务。覆盖：

- 无 `Authorization` 或格式错误 → 401。
- 吊销/过期/停用 → 401，网关未收到请求。
- 跨组织的密钥哈希不可解析（代理 401）。
- `allowed_models` 不含请求模型 → 403。
- 配额耗尽 → 429，网关未收到请求。
- 正常请求 → 网关收到 `Authorization: Bearer <JWT>`、`X-Deos-App-Id`、`X-Deos-Agent-Id=workspace-ai`，响应原样返回，`tokens_used` 增加。
- 流式 SSE → 客户端收到完整流，usage 被记录。

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/httpapi -run AIProxy`

Expected: FAIL。

- [ ] **Step 3: 实现代理**

流程：

1. 解析 `Bearer`，`workspaceai.HashToken`，`keys.Resolve`。
2. 校验 `status == "active"`、未过期、`tokens_used < monthly_token_limit`（限额为 0 不限）。
3. `store.GetUser(ctx, key.OrgID, key.UserID)`，要求 `Status == "active"` 且 `slices.Contains(user.Permissions, string(domain.PermissionCopilotUse))`。
4. `store.GetWorkspace(ctx, key.OrgID, key.WorkspaceID)`，要求 `OwnerUserID == key.UserID`。
5. 解析请求体，要求 `model` 非空；`allowed_models` 非空时要求包含该模型。
6. 若请求带 `X-Deos-App-Id`，用 `store.GetPersonalApp` 校验属于该工作区；否则不设置。
7. `authManager.IssueWorkspaceAI`，POST 到 `gatewayURL + "/v1/chat/completions"`，透传状态码和响应。
8. 非流式从 JSON `usage.total_tokens` 计数；流式用 `bufio.Scanner` 逐行转发并解析最后一个含 `usage` 的 `data:` 块。
9. `keys.Consume(key.ID, tokens)`；配额错误在请求前返回 429，事后计数失败只记录日志。

`/ai/v1/models` 先执行同样的令牌校验（不含配额消耗），再用 `X-Internal-Token` 调网关 `internal/v1/official/models`，只返回 `enabled && capabilities 含 chat` 的模型；失败时返回 503。

- [ ] **Step 4: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/httpapi -run AIProxy`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/httpapi/ai_proxy.go apps/control-plane/internal/httpapi/ai_proxy_test.go
git commit -m "$(cat <<'EOF'
feat: add OpenAI-compatible workspace AI proxy

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 6b: AI 密钥管理接口

**Files:**
- Create: `apps/control-plane/internal/httpapi/workspace_ai_keys.go`
- Test: `apps/control-plane/internal/httpapi/workspace_ai_keys_test.go`
- Modify: `apps/control-plane/internal/httpapi/router.go`

**Interfaces:**
- Consumes: Task 4 `workspaceai.Service`；`loadOwnedWorkspace` 和 `canManageWorkspaceRuntime`。
- Produces:
  - `GET /v1/orgs/{orgId}/workspaces/{workspaceId}/ai-keys` → `{ items: []WorkspaceAIKey }`（不含 secret）
  - `POST /v1/orgs/{orgId}/workspaces/{workspaceId}/ai-keys` → 201 `{ key, secret }`
  - `POST /v1/orgs/{orgId}/workspaces/{workspaceId}/ai-keys/{keyId}/rotate` → 200 `{ key, secret }`
  - `DELETE /v1/orgs/{orgId}/workspaces/{workspaceId}/ai-keys/{keyId}` → 204

- [ ] **Step 1: 写失败测试**

覆盖：个人工作区所有者可以列表、创建、轮换、删除；创建/轮换响应包含一次性 `secret`，列表不含；非所有者成员和跨组织请求返回 404；团队工作区返回 400；非法名称/限额/过期时间返回 400；吊销后再次删除返回 404。

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/httpapi -run WorkspaceAIKeys`

Expected: FAIL，路由不存在。

- [ ] **Step 3: 实现处理器**

在 `workspace_ai_keys.go` 实现 `listWorkspaceAIKeys`、`createWorkspaceAIKey`、`rotateWorkspaceAIKey`、`revokeWorkspaceAIKey`。统一先 `loadOwnedWorkspace`，再 `canManageWorkspaceRuntime`；不满足时 404。创建请求字段 `name`（必填，≤64 字符）、`allowedModels`（可选，校验 official chat 模型 ID 格式）、`monthlyTokenLimit`（≥0）、`expiresAt`（可空，必须晚于当前时间）。创建、轮换、吊销分别写入 `store.AppendAudit`，动作名 `workspace_ai_key.create`、`.rotate`、`.revoke`，不记录令牌或密文。响应 key 用不带 `SecretCiphertext` 的 JSON 结构。

- [ ] **Step 4: 注册路由**

在 `router.go` 增加四个路由，全部走 `h.requireAuth`。`Handlers` 需要持有 `*workspaceai.Service`；在 `NewHandlers` 增加对应可选字段和 `Option`（例如 `WithWorkspaceAIKeys`），未配置时返回 503 `AI_KEYS_UNAVAILABLE`。

- [ ] **Step 5: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/httpapi -run WorkspaceAIKeys`

Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add apps/control-plane/internal/httpapi/workspace_ai_keys.go apps/control-plane/internal/httpapi/workspace_ai_keys_test.go apps/control-plane/internal/httpapi/router.go apps/control-plane/internal/httpapi/handlers.go
git commit -m "$(cat <<'EOF'
feat: add workspace AI key management endpoints

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 7: 配置与服务启动

**Files:**
- Modify: `apps/control-plane/internal/config/config.go`
- Modify: `apps/control-plane/internal/config/config_test.go`
- Modify: `apps/control-plane/cmd/server/main.go`

**Interfaces:**
- Produces config 字段：`AIProxyAddr`（`AI_PROXY_ADDR`，空表示关闭）、`AIProxyURL`（`AI_PROXY_URL`）、`AIDefaultModel`（`AI_DEFAULT_MODEL`，可空）、`WorkspaceAIKeyMasterKey`（`WORKSPACE_AI_KEY_MASTER_KEY`）。
- 启动规则：`AIProxyAddr` 非空时，`AIProxyURL` 和 `WorkspaceAIKeyMasterKey` 必填；`WorkspaceAIKeyMasterKey` 必须是 base64 编码的 32 字节。

- [ ] **Step 1: 写配置测试**

覆盖：默认值（全空）；只设 `AI_PROXY_ADDR` 报错；主密钥长度不对报错；`AI_PROXY_URL` 不是 `http://<IPv4>:<port>/ai/v1` 形式报错；完整配置解析成功。

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/config -run AIProxy`

Expected: FAIL。

- [ ] **Step 3: 实现配置和启动**

在 `Load` 读取四个变量并校验。在 `cmd/server/main.go`：构造 `workspaceai.NewSealer(cfg.WorkspaceAIKeyMasterKey)` 和 `workspaceai.NewService(st, st, sealer)`；把服务通过 `httpapi.WithWorkspaceAIKeys(keys)` 传给管理端路由；给 `workspace.Reconciler` 和 `programapp.Service` 注入服务和 AI 代理配置；当 `AIProxyAddr` 非空时启动第二个 `http.Server`（独立 mux，`ReadHeaderTimeout: 5s`、`WriteTimeout: 0` 以支持流式），日志字段 `addr`；关闭时与主 server 一起 `Shutdown`。

- [ ] **Step 4: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/config`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/config/config.go apps/control-plane/internal/config/config_test.go apps/control-plane/cmd/server/main.go
git commit -m "$(cat <<'EOF'
feat: wire the workspace AI proxy listener

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 8: 工作区容器注入 AI 环境

**Files:**
- Modify: `apps/control-plane/internal/workspace/reconcile.go`
- Modify: `apps/control-plane/internal/workspace/reconcile_test.go`
- Modify: `apps/control-plane/cmd/server/main.go`（给 Reconciler 注入服务和配置）

**Interfaces:**
- Consumes: `workspaceai.Service.EnsureDefault(ctx, orgID, workspaceID)`。
- Produces:
  - `type AIKeyProvider interface { EnsureDefault(ctx context.Context, orgID, workspaceID string) (string, error) }`
  - `Reconciler` 新增字段 `AIKeys AIKeyProvider`、`AIProxyURL string`、`AIDefaultModel string`。
  - `buildSpec` 接受 `aiEnv map[string]string`，写入 `spec.Env`。

- [ ] **Step 1: 写失败测试**

覆盖：个人工作区在 `AIProxyURL` 和 `AIKeys` 配置后启动，`spec.Env` 包含 `DEOS_AI_BASE_URL`、`DEOS_AI_API_KEY`、`DEOS_AI_MODEL`；团队工作区不注入；`AIProxyURL` 为空不注入；隔离网络白名单不含 AI 代理时不注入；`EnsureDefault` 失败时工作区仍启动且不注入。

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/workspace -run AIEnv`

Expected: FAIL。

- [ ] **Step 3: 实现注入**

在 `Reconcile` 中，`buildSpec` 之前调用 `r.aiEnv(ctx, current, profile)`；`aiEnv` 检查个人工作区、`AIProxyURL`、隔离网络白名单（新增 `networkAllows(policy, proxyURL)`，解析 `AIProxyURL` 的 host/port，匹配 `Egress` 的 CIDR/port），再调用 `AIKeys.EnsureDefault`。`buildSpec` 把 `aiEnv` 复制到 `spec.Env`（保留注册者已有的 env 字段，目前没有）。日志只记录失败原因，不记录令牌。

- [ ] **Step 4: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/workspace`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/workspace/reconcile.go apps/control-plane/internal/workspace/reconcile_test.go apps/control-plane/cmd/server/main.go
git commit -m "$(cat <<'EOF'
feat: inject workspace AI credentials into containers

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 9: node-agent 程序 AI 出口与能力位

**Files:**
- Modify: `apps/node-agent/internal/config/config.go`
- Modify: `apps/node-agent/internal/runtime/manager.go`
- Modify: `apps/node-agent/internal/runtime/spec.go`
- Modify: `apps/node-agent/internal/runtime/program_security_test.go`
- Modify: `apps/node-agent/internal/runtime/manager_test.go`
- Modify: `apps/control-plane/internal/nodeagent/client.go`（`NodeInfo.ProgramAIEgress`）

**Interfaces:**
- Config：`ProgramAIEgress string`（`PROGRAM_AI_EGRESS`，格式 `<IPv4>/32:<port>`）。
- `runtime.Options` 新增 `ProgramAIEgress *EgressRule`。
- `NodeInfo` 新增 `programAIEgress` bool。

- [ ] **Step 1: 写失败测试**

覆盖：配置解析 `10.70.0.10/32:8090` 得到 `EgressRule{CIDR:"10.70.0.10/32", Protocol:"tcp", Ports:[8090]}`；非法格式报错；`isolated-program` 零出网仍通过；与配置完全一致的单一出网通过；`/24`、多端口、不同 IP、`any` 仍失败；未配置时任何出网失败；`NodeInfo.ProgramAIEgress` 在 nerdctl + 配置时 true。

- [ ] **Step 2: 运行测试确认失败**

Run（Linux）：`go -C apps/node-agent test ./internal/runtime ./internal/config`

Expected: FAIL。

- [ ] **Step 3: 实现**

把 `validateSpec(spec)` 改为 `validateSpec(spec Spec, programEgress *EgressRule)`，更新两个调用点；新增 `programEgressAllowed(policy *NetworkPolicy, allowed *EgressRule) bool`。配置解析校验 IPv4 `/32` 和单个端口。`Options` 传递到 manager，`NodeInfo` 设置能力位。控制面 `NodeInfo` 增加同名字段。

- [ ] **Step 4: 运行测试确认通过**

Run（Linux）：`go -C apps/node-agent test ./internal/runtime ./internal/config`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/node-agent/internal/config/config.go apps/node-agent/internal/runtime/manager.go apps/node-agent/internal/runtime/spec.go apps/node-agent/internal/runtime/program_security_test.go apps/node-agent/internal/runtime/manager_test.go apps/control-plane/internal/nodeagent/client.go
git commit -m "$(cat <<'EOF'
feat: allow a single configured AI egress for program containers

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 10: 程序容器注入 AI 环境与出口

**Files:**
- Modify: `apps/control-plane/internal/programapp/runtime.go`
- Modify: `apps/control-plane/internal/programapp/runtime_test.go`
- Modify: `apps/control-plane/internal/nodeagent/client.go`（能力检查方法）
- Modify: `apps/control-plane/cmd/server/main.go`（给程序服务注入服务和配置）

**Interfaces:**
- Consumes: `workspaceai.Service.EnsureDefault`、`AIProxyURL`、`AIDefaultModel`、节点 `ProgramAIEgress`。
- Produces:
  - `programapp.Service` 新增字段 `AIKeys AIKeyProvider`、`AIProxyURL`、`AIDefaultModel`。
  - `nodeagent.Runtime` 新增 `RequireProgramAIEgress(ctx) error`（或复用 `GetNode` 检查）。
  - `workload(ctx, p, ...)` 注入 `DEOS_AI_*`、`DEOS_PROGRAM_ID`，并在 `AIProxyURL` 可解析时追加 `Egress` 规则。

- [ ] **Step 1: 写失败测试**

覆盖：节点能力为真且配置完整时，程序 `Env` 包含四个变量，`NetworkPolicy.Egress` 只有一条精确规则；节点能力为假时无 AI 环境且仍是零出网；`EnsureDefault` 失败时无 AI 环境但程序仍可启动；预览和正式版都注入；节点配置的 `PROGRAM_AI_EGRESS` 与控制面推导的规则不一致时启动失败并给出可诊断错误；`sameProgramWorkload` 不因 AI 环境变化而直接返回 `ErrInvalid`（凭据版本变化走停止重启）。

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/programapp -run AI`

Expected: FAIL。

- [ ] **Step 3: 实现**

`start` 先检查 `s.client.RequireProgramAIEgress(ctx)`；能力不足时记录一次日志并跳过 AI 注入。能力具备且配置完整时 `EnsureDefault`，把 env 和 egress 写入 `workload`。`sameProgramWorkload` 忽略 `DEOS_AI_*` 和 `DEOS_PROGRAM_ID`；新增 `programAICredentialChanged(current, requested)` 判断 `DEOS_AI_API_KEY` 不同，`ensureWorkload` 在仅凭据变化时停止并重建（保留同一 ID、source 和 data），其他 spec 变化仍返回 `ErrInvalid`。

- [ ] **Step 4: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/programapp`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/programapp/runtime.go apps/control-plane/internal/programapp/runtime_test.go apps/control-plane/internal/nodeagent/client.go apps/control-plane/cmd/server/main.go
git commit -m "$(cat <<'EOF'
feat: give personal programs the workspace AI endpoint

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 11: 生成契约与启动检查

**Files:**
- Modify: `apps/control-plane/internal/cloudagent/dialog/personal_program.go`
- Test: `apps/control-plane/internal/cloudagent/dialog/personal_program_test.go`

**Interfaces:**
- Consumes: Task 10 注入的 `DEOS_AI_*` 和 `DEOS_PROGRAM_ID`。
- Produces: 构建提示明确允许且只允许访问平台 AI 接口，要求从环境变量读取、只从后端调用、使用 `X-Deos-App-Id`、错误提示不泄露密钥。

- [ ] **Step 1: 写失败测试**

断言 `personalProgramPrompt(nil)` 包含 `DEOS_AI_BASE_URL`、`DEOS_AI_API_KEY`、`DEOS_AI_MODEL`、`DEOS_PROGRAM_ID`、`/ai/v1/models` 和「禁止访问其他外部网络」；不再包含无条件「禁止程序联网」。

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/cloudagent/dialog -run PersonalProgramPrompt`

Expected: FAIL。

- [ ] **Step 3: 修改提示**

把「禁止第三方依赖、程序联网、外部资源」改为「只允许 Python 3 标准库和平台 AI 接口；禁止其他外部网络和资源」。加入 AI 使用约束（见设计文档第 4 节）。说明环境变量缺失时不要伪造 AI 功能，提示用户部署未开启。

- [ ] **Step 4: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/cloudagent/dialog`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/cloudagent/dialog/personal_program.go apps/control-plane/internal/cloudagent/dialog/personal_program_test.go
git commit -m "$(cat <<'EOF'
feat: teach the program builder to use platform AI

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 12: 门户 API 客户端

**Files:**
- Modify: `apps/shell/src/api/client.ts`
- Test: `apps/shell/src/api/client.test.ts`（若不存在则新建）

**Interfaces:**
- Produces:
  - `export type ApiWorkspaceAIKey = { id, workspaceId, name, prefix, allowedModels, monthlyTokenLimit, tokensUsed, quotaResetAt, expiresAt, status, lastUsedAt, createdAt }`
  - `api.listWorkspaceAIKeys(token, orgId, workspaceId, signal?)`
  - `api.createWorkspaceAIKey(token, orgId, workspaceId, input)`
  - `api.rotateWorkspaceAIKey(token, orgId, workspaceId, keyId)`
  - `api.revokeWorkspaceAIKey(token, orgId, workspaceId, keyId)`
  - 创建/轮换响应包含 `secret` 字段，只在本次响应返回。

- [ ] **Step 1: 写失败测试**

用现有 `request` mock 风格，断言路径、方法、鉴权头和 body；断言 `secret` 字段被透传。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test --workspace @deos/shell -- --run src/api/client.test.ts`

Expected: FAIL。

- [ ] **Step 3: 实现类型和方法**

路径：`/v1/orgs/{orgId}/workspaces/{workspaceId}/ai-keys`，创建 `POST`，轮换 `POST .../{keyId}/rotate`，删除 `DELETE .../{keyId}`，列表 `GET`。类型放在现有 `ApiWorkspace*` 类型附近。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test --workspace @deos/shell -- --run src/api/client.test.ts`

Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/shell/src/api/client.ts apps/shell/src/api/client.test.ts
git commit -m "$(cat <<'EOF'
feat: add workspace AI key API client

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 13: 门户「API 密钥」页面与路由

**Files:**
- Create: `apps/shell/src/portal/ConsoleApiKeys.tsx`
- Create: `apps/shell/src/portal/console-api-keys.css`
- Test: `apps/shell/src/portal/ConsoleApiKeys.test.tsx`
- Modify: `apps/shell/src/portal/PortalConsole.tsx`

**Interfaces:**
- Consumes: Task 12 的 `api.*WorkspaceAIKey*`；`listWorkspaces` 找到个人工作区。
- Produces: 路由 `/console/api-keys`，导航组 `workspace`，标签「API 密钥」。

- [ ] **Step 1: 写失败测试**

用 mock fetch 覆盖：加载个人工作区后列出密钥（名称、前缀、已用、限额、状态、过期时间）；空状态；创建后展示一次完整密钥并提示保存；轮换后展示新密钥；删除需要确认；跨组织不出现其他密钥。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test --workspace @deos/shell -- --run src/portal/ConsoleApiKeys.test.tsx`

Expected: FAIL。

- [ ] **Step 3: 实现页面**

页面结构参考现有 `ConsoleUsage`/`PortalConsole` 的表格和空状态样式。个人工作区通过 `api.listWorkspaces` 选择 `kind === 'personal'` 的第一项；没有个人工作区时显示提示。创建表单字段：名称、模型范围（多选，来自现有 `api.listOfficialModels`，留空表示全部）、月限额、有效期。密钥明文展示一次，使用可复制的只读输入框。

- [ ] **Step 4: 注册路由和导航**

在 `PortalConsole.tsx` 的 `consoleTabs` 增加：

```ts
{ path: '/console/api-keys', label: 'API 密钥', title: 'API 密钥', icon: KeyRound, group: 'workspace' }
```

在内容渲染处加 `pathname === '/console/api-keys'` 分支。

- [ ] **Step 5: 工作区设置显示 AI 接入状态**

在 `apps/shell/src/shell/SystemSettings.tsx` 的容器页增加一小块：调用 `api.listWorkspaceAIKeys`，显示 default 密钥的前缀和状态，并提供「管理密钥」链接到 `/console/api-keys`；接口返回 503 `AI_KEYS_UNAVAILABLE` 时显示「部署未开启 AI 接入」。补充对应单测。

- [ ] **Step 6: 运行测试确认通过**

Run: `npm test --workspace @deos/shell -- --run src/portal/ConsoleApiKeys.test.tsx src/shell/SystemSettings.test.tsx`

Expected: PASS。

- [ ] **Step 7: 提交**

```bash
git add apps/shell/src/portal/ConsoleApiKeys.tsx apps/shell/src/portal/ConsoleApiKeys.test.tsx apps/shell/src/portal/console-api-keys.css apps/shell/src/portal/PortalConsole.tsx apps/shell/src/shell/SystemSettings.tsx apps/shell/src/shell/SystemSettings.test.tsx
git commit -m "$(cat <<'EOF'
feat: add the workspace API key page

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 14: OpenAPI 与文档

**Files:**
- Modify: `packages/contracts/openapi/control-plane.v1.yaml`
- Modify: `docs/qiyao-model-settings.md`
- Modify: `docs/qiyao-xunxing-personal-apps.md`
- Modify: `docs/development.md`

**Interfaces:**
- Produces: `/v1/orgs/{orgId}/workspaces/{workspaceId}/ai-keys` 的 GET/POST、`/{keyId}/rotate` 的 POST、`/{keyId}` 的 DELETE；`/ai/v1/chat/completions` 和 `/ai/v1/models` 记录在模型文档。

- [ ] **Step 1: 更新 OpenAPI**

为四个管理端路径添加 schema：`WorkspaceAIKey`（不含 secret）、`WorkspaceAIKeySecret`（含 `secret`）、创建请求（`name`、`allowedModels`、`monthlyTokenLimit`、`expiresAt`）。错误码包含 401/403/404/409/429。

- [ ] **Step 2: 更新文档**

- 模型配置文档：说明工作区 AI 令牌、代理地址、`DEOS_AI_*`、BYOK 留到阶段 2。
- 个人应用文档：说明生成应用如何使用 AI、只从后端调用、不能访问其他外网。
- 任务索引：加入本计划和设计文档。

- [ ] **Step 3: 运行契约与文档检查**

Run: `npm run test:contracts && npm run check:docs`

Expected: PASS。

- [ ] **Step 4: 提交**

```bash
git add packages/contracts/openapi/control-plane.v1.yaml docs/qiyao-model-settings.md docs/qiyao-xunxing-personal-apps.md docs/development.md docs/superpowers/plans/2026-12-07-workspace-ai-access-phase1.md docs/superpowers/specs/2026-12-07-workspace-ai-access-design.md
git commit -m "$(cat <<'EOF'
docs: document workspace AI access and keys

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

### Task 15: 真实工作区 AI 应用验收

**Files:**
- Modify: `tests/formal-workspace/access-and-program-switch.test.mjs` 或新建 `tests/formal-workspace/workspace-ai.test.mjs`
- Modify: `deploy/local/compose-qiyao-programs.yaml`（如需要，加入 `AI_PROXY_URL` 和节点 `PROGRAM_AI_EGRESS` 的本地值）

**Interfaces:**
- Consumes: Task 7 的独立监听、Task 9 的节点出口、Task 10 的程序注入。
- Produces: 一个在真实 Linux 工作区跑通的验收：程序容器能看到 `DEOS_AI_*`，能调用 `/ai/v1/models`，并且只能访问该地址。

- [ ] **Step 1: 写验收步骤**

在真实工作区里启动一个个人程序，检查：

- 容器 `Env` 含 `DEOS_AI_BASE_URL`、`DEOS_AI_API_KEY`、`DEOS_AI_MODEL`、`DEOS_PROGRAM_ID`。
- 从程序容器访问 `DEOS_AI_BASE_URL + "/models"` 返回 200。
- 访问其他外部地址失败（超时或拒绝）。
- 程序首页和健康检查通过。
- 吊销密钥后再次调用返回 401。

- [ ] **Step 2: 运行本地整版**

Run: `npm run compose:full`，再按现有真实工作区脚本执行验收。

Expected: 上述检查全部通过；没有本地 Linux 环境时记录为待验，并注明环境要求。

- [ ] **Step 3: 记录验收**

在 `docs/runbooks/linux-workspace-local-acceptance.md` 增加日期、提交、环境、通过项和待验项。

- [ ] **Step 4: 提交**

```bash
git add tests/formal-workspace/workspace-ai.test.mjs deploy/local/compose-qiyao-programs.yaml docs/runbooks/linux-workspace-local-acceptance.md
git commit -m "$(cat <<'EOF'
test: verify workspace AI access in a real program container

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>
EOF
)"
```

---

## 完成检查

- [ ] `go -C apps/control-plane test ./internal/workspaceai ./internal/store ./internal/auth ./internal/httpapi ./internal/workspace ./internal/programapp ./internal/config ./internal/cloudagent/dialog`
- [ ] `go -C apps/node-agent test ./...`（Linux）
- [ ] `npm test --workspace @deos/shell`
- [ ] `npm run typecheck && npm run lint`
- [ ] `npm run test:contracts && npm run test:contracts:compatibility`
- [ ] `npm run check:docs`
- [ ] 有环境时完成 Task 15 的真实工作区验收
