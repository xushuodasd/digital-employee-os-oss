package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func TestEmployeeBillingOverviewAndDetail(t *testing.T) {
	router, manager, memory := newEmployeeTestRouter(t, testGatewayURL)
	token := issueEmployeeToken(t, manager, "billing-owner", "owner")
	base := "/v1/orgs/" + demoOrgID

	create := doJSON(t, router, http.MethodPost, base+"/employees", token, "", employeeBody("账单测试员工"))
	if create.Code != http.StatusCreated {
		t.Fatalf("create employee = %d: %s", create.Code, create.Body.String())
	}
	var employee domain.DigitalEmployee
	if err := json.Unmarshal(create.Body.Bytes(), &employee); err != nil {
		t.Fatalf("decode employee: %v", err)
	}
	// 第二名员工没有任何运行，账单仍需包含零用量席位。
	idle := doJSON(t, router, http.MethodPost, base+"/employees", token, "", employeeBody("零用量员工"))
	if idle.Code != http.StatusCreated {
		t.Fatalf("create idle employee = %d", idle.Code)
	}

	run, err := memory.CreateEmployeeRun(
		t.Context(), demoOrgID, employee.ID, domain.RunTriggerManual, "billing-owner", "统计今日标讯", "trace-bill",
	)
	if err != nil {
		t.Fatalf("create run: %v", err)
	}
	if _, err := memory.StartEmployeeRun(t.Context(), demoOrgID, run.ID); err != nil {
		t.Fatalf("start run: %v", err)
	}
	if _, err := memory.FinishEmployeeRun(t.Context(), demoOrgID, run.ID, domain.EmployeeRunResult{
		Status:           domain.RunSucceeded,
		Output:           "完成",
		PromptTokens:     120,
		CompletionTokens: 30,
		CostMicros:       1560,
	}); err != nil {
		t.Fatalf("finish run: %v", err)
	}

	// 员工名下的 Agent 任务也应计入该员工账单。
	task, _, err := memory.CreateDesktopTask(t.Context(), demoOrgID, "billing-owner", domain.DesktopTaskInput{
		EmployeeID: employee.ID, Input: "Agent 任务", Model: "deos-fast", Source: "agent-gateway",
	}, "trace-bill-task")
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	if _, err := memory.StartDesktopTask(t.Context(), demoOrgID, task.ID); err != nil {
		t.Fatalf("start task: %v", err)
	}
	if _, err := memory.FinishDesktopTask(t.Context(), demoOrgID, task.ID, domain.DesktopTaskResult{
		Status: domain.DesktopTaskSucceeded, Output: "完成",
		PromptTokens: 50, CompletionTokens: 10, CostMicros: 720,
	}); err != nil {
		t.Fatalf("finish task: %v", err)
	}

	month := time.Now().UTC().Format("2006-01")
	overviewRecorder := doJSON(t, router, http.MethodGet, base+"/billing/employees?month="+month, token, "", nil)
	if overviewRecorder.Code != http.StatusOK {
		t.Fatalf("billing overview = %d: %s", overviewRecorder.Code, overviewRecorder.Body.String())
	}
	var overview domain.EmployeeBillingOverview
	if err := json.Unmarshal(overviewRecorder.Body.Bytes(), &overview); err != nil {
		t.Fatalf("decode overview: %v", err)
	}
	if overview.Month != month || len(overview.Items) < 2 {
		t.Fatalf("overview = %+v", overview)
	}
	if overview.Totals.Runs < 2 || overview.Totals.TotalTokens < 210 || overview.Totals.CostMicros < 2280 {
		t.Fatalf("overview totals = %+v", overview.Totals)
	}
	var matched bool
	for _, item := range overview.Items {
		if item.EmployeeID == employee.ID {
			matched = true
			if item.Runs != 2 || item.SuccessRate != 100 {
				t.Fatalf("billing item = %+v", item)
			}
		}
	}
	if !matched {
		t.Fatalf("employee missing from overview: %+v", overview.Items)
	}
	if len(overview.Daily) < 28 {
		t.Fatalf("daily series should cover the month: %d", len(overview.Daily))
	}

	detailRecorder := doJSON(t, router, http.MethodGet,
		base+"/employees/"+employee.ID+"/billing?month="+month, token, "", nil)
	if detailRecorder.Code != http.StatusOK {
		t.Fatalf("billing detail = %d: %s", detailRecorder.Code, detailRecorder.Body.String())
	}
	var detail domain.EmployeeBillingDetail
	if err := json.Unmarshal(detailRecorder.Body.Bytes(), &detail); err != nil {
		t.Fatalf("decode detail: %v", err)
	}
	if detail.EmployeeID != employee.ID || detail.Totals.Runs != 2 || len(detail.ByTrigger) != 2 {
		t.Fatalf("detail = %+v", detail)
	}
	var sawAgent bool
	for _, item := range detail.ByTrigger {
		if item.Trigger == "agent-gateway" && item.Runs == 1 {
			sawAgent = true
		}
		if item.Trigger == domain.RunTriggerManual && item.Runs != 1 {
			t.Fatalf("detail by trigger = %+v", detail.ByTrigger)
		}
	}
	if !sawAgent {
		t.Fatalf("agent task missing from billing: %+v", detail.ByTrigger)
	}
	if len(detail.RecentRuns) != 1 || detail.RecentRuns[0].ID != run.ID {
		t.Fatalf("detail recent runs = %+v", detail.RecentRuns)
	}

	if recorder := doJSON(t, router, http.MethodGet,
		base+"/billing/employees?month=2026-13", token, "", nil); recorder.Code != http.StatusBadRequest {
		t.Fatalf("invalid month = %d, want 400", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodGet,
		base+"/employees/00000000-0000-0000-0000-00000000ffff/billing", token, "", nil); recorder.Code != http.StatusNotFound {
		t.Fatalf("unknown employee billing = %d, want 404", recorder.Code)
	}
}
