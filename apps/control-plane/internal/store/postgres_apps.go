package store

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
)

func (p *Postgres) GetAppDetail(ctx context.Context, orgID, appID string) (domain.AppDetail, error) {
	var detail domain.AppDetail
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var installPlan string
		err := tx.QueryRow(ctx, `
			SELECT a.id, a.name, a.version, a.type, a.category, COALESCE(a.icon, ''),
			       a.entry, a.permissions, a.min_core_version, a.distribution,
			       a.tagline, a.summary, a.publisher, a.status,
			       a.plan, a.price_cents, a.trial_days, a.sla, a.highlights, a.steps, a.data_access,
			       COALESCE(i.version, ''), (i.id IS NOT NULL), COALESCE(i.plan, ''), i.trial_ends_at,
			       COALESCE(i.subscription_status, 'none'), COALESCE(i.subscribed_price_cents, 0),
			       i.current_period_end, COALESCE(i.granted_scopes, ARRAY[]::text[]),
			       COALESCE(r.avg, 0), COALESCE(r.cnt, 0)
			FROM apps a
			LEFT JOIN app_installs i
			       ON i.app_id = a.id AND i.org_id = $1 AND i.status = 'installed'
			LEFT JOIN LATERAL (
				SELECT avg(rating)::float8 AS avg, count(*)::int AS cnt
				FROM app_reviews ar
				WHERE ar.org_id = $1 AND ar.app_id = a.id
			) r ON true
			WHERE a.id = $2 AND (a.status = 'published' OR i.id IS NOT NULL)
		`, orgID, appID).Scan(
			&detail.ID,
			&detail.Name,
			&detail.Version,
			&detail.Type,
			&detail.Category,
			&detail.Icon,
			&detail.Entry,
			&detail.Permissions,
			&detail.MinCoreVersion,
			&detail.Distribution,
			&detail.Tagline,
			&detail.Summary,
			&detail.Publisher,
			&detail.Status,
			&detail.Plan,
			&detail.PriceCents,
			&detail.TrialDays,
			&detail.SLA,
			&detail.Highlights,
			&detail.Steps,
			&detail.DataAccess,
			&detail.InstalledVersion,
			&detail.Installed,
			&installPlan,
			&detail.TrialEndsAt,
			&detail.SubscriptionStatus,
			&detail.SubscribedPriceCents,
			&detail.CurrentPeriodEnd,
			&detail.GrantedScopes,
			&detail.RatingAvg,
			&detail.RatingCount,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("load app detail: %w", err)
		}
		detail.Description = detail.Summary
		detail.UpdateAvailable = detail.Installed && versionGreater(detail.Version, detail.InstalledVersion)
		if detail.Installed {
			detail.SubscriptionStatus = domain.EffectiveSubscriptionStatus(
				detail.SubscriptionStatus, detail.CurrentPeriodEnd, time.Now().UTC(),
			)
		}

		rows, err := tx.Query(ctx, `
			SELECT version, changelog, released_at
			FROM app_versions
			WHERE app_id = $1
			ORDER BY released_at DESC, version DESC
		`, appID)
		if err != nil {
			return fmt.Errorf("load app versions: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			var version domain.AppVersion
			if err := rows.Scan(&version.Version, &version.Changelog, &version.ReleasedAt); err != nil {
				return fmt.Errorf("scan app version: %w", err)
			}
			detail.Versions = append(detail.Versions, version)
		}
		if err := rows.Err(); err != nil {
			return err
		}

		reviewRows, err := tx.Query(ctx, `
			SELECT r.id, r.user_id, u.display_name, r.rating, r.comment, r.created_at, r.updated_at
			FROM app_reviews r
			JOIN users u ON u.id = r.user_id
			WHERE r.org_id = $1 AND r.app_id = $2
			ORDER BY r.updated_at DESC
			LIMIT 50
		`, orgID, appID)
		if err != nil {
			return fmt.Errorf("load app reviews: %w", err)
		}
		defer reviewRows.Close()
		for reviewRows.Next() {
			var review domain.AppReview
			if err := reviewRows.Scan(
				&review.ID,
				&review.UserID,
				&review.UserName,
				&review.Rating,
				&review.Comment,
				&review.CreatedAt,
				&review.UpdatedAt,
			); err != nil {
				return fmt.Errorf("scan app review: %w", err)
			}
			detail.Reviews = append(detail.Reviews, review)
		}
		return reviewRows.Err()
	})
	if err != nil {
		return domain.AppDetail{}, err
	}
	return detail, nil
}

