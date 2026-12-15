package httpapi

import (
	"encoding/json"
	"net/http"

	"github.com/deos/control-plane/internal/store"
)

// recordAction 以「尽力而为」的方式写入动作审计：失败只记日志，
// 不影响业务请求的结果，避免审计抖动放大为可用性故障。
func (h *Handlers) recordAction(
	r *http.Request,
	orgID, actorID, action, resourceType, resourceID string,
	payload map[string]any,
) {
	var raw []byte
	if payload != nil {
		if encoded, err := json.Marshal(payload); err == nil {
			raw = encoded
		}
	}
	err := h.store.AppendAudit(r.Context(), store.AuditRecord{
		OrgID:        orgID,
		ActorID:      actorID,
		Action:       action,
		ResourceType: resourceType,
		ResourceID:   resourceID,
		TraceID:      traceIDFrom(r.Context()),
		IP:           clientIP(r),
		Payload:      raw,
	})
	if err != nil {
		h.logger.Error("append action audit failed",
			"action", action, "org_id", orgID, "trace_id", traceIDFrom(r.Context()), "err", err)
	}
}

// rejectRateLimited 统一处理超限：回 429 并记一条 *.rate_limited 审计，
// 便于安全侧追踪异常调用来源。
func (h *Handlers) rejectRateLimited(
	w http.ResponseWriter, r *http.Request,
	orgID, actorID, scope string,
	payload map[string]any,
) {
	h.recordAction(r, orgID, actorID, scope+".rate_limited", scope, "", payload)
	writeError(w, http.StatusTooManyRequests, "TOO_MANY_REQUESTS",
		"operation is too frequent, retry later", traceIDFrom(r.Context()))
}
