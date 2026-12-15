package auth

import (
	"errors"
	"fmt"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/golang-jwt/jwt/v5"
)

const issuer = "deos-control-plane"
const gatewayTaskAudience = "deos-ai-gateway-task"

// workspaceAITokenTTL 是控制面代理调用 AI 网关时签发的短时令牌有效期，
// 与会话 TTL 无关。
const workspaceAITokenTTL = 5 * time.Minute

var ErrInvalidToken = errors.New("invalid token")

type Claims struct {
	OrgID string   `json:"org"`
	Roles []string `json:"roles"`
	// Permissions 是登录时计算出的有效权限点，包含系统角色与自定义角色。
	// 旧令牌没有该字段时，会回退到系统角色映射，保证升级期间兼容。
	Permissions     []string   `json:"perms,omitempty"`
	DataScope       string     `json:"scope,omitempty"`
	Department      string     `json:"dept,omitempty"`
	RolesValidUntil *time.Time `json:"rve,omitempty"`
	SessionID       string     `json:"sid,omitempty"`
	jwt.RegisteredClaims
}

type Manager struct {
	secret []byte
	ttl    time.Duration
}

func NewManager(secret string, ttl time.Duration) *Manager {
	return &Manager{secret: []byte(secret), ttl: ttl}
}

func (m *Manager) Issue(user domain.LoginUser) (string, time.Time, error) {
	return m.IssueForSession(user, "")
}

func (m *Manager) IssueForSession(user domain.LoginUser, sessionID string) (string, time.Time, error) {
	return m.issue(user, sessionID, nil)
}

func (m *Manager) IssueGatewayTask(user domain.LoginUser) (string, time.Time, error) {
	return m.issue(user, "", jwt.ClaimStrings{gatewayTaskAudience})
}

// IssueWorkspaceAI 为控制面 AI 代理签发调用网关的短时令牌：无 audience、
// 无会话 ID，有效期固定为 workspaceAITokenTTL。
func (m *Manager) IssueWorkspaceAI(orgID, userID string, roles []string) (string, time.Time, error) {
	user := domain.LoginUser{ID: userID, OrgID: orgID, Roles: roles}
	return m.issueWithTTL(user, "", nil, workspaceAITokenTTL)
}

func GatewayTaskOnly(claims *Claims) bool {
	for _, audience := range claims.Audience {
		if audience == gatewayTaskAudience {
			return true
		}
	}
	return false
}

func (m *Manager) issue(user domain.LoginUser, sessionID string, audience jwt.ClaimStrings) (string, time.Time, error) {
	return m.issueWithTTL(user, sessionID, audience, m.ttl)
}

func (m *Manager) issueWithTTL(user domain.LoginUser, sessionID string, audience jwt.ClaimStrings, ttl time.Duration) (string, time.Time, error) {
	now := time.Now().UTC()
	expiresAt := now.Add(ttl)
	permissions := domain.EffectivePermissions(user.Roles, user.RolePermissions)
	scope := user.DataScope
	if scope == "" {
		scope = "all"
	}
	claims := Claims{
		OrgID:           user.OrgID,
		Roles:           user.Roles,
		Permissions:     permissions,
		DataScope:       scope,
		Department:      user.Department,
		RolesValidUntil: user.RolesValidUntil,
		SessionID:       sessionID,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    issuer,
			Subject:   user.ID,
			Audience:  audience,
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(expiresAt),
		},
	}

	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	signed, err := token.SignedString(m.secret)
	if err != nil {
		return "", time.Time{}, fmt.Errorf("sign token: %w", err)
	}
	return signed, expiresAt, nil
}

func (m *Manager) Parse(raw string) (*Claims, error) {
	claims := &Claims{}
	token, err := jwt.ParseWithClaims(
		raw,
		claims,
		func(token *jwt.Token) (any, error) {
			if token.Method.Alg() != jwt.SigningMethodHS256.Alg() {
				return nil, ErrInvalidToken
			}
			return m.secret, nil
		},
		jwt.WithIssuer(issuer),
		jwt.WithExpirationRequired(),
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
	)
	if err != nil || !token.Valid {
		return nil, ErrInvalidToken
	}
	if claims.Subject == "" || claims.OrgID == "" {
		return nil, ErrInvalidToken
	}
	return claims, nil
}

func HasRole(claims *Claims, role string) bool {
	for _, candidate := range claims.Roles {
		if candidate == role {
			return true
		}
	}
	return false
}

func HasAnyRole(claims *Claims, roles ...string) bool {
	for _, role := range roles {
		if HasRole(claims, role) {
			return true
		}
	}
	return false
}

// EffectivePermissions 返回令牌权限点；旧令牌没有权限点时回退到系统角色映射。
func EffectivePermissions(claims *Claims) []string {
	if len(claims.Permissions) > 0 {
		return claims.Permissions
	}
	return domain.EffectivePermissions(claims.Roles, nil)
}

// HasPermission 判断令牌是否拥有指定权限点。
func HasPermission(claims *Claims, permission string) bool {
	return domain.HasPermission(EffectivePermissions(claims), permission)
}

// RolesExpired 判断临时角色授权是否已到期，到期令牌需要重新登录换取新权限。
func RolesExpired(claims *Claims, now time.Time) bool {
	return claims.RolesValidUntil != nil && !claims.RolesValidUntil.After(now)
}

// SyntheticClaims 为个人访问令牌构造与 JWT 等价的请求身份，供现有 requireOrg /
// requirePermission 逻辑复用。令牌本身的校验在存储层完成。
func SyntheticClaims(
	orgID, userID string,
	roles, customPermissions []string,
	dataScope, department string,
	rolesValidUntil *time.Time,
) *Claims {
	return &Claims{
		OrgID:           orgID,
		Roles:           append([]string(nil), roles...),
		Permissions:     domain.EffectivePermissions(roles, customPermissions),
		DataScope:       dataScope,
		Department:      department,
		RolesValidUntil: rolesValidUntil,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:  issuer,
			Subject: userID,
		},
	}
}
