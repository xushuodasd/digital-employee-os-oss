package store

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

func (m *Memory) seedOpportunities() {
	now := time.Now().UTC()
	day := 24 * time.Hour
	plus := func(after time.Duration) *time.Time {
		value := now.Add(after)
		return &value
	}
	orgID := "00000000-0000-0000-0000-000000000001"
	ownerID := "00000000-0000-0000-0000-000000000002"
	seed := []domain.Opportunity{
		{
			OrgID: orgID, ID: "10000000-0000-0000-0000-000000000001",
			Title: "某市政务云 AI 中台建设项目", Customer: "某市大数据局", Region: "浙江·杭州",
			Stage: "negotiation", AmountYuan: 8_600_000, Probability: 70,
			OwnerID: ownerID, OwnerName: "Demo Owner",
			SourceType: "bid", SourceID: "demo:1",
			ExpectedCloseAt: plus(21 * day), NextActionAt: plus(2 * day),
			Note:      "已完成技术方案澄清，等待商务报价确认。",
			CreatedBy: ownerID, CreatedByName: "Demo Owner",
			CreatedAt: now.Add(-5 * day), UpdatedAt: now.Add(-6 * time.Hour),
		},
		{
			OrgID: orgID, ID: "10000000-0000-0000-0000-000000000002",
			Title: "省级政策计算器与惠企服务平台", Customer: "某省工信厅", Region: "江苏·南京",
			Stage: "proposal", AmountYuan: 4_200_000, Probability: 50,
			OwnerID: ownerID, OwnerName: "Demo Owner",
			SourceType: "bid", SourceID: "demo:2",
			ExpectedCloseAt: plus(35 * day), NextActionAt: plus(1 * day),
			Note:      "方案初稿已提交，等待客户反馈评审时间。",
			CreatedBy: ownerID, CreatedByName: "Demo Owner",
			CreatedAt: now.Add(-3 * day), UpdatedAt: now.Add(-day),
		},
		{
			OrgID: orgID, ID: "10000000-0000-0000-0000-000000000003",
			Title: "国企供应链风险监测系统", Customer: "某大型能源集团", Region: "北京",
			Stage: "qualified", AmountYuan: 3_000_000, Probability: 30,
			OwnerID: ownerID, OwnerName: "Demo Owner",
			SourceType: "bid", SourceID: "demo:3",
			ExpectedCloseAt: plus(45 * day), NextActionAt: plus(3 * day),
			Note:      "与客户数据团队完成首次需求访谈。",
			CreatedBy: ownerID, CreatedByName: "Demo Owner",
			CreatedAt: now.Add(-2 * day), UpdatedAt: now.Add(-2 * day),
		},
		{
			OrgID: orgID, ID: "10000000-0000-0000-0000-000000000004",
			Title: "集团数据治理与指标平台", Customer: "某制造集团", Region: "广东·深圳",
			Stage: "won", AmountYuan: 5_200_000, Probability: 100,
			OwnerID: ownerID, OwnerName: "Demo Owner",
			SourceType:      "manual",
			ExpectedCloseAt: plus(-10 * day), Note: "已签约，进入交付阶段。",
			CreatedBy: ownerID, CreatedByName: "Demo Owner",
			CreatedAt: now.Add(-60 * day), UpdatedAt: now.Add(-10 * day), ClosedAt: plus(-10 * day),
		},
	}
	for _, opportunity := range seed {
		m.opportunities[opportunity.ID] = opportunity
	}

	activities := []domain.OpportunityActivity{
		{
			ID:            "20000000-0000-0000-0000-000000000001",
			OpportunityID: "10000000-0000-0000-0000-000000000001",
			Kind:          "stage", Content: "技术方案通过初审",
			FromStage: "proposal", ToStage: "negotiation",
			ActorID: ownerID, ActorName: "Demo Owner", OccurredAt: now.Add(-6 * time.Hour),
		},
		{
			ID:            "20000000-0000-0000-0000-000000000002",
			OpportunityID: "10000000-0000-0000-0000-000000000001",
			Kind:          "meeting", Content: "与客户技术负责人澄清数据接入范围",
			ActorID: ownerID, ActorName: "Demo Owner", OccurredAt: now.Add(-2 * day),
		},
		{
			ID:            "20000000-0000-0000-0000-000000000003",
			OpportunityID: "10000000-0000-0000-0000-000000000002",
			Kind:          "note", Content: "方案初稿已发送，等待评审排期",
			ActorID: ownerID, ActorName: "Demo Owner", OccurredAt: now.Add(-day),
		},
		{
			ID:            "20000000-0000-0000-0000-000000000004",
			OpportunityID: "10000000-0000-0000-0000-000000000003",
			Kind:          "visit", Content: "首次需求访谈，确认监测范围与数据源",
			ActorID: ownerID, ActorName: "Demo Owner", OccurredAt: now.Add(-2 * day),
		},
	}
	for _, activity := range activities {
		m.opportunityActivities[activity.OpportunityID] = append(
			m.opportunityActivities[activity.OpportunityID], activity,
		)
	}
}

