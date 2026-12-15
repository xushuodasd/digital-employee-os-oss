package store

import (
	"context"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

func (m *Memory) seedEmployees() {
	now := time.Now().UTC()
	ownerID := "00000000-0000-0000-0000-000000000002"
	orgID := "00000000-0000-0000-0000-000000000001"
	twoDays := now.Add(48 * time.Hour)
	oneDay := now.Add(24 * time.Hour)
	twoHoursAgo := now.Add(-2 * time.Hour)
	oneDayAgo := now.Add(-24 * time.Hour)
	fiveDaysAgo := now.Add(-5 * 24 * time.Hour)
	twentyDaysAgo := now.Add(-20 * 24 * time.Hour)
	fifteenDaysAgo := now.Add(-15 * 24 * time.Hour)
	thirtyDaysAgo := now.Add(-30 * 24 * time.Hour)

	employees := []domain.DigitalEmployee{
		{
			ID: "00000000-0000-0000-0000-00000000e001", OrgID: orgID,
			Name: "标讯监控员", RoleTitle: "标讯监控员",
			Description:  "每个工作日早上扫描公开标讯，挑出与政务云、数据治理相关的高匹配机会。",
			Model:        "deos-fast",
			SystemPrompt: "你是标讯监控员。请用中文输出，只基于工具返回的数据，不要编造项目或金额。",
			Instruction:  "检索最近的 AI、政务云、数据治理标讯，按匹配度给出 3 条重点机会与跟进建议。",
			Tools:        []string{"bids.search"},
			Schedule:     "0 9 * * 1-5",
			Timezone:     "Asia/Shanghai",
			Enabled:      true,
			OwnerID:      ownerID,
			NextRunAt:    &oneDay,
			LastRunAt:    &twoHoursAgo,
			CreatedAt:    twentyDaysAgo,
			UpdatedAt:    twoHoursAgo,
		},
		{
			ID: "00000000-0000-0000-0000-00000000e002", OrgID: orgID,
			Name: "政策匹配员", RoleTitle: "政策匹配员",
			Description:  "按企业画像匹配惠企政策，输出可申报清单与截止时间。",
			Model:        "deos-fast",
			SystemPrompt: "你是政策匹配员。请用中文输出，说明匹配理由，并标注需要人工核实的字段。",
			Instruction:  "整理当前可申报的惠企政策，按截止时间排序，给出 3 条优先申报建议。",
			Tools:        []string{"bids.search", "approvals.list"},
			Timezone:     "Asia/Shanghai",
			Enabled:      true,
			OwnerID:      ownerID,
			LastRunAt:    &oneDayAgo,
			CreatedAt:    fifteenDaysAgo,
			UpdatedAt:    oneDayAgo,
		},
		{
			ID: "00000000-0000-0000-0000-00000000e003", OrgID: orgID,
			Name: "周报助理", RoleTitle: "周报助理",
			Description:  "每周五汇总标讯与审批进展，生成可直接分发的周报草稿。",
			Model:        "deos-reason",
			SystemPrompt: "你是周报助理。请用中文输出结构化的周报：本周进展、风险、下周计划，不要编造数据。",
			Instruction:  "汇总本周标讯与审批进展，生成 3 个进展、2 个风险和下周计划的周报草稿。",
			Tools:        []string{"bids.search", "approvals.list"},
			Schedule:     "0 18 * * 5",
			Timezone:     "Asia/Shanghai",
			Enabled:      true,
			OwnerID:      ownerID,
			NextRunAt:    &twoDays,
			LastRunAt:    &fiveDaysAgo,
			CreatedAt:    thirtyDaysAgo,
			UpdatedAt:    fiveDaysAgo,
		},
	}
	for _, employee := range employees {
		m.employees[employee.ID] = employee
	}

	runs := []domain.EmployeeRun{
		{
			ID: "00000000-0000-0000-0000-00000000f001", OrgID: orgID,
			EmployeeID: "00000000-0000-0000-0000-00000000e001",
			Trigger:    domain.RunTriggerSchedule, Status: domain.RunSucceeded,
			Input:        "检索最近的 AI、政务云、数据治理标讯，按匹配度给出 3 条重点机会与跟进建议。",
			Output:       "今日共检索到 12 条标讯，3 条高匹配：政务云 AI 中台（预算 860 万）、政策计算器平台（420 万）、数据治理平台升级。建议优先跟进前两条，并在本周内完成商机立项。",
			PromptTokens: 860, CompletionTokens: 420, CostMicros: 3860,
			Steps: []domain.EmployeeRunStep{{
				At: twoHoursAgo.Add(-5 * time.Second), Kind: "tool", Tool: "bids.search",
				Status: "executed", Detail: "返回 3 条高匹配标讯",
			}},
			TraceID: "seed-run-1", RequestedBy: ownerID,
			StartedAt: timePtr(twoHoursAgo.Add(-9 * time.Second)), FinishedAt: &twoHoursAgo,
			CreatedAt: twoHoursAgo,
		},
		{
			ID: "00000000-0000-0000-0000-00000000f002", OrgID: orgID,
			EmployeeID: "00000000-0000-0000-0000-00000000e001",
			Trigger:    domain.RunTriggerManual, Status: domain.RunFailed,
			Input: "检索最近的 AI 标讯并总结", ErrorMessage: "AI 网关超时，请稍后重试",
			PromptTokens: 120, CostMicros: 480,
			Steps:   []domain.EmployeeRunStep{},
			TraceID: "seed-run-2", RequestedBy: ownerID,
			StartedAt: timePtr(oneDayAgo.Add(-20 * time.Second)), FinishedAt: &oneDayAgo,
			CreatedAt: oneDayAgo,
		},
		{
			ID: "00000000-0000-0000-0000-00000000f003", OrgID: orgID,
			EmployeeID: "00000000-0000-0000-0000-00000000e002",
			Trigger:    domain.RunTriggerManual, Status: domain.RunSucceeded,
			Input:        "整理当前可申报的惠企政策，按截止时间排序，给出 3 条优先申报建议。",
			Output:       "当前可申报政策 5 项，建议优先申报研发费用加计扣除、专精特新奖励与数字化改造补贴；其中数字化改造补贴需在 12 月 10 日前提交材料。",
			PromptTokens: 640, CompletionTokens: 260, CostMicros: 2680,
			Steps:   []domain.EmployeeRunStep{},
			TraceID: "seed-run-3", RequestedBy: ownerID,
			StartedAt: timePtr(oneDayAgo.Add(-11 * time.Second)), FinishedAt: &oneDayAgo,
			CreatedAt: oneDayAgo,
		},
		{
			ID: "00000000-0000-0000-0000-00000000f004", OrgID: orgID,
			EmployeeID: "00000000-0000-0000-0000-00000000e003",
			Trigger:    domain.RunTriggerSchedule, Status: domain.RunSucceeded,
			Input:        "汇总本周标讯与审批进展，生成 3 个进展、2 个风险和下周计划的周报草稿。",
			Output:       "本周进展：新增标讯 12 条、完成 2 个商机立项、审批平均时长缩短到 4 小时。风险：数据治理平台预算未确认、政务云项目竞争对手报价偏低。下周计划：完成 3 次客户拜访并提交 2 份方案。",
			PromptTokens: 980, CompletionTokens: 520, CostMicros: 4380,
			Steps: []domain.EmployeeRunStep{
				{
					At: fiveDaysAgo.Add(-8 * time.Second), Kind: "tool", Tool: "bids.search",
					Status: "executed", Detail: "返回 12 条本周标讯",
				},
				{
					At: fiveDaysAgo.Add(-6 * time.Second), Kind: "tool", Tool: "approvals.list",
					Status: "executed", Detail: "返回 6 条审批记录",
				},
			},
			TraceID: "seed-run-4", RequestedBy: ownerID,
			StartedAt: timePtr(fiveDaysAgo.Add(-12 * time.Second)), FinishedAt: &fiveDaysAgo,
			CreatedAt: fiveDaysAgo,
		},
	}
	for _, run := range runs {
		m.employeeRuns[run.ID] = run
	}
}

func timePtr(value time.Time) *time.Time { return &value }

func cloneEmployee(employee domain.DigitalEmployee) domain.DigitalEmployee {
	cloned := employee
	cloned.Tools = append([]string(nil), employee.Tools...)
	if employee.NextRunAt != nil {
		value := *employee.NextRunAt
		cloned.NextRunAt = &value
	}
	if employee.LastRunAt != nil {
		value := *employee.LastRunAt
		cloned.LastRunAt = &value
	}
	return cloned
}

func cloneEmployeeRun(run domain.EmployeeRun) domain.EmployeeRun {
	cloned := run
	if run.Steps != nil {
		cloned.Steps = append([]domain.EmployeeRunStep(nil), run.Steps...)
	}
	if run.StartedAt != nil {
		value := *run.StartedAt
		cloned.StartedAt = &value
	}
	if run.FinishedAt != nil {
		value := *run.FinishedAt
		cloned.FinishedAt = &value
	}
	return cloned
}

// employeeAggregates 统计某个员工今天的运行情况，供列表直接展示。
func (m *Memory) employeeAggregatesLocked(employee *domain.DigitalEmployee, dayStart time.Time) {
	employee.TodayRuns = 0
	employee.TodaySucceeded = 0
	employee.TodayCostMicros = 0
	employee.LastRunStatus = ""
	var lastAt time.Time
	for _, run := range m.employeeRuns {
		if run.OrgID != employee.OrgID || run.EmployeeID != employee.ID {
			continue
		}
		if run.CreatedAt.After(lastAt) {
			lastAt = run.CreatedAt
			employee.LastRunStatus = run.Status
		}
		if !run.CreatedAt.Before(dayStart) {
			employee.TodayRuns++
			if run.Status == domain.RunSucceeded {
				employee.TodaySucceeded++
			}
			employee.TodayCostMicros += run.CostMicros
		}
	}
	employee.SuccessRate = successRate(employee.TodayRuns, employee.TodaySucceeded)
}

func successRate(total, succeeded int) float64 {
	if total <= 0 {
		return 0
	}
	return math.Round(float64(succeeded)/float64(total)*1000) / 10
}

func (m *Memory) ListEmployees(_ context.Context, orgID string) ([]domain.DigitalEmployee, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	dayStart := startOfDayUTC(time.Now())
	items := make([]domain.DigitalEmployee, 0)
	for _, employee := range m.employees {
		if employee.OrgID != orgID {
			continue
		}
		item := cloneEmployee(employee)
		m.employeeAggregatesLocked(&item, dayStart)
		items = append(items, item)
	}
	sort.Slice(items, func(i, j int) bool {
		return items[i].CreatedAt.Before(items[j].CreatedAt)
	})
	return items, nil
}

func (m *Memory) GetEmployee(_ context.Context, orgID, employeeID string) (domain.DigitalEmployee, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	employee, ok := m.employees[employeeID]
	if !ok || employee.OrgID != orgID {
		return domain.DigitalEmployee{}, ErrNotFound
	}
	item := cloneEmployee(employee)
	m.employeeAggregatesLocked(&item, startOfDayUTC(time.Now()))
	return item, nil
}

func (m *Memory) CreateEmployee(
	_ context.Context,
	orgID, actorID, traceID string,
	input domain.EmployeeInput,
) (domain.DigitalEmployee, error) {
	name := strings.TrimSpace(input.Name)
	if name == "" {
		return domain.DigitalEmployee{}, ErrValidation
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	now := time.Now().UTC()
	employee := domain.DigitalEmployee{
		ID:           uuid.NewString(),
		OrgID:        orgID,
		Name:         name,
		RoleTitle:    strings.TrimSpace(input.RoleTitle),
		Description:  strings.TrimSpace(input.Description),
		Model:        input.Model,
		SystemPrompt: input.SystemPrompt,
		Instruction:  input.Instruction,
		Tools:        append([]string(nil), input.Tools...),
		Schedule:     strings.TrimSpace(input.Schedule),
		Timezone:     input.Timezone,
		Enabled:      input.Enabled,
		OwnerID:      input.OwnerID,
		NextRunAt:    input.NextRunAt,
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	m.employees[employee.ID] = employee
	m.addAuditLocked(orgID, actorID, "employee.create", "employee", employee.ID, "", traceID)
	return cloneEmployee(employee), nil
}

func (m *Memory) UpdateEmployee(
	_ context.Context,
	orgID, employeeID, actorID, traceID string,
	input domain.EmployeeInput,
) (domain.DigitalEmployee, error) {
	name := strings.TrimSpace(input.Name)
	if name == "" {
		return domain.DigitalEmployee{}, ErrValidation
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	employee, ok := m.employees[employeeID]
	if !ok || employee.OrgID != orgID {
		return domain.DigitalEmployee{}, ErrNotFound
	}
	employee.Name = name
	employee.RoleTitle = strings.TrimSpace(input.RoleTitle)
	employee.Description = strings.TrimSpace(input.Description)
	employee.Model = input.Model
	employee.SystemPrompt = input.SystemPrompt
	employee.Instruction = input.Instruction
	employee.Tools = append([]string(nil), input.Tools...)
	employee.Schedule = strings.TrimSpace(input.Schedule)
	employee.Timezone = input.Timezone
	employee.Enabled = input.Enabled
	employee.OwnerID = input.OwnerID
	employee.NextRunAt = input.NextRunAt
	employee.UpdatedAt = time.Now().UTC()
	m.employees[employeeID] = employee
	m.addAuditLocked(orgID, actorID, "employee.update", "employee", employeeID, "", traceID)
	return cloneEmployee(employee), nil
}

func (m *Memory) DeleteEmployee(_ context.Context, orgID, employeeID, actorID, traceID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	employee, ok := m.employees[employeeID]
	if !ok || employee.OrgID != orgID {
		return ErrNotFound
	}
	delete(m.employees, employeeID)
	for id, run := range m.employeeRuns {
		if run.EmployeeID == employeeID {
			delete(m.employeeRuns, id)
		}
	}
	m.addAuditLocked(orgID, actorID, "employee.delete", "employee", employeeID, "", traceID)
	return nil
}

func (m *Memory) EmployeeSummary(_ context.Context, orgID string) (domain.EmployeeSummary, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	summary := domain.EmployeeSummary{}
	dayStart := startOfDayUTC(time.Now())
	for _, employee := range m.employees {
		if employee.OrgID != orgID {
			continue
		}
		summary.TotalEmployees++
		if employee.Enabled {
			summary.ActiveEmployees++
		}
	}
	for _, run := range m.employeeRuns {
		if run.OrgID != orgID || run.CreatedAt.Before(dayStart) {
			continue
		}
		summary.TodayRuns++
		if run.Status == domain.RunSucceeded {
			summary.TodaySucceeded++
		}
		summary.TodayCostMicros += run.CostMicros
	}
	summary.SuccessRate = successRate(summary.TodayRuns, summary.TodaySucceeded)
	return summary, nil
}

func (m *Memory) ListEmployeeRuns(
	_ context.Context,
	orgID, employeeID string,
	limit int,
) ([]domain.EmployeeRun, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	items := make([]domain.EmployeeRun, 0)
	for _, run := range m.employeeRuns {
		if run.OrgID != orgID {
			continue
		}
		if employeeID != "" && run.EmployeeID != employeeID {
			continue
		}
		item := cloneEmployeeRun(run)
		if employee, ok := m.employees[item.EmployeeID]; ok {
			item.EmployeeName = employee.Name
		}
		items = append(items, item)
	}
	sort.Slice(items, func(i, j int) bool {
		return items[i].CreatedAt.After(items[j].CreatedAt)
	})
	if limit > 0 && len(items) > limit {
		items = items[:limit]
	}
	return items, nil
}

func (m *Memory) GetEmployeeRun(_ context.Context, orgID, runID string) (domain.EmployeeRun, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	run, ok := m.employeeRuns[runID]
	if !ok || run.OrgID != orgID {
		return domain.EmployeeRun{}, ErrNotFound
	}
	item := cloneEmployeeRun(run)
	if employee, ok := m.employees[item.EmployeeID]; ok {
		item.EmployeeName = employee.Name
	}
	return item, nil
}

func (m *Memory) CreateEmployeeRun(
	_ context.Context,
	orgID, employeeID, trigger, requestedBy, input, traceID string,
) (domain.EmployeeRun, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	employee, ok := m.employees[employeeID]
	if !ok || employee.OrgID != orgID {
		return domain.EmployeeRun{}, ErrNotFound
	}
	now := time.Now().UTC()
	run := domain.EmployeeRun{
		ID:           uuid.NewString(),
		OrgID:        orgID,
		EmployeeID:   employeeID,
		EmployeeName: employee.Name,
		Trigger:      trigger,
		Status:       domain.RunQueued,
		Input:        input,
		Steps:        []domain.EmployeeRunStep{},
		TraceID:      traceID,
		RequestedBy:  requestedBy,
		CreatedAt:    now,
	}
	m.employeeRuns[run.ID] = run
	return cloneEmployeeRun(run), nil
}

func (m *Memory) StartEmployeeRun(_ context.Context, orgID, runID string) (domain.EmployeeRun, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	run, ok := m.employeeRuns[runID]
	if !ok || run.OrgID != orgID {
		return domain.EmployeeRun{}, ErrNotFound
	}
	if run.Status != domain.RunQueued && run.Status != domain.RunRunning {
		return domain.EmployeeRun{}, ErrConflict
	}
	now := time.Now().UTC()
	run.Status = domain.RunRunning
	run.StartedAt = &now
	m.employeeRuns[runID] = run
	m.addAuditLocked(orgID, run.RequestedBy, "employee.run.start", "employee_run", runID, "", run.TraceID)
	return cloneEmployeeRun(run), nil
}

func (m *Memory) FinishEmployeeRun(
	_ context.Context,
	orgID, runID string,
	result domain.EmployeeRunResult,
) (domain.EmployeeRun, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	run, ok := m.employeeRuns[runID]
	if !ok || run.OrgID != orgID {
		return domain.EmployeeRun{}, ErrNotFound
	}
	now := time.Now().UTC()
	run.Status = result.Status
	run.Output = result.Output
	run.ErrorMessage = result.ErrorMessage
	run.PromptTokens = result.PromptTokens
	run.CompletionTokens = result.CompletionTokens
	run.CostMicros = result.CostMicros
	run.Steps = append([]domain.EmployeeRunStep(nil), result.Steps...)
	if result.TraceID != "" {
		run.TraceID = result.TraceID
	}
	run.FinishedAt = &now
	m.employeeRuns[runID] = run

	if employee, ok := m.employees[run.EmployeeID]; ok {
		employee.LastRunAt = &now
		employee.UpdatedAt = now
		m.employees[employee.ID] = employee
	}
	action := "employee.run.finish"
	if result.Status == domain.RunFailed {
		action = "employee.run.fail"
	}
	m.addAuditLocked(orgID, run.RequestedBy, action, "employee_run", runID, "", run.TraceID)
	return cloneEmployeeRun(run), nil
}

// startOfDayUTC 与 Postgres 的 date_trunc('day', now()) 保持同样的 UTC 口径。
func startOfDayUTC(now time.Time) time.Time {
	utc := now.UTC()
	return time.Date(utc.Year(), utc.Month(), utc.Day(), 0, 0, 0, 0, time.UTC)
}
