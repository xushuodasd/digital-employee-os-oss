package domain

import (
	"fmt"
	"time"
)

// 经营看板时间范围固定为近 7 / 30 / 90 天，口径按 UTC 自然日。
const DashboardDefaultDays = 30

const (
	DashboardRiskApprovalOverdue  = "approval_overdue"
	DashboardRiskOpportunityStale = "opportunity_stale"
)

// DashboardQuery 是经营看板的聚合查询条件。
// Scope 来自成员数据范围；IncludeOrg 为 false 时只返回销售相关指标。
// From/To 供汇报生产复用看板口径；两者同时设置时优先于 Days。
type DashboardQuery struct {
	Days       int
	Scope      string
	ViewerID   string
	Department string
	IncludeOrg bool
	From       time.Time
	To         time.Time
}

// DashboardRange 描述本次查询的时间窗口。
type DashboardRange struct {
	Days  int       `json:"days"`
	Label string    `json:"label"`
	From  time.Time `json:"from"`
	To    time.Time `json:"to"`
}

// DashboardSales 是销售经营指标。
// Funnel/ByOwner 是当前管道快照（全部进行中商机），Won/Lost/WinRate 是区间内的成交结果。
type DashboardSales struct {
	Scope              string                   `json:"scope"`
	OpenCount          int                      `json:"openCount"`
	OpenAmountYuan     int64                    `json:"openAmountYuan"`
	WeightedAmountYuan int64                    `json:"weightedAmountYuan"`
	WonCount           int                      `json:"wonCount"`
	WonAmountYuan      int64                    `json:"wonAmountYuan"`
	LostCount          int                      `json:"lostCount"`
	WinRate            float64                  `json:"winRate"`
	AverageCycleDays   float64                  `json:"averageCycleDays"`
	Funnel             []OpportunityFunnelStage `json:"funnel"`
	ByOwner            []OpportunityOwnerStat   `json:"byOwner"`
}

// DashboardCost 是 AI 成本与数字员工运行指标。
type DashboardCost struct {
	Visible               bool    `json:"visible"`
	Currency              string  `json:"currency"`
	AICostMicros          int64   `json:"aiCostMicros"`
	AIRequests            int64   `json:"aiRequests"`
	UpstreamCostMicros    int64   `json:"upstreamCostMicros"`
	MarginPercent         float64 `json:"marginPercent"`
	WalletBalanceMicros   int64   `json:"walletBalanceMicros"`
	WalletAvailableMicros int64   `json:"walletAvailableMicros"`
	EmployeeRuns          int     `json:"employeeRuns"`
	EmployeeSucceeded     int     `json:"employeeSucceeded"`
	EmployeeFailed        int     `json:"employeeFailed"`
	EmployeeSuccessRate   float64 `json:"employeeSuccessRate"`
	EmployeeCostMicros    int64   `json:"employeeCostMicros"`
	ActiveEmployees       int     `json:"activeEmployees"`
	TotalEmployees        int     `json:"totalEmployees"`
}

// DashboardApprovals 是审批与协作效率指标。
type DashboardApprovals struct {
	Visible                bool    `json:"visible"`
	Pending                int     `json:"pending"`
	Overdue                int     `json:"overdue"`
	Created                int     `json:"created"`
	Decided                int     `json:"decided"`
	Rejected               int     `json:"rejected"`
	RejectionRate          float64 `json:"rejectionRate"`
	AverageDecisionMinutes int     `json:"averageDecisionMinutes"`
}

// DashboardActivity 是商机与标讯的活动量。
// 商机活动按数据范围过滤；标讯跟进属于组织级数据，仅在全部范围下可见。
type DashboardActivity struct {
	NewOpportunities   int  `json:"newOpportunities"`
	FollowUps          int  `json:"followUps"`
	StageAdvances      int  `json:"stageAdvances"`
	BidVisible         bool `json:"bidVisible"`
	BidFollowing       int  `json:"bidFollowing"`
	BidIgnored         int  `json:"bidIgnored"`
	BidFollowedInRange int  `json:"bidFollowedInRange"`
}

// DashboardTrendPoint 是按天聚合的趋势点。
type DashboardTrendPoint struct {
	Date             string `json:"date"`
	WonAmountYuan    int64  `json:"wonAmountYuan"`
	ClosedCount      int    `json:"closedCount"`
	AICostMicros     int64  `json:"aiCostMicros"`
	ApprovalDecided  int    `json:"approvalDecided"`
	NewOpportunities int    `json:"newOpportunities"`
}

