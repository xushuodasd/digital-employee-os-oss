package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const maxTopUpMicros = 1_000_000_000_000 // ¥1,000,000 in micros

type ledgerRecord struct {
	OrgID              string
	RequestID          string
	EntryType          string
	AmountMicros       int64
	Wallet             domain.Wallet
	Model              string
	AppID              string
	AgentID            string
	RunID              string
	Upstream           string
	UpstreamModel      string
	UpstreamRequestID  string
	UpstreamCostMicros int64
	UpstreamCostKnown  bool
	PromptTokens       int
	CompletionTokens   int
	QiyaoSettlement    *domain.QiyaoSettlement
}

func insertLedgerTx(ctx context.Context, tx pgx.Tx, record ledgerRecord) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO billing_ledger (
			org_id, request_id, entry_type, amount_micros,
			balance_after_micros, reserved_after_micros, currency, model,
			app_id, agent_id, run_id, upstream, upstream_model, upstream_request_id,
			upstream_cost_micros, upstream_cost_known, prompt_tokens, completion_tokens, qiyao_settlement
		)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
	`, record.OrgID, record.RequestID, record.EntryType, record.AmountMicros,
		record.Wallet.BalanceMicros, record.Wallet.ReservedMicros, record.Wallet.Currency,
		record.Model, record.AppID, record.AgentID, record.RunID,
		record.Upstream, record.UpstreamModel, record.UpstreamRequestID,
		record.UpstreamCostMicros, record.UpstreamCostKnown,
		record.PromptTokens, record.CompletionTokens, record.QiyaoSettlement)
	if err != nil {
		return fmt.Errorf("insert ledger: %w", err)
	}
	return nil
}

func scanWallet(row pgx.Row) (domain.Wallet, error) {
	var wallet domain.Wallet
	if err := row.Scan(
		&wallet.OrgID,
		&wallet.Currency,
		&wallet.BalanceMicros,
		&wallet.ReservedMicros,
		&wallet.UpdatedAt,
	); err != nil {
		return domain.Wallet{}, err
	}
	wallet.AvailableMicros = wallet.BalanceMicros - wallet.ReservedMicros
	return wallet, nil
}

func getWalletTx(ctx context.Context, tx pgx.Tx, orgID string) (domain.Wallet, error) {
	wallet, err := scanWallet(tx.QueryRow(ctx, `
		SELECT org_id, currency, balance_micros, reserved_micros, updated_at
		FROM wallets
		WHERE org_id = $1
	`, orgID))
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.Wallet{}, ErrNotFound
	}
	if err != nil {
		return domain.Wallet{}, fmt.Errorf("load wallet: %w", err)
	}
	return wallet, nil
}

func addWalletCreditTx(ctx context.Context, tx pgx.Tx, orgID string, amount int64) (domain.Wallet, error) {
	return scanWallet(tx.QueryRow(ctx, `
		INSERT INTO wallets (org_id, currency, balance_micros)
		VALUES ($1, 'CNY', $2)
		ON CONFLICT (org_id) DO UPDATE
		SET balance_micros = wallets.balance_micros + EXCLUDED.balance_micros,
		    updated_at = now()
		RETURNING org_id, currency, balance_micros, reserved_micros, updated_at
	`, orgID, amount))
}

const reservationColumns = `id, org_id, request_id, model, app_id, agent_id, run_id,
	currency, reserved_micros, settled_micros, status, created_at, updated_at`

func scanReservation(row pgx.Row) (domain.Reservation, error) {
	var reservation domain.Reservation
	err := row.Scan(
		&reservation.ID,
		&reservation.OrgID,
		&reservation.RequestID,
		&reservation.Model,
		&reservation.AppID,
		&reservation.AgentID,
		&reservation.RunID,
		&reservation.Currency,
		&reservation.ReservedMicros,
		&reservation.SettledMicros,
		&reservation.Status,
		&reservation.CreatedAt,
		&reservation.UpdatedAt,
	)
	if err != nil {
		return domain.Reservation{}, err
	}
	return reservation, nil
}

func loadReservationTx(ctx context.Context, tx pgx.Tx, orgID, requestID string, lock bool) (domain.Reservation, error) {
	query := `SELECT ` + reservationColumns + ` FROM billing_reservations WHERE org_id = $1 AND request_id = $2`
	if lock {
		query += ` FOR UPDATE`
	}
	reservation, err := scanReservation(tx.QueryRow(ctx, query, orgID, requestID))
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.Reservation{}, ErrNotFound
	}
	if err != nil {
		return domain.Reservation{}, fmt.Errorf("load reservation: %w", err)
	}
	return reservation, nil
}

func budgetSpentTx(ctx context.Context, tx pgx.Tx, orgID, scope, scopeID string) (int64, error) {
	query := `
		SELECT COALESCE(SUM(-amount_micros), 0)
		FROM billing_ledger
		WHERE org_id = $1 AND entry_type = 'charge'
		  AND created_at >= date_trunc('month', now())
	`
	args := []any{orgID}
	switch scope {
	case "model":
		query += ` AND model = $2`
		args = append(args, scopeID)
	case "app":
		query += ` AND app_id = $2`
		args = append(args, scopeID)
	case "tenant":
	default:
		return 0, fmt.Errorf("%w: unsupported budget scope %q", ErrValidation, scope)
	}
	var spent int64
	if err := tx.QueryRow(ctx, query, args...).Scan(&spent); err != nil {
		return 0, fmt.Errorf("sum budget spend: %w", err)
	}
	return spent, nil
}

type lockedBudget struct {
	ID       string
	Scope    string
	ScopeID  string
	Limit    int64
	Reserved int64
}

// holdBudgetsTx locks all matching budgets in primary-key order, then checks
// month spend + in-flight holds + this request. Wallet rows are always locked
// before budget rows, so reserve/settle/release share one lock order.
func holdBudgetsTx(
	ctx context.Context,
	tx pgx.Tx,
	orgID, requestID, model, appID string,
	amountMicros int64,
) error {
	if amountMicros <= 0 {
		return nil
	}
	rows, err := tx.Query(ctx, `
		SELECT id, scope, scope_id, limit_micros, reserved_micros
		FROM billing_budgets
		WHERE org_id = $1 AND period = 'monthly'
		  AND (scope = 'tenant'
		       OR (scope = 'model' AND scope_id = $2)
		       OR (scope = 'app' AND scope_id = $3))
		ORDER BY id
		FOR UPDATE
	`, orgID, model, appID)
	if err != nil {
		return fmt.Errorf("lock budgets: %w", err)
	}
	budgets := make([]lockedBudget, 0, 3)
	for rows.Next() {
		var budget lockedBudget
		if err := rows.Scan(&budget.ID, &budget.Scope, &budget.ScopeID, &budget.Limit, &budget.Reserved); err != nil {
			rows.Close()
			return fmt.Errorf("scan budget: %w", err)
		}
		budgets = append(budgets, budget)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate budgets: %w", err)
	}

	for _, budget := range budgets {
		spent, err := budgetSpentTx(ctx, tx, orgID, budget.Scope, budget.ScopeID)
		if err != nil {
			return err
		}
		if spent+budget.Reserved+amountMicros > budget.Limit {
			return fmt.Errorf("%w: %s budget %q", ErrBudgetExceeded, budget.Scope, budget.ScopeID)
		}
		commandTag, err := tx.Exec(ctx, `
			INSERT INTO billing_budget_holds (budget_id, org_id, request_id, amount_micros)
			VALUES ($1, $2, $3, $4)
			ON CONFLICT (budget_id, request_id) DO NOTHING
		`, budget.ID, orgID, requestID, amountMicros)
		if err != nil {
			return fmt.Errorf("hold budget: %w", err)
		}
		if commandTag.RowsAffected() == 1 {
			if _, err := tx.Exec(ctx, `
				UPDATE billing_budgets
				SET reserved_micros = reserved_micros + $2, updated_at = now()
				WHERE id = $1
			`, budget.ID, amountMicros); err != nil {
				return fmt.Errorf("reserve budget: %w", err)
			}
		}
	}
	return nil
}

func releaseBudgetHoldsTx(ctx context.Context, tx pgx.Tx, orgID, requestID string) error {
	rows, err := tx.Query(ctx, `
		SELECT budget_id, amount_micros
		FROM billing_budget_holds
		WHERE org_id = $1 AND request_id = $2
		ORDER BY budget_id
		FOR UPDATE
	`, orgID, requestID)
	if err != nil {
		return fmt.Errorf("lock budget holds: %w", err)
	}
	type hold struct {
		budgetID string
		amount   int64
	}
	holds := make([]hold, 0, 3)
	for rows.Next() {
		var item hold
		if err := rows.Scan(&item.budgetID, &item.amount); err != nil {
			rows.Close()
			return fmt.Errorf("scan budget hold: %w", err)
		}
		holds = append(holds, item)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate budget holds: %w", err)
	}

	for _, item := range holds {
		commandTag, err := tx.Exec(ctx, `
			UPDATE billing_budgets
			SET reserved_micros = reserved_micros - $2, updated_at = now()
			WHERE id = $1 AND reserved_micros >= $2
		`, item.budgetID, item.amount)
		if err != nil {
			return fmt.Errorf("release budget hold: %w", err)
		}
		if commandTag.RowsAffected() == 0 {
			return fmt.Errorf("%w: budget hold mismatch", ErrConflict)
		}
		if _, err := tx.Exec(ctx, `
			DELETE FROM billing_budget_holds WHERE budget_id = $1 AND request_id = $2
		`, item.budgetID, requestID); err != nil {
			return fmt.Errorf("delete budget hold: %w", err)
		}
	}
	return nil
}

func (p *Postgres) GetWallet(ctx context.Context, orgID string) (domain.Wallet, error) {
	var wallet domain.Wallet
	readWallet := func(tx pgx.Tx) error {
		var err error
		wallet, err = getWalletTx(ctx, tx, orgID)
		return err
	}
	if err := db.WithTenant(ctx, p.pool, orgID, readWallet); err != nil {
		return domain.Wallet{}, err
	}
	if wallet.ReservedMicros > 0 {
		recovered, err := p.recoverTenantBillingHolds(ctx, orgID)
		if err != nil {
			return domain.Wallet{}, err
		}
		if recovered > 0 {
			if err := db.WithTenant(ctx, p.pool, orgID, readWallet); err != nil {
				return domain.Wallet{}, err
			}
		}
	}
	return wallet, nil
}

func (p *Postgres) ListLedger(ctx context.Context, orgID string, limit, offset int) ([]domain.LedgerEntry, error) {
	limit, offset, err := normalizeLedgerPage(limit, offset)
	if err != nil {
		return nil, err
	}
	entries := make([]domain.LedgerEntry, 0, limit)
	err = db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id, request_id, entry_type, amount_micros,
			       balance_after_micros, reserved_after_micros, currency, model,
			       app_id, agent_id, run_id, upstream, upstream_model, upstream_request_id,
			       upstream_cost_micros, upstream_cost_known, prompt_tokens, completion_tokens, created_at,
			       qiyao_settlement
			FROM billing_ledger
			WHERE org_id = $1
			ORDER BY created_at DESC, id DESC
			LIMIT $2 OFFSET $3
		`, orgID, limit, offset)
		if err != nil {
			return fmt.Errorf("list ledger: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var entry domain.LedgerEntry
			if err := rows.Scan(
				&entry.ID,
				&entry.RequestID,
				&entry.EntryType,
				&entry.AmountMicros,
				&entry.BalanceAfterMicros,
				&entry.ReservedAfterMicros,
				&entry.Currency,
				&entry.Model,
				&entry.AppID,
				&entry.AgentID,
				&entry.RunID,
				&entry.Upstream,
				&entry.UpstreamModel,
				&entry.UpstreamRequestID,
				&entry.UpstreamCostMicros,
				&entry.UpstreamCostKnown,
				&entry.PromptTokens,
				&entry.CompletionTokens,
				&entry.CreatedAt,
				&entry.QiyaoSettlement,
			); err != nil {
				return fmt.Errorf("scan ledger: %w", err)
			}
			entries = append(entries, entry)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return entries, nil
}

func (p *Postgres) TopUp(
	ctx context.Context,
	orgID, actorID, traceID, idempotencyKey, requestHash string,
	amountMicros int64,
) (domain.Wallet, bool, error) {
	if strings.TrimSpace(idempotencyKey) == "" {
		return domain.Wallet{}, false, fmt.Errorf("%w: idempotency key is required", ErrValidation)
	}
	if amountMicros <= 0 || amountMicros > maxTopUpMicros {
		return domain.Wallet{}, false, fmt.Errorf("%w: amountMicros must be between 1 and %d", ErrValidation, maxTopUpMicros)
	}
	if requestHash == "" {
		requestHash = "-"
	}

	var result domain.Wallet
	replayed := false
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if err := lockPilot(ctx, tx, orgID); err != nil {
			return err
		}
		if _, err := loadPilotTx(ctx, tx, orgID); err == nil {
			return ErrPilotWallet
		} else if !errors.Is(err, ErrNotFound) {
			return err
		}
		var existingHash string
		var existingStatus int
		var existingBody []byte
		err := tx.QueryRow(ctx, `
			SELECT request_hash, status, response
			FROM idempotency_keys
			WHERE org_id = $1 AND actor_id = $2 AND key = $3
		`, orgID, actorID, idempotencyKey).Scan(&existingHash, &existingStatus, &existingBody)
		if err == nil {
			if existingHash != requestHash {
				return ErrIdempotencyConflict
			}
			if existingStatus != http.StatusOK {
				return fmt.Errorf("unexpected idempotent status %d", existingStatus)
			}
			if err := json.Unmarshal(existingBody, &result); err != nil {
				return fmt.Errorf("decode idempotent wallet: %w", err)
			}
			replayed = true
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("check idempotency: %w", err)
		}

		wallet, err := addWalletCreditTx(ctx, tx, orgID, amountMicros)
		if err != nil {
			return fmt.Errorf("credit wallet: %w", err)
		}
		if err := insertLedgerTx(ctx, tx, ledgerRecord{
			OrgID: orgID, RequestID: idempotencyKey, EntryType: "recharge",
			AmountMicros: amountMicros, Wallet: wallet,
		}); err != nil {
			return err
		}
		if err := insertAudit(ctx, tx, orgID, actorID, "billing.topup", "wallet", orgID, requestHash, traceID); err != nil {
			return err
		}

		body, err := json.Marshal(wallet)
		if err != nil {
			return fmt.Errorf("encode wallet: %w", err)
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO idempotency_keys (org_id, actor_id, key, request_hash, status, response)
			VALUES ($1, $2, $3, $4, $5, $6::jsonb)
		`, orgID, actorID, idempotencyKey, requestHash, http.StatusOK, string(body)); err != nil {
			return fmt.Errorf("store idempotency: %w", err)
		}
		result = wallet
		return nil
	})
	if err != nil {
		return domain.Wallet{}, false, err
	}
	return result, replayed, nil
}

func (p *Postgres) Reserve(ctx context.Context, input domain.ReservationInput) (domain.Reservation, error) {
	if err := validateReservationInput(input); err != nil {
		return domain.Reservation{}, err
	}
	reservation, err := p.reserve(ctx, input)
	if !errors.Is(err, ErrInsufficientBalance) && !errors.Is(err, ErrBudgetExceeded) {
		return reservation, err
	}
	recovered, recoveryErr := p.recoverTenantBillingHolds(ctx, input.OrgID)
	if recoveryErr != nil {
		return domain.Reservation{}, recoveryErr
	}
	if recovered == 0 {
		return reservation, err
	}
	return p.reserve(ctx, input)
}

func (p *Postgres) reserve(ctx context.Context, input domain.ReservationInput) (domain.Reservation, error) {
	var result domain.Reservation
	err := db.WithTenant(ctx, p.pool, input.OrgID, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
			INSERT INTO wallets (org_id) VALUES ($1) ON CONFLICT (org_id) DO NOTHING
		`, input.OrgID); err != nil {
			return fmt.Errorf("ensure wallet: %w", err)
		}
		wallet, err := getWalletTx(ctx, tx, input.OrgID)
		if err != nil {
			return err
		}
		currency := input.Currency
		if currency == "" {
			currency = wallet.Currency
		}
		if currency != wallet.Currency {
			return fmt.Errorf("%w: currency %q does not match wallet %q", ErrValidation, currency, wallet.Currency)
		}

		inserted, err := scanReservation(tx.QueryRow(ctx, `
			INSERT INTO billing_reservations (
				org_id, request_id, model, app_id, agent_id, run_id, currency, reserved_micros
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
			ON CONFLICT (org_id, request_id) DO NOTHING
			RETURNING `+reservationColumns,
			input.OrgID, input.RequestID, input.Model, input.AppID, input.AgentID,
			input.RunID, currency, input.AmountMicros))
		if err == nil {
			if input.AmountMicros > 0 {
				commandTag, err := tx.Exec(ctx, `
					UPDATE wallets
					SET reserved_micros = reserved_micros + $2, updated_at = now()
					WHERE org_id = $1 AND balance_micros - reserved_micros >= $2
				`, input.OrgID, input.AmountMicros)
				if err != nil {
					return fmt.Errorf("hold funds: %w", err)
				}
				if commandTag.RowsAffected() == 0 {
					var available int64
					if err := tx.QueryRow(ctx, `
						SELECT balance_micros - reserved_micros FROM wallets WHERE org_id = $1
					`, input.OrgID).Scan(&available); err != nil {
						return fmt.Errorf("read available balance: %w", err)
					}
					return fmt.Errorf("%w: available %d, required %d", ErrInsufficientBalance, available, input.AmountMicros)
				}
			}
			if err := holdBudgetsTx(
				ctx, tx, input.OrgID, input.RequestID, input.Model, input.AppID, input.AmountMicros,
			); err != nil {
				return err
			}
			wallet, err = getWalletTx(ctx, tx, input.OrgID)
			if err != nil {
				return err
			}
			if err := insertLedgerTx(ctx, tx, ledgerRecord{
				OrgID: input.OrgID, RequestID: input.RequestID, EntryType: "reserve",
				Wallet: wallet, Model: input.Model, AppID: input.AppID,
				AgentID: input.AgentID, RunID: input.RunID,
			}); err != nil {
				return err
			}
			result = inserted
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("insert reservation: %w", err)
		}

		existing, err := loadReservationTx(ctx, tx, input.OrgID, input.RequestID, true)
		if err != nil {
			return err
		}
		if existing.Model != input.Model || existing.Currency != currency ||
			existing.ReservedMicros != input.AmountMicros {
			return ErrIdempotencyConflict
		}
		existing.Replayed = true
		result = existing
		return nil
	})
	if err != nil {
		return domain.Reservation{}, err
	}
	return result, nil
}

