package httpapi

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
)

const (
	billingTopUpModeOperators    = "operators"
	billingTopUpModeTenantAdmins = "tenant_admins"
	billingTopUpModeDisabled     = "disabled"
)

// WithBillingTopUp configures the server-side gate for manual wallet top-ups.
// An empty mode keeps the safe operators default, so an omitted option never
// falls back to allowing every organization admin. Unknown modes are retained
// and rejected by the handler (fail closed).
func WithBillingTopUp(mode string, operatorIDs []string) Option {
	return func(h *Handlers) {
		mode = strings.ToLower(strings.TrimSpace(mode))
		if mode == "" {
			mode = billingTopUpModeOperators
		}
		h.billingTopUpMode = mode
		h.billingOperators = make(map[string]struct{}, len(operatorIDs))
		for _, operatorID := range operatorIDs {
			operatorID = strings.TrimSpace(operatorID)
			if operatorID == "" {
				continue
			}
			if parsed, err := uuid.Parse(operatorID); err == nil {
				operatorID = parsed.String()
			}
			h.billingOperators[operatorID] = struct{}{}
		}
	}
}

// allowBillingTopUp enforces the server-side top-up mode after the caller has
// passed organization and permission checks. Empty operator lists deny all
// operators, and unknown modes fail closed.
func (m *billingHandlers) allowBillingTopUp(w http.ResponseWriter, r *http.Request, subject string) bool {
	switch m.billingTopUpMode {
	case billingTopUpModeTenantAdmins:
		return true
	case billingTopUpModeDisabled:
		writeError(w, http.StatusForbidden, "TOPUP_DISABLED",
			"manual wallet top-ups are disabled by the server configuration", traceIDFrom(r.Context()))
		return false
	case billingTopUpModeOperators:
		if subject != "" {
			if _, ok := m.billingOperators[subject]; ok {
				return true
			}
		}
		writeError(w, http.StatusForbidden, "TOPUP_FORBIDDEN",
			"manual wallet top-ups are limited to configured billing operators", traceIDFrom(r.Context()))
		return false
	default:
		writeError(w, http.StatusForbidden, "TOPUP_FORBIDDEN",
			"manual wallet top-ups are not permitted by the server configuration", traceIDFrom(r.Context()))
		return false
	}
}

type reserveRequest struct {
	OrgID        string `json:"orgId"`
	UserID       string `json:"userId"`
	RequestID    string `json:"requestId"`
	Model        string `json:"model"`
	AppID        string `json:"appId"`
	AgentID      string `json:"agentId"`
	RunID        string `json:"runId"`
	Currency     string `json:"currency"`
	AmountMicros int64  `json:"amountMicros"`
}

type settleRequest struct {
	domain.QiyaoSettlement
	OrgID              string `json:"orgId"`
	RequestID          string `json:"requestId"`
	ActualMicros       int64  `json:"actualMicros"`
	PromptTokens       int    `json:"promptTokens"`
	CompletionTokens   int    `json:"completionTokens"`
	Upstream           string `json:"upstream"`
	UpstreamModel      string `json:"upstreamModel"`
	UpstreamRequestID  string `json:"upstreamRequestId"`
	UpstreamCostMicros int64  `json:"upstreamCostMicros"`
	UpstreamCostKnown  bool   `json:"upstreamCostKnown"`
}

var qiyaoPricingUnit = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)
var qiyaoCurrency = regexp.MustCompile(`^[A-Z]{3}$`)

