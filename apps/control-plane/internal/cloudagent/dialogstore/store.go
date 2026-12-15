package dialogstore

import (
	"context"
	"errors"
	"strings"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	createScope  = "conversation"
	messageScope = "conversation:"
)

// Store is both the tenant-scoped API store and the cross-tenant worker store,
// selected by which pool New receives.
type Store struct {
	pool *pgxpool.Pool
}

func New(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

// requireOwnedWorkspace derives the owner from the existing personal workspace
// row. A caller can never supply org, owner, or workspace authorization.
func requireOwnedWorkspace(ctx context.Context, tx pgx.Tx, orgID, workspaceID, userID string) (string, error) {
	if !validUUID(orgID) || !validUUID(workspaceID) || !validUUID(userID) {
		return "", ErrWorkspaceForbidden
	}
	var ownerID string
	err := tx.QueryRow(ctx, `
		SELECT owner_user_id FROM workspaces
		WHERE org_id=$1 AND id=$2 AND kind='personal' AND owner_user_id=$3
	`, orgID, workspaceID, userID).Scan(&ownerID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrWorkspaceForbidden
	}
	if err != nil {
		return "", err
	}
	return ownerID, nil
}

// lookupReplay returns the run previously accepted for an idempotency scope.
func lookupReplay(ctx context.Context, tx pgx.Tx, orgID, workspaceID, ownerID, scope, clientKey string) (Turn, string, error) {
	var turn Turn
	var hash string
	err := tx.QueryRow(ctx, `
		SELECT conversation_id, id, request_hash FROM agent_conversation_runs
		WHERE org_id=$1 AND workspace_id=$2 AND owner_user_id=$3
		  AND idempotency_scope=$4 AND client_key=$5
	`, orgID, workspaceID, ownerID, scope, clientKey).Scan(&turn.ConversationID, &turn.RunID, &hash)
	return turn, hash, err
}

func activeRunCount(ctx context.Context, tx pgx.Tx, orgID, workspaceID, ownerID string) (int, error) {
	var count int
	err := tx.QueryRow(ctx, `
		SELECT count(*) FROM agent_conversation_runs
		WHERE org_id=$1 AND workspace_id=$2 AND owner_user_id=$3
		  AND status IN ('queued', 'running')
	`, orgID, workspaceID, ownerID).Scan(&count)
	return count, err
}

// Both API reads repair the display of old skill-generated turns whose worker
// context was merged into the user row. Recover the exact original from the
// trusted run link and verify the historical framing before using it.
const legacySkillPromptJoin = `
	LEFT JOIN LATERAL (
		SELECT m.id, original.content
		FROM agent_conversation_runs b
		JOIN agent_conversation_messages m ON m.run_id=b.id AND m.org_id=b.org_id
		  AND m.workspace_id=b.workspace_id AND m.conversation_id=b.conversation_id AND m.role='user'
		JOIN agent_conversation_runs src ON src.id=CASE
		    WHEN b.client_key ~ '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$'
		    THEN b.client_key::uuid END
		  AND src.org_id=b.org_id AND src.workspace_id=b.workspace_id
		  AND src.owner_user_id=b.owner_user_id AND src.purpose='conversation'
		JOIN agent_conversation_messages original ON original.run_id=src.id AND original.org_id=src.org_id
		  AND original.workspace_id=src.workspace_id AND original.conversation_id=src.conversation_id
		  AND original.role='user'
		WHERE c.kind='personal_app_build' AND b.conversation_id=c.id AND b.org_id=c.org_id
		  AND b.workspace_id=c.workspace_id AND b.owner_user_id=c.owner_user_id
		  AND b.purpose='personal_app_build' AND b.idempotency_scope=$6
		  AND starts_with(m.content, original.content || $5)
		ORDER BY m.seq LIMIT 1
	) legacy ON true
`

func (s *Store) ListConversations(
	ctx context.Context, orgID, workspaceID, userID string, limit int, status ConversationStatus,
) ([]ConversationSummary, error) {
	var archivedFilter string
	switch status {
	case "", ConversationStatusActive:
		archivedFilter = "archived_at IS NULL"
	case ConversationStatusArchived:
		archivedFilter = "archived_at IS NOT NULL"
	default:
		return nil, invalid("status must be active or archived")
	}
	if limit <= 0 {
		limit = DefaultConversationListLimit
	}
	if limit > MaxConversationListLimit {
		limit = MaxConversationListLimit
	}
	items := make([]ConversationSummary, 0)
	err := db.WithTenant(ctx, s.pool, orgID, func(tx pgx.Tx) error {
		ownerID, err := requireOwnedWorkspace(ctx, tx, orgID, workspaceID, userID)
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `
			SELECT c.id, c.title, COALESCE(c.directory, ''), c.kind, c.archived_at, c.updated_at,
				COALESCE(legacy.content, '')
			FROM agent_conversations c
			`+legacySkillPromptJoin+`
			WHERE c.org_id=$1 AND c.workspace_id=$2 AND c.owner_user_id=$3 AND `+archivedFilter+`
			ORDER BY c.updated_at DESC, c.id DESC
			LIMIT $4
		`, orgID, workspaceID, ownerID, limit, personalAppSkillContextHeading, personalAppSkillScope)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item ConversationSummary
			var visible string
			if err := rows.Scan(&item.ID, &item.Title, &item.Directory, &item.Kind,
				&item.ArchivedAt, &item.UpdatedAt, &visible); err != nil {
				return err
			}
			if visible != "" {
				item.Title = deriveTitle(visible)
			}
			items = append(items, item)
		}
		return rows.Err()
	})
	return items, err
}

