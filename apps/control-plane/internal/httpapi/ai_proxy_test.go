package httpapi

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/workspaceai"
)

const (
	aiProxyTestOrg     = demoOrgID
	aiProxyTestUser    = "00000000-0000-0000-0000-000000000002"
	aiProxyOtherOrg    = "00000000-0000-0000-0000-000000000010"
	aiProxyOtherUser   = "00000000-0000-0000-0000-000000000011"
	aiProxyViewerUser  = "00000000-0000-0000-0000-000000000003"
	aiProxyDefaultChat = "default-chat-model"
)

var aiProxyTestMasterKey = base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdef"))

const aiProxyTestCatalog = `{"models":[
	{"id":"default-chat-model","displayName":"Default Chat","enabled":true,"default":true,"capabilities":["chat"],"prices":[{"capability":"chat","unit":"token","pointsMicros":10}]},
	{"id":"other-chat-model","displayName":"Other Chat","enabled":true,"capabilities":["chat"],"prices":[{"capability":"chat","unit":"token","pointsMicros":0}]},
	{"id":"disabled-chat","displayName":"Disabled Chat","enabled":false,"capabilities":["chat"],"prices":[{"capability":"chat","unit":"token","pointsMicros":10}]},
	{"id":"unpriced-chat","displayName":"Unpriced Chat","enabled":true,"capabilities":["chat"],"prices":[]},
	{"id":"legacy-adapter-chat","displayName":"Legacy Adapter","enabled":true,"capabilities":["chat","tools"],"prices":[{"capability":"tools","unit":"call","pointsMicros":10}]},
	{"id":"image-model","displayName":"Image","enabled":true,"capabilities":["image_generation"],"prices":[{"capability":"image_generation","unit":"image","pointsMicros":10}]}
]}`

// aiProxyCall 记录代理发往网关的一次请求，用于断言转发头和请求体。
type aiProxyCall struct {
	Method        string
	Path          string
	Authorization string
	InternalToken string
	TenantID      string
	SubjectID     string
	AppID         string
	AgentID       string
	Cookie        string
	Body          []byte
}

// aiProxyGateway 冒充 AI 网关：记录请求，并按测试需要返回 JSON 或 SSE。
type aiProxyGateway struct {
	mu     sync.Mutex
	calls  []aiProxyCall
	chat   http.HandlerFunc
	models http.HandlerFunc
}

func (g *aiProxyGateway) serve(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	g.mu.Lock()
	g.calls = append(g.calls, aiProxyCall{
		Method:        r.Method,
		Path:          r.URL.Path,
		Authorization: r.Header.Get("Authorization"),
		InternalToken: r.Header.Get("X-Internal-Token"),
		TenantID:      r.Header.Get("X-Tenant-ID"),
		SubjectID:     r.Header.Get("X-Subject-ID"),
		AppID:         r.Header.Get("X-Deos-App-Id"),
		AgentID:       r.Header.Get("X-Deos-Agent-Id"),
		Cookie:        r.Header.Get("Cookie"),
		Body:          body,
	})
	handler := g.chat
	if r.URL.Path == "/"+officialModelsPath {
		handler = g.models
	}
	g.mu.Unlock()

	switch {
	case handler != nil:
		handler(w, r)
	case r.URL.Path == "/"+officialModelsPath:
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, aiProxyTestCatalog)
	default:
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"id":"chatcmpl-1","object":"chat.completion","usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}`)
	}
}

func (g *aiProxyGateway) setChat(handler http.HandlerFunc) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.chat = handler
}

func (g *aiProxyGateway) setModels(handler http.HandlerFunc) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.models = handler
}

func (g *aiProxyGateway) count() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.calls)
}

// countPath returns how many recorded gateway calls targeted one path.
func (g *aiProxyGateway) countPath(path string) int {
	g.mu.Lock()
	defer g.mu.Unlock()
	count := 0
	for _, call := range g.calls {
		if call.Path == path {
			count++
		}
	}
	return count
}

func (g *aiProxyGateway) last(t *testing.T) aiProxyCall {
	t.Helper()
	g.mu.Lock()
	defer g.mu.Unlock()
	if len(g.calls) == 0 {
		t.Fatal("gateway received no requests")
	}
	return g.calls[len(g.calls)-1]
}

type aiProxyHarness struct {
	router       http.Handler
	memory       *store.Memory
	keys         *workspaceai.Service
	sealer       *workspaceai.Sealer
	manager      *auth.Manager
	gateway      *aiProxyGateway
	gatewaySrv   *httptest.Server
	orgID        string
	userID       string
	workspaceID  string
	appID        string
	defaultModel string
	keySeq       int
}

func newAIProxyHarness(t *testing.T) *aiProxyHarness {
	t.Helper()
	return newAIProxyHarnessWithDefaultModel(t, aiProxyDefaultChat)
}