func validateQiyaoSettlement(settlement domain.QiyaoSettlement) (*domain.QiyaoSettlement, error) {
	if settlement.Capability == "" && len(settlement.UsageUnits) == 0 && settlement.PricingRevision == 0 &&
		len(settlement.CustomerPrices) == 0 && settlement.RouteID == "" && settlement.UpstreamCurrency == "" &&
		settlement.UpstreamOriginalCostMicros == nil {
		return nil, nil
	}
	if !qiyaoPricingUnit.MatchString(settlement.Capability) || settlement.PricingRevision < 0 ||
		(settlement.RouteID != "" && !officialRequestID.MatchString(settlement.RouteID)) ||
		(settlement.UpstreamCurrency != "" && !qiyaoCurrency.MatchString(settlement.UpstreamCurrency)) ||
		(settlement.UpstreamOriginalCostMicros != nil &&
			(*settlement.UpstreamOriginalCostMicros < 0 || settlement.UpstreamCurrency == "")) ||
		len(settlement.UsageUnits) > 24 || len(settlement.CustomerPrices) > 24 {
		return nil, fmt.Errorf("invalid Qiyao settlement metadata")
	}
	for unit, number := range settlement.UsageUnits {
		quantity, err := number.Float64()
		if !qiyaoPricingUnit.MatchString(unit) || err != nil || quantity < 0 {
			return nil, fmt.Errorf("invalid Qiyao usage unit")
		}
	}
	seen := make(map[string]bool, len(settlement.CustomerPrices))
	for _, price := range settlement.CustomerPrices {
		if !qiyaoPricingUnit.MatchString(price.Unit) || price.PointsMicros < 0 || seen[price.Unit] {
			return nil, fmt.Errorf("invalid Qiyao unit price")
		}
		seen[price.Unit] = true
	}
	return &settlement, nil
}

type releaseRequest struct {
	OrgID     string `json:"orgId"`
	RequestID string `json:"requestId"`
}

type topUpRequest struct {
	AmountMicros int64 `json:"amountMicros"`
}

type budgetBody struct {
	Scope       string `json:"scope"`
	ScopeID     string `json:"scopeId"`
	LimitMicros int64  `json:"limitMicros"`
}

func (m *billingHandlers) requireInternalToken(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if m.internalToken == "" {
			writeError(w, http.StatusServiceUnavailable, "BILLING_DISABLED",
				"billing internal API is not configured", traceIDFrom(r.Context()))
			return
		}
		provided := r.Header.Get("X-Internal-Token")
		if subtle.ConstantTimeCompare([]byte(provided), []byte(m.internalToken)) != 1 {
			writeError(w, http.StatusUnauthorized, "UNAUTHORIZED",
				"invalid internal token", traceIDFrom(r.Context()))
			return
		}
		next(w, r)
	}
}

func (m *billingHandlers) reserveBilling(w http.ResponseWriter, r *http.Request) {
	var req reserveRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	req.OrgID = strings.TrimSpace(req.OrgID)
	req.RequestID = strings.TrimSpace(req.RequestID)
	req.Model = strings.TrimSpace(req.Model)
	if req.OrgID == "" || req.RequestID == "" || req.Model == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"orgId, requestId and model are required", traceIDFrom(r.Context()))
		return
	}
	if !m.checkPilotAdmission(w, r, req.OrgID, strings.TrimSpace(req.UserID)) {
		return
	}
	reservation, err := m.store.Reserve(r.Context(), domain.ReservationInput{
		OrgID:        req.OrgID,
		RequestID:    req.RequestID,
		Model:        req.Model,
		AppID:        strings.TrimSpace(req.AppID),
		AgentID:      strings.TrimSpace(req.AgentID),
		RunID:        strings.TrimSpace(req.RunID),
		Currency:     req.Currency,
		AmountMicros: req.AmountMicros,
	})
	if err != nil {
		m.writeStoreError(w, r, err, "RESERVATION_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, reservation)
}

func (m *billingHandlers) settleBilling(w http.ResponseWriter, r *http.Request) {
	var req settleRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	req.OrgID = strings.TrimSpace(req.OrgID)
	req.RequestID = strings.TrimSpace(req.RequestID)
	if req.OrgID == "" || req.RequestID == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"orgId and requestId are required", traceIDFrom(r.Context()))
		return
	}
	if req.PromptTokens < 0 || req.CompletionTokens < 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"token counts must be >= 0", traceIDFrom(r.Context()))
		return
	}
	if req.UpstreamCostMicros < 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"upstreamCostMicros must be >= 0", traceIDFrom(r.Context()))
		return
	}
	qiyaoSettlement, err := validateQiyaoSettlement(req.QiyaoSettlement)
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
		return
	}
	reservation, err := m.store.Settle(r.Context(), domain.SettlementInput{
		OrgID:              req.OrgID,
		RequestID:          req.RequestID,
		ActualMicros:       req.ActualMicros,
		PromptTokens:       req.PromptTokens,
		CompletionTokens:   req.CompletionTokens,
		Upstream:           strings.TrimSpace(req.Upstream),
		UpstreamModel:      strings.TrimSpace(req.UpstreamModel),
		UpstreamRequestID:  strings.TrimSpace(req.UpstreamRequestID),
		UpstreamCostMicros: req.UpstreamCostMicros,
		UpstreamCostKnown:  req.UpstreamCostKnown,
		QiyaoSettlement:    qiyaoSettlement,
	})
	if err != nil {
		m.writeStoreError(w, r, err, "RESERVATION_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, reservation)
}

func (m *billingHandlers) releaseBilling(w http.ResponseWriter, r *http.Request) {
	var req releaseRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	req.OrgID = strings.TrimSpace(req.OrgID)
	req.RequestID = strings.TrimSpace(req.RequestID)
	if req.OrgID == "" || req.RequestID == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"orgId and requestId are required", traceIDFrom(r.Context()))
		return
	}
	reservation, err := m.store.Release(r.Context(), req.OrgID, req.RequestID)
	if err != nil {
		m.writeStoreError(w, r, err, "RESERVATION_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, reservation)
}

func (m *billingHandlers) getWallet(w http.ResponseWriter, r *http.Request) {
	accountResponseHeaders(w)
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionBillingRead)) {
		return
	}
	wallet, err := m.store.GetWallet(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "WALLET_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, walletWithPoints(wallet))
}

