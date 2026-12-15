package queue

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"sort"
	"sync"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/bootstrap"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/deos/control-plane/migrations"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func seedQueueTenant(
	t *testing.T, ctx context.Context, pool *pgxpool.Pool, label string,
) bootstrap.Result {
	t.Helper()
	suffix := uuid.NewString()
	result, err := bootstrap.Run(ctx, pool, bootstrap.Options{
		OrgName: label + " weekly schedule", OrgSlug: "weekly-" + label + "-" + suffix[:8],
		Email: "weekly-" + label + "-" + suffix + "@example.test", Password: "fixture-weekly-password",
		Role: "owner", DisplayName: label + " owner",
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := pool.Exec(context.Background(), "DELETE FROM orgs WHERE id=$1", result.OrgID); err != nil {
			t.Errorf("clean %s tenant: %v", label, err)
		}
	})
	return result
}

func readStoredWeekdays(
	t *testing.T, ctx context.Context, pool *pgxpool.Pool, planID string,
) ([]int32, bool) {
	t.Helper()
	var (
		weekdays []int32
		isNull   bool
	)
	if err := pool.QueryRow(ctx, `
		SELECT weekdays, weekdays IS NULL FROM cloud_agent_plans WHERE id=$1
	`, planID).Scan(&weekdays, &isNull); err != nil {
		t.Fatalf("read stored weekdays: %v", err)
	}
	return weekdays, isNull
}

func isoWeekday(value time.Time) int {
	day := int(value.Weekday())
	if day == 0 {
		return 7
	}
	return day
}

func assertWeekdayMask(t *testing.T, got []int32, want []int) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("stored weekdays = %v, want %v", got, want)
	}
	for index := range want {
		if int(got[index]) != want[index] {
			t.Fatalf("stored weekdays = %v, want %v", got, want)
		}
	}
}

