package store

import (
	"context"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func TestMemoryEmployeeLifecycle(t *testing.T) {
	st := NewMemory()
	ctx := context.Background()
	orgID := "00000000-0000-0000-0000-000000000001"
	ownerID := "00000000-0000-0000-0000-000000000002"

	list, err := st.ListEmployees(ctx, orgID)
	if err != nil {
		t.Fatalf("list employees: %v", err)
	}
	if len(list) != 3 {
		t.Fatalf("seeded employees = %d, want 3", len(list))
	}

	next := time.Now().UTC().Add(time.Hour)
	created, err := st.CreateEmployee(ctx, orgID, ownerID, "trace-create", domain.EmployeeInput{
		Name:        "测试员工",
		RoleTitle:   "测试",
		Description: "仅用于单元测试",
		Model:       "deos-fast",
		Instruction: "输出今天的待办清单",
		Tools:       []string{"bids.search"},
		Schedule:    "0 9 * * 1-5",
		Timezone:    "Asia/Shanghai",
		Enabled:     true,
		OwnerID:     ownerID,
		NextRunAt:   &next,
	})
	if err != nil {
		t.Fatalf("create employee: %v", err)
	}
	if created.Name != "测试员工" || !created.Enabled {
		t.Fatalf("created = %+v", created)
	}

	updated, err := st.UpdateEmployee(ctx, orgID, created.ID, ownerID, "trace-update", domain.EmployeeInput{
		Name:        "测试员工改名",
		Model:       "deos-reason",
		Instruction: "输出今天的待办清单",
		Enabled:     false,
		OwnerID:     ownerID,
	})
	if err != nil {
		t.Fatalf("update employee: %v", err)
	}
	if updated.Name != "测试员工改名" || updated.Enabled {
		t.Fatalf("updated = %+v", updated)
	}

	if err := st.DeleteEmployee(ctx, orgID, created.ID, ownerID, "trace-delete"); err != nil {
		t.Fatalf("delete employee: %v", err)
	}
	if _, err := st.GetEmployee(ctx, orgID, created.ID); err != ErrNotFound {
		t.Fatalf("get deleted employee err = %v, want ErrNotFound", err)
	}
}

func TestMemoryEmployeeRunStateMachine(t *testing.T) {
	st := NewMemory()
	ctx := context.Background()
	orgID := "00000000-0000-0000-0000-000000000001"
	ownerID := "00000000-0000-0000-0000-000000000002"
	employeeID := "00000000-0000-0000-0000-00000000e001"

	run, err := st.CreateEmployeeRun(ctx, orgID, employeeID, domain.RunTriggerManual, ownerID, "总结今日标讯", "trace-run")
	if err != nil {
		t.Fatalf("create run: %v", err)
	}
	if run.Status != domain.RunQueued || run.Input != "总结今日标讯" {
		t.Fatalf("queued run = %+v", run)
	}

	running, err := st.StartEmployeeRun(ctx, orgID, run.ID)
	if err != nil {
		t.Fatalf("start run: %v", err)
	}
	if running.Status != domain.RunRunning || running.StartedAt == nil {
		t.Fatalf("running = %+v", running)
	}

	finished, err := st.FinishEmployeeRun(ctx, orgID, run.ID, domain.EmployeeRunResult{
		Status:           domain.RunSucceeded,
		Output:           "本周新增 12 条标讯",
		PromptTokens:     120,
		CompletionTokens: 60,
		CostMicros:       960,
		Steps: []domain.EmployeeRunStep{{
			At: time.Now().UTC(), Kind: "tool", Tool: "bids.search", Status: "executed",
		}},
		TraceID: "trace-finish",
	})
	if err != nil {
		t.Fatalf("finish run: %v", err)
	}
	if finished.Status != domain.RunSucceeded || finished.FinishedAt == nil {
		t.Fatalf("finished = %+v", finished)
	}
	if finished.CostMicros != 960 || len(finished.Steps) != 1 {
		t.Fatalf("finished usage = %+v", finished)
	}

	if _, err := st.StartEmployeeRun(ctx, orgID, run.ID); err != ErrConflict {
		t.Fatalf("restart finished run err = %v, want ErrConflict", err)
	}

	runs, err := st.ListEmployeeRuns(ctx, orgID, employeeID, 10)
	if err != nil {
		t.Fatalf("list runs: %v", err)
	}
	if len(runs) == 0 || runs[0].ID != run.ID {
		t.Fatalf("latest run = %+v", runs)
	}
	if runs[0].EmployeeName == "" {
		t.Fatal("employee name should be joined into run")
	}
}

func TestMemoryEmployeeSummary(t *testing.T) {
	st := NewMemory()
	ctx := context.Background()
	orgID := "00000000-0000-0000-0000-000000000001"
	ownerID := "00000000-0000-0000-0000-000000000002"
	employeeID := "00000000-0000-0000-0000-00000000e001"

	baseline, err := st.EmployeeSummary(ctx, orgID)
	if err != nil {
		t.Fatalf("summary: %v", err)
	}
	if baseline.TotalEmployees != 3 || baseline.ActiveEmployees != 3 {
		t.Fatalf("summary = %+v", baseline)
	}

	run, err := st.CreateEmployeeRun(ctx, orgID, employeeID, domain.RunTriggerManual, ownerID, "今日汇总", "trace-summary")
	if err != nil {
		t.Fatalf("create run: %v", err)
	}
	if _, err := st.StartEmployeeRun(ctx, orgID, run.ID); err != nil {
		t.Fatalf("start run: %v", err)
	}
	if _, err := st.FinishEmployeeRun(ctx, orgID, run.ID, domain.EmployeeRunResult{
		Status: domain.RunSucceeded, Output: "ok", CostMicros: 1000,
	}); err != nil {
		t.Fatalf("finish run: %v", err)
	}

	summary, err := st.EmployeeSummary(ctx, orgID)
	if err != nil {
		t.Fatalf("summary after run: %v", err)
	}
	if summary.TodayRuns != baseline.TodayRuns+1 {
		t.Fatalf("today runs = %d, want %d", summary.TodayRuns, baseline.TodayRuns+1)
	}
	if summary.TodaySucceeded != baseline.TodaySucceeded+1 {
		t.Fatalf("today succeeded = %d, want %d", summary.TodaySucceeded, baseline.TodaySucceeded+1)
	}
	if summary.TodayCostMicros != baseline.TodayCostMicros+1000 {
		t.Fatalf("today cost = %d", summary.TodayCostMicros)
	}
	if summary.SuccessRate <= 0 || summary.SuccessRate > 100 {
		t.Fatalf("success rate = %v", summary.SuccessRate)
	}
}

func TestMemoryEmployeeTenantIsolation(t *testing.T) {
	st := NewMemory()
	ctx := context.Background()
	otherOrg := "00000000-0000-0000-0000-000000000010"

	items, err := st.ListEmployees(ctx, otherOrg)
	if err != nil {
		t.Fatalf("list other org: %v", err)
	}
	if len(items) != 0 {
		t.Fatalf("other org employees = %d, want 0", len(items))
	}
	if _, err := st.GetEmployee(ctx, otherOrg, "00000000-0000-0000-0000-00000000e001"); err != ErrNotFound {
		t.Fatalf("cross-tenant get err = %v, want ErrNotFound", err)
	}
	if _, err := st.ListEmployeeRuns(ctx, otherOrg, "", 10); err != nil {
		t.Fatalf("list other org runs: %v", err)
	}
	runs, _ := st.ListEmployeeRuns(ctx, otherOrg, "", 10)
	if len(runs) != 0 {
		t.Fatalf("other org runs = %d, want 0", len(runs))
	}
}