func (m *billingHandlers) listLedger(w http.ResponseWriter, r *http.Request) {
	accountResponseHeaders(w)
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionBillingRead)) {
		return
	}
	limit := parseIntDefault(r.URL.Query().Get("limit"), 50)
	offset := parseIntDefault(r.URL.Query().Get("offset"), 0)
	if limit < 1 || limit > 200 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "limit must be between 1 and 200", traceIDFrom(r.Context()))
		return
	}
	if offset < 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "offset must be non-negative", traceIDFrom(r.Context()))
		return
	}
	entries, err := m.store.ListLedger(r.Context(), orgID, limit, offset)
	if err != nil {
		m.writeStoreError(w, r, err, "WALLET_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":  ledgerWithPoints(entries, m.canViewOfficialModelCosts(r)),
		"limit":  limit,
		"offset": offset,
	})
}

func (m *billingHandlers) topUp(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionBillingWrite)) {
		return
	}
	if m.pilotEnforced {
		m.writePilotError(w, r, store.ErrPilotWallet, "WALLET_NOT_FOUND")
		return
	}
	if !m.allowBillingTopUp(w, r, claims.Subject) {
		return
	}
	idempotencyKey := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if idempotencyKey == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "Idempotency-Key is required", traceIDFrom(r.Context()))
		return
	}
	var req topUpRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	if req.AmountMicros <= 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "amountMicros must be positive", traceIDFrom(r.Context()))
		return
	}

	digest := sha256.Sum256([]byte(fmt.Sprintf("amount=%d", req.AmountMicros)))
	wallet, replayed, err := m.store.TopUp(
		r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()),
		idempotencyKey, hex.EncodeToString(digest[:]), req.AmountMicros,
	)
	if err != nil {
		m.writePilotError(w, r, err, "WALLET_NOT_FOUND")
		return
	}
	if replayed {
		w.Header().Set("Idempotent-Replay", "true")
	}
	writeJSON(w, http.StatusOK, walletWithPoints(wallet))
}

func (m *billingHandlers) listBudgets(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionBillingRead)) {
		return
	}
	budgets, err := m.store.ListBudgets(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "WALLET_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": budgets})
}