func newAIProxyHarnessWithDefaultModel(t *testing.T, defaultModel string) *aiProxyHarness {
	t.Helper()
	memory := store.NewMemory()
	ctx := context.Background()
	workspace, _, err := memory.EnsurePersonalWorkspace(ctx, aiProxyTestOrg, aiProxyTestUser, "interactive-default")
	if err != nil {
		t.Fatalf("ensure personal workspace: %v", err)
	}
	app, err := memory.CreatePersonalApp(ctx, aiProxyTestOrg, aiProxyTestUser, "trace-ai-proxy", domain.PersonalAppInput{
		WorkspaceID: workspace.ID,
		Name:        "AI Test App",
		Description: "proxy test app",
	})
	if err != nil {
		t.Fatalf("create personal app: %v", err)
	}
	sealer, err := workspaceai.NewSealer(aiProxyTestMasterKey)
	if err != nil {
		t.Fatalf("new sealer: %v", err)
	}
	keys := workspaceai.NewService(memory, memory, sealer)
	gateway := &aiProxyGateway{}
	server := httptest.NewServer(http.HandlerFunc(gateway.serve))
	t.Cleanup(server.Close)
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewAIProxyRouter(
		slog.New(slog.NewTextHandler(io.Discard, nil)),
		memory, manager, keys, internalToken, server.URL, defaultModel,
	)
	return &aiProxyHarness{
		router:       router,
		memory:       memory,
		keys:         keys,
		sealer:       sealer,
		manager:      manager,
		gateway:      gateway,
		gatewaySrv:   server,
		orgID:        aiProxyTestOrg,
		userID:       aiProxyTestUser,
		workspaceID:  workspace.ID,
		appID:        app.ID,
		defaultModel: defaultModel,
	}
}

func (h *aiProxyHarness) createKey(t *testing.T, allowed []string, limit int64, expiresAt *time.Time) (domain.WorkspaceAIKey, string) {
	t.Helper()
	h.keySeq++
	key, secret, err := h.keys.Create(
		context.Background(), h.orgID, h.workspaceID, fmt.Sprintf("key-%d", h.keySeq), allowed, limit, expiresAt,
	)
	if err != nil {
		t.Fatalf("create key: %v", err)
	}
	return key, secret
}

func (h *aiProxyHarness) insertKeyWithStatus(t *testing.T, status string) (domain.WorkspaceAIKey, string) {
	t.Helper()
	plaintext, hash, prefix, err := workspaceai.GenerateToken()
	if err != nil {
		t.Fatalf("generate token: %v", err)
	}
	ciphertext, err := h.sealer.Seal(plaintext)
	if err != nil {
		t.Fatalf("seal token: %v", err)
	}
	h.keySeq++
	key, err := h.memory.InsertWorkspaceAIKey(context.Background(), domain.WorkspaceAIKey{
		OrgID:            h.orgID,
		UserID:           h.userID,
		WorkspaceID:      h.workspaceID,
		Name:             fmt.Sprintf("status-%d", h.keySeq),
		Prefix:           prefix,
		TokenHash:        hash,
		SecretCiphertext: ciphertext,
		Status:           status,
	})
	if err != nil {
		t.Fatalf("insert key: %v", err)
	}
	return key, plaintext
}

func (h *aiProxyHarness) insertKey(
	t *testing.T,
	name string,
	limit, tokensUsed int64,
	quotaResetAt *time.Time,
) (domain.WorkspaceAIKey, string) {
	t.Helper()
	plaintext, hash, prefix, err := workspaceai.GenerateToken()
	if err != nil {
		t.Fatalf("generate token: %v", err)
	}
	ciphertext, err := h.sealer.Seal(plaintext)
	if err != nil {
		t.Fatalf("seal token: %v", err)
	}
	key, err := h.memory.InsertWorkspaceAIKey(context.Background(), domain.WorkspaceAIKey{
		OrgID:             h.orgID,
		UserID:            h.userID,
		WorkspaceID:       h.workspaceID,
		Name:              name,
		Prefix:            prefix,
		TokenHash:         hash,
		SecretCiphertext:  ciphertext,
		MonthlyTokenLimit: limit,
		TokensUsed:        tokensUsed,
		QuotaResetAt:      quotaResetAt,
	})
	if err != nil {
		t.Fatalf("insert key: %v", err)
	}
	return key, plaintext
}

func (h *aiProxyHarness) tokensUsed(t *testing.T, keyID string) int64 {
	t.Helper()
	key, err := h.memory.GetWorkspaceAIKey(context.Background(), h.orgID, h.workspaceID, keyID)
	if err != nil {
		t.Fatalf("get key: %v", err)
	}
	return key.TokensUsed
}

func (h *aiProxyHarness) do(t *testing.T, method, path, authHeader, appID string, body []byte) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, bytes.NewReader(body))
	if len(body) > 0 {
		req.Header.Set("Content-Type", "application/json")
	}
	if authHeader != "" {
		req.Header.Set("Authorization", authHeader)
	}
	if appID != "" {
		req.Header.Set("X-Deos-App-Id", appID)
	}
	recorder := httptest.NewRecorder()
	h.router.ServeHTTP(recorder, req)
	return recorder
}

