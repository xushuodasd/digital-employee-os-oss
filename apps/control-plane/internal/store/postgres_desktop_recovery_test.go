package store

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/jackc/pgx/v5/pgconn"
)

func TestPostgresDesktopRecoveryAcrossScans(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	pool := testdb.Owner(t)
	recovery := NewEmployeeScheduler(pool)
	create := func() string {
		t.Helper()
		task, _, err := st.CreateDesktopTask(ctx, testOrgID, testUserID, domain.DesktopTaskInput{Title: "recover", Input: "recover", Model: "deos-fast"}, "trace")
		if err != nil {
			t.Fatal(err)
		}
		return task.ID
	}
	update := func(sql string, id string) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, id); err != nil {
			t.Fatal(err)
		}
	}
	scan := func(want int64) {
		t.Helper()
		got, err := recovery.FailStaleDesktopTasks(ctx, time.Now().Add(-30*time.Minute))
		if err != nil || got != want {
			t.Fatalf("recovered %d tasks, want %d: %v", got, want, err)
		}
	}
	assertStatus := func(id, status string) {
		t.Helper()
		task, err := st.GetDesktopTask(ctx, testOrgID, testUserID, id)
		if err != nil || task.Status != status {
			t.Fatalf("task=%+v want %s err=%v", task, status, err)
		}
	}
	queued, running, orphan := create(), create(), create()
	if _, err := st.StartDesktopTask(ctx, testOrgID, running); err != nil {
		t.Fatal(err)
	}
	update("UPDATE desktop_tasks SET created_at=now()-interval '1 hour' WHERE id=$1", running)
	scan(0)
	update("UPDATE desktop_tasks SET lease_until=now()-interval '1 second' WHERE id=$1", running)
	update("UPDATE desktop_tasks SET created_at=now()-interval '31 minutes' WHERE id=$1", queued)
	update("UPDATE desktop_tasks SET status='awaiting_confirmation' WHERE id=$1", orphan)
	scan(3)
	for _, id := range []string{running, queued, orphan} {
		assertStatus(id, domain.DesktopTaskFailed)
	}
	scan(0)
}

func TestPostgresDesktopConfirmationInsertFailureRollsBack(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	task, _, err := st.CreateDesktopTask(ctx, testOrgID, testUserID, domain.DesktopTaskInput{Title: "reject", Input: "reject", Model: "deos-fast"}, "trace")
	if err != nil {
		t.Fatal(err)
	}
	// The database rejects actions longer than 512 characters during INSERT.
	_, err = st.FinishDesktopTask(ctx, testOrgID, task.ID, domain.DesktopTaskResult{Status: domain.DesktopTaskAwaitingConfirmation, Steps: []domain.EmployeeRunStep{{Tool: "bids.follow", Detail: strings.Repeat("x", 513), RequiresConfirmation: true}}})
	var constraint *pgconn.PgError
	if !errors.As(err, &constraint) || constraint.Code != "23514" {
		t.Fatalf("confirmation INSERT should violate the action length constraint, got %v", err)
	}
	got, err := st.GetDesktopTask(ctx, testOrgID, testUserID, task.ID)
	if err != nil || got.Status != domain.DesktopTaskQueued {
		t.Fatalf("partial task update: %+v, %v", got, err)
	}
	items, err := st.ListTaskConfirmations(ctx, testOrgID, testUserID, "", 10)
	if err != nil || len(items) != 0 {
		t.Fatalf("partial confirmations: %+v, %v", items, err)
	}
}

func TestPostgresDesktopReadsRecoverWithoutScheduler(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	pool := testdb.Owner(t)
	const peer = "00000000-0000-0000-0000-000000000003"
	createStale := func(user, key string) string {
		t.Helper()
		task, _, err := st.CreateDesktopTask(ctx, testOrgID, user, domain.DesktopTaskInput{Title: key, Input: key, Model: "deos-fast", IdempotencyKey: key}, "trace")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, "UPDATE desktop_tasks SET created_at=now()-interval '31 minutes' WHERE id=$1", task.ID); err != nil {
			t.Fatal(err)
		}
		return task.ID
	}
	other := createStale(peer, "other")
	id := createStale(testUserID, "get")
	got, err := st.GetDesktopTask(ctx, testOrgID, testUserID, id)
	if err != nil || got.Status != domain.DesktopTaskFailed {
		t.Fatalf("get status=%s err=%v", got.Status, err)
	}
	createStale(testUserID, "replay")
	replay, err := st.FindDesktopTaskByIdempotencyKey(ctx, testOrgID, testUserID, "replay")
	if err != nil || replay.Status != domain.DesktopTaskFailed {
		t.Fatalf("replay status=%s err=%v", replay.Status, err)
	}
	createStale(testUserID, "list")
	items, err := st.ListDesktopTasks(ctx, testOrgID, testUserID, domain.DesktopTaskFailed, 10)
	if err != nil || len(items) != 3 {
		t.Fatalf("failed list length=%d err=%v", len(items), err)
	}
	var status string
	if err := pool.QueryRow(ctx, "SELECT status FROM desktop_tasks WHERE id=$1", other).Scan(&status); err != nil || status != domain.DesktopTaskQueued {
		t.Fatalf("peer status=%s err=%v", status, err)
	}
}

func TestPostgresDesktopRecoveryPreservesConcurrentConfirmation(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	pool := testdb.Owner(t)
	task, _, err := st.CreateDesktopTask(ctx, testOrgID, testUserID, domain.DesktopTaskInput{
		Title: "race", Input: "confirm", Model: "deos-fast",
	}, "trace")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, "UPDATE desktop_tasks SET status='running', lease_until=now()-interval '1 second' WHERE id=$1", task.ID); err != nil {
		t.Fatal(err)
	}
	finish, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = finish.Rollback(ctx) }()
	if _, err := finish.Exec(ctx, "UPDATE desktop_tasks SET status='awaiting_confirmation', lease_until=NULL WHERE id=$1", task.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := finish.Exec(ctx, `INSERT INTO task_confirmations (org_id,task_id,user_id,step_index,tool,expires_at) VALUES($1,$2,$3,0,'bids.follow',now()+interval '1 hour')`, testOrgID, task.ID, testUserID); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := NewEmployeeScheduler(pool).FailStaleDesktopTasks(ctx, time.Now().Add(-DesktopTaskStaleAfter))
		done <- err
	}()
	// Commit only after the sweeper has selected the old running version and is waiting for the task lock.
	deadline := time.Now().Add(5 * time.Second)
	for {
		var blocked bool
		err := pool.QueryRow(ctx, "SELECT EXISTS(SELECT FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid)))", finish.Conn().PgConn().PID()).Scan(&blocked)
		if err != nil {
			t.Fatal(err)
		}
		if blocked {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("recovery did not reach the task lock")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if err := finish.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	got, err := st.GetDesktopTask(ctx, testOrgID, testUserID, task.ID)
	if err != nil || got.Status != domain.DesktopTaskAwaitingConfirmation {
		t.Fatalf("concurrent finish overwritten: %s, %v", got.Status, err)
	}
}