// CreateConversation starts a new conversation and its first turn. The
// workspace-scoped Idempotency-Key is the replay key: the same key, message and
// directory always return the same conversation/run, and a different message or
// directory is a 409.
func (s *Store) CreateConversation(
	ctx context.Context, orgID, workspaceID, userID, actorID, traceID, clientKey, message, directory string,
) (Turn, error) {
	return s.CreateConversationWithImages(ctx, orgID, workspaceID, userID, actorID, traceID, clientKey, message, directory, nil)
}

func (s *Store) CreateConversationWithImages(
	ctx context.Context, orgID, workspaceID, userID, actorID, traceID, clientKey, message, directory string,
	images []ProgramImage,
) (Turn, error) {
	encodedImages, err := encodeProgramImages(images)
	if err != nil {
		return Turn{}, err
	}
	if hasProgramImageAssets(images) {
		return Turn{}, invalid("网页素材仅用于制作或修改 Linux 网页应用")
	}
	normalized, _, err := normalizeMessage(message)
	if err != nil {
		return Turn{}, err
	}
	normalizedDirectory, err := normalizeDirectory(directory)
	if err != nil {
		return Turn{}, err
	}
	requestHash := imageBoundHash(createRequestHash(normalizedDirectory, normalized), encodedImages)
	key, err := normalizeClientKey(clientKey)
	if err != nil {
		return Turn{}, err
	}

	var turn Turn
	err = db.WithTenant(ctx, s.pool, orgID, func(tx pgx.Tx) error {
		ownerID, err := requireOwnedWorkspace(ctx, tx, orgID, workspaceID, userID)
		if err != nil {
			return err
		}
		// Serialize turn creation for this workspace. The same key therefore
		// replays to one conversation/run, and the active-run cap cannot be
		// overshot by concurrent conversations.
		if _, err := tx.Exec(ctx, `
			SELECT pg_advisory_xact_lock(hashtextextended($1, 0))
		`, workspaceID+"|agent-dialog"); err != nil {
			return err
		}

		existing, existingHash, err := lookupReplay(ctx, tx, orgID, workspaceID, ownerID, createScope, key)
		if err == nil {
			if existingHash != requestHash {
				return ErrIdempotencyConflict
			}
			turn = existing
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}

		pending, err := activeRunCount(ctx, tx, orgID, workspaceID, ownerID)
		if err != nil {
			return err
		}
		if pending >= MaxActiveRuns {
			return ErrQueueFull
		}

		var conversationID string
		if err := tx.QueryRow(ctx, `
			INSERT INTO agent_conversations(org_id, owner_user_id, workspace_id, title, directory, kind)
			VALUES($1,$2,$3,$4,$5,$6)
			RETURNING id
		`, orgID, ownerID, workspaceID, deriveTitle(normalized),
			normalizedDirectory, ConversationKindConversation).Scan(&conversationID); err != nil {
			return err
		}

		var runID string
		if err := tx.QueryRow(ctx, `
			INSERT INTO agent_conversation_runs(
				org_id, owner_user_id, workspace_id, conversation_id,
				idempotency_scope, client_key, request_hash
			) VALUES($1,$2,$3,$4,$5,$6,$7)
			RETURNING id
		`, orgID, ownerID, workspaceID, conversationID, createScope, key, requestHash).Scan(&runID); err != nil {
			return err
		}

		if _, err := tx.Exec(ctx, `
			INSERT INTO agent_conversation_messages(
				org_id, workspace_id, conversation_id, run_id, role, content
			) VALUES($1,$2,$3,$4,'user',$5)
		`, orgID, workspaceID, conversationID, runID, normalized); err != nil {
			return err
		}
		if err := recordProgramImages(ctx, tx, orgID, workspaceID, conversationID, runID, encodedImages); err != nil {
			return err
		}

		turn = Turn{ConversationID: conversationID, RunID: runID}
		return store.InsertAudit(ctx, tx, orgID, actorID, "cloud_agent.conversation.create",
			"agent_conversation", conversationID, "", traceID)
	})
	if err != nil {
		return Turn{}, err
	}
	return turn, nil
}