func (m *Memory) ListOpportunities(
	_ context.Context,
	orgID string,
	filter domain.OpportunityFilter,
) ([]domain.Opportunity, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	query := strings.ToLower(strings.TrimSpace(filter.Query))
	scope := filter.Scope
	if scope == "" {
		scope = "all"
	}
	ownerDepartment := ""
	if scope == "department" {
		if user, ok := m.users[filter.ViewerID]; ok && user.OrgID == orgID {
			ownerDepartment = user.Department
		}
	}
	result := make([]domain.Opportunity, 0, len(m.opportunities))
	for _, opportunity := range m.opportunities {
		if opportunity.OrgID != orgID {
			continue
		}
		if filter.Stage != "" && opportunity.Stage != filter.Stage {
			continue
		}
		if filter.OwnerID != "" && opportunity.OwnerID != filter.OwnerID {
			continue
		}
		if scope == "self" && opportunity.OwnerID != filter.ViewerID {
			continue
		}
		if scope == "department" {
			owner, ok := m.users[opportunity.OwnerID]
			if !ok || ownerDepartment == "" || owner.Department != ownerDepartment {
				continue
			}
		}
		if query != "" {
			haystack := strings.ToLower(
				opportunity.Title + " " + opportunity.Customer + " " + opportunity.Region,
			)
			if !strings.Contains(haystack, query) {
				continue
			}
		}
		result = append(result, m.opportunityCopyLocked(opportunity, false))
	}
	sort.Slice(result, func(i, j int) bool {
		return result[i].UpdatedAt.After(result[j].UpdatedAt)
	})
	if filter.Limit > 0 && len(result) > filter.Limit {
		result = result[:filter.Limit]
	}
	return result, nil
}

func (m *Memory) GetOpportunity(
	_ context.Context,
	orgID, opportunityID string,
) (domain.Opportunity, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	opportunity, ok := m.opportunities[opportunityID]
	if !ok || opportunity.OrgID != orgID {
		return domain.Opportunity{}, ErrNotFound
	}
	return m.opportunityCopyLocked(opportunity, true), nil
}

