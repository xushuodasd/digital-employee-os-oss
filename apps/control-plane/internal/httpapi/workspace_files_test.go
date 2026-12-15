package httpapi

import (
	"bytes"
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
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/workspace"
)

func TestWorkspaceFilesUploadListAndQuota(t *testing.T) {
	memory := store.NewMemory()
	manager := auth.NewManager(testSecret, 15*time.Minute)
	fake := nodeagent.NewFakeRuntime("node-a")
	volumes := nodeagent.NewFakeVolumes()
	router := NewRouter(
		slog.Default(), memory, manager, internalToken, 12, "http://127.0.0.1:9",
		WithWorkspaceRuntime(fake, volumes, workspace.DefaultInteractiveProfile("img"), "node-a", ""),
	)
	token := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	base := "/v1/orgs/" + demoOrgID + "/workspaces"
	created := doJSON(t, router, http.MethodPost, base, token, "", nil)
	var ws domain.Workspace
	if err := json.Unmarshal(created.Body.Bytes(), &ws); err != nil {
		t.Fatal(err)
	}
	root := doJSON(t, router, http.MethodGet, base+"/"+ws.ID+"/files", token, "", nil)
	if root.Code != http.StatusOK || !strings.Contains(root.Body.String(), `"items":[]`) ||
		!strings.Contains(root.Body.String(), `"byteLimit":268435456`) ||
		!strings.Contains(root.Body.String(), `"inodeLimit":8192`) {
		t.Fatalf("stopped root=%d %s", root.Code, root.Body.String())
	}
	if fake.Creates != 0 || fake.Starts != 0 {
		t.Fatal("listing files should not start the workspace runtime")
	}

	upload := putContent(t, router, base+"/"+ws.ID+"/content?path=notes.txt", token, []byte("hello files"))
	if upload.Code != http.StatusNoContent {
		t.Fatalf("upload=%d %s", upload.Code, upload.Body.String())
	}
	list := doJSON(t, router, http.MethodGet, base+"/"+ws.ID+"/files", token, "", nil)
	if list.Code != http.StatusOK || !strings.Contains(list.Body.String(), "notes.txt") {
		t.Fatalf("list=%d %s", list.Code, list.Body.String())
	}

	view := volumes.Views[ws.ID]
	view.ByteLimit = 8
	view.Usage.ByteLimit = 8
	volumes.Views[ws.ID] = view
	blocked := putContent(t, router, base+"/"+ws.ID+"/content?path=too-big.txt", token, []byte("0123456789"))
	if blocked.Code != http.StatusInsufficientStorage {
		t.Fatalf("quota status=%d body=%s", blocked.Code, blocked.Body.String())
	}
}

type artifactVolumes struct {
	*nodeagent.FakeVolumes
	uploaded chan error
}

func (v *artifactVolumes) Upload(ctx context.Context, id, orgID, path string, body io.Reader, size int64) error {
	err := v.FakeVolumes.Upload(ctx, id, orgID, path, body, size)
	v.uploaded <- err
	return err
}

