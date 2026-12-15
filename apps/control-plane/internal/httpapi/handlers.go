package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log/slog"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/buildinfo"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/employee"
	"github.com/deos/control-plane/internal/feishu"
	"github.com/deos/control-plane/internal/identity"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/workspaceai"
	"golang.org/x/crypto/bcrypt"
)

// Handlers 是所有 HTTP 处理器共享的根类型，只保留跨模块的核心依赖与中间件。
// 业务方法按产品模块挂在各自的结构上（见 modules.go），通过嵌入保持现有调用点不变。
type Handlers struct {
	coreDeps
	*authHandlers
	*appHandlers
	*workspaceHandlers
	*desktopHandlers
	*governanceHandlers
	*employeeHandlers
	*billingHandlers
}

type coreDeps struct {
	store               store.Store
	auth                *auth.Manager
	logger              *slog.Logger
	internalToken       string
	nodeAgentToken      string
	marginAlertPercent  float64
	aiGatewayURL        string
	httpClient          *http.Client
	webhookClient       *http.Client
	webhookAllowPrivate bool
	feishuClient        *feishu.Client
	desktopCancels      sync.Map
	rateLimiter         *rateLimiter
	checkCurrentAccount bool
	accountSessions     *identity.Sessions
	pilotEnforced       bool
	pilotOperators      map[string]struct{}
	billingTopUpMode    string
	billingOperators    map[string]struct{}
	modelOperators      map[string]bool
}

// Option 用于在不破坏既有构造函数调用的前提下扩展控制面配置。
type Option func(*Handlers)

// WithQiyaoCatalog serves releases staged by the deployment operator.
func WithQiyaoCatalog(directory string) Option {
	return func(h *Handlers) { h.qiyaoCatalog = directory }
}

// WithCurrentAccount checks session JWTs against current account status and grants.
func WithCurrentAccount() Option {
	return func(h *Handlers) { h.checkCurrentAccount = true }
}

func WithAccountSessions(sessions *identity.Sessions, offline time.Duration) Option {
	return func(h *Handlers) {
		h.accountSessions = sessions
		h.desktopOffline = offline
	}
}

func WithQiyaoWorker(worker *employee.RemoteWorker) Option {
	return func(h *Handlers) { h.qiyaoWorker = worker }
}

// WithWebhookAllowPrivate 允许回调地址解析到内网/回环地址，仅用于本地开发与测试。
func WithWebhookAllowPrivate(allow bool) Option {
	return func(h *Handlers) {
		h.webhookAllowPrivate = allow
	}
}

// WithNodeAgentToken 设置控制面 HTTP 处理器访问 node-agent 时使用的令牌
// （终端和 Web 代理）。为空时沿用网关内部令牌，保持既有共享令牌部署不变。
func WithNodeAgentToken(token string) Option {
	return func(h *Handlers) {
		if token != "" {
			h.nodeAgentToken = token
		}
	}
}

// WithWorkspaceAIKeys 启用个人工作区 AI 密钥管理接口；未配置时相关接口返回 503。
func WithWorkspaceAIKeys(service *workspaceai.Service) Option {
	return func(h *Handlers) { h.workspaceAIKeys = service }
}

func NewHandlers(
	st store.Store,
	authManager *auth.Manager,
	logger *slog.Logger,
	internalToken string,
	marginAlertPercent float64,
	aiGatewayURL string,
	opts ...Option,
) *Handlers {
	handlers := &Handlers{
		coreDeps: coreDeps{
			store:              st,
			auth:               authManager,
			logger:             logger,
			internalToken:      internalToken,
			marginAlertPercent: marginAlertPercent,
			aiGatewayURL:       strings.TrimRight(aiGatewayURL, "/"),
			httpClient:         &http.Client{},
			webhookClient:      &http.Client{Timeout: 5 * time.Second},
			rateLimiter:        newRateLimiter(),
			billingTopUpMode:   billingTopUpModeOperators,
			billingOperators:   map[string]struct{}{},
		},
	}
	handlers.initModules()
	for _, opt := range opts {
		opt(handlers)
	}
	// Node-agent calls default to the gateway internal token so existing
	// deployments that share one token keep working.
	if handlers.nodeAgentToken == "" {
		handlers.nodeAgentToken = handlers.internalToken
	}
	handlers.feishuClient = feishu.NewClient(handlers.webhookAllowPrivate)
	return handlers
}

type loginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

type loginUser struct {
	ID          string   `json:"id"`
	OrgID       string   `json:"orgId"`
	OrgName     string   `json:"orgName,omitempty"`
	Email       string   `json:"email"`
	DisplayName string   `json:"displayName"`
	Roles       []string `json:"roles"`
	Permissions []string `json:"permissions"`
	DataScope   string   `json:"dataScope"`
	Department  string   `json:"department,omitempty"`
}

type loginResponse struct {
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expiresAt"`
	User      loginUser `json:"user"`
}

type installRequest struct {
	Version   string   `json:"version"`
	Scopes    []string `json:"scopes"`
	Subscribe bool     `json:"subscribe"`
}

func (h *Handlers) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *Handlers) ready(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := h.store.Ping(ctx); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "not_ready"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ready"})
}

func (h *Handlers) version(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{
		"service": "control-plane",
		"version": buildinfo.Version,
	})
}

func (h *Handlers) login(w http.ResponseWriter, r *http.Request) {
	accountResponseHeaders(w)
	if h.accountSessions != nil && !sameAccountOrigin(r) {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "cross-origin sign-in", traceIDFrom(r.Context()))
		return
	}
	var req loginRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	user, status, code, message := h.authenticatePassword(r, req)
	if status != 0 {
		if status == http.StatusTooManyRequests {
			w.Header().Set("Retry-After", "60")
		}
		writeError(w, status, code, message, traceIDFrom(r.Context()))
		return
	}
	if h.accountSessions != nil {
		session, err := h.startBrowserSession(w, r, user)
		if err != nil {
			h.writeAccountError(w, r, err)
			return
		}
		h.respondAccountToken(w, r, session, "")
		return
	}
	token, expiresAt, err := h.auth.Issue(user)
	if err != nil {
		h.writeAccountError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, loginResponse{Token: token, ExpiresAt: expiresAt, User: loginProfile(user)})
}

func (h *Handlers) authenticatePassword(r *http.Request, req loginRequest) (domain.LoginUser, int, string, string) {
	req.Email = strings.TrimSpace(strings.ToLower(req.Email))
	if req.Email == "" || len(req.Email) > 320 || req.Password == "" || len(req.Password) > 72 {
		return domain.LoginUser{}, http.StatusBadRequest, "VALIDATION_ERROR", "email and password are required"
	}
	if h.checkCurrentAccount && (!h.rateLimiter.allow("login-ip|"+clientIP(r), rateLoginSource) ||
		!h.rateLimiter.allow("login-account|"+req.Email, rateLogin)) {
		return domain.LoginUser{}, http.StatusTooManyRequests, "RATE_LIMITED", "too many login attempts"
	}

	user, err := h.store.LoginLookup(r.Context(), req.Email)
	if errors.Is(err, store.ErrNotFound) {
		return domain.LoginUser{}, http.StatusUnauthorized, "INVALID_CREDENTIALS", "invalid email or password"
	}
	if err != nil {
		h.logger.Error("lookup sign-in account", "err", err, "trace_id", traceIDFrom(r.Context()))
		return domain.LoginUser{}, http.StatusServiceUnavailable, "ACCOUNT_UNAVAILABLE", "account service unavailable"
	}
	if err := bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(req.Password)); err != nil {
		return domain.LoginUser{}, http.StatusUnauthorized, "INVALID_CREDENTIALS", "invalid email or password"
	}
	if first, second, conflict := domain.AdminRoleConflict(user.Roles); conflict {
		return domain.LoginUser{}, http.StatusForbidden, "ROLE_CONFLICT", "roles " + first + " and " + second + " are mutually exclusive"
	}
	return user, 0, "", ""
}

func loginProfile(user domain.LoginUser) loginUser {
	return loginUser{
		ID:          user.ID,
		OrgID:       user.OrgID,
		Email:       user.Email,
		DisplayName: user.DisplayName,
		Roles:       user.Roles,
		Permissions: domain.EffectivePermissions(user.Roles, user.RolePermissions),
		DataScope:   normalizeDataScope(user.DataScope),
		Department:  user.Department,
	}
}

