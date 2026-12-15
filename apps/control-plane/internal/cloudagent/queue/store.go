package queue

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	planColumns = `id, org_id, owner_user_id, workspace_id, skill, enabled, run_time, timezone,
		weekdays, spec, next_run_at, created_at, updated_at`
	runColumns = `id, org_id, owner_user_id, workspace_id, skill, trigger, status, spec,
		checkpoint, result, error_message, delivery_status, client_key, attempts,
		scheduled_at, created_at, started_at, finished_at, updated_at`
	jobColumns = `r.id, r.org_id, r.owner_user_id, r.workspace_id, r.skill,
		r.spec, r.checkpoint, r.attempts, r.lease_id`
)

func scanPlan(row pgx.Row, plan *Plan) error {
	var (
		spec     []byte
		weekdays []int32
	)
	err := row.Scan(&plan.ID, &plan.OrgID, &plan.OwnerID, &plan.WorkspaceID, &plan.Skill,
		&plan.Enabled, &plan.Time, &plan.Timezone, &weekdays, &spec, &plan.NextRunAt,
		&plan.CreatedAt, &plan.UpdatedAt)
	if err != nil {
		return err
	}
	plan.Weekdays = int32sToInts(weekdays)
	plan.Spec = json.RawMessage(spec)
	return nil
}

// int32sToInts preserves the distinction between NULL (nil, legacy daily) and
// an explicitly stored empty mask (non-nil empty, also daily).
func int32sToInts(values []int32) []int {
	if values == nil {
		return nil
	}
	converted := make([]int, len(values))
	for index, value := range values {
		converted[index] = int(value)
	}
	return converted
}

func intsToInt32(values []int) []int32 {
	if values == nil {
		return nil
	}
	converted := make([]int32, len(values))
	for index, value := range values {
		converted[index] = int32(value)
	}
	return converted
}

// equalPlanWeekdays treats nil and an empty mask as the same daily selection.
func equalPlanWeekdays(left, right []int) bool {
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if left[index] != right[index] {
			return false
		}
	}
	return true
}

func scanRun(row pgx.Row, run *Run) error {
	var (
		spec, checkpoint, result []byte
		clientKey                *string
	)
	err := row.Scan(&run.ID, &run.OrgID, &run.OwnerID, &run.WorkspaceID, &run.Skill,
		&run.Trigger, &run.Status, &spec, &checkpoint, &result, &run.Error,
		&run.DeliveryStatus, &clientKey, &run.Attempts, &run.ScheduledAt,
		&run.CreatedAt, &run.StartedAt, &run.FinishedAt, &run.UpdatedAt)
	if err != nil {
		return err
	}
	run.Spec = json.RawMessage(spec)
	run.Checkpoint = json.RawMessage(checkpoint)
	run.Result = json.RawMessage(result)
	if clientKey != nil {
		run.ClientKey = *clientKey
	}
	return nil
}

func scanJob(row pgx.Row, job *Job) error {
	var spec, checkpoint []byte
	err := row.Scan(&job.ID, &job.OrgID, &job.OwnerID, &job.WorkspaceID, &job.Skill,
		&spec, &checkpoint, &job.Attempt, &job.LeaseID)
	if err != nil {
		return err
	}
	job.Spec = json.RawMessage(spec)
	job.Checkpoint = json.RawMessage(checkpoint)
	return nil
}

func validUUID(value string) bool {
	_, err := uuid.Parse(strings.TrimSpace(value))
	return err == nil
}

// cloudRunIdentity is the committed run row that gates a terminal inbox notice.
type cloudRunIdentity struct {
	ID          string
	OrgID       string
	OwnerID     string
	WorkspaceID string
	Skill       string
	Trigger     string
}

type terminalBriefNotice struct {
	Kind  string
	Title string
	Body  string
}

var (
	briefSucceededNotice = terminalBriefNotice{
		Kind:  domain.NotificationTaskSucceeded,
		Title: "政策简报已生成",
		Body:  "定时政策简报已完成，可在应用内查看。",
	}
	briefFailedNotice = terminalBriefNotice{
		Kind:  domain.NotificationTaskFailed,
		Title: "政策简报生成失败",
		Body:  "定时政策简报未能完成，请稍后重试或手动生成。",
	}
	briefReviewNotice = terminalBriefNotice{
		Kind:  domain.NotificationTaskFailed,
		Title: "政策简报结果待核实",
		Body:  "定时政策简报的投递结果未能确认，请手动核实。",
	}
)

// notifyCommittedBriefTx adds exactly one durable inbox notice for a committed
// terminal scheduled daily-brief run. It must run inside the same transaction as
// the lease-fenced run transition, so a retry, a dropped lease, or a repeated
// completion can never add a second notice. The recipient is derived from the
// committed row, then re-checked against the tenant's active users and the
// owner's personal workspace; only fixed, generic text is stored so source URLs,
// raw errors, tokens, private content, and artifact paths never leak into the
// inbox.
func notifyCommittedBriefTx(
	ctx context.Context, tx pgx.Tx, run cloudRunIdentity, notice terminalBriefNotice,
) error {
	if run.Trigger != TriggerSchedule || run.Skill != SkillDailyBrief {
		return nil
	}
	var eligible bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1
			FROM users u
			JOIN workspaces w ON w.id = $3::uuid AND w.org_id = u.org_id
			WHERE u.id = $2::uuid AND u.org_id = $1::uuid AND u.status = 'active'
			  AND w.kind = 'personal' AND w.owner_user_id = u.id
		)
	`, run.OrgID, run.OwnerID, run.WorkspaceID).Scan(&eligible); err != nil {
		return err
	}
	if !eligible {
		return nil
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO user_notifications (
			org_id, user_id, kind, task_id, title, body, artifact_path, cloud_run_id
		) VALUES ($1::uuid, $2::uuid, $3, NULL, $4, $5, '', $6::uuid)
	`, run.OrgID, run.OwnerID, notice.Kind, notice.Title, notice.Body, run.ID)
	return err
}

