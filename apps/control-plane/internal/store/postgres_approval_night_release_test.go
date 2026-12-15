package store

import (
	"fmt"
	"sync"
	"testing"

	"github.com/deos/control-plane/internal/db"
	"github.com/jackc/pgx/v5"
)

func TestPostgresNightReleaseApprovalReplaysSameSource(t *testing.T) {
	st, appPool, ctx := setupPostgres(t)
	requester, err := st.LoginLookup(ctx, "demo@deos.local")
	if err != nil {
		t.Fatalf("login requester: %v", err)
	}

	input := nightReleaseApprovalCreate("SHP-PG-1", 60)
	first, err := st.CreateApproval(ctx, testOrgID, requester.ID, "trace-pg-night-1", input)
	if err != nil {
		t.Fatalf("create approval: %v", err)
	}
	decided, err := st.DecideApproval(
		ctx, testOrgID, first.ID, testViewerID, false, "approved", "同意", "trace-pg-night-2",
	)
	if err != nil {
		t.Fatalf("decide approval: %v", err)
	}

	replayInput := input
	replayInput.Approvers = []string{testMemberID}
	replay, err := st.CreateApproval(ctx, testOrgID, requester.ID, "trace-pg-night-3", replayInput)
	if err != nil {
		t.Fatalf("replay approval: %v", err)
	}
	if replay.ID != first.ID {
		t.Fatalf("replay id = %s, want %s", replay.ID, first.ID)
	}
	if replay.Status != "approved" {
		t.Fatalf("replay status = %s, want current approved status", replay.Status)
	}
	if len(replay.Steps) != 1 || replay.Steps[0].ApproverID != testViewerID {
		t.Fatalf("replay changed the original approver: %+v", replay.Steps)
	}
	if len(replay.Events) != len(decided.Events) {
		t.Fatalf("replay events = %d, want unchanged %d", len(replay.Events), len(decided.Events))
	}

	differentPayload, err := st.CreateApproval(
		ctx, testOrgID, requester.ID, "trace-pg-night-4",
		nightReleaseApprovalCreate("SHP-PG-1", 61),
	)
	if err != nil {
		t.Fatalf("create different payload: %v", err)
	}
	if differentPayload.ID == first.ID {
		t.Fatalf("different reviewed payload must create a new decision")
	}

	member, err := st.LoginLookup(ctx, "member@deos.local")
	if err != nil {
		t.Fatalf("login member: %v", err)
	}
	differentRequester, err := st.CreateApproval(ctx, testOrgID, member.ID, "trace-pg-night-5", input)
	if err != nil {
		t.Fatalf("create different requester: %v", err)
	}
	if differentRequester.ID == first.ID {
		t.Fatalf("different requester must create a new decision")
	}

	// A missing source id is outside the recognized idempotency scope.
	missingSource := nightReleaseApprovalCreate("", 60)
	missingFirst, err := st.CreateApproval(ctx, testOrgID, requester.ID, "trace-pg-night-6", missingSource)
	if err != nil {
		t.Fatalf("create without source id: %v", err)
	}
	missingSecond, err := st.CreateApproval(ctx, testOrgID, requester.ID, "trace-pg-night-7", missingSource)
	if err != nil {
		t.Fatalf("create second approval without source id: %v", err)
	}
	if missingSecond.ID == missingFirst.ID {
		t.Fatalf("unrecognized scope must not be idempotent")
	}

	var requests, creationEvents, creationAudits int
	if err := db.WithTenant(ctx, appPool, testOrgID, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM approval_requests
			WHERE org_id = $1 AND requester_id = $2 AND kind = $3
			  AND source_type = $4 AND source_id = $5
		`, testOrgID, requester.ID, input.Kind, input.SourceType, input.SourceID).Scan(&requests); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM approval_events
			WHERE request_id = $1 AND action IN ('approval.create', 'approval.submit')
		`, first.ID).Scan(&creationEvents); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
			SELECT count(*) FROM audit_log
			WHERE org_id = $1 AND action = 'approval.submit' AND resource_id = $2
		`, testOrgID, first.ID).Scan(&creationAudits)
	}); err != nil {
		t.Fatalf("count persisted approvals: %v", err)
	}
	if requests != 2 {
		t.Fatalf("requester source approvals = %d, want 2 (original + different payload)", requests)
	}
	if creationEvents != 1 {
		t.Fatalf("creation events = %d, want 1", creationEvents)
	}
	if creationAudits != 1 {
		t.Fatalf("creation audits = %d, want 1", creationAudits)
	}
}

func TestPostgresNightReleaseApprovalConcurrentCreateIsAtomic(t *testing.T) {
	st, appPool, ctx := setupPostgres(t)
	requester, err := st.LoginLookup(ctx, "demo@deos.local")
	if err != nil {
		t.Fatalf("login requester: %v", err)
	}

	base := nightReleaseApprovalCreate("SHP-PG-RACE", 60)
	const workers = 2
	ids := make([]string, workers)
	errs := make([]error, workers)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := range workers {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			input := base
			if index%2 == 1 {
				// Each browser may pick a different valid approver.
				input.Approvers = []string{testMemberID}
			}
			<-start
			approval, err := st.CreateApproval(
				ctx, testOrgID, requester.ID, fmt.Sprintf("trace-pg-night-race-%d", index), input,
			)
			ids[index] = approval.ID
			errs[index] = err
		}(i)
	}
	close(start)
	wg.Wait()

	for index, err := range errs {
		if err != nil {
			t.Fatalf("concurrent create %d: %v", index, err)
		}
	}
	if ids[0] != ids[1] {
		t.Fatalf("concurrent creates returned different ids: %s and %s", ids[0], ids[1])
	}

	var requests, steps, creationEvents int
	if err := db.WithTenant(ctx, appPool, testOrgID, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM approval_requests
			WHERE org_id = $1 AND requester_id = $2 AND kind = $3
			  AND source_type = $4 AND source_id = $5
		`, testOrgID, requester.ID, base.Kind, base.SourceType, base.SourceID).Scan(&requests); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM approval_steps WHERE request_id = $1
		`, ids[0]).Scan(&steps); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
			SELECT count(*) FROM approval_events
			WHERE request_id = $1 AND action IN ('approval.create', 'approval.submit')
		`, ids[0]).Scan(&creationEvents)
	}); err != nil {
		t.Fatalf("count concurrent approval: %v", err)
	}
	if requests != 1 {
		t.Fatalf("approval_requests = %d, want 1", requests)
	}
	if steps != 1 {
		t.Fatalf("approval_steps = %d, want 1", steps)
	}
	if creationEvents != 1 {
		t.Fatalf("creation events = %d, want 1", creationEvents)
	}

	// Tenant scopes still isolate the replayed approval.
	if _, err := st.GetApproval(ctx, testOtherOrg, ids[0]); err != ErrNotFound {
		t.Fatalf("foreign org approval err = %v, want ErrNotFound", err)
	}
}
