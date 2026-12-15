package store

import (
	"context"
	"fmt"
	"math"
	"sort"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

// Dashboard 聚合经营看板指标。
// 销售指标按成员数据范围过滤；成本、审批、标讯等组织级指标仅在 all 范围下返回。
func (m *Memory) Dashboard(
	_ context.Context,
	orgID string,
	query domain.DashboardQuery,
) (domain.Dashboard, error) {
	now := time.Now().UTC()
	query, rng := domain.NormalizeDashboardQuery(query, now)
	result := domain.Dashboard{
		Range:             rng,
		Scope:             query.Scope,
		OrgMetricsVisible: query.IncludeOrg,
		GeneratedAt:       now,
		Risks:             []domain.DashboardRisk{},
	}
	result.Sales.Scope = query.Scope
	result.Sales.Funnel = []domain.OpportunityFunnelStage{}
	result.Sales.ByOwner = []domain.OpportunityOwnerStat{}
	result.Activity.BidVisible = query.IncludeOrg

	m.mu.RLock()
	defer m.mu.RUnlock()

	// 数据范围解析与商机列表保持一致：部门范围按负责人所属部门匹配。
	department := ""
	if query.Scope == "department" {
		if user, ok := m.users[query.ViewerID]; ok && user.OrgID == orgID {
			department = user.Department
		}
	}
	inScope := func(opportunity domain.Opportunity) bool {
		switch query.Scope {
		case "self":
			return opportunity.OwnerID == query.ViewerID
		case "department":
			if department == "" || opportunity.OwnerID == "" {
				return false
			}
			owner, ok := m.users[opportunity.OwnerID]
			return ok && owner.OrgID == orgID && owner.Department == department
		default:
			return true
		}
	}

	scoped := make([]domain.Opportunity, 0, len(m.opportunities))
	scopedIDs := make(map[string]bool, len(m.opportunities))
	for _, opportunity := range m.opportunities {
		if opportunity.OrgID != orgID || !inScope(opportunity) {
			continue
		}
		if opportunity.OwnerName == "" && opportunity.OwnerID != "" {
			if owner, ok := m.users[opportunity.OwnerID]; ok {
				opportunity.OwnerName = owner.DisplayName
			}
		}
		scoped = append(scoped, opportunity)
		scopedIDs[opportunity.ID] = true
	}
	summary := domain.SummarizeOpportunities(scoped)
	result.Sales.OpenCount = summary.OpenCount
	result.Sales.OpenAmountYuan = summary.OpenAmountYuan
	result.Sales.WeightedAmountYuan = summary.WeightedAmountYuan
	result.Sales.Funnel = summary.Funnel
	result.Sales.ByOwner = summary.ByOwner

	trendInput := domain.DashboardTrendInput{
		WonAmountYuan:    map[string]int64{},
		ClosedCount:      map[string]int{},
		AICostMicros:     map[string]int64{},
		ApprovalDecided:  map[string]int{},
		NewOpportunities: map[string]int{},
	}

	var cycleDays float64
	var closedCount int
	for _, opportunity := range scoped {
		if !opportunity.CreatedAt.Before(rng.From) && !opportunity.CreatedAt.After(rng.To) {
			result.Activity.NewOpportunities++
			trendInput.NewOpportunities[domain.DashboardDayKey(opportunity.CreatedAt)]++
		}
		if opportunity.ClosedAt == nil {
			if opportunity.Stage != "won" && opportunity.Stage != "lost" &&
				opportunity.NextActionAt != nil && opportunity.NextActionAt.Before(now) {
				minutes := int(now.Sub(*opportunity.NextActionAt).Minutes())
				result.Risks = append(result.Risks, domain.DashboardRisk{
					Kind:           domain.DashboardRiskOpportunityStale,
					ID:             opportunity.ID,
					Title:          opportunity.Title,
					Detail:         fmt.Sprintf("下次跟进已逾期 %d 天", minutes/(24*60)),
					Severity:       dashboardRiskSeverity(minutes, 3*24*60, 7*24*60),
					OverdueMinutes: minutes,
				})
			}
			continue
		}
		if opportunity.ClosedAt.Before(rng.From) || opportunity.ClosedAt.After(rng.To) {
			continue
		}
		closedCount++
		cycleDays += opportunity.ClosedAt.Sub(opportunity.CreatedAt).Hours() / 24
		day := domain.DashboardDayKey(*opportunity.ClosedAt)
		trendInput.ClosedCount[day]++
		switch opportunity.Stage {
		case "won":
			result.Sales.WonCount++
			result.Sales.WonAmountYuan += opportunity.AmountYuan
			trendInput.WonAmountYuan[day] += opportunity.AmountYuan
		case "lost":
			result.Sales.LostCount++
		}
	}
	decided := result.Sales.WonCount + result.Sales.LostCount
	if decided > 0 {
		result.Sales.WinRate = float64(result.Sales.WonCount) / float64(decided) * 100
	}
	if closedCount > 0 {
		result.Sales.AverageCycleDays = cycleDays / float64(closedCount)
	}

	for opportunityID, activities := range m.opportunityActivities {
		if !scopedIDs[opportunityID] {
			continue
		}
		for _, activity := range activities {
			if activity.OccurredAt.Before(rng.From) || activity.OccurredAt.After(rng.To) {
				continue
			}
			if activity.Kind == "stage" {
				result.Activity.StageAdvances++
			} else {
				result.Activity.FollowUps++
			}
		}
	}

	if query.IncludeOrg {
		m.dashboardOrgMetricsLocked(orgID, rng, now, &result, trendInput)
	}

	sort.SliceStable(result.Risks, func(i, j int) bool {
		left, right := result.Risks[i], result.Risks[j]
		if dashboardSeverityRank(left.Severity) != dashboardSeverityRank(right.Severity) {
			return dashboardSeverityRank(left.Severity) > dashboardSeverityRank(right.Severity)
		}
		return left.OverdueMinutes > right.OverdueMinutes
	})
	if len(result.Risks) > 10 {
		result.Risks = result.Risks[:10]
	}

	result.Trend = domain.BuildDashboardTrend(rng, trendInput)
	return result, nil
}

// dashboardOrgMetricsLocked 汇总组织级指标，调用方必须已持有读锁。
func (m *Memory) dashboardOrgMetricsLocked(
	orgID string,
	rng domain.DashboardRange,
	now time.Time,
	result *domain.Dashboard,
	trend domain.DashboardTrendInput,
) {
	cost := &result.Cost
	cost.Visible = true
	cost.Currency = "CNY"
	if wallet, ok := m.wallets[orgID]; ok && wallet != nil {
		cost.Currency = wallet.Currency
		cost.WalletBalanceMicros = wallet.BalanceMicros
		cost.WalletAvailableMicros = wallet.AvailableMicros
	}
	for _, entry := range m.billingLedger {
		if entry.OrgID != orgID || entry.EntryType != "charge" ||
			entry.CreatedAt.Before(rng.From) || entry.CreatedAt.After(rng.To) {
			continue
		}
		spend := -entry.AmountMicros
		cost.AICostMicros += spend
		cost.AIRequests++
		if entry.UpstreamCostKnown {
			cost.UpstreamCostMicros += entry.UpstreamCostMicros
		}
		trend.AICostMicros[domain.DashboardDayKey(entry.CreatedAt)] += spend
	}
	if cost.AICostMicros > 0 {
		cost.MarginPercent = math.Round(
			float64(cost.AICostMicros-cost.UpstreamCostMicros)/float64(cost.AICostMicros)*1000,
		) / 10
	}

	active := make(map[string]bool)
	for _, run := range m.employeeRuns {
		if run.OrgID != orgID || run.CreatedAt.Before(rng.From) || run.CreatedAt.After(rng.To) {
			continue
		}
		cost.EmployeeRuns++
		switch run.Status {
		case domain.RunSucceeded:
			cost.EmployeeSucceeded++
		case domain.RunFailed:
			cost.EmployeeFailed++
		}
		cost.EmployeeCostMicros += run.CostMicros
		active[run.EmployeeID] = true
	}
	cost.ActiveEmployees = len(active)
	for _, employee := range m.employees {
		if employee.OrgID == orgID && employee.Enabled {
			cost.TotalEmployees++
		}
	}
	if cost.EmployeeRuns > 0 {
		cost.EmployeeSuccessRate = float64(cost.EmployeeSucceeded) / float64(cost.EmployeeRuns) * 100
	}

	approvals := &result.Approvals
	approvals.Visible = true
	var decisionMinutes int
	var decisionSamples int
	for _, approval := range m.approvals {
		if approval.OrgID != orgID {
			continue
		}
		if !approval.CreatedAt.Before(rng.From) && !approval.CreatedAt.After(rng.To) {
			approvals.Created++
		}
		switch approval.Status {
		case "pending":
			approvals.Pending++
			start := dashboardApprovalStart(approval)
			if domain.ApprovalIsOverdue(start, now) {
				approvals.Overdue++
				minutes := domain.ApprovalWaitingMinutes(start, now)
				result.Risks = append(result.Risks, domain.DashboardRisk{
					Kind:           domain.DashboardRiskApprovalOverdue,
					ID:             approval.ID,
					Title:          approval.Title,
					Detail:         fmt.Sprintf("待审批已超时 %d 小时", minutes/60),
					Severity:       dashboardRiskSeverity(minutes, 24*60, 48*60),
					OverdueMinutes: minutes,
				})
			}
		case "approved", "rejected":
			decidedAt := dashboardApprovalDecision(approval)
			if decidedAt == nil || decidedAt.Before(rng.From) || decidedAt.After(rng.To) {
				continue
			}
			approvals.Decided++
			if approval.Status == "rejected" {
				approvals.Rejected++
			}
			decisionMinutes += int(decidedAt.Sub(dashboardApprovalStart(approval)).Minutes())
			decisionSamples++
			trend.ApprovalDecided[domain.DashboardDayKey(*decidedAt)]++
		}
	}
	if decisionSamples > 0 {
		approvals.AverageDecisionMinutes = decisionMinutes / decisionSamples
	}
	if approvals.Decided > 0 {
		approvals.RejectionRate = float64(approvals.Rejected) / float64(approvals.Decided) * 100
	}

	result.Activity.BidVisible = true
	for _, follow := range m.bidFollows[orgID] {
		switch follow.Status {
		case "following":
			result.Activity.BidFollowing++
		case "ignored":
			result.Activity.BidIgnored++
		}
		if !follow.UpdatedAt.Before(rng.From) && !follow.UpdatedAt.After(rng.To) {
			result.Activity.BidFollowedInRange++
		}
	}
}

// dashboardApprovalStart 返回审批计时起点：已提交的审批按提交时间计算。
func dashboardApprovalStart(approval domain.Approval) time.Time {
	if approval.SubmittedAt != nil {
		return *approval.SubmittedAt
	}
	return approval.CreatedAt
}

// dashboardApprovalDecision 取审批单最后一个决策步骤的时间。
func dashboardApprovalDecision(approval domain.Approval) *time.Time {
	var latest *time.Time
	for _, step := range approval.Steps {
		if step.DecidedAt == nil {
			continue
		}
		if step.Status != "approved" && step.Status != "rejected" {
			continue
		}
		if latest == nil || step.DecidedAt.After(*latest) {
			decidedAt := *step.DecidedAt
			latest = &decidedAt
		}
	}
	return latest
}

// dashboardRiskSeverity 按逾期时长划分风险等级。
func dashboardRiskSeverity(minutes, mediumAfter, highAfter int) string {
	switch {
	case minutes >= highAfter:
		return "high"
	case minutes >= mediumAfter:
		return "medium"
	default:
		return "low"
	}
}

func dashboardSeverityRank(severity string) int {
	switch severity {
	case "high":
		return 3
	case "medium":
		return 2
	case "low":
		return 1
	default:
		return 0
	}
}