// requireOwnedWorkspace derives the owner from the existing personal workspace
// row. A caller can never supply org, owner, or workspace authorization.
func requireOwnedWorkspace(ctx context.Context, tx pgx.Tx, orgID, workspaceID, userID string) (string, error) {
	if !validUUID(workspaceID) || !validUUID(userID) {
		return "", ErrWorkspaceForbidden
	}
	var ownerID string
	err := tx.QueryRow(ctx, `
		SELECT owner_user_id FROM workspaces
		WHERE org_id=$1 AND id=$2 AND kind='personal' AND owner_user_id=$3
	`, orgID, workspaceID, userID).Scan(&ownerID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrWorkspaceForbidden
	}
	if err != nil {
		return "", err
	}
	return ownerID, nil
}

// Store is the tenant-scoped API store. Every method opens a transaction with
// the tenant setting so PostgreSQL RLS applies, then re-checks personal
// workspace ownership before reading or writing agent state.
type Store struct {
	pool *pgxpool.Pool
}

func NewStore(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

func (s *Store) ListPlans(ctx context.Context, orgID, workspaceID, userID string) ([]Plan, error) {
	items := make([]Plan, 0)
	err := db.WithTenant(ctx, s.pool, orgID, func(tx pgx.Tx) error {
		if _, err := requireOwnedWorkspace(ctx, tx, orgID, workspaceID, userID); err != nil {
			return err
		}
		// The stored plan owner and the current personal-workspace owner are
		// re-checked inside the same statement as the list, so a same-tenant
		// ownership reassignment between the access check and this read cannot
		// expose the previous owner's plan.
		rows, err := tx.Query(ctx, `
			SELECT `+planColumns+` FROM cloud_agent_plans
			WHERE org_id=$1 AND workspace_id=$2 AND owner_user_id=$3
			  AND EXISTS (
			      SELECT 1 FROM workspaces w
			      WHERE w.id=cloud_agent_plans.workspace_id
			        AND w.org_id=cloud_agent_plans.org_id
			        AND w.kind='personal' AND w.owner_user_id=$3
			  )
			ORDER BY skill
		`, orgID, workspaceID, userID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item Plan
			if err := scanPlan(rows, &item); err != nil {
				return err
			}
			items = append(items, item)
		}
		return rows.Err()
	})
	return items, err
}

func (s *Store) UpsertPlan(
	ctx context.Context, orgID, workspaceID, userID, actorID, traceID string, draft NormalizedPlan,
) (Plan, error) {
	var plan Plan
	err := db.WithTenant(ctx, s.pool, orgID, func(tx pgx.Tx) error {
		ownerID, err := requireOwnedWorkspace(ctx, tx, orgID, workspaceID, userID)
		if err != nil {
			return err
		}

		// Serialize concurrent creates and updates of this logical plan only. The
		// key is narrow (workspace+skill) and deliberately distinct from the
		// workspace-wide advisory key used by EnqueueDue and EnqueueManual, so it
		// never participates in their plan-row -> workspace-advisory lock order.
		if _, err := tx.Exec(ctx, `
			SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))
		`, "cloud_agent_plan:"+workspaceID+":"+draft.Skill); err != nil {
			return err
		}

		var (
			exists          bool
			storedOwnerID   string
			storedEnabled   bool
			storedTime      string
			storedTimezone  string
			storedWeekdays  []int32
			storedNextRunAt *time.Time
		)
		err = tx.QueryRow(ctx, `
			SELECT owner_user_id, enabled, run_time, timezone, weekdays, next_run_at
			FROM cloud_agent_plans
			WHERE org_id=$1 AND workspace_id=$2 AND skill=$3
			FOR UPDATE
		`, orgID, workspaceID, draft.Skill).Scan(
			&storedOwnerID, &storedEnabled, &storedTime, &storedTimezone, &storedWeekdays, &storedNextRunAt)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			exists = false
		case err != nil:
			return err
		default:
			exists = true
		}
		// A same-tenant workspace transfer leaves the previous owner's plan row in
		// place. The unique key is workspace+skill, so the new owner's save
		// conflicts with that row. Treat a different stored owner as an entirely
		// fresh plan: never inherit the previous owner's selection, spec, or due
		// slot, and rotate the identity so the old plan cannot be followed.
		ownerChanged := exists && storedOwnerID != ownerID

		weekdays := draft.Weekdays
		if !ownerChanged && !draft.WeekdaysSet && exists {
			// An omitted (or JSON null) weekdays field retains the stored
			// selection; a legacy NULL row therefore stays daily.
			weekdays = int32sToInts(storedWeekdays)
		}

		nextRunAt := draft.NextRunAt
		switch {
		case !draft.Enabled:
			nextRunAt = nil
		case ownerChanged, !exists:
			// A new plan or a new owner uses the normalized occurrence, which
			// already reflects either the explicit mask or the daily default. It
			// never copies the previous owner's durable due slot.
			nextRunAt = draft.NextRunAt
		case storedEnabled && storedNextRunAt != nil &&
			storedTime == draft.Time && storedTimezone == draft.Timezone &&
			equalPlanWeekdays(int32sToInts(storedWeekdays), weekdays):
			// Same schedule settings keep the durable due slot, including an
			// already-overdue slot, so editing unrelated fields cannot skip it.
			nextRunAt = storedNextRunAt
		default:
			// The mask, timezone, time, or enabled state changed, or an omitted
			// update inherited a weekly mask the provisional normalized value
			// could not know about. Recompute from the resolved selection.
			computed, err := NextOccurrence(draft.Time, draft.Timezone, weekdays, time.Now().UTC())
			if err != nil {
				return invalid("cannot compute next run: %v", err)
			}
			nextRunAt = &computed
		}

		// Keep an omitted/NULL selection as SQL NULL and a requested empty mask as
		// an explicit empty array. Both mean daily, but preserving the distinction
		// keeps a client's explicit reset durable.
		var weekdaysValue any
		if weekdays != nil {
			weekdaysValue = intsToInt32(weekdays)
		}

		if err := scanPlan(tx.QueryRow(ctx, `
			INSERT INTO cloud_agent_plans(
				org_id, owner_user_id, workspace_id, skill, enabled, run_time, timezone,
				weekdays, spec, next_run_at
			)
			SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10
			WHERE EXISTS (
				SELECT 1 FROM workspaces w
				WHERE w.id=$3 AND w.org_id=$1 AND w.kind='personal' AND w.owner_user_id=$2
			)
			ON CONFLICT (workspace_id, skill) DO UPDATE SET
				id=CASE WHEN cloud_agent_plans.owner_user_id <> excluded.owner_user_id
					THEN gen_random_uuid() ELSE cloud_agent_plans.id END,
				created_at=CASE WHEN cloud_agent_plans.owner_user_id <> excluded.owner_user_id
					THEN now() ELSE cloud_agent_plans.created_at END,
				owner_user_id=excluded.owner_user_id,
				enabled=excluded.enabled,
				run_time=excluded.run_time,
				timezone=excluded.timezone,
				weekdays=excluded.weekdays,
				spec=excluded.spec,
				next_run_at=excluded.next_run_at,
				updated_at=now()
			RETURNING `+planColumns,
			orgID, ownerID, workspaceID, draft.Skill, draft.Enabled, draft.Time, draft.Timezone,
			weekdaysValue, []byte(draft.Spec), nextRunAt), &plan); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				// Ownership changed while this write waited. The same statement
				// re-check produced no row, so nothing was inserted or reassigned.
				return ErrWorkspaceForbidden
			}
			return err
		}
		return store.InsertAudit(ctx, tx, orgID, actorID, "cloud_agent.plan.save",
			"cloud_agent_plan", plan.ID, "", traceID)
	})
	if err != nil {
		return Plan{}, err
	}
	return plan, nil
}

