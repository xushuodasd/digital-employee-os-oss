package dialogstore

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"path"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Personal-app idempotency scopes are separate from the ordinary dialog scopes
// ("conversation" and "conversation:<id>"), so the same Idempotency-Key can be
// used by both surfaces without one replaying the other.
const (
	personalAppEnqueueScope        = "personal_app:enqueue"
	personalAppMessageScope        = "personal_app:"
	personalAppSkillScope          = "personal_app:dialog_skill"
	personalAppSkillContextTool    = "internal.personal_app_build_context"
	personalAppSkillContextHeading = "\n\n此前用户消息（供理解本次需求，最近在前）：\n"
)

// normalizePersonalAppID accepts only a platform-generated app UUID and returns
// its canonical text form so it matches app_id::text in later binding checks.
func normalizePersonalAppID(raw string) (string, error) {
	parsed, err := uuid.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", invalid("appId must be a UUID")
	}
	return parsed.String(), nil
}

// normalizePersonalAppProjectID accepts only a canonical workspace-relative
// project directory. The volume layer still resolves it through its own
// authorization; this rejects absolute paths, traversal and host separators
// before the id is persisted with the run.
func normalizePersonalAppProjectID(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" || len(value) > MaxProjectIDLen || strings.ContainsFunc(value, unicode.IsControl) {
		return "", invalid("projectId is required and must be at most %d characters", MaxProjectIDLen)
	}
	if strings.Contains(value, "\\") || path.IsAbs(value) || strings.HasPrefix(value, "/") {
		return "", invalid("projectId must use forward slashes relative to the workspace")
	}
	cleaned := path.Clean(value)
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, "../") {
		return "", invalid("projectId must stay inside the workspace")
	}
	return cleaned, nil
}

// derivedProjectID is the fixed project directory for a new app. It is derived
// from the platform-generated app id, so create mode never trusts a caller
// project path.
func derivedProjectID(appID string) string {
	return personalAppProjectRoot + "/" + appID
}

// personalAppRequestHash binds every explicit intent field to the idempotency
// key. NUL separators keep the canonical fields unambiguous; the normalized
// message cannot contain NUL.
func personalAppRequestHash(mode PersonalAppTurnMode, appID, projectID string, expectedVersion int, message string) string {
	digest := sha256.New()
	for _, part := range []string{
		PurposePersonalAppBuild,
		string(mode),
		appID,
		projectID,
		strconv.Itoa(expectedVersion),
		message,
	} {
		_, _ = digest.Write([]byte(part))
		_, _ = digest.Write([]byte{0})
	}
	return hex.EncodeToString(digest.Sum(nil))
}

// lookupPersonalAppReplay returns the run previously accepted for a personal-app
// idempotency scope, including the durable app binding.
func lookupPersonalAppReplay(
	ctx context.Context, tx pgx.Tx, orgID, workspaceID, ownerID, scope, clientKey string,
) (PersonalAppTurn, string, error) {
	var turn PersonalAppTurn
	var hash string
	err := tx.QueryRow(ctx, `
		SELECT conversation_id, id, request_hash, app_id::text, project_id, expected_app_version
		FROM agent_conversation_runs
		WHERE org_id=$1 AND workspace_id=$2 AND owner_user_id=$3
		  AND idempotency_scope=$4 AND client_key=$5 AND purpose=$6
	`, orgID, workspaceID, ownerID, scope, clientKey, PurposePersonalAppBuild).Scan(
		&turn.ConversationID, &turn.RunID, &hash, &turn.AppID, &turn.ProjectID, &turn.ExpectedVersion,
	)
	return turn, hash, err
}

// requirePersonalAppOwned verifies that an app id is already bound to this exact
// org, workspace and owner by a previous personal-app run, and that the caller
// supplied the same project directory. Runs are the authorization ledger for
// app binding because the app and version tables are owned by another module;
// this check never trusts a caller-supplied app id for a new binding.
func requirePersonalAppOwned(
	ctx context.Context, tx pgx.Tx, orgID, workspaceID, ownerID, appID, projectID string,
) error {
	var boundProject string
	err := tx.QueryRow(ctx, `
		SELECT project_id FROM agent_conversation_runs
		WHERE org_id=$1 AND workspace_id=$2 AND owner_user_id=$3
		  AND purpose=$4 AND app_id=$5
		ORDER BY created_at, id
		LIMIT 1
	`, orgID, workspaceID, ownerID, PurposePersonalAppBuild, appID).Scan(&boundProject)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrPersonalAppNotFound
	}
	if err != nil {
		return err
	}
	if boundProject != projectID {
		return ErrPersonalAppBindingMismatch
	}
	return lockAppBuildEnqueue(ctx, tx, orgID, ownerID, appID)
}

