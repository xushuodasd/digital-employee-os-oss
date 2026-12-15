package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

const personalAppColumns = `a.id, a.org_id, a.owner_user_id, a.workspace_id, a.name,
	a.description, a.created_at, a.updated_at, COALESCE((
        SELECT r.version_id::text FROM personal_app_releases r
        WHERE r.app_id=a.id AND r.org_id=a.org_id AND r.owner_user_id=a.owner_user_id
    ), '')`

const personalAppRecordColumns = `r.id, r.org_id, r.owner_user_id, r.app_id, r.data,
	r.size_bytes, r.version, r.created_at, r.updated_at`

func scanPersonalApp(row pgx.Row) (domain.PersonalApp, error) {
	var item domain.PersonalApp
	err := row.Scan(
		&item.ID,
		&item.OrgID,
		&item.OwnerUserID,
		&item.WorkspaceID,
		&item.Name,
		&item.Description,
		&item.CreatedAt,
		&item.UpdatedAt,
		&item.ReleasedVersionID,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.PersonalApp{}, ErrNotFound
	}
	if err != nil {
		return domain.PersonalApp{}, err
	}
	return item, nil
}

func scanPersonalAppRecord(row pgx.Row) (domain.PersonalAppRecord, error) {
	var item domain.PersonalAppRecord
	var data []byte
	err := row.Scan(
		&item.ID,
		&item.OrgID,
		&item.OwnerUserID,
		&item.AppID,
		&data,
		&item.SizeBytes,
		&item.Version,
		&item.CreatedAt,
		&item.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.PersonalAppRecord{}, ErrNotFound
	}
	if err != nil {
		return domain.PersonalAppRecord{}, err
	}
	item.Data = append(json.RawMessage(nil), data...)
	return item, nil
}

func normalizePersonalAppInput(input domain.PersonalAppInput) (domain.PersonalAppInput, error) {
	input.WorkspaceID = strings.TrimSpace(input.WorkspaceID)
	input.Name = strings.TrimSpace(input.Name)
	input.Description = strings.TrimSpace(input.Description)
	if input.WorkspaceID == "" || input.Name == "" {
		return domain.PersonalAppInput{}, ErrValidation
	}
	workspaceID, err := uuid.Parse(input.WorkspaceID)
	if err != nil {
		return domain.PersonalAppInput{}, ErrValidation
	}
	input.WorkspaceID = workspaceID.String()
	if !utf8.ValidString(input.Name) || !utf8.ValidString(input.Description) ||
		strings.ContainsRune(input.Name, 0) || strings.ContainsRune(input.Description, 0) ||
		utf8.RuneCountInString(input.Name) > domain.PersonalAppNameMaxLength ||
		utf8.RuneCountInString(input.Description) > domain.PersonalAppDescriptionMaxLength {
		return domain.PersonalAppInput{}, ErrValidation
	}
	return input, nil
}

func (p *Postgres) withPersonalAppOwner(
	ctx context.Context, orgID, ownerUserID string, fn func(pgx.Tx) error,
) error {
	return db.WithPersonalAppOwner(ctx, p.pool, orgID, ownerUserID, fn)
}

func personalAppJSONDatabaseError(err error) error {
	var rejected *pgconn.PgError
	if errors.As(err, &rejected) {
		switch rejected.Code {
		case "22003", "22021", "22P02", "22P05", "54001":
			return ErrValidation
		}
	}
	return err
}

func personalAppRecordPayloadHash(data json.RawMessage) string {
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:])
}

// getPersonalAppTx 同时校验应用归属与个人工作区归属。锁定时防止记录写入
// 与应用删除、容量统计并发穿透。
func getPersonalAppTx(
	ctx context.Context,
	tx pgx.Tx,
	orgID, ownerUserID, appID string,
	lock bool,
) (domain.PersonalApp, error) {
	query := `
		SELECT ` + personalAppColumns + `
		FROM personal_apps a
		JOIN workspaces w
		  ON w.id = a.workspace_id
		 AND w.org_id = a.org_id
		 AND w.kind = 'personal'
		 AND w.owner_user_id = a.owner_user_id
		WHERE a.org_id = $1 AND a.owner_user_id = $2 AND a.id = $3`
	if lock {
		query += ` FOR UPDATE OF a`
	}
	return scanPersonalApp(tx.QueryRow(ctx, query, orgID, ownerUserID, appID))
}