func (h *aiProxyHarness) chat(t *testing.T, token string, appID string, payload map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal payload: %v", err)
	}
	return h.do(t, http.MethodPost, "/ai/v1/chat/completions", "Bearer "+token, appID, body)
}

func assertAIProxyError(t *testing.T, recorder *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	if recorder.Code != status {
		t.Fatalf("status = %d, want %d: %s", recorder.Code, status, recorder.Body.String())
	}
	var envelope struct {
		Error struct {
			Message string `json:"message"`
			Type    string `json:"type"`
			Code    string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode error envelope: %v: %s", err, recorder.Body.String())
	}
	if envelope.Error.Message == "" {
		t.Fatalf("error envelope missing message: %s", recorder.Body.String())
	}
	if code != "" && envelope.Error.Code != code {
		t.Fatalf("error code = %q, want %q: %s", envelope.Error.Code, code, recorder.Body.String())
	}
}

func TestAIProxyRejectsMissingOrMalformedAuthorization(t *testing.T) {
	cases := []struct {
		name   string
		header string
	}{
		{name: "missing", header: ""},
		{name: "wrong scheme", header: "Basic abc"},
		{name: "empty bearer", header: "Bearer "},
		{name: "unknown token", header: "Bearer dwk_unknown_token_value"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := newAIProxyHarness(t)
			recorder := h.do(t, http.MethodPost, "/ai/v1/chat/completions", tc.header, "", []byte(`{"model":"default-chat-model","messages":[]}`))
			assertAIProxyError(t, recorder, http.StatusUnauthorized, "invalid_api_key")

			models := h.do(t, http.MethodGet, "/ai/v1/models", tc.header, "", nil)
			assertAIProxyError(t, models, http.StatusUnauthorized, "invalid_api_key")

			if h.gateway.count() != 0 {
				t.Fatalf("gateway was called %d times for rejected credentials", h.gateway.count())
			}
		})
	}
}

func TestAIProxyRejectsInactiveKey(t *testing.T) {
	t.Run("revoked", func(t *testing.T) {
		h := newAIProxyHarness(t)
		key, secret := h.createKey(t, nil, 0, nil)
		if err := h.keys.Revoke(context.Background(), h.orgID, h.workspaceID, key.ID); err != nil {
			t.Fatalf("revoke key: %v", err)
		}
		recorder := h.chat(t, secret, "", map[string]any{"model": aiProxyDefaultChat})
		assertAIProxyError(t, recorder, http.StatusUnauthorized, "invalid_api_key")
		if h.gateway.count() != 0 {
			t.Fatalf("gateway was called for a revoked key")
		}
	})

	t.Run("expired", func(t *testing.T) {
		h := newAIProxyHarness(t)
		expired := time.Now().UTC().Add(-time.Hour)
		_, secret := h.createKey(t, nil, 0, &expired)
		recorder := h.chat(t, secret, "", map[string]any{"model": aiProxyDefaultChat})
		assertAIProxyError(t, recorder, http.StatusUnauthorized, "invalid_api_key")
		if h.gateway.count() != 0 {
			t.Fatalf("gateway was called for an expired key")
		}
	})

	t.Run("disabled", func(t *testing.T) {
		h := newAIProxyHarness(t)
		_, secret := h.insertKeyWithStatus(t, "disabled")
		recorder := h.chat(t, secret, "", map[string]any{"model": aiProxyDefaultChat})
		assertAIProxyError(t, recorder, http.StatusUnauthorized, "invalid_api_key")
		if h.gateway.count() != 0 {
			t.Fatalf("gateway was called for a disabled key")
		}
	})

	t.Run("account inactive", func(t *testing.T) {
		h := newAIProxyHarness(t)
		_, secret := h.createKey(t, nil, 0, nil)
		disabled := "disabled"
		if _, err := h.memory.UpdateMember(
			context.Background(), h.orgID, aiProxyViewerUser, "trace-disable", h.userID,
			domain.MemberUpdate{Status: &disabled},
		); err != nil {
			t.Fatalf("disable account: %v", err)
		}
		recorder := h.chat(t, secret, "", map[string]any{"model": aiProxyDefaultChat})
		assertAIProxyError(t, recorder, http.StatusUnauthorized, "account_inactive")
		if h.gateway.count() != 0 {
			t.Fatalf("gateway was called for an inactive account")
		}
	})
}

