package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/bootstrap"
	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
	"github.com/deos/control-plane/internal/cloudagent/queue"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/google/uuid"
)

func TestPostgresAgentDialogAPI(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(logger, store.NewPostgres(appPool), manager, internalToken, 12, testGatewayURL,
		WithCurrentAccount(),
		WithCloudAgent(queue.NewStore(appPool)),
		WithCloudAgentDialog(dialogstore.New(appPool)))
	disabled := NewRouter(logger, store.NewPostgres(appPool), manager, internalToken, 12, testGatewayURL,
		WithCurrentAccount())

	const testPassword = "fixture-agent-dialog-password"
	createLogin := func(role, slug, emailSuffix string, cleanup bool) loginResponse {
		t.Helper()
		email := role + "-" + emailSuffix + "@example.test"
		created, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
			OrgName: "Agent dialog API integration", OrgSlug: slug,
			Email: email, Password: testPassword, Role: role, DisplayName: "Agent dialog " + role,
		})
		if err != nil {
			t.Fatal(err)
		}
		if cleanup {
			t.Cleanup(func() {
				if _, err := ownerPool.Exec(context.Background(), "DELETE FROM orgs WHERE id=$1", created.OrgID); err != nil {
					t.Errorf("cleanup agent dialog tenant: %v", err)
				}
			})
		}
		return login(t, router, email, testPassword)
	}

	suffix := uuid.NewString()
	owner := createLogin("owner", "agent-dialog-"+suffix, suffix, true)
	viewer := createLogin("viewer", "agent-dialog-"+suffix, "viewer-"+suffix, false)
	auditor := createLogin("auditor", "agent-dialog-"+suffix, "auditor-"+suffix, false)
	other := createLogin("owner", "agent-dialog-other-"+uuid.NewString(), uuid.NewString(), true)

	check := func(recv *httptest.ResponseRecorder, status int) {
		t.Helper()
		if recv.Code != status {
			t.Fatalf("expected HTTP %d, got %d: %s", status, recv.Code, recv.Body)
		}
	}
	orgBase := "/v1/orgs/" + owner.User.OrgID
	workspaces := orgBase + "/workspaces"
	createdWorkspace := doJSON(t, router, http.MethodPost, workspaces, owner.Token, "", nil)
	check(createdWorkspace, http.StatusCreated)
	var workspace domain.Workspace
	if err := json.Unmarshal(createdWorkspace.Body.Bytes(), &workspace); err != nil {
		t.Fatal(err)
	}
	conversations := workspaces + "/" + workspace.ID + "/agent/conversations"

	check(doJSON(t, router, http.MethodGet, conversations, "", "", nil), http.StatusUnauthorized)
	check(doJSON(t, router, http.MethodGet, conversations, viewer.Token, "", nil), http.StatusNotFound)
	check(doJSON(t, router, http.MethodGet, conversations, other.Token, "", nil), http.StatusForbidden)
	check(doJSON(t, router, http.MethodGet, conversations, owner.Token, "", nil), http.StatusOK)
	check(doJSON(t, disabled, http.MethodGet, conversations, owner.Token, "", nil), http.StatusServiceUnavailable)

	check(doJSON(t, router, http.MethodPost, conversations, owner.Token, "",
		map[string]string{"message": "整理今天的重点"}), http.StatusBadRequest)
	check(doJSON(t, router, http.MethodPost, conversations, owner.Token, "empty-key",
		map[string]string{"message": "   "}), http.StatusUnprocessableEntity)

	// Paid turns share the official-model admission gates. Denied admission
	// must not persist a conversation, run, or message.
	pilotEnforced := NewRouter(logger, store.NewPostgres(appPool), manager, internalToken, 12, testGatewayURL,
		WithCurrentAccount(),
		WithCloudAgent(queue.NewStore(appPool)),
		WithCloudAgentDialog(dialogstore.New(appPool)),
		WithQiyaoPilot(true, nil))
	check(doJSON(t, pilotEnforced, http.MethodGet, conversations, owner.Token, "", nil), http.StatusOK)
	check(doJSON(t, pilotEnforced, http.MethodPost, conversations, owner.Token, "pilot-denied",
		map[string]string{"message": "需要内测资格"}), http.StatusForbidden)
	check(doJSON(t, router, http.MethodPost, conversations, auditor.Token, "permission-denied",
		map[string]string{"message": "缺少权限"}), http.StatusForbidden)
	var blockedConversationsCount, blockedRuns, blockedMessages int
	if err := ownerPool.QueryRow(ctx, `
		SELECT
			(SELECT count(*) FROM agent_conversations WHERE workspace_id=$1),
			(SELECT count(*) FROM agent_conversation_runs WHERE workspace_id=$1),
			(SELECT count(*) FROM agent_conversation_messages WHERE workspace_id=$1)
	`, workspace.ID).Scan(&blockedConversationsCount, &blockedRuns, &blockedMessages); err != nil {
		t.Fatal(err)
	}
	if blockedConversationsCount != 0 || blockedRuns != 0 || blockedMessages != 0 {
		t.Fatalf("denied admission persisted conversations=%d runs=%d messages=%d",
			blockedConversationsCount, blockedRuns, blockedMessages)
	}

	created := doJSON(t, router, http.MethodPost, conversations, owner.Token, "conv-key",
		map[string]string{"message": "整理今天的重点"})
	check(created, http.StatusAccepted)
	var turn dialogstore.Turn
	if err := json.Unmarshal(created.Body.Bytes(), &turn); err != nil {
		t.Fatal(err)
	}
	if _, err := uuid.Parse(turn.ConversationID); err != nil {
		t.Fatalf("conversationId = %q", turn.ConversationID)
	}
	if _, err := uuid.Parse(turn.RunID); err != nil {
		t.Fatalf("runId = %q", turn.RunID)
	}

	replayed := doJSON(t, router, http.MethodPost, conversations, owner.Token, "conv-key",
		map[string]string{"message": "整理今天的重点"})
	check(replayed, http.StatusAccepted)
	var replayTurn dialogstore.Turn
	if err := json.Unmarshal(replayed.Body.Bytes(), &replayTurn); err != nil || replayTurn != turn {
		t.Fatalf("replayed turn = %+v, %v", replayTurn, err)
	}
	check(doJSON(t, router, http.MethodPost, conversations, owner.Token, "conv-key",
		map[string]string{"message": "另一条消息"}), http.StatusConflict)

	messages := conversations + "/" + turn.ConversationID + "/messages"
	check(doJSON(t, router, http.MethodPost, messages, auditor.Token, "append-denied",
		map[string]string{"message": "继续"}), http.StatusForbidden)
	var runsForConversation int
	if err := ownerPool.QueryRow(ctx,
		`SELECT count(*) FROM agent_conversation_runs WHERE conversation_id=$1`,
		turn.ConversationID).Scan(&runsForConversation); err != nil {
		t.Fatal(err)
	}
	if runsForConversation != 1 {
		t.Fatalf("denied append persisted %d runs", runsForConversation)
	}
	check(doJSON(t, router, http.MethodPost, messages, owner.Token, "next-key",
		map[string]string{"message": "继续"}), http.StatusConflict)

	listed := doJSON(t, router, http.MethodGet, conversations, owner.Token, "", nil)
	check(listed, http.StatusOK)
	var list struct {
		Items []dialogstore.ConversationSummary `json:"items"`
	}
	if err := json.Unmarshal(listed.Body.Bytes(), &list); err != nil || len(list.Items) != 1 ||
		list.Items[0].ID != turn.ConversationID || list.Items[0].Title == "" || list.Items[0].UpdatedAt.IsZero() {
		t.Fatalf("conversation list = %+v, %v", list, err)
	}

	detail := doJSON(t, router, http.MethodGet, conversations+"/"+turn.ConversationID, owner.Token, "", nil)
	check(detail, http.StatusOK)
	var conversation dialogstore.Conversation
	if err := json.Unmarshal(detail.Body.Bytes(), &conversation); err != nil {
		t.Fatal(err)
	}
	if len(conversation.Messages) != 1 || conversation.Messages[0].Role != dialogstore.RoleUser ||
		conversation.Messages[0].Content != "整理今天的重点" ||
		conversation.LatestRun == nil || conversation.LatestRun.Status != dialogstore.StatusQueued {
		t.Fatalf("conversation detail = %+v", conversation)
	}
	check(doJSON(t, router, http.MethodGet, conversations+"/"+uuid.NewString(), owner.Token, "", nil),
		http.StatusNotFound)
	check(doJSON(t, router, http.MethodGet, conversations+"/not-a-uuid", owner.Token, "", nil),
		http.StatusNotFound)

	// Team workspaces are outside this slice even for their creator.
	teamWorkspace := doJSON(t, router, http.MethodPost, workspaces, owner.Token, "",
		map[string]string{"kind": domain.WorkspaceKindTeam})
	check(teamWorkspace, http.StatusCreated)
	var teamSpace domain.Workspace
	if err := json.Unmarshal(teamWorkspace.Body.Bytes(), &teamSpace); err != nil {
		t.Fatal(err)
	}
	check(doJSON(t, router, http.MethodGet, workspaces+"/"+teamSpace.ID+"/agent/conversations",
		owner.Token, "", nil), http.StatusNotFound)

	// The worker completes the first turn; the assistant reply becomes part of
	// the stable transcript and the conversation can accept the next turn.
	worker := dialogstore.New(ownerPool)
	job, err := worker.Claim(ctx, "api-node", time.Minute)
	if err != nil || job == nil || job.RunID != turn.RunID || job.ConversationID != turn.ConversationID {
		t.Fatalf("claimed turn = %+v, %v", job, err)
	}
	if err := worker.Finish(ctx, *job, dialogstore.StatusSucceeded, "已整理完成"); err != nil {
		t.Fatal(err)
	}
	detail = doJSON(t, router, http.MethodGet, conversations+"/"+turn.ConversationID, owner.Token, "", nil)
	check(detail, http.StatusOK)
	if err := json.Unmarshal(detail.Body.Bytes(), &conversation); err != nil {
		t.Fatal(err)
	}
	if len(conversation.Messages) != 2 || conversation.Messages[1].Role != dialogstore.RoleAssistant ||
		conversation.Messages[1].Content != "已整理完成" ||
		conversation.LatestRun == nil || conversation.LatestRun.Status != dialogstore.StatusSucceeded {
		t.Fatalf("finished conversation = %+v", conversation)
	}

	next := doJSON(t, router, http.MethodPost, messages, owner.Token, "next-key",
		map[string]string{"message": "继续"})
	check(next, http.StatusAccepted)
	var nextTurn dialogstore.Turn
	if err := json.Unmarshal(next.Body.Bytes(), &nextTurn); err != nil || nextTurn.ConversationID != turn.ConversationID ||
		nextTurn.RunID == turn.RunID {
		t.Fatalf("next turn = %+v, %v", nextTurn, err)
	}
	replayedNext := doJSON(t, router, http.MethodPost, messages, owner.Token, "next-key",
		map[string]string{"message": "继续"})
	check(replayedNext, http.StatusAccepted)
	var replayNextTurn dialogstore.Turn
	if err := json.Unmarshal(replayedNext.Body.Bytes(), &replayNextTurn); err != nil || replayNextTurn != nextTurn {
		t.Fatalf("replayed next turn = %+v, %v", replayNextTurn, err)
	}
}