func lockAppBuildEnqueue(ctx context.Context, tx pgx.Tx, orgID, ownerID, appID string) error {
	if err := store.LockPersonalAppLifecycle(ctx, tx, orgID, appID); err != nil {
		return err
	}
	deleted, err := personalAppWasDeleted(ctx, tx, orgID, ownerID, appID)
	if err != nil {
		return err
	}
	if deleted {
		return ErrPersonalAppNotFound
	}
	return nil
}

// personalAppConversationBinding reads the immutable app/project binding
// from the first leased build in the already-owned conversation.
func personalAppConversationBinding(
	ctx context.Context, tx pgx.Tx, orgID, workspaceID, ownerID, conversationID string,
) (PersonalAppTurn, error) {
	var binding PersonalAppTurn
	err := tx.QueryRow(ctx, `
		SELECT app_id::text, project_id FROM agent_conversation_runs
		WHERE org_id=$1 AND workspace_id=$2 AND owner_user_id=$3
		  AND conversation_id=$4 AND purpose=$5
		ORDER BY created_at, id
		LIMIT 1
	`, orgID, workspaceID, ownerID, conversationID, PurposePersonalAppBuild).Scan(&binding.AppID, &binding.ProjectID)
	if errors.Is(err, pgx.ErrNoRows) {
		return PersonalAppTurn{}, ErrPersonalAppNotFound
	}
	return binding, err
}

// EnqueuePersonalAppTurn starts a new conversation and its first personal-app
// build turn. Create mode generates the app id and project id; update mode
// requires an app/project already bound to this workspace and owner. The run is
// persisted with purpose "personal_app_build" and a request hash separate from
// the ordinary dialog idempotency scopes.
func (s *Store) EnqueuePersonalAppTurn(
	ctx context.Context, orgID, workspaceID, userID, actorID, traceID, clientKey string,
	input PersonalAppTurnInput,
) (PersonalAppTurn, error) {
	return s.enqueuePersonalApp(ctx, orgID, workspaceID, userID, actorID, traceID, clientKey, input, nil)
}

// EnqueuePersonalAppFromDialog starts a separate personal app build using the
// claimed ordinary run's own user message. No model argument determines its
// owner, app, project, requirements, or replay key.
func (s *Store) EnqueuePersonalAppFromDialog(ctx context.Context, source Job) (PersonalAppTurn, error) {
	if jobPurpose(source) != PurposeConversation {
		return PersonalAppTurn{}, ErrLeaseLost
	}
	return s.enqueuePersonalApp(ctx, source.OrgID, source.WorkspaceID, source.OwnerID, source.OwnerID,
		source.RunID, source.RunID, PersonalAppTurnInput{Mode: PersonalAppCreate}, &source)
}

// HasPersonalAppForDialog advertises revision only for the current leased
// ordinary turn and a candidate previously built from that same conversation.
func (s *Store) HasPersonalAppForDialog(ctx context.Context, source Job) (bool, error) {
	if jobPurpose(source) != PurposeConversation {
		return false, ErrLeaseLost
	}
	var linked bool
	err := db.WithPersonalAppOwner(ctx, s.pool, source.OrgID, source.OwnerID, func(tx pgx.Tx) error {
		_, child, err := personalAppRevisionTarget(ctx, tx, source)
		linked = child != ""
		return err
	})
	return linked, err
}

// EnqueuePersonalAppRevisionFromDialog appends to the linked project's own
// build history. Model arguments never supply a project, path, or app id.
func (s *Store) EnqueuePersonalAppRevisionFromDialog(ctx context.Context, source Job) (PersonalAppTurn, error) {
	if jobPurpose(source) != PurposeConversation {
		return PersonalAppTurn{}, ErrLeaseLost
	}
	return s.appendConversationTurn(ctx, source.OrgID, source.WorkspaceID, source.OwnerID, source.OwnerID,
		source.RunID, "", source.RunID, "", appendOptions{routeByKind: true, buildEnabled: true, revisionSource: &source})
}

