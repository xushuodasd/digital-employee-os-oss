package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

func TestPersonalAppsHostBoundaryAndRecords(t *testing.T) {
	router, manager := newTestRouter()

	ownerToken := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	viewerToken := issueWorkspaceToken(t, manager, viewerID, demoOrgID, "viewer")
	otherToken := issueWorkspaceToken(
		t, manager, "00000000-0000-0000-0000-000000000011", otherOrgID, "owner",
	)

	ownerWorkspace := createPersonalWorkspace(t, router, demoOrgID, ownerToken)
	viewerWorkspace := createPersonalWorkspace(t, router, demoOrgID, viewerToken)

	base := "/v1/orgs/" + demoOrgID + "/personal-apps"
	created := doJSON(t, router, http.MethodPost, base, ownerToken, "", map[string]any{
		"workspaceId": ownerWorkspace.ID,
		"name":        "差旅清单",
		"description": "个人用",
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create app status=%d body=%s", created.Code, created.Body.String())
	}
	var app domain.PersonalApp
	if err := json.Unmarshal(created.Body.Bytes(), &app); err != nil {
		t.Fatal(err)
	}

	if got := doJSON(t, router, http.MethodPost, base, ownerToken, "", map[string]any{
		"workspaceId": viewerWorkspace.ID,
		"name":        "借用别人的工作区",
	}); got.Code != http.StatusNotFound {
		t.Fatalf("foreign workspace status=%d body=%s", got.Code, got.Body.String())
	}

	list := doJSON(t, router, http.MethodGet, base, ownerToken, "", nil)
	if list.Code != http.StatusOK {
		t.Fatalf("list apps status=%d body=%s", list.Code, list.Body.String())
	}
	var apps struct {
		Items []domain.PersonalApp `json:"items"`
	}
	if err := json.Unmarshal(list.Body.Bytes(), &apps); err != nil {
		t.Fatal(err)
	}
	if len(apps.Items) != 1 || apps.Items[0].ID != app.ID {
		t.Fatalf("owner apps = %+v", apps.Items)
	}

	if got := doJSON(t, router, http.MethodGet, base, viewerToken, "", nil); got.Code != http.StatusOK {
		t.Fatalf("viewer list status=%d body=%s", got.Code, got.Body.String())
	} else {
		var viewerApps struct {
			Items []domain.PersonalApp `json:"items"`
		}
		if err := json.Unmarshal(got.Body.Bytes(), &viewerApps); err != nil {
			t.Fatal(err)
		}
		if len(viewerApps.Items) != 0 {
			t.Fatalf("viewer apps = %+v, want none", viewerApps.Items)
		}
	}
	if got := doJSON(t, router, http.MethodGet, base+"/"+app.ID, viewerToken, "", nil); got.Code != http.StatusNotFound {
		t.Fatalf("same-org other account status=%d body=%s", got.Code, got.Body.String())
	}
	if got := doJSON(t, router, http.MethodGet,
		"/v1/orgs/"+otherOrgID+"/personal-apps/"+app.ID, otherToken, "", nil); got.Code != http.StatusNotFound {
		t.Fatalf("cross-org app status=%d body=%s", got.Code, got.Body.String())
	}
	if got := doJSON(t, router, http.MethodGet, base+"/not-a-uuid", ownerToken, "", nil); got.Code != http.StatusNotFound {
		t.Fatalf("malformed app id status=%d body=%s", got.Code, got.Body.String())
	}

	recordsPath := base + "/" + app.ID + "/records"
	recordResp := doJSON(t, router, http.MethodPost, recordsPath, ownerToken, "", map[string]any{
		"data": map[string]any{"title": "第一版", "done": false},
	})
	if recordResp.Code != http.StatusCreated {
		t.Fatalf("create record status=%d body=%s", recordResp.Code, recordResp.Body.String())
	}
	var record domain.PersonalAppRecord
	if err := json.Unmarshal(recordResp.Body.Bytes(), &record); err != nil {
		t.Fatal(err)
	}
	if record.Version != 1 || record.AppID != app.ID {
		t.Fatalf("unexpected record: %+v", record)
	}

	gotRecord := doJSON(t, router, http.MethodGet, recordsPath+"/"+record.ID, ownerToken, "", nil)
	if gotRecord.Code != http.StatusOK {
		t.Fatalf("get record status=%d body=%s", gotRecord.Code, gotRecord.Body.String())
	}
	if got := doJSON(t, router, http.MethodGet, recordsPath+"/"+record.ID, viewerToken, "", nil); got.Code != http.StatusNotFound {
		t.Fatalf("same-org other account record status=%d body=%s", got.Code, got.Body.String())
	}

	updated := doJSON(t, router, http.MethodPut, recordsPath+"/"+record.ID, ownerToken, "", map[string]any{
		"data":    map[string]any{"title": "第二版", "done": true},
		"version": 1,
	})
	if updated.Code != http.StatusOK {
		t.Fatalf("update record status=%d body=%s", updated.Code, updated.Body.String())
	}
	var updatedRecord domain.PersonalAppRecord
	if err := json.Unmarshal(updated.Body.Bytes(), &updatedRecord); err != nil {
		t.Fatal(err)
	}
	if updatedRecord.Version != 2 {
		t.Fatalf("updated version = %d, want 2", updatedRecord.Version)
	}

	stale := doJSON(t, router, http.MethodPut, recordsPath+"/"+record.ID, ownerToken, "", map[string]any{
		"data":    map[string]any{"title": "过期覆盖"},
		"version": 1,
	})
	if stale.Code != http.StatusConflict {
		t.Fatalf("stale update status=%d body=%s", stale.Code, stale.Body.String())
	}
	var staleError errorBody
	if err := json.Unmarshal(stale.Body.Bytes(), &staleError); err != nil {
		t.Fatal(err)
	}
	if staleError.Code != "VERSION_CONFLICT" {
		t.Fatalf("stale error code = %s", staleError.Code)
	}

	secondApp := doJSON(t, router, http.MethodPost, base, ownerToken, "", map[string]any{
		"workspaceId": ownerWorkspace.ID,
		"name":        "另一个应用",
	})
	if secondApp.Code != http.StatusCreated {
		t.Fatalf("create second app status=%d body=%s", secondApp.Code, secondApp.Body.String())
	}
	var app2 domain.PersonalApp
	if err := json.Unmarshal(secondApp.Body.Bytes(), &app2); err != nil {
		t.Fatal(err)
	}
	if got := doJSON(t, router, http.MethodGet,
		base+"/"+app2.ID+"/records/"+record.ID, ownerToken, "", nil); got.Code != http.StatusNotFound {
		t.Fatalf("cross-app record status=%d body=%s", got.Code, got.Body.String())
	}

	oversized := doJSON(t, router, http.MethodPost, recordsPath, ownerToken, "", map[string]any{
		"data": strings.Repeat("x", domain.PersonalAppRecordMaxBytes),
	})
	if oversized.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized record status=%d body=%s", oversized.Code, oversized.Body.String())
	}

	recordPath := recordsPath + "/" + record.ID
	if got := doJSON(t, router, http.MethodDelete, recordPath, ownerToken, "", nil); got.Code != http.StatusBadRequest {
		t.Fatalf("delete without version status=%d body=%s", got.Code, got.Body.String())
	}
	staleDelete := doJSON(t, router, http.MethodDelete, recordPath+"?version=1", ownerToken, "", nil)
	if staleDelete.Code != http.StatusConflict {
		t.Fatalf("stale delete status=%d body=%s", staleDelete.Code, staleDelete.Body.String())
	}
	var staleDeleteError errorBody
	if err := json.Unmarshal(staleDelete.Body.Bytes(), &staleDeleteError); err != nil {
		t.Fatal(err)
	}
	if staleDeleteError.Code != "VERSION_CONFLICT" {
		t.Fatalf("stale delete error code = %s", staleDeleteError.Code)
	}
	if got := doJSON(t, router, http.MethodGet, recordPath, ownerToken, "", nil); got.Code != http.StatusOK {
		t.Fatalf("record missing after stale delete: status=%d body=%s", got.Code, got.Body.String())
	}

	deleted := doJSON(t, router, http.MethodDelete, recordPath+"?version=2", ownerToken, "", nil)
	if deleted.Code != http.StatusNoContent {
		t.Fatalf("delete record status=%d body=%s", deleted.Code, deleted.Body.String())
	}
	if got := doJSON(t, router, http.MethodGet, recordsPath+"/"+record.ID, ownerToken, "", nil); got.Code != http.StatusNotFound {
		t.Fatalf("deleted record status=%d body=%s", got.Code, got.Body.String())
	}

	if got := doJSON(t, router, http.MethodGet, base, "", "", nil); got.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated list status=%d body=%s", got.Code, got.Body.String())
	}
}