func TestAIProxyRejectsMissingCopilotPermission(t *testing.T) {
	ctx := context.Background()
	h := newAIProxyHarness(t)
	workspace, _, err := h.memory.EnsurePersonalWorkspace(ctx, h.orgID, aiProxyViewerUser, "interactive-default")
	if err != nil {
		t.Fatalf("ensure viewer workspace: %v", err)
	}
	_, secret, err := h.keys.Create(ctx, h.orgID, workspace.ID, "viewer-key", nil, 0, nil)
	if err != nil {
		t.Fatalf("create viewer key: %v", err)
	}
	// auditor 角色没有 copilot.use 权限，且不是租户所有者。
	roles := []domain.RoleAssignment{{RoleID: "auditor"}}
	if _, err := h.memory.UpdateMember(
		ctx, h.orgID, h.userID, "trace-role", aiProxyViewerUser,
		domain.MemberUpdate{Roles: &roles},
	); err != nil {
		t.Fatalf("change roles: %v", err)
	}
	recorder := h.chat(t, secret, "", map[string]any{"model": aiProxyDefaultChat})
	assertAIProxyError(t, recorder, http.StatusForbidden, "permission_denied")
	if h.gateway.count() != 0 {
		t.Fatalf("gateway was called without copilot.use")
	}
}

func TestAIProxyRejectsWorkspaceOutsideKeyScope(t *testing.T) {
	ctx := context.Background()

	t.Run("foreign organization workspace", func(t *testing.T) {
		h := newAIProxyHarness(t)
		foreign, _, err := h.memory.EnsurePersonalWorkspace(ctx, aiProxyOtherOrg, aiProxyOtherUser, "interactive-default")
		if err != nil {
			t.Fatalf("ensure foreign workspace: %v", err)
		}
		plaintext, hash, prefix, err := workspaceai.GenerateToken()
		if err != nil {
			t.Fatalf("generate token: %v", err)
		}
		ciphertext, err := h.sealer.Seal(plaintext)
		if err != nil {
			t.Fatalf("seal token: %v", err)
		}
		if _, err := h.memory.InsertWorkspaceAIKey(ctx, domain.WorkspaceAIKey{
			OrgID: h.orgID, UserID: h.userID, WorkspaceID: foreign.ID, Name: "foreign-workspace",
			Prefix: prefix, TokenHash: hash, SecretCiphertext: ciphertext,
		}); err != nil {
			t.Fatalf("insert key: %v", err)
		}
		recorder := h.chat(t, plaintext, "", map[string]any{"model": aiProxyDefaultChat})
		assertAIProxyError(t, recorder, http.StatusNotFound, "workspace_not_found")
		if h.gateway.count() != 0 {
			t.Fatalf("gateway was called for a foreign workspace")
		}
	})

	t.Run("workspace owned by another user", func(t *testing.T) {
		h := newAIProxyHarness(t)
		other, _, err := h.memory.EnsurePersonalWorkspace(ctx, h.orgID, aiProxyViewerUser, "interactive-default")
		if err != nil {
			t.Fatalf("ensure other workspace: %v", err)
		}
		plaintext, hash, prefix, err := workspaceai.GenerateToken()
		if err != nil {
			t.Fatalf("generate token: %v", err)
		}
		ciphertext, err := h.sealer.Seal(plaintext)
		if err != nil {
			t.Fatalf("seal token: %v", err)
		}
		if _, err := h.memory.InsertWorkspaceAIKey(ctx, domain.WorkspaceAIKey{
			OrgID: h.orgID, UserID: h.userID, WorkspaceID: other.ID, Name: "other-owner-workspace",
			Prefix: prefix, TokenHash: hash, SecretCiphertext: ciphertext,
		}); err != nil {
			t.Fatalf("insert key: %v", err)
		}
		recorder := h.chat(t, plaintext, "", map[string]any{"model": aiProxyDefaultChat})
		assertAIProxyError(t, recorder, http.StatusNotFound, "workspace_not_found")
		if h.gateway.count() != 0 {
			t.Fatalf("gateway was called for a workspace owned by another user")
		}
	})
}

func TestAIProxyRejectsModelOutsideAllowedModels(t *testing.T) {
	h := newAIProxyHarness(t)
	_, secret := h.createKey(t, []string{"other-chat-model"}, 0, nil)
	recorder := h.chat(t, secret, "", map[string]any{"model": aiProxyDefaultChat})
	assertAIProxyError(t, recorder, http.StatusForbidden, "model_not_allowed")
	if calls := h.gateway.countPath("/v1/chat/completions"); calls != 0 {
		t.Fatalf("gateway chat was called %d times for a disallowed model", calls)
	}
}

func TestAIProxyRejectsModelsOutsidePublishedCatalog(t *testing.T) {
	// 已启用但未计价、已停用、legacy/adapter 以及不存在的模型都不能到达网关。
	for _, model := range []string{
		"legacy-adapter-chat",
		"unpriced-chat",
		"disabled-chat",
		"image-model",
		"totally-unknown-model",
	} {
		t.Run(model, func(t *testing.T) {
			h := newAIProxyHarness(t)
			_, secret := h.createKey(t, nil, 0, nil)
			recorder := h.chat(t, secret, "", map[string]any{"model": model})
			assertAIProxyError(t, recorder, http.StatusForbidden, "model_not_allowed")
			if calls := h.gateway.countPath("/v1/chat/completions"); calls != 0 {
				t.Fatalf("gateway chat was called %d times for %q", calls, model)
			}
			if calls := h.gateway.countPath("/internal/v1/official/models"); calls != 1 {
				t.Fatalf("catalog calls = %d, want 1", calls)
			}
		})
	}
}

