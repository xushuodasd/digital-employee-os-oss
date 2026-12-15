package httpapi

import (
	"net/http"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

type opportunityCreateRequest struct {
	Title           string     `json:"title"`
	Customer        string     `json:"customer"`
	Region          string     `json:"region"`
	Stage           string     `json:"stage"`
	AmountYuan      int64      `json:"amountYuan"`
	Probability     *int       `json:"probability"`
	OwnerID         string     `json:"ownerId"`
	SourceType      string     `json:"sourceType"`
	SourceID        string     `json:"sourceId"`
	ExpectedCloseAt *time.Time `json:"expectedCloseAt"`
	NextActionAt    *time.Time `json:"nextActionAt"`
	Note            string     `json:"note"`
}

type opportunityUpdateRequest struct {
	Title           string     `json:"title"`
	Customer        string     `json:"customer"`
	Region          string     `json:"region"`
	AmountYuan      int64      `json:"amountYuan"`
	Probability     *int       `json:"probability"`
	OwnerID         string     `json:"ownerId"`
	ExpectedCloseAt *time.Time `json:"expectedCloseAt"`
	NextActionAt    *time.Time `json:"nextActionAt"`
	Note            string     `json:"note"`
}

type opportunityStageRequest struct {
	Stage      string `json:"stage"`
	Note       string `json:"note"`
	LostReason string `json:"lostReason"`
}

type opportunityActivityRequest struct {
	Kind         string     `json:"kind"`
	Content      string     `json:"content"`
	OccurredAt   *time.Time `json:"occurredAt"`
	NextActionAt *time.Time `json:"nextActionAt"`
}

func (m *appHandlers) listOpportunities(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}

	limit := parseIntDefault(r.URL.Query().Get("limit"), 0)
	if limit < 0 || limit > 500 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "limit must be between 0 and 500", traceIDFrom(r.Context()))
		return
	}
	filter := opportunityScope(claims)
	filter.Stage = strings.TrimSpace(r.URL.Query().Get("stage"))
	filter.OwnerID = strings.TrimSpace(r.URL.Query().Get("ownerId"))
	filter.Query = strings.TrimSpace(r.URL.Query().Get("query"))
	filter.Limit = limit
	if filter.Stage != "" && !domain.IsOpportunityStage(filter.Stage) {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid stage", traceIDFrom(r.Context()))
		return
	}

	items, err := m.store.ListOpportunities(r.Context(), orgID, filter)
	if err != nil {
		m.writeStoreError(w, r, err, "OPPORTUNITY_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

func (m *appHandlers) opportunitySummary(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}

	items, err := m.store.ListOpportunities(r.Context(), orgID, opportunityScope(claims))
	if err != nil {
		m.writeStoreError(w, r, err, "OPPORTUNITY_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, domain.SummarizeOpportunities(items))
}

func (m *appHandlers) getOpportunity(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}

	opportunity, err := m.store.GetOpportunity(r.Context(), orgID, r.PathValue("opportunityId"))
	if err != nil {
		m.writeStoreError(w, r, err, "OPPORTUNITY_NOT_FOUND")
		return
	}
	if !m.canAccessOpportunity(r.Context(), claims, orgID, opportunity) {
		writeScopeDenied(w, r)
		return
	}
	writeJSON(w, http.StatusOK, opportunity)
}

func (m *appHandlers) createOpportunity(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionOpportunityWrite)) {
		return
	}

	var req opportunityCreateRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}

	input := domain.OpportunityInput{
		Title:           strings.TrimSpace(req.Title),
		Customer:        strings.TrimSpace(req.Customer),
		Region:          strings.TrimSpace(req.Region),
		Stage:           strings.TrimSpace(req.Stage),
		AmountYuan:      req.AmountYuan,
		Probability:     req.Probability,
		OwnerID:         strings.TrimSpace(req.OwnerID),
		SourceType:      strings.TrimSpace(req.SourceType),
		SourceID:        strings.TrimSpace(req.SourceID),
		ExpectedCloseAt: req.ExpectedCloseAt,
		NextActionAt:    req.NextActionAt,
		Note:            strings.TrimSpace(req.Note),
	}
	if input.SourceType == "" {
		input.SourceType = "manual"
	}
	// 数据范围为本人/本部门时，禁止把商机指派给范围外成员。
	if claims.DataScope == "self" || claims.DataScope == "department" {
		if input.OwnerID != "" && input.OwnerID != claims.Subject {
			writeScopeDenied(w, r)
			return
		}
		if claims.DataScope == "department" && claims.Department == "" {
			writeScopeDenied(w, r)
			return
		}
		input.OwnerID = claims.Subject
	}

	// 从标讯转换时用标讯字段兜底，避免前端漏传导致商机信息不完整。
	if input.SourceType == "bid" {
		if input.SourceID == "" {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "sourceId is required for bid source", traceIDFrom(r.Context()))
			return
		}
		notice, err := m.store.GetBidNotice(r.Context(), input.SourceID)
		if err != nil {
			m.writeStoreError(w, r, err, "BID_NOT_FOUND")
			return
		}
		if input.Title == "" {
			input.Title = notice.Title
		}
		if input.Customer == "" {
			input.Customer = notice.Buyer
		}
		if input.Region == "" {
			input.Region = notice.Region
		}
		if input.AmountYuan == 0 && notice.BudgetYuan != nil {
			input.AmountYuan = *notice.BudgetYuan
		}
		if input.ExpectedCloseAt == nil && notice.DeadlineAt != nil {
			input.ExpectedCloseAt = notice.DeadlineAt
		}
		if input.Note == "" {
			input.Note = notice.Summary
		}
	}

	if code, message := validateOpportunityInput(input); code != "" {
		writeError(w, http.StatusBadRequest, code, message, traceIDFrom(r.Context()))
		return
	}
	if input.OwnerID != "" {
		if _, err := m.store.GetUser(r.Context(), orgID, input.OwnerID); err != nil {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "owner not found in tenant", traceIDFrom(r.Context()))
			return
		}
	}

	opportunity, err := m.store.CreateOpportunity(
		r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()), input,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "OPPORTUNITY_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusCreated, opportunity)
}

