package httpapi

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/identity"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
)

type contextKey string

const (
	traceKey    contextKey = "trace_id"
	claimsKey   contextKey = "claims"
	rawTokenKey contextKey = "raw_token"
	patKey      contextKey = "pat_principal"
)

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

func (r *statusRecorder) Write(body []byte) (int, error) {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	return r.ResponseWriter.Write(body)
}

// Unwrap exposes the underlying writer so http.NewResponseController can reach
// deadline and flush support through the trace wrapper.
func (r *statusRecorder) Unwrap() http.ResponseWriter {
	return r.ResponseWriter
}

// Flush 透传底层 Flusher，保证 SSE 在 trace 中间件包裹后仍能逐帧输出。
func (r *statusRecorder) Flush() {
	if flusher, ok := r.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

// Hijack 透传底层 Hijacker，保证 WebSocket 在 trace 中间件包裹后仍能升级连接。
func (r *statusRecorder) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	hijacker, ok := r.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, errors.New("underlying ResponseWriter does not support hijacking")
	}
	return hijacker.Hijack()
}

func withTrace(logger *slog.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		traceID := uuid.NewString()
		w.Header().Set("X-Trace-Id", traceID)
		ctx := context.WithValue(r.Context(), traceKey, traceID)
		recorder := &statusRecorder{ResponseWriter: w, status: http.StatusOK}

		start := time.Now()
		next.ServeHTTP(recorder, r.WithContext(ctx))
		logger.Info("http request",
			"method", r.Method,
			"path", r.URL.Path,
			"status", recorder.status,
			"duration_ms", time.Since(start).Milliseconds(),
			"trace_id", traceID,
		)
	})
}

func traceIDFrom(ctx context.Context) string {
	value, _ := ctx.Value(traceKey).(string)
	return value
}

func (h *Handlers) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		raw := bearerToken(r)
		if raw == "" {
			writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "missing bearer token", traceIDFrom(r.Context()))
			return
		}

		var (
			claims    *auth.Claims
			principal *domain.PATPrincipal
		)
		if strings.HasPrefix(raw, patPrefix) {
			// 个人访问令牌：只能访问桌面协作命名空间，避免把长期令牌变成万能钥匙。
			if !patPathAllowed(r.URL.Path) {
				writeError(w, http.StatusForbidden, "PAT_SCOPE_FORBIDDEN",
					"personal access token can only access desktop or agent endpoints", traceIDFrom(r.Context()))
				return
			}
			resolved, err := h.store.ResolvePersonalAccessToken(r.Context(), PATTokenHash(raw))
			if err != nil {
				writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED",
					"invalid or expired personal access token", traceIDFrom(r.Context()))
				return
			}
			principal = &resolved
			claims = auth.SyntheticClaims(
				resolved.OrgID, resolved.UserID, resolved.Roles, resolved.RolePermissions,
				resolved.DataScope, resolved.Department, resolved.RolesValidUntil,
			)
		} else {
			parsed, err := h.auth.Parse(raw)
			if err != nil {
				writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "invalid or expired token", traceIDFrom(r.Context()))
				return
			}
			claims = parsed
			if auth.GatewayTaskOnly(claims) {
				writeError(w, http.StatusForbidden, "GATEWAY_TASK_SCOPE", "credential is limited to the model gateway", traceIDFrom(r.Context()))
				return
			}
			if claims.SessionID != "" {
				if h.accountSessions == nil {
					writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "session unavailable", traceIDFrom(r.Context()))
					return
				}
				if err := h.accountSessions.Check(r.Context(), claims.SessionID, claims.OrgID, claims.Subject); err != nil {
					if errors.Is(err, identity.ErrInvalid) {
						writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "session revoked or expired", traceIDFrom(r.Context()))
					} else {
						h.writeStoreError(w, r, err, "SESSION_UNAVAILABLE")
					}
					return
				}
			}
			if h.checkCurrentAccount {
				user, err := h.store.GetUser(r.Context(), claims.OrgID, claims.Subject)
				if errors.Is(err, store.ErrNotFound) || (err == nil && user.Status != "active") {
					writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "account is unavailable", traceIDFrom(r.Context()))
					return
				}
				if err != nil {
					h.writeStoreError(w, r, err, "USER_NOT_FOUND")
					return
				}
				claims.Roles = user.Roles
				claims.Permissions = user.Permissions
				claims.DataScope = normalizeDataScope(user.DataScope)
				claims.Department = user.Department
			}
		}

		// 临时授权到期后令牌立即失效：用户重新登录即可获得最新角色与权限，
		// 避免带到期时间的授权在 JWT TTL 内继续生效。
		if auth.RolesExpired(claims, time.Now().UTC()) {
			writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED",
				"roles expired, please sign in again", traceIDFrom(r.Context()))
			return
		}

		ctx := context.WithValue(r.Context(), claimsKey, claims)
		ctx = context.WithValue(ctx, rawTokenKey, raw)
		if principal != nil {
			ctx = context.WithValue(ctx, patKey, principal)
		}
		next(w, r.WithContext(ctx))
	}
}

