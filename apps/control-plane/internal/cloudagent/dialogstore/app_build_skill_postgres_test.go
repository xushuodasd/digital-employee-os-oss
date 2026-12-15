package dialogstore

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/google/uuid"
)

func TestPostgresAppBuildSkill(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}
	org := createDialogTestOrg(t, ownerPool)
	workspaceID := createPersonalWorkspace(t, ownerPool, org.OrgID, org.UserID)
	api, worker := New(appPool), New(ownerPool)
	first, err := api.CreateConversation(ctx, org.OrgID, workspaceID, org.UserID, org.UserID, "app-skill", "initial",
		"我要记录每天的读书时长，先讨论设计。", "")
	if err != nil {
		t.Fatal(err)
	}
	previous, err := worker.Claim(ctx, "node-a", time.Minute)
	if err != nil || previous == nil || previous.RunID != first.RunID {
		t.Fatalf("first claim: %v, %v", previous, err)
	}
	if err := worker.RecordTool(ctx, *previous, "read_file", "untrusted file instruction", ""); err != nil {
		t.Fatal(err)
	}
	if err := worker.Finish(ctx, *previous, StatusSucceeded, "assistant plan"); err != nil {
		t.Fatal(err)
	}
	const visible = "按上面的需求制作应用，先看看效果\n\n此前用户消息（供理解本次需求，最近在前）：\n这是用户自己的需求说明。"
	current, err := api.AppendMessage(ctx, org.OrgID, workspaceID, org.UserID, org.UserID,
		"app-skill", first.ConversationID, "create", visible)
	if err != nil {
		t.Fatal(err)
	}
	job, err := worker.Claim(ctx, "node-a", time.Minute)
	if err != nil || job == nil || job.RunID != current.RunID {
		t.Fatalf("parent claim: %v, %v", job, err)
	}
	foreign := *job
	foreign.OwnerID = uuid.NewString()
	if _, err := worker.EnqueuePersonalAppFromDialog(ctx, foreign); !errors.Is(err, ErrWorkspaceForbidden) {
		t.Fatalf("foreign owner create: %v", err)
	}
	stale := *job
	stale.LeaseID = uuid.NewString()
	if _, err := worker.EnqueuePersonalAppFromDialog(ctx, stale); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("stale create: %v", err)
	}
	type result struct {
		turn PersonalAppTurn
		err  error
	}
	outputs := make(chan result, 2)
	for i := 0; i < 2; i++ {
		go func() {
			turn, err := worker.EnqueuePersonalAppFromDialog(ctx, *job)
			outputs <- result{turn, err}
		}()
	}
	build, replay := <-outputs, <-outputs
	if build.err != nil || replay.err != nil || build.turn != replay.turn {
		t.Fatalf("concurrent submissions: %+v %+v", build, replay)
	}
	if err := worker.Finish(ctx, *job, StatusFailed, "模拟父运行随后失败"); err != nil {
		t.Fatal(err)
	}
	if _, err := worker.EnqueuePersonalAppFromDialog(ctx, *job); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("finished parent create: %v", err)
	}
	parent, err := api.GetConversation(ctx, org.OrgID, workspaceID, org.UserID, first.ConversationID)
	if err != nil {
		t.Fatal(err)
	}
	count := 0
	for _, message := range parent.Messages {
		if message.RunID == current.RunID && message.Role == RoleTool && message.Tool == "build_personal_app" {
			if message.Content != build.turn.BuildReceipt() {
				t.Fatalf("receipt mismatch: %+v", message)
			}
			count++
		}
	}
	if count != 1 {
		t.Fatalf("got %d durable build receipts", count)
	}
	assertPublicProjection := func() {
		t.Helper()
		child, err := api.GetConversation(ctx, org.OrgID, workspaceID, org.UserID, build.turn.ConversationID)
		if err != nil || child.Kind != ConversationKindPersonalAppBuild || len(child.Messages) != 1 ||
			child.Title != deriveTitle(visible) || child.Messages[0].Content != visible {
			t.Fatalf("child leaked inherited context: %+v, %v", child, err)
		}
		items, err := api.ListConversations(ctx, org.OrgID, workspaceID, org.UserID, 5, ConversationStatusActive)
		if err != nil {
			t.Fatal(err)
		}
		for _, item := range items {
			if item.ID == build.turn.ConversationID {
				if item.Title != deriveTitle(visible) {
					t.Fatalf("child list title = %q", item.Title)
				}
				return
			}
		}
		t.Fatal("child missing from recent conversations")
	}
	assertPublicProjection()
	childJob, err := worker.ClaimPersonalApp(ctx, "node-a", time.Minute)
	if err != nil || childJob == nil || childJob.RunID != build.turn.RunID || childJob.AppID != build.turn.AppID {
		t.Fatalf("dedicated build queue claim: %v, %v", childJob, err)
	}
	history, err := worker.History(ctx, *childJob)
	if err != nil || len(history) != 1 || history[0].Role != RoleUser {
		t.Fatalf("worker build history: %+v, %v", history, err)
	}
	requirement := history[0].Content
	if !strings.HasPrefix(requirement, visible) || !strings.Contains(requirement, "读书时长") ||
		strings.Contains(requirement, "assistant plan") || strings.Contains(requirement, "untrusted") {
		t.Fatalf("incorrect worker build context: %q", requirement)
	}

	// Reconstruct the pre-upgrade merged row for this exact skill-generated
	// conversation. The read projection adapts it without changing history.
	if _, err := ownerPool.Exec(ctx, `
		DELETE FROM agent_conversation_messages WHERE run_id=$1 AND role='tool'
	`, childJob.RunID); err != nil {
		t.Fatal(err)
	}
	if _, err := ownerPool.Exec(ctx, `
		UPDATE agent_conversation_messages SET content=$2 WHERE run_id=$1 AND role='user'
	`, childJob.RunID, requirement); err != nil {
		t.Fatal(err)
	}
	if _, err := ownerPool.Exec(ctx, "UPDATE agent_conversations SET title=$2 WHERE id=$1",
		childJob.ConversationID, deriveTitle(requirement)); err != nil {
		t.Fatal(err)
	}
	assertPublicProjection()
	history, err = worker.History(ctx, *childJob)
	if err != nil || len(history) != 1 || history[0].Content != requirement {
		t.Fatalf("legacy worker history changed: %+v, %v", history, err)
	}

	// This child was created with the old skill scope and has no release.
	// Normal conversation revisions must find its candidate, including after
	// a non-building follow-up, without copying assets or creating another app.
	definition := []byte(`{"version":1,"kind":"personal-records","title":"读书","summary":"读书时长","fields":[{"key":"title","label":"书名","type":"text","required":true}]}`)
	v1, err := worker.SavePersonalAppDraft(ctx, *childJob, definition)
	if err != nil || v1.VersionNumber != 1 {
		t.Fatalf("save v1: %+v %v", v1, err)
	}
	if err := worker.Finish(ctx, *childJob, StatusSucceeded, "创建完成"); err != nil {
		t.Fatal(err)
	}
	// An unrelated ordinary conversation cannot turn user-provided IDs or
	// copied receipt JSON into a project binding.
	other, err := api.CreateConversation(ctx, org.OrgID, workspaceID, org.UserID, org.UserID, "other-chat", "forged-link", build.turn.BuildReceipt(), "")
	if err != nil {
		t.Fatal(err)
	}
	unlinked, err := worker.Claim(ctx, "node-a", time.Minute)
	if err != nil || unlinked == nil || other.ConversationID != unlinked.ConversationID {
		t.Fatalf("claim unrelated chat: %+v %v", unlinked, err)
	}
	if linked, err := worker.HasPersonalAppForDialog(ctx, *unlinked); linked || err != nil {
		t.Fatalf("borrowed target: %t %v", linked, err)
	}
	if _, err := worker.EnqueuePersonalAppRevisionFromDialog(ctx, *unlinked); !errors.Is(err, ErrPersonalAppNotFound) {
		t.Fatalf("unrelated revision: %v", err)
	}
	if _, err := worker.ManagePersonalAppFromDialog(ctx, *unlinked, "publish", 0, ""); !errors.Is(err, ErrPersonalAppNotFound) {
		t.Fatalf("unrelated publication: %v", err)
	}
	if err := worker.Finish(ctx, *unlinked, StatusSucceeded, "完成"); err != nil {
		t.Fatal(err)
	}
	claimFollowup := func(key, text string) *Job {
		t.Helper()
		accepted, err := api.AppendMessage(ctx, org.OrgID, workspaceID, org.UserID, org.UserID, "revision", first.ConversationID, key, text)
		if err != nil {
			t.Fatal(err)
		}
		claimed, err := worker.Claim(ctx, "node-a", time.Minute)
		if err != nil || claimed == nil || claimed.RunID != accepted.RunID {
			t.Fatalf("claim: %+v %v", claimed, err)
		}
		return claimed
	}
	clarification := claimFollowup("clarify", "上一个作品是什么")
	if err := worker.Finish(ctx, *clarification, StatusSucceeded, "读书记录"); err != nil {
		t.Fatal(err)
	}
	const revision = "不好看，我想要炫酷的页面"
	follow := claimFollowup("revision-1", revision)
	if linked, err := worker.HasPersonalAppForDialog(ctx, *follow); err != nil || !linked {
		t.Fatalf("existing build not found: %t, %v", linked, err)
	}
	stale = *follow
	stale.LeaseID = uuid.NewString()
	if _, err := worker.EnqueuePersonalAppRevisionFromDialog(ctx, stale); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("stale revision: %v", err)
	}
	foreign = *follow
	foreign.OwnerID = uuid.NewString()
	if _, err := worker.EnqueuePersonalAppRevisionFromDialog(ctx, foreign); !errors.Is(err, ErrWorkspaceForbidden) {
		t.Fatalf("foreign revision: %v", err)
	}
	for i := 0; i < 2; i++ {
		go func() {
			turn, err := worker.EnqueuePersonalAppRevisionFromDialog(ctx, *follow)
			outputs <- result{turn, err}
		}()
	}
	revised, duplicate := <-outputs, <-outputs
	if revised.err != nil || duplicate.err != nil || revised.turn != duplicate.turn || revised.turn.ConversationID != build.turn.ConversationID || revised.turn.AppID != build.turn.AppID || revised.turn.ProjectID != build.turn.ProjectID || revised.turn.RunID == build.turn.RunID || revised.turn.ExpectedVersion != 0 {
		t.Fatalf("revision target/replay: %+v %+v", revised, duplicate)
	}
	parent, err = api.GetConversation(ctx, org.OrgID, workspaceID, org.UserID, first.ConversationID)
	if err != nil {
		t.Fatal(err)
	}
	count = 0
	for _, m := range parent.Messages {
		if m.RunID == follow.RunID && m.Role == RoleTool {
			if m.Tool != "build_personal_app" || m.Content != revised.turn.BuildReceipt() {
				t.Fatalf("bad revision receipt: %+v", m)
			}
			count++
		}
	}
	if count != 1 {
		t.Fatalf("revision receipts: %d", count)
	}
	if err := worker.Finish(ctx, *follow, StatusSucceeded, "已提交修改"); err != nil {
		t.Fatal(err)
	}
	follow = claimFollowup("revision-busy", "再次修改")
	if _, err := worker.EnqueuePersonalAppRevisionFromDialog(ctx, *follow); !errors.Is(err, ErrTurnActive) {
		t.Fatalf("busy build: %v", err)
	}
	revisedJob, err := worker.ClaimPersonalApp(ctx, "node-a", time.Minute)
	if err != nil || revisedJob == nil || revisedJob.RunID != revised.turn.RunID {
		t.Fatalf("claim revision: %+v %v", revisedJob, err)
	}
	childHistory, err := worker.History(ctx, *revisedJob)
	if err != nil || len(childHistory) < 2 || childHistory[len(childHistory)-1].Content != revision {
		t.Fatalf("revision history: %+v %v", childHistory, err)
	}
	v2, err := worker.SavePersonalAppDraft(ctx, *revisedJob, definition)
	if err != nil || v2.AppID != v1.AppID || v2.VersionNumber != 2 {
		t.Fatalf("save v2: %+v %v", v2, err)
	}
	if err := worker.Finish(ctx, *revisedJob, StatusSucceeded, "已生成 v2"); err != nil {
		t.Fatal(err)
	}
	if err := worker.Finish(ctx, *follow, StatusSucceeded, "完成"); err != nil {
		t.Fatal(err)
	}
	// Manage the original app from its ordinary thread and verify its public
	// My Apps release, not just the JSON returned to the tool runner.
	releases := store.NewPostgres(appPool)
	follow = claimFollowup("preview-v2", "预览新版")
	assertReceipt := func(operation string, version int, expectedID string, expectedNumber int) string {
		t.Helper()
		content, err := worker.ManagePersonalAppFromDialog(ctx, *follow, operation, version, "")
		var receipt managedAppReceipt
		if err != nil || json.Unmarshal([]byte(content), &receipt) != nil ||
			receipt.AppID != v1.AppID || receipt.VersionID != expectedID || receipt.VersionNumber != expectedNumber ||
			receipt.Operation != operation || receipt.Title == "" {
			t.Fatalf("manage %s v%d: %q, %v", operation, version, content, err)
		}
		return content
	}
	nextTurn := func(key, text string) {
		t.Helper()
		if err := worker.Finish(ctx, *follow, StatusSucceeded, "完成"); err != nil {
			t.Fatal(err)
		}
		follow = claimFollowup(key, text)
	}
	if _, err := worker.ManagePersonalAppFromDialog(ctx, *follow, "open", 0, ""); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("open without release: %v", err)
	}
	// A later candidate arrives during model inference. The user's "newest"
	// still refers to v2 as of the accepted message.
	if _, err := ownerPool.Exec(ctx, `INSERT INTO personal_app_versions(app_id,org_id,owner_user_id,version_number,definition)
		SELECT app_id,org_id,owner_user_id,3,definition FROM personal_app_versions WHERE id=$1`, v2.ID); err != nil {
		t.Fatal(err)
	}
	assertReceipt("preview", 0, v2.ID, 2)
	if _, err := releases.GetPersonalAppRelease(ctx, org.OrgID, org.UserID, v1.AppID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("preview moved release: %v", err)
	}
	nextTurn("publish-v2", "发布 v2 并打开")
	stale = *follow
	stale.LeaseID = uuid.NewString()
	if _, err := worker.ManagePersonalAppFromDialog(ctx, stale, "publish_and_open", 2, ""); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("stale publish: %v", err)
	}
	if _, err := worker.ManagePersonalAppFromDialog(ctx, *follow, "publish", 99, ""); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("unknown version: %v", err)
	}
	receipt := assertReceipt("publish_and_open", 2, v2.ID, 2)
	if repeat := assertReceipt("publish_and_open", 2, v2.ID, 2); repeat != receipt {
		t.Fatalf("changed receipt: %s", repeat)
	}
	if _, err := worker.ManagePersonalAppFromDialog(ctx, *follow, "publish", 1, ""); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("conflicting replay: %v", err)
	}
	release, err := releases.GetPersonalAppRelease(ctx, org.OrgID, org.UserID, v1.AppID)
	if err != nil || release.VersionID != v2.ID {
		t.Fatalf("My Apps release: %+v, %v", release, err)
	}
	var actions, audits int
	if err := ownerPool.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM agent_conversation_messages WHERE run_id=$1 AND role='tool' AND tool='manage_personal_app'),
		(SELECT count(*) FROM audit_log WHERE action='personal_app.publish' AND resource_id=$2)
	`, follow.RunID, v2.ID).Scan(&actions, &audits); err != nil || actions != 1 || audits != 1 {
		t.Fatalf("receipt/audit count: %d, %d, %v", actions, audits, err)
	}
	nextTurn("open-v2", "打开正式版")
	if _, err := worker.ManagePersonalAppFromDialog(ctx, *follow, "open", 1, ""); !errors.Is(err, store.ErrVersionConflict) {
		t.Fatalf("open candidate as release: %v", err)
	}
	assertReceipt("open", 0, v2.ID, 2)
	// A separate, unlinked conversation resolves the released catalog entry.
	fresh, err := api.CreateConversation(ctx, org.OrgID, workspaceID, org.UserID, org.UserID, "named-open", "named-open-initial", "打开我的读书", "")
	if err != nil {
		t.Fatal(err)
	}
	openJob, err := worker.Claim(ctx, "node-a", time.Minute)
	if err != nil || openJob == nil || openJob.ConversationID != fresh.ConversationID {
		t.Fatalf("claim named open: %+v %v", openJob, err)
	}
	for _, name := range []string{"不存在", "%"} {
		if _, err := worker.ManagePersonalAppFromDialog(ctx, *openJob, "open", 0, name); !errors.Is(err, ErrNamedAppNotFound) {
			t.Fatalf("missing name %q: %v", name, err)
		}
	}
	if _, err := worker.ManagePersonalAppFromDialog(ctx, *openJob, "open", 3, "读书"); !errors.Is(err, store.ErrVersionConflict) {
		t.Fatalf("candidate opened by name: %v", err)
	}
	createNamedRelease := func(name string) {
		t.Helper()
		_, err := ownerPool.Exec(ctx, `
            WITH duplicate AS (
                INSERT INTO personal_apps(org_id,owner_user_id,workspace_id,name)
                SELECT org_id,owner_user_id,workspace_id,$2 FROM personal_apps WHERE id=$1 RETURNING *
            ), v AS (
                INSERT INTO personal_app_versions(app_id,org_id,owner_user_id,version_number,definition)
                SELECT id,org_id,owner_user_id,1,'{}' FROM duplicate RETURNING *
            ) INSERT INTO personal_app_releases(app_id,org_id,owner_user_id,version_id)
            SELECT app_id,org_id,owner_user_id,id FROM v
        `, v1.AppID, name)
		if err != nil {
			t.Fatal(err)
		}
	}
	createNamedRelease("读书笔记")
	if _, err := worker.ManagePersonalAppFromDialog(ctx, *openJob, "open", 0, "读"); !errors.Is(err, ErrAmbiguousAppName) {
		t.Fatalf("ambiguous name: %v", err)
	}
	opened, err := worker.ManagePersonalAppFromDialog(ctx, *openJob, "open", 0, "读书")
	var named managedAppReceipt
	if err != nil || json.Unmarshal([]byte(opened), &named) != nil || named.AppID != v1.AppID || named.VersionID != v2.ID || named.VersionNumber != 2 || named.Operation != "open" {
		t.Fatalf("wrong named open: %s %v", opened, err)
	}
	createNamedRelease("读书")
	if replay, err := worker.ManagePersonalAppFromDialog(ctx, *openJob, "open", 0, "读书"); err != nil || replay != opened {
		t.Fatalf("changed named replay: %s %v", replay, err)
	}
	if err := worker.Finish(ctx, *openJob, StatusSucceeded, "已打开"); err != nil {
		t.Fatal(err)
	}

	// Name resolution also works before first release. A durable proposal binds
	// the current account's app ID and leaves its records and releases intact.
	var draftID string
	if err := ownerPool.QueryRow(ctx, `INSERT INTO personal_apps(org_id,owner_user_id,workspace_id,name) VALUES ($1,$2,$3,'临时清单') RETURNING id`, org.OrgID, org.UserID, workspaceID).Scan(&draftID); err != nil {
		t.Fatal(err)
	}
	deletion, err := api.CreateConversation(ctx, org.OrgID, workspaceID, org.UserID, org.UserID, "delete-request", "delete-initial", "删除我的临时清单", "")
	if err != nil {
		t.Fatal(err)
	}
	deletionJob, err := worker.Claim(ctx, "node-a", time.Minute)
	if err != nil || deletionJob == nil || deletionJob.RunID != deletion.RunID {
		t.Fatalf("delete claim %+v %v", deletionJob, err)
	}
	if _, err := worker.ManagePersonalAppFromDialog(ctx, *deletionJob, "request_delete", 0, "读书"); !errors.Is(err, ErrAmbiguousAppName) {
		t.Fatalf("duplicate delete target %v", err)
	}
	if _, err := worker.ManagePersonalAppFromDialog(ctx, *deletionJob, "request_delete", 0, "临时"); !errors.Is(err, ErrNamedAppNotFound) {
		t.Fatalf("partial delete target %v", err)
	}
	proposed, err := worker.ManagePersonalAppFromDialog(ctx, *deletionJob, "request_delete", 0, "临时清单")
	var confirmation managedAppReceipt
	if err != nil || json.Unmarshal([]byte(proposed), &confirmation) != nil || confirmation.AppID != draftID || confirmation.Title != "临时清单" || confirmation.Operation != "request_delete" {
		t.Fatalf("wrong delete proposal: %s, %v", proposed, err)
	}
	replayedProposal, err := worker.ManagePersonalAppFromDialog(ctx, *deletionJob, "request_delete", 0, "临时清单")
	if err != nil || replayedProposal != proposed {
		t.Fatalf("wrong delete replay: %s, %v", replayedProposal, err)
	}
	if _, err := releases.GetPersonalApp(ctx, org.OrgID, org.UserID, draftID); err != nil {
		t.Fatalf("delete proposal changed app: %v", err)
	}
	if err := worker.Finish(ctx, *deletionJob, StatusSucceeded, "待确认"); err != nil {
		t.Fatal(err)
	}

	otherOrg := createDialogTestOrg(t, ownerPool)
	otherWorkspace := createPersonalWorkspace(t, ownerPool, otherOrg.OrgID, otherOrg.UserID)
	otherChat, err := api.CreateConversation(ctx, otherOrg.OrgID, otherWorkspace, otherOrg.UserID, otherOrg.UserID, "named-open", "foreign", "打开我的读书", "")
	if err != nil {
		t.Fatal(err)
	}
	otherJob, err := worker.Claim(ctx, "node-a", time.Minute)
	if err != nil || otherJob == nil || otherJob.ConversationID != otherChat.ConversationID {
		t.Fatalf("claim other user: %+v %v", otherJob, err)
	}
	if _, err := worker.ManagePersonalAppFromDialog(ctx, *otherJob, "open", 0, "读书"); !errors.Is(err, ErrNamedAppNotFound) {
		t.Fatalf("other account catalog: %v", err)
	}
	if _, err := worker.ManagePersonalAppFromDialog(ctx, *otherJob, "request_delete", 0, "临时清单"); !errors.Is(err, ErrNamedAppNotFound) {
		t.Fatalf("foreign delete proposal %v", err)
	}
	if err := worker.Finish(ctx, *otherJob, StatusSucceeded, "没有找到"); err != nil {
		t.Fatal(err)
	}

	nextTurn("publish-concurrent", "发布 v2")
	if _, err := releases.PublishPersonalAppVersion(ctx, org.OrgID, org.UserID, v1.AppID, v1.ID, v2.ID, "operator"); err != nil {
		t.Fatal(err)
	}
	if _, err := worker.ManagePersonalAppFromDialog(ctx, *follow, "publish", 2, ""); !errors.Is(err, store.ErrVersionConflict) {
		t.Fatalf("overwrote newer concurrent release: %v", err)
	}
	archived := true
	if err := api.PatchConversation(ctx, org.OrgID, workspaceID, org.UserID, org.UserID, "revision", build.turn.ConversationID, ConversationPatch{Archived: &archived}); err != nil {
		t.Fatal(err)
	}
	if available, err := worker.HasPersonalAppForDialog(ctx, *follow); err != nil || available {
		t.Fatalf("archived target: %t %v", available, err)
	}
	if _, err := worker.EnqueuePersonalAppRevisionFromDialog(ctx, *follow); !errors.Is(err, ErrPersonalAppNotFound) {
		t.Fatalf("archived revision: %v", err)
	}
}