// AppendMessage adds an ordinary dialog turn. The worker uses this scope
// independently of the caller-facing, persisted-kind append entry point.
func (s *Store) AppendMessage(
	ctx context.Context, orgID, workspaceID, userID, actorID, traceID, conversationID, clientKey, message string,
) (Turn, error) {
	turn, err := s.appendConversationTurn(ctx, orgID, workspaceID, userID, actorID, traceID, conversationID, clientKey, message, appendOptions{})
	return Turn{ConversationID: turn.ConversationID, RunID: turn.RunID}, err
}

// AppendConversationMessage routes an owned conversation according to its
// persisted kind. App identity and the published version are server-derived.
func (s *Store) AppendConversationMessage(
	ctx context.Context, orgID, workspaceID, userID, actorID, traceID, conversationID, clientKey, message string,
	buildEnabled bool, images []ProgramImage,
) (Turn, error) {
	turn, err := s.appendConversationTurn(ctx, orgID, workspaceID, userID, actorID, traceID, conversationID, clientKey, message,
		appendOptions{routeByKind: true, buildEnabled: buildEnabled, images: images})
	return Turn{ConversationID: turn.ConversationID, RunID: turn.RunID}, err
}

type appendOptions struct {
	revisionSource *Job
	routeByKind    bool
	buildEnabled   bool
	requestedApp   *PersonalAppTurnInput
	images         []ProgramImage
}