func (p *Postgres) ListPersonalApps(
	ctx context.Context,
	orgID, ownerUserID string,
) ([]domain.PersonalApp, error) {
	items := make([]domain.PersonalApp, 0)
	err := p.withPersonalAppOwner(ctx, orgID, ownerUserID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT `+personalAppColumns+`
			FROM personal_apps a
			JOIN workspaces w
			  ON w.id = a.workspace_id
			 AND w.org_id = a.org_id
			 AND w.kind = 'personal'
			 AND w.owner_user_id = a.owner_user_id
			WHERE a.org_id = $1 AND a.owner_user_id = $2
			ORDER BY a.updated_at DESC, a.id DESC
		`, orgID, ownerUserID)
		if err != nil {
			return fmt.Errorf("list personal apps: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			item, err := scanPersonalApp(rows)
			if err != nil {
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

func (p *Postgres) GetPersonalApp(
	ctx context.Context,
	orgID, ownerUserID, appID string,
) (domain.PersonalApp, error) {
	var item domain.PersonalApp
	err := p.withPersonalAppOwner(ctx, orgID, ownerUserID, func(tx pgx.Tx) error {
		var err error
		item, err = getPersonalAppTx(ctx, tx, orgID, ownerUserID, appID, false)
		return err
	})
	if errors.Is(err, ErrNotFound) {
		return domain.PersonalApp{}, ErrNotFound
	}
	if err != nil {
		return domain.PersonalApp{}, fmt.Errorf("get personal app: %w", err)
	}
	return item, nil
}

func (p *Postgres) CreatePersonalApp(
	ctx context.Context,
	orgID, ownerUserID, traceID string,
	input domain.PersonalAppInput,
) (domain.PersonalApp, error) {
	input, err := normalizePersonalAppInput(input)
	if err != nil {
		return domain.PersonalApp{}, err
	}

	var item domain.PersonalApp
	err = p.withPersonalAppOwner(ctx, orgID, ownerUserID, func(tx pgx.Tx) error {
		var workspaceOK bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM workspaces
				WHERE org_id = $1 AND id = $2 AND kind = 'personal' AND owner_user_id = $3
			)
		`, orgID, input.WorkspaceID, ownerUserID).Scan(&workspaceOK); err != nil {
			return fmt.Errorf("check personal workspace: %w", err)
		}
		if !workspaceOK {
			return ErrNotFound
		}

		item, err = scanPersonalApp(tx.QueryRow(ctx, `
			INSERT INTO personal_apps (org_id, owner_user_id, workspace_id, name, description)
			VALUES ($1, $2, $3, $4, $5)
			RETURNING id, org_id, owner_user_id, workspace_id, name, description, created_at, updated_at, ''::text
		`, orgID, ownerUserID, input.WorkspaceID, input.Name, input.Description))
		if err != nil {
			return fmt.Errorf("insert personal app: %w", err)
		}
		return insertAudit(
			ctx, tx, orgID, ownerUserID, "personal_app.create", "personal_app", item.ID, "", traceID,
		)
	})
	if errors.Is(err, ErrNotFound) {
		return domain.PersonalApp{}, ErrNotFound
	}
	if err != nil {
		return domain.PersonalApp{}, err
	}
	return item, nil
}

var (
	ErrPersonalProgramCleanup = errors.New("personal program cleanup unavailable")
	ErrPersonalAppBuildActive = errors.New("personal app has an active build")
)

// LockPersonalAppLifecycle serializes deletion with the enqueue of a new build.
// A build may have a platform-assigned app ID before its first application row exists.
func LockPersonalAppLifecycle(ctx context.Context, tx pgx.Tx, orgID, appID string) error {
	_, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", "personal-app|"+orgID+"|"+appID)
	return err
}

