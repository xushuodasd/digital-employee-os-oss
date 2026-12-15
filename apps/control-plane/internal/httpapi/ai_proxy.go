package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/workspaceai"
)

// AI 代理是容器与 AI 网关之间的唯一安全边界：容器只持有 dwk_ 令牌，
// 上游供应商凭据始终留在控制面/网关侧。
const (
	aiProxyMaxBodyBytes   = 8 << 20
	aiProxyAgentID        = "workspace-ai"
	aiProxyConsumeTimeout = 5 * time.Second
	aiProxyCatalogTimeout = 10 * time.Second
	aiProxyCatalogLimit   = 4 << 20
	// aiProxyCatalogTTL 缓存每个组织的已发布 chat 模型目录，避免每次请求都访问网关。
	aiProxyCatalogTTL = 60 * time.Second
	// aiProxyCatalogMaxOrgs 限制缓存的租户数量；超出时清理过期项或整体重置。
	aiProxyCatalogMaxOrgs = 256
)

type aiProxy struct {
	logger        *slog.Logger
	store         store.Store
	auth          *auth.Manager
	keys          *workspaceai.Service
	internalToken string
	gatewayURL    string
	defaultModel  string
	client        *http.Client
	// rates 是代理自己的内存令牌桶：比管理接口更严格，按工作区和密钥隔离。
	rates *rateLimiter
	// catalog 按组织缓存已发布 chat 模型目录。mutex 只保护 map，网络请求在锁外完成。
	catalogMu sync.Mutex
	catalog   map[string]aiProxyCatalogEntry
}

