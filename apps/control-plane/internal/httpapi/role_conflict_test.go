package httpapi

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

type conflictingRoleStore struct {
	store.Store
}

func (s conflictingRoleStore) LoginLookup(ctx context.Context, email string) (domain.LoginUser, error) {
	user, err := s.Store.LoginLookup(ctx, email)
	if err != nil {
		return user, err
	}
	user.Roles = []string{"sysadmin", "secadmin"}
	return user, nil
}

func TestLoginRejectsConflictingAdminRoles(t *testing.T) {
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(
		slog.Default(),
		conflictingRoleStore{store.NewMemory()},
		manager,
		internalToken,
		12,
		testGatewayURL,
	)

	recorder := doJSON(t, router, http.MethodPost, "/v1/auth/login", "", "", map[string]string{
		"email":    "demo@deos.local",
		"password": "demo1234",
	})
	if recorder.Code != http.StatusForbidden {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var body errorBody
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if body.Code != "ROLE_CONFLICT" {
		t.Fatalf("code = %q, want ROLE_CONFLICT", body.Code)
	}
}
