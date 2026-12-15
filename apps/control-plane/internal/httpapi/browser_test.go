package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

// pairBrowserTestDevice 走一遍配对流程，返回设备 ID 与设备令牌。
func pairBrowserTestDevice(t *testing.T, router http.Handler, session string) (string, string) {
	t.Helper()
	codeResp := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/workbuddy/pairing-codes", session, "", nil)
	if codeResp.Code != http.StatusCreated {
		t.Fatalf("create pairing code = %d: %s", codeResp.Code, codeResp.Body.String())
	}
	var pairing struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(codeResp.Body.Bytes(), &pairing); err != nil {
		t.Fatalf("decode pairing code: %v", err)
	}
	pairResp := doJSON(t, router, http.MethodPost, "/v1/workbuddy/pair", "", "", map[string]any{
		"code":         pairing.Code,
		"name":         "浏览器演示机",
		"platform":     "macOS",
		"capabilities": map[string]any{"features": []string{"browser.cdp", "human.takeover"}},
	})
	if pairResp.Code != http.StatusCreated {
		t.Fatalf("pair = %d: %s", pairResp.Code, pairResp.Body.String())
	}
	var paired struct {
		DeviceID    string `json:"deviceId"`
		DeviceToken string `json:"deviceToken"`
	}
	if err := json.Unmarshal(pairResp.Body.Bytes(), &paired); err != nil {
		t.Fatalf("decode pair: %v", err)
	}
	return paired.DeviceID, paired.DeviceToken
}