func TestAIProxyChatFailsClosedWhenCatalogIsUnavailable(t *testing.T) {
	h := newAIProxyHarness(t)
	_, secret := h.createKey(t, nil, 0, nil)
	h.gateway.setModels(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	})
	recorder := h.chat(t, secret, "", map[string]any{"model": aiProxyDefaultChat})
	assertAIProxyError(t, recorder, http.StatusServiceUnavailable, "models_unavailable")
	if calls := h.gateway.countPath("/v1/chat/completions"); calls != 0 {
		t.Fatalf("gateway chat was called %d times without a catalog", calls)
	}
}

func TestAIProxyCachesThePublishedCatalogPerOrganization(t *testing.T) {
	h := newAIProxyHarness(t)
	_, secret := h.createKey(t, nil, 0, nil)

	for attempt := 0; attempt < 2; attempt++ {
		recorder := h.do(t, http.MethodGet, "/ai/v1/models", "Bearer "+secret, "", nil)
		if recorder.Code != http.StatusOK {
			t.Fatalf("models attempt %d status = %d: %s", attempt, recorder.Code, recorder.Body.String())
		}
	}
	chat := h.chat(t, secret, "", map[string]any{"model": aiProxyDefaultChat})
	if chat.Code != http.StatusOK {
		t.Fatalf("chat status = %d: %s", chat.Code, chat.Body.String())
	}
	if calls := h.gateway.countPath("/internal/v1/official/models"); calls != 1 {
		t.Fatalf("catalog was fetched %d times within the TTL, want 1", calls)
	}
}

func TestAIProxyRateLimitsChatPerKeyAndWorkspace(t *testing.T) {
	h := newAIProxyHarness(t)
	_, secret := h.createKey(t, nil, 0, nil)
	for attempt := 0; attempt < rateWorkspaceAIChat.limit; attempt++ {
		recorder := h.chat(t, secret, "", map[string]any{"model": aiProxyDefaultChat})
		if recorder.Code != http.StatusOK {
			t.Fatalf("attempt %d status = %d: %s", attempt, recorder.Code, recorder.Body.String())
		}
	}
	limited := h.chat(t, secret, "", map[string]any{"model": aiProxyDefaultChat})
	assertAIProxyError(t, limited, http.StatusTooManyRequests, "rate_limit_exceeded")
	if retryAfter := limited.Header().Get("Retry-After"); retryAfter != "60" {
		t.Fatalf("Retry-After = %q, want 60", retryAfter)
	}

	// 同一工作区的另一个密钥有自己的桶，不受影响。
	_, otherSecret := h.createKey(t, nil, 0, nil)
	if recorder := h.chat(t, otherSecret, "", map[string]any{"model": aiProxyDefaultChat}); recorder.Code != http.StatusOK {
		t.Fatalf("second key status = %d: %s", recorder.Code, recorder.Body.String())
	}

	// 另一个工作区（同组织）的密钥同样不受影响。
	ctx := context.Background()
	viewerWorkspace, _, err := h.memory.EnsurePersonalWorkspace(ctx, h.orgID, aiProxyViewerUser, "interactive-default")
	if err != nil {
		t.Fatalf("ensure viewer workspace: %v", err)
	}
	_, viewerSecret, err := h.keys.Create(ctx, h.orgID, viewerWorkspace.ID, "viewer-rate-key", nil, 0, nil)
	if err != nil {
		t.Fatalf("create viewer key: %v", err)
	}
	if recorder := h.chat(t, viewerSecret, "", map[string]any{"model": aiProxyDefaultChat}); recorder.Code != http.StatusOK {
		t.Fatalf("other workspace status = %d: %s", recorder.Code, recorder.Body.String())
	}
}

func TestAIProxyRejectsExhaustedQuota(t *testing.T) {
	h := newAIProxyHarness(t)
	key, secret := h.createKey(t, nil, 10, nil)
	if err := h.keys.Consume(context.Background(), key.ID, 10); err != nil {
		t.Fatalf("consume quota: %v", err)
	}
	recorder := h.chat(t, secret, "", map[string]any{"model": aiProxyDefaultChat})
	assertAIProxyError(t, recorder, http.StatusTooManyRequests, "insufficient_quota")
	if h.gateway.count() != 0 {
		t.Fatalf("gateway was called after quota exhaustion")
	}
	if used := h.tokensUsed(t, key.ID); used != 10 {
		t.Fatalf("tokens used = %d, want 10", used)
	}
}

