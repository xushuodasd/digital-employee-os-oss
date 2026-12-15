package dialogstore

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/bootstrap"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func createPersonalWorkspace(t *testing.T, pool *pgxpool.Pool, orgID, ownerID string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(t.Context(), `
		INSERT INTO workspaces(org_id, kind, owner_user_id, runtime_profile_id, desired_state, observed_state)
		VALUES($1, 'personal', $2, 'interactive-default', 'stopped', 'stopped')
		RETURNING id
	`, orgID, ownerID).Scan(&id); err != nil {
		t.Fatalf("create personal workspace: %v", err)
	}
	return id
}

func TestPostgresDialogStore(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	makeOrg := func() bootstrap.Result {
		t.Helper()
		suffix := uuid.NewString()
		result, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
			OrgName: "Dialog integration", OrgSlug: "dialog-" + suffix,
			Email: "owner-" + suffix + "@example.test", Password: "fixture-dialog-password",
			Role: "owner", DisplayName: "Dialog owner",
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if _, err := ownerPool.Exec(context.Background(), "DELETE FROM orgs WHERE id=$1", result.OrgID); err != nil {
				t.Errorf("clean dialog tenant: %v", err)
			}
		})
		return result
	}
	first, second := makeOrg(), makeOrg()
	workspaceID := createPersonalWorkspace(t, ownerPool, first.OrgID, first.UserID)

	api := New(appPool)
	worker := New(ownerPool)

	turn, err := api.CreateConversation(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-create", "create-key", "  总结本周进展  ", "")
	if err != nil {
		t.Fatal(err)
	}
	if !validUUID(turn.ConversationID) || !validUUID(turn.RunID) || turn.ConversationID == turn.RunID {
		t.Fatalf("created turn = %+v", turn)
	}

	replayed, err := api.CreateConversation(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-create", "create-key", "总结本周进展", "")
	if err != nil || replayed != turn {
		t.Fatalf("create replay = %+v, %v", replayed, err)
	}
	if _, err := api.CreateConversation(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-create", "create-key", "另一条消息", ""); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("create conflict err = %v", err)
	}
	if _, err := api.CreateConversation(ctx, second.OrgID, workspaceID, second.UserID, second.UserID,
		"trace-cross", "cross-key", "越权", ""); !errors.Is(err, ErrWorkspaceForbidden) {
		t.Fatalf("cross-tenant create err = %v", err)
	}
	if _, err := api.GetConversation(ctx, first.OrgID, workspaceID, second.UserID,
		turn.ConversationID); !errors.Is(err, ErrWorkspaceForbidden) {
		t.Fatalf("cross-owner read err = %v", err)
	}

	// Concurrent same-key creates must collapse to one conversation and run.
	const concurrentKey = "concurrent-key"
	turns := make(chan Turn, 2)
	errs := make(chan error, 2)
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			created, err := api.CreateConversation(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
				"trace-concurrent", concurrentKey, "并发创建", "")
			if err != nil {
				errs <- err
				return
			}
			turns <- created
		}()
	}
	wg.Wait()
	close(turns)
	close(errs)
	for err := range errs {
		t.Fatalf("concurrent create: %v", err)
	}
	var concurrent []Turn
	for created := range turns {
		concurrent = append(concurrent, created)
	}
	if len(concurrent) != 2 || concurrent[0] != concurrent[1] {
		t.Fatalf("concurrent creates = %+v", concurrent)
	}
	// Retire the concurrent turn so later claims observe only one queued turn.
	if _, err := ownerPool.Exec(ctx, `
		UPDATE agent_conversation_runs
		SET status='failed', error_message='并发校验完成', finished_at=now(), updated_at=now()
		WHERE id=$1
	`, concurrent[0].RunID); err != nil {
		t.Fatal(err)
	}

	list, err := api.ListConversations(ctx, first.OrgID, workspaceID, first.UserID, 10, ConversationStatusActive)
	if err != nil || len(list) != 2 {
		t.Fatalf("conversation list = %+v, %v", list, err)
	}

	// A conversation has at most one active turn; the queued first turn blocks.
	if _, err := api.AppendMessage(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-next", turn.ConversationID, "next-key", "继续"); !errors.Is(err, ErrTurnActive) {
		t.Fatalf("active append err = %v", err)
	}

	// node-b owns the workspace, so node-a cannot claim it.
	if _, err := ownerPool.Exec(ctx,
		"UPDATE workspaces SET node_id='node-b' WHERE id=$1", workspaceID); err != nil {
		t.Fatal(err)
	}
	if skipped, err := worker.Claim(ctx, "node-a", time.Minute); err != nil || skipped != nil {
		t.Fatalf("wrong-node claim = %+v, %v", skipped, err)
	}
	job, err := worker.Claim(ctx, "node-b", time.Minute)
	if err != nil || job == nil || job.RunID != turn.RunID || job.ConversationID != turn.ConversationID ||
		job.OwnerID != first.UserID || job.WorkspaceID != workspaceID || job.LeaseID == "" {
		t.Fatalf("claimed job = %+v, %v", job, err)
	}
	if err := worker.Renew(ctx, *job, time.Minute); err != nil {
		t.Fatalf("renew lease: %v", err)
	}
	if err := worker.CheckLease(ctx, *job); err != nil {
		t.Fatalf("check lease: %v", err)
	}

	history, err := worker.History(ctx, *job)
	if err != nil || len(history) != 1 || history[0].Role != RoleUser ||
		history[0].Content != "总结本周进展" || history[0].RunID != turn.RunID {
		t.Fatalf("initial history = %+v, %v", history, err)
	}
	if err := worker.RecordTool(ctx, *job, "workspace.read", "tool output", "notes/out.md"); err != nil {
		t.Fatalf("record tool: %v", err)
	}
	history, err = worker.History(ctx, *job)
	if err != nil || len(history) != 2 || history[1].Role != RoleTool ||
		history[1].Tool != "workspace.read" || history[1].ArtifactPath != "notes/out.md" {
		t.Fatalf("history after tool = %+v, %v", history, err)
	}
	if err := worker.Finish(ctx, *job, StatusSucceeded, "这是回复"); err != nil {
		t.Fatalf("finish succeeded: %v", err)
	}
	if err := worker.Finish(ctx, *job, StatusSucceeded, "late"); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("stale finish err = %v", err)
	}

	conversation, err := api.GetConversation(ctx, first.OrgID, workspaceID, first.UserID, turn.ConversationID)
	if err != nil || len(conversation.Messages) != 3 ||
		conversation.Messages[0].Role != RoleUser || conversation.Messages[1].Role != RoleTool ||
		conversation.Messages[2].Role != RoleAssistant || conversation.Messages[2].Content != "这是回复" ||
		conversation.LatestRun == nil || conversation.LatestRun.Status != StatusSucceeded {
		t.Fatalf("finished conversation = %+v, %v", conversation, err)
	}

	// The next turn queues, then its lease expires. Reaping must fail it with an
	// explicit uncertainty message and never requeue it.
	next, err := api.AppendMessage(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-next", turn.ConversationID, "next-key", "继续")
	if err != nil {
		t.Fatal(err)
	}
	replayedNext, err := api.AppendMessage(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-next", turn.ConversationID, "next-key", "继续")
	if err != nil || replayedNext != next {
		t.Fatalf("message replay = %+v, %v", replayedNext, err)
	}
	if _, err := api.AppendMessage(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-next", turn.ConversationID, "next-key", "不同消息"); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("message conflict err = %v", err)
	}
	stale, err := worker.Claim(ctx, "node-b", time.Minute)
	if err != nil || stale == nil || stale.RunID != next.RunID {
		t.Fatalf("claim next turn = %+v, %v", stale, err)
	}
	if _, err := ownerPool.Exec(ctx,
		"UPDATE agent_conversation_runs SET lease_until=now()-interval '1 second' WHERE id=$1", stale.RunID); err != nil {
		t.Fatal(err)
	}
	if reaped, err := worker.Claim(ctx, "node-b", time.Minute); err != nil || reaped != nil {
		t.Fatalf("claim after expiry = %+v, %v", reaped, err)
	}
	conversation, err = api.GetConversation(ctx, first.OrgID, workspaceID, first.UserID, turn.ConversationID)
	if err != nil || conversation.LatestRun == nil || conversation.LatestRun.Status != StatusFailed ||
		conversation.LatestRun.Error == "" {
		t.Fatalf("reaped conversation = %+v, %v", conversation, err)
	}
	// The uncertainty reason is durable transcript, not only latestRun state.
	lastMessage := conversation.Messages[len(conversation.Messages)-1]
	if lastMessage.Role != RoleAssistant || lastMessage.Content != conversation.LatestRun.Error {
		t.Fatalf("reaped transcript tail = %+v, latestRun = %+v", lastMessage, conversation.LatestRun)
	}
	if err := worker.Renew(ctx, *stale, time.Minute); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("stale renew err = %v", err)
	}
	if err := worker.RecordTool(ctx, *stale, "workspace.read", "late", ""); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("stale tool err = %v", err)
	}
	if err := worker.Finish(ctx, *stale, StatusSucceeded, "late"); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("stale finish after reap err = %v", err)
	}
	if _, err := worker.History(ctx, *stale); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("stale history err = %v", err)
	}

	// A disabled owner stops the heartbeat and every fenced write.
	third, err := api.AppendMessage(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-disabled", turn.ConversationID, "disabled-key", "第三次")
	if err != nil {
		t.Fatal(err)
	}
	disabledJob, err := worker.Claim(ctx, "node-b", time.Minute)
	if err != nil || disabledJob == nil || disabledJob.RunID != third.RunID {
		t.Fatalf("claim disabled-owner turn = %+v, %v", disabledJob, err)
	}
	if _, err := ownerPool.Exec(ctx, "UPDATE users SET status='disabled' WHERE id=$1", first.UserID); err != nil {
		t.Fatal(err)
	}
	if err := worker.Renew(ctx, *disabledJob, time.Minute); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("renew with disabled owner err = %v", err)
	}
	if err := worker.CheckLease(ctx, *disabledJob); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("check lease with disabled owner err = %v", err)
	}
	if _, err := ownerPool.Exec(ctx, "UPDATE users SET status='active' WHERE id=$1", first.UserID); err != nil {
		t.Fatal(err)
	}
	if err := worker.Renew(ctx, *disabledJob, time.Minute); err != nil {
		t.Fatalf("renew after re-enable: %v", err)
	}
	if err := worker.Finish(ctx, *disabledJob, StatusFailed, "模型调用失败"); err != nil {
		t.Fatalf("finish failed: %v", err)
	}
	conversation, err = api.GetConversation(ctx, first.OrgID, workspaceID, first.UserID, turn.ConversationID)
	if err != nil || conversation.LatestRun == nil ||
		conversation.LatestRun.Status != StatusFailed ||
		conversation.LatestRun.Error != "模型调用失败" {
		t.Fatalf("failed conversation = %+v, %v", conversation, err)
	}
	lastMessage = conversation.Messages[len(conversation.Messages)-1]
	if lastMessage.Role != RoleAssistant || lastMessage.Content != "模型调用失败" {
		t.Fatalf("failed transcript tail = %+v", lastMessage)
	}

	// RLS keeps another tenant from seeing any conversation state.
	if err := db.WithTenant(ctx, appPool, second.OrgID, func(tx pgx.Tx) error {
		var conversations, runs, messages int
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM agent_conversations").Scan(&conversations); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM agent_conversation_runs").Scan(&runs); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM agent_conversation_messages").Scan(&messages); err != nil {
			return err
		}
		if conversations != 0 || runs != 0 || messages != 0 {
			t.Errorf("other tenant sees conversations=%d runs=%d messages=%d", conversations, runs, messages)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