func (s *Store) appendConversationTurn(
	ctx context.Context, orgID, workspaceID, userID, actorID, traceID, conversationID, clientKey, message string,
	options appendOptions,
) (PersonalAppTurn, error) {
	encodedImages, err := encodeProgramImages(options.images)
	if err != nil {
		return PersonalAppTurn{}, err
	}
	key, err := normalizeClientKey(clientKey)
	if err != nil {
		return PersonalAppTurn{}, err
	}

	var turn PersonalAppTurn
	appendTurn := func(tx pgx.Tx) error {
		ownerID, err := requireOwnedWorkspace(ctx, tx, orgID, workspaceID, userID)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			SELECT pg_advisory_xact_lock(hashtextextended($1, 0))
		`, workspaceID+"|agent-dialog"); err != nil {
			return err
		}

		if source := options.revisionSource; source != nil {
			message, conversationID, err = personalAppRevisionTarget(ctx, tx, *source)
			if err != nil {
				return err
			}
			if conversationID == "" {
				return ErrPersonalAppNotFound
			}
		}
		normalized, requestHash, err := normalizeMessage(message)
		if err != nil {
			return err
		}
		id, err := uuid.Parse(strings.TrimSpace(conversationID))
		if err != nil {
			return ErrConversationNotFound
		}
		conversationID = id.String()

		// Serialize with archive, delete and concurrent appends for this
		// conversation. No client field can change its execution kind.
		var kind string
		var archived bool
		err = tx.QueryRow(ctx, `
			SELECT kind, archived_at IS NOT NULL FROM agent_conversations
			WHERE id=$1 AND org_id=$2 AND workspace_id=$3 AND owner_user_id=$4
			FOR UPDATE
		`, conversationID, orgID, workspaceID, ownerID).Scan(&kind, &archived)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrConversationNotFound
		}
		if err != nil {
			return err
		}
		if archived {
			return ErrConversationArchived
		}

		purpose, scope, audit := PurposeConversation, messageScope+conversationID, "cloud_agent.conversation.message"
		var binding PersonalAppTurn
		if kind == ConversationKindPersonalAppBuild {
			if options.routeByKind && !options.buildEnabled {
				return ErrPersonalAppBuildUnavailable
			}
			if !options.routeByKind && options.requestedApp == nil {
				return ErrConversationNotFound
			}
			purpose, scope, audit = PurposePersonalAppBuild, personalAppMessageScope+conversationID, "cloud_agent.personal_app.message"
			if options.revisionSource != nil {
				// The parent run uniquely keys either create or revision, so a
				// replay can never enqueue a second effect for this model turn.
				scope = personalAppSkillScope
			}
			binding, err = personalAppConversationBinding(ctx, tx, orgID, workspaceID, ownerID, conversationID)
			if err != nil {
				return err
			}
		} else if options.requestedApp != nil {
			return ErrPersonalAppNotFound
		}
		if purpose != PurposePersonalAppBuild && hasProgramImageAssets(options.images) {
			return invalid("网页素材仅用于制作或修改 Linux 网页应用")
		}
		if requested := options.requestedApp; requested != nil {
			if requested.AppID != binding.AppID || requested.ProjectID != binding.ProjectID {
				return ErrPersonalAppBindingMismatch
			}
			binding.ExpectedVersion = requested.ExpectedVersion
		}

		// Replays occur before active-turn and capacity checks. A build replay
		// uses the version frozen by the original transaction even if publication
		// has since advanced, while the explicit append still binds its input.
		var replay PersonalAppTurn
		var existingHash string
		if purpose == PurposePersonalAppBuild {
			replay, existingHash, err = lookupPersonalAppReplay(ctx, tx, orgID, workspaceID, ownerID, scope, key)
			if err == nil {
				version := binding.ExpectedVersion
				if options.requestedApp == nil {
					version = replay.ExpectedVersion
				}
				requestHash = personalAppRequestHash(PersonalAppUpdate, binding.AppID, binding.ProjectID, version, normalized)
				requestHash = imageBoundHash(requestHash, encodedImages)
			}
		} else {
			requestHash = imageBoundHash(requestHash, encodedImages)
			var prior Turn
			prior, existingHash, err = lookupReplay(ctx, tx, orgID, workspaceID, ownerID, scope, key)
			replay = PersonalAppTurn{ConversationID: prior.ConversationID, RunID: prior.RunID}
		}
		if err == nil {
			if existingHash != requestHash {
				return ErrIdempotencyConflict
			}
			turn = replay
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}

		var active bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM agent_conversation_runs
				WHERE org_id=$1 AND workspace_id=$2 AND owner_user_id=$3
				  AND conversation_id=$4 AND status IN ('queued', 'running')
			)
		`, orgID, workspaceID, ownerID, conversationID).Scan(&active); err != nil {
			return err
		}
		if active {
			return ErrTurnActive
		}
		pending, err := activeRunCount(ctx, tx, orgID, workspaceID, ownerID)
		if err != nil {
			return err
		}
		if pending >= MaxActiveRuns {
			return ErrQueueFull
		}

		var appID, projectID, version any
		if purpose == PurposePersonalAppBuild {
			if err := lockAppBuildEnqueue(ctx, tx, orgID, ownerID, binding.AppID); err != nil {
				return err
			}
			if options.requestedApp == nil {
				binding.ExpectedVersion, err = publishedPersonalAppVersion(ctx, tx, orgID, workspaceID, ownerID, binding.AppID)
				if err != nil {
					return err
				}
			}
			requestHash = personalAppRequestHash(PersonalAppUpdate, binding.AppID, binding.ProjectID, binding.ExpectedVersion, normalized)
			requestHash = imageBoundHash(requestHash, encodedImages)
			appID, projectID, version = binding.AppID, binding.ProjectID, binding.ExpectedVersion
		}
		binding.ConversationID = conversationID
		if err := tx.QueryRow(ctx, `
			INSERT INTO agent_conversation_runs(
				org_id, owner_user_id, workspace_id, conversation_id,
				purpose, app_id, project_id, expected_app_version,
				idempotency_scope, client_key, request_hash
			) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
			RETURNING id
		`, orgID, ownerID, workspaceID, conversationID, purpose, appID, projectID, version,
			scope, key, requestHash).Scan(&binding.RunID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO agent_conversation_messages(
				org_id, workspace_id, conversation_id, run_id, role, content
			) VALUES($1,$2,$3,$4,'user',$5)
		`, orgID, workspaceID, conversationID, binding.RunID, normalized); err != nil {
			return err
		}
		if err := recordProgramImages(ctx, tx, orgID, workspaceID, conversationID, binding.RunID, encodedImages); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			UPDATE agent_conversations SET updated_at=now()
			WHERE id=$1 AND org_id=$2 AND workspace_id=$3 AND owner_user_id=$4
		`, conversationID, orgID, workspaceID, ownerID); err != nil {
			return err
		}
		if source := options.revisionSource; source != nil {
			if err := recordAppReceipt(ctx, tx, *source, "build_personal_app", binding.BuildReceipt()); err != nil {
				return err
			}
		}
		turn = binding
		return store.InsertAudit(ctx, tx, orgID, actorID, audit, "agent_conversation", conversationID, "", traceID)
	}
	if options.routeByKind && options.buildEnabled {
		err = db.WithPersonalAppOwner(ctx, s.pool, orgID, userID, appendTurn)
	} else {
		err = db.WithTenant(ctx, s.pool, orgID, appendTurn)
	}
	if err != nil {
		return PersonalAppTurn{}, err
	}
	return turn, nil
}

