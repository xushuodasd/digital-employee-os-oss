package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Postgres struct {
	pool *pgxpool.Pool
}

func NewPostgres(pool *pgxpool.Pool) *Postgres {
	return &Postgres{pool: pool}
}

func (p *Postgres) Ping(ctx context.Context) error {
	return p.pool.Ping(ctx)
}

func (p *Postgres) LoginLookup(ctx context.Context, email string) (domain.LoginUser, error) {
	var user domain.LoginUser
	var rolesValidUntil *time.Time
	err := p.pool.QueryRow(ctx, `
		SELECT user_id, org_id, email, display_name, password_hash, roles,
		       role_permissions, department, data_scope, roles_valid_until
		FROM auth_login_lookup($1)
	`, email).Scan(
		&user.ID,
		&user.OrgID,
		&user.Email,
		&user.DisplayName,
		&user.PasswordHash,
		&user.Roles,
		&user.RolePermissions,
		&user.Department,
		&user.DataScope,
		&rolesValidUntil,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.LoginUser{}, ErrNotFound
	}
	if err != nil {
		return domain.LoginUser{}, fmt.Errorf("login lookup: %w", err)
	}
	user.Status = "active"
	user.RolesValidUntil = rolesValidUntil
	return user, nil
}

func (p *Postgres) GetUser(ctx context.Context, orgID, userID string) (domain.User, error) {
	var user domain.User
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var err error
		user, err = readUserTx(ctx, tx, userID)
		return err
	})
	if err != nil {
		return domain.User{}, err
	}
	return user, nil
}

func readUserTx(ctx context.Context, tx pgx.Tx, userID string) (domain.User, error) {
	var user domain.User
	var rolePermissions []string
	var assignments []byte
	err := tx.QueryRow(ctx, `
			SELECT u.id, u.org_id, u.email, u.display_name, u.status, u.department,
			       u.data_scope, u.created_at,
			       COALESCE(
			           array_agg(DISTINCT ur.role_id)
			               FILTER (WHERE ur.role_id IS NOT NULL AND (ur.expires_at IS NULL OR ur.expires_at > now())),
			           '{}'
			       ),
			       COALESCE(
			           array_agg(DISTINCT p.permission)
			               FILTER (WHERE p.permission IS NOT NULL AND (ur.expires_at IS NULL OR ur.expires_at > now())),
			           '{}'
			       ),
			       COALESCE(
			           jsonb_agg(DISTINCT jsonb_build_object('roleId', ur.role_id, 'expiresAt', ur.expires_at))
			               FILTER (WHERE ur.role_id IS NOT NULL),
			           '[]'::jsonb
			       )
			FROM users u
			LEFT JOIN user_roles ur ON ur.user_id = u.id
			LEFT JOIN roles r ON r.id = ur.role_id
			LEFT JOIN LATERAL unnest(r.permissions) AS p(permission) ON true
			WHERE u.id = $1
			GROUP BY u.id
	`, userID).Scan(
		&user.ID,
		&user.OrgID,
		&user.Email,
		&user.DisplayName,
		&user.Status,
		&user.Department,
		&user.DataScope,
		&user.CreatedAt,
		&user.Roles,
		&rolePermissions,
		&assignments,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.User{}, ErrNotFound
	}
	if err != nil {
		return domain.User{}, fmt.Errorf("get user: %w", err)
	}
	if err := json.Unmarshal(assignments, &user.RoleAssignments); err != nil {
		return domain.User{}, fmt.Errorf("decode role assignments: %w", err)
	}
	user.Permissions = domain.EffectivePermissions(user.Roles, rolePermissions)
	return user, nil
}