func (s *Store) ListRuns(
	ctx context.Context, orgID, workspaceID, userID, skill string, limit int,
) ([]Run, error) {
	if limit <= 0 {
		limit = DefaultRunListLimit
	}
	if limit > MaxRunListLimit {
		limit = MaxRunListLimit
	}
	skill = strings.TrimSpace(skill)
	if skill != "" && !ValidSkill(skill) {
		return nil, invalid("skill must be daily-brief or csv-summary")
	}
	items := make([]Run, 0)
	err := db.WithTenant(ctx, s.pool, orgID, func(tx pgx.Tx) error {
		if _, err := requireOwnedWorkspace(ctx, tx, orgID, workspaceID, userID); err != nil {
			return err
		}
		// The run owner and the current personal workspace owner are re-checked
		// inside the same statement as the list, so a same-tenant ownership
		// reassignment between the access check and this read cannot expose the
		// previous owner's runs.
		query := `SELECT ` + runColumns + ` FROM cloud_agent_runs
			WHERE org_id=$1 AND workspace_id=$2 AND owner_user_id=$3
			  AND EXISTS (
			      SELECT 1 FROM workspaces w
			      WHERE w.id=cloud_agent_runs.workspace_id
			        AND w.org_id=cloud_agent_runs.org_id
			        AND w.kind='personal' AND w.owner_user_id=$3
			  )`
		args := []any{orgID, workspaceID, userID}
		if skill != "" {
			args = append(args, skill)
			query += fmt.Sprintf(" AND skill=$%d", len(args))
		}
		query += fmt.Sprintf(" ORDER BY created_at DESC, id DESC LIMIT %d", limit)
		rows, err := tx.Query(ctx, query, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item Run
			if err := scanRun(rows, &item); err != nil {
				return err
			}
			items = append(items, item)
		}
		return rows.Err()
	})
	return items, err
}

func (s *Store) GetRun(
	ctx context.Context, orgID, workspaceID, userID, runID string,
) (Run, error) {
	var run Run
	err := db.WithTenant(ctx, s.pool, orgID, func(tx pgx.Tx) error {
		if _, err := requireOwnedWorkspace(ctx, tx, orgID, workspaceID, userID); err != nil {
			return err
		}
		if !validUUID(runID) {
			return ErrRunNotFound
		}
		err := scanRun(tx.QueryRow(ctx, `
			SELECT `+runColumns+` FROM cloud_agent_runs
			WHERE org_id=$1 AND workspace_id=$2 AND id=$3 AND owner_user_id=$4
			  AND EXISTS (
			      SELECT 1 FROM workspaces w
			      WHERE w.id=cloud_agent_runs.workspace_id
			        AND w.org_id=cloud_agent_runs.org_id
			        AND w.kind='personal' AND w.owner_user_id=$4
			  )
		`, orgID, workspaceID, runID, userID), &run)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrRunNotFound
		}
		return err
	})
	if err != nil {
		return Run{}, err
	}
	return run, nil
}