func (p *Postgres) CreateAppReview(
	ctx context.Context,
	orgID, userID, appID, traceID string,
	rating int,
	comment string,
) (domain.AppReview, error) {
	if err := domain.ValidateAppReview(rating, comment); err != nil {
		return domain.AppReview{}, fmt.Errorf("%w: %s", ErrValidation, err.Error())
	}

	var result domain.AppReview
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var status string
		err := tx.QueryRow(ctx, `SELECT status FROM apps WHERE id = $1`, appID).Scan(&status)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("load app: %w", err)
		}
		if status != "published" {
			return ErrNotFound
		}

		var userName string
		if err := tx.QueryRow(ctx, `SELECT display_name FROM users WHERE id = $1`, userID).Scan(&userName); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrNotFound
			}
			return fmt.Errorf("load reviewer: %w", err)
		}

		result.UserID = userID
		result.UserName = userName
		err = tx.QueryRow(ctx, `
			INSERT INTO app_reviews (org_id, app_id, user_id, rating, comment)
			VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (org_id, app_id, user_id) DO UPDATE SET
				rating = EXCLUDED.rating,
				comment = EXCLUDED.comment,
				updated_at = now()
			RETURNING id, rating, comment, created_at, updated_at
		`, orgID, appID, userID, rating, comment).Scan(
			&result.ID,
			&result.Rating,
			&result.Comment,
			&result.CreatedAt,
			&result.UpdatedAt,
		)
		if err != nil {
			return fmt.Errorf("upsert app review: %w", err)
		}
		return insertAudit(ctx, tx, orgID, userID, "app.review", "app", appID, "", traceID)
	})
	if err != nil {
		return domain.AppReview{}, err
	}
	return result, nil
}

func (p *Postgres) SubscribeApp(
	ctx context.Context,
	orgID, actorID, appID, traceID string,
) (domain.Install, error) {
	var result domain.Install
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var appStatus string
		var priceCents int
		err := tx.QueryRow(ctx, `
			SELECT status, price_cents FROM apps WHERE id = $1
		`, appID).Scan(&appStatus, &priceCents)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("load app: %w", err)
		}
		if appStatus != "published" || priceCents <= 0 {
			return fmt.Errorf("%w: app is not subscribable", ErrValidation)
		}

		var periodStart, periodEnd *time.Time
		err = tx.QueryRow(ctx, `
			SELECT id, app_id, version, status, granted_scopes, plan, trial_ends_at,
			       subscription_status, subscribed_price_cents, current_period_end, installed_at,
			       current_period_start
			FROM app_installs
			WHERE org_id = $1 AND app_id = $2
			FOR UPDATE
		`, orgID, appID).Scan(
			&result.ID,
			&result.AppID,
			&result.Version,
			&result.Status,
			&result.GrantedScopes,
			&result.Plan,
			&result.TrialEndsAt,
			&result.SubscriptionStatus,
			&result.SubscribedPriceCents,
			&result.CurrentPeriodEnd,
			&result.InstalledAt,
			&periodStart,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("load install: %w", err)
		}
		if result.Status != "installed" {
			return ErrNotFound
		}

		now := time.Now().UTC()
		status := domain.EffectiveSubscriptionStatus(result.SubscriptionStatus, result.CurrentPeriodEnd, now)
		if status == "active" && result.CurrentPeriodEnd != nil && result.CurrentPeriodEnd.After(now) {
			return nil
		}

		start := now
		if result.CurrentPeriodEnd != nil && result.CurrentPeriodEnd.After(now) {
			start = *result.CurrentPeriodEnd
		}
		if err := chargeAppTx(ctx, tx, orgID, appID, priceCents, start); err != nil {
			return err
		}
		ends := start.Add(domain.AppSubscriptionPeriod)
		periodStart, periodEnd = &start, &ends
		result.SubscriptionStatus = "active"
		result.SubscribedPriceCents = priceCents
		result.CurrentPeriodEnd = &ends
		result.Plan = "paid"
		if _, err := tx.Exec(ctx, `
			UPDATE app_installs
			SET plan = 'paid', subscription_status = 'active', subscribed_price_cents = $2,
			    current_period_start = $3, current_period_end = $4
			WHERE id = $1
		`, result.ID, priceCents, periodStart, periodEnd); err != nil {
			return fmt.Errorf("activate subscription: %w", err)
		}
		return insertAudit(ctx, tx, orgID, actorID, "app.subscribe", "app", appID, "", traceID)
	})
	if err != nil {
		return domain.Install{}, err
	}
	result.SubscriptionStatus = domain.EffectiveSubscriptionStatus(
		result.SubscriptionStatus, result.CurrentPeriodEnd, time.Now().UTC(),
	)
	return result, nil
}