func (m *Memory) CreateOpportunity(
	_ context.Context,
	orgID, actorID, traceID string,
	input domain.OpportunityInput,
) (domain.Opportunity, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	stage := input.Stage
	if stage == "" {
		stage = "lead"
	}
	if !domain.IsOpportunityStage(stage) {
		return domain.Opportunity{}, ErrValidation
	}
	if strings.TrimSpace(input.Title) == "" {
		return domain.Opportunity{}, ErrValidation
	}
	sourceType := input.SourceType
	if sourceType == "" {
		sourceType = "manual"
	}
	if sourceType == "bid" && input.SourceID == "" {
		return domain.Opportunity{}, ErrValidation
	}
	if input.SourceID != "" {
		for _, existing := range m.opportunities {
			if existing.OrgID == orgID && existing.SourceType == sourceType &&
				existing.SourceID == input.SourceID {
				return domain.Opportunity{}, ErrConflict
			}
		}
	}

	now := time.Now().UTC()
	ownerID := input.OwnerID
	if ownerID == "" {
		ownerID = actorID
	}
	probability := defaultOpportunityProbability(stage)
	if input.Probability != nil {
		probability = clampProbability(*input.Probability)
	}

	opportunity := domain.Opportunity{
		OrgID: orgID, ID: uuid.NewString(),
		Title: strings.TrimSpace(input.Title), Customer: input.Customer, Region: input.Region,
		Stage: stage, AmountYuan: input.AmountYuan, Probability: probability,
		OwnerID: ownerID, OwnerName: m.userNameLocked(orgID, ownerID),
		SourceType: sourceType, SourceID: input.SourceID,
		ExpectedCloseAt: input.ExpectedCloseAt, NextActionAt: input.NextActionAt,
		Note: input.Note, CreatedBy: actorID, CreatedByName: m.userNameLocked(orgID, actorID),
		CreatedAt: now, UpdatedAt: now,
	}
	if stage == "won" || stage == "lost" {
		closedAt := now
		opportunity.ClosedAt = &closedAt
	}
	m.opportunities[opportunity.ID] = opportunity
	m.addAuditLocked(orgID, actorID, "opportunity.create", "opportunity", opportunity.ID, "", traceID)
	return m.opportunityCopyLocked(opportunity, true), nil
}

func (m *Memory) UpdateOpportunity(
	_ context.Context,
	orgID, opportunityID, actorID, traceID string,
	input domain.OpportunityUpdate,
) (domain.Opportunity, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	opportunity, ok := m.opportunities[opportunityID]
	if !ok || opportunity.OrgID != orgID {
		return domain.Opportunity{}, ErrNotFound
	}
	if strings.TrimSpace(input.Title) == "" {
		return domain.Opportunity{}, ErrValidation
	}

	opportunity.Title = strings.TrimSpace(input.Title)
	opportunity.Customer = input.Customer
	opportunity.Region = input.Region
	opportunity.AmountYuan = input.AmountYuan
	if input.Probability != nil {
		opportunity.Probability = clampProbability(*input.Probability)
	}
	if input.OwnerID != "" {
		opportunity.OwnerID = input.OwnerID
		opportunity.OwnerName = m.userNameLocked(orgID, input.OwnerID)
	}
	opportunity.ExpectedCloseAt = input.ExpectedCloseAt
	opportunity.NextActionAt = input.NextActionAt
	opportunity.Note = input.Note
	opportunity.UpdatedAt = time.Now().UTC()

	m.opportunities[opportunityID] = opportunity
	m.addAuditLocked(orgID, actorID, "opportunity.update", "opportunity", opportunityID, "", traceID)
	return m.opportunityCopyLocked(opportunity, true), nil
}

func (m *Memory) ChangeOpportunityStage(
	_ context.Context,
	orgID, opportunityID, actorID, stage, note, lostReason, traceID string,
) (domain.Opportunity, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if !domain.IsOpportunityStage(stage) {
		return domain.Opportunity{}, ErrValidation
	}
	opportunity, ok := m.opportunities[opportunityID]
	if !ok || opportunity.OrgID != orgID {
		return domain.Opportunity{}, ErrNotFound
	}
	if opportunity.Stage == stage {
		return domain.Opportunity{}, ErrValidation
	}
	if stage == "lost" && strings.TrimSpace(lostReason) == "" {
		return domain.Opportunity{}, ErrValidation
	}

	now := time.Now().UTC()
	fromStage := opportunity.Stage
	opportunity.Stage = stage
	opportunity.Probability = defaultOpportunityProbability(stage)
	opportunity.UpdatedAt = now
	if stage == "won" || stage == "lost" {
		closedAt := now
		opportunity.ClosedAt = &closedAt
	} else {
		opportunity.ClosedAt = nil
	}
	if stage == "lost" {
		opportunity.LostReason = strings.TrimSpace(lostReason)
	} else {
		opportunity.LostReason = ""
	}

	m.opportunities[opportunityID] = opportunity
	content := strings.TrimSpace(note)
	if content == "" {
		content = "阶段推进：" + domain.OpportunityStageLabels[fromStage] +
			" → " + domain.OpportunityStageLabels[stage]
	}
	activity := domain.OpportunityActivity{
		ID: uuid.NewString(), OpportunityID: opportunityID,
		Kind: "stage", Content: content, FromStage: fromStage, ToStage: stage,
		ActorID: actorID, ActorName: m.userNameLocked(orgID, actorID),
		OccurredAt: now, CreatedAt: now,
	}
	m.opportunityActivities[opportunityID] = append(m.opportunityActivities[opportunityID], activity)
	m.addAuditLocked(orgID, actorID, "opportunity.stage", "opportunity", opportunityID, "", traceID)
	return m.opportunityCopyLocked(opportunity, true), nil
}

