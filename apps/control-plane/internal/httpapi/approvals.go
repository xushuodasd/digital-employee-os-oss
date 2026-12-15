package httpapi

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
)

type createApprovalBody struct {
	Kind       string         `json:"kind"`
	Title      string         `json:"title"`
	Summary    string         `json:"summary"`
	Mode       string         `json:"mode"`
	SourceType string         `json:"sourceType"`
	SourceID   string         `json:"sourceId"`
	Payload    map[string]any `json:"payload"`
	Approvers  []string       `json:"approvers"`
	Submit     bool           `json:"submit"`
}

type approvalDecisionBody struct {
	Comment string `json:"comment"`
}

type approvalTemplateBody struct {
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	Title     string   `json:"title"`
	Summary   string   `json:"summary"`
	Mode      string   `json:"mode"`
	Approvers []string `json:"approvers"`
}

type approvalAddApproverBody struct {
	ApproverID string `json:"approverId"`
	Comment    string `json:"comment"`
}

type approvalTransferBody struct {
	ToUserID string `json:"toUserId"`
	Comment  string `json:"comment"`
}

type approvalCommentBody struct {
	Body string `json:"body"`
}

type approvalBatchBody struct {
	IDs     []string `json:"ids"`
	Action  string   `json:"action"`
	Comment string   `json:"comment"`
}

type approvalBatchItem struct {
	ID       string           `json:"id"`
	OK       bool             `json:"ok"`
	Approval *domain.Approval `json:"approval,omitempty"`
	Code     string           `json:"code,omitempty"`
	Message  string           `json:"message,omitempty"`
}

type approvalBatchResponse struct {
	Action    string              `json:"action"`
	Succeeded int                 `json:"succeeded"`
	Failed    int                 `json:"failed"`
	Results   []approvalBatchItem `json:"results"`
}

func (m *governanceHandlers) listMembers(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	users, err := m.store.ListUsers(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": users})
}

func (m *governanceHandlers) listApprovals(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	limit := parseIntDefault(r.URL.Query().Get("limit"), 50)
	if limit < 1 || limit > 200 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "limit must be between 1 and 200", traceIDFrom(r.Context()))
		return
	}
	offset := parseIntDefault(r.URL.Query().Get("offset"), 0)
	if offset < 0 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "offset must be zero or positive", traceIDFrom(r.Context()))
		return
	}
	status := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("status")))
	if err := domain.ValidateApprovalStatus(status); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
		return
	}
	kind := domain.NormalizeApprovalKind(r.URL.Query().Get("kind"))
	if kind != "" {
		if err := domain.ValidateApprovalPolicyInput(kind, false, 0); err != nil {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
			return
		}
	}

	result, err := m.store.ListApprovals(r.Context(), orgID, domain.ApprovalFilter{
		Status:   status,
		Kind:     kind,
		Scope:    strings.ToLower(strings.TrimSpace(r.URL.Query().Get("scope"))),
		Query:    r.URL.Query().Get("q"),
		Limit:    limit,
		Offset:   offset,
		ViewerID: claims.Subject,
	})
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	for index := range result.Items {
		result.Items[index] = decorateApproval(result.Items[index], claims)
	}
	writeJSON(w, http.StatusOK, result)
}

