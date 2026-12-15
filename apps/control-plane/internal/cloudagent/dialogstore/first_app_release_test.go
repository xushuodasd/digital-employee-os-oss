package dialogstore

import (
	"errors"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/testdb"
)

func TestDraftOnlyRequest(t *testing.T) {
	for _, text := range []string{"做个作品集，先给我看看效果", "先做个草稿", "帮我做个草稿", "给我生成一份预览。", "先试试", "只要预览", "不要自动放桌面", "别发布", "Preview only", "Just a draft"} {
		if !draftOnlyRequest.MatchString(text) {
			t.Errorf("did not keep draft for %q", text)
		}
	}
	for _, text := range []string{"帮我做个炫酷的作品集网页", "做个带预览按钮的应用", "做个草稿管理工具"} {
		if draftOnlyRequest.MatchString(text) {
			t.Errorf("unexpected draft for %q", text)
		}
	}
}

func TestPostgresFirstDialogAppRelease(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}
	api, worker := New(appPool), New(ownerPool)
	releases := store.NewPostgres(appPool)
	for _, tc := range []struct {
		label, request, terminal string
		publish                  bool
	}{
		{"desktop", "帮我做个炫酷的作品集网页", StatusSucceeded, true},
		{"preview", "做个作品集，先给我看看效果", StatusSucceeded, false},
		{"failed", "做个作品集", StatusFailed, false},
	} {
		t.Run(tc.label, func(t *testing.T) {
			org := createDialogTestOrg(t, ownerPool)
			workspace := createPersonalWorkspace(t, ownerPool, org.OrgID, org.UserID)
			turn, err := api.CreateConversation(ctx, org.OrgID, workspace, org.UserID, org.UserID, "initial", "initial", tc.request, "")
			if err != nil {
				t.Fatal(err)
			}
			parent, err := worker.Claim(ctx, "node-a", time.Minute)
			if err != nil || parent == nil || parent.RunID != turn.RunID {
				t.Fatalf("parent claim: %+v %v", parent, err)
			}
			build, err := worker.EnqueuePersonalAppFromDialog(ctx, *parent)
			if err != nil {
				t.Fatal(err)
			}
			if err = worker.Finish(ctx, *parent, StatusSucceeded, "已提交"); err != nil {
				t.Fatal(err)
			}
			child, err := worker.ClaimPersonalApp(ctx, "node-a", time.Minute)
			if err != nil || child == nil || child.RunID != build.RunID {
				t.Fatalf("build claim: %+v %v", child, err)
			}
			definition := []byte(`{"version":1,"kind":"personal-records","title":"作品集","summary":"作品","fields":[{"key":"title","label":"项目","type":"text","required":true}]}`)
			candidate, err := worker.SavePersonalAppDraft(ctx, *child, definition)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := releases.GetPersonalAppRelease(ctx, org.OrgID, org.UserID, candidate.AppID); !errors.Is(err, store.ErrNotFound) {
				t.Fatalf("premature release: %v", err)
			}
			if err := worker.Finish(ctx, *child, tc.terminal, "完成"); err != nil {
				t.Fatal(err)
			}
			release, err := releases.GetPersonalAppRelease(ctx, org.OrgID, org.UserID, candidate.AppID)
			expectedID := ""
			if tc.publish {
				expectedID = candidate.ID
				if err != nil || release.VersionID != expectedID {
					t.Fatalf("release %+v, %v", release, err)
				}
			} else if !errors.Is(err, store.ErrNotFound) {
				t.Fatalf("unexpected release %+v, %v", release, err)
			}
			items, err := releases.ListPersonalApps(ctx, org.OrgID, org.UserID)
			if err != nil || len(items) != 1 || items[0].ID != candidate.AppID || items[0].ReleasedVersionID != expectedID {
				t.Fatalf("desktop catalog: %+v %v", items, err)
			}
		})
	}
}
