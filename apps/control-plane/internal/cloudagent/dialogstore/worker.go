package dialogstore

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// runScopePredicate re-checks the tenant, active owner, personal workspace and
// conversation binding for an already selected run alias r. Worker methods run
// on the table-owner connection, so this predicate is part of the fence.
const runScopePredicate = `
	EXISTS (
		SELECT 1 FROM users u
		WHERE u.id = r.owner_user_id AND u.org_id = r.org_id AND u.status = 'active'
	)
	AND EXISTS (
		SELECT 1 FROM workspaces w
		WHERE w.id = r.workspace_id AND w.org_id = r.org_id
		  AND w.owner_user_id = r.owner_user_id AND w.kind = 'personal'
	)
	AND EXISTS (
		SELECT 1 FROM agent_conversations c
		WHERE c.id = r.conversation_id AND c.org_id = r.org_id
		  AND c.workspace_id = r.workspace_id AND c.owner_user_id = r.owner_user_id
	)`

// jobPurpose returns the durable purpose bound to a claimed job. A job built by
// an older caller without a purpose is treated as an ordinary conversation; an
// unknown purpose never matches a row and therefore fails closed.
func jobPurpose(job Job) string {
	if job.Purpose == "" {
		return PurposeConversation
	}
	return job.Purpose
}

// Claim reaps expired conversation leases and atomically claims one queued
// ordinary conversation turn. Personal-app builds have a different purpose and
// are only claimable through ClaimPersonalApp, so an existing dialog worker can
// never execute an app build as a normal chat turn.
//
// Reaping marks an expired running turn failed with an explicit uncertainty
// message and appends that message to the transcript in the same statement; it
// is never requeued, because a conversational turn may already have performed an
// external action. A queued turn is claimable when its owner is active, its
// workspace is personal and owned by that user, and the workspace is either
// unassigned or assigned to nodeID. Stopped workspaces are claimable; node
// assignment is independent of desired_state.
func (s *Store) Claim(ctx context.Context, nodeID string, lease time.Duration) (*Job, error) {
	return s.claim(ctx, nodeID, lease, PurposeConversation)
}

// ClaimPersonalApp claims one queued personal-app build for nodeID. It is a
// separate entry point so a worker explicitly declares that it can execute the
// personal-app purpose before it receives app/project/version bindings. Until
// such a worker is deployed these runs stay queued and are never executed as
// ordinary dialog turns.
func (s *Store) ClaimPersonalApp(ctx context.Context, nodeID string, lease time.Duration) (*Job, error) {
	return s.claim(ctx, nodeID, lease, PurposePersonalAppBuild)
}

