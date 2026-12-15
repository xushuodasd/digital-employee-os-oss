package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type officialAppStateFixture struct {
	orgID, otherOrgID, ownerID, memberID, otherOwnerID string
	seedApp                                            func(*testing.T, domain.App)
}

func TestOfficialAppStateAPI(t *testing.T) {
	st := store.NewMemory()
	runOfficialAppStateAPI(t, st, officialAppStateFixture{
		orgID: demoOrgID, otherOrgID: otherOrgID, memberID: viewerID,
		ownerID: "00000000-0000-0000-0000-000000000002", otherOwnerID: "00000000-0000-0000-0000-000000000011",
		seedApp: func(_ *testing.T, app domain.App) { st.SeedApp(app) },
	})
}

func TestPostgresOfficialAppStateAPI(t *testing.T) {
	ownerPool, appPool := testdb.Open(t)
	ctx := t.Context()
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}
	fixture := officialAppStateFixture{
		orgID: uuid.NewString(), otherOrgID: uuid.NewString(), ownerID: uuid.NewString(),
		memberID: uuid.NewString(), otherOwnerID: uuid.NewString(),
	}
	var appIDs []string
	t.Cleanup(func() {
		if _, err := ownerPool.Exec(context.Background(), "DELETE FROM orgs WHERE id IN ($1,$2)",
			fixture.orgID, fixture.otherOrgID); err != nil {
			t.Errorf("clean up state test tenants: %v", err)
		}
		if _, err := ownerPool.Exec(context.Background(), "DELETE FROM apps WHERE id = ANY($1)", appIDs); err != nil {
			t.Errorf("clean up state test apps: %v", err)
		}
	})
	if _, err := ownerPool.Exec(ctx, "INSERT INTO orgs (id, name, slug) VALUES ($1,'State test',$3),($2,'Other state test',$4)",
		fixture.orgID, fixture.otherOrgID, "state-"+fixture.orgID, "state-"+fixture.otherOrgID); err != nil {
		t.Fatal(err)
	}
	if _, err := ownerPool.Exec(ctx, "INSERT INTO users (id, org_id, email, password_hash, display_name) VALUES "+
		"($1,$4,$6,'unused','Owner'),($2,$4,$7,'unused','Member'),($3,$5,$8,'unused','Other owner')",
		fixture.ownerID, fixture.memberID, fixture.otherOwnerID, fixture.orgID, fixture.otherOrgID,
		fixture.ownerID+"@state.test", fixture.memberID+"@state.test", fixture.otherOwnerID+"@state.test"); err != nil {
		t.Fatal(err)
	}
	fixture.seedApp = func(t *testing.T, app domain.App) {
		t.Helper()
		if _, err := ownerPool.Exec(ctx, "INSERT INTO apps (id, name, version, type, category, entry, distribution, status, plan, price_cents) "+
			"VALUES ($1,$2,$3,'native','ai','/state-test',$4,$5,$6,$7)",
			app.ID, app.ID, app.Version, app.Distribution, app.Status, app.Plan, app.PriceCents); err != nil {
			t.Fatal(err)
		}
		appIDs = append(appIDs, app.ID)
	}
	appID := runOfficialAppStateAPI(t, store.NewPostgres(appPool), fixture)

	t.Run("database app role enforces tenant and owner scopes", func(t *testing.T) {
		checkCount := func(tx pgx.Tx, want int) error {
			var count int
			if err := tx.QueryRow(ctx, "SELECT count(*) FROM official_app_user_state WHERE app_id = $1 AND owner_user_id = $2",
				appID, fixture.ownerID).Scan(&count); err != nil {
				return err
			}
			if count != want {
				return fmt.Errorf("visible rows = %d, want %d", count, want)
			}
			return nil
		}
		if err := db.WithTenant(ctx, appPool, fixture.orgID, func(tx pgx.Tx) error {
			return checkCount(tx, 0)
		}); err != nil {
			t.Fatal(err)
		}
		for _, identity := range []struct {
			orgID, userID string
			visible       int
		}{
			{fixture.orgID, fixture.ownerID, 1},
			{fixture.orgID, fixture.memberID, 0},
			{fixture.otherOrgID, fixture.ownerID, 0},
		} {
			err := db.WithPersonalAppOwner(ctx, appPool, identity.orgID, identity.userID, func(tx pgx.Tx) error {
				if err := checkCount(tx, identity.visible); err != nil {
					return err
				}
				if identity.visible == 0 {
					res, err := tx.Exec(ctx, "UPDATE official_app_user_state SET data = '{}' WHERE owner_user_id = $1", fixture.ownerID)
					if err != nil {
						return err
					}
					if res.RowsAffected() != 0 {
						return fmt.Errorf("updated %d foreign rows", res.RowsAffected())
					}
				}
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
		}
	})
}

func runOfficialAppStateAPI(t *testing.T, st store.Store, fixture officialAppStateFixture) string {
	t.Helper()
	ctx := t.Context()
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(slog.New(slog.NewTextHandler(io.Discard, nil)), st, manager, internalToken, 12, testGatewayURL)
	tokenFor := func(orgID, subject string) string {
		t.Helper()
		token, _, err := manager.Issue(domain.LoginUser{ID: subject, OrgID: orgID})
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	ownerToken := tokenFor(fixture.orgID, fixture.ownerID)
	memberToken := tokenFor(fixture.orgID, fixture.memberID)
	otherToken := tokenFor(fixture.otherOrgID, fixture.otherOwnerID)
	appID := "official-state-" + uuid.NewString()
	pathFor := func(orgID, id string) string { return "/v1/orgs/" + orgID + "/apps/" + id + "/user-state" }
	path := pathFor(fixture.orgID, appID)
	request := func(method, path, token, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		response := httptest.NewRecorder()
		router.ServeHTTP(response, req)
		return response
	}
	expect := func(t *testing.T, response *httptest.ResponseRecorder, status int, code string) {
		t.Helper()
		if response.Code != status {
			t.Fatalf("got HTTP %d, want %d: %.180s", response.Code, status, response.Body.String())
		}
		if code != "" {
			var payload struct{ Code string }
			if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil || payload.Code != code {
				t.Fatalf("code = %q, want %q: %v", payload.Code, code, err)
			}
		}
	}
	expectState := func(t *testing.T, response *httptest.ResponseRecorder, revision int64, data string) {
		t.Helper()
		expect(t, response, http.StatusOK, "")
		var payload struct {
			Revision int64
			Data     json.RawMessage
		}
		if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil ||
			payload.Revision != revision || string(payload.Data) != data {
			t.Fatalf("state = %.180s, want revision %d and data %.100s: %v", response.Body.String(), revision, data, err)
		}
	}
	install := func(t *testing.T, orgID, actor, id string) {
		t.Helper()
		if _, _, err := st.InstallApp(ctx, orgID, actor, id, "1.0.0", "state-test", uuid.NewString(), "state-test", nil, false); err != nil {
			t.Fatal(err)
		}
	}
	const initial = `{"revision":0,"data":{}}`
	const private = `{"revision":0,"data":{"draft":"private"}}`
	publish := func(t *testing.T, id, distribution, plan string, price int) {
		t.Helper()
		fixture.seedApp(t, domain.App{
			ID: id, Version: "1.0.0", Distribution: distribution, Status: "published",
			Plan: plan, PriceCents: price,
		})
	}
	publish(t, appID, "builtin", "free", 0)
	t.Run("requires authenticated user and installed official catalog app", func(t *testing.T) {
		expect(t, request("GET", path, "", ""), 401, "UNAUTHENTICATED")
		expect(t, request("GET", path, ownerToken, ""), 404, "APP_NOT_FOUND")
		expect(t, request("PUT", path, ownerToken, private), 404, "APP_NOT_FOUND")
		expect(t, request("PUT", pathFor(fixture.orgID, appID+"-missing"), ownerToken, private), 404, "APP_NOT_FOUND")

		remoteID := appID + "-remote"
		publish(t, remoteID, "remote", "free", 0)
		install(t, fixture.orgID, fixture.ownerID, remoteID)
		expect(t, request("PUT", pathFor(fixture.orgID, remoteID), ownerToken, private), 404, "APP_NOT_FOUND")

		nonOfficialID := "state-" + uuid.NewString()
		publish(t, nonOfficialID, "builtin", "free", 0)
		install(t, fixture.orgID, fixture.ownerID, nonOfficialID)
		expect(t, request("GET", pathFor(fixture.orgID, nonOfficialID), ownerToken, ""), 404, "APP_NOT_FOUND")

		paidID := appID + "-paid"
		publish(t, paidID, "builtin", "paid", 100)
		install(t, fixture.orgID, fixture.ownerID, paidID)
		expect(t, request("PUT", pathFor(fixture.orgID, paidID), ownerToken, private), 402, "SUBSCRIPTION_REQUIRED")
	})

	install(t, fixture.orgID, fixture.ownerID, appID)
	install(t, fixture.otherOrgID, fixture.otherOwnerID, appID)
	t.Run("isolates owner data even when both organizations install the app", func(t *testing.T) {
		expectState(t, request("GET", path, ownerToken, ""), 0, "{}")
		expect(t, request("HEAD", path, ownerToken, ""), 200, "")
		expectState(t, request("PUT", path, ownerToken, private), 1, `{"draft":"private"}`)
		expectState(t, request("GET", path, memberToken, ""), 0, "{}")
		expectState(t, request("GET", pathFor(fixture.otherOrgID, appID), otherToken, ""), 0, "{}")
		expect(t, request("GET", path, otherToken, ""), 403, "FORBIDDEN")
		expect(t, request("PUT", path, otherToken, initial), 403, "FORBIDDEN")
	})
	t.Run("accepts one writer per revision for both creation and update", func(t *testing.T) {
		for _, revision := range []int{0, 1} {
			start := make(chan struct{})
			results := make(chan *httptest.ResponseRecorder, 2)
			for _, value := range []int{1, 2} {
				go func() {
					<-start
					results <- request("PUT", path, memberToken,
						fmt.Sprintf(`{"revision":%d,"data":{"value":%d}}`, revision, value))
				}()
			}
			close(start)
			winner, loser := <-results, <-results
			if winner.Code == 409 {
				winner, loser = loser, winner
			}
			expect(t, winner, 200, "")
			expect(t, loser, 409, "APP_STATE_CONFLICT")
			current := request("GET", path, memberToken, "")
			expect(t, current, 200, "")
			if current.Body.String() != winner.Body.String() || !strings.Contains(current.Body.String(), fmt.Sprintf(`"revision":%d`, revision+1)) {
				t.Fatalf("current = %s, winner = %s", current.Body, winner.Body)
			}
		}
	})
	t.Run("rejects malformed changes and enforces byte limit on the entire body", func(t *testing.T) {
		for _, body := range []string{
			`[]`, `null`, `{"revision":1}`, `{"data":{}}`, `{"revision":null,"data":{}}`,
			`{"revision":1,"data":null}`, `{"revision":1,"data":[]}`, `{"revision":1,"data":"value"}`,
			`{"revision":-1,"data":{}}`, `{"revision":1.0,"data":{}}`, `{"revision":1e0,"data":{}}`,
			`{"revision":1,"data":{}, "ownerUserId":"someone-else"}`, `{"Revision":1,"data":{}}`,
			`{"revision":1,"revision":1,"data":{}}`, `{"revision":1,"data":{},"data":{}}`,
			`{"revision":9223372036854775808,"data":{}}`, `{"revision":1,"data":{}} {}`,
			`{"revision":1,"data":{"value":"` + string([]byte{0xff}) + `"}}`,
		} {
			t.Run(fmt.Sprintf("%q", body), func(t *testing.T) {
				expect(t, request("PUT", path, ownerToken, body), 400, "VALIDATION_ERROR")
			})
		}
		const prefix = `{"revision":1,"data":{"content":"`
		const suffix = `"}}`
		exact := prefix + "七曜" + strings.Repeat("x", 256*1024-len(prefix+"七曜"+suffix)) + suffix
		expect(t, request("PUT", path, ownerToken, exact+" "), 413, "PAYLOAD_TOO_LARGE")
		expect(t, request("PUT", path, ownerToken, exact), 200, "")
		escaped := `{"unicode":"\u0000","big":1e200000,"nested":[{},false,null]}`
		expectState(t, request("PUT", path, ownerToken, `{"revision":2,"data":`+escaped+`}`), 3, escaped)
		expectState(t, request("GET", path, ownerToken, ""), 3, escaped)
	})
	t.Run("retains access while hidden only until uninstall", func(t *testing.T) {
		if _, err := st.SetAppStatus(ctx, fixture.orgID, fixture.ownerID, appID, "hidden", "state-test"); err != nil {
			t.Fatal(err)
		}
		expect(t, request("GET", path, ownerToken, ""), 200, "")
		expectState(t, request("PUT", path, ownerToken, `{"revision":3,"data":{}}`), 4, "{}")
		if err := st.UninstallApp(ctx, fixture.orgID, fixture.ownerID, appID, "state-test"); err != nil {
			t.Fatal(err)
		}
		expect(t, request("GET", path, ownerToken, ""), 404, "APP_NOT_FOUND")
		expect(t, request("PUT", path, ownerToken, `{"revision":4,"data":{}}`), 404, "APP_NOT_FOUND")
		if _, err := st.SetAppStatus(ctx, fixture.orgID, fixture.ownerID, appID, "published", "state-test"); err != nil {
			t.Fatal(err)
		}
		install(t, fixture.orgID, fixture.ownerID, appID)
		expectState(t, request("GET", path, ownerToken, ""), 4, "{}")
	})
	t.Run("revokes stale session access when account is disabled", func(t *testing.T) {
		disabled := "disabled"
		if _, err := st.UpdateMember(ctx, fixture.orgID, fixture.ownerID, "state-test", fixture.memberID,
			domain.MemberUpdate{Status: &disabled}); err != nil {
			t.Fatal(err)
		}
		expect(t, request("PUT", path, memberToken, `{"revision":2,"data":{}}`), 401, "UNAUTHENTICATED")
		expect(t, request("GET", path, memberToken, ""), 401, "UNAUTHENTICATED")
	})
	return appID
}