func (m *governanceHandlers) getApproval(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	approval, err := m.store.GetApproval(r.Context(), orgID, r.PathValue("approvalId"))
	if err != nil {
		m.writeStoreError(w, r, err, "APPROVAL_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, decorateApproval(approval, claims))
}

func (m *governanceHandlers) createApproval(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionApprovalWrite)) {
		return
	}

	var body createApprovalBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	body.Title = strings.TrimSpace(body.Title)
	body.Summary = strings.TrimSpace(body.Summary)
	body.Kind = strings.TrimSpace(body.Kind)
	body.Mode = strings.TrimSpace(body.Mode)
	body.SourceType = strings.TrimSpace(body.SourceType)
	body.SourceID = strings.TrimSpace(body.SourceID)

	if body.Title == "" || len([]rune(body.Title)) > 200 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "title must be 1-200 characters", traceIDFrom(r.Context()))
		return
	}
	if len([]rune(body.Summary)) > 2000 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "summary is too long", traceIDFrom(r.Context()))
		return
	}
	if body.Kind == "" {
		body.Kind = "general"
	}
	if body.Mode == "" {
		body.Mode = "any"
	}
	if body.Mode != "any" && body.Mode != "all" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "mode must be any or all", traceIDFrom(r.Context()))
		return
	}

	approvers, err := m.resolveApprovers(r, orgID, claims.Subject, body.Approvers)
	if err != nil {
		m.writeStoreError(w, r, err, "VALIDATION_ERROR")
		return
	}
	policy, err := m.store.GetApprovalPolicy(r.Context(), orgID, body.Kind)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	if err := domain.ValidateApprovalPolicyWith(
		body.Kind, body.Mode, approvers, claims.Subject, policy,
	); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
		return
	}

	approval, err := m.store.CreateApproval(r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()), domain.ApprovalCreate{
		Kind:       body.Kind,
		Title:      body.Title,
		Summary:    body.Summary,
		Mode:       body.Mode,
		SourceType: body.SourceType,
		SourceID:   body.SourceID,
		Payload:    body.Payload,
		Approvers:  approvers,
		Submit:     body.Submit,
	})
	if err != nil {
		m.writeStoreError(w, r, err, "VALIDATION_ERROR")
		return
	}
	writeJSON(w, http.StatusCreated, decorateApproval(approval, claims))
}

func (m *governanceHandlers) submitApproval(w http.ResponseWriter, r *http.Request) {
	m.transitionApproval(w, r, func(claims *auth.Claims) (domain.Approval, error) {
		return m.store.SubmitApproval(
			r.Context(), r.PathValue("orgId"), r.PathValue("approvalId"),
			claims.Subject, traceIDFrom(r.Context()),
		)
	})
}

func (m *governanceHandlers) approveApproval(w http.ResponseWriter, r *http.Request) {
	m.decideApproval(w, r, "approved")
}

func (m *governanceHandlers) rejectApproval(w http.ResponseWriter, r *http.Request) {
	m.decideApproval(w, r, "rejected")
}

func (m *governanceHandlers) cancelApproval(w http.ResponseWriter, r *http.Request) {
	m.transitionApproval(w, r, func(claims *auth.Claims) (domain.Approval, error) {
		return m.store.CancelApproval(
			r.Context(), r.PathValue("orgId"), r.PathValue("approvalId"),
			claims.Subject, traceIDFrom(r.Context()),
		)
	})
}

func (m *governanceHandlers) approvalSummary(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	summary, err := m.store.ApprovalSummary(r.Context(), orgID, claims.Subject)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, summary)
}

func (m *governanceHandlers) listApprovalTemplates(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, orgID); !ok {
		return
	}
	templates, err := m.store.ListApprovalTemplates(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": templates})
}

func (m *governanceHandlers) createApprovalTemplate(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionApprovalTemplateManage)) {
		return
	}
	var body approvalTemplateBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	template, err := m.store.CreateApprovalTemplate(r.Context(), orgID, claims.Subject, traceIDFrom(r.Context()), domain.ApprovalTemplateInput{
		Name:      body.Name,
		Kind:      body.Kind,
		Title:     body.Title,
		Summary:   body.Summary,
		Mode:      body.Mode,
		Approvers: body.Approvers,
	})
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusCreated, template)
}

func (m *governanceHandlers) deleteApprovalTemplate(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionApprovalTemplateManage)) {
		return
	}
	if err := m.store.DeleteApprovalTemplate(
		r.Context(), orgID, r.PathValue("templateId"), claims.Subject, traceIDFrom(r.Context()),
	); err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *governanceHandlers) addApprovalApprover(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionApprovalWrite)) {
		return
	}
	var body approvalAddApproverBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	approval, err := m.store.AddApprovalApprover(
		r.Context(), orgID, r.PathValue("approvalId"), claims.Subject,
		auth.HasAnyRole(claims, "owner", "admin"),
		strings.TrimSpace(body.ApproverID), strings.TrimSpace(body.Comment),
		traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "APPROVAL_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, decorateApproval(approval, claims))
}

func (m *governanceHandlers) transferApproval(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionApprovalWrite)) {
		return
	}
	var body approvalTransferBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	approval, err := m.store.TransferApprovalStep(
		r.Context(), orgID, r.PathValue("approvalId"), claims.Subject,
		strings.TrimSpace(body.ToUserID), strings.TrimSpace(body.Comment),
		traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "APPROVAL_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, decorateApproval(approval, claims))
}

