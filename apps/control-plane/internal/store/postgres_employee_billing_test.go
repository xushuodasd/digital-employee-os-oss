package store

import (
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func TestPostgresEmployeeBilling(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	ownerID := "00000000-0000-0000-0000-000000000002"

	employee, err := st.CreateEmployee(ctx, testOrgID, ownerID, "trace-pg-bill", domain.EmployeeInput{
		Name: "PG 账单员工", RoleTitle: "标讯分析", Model: "deos-fast",
		Instruction: "输出今日标讯摘要", Tools: []string{"bids.search"},
		Timezone: "Asia/Shanghai", Enabled: true, OwnerID: ownerID,
	})
	if err != nil {
		t.Fatalf("create employee: %v", err)
	}
	idle, err := st.CreateEmployee(ctx, testOrgID, ownerID, "trace-pg-bill", domain.EmployeeInput{
		Name: "PG 零用量员工", RoleTitle: "周报助理", Model: "deos-fast",
		Instruction: "输出周报", Timezone: "Asia/Shanghai", Enabled: true, OwnerID: ownerID,
	})
	if err != nil {
		t.Fatalf("create idle employee: %v", err)
	}

	run, err := st.CreateEmployeeRun(ctx, testOrgID, employee.ID,
		domain.RunTriggerManual, ownerID, "统计今日标讯", "trace-pg-bill-run")
	if err != nil {
		t.Fatalf("create run: %v", err)
	}
	if _, err := st.StartEmployeeRun(ctx, testOrgID, run.ID); err != nil {
		t.Fatalf("start run: %v", err)
	}
	if _, err := st.FinishEmployeeRun(ctx, testOrgID, run.ID, domain.EmployeeRunResult{
		Status: domain.RunSucceeded, Output: "完成",
		PromptTokens: 120, CompletionTokens: 30, CostMicros: 1560,
	}); err != nil {
		t.Fatalf("finish run: %v", err)
	}

	// 员工名下的 Agent 任务参与同一账单聚合。
	task, _, err := st.CreateDesktopTask(ctx, testOrgID, ownerID, domain.DesktopTaskInput{
		EmployeeID: employee.ID, Input: "Agent 汇总", Model: "deos-fast", Source: "agent-gateway",
	}, "trace-pg-bill-task")
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	if _, err := st.StartDesktopTask(ctx, testOrgID, task.ID); err != nil {
		t.Fatalf("start task: %v", err)
	}
	if _, err := st.FinishDesktopTask(ctx, testOrgID, task.ID, domain.DesktopTaskResult{
		Status: domain.DesktopTaskSucceeded, Output: "完成",
		PromptTokens: 50, CompletionTokens: 10, CostMicros: 720,
	}); err != nil {
		t.Fatalf("finish task: %v", err)
	}

	monthStart := time.Date(time.Now().UTC().Year(), time.Now().UTC().Month(), 1, 0, 0, 0, 0, time.UTC)
	monthEnd := monthStart.AddDate(0, 1, 0)

	overview, err := st.EmployeeBillingOverview(ctx, testOrgID, monthStart, monthEnd)
	if err != nil {
		t.Fatalf("billing overview: %v", err)
	}
	if len(overview.Items) != 2 {
		t.Fatalf("overview items = %+v", overview.Items)
	}
	if overview.Totals.Runs != 2 || overview.Totals.TotalTokens != 210 || overview.Totals.CostMicros != 2280 {
		t.Fatalf("overview totals = %+v", overview.Totals)
	}
	if len(overview.Daily) < 28 {
		t.Fatalf("daily days = %d", len(overview.Daily))
	}
	var sawIdle bool
	for _, item := range overview.Items {
		if item.EmployeeID == idle.ID && item.Runs == 0 {
			sawIdle = true
		}
	}
	if !sawIdle {
		t.Fatalf("zero-usage employee missing: %+v", overview.Items)
	}

	detail, err := st.EmployeeBillingDetail(ctx, testOrgID, employee.ID, monthStart, monthEnd)
	if err != nil {
		t.Fatalf("billing detail: %v", err)
	}
	if detail.Totals.Runs != 2 || len(detail.ByTrigger) != 2 {
		t.Fatalf("detail = %+v", detail)
	}
	var sawAgent, sawManual bool
	for _, item := range detail.ByTrigger {
		if item.Trigger == "agent-gateway" && item.Runs == 1 {
			sawAgent = true
		}
		if item.Trigger == domain.RunTriggerManual && item.Runs == 1 {
			sawManual = true
		}
	}
	if !sawAgent || !sawManual {
		t.Fatalf("detail by trigger = %+v", detail.ByTrigger)
	}
	if len(detail.RecentRuns) != 1 || detail.RecentRuns[0].ID != run.ID {
		t.Fatalf("detail recent runs = %+v", detail.RecentRuns)
	}

	if _, err := st.EmployeeBillingDetail(ctx, testOtherOrg, employee.ID, monthStart, monthEnd); err != ErrNotFound {
		t.Fatalf("cross-tenant billing err = %v, want ErrNotFound", err)
	}
}
