package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

const workBuddyOtherOrgID = "00000000-0000-0000-0000-000000000010"

func TestWorkBuddyPairingCapabilityTaskFlow(t *testing.T) {
	router, manager, _ := newDesktopTestRouter(t)
	session := issueDesktopToken(t, manager, desktopUserID, "owner")
	base := "/v1/orgs/" + demoOrgID + "/workbuddy"

	// 1. 管理员生成一次性配对码。
	codeResp := doJSON(t, router, http.MethodPost, base+"/pairing-codes", session, "", nil)
	if codeResp.Code != http.StatusCreated {
		t.Fatalf("create pairing code = %d: %s", codeResp.Code, codeResp.Body.String())
	}
	var pairing struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(codeResp.Body.Bytes(), &pairing); err != nil || len(pairing.Code) != 8 {
		t.Fatalf("pairing code = %+v err=%v", pairing, err)
	}

	// 2. 客户端用配对码换设备令牌。
	pairResp := doJSON(t, router, http.MethodPost, "/v1/workbuddy/pair", "", "", map[string]any{
		"code":       pairing.Code,
		"name":       "WorkBuddy 演示机",
		"platform":   "macOS",
		"appVersion": "0.1.0",
		"capabilities": map[string]any{
			"browsers": []string{"chrome", "safari"},
			"features": []string{"browser.cdp", "human.takeover"},
		},
	})
	if pairResp.Code != http.StatusCreated {
		t.Fatalf("pair = %d: %s", pairResp.Code, pairResp.Body.String())
	}
	var paired struct {
		DeviceID    string `json:"deviceId"`
		DeviceToken string `json:"deviceToken"`
		OrgID       string `json:"orgId"`
	}
	if err := json.Unmarshal(pairResp.Body.Bytes(), &paired); err != nil {
		t.Fatalf("decode pair: %v", err)
	}
	if paired.DeviceID == "" || !strings.HasPrefix(paired.DeviceToken, workBuddyTokenPrefix) || paired.OrgID != demoOrgID {
		t.Fatalf("paired = %+v", paired)
	}
	if strings.Contains(pairResp.Body.String(), "tokenHash") {
		t.Fatalf("pair response leaks token hash")
	}

	// 配对码只能使用一次。
	replay := doJSON(t, router, http.MethodPost, "/v1/workbuddy/pair", "", "", map[string]any{
		"code": pairing.Code, "name": "重复配对",
	})
	if replay.Code != http.StatusUnauthorized {
		t.Fatalf("replay pair = %d, want 401", replay.Code)
	}

	deviceToken := paired.DeviceToken
	// 3. 能力上报。
	caps := doJSON(t, router, http.MethodPost, "/v1/workbuddy/devices/me/capabilities", deviceToken, "", map[string]any{
		"appVersion":   "0.1.1",
		"capabilities": map[string]any{"browsers": []string{"chrome"}},
	})
	if caps.Code != http.StatusOK || !strings.Contains(caps.Body.String(), "chrome") {
		t.Fatalf("capabilities = %d: %s", caps.Code, caps.Body.String())
	}

	// 4. 心跳返回队列统计。
	heartbeat := doJSON(t, router, http.MethodPost, "/v1/workbuddy/devices/me/heartbeat", deviceToken, "", nil)
	if heartbeat.Code != http.StatusOK || !strings.Contains(heartbeat.Body.String(), "serverTime") {
		t.Fatalf("heartbeat = %d: %s", heartbeat.Code, heartbeat.Body.String())
	}

	// 5. 下发任务。
	taskResp := doJSON(t, router, http.MethodPost, base+"/tasks", session, "", map[string]any{
		"deviceId": paired.DeviceID,
		"kind":     "browser.open",
		"input":    map[string]any{"url": "https://example.com"},
	})
	if taskResp.Code != http.StatusCreated {
		t.Fatalf("create task = %d: %s", taskResp.Code, taskResp.Body.String())
	}
	var task struct {
		ID     string `json:"id"`
		Status string `json:"status"`
	}
	if err := json.Unmarshal(taskResp.Body.Bytes(), &task); err != nil || task.ID == "" || task.Status != "queued" {
		t.Fatalf("task = %+v err=%v", task, err)
	}

	// 6. 设备领取任务并拿到租约。
	lease := doJSON(t, router, http.MethodPost, "/v1/workbuddy/devices/me/tasks/lease", deviceToken, "", nil)
	if lease.Code != http.StatusOK || !strings.Contains(lease.Body.String(), task.ID) {
		t.Fatalf("lease = %d: %s", lease.Code, lease.Body.String())
	}

	// 7. 事件上报重复两次：第二次全部按 seq 幂等忽略。
	eventsPath := "/v1/workbuddy/devices/me/tasks/" + task.ID + "/events"
	payload := map[string]any{"events": []map[string]any{
		{"seq": 1, "type": "task.started", "data": map[string]any{"url": "https://example.com"}},
		{"seq": 2, "type": "browser.opened", "data": map[string]any{"title": "Example"}},
	}}
	first := doJSON(t, router, http.MethodPost, eventsPath, deviceToken, "", payload)
	if first.Code != http.StatusOK || !strings.Contains(first.Body.String(), `"accepted":2`) {
		t.Fatalf("append events = %d: %s", first.Code, first.Body.String())
	}
	second := doJSON(t, router, http.MethodPost, eventsPath, deviceToken, "", payload)
	if second.Code != http.StatusOK || !strings.Contains(second.Body.String(), `"accepted":0`) {
		t.Fatalf("append events replay = %d: %s", second.Code, second.Body.String())
	}

	// 8. 断线重连：从 seq=1 之后续传。
	catchup := doJSON(t, router, http.MethodGet, base+"/tasks/"+task.ID+"/events?afterSeq=1", session, "", nil)
	if catchup.Code != http.StatusOK || !strings.Contains(catchup.Body.String(), "browser.opened") ||
		strings.Contains(catchup.Body.String(), "task.started") {
		t.Fatalf("catchup = %d: %s", catchup.Code, catchup.Body.String())
	}

	// 9. 回写终态。
	complete := doJSON(t, router, http.MethodPost, "/v1/workbuddy/devices/me/tasks/"+task.ID+"/complete", deviceToken, "", map[string]any{
		"status": "succeeded",
		"result": map[string]any{"title": "Example Domain"},
	})
	if complete.Code != http.StatusOK || !strings.Contains(complete.Body.String(), `"status":"succeeded"`) {
		t.Fatalf("complete = %d: %s", complete.Code, complete.Body.String())
	}

	// 10. SSE 终态任务：先补发事件，再发送 done。
	stream := doJSON(t, router, http.MethodGet, base+"/tasks/"+task.ID+"/stream?afterSeq=0", session, "", nil)
	if stream.Code != http.StatusOK || !strings.Contains(stream.Body.String(), "event: browser.opened") ||
		!strings.Contains(stream.Body.String(), "event: done") {
		t.Fatalf("stream = %d: %s", stream.Code, stream.Body.String())
	}

	// 11. 设备列表包含能力与在线时间。
	devices := doJSON(t, router, http.MethodGet, base+"/devices", session, "", nil)
	if devices.Code != http.StatusOK || !strings.Contains(devices.Body.String(), "chrome") {
		t.Fatalf("devices = %d: %s", devices.Code, devices.Body.String())
	}

	// 12. 撤销后设备令牌立即失效。
	revoke := doJSON(t, router, http.MethodPost, base+"/devices/"+paired.DeviceID+"/revoke", session, "", nil)
	if revoke.Code != http.StatusNoContent {
		t.Fatalf("revoke = %d: %s", revoke.Code, revoke.Body.String())
	}
	if after := doJSON(t, router, http.MethodPost, "/v1/workbuddy/devices/me/heartbeat", deviceToken, "", nil); after.Code != http.StatusUnauthorized {
		t.Fatalf("heartbeat after revoke = %d, want 401", after.Code)
	}
}