// NewAIProxyRouter 构造独立监听使用的 /ai/v1 路由。它不依赖主 Handlers，
// 便于在专属端口上挂载而不暴露管理 API。
func NewAIProxyRouter(
	logger *slog.Logger,
	st store.Store,
	authManager *auth.Manager,
	keys *workspaceai.Service,
	internalToken, gatewayURL, defaultModel string,
) http.Handler {
	proxy := &aiProxy{
		logger:        logger,
		store:         st,
		auth:          authManager,
		keys:          keys,
		internalToken: internalToken,
		gatewayURL:    gatewayURL,
		defaultModel:  defaultModel,
		client:        newAIProxyClient(),
		rates:         newRateLimiter(),
		catalog:       make(map[string]aiProxyCatalogEntry),
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /ai/v1/chat/completions", proxy.chatCompletions)
	mux.HandleFunc("GET /ai/v1/models", proxy.listModels)
	return mux
}

// newAIProxyClient 使用一个共享 transport：不跟随重定向（避免把
// X-Internal-Token 等内部头带到别的地址），只限制响应头等待时间以支持长连接流式。
func newAIProxyClient() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = 60 * time.Second
	return &http.Client{
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

type aiProxyErrorDetail struct {
	Message string `json:"message"`
	Type    string `json:"type"`
	Code    string `json:"code"`
}

type aiProxyErrorEnvelope struct {
	Error aiProxyErrorDetail `json:"error"`
}

// writeAIProxyError 使用 OpenAI 兼容错误信封，方便生成应用直接解析。
func writeAIProxyError(w http.ResponseWriter, status int, errorType, code, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(aiProxyErrorEnvelope{Error: aiProxyErrorDetail{
		Message: message,
		Type:    errorType,
		Code:    code,
	}})
}

// writeAIProxyRateLimit 使用 429 与 Retry-After 表示限流；它和配额耗尽的
// insufficient_quota 区分开，便于生成应用给出不同提示。
func writeAIProxyRateLimit(w http.ResponseWriter) {
	w.Header().Set("Retry-After", "60")
	writeAIProxyError(w, http.StatusTooManyRequests, "rate_limit_error", "rate_limit_exceeded",
		"workspace AI request rate limit exceeded")
}

// allowRate 以 org+actor+scope 组合键复用管理接口的令牌桶实现。
func (p *aiProxy) allowRate(orgID, actorID, scope string, rule rateRule) bool {
	return p.rates.allow(orgID+"|"+actorID+"|"+scope, rule)
}

// aiProxyCatalogModel 是 /ai/v1/models 对外暴露的已发布 chat 模型。
type aiProxyCatalogModel struct {
	ID          string
	DisplayName string
}

type aiProxyCatalogEntry struct {
	models    []aiProxyCatalogModel
	expiresAt time.Time
}

type aiProxyCatalogPrice struct {
	Capability string `json:"capability"`
}

type aiProxyCatalogModelResponse struct {
	ID           string                `json:"id"`
	DisplayName  string                `json:"displayName"`
	Enabled      bool                  `json:"enabled"`
	Capabilities []string              `json:"capabilities"`
	Prices       []aiProxyCatalogPrice `json:"prices"`
}

type aiProxyCatalogResponse struct {
	Models []aiProxyCatalogModelResponse `json:"models"`
}

// isPublishedChatModel 只接受启用的、具备 chat 能力且有 chat 计价的 official
// 模型。0 价目有效（免费模型）；缺少 chat 价目表示尚未发布为可调用。
func isPublishedChatModel(model aiProxyCatalogModelResponse) bool {
	if !model.Enabled || !slices.Contains(model.Capabilities, "chat") {
		return false
	}
	for _, price := range model.Prices {
		if price.Capability == "chat" {
			return true
		}
	}
	return false
}

// officialChatModels 返回组织可见的已发布 chat 模型，并按组织缓存 60 秒。
// 失败时不写缓存，调用方按目录不可用处理（fail closed）。
func (p *aiProxy) officialChatModels(ctx context.Context, orgID, subjectID string) ([]aiProxyCatalogModel, error) {
	now := time.Now()
	p.catalogMu.Lock()
	entry, cached := p.catalog[orgID]
	p.catalogMu.Unlock()
	if cached && now.Before(entry.expiresAt) {
		return entry.models, nil
	}

	models, err := p.fetchOfficialChatModels(ctx, orgID, subjectID)
	if err != nil {
		return nil, err
	}

	p.catalogMu.Lock()
	if len(p.catalog) >= aiProxyCatalogMaxOrgs {
		for key, value := range p.catalog {
			if !now.Before(value.expiresAt) {
				delete(p.catalog, key)
			}
		}
		if len(p.catalog) >= aiProxyCatalogMaxOrgs {
			p.catalog = make(map[string]aiProxyCatalogEntry)
		}
	}
	p.catalog[orgID] = aiProxyCatalogEntry{models: models, expiresAt: now.Add(aiProxyCatalogTTL)}
	p.catalogMu.Unlock()
	return models, nil
}

func (p *aiProxy) fetchOfficialChatModels(
	ctx context.Context,
	orgID, subjectID string,
) ([]aiProxyCatalogModel, error) {
	ctx, cancel := context.WithTimeout(ctx, aiProxyCatalogTimeout)
	defer cancel()
	endpoint := strings.TrimRight(p.gatewayURL, "/") + "/internal/v1/official/models"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-Internal-Token", p.internalToken)
	req.Header.Set("X-Tenant-ID", orgID)
	req.Header.Set("X-Subject-ID", subjectID)

	resp, err := p.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, errors.New("official model catalog is unavailable")
	}
	var catalog aiProxyCatalogResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, aiProxyCatalogLimit)).Decode(&catalog); err != nil {
		return nil, err
	}
	models := make([]aiProxyCatalogModel, 0, len(catalog.Models))
	for _, model := range catalog.Models {
		if !isPublishedChatModel(model) {
			continue
		}
		models = append(models, aiProxyCatalogModel{ID: model.ID, DisplayName: model.DisplayName})
	}
	return models, nil
}

func catalogContains(models []aiProxyCatalogModel, id string) bool {
	for _, model := range models {
		if model.ID == id {
			return true
		}
	}
	return false
}