func (m *Memory) AddOpportunityActivity(
	_ context.Context,
	orgID, opportunityID, actorID, traceID string,
	input domain.OpportunityActivityInput,
) (domain.Opportunity, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	switch input.Kind {
	case "note", "call", "visit", "meeting", "email":
	default:
		return domain.Opportunity{}, ErrValidation
	}
	opportunity, ok := m.opportunities[opportunityID]
	if !ok || opportunity.OrgID != orgID {
		return domain.Opportunity{}, ErrNotFound
	}
	if strings.TrimSpace(input.Content) == "" {
		return domain.Opportunity{}, ErrValidation
	}

	now := time.Now().UTC()
	occurredAt := now
	if input.OccurredAt != nil {
		occurredAt = *input.OccurredAt
	}
	activity := domain.OpportunityActivity{
		ID: uuid.NewString(), OpportunityID: opportunityID,
		Kind: input.Kind, Content: strings.TrimSpace(input.Content),
		ActorID: actorID, ActorName: m.userNameLocked(orgID, actorID),
		OccurredAt: occurredAt, CreatedAt: now,
	}
	m.opportunityActivities[opportunityID] = append(m.opportunityActivities[opportunityID], activity)
	if input.NextActionAt != nil {
		opportunity.NextActionAt = input.NextActionAt
	}
	opportunity.UpdatedAt = now
	m.opportunities[opportunityID] = opportunity
	m.addAuditLocked(orgID, actorID, "opportunity.activity", "opportunity", opportunityID, "", traceID)
	return m.opportunityCopyLocked(opportunity, true), nil
}

func (m *Memory) DeleteOpportunity(
	_ context.Context,
	orgID, opportunityID, actorID, traceID string,
) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	opportunity, ok := m.opportunities[opportunityID]
	if !ok || opportunity.OrgID != orgID {
		return ErrNotFound
	}
	delete(m.opportunities, opportunityID)
	delete(m.opportunityActivities, opportunityID)
	m.addAuditLocked(orgID, actorID, "opportunity.delete", "opportunity", opportunityID, "", traceID)
	return nil
}

func (m *Memory) opportunityCopyLocked(
	opportunity domain.Opportunity,
	withActivities bool,
) domain.Opportunity {
	activities := append(
		[]domain.OpportunityActivity(nil), m.opportunityActivities[opportunity.ID]...,
	)
	sort.Slice(activities, func(i, j int) bool {
		return activities[i].OccurredAt.After(activities[j].OccurredAt)
	})
	opportunity.ActivityCount = len(activities)
	if withActivities {
		opportunity.Activities = activities
	}
	return opportunity
}

func (m *Memory) userNameLocked(orgID, userID string) string {
	user, ok := m.users[userID]
	if !ok || user.OrgID != orgID {
		return ""
	}
	return user.DisplayName
}

func defaultOpportunityProbability(stage string) int {
	switch stage {
	case "qualified":
		return 30
	case "proposal":
		return 50
	case "negotiation":
		return 70
	case "won":
		return 100
	case "lost":
		return 0
	default:
		return 10
	}
}

func clampProbability(value int) int {
	if value < 0 {
		return 0
	}
	if value > 100 {
		return 100
	}
	return value
}
