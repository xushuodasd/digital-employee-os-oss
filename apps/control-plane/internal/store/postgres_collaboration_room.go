package store

import (
	"context"
	"errors"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func collaborationActiveUser(ctx context.Context, tx pgx.Tx, orgID, userID string) error {
	var id string
	err := tx.QueryRow(ctx, "SELECT id FROM users WHERE org_id=$1 AND id=$2 AND status='active' FOR SHARE",
		orgID, userID).Scan(&id)
	return collaborationRowError(err)
}

func collaborationRowError(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

func (p *Postgres) inCollaborationRoom(
	ctx context.Context, scope CollaborationRoomScope, write bool, fn func(pgx.Tx, string) error,
) error {
	return db.WithCollaborationUser(ctx, p.pool, scope.OrgID, scope.UserID, func(tx pgx.Tx) error {
		// Acquire the lock before checking current membership. Revocation and all
		// mutations of the same room are ordered against that check.
		const lockKey = "hashtextextended('collaboration-room:' || $1::uuid::text, 0)"
		lock := "SELECT pg_advisory_xact_lock_shared(" + lockKey + ")"
		if write {
			lock = "SELECT pg_advisory_xact_lock(" + lockKey + ")"
		}
		if _, err := tx.Exec(ctx, lock, scope.RoomID); err != nil {
			return err
		}
		if err := collaborationActiveUser(ctx, tx, scope.OrgID, scope.UserID); err != nil {
			return err
		}
		var owner string
		err := tx.QueryRow(ctx, "SELECT owner_id FROM collaboration_rooms WHERE org_id=$1 AND id=$2",
			scope.OrgID, scope.RoomID).Scan(&owner)
		if err != nil {
			return collaborationRowError(err)
		}
		return fn(tx, owner)
	})
}

func (p *Postgres) ListCollaborationRooms(ctx context.Context, orgID, userID string) ([]domain.CollaborationRoom, error) {
	rooms := []domain.CollaborationRoom{}
	err := db.WithCollaborationUser(ctx, p.pool, orgID, userID, func(tx pgx.Tx) error {
		if err := collaborationActiveUser(ctx, tx, orgID, userID); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `
			SELECT id::text, name, owner_id::text, created_at FROM collaboration_rooms
			WHERE org_id=$1 ORDER BY created_at DESC, id DESC`, orgID)
		if err != nil {
			return err
		}
		rooms, err = pgx.CollectRows(rows, pgx.RowToStructByPos[domain.CollaborationRoom])
		return err
	})
	return rooms, err
}

func (p *Postgres) GetCollaborationWhiteboard(ctx context.Context, scope CollaborationRoomScope) (domain.CollaborationWhiteboard, error) {
	var board domain.CollaborationWhiteboard
	err := p.inCollaborationRoom(ctx, scope, false, func(tx pgx.Tx, _ string) error {
		err := tx.QueryRow(ctx, `
			SELECT revision, data FROM collaboration_room_whiteboards WHERE org_id=$1 AND room_id=$2`,
			scope.OrgID, scope.RoomID).Scan(&board.Revision, &board.Data)
		if errors.Is(err, pgx.ErrNoRows) {
			board = initialCollaborationWhiteboard()
			return nil
		}
		return err
	})
	return board, err
}

func (p *Postgres) SaveCollaborationWhiteboard(
	ctx context.Context, scope CollaborationRoomScope, board domain.CollaborationWhiteboard,
) (domain.CollaborationWhiteboard, error) {
	var saved domain.CollaborationWhiteboard
	err := p.inCollaborationRoom(ctx, scope, true, func(tx pgx.Tx, _ string) error {
		if err := validateCollaborationWhiteboard(board); err != nil {
			return err
		}
		var row pgx.Row
		if board.Revision == 0 {
			row = tx.QueryRow(ctx, `
				INSERT INTO collaboration_room_whiteboards (org_id, room_id, revision, data) VALUES ($1,$2,1,$3)
				ON CONFLICT (org_id, room_id) DO NOTHING RETURNING revision, data`,
				scope.OrgID, scope.RoomID, board.Data)
		} else {
			row = tx.QueryRow(ctx, `
				UPDATE collaboration_room_whiteboards SET revision=revision+1, data=$3
				WHERE org_id=$1 AND room_id=$2 AND revision=$4 RETURNING revision, data`,
				scope.OrgID, scope.RoomID, board.Data, board.Revision)
		}
		err := row.Scan(&saved.Revision, &saved.Data)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrVersionConflict
		}
		return err
	})
	return saved, err
}

