package dialogstore

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/jackc/pgx/v5"
)

// SavePersonalAppDraft saves one immutable candidate for a claimed build.
// The run UUID makes successful retries idempotent. A candidate never moves
// the release pointer or modifies application records.
func (s *Store) SavePersonalAppDraft(ctx context.Context, job Job, raw json.RawMessage) (domain.PersonalAppVersion, error) {
	if !personalAppDraftBound(job) {
		return domain.PersonalAppVersion{}, ErrLeaseLost
	}
	definition, err := domain.DecodePersonalAppDefinition(raw)
	if err != nil {
		return domain.PersonalAppVersion{}, err
	}
	return s.savePersonalAppDraft(ctx, job, definition.Title, definition.Summary, definition)
}

// SaveProgramAppDraft records a sealed Linux program under the same authorizing
// lease and immutable version rules as a declarative candidate.
func (s *Store) SaveProgramAppDraft(ctx context.Context, job Job, definition domain.PersonalProgramDefinition) (domain.PersonalAppVersion, error) {
	if !personalAppDraftBound(job) {
		return domain.PersonalAppVersion{}, ErrLeaseLost
	}
	if err := domain.ValidatePersonalProgramDefinition(definition); err != nil {
		return domain.PersonalAppVersion{}, err
	}
	return s.savePersonalAppDraft(ctx, job, definition.Title, definition.Summary, definition)
}

func personalAppDraftBound(job Job) bool {
	return job.Purpose == PurposePersonalAppBuild && job.ExpectedVersion >= 0 &&
		validUUID(job.RunID) && validUUID(job.AppID) && validUUID(job.LeaseID)
}

func (s *Store) savePersonalAppDraft(ctx context.Context, job Job, title, summary string, definition any) (domain.PersonalAppVersion, error) {
	canonical, err := json.Marshal(definition)
	if err != nil {
		return domain.PersonalAppVersion{}, err
	}

	var candidate domain.PersonalAppVersion
	err = db.WithPersonalAppOwner(ctx, s.pool, job.OrgID, job.OwnerID, func(tx pgx.Tx) error {
		if err := lockPersonalAppBuild(ctx, tx, job); err != nil {
			return err
		}
		created, err := lockOrCreateDraftApp(ctx, tx, job, title, summary)
		if err != nil {
			return err
		}
		var sameDefinition bool
		err = tx.QueryRow(ctx, `
			SELECT id, app_id, version_number, definition, created_at, definition=$5::jsonb
			FROM personal_app_versions
			WHERE id=$1 AND app_id=$2 AND org_id=$3 AND owner_user_id=$4
		`, job.RunID, job.AppID, job.OrgID, job.OwnerID, string(canonical)).Scan(
			&candidate.ID, &candidate.AppID, &candidate.VersionNumber, &candidate.Definition, &candidate.CreatedAt, &sameDefinition,
		)
		if err == nil {
			if !sameDefinition {
				return store.ErrVersionConflict
			}
			return lockPersonalAppBuild(ctx, tx, job)
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}

		publishedVersion, err := publishedPersonalAppVersion(ctx, tx, job.OrgID, job.WorkspaceID, job.OwnerID, job.AppID)
		if err != nil {
			return err
		}
		if publishedVersion != job.ExpectedVersion {
			return store.ErrVersionConflict
		}
		err = tx.QueryRow(ctx, `
			INSERT INTO personal_app_versions (id, app_id, org_id, owner_user_id, version_number, definition)
			SELECT $1::uuid, $2::uuid, $3::uuid, $4::uuid, COALESCE(MAX(version_number), 0)+1, $5::jsonb
			FROM personal_app_versions
			WHERE app_id=$2 AND org_id=$3 AND owner_user_id=$4
			ON CONFLICT (id) DO NOTHING
			RETURNING id, app_id, version_number, definition, created_at
		`, job.RunID, job.AppID, job.OrgID, job.OwnerID, string(canonical)).Scan(
			&candidate.ID, &candidate.AppID, &candidate.VersionNumber, &candidate.Definition, &candidate.CreatedAt,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return store.ErrVersionConflict
		}
		if err != nil {
			return err
		}
		if created {
			if err := store.InsertAudit(ctx, tx, job.OrgID, job.OwnerID, "personal_app.create", "personal_app", job.AppID, "", job.RunID); err != nil {
				return err
			}
		}
		digest := sha256.Sum256(canonical)
		if err := store.InsertAudit(ctx, tx, job.OrgID, job.OwnerID, "personal_app.draft.create",
			"personal_app_version", candidate.ID, hex.EncodeToString(digest[:]), job.RunID); err != nil {
			return err
		}
		return lockPersonalAppBuild(ctx, tx, job)
	})
	if err != nil {
		return domain.PersonalAppVersion{}, fmt.Errorf("save personal app draft: %w", err)
	}
	return candidate, nil
}