// Select the latest receipt first, then validate its platform-owned relationship
// through the original parent run key. A missing/deleted recent project must
// never redirect a revision to an older app in the same conversation.
func personalAppRevisionTarget(ctx context.Context, tx pgx.Tx, source Job) (message, childID string, err error) {
	err = tx.QueryRow(ctx, `
		SELECT current_message.content, COALESCE((
			SELECT child.conversation_id::text
			FROM (
				SELECT m.run_id FROM agent_conversation_messages m
				WHERE m.org_id=r.org_id AND m.workspace_id=r.workspace_id AND m.conversation_id=r.conversation_id
				  AND m.role='tool' AND m.tool='build_personal_app' AND m.seq<current_message.seq
				ORDER BY m.seq DESC LIMIT 1
			) receipt
			JOIN agent_conversation_runs child ON child.org_id=r.org_id AND child.workspace_id=r.workspace_id
			  AND child.owner_user_id=r.owner_user_id AND child.purpose='personal_app_build'
			  AND child.idempotency_scope=$7 AND child.client_key=receipt.run_id::text
			JOIN agent_conversations c ON c.id=child.conversation_id AND c.org_id=r.org_id
			  AND c.workspace_id=r.workspace_id AND c.owner_user_id=r.owner_user_id
			  AND c.kind='personal_app_build' AND c.archived_at IS NULL
			JOIN personal_apps a ON a.id=child.app_id AND a.org_id=r.org_id
			  AND a.owner_user_id=r.owner_user_id AND a.workspace_id=r.workspace_id
			WHERE EXISTS (SELECT 1 FROM personal_app_versions v WHERE v.app_id=a.id
				AND v.org_id=a.org_id AND v.owner_user_id=a.owner_user_id)
		), '')
		FROM agent_conversation_runs r
		JOIN agent_conversation_messages current_message ON current_message.run_id=r.id
		  AND current_message.org_id=r.org_id AND current_message.workspace_id=r.workspace_id
		  AND current_message.conversation_id=r.conversation_id AND current_message.role='user'
		WHERE r.id=$1 AND r.lease_id=$2 AND r.conversation_id=$3 AND r.workspace_id=$4
		  AND r.org_id=$5 AND r.owner_user_id=$6 AND r.purpose='conversation'
		  AND r.status='running' AND r.lease_until>clock_timestamp() AND `+runScopePredicate+`
		FOR UPDATE OF r
	`, source.RunID, source.LeaseID, source.ConversationID, source.WorkspaceID, source.OrgID,
		source.OwnerID, personalAppSkillScope).Scan(&message, &childID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", ErrLeaseLost
	}
	return message, childID, err
}