// claim is the shared purpose-scoped lease acquisition. The purpose is fixed by
// the caller, never supplied by a client or inferred from conversation content.
func (s *Store) claim(ctx context.Context, nodeID string, lease time.Duration, purpose string) (*Job, error) {
	if lease <= 0 {
		lease = DefaultLeaseTTL
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Reap expired leases for this purpose only. The terminal status and its
	// user-visible assistant error message commit together, so failed history
	// does not disappear when the next turn becomes the latest run.
	if _, err := tx.Exec(ctx, `
		WITH expired AS (
			UPDATE agent_conversation_runs SET
				status='failed',
				error_message='执行已中断，结果可能未知，请重试',
				lease_id=NULL, lease_until=NULL, finished_at=now(), updated_at=now()
			WHERE status='running' AND lease_until <= now() AND purpose=$1
			RETURNING org_id, workspace_id, conversation_id, id
		)
		INSERT INTO agent_conversation_messages(
			org_id, workspace_id, conversation_id, run_id, role, content
		)
		SELECT org_id, workspace_id, conversation_id, id, 'assistant',
		       '执行已中断，结果可能未知，请重试'
		FROM expired
	`, purpose); err != nil {
		return nil, err
	}

	var job Job
	err = tx.QueryRow(ctx, `
		WITH next AS (
			SELECT r.id AS candidate_id
			FROM agent_conversation_runs r
			WHERE r.status='queued' AND r.available_at <= now()
			  AND r.purpose=$3
			  AND (r.purpose <> 'personal_app_build' OR (
				r.app_id IS NOT NULL AND r.project_id IS NOT NULL
				AND r.expected_app_version IS NOT NULL
			  ))
			  AND EXISTS (
				SELECT 1 FROM users u
				WHERE u.id = r.owner_user_id AND u.org_id = r.org_id AND u.status = 'active'
			  )
			  AND EXISTS (
				SELECT 1 FROM workspaces w
				WHERE w.id = r.workspace_id AND w.org_id = r.org_id
				  AND w.owner_user_id = r.owner_user_id AND w.kind = 'personal'
				  AND (w.node_id = '' OR w.node_id = $1)
			  )
			  AND EXISTS (
				SELECT 1 FROM agent_conversations c
				WHERE c.id = r.conversation_id AND c.org_id = r.org_id
				  AND c.workspace_id = r.workspace_id AND c.owner_user_id = r.owner_user_id
			  )
			ORDER BY r.created_at, r.id
			LIMIT 1
			FOR UPDATE OF r SKIP LOCKED
		)
		UPDATE agent_conversation_runs r SET
			status='running', lease_id=gen_random_uuid(),
			lease_until=now()+($2::int * interval '1 second'),
			attempts=r.attempts+1, started_at=COALESCE(r.started_at, now()), updated_at=now()
		FROM next WHERE r.id=next.candidate_id
		RETURNING r.id, r.conversation_id, r.workspace_id, r.org_id, r.owner_user_id, r.lease_id,
			r.purpose, COALESCE(r.app_id::text, ''), COALESCE(r.project_id, ''),
			COALESCE(r.expected_app_version, 0),
			COALESCE((SELECT c.directory FROM agent_conversations c WHERE c.id=r.conversation_id), '')
	`, nodeID, int(lease.Seconds()), purpose).Scan(
		&job.RunID, &job.ConversationID, &job.WorkspaceID, &job.OrgID, &job.OwnerID, &job.LeaseID,
		&job.Purpose, &job.AppID, &job.ProjectID, &job.ExpectedVersion, &job.Directory,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, tx.Commit(ctx)
	}
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &job, nil
}

// Renew extends the lease only while the exact run, tenant, owner, workspace,
// purpose and conversation binding still holds. A disabled owner or missing
// workspace stops the heartbeat and therefore the executor.
func (s *Store) Renew(ctx context.Context, job Job, lease time.Duration) error {
	if lease <= 0 {
		lease = DefaultLeaseTTL
	}
	tag, err := s.pool.Exec(ctx, `
		UPDATE agent_conversation_runs r SET
			lease_until=now()+($8::int * interval '1 second'), updated_at=now()
		WHERE r.id=$1 AND r.lease_id=$2 AND r.conversation_id=$3
		  AND r.workspace_id=$4 AND r.org_id=$5 AND r.owner_user_id=$6
		  AND r.purpose=$7
		  AND r.status='running' AND r.lease_until > now()
		  AND `+runScopePredicate,
		job.RunID, job.LeaseID, job.ConversationID,
		job.WorkspaceID, job.OrgID, job.OwnerID, jobPurpose(job), int(lease.Seconds()),
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrLeaseLost
	}
	return nil
}

// CheckLease is the read-only fence the worker calls before a model turn or a
// tool effect.
func (s *Store) CheckLease(ctx context.Context, job Job) error {
	var active bool
	err := s.pool.QueryRow(ctx, `
		SELECT true FROM agent_conversation_runs r
		WHERE r.id=$1 AND r.lease_id=$2 AND r.conversation_id=$3
		  AND r.workspace_id=$4 AND r.org_id=$5 AND r.owner_user_id=$6
		  AND r.purpose=$7
		  AND r.status='running' AND r.lease_until > now()
		  AND `+runScopePredicate,
		job.RunID, job.LeaseID, job.ConversationID,
		job.WorkspaceID, job.OrgID, job.OwnerID, jobPurpose(job),
	).Scan(&active)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrLeaseLost
	}
	return err
}

// History returns the transcript in stable insertion order, fenced by the active
// lease so a stale worker cannot build a new model turn.
func (s *Store) History(ctx context.Context, job Job) ([]Message, error) {
	if err := s.CheckLease(ctx, job); err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx, `
		SELECT m.id, m.role, m.content || COALESCE(inherited.content, ''),
			m.tool, COALESCE(m.run_id::text, ''), m.artifact_path, m.created_at,
			COALESCE(program_images.content, '')
		FROM (
			SELECT id, seq, role, content, tool, run_id, artifact_path, created_at
			FROM agent_conversation_messages
			WHERE org_id=$1 AND workspace_id=$2 AND conversation_id=$3
			  AND NOT (role='tool' AND tool IN ($5,$6))
			ORDER BY seq DESC
			LIMIT $4
		) m
		LEFT JOIN LATERAL (
			SELECT ctx.content FROM agent_conversation_messages ctx
			JOIN agent_conversation_runs r ON r.id=ctx.run_id AND r.org_id=ctx.org_id
			  AND r.workspace_id=ctx.workspace_id AND r.conversation_id=ctx.conversation_id
			  AND r.purpose='personal_app_build' AND r.idempotency_scope=$7
			WHERE m.role='user' AND ctx.run_id=m.run_id AND ctx.org_id=$1
			  AND ctx.workspace_id=$2 AND ctx.conversation_id=$3 AND ctx.role='tool' AND ctx.tool=$6
			ORDER BY ctx.seq LIMIT 1
		) inherited ON true
		`+joinProgramImages+`
		ORDER BY m.seq
	`, job.OrgID, job.WorkspaceID, job.ConversationID, MaxHistoryMessages, programImagesTool, personalAppSkillContextTool, personalAppSkillScope)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	messages := make([]Message, 0)
	for rows.Next() {
		var item Message
		var encodedImages string
		if err := rows.Scan(&item.ID, &item.Role, &item.Content, &item.Tool,
			&item.RunID, &item.ArtifactPath, &item.CreatedAt, &encodedImages); err != nil {
			return nil, err
		}
		item.Images, err = decodeProgramImages(encodedImages)
		if err != nil {
			return nil, err
		}
		messages = append(messages, item)
	}
	return messages, rows.Err()
}

