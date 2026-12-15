package store

import (
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/testdb"
)

func TestPostgresEmployeeFlow(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	ownerID := "00000000-0000-0000-0000-000000000002"
	next := time.Now().UTC().Add(time.Hour)

	created, err := st.CreateEmployee(ctx, testOrgID, ownerID, "trace-pg-employee", domain.EmployeeInput{
		Name:         "PG 集成员工",
		RoleTitle:    "标讯分析",
		Description:  "Postgres 集成测试",
		Model:        "deos-fast",
		SystemPrompt: "你是集成测试员工。",
		Instruction:  "输出今日标讯摘要",
		Tools:        []string{"bids.search"},
		Schedule:     "0 9 * * 1-5",
		Timezone:     "Asia/Shanghai",
		Enabled:      true,
		OwnerID:      ownerID,
		NextRunAt:    &next,
	})
	if err != nil {
		t.Fatalf("create employee: %v", err)
	}
	if created.NextRunAt == nil || created.OwnerID != ownerID {
		t.Fatalf("created = %+v", created)
	}

	list, err := st.ListEmployees(ctx, testOrgID)
	if err != nil {
		t.Fatalf("list employees: %v", err)
	}
	if len(list) != 1 || list[0].ID != created.ID {
		t.Fatalf("list = %+v", list)
	}

	// 租户隔离：另一个组织看不到 demo 组织的员工。
	otherList, err := st.ListEmployees(ctx, testOtherOrg)
	if err != nil {
		t.Fatalf("list other org: %v", err)
	}
	if len(otherList) != 0 {
		t.Fatalf("other org employees = %d, want 0", len(otherList))
	}
	if _, err := st.GetEmployee(ctx, testOtherOrg, created.ID); err != ErrNotFound {
		t.Fatalf("cross-tenant get err = %v, want ErrNotFound", err)
	}

	run, err := st.CreateEmployeeRun(ctx, testOrgID, created.ID, domain.RunTriggerManual, ownerID, "集成运行", "trace-pg-run")
	if err != nil {
		t.Fatalf("create run: %v", err)
	}
	if run.Status != domain.RunQueued {
		t.Fatalf("queued run = %+v", run)
	}
	if _, err := st.StartEmployeeRun(ctx, testOrgID, run.ID); err != nil {
		t.Fatalf("start run: %v", err)
	}
	finished, err := st.FinishEmployeeRun(ctx, testOrgID, run.ID, domain.EmployeeRunResult{
		Status:           domain.RunSucceeded,
		Output:           "今日 3 条高匹配标讯",
		PromptTokens:     120,
		CompletionTokens: 40,
		CostMicros:       480,
		Steps: []domain.EmployeeRunStep{{
			At: time.Now().UTC(), Kind: "tool", Tool: "bids.search", Status: "executed",
		}},
		TraceID: "trace-pg-run-finished",
	})
	if err != nil {
		t.Fatalf("finish run: %v", err)
	}
	if finished.Status != domain.RunSucceeded || len(finished.Steps) != 1 {
		t.Fatalf("finished = %+v", finished)
	}
	if finished.EmployeeName != created.Name {
		t.Fatalf("employee name join = %q", finished.EmployeeName)
	}

	summary, err := st.EmployeeSummary(ctx, testOrgID)
	if err != nil {
		t.Fatalf("summary: %v", err)
	}
	if summary.TotalEmployees != 1 || summary.ActiveEmployees != 1 || summary.TodayRuns != 1 {
		t.Fatalf("summary = %+v", summary)
	}
}

func TestPostgresEmployeeSchedulerClaimsDue(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	ownerPool := testdb.Owner(t)

	ownerID := "00000000-0000-0000-0000-000000000002"
	past := time.Now().UTC().Add(-time.Minute)
	created, err := st.CreateEmployee(ctx, testOrgID, ownerID, "trace-due", domain.EmployeeInput{
		Name: "到期员工", Model: "deos-fast", Instruction: "执行巡检",
		Schedule: "*/5 * * * *", Timezone: "Asia/Shanghai", Enabled: true,
		OwnerID: ownerID, NextRunAt: &past,
	})
	if err != nil {
		t.Fatalf("create employee: %v", err)
	}

	scheduler := NewEmployeeScheduler(ownerPool)
	claimed, err := scheduler.ClaimDue(ctx, time.Now().UTC(), 10)
	if err != nil {
		t.Fatalf("claim due: %v", err)
	}
	if len(claimed) != 1 || claimed[0].ID != created.ID {
		t.Fatalf("claimed = %+v", claimed)
	}
	if claimed[0].NextRunAt == nil || !claimed[0].NextRunAt.After(time.Now().UTC()) {
		t.Fatalf("next run not advanced: %+v", claimed[0].NextRunAt)
	}

	// 第二次扫描不应重复领取同一员工。
	again, err := scheduler.ClaimDue(ctx, time.Now().UTC(), 10)
	if err != nil {
		t.Fatalf("second claim: %v", err)
	}
	if len(again) != 0 {
		t.Fatalf("second claim = %+v, want empty", again)
	}

	// 中断的 queued/running 运行应被回收为失败。
	run, err := st.CreateEmployeeRun(ctx, testOrgID, created.ID, domain.RunTriggerSchedule, ownerID, "", "trace-due-run")
	if err != nil {
		t.Fatalf("create run: %v", err)
	}
	if _, err := ownerPool.Exec(ctx, `UPDATE employee_runs SET created_at = now() - interval '2 hours' WHERE id = $1`, run.ID); err != nil {
		t.Fatalf("backdate run: %v", err)
	}
	count, err := scheduler.FailStaleRuns(ctx, time.Now().UTC().Add(-30*time.Minute))
	if err != nil {
		t.Fatalf("fail stale: %v", err)
	}
	if count != 1 {
		t.Fatalf("stale count = %d, want 1", count)
	}
	stale, err := st.GetEmployeeRun(ctx, testOrgID, run.ID)
	if err != nil {
		t.Fatalf("get stale run: %v", err)
	}
	if stale.Status != domain.RunFailed {
		t.Fatalf("stale status = %s", stale.Status)
	}
}
