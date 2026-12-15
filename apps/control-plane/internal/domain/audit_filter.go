package domain

import (
	"strings"
	"time"
)

// AuditFilter 是审计列表的筛选条件。
// 过滤字段均为精确匹配；时间区间为左闭右开 [From, To)，按 created_at 判断。
type AuditFilter struct {
	Limit        int
	Offset       int
	Action       string
	ResourceType string
	ActorID      string
	From         *time.Time
	To           *time.Time
}

// NormalizeAuditFilter 收敛分页与过滤参数，避免存储层重复校验。
func NormalizeAuditFilter(filter AuditFilter) AuditFilter {
	filter.Action = strings.TrimSpace(filter.Action)
	filter.ResourceType = strings.TrimSpace(filter.ResourceType)
	filter.ActorID = strings.TrimSpace(filter.ActorID)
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

// HasTimeRange 判断是否配置了时间区间，便于存储层短路。
func (f AuditFilter) HasTimeRange() bool {
	return f.From != nil || f.To != nil
}