func (p *Postgres) CreateCollaborationRoom(ctx context.Context, orgID, userID, name string) (domain.CollaborationRoom, error) {
	room := domain.CollaborationRoom{ID: uuid.NewString(), Name: name, OwnerID: userID}
	err := db.WithCollaborationUser(ctx, p.pool, orgID, userID, func(tx pgx.Tx) error {
		if err := collaborationActiveUser(ctx, tx, orgID, userID); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `
			INSERT INTO collaboration_rooms (org_id, id, name, owner_id) VALUES ($1,$2,$3,$4)
			RETURNING created_at`, orgID, room.ID, name, userID).Scan(&room.CreatedAt)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, "INSERT INTO collaboration_room_members (org_id, room_id, user_id) VALUES ($1,$2,$3)",
			orgID, room.ID, userID)
		return err
	})
	return room, err
}

func (p *Postgres) ListCollaborationMembers(
	ctx context.Context, scope CollaborationRoomScope,
) ([]domain.CollaborationMember, error) {
	members := []domain.CollaborationMember{}
	err := p.inCollaborationRoom(ctx, scope, false, func(tx pgx.Tx, _ string) error {
		rows, err := tx.Query(ctx, `
			SELECT u.id::text, u.display_name FROM collaboration_room_members m
			JOIN users u ON (u.org_id, u.id)=(m.org_id, m.user_id)
			WHERE m.org_id=$1 AND m.room_id=$2 AND u.status='active'
			ORDER BY u.display_name, u.id`, scope.OrgID, scope.RoomID)
		if err != nil {
			return err
		}
		members, err = pgx.CollectRows(rows, pgx.RowToStructByPos[domain.CollaborationMember])
		return err
	})
	return members, err
}

