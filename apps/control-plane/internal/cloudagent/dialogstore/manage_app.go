package dialogstore

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/store"
	"github.com/jackc/pgx/v5"
)

const manageAppTool = "manage_personal_app"

var (
	ErrAmbiguousAppName = errors.New("more than one released app matches the name")
	ErrNamedAppNotFound = errors.New("no released app matches the name")
)

type managedAppReceipt struct {
	Operation     string `json:"operation"`
	AppID         string `json:"appId"`
	VersionID     string `json:"versionId,omitempty"`
	VersionNumber int    `json:"versionNumber,omitempty"`
	Title         string `json:"title"`
	RequestedName string `json:"requestedName,omitempty"`
}

// ManagePersonalAppFromDialog pins the linked app and version before recording
// an instruction for the shell. Publishing and recording are one transaction.
func (s *Store) ManagePersonalAppFromDialog(ctx context.Context, job Job, operation string, version int, name string) (string, error) {
	if jobPurpose(job) != PurposeConversation {
		return "", ErrLeaseLost
	}
	publish := operation == "publish" || operation == "publish_and_open"
	requestDelete := operation == "request_delete"
	if version < 0 || (requestDelete && version != 0) || (name != "" && operation != "open" && !requestDelete) || (!publish && operation != "open" && operation != "preview" && !requestDelete) {
		return "", invalid("unknown app operation or version")
	}
	var result string
	err := db.WithPersonalAppOwner(ctx, s.pool, job.OrgID, job.OwnerID, func(tx pgx.Tx) error {
		_, child, err := personalAppRevisionTarget(ctx, tx, job)
		if err != nil {
			return err
		}
		var previous string
		err = tx.QueryRow(ctx, `
			SELECT content FROM agent_conversation_messages
			WHERE org_id=$1 AND workspace_id=$2 AND conversation_id=$3 AND run_id=$4 AND role='tool' AND tool=$5
		`, job.OrgID, job.WorkspaceID, job.ConversationID, job.RunID, manageAppTool).Scan(&previous)
		if err == nil {
			var replay managedAppReceipt
			if json.Unmarshal([]byte(previous), &replay) != nil || replay.RequestedName != name || replay.Operation != operation ||
				(version != 0 && replay.VersionNumber != version) {
				return ErrIdempotencyConflict
			}
			result = previous
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}

		if child == "" && name == "" {
			return ErrPersonalAppNotFound
		}
		var receipt managedAppReceipt
		receipt.Operation = operation
		receipt.RequestedName = name
		var requestedAt time.Time
		// Serialize with direct My Apps releases and deletion. A concurrent
		// archive must also finish before binding or wait until we commit.
		if name != "" {
			receipt.AppID, receipt.Title, err = resolveAppName(ctx, tx, job, name, requestDelete)
		} else {
			err = tx.QueryRow(ctx, `
			SELECT a.id, a.name, parent.created_at
			FROM agent_conversation_runs parent
			JOIN agent_conversations c ON c.id=$2 AND c.org_id=parent.org_id
			  AND c.workspace_id=parent.workspace_id AND c.owner_user_id=parent.owner_user_id
			  AND c.kind='personal_app_build' AND c.archived_at IS NULL
			JOIN agent_conversation_runs build ON build.conversation_id=c.id AND build.org_id=c.org_id
			  AND build.owner_user_id=c.owner_user_id AND build.workspace_id=c.workspace_id
			  AND build.purpose='personal_app_build'
			JOIN personal_apps a ON a.id=build.app_id AND a.org_id=c.org_id
			  AND a.workspace_id=c.workspace_id AND a.owner_user_id=c.owner_user_id
			WHERE parent.id=$1
			ORDER BY build.created_at DESC, build.id DESC LIMIT 1 FOR SHARE OF c FOR UPDATE OF a
		`, job.RunID, child).Scan(&receipt.AppID, &receipt.Title, &requestedAt)
		}
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrPersonalAppNotFound
		}
		if err != nil {
			return err
		}

		record := func() error {
			data, err := json.Marshal(receipt)
			if err != nil {
				return err
			}
			result = string(data)
			return recordAppReceipt(ctx, tx, job, manageAppTool, result)
		}
		if requestDelete {
			return record()
		}

		var released string
		var publishedAt time.Time
		err = tx.QueryRow(ctx, `
			SELECT version_id, published_at FROM personal_app_releases WHERE app_id=$1 AND org_id=$2 AND owner_user_id=$3
		`, receipt.AppID, job.OrgID, job.OwnerID).Scan(&released, &publishedAt)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}

		if operation == "open" {
			if released == "" {
				return store.ErrNotFound
			}
			err = tx.QueryRow(ctx, `
				SELECT id, version_number FROM personal_app_versions WHERE id=$1 AND app_id=$2 AND org_id=$3 AND owner_user_id=$4
			`, released, receipt.AppID, job.OrgID, job.OwnerID).Scan(&receipt.VersionID, &receipt.VersionNumber)
			if err == nil && version != 0 && version != receipt.VersionNumber {
				return store.ErrVersionConflict
			}
		} else {
			err = tx.QueryRow(ctx, `
				SELECT id, version_number FROM personal_app_versions
				WHERE app_id=$1 AND org_id=$2 AND owner_user_id=$3 AND created_at <= $4
				  AND ($5::int=0 OR version_number=$5)
				ORDER BY version_number DESC LIMIT 1
			`, receipt.AppID, job.OrgID, job.OwnerID, requestedAt, version).Scan(&receipt.VersionID, &receipt.VersionNumber)
		}
		if errors.Is(err, pgx.ErrNoRows) {
			return store.ErrNotFound
		}
		if err != nil {
			return err
		}
		if publish {
			if publishedAt.After(requestedAt) && released != receipt.VersionID {
				return store.ErrVersionConflict
			}
			if _, err := store.PublishPersonalAppVersionTx(ctx, tx, job.OrgID, job.OwnerID, receipt.AppID, receipt.VersionID, released, job.RunID); err != nil {
				return err
			}
		}
		return record()
	})
	if err != nil {
		return "", err
	}
	return result, nil
}

