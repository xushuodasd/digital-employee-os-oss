package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/workspaceai"
)

var workspaceAIKeysMasterKey = base64.StdEncoding.EncodeToString([]byte("fedcba9876543210fedcba9876543210"))

type workspaceAIKeysHarness struct {
	memory  *store.Memory
	router  http.Handler
	service *workspaceai.Service
	owner   string
	member  string
	other   string
	ws      domain.Workspace
	team    domain.Workspace
}

func newWorkspaceAIKeysHarness(t *testing.T) *workspaceAIKeysHarness {
	t.Helper()
	ctx := context.Background()
	memory := store.NewMemory()
	ws, _, err := memory.EnsurePersonalWorkspace(ctx, demoOrgID, desktopUserID, "interactive-default")
	if err != nil {
		t.Fatalf("ensure personal workspace: %v", err)
	}
	team, _, err := memory.EnsureTeamWorkspace(ctx, demoOrgID, desktopUserID, "interactive-default")
	if err != nil {
		t.Fatalf("ensure team workspace: %v", err)
	}
	sealer, err := workspaceai.NewSealer(workspaceAIKeysMasterKey)
	if err != nil {
		t.Fatalf("new sealer: %v", err)
	}
	service := workspaceai.NewService(memory, memory, sealer)
	manager := auth.NewManager(testSecret, time.Hour)
	router := NewRouter(slog.Default(), memory, manager, internalToken, 12, testGatewayURL,
		WithWorkspaceAIKeys(service))
	return &workspaceAIKeysHarness{
		memory:  memory,
		router:  router,
		service: service,
		owner:   issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner"),
		member:  issueWorkspaceToken(t, manager, "00000000-0000-0000-0000-000000000004", demoOrgID, "viewer"),
		other:   issueWorkspaceToken(t, manager, "00000000-0000-0000-0000-000000000011", otherOrgID, "owner"),
		ws:      ws,
		team:    team,
	}
}

func (h *workspaceAIKeysHarness) path() string {
	return "/v1/orgs/" + demoOrgID + "/workspaces/" + h.ws.ID + "/ai-keys"
}

func (h *workspaceAIKeysHarness) teamPath() string {
	return "/v1/orgs/" + demoOrgID + "/workspaces/" + h.team.ID + "/ai-keys"
}

type workspaceAIKeyTestResponse struct {
	ID                string     `json:"id"`
	WorkspaceID       string     `json:"workspaceId"`
	Name              string     `json:"name"`
	Prefix            string     `json:"prefix"`
	Status            string     `json:"status"`
	AllowedModels     []string   `json:"allowedModels"`
	MonthlyTokenLimit int64      `json:"monthlyTokenLimit"`
	TokensUsed        int64      `json:"tokensUsed"`
	QuotaResetAt      *time.Time `json:"quotaResetAt"`
	ExpiresAt         *time.Time `json:"expiresAt"`
	LastUsedAt        *time.Time `json:"lastUsedAt"`
	CreatedAt         time.Time  `json:"createdAt"`
	RotatedAt         time.Time  `json:"rotatedAt"`
}

type workspaceAIKeyListTestResponse struct {
	Items []workspaceAIKeyTestResponse `json:"items"`
}

type workspaceAIKeySecretTestResponse struct {
	Key    workspaceAIKeyTestResponse `json:"key"`
	Secret string                     `json:"secret"`
}

func hashSecret(secret string) string {
	sum := sha256.Sum256([]byte(secret))
	return hex.EncodeToString(sum[:])
}

