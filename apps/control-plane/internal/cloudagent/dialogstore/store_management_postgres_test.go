package dialogstore

import (
	"context"
	"errors"
	"testing"

	"github.com/deos/control-plane/internal/bootstrap"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/google/uuid"
)

func archivePtr(value bool) *bool {
	return &value
}

func directoryPtr(value string) *string {
	return &value
}

// TestPostgresConversationManagement covers archive/restore, hard delete, and
// directory rebinding. Every mutation re-checks workspace ownership through the
// same tenant transaction as ordinary dialog access.
func TestPostgresConversationManagement(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	suffix := uuid.NewString()
	account, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
		OrgName: "Conversation management", OrgSlug: "conversation-management-" + suffix,
		Email: "owner-" + suffix + "@example.test", Password: "fixture-conversation-password",
		Role: "owner", DisplayName: "Conversation owner",
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := ownerPool.Exec(context.Background(), "DELETE FROM orgs WHERE id=$1", account.OrgID); err != nil {
			t.Errorf("clean conversation management tenant: %v", err)
		}
	})
	workspaceID := createPersonalWorkspace(t, ownerPool, account.OrgID, account.UserID)
	api := New(appPool)

	// 1. A directory bound at creation is returned by both list and detail.
	turn, err := api.CreateConversation(ctx, account.OrgID, workspaceID, account.UserID, account.UserID,
		"trace-directory", "directory-key", "整理账本", "projects/账本")
	if err != nil {
		t.Fatal(err)
	}
	list, err := api.ListConversations(ctx, account.OrgID, workspaceID, account.UserID, 10, ConversationStatusActive)
	if err != nil {
		t.Fatal(err)
	}
	var listed *ConversationSummary
	for i := range list {
		if list[i].ID == turn.ConversationID {
			listed = &list[i]
		}
	}
	if listed == nil || listed.Directory != "projects/账本" || listed.Kind != ConversationKindConversation {
		t.Fatalf("active list entry = %+v, list = %+v", listed, list)
	}
	conversation, err := api.GetConversation(ctx, account.OrgID, workspaceID, account.UserID, turn.ConversationID)
	if err != nil || conversation.Directory != "projects/账本" || conversation.Kind != ConversationKindConversation {
		t.Fatalf("conversation detail = %+v, %v", conversation, err)
	}

	// 2. Paths escaping the workspace are rejected before any row is written.
	if _, err := api.CreateConversation(ctx, account.OrgID, workspaceID, account.UserID, account.UserID,
		"trace-escape", "escape-key", "越界目录", "../escape"); !errors.Is(err, ErrValidation) {
		t.Fatalf("escaping directory err = %v", err)
	}

	// 3. The idempotency hash includes a non-empty directory: replaying the same
	// key and message under the same directory returns the first turn, while a
	// different directory is a conflict.
	replayed, err := api.CreateConversation(ctx, account.OrgID, workspaceID, account.UserID, account.UserID,
		"trace-directory", "directory-key", "整理账本", "projects/账本")
	if err != nil || replayed != turn {
		t.Fatalf("directory replay = %+v, %v", replayed, err)
	}
	if _, err := api.CreateConversation(ctx, account.OrgID, workspaceID, account.UserID, account.UserID,
		"trace-directory", "directory-key", "整理账本", "projects/其他"); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("different directory conflict err = %v", err)
	}

	// 4. Archiving hides the conversation from the active list; the archived
	// list exposes archivedAt. Restoring returns it to the active list.
	if err := api.PatchConversation(ctx, account.OrgID, workspaceID, account.UserID, account.UserID,
		"trace-archive", turn.ConversationID, ConversationPatch{Archived: archivePtr(true)}); err != nil {
		t.Fatalf("archive conversation: %v", err)
	}
	active, err := api.ListConversations(ctx, account.OrgID, workspaceID, account.UserID, 10, ConversationStatusActive)
	if err != nil {
		t.Fatal(err)
	}
	if summaryByID(active, turn.ConversationID) != nil {
		t.Fatalf("archived conversation still active: %+v", active)
	}
	archived, err := api.ListConversations(ctx, account.OrgID, workspaceID, account.UserID, 10, ConversationStatusArchived)
	if err != nil {
		t.Fatal(err)
	}
	archivedItem := summaryByID(archived, turn.ConversationID)
	if archivedItem == nil || archivedItem.ArchivedAt == nil {
		t.Fatalf("archived list entry = %+v", archivedItem)
	}
	if err := api.PatchConversation(ctx, account.OrgID, workspaceID, account.UserID, account.UserID,
		"trace-restore", turn.ConversationID, ConversationPatch{Archived: archivePtr(false)}); err != nil {
		t.Fatalf("restore conversation: %v", err)
	}
	active, err = api.ListConversations(ctx, account.OrgID, workspaceID, account.UserID, 10, ConversationStatusActive)
	if err != nil || summaryByID(active, turn.ConversationID) == nil {
		t.Fatalf("restored conversation missing from active list = %+v, %v", active, err)
	}

	// 5. Appending to an archived conversation is rejected even while its first
	// turn is still queued, and archiving does not auto-restore.
	if err := api.PatchConversation(ctx, account.OrgID, workspaceID, account.UserID, account.UserID,
		"trace-archive-again", turn.ConversationID, ConversationPatch{Archived: archivePtr(true)}); err != nil {
		t.Fatal(err)
	}
	if _, err := api.AppendMessage(ctx, account.OrgID, workspaceID, account.UserID, account.UserID,
		"trace-archived-append", turn.ConversationID, "archived-append-key", "继续"); !errors.Is(err, ErrConversationArchived) {
		t.Fatalf("append to archived conversation err = %v", err)
	}
	if err := api.PatchConversation(ctx, account.OrgID, workspaceID, account.UserID, account.UserID,
		"trace-restore-again", turn.ConversationID, ConversationPatch{Archived: archivePtr(false)}); err != nil {
		t.Fatal(err)
	}

	// 6. A queued turn blocks directory rebinding and deletion.
	if err := api.PatchConversation(ctx, account.OrgID, workspaceID, account.UserID, account.UserID,
		"trace-blocked-directory", turn.ConversationID,
		ConversationPatch{Directory: directoryPtr("projects/新目录")}); !errors.Is(err, ErrTurnActive) {
		t.Fatalf("rebind with queued turn err = %v", err)
	}
	if err := api.DeleteConversation(ctx, account.OrgID, workspaceID, account.UserID, account.UserID,
		"trace-blocked-delete", turn.ConversationID); !errors.Is(err, ErrTurnActive) {
		t.Fatalf("delete with queued turn err = %v", err)
	}
	if err := api.PatchConversation(ctx, account.OrgID, workspaceID, account.UserID, account.UserID,
		"trace-empty-patch", turn.ConversationID, ConversationPatch{}); !errors.Is(err, ErrValidation) {
		t.Fatalf("empty patch err = %v", err)
	}

	// 7. Once the turn is terminal the directory can be rebound and is visible.
	if _, err := ownerPool.Exec(ctx, `
		UPDATE agent_conversation_runs
		SET status='succeeded', finished_at=now(), updated_at=now()
		WHERE id=$1
	`, turn.RunID); err != nil {
		t.Fatal(err)
	}
	if err := api.PatchConversation(ctx, account.OrgID, workspaceID, account.UserID, account.UserID,
		"trace-directory-rebind", turn.ConversationID,
		ConversationPatch{Directory: directoryPtr("projects/新目录")}); err != nil {
		t.Fatalf("rebind directory: %v", err)
	}
	conversation, err = api.GetConversation(ctx, account.OrgID, workspaceID, account.UserID, turn.ConversationID)
	if err != nil || conversation.Directory != "projects/新目录" {
		t.Fatalf("rebound conversation = %+v, %v", conversation, err)
	}

	// 8. A running turn whose lease already expired no longer blocks deletion.
	// A worker cannot renew it, so the conversation is removable.
	if _, err := ownerPool.Exec(ctx, `
		UPDATE agent_conversation_runs
		SET status='running', lease_id=gen_random_uuid(),
		    lease_until=now()-interval '1 minute', finished_at=NULL, updated_at=now()
		WHERE id=$1
	`, turn.RunID); err != nil {
		t.Fatal(err)
	}
	if err := api.DeleteConversation(ctx, account.OrgID, workspaceID, account.UserID, account.UserID,
		"trace-delete", turn.ConversationID); err != nil {
		t.Fatalf("delete with expired lease: %v", err)
	}
	if _, err := api.GetConversation(ctx, account.OrgID, workspaceID, account.UserID,
		turn.ConversationID); !errors.Is(err, ErrConversationNotFound) {
		t.Fatalf("deleted conversation read err = %v", err)
	}

	// 9. Archive and directory can be patched together in one request.
	combined, err := api.CreateConversation(ctx, account.OrgID, workspaceID, account.UserID, account.UserID,
		"trace-combined", "combined-key", "合并修改", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ownerPool.Exec(ctx, `
		UPDATE agent_conversation_runs
		SET status='succeeded', finished_at=now(), updated_at=now()
		WHERE id=$1
	`, combined.RunID); err != nil {
		t.Fatal(err)
	}
	if err := api.PatchConversation(ctx, account.OrgID, workspaceID, account.UserID, account.UserID,
		"trace-combined-patch", combined.ConversationID,
		ConversationPatch{Archived: archivePtr(true), Directory: directoryPtr("projects/归档目录")}); err != nil {
		t.Fatalf("combined patch: %v", err)
	}
	archived, err = api.ListConversations(ctx, account.OrgID, workspaceID, account.UserID, 10, ConversationStatusArchived)
	if err != nil {
		t.Fatal(err)
	}
	combinedItem := summaryByID(archived, combined.ConversationID)
	if combinedItem == nil || combinedItem.ArchivedAt == nil || combinedItem.Directory != "projects/归档目录" {
		t.Fatalf("combined patch archived entry = %+v", combinedItem)
	}
}

func summaryByID(items []ConversationSummary, id string) *ConversationSummary {
	for i := range items {
		if items[i].ID == id {
			return &items[i]
		}
	}
	return nil
}