// authenticate 按固定顺序校验令牌、密钥状态、账号、权限与工作区归属。
// 返回 false 时响应已经写好，调用方不得继续访问网关。
func (p *aiProxy) authenticate(w http.ResponseWriter, r *http.Request) (domain.WorkspaceAIKey, domain.User, bool) {
	const bearerPrefix = "Bearer "
	header := strings.TrimSpace(r.Header.Get("Authorization"))
	if !strings.HasPrefix(header, bearerPrefix) {
		writeAIProxyError(w, http.StatusUnauthorized, "invalid_request_error", "invalid_api_key", "missing or malformed API key")
		return domain.WorkspaceAIKey{}, domain.User{}, false
	}
	token := strings.TrimSpace(strings.TrimPrefix(header, bearerPrefix))
	if token == "" {
		writeAIProxyError(w, http.StatusUnauthorized, "invalid_request_error", "invalid_api_key", "missing API key")
		return domain.WorkspaceAIKey{}, domain.User{}, false
	}

	key, err := p.keys.Resolve(r.Context(), workspaceai.HashToken(token))
	if err != nil {
		if errors.Is(err, store.ErrNotFound) || errors.Is(err, store.ErrValidation) {
			writeAIProxyError(w, http.StatusUnauthorized, "invalid_request_error", "invalid_api_key", "invalid API key")
		} else {
			p.logger.Error("resolve workspace AI key", "err", err)
			writeAIProxyError(w, http.StatusInternalServerError, "api_error", "internal_error", "could not verify the API key")
		}
		return domain.WorkspaceAIKey{}, domain.User{}, false
	}
	if key.Status != "active" {
		writeAIProxyError(w, http.StatusUnauthorized, "invalid_request_error", "invalid_api_key", "API key is not active")
		return domain.WorkspaceAIKey{}, domain.User{}, false
	}
	if key.ExpiresAt != nil && !key.ExpiresAt.After(time.Now().UTC()) {
		writeAIProxyError(w, http.StatusUnauthorized, "invalid_request_error", "invalid_api_key", "API key has expired")
		return domain.WorkspaceAIKey{}, domain.User{}, false
	}

	user, err := p.store.GetUser(r.Context(), key.OrgID, key.UserID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeAIProxyError(w, http.StatusUnauthorized, "invalid_request_error", "account_inactive", "account is unavailable")
		} else {
			p.logger.Error("load workspace AI account", "err", err, "key_id", key.ID)
			writeAIProxyError(w, http.StatusInternalServerError, "api_error", "internal_error", "could not verify the account")
		}
		return domain.WorkspaceAIKey{}, domain.User{}, false
	}
	if user.Status != "active" {
		writeAIProxyError(w, http.StatusUnauthorized, "invalid_request_error", "account_inactive", "account is unavailable")
		return domain.WorkspaceAIKey{}, domain.User{}, false
	}
	if !domain.HasPermission(user.Permissions, string(domain.PermissionCopilotUse)) {
		writeAIProxyError(w, http.StatusForbidden, "permission_error", "permission_denied", "account cannot use AI")
		return domain.WorkspaceAIKey{}, domain.User{}, false
	}

	workspace, err := p.store.GetWorkspace(r.Context(), key.OrgID, key.WorkspaceID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeAIProxyError(w, http.StatusNotFound, "invalid_request_error", "workspace_not_found", "workspace not found")
		} else {
			p.logger.Error("load workspace AI workspace", "err", err, "key_id", key.ID)
			writeAIProxyError(w, http.StatusInternalServerError, "api_error", "internal_error", "could not verify the workspace")
		}
		return domain.WorkspaceAIKey{}, domain.User{}, false
	}
	if workspace.OwnerUserID != key.UserID {
		writeAIProxyError(w, http.StatusNotFound, "invalid_request_error", "workspace_not_found", "workspace not found")
		return domain.WorkspaceAIKey{}, domain.User{}, false
	}
	return key, user, true
}