func (p *Postgres) CancelAppSubscription(
	ctx context.Context,
	orgID, actorID, appID, traceID string,
) (domain.Install, error) {
	var result domain.Install
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `
			SELECT id, app_id, version, status, granted_scopes, plan, trial_ends_at,
			       subscription_status, subscribed_price_cents, current_period_end, installed_at
			FROM app_installs
			WHERE org_id = $1 AND app_id = $2
			FOR UPDATE
		`, orgID, appID).Scan(
			&result.ID,
			&result.AppID,
			&result.Version,
			&result.Status,
			&result.GrantedScopes,
			&result.Plan,
			&result.TrialEndsAt,
			&result.SubscriptionStatus,
			&result.SubscribedPriceCents,
			&result.CurrentPeriodEnd,
			&result.InstalledAt,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("load install: %w", err)
		}
		if result.Status != "installed" {
			return ErrNotFound
		}
		status := domain.EffectiveSubscriptionStatus(result.SubscriptionStatus, result.CurrentPeriodEnd, time.Now().UTC())
		switch status {
		case "active", "trialing":
			if _, err := tx.Exec(ctx, `
				UPDATE app_installs SET subscription_status = 'canceled' WHERE id = $1
			`, result.ID); err != nil {
				return fmt.Errorf("cancel subscription: %w", err)
			}
			result.SubscriptionStatus = "canceled"
			return insertAudit(ctx, tx, orgID, actorID, "app.subscription.cancel", "app", appID, "", traceID)
		case "canceled":
			return nil
		default:
			return ErrConflict
		}
	})
	if err != nil {
		return domain.Install{}, err
	}
	result.SubscriptionStatus = domain.EffectiveSubscriptionStatus(
		result.SubscriptionStatus, result.CurrentPeriodEnd, time.Now().UTC(),
	)
	return result, nil
}