// publishedPersonalAppVersion expects an owner-scoped transaction. A build
// that has not published any version, including a failed first build, pins 0.
func publishedPersonalAppVersion(ctx context.Context, tx pgx.Tx, orgID, workspaceID, ownerID, appID string) (int, error) {
	var version int
	err := tx.QueryRow(ctx, `
		SELECT COALESCE((
			SELECT v.version_number
			FROM personal_app_releases r
			JOIN personal_app_versions v ON v.id=r.version_id AND v.app_id=r.app_id
			  AND v.org_id=r.org_id AND v.owner_user_id=r.owner_user_id
			JOIN personal_apps a ON a.id=r.app_id AND a.org_id=r.org_id AND a.owner_user_id=r.owner_user_id
			WHERE r.app_id=$1 AND r.org_id=$2 AND r.owner_user_id=$3 AND a.workspace_id=$4
		), 0)
	`, appID, orgID, ownerID, workspaceID).Scan(&version)
	return version, err
}

func personalAppWasDeleted(ctx context.Context, tx pgx.Tx, orgID, ownerID, appID string) (bool, error) {
	var deleted bool
	err := tx.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM audit_log
			WHERE org_id=$1 AND actor_id=$2 AND action='personal_app.delete'
			  AND resource_type='personal_app' AND resource_id=$3
		)
	`, orgID, ownerID, appID).Scan(&deleted)
	return deleted, err
}

func lockPersonalAppBuild(ctx context.Context, tx pgx.Tx, job Job) error {
	var active bool
	err := tx.QueryRow(ctx, `
		SELECT true FROM agent_conversation_runs r
		WHERE r.id=$1 AND r.lease_id=$2 AND r.conversation_id=$3
		  AND r.workspace_id=$4 AND r.org_id=$5 AND r.owner_user_id=$6
		  AND r.purpose=$7 AND r.app_id=$8 AND r.project_id=$9 AND r.expected_app_version=$10
		  AND r.status='running' AND r.lease_until > clock_timestamp()
		  AND `+runScopePredicate+`
		FOR UPDATE OF r
	`, job.RunID, job.LeaseID, job.ConversationID, job.WorkspaceID, job.OrgID, job.OwnerID,
		job.Purpose, job.AppID, job.ProjectID, job.ExpectedVersion).Scan(&active)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrLeaseLost
	}
	return err
}

func lockOrCreateDraftApp(ctx context.Context, tx pgx.Tx, job Job, name, description string) (bool, error) {
	var active bool
	err := tx.QueryRow(ctx, `
		SELECT true FROM personal_apps
		WHERE id=$1 AND org_id=$2 AND owner_user_id=$3 AND workspace_id=$4
		FOR UPDATE
	`, job.AppID, job.OrgID, job.OwnerID, job.WorkspaceID).Scan(&active)
	if err == nil {
		return false, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return false, err
	}
	if job.ExpectedVersion != 0 {
		return false, store.ErrNotFound
	}
	deleted, err := personalAppWasDeleted(ctx, tx, job.OrgID, job.OwnerID, job.AppID)
	if err != nil {
		return false, err
	}
	// A never-built app can be recovered. An explicitly deleted app must
	// remain deleted even if deletion occurred after the turn was queued.
	if deleted {
		return false, store.ErrNotFound
	}
	tag, err := tx.Exec(ctx, `
		INSERT INTO personal_apps (id, org_id, owner_user_id, workspace_id, name, description)
		VALUES ($1, $2, $3, $4, $5, $6)
		ON CONFLICT (id) DO NOTHING
	`, job.AppID, job.OrgID, job.OwnerID, job.WorkspaceID, name, description)
	if err != nil {
		return false, err
	}
	if tag.RowsAffected() != 1 {
		return false, store.ErrNotFound
	}
	return true, nil
}