func (p *aiProxy) chatCompletions(w http.ResponseWriter, r *http.Request) {
	key, user, ok := p.authenticate(w, r)
	if !ok {
		return
	}
	if !p.allowRate(key.OrgID, "workspace:"+key.WorkspaceID, "workspace-ai-chat", rateWorkspaceAIWorkspace) ||
		!p.allowRate(key.OrgID, "key:"+key.ID, "workspace-ai-chat", rateWorkspaceAIChat) {
		writeAIProxyRateLimit(w)
		return
	}

	payload, model, stream, ok := readAIProxyChatRequest(w, r)
	if !ok {
		return
	}
	appID := strings.TrimSpace(r.Header.Get("X-Deos-App-Id"))
	if appID != "" {
		app, err := p.store.GetPersonalApp(r.Context(), key.OrgID, key.UserID, appID)
		if err != nil {
			if errors.Is(err, store.ErrNotFound) {
				writeAIProxyError(w, http.StatusNotFound, "invalid_request_error", "app_not_found", "app not found")
			} else {
				p.logger.Error("load workspace AI app", "err", err, "key_id", key.ID, "app_id", appID)
				writeAIProxyError(w, http.StatusInternalServerError, "api_error", "internal_error", "could not verify the app")
			}
			return
		}
		if app.WorkspaceID != key.WorkspaceID {
			writeAIProxyError(w, http.StatusNotFound, "invalid_request_error", "app_not_found", "app not found")
			return
		}
	}
	// 配额窗口已过期时有效用量归零；否则持久化的 tokens_used 会把密钥永久锁死。
	effectiveTokens := key.TokensUsed
	if key.QuotaResetAt != nil && !key.QuotaResetAt.After(time.Now().UTC()) {
		effectiveTokens = 0
	}
	if key.MonthlyTokenLimit > 0 && effectiveTokens >= key.MonthlyTokenLimit {
		writeAIProxyError(w, http.StatusTooManyRequests, "insufficient_quota", "insufficient_quota", "monthly token quota is exhausted")
		return
	}
	catalog, err := p.officialChatModels(r.Context(), key.OrgID, key.UserID)
	if err != nil {
		writeAIProxyError(w, http.StatusServiceUnavailable, "api_error", "models_unavailable", "model catalog is unavailable")
		return
	}
	// 只允许目录中已发布的 official chat 模型；legacy/adapter 或未计价的模型
	// 在到达网关前就拒绝。allowed_models 非空时再取交集。
	if !catalogContains(catalog, model) {
		writeAIProxyError(w, http.StatusForbidden, "invalid_request_error", "model_not_allowed", "model is not available for this workspace")
		return
	}
	if len(key.AllowedModels) > 0 && !slices.Contains(key.AllowedModels, model) {
		writeAIProxyError(w, http.StatusForbidden, "invalid_request_error", "model_not_allowed", "model is not allowed for this API key")
		return
	}

	if stream {
		// 强制要求网关返回最终的 usage 块，代理才能记账。
		payload["stream_options"] = json.RawMessage(`{"include_usage":true}`)
	}
	forwarded, err := json.Marshal(payload)
	if err != nil {
		writeAIProxyError(w, http.StatusBadRequest, "invalid_request_error", "invalid_request_body", "invalid request body")
		return
	}

	token, _, err := p.auth.IssueWorkspaceAI(key.OrgID, key.UserID, user.Roles)
	if err != nil {
		p.logger.Error("issue workspace AI gateway token", "err", err, "key_id", key.ID)
		writeAIProxyError(w, http.StatusInternalServerError, "api_error", "internal_error", "could not authorize the request")
		return
	}

	endpoint := strings.TrimRight(p.gatewayURL, "/") + "/v1/chat/completions"
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, endpoint, bytes.NewReader(forwarded))
	if err != nil {
		writeAIProxyError(w, http.StatusInternalServerError, "api_error", "internal_error", "could not build the gateway request")
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-Deos-Agent-Id", aiProxyAgentID)
	if appID != "" {
		req.Header.Set("X-Deos-App-Id", appID)
	}

	resp, err := p.client.Do(req)
	if err != nil {
		if errors.Is(err, context.Canceled) || r.Context().Err() != nil {
			return
		}
		p.logger.Error("call AI gateway", "err", err, "key_id", key.ID)
		writeAIProxyError(w, http.StatusBadGateway, "api_error", "ai_gateway_unavailable", "AI gateway is unavailable")
		return
	}
	defer resp.Body.Close()

	if contentType := resp.Header.Get("Content-Type"); contentType != "" {
		w.Header().Set("Content-Type", contentType)
	}
	if !stream {
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, aiProxyMaxBodyBytes+1))
		if readErr != nil {
			p.logger.Error("read AI gateway response", "err", readErr, "key_id", key.ID)
			writeAIProxyError(w, http.StatusBadGateway, "api_error", "ai_gateway_error", "could not read the AI gateway response")
			return
		}
		if len(body) > aiProxyMaxBodyBytes {
			writeAIProxyError(w, http.StatusBadGateway, "api_error", "ai_gateway_error", "AI gateway response is too large")
			return
		}
		w.WriteHeader(resp.StatusCode)
		_, _ = w.Write(body)
		p.consumeUsage(r, key.ID, aiProxyUsageFromJSON(body))
		return
	}

	w.WriteHeader(resp.StatusCode)
	p.consumeUsage(r, key.ID, p.relayStream(w, resp.Body))
}

// readAIProxyChatRequest 以原始字段保存请求体，避免丢弃应用使用的
// temperature、tools 等标准字段；只解析代理关心的 model 与 stream。
func readAIProxyChatRequest(w http.ResponseWriter, r *http.Request) (map[string]json.RawMessage, string, bool, bool) {
	extendReadDeadline(w)
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, aiProxyMaxBodyBytes))
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeAIProxyError(w, http.StatusRequestEntityTooLarge, "invalid_request_error", "request_too_large", "request body is too large")
		} else {
			writeAIProxyError(w, http.StatusBadRequest, "invalid_request_error", "invalid_request_body", "could not read request body")
		}
		return nil, "", false, false
	}
	var payload map[string]json.RawMessage
	if err := json.Unmarshal(body, &payload); err != nil || payload == nil {
		writeAIProxyError(w, http.StatusBadRequest, "invalid_request_error", "invalid_request_body", "expected a JSON object")
		return nil, "", false, false
	}

	var model string
	if raw, exists := payload["model"]; !exists || json.Unmarshal(raw, &model) != nil || strings.TrimSpace(model) == "" {
		writeAIProxyError(w, http.StatusBadRequest, "invalid_request_error", "invalid_request_body", "model is required")
		return nil, "", false, false
	}
	model = strings.TrimSpace(model)
	if encoded, err := json.Marshal(model); err == nil {
		payload["model"] = encoded
	}
	stream := false
	if raw, exists := payload["stream"]; exists {
		if err := json.Unmarshal(raw, &stream); err != nil {
			writeAIProxyError(w, http.StatusBadRequest, "invalid_request_error", "invalid_request_body", "stream must be a boolean")
			return nil, "", false, false
		}
	}
	return payload, model, stream, true
}