// scanOwnedManualRun reads the caller's own idempotent manual run in the current
// workspace. The org, stored run owner, and current personal-workspace owner are
// re-checked in this same statement, so a same-tenant ownership reassignment
// during an earlier lock wait can never replay another owner's immutable spec,
// result, or identifiers. This is a plain read (no row lock), so it cannot
// change the plan-share -> workspace-advisory lock order used by manual and
// scheduled enqueue.
func scanOwnedManualRun(
	ctx context.Context, tx pgx.Tx, orgID, workspaceID, userID, skill, clientKey string, run *Run,
) error {
	return scanRun(tx.QueryRow(ctx, `
		SELECT `+runColumns+` FROM cloud_agent_runs
		WHERE org_id=$1 AND workspace_id=$2 AND owner_user_id=$3
		  AND skill=$4 AND trigger='manual' AND client_key=$5
		  AND EXISTS (
		      SELECT 1 FROM workspaces w
		      WHERE w.id=cloud_agent_runs.workspace_id
		        AND w.org_id=cloud_agent_runs.org_id
		        AND w.kind='personal' AND w.owner_user_id=$3
		  )
	`, orgID, workspaceID, userID, skill, clientKey), run)
}

// EnqueueManual snapshots the current plan spec and deduplicates by
// org+workspace+owner+skill+Idempotency-Key inside one transaction.
//
// Idempotent replay is scoped to the caller's current personal-workspace
// ownership. The unique key is global to workspace+skill, so after a same-tenant
// ownership reassignment the new owner can collide with the previous owner's
// stored row. That collision is answered with the same generic not-found error
// as an invisible run and never returns the other owner's spec, result, or ids.
//
// The optional expectedPlan is a create-only precondition. When supplied, the
// caller's normalized spec and enabled flag must match the plan row locked FOR
// SHARE in this same transaction before a new run may be inserted. That share
// lock makes the read, comparison, and insert atomic with respect to plan
// edits, so a run can only freeze the exact snapshot that was compared. For an
// idempotent replay, only the immutable spec stored on the existing run is
// compared; enabled is not stored there, so it is not a precondition for replay.
func (s *Store) EnqueueManual(
	ctx context.Context, orgID, workspaceID, userID, actorID, traceID, skill, clientKey string,
	expected ...*ExpectedPlan,
) (Run, error) {
	if len(expected) > 1 {
		return Run{}, invalid("expectedPlan may be supplied at most once")
	}
	var expectedPlan *ExpectedPlan
	if len(expected) == 1 {
		expectedPlan = expected[0]
	}
	skill = strings.TrimSpace(skill)
	if !ValidSkill(skill) {
		return Run{}, invalid("skill must be daily-brief or csv-summary")
	}
	clientKey = strings.TrimSpace(clientKey)
	if clientKey == "" || utf8.RuneCountInString(clientKey) > 128 || strings.ContainsRune(clientKey, '\x00') {
		return Run{}, invalid("Idempotency-Key is required and must be at most 128 characters")
	}
	var expectedSpec json.RawMessage
	if expectedPlan != nil {
		if expectedPlan.Enabled == nil || expectedPlan.Spec == nil {
			return Run{}, invalid("expectedPlan requires enabled and spec")
		}
		normalized, err := normalizeSpec(skill, *expectedPlan.Spec)
		if err != nil {
			return Run{}, err
		}
		expectedSpec = normalized
	}

	var run Run
	err := db.WithTenant(ctx, s.pool, orgID, func(tx pgx.Tx) error {
		ownerID, err := requireOwnedWorkspace(ctx, tx, orgID, workspaceID, userID)
		if err != nil {
			return err
		}
		var (
			spec    []byte
			enabled bool
		)
		// The plan is only visible to its stored owner while that owner still owns
		// the personal workspace. The same statement re-checks both boundaries, so a
		// same-tenant transfer that completed during an earlier lock wait cannot
		// snapshot the previous owner's spec for the new owner.
		err = tx.QueryRow(ctx, `
			SELECT spec, enabled FROM cloud_agent_plans
			WHERE org_id=$1 AND workspace_id=$2 AND owner_user_id=$3 AND skill=$4
			  AND EXISTS (
			      SELECT 1 FROM workspaces w
			      WHERE w.id=cloud_agent_plans.workspace_id
			        AND w.org_id=cloud_agent_plans.org_id
			        AND w.kind='personal' AND w.owner_user_id=$3
			  )
			FOR SHARE
		`, orgID, workspaceID, ownerID, skill).Scan(&spec, &enabled)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrPlanRequired
		}
		if err != nil {
			return err
		}

		// Serialize the queue-cap count and insert for this workspace. The plan
		// row lock is always taken first so manual and scheduled enqueue share one
		// lock order (plan, then advisory) and cannot deadlock.
		if _, err := tx.Exec(ctx, `
			SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text, 0))
		`, workspaceID); err != nil {
			return err
		}

		err = scanOwnedManualRun(ctx, tx, orgID, workspaceID, userID, skill, clientKey, &run)
		if err == nil {
			// An existing run owned by the caller is the idempotent result. Its
			// spec is immutable and may predate the live plan, so compare against
			// the stored run rather than the plan; enabled was never stored on the
			// run.
			if expectedPlan != nil && !equalSpecJSON(expectedSpec, run.Spec) {
				return ErrPlanChanged
			}
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}

		if expectedPlan != nil {
			// Compare against the exact row locked above, before the cap count and
			// insert. A mismatch creates no run and no audit entry.
			if *expectedPlan.Enabled != enabled || !equalSpecJSON(expectedSpec, json.RawMessage(spec)) {
				return ErrPlanChanged
			}
		}

		var pending int
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM cloud_agent_runs
			WHERE workspace_id=$1 AND status IN ('queued','running')
		`, workspaceID).Scan(&pending); err != nil {
			return err
		}
		if pending >= DefaultQueueLimit {
			return ErrQueueFull
		}

		err = scanRun(tx.QueryRow(ctx, `
			INSERT INTO cloud_agent_runs(
				org_id, owner_user_id, workspace_id, skill, trigger, status, spec, client_key
			)
			SELECT $1,$2,$3,$4,'manual','queued',$5,$6
			WHERE EXISTS (
				SELECT 1 FROM workspaces w
				WHERE w.id=$3 AND w.org_id=$1 AND w.kind='personal' AND w.owner_user_id=$2
			)
			ON CONFLICT (workspace_id, skill, client_key) DO NOTHING
			RETURNING `+runColumns,
			orgID, ownerID, workspaceID, skill, spec, clientKey), &run)
		if errors.Is(err, pgx.ErrNoRows) {
			// The insert produced no row: a concurrent request for the same
			// visible key may have won, ownership may have changed while waiting
			// on the advisory lock, or the globally unique key may belong to a run
			// the caller cannot see after a same-tenant reassignment. Re-read
			// under the caller's owner and current workspace scope first.
			if lookupErr := scanOwnedManualRun(
				ctx, tx, orgID, workspaceID, userID, skill, clientKey, &run,
			); lookupErr == nil {
				// A concurrent same-owner request won the insert. Compare its
				// immutable stored spec before replaying it.
				if expectedPlan != nil && !equalSpecJSON(expectedSpec, run.Spec) {
					return ErrPlanChanged
				}
				return nil
			} else if !errors.Is(lookupErr, pgx.ErrNoRows) {
				return lookupErr
			}
			// No visible row. Distinguish ownership loss from an invisible
			// collision; both answer with the same generic errors as the read
			// paths and never expose the other owner's stored fields.
			if _, ownershipErr := requireOwnedWorkspace(
				ctx, tx, orgID, workspaceID, userID,
			); ownershipErr != nil {
				return ownershipErr
			}
			return ErrRunNotFound
		}
		if err != nil {
			return err
		}
		return store.InsertAudit(ctx, tx, orgID, actorID, "cloud_agent.run.enqueue",
			"cloud_agent_run", run.ID, "", traceID)
	})
	if err != nil {
		return Run{}, err
	}
	return run, nil
}

// CancelRun is idempotent for an already-canceled run. A run with an in-flight
// external effect becomes needs_review with an unknown delivery status instead
// of canceled, because the send may already have happened. A terminal run
// cannot be canceled and returns ErrRunTerminal.
func (s *Store) CancelRun(
	ctx context.Context, orgID, workspaceID, userID, actorID, traceID, runID string,
) (Run, error) {
	var run Run
	err := db.WithTenant(ctx, s.pool, orgID, func(tx pgx.Tx) error {
		if _, err := requireOwnedWorkspace(ctx, tx, orgID, workspaceID, userID); err != nil {
			return err
		}
		if !validUUID(runID) {
			return ErrRunNotFound
		}
		// The run owner and the current personal workspace owner are re-checked
		// inside the locking lookup, so a same-tenant ownership reassignment
		// between the access check and this lock cannot let either the previous
		// or the new owner see or cancel the other's stored run.
		err := scanRun(tx.QueryRow(ctx, `
			SELECT `+runColumns+` FROM cloud_agent_runs
			WHERE org_id=$1 AND workspace_id=$2 AND id=$3 AND owner_user_id=$4
			  AND EXISTS (
			      SELECT 1 FROM workspaces w
			      WHERE w.id=cloud_agent_runs.workspace_id
			        AND w.org_id=cloud_agent_runs.org_id
			        AND w.kind='personal' AND w.owner_user_id=$4
			  )
			FOR UPDATE
		`, orgID, workspaceID, runID, userID), &run)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrRunNotFound
		}
		if err != nil {
			return err
		}
		switch run.Status {
		case StatusQueued, StatusRunning:
			sending := run.DeliveryStatus == DeliverySending
			if !sending {
				if err := tx.QueryRow(ctx, `
					SELECT EXISTS (
						SELECT 1 FROM cloud_agent_effects
						WHERE run_id=$1 AND status='sending'
					)
				`, run.ID).Scan(&sending); err != nil {
					return err
				}
			}
			if sending {
				// An external send may already have happened. Cancellation can only
				// record an unknown outcome for manual review; it must never make an
				// in-flight delivery look cleanly canceled or leave a sending row.
				if _, err := tx.Exec(ctx, `
					UPDATE cloud_agent_effects
					SET status='unknown', lease_id=NULL, updated_at=now()
					WHERE run_id=$1 AND status='sending'
				`, run.ID); err != nil {
					return err
				}
				if err := scanRun(tx.QueryRow(ctx, `
					UPDATE cloud_agent_runs
					SET status='needs_review', delivery_status='unknown',
						error_message='外部投递结果待核实，运行已停止',
						lease_id=NULL, lease_until=NULL, finished_at=now(), updated_at=now()
					WHERE org_id=$2 AND workspace_id=$3 AND id=$1
					RETURNING `+runColumns, run.ID, orgID, workspaceID), &run); err != nil {
					return err
				}
				return store.InsertAudit(ctx, tx, orgID, actorID, "cloud_agent.run.cancel",
					"cloud_agent_run", run.ID, "", traceID)
			}
			if err := scanRun(tx.QueryRow(ctx, `
				UPDATE cloud_agent_runs
				SET status='canceled', error_message='运行已取消',
					lease_id=NULL, lease_until=NULL, finished_at=now(), updated_at=now()
				WHERE org_id=$2 AND workspace_id=$3 AND id=$1
				RETURNING `+runColumns, run.ID, orgID, workspaceID), &run); err != nil {
				return err
			}
			return store.InsertAudit(ctx, tx, orgID, actorID, "cloud_agent.run.cancel",
				"cloud_agent_run", run.ID, "", traceID)
		case StatusCanceled:
			return nil
		default:
			return ErrRunTerminal
		}
	})
	if err != nil {
		return Run{}, err
	}
	return run, nil
}

// SchedulerStore uses the existing owner connection for cross-tenant scheduling
// and worker coordination, mirroring dailybrief.SchedulerStore.
type SchedulerStore struct {
	pool *pgxpool.Pool
}

func NewSchedulerStore(pool *pgxpool.Pool) *SchedulerStore {
	return &SchedulerStore{pool: pool}
}

type duePlan struct {
	ID          string
	OrgID       string
	OwnerID     string
	WorkspaceID string
	Skill       string
	Time        string
	Timezone    string
	Weekdays    []int32
	Spec        json.RawMessage
	NextRunAt   time.Time
}

// EnqueueDue materializes every due plan into exactly one run per schedule slot.
// The unique key (workspace_id, skill, scheduled_at) makes repeated scheduler
// ticks and multi-instance schedulers idempotent; the plan's next_run_at moves
// forward in the same transaction. The same workspace advisory lock and queue
// cap as EnqueueManual apply; when the workspace is full the plan stays due and
// is retried on a later tick.
func (s *SchedulerStore) EnqueueDue(ctx context.Context, now time.Time) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	rows, err := tx.Query(ctx, `
		SELECT id, org_id, owner_user_id, workspace_id, skill, run_time, timezone,
			weekdays, spec, next_run_at
		FROM cloud_agent_plans
		WHERE enabled AND next_run_at IS NOT NULL AND next_run_at <= $1
		  AND EXISTS (
		      SELECT 1 FROM workspaces w
		      WHERE w.id=cloud_agent_plans.workspace_id
		        AND w.org_id=cloud_agent_plans.org_id
		        AND w.kind='personal' AND w.owner_user_id=cloud_agent_plans.owner_user_id
		  )
		ORDER BY next_run_at, id LIMIT 50
		FOR UPDATE SKIP LOCKED
	`, now)
	if err != nil {
		return err
	}
	plans := make([]duePlan, 0)
	for rows.Next() {
		var plan duePlan
		var spec []byte
		if err := rows.Scan(&plan.ID, &plan.OrgID, &plan.OwnerID, &plan.WorkspaceID, &plan.Skill,
			&plan.Time, &plan.Timezone, &plan.Weekdays, &spec, &plan.NextRunAt); err != nil {
			rows.Close()
			return err
		}
		plan.Spec = json.RawMessage(spec)
		plans = append(plans, plan)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}

	for _, plan := range plans {
		// A plan that fell behind by several slots (worker downtime) still yields
		// exactly one queued run at its stored due slot. That slot becomes the run's
		// durable scheduled_at, and the next occurrence is computed strictly after
		// now so missed slots are coalesced rather than backfilled.
		next, err := NextOccurrence(plan.Time, plan.Timezone, int32sToInts(plan.Weekdays), now)
		if err != nil {
			return fmt.Errorf("advance cloud agent plan %s: %w", plan.ID, err)
		}
		// Same lock order as EnqueueManual: the plan row is already locked above,
		// then the workspace advisory lock serializes the cap check with manual
		// enqueue. A full queue leaves the plan due so a later tick retries the
		// same scheduled slot instead of silently dropping it.
		if _, err := tx.Exec(ctx, `
			SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text, 0))
		`, plan.WorkspaceID); err != nil {
			return err
		}
		var pending int
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM cloud_agent_runs
			WHERE workspace_id=$1 AND status IN ('queued','running')
		`, plan.WorkspaceID).Scan(&pending); err != nil {
			return err
		}
		if pending >= DefaultQueueLimit {
			continue
		}
		// The insert re-checks that the plan owner still owns the personal
		// workspace at this statement, so an ownership transfer that committed
		// while the scheduler waited cannot materialize a run for the previous
		// owner. The same guard on the advance below leaves the stale plan's due
		// slot untouched instead of silently consuming it.
		if _, err := tx.Exec(ctx, `
			INSERT INTO cloud_agent_runs(
				org_id, owner_user_id, workspace_id, skill, trigger, status, spec, scheduled_at
			)
			SELECT $1,$2,$3,$4,'schedule','queued',$5,$6
			WHERE EXISTS (
				SELECT 1 FROM workspaces w
				WHERE w.id=$3 AND w.org_id=$1 AND w.kind='personal' AND w.owner_user_id=$2
			)
			ON CONFLICT (workspace_id, skill, scheduled_at) DO NOTHING
		`, plan.OrgID, plan.OwnerID, plan.WorkspaceID, plan.Skill, []byte(plan.Spec), plan.NextRunAt); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			UPDATE cloud_agent_plans p SET next_run_at=$2, updated_at=now()
			WHERE p.id=$1
			  AND EXISTS (
			      SELECT 1 FROM workspaces w
			      WHERE w.id=p.workspace_id AND w.org_id=p.org_id
			        AND w.kind='personal' AND w.owner_user_id=p.owner_user_id
			  )
		`, plan.ID, next); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// claim atomically moves one queued run to running. The partial unique index on
// running runs means at most one worker can hold an active attempt per
// workspace; a concurrent loser sees a unique violation and simply waits.
func (s *SchedulerStore) claim(
	ctx context.Context, maxAttempts int, leaseTTL time.Duration,
) (*Job, error) {
	if maxAttempts <= 0 {
		maxAttempts = DefaultMaxAttempts
	}
	if leaseTTL <= 0 {
		leaseTTL = DefaultLeaseTTL
	}
	var job Job
	err := scanJob(s.pool.QueryRow(ctx, `
		WITH next AS (
			SELECT r.id AS candidate_id FROM cloud_agent_runs r
			WHERE r.status='queued' AND r.available_at<=now() AND r.attempts < $1
				AND NOT EXISTS (
					SELECT 1 FROM cloud_agent_runs active
					WHERE active.workspace_id=r.workspace_id AND active.status='running'
				)
			ORDER BY r.created_at, r.id LIMIT 1 FOR UPDATE SKIP LOCKED
		)
		UPDATE cloud_agent_runs r SET
			status='running', lease_id=gen_random_uuid(),
			lease_until=now()+($2::int * interval '1 second'),
			attempts=r.attempts+1, started_at=COALESCE(r.started_at, now()), updated_at=now()
		FROM next WHERE r.id=next.candidate_id
		RETURNING `+jobColumns+`
	`, maxAttempts, int(leaseTTL.Seconds())), &job)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		// Another worker won the active attempt for this workspace.
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &job, nil
}

// leaseRecovery summarizes one committed reaper pass. Counts come only from the
// committed statements' command tags and returned run statuses, and the type
// deliberately carries no run, tenant, user, or provider identity.
type leaseRecovery struct {
	requeued          int
	attemptsExhausted int
	needsReview       int
}

func (r leaseRecovery) empty() bool {
	return r.requeued == 0 && r.attemptsExhausted == 0 && r.needsReview == 0
}

// reap recovers leases whose worker disappeared. A run with an in-flight
// external effect becomes needs_review instead of being retried, so a send whose
// receipt is unknown can never be replayed automatically.
func (s *SchedulerStore) reap(ctx context.Context, maxAttempts int) (leaseRecovery, error) {
	var recovery leaseRecovery
	if maxAttempts <= 0 {
		maxAttempts = DefaultMaxAttempts
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return leaseRecovery{}, err
	}
	defer tx.Rollback(ctx)

	tag, err := tx.Exec(ctx, `
		UPDATE cloud_agent_runs r SET
			status='needs_review', delivery_status='unknown',
			error_message='外部投递结果待核实，未自动重发',
			lease_id=NULL, lease_until=NULL, finished_at=now(), updated_at=now()
		WHERE r.status='running' AND r.lease_until<=now()
		  AND (r.delivery_status='sending' OR EXISTS (
			SELECT 1 FROM cloud_agent_effects e
			WHERE e.run_id=r.id AND e.status='sending'
		  ))
	`)
	if err != nil {
		return leaseRecovery{}, err
	}
	recovery.needsReview = int(tag.RowsAffected())
	if _, err := tx.Exec(ctx, `
		UPDATE cloud_agent_effects e SET status='unknown', lease_id=NULL, updated_at=now()
		WHERE e.status='sending' AND EXISTS (
			SELECT 1 FROM cloud_agent_runs r
			WHERE r.id=e.run_id AND (r.status='needs_review' OR (r.status='running' AND r.lease_until<=now()))
		)
	`); err != nil {
		return leaseRecovery{}, err
	}
	// The reaper can return a large batch during a recovery storm. Aggregate the
	// recovered statuses in PostgreSQL so only the two bounded counts cross the
	// wire, while the UPDATE and its RETURNING stay in this same transaction.
	err = tx.QueryRow(ctx, `
		WITH recovered AS (
			UPDATE cloud_agent_runs SET
				status=CASE WHEN attempts >= $1 THEN 'failed' ELSE 'queued' END,
				error_message=CASE WHEN attempts >= $1 THEN '运行多次中断，请重新运行' ELSE error_message END,
				available_at=CASE WHEN attempts < $1 THEN now()+($2::int * interval '1 second') ELSE available_at END,
				finished_at=CASE WHEN attempts >= $1 THEN now() ELSE NULL END,
				lease_id=NULL, lease_until=NULL, updated_at=now()
			WHERE status='running' AND lease_until<=now()
			RETURNING status
		)
		SELECT
			count(*) FILTER (WHERE status='queued'),
			count(*) FILTER (WHERE status='failed')
		FROM recovered
	`, maxAttempts, 5).Scan(&recovery.requeued, &recovery.attemptsExhausted)
	if err != nil {
		return leaseRecovery{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return leaseRecovery{}, err
	}
	return recovery, nil
}

// CheckLease reports whether the job still holds an unexpired lease for a
// running attempt. It is a read-only fence for callers that need to verify
// ownership before doing work outside a write transaction.
func (s *SchedulerStore) CheckLease(ctx context.Context, job Job) error {
	var status string
	err := s.pool.QueryRow(ctx, `
		SELECT status FROM cloud_agent_runs
		WHERE id=$1 AND lease_id=$2 AND status='running' AND lease_until>now()
	`, job.ID, job.LeaseID).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrLeaseLost
	}
	return err
}

// RenewLease extends an active lease. It returns the current run status. A nil
// error with a non-running status means the run was canceled or finished; an
// ErrLeaseLost means the worker must stop without writing results.
func (s *SchedulerStore) RenewLease(ctx context.Context, job Job, ttl time.Duration) (string, error) {
	if ttl <= 0 {
		ttl = DefaultLeaseTTL
	}
	var status string
	err := s.pool.QueryRow(ctx, `
		UPDATE cloud_agent_runs
		SET lease_until=now()+($3::int * interval '1 second'), updated_at=now()
		WHERE id=$1 AND lease_id=$2 AND status='running' AND lease_until>now()
		RETURNING status
	`, job.ID, job.LeaseID, int(ttl.Seconds())).Scan(&status)
	if err == nil {
		return status, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	if err := s.pool.QueryRow(ctx, `SELECT status FROM cloud_agent_runs WHERE id=$1`, job.ID).Scan(&status); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", ErrLeaseLost
		}
		return "", err
	}
	if status == StatusRunning {
		return status, ErrLeaseLost
	}
	return status, nil
}

// SaveCheckpoint persists a resume point only while the lease is still active.
func (s *SchedulerStore) SaveCheckpoint(ctx context.Context, job Job, checkpoint json.RawMessage) error {
	if len(checkpoint) == 0 {
		return invalid("checkpoint must be JSON")
	}
	tag, err := s.pool.Exec(ctx, `
		UPDATE cloud_agent_runs SET checkpoint=$3, updated_at=now()
		WHERE id=$1 AND lease_id=$2 AND status='running' AND lease_until>now()
	`, job.ID, job.LeaseID, []byte(checkpoint))
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrLeaseLost
	}
	return nil
}

func (s *SchedulerStore) Succeed(ctx context.Context, job Job, result json.RawMessage) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	var run cloudRunIdentity
	err = tx.QueryRow(ctx, `
		UPDATE cloud_agent_runs SET
			status='succeeded', result=$3, finished_at=now(),
			lease_id=NULL, lease_until=NULL, updated_at=now()
		WHERE id=$1 AND lease_id=$2 AND status='running' AND lease_until>now()
		RETURNING id, org_id, owner_user_id, workspace_id, skill, trigger
	`, job.ID, job.LeaseID, []byte(result)).Scan(
		&run.ID, &run.OrgID, &run.OwnerID, &run.WorkspaceID, &run.Skill, &run.Trigger)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrLeaseLost
	}
	if err != nil {
		return err
	}
	if err := notifyCommittedBriefTx(ctx, tx, run, briefSucceededNotice); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// NeedsReview parks a run whose external effect may have happened. The
// checkpoint and any result are kept; the run is never retried automatically.
// Any effect left in sending is downgraded to unknown in the same transaction,
// so a parked run never retains a sending row.
func (s *SchedulerStore) NeedsReview(
	ctx context.Context, job Job, result json.RawMessage, message string,
) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	var run cloudRunIdentity
	err = tx.QueryRow(ctx, `
		UPDATE cloud_agent_runs SET
			status='needs_review', delivery_status='unknown',
			result=COALESCE($3, result), error_message=$4, finished_at=now(),
			lease_id=NULL, lease_until=NULL, updated_at=now()
		WHERE id=$1 AND lease_id=$2 AND status='running' AND lease_until>now()
		RETURNING id, org_id, owner_user_id, workspace_id, skill, trigger
	`, job.ID, job.LeaseID, []byte(result), message).Scan(
		&run.ID, &run.OrgID, &run.OwnerID, &run.WorkspaceID, &run.Skill, &run.Trigger)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrLeaseLost
	}
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		UPDATE cloud_agent_effects
		SET status='unknown', lease_id=NULL, updated_at=now()
		WHERE run_id=$1 AND status='sending'
	`, job.ID); err != nil {
		return err
	}
	if err := notifyCommittedBriefTx(ctx, tx, run, briefReviewNotice); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Fail requeues a retryable failure or marks the run failed. The attempt budget
