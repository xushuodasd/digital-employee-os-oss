package domain

import "time"

// 员工账单按自然月聚合 employee_runs。金额统一使用货币微单位（1 元 = 1_000_000），
// 与计费中心保持一致；账期按 UTC 自然月切分，避免不同数据库时区造成偏差。
// 员工没有运行记录时仍会出现在组织账单中，用量为 0，便于识别“在岗但未产出”的席位。

type EmployeeBillingTotals struct {
	Runs             int     `json:"runs"`
	Succeeded        int     `json:"succeeded"`
	Failed           int     `json:"failed"`
	SuccessRate      float64 `json:"successRate"`
	PromptTokens     int     `json:"promptTokens"`
	CompletionTokens int     `json:"completionTokens"`
	TotalTokens      int     `json:"totalTokens"`
	CostMicros       int64   `json:"costMicros"`
	AvgDurationMs    int64   `json:"avgDurationMs"`

	// durationSamples 记录带有起止时间的运行数量，避免无耗时样本拉低平均值。
	DurationSamples int `json:"-"`
}

type EmployeeBillingItem struct {
	EmployeeID string `json:"employeeId"`
	Name       string `json:"name"`
	RoleTitle  string `json:"roleTitle"`
	Model      string `json:"model"`
	Enabled    bool   `json:"enabled"`
	EmployeeBillingTotals
}

type EmployeeBillingDaily struct {
	Date string `json:"date"`
	EmployeeBillingTotals
}

// EmployeeBillingTrigger 是按触发方式（手动 / 定时）拆分的用量。
// employee_runs 不保存运行时模型，因此这里不提供按模型拆分，避免编造数据。
type EmployeeBillingTrigger struct {
	Trigger string `json:"trigger"`
	EmployeeBillingTotals
}

type EmployeeBillingOverview struct {
	Month  string                 `json:"month"`
	From   time.Time              `json:"from"`
	To     time.Time              `json:"to"`
	Totals EmployeeBillingTotals  `json:"totals"`
	Items  []EmployeeBillingItem  `json:"items"`
	Daily  []EmployeeBillingDaily `json:"daily"`
}

type EmployeeBillingDetail struct {
	Month      string                   `json:"month"`
	From       time.Time                `json:"from"`
	To         time.Time                `json:"to"`
	EmployeeID string                   `json:"employeeId"`
	Name       string                   `json:"name"`
	RoleTitle  string                   `json:"roleTitle"`
	Model      string                   `json:"model"`
	Enabled    bool                     `json:"enabled"`
	Totals     EmployeeBillingTotals    `json:"totals"`
	Daily      []EmployeeBillingDaily   `json:"daily"`
	ByTrigger  []EmployeeBillingTrigger `json:"byTrigger"`
	RecentRuns []EmployeeRun            `json:"recentRuns"`
}

// Merge 把一次运行累加进账单汇总，供内存实现与单元测试复用。
func (t *EmployeeBillingTotals) Merge(run EmployeeRun) {
	t.Runs++
	switch run.Status {
	case RunSucceeded:
		t.Succeeded++
	case RunFailed:
		t.Failed++
	}
	t.PromptTokens += run.PromptTokens
	t.CompletionTokens += run.CompletionTokens
	t.TotalTokens += run.PromptTokens + run.CompletionTokens
	t.CostMicros += run.CostMicros
	if run.StartedAt != nil && run.FinishedAt != nil {
		duration := run.FinishedAt.Sub(*run.StartedAt).Milliseconds()
		if duration < 0 {
			duration = 0
		}
		t.AvgDurationMs += duration
		t.DurationSamples++
	}
}

// MergeTask 把员工名下的桌面/Agent 任务累加进账单。
// 仅统计终态任务；取消任务仍可能产生 token 与成本，因此计入运行次数与金额，但不计成功。
func (t *EmployeeBillingTotals) MergeTask(task DesktopTask) {
	switch task.Status {
	case DesktopTaskSucceeded, DesktopTaskFailed, DesktopTaskCancelled:
	default:
		return
	}
	t.Runs++
	switch task.Status {
	case DesktopTaskSucceeded:
		t.Succeeded++
	case DesktopTaskFailed:
		t.Failed++
	}
	t.PromptTokens += task.PromptTokens
	t.CompletionTokens += task.CompletionTokens
	t.TotalTokens += task.PromptTokens + task.CompletionTokens
	t.CostMicros += task.CostMicros
	if task.StartedAt != nil && task.FinishedAt != nil {
		duration := task.FinishedAt.Sub(*task.StartedAt).Milliseconds()
		if duration < 0 {
			duration = 0
		}
		t.AvgDurationMs += duration
		t.DurationSamples++
	}
}

// Finalize 在累加结束后计算成功率与平均耗时。
func (t *EmployeeBillingTotals) Finalize() {
	if t.Runs > 0 {
		t.SuccessRate = float64(t.Succeeded) * 100 / float64(t.Runs)
		t.SuccessRate = float64(int(t.SuccessRate*10+0.5)) / 10
	}
	if t.DurationSamples > 0 {
		t.AvgDurationMs = t.AvgDurationMs / int64(t.DurationSamples)
	}
}
