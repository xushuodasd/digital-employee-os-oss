package httpapi

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/testdb"
)

// TestPostgresDAST exercises the HTTP surface against a real Postgres app role
// (RLS enabled). It focuses on injection payloads, auth bypass, oversized
// bodies and cross-tenant access. Use cmd/test-postgres to run it.
func TestPostgresDAST(t *testing.T) {
	router, migrationPool := setupPostgresDAST(t)
	ctx := context.Background()
	owner := login(t, router, "demo@deos.local", "demo1234")
	other := login(t, router, "other@deos.local", "other1234")
	base := "/v1/orgs/" + demoOrgID

	topup := doJSON(t, router, http.MethodPost, base+"/billing/topup", owner.Token, "dast-topup",
		map[string]any{"amountMicros": 1_000_000})
	if topup.Code != http.StatusOK && topup.Code != http.StatusCreated {
		t.Fatalf("topup = %d: %s", topup.Code, topup.Body.String())
	}
	walletBefore := doJSON(t, router, http.MethodGet, base+"/billing/wallet", owner.Token, "", nil)
	if walletBefore.Code != http.StatusOK {
		t.Fatalf("wallet before = %d", walletBefore.Code)
	}
	var before struct {
		BalanceMicros int64 `json:"balanceMicros"`
	}
	if err := json.Unmarshal(walletBefore.Body.Bytes(), &before); err != nil {
		t.Fatalf("decode wallet: %v", err)
	}

	payloads := []string{
		`' OR 1=1 --`,
		`<script>alert("xss")</script>`,
		`../../etc/passwd`,
		`${jndi:ldap://127.0.0.1/a}`,
	}
	for _, payload := range payloads {
		t.Run(payload, func(t *testing.T) {
			bids := doJSON(t, router, http.MethodGet, base+"/bids?q="+url.QueryEscape(payload), owner.Token, "", nil)
			if bids.Code != http.StatusOK {
				t.Fatalf("bids = %d: %s", bids.Code, bids.Body.String())
			}
			assertNoDatabaseError(t, bids.Body.Bytes())

			deck := doJSON(t, router, http.MethodPost, base+"/decks", owner.Token, "", map[string]any{
				"title": payload,
				"theme": "minimal",
				"slides": []map[string]any{
					{"id": "s1", "title": payload, "bullets": []string{payload}},
				},
			})
			if deck.Code != http.StatusCreated {
				t.Fatalf("deck = %d: %s", deck.Code, deck.Body.String())
			}
			if strings.Contains(deck.Body.String(), "</script>") {
				t.Fatal("deck response contains raw script tag")
			}

			approval := doJSON(t, router, http.MethodPost, base+"/approvals", owner.Token, "", map[string]any{
				"title":     payload,
				"summary":   payload,
				"approvers": []string{viewerID},
			})
			if approval.Code != http.StatusCreated {
				t.Fatalf("approval = %d: %s", approval.Code, approval.Body.String())
			}

			audit := doJSON(t, router, http.MethodGet, base+"/audit?limit="+url.QueryEscape(payload), owner.Token, "", nil)
			if audit.Code != http.StatusOK {
				t.Fatalf("audit = %d: %s", audit.Code, audit.Body.String())
			}
			assertNoDatabaseError(t, audit.Body.Bytes())
		})
	}

	t.Run("oversized body", func(t *testing.T) {
		huge := strings.Repeat("a", 2<<20)
		recorder := doJSON(t, router, http.MethodPost, base+"/decks", owner.Token, "", map[string]any{
			"title": huge,
			"theme": "minimal",
		})
		if recorder.Code != http.StatusBadRequest && recorder.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("oversized body = %d: %s", recorder.Code, recorder.Body.String())
		}
	})

	t.Run("audit limit bounds", func(t *testing.T) {
		for _, limit := range []string{"0", "-1", "201", "999999"} {
			recorder := doJSON(t, router, http.MethodGet, base+"/audit?limit="+limit, owner.Token, "", nil)
			if recorder.Code != http.StatusBadRequest {
				t.Fatalf("audit limit %s = %d", limit, recorder.Code)
			}
		}
	})

	t.Run("auth bypass tokens", func(t *testing.T) {
		none := signNoneToken(t)
		recorder := doJSON(t, router, http.MethodGet, "/v1/me", none, "", nil)
		if recorder.Code != http.StatusUnauthorized {
			t.Fatalf("alg=none token = %d", recorder.Code)
		}
		wrong := signWrongSecretToken(t)
		recorder = doJSON(t, router, http.MethodGet, "/v1/me", wrong, "", nil)
		if recorder.Code != http.StatusUnauthorized {
			t.Fatalf("wrong-secret token = %d", recorder.Code)
		}
	})

	t.Run("cross tenant", func(t *testing.T) {
		for _, path := range []string{"/bids", "/decks", "/audit", "/billing/wallet", "/members"} {
			recorder := doJSON(t, router, http.MethodGet, base+path, other.Token, "", nil)
			if recorder.Code != http.StatusForbidden {
				t.Fatalf("%s cross-tenant = %d", path, recorder.Code)
			}
		}
		demoDeck := doJSON(t, router, http.MethodPost, base+"/decks", owner.Token, "", map[string]any{
			"title":  "tenant boundary",
			"theme":  "minimal",
			"slides": []map[string]any{{"id": "s1", "title": "x", "bullets": []string{"y"}}},
		})
		if demoDeck.Code != http.StatusCreated {
			t.Fatalf("create demo deck = %d", demoDeck.Code)
		}
		var created struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal(demoDeck.Body.Bytes(), &created); err != nil {
			t.Fatalf("decode deck: %v", err)
		}
		foreign := doJSON(t, router, http.MethodGet,
			"/v1/orgs/"+otherOrgID+"/decks/"+created.ID, other.Token, "", nil)
		if foreign.Code != http.StatusNotFound {
			t.Fatalf("foreign deck = %d", foreign.Code)
		}
	})

	t.Run("method tampering", func(t *testing.T) {
		recorder := doJSON(t, router, http.MethodPut, base+"/bids", owner.Token, "", nil)
		if recorder.Code != http.StatusMethodNotAllowed {
			t.Fatalf("PUT /bids = %d", recorder.Code)
		}
	})

	walletAfter := doJSON(t, router, http.MethodGet, base+"/billing/wallet", owner.Token, "", nil)
	var after struct {
		BalanceMicros int64 `json:"balanceMicros"`
	}
	if err := json.Unmarshal(walletAfter.Body.Bytes(), &after); err != nil {
		t.Fatalf("decode wallet after: %v", err)
	}
	if after.BalanceMicros != before.BalanceMicros {
		t.Fatalf("wallet changed during attacks: %d -> %d", before.BalanceMicros, after.BalanceMicros)
	}

	var deckCount, userCount int
	if err := migrationPool.QueryRow(ctx, `SELECT count(*) FROM decks`).Scan(&deckCount); err != nil {
		t.Fatalf("count decks: %v", err)
	}
	if err := migrationPool.QueryRow(ctx, `SELECT count(*) FROM users`).Scan(&userCount); err != nil {
		t.Fatalf("count users: %v", err)
	}
	if deckCount == 0 || userCount == 0 {
		t.Fatalf("database not intact: decks=%d users=%d", deckCount, userCount)
	}
}