// TestPostgresCloudAgentPlanWeekdaysDailyRows covers rows created before the
// weekdays column existed: NULL means daily, an omitted old-client edit keeps it
// NULL, and the scheduler still materializes one run at the durable due slot.
func TestPostgresCloudAgentPlanWeekdaysDailyRows(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	first := seedQueueTenant(t, ctx, ownerPool, "daily")
	workspaceID := createPersonalWorkspace(t, ownerPool, first.OrgID, first.UserID)
	public := NewStore(appPool)
	scheduler := NewSchedulerStore(ownerPool)

	// The stored slot is several daily periods in the past: a late scheduler must
	// coalesce the missed slots into one run at the durable due time.
	due := time.Now().UTC().Add(-72 * time.Hour).Truncate(time.Microsecond)
	var planID string
	if err := ownerPool.QueryRow(ctx, `
		INSERT INTO cloud_agent_plans(
			org_id, owner_user_id, workspace_id, skill, enabled, run_time, timezone, spec, next_run_at
		) VALUES($1,$2,$3,'daily-brief',true,'08:30','Asia/Shanghai','{"topic":"旧版简报"}'::jsonb,$4)
		RETURNING id
	`, first.OrgID, first.UserID, workspaceID, due).Scan(&planID); err != nil {
		t.Fatal(err)
	}

	stored, isNull := readStoredWeekdays(t, ctx, ownerPool, planID)
	if !isNull || len(stored) != 0 {
		t.Fatalf("legacy daily row weekdays = %v, isNull=%t", stored, isNull)
	}

	// A legacy client omits weekdays entirely. The existing daily selection must
	// survive and the due slot must be preserved.
	legacy, err := NormalizePlan(SkillDailyBrief, PlanInput{
		Enabled: true, Time: "08:30", Timezone: "Asia/Shanghai",
		Spec: Spec{Topic: "旧版简报"},
	}, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	plan, err := public.UpsertPlan(
		ctx, first.OrgID, workspaceID, first.UserID, first.UserID, "trace-daily", legacy)
	if err != nil {
		t.Fatal(err)
	}
	if len(plan.Weekdays) != 0 || plan.NextRunAt == nil || !plan.NextRunAt.Equal(due) {
		t.Fatalf("daily plan after omitted edit = %+v", plan)
	}
	stored, isNull = readStoredWeekdays(t, ctx, ownerPool, plan.ID)
	if !isNull || len(stored) != 0 {
		t.Fatalf("omitted edit changed legacy weekdays = %v, isNull=%t", stored, isNull)
	}

	schedulerNow := time.Now().UTC()
	if err := scheduler.EnqueueDue(ctx, schedulerNow); err != nil {
		t.Fatal(err)
	}
	runs, err := public.ListRuns(ctx, first.OrgID, workspaceID, first.UserID, "", 20)
	if err != nil || len(runs) != 1 {
		t.Fatalf("daily scheduled runs = %+v, %v", runs, err)
	}
	if runs[0].Trigger != TriggerSchedule || runs[0].ScheduledAt == nil || !runs[0].ScheduledAt.Equal(due) {
		t.Fatalf("daily scheduled run = %+v", runs[0])
	}
	var spec Spec
	if err := json.Unmarshal(runs[0].Spec, &spec); err != nil || spec.Topic != "旧版简报" {
		t.Fatalf("daily run spec = %s, %v", runs[0].Spec, err)
	}

	plans, err := public.ListPlans(ctx, first.OrgID, workspaceID, first.UserID)
	if err != nil || len(plans) != 1 || plans[0].NextRunAt == nil {
		t.Fatalf("daily next occurrence = %+v, %v", plans, err)
	}
	want, err := NextDaily("08:30", "Asia/Shanghai", schedulerNow)
	if err != nil {
		t.Fatal(err)
	}
	if !plans[0].NextRunAt.Equal(want) || len(plans[0].Weekdays) != 0 {
		t.Fatalf("daily next = %+v, want %s", plans[0], want)
	}
	if err := scheduler.EnqueueDue(ctx, schedulerNow); err != nil {
		t.Fatal(err)
	}
	if runs, err = public.ListRuns(ctx, first.OrgID, workspaceID, first.UserID, "", 20); err != nil || len(runs) != 1 {
		t.Fatalf("repeated daily tick runs = %+v, %v", runs, err)
	}
}

// TestPostgresCloudAgentPlanWeekdaysWeeklyEdits covers the weekly write path:
// omitted edits retain the mask and due slot, changed schedule settings
// recompute from the inherited mask, an explicit [] resets to daily, and the
// enabled transition recomputes again.
func TestPostgresCloudAgentPlanWeekdaysWeeklyEdits(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	first := seedQueueTenant(t, ctx, ownerPool, "weekly")
	workspaceID := createPersonalWorkspace(t, ownerPool, first.OrgID, first.UserID)
	public := NewStore(appPool)

	normalizeNow := time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC)
	weekdays := []int{5, 1, 3}
	draft, err := NormalizePlan(SkillDailyBrief, PlanInput{
		Enabled: true, Time: "08:30", Timezone: "UTC", Weekdays: &weekdays,
		Spec: Spec{Topic: "每周简报"},
	}, normalizeNow)
	if err != nil {
		t.Fatal(err)
	}
	plan, err := public.UpsertPlan(
		ctx, first.OrgID, workspaceID, first.UserID, first.UserID, "trace-weekly", draft)
	if err != nil {
		t.Fatal(err)
	}
	wantCreate, err := NextOccurrence("08:30", "UTC", []int{1, 3, 5}, normalizeNow)
	if err != nil {
		t.Fatal(err)
	}
	if plan.NextRunAt == nil || !plan.NextRunAt.Equal(wantCreate) ||
		!equalPlanWeekdays(plan.Weekdays, []int{1, 3, 5}) {
		t.Fatalf("weekly plan = %+v, want next %s", plan, wantCreate)
	}
	if plan.OrgID != first.OrgID || plan.OwnerID != first.UserID || plan.WorkspaceID != workspaceID {
		t.Fatalf("weekly plan identity = %+v", plan)
	}
	var spec Spec
	if err := json.Unmarshal(plan.Spec, &spec); err != nil || spec.Topic != "每周简报" {
		t.Fatalf("weekly plan spec = %s, %v", plan.Spec, err)
	}
	stored, isNull := readStoredWeekdays(t, ctx, ownerPool, plan.ID)
	if isNull {
		t.Fatal("weekly plan stored NULL weekdays")
	}
	assertWeekdayMask(t, stored, []int{1, 3, 5})

	// Pin the slot so preservation is distinguishable from a recompute.
	pinned := time.Now().UTC().Add(72 * time.Hour).Truncate(time.Second)
	if _, err := ownerPool.Exec(ctx, `
		UPDATE cloud_agent_plans SET next_run_at=$2, updated_at=now() WHERE id=$1
	`, plan.ID, pinned); err != nil {
		t.Fatal(err)
	}

	// An old client omits weekdays and changes nothing else: keep both the mask
	// and the already computed due slot.
	omitted, err := NormalizePlan(SkillDailyBrief, PlanInput{
		Enabled: true, Time: "08:30", Timezone: "UTC",
		Spec: Spec{Topic: "每周简报"},
	}, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	if omitted.WeekdaysSet {
		t.Fatal("omitted legacy input must not mark weekdays as set")
	}
	plan, err = public.UpsertPlan(
		ctx, first.OrgID, workspaceID, first.UserID, first.UserID, "trace-omitted", omitted)
	if err != nil {
		t.Fatal(err)
	}
	if !equalPlanWeekdays(plan.Weekdays, []int{1, 3, 5}) ||
		plan.NextRunAt == nil || !plan.NextRunAt.Equal(pinned) {
		t.Fatalf("omitted edit changed weekly plan = %+v", plan)
	}
	stored, isNull = readStoredWeekdays(t, ctx, ownerPool, plan.ID)
	if isNull {
		t.Fatal("omitted edit cleared the weekly mask")
	}
	assertWeekdayMask(t, stored, []int{1, 3, 5})

	// Changing the clock and timezone while omitting weekdays must recompute from
	// the inherited weekly mask, never from a provisional daily value.
	before := time.Now().UTC()
	changedDraft, err := NormalizePlan(SkillDailyBrief, PlanInput{
		Enabled: true, Time: "09:15", Timezone: "Asia/Shanghai",
		Spec: Spec{Topic: "每周简报"},
	}, before)
	if err != nil {
		t.Fatal(err)
	}
	changed, err := public.UpsertPlan(
		ctx, first.OrgID, workspaceID, first.UserID, first.UserID, "trace-changed", changedDraft)
	if err != nil {
		t.Fatal(err)
	}
	after := time.Now().UTC()
	wantBefore, err := NextOccurrence("09:15", "Asia/Shanghai", []int{1, 3, 5}, before)
	if err != nil {
		t.Fatal(err)
	}
	wantAfter, err := NextOccurrence("09:15", "Asia/Shanghai", []int{1, 3, 5}, after)
	if err != nil {
		t.Fatal(err)
	}
	if changed.NextRunAt == nil ||
		(!changed.NextRunAt.Equal(wantBefore) && !changed.NextRunAt.Equal(wantAfter)) {
		t.Fatalf("changed weekly next = %v, want %s or %s", changed.NextRunAt, wantBefore, wantAfter)
	}
	if !equalPlanWeekdays(changed.Weekdays, []int{1, 3, 5}) {
		t.Fatalf("changed weekly mask = %v", changed.Weekdays)
	}
	location, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	switch isoWeekday(changed.NextRunAt.In(location)) {
	case 1, 3, 5:
	default:
		t.Fatalf("changed next local weekday = %d, want 1, 3, or 5", isoWeekday(changed.NextRunAt.In(location)))
	}
	if _, err := ownerPool.Exec(ctx, `
		UPDATE cloud_agent_plans SET weekdays=ARRAY[0] WHERE id=$1
	`, plan.ID); err == nil {
		t.Fatal("weekdays outside the ISO range were accepted")
	}
	if _, err := ownerPool.Exec(ctx, `
		UPDATE cloud_agent_plans SET weekdays=ARRAY[1,2,3,4,5,6,7,1] WHERE id=$1
	`, plan.ID); err == nil {
		t.Fatal("weekdays above the cardinality bound were accepted")
	}

	// An explicit empty array resets the plan to daily and recomputes the slot.
	empty := []int{}
	before = time.Now().UTC()
	resetDraft, err := NormalizePlan(SkillDailyBrief, PlanInput{
		Enabled: true, Time: "09:15", Timezone: "Asia/Shanghai", Weekdays: &empty,
		Spec: Spec{Topic: "每周简报"},
	}, before)
	if err != nil {
		t.Fatal(err)
	}
	reset, err := public.UpsertPlan(
		ctx, first.OrgID, workspaceID, first.UserID, first.UserID, "trace-reset", resetDraft)
	if err != nil {
		t.Fatal(err)
	}
	after = time.Now().UTC()
	if len(reset.Weekdays) != 0 || reset.NextRunAt == nil {
		t.Fatalf("reset plan = %+v", reset)
	}
	stored, isNull = readStoredWeekdays(t, ctx, ownerPool, plan.ID)
	if isNull || len(stored) != 0 {
		t.Fatalf("explicit [] stored weekdays = %v, isNull=%t", stored, isNull)
	}
	wantBefore, err = NextDaily("09:15", "Asia/Shanghai", before)
	if err != nil {
		t.Fatal(err)
	}
	wantAfter, err = NextDaily("09:15", "Asia/Shanghai", after)
	if err != nil {
		t.Fatal(err)
	}
	if !reset.NextRunAt.Equal(wantBefore) && !reset.NextRunAt.Equal(wantAfter) {
		t.Fatalf("reset next = %v, want daily %s or %s", reset.NextRunAt, wantBefore, wantAfter)
	}

	// Disabling clears the slot; re-enabling with an omitted mask recomputes from
	// the retained daily selection.
	disabledDraft, err := NormalizePlan(SkillDailyBrief, PlanInput{
		Enabled: false, Time: "09:15", Timezone: "Asia/Shanghai",
		Spec: Spec{Topic: "每周简报"},
	}, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	disabled, err := public.UpsertPlan(
		ctx, first.OrgID, workspaceID, first.UserID, first.UserID, "trace-disabled", disabledDraft)
	if err != nil {
		t.Fatal(err)
	}
	if disabled.NextRunAt != nil || len(disabled.Weekdays) != 0 {
		t.Fatalf("disabled plan = %+v", disabled)
	}
	before = time.Now().UTC()
	enabledDraft, err := NormalizePlan(SkillDailyBrief, PlanInput{
		Enabled: true, Time: "09:15", Timezone: "Asia/Shanghai",
		Spec: Spec{Topic: "每周简报"},
	}, before)
	if err != nil {
		t.Fatal(err)
	}
	enabled, err := public.UpsertPlan(
		ctx, first.OrgID, workspaceID, first.UserID, first.UserID, "trace-enabled", enabledDraft)
	if err != nil {
		t.Fatal(err)
	}
	after = time.Now().UTC()
	if enabled.NextRunAt == nil || len(enabled.Weekdays) != 0 {
		t.Fatalf("re-enabled plan = %+v", enabled)
	}
	wantBefore, err = NextDaily("09:15", "Asia/Shanghai", before)
	if err != nil {
		t.Fatal(err)
	}
	wantAfter, err = NextDaily("09:15", "Asia/Shanghai", after)
	if err != nil {
		t.Fatal(err)
	}
	if !enabled.NextRunAt.Equal(wantBefore) && !enabled.NextRunAt.Equal(wantAfter) {
		t.Fatalf("re-enabled next = %v, want daily %s or %s", enabled.NextRunAt, wantBefore, wantAfter)
	}
}

// TestPostgresCloudAgentPlanWeekdaysRunSnapshot verifies that plan-weekday
// changes never rewrite tenant, owner, or an already materialized run snapshot,
// and that cross-tenant/cross-owner access stays forbidden.
func TestPostgresCloudAgentPlanWeekdaysRunSnapshot(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	first := seedQueueTenant(t, ctx, ownerPool, "snapshot")
	second := seedQueueTenant(t, ctx, ownerPool, "other")
	workspaceID := createPersonalWorkspace(t, ownerPool, first.OrgID, first.UserID)
	secondWorkspaceID := createPersonalWorkspace(t, ownerPool, second.OrgID, second.UserID)
	public := NewStore(appPool)
	scheduler := NewSchedulerStore(ownerPool)

	draft, err := NormalizePlan(SkillDailyBrief, PlanInput{
		Enabled: true, Time: "08:30", Timezone: "Asia/Shanghai",
		Spec: Spec{Topic: "旧快照"},
	}, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	due := time.Now().UTC().Add(-time.Minute).Truncate(time.Microsecond)
	draft.NextRunAt = &due
	plan, err := public.UpsertPlan(
		ctx, first.OrgID, workspaceID, first.UserID, first.UserID, "trace-snapshot", draft)
	if err != nil {
		t.Fatal(err)
	}
	if plan.OrgID != first.OrgID || plan.OwnerID != first.UserID ||
		plan.WorkspaceID != workspaceID || len(plan.Weekdays) != 0 {
		t.Fatalf("created plan = %+v, want daily selection owned by %s", plan, first.UserID)
	}
	schedulerNow := time.Now().UTC()
	if err := scheduler.EnqueueDue(ctx, schedulerNow); err != nil {
		t.Fatal(err)
	}
	runs, err := public.ListRuns(ctx, first.OrgID, workspaceID, first.UserID, "", 20)
	if err != nil || len(runs) != 1 {
		t.Fatalf("snapshot runs = %+v, %v", runs, err)
	}
	originalRun := runs[0]
	if originalRun.Spec == nil || originalRun.ScheduledAt == nil {
		t.Fatalf("original run = %+v", originalRun)
	}
	originalSpec := string(originalRun.Spec)
	originalScheduled := *originalRun.ScheduledAt

	weekly := []int{1, 3, 5}
	updateDraft, err := NormalizePlan(SkillDailyBrief, PlanInput{
		Enabled: true, Time: "10:00", Timezone: "Asia/Shanghai", Weekdays: &weekly,
		Spec: Spec{Topic: "新周报"},
	}, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	updated, err := public.UpsertPlan(
		ctx, first.OrgID, workspaceID, first.UserID, first.UserID, "trace-snapshot-update", updateDraft)
	if err != nil {
		t.Fatal(err)
	}
	if updated.OrgID != first.OrgID || updated.OwnerID != first.UserID ||
		updated.WorkspaceID != workspaceID {
		t.Fatalf("update changed plan identity = %+v", updated)
	}
	var updatedSpec Spec
	if err := json.Unmarshal(updated.Spec, &updatedSpec); err != nil || updatedSpec.Topic != "新周报" {
		t.Fatalf("updated plan spec = %s, %v", updated.Spec, err)
	}
	if !equalPlanWeekdays(updated.Weekdays, []int{1, 3, 5}) {
		t.Fatalf("updated plan weekdays = %v", updated.Weekdays)
	}

	unchanged, err := public.GetRun(ctx, first.OrgID, workspaceID, first.UserID, originalRun.ID)
	if err != nil {
		t.Fatal(err)
	}
	if string(unchanged.Spec) != originalSpec {
		t.Fatalf("run spec changed from %s to %s", originalSpec, unchanged.Spec)
	}
	if unchanged.ScheduledAt == nil || !unchanged.ScheduledAt.Equal(originalScheduled) ||
		unchanged.OwnerID != first.UserID || unchanged.OrgID != first.OrgID {
		t.Fatalf("run snapshot changed = %+v", unchanged)
	}
	var runWeekdayColumns int
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM information_schema.columns
		WHERE table_name='cloud_agent_runs' AND column_name='weekdays'
	`).Scan(&runWeekdayColumns); err != nil {
		t.Fatal(err)
	}
	if runWeekdayColumns != 0 {
		t.Fatal("weekdays leaked into the cloud agent run snapshot table")
	}

	// A different owner cannot write the first owner's plan, and another tenant
	// cannot observe any of its rows even with the weekdays column present.
	if _, err := public.UpsertPlan(ctx, first.OrgID, workspaceID, second.UserID, second.UserID,
		"trace-cross", updateDraft); !errors.Is(err, ErrWorkspaceForbidden) {
		t.Fatalf("cross-owner upsert err = %v", err)
	}
	if plans, err := public.ListPlans(ctx, second.OrgID, secondWorkspaceID, second.UserID); err != nil || len(plans) != 0 {
		t.Fatalf("second tenant plans = %+v, %v", plans, err)
	}
	if err := db.WithTenant(ctx, appPool, second.OrgID, func(tx pgx.Tx) error {
		var plans, runs int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM cloud_agent_plans`).Scan(&plans); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM cloud_agent_runs`).Scan(&runs); err != nil {
			return err
		}
		if plans != 0 || runs != 0 {
			t.Errorf("other tenant sees plans=%d runs=%d", plans, runs)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// TestPostgresCloudAgentPlanWeekdaysConcurrentSchedulers runs two scheduler
// instances against one due weekly plan and requires exactly one run at the
// durable due slot.
func TestPostgresCloudAgentPlanWeekdaysConcurrentSchedulers(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	first := seedQueueTenant(t, ctx, ownerPool, "concurrent")
	workspaceID := createPersonalWorkspace(t, ownerPool, first.OrgID, first.UserID)
	public := NewStore(appPool)
	scheduler := NewSchedulerStore(ownerPool)

	due := time.Now().UTC().Add(-time.Minute).Truncate(time.Microsecond)
	var planID string
	if err := ownerPool.QueryRow(ctx, `
		INSERT INTO cloud_agent_plans(
			org_id, owner_user_id, workspace_id, skill, enabled, run_time, timezone,
			weekdays, spec, next_run_at
		) VALUES($1,$2,$3,'daily-brief',true,'08:30','UTC',ARRAY[1,3,5],
			'{"topic":"并发周报"}'::jsonb,$4)
		RETURNING id
	`, first.OrgID, first.UserID, workspaceID, due).Scan(&planID); err != nil {
		t.Fatal(err)
	}

	schedulerNow := time.Now().UTC()
	start := make(chan struct{})
	errs := make(chan error, 2)
	var wait sync.WaitGroup
	for index := 0; index < 2; index++ {
		wait.Add(1)
		go func() {
			defer wait.Done()
			<-start
			errs <- scheduler.EnqueueDue(ctx, schedulerNow)
		}()
	}
	close(start)
	wait.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("concurrent EnqueueDue: %v", err)
		}
	}

	runs, err := public.ListRuns(ctx, first.OrgID, workspaceID, first.UserID, "", 20)
	if err != nil || len(runs) != 1 {
		t.Fatalf("concurrent scheduled runs = %+v, %v", runs, err)
	}
	if runs[0].Trigger != TriggerSchedule || runs[0].ScheduledAt == nil || !runs[0].ScheduledAt.Equal(due) {
		t.Fatalf("concurrent scheduled run = %+v", runs[0])
	}
	wantNext, err := NextOccurrence("08:30", "UTC", []int{1, 3, 5}, schedulerNow)
	if err != nil {
		t.Fatal(err)
	}
	var next time.Time
	if err := ownerPool.QueryRow(ctx, `
		SELECT next_run_at FROM cloud_agent_plans WHERE id=$1
	`, planID).Scan(&next); err != nil {
		t.Fatal(err)
	}
	if !next.Equal(wantNext) {
		t.Fatalf("concurrent next = %s, want %s", next, wantNext)
	}

	// A later tick is idempotent for the same coalesced slot.
	if err := scheduler.EnqueueDue(ctx, schedulerNow); err != nil {
		t.Fatal(err)
	}
	if runs, err = public.ListRuns(ctx, first.OrgID, workspaceID, first.UserID, "", 20); err != nil || len(runs) != 1 {
		t.Fatalf("later tick runs = %+v, %v", runs, err)
	}
}

// TestPostgresCloudAgentPlanWeekdaysMigrationHistory verifies that the weekly
// migration is appended to the existing history without rewriting it.
func TestPostgresCloudAgentPlanWeekdaysMigrationHistory(t *testing.T) {
	ctx := t.Context()
	ownerPool, _ := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	entries, err := fs.ReadDir(migrations.FS, ".")
	if err != nil {
		t.Fatal(err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() && fs.ValidPath(entry.Name()) &&
			len(entry.Name()) > 4 && entry.Name()[len(entry.Name())-4:] == ".sql" {
			names = append(names, entry.Name())
		}
	}
	sort.Strings(names)

	readLedger := func() map[string]time.Time {
		t.Helper()
		rows, err := ownerPool.Query(ctx, `SELECT version, applied_at FROM schema_migrations`)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		ledger := map[string]time.Time{}
		for rows.Next() {
			var version string
			var applied time.Time
			if err := rows.Scan(&version, &applied); err != nil {
				t.Fatal(err)
			}
			ledger[version] = applied
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		return ledger
	}

	before := readLedger()
	if len(before) != len(names) {
		t.Fatalf("migration ledger has %d entries, want %d", len(before), len(names))
	}
	for _, name := range names {
		if _, ok := before[name]; !ok {
			t.Fatalf("migration %s is missing from the history", name)
		}
	}
	const weeklyMigration = "0063_cloud_agent_plan_weekdays.sql"
	if _, ok := before[weeklyMigration]; !ok {
		t.Fatalf("weekly migration %s was not appended", weeklyMigration)
	}

	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}
	after := readLedger()
	if len(after) != len(before) {
		t.Fatalf("migration retry changed the ledger size from %d to %d", len(before), len(after))
	}
	for version, applied := range before {
		replayed, ok := after[version]
		if !ok || !replayed.Equal(applied) {
			t.Fatalf("migration %s was rewritten on retry", version)
		}
	}

	var udtName, isNullable string
	if err := ownerPool.QueryRow(ctx, `
		SELECT udt_name, is_nullable FROM information_schema.columns
		WHERE table_name='cloud_agent_plans' AND column_name='weekdays'
	`).Scan(&udtName, &isNullable); err != nil {
		t.Fatalf("weekdays column is missing: %v", err)
	}
	if udtName != "_int4" || isNullable != "YES" {
		t.Fatalf("weekdays column = %s nullable=%s, want _int4/YES", udtName, isNullable)
	}
	var guarded bool
	if err := ownerPool.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM pg_constraint
			WHERE conrelid='cloud_agent_plans'::regclass
			  AND conname='cloud_agent_plans_weekdays_valid'
		)
	`).Scan(&guarded); err != nil {
		t.Fatal(err)
	}
	if !guarded {
		t.Fatal("weekdays integrity constraint is missing")
	}
}
