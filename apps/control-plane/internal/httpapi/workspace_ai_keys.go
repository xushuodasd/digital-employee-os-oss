package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/workspaceai"
	"github.com/google/uuid"
)

const workspaceAIKeyNameMaxLen = 64

// workspaceAIKeyDTO 是管理接口对外暴露的密钥视图。它显式列出可公开字段，
// 避免把存储层的 TokenHash 或 SecretCiphertext 序列化给客户端。
type workspaceAIKeyDTO struct {
	ID                string     `json:"id"`
	WorkspaceID       string     `json:"workspaceId"`
	Name              string     `json:"name"`
	Prefix            string     `json:"prefix"`
	Status            string     `json:"status"`
	AllowedModels     []string   `json:"allowedModels"`
	MonthlyTokenLimit int64      `json:"monthlyTokenLimit"`
	TokensUsed        int64      `json:"tokensUsed"`
	QuotaResetAt      *time.Time `json:"quotaResetAt,omitempty"`
	ExpiresAt         *time.Time `json:"expiresAt,omitempty"`
	LastUsedAt        *time.Time `json:"lastUsedAt,omitempty"`
	CreatedAt         time.Time  `json:"createdAt"`
	RotatedAt         time.Time  `json:"rotatedAt"`
}

type workspaceAIKeyListResponse struct {
	Items []workspaceAIKeyDTO `json:"items"`
}

type workspaceAIKeySecretResponse struct {
	Key    workspaceAIKeyDTO `json:"key"`
	Secret string            `json:"secret"`
}

type createWorkspaceAIKeyRequest struct {
	Name              string     `json:"name"`
	AllowedModels     []string   `json:"allowedModels"`
	MonthlyTokenLimit *int64     `json:"monthlyTokenLimit"`
	ExpiresAt         *time.Time `json:"expiresAt"`
}

func workspaceAIKeyView(key domain.WorkspaceAIKey) workspaceAIKeyDTO {
	models := make([]string, 0, len(key.AllowedModels))
	models = append(models, key.AllowedModels...)
	return workspaceAIKeyDTO{
		ID:                key.ID,
		WorkspaceID:       key.WorkspaceID,
		Name:              key.Name,
		Prefix:            key.Prefix,
		Status:            key.Status,
		AllowedModels:     models,
		MonthlyTokenLimit: key.MonthlyTokenLimit,
		TokensUsed:        key.TokensUsed,
		QuotaResetAt:      key.QuotaResetAt,
		ExpiresAt:         key.ExpiresAt,
		LastUsedAt:        key.LastUsedAt,
		CreatedAt:         key.CreatedAt,
		RotatedAt:         key.RotatedAt,
	}
}

// requireWorkspaceAIKeys 校验服务可用、工作区归属与个人工作区约束。
// 任何不满足的条件都在此返回响应，调用方只处理成功路径。
func (m *workspaceHandlers) requireWorkspaceAIKeys(w http.ResponseWriter, r *http.Request) (domain.Workspace, bool) {
	if m.workspaceAIKeys == nil {
		writeError(w, http.StatusServiceUnavailable, "AI_KEYS_UNAVAILABLE",
			"workspace AI key management is unavailable", traceIDFrom(r.Context()))
		return domain.Workspace{}, false
	}
	ws, ok := m.loadOwnedWorkspace(w, r)
	if !ok {
		return domain.Workspace{}, false
	}
	if ws.Kind != domain.WorkspaceKindPersonal {
		writeError(w, http.StatusBadRequest, "AI_KEYS_PERSONAL_ONLY",
			"workspace AI keys are only available for personal workspaces", traceIDFrom(r.Context()))
		return domain.Workspace{}, false
	}
	manage, err := m.canManageWorkspaceRuntime(r.Context(), ws, claimsFrom(r.Context()).Subject)
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return domain.Workspace{}, false
	}
	if !manage {
		// 不泄露工作区是否存在：无管理权限与不存在统一按 404 处理。
		writeError(w, http.StatusNotFound, "WORKSPACE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return domain.Workspace{}, false
	}
	return ws, true
}

func (m *workspaceHandlers) writeWorkspaceAIKeyError(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, workspaceai.ErrNotPersonal) {
		writeError(w, http.StatusBadRequest, "AI_KEYS_PERSONAL_ONLY",
			"workspace AI keys require a personal workspace", traceIDFrom(r.Context()))
		return
	}
	m.writeStoreError(w, r, err, "WORKSPACE_AI_KEY_NOT_FOUND")
}

func (m *workspaceHandlers) appendWorkspaceAIKeyAudit(
	r *http.Request,
	ws domain.Workspace,
	action, keyID string,
	payload []byte,
) {
	if err := m.store.AppendAudit(r.Context(), store.AuditRecord{
		OrgID:        ws.OrgID,
		ActorID:      claimsFrom(r.Context()).Subject,
		Action:       action,
		ResourceType: "workspace_ai_key",
		ResourceID:   keyID,
		TraceID:      traceIDFrom(r.Context()),
		IP:           clientIP(r),
		Payload:      payload,
	}); err != nil {
		m.logger.Warn("audit workspace AI key", "workspace_id", ws.ID, "key_id", keyID, "action", action, "err", err)
	}
}

