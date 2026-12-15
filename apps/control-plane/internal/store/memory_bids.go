package store

import (
	"context"
	"fmt"
	"sort"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func (m *Memory) seedBids() {
	now := time.Now().UTC()
	deadline := func(after time.Duration) *time.Time {
		value := now.Add(after)
		return &value
	}
	budget := func(value int64) *int64 { return &value }

	notices := []domain.BidNotice{
		{
			ID: "demo:1", Source: "demo", ExternalID: "1", NoticeType: "公开招标",
			Title: "某市政务云 AI 中台建设项目", Buyer: "某市大数据局", Region: "浙江·杭州",
			BudgetYuan: budget(8_600_000), DeadlineAt: deadline(6 * time.Hour),
			PublishedAt: now.Add(-2 * time.Hour),
			Summary:     "项目包含 AI 中台、数据治理和智能问答，预算与政务云产品匹配。",
			RawHash:     "demo-1", FetchedAt: now,
		},
		{
			ID: "demo:2", Source: "demo", ExternalID: "2", NoticeType: "公开招标",
			Title: "省级政策计算器与惠企服务平台", Buyer: "某省工信厅", Region: "江苏·南京",
			BudgetYuan: budget(4_200_000), DeadlineAt: deadline(26 * time.Hour),
			PublishedAt: now.Add(-4 * time.Hour),
			Summary:     "需要政策匹配、企业画像和申报提醒，和政策匹配应用能力重合度高。",
			RawHash:     "demo-2", FetchedAt: now,
		},
		{
			ID: "demo:3", Source: "demo", ExternalID: "3", NoticeType: "竞争性磋商",
			Title: "国企供应链风险监测系统", Buyer: "某大型能源集团", Region: "北京",
			BudgetYuan: budget(3_000_000), DeadlineAt: deadline(72 * time.Hour),
			PublishedAt: now.Add(-24 * time.Hour),
			Summary:     "需要供应商风险、舆情监测和预警，数据采集能力可以复用。",
			RawHash:     "demo-3", FetchedAt: now,
		},
	}
	for _, notice := range notices {
		m.bidNotices[notice.ID] = notice
	}

	min := int64(500_000)
	max := int64(10_000_000)
	m.bidProfiles["00000000-0000-0000-0000-000000000001"] = domain.BidProfile{
		OrgID:         "00000000-0000-0000-0000-000000000001",
		Keywords:      []string{"AI", "人工智能", "政务", "数据", "平台", "监测", "工单", "政策", "云"},
		Regions:       []string{"浙江", "江苏", "上海", "广东", "北京", "四川"},
		BudgetMinYuan: &min,
		BudgetMaxYuan: &max,
	}
}

func (m *Memory) ListBidNotices(_ context.Context, limit int) ([]domain.BidNotice, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	result := make([]domain.BidNotice, 0, len(m.bidNotices))
	for _, notice := range m.bidNotices {
		notice.Content = ""
		result = append(result, notice)
	}
	sort.Slice(result, func(i, j int) bool {
		return result[i].PublishedAt.After(result[j].PublishedAt)
	})
	if limit > 0 && len(result) > limit {
		result = result[:limit]
	}
	return result, nil
}

func (m *Memory) GetBidNotice(_ context.Context, id string) (domain.BidNotice, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	notice, ok := m.bidNotices[id]
	if !ok {
		return domain.BidNotice{}, ErrNotFound
	}
	return notice, nil
}

func (m *Memory) UpsertBidNotices(_ context.Context, notices []domain.BidNotice) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	now := time.Now().UTC()
	for _, notice := range notices {
		if notice.ID == "" {
			notice.ID = notice.Source + ":" + notice.ExternalID
		}
		if existing, ok := m.bidNotices[notice.ID]; ok {
			if notice.BudgetYuan == nil {
				notice.BudgetYuan = existing.BudgetYuan
			}
			if notice.DeadlineAt == nil {
				notice.DeadlineAt = existing.DeadlineAt
			}
			if notice.URL == "" {
				notice.URL = existing.URL
			}
			if notice.Summary == "" {
				notice.Summary = existing.Summary
			}
			if notice.Content == "" {
				notice.Content = existing.Content
			}
		}
		notice.FetchedAt = now
		m.bidNotices[notice.ID] = notice
	}
	return len(notices), nil
}

func (m *Memory) GetBidProfile(_ context.Context, orgID string) (domain.BidProfile, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	profile, ok := m.bidProfiles[orgID]
	if !ok {
		return domain.BidProfile{}, ErrNotFound
	}
	return profile, nil
}

func (m *Memory) GetBidFollows(
	_ context.Context,
	orgID string,
) (map[string]domain.BidFollow, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	result := make(map[string]domain.BidFollow)
	for noticeID, follow := range m.bidFollows[orgID] {
		result[noticeID] = follow
	}
	return result, nil
}

func (m *Memory) UpsertBidFollow(
	_ context.Context,
	orgID, noticeID, status, note string,
) (domain.BidFollow, error) {
	if status != "following" && status != "ignored" {
		return domain.BidFollow{}, fmt.Errorf("%w: invalid follow status", ErrValidation)
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	if _, ok := m.bidNotices[noticeID]; !ok {
		return domain.BidFollow{}, ErrNotFound
	}
	if m.bidFollows[orgID] == nil {
		m.bidFollows[orgID] = make(map[string]domain.BidFollow)
	}
	follow := domain.BidFollow{
		NoticeID:  noticeID,
		Status:    status,
		Note:      note,
		UpdatedAt: time.Now().UTC(),
	}
	m.bidFollows[orgID][noticeID] = follow
	return follow, nil
}

func (m *Memory) DeleteBidFollow(_ context.Context, orgID, noticeID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	follows := m.bidFollows[orgID]
	if follows == nil {
		return ErrNotFound
	}
	if _, ok := follows[noticeID]; !ok {
		return ErrNotFound
	}
	delete(follows, noticeID)
	return nil
}
