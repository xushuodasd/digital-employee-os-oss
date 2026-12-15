package store

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

// seedReports 为演示租户预置默认模板与汇报设置。
func (m *Memory) seedReports() {
	now := time.Now().UTC()
	for _, orgID := range []string{
		"00000000-0000-0000-0000-000000000001",
		"00000000-0000-0000-0000-000000000010",
	} {
		template := domain.ReportTemplate{
			ID:        uuid.NewString(),
			OrgID:     orgID,
			Name:      "默认经营汇报模板",
			Kind:      "all",
			Sections:  domain.DefaultReportSections(),
			IsDefault: true,
			CreatedAt: now,
			UpdatedAt: now,
		}
		m.reportTemplates[template.ID] = template
		m.reportSchedules[orgID] = domain.ReportSchedule{
			OrgID:          orgID,
			WeeklyEnabled:  true,
			MonthlyEnabled: true,
			Timezone:       "Asia/Shanghai",
			UpdatedAt:      now,
		}
	}
}

func (m *Memory) ListReports(_ context.Context, orgID string, filter domain.ReportFilter) (domain.ReportList, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	items := make([]domain.Report, 0)
	for _, report := range m.reports {
		if report.OrgID != orgID {
			continue
		}
		if filter.Kind != "" && report.Kind != filter.Kind {
			continue
		}
		copy := report
		// 列表不返回完整指标与正文，避免响应过大。
		copy.Metrics = domain.Dashboard{}
		copy.Content = domain.ReportContent{}
		copy.Deliveries = nil
		items = append(items, copy)
	}
	sort.Slice(items, func(i, j int) bool { return items[i].CreatedAt.After(items[j].CreatedAt) })

	total := len(items)
	offset := filter.Offset
	if offset < 0 {
		offset = 0
	}
	if offset >= len(items) {
		return domain.ReportList{Items: []domain.Report{}, Total: total}, nil
	}
	end := offset + filter.Limit
	if filter.Limit <= 0 || end > len(items) {
		end = len(items)
	}
	return domain.ReportList{Items: items[offset:end], Total: total}, nil
}

func (m *Memory) GetReport(_ context.Context, orgID, reportID string) (domain.Report, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	report, ok := m.reports[reportID]
	if !ok || report.OrgID != orgID {
		return domain.Report{}, ErrNotFound
	}
	report.Deliveries = m.reportDeliveriesLocked(reportID)
	return report, nil
}

func (m *Memory) CreateReport(
	ctx context.Context,
	orgID, actorID, traceID string,
	input domain.ReportCreate,
) (domain.Report, bool, error) {
	period, err := reportPeriodForInput(input, time.Now().UTC())
	if err != nil {
		return domain.Report{}, false, err
	}

	m.mu.RLock()
	if existing, ok := m.findScheduledReportLocked(orgID, period); ok {
		m.mu.RUnlock()
		return existing, false, nil
	}
	templates := make([]domain.ReportTemplate, 0, len(m.reportTemplates))
	for _, template := range m.reportTemplates {
		if template.OrgID == orgID {
			templates = append(templates, template)
		}
	}
	m.mu.RUnlock()

	template, err := selectReportTemplate(templates, period.Kind, input.TemplateID)
	if err != nil {
		return domain.Report{}, false, err
	}

	dashboard, err := m.Dashboard(ctx, orgID, domain.DashboardQuery{
		Scope:      "all",
		IncludeOrg: true,
		From:       period.Start,
		To:         period.End,
	})
	if err != nil {
		return domain.Report{}, false, err
	}
	content, summary := domain.BuildReportContent(period, template, dashboard)
	title := strings.TrimSpace(input.Title)
	if title == "" {
		title = domain.ReportTitle(period)
	}
	if len(title) > 120 {
		return domain.Report{}, false, fmt.Errorf("%w: 汇报标题不能超过 120 个字符", ErrValidation)
	}

	now := time.Now().UTC()
	report := domain.Report{
		ID:          uuid.NewString(),
		OrgID:       orgID,
		Kind:        period.Kind,
		Title:       title,
		Status:      domain.ReportStatusReady,
		TemplateID:  template.ID,
		Period:      period,
		Summary:     summary,
		Metrics:     dashboard,
		Content:     content,
		CreatedBy:   actorID,
		GeneratedAt: now,
		CreatedAt:   now,
		UpdatedAt:   now,
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if existing, ok := m.findScheduledReportLocked(orgID, period); ok {
		return existing, false, nil
	}
	m.reports[report.ID] = report
	m.addAuditLocked(orgID, actorID, "report.generate", "report", report.ID, "", traceID)
	return report, true, nil
}

// findScheduledReportLocked 按 org+kind+period 查找已生成的定时汇报，调用方需持有锁。
func (m *Memory) findScheduledReportLocked(orgID string, period domain.ReportPeriod) (domain.Report, bool) {
	if period.Kind == domain.ReportKindManual {
		return domain.Report{}, false
	}
	for _, report := range m.reports {
		if report.OrgID == orgID && report.Kind == period.Kind && report.Period.Start.Equal(period.Start) {
			report.Deliveries = m.reportDeliveriesLocked(report.ID)
			return report, true
		}
	}
	return domain.Report{}, false
}

func (m *Memory) ListReportTemplates(_ context.Context, orgID string) ([]domain.ReportTemplate, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	items := make([]domain.ReportTemplate, 0)
	for _, template := range m.reportTemplates {
		if template.OrgID == orgID {
			items = append(items, template)
		}
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].IsDefault != items[j].IsDefault {
			return items[i].IsDefault
		}
		return items[i].Name < items[j].Name
	})
	return items, nil
}

