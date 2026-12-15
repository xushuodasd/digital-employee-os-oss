package domain

import (
	"fmt"
	"strings"
	"time"
)

// M10.6 汇报生产：把经营看板的聚合口径固化为可定时生成、可导出、可分发的经营汇报。
// 周报/月报按 Asia/Shanghai 自然周期取上一个完整周期，手动汇报使用调用方指定的日期区间。
const (
	ReportKindWeekly  = "weekly"
	ReportKindMonthly = "monthly"
	ReportKindManual  = "manual"

	ReportStatusReady  = "ready"
	ReportStatusFailed = "failed"

	ReportChannelFeishu = "feishu_webhook"

	ReportDeliveryPending = "pending"
	ReportDeliverySent    = "sent"
	ReportDeliveryFailed  = "failed"

	ReportSectionKPI        = "kpi"
	ReportSectionSales      = "sales"
	ReportSectionCost       = "cost"
	ReportSectionApprovals  = "approvals"
	ReportSectionActivity   = "activity"
	ReportSectionRisks      = "risks"
	ReportSectionConclusion = "conclusion"

	// ReportMaxAttempts 是单条投递的最大尝试次数，超过后不再重试，等待人工重发。
	ReportMaxAttempts = 3
)

// ReportPeriod 描述汇报覆盖的时间区间。Start/End 使用 UTC 存储，按上海时区自然日计算。
type ReportPeriod struct {
	Kind  string    `json:"kind"`
	Label string    `json:"label"`
	Start time.Time `json:"start"`
	End   time.Time `json:"end"`
}

// ReportRow 是汇报中的一个指标行。
type ReportRow struct {
	Label string `json:"label"`
	Value string `json:"value"`
	Note  string `json:"note,omitempty"`
}

// ReportSection 是汇报中的一个板块。
type ReportSection struct {
	Key   string      `json:"key"`
	Title string      `json:"title"`
	Rows  []ReportRow `json:"rows"`
}

// ReportContent 是生成后的结构化汇报正文。
type ReportContent struct {
	Sections    []ReportSection `json:"sections"`
	Conclusions []string        `json:"conclusions"`
}