func TestAIProxyAllowsRequestAfterQuotaWindowReset(t *testing.T) {
	h := newAIProxyHarness(t)
	resetAt := time.Now().UTC().Add(-time.Hour)
	key, secret := h.insertKey(t, "rollover", 100, 100, &resetAt)

	recorder := h.chat(t, secret, "", map[string]any{"model": aiProxyDefaultChat})
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", recorder.Code, recorder.Body.String())
	}
	if calls := h.gateway.countPath("/v1/chat/completions"); calls != 1 {
		t.Fatalf("gateway chat calls = %d, want 1", calls)
	}
	// 窗口过期后用量归零，本次 15 个 token 重新累计。
	if used := h.tokensUsed(t, key.ID); used != 15 {
		t.Fatalf("tokens used after window reset = %d, want 15", used)
	}
}

func TestAIProxyPassesThroughGatewayErrorStatus(t *testing.T) {
	h := newAIProxyHarness(t)
	key, secret := h.createKey(t, nil, 0, nil)
	const gatewayBody = `{"error":{"message":"slow down","code":"rate_limited"}}`
	h.gateway.setChat(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = io.WriteString(w, gatewayBody)
	})

	recorder := h.chat(t, secret, "", map[string]any{"model": aiProxyDefaultChat})
	if recorder.Code != http.StatusTooManyRequests {
		t.Fatalf("status = %d, want %d: %s", recorder.Code, http.StatusTooManyRequests, recorder.Body.String())
	}
	if recorder.Body.String() != gatewayBody {
		t.Fatalf("gateway error body not passed through: %s", recorder.Body.String())
	}
	if used := h.tokensUsed(t, key.ID); used != 0 {
		t.Fatalf("gateway error consumed %d tokens", used)
	}
}

func TestAIProxyReturnsBadGatewayWhenGatewayUnreachable(t *testing.T) {
	h := newAIProxyHarness(t)
	_, secret := h.createKey(t, nil, 0, nil)
	// Prime the catalog cache so the chat request reaches the forwarding path
	// instead of failing closed on the catalog.
	if recorder := h.do(t, http.MethodGet, "/ai/v1/models", "Bearer "+secret, "", nil); recorder.Code != http.StatusOK {
		t.Fatalf("prime catalog status = %d: %s", recorder.Code, recorder.Body.String())
	}
	h.gatewaySrv.Close()

	recorder := h.chat(t, secret, "", map[string]any{"model": aiProxyDefaultChat})
	assertAIProxyError(t, recorder, http.StatusBadGateway, "ai_gateway_unavailable")
}

func TestAIProxyTrimsForwardedModel(t *testing.T) {
	h := newAIProxyHarness(t)
	_, secret := h.createKey(t, nil, 0, nil)
	recorder := h.chat(t, secret, "", map[string]any{"model": "  " + aiProxyDefaultChat + "  "})
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", recorder.Code, recorder.Body.String())
	}
	call := h.gateway.last(t)
	var forwarded struct {
		Model string `json:"model"`
	}
	if err := json.Unmarshal(call.Body, &forwarded); err != nil {
		t.Fatalf("decode forwarded body: %v", err)
	}
	if forwarded.Model != aiProxyDefaultChat {
		t.Fatalf("forwarded model = %q, want %q", forwarded.Model, aiProxyDefaultChat)
	}
}

func TestAIProxyForwardsChatCompletion(t *testing.T) {
	t.Run("with app id", func(t *testing.T) {
		h := newAIProxyHarness(t)
		key, secret := h.createKey(t, nil, 0, nil)
		recorder := h.chat(t, secret, h.appID, map[string]any{
			"model":       aiProxyDefaultChat,
			"messages":    []map[string]string{{"role": "user", "content": "hi"}},
			"temperature": 0.2,
			"stream":      false,
		})
		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d: %s", recorder.Code, recorder.Body.String())
		}
		if !strings.Contains(recorder.Body.String(), `"total_tokens":15`) {
			t.Fatalf("response did not pass through gateway body: %s", recorder.Body.String())
		}
		if got := recorder.Header().Get("Content-Type"); !strings.Contains(got, "application/json") {
			t.Fatalf("content type = %q", got)
		}

		call := h.gateway.last(t)
		if call.Path != "/v1/chat/completions" || call.Method != http.MethodPost {
			t.Fatalf("unexpected gateway call %s %s", call.Method, call.Path)
		}
		if call.AppID != h.appID {
			t.Fatalf("X-Deos-App-Id = %q, want %q", call.AppID, h.appID)
		}
		if call.AgentID != "workspace-ai" {
			t.Fatalf("X-Deos-Agent-Id = %q", call.AgentID)
		}
		if call.InternalToken != "" {
			t.Fatalf("chat call leaked internal token")
		}
		if call.Cookie != "" {
			t.Fatalf("chat call forwarded a cookie")
		}
		if !strings.HasPrefix(call.Authorization, "Bearer ") {
			t.Fatalf("authorization header = %q", call.Authorization)
		}
		claims, err := h.manager.Parse(strings.TrimPrefix(call.Authorization, "Bearer "))
		if err != nil {
			t.Fatalf("parse gateway token: %v", err)
		}
		if claims.OrgID != h.orgID || claims.Subject != h.userID {
			t.Fatalf("gateway token claims = org %q sub %q", claims.OrgID, claims.Subject)
		}
		if len(claims.Audience) != 0 {
			t.Fatalf("workspace AI token must not carry an audience: %v", claims.Audience)
		}
		if !strings.Contains(string(call.Body), `"temperature":0.2`) {
			t.Fatalf("proxy dropped unknown request fields: %s", call.Body)
		}
		if used := h.tokensUsed(t, key.ID); used != 15 {
			t.Fatalf("tokens used = %d, want 15", used)
		}
	})

	t.Run("without app id", func(t *testing.T) {
		h := newAIProxyHarness(t)
		_, secret := h.createKey(t, nil, 0, nil)
		recorder := h.chat(t, secret, "", map[string]any{"model": aiProxyDefaultChat, "messages": []map[string]string{}})
		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d: %s", recorder.Code, recorder.Body.String())
		}
		if call := h.gateway.last(t); call.AppID != "" {
			t.Fatalf("X-Deos-App-Id = %q, want empty", call.AppID)
		}
	})
}

