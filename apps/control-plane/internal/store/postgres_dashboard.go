package store

import (
	"context"
	"errors"
	"fmt"
	"math"
	"sort"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/jackc/pgx/v5"
)

// Dashboard 聚合经营看板指标。
// 销售指标复用商机列表的数据范围过滤；组织级指标仅在 all 范围下查询。
func (p *Postgres) Dashboard(
	ctx context.Context,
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

	items, err := p.ListOpportunities(ctx, orgID, domain.OpportunityFilter{
		Scope:      query.Scope,
		ViewerID:   query.ViewerID,
		Department: query.Department,
	})
	if err != nil {
		return domain.Dashboard{}, err
	}
	summary := domain.SummarizeOpportunities(items)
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
	for _, opportunity := range items {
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
	if decided := result.Sales.WonCount + result.Sales.LostCount; decided > 0 {
		result.Sales.WinRate = float64(result.Sales.WonCount) / float64(decided) * 100
	}
	if closedCount > 0 {
		result.Sales.AverageCycleDays = cycleDays / float64(closedCount)
	}

	err = db.WithTenant(ctx, p.pool, orgID, func(tx pgx.Tx) error {
		if err := dashboardActivityTx(ctx, tx, orgID, query, rng, &result); err != nil {
			return err
		}
		if !query.IncludeOrg {
			return nil
		}
		if err := dashboardCostTx(ctx, tx, orgID, rng, &result, trendInput); err != nil {
			return err
		}
		if err := dashboardApprovalTx(ctx, tx, orgID, rng, now, &result, trendInput); err != nil {
			return err
		}
		return dashboardBidTx(ctx, tx, orgID, rng, &result)
	})
	if err != nil {
		return domain.Dashboard{}, fmt.Errorf("dashboard: %w", err)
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

// dashboardActivityTx 汇总商机跟进活动量，按数据范围过滤。
func dashboardActivityTx(
	ctx context.Context,
	tx pgx.Tx,
	orgID string,
	query domain.DashboardQuery,
	rng domain.DashboardRange,
	result *domain.Dashboard,
) error {
	var followUps, stageAdvances int64
	err := tx.QueryRow(ctx, `
		SELECT
		  COUNT(*) FILTER (WHERE a.kind <> 'stage'),
		  COUNT(*) FILTER (WHERE a.kind = 'stage')
		FROM opportunity_activities a
		JOIN opportunities o ON o.id = a.opportunity_id
		WHERE a.org_id = $1 AND a.occurred_at >= $2 AND a.occurred_at <= $3
		  AND (
		      $4 = 'all'
		      OR ($4 = 'self' AND o.owner_id::text = $5)
		      OR (
		          $4 = 'department'
		          AND $6 <> ''
		          AND EXISTS (
		              SELECT 1 FROM users du
		              WHERE du.id = o.owner_id AND du.department = $6
		          )
		      )
		  )
	`, orgID, rng.From, rng.To, query.Scope, query.ViewerID, query.Department).Scan(&followUps, &stageAdvances)
	if err != nil {
		return fmt.Errorf("dashboard activities: %w", err)
	}
	result.Activity.FollowUps = int(followUps)
	result.Activity.StageAdvances = int(stageAdvances)
	return nil
}

// dashboardCostTx 汇总 AI 账单与数字员工运行指标。
func dashboardCostTx(
	ctx context.Context,
	tx pgx.Tx,
	orgID string,
	rng domain.DashboardRange,
	result *domain.Dashboard,
	trend domain.DashboardTrendInput,
) error {
	cost := &result.Cost
	cost.Visible = true
	cost.Currency = "CNY"

	wallet, err := getWalletTx(ctx, tx, orgID)
	switch {
	case err == nil:
		cost.Currency = wallet.Currency
		cost.WalletBalanceMicros = wallet.BalanceMicros
		cost.WalletAvailableMicros = wallet.AvailableMicros
	case errors.Is(err, ErrNotFound):
		// 钱包尚未初始化时看板仍可展示其他指标。
	default:
		return err
	}

	var upstreamCost int64
	err = tx.QueryRow(ctx, `
		SELECT COALESCE(SUM(-amount_micros), 0), COUNT(*),
		       COALESCE(SUM(upstream_cost_micros) FILTER (WHERE upstream_cost_known), 0)
		FROM billing_ledger
		WHERE org_id = $1 AND entry_type = 'charge'
		  AND created_at >= $2 AND created_at <= $3
	`, orgID, rng.From, rng.To).Scan(&cost.AICostMicros, &cost.AIRequests, &upstreamCost)
	if err != nil {
		return fmt.Errorf("dashboard ai cost: %w", err)
	}
	cost.UpstreamCostMicros = upstreamCost
	if cost.AICostMicros > 0 {
		cost.MarginPercent = math.Round(
			float64(cost.AICostMicros-cost.UpstreamCostMicros)/float64(cost.AICostMicros)*1000,
		) / 10
	}

	rows, err := tx.Query(ctx, `
		SELECT to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD'),
		       COALESCE(SUM(-amount_micros), 0)
		FROM billing_ledger
		WHERE org_id = $1 AND entry_type = 'charge'
		  AND created_at >= $2 AND created_at <= $3
		GROUP BY 1
	`, orgID, rng.From, rng.To)
	if err != nil {
		return fmt.Errorf("dashboard ai trend: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var date string
		var micros int64
		if err := rows.Scan(&date, &micros); err != nil {
			return err
		}
		trend.AICostMicros[date] += micros
	}
	if err := rows.Err(); err != nil {
		return err
	}

	var succeeded, failed, activeEmployees int64
	err = tx.QueryRow(ctx, `
		SELECT COUNT(*),
		       COUNT(*) FILTER (WHERE status = 'succeeded'),
		       COUNT(*) FILTER (WHERE status = 'failed'),
		       COALESCE(SUM(cost_micros), 0),
		       COUNT(DISTINCT employee_id)
		FROM employee_runs
		WHERE org_id = $1 AND created_at >= $2 AND created_at <= $3
	`, orgID, rng.From, rng.To).Scan(
		&cost.EmployeeRuns, &succeeded, &failed, &cost.EmployeeCostMicros, &activeEmployees,
	)
	if err != nil {
		return fmt.Errorf("dashboard employee runs: %w", err)
	}
	cost.EmployeeSucceeded = int(succeeded)
	cost.EmployeeFailed = int(failed)
	cost.ActiveEmployees = int(activeEmployees)
	if cost.EmployeeRuns > 0 {
		cost.EmployeeSuccessRate = float64(cost.EmployeeSucceeded) / float64(cost.EmployeeRuns) * 100
	}

	var totalEmployees int64
	if err := tx.QueryRow(ctx, `
		SELECT COUNT(*) FROM digital_employees WHERE org_id = $1 AND enabled
	`, orgID).Scan(&totalEmployees); err != nil {
		return fmt.Errorf("dashboard employees: %w", err)
	}
	cost.TotalEmployees = int(totalEmployees)
	return nil
}

// dashboardApprovalTx 汇总审批效率与超时风险。
func dashboardApprovalTx(
	ctx context.Context,
	tx pgx.Tx,
	orgID string,
	rng domain.DashboardRange,
	now time.Time,
	result *domain.Dashboard,
	trend domain.DashboardTrendInput,
) error {
	approvals := &result.Approvals
	approvals.Visible = true

	var pending, overdue, created, decided, rejected int64
	var averageMinutes float64
	err := tx.QueryRow(ctx, `
		SELECT
		  COUNT(*) FILTER (WHERE r.status = 'pending'),
		  COUNT(*) FILTER (
		      WHERE r.status = 'pending'
		        AND COALESCE(r.submitted_at, r.created_at) < now() - make_interval(hours => $4)
		  ),
		  COUNT(*) FILTER (WHERE r.created_at >= $2 AND r.created_at <= $3),
		  COUNT(*) FILTER (
		      WHERE r.status IN ('approved', 'rejected')
		        AND final.decided_at >= $2 AND final.decided_at <= $3
		  ),
		  COUNT(*) FILTER (
		      WHERE r.status = 'rejected'
		        AND final.decided_at >= $2 AND final.decided_at <= $3
		  ),
		  COALESCE(AVG(
		      EXTRACT(EPOCH FROM (final.decided_at - COALESCE(r.submitted_at, r.created_at))) / 60
		  ) FILTER (
		      WHERE r.status IN ('approved', 'rejected')
		        AND final.decided_at >= $2 AND final.decided_at <= $3
		  ), 0)
		FROM approval_requests r
		LEFT JOIN LATERAL (
		    SELECT max(s.decided_at) AS decided_at
		    FROM approval_steps s
		    WHERE s.request_id = r.id AND s.status IN ('approved', 'rejected')
		) final ON true
		WHERE r.org_id = $1
	`, orgID, rng.From, rng.To, domain.ApprovalOverdueHours).Scan(
		&pending, &overdue, &created, &decided, &rejected, &averageMinutes,
	)
	if err != nil {
		return fmt.Errorf("dashboard approvals: %w", err)
	}
	approvals.Pending = int(pending)
	approvals.Overdue = int(overdue)
	approvals.Created = int(created)
	approvals.Decided = int(decided)
	approvals.Rejected = int(rejected)
	approvals.AverageDecisionMinutes = int(averageMinutes)
	if approvals.Decided > 0 {
		approvals.RejectionRate = float64(approvals.Rejected) / float64(approvals.Decided) * 100
	}

	rows, err := tx.Query(ctx, `
		SELECT to_char(date_trunc('day', final.decided_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD'),
		       COUNT(*)
		FROM approval_requests r
		JOIN LATERAL (
		    SELECT max(s.decided_at) AS decided_at
		    FROM approval_steps s
		    WHERE s.request_id = r.id AND s.status IN ('approved', 'rejected')
		) final ON final.decided_at IS NOT NULL
		WHERE r.org_id = $1 AND r.status IN ('approved', 'rejected')
		  AND final.decided_at >= $2 AND final.decided_at <= $3
		GROUP BY 1
	`, orgID, rng.From, rng.To)
	if err != nil {
		return fmt.Errorf("dashboard approval trend: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var date string
		var count int
		if err := rows.Scan(&date, &count); err != nil {
			return err
		}
		trend.ApprovalDecided[date] += count
	}
	if err := rows.Err(); err != nil {
		return err
	}

	riskRows, err := tx.Query(ctx, `
		SELECT id::text, title, COALESCE(submitted_at, created_at)
		FROM approval_requests
		WHERE org_id = $1 AND status = 'pending'
		  AND COALESCE(submitted_at, created_at) < now() - make_interval(hours => $2)
		ORDER BY COALESCE(submitted_at, created_at)
		LIMIT 5
	`, orgID, domain.ApprovalOverdueHours)
	if err != nil {
		return fmt.Errorf("dashboard approval risks: %w", err)
	}
	defer riskRows.Close()
	for riskRows.Next() {
		var id, title string
		var start time.Time
		if err := riskRows.Scan(&id, &title, &start); err != nil {
			return err
		}
		minutes := domain.ApprovalWaitingMinutes(start, now)
		result.Risks = append(result.Risks, domain.DashboardRisk{
			Kind:           domain.DashboardRiskApprovalOverdue,
			ID:             id,
			Title:          title,
			Detail:         fmt.Sprintf("待审批已超时 %d 小时", minutes/60),
			Severity:       dashboardRiskSeverity(minutes, 24*60, 48*60),
			OverdueMinutes: minutes,
		})
	}
	return riskRows.Err()
}

// dashboardBidTx 汇总标讯跟进状态。
func dashboardBidTx(
	ctx context.Context,
	tx pgx.Tx,
	orgID string,
	rng domain.DashboardRange,
	result *domain.Dashboard,
) error {
	result.Activity.BidVisible = true
	var following, ignored, inRange int64
	err := tx.QueryRow(ctx, `
		SELECT
		  COUNT(*) FILTER (WHERE status = 'following'),
		  COUNT(*) FILTER (WHERE status = 'ignored'),
		  COUNT(*) FILTER (WHERE updated_at >= $2 AND updated_at <= $3)
		FROM bid_follows
		WHERE org_id = $1
	`, orgID, rng.From, rng.To).Scan(&following, &ignored, &inRange)
	if err != nil {
		return fmt.Errorf("dashboard bids: %w", err)
	}
	result.Activity.BidFollowing = int(following)
	result.Activity.BidIgnored = int(ignored)
	result.Activity.BidFollowedInRange = int(inRange)
	return nil
}