func (m *authHandlers) me(w http.ResponseWriter, r *http.Request) {
	claims := claimsFrom(r.Context())
	user, err := m.store.GetUser(r.Context(), claims.OrgID, claims.Subject)
	if err != nil {
		m.writeStoreError(w, r, err, "USER_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, user)
}

func (m *appHandlers) listApps(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	apps, err := m.store.ListApps(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":       apps,
		"coreVersion": domain.CoreVersion,
	})
}

func (m *appHandlers) installApp(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	appID := r.PathValue("appId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionAppInstall)) {
		return
	}

	idempotencyKey := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if idempotencyKey == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "Idempotency-Key is required", traceIDFrom(r.Context()))
		return
	}

	var req installRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}

	scopes := append([]string(nil), req.Scopes...)
	sort.Strings(scopes)
	hashInput := appID + "|" + req.Version + "|" + strings.Join(scopes, ",")
	if req.Subscribe {
		hashInput += "|subscribe"
	}
	digest := sha256.Sum256([]byte(hashInput))

	install, replayed, err := m.store.InstallApp(
		r.Context(),
		orgID,
		claims.Subject,
		appID,
		req.Version,
		traceIDFrom(r.Context()),
		idempotencyKey,
		hex.EncodeToString(digest[:]),
		req.Scopes,
		req.Subscribe,
	)
	if err != nil {
		if errors.Is(err, store.ErrCoreVersionTooLow) {
			writeError(w, http.StatusConflict, "CORE_VERSION_TOO_LOW",
				strings.TrimPrefix(err.Error(), store.ErrCoreVersionTooLow.Error()+": "),
				traceIDFrom(r.Context()))
			return
		}
		m.writeStoreError(w, r, err, "APP_NOT_FOUND")
		return
	}
	if replayed {
		w.Header().Set("Idempotent-Replay", "true")
	}
	writeJSON(w, http.StatusCreated, install)
}

func (m *appHandlers) uninstallApp(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	appID := r.PathValue("appId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionAppInstall)) {
		return
	}
	if err := m.store.UninstallApp(r.Context(), orgID, claims.Subject, appID, traceIDFrom(r.Context())); err != nil {
		if errors.Is(err, store.ErrCoreAppProtected) {
			writeError(w, http.StatusConflict, "CORE_APP_PROTECTED",
				"app store is the tenant entry and cannot be uninstalled", traceIDFrom(r.Context()))
			return
		}
		m.writeStoreError(w, r, err, "APP_NOT_FOUND")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *appHandlers) createGrant(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	appID := r.PathValue("appId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionAppGrant)) {
		return
	}

	var req domain.GrantRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	if req.SubjectID == "" || len(req.Scopes) == 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "subjectId and scopes are required", traceIDFrom(r.Context()))
		return
	}
	if req.ExpiresAt != nil && req.ExpiresAt.Before(time.Now().UTC()) {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "expiresAt must be in the future", traceIDFrom(r.Context()))
		return
	}

	grant, err := m.store.CreateGrant(r.Context(), orgID, claims.Subject, appID, traceIDFrom(r.Context()), req)
	if err != nil {
		m.writeStoreError(w, r, err, "INSTALL_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusCreated, grant)
}

// parseAuditTime 解析 RFC3339 时间参数，空值表示不限制。
func parseAuditTime(raw string) (*time.Time, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	parsed, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return nil, err
	}
	utc := parsed.UTC()
	return &utc, nil
}

func (m *governanceHandlers) listAudit(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionAuditRead)) {
		return
	}

	limit := parseIntDefault(r.URL.Query().Get("limit"), 50)
	offset := parseIntDefault(r.URL.Query().Get("offset"), 0)
	if limit < 1 || limit > 200 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "limit must be between 1 and 200", traceIDFrom(r.Context()))
		return
	}
	if offset < 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "offset must be non-negative", traceIDFrom(r.Context()))
		return
	}
	from, err := parseAuditTime(r.URL.Query().Get("from"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "from must be an RFC3339 timestamp", traceIDFrom(r.Context()))
		return
	}
	to, err := parseAuditTime(r.URL.Query().Get("to"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "to must be an RFC3339 timestamp", traceIDFrom(r.Context()))
		return
	}

	filter := domain.NormalizeAuditFilter(domain.AuditFilter{
		Limit:        limit,
		Offset:       offset,
		Action:       r.URL.Query().Get("action"),
		ResourceType: r.URL.Query().Get("resourceType"),
		ActorID:      r.URL.Query().Get("actorId"),
		From:         from,
		To:           to,
	})
	entries, err := m.store.ListAudit(r.Context(), orgID, filter)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	response := map[string]any{
		"items":  entries,
		"limit":  filter.Limit,
		"offset": filter.Offset,
	}
	if filter.Action != "" {
		response["action"] = filter.Action
	}
	if filter.ResourceType != "" {
		response["resourceType"] = filter.ResourceType
	}
	if filter.ActorID != "" {
		response["actorId"] = filter.ActorID
	}
	if filter.From != nil {
		response["from"] = filter.From
	}
	if filter.To != nil {
		response["to"] = filter.To
	}
	writeJSON(w, http.StatusOK, response)
}

