package httpapi

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
)

const pilotCodeBytes = 24

var ratePilotRedeem = rateRule{limit: 10, window: time.Minute}

func WithQiyaoPilot(enforce bool, operators []string) Option {
	return func(h *Handlers) {
		h.pilotEnforced = enforce
		h.pilotOperators = make(map[string]struct{}, len(operators))
		for _, operator := range operators {
			if parsed, err := uuid.Parse(operator); err == nil {
				h.pilotOperators[parsed.String()] = struct{}{}
			}
		}
	}
}

func (m *desktopHandlers) pilotBrowser(r *http.Request, claims *auth.Claims) bool {
	if claims == nil || claims.SessionID == "" || m.accountSessions == nil || !sameAccountOrigin(r) {
		return false
	}
	session, err := m.accountSessions.Browser(r.Context(), readAccountCookie(r, "browser"))
	return err == nil && session.ID == claims.SessionID && session.OrgID == claims.OrgID && session.UserID == claims.Subject
}

func (m *desktopHandlers) pilotOperator(r *http.Request, claims *auth.Claims) bool {
	if claims == nil {
		return false
	}
	_, allowed := m.pilotOperators[claims.Subject]
	return allowed && m.pilotBrowser(r, claims)
}

func (m *desktopHandlers) pilotTarget(w http.ResponseWriter, r *http.Request, operatorRequired, browserRequired bool) (store.PilotStore, *auth.Claims, bool) {
	org, err := uuid.Parse(r.PathValue("orgId"))
	if err != nil {
		writeError(w, http.StatusNotFound, "ORGANIZATION_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return nil, nil, false
	}
	orgID := org.String()
	r.SetPathValue("orgId", orgID)
	claims := claimsFrom(r.Context())
	operator := m.pilotOperator(r, claims)
	if operatorRequired && !operator {
		writeError(w, http.StatusForbidden, "PILOT_OPERATOR_REQUIRED", "pilot operator permission required", traceIDFrom(r.Context()))
		return nil, nil, false
	}
	if !operatorRequired && (!operator || browserRequired) {
		if _, ok := m.requireOrg(w, r, orgID); !ok {
			return nil, nil, false
		}
		if browserRequired && !m.pilotBrowser(r, claims) {
			writeError(w, http.StatusForbidden, "BROWSER_SESSION_REQUIRED", "browser session required", traceIDFrom(r.Context()))
			return nil, nil, false
		}
	}
	pilot, ok := m.store.(store.PilotStore)
	if !ok {
		writeError(w, http.StatusServiceUnavailable, "PILOT_UNAVAILABLE", "pilot service unavailable", traceIDFrom(r.Context()))
		return nil, nil, false
	}
	w.Header().Set("Cache-Control", "no-store")
	return pilot, claims, operator
}

func isPilotOrgAdmin(claims *auth.Claims, orgID string) bool {
	return claims.OrgID == orgID && auth.HasAnyRole(claims, "owner", "admin")
}

func (m *desktopHandlers) writePilotError(w http.ResponseWriter, r *http.Request, err error, missing string) {
	switch {
	case errors.Is(err, store.ErrPilotRequired):
		writeError(w, http.StatusForbidden, "PILOT_REQUIRED", "activate a Qiyao pilot invitation first", traceIDFrom(r.Context()))
	case errors.Is(err, store.ErrPilotExpired):
		writeError(w, http.StatusForbidden, "PILOT_EXPIRED", "the Qiyao pilot has expired", traceIDFrom(r.Context()))
	case errors.Is(err, store.ErrPilotWallet):
		writeError(w, http.StatusForbidden, "PILOT_WALLET_RESTRICTED", "pilot credits require approval", traceIDFrom(r.Context()))
	case errors.Is(err, store.ErrPilotSeatLimit):
		writeError(w, http.StatusConflict, "PILOT_SEAT_LIMIT", "the seat limit has been reached", traceIDFrom(r.Context()))
	case errors.Is(err, store.ErrPilotCreditLimit):
		writeError(w, http.StatusConflict, "PILOT_CREDIT_LIMIT", "the amount is outside the pilot credit limits", traceIDFrom(r.Context()))
	case errors.Is(err, store.ErrPilotCreditPending):
		writeError(w, http.StatusConflict, "PILOT_CREDIT_PENDING", "the organization has a pending credit request", traceIDFrom(r.Context()))
	case errors.Is(err, store.ErrPilotCreditNotNeeded):
		writeError(w, http.StatusConflict, "PILOT_CREDIT_NOT_NEEDED", "additional credit requires insufficient wallet balance", traceIDFrom(r.Context()))
	default:
		m.writeStoreError(w, r, err, missing)
	}
}

func (m *desktopHandlers) checkPilotAdmission(w http.ResponseWriter, r *http.Request, orgID, userID string) bool {
	pilot, ok := m.store.(store.PilotStore)
	if !ok {
		if m.pilotEnforced {
			writeError(w, http.StatusServiceUnavailable, "PILOT_UNAVAILABLE", "pilot service unavailable", traceIDFrom(r.Context()))
		}
		return !m.pilotEnforced
	}
	if err := pilot.CheckPilotAdmission(r.Context(), orgID, userID, m.pilotEnforced); err != nil {
		m.writePilotError(w, r, err, "PILOT_NOT_FOUND")
		return false
	}
	return true
}

func (m *desktopHandlers) getPilotStatus(w http.ResponseWriter, r *http.Request) {
	pilot, claims, operator := m.pilotTarget(w, r, false, false)
	if pilot == nil {
		return
	}
	orgID := r.PathValue("orgId")
	status, err := pilot.PilotStatus(r.Context(), orgID, claims.Subject, isPilotOrgAdmin(claims, orgID))
	if err != nil {
		m.writePilotError(w, r, err, "PILOT_NOT_FOUND")
		return
	}
	status.Enforced, status.CanOperate = m.pilotEnforced, operator
	status.CanViewCreditRequests = status.CanViewCreditRequests || operator
	writeJSON(w, http.StatusOK, pilotStatusWithPoints(status))
}

func (m *desktopHandlers) listPilotInvites(w http.ResponseWriter, r *http.Request) {
	pilot, _, _ := m.pilotTarget(w, r, true, true)
	if pilot == nil {
		return
	}
	items, err := pilot.ListPilotInvites(r.Context(), r.PathValue("orgId"))
	if err != nil {
		m.writePilotError(w, r, err, "PILOT_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (m *desktopHandlers) createPilotInvite(w http.ResponseWriter, r *http.Request) {
	pilot, claims, _ := m.pilotTarget(w, r, true, true)
	if pilot == nil {
		return
	}
	var body struct {
		UserID      string `json:"userId"`
		Tier        string `json:"tier"`
		GrantPoints *int64 `json:"grantPoints"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "expected invitation account and tier", traceIDFrom(r.Context()))
		return
	}
	userID, idErr := uuid.Parse(body.UserID)
	policy, validTier := domain.PilotTierPolicy(body.Tier)
	if idErr != nil || !validTier {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "userId must be a UUID and tier must be trial, personal or team", traceIDFrom(r.Context()))
		return
	}
	grantPoints := policy.InitialMicros / domain.QiyaoMicrosPerPoint
	if body.GrantPoints != nil {
		grantPoints = *body.GrantPoints
		if grantPoints < 1 || grantPoints > domain.MaxQiyaoGrantPoints {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "grantPoints is outside the supported range", traceIDFrom(r.Context()))
			return
		}
	}
	raw := make([]byte, pilotCodeBytes)
	if _, err := rand.Read(raw); err != nil {
		m.writeStoreError(w, r, err, "PILOT_INVITE_NOT_FOUND")
		return
	}
	digest := sha256.Sum256(raw)
	invite, err := pilot.CreatePilotInvite(r.Context(), r.PathValue("orgId"), claims.Subject, userID.String(), body.Tier, traceIDFrom(r.Context()), digest[:], grantPoints)
	if err != nil {
		m.writePilotError(w, r, err, "PILOT_ACCOUNT_NOT_FOUND")
		return
	}
	invite.Code = base64.RawURLEncoding.EncodeToString(raw)
	writeJSON(w, http.StatusCreated, invite)
}

func (m *desktopHandlers) revokePilotInvite(w http.ResponseWriter, r *http.Request) {
	pilot, claims, _ := m.pilotTarget(w, r, true, true)
	if pilot == nil {
		return
	}
	invite, err := uuid.Parse(r.PathValue("inviteId"))
	if err != nil {
		writeError(w, http.StatusNotFound, "PILOT_INVITE_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	if err := pilot.RevokePilotInvite(r.Context(), r.PathValue("orgId"), claims.Subject, invite.String(), traceIDFrom(r.Context())); err != nil {
		m.writePilotError(w, r, err, "PILOT_INVITE_NOT_FOUND")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *desktopHandlers) redeemPilotInvite(w http.ResponseWriter, r *http.Request) {
	pilot, claims, operator := m.pilotTarget(w, r, false, true)
	if pilot == nil {
		return
	}
	if !m.allowRate(claims.OrgID, claims.Subject, "qiyao.pilot.redeem", ratePilotRedeem) {
		w.Header().Set("Retry-After", "60")
		writeError(w, http.StatusTooManyRequests, "RATE_LIMITED", "too many invitation attempts", traceIDFrom(r.Context()))
		return
	}
	var body struct {
		Code string `json:"code"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "expected invitation code", traceIDFrom(r.Context()))
		return
	}
	raw, err := base64.RawURLEncoding.Strict().DecodeString(strings.TrimSpace(body.Code))
	if err != nil || len(raw) != pilotCodeBytes {
		writeError(w, http.StatusNotFound, "PILOT_INVITE_NOT_FOUND", "invitation unavailable", traceIDFrom(r.Context()))
		return
	}
	digest := sha256.Sum256(raw)
	status, err := pilot.RedeemPilotInvite(r.Context(), claims.OrgID, claims.Subject, traceIDFrom(r.Context()), digest[:], isPilotOrgAdmin(claims, claims.OrgID))
	if err != nil {
		m.writePilotError(w, r, err, "PILOT_INVITE_NOT_FOUND")
		return
	}
	status.Enforced, status.CanOperate = m.pilotEnforced, operator
	status.CanViewCreditRequests = status.CanViewCreditRequests || operator
	writeJSON(w, http.StatusOK, pilotStatusWithPoints(status))
}

func (m *desktopHandlers) listPilotCreditRequests(w http.ResponseWriter, r *http.Request) {
	pilot, claims, operator := m.pilotTarget(w, r, false, false)
	if pilot == nil {
		return
	}
	orgID := r.PathValue("orgId")
	items, err := pilot.PilotCreditRequests(r.Context(), orgID, claims.Subject, isPilotOrgAdmin(claims, orgID), operator)
	if err != nil {
		m.writePilotError(w, r, err, "PILOT_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (m *desktopHandlers) createPilotCreditRequest(w http.ResponseWriter, r *http.Request) {
	pilot, claims, _ := m.pilotTarget(w, r, false, true)
	if pilot == nil {
		return
	}
	var body struct {
		AmountMicros int64  `json:"amountMicros"`
		Reason       string `json:"reason"`
	}
	key := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if err := decodeJSON(w, r, &body); err != nil || key == "" || len(key) > 128 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "expected amountMicros, reason and Idempotency-Key", traceIDFrom(r.Context()))
		return
	}
	body.Reason = strings.TrimSpace(body.Reason)
	if body.AmountMicros <= 0 || body.Reason == "" || utf8.RuneCountInString(body.Reason) > 500 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "amountMicros must be positive and reason must be 1–500 characters", traceIDFrom(r.Context()))
		return
	}
	item, replayed, err := pilot.CreatePilotCreditRequest(r.Context(), claims.OrgID, claims.Subject, key, body.Reason, traceIDFrom(r.Context()), body.AmountMicros, isPilotOrgAdmin(claims, claims.OrgID))
	if err != nil {
		m.writePilotError(w, r, err, "PILOT_NOT_FOUND")
		return
	}
	if replayed {
		w.Header().Set("Idempotent-Replay", "true")
		writeJSON(w, http.StatusOK, item)
		return
	}
	writeJSON(w, http.StatusCreated, item)
}

func (m *desktopHandlers) decidePilotCreditRequest(w http.ResponseWriter, r *http.Request) {
	pilot, claims, _ := m.pilotTarget(w, r, true, true)
	if pilot == nil {
		return
	}
	requestID, err := uuid.Parse(r.PathValue("requestId"))
	if err != nil {
		writeError(w, http.StatusNotFound, "PILOT_CREDIT_REQUEST_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	var body domain.PilotCreditDecision
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid decision body", traceIDFrom(r.Context()))
		return
	}
	body.Reason = strings.TrimSpace(body.Reason)
	if (body.Decision != "approve" && body.Decision != "reject") || utf8.RuneCountInString(body.Reason) > 500 ||
		(body.Decision == "reject" && (body.Reason == "" || body.AmountMicros != nil)) || (body.AmountMicros != nil && *body.AmountMicros <= 0) {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "expected approve with optional amount, or reject with a reason", traceIDFrom(r.Context()))
		return
	}
	item, err := pilot.DecidePilotCreditRequest(r.Context(), r.PathValue("orgId"), claims.Subject, requestID.String(), traceIDFrom(r.Context()), body)
	if err != nil {
		m.writePilotError(w, r, err, "PILOT_CREDIT_REQUEST_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, item)
}
