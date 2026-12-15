package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// AppRenewalOutcome 描述单个订阅在批处理中的处理结果。
type AppRenewalOutcome struct {
	InstallID    string     `json:"installId"`
	OrgID        string     `json:"orgId"`
	AppID        string     `json:"appId"`
	Result       string     `json:"result"`
	Reason       string     `json:"reason,omitempty"`
	AmountMicros int64      `json:"amountMicros,omitempty"`
	PeriodEnd    *time.Time `json:"periodEnd,omitempty"`
}

// AppRenewalReport 汇总一次自动续费批处理的统计与明细。
type AppRenewalReport struct {
	Scanned int                 `json:"scanned"`
	Renewed int                 `json:"renewed"`
	Expired int                 `json:"expired"`
	Items   []AppRenewalOutcome `json:"items"`
}

// AppRenewalRunner 跨租户处理到期订阅：有余额的自动续费一个周期，余额不足或试用到期标记为 expired。
// 需要以表所有者连接运行，跨租户批处理不受 RLS 租户上下文限制。
type AppRenewalRunner struct {
	pool *pgxpool.Pool
}

func NewAppRenewalRunner(pool *pgxpool.Pool) *AppRenewalRunner {
	return &AppRenewalRunner{pool: pool}
}

type dueInstall struct {
	id     string
	orgID  string
	appID  string
	status string
}

// Run 处理到期订阅，now 用于测试注入固定时间，limit 限制单次处理条数。
func (r *AppRenewalRunner) Run(ctx context.Context, now time.Time, limit int) (AppRenewalReport, error) {
	if limit <= 0 {
		limit = 100
	}
	report := AppRenewalReport{Items: []AppRenewalOutcome{}}

	rows, err := r.pool.Query(ctx, `
		SELECT id, org_id, app_id, subscription_status
		FROM app_installs
		WHERE status = 'installed'
		  AND subscription_status IN ('trialing', 'active')
		  AND current_period_end IS NOT NULL
		  AND current_period_end <= $1
		ORDER BY current_period_end ASC, id ASC
		LIMIT $2
	`, now, limit)
	if err != nil {
		return report, fmt.Errorf("list due subscriptions: %w", err)
	}
	due := make([]dueInstall, 0, limit)
	for rows.Next() {
		var item dueInstall
		if err := rows.Scan(&item.id, &item.orgID, &item.appID, &item.status); err != nil {
			rows.Close()
			return report, fmt.Errorf("scan due subscription: %w", err)
		}
		due = append(due, item)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return report, fmt.Errorf("iterate due subscriptions: %w", err)
	}

	report.Scanned = len(due)
	var failures []error
	for _, item := range due {
		outcome, err := r.renewOne(ctx, item, now)
		if err != nil {
			failures = append(failures, fmt.Errorf("install %s: %w", item.id, err))
			continue
		}
		switch outcome.Result {
		case "renewed":
			report.Renewed++
		case "expired":
			report.Expired++
		}
		report.Items = append(report.Items, outcome)
	}
	if len(failures) > 0 {
		return report, errors.Join(failures...)
	}
	return report, nil
}

func (r *AppRenewalRunner) renewOne(
	ctx context.Context,
	item dueInstall,
	now time.Time,
) (AppRenewalOutcome, error) {
	outcome := AppRenewalOutcome{
		InstallID: item.id,
		OrgID:     item.orgID,
		AppID:     item.appID,
	}

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return outcome, fmt.Errorf("begin: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var status, subscriptionStatus string
	var priceCents int
	var periodEnd *time.Time
	err = tx.QueryRow(ctx, `
		SELECT status, subscription_status, subscribed_price_cents, current_period_end
		FROM app_installs
		WHERE id = $1
		FOR UPDATE
	`, item.id).Scan(&status, &subscriptionStatus, &priceCents, &periodEnd)
	if errors.Is(err, pgx.ErrNoRows) {
		outcome.Result = "skipped"
		outcome.Reason = "not_found"
		return outcome, nil
	}
	if err != nil {
		return outcome, fmt.Errorf("load install: %w", err)
	}
	// 并发批处理或人工续订可能已处理，锁内重新确认。
	if status != "installed" ||
		(subscriptionStatus != "active" && subscriptionStatus != "trialing") ||
		periodEnd == nil || periodEnd.After(now) {
		outcome.Result = "skipped"
		outcome.Reason = "not_due"
		return outcome, nil
	}

	if subscriptionStatus != "active" || priceCents <= 0 {
		if err := expireInstall(ctx, tx, item, "no_paid_plan"); err != nil {
			return outcome, err
		}
		outcome.Result = "expired"
		outcome.Reason = "no_paid_plan"
		return outcome, tx.Commit(ctx)
	}

	amount := domain.AppMonthlyMicros(priceCents)
	wallet, err := scanWallet(tx.QueryRow(ctx, `
		UPDATE wallets
		SET balance_micros = balance_micros - $2, updated_at = now()
		WHERE org_id = $1 AND balance_micros - reserved_micros >= $2
		RETURNING org_id, currency, balance_micros, reserved_micros, updated_at
	`, item.orgID, amount))
	if errors.Is(err, pgx.ErrNoRows) {
		if err := expireInstall(ctx, tx, item, "insufficient_balance"); err != nil {
			return outcome, err
		}
		outcome.Result = "expired"
		outcome.Reason = "insufficient_balance"
		return outcome, tx.Commit(ctx)
	}
	if err != nil {
		return outcome, fmt.Errorf("charge wallet: %w", err)
	}

	// 续费周期从原到期时间顺延；若任务长时间未运行，则从当前时间重新起算，避免购买已过去的周期。
	newStart := *periodEnd
	if !newStart.After(now.Add(-domain.AppSubscriptionPeriod)) {
		newStart = now
	}
	newEnd := newStart.Add(domain.AppSubscriptionPeriod)
	if err := insertLedgerTx(ctx, tx, ledgerRecord{
		OrgID:        item.orgID,
		RequestID:    "app-renew:" + item.id + ":" + fmt.Sprint(periodEnd.Unix()),
		EntryType:    "charge",
		AmountMicros: -amount,
		Wallet:       wallet,
		AppID:        item.appID,
	}); err != nil {
		return outcome, err
	}
	if _, err := tx.Exec(ctx, `
		UPDATE app_installs
		SET subscription_status = 'active', subscribed_price_cents = $2,
		    current_period_start = $3, current_period_end = $4
		WHERE id = $1
	`, item.id, priceCents, newStart, newEnd); err != nil {
		return outcome, fmt.Errorf("extend subscription: %w", err)
	}
	if err := insertAudit(ctx, tx, item.orgID, "", "app.subscription.renew",
		"app", item.appID, "", "renewal:"+item.id); err != nil {
		return outcome, err
	}

	outcome.Result = "renewed"
	outcome.AmountMicros = amount
	outcome.PeriodEnd = &newEnd
	return outcome, tx.Commit(ctx)
}

func expireInstall(
	ctx context.Context,
	tx pgx.Tx,
	item dueInstall,
	reason string,
) error {
	if _, err := tx.Exec(ctx, `
		UPDATE app_installs SET subscription_status = 'expired' WHERE id = $1
	`, item.id); err != nil {
		return fmt.Errorf("expire subscription: %w", err)
	}
	return insertAudit(ctx, tx, item.orgID, "", "app.subscription.expire",
		"app", item.appID, reason, "renewal:"+item.id)
}