func (p *Postgres) ListApps(ctx context.Context, orgID string) ([]domain.App, error) {
	apps := make([]domain.App, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT a.id, a.name, a.version, a.type, a.category, COALESCE(a.icon, ''),
			       a.entry, a.permissions, (i.id IS NOT NULL) AS installed,
			       a.min_core_version, a.distribution,
			       COALESCE(i.version, ''), a.tagline, a.summary, a.publisher,
			       a.status, a.plan, a.price_cents, a.trial_days, a.sla,
			       COALESCE(r.avg, 0), COALESCE(r.cnt, 0),
			       COALESCE(i.subscription_status, 'none'), COALESCE(i.subscribed_price_cents, 0),
			       i.current_period_end
			FROM apps a
			LEFT JOIN app_installs i
			       ON i.app_id = a.id AND i.org_id = $1 AND i.status = 'installed'
			LEFT JOIN LATERAL (
				SELECT avg(rating)::float8 AS avg, count(*)::int AS cnt
				FROM app_reviews ar
				WHERE ar.org_id = $1 AND ar.app_id = a.id
			) r ON true
			WHERE a.status = 'published' OR i.id IS NOT NULL
			ORDER BY a.category, a.name
		`, orgID)
		if err != nil {
			return fmt.Errorf("list apps: %w", err)
		}
		defer rows.Close()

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
				&app.Installed,
				&app.MinCoreVersion,
				&app.Distribution,
				&app.InstalledVersion,
				&app.Tagline,
				&app.Summary,
				&app.Publisher,
				&app.Status,
				&app.Plan,
				&app.PriceCents,
				&app.TrialDays,
				&app.SLA,
				&app.RatingAvg,
				&app.RatingCount,
				&app.SubscriptionStatus,
				&app.SubscribedPriceCents,
				&app.CurrentPeriodEnd,
			); err != nil {
				return fmt.Errorf("scan app: %w", err)
			}
			app.UpdateAvailable = app.Installed && versionGreater(app.Version, app.InstalledVersion)
			if app.Installed {
				app.SubscriptionStatus = domain.EffectiveSubscriptionStatus(
					app.SubscriptionStatus, app.CurrentPeriodEnd, time.Now().UTC(),
				)
			}
			apps = append(apps, app)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return apps, nil
}

func (p *Postgres) InstallApp(
	ctx context.Context,
	orgID, actorID, appID, version, traceID, idempotencyKey, requestHash string,
	scopes []string,
	subscribe bool,
) (domain.Install, bool, error) {
	if idempotencyKey == "" {
		return domain.Install{}, false, fmt.Errorf("%w: idempotency key is required", ErrValidation)
	}
	if requestHash == "" {
		requestHash = "-"
	}

	var result domain.Install
	replayed := false
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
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
			if existingStatus != http.StatusCreated {
				return fmt.Errorf("unexpected idempotent status %d", existingStatus)
			}
			if err := json.Unmarshal(existingBody, &result); err != nil {
				return fmt.Errorf("decode idempotent response: %w", err)
			}
			replayed = true
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("check idempotency: %w", err)
		}

		var appVersion, appStatus, appPlan, minCoreVersion string
		var appPermissions []string
		var trialDays, priceCents int
		err = tx.QueryRow(ctx, `
			SELECT version, permissions, status, plan, trial_days, price_cents, min_core_version
			FROM apps WHERE id = $1
		`, appID).Scan(
			&appVersion, &appPermissions, &appStatus, &appPlan, &trialDays, &priceCents, &minCoreVersion,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("load app: %w", err)
		}
		if appStatus != "published" {
			return ErrNotFound
		}
		if !domain.CoreVersionSatisfies(minCoreVersion) {
			return fmt.Errorf(
				"%w: %s requires core %s, current %s",
				ErrCoreVersionTooLow, appID, minCoreVersion, domain.CoreVersion,
			)
		}
		if version == "" {
			version = appVersion
		}
		var versionKnown bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM app_versions WHERE app_id = $1 AND version = $2
			) OR $2 = $3
		`, appID, version, appVersion).Scan(&versionKnown); err != nil {
			return fmt.Errorf("check app version: %w", err)
		}
		if !versionKnown {
			return fmt.Errorf("%w: unknown app version", ErrValidation)
		}
		scopes = uniqueSorted(scopes)
		if !isSubset(scopes, appPermissions) {
			return fmt.Errorf("%w: scopes exceed app permissions", ErrValidation)
		}

		now := time.Now().UTC()
		var trialEndsAt, periodStart, periodEnd *time.Time
		subscriptionStatus := "none"
		subscribedPrice := 0
		if trialDays > 0 {
			ends := now.Add(time.Duration(trialDays) * 24 * time.Hour)
			trialEndsAt = &ends
			periodStart = &now
			periodEnd = &ends
			subscriptionStatus = "trialing"
		}
		if subscribe && priceCents > 0 {
			if err := chargeAppTx(ctx, tx, orgID, appID, priceCents, now); err != nil {
				return err
			}
			ends := now.Add(domain.AppSubscriptionPeriod)
			periodStart = &now
			periodEnd = &ends
			subscriptionStatus = "active"
			subscribedPrice = priceCents
			appPlan = "paid"
		}

		var existingInstall, existingInstallStatus string
		err = tx.QueryRow(ctx, `
			SELECT id, status FROM app_installs WHERE org_id = $1 AND app_id = $2
		`, orgID, appID).Scan(&existingInstall, &existingInstallStatus)
		switch {
		case err == nil && existingInstallStatus == "installed":
			return ErrConflict
		case err == nil:
			err = tx.QueryRow(ctx, `
				UPDATE app_installs
				SET version = $1, status = 'installed', granted_scopes = $2,
				    installed_by = $3, installed_at = now(), plan = $4, trial_ends_at = $5,
				    subscription_status = $6, subscribed_price_cents = $7,
				    current_period_start = $8, current_period_end = $9
				WHERE id = $10
				RETURNING id, app_id, version, status, granted_scopes, plan, trial_ends_at,
				          subscription_status, subscribed_price_cents, current_period_end, installed_at
			`, version, scopes, actorID, appPlan, trialEndsAt,
				subscriptionStatus, subscribedPrice, periodStart, periodEnd, existingInstall).Scan(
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
			if err != nil {
				return fmt.Errorf("reactivate install: %w", err)
			}
		case errors.Is(err, pgx.ErrNoRows):
			err = tx.QueryRow(ctx, `
				INSERT INTO app_installs (
					org_id, app_id, version, status, granted_scopes, installed_by, plan, trial_ends_at,
					subscription_status, subscribed_price_cents, current_period_start, current_period_end
				)
				VALUES ($1, $2, $3, 'installed', $4, $5, $6, $7, $8, $9, $10, $11)
				RETURNING id, app_id, version, status, granted_scopes, plan, trial_ends_at,
				          subscription_status, subscribed_price_cents, current_period_end, installed_at
			`, orgID, appID, version, scopes, actorID, appPlan, trialEndsAt,
				subscriptionStatus, subscribedPrice, periodStart, periodEnd).Scan(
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
			if err != nil {
				return fmt.Errorf("insert install: %w", err)
			}
		default:
			return fmt.Errorf("check install: %w", err)
		}

		if err := insertAudit(ctx, tx, orgID, actorID, "app.install", "app", appID, requestHash, traceID); err != nil {
			return err
		}

		body, err := json.Marshal(result)
		if err != nil {
			return fmt.Errorf("encode response: %w", err)
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO idempotency_keys (org_id, actor_id, key, request_hash, status, response)
			VALUES ($1, $2, $3, $4, $5, $6::jsonb)
		`, orgID, actorID, idempotencyKey, requestHash, http.StatusCreated, string(body))
		if err != nil {
			return fmt.Errorf("store idempotency: %w", err)
		}
		return nil
	})
	if err != nil {
		return domain.Install{}, false, err
	}
	return result, replayed, nil
}

func (p *Postgres) UninstallApp(ctx context.Context, orgID, actorID, appID, traceID string) error {
	if appID == domain.AppStoreID {
		return ErrCoreAppProtected
	}
	return db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		commandTag, err := tx.Exec(ctx, `
			UPDATE app_installs
			SET status = 'archived'
			WHERE org_id = $1 AND app_id = $2 AND status = 'installed'
		`, orgID, appID)
		if err != nil {
			return fmt.Errorf("archive install: %w", err)
		}
		if commandTag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return insertAudit(ctx, tx, orgID, actorID, "app.uninstall", "app", appID, "", traceID)
	})
}

func (p *Postgres) CreateGrant(
	ctx context.Context,
	orgID, actorID, appID, traceID string,
	req domain.GrantRequest,
) (domain.Grant, error) {
	if req.SubjectType != "user" && req.SubjectType != "role" {
		return domain.Grant{}, fmt.Errorf("%w: invalid subjectType", ErrValidation)
	}
	scopes := uniqueSorted(req.Scopes)

	var result domain.Grant
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var installID string
		var installScopes []string
		err := tx.QueryRow(ctx, `
			SELECT id, granted_scopes
			FROM app_installs
			WHERE org_id = $1 AND app_id = $2 AND status = 'installed'
		`, orgID, appID).Scan(&installID, &installScopes)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("load install: %w", err)
		}
		if !isSubset(scopes, installScopes) {
			return fmt.Errorf("%w: scopes exceed install scopes", ErrValidation)
		}

		if req.SubjectType == "user" {
			var exists bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE id = $1)`, req.SubjectID).Scan(&exists); err != nil {
				return fmt.Errorf("check user: %w", err)
			}
			if !exists {
				return fmt.Errorf("%w: user not found", ErrValidation)
			}
		} else {
			var exists bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM roles WHERE id = $1)`, req.SubjectID).Scan(&exists); err != nil {
				return fmt.Errorf("check role: %w", err)
			}
			if !exists {
				return fmt.Errorf("%w: role not found", ErrValidation)
			}
		}

		var expiresAt sql.NullTime
		err = tx.QueryRow(ctx, `
			INSERT INTO app_grants (org_id, install_id, subject_type, subject_id, scopes, granted_by, expires_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7)
			RETURNING id, install_id, subject_type, subject_id, scopes, expires_at, created_at
		`, orgID, installID, req.SubjectType, req.SubjectID, scopes, actorID, req.ExpiresAt).Scan(
			&result.ID,
			&result.InstallID,
			&result.SubjectType,
			&result.SubjectID,
			&result.Scopes,
			&expiresAt,
			&result.CreatedAt,
		)
		if err != nil {
			return fmt.Errorf("insert grant: %w", err)
		}
		if expiresAt.Valid {
			value := expiresAt.Time
			result.ExpiresAt = &value
		}

		return insertAudit(ctx, tx, orgID, actorID, "app.grant", "app", appID, "", traceID)
	})
	if err != nil {
		return domain.Grant{}, err
	}
	return result, nil
}

// ListAudit 按筛选条件返回审计条目，支持动作、资源、操作人与时间区间过滤。
func (p *Postgres) ListAudit(
	ctx context.Context,
	orgID string,
	filter domain.AuditFilter,
) ([]domain.AuditEntry, error) {
	filter = domain.NormalizeAuditFilter(filter)

	entries := make([]domain.AuditEntry, 0)
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id, COALESCE(actor_id::text, ''), action, resource_type, resource_id,
			       COALESCE(payload_hash, ''), trace_id, COALESCE(ip, ''),
			       COALESCE(prev_hash, ''), COALESCE(entry_hash, ''), created_at
			FROM audit_log
			WHERE org_id = $1
			  AND ($2 = '' OR action = $2)
			  AND ($3 = '' OR resource_type = $3)
			  AND ($4 = '' OR actor_id::text = $4)
			  AND ($5::timestamptz IS NULL OR created_at >= $5)
			  AND ($6::timestamptz IS NULL OR created_at < $6)
			ORDER BY created_at DESC, id DESC
			LIMIT $7 OFFSET $8
		`, orgID, filter.Action, filter.ResourceType, filter.ActorID,
			filter.From, filter.To, filter.Limit, filter.Offset)
		if err != nil {
			return fmt.Errorf("list audit: %w", err)
		}
		defer rows.Close()

		for rows.Next() {
			var entry domain.AuditEntry
			if err := rows.Scan(
				&entry.ID,
				&entry.ActorID,
				&entry.Action,
				&entry.ResourceType,
				&entry.ResourceID,
				&entry.PayloadHash,
				&entry.TraceID,
				&entry.IP,
				&entry.PrevHash,
				&entry.EntryHash,
				&entry.CreatedAt,
			); err != nil {
				return fmt.Errorf("scan audit: %w", err)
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

func (p *Postgres) VerifyAudit(ctx context.Context, orgID string) (domain.AuditVerification, error) {
	verification := domain.AuditVerification{Valid: true}
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT id, COALESCE(actor_id::text, ''), action, resource_type, resource_id,
			       COALESCE(payload_hash, ''), trace_id,
			       COALESCE(prev_hash, ''), COALESCE(entry_hash, ''), created_at
			FROM audit_log
			WHERE org_id = $1
			ORDER BY id ASC
		`, orgID)
		if err != nil {
			return fmt.Errorf("verify audit: %w", err)
		}
		defer rows.Close()

		previous := ""
		checked := 0
		for rows.Next() {
			var entry domain.AuditEntry
			if err := rows.Scan(
				&entry.ID,
				&entry.ActorID,
				&entry.Action,
				&entry.ResourceType,
				&entry.ResourceID,
				&entry.PayloadHash,
				&entry.TraceID,
				&entry.PrevHash,
				&entry.EntryHash,
				&entry.CreatedAt,
			); err != nil {
				return fmt.Errorf("scan audit: %w", err)
			}
			if entry.PrevHash != previous {
				verification.Valid = false
				verification.Checked = checked
				verification.HeadHash = previous
				verification.BrokenID = entry.ID
				verification.Reason = "previous hash mismatch"
				break
			}
			expected := domain.AuditHash(
				previous, orgID, entry.ActorID, entry.Action,
				entry.ResourceType, entry.ResourceID, entry.PayloadHash, entry.TraceID, entry.CreatedAt,
			)
			if entry.EntryHash != expected {
				verification.Valid = false
				verification.Checked = checked
				verification.HeadHash = previous
				verification.BrokenID = entry.ID
				verification.Reason = "entry hash mismatch"
				break
			}
			previous = entry.EntryHash
			checked++
			verification.Checked = checked
			verification.HeadHash = previous
		}
		return rows.Err()
	})
	if err != nil {
		return domain.AuditVerification{}, err
	}
	return verification, nil
}

func (p *Postgres) AuditAnchor(ctx context.Context, orgID string) (domain.AuditAnchor, error) {
	anchor := domain.AuditAnchor{OrgID: orgID}
	err := db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		var headHash string
		var latest time.Time
		if err := tx.QueryRow(ctx, `
			SELECT count(*), COALESCE(max(created_at), to_timestamp(0))
			FROM audit_log
			WHERE org_id = $1
		`, orgID).Scan(&anchor.EntryCount, &latest); err != nil {
			return fmt.Errorf("count audit: %w", err)
		}
		if anchor.EntryCount == 0 {
			return nil
		}
		if err := tx.QueryRow(ctx, `
			SELECT COALESCE(entry_hash, ''), created_at
			FROM audit_log
			WHERE org_id = $1
			ORDER BY id DESC
			LIMIT 1
		`, orgID).Scan(&headHash, &latest); err != nil {
			return fmt.Errorf("load audit head: %w", err)
		}
		anchor.HeadHash = headHash
		anchor.LatestAt = &latest
		return nil
	})
	if err != nil {
		return domain.AuditAnchor{}, err
	}
	return anchor, nil
}

// InsertAudit appends one audit entry with the tenant hash chain. It is
// exported so bootstrap provisioning can use the same chain logic.
func InsertAudit(
	ctx context.Context,
	tx pgx.Tx,
	orgID, actorID, action, resourceType, resourceID, payloadHash, traceID string,
) error {
	return insertAudit(ctx, tx, orgID, actorID, action, resourceType, resourceID, payloadHash, traceID)
}

func insertAudit(
	ctx context.Context,
	tx pgx.Tx,
	orgID, actorID, action, resourceType, resourceID, payloadHash, traceID string,
) error {
	return insertAuditWithIP(ctx, tx, orgID, actorID, action, resourceType, resourceID, payloadHash, traceID, "")
}

// insertAuditWithIP 在哈希链基础上额外记录来源 IP。
// IP 不参与哈希计算，避免影响既有链校验结果。
func insertAuditWithIP(
	ctx context.Context,
	tx pgx.Tx,
	orgID, actorID, action, resourceType, resourceID, payloadHash, traceID, ip string,
) error {
	if _, err := tx.Exec(ctx, `
		SELECT pg_advisory_xact_lock(hashtextextended($1, 0))
	`, orgID); err != nil {
		return fmt.Errorf("lock audit chain: %w", err)
	}
	previous := ""
	err := tx.QueryRow(ctx, `
		SELECT COALESCE(entry_hash, '')
		FROM audit_log
		WHERE org_id = $1
		ORDER BY id DESC
		LIMIT 1
	`, orgID).Scan(&previous)
	if errors.Is(err, pgx.ErrNoRows) {
		previous = ""
	} else if err != nil {
		return fmt.Errorf("load audit head: %w", err)
	}

	createdAt := time.Now().UTC()
	entryHash := domain.AuditHash(
		previous, orgID, actorID, action, resourceType, resourceID, payloadHash, traceID, createdAt,
	)
	_, err = tx.Exec(ctx, `
		INSERT INTO audit_log (
			org_id, actor_id, action, resource_type, resource_id, payload_hash,
			trace_id, ip, prev_hash, entry_hash, created_at
		)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
	`, orgID, nullable(actorID), action, resourceType, resourceID, nullable(payloadHash),
		traceID, nullable(ip), previous, entryHash, createdAt)
	if err != nil {
		return fmt.Errorf("insert audit: %w", err)
	}
	return nil
}

// AppendAudit 以独立事务写入一条动作审计，供 HTTP 层记录浏览器与设备动作。
func (p *Postgres) AppendAudit(ctx context.Context, rec AuditRecord) error {
	payloadHash := ""
	if len(rec.Payload) > 0 {
		sum := sha256.Sum256(rec.Payload)
		payloadHash = hex.EncodeToString(sum[:])
	}
	err := db.WithTenant(ctx, p.pool, rec.OrgID, func(tx pgx.Tx) error {
		return insertAuditWithIP(
			ctx, tx, rec.OrgID, rec.ActorID, rec.Action, rec.ResourceType,
			rec.ResourceID, payloadHash, rec.TraceID, rec.IP,
		)
	})
	if err != nil {
		return fmt.Errorf("append audit: %w", err)
	}
	return nil
}

func nullable(value string) any {
	if value == "" {
		return nil
	}
	return value
}
