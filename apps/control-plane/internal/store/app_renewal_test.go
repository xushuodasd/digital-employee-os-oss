package store

import (
	"context"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/jackc/pgx/v5/pgxpool"
)

// setupRenewalPool 准备跨租户续费测试库；批处理需要表所有者连接以绕过 RLS。
func setupRenewalPool(t *testing.T) (context.Context, *pgxpool.Pool) {
	t.Helper()
	ctx := context.Background()
	pool := testdb.Owner(t)
	if err := db.Migrate(ctx, pool); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		TRUNCATE billing_budget_holds, billing_budgets, billing_ledger, billing_reservations, wallets,
		 decks, approval_events, approval_steps, approval_requests, approval_policies,
		 app_grants, app_installs, app_reviews, idempotency_keys, audit_log
		RESTART IDENTITY CASCADE
	`); err != nil {
		t.Fatalf("clean test tables: %v", err)
	}
	return ctx, pool
}

func TestPostgresAppRenewal(t *testing.T) {
	ctx, pool := setupRenewalPool(t)
	now := time.Now().UTC()

	var copilotPrice, governancePrice int
	if err := pool.QueryRow(ctx, `SELECT price_cents FROM apps WHERE id = 'copilot'`).Scan(&copilotPrice); err != nil {
		t.Fatalf("load copilot price: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT price_cents FROM apps WHERE id = 'ai-governance'`).Scan(&governancePrice); err != nil {
		t.Fatalf("load governance price: %v", err)
	}
	if copilotPrice <= 0 || governancePrice <= 0 {
		t.Fatalf("seed prices must be positive: copilot=%d governance=%d", copilotPrice, governancePrice)
	}

	const initialBalance = 100_000_000 // ¥100
	if _, err := pool.Exec(ctx, `
		INSERT INTO wallets (org_id, balance_micros) VALUES ($1, $2)
	`, testOrgID, initialBalance); err != nil {
		t.Fatalf("seed wallet: %v", err)
	}

	copilotEnd := now.Add(-2 * time.Hour)
	governanceEnd := now.Add(-1 * time.Hour)
	insertInstall := func(appID string, priceCents int, periodEnd time.Time) {
		t.Helper()
		if _, err := pool.Exec(ctx, `
			INSERT INTO app_installs (
				org_id, app_id, version, status, granted_scopes, installed_by, plan,
				subscription_status, subscribed_price_cents, current_period_start, current_period_end
			) VALUES ($1, $2, '1.0.0', 'installed', '{}', $3, 'paid', 'active', $4, $5, $6)
		`, testOrgID, appID, testUserID, priceCents, periodEnd.Add(-domain.AppSubscriptionPeriod), periodEnd); err != nil {
			t.Fatalf("seed install %s: %v", appID, err)
		}
	}
	insertInstall("copilot", copilotPrice, copilotEnd)
	insertInstall("ai-governance", governancePrice, governanceEnd)

	runner := NewAppRenewalRunner(pool)
	report, err := runner.Run(ctx, now, 10)
	if err != nil {
		t.Fatalf("run renewal: %v", err)
	}
	if report.Scanned != 2 || report.Renewed != 1 || report.Expired != 1 {
		t.Fatalf("report = %+v, want scanned=2 renewed=1 expired=1", report)
	}

	var copilotStatus string
	var copilotPeriodEnd time.Time
	if err := pool.QueryRow(ctx, `
		SELECT subscription_status, current_period_end FROM app_installs
		WHERE org_id = $1 AND app_id = 'copilot'
	`, testOrgID).Scan(&copilotStatus, &copilotPeriodEnd); err != nil {
		t.Fatalf("load renewed install: %v", err)
	}
	if copilotStatus != "active" {
		t.Fatalf("copilot status = %s, want active", copilotStatus)
	}
	wantEnd := copilotEnd.Add(domain.AppSubscriptionPeriod)
	if diff := copilotPeriodEnd.Sub(wantEnd); diff < -time.Second || diff > time.Second {
		t.Fatalf("copilot period end = %s, want ~%s", copilotPeriodEnd, wantEnd)
	}

	var governanceStatus string
	if err := pool.QueryRow(ctx, `
		SELECT subscription_status FROM app_installs
		WHERE org_id = $1 AND app_id = 'ai-governance'
	`, testOrgID).Scan(&governanceStatus); err != nil {
		t.Fatalf("load expired install: %v", err)
	}
	if governanceStatus != "expired" {
		t.Fatalf("governance status = %s, want expired", governanceStatus)
	}

	var balance int64
	if err := pool.QueryRow(ctx, `SELECT balance_micros FROM wallets WHERE org_id = $1`, testOrgID).Scan(&balance); err != nil {
		t.Fatalf("load wallet: %v", err)
	}
	wantBalance := int64(initialBalance - domain.AppMonthlyMicros(copilotPrice))
	if balance != wantBalance {
		t.Fatalf("wallet balance = %d, want %d", balance, wantBalance)
	}

	var ledgerCount int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM billing_ledger
		WHERE org_id = $1 AND app_id = 'copilot' AND entry_type = 'charge'
		  AND request_id LIKE 'app-renew:%'
	`, testOrgID).Scan(&ledgerCount); err != nil {
		t.Fatalf("count ledger: %v", err)
	}
	if ledgerCount != 1 {
		t.Fatalf("renewal ledger rows = %d, want 1", ledgerCount)
	}

	var renewAudits, expireAudits int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FILTER (WHERE action = 'app.subscription.renew'),
		       count(*) FILTER (WHERE action = 'app.subscription.expire')
		FROM audit_log WHERE org_id = $1
	`, testOrgID).Scan(&renewAudits, &expireAudits); err != nil {
		t.Fatalf("count audits: %v", err)
	}
	if renewAudits != 1 || expireAudits != 1 {
		t.Fatalf("audits renew=%d expire=%d, want 1/1", renewAudits, expireAudits)
	}

	// 再次运行：续费后的周期未到期、余额不足的订阅已过期，均不应重复扣费或重复审计。
	report, err = runner.Run(ctx, now, 10)
	if err != nil {
		t.Fatalf("second run: %v", err)
	}
	if report.Scanned != 0 || report.Renewed != 0 || report.Expired != 0 {
		t.Fatalf("second report = %+v, want all zero", report)
	}
	var afterBalance int64
	if err := pool.QueryRow(ctx, `SELECT balance_micros FROM wallets WHERE org_id = $1`, testOrgID).Scan(&afterBalance); err != nil {
		t.Fatalf("reload wallet: %v", err)
	}
	if afterBalance != balance {
		t.Fatalf("wallet changed on idempotent run: %d -> %d", balance, afterBalance)
	}

	// 试用到期不扣费，直接标记为 expired。
	if _, err := pool.Exec(ctx, `
		INSERT INTO app_installs (
			org_id, app_id, version, status, granted_scopes, installed_by, plan,
			subscription_status, subscribed_price_cents, current_period_start, current_period_end, trial_ends_at
		) VALUES ($1, 'deck', '1.0.0', 'installed', '{}', $2, 'trial', 'trialing', 0, $3, $4, $4)
	`, testOrgID, testUserID, now.Add(-14*24*time.Hour), now.Add(-time.Hour)); err != nil {
		t.Fatalf("seed trialing install: %v", err)
	}
	report, err = runner.Run(ctx, now, 10)
	if err != nil {
		t.Fatalf("trial run: %v", err)
	}
	if report.Scanned != 1 || report.Renewed != 0 || report.Expired != 1 {
		t.Fatalf("trial report = %+v, want scanned=1 expired=1", report)
	}
	var trialStatus string
	if err := pool.QueryRow(ctx, `
		SELECT subscription_status FROM app_installs WHERE org_id = $1 AND app_id = 'deck'
	`, testOrgID).Scan(&trialStatus); err != nil {
		t.Fatalf("load trial install: %v", err)
	}
	if trialStatus != "expired" {
		t.Fatalf("trial status = %s, want expired", trialStatus)
	}
	var finalBalance int64
	if err := pool.QueryRow(ctx, `SELECT balance_micros FROM wallets WHERE org_id = $1`, testOrgID).Scan(&finalBalance); err != nil {
		t.Fatalf("reload wallet after trial: %v", err)
	}
	if finalBalance != balance {
		t.Fatalf("trial expiry changed wallet: %d -> %d", balance, finalBalance)
	}
}