func (m *governanceHandlers) remindApproval(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionApprovalWrite)) {
		return
	}
	approval, err := m.store.RemindApproval(
		r.Context(), orgID, r.PathValue("approvalId"), claims.Subject,
		auth.HasAnyRole(claims, "owner", "admin"), traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "APPROVAL_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, decorateApproval(approval, claims))
}

func (m *governanceHandlers) addApprovalComment(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionApprovalWrite)) {
		return
	}
	var body approvalCommentBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	approval, err := m.store.AddApprovalComment(
		r.Context(), orgID, r.PathValue("approvalId"), claims.Subject,
		strings.TrimSpace(body.Body), traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "APPROVAL_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, decorateApproval(approval, claims))
}

func (m *governanceHandlers) batchApprovals(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionApprovalWrite)) {
		return
	}
	var body approvalBatchBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	action := strings.TrimSpace(body.Action)
	if action != "approve" && action != "reject" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "action must be approve or reject", traceIDFrom(r.Context()))
		return
	}
	decision := "approved"
	if action == "reject" {
		decision = "rejected"
	}
	comment := strings.TrimSpace(body.Comment)
	if len([]rune(comment)) > 1000 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "comment is too long", traceIDFrom(r.Context()))
		return
	}
	ids := make([]string, 0, len(body.IDs))
	seen := make(map[string]struct{}, len(body.IDs))
	for _, id := range body.IDs {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if _, duplicate := seen[id]; duplicate {
			continue
		}
		seen[id] = struct{}{}
		ids = append(ids, id)
	}
	if len(ids) == 0 || len(ids) > domain.MaxApprovalBatch {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR",
			fmt.Sprintf("ids must contain 1-%d approvals", domain.MaxApprovalBatch), traceIDFrom(r.Context()))
		return
	}

	response := approvalBatchResponse{
		Action:  action,
		Results: make([]approvalBatchItem, 0, len(ids)),
	}
	actorIsAdmin := auth.HasAnyRole(claims, "owner", "admin")
	for _, id := range ids {
		approval, err := m.store.DecideApproval(
			r.Context(), orgID, id, claims.Subject, actorIsAdmin,
			decision, comment, traceIDFrom(r.Context()),
		)
		if err != nil {
			code, message := approvalBatchError(err)
			response.Failed++
			response.Results = append(response.Results, approvalBatchItem{
				ID: id, OK: false, Code: code, Message: message,
			})
			continue
		}
		m.revokeWorkspaceAccountAfterApproval(orgID, approval)
		decorated := decorateApproval(approval, claims)
		response.Succeeded++
		response.Results = append(response.Results, approvalBatchItem{
			ID: id, OK: true, Approval: &decorated,
		})
	}
	writeJSON(w, http.StatusOK, response)
}

func approvalBatchError(err error) (string, string) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		return "APPROVAL_NOT_FOUND", "审批不存在"
	case errors.Is(err, store.ErrSelfApproval):
		return "SELF_APPROVAL_FORBIDDEN", "申请人不能审批自己的审批"
	case errors.Is(err, store.ErrForbidden):
		return "FORBIDDEN", "你不是该审批的审批人"
	case errors.Is(err, store.ErrConflict):
		return "CONFLICT", "审批状态已变化"
	case errors.Is(err, store.ErrValidation):
		return "VALIDATION_ERROR", "审批参数无效"
	default:
		return "INTERNAL", "处理失败"
	}
}

func (m *governanceHandlers) decideApproval(w http.ResponseWriter, r *http.Request, action string) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionApprovalWrite)) {
		return
	}

	var body approvalDecisionBody
	if r.ContentLength != 0 {
		if err := decodeJSON(w, r, &body); err != nil {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
			return
		}
	}
	body.Comment = strings.TrimSpace(body.Comment)
	if len([]rune(body.Comment)) > 1000 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "comment is too long", traceIDFrom(r.Context()))
		return
	}

	approval, err := m.store.DecideApproval(
		r.Context(), orgID, r.PathValue("approvalId"), claims.Subject,
		auth.HasAnyRole(claims, "owner", "admin"), action, body.Comment,
		traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "APPROVAL_NOT_FOUND")
		return
	}
	m.revokeWorkspaceAccountAfterApproval(orgID, approval)
	writeJSON(w, http.StatusOK, decorateApproval(approval, claims))
}

