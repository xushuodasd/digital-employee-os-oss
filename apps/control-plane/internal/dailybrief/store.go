package dailybrief

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/store"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Store struct {
	pool *pgxpool.Pool
}

func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

const planColumns = "topic, run_time, timezone, enabled, recipient, next_run_at"
const runColumns = "id, status, stage, topic, trigger, created_at, started_at, finished_at, title, markdown, error_message, delivery_status"

func scanPlan(row pgx.Row, plan *Plan) error {
	return row.Scan(&plan.Topic, &plan.Time, &plan.Timezone, &plan.Enabled, &plan.Recipient, &plan.NextRunAt)
}

func scanRun(row pgx.Row, run *Run) error {
	return row.Scan(&run.ID, &run.Status, &run.Stage, &run.Topic, &run.Trigger, &run.CreatedAt,
		&run.StartedAt, &run.FinishedAt, &run.Title, &run.Markdown, &run.Error, &run.DeliveryStatus)
}

func (s *Store) GetPlan(ctx context.Context, orgID string) (*Plan, error) {
	var plan Plan
	err := db.WithTenant(ctx, s.pool, orgID, func(tx pgx.Tx) error {
		return scanPlan(tx.QueryRow(ctx, "SELECT "+planColumns+" FROM daily_brief_plans WHERE org_id=$1", orgID), &plan)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &plan, err
}

func (s *Store) SavePlan(ctx context.Context, orgID, actorID, traceID string, plan Plan) (Plan, error) {
	err := db.WithTenant(ctx, s.pool, orgID, func(tx pgx.Tx) error {
		if err := scanPlan(tx.QueryRow(ctx, `
			INSERT INTO daily_brief_plans(org_id, topic, run_time, timezone, enabled, recipient, next_run_at)
			VALUES($1,$2,$3,$4,$5,$6,$7)
			ON CONFLICT (org_id) DO UPDATE
			SET topic=excluded.topic, run_time=excluded.run_time, timezone=excluded.timezone,
				enabled=excluded.enabled, recipient=excluded.recipient,
				next_run_at=CASE WHEN daily_brief_plans.enabled AND excluded.enabled
					AND daily_brief_plans.run_time=excluded.run_time AND daily_brief_plans.timezone=excluded.timezone
					THEN daily_brief_plans.next_run_at ELSE excluded.next_run_at END
			RETURNING `+planColumns,
			orgID, plan.Topic, plan.Time, plan.Timezone, plan.Enabled, plan.Recipient, plan.NextRunAt), &plan); err != nil {
			return err
		}
		return store.InsertAudit(ctx, tx, orgID, actorID, "daily_brief.plan.save", "daily_brief_plan", orgID, "", traceID)
	})
	return plan, err
}

func (s *Store) ListRuns(ctx context.Context, orgID string) ([]Run, error) {
	runs := make([]Run, 0)
	err := db.WithTenant(ctx, s.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, "SELECT "+runColumns+`
			FROM daily_brief_runs WHERE org_id=$1 ORDER BY created_at DESC, id DESC LIMIT 20`, orgID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var run Run
			if err := scanRun(rows, &run); err != nil {
				return err
			}
			runs = append(runs, run)
		}
		return rows.Err()
	})
	return runs, err
}

