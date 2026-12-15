package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/feishu"
	"github.com/deos/control-plane/internal/store"
)

type reportCreateRequest struct {
	Kind       string `json:"kind"`
	From       string `json:"from"`
	To         string `json:"to"`
	TemplateID string `json:"templateId"`
	Title      string `json:"title"`
}

type reportTemplateRequest struct {
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	Sections  []string `json:"sections"`
	IsDefault bool     `json:"isDefault"`
}

type reportChannelRequest struct {
	Name      string `json:"name"`
	Type      string `json:"type"`
	TargetURL string `json:"targetUrl"`
	Secret    string `json:"secret"`
	Enabled   bool   `json:"enabled"`
}

type reportSettingsRequest struct {
	WeeklyEnabled  bool `json:"weeklyEnabled"`
	MonthlyEnabled bool `json:"monthlyEnabled"`
}

type reportDeliveryRequest struct {
	ChannelID string `json:"channelId"`
}

// requireReportAccess 统一校验租户、权限点与组织级数据范围。
// 汇报包含全组织经营指标，非 all 范围的成员不可生成或查看。
func (m *governanceHandlers) requireReportAccess(
	w http.ResponseWriter,
	r *http.Request,
	permission string,
) (*auth.Claims, bool) {
	claims, ok := m.requireOrg(w, r, r.PathValue("orgId"))
	if !ok {
		return nil, false
	}
	if !m.requirePermission(w, r, permission) {
		return nil, false
	}
	if claims.DataScope != "all" {
		writeError(w, http.StatusForbidden, "REPORT_SCOPE_FORBIDDEN",
			"汇报属于组织级数据，仅全部数据范围可用", traceIDFrom(r.Context()))
		return nil, false
	}
	return claims, true
}