func (s *Store) enqueuePersonalApp(
	ctx context.Context, orgID, workspaceID, userID, actorID, traceID, clientKey string,
	input PersonalAppTurnInput, source *Job,
) (PersonalAppTurn, error) {
	encodedImages, err := encodeProgramImages(input.Images)
	if err != nil {
		return PersonalAppTurn{}, err
	}
	// HTTP callers provide their message. The skill obtains its already
	// normalized source from durable history after locking the parent.
	if source == nil {
		message, _, err := normalizeMessage(input.Message)
		if err != nil {
			return PersonalAppTurn{}, err
		}
		input.Message = message
	}
	key, err := normalizeClientKey(clientKey)
	if err != nil {
		return PersonalAppTurn{}, err
	}

	create := input.Mode == PersonalAppCreate
	var appID, projectID string
	switch input.Mode {
	case PersonalAppCreate:
		if strings.TrimSpace(input.AppID) != "" {
			return PersonalAppTurn{}, invalid("appId is platform-generated and must be empty when creating an app")
		}
		if strings.TrimSpace(input.ProjectID) != "" {
			return PersonalAppTurn{}, invalid("projectId is platform-generated and must be empty when creating an app")
		}
		if input.ExpectedVersion != 0 {
			return PersonalAppTurn{}, invalid("expectedVersion must be 0 when creating an app")
		}
	case PersonalAppUpdate:
		appID, err = normalizePersonalAppID(input.AppID)
		if err != nil {
			return PersonalAppTurn{}, err
		}
		projectID, err = normalizePersonalAppProjectID(input.ProjectID)
		if err != nil {
			return PersonalAppTurn{}, err
		}
		if input.ExpectedVersion < 0 {
			return PersonalAppTurn{}, invalid("expectedVersion must not be negative")
		}
	default:
		return PersonalAppTurn{}, invalid("mode must be create or update")
	}

	scope := personalAppEnqueueScope
	if source != nil {
		scope = personalAppSkillScope
	}
	var turn PersonalAppTurn
	err = db.WithTenant(ctx, s.pool, orgID, func(tx pgx.Tx) error {
		ownerID, err := requireOwnedWorkspace(ctx, tx, orgID, workspaceID, userID)
		if err != nil {
			return err
		}
		// Serialize app creation for this workspace so a retried key cannot
		// generate two app ids and the active-run cap cannot be overshot.
		if _, err := tx.Exec(ctx, `
			SELECT pg_advisory_xact_lock(hashtextextended($1, 0))
		`, workspaceID+"|agent-dialog"); err != nil {
			return err
		}

		message, inherited := input.Message, ""
		if source != nil {
			var err error
			message, inherited, err = lockBuildRequest(ctx, tx, *source)
			if err != nil {
				return err
			}
		}
		requestHash := personalAppRequestHash(input.Mode, appID, projectID, input.ExpectedVersion, message+inherited)
		requestHash = imageBoundHash(requestHash, encodedImages)
		existing, existingHash, err := lookupPersonalAppReplay(
			ctx, tx, orgID, workspaceID, ownerID, scope, key,
		)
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

		if create {
			appID = uuid.NewString()
			projectID = derivedProjectID(appID)
		} else if err := requirePersonalAppOwned(
			ctx, tx, orgID, workspaceID, ownerID, appID, projectID,
		); err != nil {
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
			INSERT INTO agent_conversations(org_id, owner_user_id, workspace_id, title, kind)
			VALUES($1,$2,$3,$4,$5)
			RETURNING id
		`, orgID, ownerID, workspaceID, deriveTitle(message),
			ConversationKindPersonalAppBuild).Scan(&conversationID); err != nil {
			return err
		}

		var runID string
		if err := tx.QueryRow(ctx, `
			INSERT INTO agent_conversation_runs(
				org_id, owner_user_id, workspace_id, conversation_id,
				purpose, app_id, project_id, expected_app_version,
				idempotency_scope, client_key, request_hash
			) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
			RETURNING id
		`, orgID, ownerID, workspaceID, conversationID,
			PurposePersonalAppBuild, appID, projectID, input.ExpectedVersion,
			scope, key, requestHash).Scan(&runID); err != nil {
			return err
		}

		if _, err := tx.Exec(ctx, `
			INSERT INTO agent_conversation_messages(
				org_id, workspace_id, conversation_id, run_id, role, content
			) VALUES($1,$2,$3,$4,'user',$5)
		`, orgID, workspaceID, conversationID, runID, message); err != nil {
			return err
		}
		if err := recordProgramImages(ctx, tx, orgID, workspaceID, conversationID, runID, encodedImages); err != nil {
			return err
		}
		if inherited != "" {
			if _, err := tx.Exec(ctx, `
				INSERT INTO agent_conversation_messages(
					org_id, workspace_id, conversation_id, run_id, role, content, tool
				) VALUES($1,$2,$3,$4,'tool',$5,$6)
			`, orgID, workspaceID, conversationID, runID, inherited, personalAppSkillContextTool); err != nil {
				return err
			}
		}

		turn = PersonalAppTurn{
			ConversationID:  conversationID,
			RunID:           runID,
			AppID:           appID,
			ProjectID:       projectID,
			ExpectedVersion: input.ExpectedVersion,
		}
		if source != nil {
			if err := recordAppReceipt(ctx, tx, *source, "build_personal_app", turn.BuildReceipt()); err != nil {
				return err
			}
		}
		return store.InsertAudit(ctx, tx, orgID, actorID, "cloud_agent.personal_app.enqueue",
			"agent_conversation", conversationID, "", traceID)
	})
	if err != nil {
		return PersonalAppTurn{}, err
	}
	return turn, nil
}

// BuildReceipt links the source transcript to the independently leased build.
// ConversationID is a platform-generated, canonical database UUID.
func (turn PersonalAppTurn) BuildReceipt() string {
	return `{"status":"queued","conversationId":"` + turn.ConversationID + `"}`
}

func recordAppReceipt(ctx context.Context, tx pgx.Tx, source Job, tool, content string) error {
	tag, err := tx.Exec(ctx, `
		INSERT INTO agent_conversation_messages(org_id, workspace_id, conversation_id, run_id, role, tool, content)
		SELECT r.org_id, r.workspace_id, r.conversation_id, r.id, 'tool', $7, $8
		FROM agent_conversation_runs r WHERE r.id=$1 AND r.lease_id=$2 AND r.conversation_id=$3
		  AND r.workspace_id=$4 AND r.org_id=$5 AND r.owner_user_id=$6 AND r.purpose='conversation'
		  AND r.status='running' AND r.lease_until>clock_timestamp() AND `+runScopePredicate,
		source.RunID, source.LeaseID, source.ConversationID, source.WorkspaceID, source.OrgID, source.OwnerID, tool, content)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrLeaseLost
	}
	return err
}

func lockBuildRequest(ctx context.Context, tx pgx.Tx, job Job) (message, inherited string, err error) {
	var seq int64
	err = tx.QueryRow(ctx, `
		SELECT m.content, m.seq FROM agent_conversation_runs r
		JOIN agent_conversation_messages m ON m.org_id=r.org_id AND m.workspace_id=r.workspace_id
			AND m.conversation_id=r.conversation_id AND m.run_id=r.id AND m.role='user'
		WHERE r.id=$1 AND r.lease_id=$2 AND r.conversation_id=$3 AND r.workspace_id=$4
			AND r.org_id=$5 AND r.owner_user_id=$6 AND r.purpose='conversation'
			AND r.status='running' AND r.lease_until > clock_timestamp()
			AND `+runScopePredicate+`
		FOR UPDATE OF r
	`, job.RunID, job.LeaseID, job.ConversationID, job.WorkspaceID, job.OrgID, job.OwnerID).Scan(&message, &seq)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", ErrLeaseLost
	}
	if err != nil {
		return "", "", err
	}
	// Only the user's earlier messages can supplement a follow-up such as
	// "build what we just discussed". Bound these separately so that the
	// full current request always survives the normal input-size limit.
	remaining := MaxMessageRunes - utf8.RuneCountInString(message) - utf8.RuneCountInString(personalAppSkillContextHeading)
	if remaining <= 0 {
		return message, "", nil
	}
	rows, err := tx.Query(ctx, `
		SELECT left(content, 1200) FROM agent_conversation_messages
		WHERE org_id=$1 AND workspace_id=$2 AND conversation_id=$3 AND seq<$4 AND role='user'
		ORDER BY seq DESC LIMIT 4
	`, job.OrgID, job.WorkspaceID, job.ConversationID, seq)
	if err != nil {
		return "", "", err
	}
	contextMessages, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil || len(contextMessages) == 0 {
		return message, "", err
	}
	return message, personalAppSkillContextHeading + truncateRunes(strings.Join(contextMessages, "\n"), remaining), nil
}

// AppendPersonalAppTurn adds the next build turn to an existing personal-app
// conversation. The conversation must already be bound to the supplied app and
// project; an ordinary conversation cannot be upgraded by message text or model
// output. Idempotency is scoped to the conversation but separate from the
// ordinary "conversation:<id>" scope.
func (s *Store) AppendPersonalAppTurn(
	ctx context.Context, orgID, workspaceID, userID, actorID, traceID, conversationID, clientKey string,
	input PersonalAppTurnInput,
) (PersonalAppTurn, error) {
	if input.Mode != PersonalAppUpdate {
		return PersonalAppTurn{}, invalid("mode must be update when appending to a personal app conversation")
	}
	appID, err := normalizePersonalAppID(input.AppID)
	if err != nil {
		return PersonalAppTurn{}, err
	}
	projectID, err := normalizePersonalAppProjectID(input.ProjectID)
	if err != nil {
		return PersonalAppTurn{}, err
	}
	if input.ExpectedVersion < 0 {
		return PersonalAppTurn{}, invalid("expectedVersion must not be negative")
	}
	input.AppID, input.ProjectID = appID, projectID
	return s.appendConversationTurn(ctx, orgID, workspaceID, userID, actorID, traceID, conversationID, clientKey, input.Message,
		appendOptions{requestedApp: &input, images: input.Images})
}