func (p *Postgres) Settle(ctx context.Context, input domain.SettlementInput) (domain.Reservation, error) {
	if input.ActualMicros < 0 {
		return domain.Reservation{}, fmt.Errorf("%w: actualMicros must be >= 0", ErrValidation)
	}

	var result domain.Reservation
	err := db.WithTenant(ctx, p.pool, input.OrgID, func(tx pgx.Tx) error {
		reservation, err := loadReservationTx(ctx, tx, input.OrgID, input.RequestID, true)
		if err != nil {
			return err
		}
		switch reservation.Status {
		case "settled":
			result = reservation
			return nil
		case "released":
			return fmt.Errorf("%w: reservation %s already released", ErrConflict, input.RequestID)
		}

		commandTag, err := tx.Exec(ctx, `
			UPDATE wallets
			SET balance_micros = balance_micros - $2,
			    reserved_micros = reserved_micros - $3,
			    updated_at = now()
			WHERE org_id = $1 AND reserved_micros >= $3 AND balance_micros >= $2
		`, input.OrgID, input.ActualMicros, reservation.ReservedMicros)
		if err != nil {
			return fmt.Errorf("settle wallet: %w", err)
		}
		if commandTag.RowsAffected() == 0 {
			return fmt.Errorf("%w: cannot settle %d micros", ErrInsufficientBalance, input.ActualMicros)
		}
		wallet, err := getWalletTx(ctx, tx, input.OrgID)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			UPDATE billing_reservations
			SET status = 'settled', settled_micros = $3, updated_at = now()
			WHERE org_id = $1 AND request_id = $2
		`, input.OrgID, input.RequestID, input.ActualMicros); err != nil {
			return fmt.Errorf("mark settled: %w", err)
		}
		if err := insertLedgerTx(ctx, tx, ledgerRecord{
			OrgID: input.OrgID, RequestID: input.RequestID, EntryType: "charge",
			AmountMicros: -input.ActualMicros, Wallet: wallet,
			Model: reservation.Model, AppID: reservation.AppID,
			AgentID: reservation.AgentID, RunID: reservation.RunID,
			Upstream: input.Upstream, UpstreamModel: input.UpstreamModel,
			UpstreamRequestID:  input.UpstreamRequestID,
			UpstreamCostMicros: input.UpstreamCostMicros,
			UpstreamCostKnown:  input.UpstreamCostKnown,
			PromptTokens:       input.PromptTokens, CompletionTokens: input.CompletionTokens,
			QiyaoSettlement: input.QiyaoSettlement,
		}); err != nil {
			return err
		}
		if err := releaseBudgetHoldsTx(ctx, tx, input.OrgID, input.RequestID); err != nil {
			return err
		}
		result = reservation
		result.Status = "settled"
		result.SettledMicros = input.ActualMicros
		result.UpdatedAt = time.Now().UTC()
		return nil
	})
	if err != nil {
		return domain.Reservation{}, err
	}
	return result, nil
}

func (p *Postgres) Release(ctx context.Context, orgID, requestID string) (domain.Reservation, error) {
	var result domain.Reservation
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		reservation, err := loadReservationTx(ctx, tx, orgID, requestID, true)
		if err != nil {
			return err
		}
		switch reservation.Status {
		case "released":
			result = reservation
			return nil
		case "settled":
			return fmt.Errorf("%w: reservation %s already settled", ErrConflict, requestID)
		}
		result, err = releaseBillingReservationTx(ctx, tx, reservation)
		return err
	})
	if err != nil {
		return domain.Reservation{}, err
	}
	return result, nil
}

// releaseBillingReservationTx requires a held reservation locked by this transaction.
func releaseBillingReservationTx(ctx context.Context, tx pgx.Tx, reservation domain.Reservation) (domain.Reservation, error) {
	orgID, requestID := reservation.OrgID, reservation.RequestID
	commandTag, err := tx.Exec(ctx, `
		UPDATE wallets
		SET reserved_micros = reserved_micros - $2, updated_at = now()
		WHERE org_id = $1 AND reserved_micros >= $2
	`, orgID, reservation.ReservedMicros)
	if err != nil {
		return domain.Reservation{}, fmt.Errorf("release hold: %w", err)
	}
	if commandTag.RowsAffected() == 0 {
		return domain.Reservation{}, fmt.Errorf("%w: reservation hold mismatch", ErrConflict)
	}
	wallet, err := getWalletTx(ctx, tx, orgID)
	if err != nil {
		return domain.Reservation{}, err
	}
	if _, err := tx.Exec(ctx, `
		UPDATE billing_reservations
		SET status = 'released', updated_at = now()
		WHERE org_id = $1 AND request_id = $2
	`, orgID, requestID); err != nil {
		return domain.Reservation{}, fmt.Errorf("mark released: %w", err)
	}
	if err := insertLedgerTx(ctx, tx, ledgerRecord{
		OrgID: orgID, RequestID: requestID, EntryType: "release",
		Wallet: wallet, Model: reservation.Model, AppID: reservation.AppID,
		AgentID: reservation.AgentID, RunID: reservation.RunID,
	}); err != nil {
		return domain.Reservation{}, err
	}
	if err := releaseBudgetHoldsTx(ctx, tx, orgID, requestID); err != nil {
		return domain.Reservation{}, err
	}
	reservation.Status = "released"
	reservation.UpdatedAt = time.Now().UTC()
	return reservation, nil
}

func (p *Postgres) ListBudgets(ctx context.Context, orgID string) ([]domain.Budget, error) {
	budgets := make([]domain.Budget, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		budgets, err = listBudgetsTx(ctx, tx, orgID)
		return err
	})
	if err != nil {
		return nil, err
	}
	return budgets, nil
}

func listBudgetsTx(ctx context.Context, tx pgx.Tx, orgID string) ([]domain.Budget, error) {
	rows, err := tx.Query(ctx, `
		SELECT b.id, b.org_id, b.scope, b.scope_id, b.period, b.currency,
		       b.limit_micros, b.reserved_micros, b.created_at, b.updated_at,
		       COALESCE((
		           SELECT SUM(-l.amount_micros)
		           FROM billing_ledger l
		           WHERE l.org_id = b.org_id
		             AND l.entry_type = 'charge'
		             AND l.created_at >= date_trunc('month', now())
		             AND (b.scope = 'tenant'
		                  OR (b.scope = 'model' AND l.model = b.scope_id)
		                  OR (b.scope = 'app' AND l.app_id = b.scope_id))
		       ), 0) AS spent_micros
		FROM billing_budgets b
		WHERE b.org_id = $1
		ORDER BY CASE b.scope WHEN 'tenant' THEN 0 WHEN 'app' THEN 1 ELSE 2 END, b.scope_id
	`, orgID)
	if err != nil {
		return nil, fmt.Errorf("list budgets: %w", err)
	}
	defer rows.Close()

	budgets := make([]domain.Budget, 0)
	for rows.Next() {
		var budget domain.Budget
		if err := rows.Scan(
			&budget.ID,
			&budget.OrgID,
			&budget.Scope,
			&budget.ScopeID,
			&budget.Period,
			&budget.Currency,
			&budget.LimitMicros,
			&budget.ReservedMicros,
			&budget.CreatedAt,
			&budget.UpdatedAt,
			&budget.SpentMicros,
		); err != nil {
			return nil, fmt.Errorf("scan budget: %w", err)
		}
		budget.AvailableMicros = budget.LimitMicros - budget.SpentMicros - budget.ReservedMicros
		budgets = append(budgets, budget)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate budgets: %w", err)
	}
	return budgets, nil
}

func (p *Postgres) UpsertBudget(
	ctx context.Context,
	orgID, actorID, traceID string,
	input domain.BudgetInput,
) (domain.Budget, error) {
	scope, scopeID, err := normalizeBudgetInput(input)
	if err != nil {
		return domain.Budget{}, err
	}

	var result domain.Budget
	err = db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var existingID string
		var reserved int64
		err := tx.QueryRow(ctx, `
			SELECT id, reserved_micros
			FROM billing_budgets
			WHERE org_id = $1 AND scope = $2 AND scope_id = $3 AND period = 'monthly'
			FOR UPDATE
		`, orgID, scope, scopeID).Scan(&existingID, &reserved)
		spent, spentErr := budgetSpentTx(ctx, tx, orgID, scope, scopeID)
		if spentErr != nil {
			return spentErr
		}
		switch {
		case err == nil:
			if spent+reserved > input.LimitMicros {
				return fmt.Errorf("%w: limit is below current spend plus holds", ErrValidation)
			}
			if err := tx.QueryRow(ctx, `
				UPDATE billing_budgets
				SET limit_micros = $2, updated_at = now()
				WHERE id = $1
				RETURNING id, org_id, scope, scope_id, period, currency,
				          limit_micros, reserved_micros, created_at, updated_at
			`, existingID, input.LimitMicros).Scan(
				&result.ID, &result.OrgID, &result.Scope, &result.ScopeID,
				&result.Period, &result.Currency, &result.LimitMicros,
				&result.ReservedMicros, &result.CreatedAt, &result.UpdatedAt,
			); err != nil {
				return fmt.Errorf("update budget: %w", err)
			}
		case errors.Is(err, pgx.ErrNoRows):
			if err := tx.QueryRow(ctx, `
				INSERT INTO billing_budgets (org_id, scope, scope_id, limit_micros)
				VALUES ($1, $2, $3, $4)
				RETURNING id, org_id, scope, scope_id, period, currency,
				          limit_micros, reserved_micros, created_at, updated_at
			`, orgID, scope, scopeID, input.LimitMicros).Scan(
				&result.ID, &result.OrgID, &result.Scope, &result.ScopeID,
				&result.Period, &result.Currency, &result.LimitMicros,
				&result.ReservedMicros, &result.CreatedAt, &result.UpdatedAt,
			); err != nil {
				return fmt.Errorf("insert budget: %w", err)
			}
		default:
			return fmt.Errorf("check budget: %w", err)
		}
		result.SpentMicros = spent
		result.AvailableMicros = result.LimitMicros - spent - result.ReservedMicros
		return insertAudit(ctx, tx, orgID, actorID, "billing.budget.upsert", "budget", result.ID, "", traceID)
	})
	if err != nil {
		return domain.Budget{}, err
	}
	return result, nil
}

func (p *Postgres) DeleteBudget(ctx context.Context, orgID, budgetID, actorID, traceID string) error {
	if _, err := uuid.Parse(budgetID); err != nil {
		return ErrNotFound
	}
	return db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var reserved int64
		err := tx.QueryRow(ctx, `
			SELECT reserved_micros FROM billing_budgets WHERE id = $1 FOR UPDATE
		`, budgetID).Scan(&reserved)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("load budget: %w", err)
		}
		if reserved > 0 {
			return fmt.Errorf("%w: budget still has %d micros on hold", ErrConflict, reserved)
		}
		if _, err := tx.Exec(ctx, `DELETE FROM billing_budgets WHERE id = $1`, budgetID); err != nil {
			return fmt.Errorf("delete budget: %w", err)
		}
		return insertAudit(ctx, tx, orgID, actorID, "billing.budget.delete", "budget", budgetID, "", traceID)
	})
}

func (p *Postgres) BillingSummary(ctx context.Context, orgID string, days int) (domain.BillingSummary, error) {
	days = normalizeSummaryDays(days)
	summary := domain.BillingSummary{
		Budgets: []domain.Budget{},
		ByModel: []domain.BillingBreakdown{},
		ByApp:   []domain.BillingBreakdown{},
		ByAgent: []domain.BillingBreakdown{},
		ByRun:   []domain.BillingBreakdown{},
		Daily:   []domain.BillingDaily{},
	}
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		wallet, err := getWalletTx(ctx, tx, orgID)
		if err != nil {
			return err
		}
		summary.Currency = wallet.Currency
		summary.Wallet = wallet

		budgets, err := listBudgetsTx(ctx, tx, orgID)
		if err != nil {
			return err
		}
		summary.Budgets = budgets

		if err := tx.QueryRow(ctx, `
			SELECT
			  COALESCE(SUM(-amount_micros) FILTER (WHERE created_at >= date_trunc('day', now())), 0),
			  COALESCE(SUM(prompt_tokens) FILTER (WHERE created_at >= date_trunc('day', now())), 0),
			  COALESCE(SUM(completion_tokens) FILTER (WHERE created_at >= date_trunc('day', now())), 0),
			  COUNT(*) FILTER (WHERE created_at >= date_trunc('day', now())),
			  COALESCE(SUM(-amount_micros), 0),
			  COALESCE(SUM(prompt_tokens), 0),
			  COALESCE(SUM(completion_tokens), 0),
			  COUNT(*),
			  COALESCE(SUM(-amount_micros) FILTER (WHERE upstream_cost_known), 0),
			  COALESCE(SUM(upstream_cost_micros) FILTER (WHERE upstream_cost_known), 0),
			  COALESCE(BOOL_OR(qiyao_settlement IS NOT NULL), false)
			FROM billing_ledger
			WHERE org_id = $1 AND entry_type = 'charge'
			  AND created_at >= date_trunc('month', now())
		`, orgID).Scan(
			&summary.Today.SpendMicros,
			&summary.Today.PromptTokens,
			&summary.Today.CompletionTokens,
			&summary.Today.Requests,
			&summary.Month.SpendMicros,
			&summary.Month.PromptTokens,
			&summary.Month.CompletionTokens,
			&summary.Month.Requests,
			&summary.CostedSpendMicros,
			&summary.UpstreamCostMicros,
			&summary.IncludesQiyaoSettlement,
		); err != nil {
			return fmt.Errorf("summarize totals: %w", err)
		}
		summary.MarginMicros = summary.CostedSpendMicros - summary.UpstreamCostMicros
		if summary.CostedSpendMicros > 0 {
			summary.MarginPercent = math.Round(
				float64(summary.MarginMicros)/float64(summary.CostedSpendMicros)*1000,
			) / 10
		}

		byModel, err := breakdownTx(ctx, tx, orgID, "model", days)
		if err != nil {
			return err
		}
		summary.ByModel = byModel
		byApp, err := breakdownTx(ctx, tx, orgID, "app", days)
		if err != nil {
			return err
		}
		summary.ByApp = byApp
		byAgent, err := breakdownTx(ctx, tx, orgID, "agent", days)
		if err != nil {
			return err
		}
		summary.ByAgent = byAgent
		byRun, err := breakdownTx(ctx, tx, orgID, "run", days)
		if err != nil {
			return err
		}
		summary.ByRun = byRun

		daily, err := dailyTx(ctx, tx, orgID, days)
		if err != nil {
			return err
		}
		summary.Daily = daily
		return nil
	})
	if err != nil {
		return domain.BillingSummary{}, err
	}
	return summary, nil
}

func (p *Postgres) UpstreamUsage(
	ctx context.Context,
	orgID string,
	from, to time.Time,
	includeOfficialCosts bool,
) ([]domain.UpstreamUsage, error) {
	items := make([]domain.UpstreamUsage, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT upstream, upstream_model,
			       COUNT(*),
			       COALESCE(SUM(prompt_tokens), 0),
			       COALESCE(SUM(completion_tokens), 0),
			       COALESCE(SUM(upstream_cost_micros), 0),
			       COALESCE(SUM(-amount_micros), 0)
			FROM billing_ledger
			WHERE org_id = $1 AND entry_type = 'charge'
			  AND created_at >= $2 AND created_at < $3
			  AND ($4 OR qiyao_settlement IS NULL)
			GROUP BY upstream, upstream_model
			ORDER BY upstream, upstream_model
		`, orgID, from, to, includeOfficialCosts)
		if err != nil {
			return fmt.Errorf("upstream usage: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var item domain.UpstreamUsage
			if err := rows.Scan(
				&item.Upstream,
				&item.UpstreamModel,
				&item.Requests,
				&item.PromptTokens,
				&item.CompletionTokens,
				&item.UpstreamCostMicros,
				&item.CustomerCostMicros,
			); err != nil {
				return fmt.Errorf("scan upstream usage: %w", err)
			}
			items = append(items, item)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return items, nil
}

func breakdownTx(ctx context.Context, tx pgx.Tx, orgID, dimension string, days int) ([]domain.BillingBreakdown, error) {
	column := "model"
	switch dimension {
	case "app":
		column = "app_id"
	case "agent":
		column = "agent_id"
	case "run":
		column = "run_id"
	}
	rows, err := tx.Query(ctx, `
		SELECT `+column+` AS key,
		       COALESCE(SUM(-amount_micros), 0),
		       COALESCE(SUM(prompt_tokens), 0),
		       COALESCE(SUM(completion_tokens), 0),
		       COUNT(*)
		FROM billing_ledger
		WHERE org_id = $1 AND entry_type = 'charge'
		  AND created_at >= date_trunc('day', now()) - ($2 - 1) * interval '1 day'
		GROUP BY `+column+`
		ORDER BY SUM(-amount_micros) DESC, key
		LIMIT 10
	`, orgID, days)
	if err != nil {
		return nil, fmt.Errorf("breakdown by %s: %w", dimension, err)
	}
	defer rows.Close()

	items := make([]domain.BillingBreakdown, 0)
	for rows.Next() {
		var item domain.BillingBreakdown
		if err := rows.Scan(
			&item.Key, &item.SpendMicros, &item.PromptTokens, &item.CompletionTokens, &item.Requests,
		); err != nil {
			return nil, fmt.Errorf("scan breakdown: %w", err)
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate breakdown: %w", err)
	}
	return items, nil
}

func dailyTx(ctx context.Context, tx pgx.Tx, orgID string, days int) ([]domain.BillingDaily, error) {
	rows, err := tx.Query(ctx, `
		SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
		       COALESCE(SUM(-amount_micros), 0),
		       COALESCE(SUM(prompt_tokens), 0),
		       COALESCE(SUM(completion_tokens), 0),
		       COUNT(*)
		FROM billing_ledger
		WHERE org_id = $1 AND entry_type = 'charge'
		  AND created_at >= date_trunc('day', now()) - ($2 - 1) * interval '1 day'
		GROUP BY 1
		ORDER BY 1
	`, orgID, days)
	if err != nil {
		return nil, fmt.Errorf("daily spend: %w", err)
	}
	defer rows.Close()

	byDay := make(map[string]domain.BillingDaily, days)
	for rows.Next() {
		var item domain.BillingDaily
		if err := rows.Scan(
			&item.Date, &item.SpendMicros, &item.PromptTokens, &item.CompletionTokens, &item.Requests,
		); err != nil {
			return nil, fmt.Errorf("scan daily: %w", err)
		}
		byDay[item.Date] = item
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate daily: %w", err)
	}

	today := time.Now().UTC().Truncate(24 * time.Hour)
	daily := make([]domain.BillingDaily, 0, days)
	for offset := days - 1; offset >= 0; offset-- {
		date := today.AddDate(0, 0, -offset).Format("2006-01-02")
		if item, ok := byDay[date]; ok {
			daily = append(daily, item)
			continue
		}
		daily = append(daily, domain.BillingDaily{Date: date})
	}
	return daily, nil
}

func validateReservationInput(input domain.ReservationInput) error {
	if strings.TrimSpace(input.OrgID) == "" || strings.TrimSpace(input.RequestID) == "" ||
		strings.TrimSpace(input.Model) == "" {
		return fmt.Errorf("%w: orgId, requestId and model are required", ErrValidation)
	}
	if input.AmountMicros < 0 || input.AmountMicros > maxTopUpMicros {
		return fmt.Errorf("%w: amountMicros must be between 0 and %d", ErrValidation, maxTopUpMicros)
	}
	return nil
}

func normalizeBudgetInput(input domain.BudgetInput) (string, string, error) {
	scope := strings.TrimSpace(input.Scope)
	scopeID := strings.TrimSpace(input.ScopeID)
	switch scope {
	case "tenant":
		scopeID = ""
	case "model", "app":
		if scopeID == "" {
			return "", "", fmt.Errorf("%w: scopeId is required for %s budgets", ErrValidation, scope)
		}
		if len(scopeID) > 200 {
			return "", "", fmt.Errorf("%w: scopeId is too long", ErrValidation)
		}
	default:
		return "", "", fmt.Errorf("%w: scope must be tenant, model or app", ErrValidation)
	}
	if input.LimitMicros <= 0 || input.LimitMicros > maxTopUpMicros {
		return "", "", fmt.Errorf("%w: limitMicros must be between 1 and %d", ErrValidation, maxTopUpMicros)
	}
	return scope, scopeID, nil
}

func normalizeSummaryDays(days int) int {
	if days <= 0 {
		return 7
	}
	if days > 30 {
		return 30
	}
	return days
}

func normalizeLedgerPage(limit, offset int) (int, int, error) {
	if limit <= 0 {
		limit = 50
	}
	if limit > 200 {
		return 0, 0, fmt.Errorf("%w: limit must be between 1 and 200", ErrValidation)
	}
	if offset < 0 {
		return 0, 0, fmt.Errorf("%w: offset must be non-negative", ErrValidation)
	}
	return limit, offset, nil
}