// RefundAppSubscription 按当前周期剩余时间退款并立即结束订阅。
func (p *Postgres) RefundAppSubscription(
	ctx context.Context,
	orgID, actorID, appID, traceID string,
) (domain.Install, error) {
	var result domain.Install
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var periodStart *time.Time
		err := tx.QueryRow(ctx, `
			SELECT id, app_id, version, status, granted_scopes, plan, trial_ends_at,
			       subscription_status, subscribed_price_cents, current_period_end, installed_at,
			       current_period_start
			FROM app_installs
			WHERE org_id = $1 AND app_id = $2
			FOR UPDATE
		`, orgID, appID).Scan(
			&result.ID,
			&result.AppID,
			&result.Version,
			&result.Status,
			&result.GrantedScopes,
			&result.Plan,
			&result.TrialEndsAt,
			&result.SubscriptionStatus,
			&result.SubscribedPriceCents,
			&result.CurrentPeriodEnd,
			&result.InstalledAt,
			&periodStart,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("load install: %w", err)
		}
		if result.Status != "installed" {
			return ErrNotFound
		}

		now := time.Now().UTC()
		status := domain.EffectiveSubscriptionStatus(result.SubscriptionStatus, result.CurrentPeriodEnd, now)
		if status == "trialing" {
			return fmt.Errorf("%w: trial has no charge to refund", ErrValidation)
		}
		if (status != "active" && status != "canceled") ||
			result.CurrentPeriodEnd == nil || !result.CurrentPeriodEnd.After(now) ||
			result.SubscribedPriceCents <= 0 {
			return ErrConflict
		}

		start := result.CurrentPeriodEnd.Add(-domain.AppSubscriptionPeriod)
		if periodStart != nil {
			start = *periodStart
		}
		refund := domain.AppRefundMicros(result.SubscribedPriceCents, start, *result.CurrentPeriodEnd, now)
		if refund > 0 {
			if _, err := tx.Exec(ctx, `
				INSERT INTO wallets (org_id) VALUES ($1) ON CONFLICT (org_id) DO NOTHING
			`, orgID); err != nil {
				return fmt.Errorf("ensure wallet: %w", err)
			}
			wallet, err := scanWallet(tx.QueryRow(ctx, `
				UPDATE wallets
				SET balance_micros = balance_micros + $2, updated_at = now()
				WHERE org_id = $1
				RETURNING org_id, currency, balance_micros, reserved_micros, updated_at
			`, orgID, refund))
			if err != nil {
				return fmt.Errorf("refund wallet: %w", err)
			}
			if err := insertLedgerTx(ctx, tx, ledgerRecord{
				OrgID:        orgID,
				RequestID:    "app-refund:" + result.ID + ":" + fmt.Sprint(result.CurrentPeriodEnd.Unix()),
				EntryType:    "refund",
				AmountMicros: refund,
				Wallet:       wallet,
				AppID:        appID,
			}); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `
			UPDATE app_installs
			SET subscription_status = 'expired', current_period_end = $2
			WHERE id = $1
		`, result.ID, now); err != nil {
			return fmt.Errorf("end refunded subscription: %w", err)
		}
		result.SubscriptionStatus = "expired"
		result.CurrentPeriodEnd = &now
		return insertAudit(ctx, tx, orgID, actorID, "app.subscription.refund", "app", appID, "", traceID)
	})
	if err != nil {
		return domain.Install{}, err
	}
	return result, nil
}