func TestPersonalAppDeleteCascadesRecords(t *testing.T) {
	router, manager := newTestRouter()
	ownerToken := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	workspace := createPersonalWorkspace(t, router, demoOrgID, ownerToken)

	base := "/v1/orgs/" + demoOrgID + "/personal-apps"
	created := doJSON(t, router, http.MethodPost, base, ownerToken, "", map[string]any{
		"workspaceId": workspace.ID,
		"name":        "可删除应用",
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create app status=%d body=%s", created.Code, created.Body.String())
	}
	var app domain.PersonalApp
	if err := json.Unmarshal(created.Body.Bytes(), &app); err != nil {
		t.Fatal(err)
	}
	recordsPath := base + "/" + app.ID + "/records"
	if got := doJSON(t, router, http.MethodPost, recordsPath, ownerToken, "", map[string]any{
		"data": map[string]any{"keep": true},
	}); got.Code != http.StatusCreated {
		t.Fatalf("create record status=%d body=%s", got.Code, got.Body.String())
	}

	if got := doJSON(t, router, http.MethodDelete, base+"/"+app.ID, ownerToken, "", nil); got.Code != http.StatusNoContent {
		t.Fatalf("delete app status=%d body=%s", got.Code, got.Body.String())
	}
	if got := doJSON(t, router, http.MethodGet, recordsPath, ownerToken, "", nil); got.Code != http.StatusNotFound {
		t.Fatalf("records after app delete status=%d body=%s", got.Code, got.Body.String())
	}
}

func createPersonalWorkspace(
	t *testing.T, router http.Handler, orgID, token string,
) domain.Workspace {
	t.Helper()
	response := doJSON(t, router, http.MethodPost, "/v1/orgs/"+orgID+"/workspaces", token, "", nil)
	if response.Code != http.StatusCreated {
		t.Fatalf("create workspace status=%d body=%s", response.Code, response.Body.String())
	}
	var workspace domain.Workspace
	if err := json.Unmarshal(response.Body.Bytes(), &workspace); err != nil {
		t.Fatal(err)
	}
	return workspace
}

func TestPersonalAppPathsRejectPersonalAccessTokens(t *testing.T) {
	// 生成的应用/外部 Agent 不能拿个人令牌直接读写宿主个人数据；
	// personal-apps 只能通过登录账号会话的宿主入口访问。
	if patPathAllowed("/v1/orgs/" + demoOrgID + "/personal-apps") {
		t.Fatal("personal-apps must not be reachable with a personal access token")
	}
	if patPathAllowed("/v1/orgs/" + demoOrgID + "/personal-apps/" + viewerID + "/records") {
		t.Fatal("personal-app records must not be reachable with a personal access token")
	}
}