// GetConversation returns the stable transcript plus the latest turn status.
// Both reads share one REPEATABLE READ snapshot: a terminal run status and the
// assistant message it commits with are always returned together, so a polling
// client can never stop on a terminal status before seeing the final reply.
func (s *Store) GetConversation(ctx context.Context, orgID, workspaceID, userID, conversationID string) (Conversation, error) {
	var conversation Conversation
	err := db.WithTenantSnapshot(ctx, s.pool, orgID, func(tx pgx.Tx) error {
		ownerID, err := requireOwnedWorkspace(ctx, tx, orgID, workspaceID, userID)
		if err != nil {
			return err
		}
		if !validUUID(conversationID) {
			return ErrConversationNotFound
		}
		var legacyMessageID, visible string
		err = tx.QueryRow(ctx, `
			SELECT c.id, c.title, COALESCE(c.directory, ''), c.kind,
				COALESCE(legacy.id::text, ''), COALESCE(legacy.content, '')
			FROM agent_conversations c
			`+legacySkillPromptJoin+`
			WHERE c.id=$1 AND c.org_id=$2 AND c.workspace_id=$3 AND c.owner_user_id=$4
		`, conversationID, orgID, workspaceID, ownerID, personalAppSkillContextHeading, personalAppSkillScope).Scan(
			&conversation.ID, &conversation.Title, &conversation.Directory, &conversation.Kind,
			&legacyMessageID, &visible)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrConversationNotFound
		}
		if err != nil {
			return err
		}
		if legacyMessageID != "" {
			conversation.Title = deriveTitle(visible)
		}
		if conversation.Kind == ConversationKindPersonalAppBuild {
			binding, err := personalAppConversationBinding(ctx, tx, orgID, workspaceID, ownerID, conversationID)
			if err != nil && !errors.Is(err, ErrPersonalAppNotFound) {
				return err
			}
			conversation.AppID = binding.AppID
		}

		conversation.Messages = make([]Message, 0)
		rows, err := tx.Query(ctx, `
			SELECT m.id, m.role, m.content, m.tool, COALESCE(m.run_id::text, ''), m.artifact_path, m.created_at,
				COALESCE(program_images.content, '')
			FROM agent_conversation_messages m
			`+joinProgramImages+`
			WHERE m.org_id=$1 AND m.workspace_id=$2 AND m.conversation_id=$3
			  AND NOT (m.role='tool' AND m.tool IN ($4,$5))
			ORDER BY m.seq
		`, orgID, workspaceID, conversationID, personalAppSkillContextTool, programImagesTool)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item Message
			var encodedImages string
			if err := rows.Scan(&item.ID, &item.Role, &item.Content, &item.Tool,
				&item.RunID, &item.ArtifactPath, &item.CreatedAt, &encodedImages); err != nil {
				return err
			}
			if item.ID == legacyMessageID {
				item.Content = visible
			}
			item.Images, err = decodeProgramImages(encodedImages)
			if err != nil {
				return err
			}
			conversation.Messages = append(conversation.Messages, item)
		}
		if err := rows.Err(); err != nil {
			return err
		}

		var latest LatestRun
		err = tx.QueryRow(ctx, `
			SELECT id, status, error_message FROM agent_conversation_runs
			WHERE org_id=$1 AND workspace_id=$2 AND conversation_id=$3
			ORDER BY created_at DESC, id DESC
			LIMIT 1
		`, orgID, workspaceID, conversationID).Scan(&latest.ID, &latest.Status, &latest.Error)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		conversation.LatestRun = &latest
		return nil
	})
	if err != nil {
		return Conversation{}, err
	}
	return conversation, nil
}

