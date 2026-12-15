package httpapi

import (
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/dailybrief"
)

func WithDailyBrief(st *dailybrief.Store, mailEnabled bool) Option {
	return func(h *Handlers) {
		h.dailyBriefStore = st
		h.dailyBriefMail = mailEnabled
	}
}

func (m *employeeHandlers) dailyBriefAccess(w http.ResponseWriter, r *http.Request) *auth.Claims {
	claims, ok := m.requireOrg(w, r, r.PathValue("orgId"))
	if !ok {
		return nil
	}
	if r.Method == http.MethodGet {
		if !m.requireEmployeeRead(w, r) {
			return nil
		}
	} else if !m.requireEmployeeWrite(w, r) {
		return nil
	}
	if m.dailyBriefStore == nil {
		writeError(w, http.StatusServiceUnavailable, "DAILY_BRIEF_UNAVAILABLE", "云端简报执行服务尚未配置", traceIDFrom(r.Context()))
		return nil
	}
	w.Header().Set("Cache-Control", "no-store")
	return claims
}

func (m *employeeHandlers) dailyBriefPlan(w http.ResponseWriter, r *http.Request) {
	claims := m.dailyBriefAccess(w, r)
	if claims == nil {
		return
	}
	if r.Method == http.MethodGet {
		plan, err := m.dailyBriefStore.GetPlan(r.Context(), claims.OrgID)
		if err != nil {
			m.writeStoreError(w, r, err, "DAILY_BRIEF_PLAN_NOT_FOUND")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"plan": plan})
		return
	}
	var input dailybrief.PlanInput
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST", "简报计划格式无效", traceIDFrom(r.Context()))
		return
	}
	plan, err := dailybrief.NormalizePlan(input, time.Now())
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "INVALID_DAILY_BRIEF_PLAN", err.Error(), traceIDFrom(r.Context()))
		return
	}
	if plan.Recipient != "" && !m.dailyBriefMail {
		writeError(w, http.StatusUnprocessableEntity, "BRIEF_MAIL_UNAVAILABLE", "邮件投递尚未配置，请清除收件邮箱并保存", traceIDFrom(r.Context()))
		return
	}
	saved, err := m.dailyBriefStore.SavePlan(r.Context(), claims.OrgID, claims.Subject, traceIDFrom(r.Context()), plan)
	if err != nil {
		m.writeStoreError(w, r, err, "DAILY_BRIEF_PLAN_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"plan": saved})
}

func (m *employeeHandlers) dailyBriefRuns(w http.ResponseWriter, r *http.Request) {
	claims := m.dailyBriefAccess(w, r)
	if claims == nil {
		return
	}
	if r.Method == http.MethodGet {
		runs, err := m.dailyBriefStore.ListRuns(r.Context(), claims.OrgID)
		if err != nil {
			m.writeStoreError(w, r, err, "DAILY_BRIEF_RUN_NOT_FOUND")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": runs})
		return
	}
	clientKey := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if utf8.RuneCountInString(clientKey) > 128 || strings.ContainsRune(clientKey, '\x00') {
		writeError(w, http.StatusBadRequest, "BAD_REQUEST", "Idempotency-Key 最多 128 个字符", traceIDFrom(r.Context()))
		return
	}
	run, err := m.dailyBriefStore.EnqueueManual(r.Context(), claims.OrgID, claims.Subject, traceIDFrom(r.Context()), clientKey)
	switch {
	case errors.Is(err, dailybrief.ErrPlanRequired):
		writeError(w, http.StatusConflict, "DAILY_BRIEF_PLAN_REQUIRED", err.Error(), traceIDFrom(r.Context()))
	case errors.Is(err, dailybrief.ErrQueueFull):
		writeError(w, http.StatusTooManyRequests, "DAILY_BRIEF_QUEUE_FULL", err.Error(), traceIDFrom(r.Context()))
	case err != nil:
		m.writeStoreError(w, r, err, "DAILY_BRIEF_RUN_NOT_FOUND")
	default:
		writeJSON(w, http.StatusAccepted, run)
	}
}
