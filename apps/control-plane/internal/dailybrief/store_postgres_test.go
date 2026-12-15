package dailybrief

import (
	"context"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/bootstrap"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func TestPostgresDailyBriefSchedulingLeasesAndTenantIsolation(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}
	makeOrg := func() bootstrap.Result {
		t.Helper()
		suffix := uuid.NewString()
		result, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
			OrgName: "Brief Postgres integration", OrgSlug: "brief-" + suffix,
			Email: "owner-" + suffix + "@example.test", Password: "fixture-brief-password",
			Role: "owner", DisplayName: "Brief integration owner",
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if _, err := ownerPool.Exec(context.Background(), "DELETE FROM orgs WHERE id=$1", result.OrgID); err != nil {
				t.Errorf("clean brief tenant: %v", err)
			}
		})
		return result
	}
	first, second := makeOrg(), makeOrg()
	firstOrg, secondOrg := first.OrgID, second.OrgID
	public := NewStore(appPool)
	scheduler := NewSchedulerStore(ownerPool)
	now := time.Now().UTC()
	plan, err := NormalizePlan(PlanInput{
		Topic: "太空", Time: "08:30", Timezone: "Asia/Shanghai", Enabled: true, Recipient: "news@example.test",
	}, now)
	if err != nil {
		t.Fatal(err)
	}
	due := now.Add(-time.Minute)
	plan.NextRunAt = &due
	if _, err := public.SavePlan(ctx, firstOrg, first.UserID, "daily-brief-store-test", plan); err != nil {
		t.Fatal(err)
	}
	if got, err := public.GetPlan(ctx, secondOrg); err != nil || got != nil {
		t.Fatalf("other tenant plan = %+v, %v", got, err)
	}
	for range 2 {
		if err := scheduler.EnqueueDue(ctx, now); err != nil {
			t.Fatal(err)
		}
	}
	runs, err := public.ListRuns(ctx, firstOrg)
	if err != nil || len(runs) != 1 || runs[0].Trigger != "schedule" || runs[0].Stage != "queued" {
		t.Fatalf("scheduled runs = %+v, %v", runs, err)
	}
	if err := db.WithTenant(ctx, appPool, secondOrg, func(tx pgx.Tx) error {
		var count int
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM daily_brief_runs").Scan(&count); err != nil {
			return err
		}
		if count != 0 {
			t.Errorf("other tenant can see %d brief runs", count)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	claim, err := scheduler.claim(ctx)
	if err != nil || claim == nil || claim.ID != runs[0].ID || claim.Recipient != plan.Recipient {
		t.Fatalf("claim = %+v, %v", claim, err)
	}
	if err := scheduler.progress(ctx, *claim, "composing"); err != nil {
		t.Fatal(err)
	}
	runs, err = public.ListRuns(ctx, firstOrg)
	if err != nil || len(runs) != 1 || runs[0].Stage != "composing" || runs[0].Status != "running" {
		t.Fatalf("runs with progress = %+v, %v", runs, err)
	}
	expire := func() {
		t.Helper()
		if _, err := ownerPool.Exec(ctx, "UPDATE daily_brief_runs SET lease_until=now()-interval '1 second' WHERE id=$1", claim.ID); err != nil {
			t.Fatal(err)
		}
	}
	expire()
	nextClaim, err := scheduler.claim(ctx)
	if err != nil || nextClaim == nil || claim.LeaseID == nextClaim.LeaseID || nextClaim.Attempts != 2 {
		t.Fatalf("reclaim = %+v, %v", nextClaim, err)
	}
	if saved, _, err := scheduler.saveResult(ctx, *claim, "旧结果", "旧简报"); err != nil || saved {
		t.Fatalf("stale lease saved = %v, %v", saved, err)
	}
	if saved, deliver, err := scheduler.saveResult(ctx, *nextClaim, "太空简报", "## 今日动态"); err != nil || !saved || !deliver {
		t.Fatalf("current lease saved = %v, %v", saved, err)
	}
	expire()
	if err := scheduler.reap(ctx); err != nil {
		t.Fatal(err)
	}
	if pending, err := scheduler.claim(ctx); err != nil || pending != nil {
		t.Fatalf("interrupted mail was requeued = %+v, %v", pending, err)
	}
	runs, err = public.ListRuns(ctx, firstOrg)
	if err != nil || len(runs) != 1 || runs[0].Status != "succeeded" || runs[0].DeliveryStatus != "unknown" ||
		runs[0].Markdown != "## 今日动态" {
		t.Fatalf("runs after interrupted mail = %+v, %v", runs, err)
	}
	latest, err := public.GetPlan(ctx, firstOrg)
	if err != nil || latest == nil || !latest.NextRunAt.After(now) {
		t.Fatalf("next occurrence = %+v, %v", latest, err)
	}
	for i, change := range []struct {
		enabled   bool
		recipient string
	}{
		{enabled: false, recipient: plan.Recipient},
		{enabled: true, recipient: ""},
		{enabled: true, recipient: "another@example.test"},
	} {
		if _, err := public.SavePlan(ctx, firstOrg, first.UserID, "daily-brief-store-test", plan); err != nil {
			t.Fatal(err)
		}
		due := now.Add(-time.Duration(i+2) * time.Minute)
		if _, err := ownerPool.Exec(ctx, "UPDATE daily_brief_plans SET next_run_at=$2 WHERE org_id=$1", firstOrg, due); err != nil {
			t.Fatal(err)
		}
		if err := scheduler.EnqueueDue(ctx, now); err != nil {
			t.Fatal(err)
		}
		job, err := scheduler.claim(ctx)
		if err != nil || job == nil || job.Recipient != plan.Recipient {
			t.Fatalf("claim with original plan = %+v, %v", job, err)
		}
		changed := plan
		changed.Enabled, changed.Recipient = change.enabled, change.recipient
		if !changed.Enabled {
			changed.NextRunAt = nil
		}
		if _, err := public.SavePlan(ctx, firstOrg, first.UserID, "daily-brief-store-test", changed); err != nil {
			t.Fatal(err)
		}
		if saved, deliver, err := scheduler.saveResult(ctx, *job, "太空简报", "## 今日动态"); err != nil || !saved || deliver {
			t.Fatalf("changed plan allowed pending email: saved=%v deliver=%v err=%v", saved, deliver, err)
		}
		var status, markdown, deliveryStatus string
		if err := ownerPool.QueryRow(ctx, "SELECT status, markdown, delivery_status FROM daily_brief_runs WHERE id=$1", job.ID).
			Scan(&status, &markdown, &deliveryStatus); err != nil {
			t.Fatal(err)
		}
		if status != "succeeded" || markdown != "## 今日动态" || deliveryStatus != "" {
			t.Fatalf("brief without authorized email = %s %q %q", status, markdown, deliveryStatus)
		}
	}
	manual, err := public.EnqueueManual(ctx, firstOrg, first.UserID, "daily-brief-store-test", "idem-brief")
	if err != nil {
		t.Fatal(err)
	}
	replay, err := public.EnqueueManual(ctx, firstOrg, first.UserID, "daily-brief-store-test", "idem-brief")
	if err != nil || replay.ID != manual.ID || replay.Trigger != "manual" {
		t.Fatalf("replay = %+v, %v", replay, err)
	}
	job, err := scheduler.claim(ctx)
	if err != nil || job == nil || job.ID != manual.ID || job.Attempts != 1 {
		t.Fatalf("manual claim = %+v, %v", job, err)
	}
	if err := scheduler.deferBusyJob(ctx, *job, 2*time.Second); err != nil {
		t.Fatal(err)
	}
	if job, err := scheduler.claim(ctx); err != nil || job != nil {
		t.Fatalf("busy job claimed before Retry-After = %+v, %v", job, err)
	}
	if _, err := ownerPool.Exec(ctx, "UPDATE daily_brief_runs SET available_at=now() WHERE id=$1", manual.ID); err != nil {
		t.Fatal(err)
	}
	job, err = scheduler.claim(ctx)
	if err != nil || job == nil || job.Attempts != 1 {
		t.Fatalf("busy response consumed runtime retry budget: job=%+v err=%v", job, err)
	}
}
