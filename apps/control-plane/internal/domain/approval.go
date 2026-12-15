package domain

import (
	"fmt"
	"strings"
	"time"
)

const (
	// ApprovalOverdueHours 是审批超时阈值：待审批超过该时长即标记超时。
	ApprovalOverdueHours = 24
	// ApprovalRemindCooldown 限制同一审批的催办频率，避免打扰审批人。
	ApprovalRemindCooldown = 30 * time.Minute
	// MaxApprovalBatch 是单次批量处理的审批数量上限。
	MaxApprovalBatch = 50
	// MaxApprovalCommentLength 是评论正文长度上限。
	MaxApprovalCommentLength = 2000
	// MaxApprovalTemplateApprovers 是模板可预置的审批人数量上限。
	MaxApprovalTemplateApprovers = 10
	// ApprovalKindNightRelease 是本地夜间值守演练的放行审批类型。
	ApprovalKindNightRelease = "order_night_release"
	// ApprovalSourceTypeNightShipment 标识本地夜间合成物流草稿来源。
	ApprovalSourceTypeNightShipment = "order_night_shipment"
)

// IsNightReleaseApprovalSource 判断创建请求是否属于本地夜间放行演练的确定来源。
//
// 同一组织、申请人、来源与规范化 JSON 载荷是重放判定的完整依据；载荷刻意
// 不参与来源键，因为复核后的载荷不同代表需要新的审批决定，必须新建审批单。
func IsNightReleaseApprovalSource(kind, sourceType, sourceID string) bool {
	return NormalizeApprovalKind(kind) == ApprovalKindNightRelease &&
		strings.TrimSpace(sourceType) == ApprovalSourceTypeNightShipment &&
		strings.TrimSpace(sourceID) != ""
}

// ApprovalComment 是审批单下的讨论留言，与审批意见分离。
type ApprovalComment struct {
	ID         int64     `json:"id"`
	AuthorID   string    `json:"authorId"`
	AuthorName string    `json:"authorName"`
	Body       string    `json:"body"`
	CreatedAt  time.Time `json:"createdAt"`
}

// ApprovalTemplate 是租户级审批模板，用于快速填充新建表单。
type ApprovalTemplate struct {
	ID            string    `json:"id"`
	Name          string    `json:"name"`
	Kind          string    `json:"kind"`
	Title         string    `json:"title"`
	Summary       string    `json:"summary"`
	Mode          string    `json:"mode"`
	Approvers     []string  `json:"approvers"`
	CreatedBy     string    `json:"createdBy"`
	CreatedByName string    `json:"createdByName"`
	CreatedAt     time.Time `json:"createdAt"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

// ApprovalTemplateInput 是创建模板的入参。
type ApprovalTemplateInput struct {
	Name      string
	Kind      string
	Title     string
	Summary   string
	Mode      string
	Approvers []string
}

// ApprovalFilter 是审批列表的筛选条件。
type ApprovalFilter struct {
	Status   string
	Kind     string
	Scope    string
	Query    string
	Limit    int
	Offset   int
	ViewerID string
}

// ApprovalList 是带分页信息的审批列表。
type ApprovalList struct {
	Items  []Approval `json:"items"`
	Total  int        `json:"total"`
	Limit  int        `json:"limit"`
	Offset int        `json:"offset"`
}

// ApprovalSummary 是审批中心的汇总指标。
type ApprovalSummary struct {
	Total                 int `json:"total"`
	Draft                 int `json:"draft"`
	Pending               int `json:"pending"`
	Approved              int `json:"approved"`
	Rejected              int `json:"rejected"`
	Cancelled             int `json:"cancelled"`
	Overdue               int `json:"overdue"`
	PendingMine           int `json:"pendingMine"`
	AveragePendingMinutes int `json:"averagePendingMinutes"`
	OldestPendingMinutes  int `json:"oldestPendingMinutes"`
	DecidedLast7Days      int `json:"decidedLast7Days"`
	OverdueThresholdHours int `json:"overdueThresholdHours"`
}

// NormalizeApprovalFilter 收敛筛选参数，避免在存储层重复校验。
func NormalizeApprovalFilter(filter ApprovalFilter) ApprovalFilter {
	filter.Status = strings.ToLower(strings.TrimSpace(filter.Status))
	filter.Kind = NormalizeApprovalKind(filter.Kind)
	filter.Scope = strings.ToLower(strings.TrimSpace(filter.Scope))
	filter.Query = strings.TrimSpace(filter.Query)
	if filter.Scope != "mine" && filter.Scope != "created" {
		filter.Scope = "all"
	}
	if filter.Limit <= 0 {
		filter.Limit = 50
	}
	if filter.Limit > 200 {
		filter.Limit = 200
	}
	if filter.Offset < 0 {
		filter.Offset = 0
	}
	return filter
}

// ValidateApprovalStatus 校验列表状态筛选值。
func ValidateApprovalStatus(status string) error {
	switch status {
	case "", "draft", "pending", "approved", "rejected", "cancelled":
		return nil
	default:
		return fmt.Errorf("status must be draft, pending, approved, rejected or cancelled")
	}
}

// ValidateApprovalTemplateInput 校验模板字段。
func ValidateApprovalTemplateInput(input ApprovalTemplateInput) error {
	name := strings.TrimSpace(input.Name)
	if name == "" || len([]rune(name)) > 100 {
		return fmt.Errorf("template name must be 1-100 characters")
	}
	kind := NormalizeApprovalKind(input.Kind)
	if kind == "" {
		kind = "general"
	}
	if err := ValidateApprovalPolicyInput(kind, false, 0); err != nil {
		return err
	}
	if len([]rune(strings.TrimSpace(input.Title))) > 200 {
		return fmt.Errorf("template title is too long")
	}
	if len([]rune(strings.TrimSpace(input.Summary))) > 2000 {
		return fmt.Errorf("template summary is too long")
	}
	if input.Mode != "" && input.Mode != "any" && input.Mode != "all" {
		return fmt.Errorf("mode must be any or all")
	}
	if len(input.Approvers) > MaxApprovalTemplateApprovers {
		return fmt.Errorf("template approvers must be at most %d", MaxApprovalTemplateApprovers)
	}
	return nil
}

// ApprovalWaitingMinutes 计算待审批已等待的分钟数。
func ApprovalWaitingMinutes(start, now time.Time) int {
	if start.IsZero() || !now.After(start) {
		return 0
	}
	return int(now.Sub(start).Minutes())
}

// ApprovalIsOverdue 判断待审批是否已超过超时阈值。
func ApprovalIsOverdue(start, now time.Time) bool {
	if start.IsZero() {
		return false
	}
	return now.Sub(start) >= time.Duration(ApprovalOverdueHours)*time.Hour
}

// ApprovalCanRemind 判断当前是否已过催办冷却期。
func ApprovalCanRemind(lastRemindedAt *time.Time, now time.Time) bool {
	if lastRemindedAt == nil {
		return true
	}
	return now.Sub(*lastRemindedAt) >= ApprovalRemindCooldown
}