func TestAIProxyRejectsForeignApp(t *testing.T) {
	ctx := context.Background()
	h := newAIProxyHarness(t)
	_, secret := h.createKey(t, nil, 0, nil)

	foreignWorkspace, _, err := h.memory.EnsurePersonalWorkspace(ctx, aiProxyOtherOrg, aiProxyOtherUser, "interactive-default")
	if err != nil {
		t.Fatalf("ensure foreign workspace: %v", err)
	}
	foreignApp, err := h.memory.CreatePersonalApp(ctx, aiProxyOtherOrg, aiProxyOtherUser, "trace-foreign", domain.PersonalAppInput{
		WorkspaceID: foreignWorkspace.ID,
		Name:        "Foreign App",
	})
	if err != nil {
		t.Fatalf("create foreign app: %v", err)
	}

	for _, appID := range []string{foreignApp.ID, "00000000-0000-0000-0000-00000000dead"} {
		recorder := h.chat(t, secret, appID, map[string]any{"model": aiProxyDefaultChat})
		assertAIProxyError(t, recorder, http.StatusNotFound, "app_not_found")
	}
	if h.gateway.count() != 0 {
		t.Fatalf("gateway was called for a foreign app id")
	}
}

func TestAIProxyStreamsAndRecordsUsage(t *testing.T) {
	h := newAIProxyHarness(t)
	key, secret := h.createKey(t, nil, 0, nil)

	const stream = "" +
		`data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"role":"assistant","content":"hello"}}]}` + "\n\n" +
		`data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"content":" world"}}]}` + "\n\n" +
		`data: {"id":"chatcmpl-1","choices":[],"usage":{"prompt_tokens":12,"completion_tokens":5,"total_tokens":17}}` + "\n\n" +
		"data: [DONE]\n\n"
	h.gateway.setChat(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, stream)
	})

	recorder := h.chat(t, secret, "", map[string]any{
		"model":          aiProxyDefaultChat,
		"messages":       []map[string]string{{"role": "user", "content": "hi"}},
		"stream":         true,
		"stream_options": map[string]any{"include_usage": false},
	})
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", recorder.Code, recorder.Body.String())
	}
	if got := recorder.Body.String(); got != stream {
		t.Fatalf("relayed stream mismatch\n got: %q\nwant: %q", got, stream)
	}
	if got := recorder.Header().Get("Content-Type"); !strings.Contains(got, "text/event-stream") {
		t.Fatalf("content type = %q", got)
	}

	call := h.gateway.last(t)
	var forwarded struct {
		StreamOptions struct {
			IncludeUsage bool `json:"include_usage"`
		} `json:"stream_options"`
	}
	if err := json.Unmarshal(call.Body, &forwarded); err != nil {
		t.Fatalf("decode forwarded body: %v", err)
	}
	if !forwarded.StreamOptions.IncludeUsage {
		t.Fatalf("proxy did not force include_usage: %s", call.Body)
	}
	if used := h.tokensUsed(t, key.ID); used != 17 {
		t.Fatalf("tokens used = %d, want 17", used)
	}
}