func (m *appHandlers) updateOpportunity(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionOpportunityWrite)) {
		return
	}

	current, err := m.store.GetOpportunity(r.Context(), orgID, r.PathValue("opportunityId"))
	if err != nil {
		m.writeStoreError(w, r, err, "OPPORTUNITY_NOT_FOUND")
		return
	}
	if !m.canAccessOpportunity(r.Context(), claims, orgID, current) {
		writeScopeDenied(w, r)
		return
	}

	var req opportunityUpdateRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	input := domain.OpportunityUpdate{
		Title:           strings.TrimSpace(req.Title),
		Customer:        strings.TrimSpace(req.Customer),
		Region:          strings.TrimSpace(req.Region),
		AmountYuan:      req.AmountYuan,
		Probability:     req.Probability,
		OwnerID:         strings.TrimSpace(req.OwnerID),
		ExpectedCloseAt: req.ExpectedCloseAt,
		NextActionAt:    req.NextActionAt,
		Note:            strings.TrimSpace(req.Note),
	}
	if input.Title == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "title is required", traceIDFrom(r.Context()))
		return
	}
	if len([]rune(input.Title)) > 200 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "title is too long", traceIDFrom(r.Context()))
		return
	}
	if input.AmountYuan < 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "amountYuan must be non-negative", traceIDFrom(r.Context()))
		return
	}
	if input.Probability != nil && (*input.Probability < 0 || *input.Probability > 100) {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "probability must be between 0 and 100", traceIDFrom(r.Context()))
		return
	}
	if len([]rune(input.Note)) > 2000 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "note is too long", traceIDFrom(r.Context()))
		return
	}
	if claims.DataScope == "self" || claims.DataScope == "department" {
		input.OwnerID = current.OwnerID
	}

	opportunity, err := m.store.UpdateOpportunity(
		r.Context(), orgID, r.PathValue("opportunityId"), claims.Subject, traceIDFrom(r.Context()), input,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "OPPORTUNITY_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, opportunity)
}

