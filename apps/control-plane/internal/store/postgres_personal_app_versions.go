package store

import (
	"context"
	"errors"

	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
)

// PersonalAppVersionStore is the host-facing repository for immutable
// candidates and their release pointer. Worker writes are separately fenced.
type PersonalAppVersionStore interface {
	ListPersonalAppVersions(ctx context.Context, orgID, ownerUserID, appID string) ([]domain.PersonalAppVersion, error)
	GetPersonalAppVersion(ctx context.Context, orgID, ownerUserID, appID, versionID string) (domain.PersonalAppVersion, error)
	GetPersonalAppRelease(ctx context.Context, orgID, ownerUserID, appID string) (domain.PersonalAppRelease, error)
	WithPersonalAppLaunch(ctx context.Context, orgID, ownerUserID, appID, versionID string, preview bool, launch func(context.Context) error) error
	PublishPersonalAppVersion(ctx context.Context, orgID, ownerUserID, appID, versionID, expectedVersionID, traceID string) (domain.PersonalAppRelease, error)
}

var _ PersonalAppVersionStore = (*Postgres)(nil)

func (p *Postgres) ListPersonalAppVersions(ctx context.Context, orgID, ownerUserID, appID string) ([]domain.PersonalAppVersion, error) {
	items := make([]domain.PersonalAppVersion, 0)
	err := p.withPersonalAppOwner(ctx, orgID, ownerUserID, func(tx pgx.Tx) error {
		if _, err := getPersonalAppTx(ctx, tx, orgID, ownerUserID, appID, false); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `
			SELECT id, app_id, version_number, created_at
			FROM personal_app_versions
			WHERE app_id=$1 AND org_id=$2 AND owner_user_id=$3
			ORDER BY version_number DESC
			LIMIT 100
		`, appID, orgID, ownerUserID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item domain.PersonalAppVersion
			if err := rows.Scan(&item.ID, &item.AppID, &item.VersionNumber, &item.CreatedAt); err != nil {
				return err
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

func (p *Postgres) GetPersonalAppVersion(ctx context.Context, orgID, ownerUserID, appID, versionID string) (domain.PersonalAppVersion, error) {
	var item domain.PersonalAppVersion
	err := p.withPersonalAppOwner(ctx, orgID, ownerUserID, func(tx pgx.Tx) error {
		if _, err := getPersonalAppTx(ctx, tx, orgID, ownerUserID, appID, false); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `
			SELECT id, app_id, version_number, definition, created_at
			FROM personal_app_versions
			WHERE id=$1 AND app_id=$2 AND org_id=$3 AND owner_user_id=$4
		`, versionID, appID, orgID, ownerUserID).Scan(
			&item.ID, &item.AppID, &item.VersionNumber, &item.Definition, &item.CreatedAt,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		return err
	})
	if err != nil {
		return domain.PersonalAppVersion{}, err
	}
	return item, nil
}

func personalAppReleaseTx(ctx context.Context, tx pgx.Tx, orgID, ownerUserID, appID string) (domain.PersonalAppRelease, error) {
	var release domain.PersonalAppRelease
	err := tx.QueryRow(ctx, `
		SELECT app_id, version_id, published_at
		FROM personal_app_releases
		WHERE app_id=$1 AND org_id=$2 AND owner_user_id=$3
	`, appID, orgID, ownerUserID).Scan(&release.AppID, &release.VersionID, &release.PublishedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.PersonalAppRelease{}, ErrNotFound
	}
	return release, err
}

func (p *Postgres) GetPersonalAppRelease(ctx context.Context, orgID, ownerUserID, appID string) (domain.PersonalAppRelease, error) {
	var release domain.PersonalAppRelease
	err := p.withPersonalAppOwner(ctx, orgID, ownerUserID, func(tx pgx.Tx) error {
		if _, err := getPersonalAppTx(ctx, tx, orgID, ownerUserID, appID, false); err != nil {
			return err
		}
		var err error
		release, err = personalAppReleaseTx(ctx, tx, orgID, ownerUserID, appID)
		return err
	})
	if err != nil {
		return domain.PersonalAppRelease{}, err
	}
	return release, nil
}

// WithPersonalAppLaunch serializes the published version check and work that
// uses it with PublishPersonalAppVersion on the same application row.
func (p *Postgres) WithPersonalAppLaunch(ctx context.Context, orgID, ownerUserID, appID, versionID string, preview bool, launch func(context.Context) error) error {
	return p.withPersonalAppOwner(ctx, orgID, ownerUserID, func(tx pgx.Tx) error {
		if _, err := getPersonalAppTx(ctx, tx, orgID, ownerUserID, appID, true); err != nil {
			return err
		}
		// Preview candidates are immutable and were loaded before this lock.
		// Holding the app row until startup returns fences deletion for either mode.
		if preview {
			return launch(ctx)
		}
		release, err := personalAppReleaseTx(ctx, tx, orgID, ownerUserID, appID)
		if errors.Is(err, ErrNotFound) || err == nil && release.VersionID != versionID {
			return ErrVersionConflict
		}
		if err != nil {
			return err
		}
		return launch(ctx)
	})
}

// PublishPersonalAppVersion atomically moves the pointer to any candidate in
// this app. Selecting an older version is a rollback and preserves app records.
func (p *Postgres) PublishPersonalAppVersion(
	ctx context.Context, orgID, ownerUserID, appID, versionID, expectedVersionID, traceID string,
) (domain.PersonalAppRelease, error) {
	var release domain.PersonalAppRelease
	err := p.withPersonalAppOwner(ctx, orgID, ownerUserID, func(tx pgx.Tx) error {
		var err error
		release, err = PublishPersonalAppVersionTx(ctx, tx, orgID, ownerUserID, appID, versionID, expectedVersionID, traceID)
		return err
	})
	if err != nil {
		return domain.PersonalAppRelease{}, err
	}
	return release, nil
}

// PublishPersonalAppVersionTx lets an owner-scoped caller commit its own receipt
// alongside the same checked release pointer and audit event used by My Apps.
func PublishPersonalAppVersionTx(
	ctx context.Context, tx pgx.Tx, orgID, ownerUserID, appID, versionID, expectedVersionID, traceID string,
) (domain.PersonalAppRelease, error) {
	var release domain.PersonalAppRelease
	if _, err := getPersonalAppTx(ctx, tx, orgID, ownerUserID, appID, true); err != nil {
		return release, err
	}
	current, err := personalAppReleaseTx(ctx, tx, orgID, ownerUserID, appID)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return release, err
	}
	if current.VersionID != expectedVersionID {
		return release, ErrVersionConflict
	}
	if current.VersionID == versionID && current.VersionID != "" {
		return current, nil
	}
	err = tx.QueryRow(ctx, `
		INSERT INTO personal_app_releases (app_id, org_id, owner_user_id, version_id)
		SELECT app_id, org_id, owner_user_id, id
		FROM personal_app_versions
		WHERE id=$1 AND app_id=$2 AND org_id=$3 AND owner_user_id=$4
		ON CONFLICT (app_id) DO UPDATE
		SET version_id=EXCLUDED.version_id, published_at=now()
		RETURNING app_id, version_id, published_at
	`, versionID, appID, orgID, ownerUserID).Scan(&release.AppID, &release.VersionID, &release.PublishedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return release, ErrNotFound
	}
	if err != nil {
		return release, err
	}
	return release, insertAudit(ctx, tx, orgID, ownerUserID, "personal_app.publish", "personal_app_version", release.VersionID, "", traceID)
}
