package queue

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/bootstrap"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/google/uuid"
)

// TestPostgresCloudAgentExpectedPlan covers the optional create-only guard on
// manual runs: an exact match proceeds, a changed plan creates no run or audit
// entry, and an idempotent replay is decided by the immutable stored run spec
// rather than the live plan.
func TestPostgresCloudAgentExpectedPlan(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	makeOrg := func(label string) bootstrap.Result {
		t.Helper()
		suffix := uuid.NewString()
		result, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
			OrgName: label + " expected plan", OrgSlug: label + "-expected-" + suffix,
			Email: label + "-owner-" + suffix + "@example.test", Password: "fixture-expected-plan-password",
			Role: "owner", DisplayName: label + " owner",
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if _, err := ownerPool.Exec(context.Background(), "DELETE FROM orgs WHERE id=$1", result.OrgID); err != nil {
				t.Errorf("clean %s expected-plan tenant: %v", label, err)
			}
		})
		return result
	}
	first, second := makeOrg("first"), makeOrg("second")
	workspaceID := createPersonalWorkspace(t, ownerPool, first.OrgID, first.UserID)

	public := NewStore(appPool)
	now := time.Now().UTC()

	savePlan := func(spec Spec) Plan {
		t.Helper()
		draft, err := NormalizePlan(SkillDailyBrief, PlanInput{
			Enabled: true, Time: "08:30", Timezone: "Asia/Shanghai", Spec: spec,
		}, now)
		if err != nil {
			t.Fatal(err)
		}
		plan, err := public.UpsertPlan(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
			"trace-expected-plan", draft)
		if err != nil {
			t.Fatal(err)
		}
		return plan
	}
	enqueue := func(key string, expected *ExpectedPlan) (Run, error) {
		t.Helper()
		return public.EnqueueManual(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
			"trace-expected-enqueue", SkillDailyBrief, key, expected)
	}
	countRuns := func(key string) int {
		t.Helper()
		var count int
		if err := ownerPool.QueryRow(ctx, `
			SELECT count(*) FROM cloud_agent_runs
			WHERE org_id=$1 AND workspace_id=$2 AND skill='daily-brief' AND client_key=$3
		`, first.OrgID, workspaceID, key).Scan(&count); err != nil {
			t.Fatalf("count runs for %q: %v", key, err)
		}
		return count
	}
	countEnqueueAudit := func() int {
		t.Helper()
		var count int
		if err := ownerPool.QueryRow(ctx, `
			SELECT count(*) FROM audit_log
			WHERE org_id=$1 AND action='cloud_agent.run.enqueue'
		`, first.OrgID).Scan(&count); err != nil {
			t.Fatalf("count enqueue audit: %v", err)
		}
		return count
	}
	decodeSpec := func(raw json.RawMessage) Spec {
		t.Helper()
		var spec Spec
		if err := json.Unmarshal(raw, &spec); err != nil {
			t.Fatalf("decode stored spec %s: %v", raw, err)
		}
		return spec
	}

	firstSpec := Spec{Topic: "太空简报", SourcePath: "inbox/news.csv", Recipient: "digest@example.test"}
	savePlan(firstSpec)
	enabled := true
	disabled := false

	// An exact normalized match creates the run and freezes the server-fetched
	// snapshot.
	matched, err := enqueue("expected-match", &ExpectedPlan{Enabled: &enabled, Spec: &firstSpec})
	if err != nil || matched.Status != StatusQueued || matched.Trigger != TriggerManual {
		t.Fatalf("matching guarded enqueue = %+v, %v", matched, err)
	}
	if stored := decodeSpec(matched.Spec); stored != firstSpec {
		t.Fatalf("stored spec = %+v, want %+v", stored, firstSpec)
	}
	if countRuns("expected-match") != 1 {
		t.Fatalf("matching guarded enqueue created %d runs, want 1", countRuns("expected-match"))
	}

	// Change the live plan, then present the stale snapshot. The guard must
	// reject before inserting and leave no audit entry.
	secondSpec := Spec{Topic: "资本市场简报", SourcePath: "inbox/markets.csv", Recipient: "digest@example.test"}
	savePlan(secondSpec)
	auditBefore := countEnqueueAudit()
	if _, err := enqueue("expected-stale", &ExpectedPlan{Enabled: &enabled, Spec: &firstSpec}); !errors.Is(err, ErrPlanChanged) {
		t.Fatalf("stale guarded enqueue err = %v, want ErrPlanChanged", err)
	}
	if countRuns("expected-stale") != 0 {
		t.Fatalf("stale guarded enqueue created %d runs, want 0", countRuns("expected-stale"))
	}
	if after := countEnqueueAudit(); after != auditBefore {
		t.Fatalf("stale guarded enqueue audit = %d, want unchanged %d", after, auditBefore)
	}
	// enabled is part of the create-time precondition.
	if _, err := enqueue("expected-disabled", &ExpectedPlan{Enabled: &disabled, Spec: &secondSpec}); !errors.Is(err, ErrPlanChanged) {
		t.Fatalf("disabled mismatch err = %v, want ErrPlanChanged", err)
	}
	if countRuns("expected-disabled") != 0 {
		t.Fatalf("disabled mismatch created %d runs, want 0", countRuns("expected-disabled"))
	}
	if after := countEnqueueAudit(); after != auditBefore {
		t.Fatalf("disabled mismatch audit = %d, want unchanged %d", after, auditBefore)
	}

	// The rejected transaction released its share lock: the plan can be changed
	// again immediately.
	thirdSpec := Spec{Topic: "行业简报", SourcePath: "inbox/industry.csv", Recipient: "digest@example.test"}
	savePlan(thirdSpec)

	// The same Idempotency-Key replays the original run even though the live
	// plan has since changed, because the comparison uses the stored run spec.
	replay, err := enqueue("expected-match", &ExpectedPlan{Enabled: &enabled, Spec: &firstSpec})
	if err != nil || replay.ID != matched.ID {
		t.Fatalf("guarded replay = %+v, %v; want run %s", replay, err, matched.ID)
	}
	if countRuns("expected-match") != 1 {
		t.Fatalf("guarded replay created %d runs, want 1", countRuns("expected-match"))
	}

	// A changed guard on the same key cannot create a second run.
	if _, err := enqueue("expected-match", &ExpectedPlan{Enabled: &enabled, Spec: &thirdSpec}); !errors.Is(err, ErrPlanChanged) {
		t.Fatalf("changed guard on same key err = %v, want ErrPlanChanged", err)
	}
	if countRuns("expected-match") != 1 {
		t.Fatalf("changed guard on same key created %d runs, want 1", countRuns("expected-match"))
	}

	// enabled is create-only: replays never compare it because runs do not store
	// the plan's enabled state.
	if replayed, err := enqueue("expected-match", &ExpectedPlan{Enabled: &disabled, Spec: &firstSpec}); err != nil || replayed.ID != matched.ID {
		t.Fatalf("enabled-agnostic replay = %+v, %v; want run %s", replayed, err, matched.ID)
	}

	// Omitted guards keep the original behavior, including the original call
	// shape, and snapshot the live plan.
	legacy, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-expected-enqueue", SkillDailyBrief, "expected-legacy")
	if err != nil || countRuns("expected-legacy") != 1 {
		t.Fatalf("legacy enqueue = %+v, %v", legacy, err)
	}
	if stored := decodeSpec(legacy.Spec); stored != thirdSpec {
		t.Fatalf("legacy stored spec = %+v, want live plan %+v", stored, thirdSpec)
	}

	// Both expectedPlan fields are required and the spec reuses plan validation.
	if _, err := enqueue("expected-missing-enabled", &ExpectedPlan{Spec: &firstSpec}); !errors.Is(err, ErrValidation) {
		t.Fatalf("missing enabled err = %v, want ErrValidation", err)
	}
	if _, err := enqueue("expected-missing-spec", &ExpectedPlan{Enabled: &enabled}); !errors.Is(err, ErrValidation) {
		t.Fatalf("missing spec err = %v, want ErrValidation", err)
	}
	if _, err := enqueue("expected-bad-spec", &ExpectedPlan{Enabled: &enabled, Spec: &Spec{}}); !errors.Is(err, ErrValidation) {
		t.Fatalf("invalid spec err = %v, want ErrValidation", err)
	}
	for _, key := range []string{"expected-missing-enabled", "expected-missing-spec", "expected-bad-spec"} {
		if countRuns(key) != 0 {
			t.Fatalf("%s created %d runs, want 0", key, countRuns(key))
		}
	}

	// The guard never relaxes the existing personal-workspace ownership scope.
	var peerID string
	if err := ownerPool.QueryRow(ctx, `
		INSERT INTO users(org_id, email, password_hash, display_name)
		VALUES($1,$2,'fixture-hash','Expected plan peer') RETURNING id
	`, first.OrgID, "peer-"+uuid.NewString()+"@example.test").Scan(&peerID); err != nil {
		t.Fatalf("create same-tenant peer: %v", err)
	}
	if _, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, peerID, peerID,
		"trace-expected-peer", SkillDailyBrief, "expected-peer",
		&ExpectedPlan{Enabled: &enabled, Spec: &thirdSpec}); !errors.Is(err, ErrWorkspaceForbidden) {
		t.Fatalf("same-tenant peer guarded enqueue err = %v, want ErrWorkspaceForbidden", err)
	}
	if _, err := public.EnqueueManual(ctx, second.OrgID, workspaceID, second.UserID, second.UserID,
		"trace-expected-tenant", SkillDailyBrief, "expected-tenant",
		&ExpectedPlan{Enabled: &enabled, Spec: &thirdSpec}); !errors.Is(err, ErrWorkspaceForbidden) {
		t.Fatalf("other-tenant guarded enqueue err = %v, want ErrWorkspaceForbidden", err)
	}

	// Race a plan edit against enqueue: the FOR SHARE read, comparison, and
	// insert share one transaction, so either the edit wins and the guard rejects
	// with no run, or the enqueue wins and the run freezes exactly the snapshot
	// that was compared. A torn "compare old, insert new" state is impossible.
	raceOld := Spec{Topic: "竞态旧快照"}
	raceNew := Spec{Topic: "竞态新快照"}
	for iteration := 0; iteration < 20; iteration++ {
		savePlan(raceOld)
		key := fmt.Sprintf("expected-race-%d", iteration)
		expectedOld := &ExpectedPlan{Enabled: &enabled, Spec: &raceOld}

		updateDone := make(chan error, 1)
		start := make(chan struct{})
		go func() {
			<-start
			draft, err := NormalizePlan(SkillDailyBrief, PlanInput{
				Enabled: true, Time: "08:30", Timezone: "Asia/Shanghai", Spec: raceNew,
			}, now)
			if err != nil {
				updateDone <- err
				return
			}
			_, err = public.UpsertPlan(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
				"trace-expected-race", draft)
			updateDone <- err
		}()
		close(start)
		run, enqueueErr := enqueue(key, expectedOld)
		if updateErr := <-updateDone; updateErr != nil {
			t.Fatalf("race iteration %d plan update: %v", iteration, updateErr)
		}

		switch {
		case enqueueErr == nil:
			if stored := decodeSpec(run.Spec); stored != raceOld {
				t.Fatalf("race iteration %d created run with spec %+v, want compared snapshot %+v",
					iteration, stored, raceOld)
			}
			if countRuns(key) != 1 {
				t.Fatalf("race iteration %d created %d runs, want 1", iteration, countRuns(key))
			}
			// The run is still queued, so terminate this iteration's fixture before
			// repeating. Otherwise successful races accumulate against the shared
			// workspace queue budget and later iterations fail with ErrQueueFull.
			// The linearization assertions above already observed the queued run.
			canceled, cancelErr := public.CancelRun(ctx, first.OrgID, workspaceID,
				first.UserID, first.UserID, "trace-expected-race", run.ID)
			if cancelErr != nil || canceled.Status != StatusCanceled {
				t.Fatalf("race iteration %d cancel fixture run = %+v, %v", iteration, canceled, cancelErr)
			}
		case errors.Is(enqueueErr, ErrPlanChanged):
			if countRuns(key) != 0 {
				t.Fatalf("race iteration %d rejected but created %d runs", iteration, countRuns(key))
			}
		default:
			t.Fatalf("race iteration %d enqueue err = %v", iteration, enqueueErr)
		}
	}
}
