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
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

func newEmployeeTestRouter(t *testing.T, gatewayURL string) (http.Handler, *auth.Manager, *store.Memory) {
	t.Helper()
	manager := auth.NewManager(testSecret, 15*time.Minute)
	memory := store.NewMemory()
	router := NewRouter(slog.Default(), memory, manager, internalToken, 12, gatewayURL)
	return router, manager, memory
}

func issueEmployeeToken(t *testing.T, manager *auth.Manager, userID, role string) string {
	t.Helper()
	token, _, err := manager.Issue(domain.LoginUser{
		ID:    userID,
		OrgID: demoOrgID,
		Roles: []string{role},
	})
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}
	return token
}

func employeeBody(name string) map[string]any {
	return map[string]any{
		"name":         name,
		"roleTitle":    "标讯分析",
		"description":  "集成测试用员工",
		"model":        "deos-fast",
		"systemPrompt": "你是测试员工。",
		"instruction":  "输出今日标讯摘要",
		"tools":        []string{"bids.search"},
		"schedule":     "0 9 * * 1-5",
		"timezone":     "Asia/Shanghai",
		"enabled":      true,
	}
}

func TestEmployeeCRUDFlow(t *testing.T) {
	router, manager, _ := newEmployeeTestRouter(t, testGatewayURL)
	token := issueEmployeeToken(t, manager, "employee-owner", "owner")
	base := "/v1/orgs/" + demoOrgID

	if recorder := doJSON(t, router, http.MethodGet, base+"/employees", token, "", nil); recorder.Code != http.StatusOK {
		t.Fatalf("list employees = %d: %s", recorder.Code, recorder.Body.String())
	}

	create := doJSON(t, router, http.MethodPost, base+"/employees", token, "", employeeBody("集成测试员工"))
	if create.Code != http.StatusCreated {
		t.Fatalf("create employee = %d: %s", create.Code, create.Body.String())
	}
	var created domain.DigitalEmployee
	if err := json.Unmarshal(create.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode employee: %v", err)
	}
	if created.ID == "" || created.NextRunAt == nil || created.OwnerID != "employee-owner" {
		t.Fatalf("created employee = %+v", created)
	}

	detail := doJSON(t, router, http.MethodGet, base+"/employees/"+created.ID, token, "", nil)
	if detail.Code != http.StatusOK {
		t.Fatalf("get employee = %d", detail.Code)
	}

	updateBody := employeeBody("集成测试员工改名")
	updateBody["enabled"] = false
	update := doJSON(t, router, http.MethodPut, base+"/employees/"+created.ID, token, "", updateBody)
	if update.Code != http.StatusOK {
		t.Fatalf("update employee = %d: %s", update.Code, update.Body.String())
	}
	var updated domain.DigitalEmployee
	if err := json.Unmarshal(update.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode updated: %v", err)
	}
	if updated.Name != "集成测试员工改名" || updated.Enabled || updated.NextRunAt != nil {
		t.Fatalf("updated employee = %+v", updated)
	}

	summary := doJSON(t, router, http.MethodGet, base+"/employees/summary", token, "", nil)
	if summary.Code != http.StatusOK {
		t.Fatalf("summary = %d", summary.Code)
	}

	if recorder := doJSON(t, router, http.MethodDelete, base+"/employees/"+created.ID, token, "", nil); recorder.Code != http.StatusNoContent {
		t.Fatalf("delete employee = %d", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodGet, base+"/employees/"+created.ID, token, "", nil); recorder.Code != http.StatusNotFound {
		t.Fatalf("get deleted employee = %d, want 404", recorder.Code)
	}
}

func TestEmployeeValidationRejectsHighRiskToolAndBadCron(t *testing.T) {
	router, manager, _ := newEmployeeTestRouter(t, testGatewayURL)
	token := issueEmployeeToken(t, manager, "employee-owner", "owner")
	base := "/v1/orgs/" + demoOrgID

	highRisk := employeeBody("高风险员工")
	highRisk["tools"] = []string{"bids.follow"}
	if recorder := doJSON(t, router, http.MethodPost, base+"/employees", token, "", highRisk); recorder.Code != http.StatusBadRequest {
		t.Fatalf("high-risk tool = %d, want 400", recorder.Code)
	}

	badCron := employeeBody("坏排班员工")
	badCron["schedule"] = "0 9 * *"
	if recorder := doJSON(t, router, http.MethodPost, base+"/employees", token, "", badCron); recorder.Code != http.StatusBadRequest {
		t.Fatalf("bad cron = %d, want 400", recorder.Code)
	}

	missingInstruction := employeeBody("缺少任务")
	missingInstruction["instruction"] = ""
	if recorder := doJSON(t, router, http.MethodPost, base+"/employees", token, "", missingInstruction); recorder.Code != http.StatusBadRequest {
		t.Fatalf("missing instruction = %d, want 400", recorder.Code)
	}
}

func TestEmployeeRunExecutesAndPersists(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Messages []struct {
				Role      string `json:"role"`
				Content   string `json:"content"`
				ToolCalls []struct {
					ID       string `json:"id"`
					Function struct {
						Name string `json:"name"`
					} `json:"function"`
				} `json:"tool_calls"`
			} `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&payload)
		last := payload.Messages[len(payload.Messages)-1]
		w.Header().Set("Content-Type", "application/json")
		if last.Role == "tool" {
			_, _ = io.WriteString(w, `{
				"choices":[{"message":{"role":"assistant","content":"今日 3 条高匹配标讯，建议优先跟进政务云项目。"}}],
				"usage":{"prompt_tokens":90,"completion_tokens":30,"total_tokens":120},
				"deos":{"trace_id":"employee-trace","cost_micros":260}
			}`)
			return
		}
		_, _ = io.WriteString(w, `{
			"choices":[{"message":{"role":"assistant","content":"",
				"tool_calls":[{"id":"call-1","type":"function",
				"function":{"name":"bids.search","arguments":"{\"keyword\":\"AI\",\"limit\":3}"}}]}}],
			"usage":{"prompt_tokens":15,"completion_tokens":5,"total_tokens":20},
			"deos":{"trace_id":"employee-tool","cost_micros":90}
		}`)
	}))
	defer gateway.Close()

	router, manager, memory := newEmployeeTestRouter(t, gateway.URL)
	token := issueEmployeeToken(t, manager, "00000000-0000-0000-0000-000000000002", "owner")
	base := "/v1/orgs/" + demoOrgID

	create := doJSON(t, router, http.MethodPost, base+"/employees", token, "", employeeBody("运行测试员工"))
	if create.Code != http.StatusCreated {
		t.Fatalf("create employee = %d: %s", create.Code, create.Body.String())
	}
	var created domain.DigitalEmployee
	if err := json.Unmarshal(create.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode employee: %v", err)
	}

	runResp := doJSON(t, router, http.MethodPost, base+"/employees/"+created.ID+"/run", token, "", map[string]any{})
	if runResp.Code != http.StatusAccepted {
		t.Fatalf("run employee = %d: %s", runResp.Code, runResp.Body.String())
	}
	var run domain.EmployeeRun
	if err := json.Unmarshal(runResp.Body.Bytes(), &run); err != nil {
		t.Fatalf("decode run: %v", err)
	}

	var finished domain.EmployeeRun
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		stored, err := memory.GetEmployeeRun(context.Background(), demoOrgID, run.ID)
		if err == nil && (stored.Status == domain.RunSucceeded || stored.Status == domain.RunFailed) {
			finished = stored
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if finished.Status != domain.RunSucceeded {
		t.Fatalf("run did not finish successfully: %+v", finished)
	}
	if !strings.Contains(finished.Output, "高匹配") {
		t.Fatalf("run output = %q", finished.Output)
	}
	if finished.PromptTokens != 105 || finished.CompletionTokens != 35 || finished.CostMicros != 350 {
		t.Fatalf("run usage = %d/%d/%d", finished.PromptTokens, finished.CompletionTokens, finished.CostMicros)
	}
	if len(finished.Steps) != 1 || finished.Steps[0].Tool != "bids.search" || finished.Steps[0].Status != "executed" {
		t.Fatalf("run steps = %+v", finished.Steps)
	}

	runs := doJSON(t, router, http.MethodGet, base+"/employees/"+created.ID+"/runs", token, "", nil)
	if runs.Code != http.StatusOK {
		t.Fatalf("list runs = %d", runs.Code)
	}
	var list struct {
		Items []domain.EmployeeRun `json:"items"`
	}
	if err := json.Unmarshal(runs.Body.Bytes(), &list); err != nil {
		t.Fatalf("decode runs: %v", err)
	}
	if len(list.Items) != 1 || list.Items[0].ID != run.ID {
		t.Fatalf("runs = %+v", list.Items)
	}

	detail := doJSON(t, router, http.MethodGet, base+"/employee-runs/"+run.ID, token, "", nil)
	if detail.Code != http.StatusOK {
		t.Fatalf("get run detail = %d", detail.Code)
	}
}

func TestEmployeeViewerIsReadOnly(t *testing.T) {
	router, manager, _ := newEmployeeTestRouter(t, testGatewayURL)
	viewer := issueEmployeeToken(t, manager, viewerID, "viewer")
	base := "/v1/orgs/" + demoOrgID

	if recorder := doJSON(t, router, http.MethodGet, base+"/employees", viewer, "", nil); recorder.Code != http.StatusOK {
		t.Fatalf("viewer list = %d", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodPost, base+"/employees", viewer, "", employeeBody("viewer 创建")); recorder.Code != http.StatusForbidden {
		t.Fatalf("viewer create = %d, want 403", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodPost,
		base+"/employees/00000000-0000-0000-0000-00000000e001/run", viewer, "", map[string]any{}); recorder.Code != http.StatusForbidden {
		t.Fatalf("viewer run = %d, want 403", recorder.Code)
	}
}

func TestEmployeeCrossTenantNotFound(t *testing.T) {
	router, manager, _ := newEmployeeTestRouter(t, testGatewayURL)
	otherToken, _, err := manager.Issue(domain.LoginUser{
		ID:    "employee-other",
		OrgID: otherOrgID,
		Roles: []string{"owner"},
	})
	if err != nil {
		t.Fatalf("issue other token: %v", err)
	}
	if recorder := doJSON(t, router, http.MethodGet,
		"/v1/orgs/"+demoOrgID+"/employees", otherToken, "", nil); recorder.Code != http.StatusForbidden {
		t.Fatalf("cross-tenant employees = %d, want 403", recorder.Code)
	}
}

// 工具箱不能沿用员工创建时的角色快照，每次工具调用都要复核实时账号状态。
func TestEmployeeToolboxRechecksCurrentActor(t *testing.T) {
	memory := store.NewMemory()
	handlers := &Handlers{coreDeps: coreDeps{store: memory}}
	handlers.initModules()
	box := employeeToolbox{handlers: handlers}
	ctx := context.Background()
	ownerID := "00000000-0000-0000-0000-000000000002"

	if _, err := box.Run(ctx, demoOrgID, ownerID, "bids.search", json.RawMessage(`{"limit":1}`)); err != nil {
		t.Fatalf("active owner tool run: %v", err)
	}
	if _, err := box.Run(ctx, otherOrgID, ownerID, "bids.search", json.RawMessage(`{"limit":1}`)); err == nil {
		t.Fatal("cross-tenant actor should be denied")
	}

	disabled := "disabled"
	if _, err := memory.UpdateMember(
		ctx, demoOrgID, viewerID, "trace-toolbox", ownerID, domain.MemberUpdate{Status: &disabled},
	); err != nil {
		t.Fatalf("disable owner: %v", err)
	}
	if _, err := box.Run(ctx, demoOrgID, ownerID, "bids.search", json.RawMessage(`{"limit":1}`)); err == nil {
		t.Fatal("disabled actor should be denied")
	}
}
