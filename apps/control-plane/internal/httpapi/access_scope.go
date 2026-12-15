package httpapi

import (
	"context"
	"net/http"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
)

// opportunityScope 把成员数据范围转换为商机查询条件。
func opportunityScope(claims *auth.Claims) domain.OpportunityFilter {
	scope := claims.DataScope
	if scope != "self" && scope != "department" {
		scope = "all"
	}
	return domain.OpportunityFilter{
		Scope:      scope,
		ViewerID:   claims.Subject,
		Department: claims.Department,
	}
}

// canAccessOpportunity 校验当前成员能否访问指定商机。
// all 表示租户内可见；department 要求负责人同部门；self 只允许负责人本人。
func (m *workspaceHandlers) canAccessOpportunity(
	ctx context.Context,
	claims *auth.Claims,
	orgID string,
	opportunity domain.Opportunity,
) bool {
	switch claims.DataScope {
	case "self":
		return opportunity.OwnerID == claims.Subject
	case "department":
		if claims.Department == "" || opportunity.OwnerID == "" {
			return false
		}
		if opportunity.OwnerID == claims.Subject {
			return true
		}
		owner, err := m.store.GetUser(ctx, orgID, opportunity.OwnerID)
		if err != nil {
			return false
		}
		return owner.Department == claims.Department
	default:
		return true
	}
}

func writeScopeDenied(w http.ResponseWriter, r *http.Request) {
	writeError(w, http.StatusForbidden, "FORBIDDEN", "opportunity is outside your data scope", traceIDFrom(r.Context()))
}
