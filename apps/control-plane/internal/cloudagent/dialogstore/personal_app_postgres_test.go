package dialogstore

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/bootstrap"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func createDialogTestOrg(t *testing.T, pool *pgxpool.Pool) bootstrap.Result {
	t.Helper()
	suffix := uuid.NewString()
	result, err := bootstrap.Run(t.Context(), pool, bootstrap.Options{
		OrgName: "Personal app integration", OrgSlug: "personal-app-" + suffix,
		Email: "owner-" + suffix + "@example.test", Password: "fixture-personal-app-password",
		Role: "owner", DisplayName: "Personal app owner",
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := pool.Exec(context.Background(), "DELETE FROM orgs WHERE id=$1", result.OrgID); err != nil {
			t.Errorf("clean personal app tenant: %v", err)
		}
	})
	return result
}

func TestPostgresPersonalAppDialogStore(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	first := createDialogTestOrg(t, ownerPool)
	second := createDialogTestOrg(t, ownerPool)
	workspaceID := createPersonalWorkspace(t, ownerPool, first.OrgID, first.UserID)

	api := New(appPool)
	worker := New(ownerPool)

	// Ordinary dialog behaviour is unchanged: CreateConversation still binds
	// purpose "conversation" and is claimable by the existing Claim. The same
	// Idempotency-Key is reused for the app enqueue below to prove the two
	// surfaces have independent idempotency scopes.
	normal, err := api.CreateConversation(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-normal", "shared-key", "普通对话", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := api.EnqueuePersonalAppTurn(ctx, second.OrgID, workspaceID, second.UserID, second.UserID,
		"trace-cross", "cross-key", PersonalAppTurnInput{
			Mode: PersonalAppCreate, Message: "越权创建",
		}); !errors.Is(err, ErrWorkspaceForbidden) {
		t.Fatalf("cross-tenant app enqueue err = %v", err)
	}

	// Create mode generates the platform app/project identity. The caller cannot
	// supply one, and the run is not visible to the ordinary dialog claim.
	created, err := api.EnqueuePersonalAppTurn(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-app", "shared-key", PersonalAppTurnInput{
			Mode: PersonalAppCreate, Message: "做一个个人清单应用",
		})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := uuid.Parse(created.AppID); err != nil || created.ProjectID != "personal-apps/"+created.AppID ||
		created.ConversationID == "" || created.RunID == "" || created.ExpectedVersion != 0 {
		t.Fatalf("created personal app turn = %+v", created)
	}
	appConversation, err := api.GetConversation(ctx, first.OrgID, workspaceID, first.UserID, created.ConversationID)
	if err != nil || appConversation.Kind != ConversationKindPersonalAppBuild || appConversation.Directory != "" {
		t.Fatalf("personal app conversation = %+v, %v", appConversation, err)
	}
	replayed, err := api.EnqueuePersonalAppTurn(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-app", "shared-key", PersonalAppTurnInput{
			Mode: PersonalAppCreate, Message: "做一个个人清单应用",
		})
	if err != nil || replayed != created {
		t.Fatalf("app enqueue replay = %+v, %v", replayed, err)
	}
	if _, err := api.EnqueuePersonalAppTurn(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-app", "shared-key", PersonalAppTurnInput{
			Mode: PersonalAppCreate, Message: "换一个应用",
		}); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("app enqueue conflict err = %v", err)
	}
	if _, err := api.EnqueuePersonalAppTurn(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-app", "supplied-id", PersonalAppTurnInput{
			Mode: PersonalAppCreate, AppID: uuid.NewString(), Message: "外部应用 ID",
		}); !errors.Is(err, ErrValidation) {
		t.Fatalf("create with supplied app id err = %v", err)
	}

	// The ordinary dialog worker sees only the conversation turn.
	normalJob, err := worker.Claim(ctx, "node-a", time.Minute)
	if err != nil || normalJob == nil || normalJob.RunID != normal.RunID ||
		normalJob.Purpose != PurposeConversation || normalJob.AppID != "" || normalJob.ProjectID != "" {
		t.Fatalf("normal claim = %+v, %v", normalJob, err)
	}
	if err := worker.Renew(ctx, *normalJob, time.Minute); err != nil {
		t.Fatal(err)
	}
	if err := worker.Finish(ctx, *normalJob, StatusSucceeded, "普通回复"); err != nil {
		t.Fatal(err)
	}
	if skipped, err := worker.Claim(ctx, "node-a", time.Minute); err != nil || skipped != nil {
		t.Fatalf("ordinary claim after app enqueue = %+v, %v", skipped, err)
	}

	// Only the explicit personal-app claim receives the app build, together with
	// its safe purpose and binding.
	appJob, err := worker.ClaimPersonalApp(ctx, "node-a", time.Minute)
	if err != nil || appJob == nil || appJob.RunID != created.RunID ||
		appJob.ConversationID != created.ConversationID || appJob.OwnerID != first.UserID ||
		appJob.WorkspaceID != workspaceID || appJob.Purpose != PurposePersonalAppBuild ||
		appJob.AppID != created.AppID || appJob.ProjectID != created.ProjectID ||
		appJob.ExpectedVersion != 0 || appJob.LeaseID == "" {
		t.Fatalf("personal app claim = %+v, %v", appJob, err)
	}

	// A job whose purpose is forged as an ordinary conversation cannot renew,
	// read, or finish the personal-app lease.
	forged := *appJob
	forged.Purpose = PurposeConversation
	if err := worker.Renew(ctx, forged, time.Minute); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("wrong-purpose renew err = %v", err)
	}
	if err := worker.CheckLease(ctx, forged); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("wrong-purpose check err = %v", err)
	}
	if err := worker.Finish(ctx, forged, StatusSucceeded, "越权完成"); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("wrong-purpose finish err = %v", err)
	}
	if _, err := worker.History(ctx, forged); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("wrong-purpose history err = %v", err)
	}

	if err := worker.Renew(ctx, *appJob, time.Minute); err != nil {
		t.Fatalf("renew app lease: %v", err)
	}
	history, err := worker.History(ctx, *appJob)
	if err != nil || len(history) != 1 || history[0].Role != RoleUser ||
		history[0].Content != "做一个个人清单应用" || history[0].RunID != created.RunID {
		t.Fatalf("app history = %+v, %v", history, err)
	}
	if err := worker.RecordTool(ctx, *appJob, "workspace.write", "生成预览",
		created.ProjectID+"/preview.json"); err != nil {
		t.Fatalf("record app tool: %v", err)
	}
	definition := []byte(`{"version":1,"kind":"personal-records","title":"个人清单","summary":"保存个人记录","fields":[{"key":"task","label":"事项","type":"text","required":true}]}`)
	candidate, err := worker.SavePersonalAppDraft(ctx, *appJob, definition)
	if err != nil || candidate.ID != appJob.RunID || candidate.AppID != created.AppID {
		t.Fatalf("save candidate = %+v, %v", candidate, err)
	}
	repeated, err := worker.SavePersonalAppDraft(ctx, *appJob, definition)
	if err != nil || repeated.ID != candidate.ID || repeated.VersionNumber != candidate.VersionNumber {
		t.Fatalf("repeat candidate = %+v, %v", repeated, err)
	}
	if err := worker.Finish(ctx, *appJob, StatusSucceeded, "已生成预览"); err != nil {
		t.Fatalf("finish app build: %v", err)
	}
	releases := store.NewPostgres(appPool)
	if _, err := releases.GetPersonalAppRelease(ctx, first.OrgID, first.UserID, created.AppID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("candidate unexpectedly released: %v", err)
	}
	release, err := releases.PublishPersonalAppVersion(ctx, first.OrgID, first.UserID, created.AppID, candidate.ID, "", "release-test")
	if err != nil || release.VersionID != candidate.ID {
		t.Fatalf("publish candidate = %+v, %v", release, err)
	}

	// Ordinary append cannot take over a personal-app conversation, and a
	// personal-app append cannot upgrade an ordinary conversation.
	if _, err := api.AppendMessage(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-normal-on-app", created.ConversationID, "normal-on-app", "普通追加"); !errors.Is(err, ErrConversationNotFound) {
		t.Fatalf("normal append to app conversation err = %v", err)
	}
	if _, err := api.AppendPersonalAppTurn(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-app-on-normal", normal.ConversationID, "app-on-normal", PersonalAppTurnInput{
			Mode: PersonalAppUpdate, AppID: created.AppID, ProjectID: created.ProjectID, Message: "隐式升级",
		}); !errors.Is(err, ErrPersonalAppNotFound) {
		t.Fatalf("app append to normal conversation err = %v", err)
	}

	// The conversation is bound to one app and project.
	if _, err := api.AppendPersonalAppTurn(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-app-wrong", created.ConversationID, "wrong-app", PersonalAppTurnInput{
			Mode: PersonalAppUpdate, AppID: uuid.NewString(), ProjectID: created.ProjectID, Message: "换应用",
		}); !errors.Is(err, ErrPersonalAppBindingMismatch) {
		t.Fatalf("wrong app append err = %v", err)
	}
	if _, err := api.AppendPersonalAppTurn(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-app-wrong", created.ConversationID, "wrong-project", PersonalAppTurnInput{
			Mode: PersonalAppUpdate, AppID: created.AppID, ProjectID: "other/project", Message: "换项目",
		}); !errors.Is(err, ErrPersonalAppBindingMismatch) {
		t.Fatalf("wrong project append err = %v", err)
	}

	next, err := api.AppendPersonalAppTurn(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-app-next", created.ConversationID, "app-next", PersonalAppTurnInput{
			Mode: PersonalAppUpdate, AppID: created.AppID, ProjectID: created.ProjectID,
			ExpectedVersion: 1, Message: "增加一个备注字段",
		})
	if err != nil {
		t.Fatal(err)
	}
	if next.AppID != created.AppID || next.ProjectID != created.ProjectID ||
		next.ConversationID != created.ConversationID || next.RunID == created.RunID ||
		next.ExpectedVersion != 1 {
		t.Fatalf("appended personal app turn = %+v", next)
	}
	replayedNext, err := api.AppendPersonalAppTurn(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-app-next", created.ConversationID, "app-next", PersonalAppTurnInput{
			Mode: PersonalAppUpdate, AppID: created.AppID, ProjectID: created.ProjectID,
			ExpectedVersion: 1, Message: "增加一个备注字段",
		})
	if err != nil || replayedNext != next {
		t.Fatalf("app append replay = %+v, %v", replayedNext, err)
	}
	if _, err := api.AppendPersonalAppTurn(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-app-next", created.ConversationID, "app-next", PersonalAppTurnInput{
			Mode: PersonalAppUpdate, AppID: created.AppID, ProjectID: created.ProjectID,
			ExpectedVersion: 2, Message: "增加一个备注字段",
		}); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("app append conflict err = %v", err)
	}

	nextJob, err := worker.ClaimPersonalApp(ctx, "node-a", time.Minute)
	if err != nil || nextJob == nil || nextJob.RunID != next.RunID ||
		nextJob.AppID != created.AppID || nextJob.ExpectedVersion != 1 {
		t.Fatalf("claim appended app build = %+v, %v", nextJob, err)
	}
	if err := worker.Finish(ctx, *nextJob, StatusSucceeded, "已生成新版本"); err != nil {
		t.Fatal(err)
	}

	// Update mode starts a new conversation only for an app already bound to this
	// exact workspace/owner, with the same project directory.
	if _, err := api.EnqueuePersonalAppTurn(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-update-wrong", "update-wrong-project", PersonalAppTurnInput{
			Mode: PersonalAppUpdate, AppID: created.AppID, ProjectID: "other/project",
			ExpectedVersion: 1, Message: "更新应用",
		}); !errors.Is(err, ErrPersonalAppBindingMismatch) {
		t.Fatalf("update with wrong project err = %v", err)
	}
	if _, err := api.EnqueuePersonalAppTurn(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-update-unknown", "update-unknown-app", PersonalAppTurnInput{
			Mode: PersonalAppUpdate, AppID: uuid.NewString(), ProjectID: "apps/unknown",
			ExpectedVersion: 1, Message: "更新应用",
		}); !errors.Is(err, ErrPersonalAppNotFound) {
		t.Fatalf("update with unknown app err = %v", err)
	}
	updated, err := api.EnqueuePersonalAppTurn(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-update", "update-key", PersonalAppTurnInput{
			Mode: PersonalAppUpdate, AppID: created.AppID, ProjectID: created.ProjectID,
			ExpectedVersion: 1, Message: "从新对话更新应用",
		})
	if err != nil {
		t.Fatal(err)
	}
	if updated.AppID != created.AppID || updated.ProjectID != created.ProjectID ||
		updated.ConversationID == created.ConversationID || updated.ExpectedVersion != 1 {
		t.Fatalf("update-mode enqueue = %+v", updated)
	}

	// Archiving a personal-app conversation blocks further build turns without
	// creating a run or message, and the archive is not lifted implicitly.
	if err := api.PatchConversation(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-app-archive", created.ConversationID,
		ConversationPatch{Archived: archivePtr(true)}); err != nil {
		t.Fatalf("archive personal app conversation: %v", err)
	}
	var runsBefore, messagesBefore int
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM agent_conversation_runs WHERE conversation_id=$1
	`, created.ConversationID).Scan(&runsBefore); err != nil {
		t.Fatal(err)
	}
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM agent_conversation_messages WHERE conversation_id=$1
	`, created.ConversationID).Scan(&messagesBefore); err != nil {
		t.Fatal(err)
	}
	if _, err := api.AppendPersonalAppTurn(ctx, first.OrgID, workspaceID, first.UserID, first.UserID,
		"trace-app-archived", created.ConversationID, "archived-app-key", PersonalAppTurnInput{
			Mode: PersonalAppUpdate, AppID: created.AppID, ProjectID: created.ProjectID,
			ExpectedVersion: 2, Message: "归档后继续更新",
		}); !errors.Is(err, ErrConversationArchived) {
		t.Fatalf("append to archived personal app conversation err = %v", err)
	}
	var runsAfter, messagesAfter int
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM agent_conversation_runs WHERE conversation_id=$1
	`, created.ConversationID).Scan(&runsAfter); err != nil {
		t.Fatal(err)
	}
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM agent_conversation_messages WHERE conversation_id=$1
	`, created.ConversationID).Scan(&messagesAfter); err != nil {
		t.Fatal(err)
	}
	if runsAfter != runsBefore || messagesAfter != messagesBefore {
		t.Fatalf("archived append wrote runs %d->%d, messages %d->%d",
			runsBefore, runsAfter, messagesBefore, messagesAfter)
	}

	// RLS keeps another tenant from seeing any run, including app bindings.
	if err := db.WithTenant(ctx, appPool, second.OrgID, func(tx pgx.Tx) error {
		var runs int
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM agent_conversation_runs").Scan(&runs); err != nil {
			return err
		}
		if runs != 0 {
			t.Errorf("other tenant sees %d runs", runs)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