// ReportTemplate 是租户可编排的汇报模板。
// Kind 为 weekly/monthly/manual 时只作用于对应汇报，all 表示通用模板。
type ReportTemplate struct {
	ID        string    `json:"id"`
	OrgID     string    `json:"orgId"`
	Name      string    `json:"name"`
	Kind      string    `json:"kind"`
	Sections  []string  `json:"sections"`
	IsDefault bool      `json:"isDefault"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// ReportTemplateInput 是模板创建/更新入参。
type ReportTemplateInput struct {
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	Sections  []string `json:"sections"`
	IsDefault bool     `json:"isDefault"`
}

// Report 是一份已生成的经营汇报。
type Report struct {
	ID          string           `json:"id"`
	OrgID       string           `json:"orgId"`
	Kind        string           `json:"kind"`
	Title       string           `json:"title"`
	Status      string           `json:"status"`
	TemplateID  string           `json:"templateId,omitempty"`
	Period      ReportPeriod     `json:"period"`
	Summary     string           `json:"summary"`
	Metrics     Dashboard        `json:"metrics"`
	Content     ReportContent    `json:"content"`
	CreatedBy   string           `json:"createdBy,omitempty"`
	GeneratedAt time.Time        `json:"generatedAt"`
	Error       string           `json:"error,omitempty"`
	CreatedAt   time.Time        `json:"createdAt"`
	UpdatedAt   time.Time        `json:"updatedAt"`
	Deliveries  []ReportDelivery `json:"deliveries,omitempty"`
}

// ReportList 是汇报列表结果。
type ReportList struct {
	Items []Report `json:"items"`
	Total int      `json:"total"`
}

// ReportFilter 是汇报列表筛选条件。
type ReportFilter struct {
	Kind   string
	Limit  int
	Offset int
}

// ReportCreate 是生成汇报的入参。
// From/To 仅手动汇报使用，格式 YYYY-MM-DD，按上海时区自然日解释。
type ReportCreate struct {
	Kind       string `json:"kind"`
	From       string `json:"from"`
	To         string `json:"to"`
	TemplateID string `json:"templateId"`
	Title      string `json:"title"`
}

// ReportChannel 是汇报分发渠道。当前只支持飞书群自定义机器人 Webhook。
type ReportChannel struct {
	ID             string     `json:"id"`
	OrgID          string     `json:"orgId"`
	Name           string     `json:"name"`
	Type           string     `json:"type"`
	TargetURL      string     `json:"targetUrl"`
	HasSecret      bool       `json:"hasSecret"`
	Enabled        bool       `json:"enabled"`
	LastDeliveryAt *time.Time `json:"lastDeliveryAt,omitempty"`
	LastStatus     int        `json:"lastStatus,omitempty"`
	LastError      string     `json:"lastError,omitempty"`
	CreatedAt      time.Time  `json:"createdAt"`
	UpdatedAt      time.Time  `json:"updatedAt"`
	// Secret 仅在发送时由存储层回填，不通过 API 返回。
	Secret string `json:"-"`
}

// ReportChannelInput 是渠道创建/更新入参。更新时 Secret 为空表示保持原值。
type ReportChannelInput struct {
	Name      string `json:"name"`
	Type      string `json:"type"`
	TargetURL string `json:"targetUrl"`
	Secret    string `json:"secret"`
	Enabled   bool   `json:"enabled"`
}

// ReportDelivery 是一条汇报投递记录。
type ReportDelivery struct {
	ID            string     `json:"id"`
	OrgID         string     `json:"orgId"`
	ReportID      string     `json:"reportId"`
	ChannelID     string     `json:"channelId"`
	ChannelName   string     `json:"channelName"`
	Status        string     `json:"status"`
	Attempts      int        `json:"attempts"`
	NextAttemptAt *time.Time `json:"nextAttemptAt,omitempty"`
	LastError     string     `json:"lastError,omitempty"`
	SentAt        *time.Time `json:"sentAt,omitempty"`
	CreatedAt     time.Time  `json:"createdAt"`
}

// ReportDeliveryJob 是投递 worker 使用的一次投递快照。
type ReportDeliveryJob struct {
	Delivery ReportDelivery
	Channel  ReportChannel
	ReportID string
	Title    string
	Kind     string
	Summary  string
	Period   ReportPeriod
}

// ReportSchedule 是租户汇报设置。
type ReportSchedule struct {
	OrgID          string    `json:"orgId"`
	WeeklyEnabled  bool      `json:"weeklyEnabled"`
	MonthlyEnabled bool      `json:"monthlyEnabled"`
	Timezone       string    `json:"timezone"`
	UpdatedAt      time.Time `json:"updatedAt"`
}

var reportSectionOrder = []struct {
	Key   string
	Title string
}{
	{ReportSectionKPI, "核心指标"},
	{ReportSectionSales, "销售经营"},
	{ReportSectionCost, "AI 成本与员工"},
	{ReportSectionApprovals, "审批效率"},
	{ReportSectionActivity, "业务活动量"},
	{ReportSectionRisks, "风险提醒"},
	{ReportSectionConclusion, "结论与建议"},
}

var reportSectionTitles = func() map[string]string {
	result := make(map[string]string, len(reportSectionOrder))
	for _, section := range reportSectionOrder {
		result[section.Key] = section.Title
	}
	return result
}()

// ReportKindAllowed 判断汇报类型是否受支持。
func ReportKindAllowed(kind string) bool {
	return kind == ReportKindWeekly || kind == ReportKindMonthly || kind == ReportKindManual
}

// ReportTemplateKindAllowed 判断模板适用类型是否受支持。
func ReportTemplateKindAllowed(kind string) bool {
	return ReportKindAllowed(kind) || kind == "all"
}

// DefaultReportSections 返回默认模板包含的板块，顺序即渲染顺序。
func DefaultReportSections() []string {
	result := make([]string, 0, len(reportSectionOrder))
	for _, section := range reportSectionOrder {
		result = append(result, section.Key)
	}
	return result
}

// ReportSectionTitle 返回板块的中文标题。
func ReportSectionTitle(key string) string {
	if title, ok := reportSectionTitles[key]; ok {
		return title
	}
	return key
}

// NormalizeReportSections 校验并收敛板块顺序，去重后按产品定义的顺序返回。
func NormalizeReportSections(input []string) ([]string, error) {
	if len(input) == 0 {
		return nil, fmt.Errorf("至少选择一个汇报板块")
	}
	selected := make(map[string]bool, len(input))
	for _, key := range input {
		key = strings.TrimSpace(key)
		if _, ok := reportSectionTitles[key]; !ok {
			return nil, fmt.Errorf("未知的汇报板块 %q", key)
		}
		selected[key] = true
	}
	result := make([]string, 0, len(selected))
	for _, section := range reportSectionOrder {
		if selected[section.Key] {
			result = append(result, section.Key)
		}
	}
	return result, nil
}

// ReportLocation 返回汇报使用的固定时区。使用固定 +08:00 避免容器缺少 tzdata。
func ReportLocation() *time.Location {
	return time.FixedZone("Asia/Shanghai", 8*60*60)
}

// PreviousReportPeriod 计算上一个完整自然周/自然月。
func PreviousReportPeriod(kind string, now time.Time) (ReportPeriod, error) {
	loc := ReportLocation()
	local := now.In(loc)
	today := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, loc)
	switch kind {
	case ReportKindWeekly:
		offset := (int(local.Weekday()) + 6) % 7 // 周一为 0
		thisMonday := today.AddDate(0, 0, -offset)
		start := thisMonday.AddDate(0, 0, -7)
		end := thisMonday.Add(-time.Nanosecond)
		year, week := start.ISOWeek()
		return ReportPeriod{
			Kind:  kind,
			Label: fmt.Sprintf("%d 年第 %d 周（%s 至 %s）", year, week, start.Format("01-02"), end.Format("01-02")),
			Start: start.UTC(),
			End:   end.UTC(),
		}, nil
	case ReportKindMonthly:
		first := time.Date(local.Year(), local.Month(), 1, 0, 0, 0, 0, loc)
		start := first.AddDate(0, -1, 0)
		end := first.Add(-time.Nanosecond)
		return ReportPeriod{
			Kind:  kind,
			Label: fmt.Sprintf("%d 年 %d 月", start.Year(), int(start.Month())),
			Start: start.UTC(),
			End:   end.UTC(),
		}, nil
	default:
		return ReportPeriod{}, fmt.Errorf("不支持自动生成 %q 汇报", kind)
	}
}

// ManualReportPeriod 把 YYYY-MM-DD 的起止日期转换为上海时区自然日区间。
func ManualReportPeriod(from, to string) (ReportPeriod, error) {
	loc := ReportLocation()
	start, err := time.ParseInLocation("2006-01-02", strings.TrimSpace(from), loc)
	if err != nil {
		return ReportPeriod{}, fmt.Errorf("开始日期格式应为 YYYY-MM-DD")
	}
	endDate, err := time.ParseInLocation("2006-01-02", strings.TrimSpace(to), loc)
	if err != nil {
		return ReportPeriod{}, fmt.Errorf("结束日期格式应为 YYYY-MM-DD")
	}
	if endDate.Before(start) {
		return ReportPeriod{}, fmt.Errorf("结束日期不能早于开始日期")
	}
	end := endDate.AddDate(0, 0, 1).Add(-time.Nanosecond)
	if end.Sub(start) > 366*24*time.Hour {
		return ReportPeriod{}, fmt.Errorf("手动汇报区间不能超过 366 天")
	}
	return ReportPeriod{
		Kind:  ReportKindManual,
		Label: fmt.Sprintf("%s 至 %s", start.Format("2006-01-02"), endDate.Format("2006-01-02")),
		Start: start.UTC(),
		End:   end.UTC(),
	}, nil
}

// ReportTitle 生成汇报标题。
func ReportTitle(period ReportPeriod) string {
	loc := ReportLocation()
	switch period.Kind {
	case ReportKindWeekly:
		year, week := period.Start.In(loc).ISOWeek()
		return fmt.Sprintf("%d 年第 %d 周经营周报", year, week)
	case ReportKindMonthly:
		start := period.Start.In(loc)
		return fmt.Sprintf("%d 年 %d 月经营月报", start.Year(), int(start.Month()))
	default:
		return period.Label + "经营汇报"
	}
}

// BuildReportContent 按模板板块从看板指标生成结构化正文与摘要。
func BuildReportContent(period ReportPeriod, template ReportTemplate, dashboard Dashboard) (ReportContent, string) {
	content := ReportContent{Sections: make([]ReportSection, 0, len(template.Sections))}
	includeConclusion := false
	for _, key := range template.Sections {
		if key == ReportSectionConclusion {
			includeConclusion = true
			continue
		}
		section := ReportSection{Key: key, Title: ReportSectionTitle(key), Rows: []ReportRow{}}
		switch key {
		case ReportSectionKPI:
			section.Rows = reportKPIRows(dashboard)
		case ReportSectionSales:
			section.Rows = reportSalesRows(dashboard)
		case ReportSectionCost:
			if dashboard.OrgMetricsVisible {
				section.Rows = reportCostRows(dashboard)
			}
		case ReportSectionApprovals:
			if dashboard.OrgMetricsVisible {
				section.Rows = reportApprovalRows(dashboard)
			}
		case ReportSectionActivity:
			section.Rows = reportActivityRows(dashboard)
		case ReportSectionRisks:
			section.Rows = reportRiskRows(dashboard)
		}
		if len(section.Rows) == 0 {
			section.Rows = []ReportRow{{Label: "暂无数据", Value: "—"}}
		}
		content.Sections = append(content.Sections, section)
	}
	if includeConclusion {
		content.Conclusions = reportConclusions(dashboard)
	}
	summary := strings.Join(content.Conclusions, " ")
	if summary == "" {
		summary = fmt.Sprintf("%s经营数据已生成，销售管道、成本与审批情况见正文。", period.Label)
	}
	return content, summary
}

func reportKPIRows(d Dashboard) []ReportRow {
	rows := []ReportRow{
		{Label: "进行中管道", Value: formatReportYuan(d.Sales.OpenAmountYuan), Note: fmt.Sprintf("%d 个进行中商机", d.Sales.OpenCount)},
		{Label: "加权预测", Value: formatReportYuan(d.Sales.WeightedAmountYuan), Note: "按阶段概率折算"},
		{Label: "区间赢单", Value: formatReportYuan(d.Sales.WonAmountYuan), Note: fmt.Sprintf("%d 赢 / %d 输 · 赢单率 %s", d.Sales.WonCount, d.Sales.LostCount, formatReportPercent(d.Sales.WinRate))},
		{Label: "平均成交周期", Value: fmt.Sprintf("%.1f 天", d.Sales.AverageCycleDays), Note: "区间内关闭商机"},
	}
	if d.OrgMetricsVisible {
		rows = append(rows,
			ReportRow{Label: "AI 成本", Value: formatReportMicros(d.Cost.AICostMicros), Note: fmt.Sprintf("%d 次请求 · 毛利 %s", d.Cost.AIRequests, formatReportPercent(d.Cost.MarginPercent))},
			ReportRow{Label: "待审批", Value: fmt.Sprintf("%d 条", d.Approvals.Pending), Note: fmt.Sprintf("%d 条超时", d.Approvals.Overdue)},
		)
	}
	return rows
}

func reportSalesRows(d Dashboard) []ReportRow {
	rows := make([]ReportRow, 0, len(d.Sales.Funnel))
	for _, stage := range d.Sales.Funnel {
		rows = append(rows, ReportRow{
			Label: stage.Label,
			Value: formatReportYuan(stage.AmountYuan),
			Note:  fmt.Sprintf("%d 个 · 加权 %s", stage.Count, formatReportYuan(stage.WeightedAmountYuan)),
		})
	}
	return rows
}

func reportCostRows(d Dashboard) []ReportRow {
	return []ReportRow{
		{Label: "AI 成本", Value: formatReportMicros(d.Cost.AICostMicros), Note: fmt.Sprintf("%d 次请求", d.Cost.AIRequests)},
		{Label: "上游成本", Value: formatReportMicros(d.Cost.UpstreamCostMicros), Note: fmt.Sprintf("毛利 %s", formatReportPercent(d.Cost.MarginPercent))},
		{Label: "钱包可用", Value: formatReportMicros(d.Cost.WalletAvailableMicros), Note: fmt.Sprintf("余额 %s", formatReportMicros(d.Cost.WalletBalanceMicros))},
		{Label: "员工运行", Value: fmt.Sprintf("%d 次", d.Cost.EmployeeRuns), Note: fmt.Sprintf("成功率 %s · 成本 %s", formatReportPercent(d.Cost.EmployeeSuccessRate), formatReportMicros(d.Cost.EmployeeCostMicros))},
		{Label: "活跃员工", Value: fmt.Sprintf("%d / %d", d.Cost.ActiveEmployees, d.Cost.TotalEmployees), Note: "区间内运行 / 启用总数"},
	}
}

func reportApprovalRows(d Dashboard) []ReportRow {
	return []ReportRow{
		{Label: "待审批", Value: fmt.Sprintf("%d 条", d.Approvals.Pending), Note: fmt.Sprintf("%d 条超时", d.Approvals.Overdue)},
		{Label: "区间新建", Value: fmt.Sprintf("%d 条", d.Approvals.Created)},
		{Label: "区间决策", Value: fmt.Sprintf("%d 条", d.Approvals.Decided), Note: fmt.Sprintf("驳回 %d 条 · 驳回率 %s", d.Approvals.Rejected, formatReportPercent(d.Approvals.RejectionRate))},
		{Label: "平均处理时长", Value: formatReportMinutes(d.Approvals.AverageDecisionMinutes)},
	}
}

func reportActivityRows(d Dashboard) []ReportRow {
	rows := []ReportRow{
		{Label: "新增商机", Value: fmt.Sprintf("%d 个", d.Activity.NewOpportunities)},
		{Label: "跟进记录", Value: fmt.Sprintf("%d 条", d.Activity.FollowUps)},
		{Label: "阶段推进", Value: fmt.Sprintf("%d 次", d.Activity.StageAdvances)},
	}
	if d.Activity.BidVisible {
		rows = append(rows,
			ReportRow{Label: "标讯跟进中", Value: fmt.Sprintf("%d 条", d.Activity.BidFollowing), Note: fmt.Sprintf("区间跟进 %d 条 · 已忽略 %d 条", d.Activity.BidFollowedInRange, d.Activity.BidIgnored)},
		)
	}
	return rows
}

func reportRiskRows(d Dashboard) []ReportRow {
	if len(d.Risks) == 0 {
		return []ReportRow{{Label: "暂无风险", Value: "—", Note: "审批与跟进都在正常节奏内"}}
	}
	rows := make([]ReportRow, 0, len(d.Risks))
	for _, risk := range d.Risks {
		label := "跟进逾期"
		if risk.Kind == DashboardRiskApprovalOverdue {
			label = "审批超时"
		}
		rows = append(rows, ReportRow{
			Label: label + " · " + risk.Title,
			Value: reportSeverityLabel(risk.Severity),
			Note:  risk.Detail,
		})
	}
	return rows
}

func reportConclusions(d Dashboard) []string {
	conclusions := []string{
		fmt.Sprintf("本期新增商机 %d 个，赢单 %d 个、金额 %s；当前进行中管道 %s，加权预测 %s。",
			d.Activity.NewOpportunities, d.Sales.WonCount, formatReportYuan(d.Sales.WonAmountYuan),
			formatReportYuan(d.Sales.OpenAmountYuan), formatReportYuan(d.Sales.WeightedAmountYuan)),
	}
	if d.OrgMetricsVisible {
		conclusions = append(conclusions, fmt.Sprintf(
			"AI 成本 %s，钱包可用 %s；数字员工运行 %d 次，成功率 %s。",
			formatReportMicros(d.Cost.AICostMicros), formatReportMicros(d.Cost.WalletAvailableMicros),
			d.Cost.EmployeeRuns, formatReportPercent(d.Cost.EmployeeSuccessRate),
		))
		conclusions = append(conclusions, fmt.Sprintf(
			"审批区间决策 %d 条，平均处理 %s；当前待审批 %d 条，其中超时 %d 条。",
			d.Approvals.Decided, formatReportMinutes(d.Approvals.AverageDecisionMinutes),
			d.Approvals.Pending, d.Approvals.Overdue,
		))
	}
	if len(d.Risks) > 0 {
		conclusions = append(conclusions, fmt.Sprintf(
			"存在 %d 项待处理风险，建议优先处理超时审批与逾期跟进。", len(d.Risks),
		))
	} else {
		conclusions = append(conclusions, "本期无审批超时或跟进逾期风险。")
	}
	return conclusions
}

// RenderReportMarkdown 把汇报渲染为可导出的 Markdown 文本。
func RenderReportMarkdown(report Report) string {
	var builder strings.Builder
	builder.WriteString("# ")
	builder.WriteString(report.Title)
	builder.WriteString("\n\n")
	builder.WriteString(fmt.Sprintf("- 周期：%s\n", report.Period.Label))
	builder.WriteString(fmt.Sprintf("- 数据范围：%s\n", ReportScopeLabel(report.Metrics.Scope)))
	builder.WriteString(fmt.Sprintf("- 生成时间：%s\n\n", report.GeneratedAt.In(ReportLocation()).Format("2006-01-02 15:04")))
	if report.Summary != "" {
		builder.WriteString("> ")
		builder.WriteString(report.Summary)
		builder.WriteString("\n\n")
	}
	for _, section := range report.Content.Sections {
		builder.WriteString("## ")
		builder.WriteString(section.Title)
		builder.WriteString("\n\n")
		builder.WriteString("| 指标 | 数值 | 说明 |\n| --- | --- | --- |\n")
		for _, row := range section.Rows {
			builder.WriteString("| ")
			builder.WriteString(escapeMarkdownCell(row.Label))
			builder.WriteString(" | ")
			builder.WriteString(escapeMarkdownCell(row.Value))
			builder.WriteString(" | ")
			builder.WriteString(escapeMarkdownCell(row.Note))
			builder.WriteString(" |\n")
		}
		builder.WriteString("\n")
	}
	if len(report.Content.Conclusions) > 0 {
		builder.WriteString("## 结论与建议\n\n")
		for _, conclusion := range report.Content.Conclusions {
			builder.WriteString("- ")
			builder.WriteString(conclusion)
			builder.WriteString("\n")
		}
		builder.WriteString("\n")
	}
	builder.WriteString("---\n\n由 DEOS 智能经营系统自动生成。\n")
	return builder.String()
}

// ReportScopeLabel 返回数据范围的中文说明。
func ReportScopeLabel(scope string) string {
	switch scope {
	case "self":
		return "仅本人"
	case "department":
		return "本部门"
	default:
		return "组织全部数据"
	}
}

func formatReportYuan(value int64) string {
	switch {
	case value >= 100_000_000:
		return fmt.Sprintf("¥%.2f 亿", float64(value)/100_000_000)
	case value >= 10_000:
		return fmt.Sprintf("¥%.1f 万", float64(value)/10_000)
	default:
		return fmt.Sprintf("¥%d", value)
	}
}

func formatReportMicros(value int64) string {
	return fmt.Sprintf("¥%.2f", float64(value)/1_000_000)
}

func formatReportPercent(value float64) string {
	return fmt.Sprintf("%.1f%%", value)
}

func formatReportMinutes(value int) string {
	if value <= 0 {
		return "—"
	}
	if value >= 60 {
		return fmt.Sprintf("%.1f 小时", float64(value)/60)
	}
	return fmt.Sprintf("%d 分钟", value)
}

func reportSeverityLabel(severity string) string {
	switch severity {
	case "high":
		return "高"
	case "medium":
		return "中"
	default:
		return "低"
	}
}

func escapeMarkdownCell(value string) string {
	value = strings.ReplaceAll(value, "|", "\\|")
	value = strings.ReplaceAll(value, "\n", " ")
	return value
}