func TestBrowserSessionFlow(t *testing.T) {
	router, manager, _ := newDesktopTestRouter(t)
	session := issueDesktopToken(t, manager, desktopUserID, "owner")
	deviceID, deviceToken := pairBrowserTestDevice(t, router, session)
	base := "/v1/orgs/" + demoOrgID + "/browser/sessions"

	// 1. 创建会话会同时下发 browser.session.open 任务。
	createResp := doJSON(t, router, http.MethodPost, base, session, "", map[string]any{
		"deviceId": deviceID,
		"url":      "https://example.com",
		"viewport": map[string]any{"width": 1440, "height": 900},
	})
	if createResp.Code != http.StatusCreated {
		t.Fatalf("create session = %d: %s", createResp.Code, createResp.Body.String())
	}
	var created struct {
		ID     string `json:"id"`
		Status string `json:"status"`
		TaskID string `json:"taskId"`
	}
	if err := json.Unmarshal(createResp.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode session: %v", err)
	}
	if created.ID == "" || created.Status != "creating" || created.TaskID == "" {
		t.Fatalf("created session = %+v", created)
	}

	// 2. 设备领取打开任务并上报 CDP 端点。
	lease := doJSON(t, router, http.MethodPost, "/v1/workbuddy/devices/me/tasks/lease", deviceToken, "", nil)
	if lease.Code != http.StatusOK || !strings.Contains(lease.Body.String(), "browser.session.open") {
		t.Fatalf("lease open task = %d: %s", lease.Code, lease.Body.String())
	}
	reportPath := "/v1/workbuddy/devices/me/browser-sessions/" + created.ID
	report := doJSON(t, router, http.MethodPost, reportPath, deviceToken, "", map[string]any{
		"status":      "active",
		"cdpEndpoint": "http://127.0.0.1:9222",
		"wsUrl":       "ws://127.0.0.1:9222/devtools/browser/abc",
		"currentUrl":  "https://example.com/login",
		"title":       "Example 登录",
		"viewport":    map[string]any{"width": 1280, "height": 800},
	})
	if report.Code != http.StatusOK || !strings.Contains(report.Body.String(), `"status":"active"`) {
		t.Fatalf("report session = %d: %s", report.Code, report.Body.String())
	}
	if strings.Contains(report.Body.String(), "127.0.0.1:9222") == false {
		t.Fatalf("report missing cdp endpoint: %s", report.Body.String())
	}

	// 3. 会话列表与详情可见。
	list := doJSON(t, router, http.MethodGet, base+"?deviceId="+deviceID, session, "", nil)
	if list.Code != http.StatusOK || !strings.Contains(list.Body.String(), created.ID) {
		t.Fatalf("list sessions = %d: %s", list.Code, list.Body.String())
	}
	detail := doJSON(t, router, http.MethodGet, base+"/"+created.ID, session, "", nil)
	if detail.Code != http.StatusOK || !strings.Contains(detail.Body.String(), "Example 登录") {
		t.Fatalf("get session = %d: %s", detail.Code, detail.Body.String())
	}

	// 4. AI 动作在正常状态下会转换成设备任务。
	action := doJSON(t, router, http.MethodPost, base+"/"+created.ID+"/actions", session, "", map[string]any{
		"action": "browser.navigate",
		"params": map[string]any{"url": "https://example.com/dashboard"},
	})
	if action.Code != http.StatusCreated || !strings.Contains(action.Body.String(), browserSessionActionKind) {
		t.Fatalf("dispatch action = %d: %s", action.Code, action.Body.String())
	}

	// 5. 真人接管：viewer 没有 device.manage，强制接管被拒。
	viewer := issueDesktopToken(t, manager, "00000000-0000-0000-0000-000000000003", "viewer")
	if denied := doJSON(t, router, http.MethodPost, base+"/"+created.ID+"/takeover", viewer, "", nil); denied.Code != http.StatusForbidden {
		t.Fatalf("viewer takeover = %d, want 403", denied.Code)
	}
	takeover := doJSON(t, router, http.MethodPost, base+"/"+created.ID+"/takeover", session, "", nil)
	if takeover.Code != http.StatusOK || !strings.Contains(takeover.Body.String(), `"status":"taken_over"`) {
		t.Fatalf("takeover = %d: %s", takeover.Code, takeover.Body.String())
	}

	// 接管期间 AI 动作被 409 拒绝，避免与人工操作互相踩踏。
	if blocked := doJSON(t, router, http.MethodPost, base+"/"+created.ID+"/actions", session, "", map[string]any{
		"action": "browser.click", "params": map[string]any{"selector": "#submit"},
	}); blocked.Code != http.StatusConflict || !strings.Contains(blocked.Body.String(), "SESSION_TAKEN_OVER") {
		t.Fatalf("action during takeover = %d: %s", blocked.Code, blocked.Body.String())
	}
	// 设备把状态改回 active 的尝试被忽略。
	still := doJSON(t, router, http.MethodPost, reportPath, deviceToken, "", map[string]any{
		"status": "active", "currentUrl": "https://example.com/manual",
	})
	if still.Code != http.StatusOK || !strings.Contains(still.Body.String(), `"status":"taken_over"`) ||
		!strings.Contains(still.Body.String(), "/manual") {
		t.Fatalf("report during takeover = %d: %s", still.Code, still.Body.String())
	}

	// 6. 释放接管后 AI 恢复可操作。
	release := doJSON(t, router, http.MethodPost, base+"/"+created.ID+"/takeover", session, "", map[string]any{"takeover": false})
	if release.Code != http.StatusOK || !strings.Contains(release.Body.String(), `"status":"active"`) {
		t.Fatalf("release = %d: %s", release.Code, release.Body.String())
	}
	if again := doJSON(t, router, http.MethodPost, base+"/"+created.ID+"/actions", session, "", map[string]any{
		"action": "browser.screenshot", "params": map[string]any{},
	}); again.Code != http.StatusCreated {
		t.Fatalf("action after release = %d: %s", again.Code, again.Body.String())
	}

	// 7. 关闭会话会下发回收任务，关闭后动作 409。
	closeResp := doJSON(t, router, http.MethodPost, base+"/"+created.ID+"/close", session, "", nil)
	if closeResp.Code != http.StatusOK || !strings.Contains(closeResp.Body.String(), `"status":"closed"`) {
		t.Fatalf("close = %d: %s", closeResp.Code, closeResp.Body.String())
	}
	// 关闭会话会下发回收任务（队列里可能还有先前的动作任务，用任务列表确认）。
	tasks := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/workbuddy/tasks?deviceId="+deviceID, session, "", nil)
	if tasks.Code != http.StatusOK || !strings.Contains(tasks.Body.String(), "browser.session.close") {
		t.Fatalf("close task missing = %d: %s", tasks.Code, tasks.Body.String())
	}
	if closedAction := doJSON(t, router, http.MethodPost, base+"/"+created.ID+"/actions", session, "", map[string]any{
		"action": "browser.navigate",
	}); closedAction.Code != http.StatusConflict || !strings.Contains(closedAction.Body.String(), "SESSION_CLOSED") {
		t.Fatalf("action after close = %d: %s", closedAction.Code, closedAction.Body.String())
	}
	// 设备上报已关闭会话被拒绝（409：会话终态不可再变更）。
	if afterClose := doJSON(t, router, http.MethodPost, reportPath, deviceToken, "", map[string]any{
		"status": "active",
	}); afterClose.Code != http.StatusConflict {
		t.Fatalf("report after close = %d, want 409", afterClose.Code)
	}
}