// DashboardRisk 是看板上的待处理风险项。
type DashboardRisk struct {
	Kind           string `json:"kind"`
	ID             string `json:"id"`
	Title          string `json:"title"`
	Detail         string `json:"detail"`
	Severity       string `json:"severity"`
	OverdueMinutes int    `json:"overdueMinutes"`
}

// Dashboard 是经营看板的聚合结果。
type Dashboard struct {
	Range             DashboardRange        `json:"range"`
	Scope             string                `json:"scope"`
	OrgMetricsVisible bool                  `json:"orgMetricsVisible"`
	Sales             DashboardSales        `json:"sales"`
	Cost              DashboardCost         `json:"cost"`
	Approvals         DashboardApprovals    `json:"approvals"`
	Activity          DashboardActivity     `json:"activity"`
	Trend             []DashboardTrendPoint `json:"trend"`
	Risks             []DashboardRisk       `json:"risks"`
	GeneratedAt       time.Time             `json:"generatedAt"`
}

// DashboardTrendInput 是趋势聚合的增量输入，日期键为 YYYY-MM-DD。
type DashboardTrendInput struct {
	WonAmountYuan    map[string]int64
	ClosedCount      map[string]int
	AICostMicros     map[string]int64
	ApprovalDecided  map[string]int
	NewOpportunities map[string]int
}

// DashboardDaysAllowed 判断时间范围是否在支持的产品口径内。
func DashboardDaysAllowed(days int) bool {
	return days == 7 || days == 30 || days == 90
}

// NormalizeDashboardQuery 收敛查询参数并计算时间窗口。
// 指定 From/To 时按该区间聚合，天数由区间自然日推导，供周报/月报复用看板口径。
func NormalizeDashboardQuery(query DashboardQuery, now time.Time) (DashboardQuery, DashboardRange) {
	if query.Scope != "self" && query.Scope != "department" {
		query.Scope = "all"
	}
	query.IncludeOrg = query.Scope == "all"

	if !query.From.IsZero() && !query.To.IsZero() && query.From.Before(query.To) {
		days := int(StartOfUTCDay(query.To).Sub(StartOfUTCDay(query.From)).Hours()/24) + 1
		if days < 1 {
			days = 1
		}
		query.Days = days
		loc := ReportLocation()
		return query, DashboardRange{
			Days: days,
			Label: fmt.Sprintf("%s 至 %s", query.From.In(loc).Format("2006-01-02"),
				query.To.In(loc).Format("2006-01-02")),
			From: query.From.UTC(),
			To:   query.To.UTC(),
		}
	}

	if !DashboardDaysAllowed(query.Days) {
		query.Days = DashboardDefaultDays
	}
	to := now.UTC()
	from := StartOfUTCDay(to).AddDate(0, 0, -(query.Days - 1))
	return query, DashboardRange{
		Days:  query.Days,
		Label: fmt.Sprintf("近 %d 天", query.Days),
		From:  from,
		To:    to,
	}
}

// StartOfUTCDay 返回 UTC 自然日的起点。
func StartOfUTCDay(at time.Time) time.Time {
	utc := at.UTC()
	return time.Date(utc.Year(), utc.Month(), utc.Day(), 0, 0, 0, 0, time.UTC)
}

// DashboardDayKey 把时间转换为趋势使用的 UTC 日期键。
func DashboardDayKey(at time.Time) string {
	return at.UTC().Format("2006-01-02")
}

// BuildDashboardTrend 生成零填充的按日趋势，保证前端图表横轴稳定。
func BuildDashboardTrend(r DashboardRange, input DashboardTrendInput) []DashboardTrendPoint {
	days := r.Days
	if days <= 0 {
		days = 1
	}
	start := StartOfUTCDay(r.From)
	if start.IsZero() {
		start = StartOfUTCDay(r.To).AddDate(0, 0, -(days - 1))
	}
	points := make([]DashboardTrendPoint, 0, days)
	for offset := 0; offset < days; offset++ {
		date := start.AddDate(0, 0, offset).Format("2006-01-02")
		points = append(points, DashboardTrendPoint{
			Date:             date,
			WonAmountYuan:    input.WonAmountYuan[date],
			ClosedCount:      input.ClosedCount[date],
			AICostMicros:     input.AICostMicros[date],
			ApprovalDecided:  input.ApprovalDecided[date],
			NewOpportunities: input.NewOpportunities[date],
		})
	}
	return points
}