// RecordTool appends one tool result under the active lease. Tool output is
// bounded and NUL-stripped before storage.
func (s *Store) RecordTool(ctx context.Context, job Job, tool, content, artifactPath string) error {
	toolName, err := normalizeTool(tool)
	if err != nil {
		return err
	}
	if toolName == programImagesTool || toolName == personalAppSkillContextTool {
		return invalid("tool name is reserved")
	}
	artifact, err := normalizeArtifactPath(artifactPath)
	if err != nil {
		return err
	}
	body := sanitizeText(content, MaxToolContentRunes)

	tag, err := s.pool.Exec(ctx, `
		INSERT INTO agent_conversation_messages(
			org_id, workspace_id, conversation_id, run_id, role, content, tool, artifact_path
		)
		SELECT r.org_id, r.workspace_id, r.conversation_id, r.id, 'tool', $8, $9, $10
		FROM agent_conversation_runs r
		WHERE r.id=$1 AND r.lease_id=$2 AND r.conversation_id=$3
		  AND r.workspace_id=$4 AND r.org_id=$5 AND r.owner_user_id=$6
		  AND r.purpose=$7
		  AND r.status='running' AND r.lease_until > now()
		  AND `+runScopePredicate+`
		FOR UPDATE OF r
		`,
		job.RunID, job.LeaseID, job.ConversationID,
		job.WorkspaceID, job.OrgID, job.OwnerID, jobPurpose(job),
		body, toolName, artifact,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrLeaseLost
	}
	return nil
}

// Finish completes the turn under the lease. The terminal status and the
// assistant message commit atomically: succeeded appends the reply, failed
// appends a non-empty user-visible reason. Either way the run becomes terminal
// and cannot be retried automatically.
func (s *Store) Finish(ctx context.Context, job Job, status, content string) error {
	if status != StatusSucceeded && status != StatusFailed {
		return invalid("status must be succeeded or failed")
	}
	var assistant string
	if status == StatusSucceeded {
		assistant = sanitizeText(content, MaxReplyRunes)
	} else {
		assistant = sanitizeText(content, MaxErrorRunes)
		if strings.TrimSpace(assistant) == "" {
			assistant = "运行失败，请重试"
		}
	}
	reason := ""
	if status == StatusFailed {
		reason = assistant
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var conversationID, orgID, workspaceID, scope string
	err = tx.QueryRow(ctx, `
		UPDATE agent_conversation_runs r SET
			status=$7, error_message=$8, finished_at=now(),
			lease_id=NULL, lease_until=NULL, updated_at=now()
		WHERE r.id=$1 AND r.lease_id=$2 AND r.conversation_id=$3
		  AND r.workspace_id=$4 AND r.org_id=$5 AND r.owner_user_id=$6
		  AND r.purpose=$9
		  AND r.status='running' AND r.lease_until > now()
		  AND `+runScopePredicate+`
		RETURNING r.conversation_id, r.org_id, r.workspace_id, r.idempotency_scope
	`, job.RunID, job.LeaseID, job.ConversationID,
		job.WorkspaceID, job.OrgID, job.OwnerID, status, reason, jobPurpose(job),
	).Scan(&conversationID, &orgID, &workspaceID, &scope)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrLeaseLost
	}
	if err != nil {
		return err
	}

	if status == StatusSucceeded && jobPurpose(job) == PurposePersonalAppBuild && scope == personalAppSkillScope {
		published, err := publishFirstDialogApp(ctx, tx, job)
		if err != nil {
			return err
		}
		if published {
			assistant = "应用已通过检查并发布到你的 WebOS 桌面。双击图标即可打开。"
		}
	}

	// The terminal status and this message commit together, so the failure
	// reason stays in the durable transcript after a later turn becomes the
	// latest run.
	if _, err := tx.Exec(ctx, `
		INSERT INTO agent_conversation_messages(
			org_id, workspace_id, conversation_id, run_id, role, content
		) VALUES($1,$2,$3,$4,'assistant',$5)
	`, orgID, workspaceID, conversationID, job.RunID, assistant); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		UPDATE agent_conversations SET updated_at=now()
		WHERE id=$1 AND org_id=$2 AND workspace_id=$3 AND owner_user_id=$4
	`, conversationID, orgID, workspaceID, job.OwnerID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