func (m *governanceHandlers) verifyAudit(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionAuditRead)) {
		return
	}
	verification, err := m.store.VerifyAudit(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, verification)
}

type auditAnchorResponse struct {
	OrgID       string     `json:"orgId"`
	Algorithm   string     `json:"algorithm"`
	HeadHash    string     `json:"headHash"`
	EntryCount  int        `json:"entryCount"`
	LatestAt    *time.Time `json:"latestAt,omitempty"`
	GeneratedAt time.Time  `json:"generatedAt"`
	VerifyPath  string     `json:"verifyPath"`
}

func (m *governanceHandlers) auditAnchor(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionAuditRead)) {
		return
	}
	anchor, err := m.store.AuditAnchor(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, auditAnchorResponse{
		OrgID:       anchor.OrgID,
		Algorithm:   "sha256",
		HeadHash:    anchor.HeadHash,
		EntryCount:  anchor.EntryCount,
		LatestAt:    anchor.LatestAt,
		GeneratedAt: time.Now().UTC(),
		VerifyPath:  "/v1/orgs/" + orgID + "/audit/verify",
	})
}

func (h *Handlers) writeStoreError(w http.ResponseWriter, r *http.Request, err error, notFoundCode string) {
	traceID := traceIDFrom(r.Context())
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, notFoundCode, "not found", traceID)
	case errors.Is(err, store.ErrSelfApproval):
		writeError(w, http.StatusForbidden, "SELF_APPROVAL_FORBIDDEN",
			"requester cannot decide their own approval", traceID)
	case errors.Is(err, store.ErrVersionConflict):
		writeError(w, http.StatusConflict, "VERSION_CONFLICT",
			"record version does not match the current version", traceID)
	case errors.Is(err, store.ErrQuotaExceeded):
		writeError(w, http.StatusConflict, "QUOTA_EXCEEDED",
			"personal app data quota exceeded", traceID)
	case errors.Is(err, store.ErrPayloadTooLarge):
		writeError(w, http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE",
			"record data exceeds the size limit", traceID)
	case errors.Is(err, store.ErrConflict):
		writeError(w, http.StatusConflict, "CONFLICT", "resource already exists", traceID)
	case errors.Is(err, store.ErrValidation):
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request", traceID)
	case errors.Is(err, store.ErrIdempotencyConflict):
		writeError(w, http.StatusConflict, "IDEMPOTENCY_CONFLICT", "idempotency key reused with different request", traceID)
	case errors.Is(err, store.ErrInsufficientBalance):
		writeError(w, http.StatusPaymentRequired, "INSUFFICIENT_BALANCE", "insufficient balance", traceID)
	case errors.Is(err, store.ErrBudgetExceeded):
		writeError(w, http.StatusPaymentRequired, "BUDGET_EXCEEDED", "budget exceeded", traceID)
	case errors.Is(err, store.ErrForbidden):
		writeError(w, http.StatusForbidden, "FORBIDDEN", "forbidden", traceID)
	case errors.Is(err, store.ErrTooFrequent):
		writeError(w, http.StatusTooManyRequests, "TOO_MANY_REQUESTS", "operation is too frequent", traceID)
	default:
		h.logger.Error("request failed", "err", err, "trace_id", traceID)
		writeError(w, http.StatusInternalServerError, "INTERNAL", "internal error", traceID)
	}
}

func parseIntDefault(raw string, fallback int) int {
	if raw == "" {
		return fallback
	}
	value, err := strconv.Atoi(raw)
	if err != nil {
		return fallback
	}
	return value
}
