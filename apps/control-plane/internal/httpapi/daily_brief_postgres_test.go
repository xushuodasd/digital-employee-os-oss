package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/bootstrap"
	"github.com/deos/control-plane/internal/dailybrief"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/google/uuid"
)

func TestPostgresDailyBriefAPI(t *testing.T) {
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(t.Context(), ownerPool); err != nil {
		t.Fatal(err)
	}
	router := NewRouter(slog.New(slog.NewTextHandler(io.Discard, nil)), store.NewPostgres(appPool),
		auth.NewManager(testSecret, 15*time.Minute), internalToken, 12, testGatewayURL,
		WithCurrentAccount(), WithDailyBrief(dailybrief.NewStore(appPool), true))
	suffix := uuid.NewString()
	const testPassword = "fixture-brief-api-password"
	createLogin := func(role string) loginResponse {
		t.Helper()
		email := role + "-" + suffix + "@example.test"
		created, err := bootstrap.Run(t.Context(), ownerPool, bootstrap.Options{
			OrgName: "Daily brief API integration", OrgSlug: "brief-api-" + suffix,
			Email: email, Password: testPassword, Role: role, DisplayName: "Brief API " + role,
		})
		if err != nil {
			t.Fatal(err)
		}
		if role == "owner" {
			t.Cleanup(func() {
				if _, err := ownerPool.Exec(context.Background(), "DELETE FROM orgs WHERE id=$1", created.OrgID); err != nil {
					t.Errorf("cleanup daily brief API tenant: %v", err)
				}
			})
		}
		return login(t, router, email, testPassword)
	}
	owner := createLogin("owner")
	viewer := createLogin("viewer")
	base := "/v1/orgs/" + owner.User.OrgID + "/daily-brief"
	runs := base + "/runs"

	check := func(recv *httptest.ResponseRecorder, status int) {
		t.Helper()
		if recv.Code != status {
			t.Fatalf("expected HTTP %d, got %d: %s", status, recv.Code, recv.Body)
		}
	}
	check(doJSON(t, router, http.MethodGet, base, "", "", nil), http.StatusUnauthorized)
	check(doJSON(t, router, http.MethodPost, runs, viewer.Token, "", nil), http.StatusForbidden)
	check(doJSON(t, router, http.MethodGet, "/v1/orgs/00000000-0000-0000-0000-000000000003/daily-brief/runs",
		owner.Token, "", nil), http.StatusForbidden)
	check(doJSON(t, router, http.MethodGet, base, viewer.Token, "", nil), http.StatusOK)

	invalid := dailybrief.PlanInput{Topic: "太空", Time: "25:50", Timezone: "Asia/Shanghai", Enabled: true}
	check(doJSON(t, router, http.MethodPut, base, owner.Token, "", invalid), http.StatusUnprocessableEntity)
	valid := dailybrief.PlanInput{Topic: "太空", Time: "08:30", Timezone: "Asia/Shanghai", Enabled: true,
		Recipient: "digest@example.test"}
	saved := doJSON(t, router, http.MethodPut, base, owner.Token, "", valid)
	check(saved, http.StatusOK)
	var payload struct{ Plan dailybrief.Plan }
	if err := json.Unmarshal(saved.Body.Bytes(), &payload); err != nil || payload.Plan.Topic != valid.Topic ||
		payload.Plan.NextRunAt == nil || payload.Plan.Recipient != valid.Recipient {
		t.Fatalf("saved plan = %+v, %v", payload, err)
	}
	req := httptest.NewRequest(http.MethodPost, runs, nil)
	req.Header.Set("Authorization", "Bearer "+owner.Token)
	req.Header.Set("Idempotency-Key", "brief-api-fixture")
	recorded := httptest.NewRecorder()
	router.ServeHTTP(recorded, req)
	check(recorded, http.StatusAccepted)
	var run dailybrief.Run
	if err := json.Unmarshal(recorded.Body.Bytes(), &run); err != nil || run.Stage != "queued" || run.ID == "" {
		t.Fatalf("started run = %+v, %v", run, err)
	}
	replay := httptest.NewRecorder()
	router.ServeHTTP(replay, req)
	check(replay, http.StatusAccepted)
	var repeated dailybrief.Run
	if err := json.Unmarshal(replay.Body.Bytes(), &repeated); err != nil || repeated.ID != run.ID {
		t.Fatalf("replayed task = %+v, %v", repeated, err)
	}
	var auditCount, checkedPlan, checkedRun int
	if err := ownerPool.QueryRow(t.Context(), `
		SELECT count(*),
		       count(*) FILTER (WHERE action='daily_brief.plan.save' AND resource_id=$3 AND trace_id=$4),
		       count(*) FILTER (WHERE action='daily_brief.run.enqueue' AND resource_id=$5 AND trace_id=$6)
		FROM audit_log WHERE org_id=$1 AND actor_id=$2 AND payload_hash IS NULL
		  AND action IN ('daily_brief.plan.save', 'daily_brief.run.enqueue')
	`, owner.User.OrgID, owner.User.ID, owner.User.OrgID, saved.Header().Get("X-Trace-Id"),
		run.ID, recorded.Header().Get("X-Trace-Id")).Scan(&auditCount, &checkedPlan, &checkedRun); err != nil {
		t.Fatal(err)
	}
	if auditCount != 2 || checkedPlan != 1 || checkedRun != 1 {
		t.Fatalf("brief audit counts: %d total, %d plan, %d run", auditCount, checkedPlan, checkedRun)
	}

	listed := doJSON(t, router, http.MethodGet, runs, viewer.Token, "", nil)
	check(listed, http.StatusOK)
	var result struct{ Items []dailybrief.Run }
	if err := json.Unmarshal(listed.Body.Bytes(), &result); err != nil || len(result.Items) == 0 ||
		result.Items[0].ID != run.ID {
		t.Fatalf("listed runs = %+v, %v", result, err)
	}
}