// liveActiveRun reports whether a conversation has a turn that still blocks
// directory rebinding or deletion. A running turn whose lease already expired
// cannot be renewed by any worker, so it no longer blocks.
func liveActiveRun(ctx context.Context, tx pgx.Tx, orgID, workspaceID, ownerID, conversationID string) (bool, error) {
	var active bool
	err := tx.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM agent_conversation_runs
			WHERE org_id=$1 AND workspace_id=$2 AND owner_user_id=$3
			  AND conversation_id=$4
			  AND (status='queued' OR (status='running' AND lease_until > now()))
		)
	`, orgID, workspaceID, ownerID, conversationID).Scan(&active)
	return active, err
}

// PatchConversation archives, restores, or rebinds the directory of one owned
// conversation. Archiving is allowed while a turn is running so the transcript
// is preserved; changing the directory requires the conversation to have no
// live turn because the worker resolves files against it. Personal-app
// conversations never change directories.
func (s *Store) PatchConversation(
	ctx context.Context, orgID, workspaceID, userID, actorID, traceID, conversationID string,
	patch ConversationPatch,
) error {
	if !validUUID(conversationID) {
		return ErrConversationNotFound
	}
	return db.WithTenant(ctx, s.pool, orgID, func(tx pgx.Tx) error {
		ownerID, err := requireOwnedWorkspace(ctx, tx, orgID, workspaceID, userID)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			SELECT pg_advisory_xact_lock(hashtextextended($1, 0))
		`, workspaceID+"|agent-dialog"); err != nil {
			return err
		}

		var kind string
		err = tx.QueryRow(ctx, `
			SELECT kind FROM agent_conversations
			WHERE id=$1 AND org_id=$2 AND workspace_id=$3 AND owner_user_id=$4
			FOR UPDATE
		`, conversationID, orgID, workspaceID, ownerID).Scan(&kind)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrConversationNotFound
		}
		if err != nil {
			return err
		}
		if patch.Archived == nil && patch.Directory == nil {
			return invalid("archived or directory is required")
		}

		if patch.Directory != nil {
			directory, err := normalizeDirectory(*patch.Directory)
			if err != nil {
				return err
			}
			if kind == ConversationKindPersonalAppBuild {
				return invalid("directory cannot be changed for a personal app conversation")
			}
			active, err := liveActiveRun(ctx, tx, orgID, workspaceID, ownerID, conversationID)
			if err != nil {
				return err
			}
			if active {
				return ErrTurnActive
			}
			if _, err := tx.Exec(ctx, `
				UPDATE agent_conversations SET directory=$5
				WHERE id=$1 AND org_id=$2 AND workspace_id=$3 AND owner_user_id=$4
			`, conversationID, orgID, workspaceID, ownerID, directory); err != nil {
				return err
			}
			if err := store.InsertAudit(ctx, tx, orgID, actorID, "cloud_agent.conversation.directory",
				"agent_conversation", conversationID, "", traceID); err != nil {
				return err
			}
		}

		if patch.Archived != nil {
			action := "cloud_agent.conversation.archive"
			value := "now()"
			if !*patch.Archived {
				action = "cloud_agent.conversation.unarchive"
				value = "NULL"
			}
			if _, err := tx.Exec(ctx, `
				UPDATE agent_conversations SET archived_at=`+value+`
				WHERE id=$1 AND org_id=$2 AND workspace_id=$3 AND owner_user_id=$4
			`, conversationID, orgID, workspaceID, ownerID); err != nil {
				return err
			}
			if err := store.InsertAudit(ctx, tx, orgID, actorID, action,
				"agent_conversation", conversationID, "", traceID); err != nil {
				return err
			}
		}
		return nil
	})
}

