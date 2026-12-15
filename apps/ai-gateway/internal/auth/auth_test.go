package auth

import (
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const testSecret = "test-secret"

func sign(t *testing.T, secret string, claims jwt.MapClaims) string {
	t.Helper()
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte(secret))
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	return token
}

func validClaims() jwt.MapClaims {
	return jwt.MapClaims{
		"iss":   "deos-control-plane",
		"sub":   "user-1",
		"org":   "org-1",
		"roles": []string{"owner"},
		"iat":   time.Now().Add(-time.Minute).Unix(),
		"exp":   time.Now().Add(time.Minute).Unix(),
	}
}

func TestVerifyValidToken(t *testing.T) {
	verifier := NewVerifier(testSecret)
	claims, err := verifier.Verify(sign(t, testSecret, validClaims()))
	if err != nil {
		t.Fatalf("Verify: %v", err)
	}
	if claims.OrgID != "org-1" || claims.Subject != "user-1" {
		t.Fatalf("claims = %+v", claims)
	}
	if len(claims.Roles) != 1 || claims.Roles[0] != "owner" {
		t.Fatalf("roles = %v", claims.Roles)
	}
}

func TestVerifyRejectsInvalidTokens(t *testing.T) {
	verifier := NewVerifier(testSecret)

	expired := validClaims()
	expired["exp"] = time.Now().Add(-time.Minute).Unix()

	wrongIssuer := validClaims()
	wrongIssuer["iss"] = "someone-else"

	missingOrg := validClaims()
	delete(missingOrg, "org")

	cases := []struct {
		name  string
		token string
	}{
		{name: "empty", token: ""},
		{name: "garbage", token: "not-a-jwt"},
		{name: "wrong secret", token: sign(t, "other-secret", validClaims())},
		{name: "expired", token: sign(t, testSecret, expired)},
		{name: "wrong issuer", token: sign(t, testSecret, wrongIssuer)},
		{name: "missing org", token: sign(t, testSecret, missingOrg)},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := verifier.Verify(tc.token); err == nil {
				t.Fatalf("expected error")
			}
		})
	}
}