func TestFirstDesktopTaskWritesArtifactWithoutRuntime(t *testing.T) {
	volumes := &artifactVolumes{FakeVolumes: nodeagent.NewFakeVolumes(), uploaded: make(chan error, 1)}
	router, manager, _ := newDesktopTestRouter(t, WithWorkspaceRuntime(nil, volumes, workspace.DefaultInteractiveProfile("img"), "node-a", ""))
	token := issueDesktopToken(t, manager, desktopUserID, "owner")
	orgBase := "/v1/orgs/" + demoOrgID
	desktopBase := orgBase + "/desktop"
	created := doJSON(t, router, http.MethodPost, desktopBase+"/tasks", token, "", map[string]any{
		"employeeId": desktopSeedEmployeeID,
		"input":      "总结今日标讯",
	})
	if created.Code != http.StatusAccepted {
		t.Fatalf("create task=%d %s", created.Code, created.Body.String())
	}
	var task domain.DesktopTask
	if err := json.Unmarshal(created.Body.Bytes(), &task); err != nil {
		t.Fatal(err)
	}

	select {
	case err := <-volumes.uploaded:
		if err != nil {
			t.Fatalf("first artifact upload: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("first task did not upload an artifact")
	}
	final := waitDesktopTask(t, router, token, desktopBase, task.ID, 3*time.Second)
	if final.Status != domain.DesktopTaskSucceeded || strings.TrimSpace(final.Output) == "" {
		t.Fatalf("task=%+v", final)
	}
	existing := doJSON(t, router, http.MethodPost, orgBase+"/workspaces", token, "", nil)
	var ws domain.Workspace
	if err := json.Unmarshal(existing.Body.Bytes(), &ws); existing.Code != http.StatusOK || err != nil {
		t.Fatalf("artifact workspace=%d %s err=%v", existing.Code, existing.Body.String(), err)
	}
	if ws.DesiredState != domain.WorkspaceDesiredStopped || ws.ObservedState != domain.WorkspaceObservedStopped {
		t.Fatalf("artifact changed workspace runtime: %+v", ws)
	}

	filesBase := orgBase + "/workspaces/" + ws.ID
	taskPath := "tasks/" + task.ID
	list := doJSON(t, router, http.MethodGet, filesBase+"/files?path="+taskPath, token, "", nil)
	if list.Code != http.StatusOK || !strings.Contains(list.Body.String(), taskPath+"/output.txt") {
		t.Fatalf("artifact list=%d %s", list.Code, list.Body.String())
	}
	file := doJSON(t, router, http.MethodGet, filesBase+"/content?path="+taskPath+"/output.txt", token, "", nil)
	if file.Code != http.StatusOK || file.Body.String() != final.Output {
		t.Fatalf("artifact download=%d %s", file.Code, file.Body.String())
	}
}

func putContent(
	t *testing.T,
	router http.Handler,
	path, token string,
	body []byte,
) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPut, path, bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/octet-stream")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func TestWorkspaceFileConditionalUploadPreservesExistingContent(t *testing.T) {
	volumes := nodeagent.NewFakeVolumes()
	router, manager, _ := newDesktopTestRouter(t, WithWorkspaceRuntime(nil, volumes, workspace.Profile{}, "", ""))
	token := issueDesktopToken(t, manager, desktopUserID, "owner")
	base := "/v1/orgs/" + demoOrgID + "/workspaces"
	created := doJSON(t, router, http.MethodPost, base, token, "", nil)
	var ws domain.Workspace
	if err := json.Unmarshal(created.Body.Bytes(), &ws); created.Code != http.StatusCreated || err != nil {
		t.Fatalf("create=%d %s err=%v", created.Code, created.Body.String(), err)
	}
	path := base + "/" + ws.ID + "/content?path=shared.txt"
	create := func(body string, sendCondition bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/octet-stream")
		if sendCondition {
			req.Header.Set("If-None-Match", "*")
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
	if first := create("first", true); first.Code != http.StatusNoContent {
		t.Fatalf("create-only upload=%d %s", first.Code, first.Body.String())
	}
	if conflict := create("second", false); conflict.Code != http.StatusPreconditionFailed ||
		!strings.Contains(conflict.Body.String(), `"code":"FILE_EXISTS"`) {
		t.Fatalf("second create-only upload=%d %s", conflict.Code, conflict.Body.String())
	}
	saved := doJSON(t, router, http.MethodGet, path, token, "", nil)
	if saved.Code != http.StatusOK || saved.Body.String() != "first" {
		t.Fatalf("saved file=%d %s", saved.Code, saved.Body.String())
	}
	if replacement := putContent(t, router, path, token, []byte("replacement")); replacement.Code != http.StatusNoContent {
		t.Fatalf("unconditional replacement=%d %s", replacement.Code, replacement.Body.String())
	}
	saved = doJSON(t, router, http.MethodGet, path, token, "", nil)
	if saved.Code != http.StatusOK || saved.Body.String() != "replacement" {
		t.Fatalf("replacement file=%d %s", saved.Code, saved.Body.String())
	}
}

func TestApprovedConfirmationStoresArtifactForTaskOwner(t *testing.T) {
	volumes := nodeagent.NewFakeVolumes()
	router, manager, memory := newDesktopTestRouter(t, WithWorkspaceRuntime(nil, volumes, workspace.Profile{}, "", ""))
	ctx := context.Background()
	const approver = "00000000-0000-0000-0000-000000000003"
	token := issueDesktopToken(t, manager, approver, "owner")
	ownerToken := issueDesktopToken(t, manager, desktopUserID, "owner")
	orgBase := "/v1/orgs/" + demoOrgID

	task, _, err := memory.CreateDesktopTask(ctx, demoOrgID, desktopUserID, domain.DesktopTaskInput{
		Title: "需要确认", Input: "检查待确认记录", Model: "deos-fast",
	}, "trace-confirmation")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := memory.StartDesktopTask(ctx, demoOrgID, task.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := memory.FinishDesktopTask(ctx, demoOrgID, task.ID, domain.DesktopTaskResult{
		Status: domain.DesktopTaskAwaitingConfirmation,
		Output: "审批前产物",
		Steps:  []domain.EmployeeRunStep{{Tool: "bids.follow", RequiresConfirmation: true}},
	}); err != nil {
		t.Fatal(err)
	}
	decide := func(step int) *httptest.ResponseRecorder {
		t.Helper()
		confirmation, err := memory.CreateTaskConfirmation(
			ctx, demoOrgID, task.ID, approver, "bids.follow", "await approval", step, time.Now().Add(time.Hour),
		)
		if err != nil {
			t.Fatal(err)
		}
		return doJSON(t, router, http.MethodPost, orgBase+"/desktop/confirmations/"+confirmation.ID+"/decide",
			token, "", map[string]any{"decision": domain.ConfirmationApproved})
	}
	if decision := decide(1); decision.Code != http.StatusOK {
		t.Fatalf("approval=%d %s", decision.Code, decision.Body.String())
	}
	current, err := memory.GetDesktopTask(ctx, demoOrgID, desktopUserID, task.ID)
	if err != nil || current.Status != domain.DesktopTaskSucceeded {
		t.Fatalf("approved task=%+v err=%v", current, err)
	}
	existing := doJSON(t, router, http.MethodPost, orgBase+"/workspaces", ownerToken, "", nil)
	var ws domain.Workspace
	if err := json.Unmarshal(existing.Body.Bytes(), &ws); existing.Code != http.StatusOK || err != nil {
		t.Fatalf("owner workspace=%d %s err=%v", existing.Code, existing.Body.String(), err)
	}
	filePath := orgBase + "/workspaces/" + ws.ID + "/content?path=tasks/" + task.ID + "/output.txt"
	artifact := doJSON(t, router, http.MethodGet, filePath, ownerToken, "", nil)
	if artifact.Code != http.StatusOK || artifact.Body.String() != current.Output {
		t.Fatalf("owner artifact=%d %s", artifact.Code, artifact.Body.String())
	}
	if edited := putContent(t, router, filePath, ownerToken, []byte("user edits")); edited.Code != http.StatusNoContent {
		t.Fatalf("edit=%d %s", edited.Code, edited.Body.String())
	}
	if stale := decide(2); stale.Code != http.StatusOK {
		t.Fatalf("stale approval=%d %s", stale.Code, stale.Body.String())
	}
	artifact = doJSON(t, router, http.MethodGet, filePath, ownerToken, "", nil)
	if artifact.Code != http.StatusOK || artifact.Body.String() != "user edits" {
		t.Fatalf("stale approval changed artifact=%d %s", artifact.Code, artifact.Body.String())
	}
}