func (m *governanceHandlers) revokeWorkspaceAccountAfterApproval(orgID string, approval domain.Approval) {
	if approval.Kind != "permission_change" || approval.Status != "approved" ||
		approval.Payload["operation"] != "role_change" || approval.Payload["status"] != "disabled" {
		return
	}
	userID, _ := approval.Payload["targetUserId"].(string)
	if id, err := uuid.Parse(userID); err == nil {
		m.revokeWorkspaceAccount(orgID, id.String())
	}
}

func (m *governanceHandlers) transitionApproval(
	w http.ResponseWriter,
	r *http.Request,
	transition func(claims *auth.Claims) (domain.Approval, error),
) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionApprovalWrite)) {
		return
	}
	approval, err := transition(claims)
	if err != nil {
		m.writeStoreError(w, r, err, "APPROVAL_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, decorateApproval(approval, claims))
}

func (m *governanceHandlers) resolveApprovers(
	r *http.Request,
	orgID, requesterID string,
	requested []string,
) ([]string, error) {
	users, err := m.store.ListUsers(r.Context(), orgID)
	if err != nil {
		return nil, err
	}
	byID := make(map[string]domain.User, len(users))
	for _, user := range users {
		byID[user.ID] = user
	}

	if len(requested) > 0 {
		result := make([]string, 0, len(requested))
		seen := make(map[string]bool)
		for _, id := range requested {
			id = strings.TrimSpace(id)
			if id == "" || seen[id] {
				continue
			}
			if _, ok := byID[id]; !ok {
				return nil, storeValidationError("approver is not a member of this org")
			}
			approver := byID[id]
			canWrite := false
			for _, role := range approver.Roles {
				if role == "owner" || role == "admin" || role == "viewer" {
					canWrite = true
					break
				}
			}
			if !canWrite {
				return nil, storeValidationError("approver must have a business write role")
			}
			seen[id] = true
			result = append(result, id)
		}
		if len(result) == 0 {
			return nil, storeValidationError("at least one approver is required")
		}
		hasOther := false
		for _, id := range result {
			if id != requesterID {
				hasOther = true
				break
			}
		}
		if !hasOther {
			return nil, storeValidationError("at least one approver other than the requester is required")
		}
		return result, nil
	}

	for _, user := range users {
		if user.ID == requesterID {
			continue
		}
		for _, role := range user.Roles {
			if role == "owner" || role == "admin" {
				return []string{user.ID}, nil
			}
		}
	}
	return nil, storeValidationError("at least one approver other than the requester is required")
}

func decorateApproval(approval domain.Approval, claims *auth.Claims) domain.Approval {
	now := time.Now().UTC()
	approval.IsRequester = approval.RequesterID == claims.Subject
	approval.CanDecide = false
	approval.CanRemind = false
	approval.CanAddApprover = false
	approval.CanTransfer = false
	approval.Overdue = false
	approval.WaitedMinutes = 0

	isAdmin := auth.HasAnyRole(claims, "owner", "admin")
	hasPendingStep := false
	for _, step := range approval.Steps {
		if step.ApproverID == claims.Subject && step.Status == "pending" {
			hasPendingStep = true
			break
		}
	}

	if approval.Status == "pending" {
		start := approval.CreatedAt
		if approval.SubmittedAt != nil {
			start = *approval.SubmittedAt
		}
		approval.WaitedMinutes = domain.ApprovalWaitingMinutes(start, now)
		approval.Overdue = domain.ApprovalIsOverdue(start, now)
		approval.CanTransfer = hasPendingStep
		if approval.IsRequester || isAdmin || hasPendingStep {
			approval.CanAddApprover = true
		}
		if approval.IsRequester || isAdmin {
			approval.CanRemind = domain.ApprovalCanRemind(approval.LastRemindedAt, now)
		}
	}

	if approval.IsRequester {
		return approval
	}
	canWrite := auth.HasAnyRole(claims, "owner", "admin", "viewer")
	if approval.Status == "pending" && canWrite {
		if isAdmin && !approval.HighRisk {
			approval.CanDecide = true
		}
		if hasPendingStep {
			approval.CanDecide = true
		}
	}
	return approval
}

func storeValidationError(message string) error {
	return fmt.Errorf("%w: %s", store.ErrValidation, message)
}