func (p *Postgres) DeletePersonalApp(
	ctx context.Context,
	orgID, ownerUserID, appID, traceID string,
	stop StopPersonalProgram,
) error {
	err := p.withPersonalAppOwner(ctx, orgID, ownerUserID, func(tx pgx.Tx) error {
		if err := LockPersonalAppLifecycle(ctx, tx, orgID, appID); err != nil {
			return err
		}
		app, err := getPersonalAppTx(ctx, tx, orgID, ownerUserID, appID, true)
		if err != nil {
			return err
		}
		var building bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM agent_conversation_runs
				WHERE org_id=$1 AND workspace_id=$2 AND owner_user_id=$3 AND app_id=$4
				  AND purpose='personal_app_build' AND status IN ('queued','running'))
		`, orgID, app.WorkspaceID, ownerUserID, appID).Scan(&building); err != nil {
			return err
		}
		if building {
			return ErrPersonalAppBuildActive
		}
		rows, err := tx.Query(ctx, `
			SELECT id, definition->>'digest' FROM personal_app_versions
			WHERE app_id=$1 AND org_id=$2 AND owner_user_id=$3 AND definition->>'kind'=$4
		`, appID, orgID, ownerUserID, domain.PersonalAppKindLinuxWebProgram)
		if err != nil {
			return err
		}
		programs, err := pgx.CollectRows(rows, pgx.RowToStructByPos[struct{ ID, Digest string }])
		if err != nil {
			return err
		}
		for _, version := range programs {
			if stop == nil {
				return ErrPersonalProgramCleanup
			}
			if err := stop(ctx, app, version.ID, version.Digest); err != nil {
				return fmt.Errorf("%w: %w", ErrPersonalProgramCleanup, err)
			}
		}
		commandTag, err := tx.Exec(ctx, `
			DELETE FROM personal_apps
			WHERE org_id = $1 AND owner_user_id = $2 AND id = $3
		`, orgID, ownerUserID, appID)
		if err != nil {
			return fmt.Errorf("delete personal app: %w", err)
		}
		if commandTag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return insertAudit(
			ctx, tx, orgID, ownerUserID, "personal_app.delete", "personal_app", appID, "", traceID,
		)
	})
	if errors.Is(err, ErrNotFound) {
		return ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("delete personal app: %w", err)
	}
	return nil
}

// HasPersonalAppRecords checks whether a redesign should mention the records
// store. It never reads or sends existing record contents to the build worker.
func (p *Postgres) HasPersonalAppRecords(ctx context.Context, orgID, ownerUserID, appID string) (bool, error) {
	var found bool
	err := p.withPersonalAppOwner(ctx, orgID, ownerUserID, func(tx pgx.Tx) error {
		if _, err := getPersonalAppTx(ctx, tx, orgID, ownerUserID, appID, false); err != nil {
			return err
		}
		return tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM personal_app_records WHERE org_id=$1 AND owner_user_id=$2 AND app_id=$3)",
			orgID, ownerUserID, appID).Scan(&found)
	})
	return found, err
}

func (p *Postgres) ListPersonalAppRecords(
	ctx context.Context,
	orgID, ownerUserID, appID string,
	limit, offset int,
) ([]domain.PersonalAppRecord, error) {
	if limit <= 0 {
		limit = 100
	}
	if limit > 200 {
		limit = 200
	}
	if offset < 0 {
		offset = 0
	}

	items := make([]domain.PersonalAppRecord, 0)
	err := p.withPersonalAppOwner(ctx, orgID, ownerUserID, func(tx pgx.Tx) error {
		if _, err := getPersonalAppTx(ctx, tx, orgID, ownerUserID, appID, false); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `
			SELECT `+personalAppRecordColumns+`
			FROM personal_app_records r
			WHERE r.org_id = $1 AND r.owner_user_id = $2 AND r.app_id = $3
			ORDER BY r.created_at ASC, r.id ASC
			LIMIT $4 OFFSET $5
		`, orgID, ownerUserID, appID, limit, offset)
		if err != nil {
			return fmt.Errorf("list personal app records: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			item, err := scanPersonalAppRecord(rows)
			if err != nil {
				return err
			}
			items = append(items, item)
		}
		return rows.Err()
	})
	if errors.Is(err, ErrNotFound) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return items, nil
}

func (p *Postgres) GetPersonalAppRecord(
	ctx context.Context,
	orgID, ownerUserID, appID, recordID string,
) (domain.PersonalAppRecord, error) {
	var item domain.PersonalAppRecord
	err := p.withPersonalAppOwner(ctx, orgID, ownerUserID, func(tx pgx.Tx) error {
		if _, err := getPersonalAppTx(ctx, tx, orgID, ownerUserID, appID, false); err != nil {
			return err
		}
		var err error
		item, err = scanPersonalAppRecord(tx.QueryRow(ctx, `
			SELECT `+personalAppRecordColumns+`
			FROM personal_app_records r
			WHERE r.org_id = $1 AND r.owner_user_id = $2 AND r.app_id = $3 AND r.id = $4
		`, orgID, ownerUserID, appID, recordID))
		return err
	})
	if errors.Is(err, ErrNotFound) {
		return domain.PersonalAppRecord{}, ErrNotFound
	}
	if err != nil {
		return domain.PersonalAppRecord{}, fmt.Errorf("get personal app record: %w", err)
	}
	return item, nil
}

func (p *Postgres) CreatePersonalAppRecord(
	ctx context.Context,
	orgID, ownerUserID, appID, traceID string,
	data json.RawMessage,
) (domain.PersonalAppRecord, error) {
	if err := validatePersonalAppRecordData(data); err != nil {
		return domain.PersonalAppRecord{}, err
	}
	sizeBytes := len(data)

	var item domain.PersonalAppRecord
	err := p.withPersonalAppOwner(ctx, orgID, ownerUserID, func(tx pgx.Tx) error {
		if _, err := getPersonalAppTx(ctx, tx, orgID, ownerUserID, appID, true); err != nil {
			return err
		}

		var count int
		var total int64
		if err := tx.QueryRow(ctx, `
			SELECT count(*), COALESCE(sum(size_bytes), 0)
			FROM personal_app_records
			WHERE org_id = $1 AND owner_user_id = $2 AND app_id = $3
		`, orgID, ownerUserID, appID).Scan(&count, &total); err != nil {
			return fmt.Errorf("measure personal app records: %w", err)
		}
		if count >= domain.PersonalAppMaxRecords {
			return ErrQuotaExceeded
		}
		if total+int64(sizeBytes) > int64(domain.PersonalAppMaxTotalBytes) {
			return ErrQuotaExceeded
		}

		var err error
		item, err = scanPersonalAppRecord(tx.QueryRow(ctx, `
			INSERT INTO personal_app_records (org_id, owner_user_id, app_id, data, size_bytes)
			VALUES ($1, $2, $3, $4::jsonb, $5)
			RETURNING id, org_id, owner_user_id, app_id, data, size_bytes, version, created_at, updated_at
		`, orgID, ownerUserID, appID, string(data), sizeBytes))
		if err != nil {
			return fmt.Errorf("insert personal app record: %w", personalAppJSONDatabaseError(err))
		}
		return insertAudit(
			ctx, tx, orgID, ownerUserID,
			"personal_app.record.create", "personal_app_record", item.ID,
			personalAppRecordPayloadHash(data), traceID,
		)
	})
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrQuotaExceeded) ||
		errors.Is(err, ErrPayloadTooLarge) || errors.Is(err, ErrValidation) {
		return domain.PersonalAppRecord{}, err
	}
	if err != nil {
		return domain.PersonalAppRecord{}, err
	}
	return item, nil
}

func (p *Postgres) UpdatePersonalAppRecord(
	ctx context.Context,
	orgID, ownerUserID, appID, recordID, traceID string,
	data json.RawMessage,
	version int64,
) (domain.PersonalAppRecord, error) {
	if version <= 0 {
		return domain.PersonalAppRecord{}, ErrValidation
	}
	if err := validatePersonalAppRecordData(data); err != nil {
		return domain.PersonalAppRecord{}, err
	}
	sizeBytes := len(data)

	var item domain.PersonalAppRecord
	err := p.withPersonalAppOwner(ctx, orgID, ownerUserID, func(tx pgx.Tx) error {
		if _, err := getPersonalAppTx(ctx, tx, orgID, ownerUserID, appID, true); err != nil {
			return err
		}

		var currentSize int
		var currentVersion int64
		err := tx.QueryRow(ctx, `
			SELECT size_bytes, version
			FROM personal_app_records
			WHERE org_id = $1 AND owner_user_id = $2 AND app_id = $3 AND id = $4
		`, orgID, ownerUserID, appID, recordID).Scan(&currentSize, &currentVersion)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("load personal app record: %w", err)
		}
		if currentVersion != version {
			return ErrVersionConflict
		}

		var total int64
		if err := tx.QueryRow(ctx, `
			SELECT COALESCE(sum(size_bytes), 0)
			FROM personal_app_records
			WHERE org_id = $1 AND owner_user_id = $2 AND app_id = $3
		`, orgID, ownerUserID, appID).Scan(&total); err != nil {
			return fmt.Errorf("measure personal app records: %w", err)
		}
		if total-int64(currentSize)+int64(sizeBytes) > int64(domain.PersonalAppMaxTotalBytes) {
			return ErrQuotaExceeded
		}

		item, err = scanPersonalAppRecord(tx.QueryRow(ctx, `
			UPDATE personal_app_records
			SET data = $5::jsonb,
			    size_bytes = $6,
			    version = version + 1,
			    updated_at = now()
			WHERE org_id = $1 AND owner_user_id = $2 AND app_id = $3 AND id = $4
			  AND version = $7
			RETURNING id, org_id, owner_user_id, app_id, data, size_bytes, version, created_at, updated_at
		`, orgID, ownerUserID, appID, recordID, string(data), sizeBytes, version))
		if errors.Is(err, ErrNotFound) {
			return personalAppRecordCASMiss(ctx, tx, orgID, ownerUserID, appID, recordID)
		}
		if err != nil {
			return fmt.Errorf("update personal app record: %w", personalAppJSONDatabaseError(err))
		}
		return insertAudit(
			ctx, tx, orgID, ownerUserID,
			"personal_app.record.update", "personal_app_record", item.ID,
			personalAppRecordPayloadHash(data), traceID,
		)
	})
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrVersionConflict) ||
		errors.Is(err, ErrQuotaExceeded) || errors.Is(err, ErrPayloadTooLarge) ||
		errors.Is(err, ErrValidation) {
		return domain.PersonalAppRecord{}, err
	}
	if err != nil {
		return domain.PersonalAppRecord{}, err
	}
	return item, nil
}

func personalAppRecordCASMiss(ctx context.Context, tx pgx.Tx, orgID, ownerUserID, appID, recordID string) error {
	var exists bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM personal_app_records
			WHERE org_id = $1 AND owner_user_id = $2 AND app_id = $3 AND id = $4
		)
	`, orgID, ownerUserID, appID, recordID).Scan(&exists); err != nil {
		return fmt.Errorf("check personal app record: %w", err)
	}
	if exists {
		return ErrVersionConflict
	}
	return ErrNotFound
}