func (m *governanceHandlers) listReports(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireReportAccess(w, r, string(domain.PermissionReportRead)); !ok {
		return
	}
	filter := domain.ReportFilter{
		Kind:   r.URL.Query().Get("kind"),
		Limit:  parseIntDefault(r.URL.Query().Get("limit"), 20),
		Offset: parseIntDefault(r.URL.Query().Get("offset"), 0),
	}
	result, err := m.store.ListReports(r.Context(), orgID, filter)
	if err != nil {
		m.writeStoreError(w, r, err, "REPORT_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (m *governanceHandlers) createReport(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireReportAccess(w, r, string(domain.PermissionReportManage))
	if !ok {
		return
	}
	var body reportCreateRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	report, created, err := m.store.CreateReport(
		r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()),
		domain.ReportCreate{
			Kind:       body.Kind,
			From:       body.From,
			To:         body.To,
			TemplateID: body.TemplateID,
			Title:      body.Title,
		},
	)
	if err != nil {
		m.writeStoreError(w, r, err, "REPORT_NOT_FOUND")
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	} else {
		w.Header().Set("X-Report-Replayed", "true")
	}
	writeJSON(w, status, report)
}

func (m *governanceHandlers) getReport(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireReportAccess(w, r, string(domain.PermissionReportRead)); !ok {
		return
	}
	report, err := m.store.GetReport(r.Context(), orgID, r.PathValue("reportId"))
	if err != nil {
		m.writeStoreError(w, r, err, "REPORT_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, report)
}

// exportReport 导出 Markdown。PDF 由前端打印视图生成，避免引入额外 Go PDF 依赖。
func (m *governanceHandlers) exportReport(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireReportAccess(w, r, string(domain.PermissionReportRead)); !ok {
		return
	}
	format := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
	if format == "" {
		format = "markdown"
	}
	if format != "markdown" && format != "md" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"only markdown export is supported", traceIDFrom(r.Context()))
		return
	}
	report, err := m.store.GetReport(r.Context(), orgID, r.PathValue("reportId"))
	if err != nil {
		m.writeStoreError(w, r, err, "REPORT_NOT_FOUND")
		return
	}
	body := domain.RenderReportMarkdown(report)
	filename := strings.NewReplacer("/", "-", "\\", "-", " ", "-").Replace(report.Title) + ".md"
	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.Header().Set("Content-Disposition",
		fmt.Sprintf("attachment; filename*=UTF-8''%s", url.PathEscape(filename)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(body))
}

func (m *governanceHandlers) listReportTemplates(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireReportAccess(w, r, string(domain.PermissionReportRead)); !ok {
		return
	}
	templates, err := m.store.ListReportTemplates(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "TEMPLATE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": templates})
}

func (m *governanceHandlers) createReportTemplate(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireReportAccess(w, r, string(domain.PermissionReportManage))
	if !ok {
		return
	}
	var body reportTemplateRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	template, err := m.store.CreateReportTemplate(
		r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()),
		domain.ReportTemplateInput{
			Name: body.Name, Kind: body.Kind, Sections: body.Sections, IsDefault: body.IsDefault,
		},
	)
	if err != nil {
		m.writeStoreError(w, r, err, "TEMPLATE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusCreated, template)
}

func (m *governanceHandlers) updateReportTemplate(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireReportAccess(w, r, string(domain.PermissionReportManage))
	if !ok {
		return
	}
	var body reportTemplateRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	template, err := m.store.UpdateReportTemplate(
		r.Context(), orgID, r.PathValue("templateId"), claims.Subject, traceIDFrom(r.Context()),
		domain.ReportTemplateInput{
			Name: body.Name, Kind: body.Kind, Sections: body.Sections, IsDefault: body.IsDefault,
		},
	)
	if err != nil {
		m.writeStoreError(w, r, err, "TEMPLATE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, template)
}

func (m *governanceHandlers) deleteReportTemplate(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireReportAccess(w, r, string(domain.PermissionReportManage))
	if !ok {
		return
	}
	if err := m.store.DeleteReportTemplate(
		r.Context(), orgID, r.PathValue("templateId"), claims.Subject, traceIDFrom(r.Context()),
	); err != nil {
		m.writeStoreError(w, r, err, "TEMPLATE_NOT_FOUND")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *governanceHandlers) listReportChannels(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireReportAccess(w, r, string(domain.PermissionReportRead)); !ok {
		return
	}
	channels, err := m.store.ListReportChannels(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "CHANNEL_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": channels})
}

func (m *governanceHandlers) createReportChannel(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireReportAccess(w, r, string(domain.PermissionReportManage))
	if !ok {
		return
	}
	var body reportChannelRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	if err := validateWebhookURL(strings.TrimSpace(body.TargetURL), m.webhookAllowPrivate); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
		return
	}
	channel, err := m.store.CreateReportChannel(
		r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()),
		domain.ReportChannelInput{
			Name: body.Name, Type: body.Type, TargetURL: body.TargetURL,
			Secret: body.Secret, Enabled: body.Enabled,
		},
	)
	if err != nil {
		m.writeStoreError(w, r, err, "CHANNEL_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusCreated, channel)
}

func (m *governanceHandlers) updateReportChannel(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireReportAccess(w, r, string(domain.PermissionReportManage))
	if !ok {
		return
	}
	var body reportChannelRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	if err := validateWebhookURL(strings.TrimSpace(body.TargetURL), m.webhookAllowPrivate); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
		return
	}
	channel, err := m.store.UpdateReportChannel(
		r.Context(), orgID, r.PathValue("channelId"), claims.Subject, traceIDFrom(r.Context()),
		domain.ReportChannelInput{
			Name: body.Name, Type: body.Type, TargetURL: body.TargetURL,
			Secret: body.Secret, Enabled: body.Enabled,
		},
	)
	if err != nil {
		m.writeStoreError(w, r, err, "CHANNEL_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, channel)
}

func (m *governanceHandlers) deleteReportChannel(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireReportAccess(w, r, string(domain.PermissionReportManage))
	if !ok {
		return
	}
	if err := m.store.DeleteReportChannel(
		r.Context(), orgID, r.PathValue("channelId"), claims.Subject, traceIDFrom(r.Context()),
	); err != nil {
		m.writeStoreError(w, r, err, "CHANNEL_NOT_FOUND")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *governanceHandlers) getReportSettings(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireReportAccess(w, r, string(domain.PermissionReportRead)); !ok {
		return
	}
	schedule, err := m.store.GetReportSchedule(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "SETTINGS_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, schedule)
}

func (m *governanceHandlers) updateReportSettings(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireReportAccess(w, r, string(domain.PermissionReportManage))
	if !ok {
		return
	}
	var body reportSettingsRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	schedule, err := m.store.UpdateReportSchedule(
		r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()),
		body.WeeklyEnabled, body.MonthlyEnabled,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "SETTINGS_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, schedule)
}

func (m *governanceHandlers) listReportDeliveries(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireReportAccess(w, r, string(domain.PermissionReportRead)); !ok {
		return
	}
	deliveries, err := m.store.ListReportDeliveries(r.Context(), orgID, r.PathValue("reportId"))
	if err != nil {
		m.writeStoreError(w, r, err, "REPORT_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": deliveries})
}

// createReportDelivery 立即尝试一次飞书投递，并把结果写入投递记录。
// 失败不会回滚投递记录，后台 worker 会按退避策略继续重试。
func (m *governanceHandlers) createReportDelivery(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireReportAccess(w, r, string(domain.PermissionReportManage))
	if !ok {
		return
	}
	var body reportDeliveryRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	if strings.TrimSpace(body.ChannelID) == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "channelId is required", traceIDFrom(r.Context()))
		return
	}
	reportID := r.PathValue("reportId")
	delivery, err := m.store.CreateReportDelivery(
		r.Context(), orgID, reportID, body.ChannelID, claims.Subject, traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "REPORT_NOT_FOUND")
		return
	}

	report, err := m.store.GetReport(r.Context(), orgID, reportID)
	if err != nil {
		m.writeStoreError(w, r, err, "REPORT_NOT_FOUND")
		return
	}
	channel, err := m.findReportChannel(r, orgID, body.ChannelID)
	if err != nil {
		m.writeStoreError(w, r, err, "CHANNEL_NOT_FOUND")
		return
	}
	claimed, err := m.store.ClaimReportDelivery(r.Context(), orgID, delivery.ID, time.Now().UTC())
	if err != nil {
		m.writeStoreError(w, r, err, "REPORT_NOT_FOUND")
		return
	}
	if claimed {
		sendCtx, cancel := contextWithTimeout(r, 10*time.Second)
		defer cancel()
		sendErr := m.feishuClient.SendReportCard(sendCtx, channel.TargetURL, channel.Secret, feishuCard(report))
		status := domain.ReportDeliverySent
		message := ""
		if sendErr != nil {
			status = domain.ReportDeliveryFailed
			message = truncateText(sendErr.Error(), 300)
		}
		if err := m.store.FinishReportDelivery(r.Context(), orgID, delivery.ID, status, message); err != nil {
			m.logger.Warn("finish report delivery failed", "delivery_id", delivery.ID, "err", err)
		}
	}
	deliveries, err := m.store.ListReportDeliveries(r.Context(), orgID, reportID)
	if err != nil {
		m.writeStoreError(w, r, err, "REPORT_NOT_FOUND")
		return
	}
	for _, item := range deliveries {
		if item.ID == delivery.ID {
			writeJSON(w, http.StatusCreated, item)
			return
		}
	}
	writeJSON(w, http.StatusCreated, delivery)
}

func (m *governanceHandlers) findReportChannel(r *http.Request, orgID, channelID string) (domain.ReportChannel, error) {
	channels, err := m.store.ListReportChannels(r.Context(), orgID)
	if err != nil {
		return domain.ReportChannel{}, err
	}
	for _, channel := range channels {
		if channel.ID == channelID {
			return channel, nil
		}
	}
	return domain.ReportChannel{}, fmt.Errorf("%w: 渠道不存在", store.ErrNotFound)
}

// feishuCard 把汇报指标压缩成飞书卡片正文。
func feishuCard(report domain.Report) feishu.Card {
	metrics := report.Metrics
	lines := []string{
		fmt.Sprintf("**周期**：%s", report.Period.Label),
		fmt.Sprintf("**区间赢单**：%d 个 · ¥%d", metrics.Sales.WonCount, metrics.Sales.WonAmountYuan),
		fmt.Sprintf("**进行中管道**：%d 个 · ¥%d", metrics.Sales.OpenCount, metrics.Sales.OpenAmountYuan),
	}
	if metrics.OrgMetricsVisible {
		lines = append(lines,
			fmt.Sprintf("**AI 成本**：¥%.2f", float64(metrics.Cost.AICostMicros)/1_000_000),
			fmt.Sprintf("**待审批**：%d 条 · 超时 %d 条", metrics.Approvals.Pending, metrics.Approvals.Overdue),
		)
	}
	if len(metrics.Risks) > 0 {
		lines = append(lines, fmt.Sprintf("**风险提醒**：%d 项待处理", len(metrics.Risks)))
	}
	return feishu.Card{
		Title:   report.Title,
		Summary: report.Summary,
		Lines:   lines,
		Footer:  "DEOS 汇报中心 · " + report.GeneratedAt.In(domain.ReportLocation()).Format("2006-01-02 15:04"),
	}
}

// contextWithTimeout 派生带超时的上下文，避免外部 Webhook 拖住请求。
func contextWithTimeout(r *http.Request, timeout time.Duration) (context.Context, context.CancelFunc) {
	return context.WithTimeout(r.Context(), timeout)
}

func truncateText(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	return strings.ToValidUTF8(value[:limit], "") + "…"
}