// chargeAppTx 在安装事务内扣减钱包并写入应用订阅账本。
func chargeAppTx(
	ctx context.Context,
	tx pgx.Tx,
	orgID, appID string,
	priceCents int,
	periodStart time.Time,
) error {
	amount := domain.AppMonthlyMicros(priceCents)
	if amount <= 0 {
		return fmt.Errorf("%w: invalid app price", ErrValidation)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO wallets (org_id) VALUES ($1) ON CONFLICT (org_id) DO NOTHING
	`, orgID); err != nil {
		return fmt.Errorf("ensure wallet: %w", err)
	}
	wallet, err := scanWallet(tx.QueryRow(ctx, `
		UPDATE wallets
		SET balance_micros = balance_micros - $2, updated_at = now()
		WHERE org_id = $1 AND balance_micros - reserved_micros >= $2
		RETURNING org_id, currency, balance_micros, reserved_micros, updated_at
	`, orgID, amount))
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrInsufficientBalance
	}
	if err != nil {
		return fmt.Errorf("charge wallet: %w", err)
	}
	return insertLedgerTx(ctx, tx, ledgerRecord{
		OrgID:        orgID,
		RequestID:    "app-sub:" + appID + ":" + fmt.Sprint(periodStart.Unix()),
		EntryType:    "charge",
		AmountMicros: -amount,
		Wallet:       wallet,
		AppID:        appID,
	})
}

func (p *Postgres) UpgradeApp(
	ctx context.Context,
	orgID, actorID, appID, traceID string,
	scopes []string,
) (domain.Install, error) {
	var result domain.Install
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var latestVersion, appPlan, appStatus string
		var appPermissions []string
		err := tx.QueryRow(ctx, `
			SELECT version, permissions, plan, status FROM apps WHERE id = $1
		`, appID).Scan(&latestVersion, &appPermissions, &appPlan, &appStatus)
		if errors.Is(err, pgx.ErrNoRows) || appStatus != "published" {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("load app: %w", err)
		}

		var installedVersion, installStatus string
		err = tx.QueryRow(ctx, `
			SELECT id, version, status, granted_scopes, installed_at, plan,
			       subscription_status, subscribed_price_cents, current_period_end
			FROM app_installs
			WHERE org_id = $1 AND app_id = $2
			FOR UPDATE
		`, orgID, appID).Scan(
			&result.ID,
			&installedVersion,
			&installStatus,
			&result.GrantedScopes,
			&result.InstalledAt,
			&result.Plan,
			&result.SubscriptionStatus,
			&result.SubscribedPriceCents,
			&result.CurrentPeriodEnd,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("load install: %w", err)
		}
		if installStatus != "installed" {
			return ErrNotFound
		}
		if !versionGreater(latestVersion, installedVersion) {
			return ErrConflict
		}

		granted := uniqueSorted(scopes)
		if len(granted) == 0 {
			granted = append([]string(nil), result.GrantedScopes...)
		}
		if !isSubset(granted, appPermissions) {
			return fmt.Errorf("%w: scopes exceed app permissions", ErrValidation)
		}

		err = tx.QueryRow(ctx, `
			UPDATE app_installs
			SET version = $1, granted_scopes = $2, plan = $3
			WHERE id = $4
			RETURNING app_id, version, status, granted_scopes, plan, trial_ends_at, installed_at
		`, latestVersion, granted, appPlan, result.ID).Scan(
			&result.AppID,
			&result.Version,
			&result.Status,
			&result.GrantedScopes,
			&result.Plan,
			&result.TrialEndsAt,
			&result.InstalledAt,
		)
		if err != nil {
			return fmt.Errorf("upgrade install: %w", err)
		}
		return insertAudit(ctx, tx, orgID, actorID, "app.upgrade", "app", appID, "", traceID)
	})
	if err != nil {
		return domain.Install{}, err
	}
	return result, nil
}

func (p *Postgres) ListPlatformApps(ctx context.Context) ([]domain.App, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT id, name, version, type, category, COALESCE(icon, ''), entry, permissions,
		       tagline, summary, publisher, status, plan, price_cents, trial_days, sla
		FROM apps
		ORDER BY category, name
	`)
	if err != nil {
		return nil, fmt.Errorf("list platform apps: %w", err)
	}
	defer rows.Close()

	apps := make([]domain.App, 0)
	for rows.Next() {
		var app domain.App
		if err := rows.Scan(
			&app.ID,
			&app.Name,
			&app.Version,
			&app.Type,
			&app.Category,
			&app.Icon,
			&app.Entry,
			&app.Permissions,
			&app.Tagline,
			&app.Summary,
			&app.Publisher,
			&app.Status,
			&app.Plan,
			&app.PriceCents,
			&app.TrialDays,
			&app.SLA,
		); err != nil {
			return nil, fmt.Errorf("scan platform app: %w", err)
		}
		apps = append(apps, app)
	}
	return apps, rows.Err()
}

func (p *Postgres) SetAppStatus(
	ctx context.Context,
	orgID, actorID, appID, status, traceID string,
) (domain.App, error) {
	if err := domain.ValidateAppStatus(status); err != nil {
		return domain.App{}, fmt.Errorf("%w: %s", ErrValidation, err.Error())
	}

	var app domain.App
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `
			UPDATE apps SET status = $2, updated_at = now()
			WHERE id = $1
			RETURNING id, name, version, type, category, COALESCE(icon, ''), entry, permissions,
			          tagline, summary, publisher, status, plan, price_cents, trial_days, sla
		`, appID, status).Scan(
			&app.ID,
			&app.Name,
			&app.Version,
			&app.Type,
			&app.Category,
			&app.Icon,
			&app.Entry,
			&app.Permissions,
			&app.Tagline,
			&app.Summary,
			&app.Publisher,
			&app.Status,
			&app.Plan,
			&app.PriceCents,
			&app.TrialDays,
			&app.SLA,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("update app status: %w", err)
		}
		return insertAudit(ctx, tx, orgID, actorID, "app.status", "app", appID, status, traceID)
	})
	if err != nil {
		return domain.App{}, err
	}
	return app, nil
}