func TestWorkspaceAIKeysOwnerLifecycle(t *testing.T) {
	h := newWorkspaceAIKeysHarness(t)

	initial := doJSON(t, h.router, http.MethodGet, h.path(), h.owner, "", nil)
	if initial.Code != http.StatusOK {
		t.Fatalf("initial list status=%d body=%s", initial.Code, initial.Body.String())
	}
	var listed workspaceAIKeyListTestResponse
	if err := json.Unmarshal(initial.Body.Bytes(), &listed); err != nil || len(listed.Items) != 0 {
		t.Fatalf("initial list = %d: %s", initial.Code, initial.Body.String())
	}

	expiresAt := time.Now().UTC().Add(24 * time.Hour)
	created := doJSON(t, h.router, http.MethodPost, h.path(), h.owner, "", map[string]any{
		"name":              "  laptop  ",
		"allowedModels":     []string{"claude-sonnet-5"},
		"monthlyTokenLimit": int64(1000),
		"expiresAt":         expiresAt,
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create status=%d body=%s", created.Code, created.Body.String())
	}
	var createdKey workspaceAIKeySecretTestResponse
	if err := json.Unmarshal(created.Body.Bytes(), &createdKey); err != nil {
		t.Fatalf("decode create: %v", err)
	}
	if createdKey.Secret == "" || !strings.HasPrefix(createdKey.Secret, workspaceai.TokenPrefix) {
		t.Fatalf("create did not return a one-time secret: %q", createdKey.Secret)
	}
	if createdKey.Key.ID == "" || createdKey.Key.WorkspaceID != h.ws.ID ||
		createdKey.Key.Name != "laptop" || createdKey.Key.Status != "active" ||
		createdKey.Key.MonthlyTokenLimit != 1000 || createdKey.Key.ExpiresAt == nil ||
		len(createdKey.Key.AllowedModels) != 1 || createdKey.Key.AllowedModels[0] != "claude-sonnet-5" {
		t.Fatalf("unexpected created key: %+v", createdKey.Key)
	}
	if strings.Contains(created.Body.String(), "secretCiphertext") ||
		strings.Contains(created.Body.String(), "tokenHash") {
		t.Fatalf("create response leaked secret columns: %s", created.Body.String())
	}

	listedReply := doJSON(t, h.router, http.MethodGet, h.path(), h.owner, "", nil)
	if listedReply.Code != http.StatusOK {
		t.Fatalf("list status=%d body=%s", listedReply.Code, listedReply.Body.String())
	}
	if strings.Contains(listedReply.Body.String(), createdKey.Secret) {
		t.Fatal("list response exposed the token secret")
	}
	if err := json.Unmarshal(listedReply.Body.Bytes(), &listed); err != nil || len(listed.Items) != 1 ||
		listed.Items[0].ID != createdKey.Key.ID || listed.Items[0].WorkspaceID != h.ws.ID ||
		listed.Items[0].Name != "laptop" {
		t.Fatalf("list after create = %d: %s", listedReply.Code, listedReply.Body.String())
	}

	rotatePath := h.path() + "/" + createdKey.Key.ID + "/rotate"
	rotatedReply := doJSON(t, h.router, http.MethodPost, rotatePath, h.owner, "", nil)
	if rotatedReply.Code != http.StatusOK {
		t.Fatalf("rotate status=%d body=%s", rotatedReply.Code, rotatedReply.Body.String())
	}
	var rotated workspaceAIKeySecretTestResponse
	if err := json.Unmarshal(rotatedReply.Body.Bytes(), &rotated); err != nil {
		t.Fatalf("decode rotate: %v", err)
	}
	if rotated.Secret == "" || rotated.Secret == createdKey.Secret {
		t.Fatalf("rotate did not issue a fresh secret: %q", rotated.Secret)
	}
	if rotated.Key.ID != createdKey.Key.ID || rotated.Key.WorkspaceID != h.ws.ID ||
		rotated.Key.RotatedAt.Before(createdKey.Key.RotatedAt) {
		t.Fatalf("rotate did not update the same key: %+v", rotated.Key)
	}
	if strings.Contains(rotatedReply.Body.String(), "secretCiphertext") ||
		strings.Contains(rotatedReply.Body.String(), "tokenHash") {
		t.Fatalf("rotate response leaked secret columns: %s", rotatedReply.Body.String())
	}

	deletePath := h.path() + "/" + createdKey.Key.ID
	if reply := doJSON(t, h.router, http.MethodDelete, deletePath, h.owner, "", nil); reply.Code != http.StatusNoContent {
		t.Fatalf("delete status=%d body=%s", reply.Code, reply.Body.String())
	}
	if reply := doJSON(t, h.router, http.MethodDelete, deletePath, h.owner, "", nil); reply.Code != http.StatusNotFound {
		t.Fatalf("second delete status=%d body=%s", reply.Code, reply.Body.String())
	}
	revokedRotate := doJSON(t, h.router, http.MethodPost, rotatePath, h.owner, "", nil)
	if revokedRotate.Code != http.StatusNotFound {
		t.Fatalf("rotate revoked status=%d body=%s", revokedRotate.Code, revokedRotate.Body.String())
	}
	var revokedRotateBody errorBody
	if err := json.Unmarshal(revokedRotate.Body.Bytes(), &revokedRotateBody); err != nil ||
		revokedRotateBody.Code != "WORKSPACE_AI_KEY_NOT_FOUND" {
		t.Fatalf("rotate revoked code=%q, want WORKSPACE_AI_KEY_NOT_FOUND: %s", revokedRotateBody.Code, revokedRotate.Body.String())
	}
	afterRevoke := doJSON(t, h.router, http.MethodGet, h.path(), h.owner, "", nil)
	if err := json.Unmarshal(afterRevoke.Body.Bytes(), &listed); err != nil || len(listed.Items) != 1 ||
		listed.Items[0].Status != "revoked" {
		t.Fatalf("revoked key not listed as revoked: %d %s", afterRevoke.Code, afterRevoke.Body.String())
	}

	entries, err := h.memory.ListAudit(context.Background(), demoOrgID, domain.AuditFilter{Limit: 200})
	if err != nil {
		t.Fatalf("list audit: %v", err)
	}
	createHash, rotateHash := hashSecret(createdKey.Secret), hashSecret(rotated.Secret)
	actions := make(map[string]bool)
	for _, entry := range entries {
		if entry.ResourceType != "workspace_ai_key" {
			continue
		}
		actions[entry.Action] = true
		if entry.PayloadHash == createHash || entry.PayloadHash == rotateHash {
			t.Fatalf("audit payload contains a token for action %s", entry.Action)
		}
	}
	for _, want := range []string{"workspace_ai_key.create", "workspace_ai_key.rotate", "workspace_ai_key.revoke"} {
		if !actions[want] {
			t.Fatalf("missing audit action %s in %+v", want, actions)
		}
	}
}

func TestWorkspaceAIKeysRejectsInvalidRequests(t *testing.T) {
	h := newWorkspaceAIKeysHarness(t)
	validCreate := func() map[string]any {
		return map[string]any{"name": "laptop", "monthlyTokenLimit": int64(100)}
	}

	for _, tc := range []struct {
		label, method, path, token string
		body                       any
		want                       int
		wantCode                   string
	}{
		{"non-owner list", http.MethodGet, h.path(), h.member, nil, http.StatusNotFound, "WORKSPACE_NOT_FOUND"},
		{"non-owner create", http.MethodPost, h.path(), h.member, validCreate(), http.StatusNotFound, "WORKSPACE_NOT_FOUND"},
		{"cross-org list", http.MethodGet, "/v1/orgs/" + otherOrgID + "/workspaces/" + h.ws.ID + "/ai-keys", h.other, nil, http.StatusNotFound, "WORKSPACE_NOT_FOUND"},
		{"cross-org create", http.MethodPost, "/v1/orgs/" + otherOrgID + "/workspaces/" + h.ws.ID + "/ai-keys", h.other, validCreate(), http.StatusNotFound, "WORKSPACE_NOT_FOUND"},
		{"team list", http.MethodGet, h.teamPath(), h.owner, nil, http.StatusBadRequest, "AI_KEYS_PERSONAL_ONLY"},
		{"team create", http.MethodPost, h.teamPath(), h.owner, validCreate(), http.StatusBadRequest, "AI_KEYS_PERSONAL_ONLY"},
	} {
		t.Run(tc.label, func(t *testing.T) {
			reply := doJSON(t, h.router, tc.method, tc.path, tc.token, "", tc.body)
			if reply.Code != tc.want {
				t.Fatalf("status=%d, want %d: %s", reply.Code, tc.want, reply.Body.String())
			}
			var body errorBody
			if err := json.Unmarshal(reply.Body.Bytes(), &body); err != nil || body.Code != tc.wantCode {
				t.Fatalf("error code=%q, want %q: %s", body.Code, tc.wantCode, reply.Body.String())
			}
		})
	}

	for _, tc := range []struct {
		label string
		body  any
	}{
		{"empty name", map[string]any{"name": "   "}},
		{"long name", map[string]any{"name": strings.Repeat("a", 65)}},
		{"missing limit", map[string]any{"name": "laptop"}},
		{"negative limit", map[string]any{"name": "laptop", "monthlyTokenLimit": -1}},
		{"past expiry", map[string]any{"name": "laptop", "expiresAt": time.Now().UTC().Add(-time.Hour)}},
		{"empty model", map[string]any{"name": "laptop", "allowedModels": []string{""}}},
		{"malformed model", map[string]any{"name": "laptop", "allowedModels": []string{"bad model!"}}},
	} {
		t.Run(tc.label, func(t *testing.T) {
			reply := doJSON(t, h.router, http.MethodPost, h.path(), h.owner, "", tc.body)
			if reply.Code != http.StatusBadRequest {
				t.Fatalf("status=%d, want 400: %s", reply.Code, reply.Body.String())
			}
		})
	}

	malformed := httptest.NewRequest(http.MethodPost, h.path(), strings.NewReader("{"))
	malformed.Header.Set("Content-Type", "application/json")
	malformed.Header.Set("Authorization", "Bearer "+h.owner)
	malformedReply := httptest.NewRecorder()
	h.router.ServeHTTP(malformedReply, malformed)
	if malformedReply.Code != http.StatusBadRequest {
		t.Fatalf("malformed JSON status=%d body=%s", malformedReply.Code, malformedReply.Body.String())
	}

	missing := "00000000-0000-0000-0000-0000000000ff"
	if reply := doJSON(t, h.router, http.MethodPost, h.path()+"/"+missing+"/rotate", h.owner, "", nil); reply.Code != http.StatusNotFound {
		t.Fatalf("rotate missing status=%d body=%s", reply.Code, reply.Body.String())
	}
	if reply := doJSON(t, h.router, http.MethodDelete, h.path()+"/"+missing, h.owner, "", nil); reply.Code != http.StatusNotFound {
		t.Fatalf("delete missing status=%d body=%s", reply.Code, reply.Body.String())
	}
}

func TestWorkspaceAIKeysRejectsInvalidOrExpiredRotation(t *testing.T) {
	h := newWorkspaceAIKeysHarness(t)

	// 非 UUID 路径参数按密钥不存在处理，而不是把数据库错误暴露成 500。
	for _, path := range []string{h.path() + "/not-a-uuid/rotate", h.path() + "/not-a-uuid"} {
		method := http.MethodPost
		if strings.HasSuffix(path, "not-a-uuid") {
			method = http.MethodDelete
		}
		reply := doJSON(t, h.router, method, path, h.owner, "", nil)
		if reply.Code != http.StatusNotFound {
			t.Fatalf("%s status=%d, want 404: %s", path, reply.Code, reply.Body.String())
		}
		var body errorBody
		if err := json.Unmarshal(reply.Body.Bytes(), &body); err != nil ||
			body.Code != "WORKSPACE_AI_KEY_NOT_FOUND" {
			t.Fatalf("%s code=%q: %s", path, body.Code, reply.Body.String())
		}
	}

	// 过期但状态仍为 active 的密钥不能轮换出新令牌，因为代理会立即拒绝它。
	past := time.Now().UTC().Add(-time.Hour)
	expired, err := h.memory.InsertWorkspaceAIKey(context.Background(), domain.WorkspaceAIKey{
		OrgID:            demoOrgID,
		UserID:           desktopUserID,
		WorkspaceID:      h.ws.ID,
		Name:             "expired",
		Prefix:           "dwk_expired0",
		TokenHash:        "expired-hash",
		SecretCiphertext: "cipher",
		ExpiresAt:        &past,
	})
	if err != nil {
		t.Fatalf("insert expired key: %v", err)
	}
	reply := doJSON(t, h.router, http.MethodPost, h.path()+"/"+expired.ID+"/rotate", h.owner, "", nil)
	if reply.Code != http.StatusNotFound {
		t.Fatalf("rotate expired status=%d, want 404: %s", reply.Code, reply.Body.String())
	}
	var body errorBody
	if err := json.Unmarshal(reply.Body.Bytes(), &body); err != nil ||
		body.Code != "WORKSPACE_AI_KEY_NOT_FOUND" {
		t.Fatalf("rotate expired code=%q: %s", body.Code, reply.Body.String())
	}
}

func TestWorkspaceAIKeysUnavailableWithoutService(t *testing.T) {
	ctx := context.Background()
	memory := store.NewMemory()
	ws, _, err := memory.EnsurePersonalWorkspace(ctx, demoOrgID, desktopUserID, "interactive-default")
	if err != nil {
		t.Fatalf("ensure personal workspace: %v", err)
	}
	manager := auth.NewManager(testSecret, time.Hour)
	router := NewRouter(slog.Default(), memory, manager, internalToken, 12, testGatewayURL)
	token := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	path := "/v1/orgs/" + demoOrgID + "/workspaces/" + ws.ID + "/ai-keys"

	for _, tc := range []struct {
		method string
		body   any
	}{
		{http.MethodGet, nil},
		{http.MethodPost, map[string]any{"name": "laptop"}},
	} {
		reply := doJSON(t, router, tc.method, path, token, "", tc.body)
		if reply.Code != http.StatusServiceUnavailable {
			t.Fatalf("%s status=%d, want 503: %s", tc.method, reply.Code, reply.Body.String())
		}
		var body errorBody
		if err := json.Unmarshal(reply.Body.Bytes(), &body); err != nil || body.Code != "AI_KEYS_UNAVAILABLE" {
			t.Fatalf("%s error code=%q: %s", tc.method, body.Code, reply.Body.String())
		}
	}
}