// DeleteConversation permanently removes one owned conversation. Runs and
// messages are removed by the ON DELETE CASCADE foreign keys; a live turn
// blocks deletion so a worker never writes into a deleted conversation.
func (s *Store) DeleteConversation(
	ctx context.Context, orgID, workspaceID, userID, actorID, traceID, conversationID string,
) error {
	if !validUUID(conversationID) {
		return ErrConversationNotFound
	}
	return db.WithTenant(ctx, s.pool, orgID, func(tx pgx.Tx) error {
		ownerID, err := requireOwnedWorkspace(ctx, tx, orgID, workspaceID, userID)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			SELECT pg_advisory_xact_lock(hashtextextended($1, 0))
		`, workspaceID+"|agent-dialog"); err != nil {
			return err
		}

		var lockedID string
		err = tx.QueryRow(ctx, `
			SELECT id FROM agent_conversations
			WHERE id=$1 AND org_id=$2 AND workspace_id=$3 AND owner_user_id=$4
			FOR UPDATE
		`, conversationID, orgID, workspaceID, ownerID).Scan(&lockedID)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrConversationNotFound
		}
		if err != nil {
			return err
		}

		active, err := liveActiveRun(ctx, tx, orgID, workspaceID, ownerID, conversationID)
		if err != nil {
			return err
		}
		if active {
			return ErrTurnActive
		}

		if _, err := tx.Exec(ctx, `
			DELETE FROM agent_conversations
			WHERE id=$1 AND org_id=$2 AND workspace_id=$3 AND owner_user_id=$4
		`, conversationID, orgID, workspaceID, ownerID); err != nil {
			return err
		}
		return store.InsertAudit(ctx, tx, orgID, actorID, "cloud_agent.conversation.delete",
			"agent_conversation", conversationID, "", traceID)
	})
}