func TestAIProxyModels(t *testing.T) {
	t.Run("lists enabled chat models with default marker", func(t *testing.T) {
		h := newAIProxyHarness(t)
		key, secret := h.createKey(t, nil, 0, nil)
		recorder := h.do(t, http.MethodGet, "/ai/v1/models", "Bearer "+secret, "", nil)
		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d: %s", recorder.Code, recorder.Body.String())
		}
		var payload struct {
			Object string `json:"object"`
			Data   []struct {
				ID      string `json:"id"`
				Object  string `json:"object"`
				OwnedBy string `json:"owned_by"`
				Default bool   `json:"default"`
			} `json:"data"`
		}
		if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
			t.Fatalf("decode models: %v", err)
		}
		if payload.Object != "list" {
			t.Fatalf("object = %q", payload.Object)
		}
		ids := make(map[string]bool, len(payload.Data))
		for _, item := range payload.Data {
			ids[item.ID] = item.Default
		}
		if len(ids) != 2 || !ids[aiProxyDefaultChat] {
			t.Fatalf("unexpected models: %s", recorder.Body.String())
		}
		if _, ok := ids["other-chat-model"]; !ok {
			t.Fatalf("enabled chat model missing: %s", recorder.Body.String())
		}
		if _, ok := ids["disabled-chat"]; ok {
			t.Fatalf("disabled model was exposed: %s", recorder.Body.String())
		}
		if _, ok := ids["image-model"]; ok {
			t.Fatalf("non-chat model was exposed: %s", recorder.Body.String())
		}

		call := h.gateway.last(t)
		if call.Path != "/internal/v1/official/models" || call.Method != http.MethodGet {
			t.Fatalf("unexpected gateway call %s %s", call.Method, call.Path)
		}
		if call.InternalToken != internalToken {
			t.Fatalf("X-Internal-Token = %q", call.InternalToken)
		}
		if call.TenantID != h.orgID || call.SubjectID != h.userID {
			t.Fatalf("gateway principal = tenant %q subject %q", call.TenantID, call.SubjectID)
		}
		if call.Authorization != "" {
			t.Fatalf("models call must not carry Authorization: %q", call.Authorization)
		}
		if used := h.tokensUsed(t, key.ID); used != 0 {
			t.Fatalf("models endpoint consumed %d tokens", used)
		}
	})

	t.Run("filters by allowed models", func(t *testing.T) {
		h := newAIProxyHarness(t)
		_, secret := h.createKey(t, []string{"other-chat-model"}, 0, nil)
		recorder := h.do(t, http.MethodGet, "/ai/v1/models", "Bearer "+secret, "", nil)
		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d: %s", recorder.Code, recorder.Body.String())
		}
		var payload struct {
			Data []struct {
				ID      string `json:"id"`
				Default bool   `json:"default"`
			} `json:"data"`
		}
		if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
			t.Fatalf("decode models: %v", err)
		}
		if len(payload.Data) != 1 || payload.Data[0].ID != "other-chat-model" {
			t.Fatalf("allowed_models was not applied: %s", recorder.Body.String())
		}
		// defaultModel 不在允许列表内，过滤后也不能被标记。
		if strings.Contains(recorder.Body.String(), `"default":true`) {
			t.Fatalf("an absent default model was marked: %s", recorder.Body.String())
		}
	})

	t.Run("no default marker when unconfigured", func(t *testing.T) {
		h := newAIProxyHarnessWithDefaultModel(t, "")
		_, secret := h.createKey(t, nil, 0, nil)
		recorder := h.do(t, http.MethodGet, "/ai/v1/models", "Bearer "+secret, "", nil)
		if recorder.Code != http.StatusOK {
			t.Fatalf("status = %d: %s", recorder.Code, recorder.Body.String())
		}
		if strings.Contains(recorder.Body.String(), `"default":true`) {
			t.Fatalf("models response marked a default model: %s", recorder.Body.String())
		}
	})

	t.Run("catalog failure returns 503", func(t *testing.T) {
		h := newAIProxyHarness(t)
		_, secret := h.createKey(t, nil, 0, nil)
		h.gateway.setModels(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusInternalServerError)
		})
		recorder := h.do(t, http.MethodGet, "/ai/v1/models", "Bearer "+secret, "", nil)
		assertAIProxyError(t, recorder, http.StatusServiceUnavailable, "models_unavailable")
	})
}

func TestAIProxyRejectsMalformedBody(t *testing.T) {
	cases := []struct {
		name string
		body []byte
	}{
		{name: "invalid json", body: []byte(`{not json`)},
		{name: "array instead of object", body: []byte(`[]`)},
		{name: "missing model", body: []byte(`{"messages":[]}`)},
		{name: "empty model", body: []byte(`{"model":"","messages":[]}`)},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := newAIProxyHarness(t)
			_, secret := h.createKey(t, nil, 0, nil)
			recorder := h.do(t, http.MethodPost, "/ai/v1/chat/completions", "Bearer "+secret, "", tc.body)
			assertAIProxyError(t, recorder, http.StatusBadRequest, "")
			if h.gateway.count() != 0 {
				t.Fatalf("gateway was called for a malformed body")
			}
		})
	}

	t.Run("body larger than the limit", func(t *testing.T) {
		h := newAIProxyHarness(t)
		_, secret := h.createKey(t, nil, 0, nil)
		oversized := bytes.Repeat([]byte("a"), (8<<20)+1)
		recorder := h.do(t, http.MethodPost, "/ai/v1/chat/completions", "Bearer "+secret, "", oversized)
		if recorder.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("status = %d, want %d: %s", recorder.Code, http.StatusRequestEntityTooLarge, recorder.Body.String())
		}
		if h.gateway.count() != 0 {
			t.Fatalf("gateway was called for an oversized body")
		}
	})
}