// relayStream 逐行转发 SSE 并在每个块后刷新，保证客户端实时看到增量输出。
func (p *aiProxy) relayStream(w http.ResponseWriter, body io.Reader) int64 {
	controller := http.NewResponseController(w)
	_ = controller.SetWriteDeadline(time.Time{})
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 64*1024), 1<<20)
	var tokens int64
	for scanner.Scan() {
		line := scanner.Bytes()
		if data, ok := aiProxySSEData(line); ok {
			if usage := aiProxyUsageFromJSON([]byte(data)); usage > 0 {
				tokens = usage
			}
		}
		if _, err := w.Write(line); err != nil {
			return tokens
		}
		if _, err := w.Write([]byte("\n")); err != nil {
			return tokens
		}
		_ = controller.Flush()
	}
	if err := scanner.Err(); err != nil {
		p.logger.Error("relay workspace AI stream", "err", err)
	}
	return tokens
}

// aiProxySSEData 返回 data: 行的载荷；[DONE] 与控制行返回 false。
func aiProxySSEData(line []byte) (string, bool) {
	if !bytes.HasPrefix(line, []byte("data:")) {
		return "", false
	}
	data := strings.TrimSpace(string(line[len("data:"):]))
	if data == "" || data == "[DONE]" {
		return "", false
	}
	return data, true
}

func aiProxyUsageFromJSON(raw []byte) int64 {
	var payload struct {
		Usage *gatewayUsage `json:"usage"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil || payload.Usage == nil {
		return 0
	}
	return int64(payload.Usage.TotalTokens)
}

func (p *aiProxy) consumeUsage(r *http.Request, keyID string, tokens int64) {
	if tokens <= 0 {
		return
	}
	// 流式请求若在最终 usage 块之前被客户端中断，代理拿不到用量，因此不记账。
	// 这是有意为之：网关的积分 reserve/settle 仍然为该次调用兜底，不会透支。
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), aiProxyConsumeTimeout)
	defer cancel()
	if err := p.keys.Consume(ctx, keyID, tokens); err != nil {
		// 响应已经发给客户端，记账失败只能记录，不能改写结果。
		p.logger.Error("consume workspace AI usage", "err", err, "key_id", keyID, "tokens", tokens)
	}
}

type aiProxyModel struct {
	ID          string `json:"id"`
	Object      string `json:"object"`
	OwnedBy     string `json:"owned_by"`
	DisplayName string `json:"display_name,omitempty"`
	Default     bool   `json:"default,omitempty"`
}

func (p *aiProxy) listModels(w http.ResponseWriter, r *http.Request) {
	key, _, ok := p.authenticate(w, r)
	if !ok {
		return
	}
	if !p.allowRate(key.OrgID, "key:"+key.ID, "workspace-ai-models", rateWorkspaceAIModels) {
		writeAIProxyRateLimit(w)
		return
	}

	catalog, err := p.officialChatModels(r.Context(), key.OrgID, key.UserID)
	if err != nil {
		writeAIProxyError(w, http.StatusServiceUnavailable, "api_error", "models_unavailable", "model catalog is unavailable")
		return
	}

	items := make([]aiProxyModel, 0, len(catalog))
	for _, model := range catalog {
		// allowed_models 为空表示 official chat 模型全集；非空时只暴露允许的子集。
		if len(key.AllowedModels) > 0 && !slices.Contains(key.AllowedModels, model.ID) {
			continue
		}
		items = append(items, aiProxyModel{
			ID:          model.ID,
			Object:      "model",
			OwnedBy:     "deos",
			DisplayName: model.DisplayName,
			Default:     p.defaultModel != "" && model.ID == p.defaultModel,
		})
	}
	writeJSON(w, http.StatusOK, struct {
		Object string         `json:"object"`
		Data   []aiProxyModel `json:"data"`
	}{Object: "list", Data: items})
}