func TestPostgresAgentDialogBuildFollowUp(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}
	accounts := store.NewPostgres(appPool)
	dialog := dialogstore.New(appPool)
	worker := dialogstore.New(ownerPool)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	manager := auth.NewManager(testSecret, 15*time.Minute)
	t.Setenv("DEOS_PERSONAL_APP_BUILD_ENABLED", "false")
	disabled := NewRouter(logger, accounts, manager, internalToken, 12, testGatewayURL,
		WithCurrentAccount(), WithCloudAgentDialog(dialog))
	t.Setenv("DEOS_PERSONAL_APP_BUILD_ENABLED", "true")
	router := NewRouter(logger, accounts, manager, internalToken, 12, testGatewayURL,
		WithCurrentAccount(), WithCloudAgentDialog(dialog))

	suffix := uuid.NewString()
	const password = "fixture-app-followup-password"
	createLogin := func(role, orgSlug string) loginResponse {
		t.Helper()
		email := role + "-" + uuid.NewString() + "@example.test"
		created, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
			OrgName: "Agent app follow-up integration", OrgSlug: orgSlug, Email: email,
			Password: password, Role: role, DisplayName: "Agent follow-up " + role,
		})
		if err != nil {
			t.Fatal(err)
		}
		if role == "owner" {
			t.Cleanup(func() {
				if _, err := ownerPool.Exec(context.Background(), "DELETE FROM orgs WHERE id=$1", created.OrgID); err != nil {
					t.Errorf("cleanup app follow-up tenant: %v", err)
				}
			})
		}
		return login(t, router, email, password)
	}
	owner := createLogin("owner", "app-followup-"+suffix)
	viewer := createLogin("viewer", "app-followup-"+suffix)
	other := createLogin("owner", "app-followup-other-"+suffix)
	orgID, userID := owner.User.OrgID, owner.User.ID
	expectStatus := func(response *httptest.ResponseRecorder, status int, errorCode string) {
		t.Helper()
		if response.Code != status || errorCode != "" && !strings.Contains(response.Body.String(), errorCode) {
			t.Fatalf("expected HTTP %d %s, got %d: %s", status, errorCode, response.Code, response.Body)
		}
	}
	orgPath := "/v1/orgs/" + orgID
	workspacesPath := orgPath + "/workspaces"
	created := doJSON(t, router, http.MethodPost, workspacesPath, owner.Token, "", nil)
	expectStatus(created, http.StatusCreated, "")
	var workspace domain.Workspace
	if err := json.Unmarshal(created.Body.Bytes(), &workspace); err != nil {
		t.Fatal(err)
	}
	initial, err := dialog.EnqueuePersonalAppTurn(ctx, orgID, workspace.ID, userID, userID, "fixture", "initial",
		dialogstore.PersonalAppTurnInput{Mode: dialogstore.PersonalAppCreate, Message: "创建记录应用"})
	if err != nil {
		t.Fatal(err)
	}
	asset := dialogstore.ProgramImage{
		Path: "xunxing-attachments/01234567-89ab-4def-8123-456789abcdef.png",
		Name: "合成图片.png", Purpose: dialogstore.ProgramImageAsset, SHA256: strings.Repeat("a", 64),
	}
	// Keep all model execution out of the fixture: claim, save and publish
	// deterministic definitions through the real version store.
	const definition = `{"version":1,"kind":"personal-records","title":"个人清单","summary":"保存个人记录","fields":[{"key":"task","label":"事项","type":"text","required":true}]}`
	saveAndPublish := func(runID string, expected int, previousVersionID string) string {
		t.Helper()
		job, err := worker.ClaimPersonalApp(ctx, "app-followup-test", time.Minute)
		if err != nil || job == nil || job.RunID != runID || job.ConversationID != initial.ConversationID ||
			job.ExpectedVersion != expected || job.AppID != initial.AppID || job.ProjectID != initial.ProjectID {
			t.Fatalf("claim bound build run = %+v, %v", job, err)
		}
		version, err := worker.SavePersonalAppDraft(ctx, *job, json.RawMessage(definition))
		if err != nil || version.VersionNumber != expected+1 {
			t.Fatalf("new candidate = %+v, %v", version, err)
		}
		if err := worker.Finish(ctx, *job, dialogstore.StatusSucceeded, "已保存候选版本"); err != nil {
			t.Fatal(err)
		}
		release, err := accounts.PublishPersonalAppVersion(ctx, orgID, userID, initial.AppID,
			version.ID, previousVersionID, "fixture")
		if err != nil || release.VersionID != version.ID {
			t.Fatalf("published version = %+v, %v", release, err)
		}
		return version.ID
	}
	// Bind a fixture node so the worker only claims builds on this workspace.
	if _, err := ownerPool.Exec(ctx, "UPDATE workspaces SET node_id='app-followup-test' WHERE id=$1", workspace.ID); err != nil {
		t.Fatal(err)
	}
	version1 := saveAndPublish(initial.RunID, 0, "")
	conversationPath := workspacesPath + "/" + workspace.ID + "/agent/conversations/" + initial.ConversationID
	messagesPath := conversationPath + "/messages"
	request := func(handler http.Handler, token, key, message string) *httptest.ResponseRecorder {
		t.Helper()
		return doJSON(t, handler, http.MethodPost, messagesPath, token, key, map[string]string{"message": message})
	}
	const nextMessage = "增加备注字段"
	expectStatus(request(disabled, owner.Token, "disabled", nextMessage), http.StatusServiceUnavailable, "PERSONAL_APP_BUILD_UNAVAILABLE")
	expectStatus(request(router, viewer.Token, "viewer", nextMessage), http.StatusNotFound, "WORKSPACE_NOT_FOUND")
	expectStatus(request(router, other.Token, "other", nextMessage), http.StatusForbidden, "")
	withAsset := func(key string, image dialogstore.ProgramImage) *httptest.ResponseRecorder {
		return doJSON(t, router, http.MethodPost, messagesPath, owner.Token, key,
			map[string]any{"message": nextMessage, "images": []dialogstore.ProgramImage{image}})
	}
	invalidAsset := asset
	invalidAsset.Path = "../outside.png"
	expectStatus(withAsset("invalid", invalidAsset), http.StatusUnprocessableEntity, "INVALID_AGENT_DIALOG_INPUT")
	next := withAsset("second", asset)
	expectStatus(next, http.StatusAccepted, "")
	var nextTurn dialogstore.Turn
	if err := json.Unmarshal(next.Body.Bytes(), &nextTurn); err != nil || nextTurn.ConversationID != initial.ConversationID || nextTurn.RunID == initial.RunID {
		t.Fatalf("appended response = %+v, %v", nextTurn, err)
	}
	detail := doJSON(t, router, http.MethodGet, conversationPath, owner.Token, "", nil)
	expectStatus(detail, http.StatusOK, "")
	var appConversation dialogstore.Conversation
	if err := json.Unmarshal(detail.Body.Bytes(), &appConversation); err != nil ||
		appConversation.AppID != initial.AppID || len(appConversation.Messages) != 3 ||
		len(appConversation.Messages[2].Images) != 1 || appConversation.Messages[2].Images[0] != asset {
		t.Fatalf("owned app detail did not project the bound app and selected asset: %+v, %v", appConversation, err)
	}
	expectStatus(request(router, owner.Token, "parallel", "追加新需求"), http.StatusConflict, "AGENT_TURN_ACTIVE")
	appPath := orgPath + "/personal-apps/" + initial.AppID
	expectStatus(doJSON(t, router, http.MethodDelete, appPath, owner.Token, "", nil), http.StatusConflict, "PERSONAL_APP_BUILD_ACTIVE")
	version2 := saveAndPublish(nextTurn.RunID, 1, version1)
	if version2 == version1 {
		t.Fatal("publication did not advance")
	}
	replay := withAsset("second", asset)
	expectStatus(replay, http.StatusAccepted, "")
	var replayTurn dialogstore.Turn
	if err := json.Unmarshal(replay.Body.Bytes(), &replayTurn); err != nil || nextTurn != replayTurn {
		t.Fatalf("replay repinned after publishing: %+v, %v", replayTurn, err)
	}
	changedAsset := asset
	changedAsset.SHA256 = strings.Repeat("b", 64)
	expectStatus(withAsset("second", changedAsset), http.StatusConflict, "IDEMPOTENCY_CONFLICT")
	expectStatus(request(router, owner.Token, "second", "修改消息"), http.StatusConflict, "IDEMPOTENCY_CONFLICT")
	expectStatus(doJSON(t, router, http.MethodPatch, conversationPath, owner.Token, "",
		map[string]bool{"archived": true}), http.StatusNoContent, "")
	expectStatus(request(router, owner.Token, "archived", nextMessage), http.StatusConflict, "AGENT_CONVERSATION_ARCHIVED")
	expectStatus(doJSON(t, router, http.MethodPatch, conversationPath, owner.Token, "",
		map[string]bool{"archived": false}), http.StatusNoContent, "")
	// Both desktop and agent confirmations submit this same owner-scoped request.
	// Exercise it against a published app with two versions and real records.
	record := map[string]any{"data": map[string]string{"task": "临时记录"}}
	expectStatus(doJSON(t, router, http.MethodPost, appPath+"/records", owner.Token, "", record), http.StatusCreated, "")
	sibling, err := accounts.CreatePersonalApp(ctx, orgID, userID, "fixture-sibling",
		domain.PersonalAppInput{WorkspaceID: workspace.ID, Name: "保留的临时应用"})
	if err != nil {
		t.Fatal(err)
	}
	siblingPath := orgPath + "/personal-apps/" + sibling.ID
	expectStatus(doJSON(t, router, http.MethodPost, siblingPath+"/records", owner.Token, "", record), http.StatusCreated, "")

	expectStatus(doJSON(t, router, http.MethodDelete, appPath, viewer.Token, "", nil), http.StatusNotFound, "PERSONAL_APP_NOT_FOUND")
	expectStatus(doJSON(t, router, http.MethodDelete, appPath, other.Token, "", nil), http.StatusForbidden, "")
	expectStatus(doJSON(t, router, http.MethodGet, appPath, owner.Token, "", nil), http.StatusOK, "")
	expectStatus(doJSON(t, router, http.MethodDelete, appPath, owner.Token, "", nil), http.StatusNoContent, "")
	expectStatus(doJSON(t, router, http.MethodDelete, appPath, owner.Token, "", nil), http.StatusNotFound, "PERSONAL_APP_NOT_FOUND")
	var versions, releases, records, siblingRecords int
	err = ownerPool.QueryRow(ctx, `
		SELECT (SELECT count(*) FROM personal_app_versions WHERE app_id=$1),
		       (SELECT count(*) FROM personal_app_releases WHERE app_id=$1),
		       (SELECT count(*) FROM personal_app_records WHERE app_id=$1),
		       (SELECT count(*) FROM personal_app_records WHERE app_id=$2)
	`, initial.AppID, sibling.ID).Scan(&versions, &releases, &records, &siblingRecords)
	if err != nil || versions != 0 || releases != 0 || records != 0 || siblingRecords != 1 {
		t.Fatalf("after delete: versions=%d releases=%d records=%d siblingRecords=%d error=%v",
			versions, releases, records, siblingRecords, err)
	}
	expectStatus(request(router, owner.Token, "deleted", nextMessage), http.StatusNotFound, "AGENT_CONVERSATION_NOT_FOUND")
	var count int
	if err := ownerPool.QueryRow(ctx, "SELECT count(*) FROM agent_conversation_runs WHERE conversation_id=$1",
		initial.ConversationID).Scan(&count); err != nil || count != 2 {
		t.Fatalf("build run count = %d, %v", count, err)
	}

	ordinaryPath := workspacesPath + "/" + workspace.ID + "/agent/conversations"
	ask := func(path, key string, image dialogstore.ProgramImage) *httptest.ResponseRecorder {
		return doJSON(t, router, http.MethodPost, path, owner.Token, key,
			map[string]any{"message": "描述图中的提示", "images": []dialogstore.ProgramImage{image}})
	}
	expectStatus(ask(ordinaryPath, "ordinary-asset", asset), http.StatusUnprocessableEntity, "INVALID_AGENT_DIALOG_INPUT")
	reference := asset
	reference.Purpose = dialogstore.ProgramImageReference
	expectStatus(ask(ordinaryPath, "missing-consent", reference), http.StatusUnprocessableEntity, "INVALID_AGENT_DIALOG_INPUT")
	reference.ModelReadConsent = true
	ordinary := ask(ordinaryPath, "consented", reference)
	expectStatus(ordinary, http.StatusAccepted, "")
	var ordinaryTurn dialogstore.Turn
	if err := json.Unmarshal(ordinary.Body.Bytes(), &ordinaryTurn); err != nil {
		t.Fatal(err)
	}
	ordinaryDetail := doJSON(t, router, http.MethodGet, ordinaryPath+"/"+ordinaryTurn.ConversationID, owner.Token, "", nil)
	expectStatus(ordinaryDetail, http.StatusOK, "")
	var ordinaryConversation dialogstore.Conversation
	if err := json.Unmarshal(ordinaryDetail.Body.Bytes(), &ordinaryConversation); err != nil ||
		ordinaryConversation.AppID != "" || len(ordinaryConversation.Messages) != 1 ||
		len(ordinaryConversation.Messages[0].Images) != 1 || ordinaryConversation.Messages[0].Images[0] != reference {
		t.Fatalf("ordinary reference transcript = %+v, %v", ordinaryConversation, err)
	}
	refused := reference
	refused.ModelReadConsent = false
	expectStatus(ask(ordinaryPath+"/"+ordinaryTurn.ConversationID+"/messages", "missing-consent", refused),
		http.StatusUnprocessableEntity, "INVALID_AGENT_DIALOG_INPUT")
}