func (p *Postgres) SetCollaborationMember(
	ctx context.Context, scope CollaborationRoomScope, userID string, add bool,
) error {
	return p.inCollaborationRoom(ctx, scope, true, func(tx pgx.Tx, owner string) error {
		if owner != scope.UserID {
			return ErrForbidden
		}
		if !add {
			if owner == userID {
				return ErrConflict
			}
			_, err := tx.Exec(ctx, "DELETE FROM collaboration_room_members WHERE org_id=$1 AND room_id=$2 AND user_id=$3",
				scope.OrgID, scope.RoomID, userID)
			return err
		}
		if err := collaborationActiveUser(ctx, tx, scope.OrgID, userID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO collaboration_room_members (org_id, room_id, user_id)
			VALUES ($1,$2,$3) ON CONFLICT (org_id, room_id, user_id) DO NOTHING`,
			scope.OrgID, scope.RoomID, userID)
		return err
	})
}

func (p *Postgres) ListCollaborationMessages(
	ctx context.Context, scope CollaborationRoomScope, before string, limit int,
) (domain.CollaborationMessagePage, error) {
	var page domain.CollaborationMessagePage
	err := p.inCollaborationRoom(ctx, scope, false, func(tx pgx.Tx, _ string) error {
		var anchor *time.Time
		if before != "" {
			err := tx.QueryRow(ctx, "SELECT created_at FROM collaboration_room_messages WHERE org_id=$1 AND room_id=$2 AND id=$3",
				scope.OrgID, scope.RoomID, before).Scan(&anchor)
			if err != nil {
				return collaborationRowError(err)
			}
		}
		rows, err := tx.Query(ctx, `
			SELECT id::text, author_id::text, body, client_id, created_at
			FROM collaboration_room_messages
			WHERE org_id=$1 AND room_id=$2 AND ($3::timestamptz IS NULL OR (created_at, id) < ($3::timestamptz, $4::uuid))
			ORDER BY created_at DESC, id DESC LIMIT $5`, scope.OrgID, scope.RoomID, anchor, firstCollaborationCursor(before), limit+1)
		if err != nil {
			return err
		}
		messages, err := pgx.CollectRows(rows, pgx.RowToStructByPos[domain.CollaborationMessage])
		if err == nil {
			page = collaborationMessagePage(messages, limit)
		}
		return err
	})
	return page, err
}

func firstCollaborationCursor(before string) any {
	if before == "" {
		return nil
	}
	return before
}

func (p *Postgres) AppendCollaborationMessage(
	ctx context.Context, scope CollaborationRoomScope, body, clientID string,
) (domain.CollaborationMessage, error) {
	var message domain.CollaborationMessage
	err := p.inCollaborationRoom(ctx, scope, true, func(tx pgx.Tx, _ string) error {
		row := tx.QueryRow(ctx, `
			INSERT INTO collaboration_room_messages (org_id, room_id, id, author_id, body, client_id)
			VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (org_id, room_id, author_id, client_id) DO NOTHING
			RETURNING id, author_id, body, client_id, created_at`, scope.OrgID, scope.RoomID, uuid.NewString(), scope.UserID, body, clientID)
		err := row.Scan(&message.ID, &message.AuthorID, &message.Body, &message.ClientID, &message.CreatedAt)
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		err = tx.QueryRow(ctx, `
			SELECT id, author_id, body, client_id, created_at FROM collaboration_room_messages
			WHERE org_id=$1 AND room_id=$2 AND author_id=$3 AND client_id=$4`, scope.OrgID, scope.RoomID, scope.UserID, clientID).
			Scan(&message.ID, &message.AuthorID, &message.Body, &message.ClientID, &message.CreatedAt)
		if err == nil && message.Body != body {
			return ErrIdempotencyConflict
		}
		return err
	})
	return message, err
}

const collaborationArtifactColumns = `id::text, name, source_workspace_id::text, source_path, COALESCE(source_author_id::text, ''),
	COALESCE(source_run_id::text, ''), COALESCE(source_skill, ''), shared_by::text, created_at`

func (p *Postgres) ListCollaborationArtifacts(
	ctx context.Context, scope CollaborationRoomScope,
) ([]domain.CollaborationArtifact, error) {
	artifacts := []domain.CollaborationArtifact{}
	err := p.inCollaborationRoom(ctx, scope, false, func(tx pgx.Tx, _ string) error {
		rows, err := tx.Query(ctx, "SELECT "+collaborationArtifactColumns+`
			FROM collaboration_room_artifacts WHERE org_id=$1 AND room_id=$2 AND ready ORDER BY created_at DESC, id DESC`,
			scope.OrgID, scope.RoomID)
		if err != nil {
			return err
		}
		artifacts, err = pgx.CollectRows(rows, pgx.RowToStructByPos[domain.CollaborationArtifact])
		return err
	})
	return artifacts, err
}

func (p *Postgres) GetCollaborationArtifact(
	ctx context.Context, scope CollaborationRoomScope, id string,
) (domain.CollaborationArtifact, error) {
	var artifact domain.CollaborationArtifact
	err := p.inCollaborationRoom(ctx, scope, false, func(tx pgx.Tx, _ string) error {
		rows, err := tx.Query(ctx, "SELECT "+collaborationArtifactColumns+`
			FROM collaboration_room_artifacts WHERE org_id=$1 AND room_id=$2 AND id=$3 AND ready`, scope.OrgID, scope.RoomID, id)
		if err != nil {
			return err
		}
		artifact, err = pgx.CollectOneRow(rows, pgx.RowToStructByPos[domain.CollaborationArtifact])
		return collaborationRowError(err)
	})
	return artifact, err
}

func (p *Postgres) SaveCollaborationArtifact(
	ctx context.Context, scope CollaborationRoomScope, clientID string, artifact domain.CollaborationArtifact,
	copyContent func(string) error,
) (domain.CollaborationArtifact, error) {
	var reserved domain.CollaborationArtifact
	var ready bool
	err := p.inCollaborationRoom(ctx, scope, true, func(tx pgx.Tx, _ string) error {
		// Commit a binding between the client ID, source, and node file before
		// copying. A retry can then finish publication after an interrupted copy
		// or a lost commit result without writing a new or different file.
		err := tx.QueryRow(ctx, "SELECT "+collaborationArtifactColumns+`, ready
			FROM collaboration_room_artifacts
			WHERE org_id=$1 AND room_id=$2 AND shared_by=$3 AND client_id=$4`,
			scope.OrgID, scope.RoomID, scope.UserID, clientID).
			Scan(&reserved.ID, &reserved.Name, &reserved.SourceWorkspaceID, &reserved.SourcePath,
				&reserved.SourceAuthorID, &reserved.SourceRunID, &reserved.SourceSkill, &reserved.SharedBy, &reserved.CreatedAt, &ready)
		if err == nil {
			if !sameCollaborationShare(reserved, artifact) {
				return ErrIdempotencyConflict
			}
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		reserved = artifact
		reserved.ID = uuid.NewString()
		reserved.SharedBy = scope.UserID
		return tx.QueryRow(ctx, `
			INSERT INTO collaboration_room_artifacts
			(org_id, room_id, id, name, source_workspace_id, source_path, source_author_id, source_run_id, source_skill, shared_by, client_id)
			VALUES ($1,$2,$3,$4,$5,$6,nullif($7,'')::uuid,nullif($8,'')::uuid,nullif($9,''),$10,$11)
			RETURNING created_at`, scope.OrgID, scope.RoomID, reserved.ID, reserved.Name, reserved.SourceWorkspaceID,
			reserved.SourcePath, reserved.SourceAuthorID, reserved.SourceRunID, reserved.SourceSkill, reserved.SharedBy, clientID).
			Scan(&reserved.CreatedAt)
	})
	if err != nil || ready {
		return reserved, err
	}

	err = p.inCollaborationRoom(ctx, scope, true, func(tx pgx.Tx, _ string) error {
		err := tx.QueryRow(ctx, "SELECT ready FROM collaboration_room_artifacts WHERE org_id=$1 AND room_id=$2 AND id=$3",
			scope.OrgID, scope.RoomID, reserved.ID).Scan(&ready)
		if err != nil || ready {
			return collaborationRowError(err)
		}
		if err := copyContent(reserved.ID); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, "UPDATE collaboration_room_artifacts SET ready=true WHERE org_id=$1 AND room_id=$2 AND id=$3",
			scope.OrgID, scope.RoomID, reserved.ID)
		return err
	})
	return reserved, err
}