func TestBrowserSessionValidationAndIsolation(t *testing.T) {
	router, manager, _ := newDesktopTestRouter(t)
	session := issueDesktopToken(t, manager, desktopUserID, "owner")
	deviceID, deviceToken := pairBrowserTestDevice(t, router, session)
	base := "/v1/orgs/" + demoOrgID + "/browser/sessions"

	if bad := doJSON(t, router, http.MethodPost, base, session, "", map[string]any{}); bad.Code != http.StatusBadRequest {
		t.Fatalf("create without deviceId = %d, want 400", bad.Code)
	}
	if bad := doJSON(t, router, http.MethodPost, base, session, "", map[string]any{
		"deviceId": deviceID, "viewport": map[string]any{"width": 99999, "height": 10},
	}); bad.Code != http.StatusBadRequest {
		t.Fatalf("create with bad viewport = %d, want 400", bad.Code)
	}

	createResp := doJSON(t, router, http.MethodPost, base, session, "", map[string]any{"deviceId": deviceID})
	if createResp.Code != http.StatusCreated {
		t.Fatalf("create session = %d: %s", createResp.Code, createResp.Body.String())
	}
	var created struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(createResp.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode session: %v", err)
	}

	// 其他设备令牌不能上报本会话。
	otherDeviceID, otherToken := pairBrowserTestDevice(t, router, session)
	if otherDeviceID == deviceID {
		t.Fatalf("paired device id reused")
	}
	if cross := doJSON(t, router, http.MethodPost, "/v1/workbuddy/devices/me/browser-sessions/"+created.ID, otherToken, "", map[string]any{
		"status": "active",
	}); cross.Code != http.StatusNotFound {
		t.Fatalf("cross device report = %d, want 404", cross.Code)
	}

	// 未配对令牌无法上报。
	if anon := doJSON(t, router, http.MethodPost, "/v1/workbuddy/devices/me/browser-sessions/"+created.ID, "jwt-not-device-token", "", map[string]any{
		"status": "active",
	}); anon.Code != http.StatusUnauthorized {
		t.Fatalf("report with jwt = %d, want 401", anon.Code)
	}

	// 其他租户看不到会话（跨租户访问在权限层即被拒绝）。
	otherOrgToken, _, err := manager.Issue(domain.LoginUser{
		ID: "00000000-0000-0000-0000-000000000011", OrgID: workBuddyOtherOrgID, Roles: []string{"owner"},
	})
	if err != nil {
		t.Fatalf("issue other org token: %v", err)
	}
	if cross := doJSON(t, router, http.MethodGet, "/v1/orgs/"+workBuddyOtherOrgID+"/browser/sessions/"+created.ID, otherOrgToken, "", nil); cross.Code != http.StatusNotFound {
		t.Fatalf("cross org get = %d, want 404", cross.Code)
	}

	// 非法动作名被拒。
	if bad := doJSON(t, router, http.MethodPost, base+"/"+created.ID+"/actions", session, "", map[string]any{
		"action": "bad action!",
	}); bad.Code != http.StatusBadRequest {
		t.Fatalf("invalid action = %d, want 400", bad.Code)
	}

	_ = deviceToken
}
