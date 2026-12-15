package domain

import "sort"

// SummarizeOpportunities 汇总漏斗、加权金额与赢单率。
// 加权金额只统计进行中的商机，避免已赢单/输单重复计入预测。
// 该方法同时服务于商机汇总接口与经营看板，保证两处口径一致。
func SummarizeOpportunities(items []Opportunity) OpportunitySummary {
	summary := OpportunitySummary{
		Funnel:  make([]OpportunityFunnelStage, 0, len(OpportunityStages)),
		ByOwner: make([]OpportunityOwnerStat, 0),
	}
	stageIndex := make(map[string]int, len(OpportunityStages))
	for index, stage := range OpportunityStages {
		stageIndex[stage] = index
	}
	funnel := make([]OpportunityFunnelStage, len(OpportunityStages))
	for index, stage := range OpportunityStages {
		funnel[index] = OpportunityFunnelStage{
			Stage: stage, Label: OpportunityStageLabels[stage],
		}
	}

	owners := make(map[string]*OpportunityOwnerStat)
	var cycleDays float64
	var closedCount int

	for _, opportunity := range items {
		summary.TotalCount++
		summary.TotalAmountYuan += opportunity.AmountYuan
		if index, ok := stageIndex[opportunity.Stage]; ok {
			funnel[index].Count++
			funnel[index].AmountYuan += opportunity.AmountYuan
			funnel[index].WeightedAmountYuan += WeightedOpportunityAmount(opportunity)
		}

		open := opportunity.Stage != "won" && opportunity.Stage != "lost"
		switch {
		case opportunity.Stage == "won":
			summary.WonCount++
			summary.WonAmountYuan += opportunity.AmountYuan
		case opportunity.Stage == "lost":
			summary.LostCount++
		default:
			summary.OpenCount++
			summary.OpenAmountYuan += opportunity.AmountYuan
			summary.WeightedAmountYuan += WeightedOpportunityAmount(opportunity)
		}
		if opportunity.ClosedAt != nil {
			cycleDays += opportunity.ClosedAt.Sub(opportunity.CreatedAt).Hours() / 24
			closedCount++
		}

		ownerID := opportunity.OwnerID
		if ownerID == "" {
			ownerID = "unassigned"
		}
		stat, ok := owners[ownerID]
		if !ok {
			name := opportunity.OwnerName
			if name == "" {
				name = "未分配"
			}
			stat = &OpportunityOwnerStat{OwnerID: ownerID, OwnerName: name}
			owners[ownerID] = stat
		}
		if open {
			stat.OpenCount++
			stat.OpenAmountYuan += opportunity.AmountYuan
			stat.WeightedAmountYuan += WeightedOpportunityAmount(opportunity)
		}
		if opportunity.Stage == "won" {
			stat.WonCount++
			stat.WonAmountYuan += opportunity.AmountYuan
		}
		if opportunity.Stage == "lost" {
			stat.LostCount++
		}
	}

	decided := summary.WonCount + summary.LostCount
	if decided > 0 {
		summary.WinRate = float64(summary.WonCount) / float64(decided) * 100
	}
	if closedCount > 0 {
		summary.AverageCycleDays = cycleDays / float64(closedCount)
	}
	summary.Funnel = funnel
	for _, stat := range owners {
		summary.ByOwner = append(summary.ByOwner, *stat)
	}
	sort.Slice(summary.ByOwner, func(i, j int) bool {
		if summary.ByOwner[i].WeightedAmountYuan == summary.ByOwner[j].WeightedAmountYuan {
			return summary.ByOwner[i].OwnerName < summary.ByOwner[j].OwnerName
		}
		return summary.ByOwner[i].WeightedAmountYuan > summary.ByOwner[j].WeightedAmountYuan
	})
	return summary
}

// WeightedOpportunityAmount 按概率折算商机金额，供汇总与看板复用。
// 已关闭的商机不计入加权预测，避免重复计入。
func WeightedOpportunityAmount(opportunity Opportunity) int64 {
	if opportunity.Stage == "won" || opportunity.Stage == "lost" {
		return 0
	}
	if opportunity.AmountYuan <= 0 {
		return 0
	}
	probability := opportunity.Probability
	if probability < 0 {
		probability = 0
	}
	if probability > 100 {
		probability = 100
	}
	return opportunity.AmountYuan * int64(probability) / 100
}