// patPathAllowed 限定个人令牌可访问的路径：/v1/me 与 /v1/orgs/{orgId}/desktop|agent/**。
func patPathAllowed(path string) bool {
	if path == "/v1/me" {
		return true
	}
	segments := strings.Split(strings.Trim(path, "/"), "/")
	if len(segments) < 5 || segments[0] != "v1" || segments[1] != "orgs" {
		return false
	}
	switch segments[3] {
	case "desktop", "agent", "notifications":
		return true
	default:
		return false
	}
}

// PATTokenHash 返回令牌的 SHA-256 十六进制摘要，数据库只保存该值。
func PATTokenHash(raw string) string {
	digest := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(digest[:])
}

func patPrincipalFrom(ctx context.Context) *domain.PATPrincipal {
	principal, _ := ctx.Value(patKey).(*domain.PATPrincipal)
	return principal
}

// requireTokenScope 对个人令牌校验作用域；JWT 会话用户沿用角色权限，不受影响。
func (h *Handlers) requireTokenScope(w http.ResponseWriter, r *http.Request, scope string) bool {
	principal := patPrincipalFrom(r.Context())
	if principal == nil {
		return true
	}
	for _, candidate := range principal.Scopes {
		if candidate == scope {
			return true
		}
	}
	writeError(w, http.StatusForbidden, "PAT_SCOPE_FORBIDDEN",
		"personal access token missing scope "+scope, traceIDFrom(r.Context()))
	return false
}

func bearerToken(r *http.Request) string {
	header := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(header) < len("Bearer ") || !strings.EqualFold(header[:len("Bearer ")], "Bearer ") {
		return ""
	}
	return strings.TrimSpace(header[len("Bearer "):])
}

func claimsFrom(ctx context.Context) *auth.Claims {
	claims, _ := ctx.Value(claimsKey).(*auth.Claims)
	return claims
}

// rawTokenFrom 返回当前请求的原始 JWT，用于以调用者身份代理 AI 网关请求，
// 保证网关侧计费与审计归属到同一租户和用户。
func rawTokenFrom(ctx context.Context) string {
	token, _ := ctx.Value(rawTokenKey).(string)
	return token
}

func (h *Handlers) requireOrg(w http.ResponseWriter, r *http.Request, orgID string) (*auth.Claims, bool) {
	claims := claimsFrom(r.Context())
	if claims == nil {
		writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "missing claims", traceIDFrom(r.Context()))
		return nil, false
	}
	if claims.OrgID != orgID {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "tenant mismatch", traceIDFrom(r.Context()))
		return nil, false
	}
	return claims, true
}

func (h *Handlers) requireRoles(w http.ResponseWriter, r *http.Request, roles ...string) bool {
	claims := claimsFrom(r.Context())
	if claims == nil {
		writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "missing claims", traceIDFrom(r.Context()))
		return false
	}
	if !auth.HasAnyRole(claims, roles...) {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "insufficient role", traceIDFrom(r.Context()))
		return false
	}
	return true
}

// requirePermission 是 M10.4 起的统一鉴权入口：端点不再硬编码角色，
// 而是校验登录时计算出的权限点，从而支持租户自定义角色。
func (h *Handlers) requirePermission(w http.ResponseWriter, r *http.Request, permission string) bool {
	claims := claimsFrom(r.Context())
	if claims == nil {
		writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "missing claims", traceIDFrom(r.Context()))
		return false
	}
	if !auth.HasPermission(claims, permission) {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "missing permission "+permission, traceIDFrom(r.Context()))
		return false
	}
	return true
}

// requireBusinessWrite allows tenant administrators and regular business
// members. Auditors and the three separated-administration roles are read-only
// for business data.
func (h *Handlers) requireBusinessWrite(w http.ResponseWriter, r *http.Request) bool {
	return h.requireRoles(w, r, "owner", "admin", "viewer")
}
