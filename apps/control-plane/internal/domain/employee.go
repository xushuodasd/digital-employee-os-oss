package domain

import "time"

// 数字员工启停状态。员工属于组织，运行记录按组织隔离；
// 员工的负责人（OwnerID）决定定时运行消耗哪个账号的额度与预算。
const (
	EmployeeEnabled  = "enabled"
	EmployeeDisabled = "disabled"
)

// 员工运行状态机：queued -> running -> succeeded / failed。
// skipped 预留给未来「因预算或前置条件不满足而跳过」的场景。
// awaiting_confirmation 仅用于桌面/Agent 任务；员工定时运行会映射回 skipped。
const (
	RunQueued               = "queued"
	RunRunning              = "running"
	RunSucceeded            = "succeeded"
	RunFailed               = "failed"
	RunSkipped              = "skipped"
	RunAwaitingConfirmation = "awaiting_confirmation"
)

// 运行触发方式。
const (
	RunTriggerManual   = "manual"
	RunTriggerSchedule = "schedule"
)

// DigitalEmployee 是一名数字员工的配置。Schedule 为空表示只支持手动运行；
// NextRunAt 由服务端按 cron 与时区计算，调度器只消费到期任务。
type DigitalEmployee struct {
	ID           string     `json:"id"`
	OrgID        string     `json:"orgId"`
	Name         string     `json:"name"`
	RoleTitle    string     `json:"roleTitle"`
	Description  string     `json:"description"`
	Model        string     `json:"model"`
	SystemPrompt string     `json:"systemPrompt"`
	Instruction  string     `json:"instruction"`
	Tools        []string   `json:"tools"`
	Schedule     string     `json:"schedule"`
	Timezone     string     `json:"timezone"`
	Enabled      bool       `json:"enabled"`
	OwnerID      string     `json:"ownerId"`
	NextRunAt    *time.Time `json:"nextRunAt,omitempty"`
	LastRunAt    *time.Time `json:"lastRunAt,omitempty"`
	CreatedAt    time.Time  `json:"createdAt"`
	UpdatedAt    time.Time  `json:"updatedAt"`

	// 以下字段由列表查询按今日运行实时汇总，便于前端直接展示。
	TodayRuns       int     `json:"todayRuns"`
	TodaySucceeded  int     `json:"todaySucceeded"`
	SuccessRate     float64 `json:"successRate"`
	TodayCostMicros int64   `json:"todayCostMicros"`
	LastRunStatus   string  `json:"lastRunStatus,omitempty"`
}

// StatusText 返回面向界面的启停状态。
func (e DigitalEmployee) StatusText() string {
	if e.Enabled {
		return EmployeeEnabled
	}
	return EmployeeDisabled
}

// EmployeeInput 是创建或更新员工的入参。服务端会补齐时区与下次运行时间。
type EmployeeInput struct {
	Name         string
	RoleTitle    string
	Description  string
	Model        string
	SystemPrompt string
	Instruction  string
	Tools        []string
	Schedule     string
	Timezone     string
	Enabled      bool
	OwnerID      string
	NextRunAt    *time.Time
}

// EmployeeRunStep 记录一次运行中模型申请的工具调用及其处理结果。
// 自动运行只执行低危只读工具，高危工具会以 skipped 记录并回填给模型。
type EmployeeRunStep struct {
	At                   time.Time `json:"at"`
	Kind                 string    `json:"kind"`
	Tool                 string    `json:"tool,omitempty"`
	Status               string    `json:"status"`
	Detail               string    `json:"detail,omitempty"`
	RequiresConfirmation bool      `json:"requiresConfirmation,omitempty"`
}

// EmployeeRun 是一次员工运行记录。Steps 以 JSONB 存储，保留工具调用轨迹。
type EmployeeRun struct {
	ID               string            `json:"id"`
	OrgID            string            `json:"-"`
	EmployeeID       string            `json:"employeeId"`
	EmployeeName     string            `json:"employeeName,omitempty"`
	Trigger          string            `json:"trigger"`
	Status           string            `json:"status"`
	Input            string            `json:"input"`
	Output           string            `json:"output"`
	ErrorMessage     string            `json:"errorMessage,omitempty"`
	PromptTokens     int               `json:"promptTokens"`
	CompletionTokens int               `json:"completionTokens"`
	CostMicros       int64             `json:"costMicros"`
	Steps            []EmployeeRunStep `json:"steps"`
	TraceID          string            `json:"traceId"`
	RequestedBy      string            `json:"requestedBy,omitempty"`
	StartedAt        *time.Time        `json:"startedAt,omitempty"`
	FinishedAt       *time.Time        `json:"finishedAt,omitempty"`
	CreatedAt        time.Time         `json:"createdAt"`
}

// EmployeeRunResult 是运行结束时一次性写入的结果。
type EmployeeRunResult struct {
	Status           string
	Output           string
	ErrorMessage     string
	ErrorCode        string `json:",omitempty"`
	PromptTokens     int
	CompletionTokens int
	CostMicros       int64
	Steps            []EmployeeRunStep
	TraceID          string
}

// EmployeeSummary 是员工中心的顶部汇总，按今天统计。
type EmployeeSummary struct {
	TodayRuns       int     `json:"todayRuns"`
	TodaySucceeded  int     `json:"todaySucceeded"`
	SuccessRate     float64 `json:"successRate"`
	TodayCostMicros int64   `json:"todayCostMicros"`
	ActiveEmployees int     `json:"activeEmployees"`
	TotalEmployees  int     `json:"totalEmployees"`
}
