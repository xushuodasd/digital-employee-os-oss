package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/jackc/pgx/v5"
)

func TestPostgresBillingRecoversExpiredHolds(t *testing.T) {
	st, appPool, ctx := setupPostgres(t)
	if _, _, err := st.TopUp(ctx, testOrgID, testUserID, "topup", "recover-topup", "topup", 10_000); err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpsertBudget(ctx, testOrgID, testUserID, "budget", domain.BudgetInput{Scope: "tenant", LimitMicros: 8100}); err != nil {
		t.Fatal(err)
	}

	hold := func(orgID, requestID string, amount int64) {
		t.Helper()
		reservation, err := st.Reserve(ctx, domain.ReservationInput{
			OrgID: orgID, RequestID: requestID, Model: "example",
			AppID: "bookkeeping", AgentID: "agent", RunID: "run", AmountMicros: amount,
		})
		if err != nil || reservation.Status != "held" {
			t.Fatalf("reserve %s: status %s, %v", requestID, reservation.Status, err)
		}
	}
	advance := func(orgID, requestID string) {
		t.Helper()
		if err := db.WithTenant(ctx, appPool, orgID, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE billing_reservations SET created_at = now() - interval '31 minutes'
				WHERE org_id = $1 AND request_id = $2`, orgID, requestID)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	assertStatus := func(orgID, requestID, want string) {
		t.Helper()
		err := db.WithTenant(ctx, appPool, orgID, func(tx pgx.Tx) error {
			row, err := loadReservationTx(ctx, tx, orgID, requestID, false)
			if err == nil && row.Status != want {
				t.Fatalf("reservation %s status %q, want %q", requestID, row.Status, want)
			}
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	hold(testOrgID, "older", 7000)
	hold(testOrgID, "fresh", 400)
	hold(testOtherOrg, "older", 0)
	advance(testOtherOrg, "older")
	advance(testOrgID, "older")

	for range 2 {
		wallet, err := st.GetWallet(ctx, testOrgID)
		if err != nil || wallet.BalanceMicros != 10_000 || wallet.ReservedMicros != 400 {
			t.Fatalf("wallet after recovery: %+v, error %v", wallet, err)
		}
	}
	assertStatus(testOrgID, "older", "released")
	assertStatus(testOrgID, "fresh", "held")
	assertStatus(testOtherOrg, "older", "held")
	budgets, err := st.ListBudgets(ctx, testOrgID)
	if err != nil || len(budgets) != 1 || budgets[0].ReservedMicros != 400 {
		t.Fatalf("budget after recovery: %+v, error %v", budgets, err)
	}
	ledger, err := st.ListLedger(ctx, testOrgID, 20, 0)
	if err != nil {
		t.Fatal(err)
	}
	count := 0
	for _, entry := range ledger {
		if entry.EntryType == "release" && entry.RequestID == "older" {
			count++
			if entry.AppID != "bookkeeping" || entry.AgentID != "agent" || entry.RunID != "run" {
				t.Fatalf("lost release attribution: %+v", entry)
			}
		}
	}
	if count != 1 {
		t.Fatalf("release ledger count %d, want one", count)
	}
	if _, err := st.Settle(ctx, domain.SettlementInput{OrgID: testOrgID, RequestID: "older", ActualMicros: 1}); !errors.Is(err, ErrConflict) {
		t.Fatalf("settlement after release returned %v", err)
	}

	hold(testOrgID, "orphaned-again", 7000)
	advance(testOrgID, "orphaned-again")
	hold(testOrgID, "next-request", 7000) // Reserve recovers once if the old hold prevents the new reserve.
	assertStatus(testOrgID, "orphaned-again", "released")
	assertStatus(testOrgID, "next-request", "held")

	hold(testOtherOrg, "another-orphan", 0)
	advance(testOtherOrg, "another-orphan")
	schedulerPool := testdb.Owner(t)

	// Hold the same row lock that settlement acquires. A scheduler sweep
	// must skip it and continue to other stale holds.
	err = db.WithTenant(ctx, appPool, testOtherOrg, func(tx pgx.Tx) error {
		if _, err := loadReservationTx(ctx, tx, testOtherOrg, "older", true); err != nil {
			return err
		}
		sweepCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		count, err := st.RecoverStaleBillingHolds(sweepCtx, schedulerPool)
		if err != nil || count != 1 {
			t.Fatalf("scheduler recovered %d while one row locked, error %v", count, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	assertStatus(testOtherOrg, "another-orphan", "released")
	assertStatus(testOtherOrg, "older", "held")
	assertStatus(testOrgID, "fresh", "held")
	if _, err := st.Settle(ctx, domain.SettlementInput{OrgID: testOtherOrg, RequestID: "older"}); err != nil {
		t.Fatal(err)
	}
	if count, err := st.RecoverStaleBillingHolds(ctx, schedulerPool); err != nil || count != 0 {
		t.Fatalf("second scheduler run recovered %d, error %v", count, err)
	}
	assertStatus(testOtherOrg, "older", "settled")
}