func (m *workspaceHandlers) listWorkspaceAIKeys(w http.ResponseWriter, r *http.Request) {
	ws, ok := m.requireWorkspaceAIKeys(w, r)
	if !ok {
		return
	}
	keys, err := m.workspaceAIKeys.List(r.Context(), ws.OrgID, ws.ID)
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return
	}
	items := make([]workspaceAIKeyDTO, 0, len(keys))
	for _, key := range keys {
		items = append(items, workspaceAIKeyView(key))
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, workspaceAIKeyListResponse{Items: items})
}

// decodeWorkspaceAIKeyCreate 校验创建请求；返回 false 时响应已经写好。
func (m *workspaceHandlers) decodeWorkspaceAIKeyCreate(
	w http.ResponseWriter,
	r *http.Request,
) (string, []string, int64, *time.Time, bool) {
	var req createWorkspaceAIKeyRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return "", nil, 0, nil, false
	}
	name := strings.TrimSpace(req.Name)
	if name == "" || utf8.RuneCountInString(name) > workspaceAIKeyNameMaxLen {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"name is required and must be at most 64 characters", traceIDFrom(r.Context()))
		return "", nil, 0, nil, false
	}
	if req.MonthlyTokenLimit == nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"monthlyTokenLimit is required", traceIDFrom(r.Context()))
		return "", nil, 0, nil, false
	}
	limit := *req.MonthlyTokenLimit
	if limit < 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"monthlyTokenLimit must not be negative", traceIDFrom(r.Context()))
		return "", nil, 0, nil, false
	}
	var expiresAt *time.Time
	if req.ExpiresAt != nil {
		expires := req.ExpiresAt.UTC()
		if !expires.After(time.Now().UTC()) {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
				"expiresAt must be in the future", traceIDFrom(r.Context()))
			return "", nil, 0, nil, false
		}
		expiresAt = &expires
	}
	models := make([]string, 0, len(req.AllowedModels))
	for _, raw := range req.AllowedModels {
		model := strings.TrimSpace(raw)
		if !modelAdapterIDPattern.MatchString(model) {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
				"allowedModels must contain valid model ids", traceIDFrom(r.Context()))
			return "", nil, 0, nil, false
		}
		models = append(models, model)
	}
	return name, models, limit, expiresAt, true
}

func (m *workspaceHandlers) createWorkspaceAIKey(w http.ResponseWriter, r *http.Request) {
	ws, ok := m.requireWorkspaceAIKeys(w, r)
	if !ok {
		return
	}
	name, models, limit, expiresAt, ok := m.decodeWorkspaceAIKeyCreate(w, r)
	if !ok {
		return
	}
	key, secret, err := m.workspaceAIKeys.Create(r.Context(), ws.OrgID, ws.ID, name, models, limit, expiresAt)
	if err != nil {
		m.writeWorkspaceAIKeyError(w, r, err)
		return
	}
	payload, _ := json.Marshal(workspaceAIKeyView(key))
	m.appendWorkspaceAIKeyAudit(r, ws, "workspace_ai_key.create", key.ID, payload)
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusCreated, workspaceAIKeySecretResponse{Key: workspaceAIKeyView(key), Secret: secret})
}

func (m *workspaceHandlers) rotateWorkspaceAIKey(w http.ResponseWriter, r *http.Request) {
	ws, ok := m.requireWorkspaceAIKeys(w, r)
	if !ok {
		return
	}
	keyID := r.PathValue("keyId")
	// 非 UUID 的路径参数不可能命中密钥；直接按不存在处理，避免把 Postgres
	// 的 UUID 解析错误暴露成 500。
	if _, err := uuid.Parse(keyID); err != nil {
		m.writeStoreError(w, r, store.ErrNotFound, "WORKSPACE_AI_KEY_NOT_FOUND")
		return
	}
	key, secret, err := m.workspaceAIKeys.Rotate(r.Context(), ws.OrgID, ws.ID, keyID)
	if err != nil {
		m.writeWorkspaceAIKeyError(w, r, err)
		return
	}
	payload, _ := json.Marshal(workspaceAIKeyView(key))
	m.appendWorkspaceAIKeyAudit(r, ws, "workspace_ai_key.rotate", key.ID, payload)
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, workspaceAIKeySecretResponse{Key: workspaceAIKeyView(key), Secret: secret})
}

func (m *workspaceHandlers) revokeWorkspaceAIKey(w http.ResponseWriter, r *http.Request) {
	ws, ok := m.requireWorkspaceAIKeys(w, r)
	if !ok {
		return
	}
	keyID := r.PathValue("keyId")
	if _, err := uuid.Parse(keyID); err != nil {
		m.writeStoreError(w, r, store.ErrNotFound, "WORKSPACE_AI_KEY_NOT_FOUND")
		return
	}
	// 已吊销或不存在都按 404 处理，使重复删除表现为资源已消失。
	keys, err := m.workspaceAIKeys.List(r.Context(), ws.OrgID, ws.ID)
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_AI_KEY_NOT_FOUND")
		return
	}
	active := false
	for _, key := range keys {
		if key.ID == keyID && key.Status == "active" {
			active = true
			break
		}
	}
	if !active {
		m.writeStoreError(w, r, store.ErrNotFound, "WORKSPACE_AI_KEY_NOT_FOUND")
		return
	}
	if err := m.workspaceAIKeys.Revoke(r.Context(), ws.OrgID, ws.ID, keyID); err != nil {
		m.writeWorkspaceAIKeyError(w, r, err)
		return
	}
	m.appendWorkspaceAIKeyAudit(r, ws, "workspace_ai_key.revoke", keyID, nil)
	w.WriteHeader(http.StatusNoContent)
}
