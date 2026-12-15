package queue

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/bootstrap"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

func createPersonalWorkspace(t *testing.T, pool *pgxpool.Pool, orgID, ownerID string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(t.Context(), `
		INSERT INTO workspaces(org_id, kind, owner_user_id, runtime_profile_id, desired_state, observed_state)
		VALUES($1, 'personal', $2, 'interactive-default', 'stopped', 'stopped')
		RETURNING id
	`, orgID, ownerID).Scan(&id); err != nil {
		t.Fatalf("create personal workspace: %v", err)
	}
	return id
}

func decodeRaw(t *testing.T, raw json.RawMessage) map[string]any {
	t.Helper()
	value := map[string]any{}
	if err := json.Unmarshal(raw, &value); err != nil {
		t.Fatalf("decode JSON %s: %v", raw, err)
	}
	return value
}

func TestPostgresCloudAgentQueue(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	makeOrg := func() bootstrap.Result {
		t.Helper()
		suffix := uuid.NewString()
		result, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
			OrgName: "Cloud agent integration", OrgSlug: "cloud-agent-" + suffix,
			Email: "owner-" + suffix + "@example.test", Password: "fixture-cloud-agent-password",
			Role: "owner", DisplayName: "Cloud agent owner",
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if _, err := ownerPool.Exec(context.Background(), "DELETE FROM orgs WHERE id=$1", result.OrgID); err != nil {
				t.Errorf("clean cloud agent tenant: %v", err)
			}
		})
		return result
	}
	first, second := makeOrg(), makeOrg()
	workspaceID := createPersonalWorkspace(t, ownerPool, first.OrgID, first.UserID)

	public := NewStore(appPool)
	scheduler := NewSchedulerStore(ownerPool)
	now := time.Now().UTC()

	draft, err := NormalizePlan(SkillDailyBrief, PlanInput{
		Enabled: true, Time: "08:30", Timezone: "Asia/Shanghai",
		Spec: Spec{Topic: "太空简报", SourcePath: "inbox/news.csv", Recipient: "digest@example.test"},
	}, now)
	if err != nil {
		t.Fatal(err)
	}
	due := now.Add(-time.Minute)
	draft.NextRunAt = &due
	plan, err := public.UpsertPlan(ctx, first.OrgID, workspaceID, first.UserID, first.UserID, "trace-plan", draft)
	if err != nil {
		t.Fatal(err)
	}
	if plan.OwnerID != first.UserID || plan.Skill != SkillDailyBrief || plan.Spec == nil {
		t.Fatalf("saved plan = %+v", plan)
	}
	if _, err := public.ListPlans(ctx, first.OrgID, workspaceID, second.UserID); !errors.Is(err, ErrWorkspaceForbidden) {
		t.Fatalf("non-owner list plans err = %v", err)
	}
	if _, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, second.UserID, second.UserID,
		"trace-cross", SkillDailyBrief, "cross-key", nil); !errors.Is(err, ErrWorkspaceForbidden) {
		t.Fatalf("non-owner enqueue err = %v", err)
	}
	plans, err := public.ListPlans(ctx, first.OrgID, workspaceID, first.UserID)
	if err != nil || len(plans) != 1 {
		t.Fatalf("list plans = %+v, %v", plans, err)
	}

	// Two scheduler ticks for the same due slot produce exactly one run.
	if err := scheduler.EnqueueDue(ctx, now); err != nil {
		t.Fatal(err)
	}
	if err := scheduler.EnqueueDue(ctx, now); err != nil {
		t.Fatal(err)
	}
	runs, err := public.ListRuns(ctx, first.OrgID, workspaceID, first.UserID, "", 20)
	if err != nil || len(runs) != 1 || runs[0].Trigger != TriggerSchedule || runs[0].Status != StatusQueued {
		t.Fatalf("scheduled runs = %+v, %v", runs, err)
	}
	plans, err = public.ListPlans(ctx, first.OrgID, workspaceID, first.UserID)
	if err != nil || len(plans) != 1 || plans[0].NextRunAt == nil || !plans[0].NextRunAt.After(now) {
		t.Fatalf("next occurrence = %+v, %v", plans, err)
	}

	job, err := scheduler.claim(ctx, DefaultMaxAttempts, DefaultLeaseTTL)
	if err != nil || job == nil {
		t.Fatalf("claim scheduled run = %+v, %v", job, err)
	}
	if job.ID != runs[0].ID || job.OwnerID != first.UserID || job.WorkspaceID != workspaceID ||
		job.Attempt != 1 || job.LeaseID == "" || len(job.Spec) == 0 {
		t.Fatalf("claimed job = %+v", job)
	}
	if err := scheduler.SaveCheckpoint(ctx, *job, json.RawMessage(`{"step":1}`)); err != nil {
		t.Fatal(err)
	}
	if err := scheduler.Succeed(ctx, *job, json.RawMessage(`{"title":"ok"}`)); err != nil {
		t.Fatal(err)
	}
	succeeded, err := public.GetRun(ctx, first.OrgID, workspaceID, first.UserID, job.ID)
	if err != nil || succeeded.Status != StatusSucceeded || len(succeeded.Checkpoint) == 0 || len(succeeded.Result) == 0 {
		t.Fatalf("succeeded run = %+v, %v", succeeded, err)
	}

	// An expired lease is reaped, retried with a new attempt, and the stale
	// attempt can never persist a completion.
	manual, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-lease", SkillDailyBrief, "lease-key", nil)
	if err != nil {
		t.Fatal(err)
	}
	stale, err := scheduler.claim(ctx, DefaultMaxAttempts, DefaultLeaseTTL)
	if err != nil || stale == nil || stale.ID != manual.ID {
		t.Fatalf("claim manual run = %+v, %v", stale, err)
	}
	if _, err := ownerPool.Exec(ctx,
		"UPDATE cloud_agent_runs SET lease_until=now()-interval '1 second' WHERE id=$1", stale.ID); err != nil {
		t.Fatal(err)
	}
	recovery, err := scheduler.reap(ctx, DefaultMaxAttempts)
	if err != nil {
		t.Fatal(err)
	}
	if recovery.requeued != 1 || recovery.attemptsExhausted != 0 || recovery.needsReview != 0 {
		t.Fatalf("stale lease recovery = %+v, want 1 requeued", recovery)
	}
	repeated, err := scheduler.reap(ctx, DefaultMaxAttempts)
	if err != nil {
		t.Fatal(err)
	}
	if !repeated.empty() {
		t.Fatalf("repeated recovery = %+v, want no transitions", repeated)
	}
	if _, err := ownerPool.Exec(ctx,
		"UPDATE cloud_agent_runs SET available_at=now() WHERE id=$1", stale.ID); err != nil {
		t.Fatal(err)
	}
	retried, err := scheduler.claim(ctx, DefaultMaxAttempts, DefaultLeaseTTL)
	if err != nil || retried == nil || retried.ID != manual.ID || retried.Attempt != 2 || retried.LeaseID == stale.LeaseID {
		t.Fatalf("retried claim = %+v, %v", retried, err)
	}
	if err := scheduler.Succeed(ctx, *stale, json.RawMessage(`{"stale":true}`)); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("stale completion err = %v", err)
	}
	if err := scheduler.Succeed(ctx, *retried, json.RawMessage(`{"ok":true}`)); err != nil {
		t.Fatal(err)
	}

	// Manual idempotency, cancellation, and terminal-state protection.
	idempotent, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-idem", SkillDailyBrief, "idem-key", nil)
	if err != nil {
		t.Fatal(err)
	}
	replay, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-idem", SkillDailyBrief, "idem-key", nil)
	if err != nil || replay.ID != idempotent.ID || replay.Trigger != TriggerManual {
		t.Fatalf("manual replay = %+v, %v", replay, err)
	}
	canceled, err := public.CancelRun(ctx, first.OrgID, workspaceID, first.UserID, first.UserID, "trace-cancel", idempotent.ID)
	if err != nil || canceled.Status != StatusCanceled {
		t.Fatalf("canceled run = %+v, %v", canceled, err)
	}
	if again, err := public.CancelRun(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-cancel", idempotent.ID); err != nil || again.Status != StatusCanceled {
		t.Fatalf("repeat cancel = %+v, %v", again, err)
	}
	if _, err := public.CancelRun(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-cancel", succeeded.ID); !errors.Is(err, ErrRunTerminal) {
		t.Fatalf("cancel terminal err = %v", err)
	}

	// Side-effect guard: one in-flight claim, later statuses visible, and an
	// unknown outcome parks the run in needs_review with its result kept.
	effectRun, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-effect", SkillDailyBrief, "effect-key", nil)
	if err != nil {
		t.Fatal(err)
	}
	effectJob, err := scheduler.claim(ctx, DefaultMaxAttempts, DefaultLeaseTTL)
	if err != nil || effectJob == nil || effectJob.ID != effectRun.ID {
		t.Fatalf("claim effect run = %+v, %v", effectJob, err)
	}
	guard := NewGuard(scheduler)
	effectID := "email:digest@example.test"
	status, acquired, err := guard.Claim(ctx, *effectJob, effectID)
	if err != nil || status != EffectSending || !acquired {
		t.Fatalf("first effect claim = %s %v %v", status, acquired, err)
	}
	status, acquired, err = guard.Claim(ctx, *effectJob, effectID)
	if err != nil || status != EffectSending || acquired {
		t.Fatalf("second effect claim = %s %v %v", status, acquired, err)
	}
	if err := guard.Complete(ctx, *effectJob, effectID, EffectUnknown, "smtp timeout"); err != nil {
		t.Fatal(err)
	}
	if status, err := guard.Lookup(ctx, effectJob.ID, effectID); err != nil || status != EffectUnknown {
		t.Fatalf("effect lookup = %s, %v", status, err)
	}

	// failed is a terminal replay, not a license to send again automatically.
	failedEffectID := "email:failed@example.test"
	if status, acquired, err := guard.Claim(ctx, *effectJob, failedEffectID); err != nil ||
		status != EffectSending || !acquired {
		t.Fatalf("failed effect initial claim = %s %v %v", status, acquired, err)
	}
	if err := guard.Complete(ctx, *effectJob, failedEffectID, EffectFailed, "smtp rejected"); err != nil {
		t.Fatal(err)
	}
	if status, acquired, err := guard.Claim(ctx, *effectJob, failedEffectID); err != nil ||
		status != EffectFailed || acquired {
		t.Fatalf("failed effect replay = %s %v %v", status, acquired, err)
	}

	if err := scheduler.NeedsReview(ctx, *effectJob, json.RawMessage(`{"draft":"kept"}`), "delivery unknown"); err != nil {
		t.Fatal(err)
	}
	reviewed, err := public.GetRun(ctx, first.OrgID, workspaceID, first.UserID, effectJob.ID)
	if err != nil || reviewed.Status != StatusNeedsReview || reviewed.DeliveryStatus != DeliveryUnknown ||
		len(reviewed.Result) == 0 {
		t.Fatalf("needs review run = %+v, %v", reviewed, err)
	}

	// A worker crash mid-send is reaped to needs_review, never requeued.
	reapRun, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-reap", SkillDailyBrief, "reap-key", nil)
	if err != nil {
		t.Fatal(err)
	}
	reapJob, err := scheduler.claim(ctx, DefaultMaxAttempts, DefaultLeaseTTL)
	if err != nil || reapJob == nil || reapJob.ID != reapRun.ID {
		t.Fatalf("claim reap run = %+v, %v", reapJob, err)
	}
	if _, acquired, err := guard.Claim(ctx, *reapJob, "email:other@example.test"); err != nil || !acquired {
		t.Fatalf("claim effect for reap = %v %v", acquired, err)
	}
	if _, err := ownerPool.Exec(ctx,
		"UPDATE cloud_agent_runs SET lease_until=now()-interval '1 second' WHERE id=$1", reapJob.ID); err != nil {
		t.Fatal(err)
	}
	recovery, err = scheduler.reap(ctx, DefaultMaxAttempts)
	if err != nil {
		t.Fatal(err)
	}
	if recovery.needsReview != 1 || recovery.requeued != 0 || recovery.attemptsExhausted != 0 {
		t.Fatalf("unknown send recovery = %+v, want 1 needs_review", recovery)
	}
	repeated, err = scheduler.reap(ctx, DefaultMaxAttempts)
	if err != nil {
		t.Fatal(err)
	}
	if !repeated.empty() {
		t.Fatalf("repeated unknown send recovery = %+v, want no transitions", repeated)
	}
	reaped, err := public.GetRun(ctx, first.OrgID, workspaceID, first.UserID, reapJob.ID)
	if err != nil || reaped.Status != StatusNeedsReview || reaped.DeliveryStatus != DeliveryUnknown {
		t.Fatalf("reaped run = %+v, %v", reaped, err)
	}
	if status, err := guard.Lookup(ctx, reapJob.ID, "email:other@example.test"); err != nil || status != EffectUnknown {
		t.Fatalf("reaped effect = %s, %v", status, err)
	}

	// Canceling a run with an in-flight send must expose needs_review/unknown,
	// mark the effect unknown, and fence the old worker from completing it.
	cancelRun, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-cancel-effect", SkillDailyBrief, "cancel-effect-key", nil)
	if err != nil {
		t.Fatal(err)
	}
	cancelJob, err := scheduler.claim(ctx, DefaultMaxAttempts, DefaultLeaseTTL)
	if err != nil || cancelJob == nil || cancelJob.ID != cancelRun.ID {
		t.Fatalf("claim cancel effect run = %+v, %v", cancelJob, err)
	}
	cancelEffectID := "email:cancel@example.test"
	if status, acquired, err := guard.Claim(ctx, *cancelJob, cancelEffectID); err != nil ||
		status != EffectSending || !acquired {
		t.Fatalf("cancel effect claim = %s %v %v", status, acquired, err)
	}
	uncertain, err := public.CancelRun(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-cancel-effect", cancelJob.ID)
	if err != nil || uncertain.Status != StatusNeedsReview || uncertain.DeliveryStatus != DeliveryUnknown {
		t.Fatalf("cancel with sending effect = %+v, %v", uncertain, err)
	}
	if status, err := guard.Lookup(ctx, cancelJob.ID, cancelEffectID); err != nil || status != EffectUnknown {
		t.Fatalf("canceled sending effect = %s, %v", status, err)
	}
	if err := scheduler.CheckLease(ctx, *cancelJob); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("canceled lease check = %v", err)
	}
	if err := guard.Complete(ctx, *cancelJob, cancelEffectID, EffectSent, "late receipt"); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("late completion after cancel = %v", err)
	}
	stillUncertain, err := public.GetRun(ctx, first.OrgID, workspaceID, first.UserID, cancelJob.ID)
	if err != nil || stillUncertain.Status != StatusNeedsReview ||
		stillUncertain.DeliveryStatus != DeliveryUnknown {
		t.Fatalf("run after late completion = %+v, %v", stillUncertain, err)
	}

	// Worker.execute persists a success and parks an uncertain delivery without
	// retrying, keeping the checkpoint in both cases.
	successRun, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-worker-ok", SkillDailyBrief, "worker-ok-key", nil)
	if err != nil {
		t.Fatal(err)
	}
	successJob, err := scheduler.claim(ctx, DefaultMaxAttempts, DefaultLeaseTTL)
	if err != nil || successJob == nil || successJob.ID != successRun.ID {
		t.Fatalf("claim worker success run = %+v, %v", successJob, err)
	}
	successWorker := NewWorker(scheduler, func(
		execCtx context.Context, _ Job, checkpoint func(context.Context, json.RawMessage) error,
	) (json.RawMessage, error) {
		if err := checkpoint(execCtx, json.RawMessage(`{"step":2}`)); err != nil {
			return nil, err
		}
		return json.RawMessage(`{"ok":true}`), nil
	})
	successWorker.execute(ctx, *successJob)
	successDetail, err := public.GetRun(ctx, first.OrgID, workspaceID, first.UserID, successJob.ID)
	if err != nil || successDetail.Status != StatusSucceeded ||
		decodeRaw(t, successDetail.Checkpoint)["step"] != float64(2) ||
		decodeRaw(t, successDetail.Result)["ok"] != true {
		t.Fatalf("worker success detail = %+v, %v", successDetail, err)
	}

	unknownRun, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-worker-unknown", SkillDailyBrief, "worker-unknown-key", nil)
	if err != nil {
		t.Fatal(err)
	}
	unknownJob, err := scheduler.claim(ctx, DefaultMaxAttempts, DefaultLeaseTTL)
	if err != nil || unknownJob == nil || unknownJob.ID != unknownRun.ID {
		t.Fatalf("claim worker unknown run = %+v, %v", unknownJob, err)
	}
	unknownWorker := NewWorker(scheduler, func(
		execCtx context.Context, job Job, checkpoint func(context.Context, json.RawMessage) error,
	) (json.RawMessage, error) {
		if err := checkpoint(execCtx, json.RawMessage(`{"step":"effect"}`)); err != nil {
			return nil, err
		}
		if status, acquired, err := guard.Claim(execCtx, job, "email:worker-unknown@example.test"); err != nil {
			return nil, err
		} else if !acquired {
			return nil, fmt.Errorf("unexpected effect replay: %s", status)
		}
		return nil, fmt.Errorf("smtp: %w", ErrDeliveryUnknown)
	})
	unknownWorker.execute(ctx, *unknownJob)
	unknownDetail, err := public.GetRun(ctx, first.OrgID, workspaceID, first.UserID, unknownJob.ID)
	if err != nil || unknownDetail.Status != StatusNeedsReview ||
		unknownDetail.DeliveryStatus != DeliveryUnknown ||
		decodeRaw(t, unknownDetail.Checkpoint)["step"] != "effect" {
		t.Fatalf("worker unknown detail = %+v, %v", unknownDetail, err)
	}
	if status, err := guard.Lookup(ctx, unknownJob.ID, "email:worker-unknown@example.test"); err != nil ||
		status != EffectUnknown {
		t.Fatalf("worker unknown effect = %s, %v", status, err)
	}

	// The attempt budget is bounded: an expired lease on the last permitted
	// attempt fails the run instead of requeueing it again. Intermediate passes
	// requeue exactly once and a repeated pass makes no transitions.
	exhaustRun, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-exhaust", SkillDailyBrief, "exhaust-key", nil)
	if err != nil {
		t.Fatal(err)
	}
	for attempt := 1; attempt <= DefaultMaxAttempts; attempt++ {
		exhaustJob, err := scheduler.claim(ctx, DefaultMaxAttempts, DefaultLeaseTTL)
		if err != nil || exhaustJob == nil || exhaustJob.ID != exhaustRun.ID || exhaustJob.Attempt != attempt {
			t.Fatalf("claim attempt %d = %+v, %v", attempt, exhaustJob, err)
		}
		if _, err := ownerPool.Exec(ctx,
			"UPDATE cloud_agent_runs SET lease_until=now()-interval '1 second' WHERE id=$1",
			exhaustJob.ID); err != nil {
			t.Fatal(err)
		}
		recovery, err := scheduler.reap(ctx, DefaultMaxAttempts)
		if err != nil {
			t.Fatal(err)
		}
		if attempt < DefaultMaxAttempts {
			if recovery.requeued != 1 || recovery.attemptsExhausted != 0 || recovery.needsReview != 0 {
				t.Fatalf("attempt %d recovery = %+v, want 1 requeued", attempt, recovery)
			}
			if _, err := ownerPool.Exec(ctx,
				"UPDATE cloud_agent_runs SET available_at=now() WHERE id=$1", exhaustJob.ID); err != nil {
				t.Fatal(err)
			}
			continue
		}
		if recovery.attemptsExhausted != 1 || recovery.requeued != 0 || recovery.needsReview != 0 {
			t.Fatalf("exhausted recovery = %+v, want 1 attempts_exhausted", recovery)
		}
		repeated, err := scheduler.reap(ctx, DefaultMaxAttempts)
		if err != nil {
			t.Fatal(err)
		}
		if !repeated.empty() {
			t.Fatalf("repeated exhausted recovery = %+v, want no transitions", repeated)
		}
	}
	exhausted, err := public.GetRun(ctx, first.OrgID, workspaceID, first.UserID, exhaustRun.ID)
	if err != nil || exhausted.Status != StatusFailed || exhausted.Attempts != DefaultMaxAttempts {
		t.Fatalf("exhausted run = %+v, %v", exhausted, err)
	}

	// The scheduled enqueue path enforces the same workspace cap under the same
	// advisory lock. A full queue leaves the due plan untouched for a later tick.
	if _, err := ownerPool.Exec(ctx, `
		INSERT INTO cloud_agent_runs(org_id, owner_user_id, workspace_id, skill, trigger, status, spec)
		SELECT $1,$2,$3,'daily-brief','manual','queued','{}'::jsonb
		FROM generate_series(1,$4::int)
	`, first.OrgID, first.UserID, workspaceID, DefaultQueueLimit); err != nil {
		t.Fatal(err)
	}
	if _, err := ownerPool.Exec(ctx, `
		UPDATE cloud_agent_plans SET next_run_at=now()-interval '1 minute', updated_at=now() WHERE id=$1
	`, plan.ID); err != nil {
		t.Fatal(err)
	}
	if err := scheduler.EnqueueDue(ctx, now); err != nil {
		t.Fatal(err)
	}
	var stillDue bool
	if err := ownerPool.QueryRow(ctx, `
		SELECT next_run_at <= now() FROM cloud_agent_plans WHERE id=$1
	`, plan.ID).Scan(&stillDue); err != nil {
		t.Fatal(err)
	}
	if !stillDue {
		t.Fatal("scheduled enqueue advanced a plan while the workspace queue was full")
	}
	if _, err := ownerPool.Exec(ctx,
		"DELETE FROM cloud_agent_runs WHERE workspace_id=$1 AND status='queued'", workspaceID); err != nil {
		t.Fatal(err)
	}

	// RLS keeps another tenant from seeing any of the first tenant's rows.
	if err := db.WithTenant(ctx, appPool, second.OrgID, func(tx pgx.Tx) error {
		var plans, runs, effects int
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM cloud_agent_plans").Scan(&plans); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM cloud_agent_runs").Scan(&runs); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM cloud_agent_effects").Scan(&effects); err != nil {
			return err
		}
		if plans != 0 || runs != 0 || effects != 0 {
			t.Errorf("other tenant sees plans=%d runs=%d effects=%d", plans, runs, effects)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestPostgresCloudAgentScheduledBriefNotifications(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	makeOrg := func(label string) bootstrap.Result {
		t.Helper()
		suffix := uuid.NewString()
		result, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
			OrgName: label + " brief notifications", OrgSlug: label + "-brief-" + suffix,
			Email: label + "-owner-" + suffix + "@example.test", Password: "fixture-brief-password",
			Role: "owner", DisplayName: label + " owner",
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if _, err := ownerPool.Exec(context.Background(), "DELETE FROM orgs WHERE id=$1", result.OrgID); err != nil {
				t.Errorf("clean %s tenant: %v", label, err)
			}
		})
		return result
	}

	first, second := makeOrg("first"), makeOrg("second")
	workspaceID := createPersonalWorkspace(t, ownerPool, first.OrgID, first.UserID)

	var colleagueID string
	if err := ownerPool.QueryRow(ctx, `
		INSERT INTO users(org_id, email, password_hash, display_name)
		VALUES($1,$2,'fixture-hash','Colleague') RETURNING id
	`, first.OrgID, "colleague-"+uuid.NewString()+"@example.test").Scan(&colleagueID); err != nil {
		t.Fatal(err)
	}

	public := NewStore(appPool)
	scheduler := NewSchedulerStore(ownerPool)
	now := time.Now().UTC().Truncate(time.Microsecond)

	draft, err := NormalizePlan(SkillDailyBrief, PlanInput{
		Enabled: true, Time: "09:00", Timezone: "Asia/Shanghai",
		Spec: Spec{Topic: "政策要闻"},
	}, now)
	if err != nil {
		t.Fatal(err)
	}
	due := now.Add(-time.Minute)
	draft.NextRunAt = &due
	plan, err := public.UpsertPlan(ctx, first.OrgID, workspaceID, first.UserID, first.UserID, "trace-notify-plan", draft)
	if err != nil {
		t.Fatal(err)
	}

	enqueueScheduled := func(at time.Time) Run {
		t.Helper()
		if _, err := ownerPool.Exec(ctx, `
			UPDATE cloud_agent_plans SET next_run_at=$2, updated_at=now() WHERE id=$1
		`, plan.ID, at); err != nil {
			t.Fatal(err)
		}
		if err := scheduler.EnqueueDue(ctx, now); err != nil {
			t.Fatal(err)
		}
		runs, err := public.ListRuns(ctx, first.OrgID, workspaceID, first.UserID, SkillDailyBrief, MaxRunListLimit)
		if err != nil {
			t.Fatal(err)
		}
		for _, run := range runs {
			if run.ScheduledAt != nil && run.ScheduledAt.Equal(at) {
				return run
			}
		}
		t.Fatalf("scheduled run at %s was not materialized", at)
		return Run{}
	}
	claimRun := func(wantID string) Job {
		t.Helper()
		job, err := scheduler.claim(ctx, DefaultMaxAttempts, DefaultLeaseTTL)
		if err != nil || job == nil || job.ID != wantID {
			t.Fatalf("claim %s = %+v, %v", wantID, job, err)
		}
		return *job
	}
	countNotifications := func(pool *pgxpool.Pool, orgID, userID string) int {
		t.Helper()
		items, _, err := store.NewPostgres(pool).ListUserNotifications(ctx, orgID, userID, "", 100)
		if err != nil {
			t.Fatalf("list notifications for %s: %v", userID, err)
		}
		return len(items)
	}
	notificationView := func(item domain.UserNotification) storeNotificationView {
		return storeNotificationView{
			ID:            item.ID,
			Kind:          item.Kind,
			TaskID:        item.TaskID,
			Title:         item.Title,
			Body:          item.Body,
			ArtifactPath:  item.ArtifactPath,
			CloudAgentRun: item.CloudAgentRun,
			Read:          item.Read,
		}
	}
	findNotification := func(pool *pgxpool.Pool, orgID, userID, title string) storeNotificationView {
		t.Helper()
		items, _, err := store.NewPostgres(pool).ListUserNotifications(ctx, orgID, userID, "", 100)
		if err != nil {
			t.Fatalf("list notifications for %s: %v", userID, err)
		}
		for _, item := range items {
			if item.Title == title {
				return notificationView(item)
			}
		}
		t.Fatalf("notification %q not found for %s", title, userID)
		return storeNotificationView{}
	}
	findNotificationByID := func(pool *pgxpool.Pool, orgID, userID, id string) storeNotificationView {
		t.Helper()
		items, _, err := store.NewPostgres(pool).ListUserNotifications(ctx, orgID, userID, "", 100)
		if err != nil {
			t.Fatalf("list notifications for %s: %v", userID, err)
		}
		for _, item := range items {
			if item.ID == id {
				return notificationView(item)
			}
		}
		t.Fatalf("notification %s not found for %s among page %+v", id, userID, items)
		return storeNotificationView{}
	}

	// A committed scheduled success writes exactly one durable notice under the
	// owner's tenant and account, with no task, artifact, source, or raw error.
	successRun := enqueueScheduled(now.Add(-2 * time.Minute))
	successJob := claimRun(successRun.ID)
	if err := scheduler.Succeed(ctx, successJob, json.RawMessage(`{"path":"briefs/secret.md"}`)); err != nil {
		t.Fatal(err)
	}
	successNotice := findNotification(appPool, first.OrgID, first.UserID, "政策简报已生成")
	if successNotice.Kind != "task.succeeded" || successNotice.TaskID != "" ||
		successNotice.ArtifactPath != "" || successNotice.Title != "政策简报已生成" ||
		successNotice.Body == "" {
		t.Fatalf("scheduled success notice = %+v", successNotice)
	}
	if successNotice.CloudAgentRun == nil ||
		successNotice.CloudAgentRun.RunID != successRun.ID ||
		successNotice.CloudAgentRun.WorkspaceID != workspaceID {
		t.Fatalf("scheduled success notice pointer = %+v, want run %s in workspace %s",
			successNotice.CloudAgentRun, successRun.ID, workspaceID)
	}
	if strings.Contains(successNotice.Body, "http") || strings.Contains(successNotice.Body, "secret") {
		t.Fatalf("success notice leaked run detail: %q", successNotice.Body)
	}
	if count := countNotifications(appPool, first.OrgID, first.UserID); count != 1 {
		t.Fatalf("owner notifications after success = %d, want 1", count)
	}

	// Repeated completion and a stale/dropped lease after re-claim cannot add a
	// second notice for the same run.
	if err := scheduler.Succeed(ctx, successJob, json.RawMessage(`{"again":true}`)); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("repeat completion err = %v", err)
	}
	if count := countNotifications(appPool, first.OrgID, first.UserID); count != 1 {
		t.Fatalf("owner notifications after repeat completion = %d, want 1", count)
	}
	if count := countNotifications(appPool, first.OrgID, colleagueID); count != 0 {
		t.Fatalf("same-tenant colleague notifications = %d, want 0", count)
	}
	if count := countNotifications(appPool, second.OrgID, second.UserID); count != 0 {
		t.Fatalf("other tenant notifications = %d, want 0", count)
	}

	// Manual runs are outside the scheduled briefing contract.
	manual, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-notify-manual", SkillDailyBrief, "notify-manual-key", nil)
	if err != nil {
		t.Fatal(err)
	}
	manualJob := claimRun(manual.ID)
	if err := scheduler.Succeed(ctx, manualJob, json.RawMessage(`{"ok":true}`)); err != nil {
		t.Fatal(err)
	}
	if count := countNotifications(appPool, first.OrgID, first.UserID); count != 1 {
		t.Fatalf("owner notifications after manual success = %d, want 1", count)
	}

	// A transient retry is not terminal and must not notify; the terminal failure
	// that follows notifies once with generic text.
	retryRun := enqueueScheduled(now.Add(-3 * time.Minute))
	retryJob := claimRun(retryRun.ID)
	if err := scheduler.Fail(ctx, retryJob, "transient: https://private.example/raw", true); err != nil {
		t.Fatal(err)
	}
	if count := countNotifications(appPool, first.OrgID, first.UserID); count != 1 {
		t.Fatalf("owner notifications after transient retry = %d, want 1", count)
	}
	if _, err := ownerPool.Exec(ctx, `
		UPDATE cloud_agent_runs SET available_at=now() WHERE id=$1
	`, retryRun.ID); err != nil {
		t.Fatal(err)
	}
	retryJob = claimRun(retryRun.ID)
	if err := scheduler.Fail(ctx, retryJob, "terminal: /private/secret.txt", false); err != nil {
		t.Fatal(err)
	}
	failedNotice := findNotification(appPool, first.OrgID, first.UserID, "政策简报生成失败")
	if failedNotice.Kind != "task.failed" || failedNotice.Title != "政策简报生成失败" ||
		failedNotice.TaskID != "" || failedNotice.ArtifactPath != "" {
		t.Fatalf("terminal failure notice = %+v", failedNotice)
	}
	if failedNotice.CloudAgentRun == nil || failedNotice.CloudAgentRun.RunID != retryRun.ID ||
		failedNotice.CloudAgentRun.WorkspaceID != workspaceID {
		t.Fatalf("terminal failure notice pointer = %+v, want run %s", failedNotice.CloudAgentRun, retryRun.ID)
	}
	if strings.Contains(failedNotice.Body, "http") || strings.Contains(failedNotice.Body, "secret") {
		t.Fatalf("failure notice leaked raw error: %q", failedNotice.Body)
	}
	if count := countNotifications(appPool, first.OrgID, first.UserID); count != 2 {
		t.Fatalf("owner notifications after terminal failure = %d, want 2", count)
	}

	// Needs-review is terminal for the scheduled brief and notifies as a failure.
	reviewRun := enqueueScheduled(now.Add(-4 * time.Minute))
	reviewJob := claimRun(reviewRun.ID)
	if err := scheduler.NeedsReview(ctx, reviewJob, json.RawMessage(`{"path":"briefs/secret.md"}`),
		"unknown: https://private.example/raw"); err != nil {
		t.Fatal(err)
	}
	reviewNotice := findNotification(appPool, first.OrgID, first.UserID, "政策简报结果待核实")
	if reviewNotice.Kind != "task.failed" || reviewNotice.Title != "政策简报结果待核实" ||
		reviewNotice.TaskID != "" || reviewNotice.ArtifactPath != "" {
		t.Fatalf("needs-review notice = %+v", reviewNotice)
	}
	if reviewNotice.CloudAgentRun == nil || reviewNotice.CloudAgentRun.RunID != reviewRun.ID ||
		reviewNotice.CloudAgentRun.WorkspaceID != workspaceID {
		t.Fatalf("needs-review notice pointer = %+v, want run %s", reviewNotice.CloudAgentRun, reviewRun.ID)
	}
	if count := countNotifications(appPool, first.OrgID, first.UserID); count != 3 {
		t.Fatalf("owner notifications after needs-review = %d, want 3", count)
	}

	// A dropped lease re-claimed by a new attempt notifies only when the new
	// attempt commits; the stale attempt remains fenced and silent.
	leaseRun := enqueueScheduled(now.Add(-5 * time.Minute))
	staleJob := claimRun(leaseRun.ID)
	if _, err := ownerPool.Exec(ctx, `
		UPDATE cloud_agent_runs SET lease_until=now()-interval '1 second' WHERE id=$1
	`, leaseRun.ID); err != nil {
		t.Fatal(err)
	}
	recovery, err := scheduler.reap(ctx, DefaultMaxAttempts)
	if err != nil {
		t.Fatal(err)
	}
	if recovery.requeued != 1 || recovery.attemptsExhausted != 0 || recovery.needsReview != 0 {
		t.Fatalf("scheduled stale lease recovery = %+v, want 1 requeued", recovery)
	}
	if _, err := ownerPool.Exec(ctx, `
		UPDATE cloud_agent_runs SET available_at=now() WHERE id=$1
	`, leaseRun.ID); err != nil {
		t.Fatal(err)
	}
	freshJob := claimRun(leaseRun.ID)
	if freshJob.LeaseID == staleJob.LeaseID {
		t.Fatal("reclaimed run kept the dropped lease")
	}
	if err := scheduler.Succeed(ctx, staleJob, json.RawMessage(`{"stale":true}`)); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("stale completion err = %v", err)
	}
	if count := countNotifications(appPool, first.OrgID, first.UserID); count != 3 {
		t.Fatalf("owner notifications after stale completion = %d, want 3", count)
	}
	if err := scheduler.Succeed(ctx, freshJob, json.RawMessage(`{"ok":true}`)); err != nil {
		t.Fatal(err)
	}
	if count := countNotifications(appPool, first.OrgID, first.UserID); count != 4 {
		t.Fatalf("owner notifications after reclaimed success = %d, want 4", count)
	}

	// A committed terminal run whose owner no longer belongs to the personal
	// workspace is not eligible for the owner's inbox.
	ineligibleRun := enqueueScheduled(now.Add(-6 * time.Minute))
	ineligibleJob := claimRun(ineligibleRun.ID)
	if _, err := ownerPool.Exec(ctx, `
		UPDATE cloud_agent_runs SET owner_user_id=$2 WHERE id=$1
	`, ineligibleRun.ID, colleagueID); err != nil {
		t.Fatal(err)
	}
	if err := scheduler.Succeed(ctx, ineligibleJob, json.RawMessage(`{"ok":true}`)); err != nil {
		t.Fatal(err)
	}
	if count := countNotifications(appPool, first.OrgID, first.UserID); count != 4 {
		t.Fatalf("owner notifications after ineligible completion = %d, want 4", count)
	}
	if count := countNotifications(appPool, first.OrgID, colleagueID); count != 0 {
		t.Fatalf("ineligible colleague notifications = %d, want 0", count)
	}

	// The link is scoped by org and owner, not only by run id: a notice can
	// never point at another tenant's run or a same-tenant colleague's run.
	secondWorkspaceID := createPersonalWorkspace(t, ownerPool, second.OrgID, second.UserID)
	var secondRunID string
	if err := ownerPool.QueryRow(ctx, `
		INSERT INTO cloud_agent_runs(org_id, owner_user_id, workspace_id, skill, trigger, status, spec)
		VALUES($1,$2,$3,'daily-brief','manual','queued','{}'::jsonb)
		RETURNING id::text
	`, second.OrgID, second.UserID, secondWorkspaceID).Scan(&secondRunID); err != nil {
		t.Fatalf("create other-tenant run: %v", err)
	}
	var unlinkedRunID string
	if err := ownerPool.QueryRow(ctx, `
		INSERT INTO cloud_agent_runs(org_id, owner_user_id, workspace_id, skill, trigger, status, spec)
		VALUES($1,$2,$3,'daily-brief','manual','queued','{}'::jsonb)
		RETURNING id::text
	`, first.OrgID, first.UserID, workspaceID).Scan(&unlinkedRunID); err != nil {
		t.Fatalf("create unlinked run: %v", err)
	}
	expectLinkViolation := func(label, orgID, userID, runID string) {
		t.Helper()
		_, err := ownerPool.Exec(ctx, `
			INSERT INTO user_notifications(org_id, user_id, kind, title, cloud_run_id)
			VALUES($1,$2,'task.succeeded','越权链接',$3)
		`, orgID, userID, runID)
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || pgErr.Code != "23503" {
			t.Fatalf("%s link err = %v, want foreign key violation 23503", label, err)
		}
	}
	expectLinkViolation("other tenant", first.OrgID, first.UserID, secondRunID)
	expectLinkViolation("same-tenant colleague", first.OrgID, colleagueID, unlinkedRunID)

	// Deleting the run clears only the reference. The inbox row and its read
	// receipt remain, and the now-orphaned notice no longer advertises a run.
	if marked, err := store.NewPostgres(appPool).MarkUserNotificationsRead(
		ctx, first.OrgID, first.UserID, []string{successNotice.ID},
	); err != nil || marked != 1 {
		t.Fatalf("mark success notice read = %d, %v", marked, err)
	}
	if deleted, err := ownerPool.Exec(ctx, `DELETE FROM cloud_agent_runs WHERE id=$1`, successRun.ID); err != nil {
		t.Fatalf("delete linked run: %v", err)
	} else if deleted.RowsAffected() != 1 {
		t.Fatalf("delete linked run affected %d rows, want 1", deleted.RowsAffected())
	}
	// The success title is repeated by the later reclaimed run, so resolve the
	// exact notice that was marked read instead of the first matching title.
	afterDelete := findNotificationByID(appPool, first.OrgID, first.UserID, successNotice.ID)
	if afterDelete.CloudAgentRun != nil || !afterDelete.Read {
		t.Fatalf("notice %s after run deletion = %+v, want read and no pointer", successNotice.ID, afterDelete)
	}
	var runLinkCleared bool
	if err := ownerPool.QueryRow(ctx,
		`SELECT cloud_run_id IS NULL FROM user_notifications WHERE id=$1`, successNotice.ID,
	).Scan(&runLinkCleared); err != nil {
		t.Fatalf("inspect deleted run link: %v", err)
	}
	if !runLinkCleared {
		t.Fatalf("notice %s still references the deleted run", successNotice.ID)
	}
	if count := countNotifications(appPool, first.OrgID, first.UserID); count != 4 {
		t.Fatalf("owner notifications after run deletion = %d, want 4", count)
	}

	// Historical notices have no run pointer and remain readable, including
	// after the new column and constraint are installed.
	if _, err := ownerPool.Exec(ctx, `
		INSERT INTO user_notifications(org_id, user_id, kind, title, body)
		VALUES($1,$2,'task.succeeded','历史通知','旧任务完成')
	`, first.OrgID, first.UserID); err != nil {
		t.Fatalf("create historical notice: %v", err)
	}
	historical := findNotification(appPool, first.OrgID, first.UserID, "历史通知")
	if historical.CloudAgentRun != nil || historical.TaskID != "" {
		t.Fatalf("historical notice = %+v, want no cloud run pointer", historical)
	}

	// The inbox rows are durable and visible through a fresh connection, as they
	// would be after a worker restart.
	_, freshAppPool := testdb.Open(t)
	if count := countNotifications(freshAppPool, first.OrgID, first.UserID); count != 5 {
		t.Fatalf("owner notifications after reconnect = %d, want 5", count)
	}
	if count := countNotifications(freshAppPool, first.OrgID, colleagueID); count != 0 {
		t.Fatalf("same-tenant colleague notifications after reconnect = %d, want 0", count)
	}
	if count := countNotifications(freshAppPool, second.OrgID, second.UserID); count != 0 {
		t.Fatalf("other tenant notifications after reconnect = %d, want 0", count)
	}

	// A keyed manual run canceled by the previous owner before the reassignment.
	// Its globally unique workspace+skill+key must not let the new owner replay
	// or read the old owner's immutable spec/result, while the previous owner's
	// own replay still returns the canceled run and its stored result.
	const reassignedKey = "reassigned-keyed-canceled"
	keyedRun, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-keyed-before-reassign", SkillDailyBrief, reassignedKey, nil)
	if err != nil {
		t.Fatalf("create keyed run before reassignment: %v", err)
	}
	privateSpec := json.RawMessage(`{"topic":"previous owner private spec"}`)
	privateResult := json.RawMessage(`{"result":"previous owner private result"}`)
	if _, err := ownerPool.Exec(ctx, `
		UPDATE cloud_agent_runs SET spec=$2, result=$3 WHERE id=$1
	`, keyedRun.ID, []byte(privateSpec), []byte(privateResult)); err != nil {
		t.Fatalf("stamp previous owner keyed run: %v", err)
	}
	keyedCanceled, err := public.CancelRun(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-keyed-before-reassign", keyedRun.ID)
	if err != nil || keyedCanceled.Status != StatusCanceled {
		t.Fatalf("cancel keyed run before reassignment = %+v, %v", keyedCanceled, err)
	}
	if replay, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-keyed-before-reassign", SkillDailyBrief, reassignedKey, nil); err != nil ||
		replay.ID != keyedRun.ID || replay.Status != StatusCanceled ||
		!equalSpecJSON(replay.Spec, privateSpec) || !equalSpecJSON(replay.Result, privateResult) {
		t.Fatalf("previous owner keyed canceled replay = %+v, %v", replay, err)
	}

	// A still-cancelable run stored under the previous owner before the
	// reassignment. It stays visible to that owner only through the old
	// workspace relationship, which the reassignment removes.
	var staleRunID string
	if err := ownerPool.QueryRow(ctx, `
		INSERT INTO cloud_agent_runs(org_id, owner_user_id, workspace_id, skill, trigger, status, spec)
		VALUES($1,$2,$3,'daily-brief','manual','queued','{}'::jsonb)
		RETURNING id::text
	`, first.OrgID, first.UserID, workspaceID).Scan(&staleRunID); err != nil {
		t.Fatalf("create pre-reassignment run: %v", err)
	}

	// Give the previous owner's plan non-default options and a due slot so the
	// transfer fixture can prove the new owner neither inherits them nor lets the
	// scheduler materialize a stale run for the old owner.
	oldDue := now.Add(-3 * time.Minute)
	if _, err := ownerPool.Exec(ctx, `
		UPDATE cloud_agent_plans
		SET weekdays=ARRAY[2,4], next_run_at=$2, updated_at=now()
		WHERE id=$1
	`, plan.ID, oldDue); err != nil {
		t.Fatalf("stage previous owner plan options: %v", err)
	}

	// Reassigning the personal workspace within the same tenant must not hand
	// the previous owner's runs to the new owner, nor keep exposing the run
	// pointer to the previous owner.
	if _, err := ownerPool.Exec(ctx, `
		UPDATE workspaces SET owner_user_id=$2 WHERE id=$1
	`, workspaceID, colleagueID); err != nil {
		t.Fatalf("reassign workspace owner: %v", err)
	}
	if _, err := public.GetRun(ctx, first.OrgID, workspaceID, first.UserID, reviewRun.ID); !errors.Is(err, ErrWorkspaceForbidden) {
		t.Fatalf("previous owner get run after reassignment err = %v, want workspace forbidden", err)
	}
	if _, err := public.GetRun(ctx, first.OrgID, workspaceID, colleagueID, reviewRun.ID); !errors.Is(err, ErrRunNotFound) {
		t.Fatalf("new owner get previous owner run err = %v, want run not found", err)
	}
	colleagueRuns, err := public.ListRuns(ctx, first.OrgID, workspaceID, colleagueID, "", 20)
	if err != nil || len(colleagueRuns) != 1 || colleagueRuns[0].ID != ineligibleRun.ID {
		t.Fatalf("new owner runs after reassignment = %+v, %v; want only %s", colleagueRuns, err, ineligibleRun.ID)
	}
	previousItems, _, err := store.NewPostgres(appPool).ListUserNotifications(
		ctx, first.OrgID, first.UserID, "", 100,
	)
	if err != nil || len(previousItems) != 5 {
		t.Fatalf("previous owner notifications after reassignment = %d, %v", len(previousItems), err)
	}
	for _, item := range previousItems {
		if item.CloudAgentRun != nil {
			t.Fatalf("previous owner notice %s still exposes run %+v after reassignment",
				item.ID, item.CloudAgentRun)
		}
	}
	if count := countNotifications(appPool, first.OrgID, colleagueID); count != 0 {
		t.Fatalf("new owner notifications after reassignment = %d, want 0", count)
	}

	// The previous owner's plan is no longer visible to either side, and the new
	// owner must explicitly save a fresh plan before manual runs are allowed.
	oldPlans, err := public.ListPlans(ctx, first.OrgID, workspaceID, colleagueID)
	if err != nil || len(oldPlans) != 0 {
		t.Fatalf("new owner plans after reassignment = %+v, %v; want none", oldPlans, err)
	}
	if _, err := public.ListPlans(ctx, first.OrgID, workspaceID, first.UserID); !errors.Is(err, ErrWorkspaceForbidden) {
		t.Fatalf("previous owner list plans after reassignment err = %v, want workspace forbidden", err)
	}
	if _, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, colleagueID, colleagueID,
		"trace-new-owner-no-plan", SkillDailyBrief, "new-owner-no-plan", nil); !errors.Is(err, ErrPlanRequired) {
		t.Fatalf("new owner manual run without fresh plan err = %v, want plan required", err)
	}
	var noPlanRuns int
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM cloud_agent_runs
		WHERE org_id=$1 AND workspace_id=$2 AND skill='daily-brief' AND client_key=$3
	`, first.OrgID, workspaceID, "new-owner-no-plan").Scan(&noPlanRuns); err != nil {
		t.Fatalf("count new owner no-plan runs: %v", err)
	}
	if noPlanRuns != 0 {
		t.Fatalf("new owner run without fresh plan created %d runs, want 0", noPlanRuns)
	}

	// A due plan owned by the previous owner is not materialized, and its durable
	// slot is not advanced, while the workspace belongs to the new owner.
	var scheduledBefore int
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM cloud_agent_runs
		WHERE org_id=$1 AND workspace_id=$2 AND trigger='schedule'
	`, first.OrgID, workspaceID).Scan(&scheduledBefore); err != nil {
		t.Fatalf("count scheduled runs before stale tick: %v", err)
	}
	if err := scheduler.EnqueueDue(ctx, now); err != nil {
		t.Fatalf("scheduled enqueue after reassignment: %v", err)
	}
	var scheduledAfter int
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM cloud_agent_runs
		WHERE org_id=$1 AND workspace_id=$2 AND trigger='schedule'
	`, first.OrgID, workspaceID).Scan(&scheduledAfter); err != nil {
		t.Fatalf("count scheduled runs after stale tick: %v", err)
	}
	if scheduledAfter != scheduledBefore {
		t.Fatalf("stale previous-owner plan enqueued %d runs, want 0", scheduledAfter-scheduledBefore)
	}
	var stalePlanNext time.Time
	if err := ownerPool.QueryRow(ctx, `
		SELECT next_run_at FROM cloud_agent_plans WHERE id=$1
	`, plan.ID).Scan(&stalePlanNext); err != nil {
		t.Fatalf("read previous owner plan slot: %v", err)
	}
	if !stalePlanNext.Equal(oldDue) {
		t.Fatalf("stale previous-owner plan slot advanced to %s, want %s", stalePlanNext, oldDue)
	}

	// The keyed run still belongs to the previous owner and stays invisible.
	if _, err := public.GetRun(ctx, first.OrgID, workspaceID, colleagueID, keyedRun.ID); !errors.Is(err, ErrRunNotFound) {
		t.Fatalf("new owner get previous owner keyed run err = %v, want run not found", err)
	}

	// Cancellation applies the same owner/fresh-workspace scope as the read
	// path. Replaying the previous owner's stored run id after the reassignment
	// is a 404 for the new owner, and the previous owner cannot reach the
	// workspace at all, so neither can cancel it.
	if _, err := public.CancelRun(ctx, first.OrgID, workspaceID, colleagueID, colleagueID,
		"trace-cancel-reassigned", staleRunID); !errors.Is(err, ErrRunNotFound) {
		t.Fatalf("new owner cancel previous owner run err = %v, want run not found", err)
	}
	if _, err := public.CancelRun(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-cancel-reassigned", staleRunID); !errors.Is(err, ErrWorkspaceForbidden) {
		t.Fatalf("previous owner cancel after reassignment err = %v, want workspace forbidden", err)
	}
	var staleStatus string
	if err := ownerPool.QueryRow(ctx,
		`SELECT status FROM cloud_agent_runs WHERE id=$1`, staleRunID,
	).Scan(&staleStatus); err != nil {
		t.Fatal(err)
	}
	if staleStatus != StatusQueued {
		t.Fatalf("previous owner run status after blocked cancel = %q, want %q", staleStatus, StatusQueued)
	}

	// The new owner must explicitly save a fresh plan. That save replaces the
	// previous owner's row with this owner's own configuration and a daily
	// default, rotates the plan identity, and never inherits the old spec, due
	// slot, time, timezone, or weekday selection.
	freshSpec := Spec{Topic: "新所有者计划", SourcePath: "inbox/fresh.csv"}
	freshDraft, err := NormalizePlan(SkillDailyBrief, PlanInput{
		Enabled: true, Time: "11:45", Timezone: "UTC", Spec: freshSpec,
	}, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	freshPlan, err := public.UpsertPlan(ctx, first.OrgID, workspaceID, colleagueID, colleagueID,
		"trace-new-owner-plan", freshDraft)
	if err != nil {
		t.Fatalf("new owner fresh plan save: %v", err)
	}
	if freshPlan.OwnerID != colleagueID || freshPlan.ID == plan.ID {
		t.Fatalf("fresh plan identity = %+v, want new id owned by %s", freshPlan, colleagueID)
	}
	if !freshPlan.CreatedAt.After(plan.CreatedAt) {
		t.Fatalf("fresh plan createdAt = %s, want after previous %s", freshPlan.CreatedAt, plan.CreatedAt)
	}
	if len(freshPlan.Weekdays) != 0 {
		t.Fatalf("fresh plan inherited weekdays %v, want daily default", freshPlan.Weekdays)
	}
	if freshPlan.Time != "11:45" || freshPlan.Timezone != "UTC" {
		t.Fatalf("fresh plan schedule = %s %s, want 11:45 UTC", freshPlan.Time, freshPlan.Timezone)
	}
	if freshPlan.NextRunAt == nil || !freshPlan.NextRunAt.After(time.Now()) {
		t.Fatalf("fresh plan next run = %v, want a future slot", freshPlan.NextRunAt)
	}
	if local := freshPlan.NextRunAt.UTC(); local.Hour() != 11 || local.Minute() != 45 {
		t.Fatalf("fresh plan next run = %s, want 11:45 UTC", freshPlan.NextRunAt)
	}
	var storedFresh Spec
	if err := json.Unmarshal(freshPlan.Spec, &storedFresh); err != nil || storedFresh != freshSpec {
		t.Fatalf("fresh plan spec = %s, %v; want %+v", freshPlan.Spec, err, freshSpec)
	}
	var rotatedOldID, freshPlanRows int
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM cloud_agent_plans WHERE id=$1
	`, plan.ID).Scan(&rotatedOldID); err != nil {
		t.Fatalf("count previous plan identity: %v", err)
	}
	if rotatedOldID != 0 {
		t.Fatalf("previous owner plan identity %s still exists after fresh save", plan.ID)
	}
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM cloud_agent_plans
		WHERE org_id=$1 AND workspace_id=$2 AND skill='daily-brief' AND owner_user_id=$3
	`, first.OrgID, workspaceID, colleagueID).Scan(&freshPlanRows); err != nil {
		t.Fatalf("count fresh owner plans: %v", err)
	}
	if freshPlanRows != 1 {
		t.Fatalf("fresh owner plans = %d, want 1", freshPlanRows)
	}
	newOwnerPlans, err := public.ListPlans(ctx, first.OrgID, workspaceID, colleagueID)
	if err != nil || len(newOwnerPlans) != 1 || newOwnerPlans[0].ID != freshPlan.ID {
		t.Fatalf("new owner plans after fresh save = %+v, %v", newOwnerPlans, err)
	}

	// The globally unique key still belongs to the previous owner. A new-owner
	// retry with that key must collide without replaying the foreign run's
	// fields and without writing another run or audit entry, for both the
	// legacy and expectedPlan call shapes.
	var keyedRunsBefore, enqueueAuditBefore int
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM cloud_agent_runs
		WHERE org_id=$1 AND workspace_id=$2 AND skill='daily-brief' AND client_key=$3
	`, first.OrgID, workspaceID, reassignedKey).Scan(&keyedRunsBefore); err != nil {
		t.Fatalf("count keyed runs before collision: %v", err)
	}
	if keyedRunsBefore != 1 {
		t.Fatalf("keyed runs before collision = %d, want 1", keyedRunsBefore)
	}
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM audit_log
		WHERE org_id=$1 AND action='cloud_agent.run.enqueue'
	`, first.OrgID).Scan(&enqueueAuditBefore); err != nil {
		t.Fatalf("count enqueue audit before collision: %v", err)
	}
	legacyCollision, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, colleagueID, colleagueID,
		"trace-keyed-collision", SkillDailyBrief, reassignedKey, nil)
	if !errors.Is(err, ErrRunNotFound) {
		t.Fatalf("new owner legacy keyed collision err = %v, want run not found", err)
	}
	if legacyCollision.ID != "" || legacyCollision.Spec != nil || legacyCollision.Result != nil {
		t.Fatalf("new owner legacy keyed collision leaked foreign run: %+v", legacyCollision)
	}
	guardEnabled := true
	// The conditional collision presents the new owner's own fresh plan, so the
	// precondition passes and the hidden previous-owner key collision is the
	// only remaining failure. It still answers with the generic not-found error.
	guardSpec := freshSpec
	guardedCollision, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, colleagueID, colleagueID,
		"trace-keyed-collision", SkillDailyBrief, reassignedKey,
		&ExpectedPlan{Enabled: &guardEnabled, Spec: &guardSpec})
	if !errors.Is(err, ErrRunNotFound) {
		t.Fatalf("new owner guarded keyed collision err = %v, want run not found", err)
	}
	if guardedCollision.ID != "" || guardedCollision.Spec != nil || guardedCollision.Result != nil {
		t.Fatalf("new owner guarded keyed collision leaked foreign run: %+v", guardedCollision)
	}
	var keyedRunsAfter, enqueueAuditAfter int
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM cloud_agent_runs
		WHERE org_id=$1 AND workspace_id=$2 AND skill='daily-brief' AND client_key=$3
	`, first.OrgID, workspaceID, reassignedKey).Scan(&keyedRunsAfter); err != nil {
		t.Fatalf("count keyed runs after collision: %v", err)
	}
	if keyedRunsAfter != keyedRunsBefore {
		t.Fatalf("keyed runs after collision = %d, want unchanged %d", keyedRunsAfter, keyedRunsBefore)
	}
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM audit_log
		WHERE org_id=$1 AND action='cloud_agent.run.enqueue'
	`, first.OrgID).Scan(&enqueueAuditAfter); err != nil {
		t.Fatalf("count enqueue audit after collision: %v", err)
	}
	if enqueueAuditAfter != enqueueAuditBefore {
		t.Fatalf("enqueue audit after collision = %d, want unchanged %d", enqueueAuditAfter, enqueueAuditBefore)
	}
	var keyedOwner, keyedStatus string
	if err := ownerPool.QueryRow(ctx, `
		SELECT owner_user_id, status FROM cloud_agent_runs WHERE id=$1
	`, keyedRun.ID).Scan(&keyedOwner, &keyedStatus); err != nil {
		t.Fatalf("inspect keyed run after collision: %v", err)
	}
	if keyedOwner != first.UserID || keyedStatus != StatusCanceled {
		t.Fatalf("keyed run after collision = owner %s status %s, want %s %s",
			keyedOwner, keyedStatus, first.UserID, StatusCanceled)
	}

	// The new owner's own runs use the fresh plan snapshot and keep the normal
	// cancel lifecycle, including the idempotent replay of an already-canceled
	// run.
	newOwnerRun, err := public.EnqueueManual(ctx, first.OrgID, workspaceID, colleagueID, colleagueID,
		"trace-new-owner", SkillDailyBrief, "new-owner-key", nil)
	if err != nil {
		t.Fatal(err)
	}
	var newOwnerSpec Spec
	if err := json.Unmarshal(newOwnerRun.Spec, &newOwnerSpec); err != nil || newOwnerSpec != freshSpec {
		t.Fatalf("new owner run = %+v, %v; want fresh spec %+v", newOwnerRun, err, freshSpec)
	}
	if newOwnerRun.OwnerID != colleagueID || newOwnerRun.Trigger != TriggerManual {
		t.Fatalf("new owner run = %+v, want manual run owned by %s", newOwnerRun, colleagueID)
	}
	newOwnerCanceled, err := public.CancelRun(ctx, first.OrgID, workspaceID, colleagueID, colleagueID,
		"trace-new-owner-cancel", newOwnerRun.ID)
	if err != nil || newOwnerCanceled.Status != StatusCanceled {
		t.Fatalf("new owner cancel own run = %+v, %v", newOwnerCanceled, err)
	}
	if replayed, err := public.CancelRun(ctx, first.OrgID, workspaceID, colleagueID, colleagueID,
		"trace-new-owner-cancel", newOwnerRun.ID); err != nil || replayed.Status != StatusCanceled {
		t.Fatalf("new owner repeat cancel = %+v, %v", replayed, err)
	}
	if _, err := public.GetRun(ctx, first.OrgID, workspaceID, first.UserID, newOwnerRun.ID); !errors.Is(err, ErrWorkspaceForbidden) {
		t.Fatalf("previous owner peek new owner run err = %v, want workspace forbidden", err)
	}
}

type storeNotificationView struct {
	ID            string
	Kind          string
	TaskID        string
	Title         string
	Body          string
	ArtifactPath  string
	CloudAgentRun *domain.CloudAgentRunRef
	Read          bool
}
