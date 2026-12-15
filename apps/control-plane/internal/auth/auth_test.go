package auth

import (
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func testUser() domain.LoginUser {
	return domain.LoginUser{
		ID:    "00000000-0000-0000-0000-000000000002",
		OrgID: "00000000-0000-0000-0000-000000000001",
		Email: "demo@deos.local",
		Roles: []string{"owner"},
	}
}

func TestIssueAndParse(t *testing.T) {
	manager := NewManager("test-secret", 15*time.Minute)
	token, expiresAt, err := manager.Issue(testUser())
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}
	if token == "" || expiresAt.Before(time.Now()) {
		t.Fatalf("unexpected token result")
	}

	claims, err := manager.Parse(token)
	if err != nil {
		t.Fatalf("parse token: %v", err)
	}
	if claims.Subject != testUser().ID || claims.OrgID != testUser().OrgID {
		t.Fatalf("unexpected claims: %+v", claims)
	}
	if !HasRole(claims, "owner") || HasRole(claims, "admin") {
		t.Fatalf("unexpected role check")
	}
}

func TestParseRejectsWrongSecret(t *testing.T) {
	issuer := NewManager("secret-a", 15*time.Minute)
	verifier := NewManager("secret-b", 15*time.Minute)

	token, _, err := issuer.Issue(testUser())
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}
	if _, err := verifier.Parse(token); err == nil {
		t.Fatalf("expected invalid token")
	}
}

func TestIssueWorkspaceAI(t *testing.T) {
	// Manager 的会话 TTL 明显长于 5 分钟，用于确认工作区 AI 令牌不依赖 m.ttl。
	manager := NewManager("test-secret", 15*time.Minute)
	orgID := "00000000-0000-0000-0000-000000000001"
	userID := "00000000-0000-0000-0000-000000000002"

	token, expiresAt, err := manager.IssueWorkspaceAI(orgID, userID, []string{"owner", "developer"})
	if err != nil {
		t.Fatalf("issue workspace AI token: %v", err)
	}
	if token == "" {
		t.Fatalf("expected non-empty token")
	}

	claims, err := manager.Parse(token)
	if err != nil {
		t.Fatalf("parse workspace AI token: %v", err)
	}
	if claims.OrgID != orgID {
		t.Fatalf("unexpected org claim: %q", claims.OrgID)
	}
	if claims.Subject != userID {
		t.Fatalf("unexpected subject claim: %q", claims.Subject)
	}
	if len(claims.Roles) != 2 || claims.Roles[0] != "owner" || claims.Roles[1] != "developer" {
		t.Fatalf("unexpected roles claim: %v", claims.Roles)
	}
	if claims.SessionID != "" {
		t.Fatalf("expected empty session id, got %q", claims.SessionID)
	}
	if GatewayTaskOnly(claims) || len(claims.Audience) != 0 {
		t.Fatalf("expected no gateway-task audience, got %v", claims.Audience)
	}

	now := time.Now()
	if claims.ExpiresAt == nil {
		t.Fatalf("expected expiration")
	}
	remaining := claims.ExpiresAt.Time.Sub(now)
	if remaining < 4*time.Minute || remaining > 6*time.Minute {
		t.Fatalf("expected expiration in 4-6 minutes, got %v", remaining)
	}
	if expiresAt.Before(now.Add(4*time.Minute)) || expiresAt.After(now.Add(6*time.Minute)) {
		t.Fatalf("expected returned expiry in 4-6 minutes, got %v", expiresAt.Sub(now))
	}
}

func TestExpiredTokenRejected(t *testing.T) {
	manager := NewManager("test-secret", -time.Minute)
	token, _, err := manager.Issue(testUser())
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}
	if _, err := manager.Parse(token); err == nil {
		t.Fatalf("expected expired token to be rejected")
	}
}