func (m *appHandlers) changeOpportunityStage(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionOpportunityWrite)) {
		return
	}

	current, err := m.store.GetOpportunity(r.Context(), orgID, r.PathValue("opportunityId"))
	if err != nil {
		m.writeStoreError(w, r, err, "OPPORTUNITY_NOT_FOUND")
		return
	}
	if !m.canAccessOpportunity(r.Context(), claims, orgID, current) {
		writeScopeDenied(w, r)
		return
	}

	var req opportunityStageRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	stage := strings.TrimSpace(req.Stage)
	if !domain.IsOpportunityStage(stage) {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid stage", traceIDFrom(r.Context()))
		return
	}
	note := strings.TrimSpace(req.Note)
	lostReason := strings.TrimSpace(req.LostReason)
	if len([]rune(note)) > 1000 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "note is too long", traceIDFrom(r.Context()))
		return
	}
	if stage == "lost" && lostReason == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "lostReason is required when stage is lost", traceIDFrom(r.Context()))
		return
	}
	if len([]rune(lostReason)) > 500 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "lostReason is too long", traceIDFrom(r.Context()))
		return
	}

	opportunity, err := m.store.ChangeOpportunityStage(
		r.Context(), orgID, r.PathValue("opportunityId"), claims.Subject, stage, note, lostReason,
		traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "OPPORTUNITY_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, opportunity)
}

func (m *appHandlers) addOpportunityActivity(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionOpportunityWrite)) {
		return
	}

	current, err := m.store.GetOpportunity(r.Context(), orgID, r.PathValue("opportunityId"))
	if err != nil {
		m.writeStoreError(w, r, err, "OPPORTUNITY_NOT_FOUND")
		return
	}
	if !m.canAccessOpportunity(r.Context(), claims, orgID, current) {
		writeScopeDenied(w, r)
		return
	}

	var req opportunityActivityRequest
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	req.Kind = strings.TrimSpace(req.Kind)
	req.Content = strings.TrimSpace(req.Content)
	switch req.Kind {
	case "note", "call", "visit", "meeting", "email":
	default:
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid activity kind", traceIDFrom(r.Context()))
		return
	}
	if req.Content == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "content is required", traceIDFrom(r.Context()))
		return
	}
	if len([]rune(req.Content)) > 1000 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "content is too long", traceIDFrom(r.Context()))
		return
	}

	opportunity, err := m.store.AddOpportunityActivity(
		r.Context(), orgID, r.PathValue("opportunityId"), claims.Subject, traceIDFrom(r.Context()),
		domain.OpportunityActivityInput{
			Kind:         req.Kind,
			Content:      req.Content,
			OccurredAt:   req.OccurredAt,
			NextActionAt: req.NextActionAt,
		},
	)
	if err != nil {
		m.writeStoreError(w, r, err, "OPPORTUNITY_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusCreated, opportunity)
}

func (m *appHandlers) deleteOpportunity(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionOpportunityWrite)) {
		return
	}

	current, err := m.store.GetOpportunity(r.Context(), orgID, r.PathValue("opportunityId"))
	if err != nil {
		m.writeStoreError(w, r, err, "OPPORTUNITY_NOT_FOUND")
		return
	}
	if !m.canAccessOpportunity(r.Context(), claims, orgID, current) {
		writeScopeDenied(w, r)
		return
	}

	if err := m.store.DeleteOpportunity(
		r.Context(), orgID, r.PathValue("opportunityId"), claims.Subject, traceIDFrom(r.Context()),
	); err != nil {
		m.writeStoreError(w, r, err, "OPPORTUNITY_NOT_FOUND")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func validateOpportunityInput(input domain.OpportunityInput) (string, string) {
	if input.Title == "" {
		return "VALIDATION_ERROR", "title is required"
	}
	if len([]rune(input.Title)) > 200 {
		return "VALIDATION_ERROR", "title is too long"
	}
	if input.Stage != "" && !domain.IsOpportunityStage(input.Stage) {
		return "VALIDATION_ERROR", "invalid stage"
	}
	if input.AmountYuan < 0 {
		return "VALIDATION_ERROR", "amountYuan must be non-negative"
	}
	if input.Probability != nil && (*input.Probability < 0 || *input.Probability > 100) {
		return "VALIDATION_ERROR", "probability must be between 0 and 100"
	}
	if input.SourceType != "manual" && input.SourceType != "bid" {
		return "VALIDATION_ERROR", "sourceType must be manual or bid"
	}
	if input.SourceType == "bid" && input.SourceID == "" {
		return "VALIDATION_ERROR", "sourceId is required for bid source"
	}
	if len([]rune(input.Note)) > 2000 {
		return "VALIDATION_ERROR", "note is too long"
	}
	return "", ""
}