func (s *Store) EnqueueManual(ctx context.Context, orgID, actorID, traceID, clientKey string) (Run, error) {
	var run Run
	err := db.WithTenant(ctx, s.pool, orgID, func(tx pgx.Tx) error {
		var topic string
		// Lock the tenant's current plan to serialize the read of the queue quota and its next insert.
		err := tx.QueryRow(ctx, "SELECT topic FROM daily_brief_plans WHERE org_id=$1 FOR UPDATE", orgID).Scan(&topic)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrPlanRequired
		}
		if err != nil {
			return err
		}
		if clientKey != "" {
			err := scanRun(tx.QueryRow(ctx, "SELECT "+runColumns+" FROM daily_brief_runs WHERE org_id=$1 AND client_key=$2",
				orgID, clientKey), &run)
			if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}
		var pending int
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM daily_brief_runs WHERE org_id=$1 AND status IN ('queued','running')
		`, orgID).Scan(&pending); err != nil {
			return err
		}
		if pending >= 20 {
			return ErrQueueFull
		}
		if err := scanRun(tx.QueryRow(ctx, `
			INSERT INTO daily_brief_runs(org_id, topic, trigger, client_key) VALUES($1,$2,'manual',NULLIF($3,''))
			RETURNING `+runColumns, orgID, topic, clientKey), &run); err != nil {
			return err
		}
		return store.InsertAudit(ctx, tx, orgID, actorID, "daily_brief.run.enqueue", "daily_brief_run", run.ID, "", traceID)
	})
	return run, err
}

// SchedulerStore uses the existing owner connection for cross-tenant scheduling.
type SchedulerStore struct {
	pool *pgxpool.Pool
}

func NewSchedulerStore(pool *pgxpool.Pool) *SchedulerStore {
	return &SchedulerStore{pool: pool}
}

func (s *SchedulerStore) EnqueueDue(ctx context.Context, now time.Time) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	rows, err := tx.Query(ctx, `
		SELECT org_id, topic, run_time, timezone, recipient, next_run_at
		FROM daily_brief_plans WHERE enabled AND next_run_at<=$1
		ORDER BY next_run_at, org_id LIMIT 50 FOR UPDATE SKIP LOCKED
	`, now)
	if err != nil {
		return err
	}
	type duePlan struct {
		orgID, topic, clock, zone, recipient string
		due                                  time.Time
	}
	plans := make([]duePlan, 0)
	for rows.Next() {
		var plan duePlan
		if err := rows.Scan(&plan.orgID, &plan.topic, &plan.clock, &plan.zone, &plan.recipient, &plan.due); err != nil {
			rows.Close()
			return err
		}
		plans = append(plans, plan)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, plan := range plans {
		next, err := nextRun(plan.clock, plan.zone, now)
		if err != nil {
			return fmt.Errorf("advance daily brief plan for %s: %w", plan.orgID, err)
		}
		// After downtime, run one catch-up for the time the plan was first due.
		if _, err := tx.Exec(ctx, `
			INSERT INTO daily_brief_runs(org_id, topic, recipient, trigger, scheduled_at)
			VALUES($1,$2,$3,'schedule',$4) ON CONFLICT (org_id,scheduled_at) DO NOTHING
		`, plan.orgID, plan.topic, plan.recipient, plan.due); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "UPDATE daily_brief_plans SET next_run_at=$2 WHERE org_id=$1", plan.orgID, next); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

type job struct {
	ID, OrgID, Topic, Recipient, LeaseID string
	Attempts                             int
}

const maxAttempts = 3

func (s *SchedulerStore) claim(ctx context.Context) (*job, error) {
	var pending job
	err := s.pool.QueryRow(ctx, `
		WITH next AS (
			SELECT id FROM daily_brief_runs
			WHERE attempts < $1 AND (
				(status='queued' AND available_at<=now()) OR
				(status='running' AND lease_until<=now() AND delivery_status='')
			)
			ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
		)
		UPDATE daily_brief_runs r SET status='running', stage='fetching', error_message='',
			lease_id=gen_random_uuid(), lease_until=now()+interval '3 minutes',
			attempts=attempts+1, started_at=COALESCE(started_at,now())
		FROM next WHERE r.id=next.id
		RETURNING r.id, r.org_id, r.topic, r.recipient, r.lease_id, r.attempts
	`, maxAttempts).Scan(&pending.ID, &pending.OrgID, &pending.Topic, &pending.Recipient, &pending.LeaseID, &pending.Attempts)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &pending, err
}

func (s *SchedulerStore) reap(ctx context.Context) error {
	_, err := s.pool.Exec(ctx, `
		UPDATE daily_brief_runs
		SET status=CASE WHEN delivery_status='sending' THEN 'succeeded' ELSE 'failed' END,
		    stage=CASE WHEN delivery_status='sending' THEN 'done' ELSE 'failed' END,
		    error_message=CASE WHEN delivery_status='sending' THEN '邮件投递结果待核实，未自动重发'
		                      ELSE '任务多次中断，请重新运行' END,
		    delivery_status=CASE WHEN delivery_status='sending' THEN 'unknown' ELSE delivery_status END,
		    lease_id=NULL, lease_until=NULL, finished_at=now()
		WHERE status='running' AND lease_until<=now()
		  AND (delivery_status='sending' OR attempts>=$1)
	`, maxAttempts)
	return err
}

func (s *SchedulerStore) progress(ctx context.Context, run job, stage string) error {
	_, err := s.pool.Exec(ctx, `
		UPDATE daily_brief_runs SET stage=$3
		WHERE id=$1 AND lease_id=$2 AND lease_until>now()
		  AND stage IN ('fetching','composing') AND ($3='composing' OR stage='fetching')
	`, run.ID, run.LeaseID, stage)
	return err
}

func (s *SchedulerStore) deferBusyJob(ctx context.Context, run job, delay time.Duration) error {
	_, err := s.pool.Exec(ctx, `
		UPDATE daily_brief_runs SET status='queued', stage='queued', lease_id=NULL,
			lease_until=NULL, available_at=now()+($3::int * interval '1 second'), attempts=attempts-1
		WHERE id=$1 AND lease_id=$2 AND lease_until>now()
	`, run.ID, run.LeaseID, int(delay.Seconds()))
	return err
}

func (s *SchedulerStore) fail(ctx context.Context, run job, message string, retry bool) error {
	if retry && run.Attempts < maxAttempts {
		_, err := s.pool.Exec(ctx, `
			UPDATE daily_brief_runs SET status='queued', stage='queued', lease_id=NULL,
				lease_until=NULL, available_at=now()+interval '5 seconds'
			WHERE id=$1 AND lease_id=$2 AND lease_until>now()
		`, run.ID, run.LeaseID)
		return err
	}
	_, err := s.pool.Exec(ctx, `
		UPDATE daily_brief_runs SET status='failed', stage='failed', error_message=$3,
			finished_at=now(), lease_id=NULL, lease_until=NULL
		WHERE id=$1 AND lease_id=$2 AND lease_until>now()
	`, run.ID, run.LeaseID, message)
	return err
}

func (s *SchedulerStore) saveResult(ctx context.Context, run job, title, markdown string) (bool, bool, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return false, false, err
	}
	defer tx.Rollback(ctx)
	var deliver bool
	if run.Recipient != "" {
		// The authorization decision and durable sending marker commit together.
		// Plan edits acquire the same row lock, while SMTP runs after the commit.
		err := tx.QueryRow(ctx, `
			SELECT enabled AND recipient=$2 FROM daily_brief_plans WHERE org_id=$1 FOR UPDATE
		`, run.OrgID, run.Recipient).Scan(&deliver)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return false, false, err
		}
	}
	tag, err := tx.Exec(ctx, `
		UPDATE daily_brief_runs SET title=$3, markdown=$4,
			status=CASE WHEN $5 THEN 'running' ELSE 'succeeded' END,
			stage=CASE WHEN $5 THEN 'delivering' ELSE 'done' END,
			delivery_status=CASE WHEN $5 THEN 'sending' ELSE '' END,
			finished_at=CASE WHEN $5 THEN NULL ELSE now() END,
			lease_id=CASE WHEN $5 THEN lease_id ELSE NULL END,
			lease_until=CASE WHEN $5 THEN lease_until ELSE NULL END
		WHERE id=$1 AND lease_id=$2 AND lease_until>now()
	`, run.ID, run.LeaseID, title, markdown, deliver)
	if err != nil || tag.RowsAffected() == 0 {
		return false, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return false, false, err
	}
	return true, deliver, nil
}

func (s *SchedulerStore) recordDelivery(ctx context.Context, run job, status, message string) error {
	_, err := s.pool.Exec(ctx, `
		UPDATE daily_brief_runs SET status='succeeded', stage='done', delivery_status=$3, error_message=$4,
			finished_at=now(), lease_id=NULL, lease_until=NULL
		WHERE id=$1 AND lease_id=$2 AND lease_until>now() AND delivery_status='sending'
	`, run.ID, run.LeaseID, status, message)
	return err
}
