package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/bootstrap"
	"github.com/deos/control-plane/internal/cloudagent/queue"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/google/uuid"
)

func TestPostgresCloudAgentNotificationRunLinkAPI(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(logger, store.NewPostgres(appPool), manager, internalToken, 12, testGatewayURL,
		WithCurrentAccount(), WithCloudAgent(queue.NewStore(appPool)))
	disabled := NewRouter(logger, store.NewPostgres(appPool), manager, internalToken, 12, testGatewayURL,
		WithCurrentAccount())

	const password = "fixture-notification-run-link-password"
	suffix := uuid.NewString()
	orgSlug := "notification-run-link-" + suffix
	ownerResult, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
		OrgName: "Notification run link", OrgSlug: orgSlug,
		Email: "owner-" + suffix + "@example.test", Password: password,
		Role: "owner", DisplayName: "Notification run link owner",
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := ownerPool.Exec(context.Background(), "DELETE FROM orgs WHERE id=$1", ownerResult.OrgID); err != nil {
			t.Errorf("clean notification run link tenant: %v", err)
		}
	})
	viewerEmail := "viewer-" + suffix + "@example.test"
	if _, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
		OrgName: "Notification run link", OrgSlug: orgSlug,
		Email: viewerEmail, Password: password, Role: "viewer", DisplayName: "Notification run link viewer",
	}); err != nil {
		t.Fatal(err)
	}
	otherResult, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
		OrgName: "Notification run link other", OrgSlug: "notification-run-link-other-" + suffix,
		Email: "other-" + suffix + "@example.test", Password: password,
		Role: "owner", DisplayName: "Notification run link other",
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := ownerPool.Exec(context.Background(), "DELETE FROM orgs WHERE id=$1", otherResult.OrgID); err != nil {
			t.Errorf("clean notification run link other tenant: %v", err)
		}
	})

	owner := login(t, router, "owner-"+suffix+"@example.test", password)
	viewer := login(t, router, viewerEmail, password)
	other := login(t, router, "other-"+suffix+"@example.test", password)

	orgPath := "/v1/orgs/" + ownerResult.OrgID
	createdWorkspace := doJSON(t, router, http.MethodPost, orgPath+"/workspaces", owner.Token, "", nil)
	if createdWorkspace.Code != http.StatusCreated {
		t.Fatalf("create workspace = %d: %s", createdWorkspace.Code, createdWorkspace.Body)
	}
	var workspace domain.Workspace
	if err := json.Unmarshal(createdWorkspace.Body.Bytes(), &workspace); err != nil {
		t.Fatal(err)
	}

	var runID string
	if err := ownerPool.QueryRow(ctx, `
		INSERT INTO cloud_agent_runs(org_id, owner_user_id, workspace_id, skill, trigger, status, spec, scheduled_at)
		VALUES($1,$2,$3,'daily-brief','schedule','succeeded','{}'::jsonb, now()-interval '1 minute')
		RETURNING id::text
	`, ownerResult.OrgID, ownerResult.UserID, workspace.ID).Scan(&runID); err != nil {
		t.Fatalf("create linked run: %v", err)
	}
	if _, err := ownerPool.Exec(ctx, `
		INSERT INTO user_notifications(org_id, user_id, kind, title, body, cloud_run_id)
		VALUES($1,$2,'task.succeeded','定时政策简报已生成','',$3)
	`, ownerResult.OrgID, ownerResult.UserID, runID); err != nil {
		t.Fatalf("create linked notice: %v", err)
	}
	if _, err := ownerPool.Exec(ctx, `
		INSERT INTO user_notifications(org_id, user_id, kind, title, body)
		VALUES($1,$2,'task.succeeded','历史通知','旧任务完成')
	`, ownerResult.OrgID, ownerResult.UserID); err != nil {
		t.Fatalf("create historical notice: %v", err)
	}

	listNotifications := func(handler http.Handler, token string) []domain.UserNotification {
		t.Helper()
		listed := doJSON(t, handler, http.MethodGet, orgPath+"/notifications?limit=10", token, "", nil)
		if listed.Code != http.StatusOK {
			t.Fatalf("list notifications = %d: %s", listed.Code, listed.Body)
		}
		var feed struct {
			Items []domain.UserNotification `json:"items"`
		}
		if err := json.Unmarshal(listed.Body.Bytes(), &feed); err != nil {
			t.Fatalf("decode notifications: %v", err)
		}
		return feed.Items
	}
	findNotice := func(items []domain.UserNotification, title string) domain.UserNotification {
		t.Helper()
		for _, item := range items {
			if item.Title == title {
				return item
			}
		}
		t.Fatalf("notice %q not found in %+v", title, items)
		return domain.UserNotification{}
	}

	// The browser/account view exposes the exact run only while the notification
	// owner is still the active personal workspace owner.
	ownerItems := listNotifications(router, owner.Token)
	linked := findNotice(ownerItems, "定时政策简报已生成")
	if linked.CloudAgentRun == nil || linked.CloudAgentRun.RunID != runID ||
		linked.CloudAgentRun.WorkspaceID != workspace.ID {
		t.Fatalf("authorized notice pointer = %+v, want run %s in workspace %s",
			linked.CloudAgentRun, runID, workspace.ID)
	}
	if historical := findNotice(ownerItems, "历史通知"); historical.CloudAgentRun != nil {
		t.Fatalf("historical notice pointer = %+v, want omitted", historical.CloudAgentRun)
	}

	runsPath := orgPath + "/workspaces/" + workspace.ID + "/agent/runs"
	detail := doJSON(t, router, http.MethodGet, runsPath+"/"+runID, owner.Token, "", nil)
	if detail.Code != http.StatusOK {
		t.Fatalf("owner get run = %d: %s", detail.Code, detail.Body)
	}
	var run queue.Run
	if err := json.Unmarshal(detail.Body.Bytes(), &run); err != nil || run.ID != runID {
		t.Fatalf("owner run detail = %+v, %v", run, err)
	}

	// A same-tenant non-owner role cannot follow the pointer, and the notice
	// feed never crosses accounts or tenants.
	if rec := doJSON(t, router, http.MethodGet, runsPath+"/"+runID, viewer.Token, "", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("viewer get run = %d, want 404", rec.Code)
	}
	if items := listNotifications(router, viewer.Token); len(items) != 0 {
		t.Fatalf("viewer notifications = %+v, want none", items)
	}
	if rec := doJSON(t, router, http.MethodGet, runsPath+"/"+runID, other.Token, "", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("other tenant get run = %d, want 403", rec.Code)
	}
	if rec := doJSON(t, router, http.MethodGet, orgPath+"/notifications", other.Token, "", nil); rec.Code != http.StatusForbidden {
		t.Fatalf("other tenant notifications = %d, want 403", rec.Code)
	}

	// Task-scope personal access tokens are not allowed to read the account
	// notification feed, so they never observe the run pointer.
	createdToken := doJSON(t, router, http.MethodPost, orgPath+"/desktop/tokens", owner.Token, "", map[string]any{
		"name": "通知链接", "scopes": []string{domain.DesktopScopeTaskRead}, "expiresInDays": 1,
	})
	if createdToken.Code != http.StatusCreated {
		t.Fatalf("create task-scope token = %d: %s", createdToken.Code, createdToken.Body)
	}
	pat := decodeDesktopToken(t, createdToken)
	patFeed := doJSON(t, router, http.MethodGet, orgPath+"/notifications", pat.Token, "", nil)
	if patFeed.Code != http.StatusForbidden {
		t.Fatalf("task-scope PAT notifications = %d, want 403: %s", patFeed.Code, patFeed.Body)
	}
	if strings.Contains(patFeed.Body.String(), runID) || strings.Contains(patFeed.Body.String(), "cloudAgentRun") {
		t.Fatalf("task-scope PAT notice response leaked run pointer: %s", patFeed.Body)
	}

	// A control plane without the cloud agent cannot serve the run endpoint, so
	// it also omits the pointer.
	disabledItems := listNotifications(disabled, owner.Token)
	if disabledLinked := findNotice(disabledItems, "定时政策简报已生成"); disabledLinked.CloudAgentRun != nil {
		t.Fatalf("unavailable run link = %+v, want omitted", disabledLinked.CloudAgentRun)
	}
}