func (m *billingHandlers) upsertBudget(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionBillingWrite)) {
		return
	}
	var body budgetBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	budget, err := m.store.UpsertBudget(r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()), domain.BudgetInput{
		Scope:       body.Scope,
		ScopeID:     body.ScopeID,
		LimitMicros: body.LimitMicros,
	})
	if err != nil {
		m.writeStoreError(w, r, err, "WALLET_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, budget)
}

func (m *billingHandlers) deleteBudget(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionBillingWrite)) {
		return
	}
	if err := m.store.DeleteBudget(
		r.Context(), orgID, r.PathValue("budgetId"), claims.Subject, traceIDFrom(r.Context()),
	); err != nil {
		m.writeStoreError(w, r, err, "BUDGET_NOT_FOUND")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *billingHandlers) billingSummary(w http.ResponseWriter, r *http.Request) {
	accountResponseHeaders(w)
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionBillingRead)) {
		return
	}
	days := parseIntDefault(r.URL.Query().Get("days"), 7)
	if days < 1 || days > 30 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "days must be between 1 and 30", traceIDFrom(r.Context()))
		return
	}
	summary, err := m.store.BillingSummary(r.Context(), orgID, days)
	if err != nil {
		m.writeStoreError(w, r, err, "WALLET_NOT_FOUND")
		return
	}
	summary.Alerts = domain.BillingAlerts(summary, m.marginAlertPercent)
	writeJSON(w, http.StatusOK, billingSummaryWithPoints(summary, m.canViewOfficialModelCosts(r)))
}

func (m *billingHandlers) billingReconciliation(w http.ResponseWriter, r *http.Request) {
	accountResponseHeaders(w)
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionBillingReconcile)) {
		return
	}
	from, to, err := parseBillingPeriod(r.URL.Query().Get("from"), r.URL.Query().Get("to"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
		return
	}
	items, err := m.store.UpstreamUsage(r.Context(), orgID, from, to, m.canViewOfficialModelCosts(r))
	if err != nil {
		m.writeStoreError(w, r, err, "WALLET_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"from":  from.UTC().Format(time.RFC3339),
		"to":    to.UTC().Format(time.RFC3339),
		"items": items,
	})
}

type reconciliationCheckRequest struct {
	From             string                 `json:"from"`
	To               string                 `json:"to"`
	TolerancePercent *float64               `json:"tolerancePercent"`
	Items            []domain.ProviderUsage `json:"items"`
}

func (m *billingHandlers) checkReconciliation(w http.ResponseWriter, r *http.Request) {
	accountResponseHeaders(w)
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionBillingReconcile)) {
		return
	}
	var body reconciliationCheckRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	from, to, err := parseBillingPeriod(body.From, body.To)
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
		return
	}
	tolerance := 1.0
	if body.TolerancePercent != nil {
		tolerance = *body.TolerancePercent
	}
	if tolerance < 0 || tolerance > 100 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			"tolerancePercent must be between 0 and 100", traceIDFrom(r.Context()))
		return
	}
	for _, item := range body.Items {
		if item.UpstreamCostMicros < 0 || item.Requests < 0 ||
			item.PromptTokens < 0 || item.CompletionTokens < 0 {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
				"provider usage values must be >= 0", traceIDFrom(r.Context()))
			return
		}
	}
	local, err := m.store.UpstreamUsage(r.Context(), orgID, from, to, m.canViewOfficialModelCosts(r))
	if err != nil {
		m.writeStoreError(w, r, err, "WALLET_NOT_FOUND")
		return
	}
	result := domain.BuildReconciliation(local, body.Items, from, to, tolerance)
	writeJSON(w, http.StatusOK, result)
}

func parseBillingPeriod(fromRaw, toRaw string) (time.Time, time.Time, error) {
	now := time.Now().UTC()
	from := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	to := now
	var err error
	if strings.TrimSpace(fromRaw) != "" {
		from, err = parseBillingTime(fromRaw)
		if err != nil {
			return time.Time{}, time.Time{}, fmt.Errorf("from must be RFC3339 or YYYY-MM-DD")
		}
	}
	if strings.TrimSpace(toRaw) != "" {
		to, err = parseBillingTime(toRaw)
		if err != nil {
			return time.Time{}, time.Time{}, fmt.Errorf("to must be RFC3339 or YYYY-MM-DD")
		}
	}
	if !from.Before(to) {
		return time.Time{}, time.Time{}, fmt.Errorf("from must be before to")
	}
	return from, to, nil
}

func parseBillingTime(raw string) (time.Time, error) {
	raw = strings.TrimSpace(raw)
	if value, err := time.Parse(time.RFC3339, raw); err == nil {
		return value, nil
	}
	value, err := time.Parse("2006-01-02", raw)
	if err != nil {
		return time.Time{}, err
	}
	return value, nil
}