func TestWorkBuddyPermissionsAndTenantIsolation(t *testing.T) {
	router, manager, _ := newDesktopTestRouter(t)
	viewer := issueDesktopToken(t, manager, "00000000-0000-0000-0000-000000000003", "viewer")
	base := "/v1/orgs/" + demoOrgID + "/workbuddy"

	if recorder := doJSON(t, router, http.MethodPost, base+"/pairing-codes", viewer, "", nil); recorder.Code != http.StatusForbidden {
		t.Fatalf("viewer pairing code = %d, want 403", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodGet, base+"/devices", viewer, "", nil); recorder.Code != http.StatusOK {
		t.Fatalf("viewer list devices = %d, want 200: %s", recorder.Code, recorder.Body.String())
	}

	otherOrgToken, _, err := manager.Issue(domain.LoginUser{
		ID: "00000000-0000-0000-0000-000000000011", OrgID: workBuddyOtherOrgID, Roles: []string{"owner"},
	})
	if err != nil {
		t.Fatalf("issue other org token: %v", err)
	}
	if recorder := doJSON(t, router, http.MethodGet, base+"/devices", otherOrgToken, "", nil); recorder.Code != http.StatusForbidden {
		t.Fatalf("cross org devices = %d, want 403", recorder.Code)
	}

	if recorder := doJSON(t, router, http.MethodPost, "/v1/workbuddy/pair", "", "", map[string]any{
		"code": "ZZZZZZZZ", "name": "无效配对",
	}); recorder.Code != http.StatusUnauthorized {
		t.Fatalf("invalid pairing = %d, want 401", recorder.Code)
	}
}