func (p *Postgres) DeletePersonalAppRecord(
	ctx context.Context,
	orgID, ownerUserID, appID, recordID, traceID string,
	version int64,
) error {
	if version <= 0 {
		return ErrValidation
	}
	err := p.withPersonalAppOwner(ctx, orgID, ownerUserID, func(tx pgx.Tx) error {
		if _, err := getPersonalAppTx(ctx, tx, orgID, ownerUserID, appID, true); err != nil {
			return err
		}
		commandTag, err := tx.Exec(ctx, `
			DELETE FROM personal_app_records
			WHERE org_id = $1 AND owner_user_id = $2 AND app_id = $3 AND id = $4 AND version = $5
		`, orgID, ownerUserID, appID, recordID, version)
		if err != nil {
			return fmt.Errorf("delete personal app record: %w", err)
		}
		if commandTag.RowsAffected() == 0 {
			return personalAppRecordCASMiss(ctx, tx, orgID, ownerUserID, appID, recordID)
		}
		return insertAudit(
			ctx, tx, orgID, ownerUserID,
			"personal_app.record.delete", "personal_app_record", recordID, "", traceID,
		)
	})
	if errors.Is(err, ErrNotFound) || errors.Is(err, ErrVersionConflict) {
		return err
	}
	if err != nil {
		return fmt.Errorf("delete personal app record: %w", err)
	}
	return nil
}
