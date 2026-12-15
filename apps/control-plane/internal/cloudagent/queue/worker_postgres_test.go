package queue

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/bootstrap"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/google/uuid"
)

// TestPostgresCloudAgentLeaseRecoveryLog exercises the worker event against the
// real PostgreSQL fixture. Each successful reaper pass emits one aggregate JSON
// event whose counts come from committed transitions, an empty pass emits
// nothing, and a failed pass only logs the recovery error.
func TestPostgresCloudAgentLeaseRecoveryLog(t *testing.T) {
	ctx := t.Context()
	ownerPool, _ := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	suffix := uuid.NewString()
	tenant, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
		OrgName: "Lease recovery observability", OrgSlug: "lease-recovery-" + suffix,
		Email: "lease-recovery-" + suffix + "@example.test", Password: "fixture-lease-recovery-password",
		Role: "owner", DisplayName: "Lease recovery owner",
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := ownerPool.Exec(context.Background(), "DELETE FROM orgs WHERE id=$1", tenant.OrgID); err != nil {
			t.Errorf("clean lease recovery tenant: %v", err)
		}
	})
	workspaceID := createPersonalWorkspace(t, ownerPool, tenant.OrgID, tenant.UserID)

	insertRunning := func(attempts int, deliveryStatus string) string {
		t.Helper()
		var id string
		if err := ownerPool.QueryRow(ctx, `
			INSERT INTO cloud_agent_runs(
				org_id, owner_user_id, workspace_id, skill, trigger, status, spec,
				attempts, delivery_status, lease_id, lease_until
			)
			VALUES($1,$2,$3,'daily-brief','manual','running','{}'::jsonb,$4,$5,
				gen_random_uuid(),now()-interval '1 second')
			RETURNING id::text
		`, tenant.OrgID, tenant.UserID, workspaceID, attempts, deliveryStatus).Scan(&id); err != nil {
			t.Fatalf("insert running run: %v", err)
		}
		return id
	}

	noop := func(context.Context, Job, func(context.Context, json.RawMessage) error) (json.RawMessage, error) {
		return nil, nil
	}
	dispatch := func() (string, []map[string]any) {
		t.Helper()
		var logs bytes.Buffer
		worker := NewWorker(NewSchedulerStore(ownerPool), noop,
			WithWorkerLogger(slog.New(slog.NewJSONHandler(&logs, nil))))
		pollCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		slots := make(chan struct{}, 1)
		var workers sync.WaitGroup
		worker.dispatch(ctx, pollCtx, slots, &workers)
		workers.Wait()

		events := make([]map[string]any, 0, 1)
		for _, line := range strings.Split(strings.TrimSpace(logs.String()), "\n") {
			if line == "" {
				continue
			}
			var entry map[string]any
			if err := json.Unmarshal([]byte(line), &entry); err != nil {
				t.Fatalf("decode worker log %q: %v", line, err)
			}
			if entry["msg"] == "cloud_agent_lease_recovery" {
				events = append(events, entry)
			}
		}
		return logs.String(), events
	}
	assertEvent := func(events []map[string]any, level string, requeued, exhausted, review int) {
		t.Helper()
		if len(events) != 1 {
			t.Fatalf("recovery events = %d, want 1: %+v", len(events), events)
		}
		event := events[0]
		if event["level"] != level ||
			event["requeued"] != float64(requeued) ||
			event["attempts_exhausted"] != float64(exhausted) ||
			event["needs_review"] != float64(review) {
			t.Fatalf("recovery event = %+v, want level %s requeued=%d attempts_exhausted=%d needs_review=%d",
				event, level, requeued, exhausted, review)
		}
		for _, key := range []string{"run_id", "org_id", "owner_user_id", "workspace_id", "provider", "prompt"} {
			if _, exists := event[key]; exists {
				t.Fatalf("recovery event leaked %q: %+v", key, event)
			}
		}
	}

	requeuedID := insertRunning(1, "")
	logs, events := dispatch()
	assertEvent(events, "INFO", 1, 0, 0)
	for _, identity := range []string{requeuedID, tenant.OrgID, tenant.UserID, workspaceID} {
		if strings.Contains(logs, identity) {
			t.Fatalf("recovery log leaked identity %s: %s", identity, logs)
		}
	}
	if _, err := ownerPool.Exec(ctx, `
		UPDATE cloud_agent_runs SET available_at=now()+interval '1 hour' WHERE id=$1
	`, requeuedID); err != nil {
		t.Fatal(err)
	}

	// A pass with no expired lease emits no event at all.
	if logs, events := dispatch(); len(events) != 0 {
		t.Fatalf("empty recovery logged events: %s", logs)
	}

	insertRunning(1, DeliverySending)
	_, events = dispatch()
	assertEvent(events, "WARN", 0, 0, 1)

	insertRunning(DefaultMaxAttempts, "")
	_, events = dispatch()
	assertEvent(events, "WARN", 0, 1, 0)

	// A failed pass has no committed transition, so it must not emit the success
	// event even though an expired lease was present.
	insertRunning(1, "")
	var failureLogs bytes.Buffer
	failureWorker := NewWorker(NewSchedulerStore(ownerPool), noop,
		WithWorkerLogger(slog.New(slog.NewJSONHandler(&failureLogs, nil))))
	failedCtx, failedCancel := context.WithCancel(ctx)
	failedCancel()
	slots := make(chan struct{}, 1)
	var workers sync.WaitGroup
	failureWorker.dispatch(ctx, failedCtx, slots, &workers)
	workers.Wait()
	if strings.Contains(failureLogs.String(), "cloud_agent_lease_recovery") {
		t.Fatalf("failed recovery logged a success event: %s", failureLogs.String())
	}
	if !strings.Contains(failureLogs.String(), "recover interrupted cloud agent runs") {
		t.Fatalf("failed recovery did not log its error: %s", failureLogs.String())
	}
}