func TestPostgresCloudAgentAPI(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(logger, store.NewPostgres(appPool), manager, internalToken, 12, testGatewayURL,
		WithCurrentAccount(), WithCloudAgent(queue.NewStore(appPool)))
	disabled := NewRouter(logger, store.NewPostgres(appPool), manager, internalToken, 12, testGatewayURL,
		WithCurrentAccount())

	const testPassword = "fixture-cloud-agent-api-password"
	createLogin := func(role, slug, emailSuffix string, cleanup bool) loginResponse {
		t.Helper()
		email := role + "-" + emailSuffix + "@example.test"
		created, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
			OrgName: "Cloud agent API integration", OrgSlug: slug,
			Email: email, Password: testPassword, Role: role, DisplayName: "Cloud agent " + role,
		})
		if err != nil {
			t.Fatal(err)
		}
		if cleanup {
			t.Cleanup(func() {
				if _, err := ownerPool.Exec(context.Background(), "DELETE FROM orgs WHERE id=$1", created.OrgID); err != nil {
					t.Errorf("cleanup cloud agent API tenant: %v", err)
				}
			})
		}
		return login(t, router, email, testPassword)
	}

	suffix := uuid.NewString()
	owner := createLogin("owner", "cloud-agent-api-"+suffix, suffix, true)
	viewer := createLogin("viewer", "cloud-agent-api-"+suffix, "viewer-"+suffix, false)
	other := createLogin("owner", "cloud-agent-api-other-"+uuid.NewString(), uuid.NewString(), true)

	check := func(recv *httptest.ResponseRecorder, status int) {
		t.Helper()
		if recv.Code != status {
			t.Fatalf("expected HTTP %d, got %d: %s", status, recv.Code, recv.Body)
		}
	}
	orgBase := "/v1/orgs/" + owner.User.OrgID
	workspaces := orgBase + "/workspaces"
	createdWorkspace := doJSON(t, router, http.MethodPost, workspaces, owner.Token, "", nil)
	check(createdWorkspace, http.StatusCreated)
	var workspace domain.Workspace
	if err := json.Unmarshal(createdWorkspace.Body.Bytes(), &workspace); err != nil {
		t.Fatal(err)
	}
	plans := workspaces + "/" + workspace.ID + "/agent/plans"
	runs := workspaces + "/" + workspace.ID + "/agent/runs"

	check(doJSON(t, router, http.MethodGet, plans, "", "", nil), http.StatusUnauthorized)
	check(doJSON(t, router, http.MethodGet, plans, viewer.Token, "", nil), http.StatusNotFound)
	check(doJSON(t, router, http.MethodGet, plans, other.Token, "", nil), http.StatusForbidden)
	check(doJSON(t, router, http.MethodGet, plans, owner.Token, "", nil), http.StatusOK)

	invalidZone := queue.PlanInput{
		Enabled: true, Time: "08:30", Timezone: "Nope/Nowhere",
		Spec: queue.Spec{Topic: "太空"},
	}
	check(doJSON(t, router, http.MethodPut, plans+"/daily-brief", owner.Token, "", invalidZone),
		http.StatusUnprocessableEntity)
	invalidPath := queue.PlanInput{
		Enabled: true, Time: "08:30", Timezone: "UTC",
		Spec: queue.Spec{Topic: "汇总", SourcePath: "../secrets.csv"},
	}
	check(doJSON(t, router, http.MethodPut, plans+"/csv-summary", owner.Token, "", invalidPath),
		http.StatusUnprocessableEntity)

	// A recipient must be the authenticated owner's account email; the error
	// must not echo the configured address.
	mismatchedRecipient := queue.PlanInput{
		Enabled: true, Time: "08:30", Timezone: "UTC",
		Spec: queue.Spec{Topic: "汇总", Recipient: "someone-else@example.test"},
	}
	mismatched := doJSON(t, router, http.MethodPut, plans+"/daily-brief", owner.Token, "", mismatchedRecipient)
	check(mismatched, http.StatusUnprocessableEntity)
	if strings.Contains(mismatched.Body.String(), "someone-else@example.test") ||
		strings.Contains(mismatched.Body.String(), owner.User.Email) {
		t.Fatalf("recipient error leaked an email address: %s", mismatched.Body)
	}

	dailyPlan := queue.PlanInput{
		Enabled: true, Time: "08:30", Timezone: "Asia/Shanghai",
		Spec: queue.Spec{Topic: "太空简报", SourcePath: "inbox/news.csv", Recipient: owner.User.Email},
	}
	savedDaily := doJSON(t, router, http.MethodPut, plans+"/daily-brief", owner.Token, "", dailyPlan)
	check(savedDaily, http.StatusOK)
	var dailyEnvelope struct{ Plan queue.Plan }
	if err := json.Unmarshal(savedDaily.Body.Bytes(), &dailyEnvelope); err != nil {
		t.Fatalf("decode daily plan: %v", err)
	}
	if dailyEnvelope.Plan.Skill != queue.SkillDailyBrief || dailyEnvelope.Plan.OwnerID != owner.User.ID ||
		dailyEnvelope.Plan.NextRunAt == nil || dailyEnvelope.Plan.Spec == nil {
		t.Fatalf("saved daily plan = %+v", dailyEnvelope.Plan)
	}

	csvPlan := queue.PlanInput{
		Enabled: false, Time: "09:15", Timezone: "UTC",
		Spec: queue.Spec{Topic: "销售汇总", SourcePath: "reports/sales.csv"},
	}
	savedCSV := doJSON(t, router, http.MethodPut, plans+"/csv-summary", owner.Token, "", csvPlan)
	check(savedCSV, http.StatusOK)

	listedPlans := doJSON(t, router, http.MethodGet, plans, owner.Token, "", nil)
	check(listedPlans, http.StatusOK)
	var planList struct{ Items []queue.Plan }
	if err := json.Unmarshal(listedPlans.Body.Bytes(), &planList); err != nil || len(planList.Items) != 2 {
		t.Fatalf("listed plans = %+v, %v", planList, err)
	}

	check(doJSON(t, router, http.MethodPost, runs, owner.Token, "",
		queue.RunInput{Skill: queue.SkillDailyBrief}), http.StatusBadRequest)
	enqueued := doJSON(t, router, http.MethodPost, runs, owner.Token, "api-idem-key",
		queue.RunInput{Skill: queue.SkillDailyBrief})
	check(enqueued, http.StatusAccepted)
	var run queue.Run
	if err := json.Unmarshal(enqueued.Body.Bytes(), &run); err != nil || run.Status != queue.StatusQueued ||
		run.Spec == nil || run.Trigger != queue.TriggerManual {
		t.Fatalf("enqueued run = %+v, %v", run, err)
	}
	replayed := doJSON(t, router, http.MethodPost, runs, owner.Token, "api-idem-key",
		queue.RunInput{Skill: queue.SkillDailyBrief})
	check(replayed, http.StatusAccepted)
	var repeat queue.Run
	if err := json.Unmarshal(replayed.Body.Bytes(), &repeat); err != nil || repeat.ID != run.ID {
		t.Fatalf("replayed run = %+v, %v", repeat, err)
	}
	check(doJSON(t, router, http.MethodPost, runs, owner.Token, "api-unknown-skill",
		queue.RunInput{Skill: "shell"}), http.StatusUnprocessableEntity)

	listedRuns := doJSON(t, router, http.MethodGet, runs, owner.Token, "", nil)
	check(listedRuns, http.StatusOK)
	var runList struct{ Items []queue.Run }
	if err := json.Unmarshal(listedRuns.Body.Bytes(), &runList); err != nil || len(runList.Items) != 1 ||
		runList.Items[0].ID != run.ID {
		t.Fatalf("listed runs = %+v, %v", runList, err)
	}
	check(doJSON(t, router, http.MethodGet, runs+"/"+run.ID, owner.Token, "", nil), http.StatusOK)
	check(doJSON(t, router, http.MethodGet, runs+"/"+uuid.NewString(), owner.Token, "", nil), http.StatusNotFound)

	canceled := doJSON(t, router, http.MethodPost, runs+"/"+run.ID+"/cancel", owner.Token, "", nil)
	check(canceled, http.StatusOK)
	var canceledRun queue.Run
	if err := json.Unmarshal(canceled.Body.Bytes(), &canceledRun); err != nil || canceledRun.Status != queue.StatusCanceled {
		t.Fatalf("canceled run = %+v, %v", canceledRun, err)
	}
	check(doJSON(t, router, http.MethodPost, runs+"/"+run.ID+"/cancel", owner.Token, "", nil), http.StatusOK)

	// Optional expectedPlan guards stale run-now actions. A match proceeds, the
	// same key replays the immutable run even after a plan edit, and a changed
	// guard on that key returns 409 without creating a second run.
	expectedEnabled := true
	expectedDaily := queue.ExpectedPlan{Enabled: &expectedEnabled, Spec: &dailyPlan.Spec}
	guardedRun := doJSON(t, router, http.MethodPost, runs, owner.Token, "api-guard-key",
		queue.RunInput{Skill: queue.SkillDailyBrief, ExpectedPlan: &expectedDaily})
	check(guardedRun, http.StatusAccepted)
	var guarded queue.Run
	if err := json.Unmarshal(guardedRun.Body.Bytes(), &guarded); err != nil || guarded.Status != queue.StatusQueued {
		t.Fatalf("guarded run = %+v, %v", guarded, err)
	}

	changedPlan := dailyPlan
	changedPlan.Spec.Topic = "更新后的太空简报"
	check(doJSON(t, router, http.MethodPut, plans+"/daily-brief", owner.Token, "", changedPlan), http.StatusOK)

	replayedGuard := doJSON(t, router, http.MethodPost, runs, owner.Token, "api-guard-key",
		queue.RunInput{Skill: queue.SkillDailyBrief, ExpectedPlan: &expectedDaily})
	check(replayedGuard, http.StatusAccepted)
	var replayedGuarded queue.Run
	if err := json.Unmarshal(replayedGuard.Body.Bytes(), &replayedGuarded); err != nil || replayedGuarded.ID != guarded.ID {
		t.Fatalf("guarded replay = %+v, %v; want %s", replayedGuarded, err, guarded.ID)
	}

	changedExpected := queue.ExpectedPlan{Enabled: &expectedEnabled, Spec: &changedPlan.Spec}
	conflict := doJSON(t, router, http.MethodPost, runs, owner.Token, "api-guard-key",
		queue.RunInput{Skill: queue.SkillDailyBrief, ExpectedPlan: &changedExpected})
	check(conflict, http.StatusConflict)
	var conflictBody errorBody
	if err := json.Unmarshal(conflict.Body.Bytes(), &conflictBody); err != nil ||
		conflictBody.Code != "CLOUD_AGENT_PLAN_CHANGED" {
		t.Fatalf("changed guard response = %s, %v", conflict.Body, err)
	}

	stale := doJSON(t, router, http.MethodPost, runs, owner.Token, "api-guard-stale",
		queue.RunInput{Skill: queue.SkillDailyBrief, ExpectedPlan: &expectedDaily})
	check(stale, http.StatusConflict)
	var staleBody errorBody
	if err := json.Unmarshal(stale.Body.Bytes(), &staleBody); err != nil ||
		staleBody.Code != "CLOUD_AGENT_PLAN_CHANGED" {
		t.Fatalf("stale guard response = %s, %v", stale.Body, err)
	}

	missingField := doJSON(t, router, http.MethodPost, runs, owner.Token, "api-guard-missing",
		map[string]any{"skill": queue.SkillDailyBrief, "expectedPlan": map[string]any{"spec": dailyPlan.Spec}})
	check(missingField, http.StatusUnprocessableEntity)

	check(doJSON(t, router, http.MethodPost, runs, owner.Token, "api-guard-legacy",
		queue.RunInput{Skill: queue.SkillDailyBrief}), http.StatusAccepted)

	// A personal workspace without a saved plan rejects manual runs; only its
	// owner can see it.
	viewerWorkspace := doJSON(t, router, http.MethodPost, workspaces, viewer.Token, "", nil)
	check(viewerWorkspace, http.StatusCreated)
	var viewerSpace domain.Workspace
	if err := json.Unmarshal(viewerWorkspace.Body.Bytes(), &viewerSpace); err != nil {
		t.Fatal(err)
	}
	viewerRuns := workspaces + "/" + viewerSpace.ID + "/agent/runs"
	check(doJSON(t, router, http.MethodPost, viewerRuns, viewer.Token, "viewer-key",
		queue.RunInput{Skill: queue.SkillDailyBrief}), http.StatusConflict)
	check(doJSON(t, router, http.MethodGet, workspaces+"/"+viewerSpace.ID+"/agent/plans", owner.Token, "", nil),
		http.StatusNotFound)

	// Team workspaces are outside this slice even for their creator.
	teamWorkspace := doJSON(t, router, http.MethodPost, workspaces, owner.Token, "",
		map[string]string{"kind": domain.WorkspaceKindTeam})
	check(teamWorkspace, http.StatusCreated)
	var teamSpace domain.Workspace
	if err := json.Unmarshal(teamWorkspace.Body.Bytes(), &teamSpace); err != nil {
		t.Fatal(err)
	}
	check(doJSON(t, router, http.MethodGet, workspaces+"/"+teamSpace.ID+"/agent/plans", owner.Token, "", nil),
		http.StatusNotFound)

	// The startup adapter is not wired in this slice, so an unconfigured router
	// must answer 503 instead of falling back to a generic runner.
	check(doJSON(t, disabled, http.MethodGet, plans, owner.Token, "", nil), http.StatusServiceUnavailable)

	var auditCount int
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM audit_log
		WHERE org_id=$1 AND actor_id=$2
		  AND action IN ('cloud_agent.plan.save', 'cloud_agent.run.enqueue', 'cloud_agent.run.cancel')
	`, owner.User.OrgID, owner.User.ID).Scan(&auditCount); err != nil {
		t.Fatal(err)
	}
	if auditCount < 4 {
		t.Fatalf("cloud agent audit entries = %d, want at least 4", auditCount)
	}

	// A same-tenant personal-workspace reassignment makes the previous owner's
	// plan and runs invisible. The new owner must explicitly save a fresh plan
	// before run-now is allowed, and the previous owner's globally unique
	// idempotency key still maps to the same generic 404 as an invisible run.
	successor := createLogin("viewer", "cloud-agent-api-"+suffix, "successor-"+suffix, false)
	if _, err := ownerPool.Exec(ctx, `
		UPDATE workspaces SET owner_user_id=$2 WHERE id=$1
	`, workspace.ID, successor.User.ID); err != nil {
		t.Fatalf("reassign API workspace owner: %v", err)
	}
	check(doJSON(t, router, http.MethodGet, plans, owner.Token, "", nil), http.StatusNotFound)
	successorPlans := doJSON(t, router, http.MethodGet, plans, successor.Token, "", nil)
	check(successorPlans, http.StatusOK)
	var successorPlanList struct{ Items []queue.Plan }
	if err := json.Unmarshal(successorPlans.Body.Bytes(), &successorPlanList); err != nil || len(successorPlanList.Items) != 0 {
		t.Fatalf("successor plans after reassignment = %+v, %v; want none", successorPlanList, err)
	}
	check(doJSON(t, router, http.MethodGet, plans, owner.Token, "", nil), http.StatusNotFound)
	check(doJSON(t, router, http.MethodGet, runs+"/"+run.ID, successor.Token, "", nil), http.StatusNotFound)
	noPlanRun := doJSON(t, router, http.MethodPost, runs, successor.Token, "api-successor-no-plan",
		queue.RunInput{Skill: queue.SkillDailyBrief})
	check(noPlanRun, http.StatusConflict)
	var noPlanBody errorBody
	if err := json.Unmarshal(noPlanRun.Body.Bytes(), &noPlanBody); err != nil ||
		noPlanBody.Code != "CLOUD_AGENT_PLAN_REQUIRED" {
		t.Fatalf("successor run without fresh plan response = %s, %v", noPlanRun.Body, err)
	}

	freshPlanInput := queue.PlanInput{
		Enabled: true, Time: "11:45", Timezone: "UTC",
		Spec: queue.Spec{Topic: "新所有者计划", SourcePath: "inbox/fresh.csv"},
	}
	savedFresh := doJSON(t, router, http.MethodPut, plans+"/daily-brief", successor.Token, "", freshPlanInput)
	check(savedFresh, http.StatusOK)
	var freshEnvelope struct{ Plan queue.Plan }
	if err := json.Unmarshal(savedFresh.Body.Bytes(), &freshEnvelope); err != nil {
		t.Fatalf("decode successor plan: %v", err)
	}
	if freshEnvelope.Plan.OwnerID != successor.User.ID || freshEnvelope.Plan.ID == dailyEnvelope.Plan.ID ||
		len(freshEnvelope.Plan.Weekdays) != 0 || freshEnvelope.Plan.Time != "11:45" ||
		freshEnvelope.Plan.Timezone != "UTC" || freshEnvelope.Plan.Spec == nil {
		t.Fatalf("successor fresh plan = %+v, want new daily 11:45 UTC plan", freshEnvelope.Plan)
	}

	legacyCollision := doJSON(t, router, http.MethodPost, runs, successor.Token, "api-idem-key",
		queue.RunInput{Skill: queue.SkillDailyBrief})
	check(legacyCollision, http.StatusNotFound)
	var legacyCollisionBody errorBody
	if err := json.Unmarshal(legacyCollision.Body.Bytes(), &legacyCollisionBody); err != nil ||
		legacyCollisionBody.Code != "CLOUD_AGENT_RUN_NOT_FOUND" {
		t.Fatalf("legacy keyed collision response = %s, %v", legacyCollision.Body, err)
	}
	if strings.Contains(legacyCollision.Body.String(), run.ID) {
		t.Fatalf("legacy keyed collision leaked previous owner run id: %s", legacyCollision.Body)
	}
	// Present the successor's own fresh plan so the guard passes and the hidden
	// previous-owner key collision is the only remaining failure. The earlier
	// explicit plan-changed tests above still cover stale and mismatched guards.
	guardedCollision := doJSON(t, router, http.MethodPost, runs, successor.Token, "api-idem-key",
		queue.RunInput{Skill: queue.SkillDailyBrief,
			ExpectedPlan: &queue.ExpectedPlan{Enabled: &freshPlanInput.Enabled, Spec: &freshPlanInput.Spec}})
	check(guardedCollision, http.StatusNotFound)
	var guardedCollisionBody errorBody
	if err := json.Unmarshal(guardedCollision.Body.Bytes(), &guardedCollisionBody); err != nil ||
		guardedCollisionBody.Code != "CLOUD_AGENT_RUN_NOT_FOUND" {
		t.Fatalf("guarded keyed collision response = %s, %v", guardedCollision.Body, err)
	}
	successorRun := doJSON(t, router, http.MethodPost, runs, successor.Token, "api-successor-key",
		queue.RunInput{Skill: queue.SkillDailyBrief})
	check(successorRun, http.StatusAccepted)
	var createdBySuccessor queue.Run
	if err := json.Unmarshal(successorRun.Body.Bytes(), &createdBySuccessor); err != nil ||
		createdBySuccessor.OwnerID != successor.User.ID ||
		createdBySuccessor.Trigger != queue.TriggerManual || createdBySuccessor.Spec == nil {
		t.Fatalf("successor run = %+v, %v", createdBySuccessor, err)
	}
	var storedFreshSpec queue.Spec
	if err := json.Unmarshal(createdBySuccessor.Spec, &storedFreshSpec); err != nil ||
		storedFreshSpec != freshPlanInput.Spec {
		t.Fatalf("successor run spec = %s, %v; want fresh plan spec", createdBySuccessor.Spec, err)
	}
	var keyedRuns int
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM cloud_agent_runs
		WHERE org_id=$1 AND workspace_id=$2 AND skill='daily-brief' AND client_key='api-idem-key'
	`, owner.User.OrgID, workspace.ID).Scan(&keyedRuns); err != nil || keyedRuns != 1 {
		t.Fatalf("keyed runs after API collision = %d, %v; want 1", keyedRuns, err)
	}
}