// Prefer an exact display name. Accept a partial title only if it uniquely
// identifies a published app for opening. Deletion proposals require a full name, including for drafts. strpos treats user-entered wildcards literally.
func resolveAppName(ctx context.Context, tx pgx.Tx, job Job, name string, requestDelete bool) (string, string, error) {
	rows, err := tx.Query(ctx, `
        SELECT a.id, a.name, lower(a.name)=lower($4) AS exact
        FROM personal_apps a
        LEFT JOIN personal_app_releases r ON r.app_id=a.id AND r.org_id=a.org_id AND r.owner_user_id=a.owner_user_id
        WHERE a.org_id=$1 AND a.owner_user_id=$2 AND a.workspace_id=$3
          AND (($5 AND lower(a.name)=lower($4)) OR (NOT $5 AND r.app_id IS NOT NULL AND strpos(lower(a.name), lower($4))>0))
        ORDER BY exact DESC, a.id LIMIT 2 FOR UPDATE OF a
    `, job.OrgID, job.OwnerID, job.WorkspaceID, name, requestDelete)
	if err != nil {
		return "", "", err
	}
	defer rows.Close()
	var id, title string
	var exact bool
	for rows.Next() {
		var candidateID, candidateTitle string
		var candidateExact bool
		if err := rows.Scan(&candidateID, &candidateTitle, &candidateExact); err != nil {
			return "", "", err
		}
		if id == "" {
			id, title, exact = candidateID, candidateTitle, candidateExact
		} else if exact == candidateExact {
			return "", "", ErrAmbiguousAppName
		}
	}
	if err := rows.Err(); err != nil {
		return "", "", err
	}
	if id == "" {
		return "", "", ErrNamedAppNotFound
	}
	return id, title, nil
}
