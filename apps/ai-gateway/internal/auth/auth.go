// Package auth verifies access tokens issued by the control plane. The
// gateway never mints tokens; it only validates org/sub/roles claims so that
// every model call is attributed to a tenant.
package auth

import (
	"errors"

	"github.com/golang-jwt/jwt/v5"
)

const issuer = "deos-control-plane"

var ErrInvalidToken = errors.New("invalid token")

type Claims struct {
	OrgID string   `json:"org"`
	Roles []string `json:"roles"`
	jwt.RegisteredClaims
}

type Verifier struct {
	secret []byte
}

func NewVerifier(secret string) *Verifier {
	return &Verifier{secret: []byte(secret)}
}

func (v *Verifier) Verify(raw string) (*Claims, error) {
	if raw == "" {
		return nil, ErrInvalidToken
	}
	claims := &Claims{}
	token, err := jwt.ParseWithClaims(
		raw,
		claims,
		func(token *jwt.Token) (any, error) {
			if token.Method.Alg() != jwt.SigningMethodHS256.Alg() {
				return nil, ErrInvalidToken
			}
			return v.secret, nil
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