func setupPostgresDAST(t *testing.T) (http.Handler, *pgxpool.Pool) {
	t.Helper()
	ctx := context.Background()
	migrationPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, migrationPool); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if _, err := migrationPool.Exec(ctx,
		`TRUNCATE billing_budget_holds, billing_budgets, billing_ledger, billing_reservations, wallets,
		 decks, approval_events, approval_steps, approval_requests,
		 app_grants, app_installs, idempotency_keys, audit_log RESTART IDENTITY CASCADE`,
	); err != nil {
		t.Fatalf("clean tables: %v", err)
	}

	router := NewRouter(slog.Default(), store.NewPostgres(appPool),
		auth.NewManager(testSecret, 15*time.Minute), internalToken, 12, testGatewayURL,
		WithBillingTopUp("tenant_admins", nil))
	return router, migrationPool
}

func signNoneToken(t *testing.T) string {
	t.Helper()
	claims := jwt.MapClaims{
		"iss": "deos-control-plane", "sub": "attacker", "org": demoOrgID,
		"roles": []string{"owner"}, "iat": time.Now().Add(-time.Minute).Unix(),
		"exp": time.Now().Add(time.Minute).Unix(),
	}
	token, err := jwt.NewWithClaims(jwt.SigningMethodNone, claims).SignedString(jwt.UnsafeAllowNoneSignatureType)
	if err != nil {
		t.Fatalf("sign none token: %v", err)
	}
	return token
}

func signWrongSecretToken(t *testing.T) string {
	t.Helper()
	claims := jwt.MapClaims{
		"iss": "deos-control-plane", "sub": "attacker", "org": demoOrgID,
		"roles": []string{"owner"}, "iat": time.Now().Add(-time.Minute).Unix(),
		"exp": time.Now().Add(time.Minute).Unix(),
	}
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).
		SignedString([]byte("wrong-secret-with-enough-length"))
	if err != nil {
		t.Fatalf("sign wrong token: %v", err)
	}
	return token
}

func assertNoDatabaseError(t *testing.T, body []byte) {
	t.Helper()
	text := string(body)
	for _, marker := range []string{"SQLSTATE", "pgx", "syntax error", "relation \""} {
		if strings.Contains(text, marker) {
			t.Fatalf("response leaked database error: %s", text)
		}
	}
}