// is bounded by the caller's worker configuration.
func (s *SchedulerStore) Fail(
	ctx context.Context, job Job, message string, retry bool,
) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	if retry {
		tag, err := tx.Exec(ctx, `
			UPDATE cloud_agent_runs SET
				status='queued', available_at=now()+interval '5 seconds',
				error_message=$3, lease_id=NULL, lease_until=NULL, updated_at=now()
			WHERE id=$1 AND lease_id=$2 AND status='running' AND lease_until>now()
		`, job.ID, job.LeaseID, message)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrLeaseLost
		}
		return tx.Commit(ctx)
	}

	var run cloudRunIdentity
	err = tx.QueryRow(ctx, `
		UPDATE cloud_agent_runs SET
			status='failed', error_message=$3, finished_at=now(),
			lease_id=NULL, lease_until=NULL, updated_at=now()
		WHERE id=$1 AND lease_id=$2 AND status='running' AND lease_until>now()
		RETURNING id, org_id, owner_user_id, workspace_id, skill, trigger
	`, job.ID, job.LeaseID, message).Scan(
		&run.ID, &run.OrgID, &run.OwnerID, &run.WorkspaceID, &run.Skill, &run.Trigger)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrLeaseLost
	}
	if err != nil {
		return err
	}
	if err := notifyCommittedBriefTx(ctx, tx, run, briefFailedNotice); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