func (m *Memory) CreateReportTemplate(
	_ context.Context,
	orgID, actorID, traceID string,
	input domain.ReportTemplateInput,
) (domain.ReportTemplate, error) {
	input, err := normalizeReportTemplateInput(input)
	if err != nil {
		return domain.ReportTemplate{}, err
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	for _, template := range m.reportTemplates {
		if template.OrgID == orgID && strings.EqualFold(template.Name, input.Name) {
			return domain.ReportTemplate{}, ErrConflict
		}
	}
	if input.IsDefault {
		m.clearDefaultTemplateLocked(orgID, input.Kind)
	}
	now := time.Now().UTC()
	template := domain.ReportTemplate{
		ID:        uuid.NewString(),
		OrgID:     orgID,
		Name:      input.Name,
		Kind:      input.Kind,
		Sections:  input.Sections,
		IsDefault: input.IsDefault,
		CreatedAt: now,
		UpdatedAt: now,
	}
	m.reportTemplates[template.ID] = template
	m.addAuditLocked(orgID, actorID, "report.template.create", "report_template", template.ID, "", traceID)
	return template, nil
}

func (m *Memory) UpdateReportTemplate(
	_ context.Context,
	orgID, templateID, actorID, traceID string,
	input domain.ReportTemplateInput,
) (domain.ReportTemplate, error) {
	input, err := normalizeReportTemplateInput(input)
	if err != nil {
		return domain.ReportTemplate{}, err
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	template, ok := m.reportTemplates[templateID]
	if !ok || template.OrgID != orgID {
		return domain.ReportTemplate{}, ErrNotFound
	}
	for id, candidate := range m.reportTemplates {
		if id != templateID && candidate.OrgID == orgID && strings.EqualFold(candidate.Name, input.Name) {
			return domain.ReportTemplate{}, ErrConflict
		}
	}
	if input.IsDefault {
		m.clearDefaultTemplateLocked(orgID, input.Kind)
	}
	template.Name = input.Name
	template.Kind = input.Kind
	template.Sections = input.Sections
	template.IsDefault = input.IsDefault
	template.UpdatedAt = time.Now().UTC()
	m.reportTemplates[templateID] = template
	m.addAuditLocked(orgID, actorID, "report.template.update", "report_template", templateID, "", traceID)
	return template, nil
}

func (m *Memory) clearDefaultTemplateLocked(orgID, kind string) {
	for id, template := range m.reportTemplates {
		if template.OrgID == orgID && template.Kind == kind && template.IsDefault {
			template.IsDefault = false
			template.UpdatedAt = time.Now().UTC()
			m.reportTemplates[id] = template
		}
	}
}

func (m *Memory) DeleteReportTemplate(_ context.Context, orgID, templateID, actorID, traceID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	template, ok := m.reportTemplates[templateID]
	if !ok || template.OrgID != orgID {
		return ErrNotFound
	}
	delete(m.reportTemplates, templateID)
	m.addAuditLocked(orgID, actorID, "report.template.delete", "report_template", templateID, "", traceID)
	return nil
}

func (m *Memory) ListReportChannels(_ context.Context, orgID string) ([]domain.ReportChannel, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	items := make([]domain.ReportChannel, 0)
	for _, channel := range m.reportChannels {
		if channel.OrgID == orgID {
			items = append(items, channel)
		}
	}
	sort.Slice(items, func(i, j int) bool { return items[i].Name < items[j].Name })
	return items, nil
}

func (m *Memory) CreateReportChannel(
	_ context.Context,
	orgID, actorID, traceID string,
	input domain.ReportChannelInput,
) (domain.ReportChannel, error) {
	input, err := normalizeReportChannelInput(input)
	if err != nil {
		return domain.ReportChannel{}, err
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	for _, channel := range m.reportChannels {
		if channel.OrgID == orgID && strings.EqualFold(channel.Name, input.Name) {
			return domain.ReportChannel{}, ErrConflict
		}
	}
	now := time.Now().UTC()
	channel := domain.ReportChannel{
		ID:        uuid.NewString(),
		OrgID:     orgID,
		Name:      input.Name,
		Type:      input.Type,
		TargetURL: input.TargetURL,
		Secret:    input.Secret,
		HasSecret: input.Secret != "",
		Enabled:   input.Enabled,
		CreatedAt: now,
		UpdatedAt: now,
	}
	m.reportChannels[channel.ID] = channel
	m.addAuditLocked(orgID, actorID, "report.channel.create", "report_channel", channel.ID, "", traceID)
	return channel, nil
}

func (m *Memory) UpdateReportChannel(
	_ context.Context,
	orgID, channelID, actorID, traceID string,
	input domain.ReportChannelInput,
) (domain.ReportChannel, error) {
	input, err := normalizeReportChannelInput(input)
	if err != nil {
		return domain.ReportChannel{}, err
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	channel, ok := m.reportChannels[channelID]
	if !ok || channel.OrgID != orgID {
		return domain.ReportChannel{}, ErrNotFound
	}
	for id, candidate := range m.reportChannels {
		if id != channelID && candidate.OrgID == orgID && strings.EqualFold(candidate.Name, input.Name) {
			return domain.ReportChannel{}, ErrConflict
		}
	}
	channel.Name = input.Name
	channel.Type = input.Type
	channel.TargetURL = input.TargetURL
	channel.Enabled = input.Enabled
	if input.Secret != "" {
		channel.Secret = input.Secret
		channel.HasSecret = true
	}
	channel.UpdatedAt = time.Now().UTC()
	m.reportChannels[channelID] = channel
	m.addAuditLocked(orgID, actorID, "report.channel.update", "report_channel", channelID, "", traceID)
	return channel, nil
}

func (m *Memory) DeleteReportChannel(_ context.Context, orgID, channelID, actorID, traceID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	channel, ok := m.reportChannels[channelID]
	if !ok || channel.OrgID != orgID {
		return ErrNotFound
	}
	delete(m.reportChannels, channelID)
	for id, delivery := range m.reportDeliveries {
		if delivery.ChannelID == channelID {
			delete(m.reportDeliveries, id)
		}
	}
	m.addAuditLocked(orgID, actorID, "report.channel.delete", "report_channel", channelID, "", traceID)
	return nil
}

func (m *Memory) ListReportDeliveries(_ context.Context, orgID, reportID string) ([]domain.ReportDelivery, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	report, ok := m.reports[reportID]
	if !ok || report.OrgID != orgID {
		return nil, ErrNotFound
	}
	return m.reportDeliveriesLocked(reportID), nil
}

// reportDeliveriesLocked 返回指定汇报的投递记录副本，调用方需持有读锁。
func (m *Memory) reportDeliveriesLocked(reportID string) []domain.ReportDelivery {
	items := make([]domain.ReportDelivery, 0)
	for _, delivery := range m.reportDeliveries {
		if delivery.ReportID == reportID {
			items = append(items, delivery)
		}
	}
	sortReportDeliveries(items)
	return items
}

func (m *Memory) CreateReportDelivery(
	_ context.Context,
	orgID, reportID, channelID, actorID, traceID string,
) (domain.ReportDelivery, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	report, ok := m.reports[reportID]
	if !ok || report.OrgID != orgID {
		return domain.ReportDelivery{}, ErrNotFound
	}
	channel, ok := m.reportChannels[channelID]
	if !ok || channel.OrgID != orgID {
		return domain.ReportDelivery{}, ErrNotFound
	}
	if !channel.Enabled {
		return domain.ReportDelivery{}, fmt.Errorf("%w: 渠道已停用", ErrValidation)
	}
	delivery := domain.ReportDelivery{
		ID:          uuid.NewString(),
		OrgID:       orgID,
		ReportID:    reportID,
		ChannelID:   channelID,
		ChannelName: channel.Name,
		Status:      domain.ReportDeliveryPending,
		CreatedAt:   time.Now().UTC(),
	}
	m.reportDeliveries[delivery.ID] = delivery
	m.addAuditLocked(orgID, actorID, "report.deliver", "report", reportID, "", traceID)
	return delivery, nil
}

func (m *Memory) CreateReportDeliveriesForChannels(
	_ context.Context,
	orgID, reportID, actorID, traceID string,
) ([]domain.ReportDelivery, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	report, ok := m.reports[reportID]
	if !ok || report.OrgID != orgID {
		return nil, ErrNotFound
	}
	channels := make([]domain.ReportChannel, 0)
	for _, channel := range m.reportChannels {
		if channel.OrgID == orgID && channel.Enabled {
			channels = append(channels, channel)
		}
	}
	sort.Slice(channels, func(i, j int) bool { return channels[i].Name < channels[j].Name })

	created := make([]domain.ReportDelivery, 0, len(channels))
	for _, channel := range channels {
		exists := false
		for _, delivery := range m.reportDeliveries {
			if delivery.ReportID == reportID && delivery.ChannelID == channel.ID {
				exists = true
				break
			}
		}
		if exists {
			continue
		}
		delivery := domain.ReportDelivery{
			ID:          uuid.NewString(),
			OrgID:       orgID,
			ReportID:    reportID,
			ChannelID:   channel.ID,
			ChannelName: channel.Name,
			Status:      domain.ReportDeliveryPending,
			CreatedAt:   time.Now().UTC(),
		}
		m.reportDeliveries[delivery.ID] = delivery
		created = append(created, delivery)
	}
	if len(created) > 0 {
		m.addAuditLocked(orgID, actorID, "report.deliver", "report", report.ID, "", traceID)
	}
	return created, nil
}

func (m *Memory) GetReportSchedule(_ context.Context, orgID string) (domain.ReportSchedule, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	if schedule, ok := m.reportSchedules[orgID]; ok {
		return schedule, nil
	}
	return defaultReportSchedule(orgID), nil
}

func (m *Memory) UpdateReportSchedule(
	_ context.Context,
	orgID, actorID, traceID string,
	weeklyEnabled, monthlyEnabled bool,
) (domain.ReportSchedule, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	schedule := m.reportSchedules[orgID]
	schedule.OrgID = orgID
	schedule.WeeklyEnabled = weeklyEnabled
	schedule.MonthlyEnabled = monthlyEnabled
	if schedule.Timezone == "" {
		schedule.Timezone = "Asia/Shanghai"
	}
	schedule.UpdatedAt = time.Now().UTC()
	m.reportSchedules[orgID] = schedule
	m.addAuditLocked(orgID, actorID, "report.settings.update", "report_schedule", orgID, "", traceID)
	return schedule, nil
}

func (m *Memory) ListAllReportSchedules(context.Context) ([]domain.ReportSchedule, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	items := make([]domain.ReportSchedule, 0, len(m.reportSchedules))
	for _, schedule := range m.reportSchedules {
		items = append(items, schedule)
	}
	sort.Slice(items, func(i, j int) bool { return items[i].OrgID < items[j].OrgID })
	return items, nil
}

func (m *Memory) ListPendingReportDeliveries(
	_ context.Context,
	now time.Time,
	limit int,
) ([]domain.ReportDeliveryJob, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	if limit <= 0 {
		limit = 20
	}
	jobs := make([]domain.ReportDeliveryJob, 0)
	for _, delivery := range m.reportDeliveries {
		if delivery.Status != domain.ReportDeliveryPending && delivery.Status != domain.ReportDeliveryFailed {
			continue
		}
		if delivery.Attempts >= domain.ReportMaxAttempts {
			continue
		}
		if delivery.NextAttemptAt != nil && delivery.NextAttemptAt.After(now) {
			continue
		}
		channel, ok := m.reportChannels[delivery.ChannelID]
		if !ok || !channel.Enabled {
			continue
		}
		report, ok := m.reports[delivery.ReportID]
		if !ok {
			continue
		}
		delivery.ChannelName = channel.Name
		jobs = append(jobs, domain.ReportDeliveryJob{
			Delivery: delivery,
			Channel:  channel,
			ReportID: report.ID,
			Title:    report.Title,
			Kind:     report.Kind,
			Summary:  report.Summary,
			Period:   report.Period,
		})
	}
	sort.Slice(jobs, func(i, j int) bool {
		return jobs[i].Delivery.CreatedAt.Before(jobs[j].Delivery.CreatedAt)
	})
	if len(jobs) > limit {
		jobs = jobs[:limit]
	}
	return jobs, nil
}

func (m *Memory) ClaimReportDelivery(_ context.Context, orgID, deliveryID string, now time.Time) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	delivery, ok := m.reportDeliveries[deliveryID]
	if !ok || delivery.OrgID != orgID {
		return false, ErrNotFound
	}
	if delivery.Status != domain.ReportDeliveryPending && delivery.Status != domain.ReportDeliveryFailed {
		return false, nil
	}
	if delivery.Attempts >= domain.ReportMaxAttempts {
		return false, nil
	}
	delivery.Attempts++
	next := now.Add(time.Minute)
	delivery.NextAttemptAt = &next
	m.reportDeliveries[deliveryID] = delivery
	return true, nil
}

func (m *Memory) FinishReportDelivery(_ context.Context, orgID, deliveryID, status, lastError string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if status != domain.ReportDeliverySent && status != domain.ReportDeliveryFailed {
		return fmt.Errorf("%w: 投递状态无效", ErrValidation)
	}
	delivery, ok := m.reportDeliveries[deliveryID]
	if !ok || delivery.OrgID != orgID {
		return ErrNotFound
	}
	now := time.Now().UTC()
	delivery.Status = status
	delivery.LastError = lastError
	if status == domain.ReportDeliverySent {
		delivery.SentAt = &now
		delivery.NextAttemptAt = nil
	} else if delivery.Attempts >= domain.ReportMaxAttempts {
		delivery.NextAttemptAt = nil
	} else {
		next := now.Add(time.Duration(delivery.Attempts) * 3 * time.Minute)
		delivery.NextAttemptAt = &next
	}
	m.reportDeliveries[deliveryID] = delivery

	if channel, ok := m.reportChannels[delivery.ChannelID]; ok {
		channel.LastDeliveryAt = &now
		channel.LastError = lastError
		if status == domain.ReportDeliverySent {
			channel.LastStatus = 200
		} else {
			channel.LastStatus = 0
		}
		m.reportChannels[channel.ID] = channel
	}
	return nil
}

func defaultReportSchedule(orgID string) domain.ReportSchedule {
	return domain.ReportSchedule{
		OrgID:          orgID,
		WeeklyEnabled:  true,
		MonthlyEnabled: true,
		Timezone:       "Asia/Shanghai",
	}
}
