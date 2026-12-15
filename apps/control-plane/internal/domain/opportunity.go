package domain

import "time"

// OpportunityStages 是商机阶段的有序集合，用于漏斗与阶段校验。
var OpportunityStages = []string{"lead", "qualified", "proposal", "negotiation", "won", "lost"}

// OpportunityStageLabels 提供阶段的中文名，供统计与前端展示复用。
var OpportunityStageLabels = map[string]string{
	"lead":        "线索",
	"qualified":   "已确认",
	"proposal":    "方案",
	"negotiation": "谈判",
	"won":         "赢单",
	"lost":        "输单",
}

// IsOpportunityStage 校验阶段是否合法。
func IsOpportunityStage(stage string) bool {
	for _, candidate := range OpportunityStages {
		if candidate == stage {
			return true
		}
	}
	return false
}

type Opportunity struct {
	OrgID           string                `json:"-"`
	ID              string                `json:"id"`
	Title           string                `json:"title"`
	Customer        string                `json:"customer"`
	Region          string                `json:"region"`
	Stage           string                `json:"stage"`
	AmountYuan      int64                 `json:"amountYuan"`
	Probability     int                   `json:"probability"`
	OwnerID         string                `json:"ownerId,omitempty"`
	OwnerName       string                `json:"ownerName,omitempty"`
	SourceType      string                `json:"sourceType"`
	SourceID        string                `json:"sourceId,omitempty"`
	ExpectedCloseAt *time.Time            `json:"expectedCloseAt,omitempty"`
	NextActionAt    *time.Time            `json:"nextActionAt,omitempty"`
	Note            string                `json:"note,omitempty"`
	LostReason      string                `json:"lostReason,omitempty"`
	CreatedBy       string                `json:"createdBy,omitempty"`
	CreatedByName   string                `json:"createdByName,omitempty"`
	CreatedAt       time.Time             `json:"createdAt"`
	UpdatedAt       time.Time             `json:"updatedAt"`
	ClosedAt        *time.Time            `json:"closedAt,omitempty"`
	ActivityCount   int                   `json:"activityCount"`
	Activities      []OpportunityActivity `json:"activities,omitempty"`
}

type OpportunityActivity struct {
	ID            string    `json:"id"`
	OpportunityID string    `json:"opportunityId"`
	Kind          string    `json:"kind"`
	Content       string    `json:"content,omitempty"`
	FromStage     string    `json:"fromStage,omitempty"`
	ToStage       string    `json:"toStage,omitempty"`
	ActorID       string    `json:"actorId,omitempty"`
	ActorName     string    `json:"actorName,omitempty"`
	OccurredAt    time.Time `json:"occurredAt"`
	CreatedAt     time.Time `json:"createdAt"`
}

type OpportunityFilter struct {
	Stage   string
	OwnerID string
	Query   string
	Limit   int
	// Scope 来自成员数据范围：all / department / self。
	Scope      string
	ViewerID   string
	Department string
}

type OpportunityInput struct {
	Title           string
	Customer        string
	Region          string
	Stage           string
	AmountYuan      int64
	Probability     *int
	OwnerID         string
	SourceType      string
	SourceID        string
	ExpectedCloseAt *time.Time
	NextActionAt    *time.Time
	Note            string
}

// OpportunityUpdate 只允许修改描述性字段；阶段变化统一走 ChangeOpportunityStage，
// 以保证概率、关闭时间与活动时间线一致。
type OpportunityUpdate struct {
	Title           string
	Customer        string
	Region          string
	AmountYuan      int64
	Probability     *int
	OwnerID         string
	ExpectedCloseAt *time.Time
	NextActionAt    *time.Time
	Note            string
}

type OpportunityActivityInput struct {
	Kind         string
	Content      string
	OccurredAt   *time.Time
	NextActionAt *time.Time
}

type OpportunityFunnelStage struct {
	Stage              string `json:"stage"`
	Label              string `json:"label"`
	Count              int    `json:"count"`
	AmountYuan         int64  `json:"amountYuan"`
	WeightedAmountYuan int64  `json:"weightedAmountYuan"`
}

type OpportunityOwnerStat struct {
	OwnerID            string `json:"ownerId"`
	OwnerName          string `json:"ownerName"`
	OpenCount          int    `json:"openCount"`
	WonCount           int    `json:"wonCount"`
	LostCount          int    `json:"lostCount"`
	OpenAmountYuan     int64  `json:"openAmountYuan"`
	WonAmountYuan      int64  `json:"wonAmountYuan"`
	WeightedAmountYuan int64  `json:"weightedAmountYuan"`
}

type OpportunitySummary struct {
	TotalCount         int                      `json:"totalCount"`
	OpenCount          int                      `json:"openCount"`
	WonCount           int                      `json:"wonCount"`
	LostCount          int                      `json:"lostCount"`
	TotalAmountYuan    int64                    `json:"totalAmountYuan"`
	OpenAmountYuan     int64                    `json:"openAmountYuan"`
	WonAmountYuan      int64                    `json:"wonAmountYuan"`
	WeightedAmountYuan int64                    `json:"weightedAmountYuan"`
	WinRate            float64                  `json:"winRate"`
	AverageCycleDays   float64                  `json:"averageCycleDays"`
	Funnel             []OpportunityFunnelStage `json:"funnel"`
	ByOwner            []OpportunityOwnerStat   `json:"byOwner"`
}
