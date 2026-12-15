package queue

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
)

// Guard journals named external effects. The key is derived from the run ID and
// an effect ID chosen by the executor (for example "email:user@example.test"),
// so an automatic retry can never send the same effect twice: only a pending
// effect can be claimed, and failed (like unknown) is a terminal replay.
//
// Claim returns acquired=true only when the caller may perform the effect. If
// acquired is false, the returned status is authoritative: sending/unknown mean
// the outcome is already in flight or uncertain, sent means it completed, and
// failed means the effect will not be retried automatically.
type Guard struct {
	store *SchedulerStore
}

func NewGuard(store *SchedulerStore) *Guard {
	return &Guard{store: store}
}

func (g *Guard) Claim(ctx context.Context, job Job, effectID string) (EffectStatus, bool, error) {
	return g.store.ClaimEffect(ctx, job, effectID)
}

func (g *Guard) Complete(
	ctx context.Context, job Job, effectID string, status EffectStatus, detail string,
) error {
	return g.store.CompleteEffect(ctx, job, effectID, status, detail)
}

func (g *Guard) Lookup(ctx context.Context, runID, effectID string) (EffectStatus, error) {
	return g.store.LookupEffect(ctx, runID, effectID)
}

// ClaimEffect atomically checks the active lease and transitions a pending
// effect to sending. failed is terminal: it returns acquired=false with the
// current status so an uncertain or failed send is never replayed
// automatically. sending/sent/unknown are also returned without acquisition.
func (s *SchedulerStore) ClaimEffect(
	ctx context.Context, job Job, effectID string,
) (EffectStatus, bool, error) {
	effectID, err := normalizeEffectID(effectID)
	if err != nil {
		return "", false, err
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", false, err
	}
	defer tx.Rollback(ctx)

	// Lock the run first so two claimers for the same run serialize.
	var runStatus string
	err = tx.QueryRow(ctx, `
		SELECT status FROM cloud_agent_runs
		WHERE id=$1 AND lease_id=$2 AND status='running' AND lease_until>now()
		FOR UPDATE
	`, job.ID, job.LeaseID).Scan(&runStatus)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, ErrLeaseLost
	}
	if err != nil {
		return "", false, err
	}

	var current string
	err = tx.QueryRow(ctx, `
		SELECT status FROM cloud_agent_effects
		WHERE run_id=$1 AND effect_id=$2
		FOR UPDATE
	`, job.ID, effectID).Scan(&current)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		if _, err := tx.Exec(ctx, `
			INSERT INTO cloud_agent_effects(
				org_id, run_id, workspace_id, effect_id, idempotency_key, status, lease_id
			) VALUES($1,$2,$3,$4,$5,'sending',$6)
		`, job.OrgID, job.ID, job.WorkspaceID, effectID, EffectKey(job.ID, effectID), job.LeaseID); err != nil {
			return "", false, err
		}
		return EffectSending, true, tx.Commit(ctx)
	case err != nil:
		return "", false, err
	}

	switch EffectStatus(current) {
	case EffectPending:
		tag, err := tx.Exec(ctx, `
			UPDATE cloud_agent_effects
			SET status='sending', lease_id=$3, detail='', updated_at=now()
			WHERE run_id=$1 AND effect_id=$2
		`, job.ID, effectID, job.LeaseID)
		if err != nil {
			return "", false, err
		}
		if tag.RowsAffected() == 0 {
			return "", false, ErrLeaseLost
		}
		return EffectSending, true, tx.Commit(ctx)
	default:
		// failed/sending/sent/unknown: never send twice automatically.
		if err := tx.Commit(ctx); err != nil {
			return "", false, err
		}
		return EffectStatus(current), false, nil
	}
}

// CompleteEffect records the final receipt for an effect claimed by this lease.
// sent/failed/unknown are the only accepted outcomes.
func (s *SchedulerStore) CompleteEffect(
	ctx context.Context, job Job, effectID string, status EffectStatus, detail string,
) error {
	effectID, err := normalizeEffectID(effectID)
	if err != nil {
		return err
	}
	switch status {
	case EffectSent, EffectFailed, EffectUnknown:
	default:
		return invalid("effect status must be sent, failed or unknown")
	}
	detail = truncateRunes(detail, 1024)

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	// Lock the run before the effect. ClaimEffect, CancelRun and reap use the
	// same order, so completing a receipt can never deadlock with a concurrent
	// cancel or lease recovery, and a cancel that observes a sending effect
	// always commits before this completion can observe it.
	var runStatus string
	err = tx.QueryRow(ctx, `
		SELECT status FROM cloud_agent_runs WHERE id=$1 FOR UPDATE
	`, job.ID).Scan(&runStatus)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrLeaseLost
	}
	if err != nil {
		return err
	}

	tag, err := tx.Exec(ctx, `
		UPDATE cloud_agent_effects
		SET status=$3, detail=$4, lease_id=NULL, updated_at=now()
		WHERE run_id=$1 AND effect_id=$2 AND status='sending' AND lease_id=$5
	`, job.ID, effectID, string(status), detail, job.LeaseID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		var current string
		err := tx.QueryRow(ctx, `
			SELECT status FROM cloud_agent_effects WHERE run_id=$1 AND effect_id=$2
		`, job.ID, effectID).Scan(&current)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrLeaseLost
		}
		if err != nil {
			return err
		}
		if EffectStatus(current) == status {
			return tx.Commit(ctx)
		}
		return ErrLeaseLost
	}
	if runStatus == StatusRunning {
		if _, err := tx.Exec(ctx, `
			UPDATE cloud_agent_runs SET delivery_status=$2, updated_at=now()
			WHERE id=$1 AND status='running'
		`, job.ID, string(status)); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func (s *SchedulerStore) LookupEffect(ctx context.Context, runID, effectID string) (EffectStatus, error) {
	effectID, err := normalizeEffectID(effectID)
	if err != nil {
		return "", err
	}
	var status string
	err = s.pool.QueryRow(ctx, `
		SELECT status FROM cloud_agent_effects WHERE run_id=$1 AND effect_id=$2
	`, runID, effectID).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	return EffectStatus(status), nil
}
