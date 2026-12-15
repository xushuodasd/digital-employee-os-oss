package store

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

func (m *Memory) ListUsers(_ context.Context, orgID string) ([]domain.User, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	users := make([]domain.User, 0)
	for _, user := range m.users {
		if user.OrgID != orgID {
			continue
		}
		users = append(users, m.userView(user))
	}
	sort.Slice(users, func(i, j int) bool {
		return users[i].DisplayName < users[j].DisplayName
	})
	return users, nil
}

func (m *Memory) CreateApproval(
	_ context.Context,
	orgID, requesterID, traceID string,
	input domain.ApprovalCreate,
) (domain.Approval, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	requester, ok := m.users[requesterID]
	if !ok || requester.OrgID != orgID {
		return domain.Approval{}, ErrNotFound
	}
	approvers := input.Approvers
	if len(approvers) == 0 {
		return domain.Approval{}, fmt.Errorf("%w: at least one approver is required", ErrValidation)
	}
	policy := m.effectiveApprovalPolicyLocked(orgID, input.Kind)
	if err := domain.ValidateApprovalPolicyWith(
		input.Kind, input.Mode, approvers, requesterID, policy,
	); err != nil {
		return domain.Approval{}, fmt.Errorf("%w: %v", ErrValidation, err)
	}

	now := time.Now().UTC()
	status := "draft"
	eventAction := "approval.create"
	var submittedAt *time.Time
	if input.Submit {
		status = "pending"
		eventAction = "approval.submit"
		submitted := now
		submittedAt = &submitted
	}

	approval := domain.Approval{
		OrgID:         orgID,
		ID:            uuid.NewString(),
		Kind:          input.Kind,
		Title:         input.Title,
		Summary:       input.Summary,
		Status:        status,
		Mode:          input.Mode,
		RequesterID:   requesterID,
		RequesterName: requester.DisplayName,
		SourceType:    input.SourceType,
		SourceID:      input.SourceID,
		Payload:       input.Payload,
		HighRisk:      policy.HighRisk,
		SubmittedAt:   submittedAt,
		CreatedAt:     now,
		UpdatedAt:     now,
	}
	for _, approverID := range approvers {
		approver, ok := m.users[approverID]
		if !ok || approver.OrgID != orgID {
			return domain.Approval{}, fmt.Errorf("%w: unknown approver", ErrValidation)
		}
		approval.Steps = append(approval.Steps, domain.ApprovalStep{
			ID:           uuid.NewString(),
			ApproverID:   approverID,
			ApproverName: approver.DisplayName,
			Status:       "pending",
		})
	}
	// 夜间放行演练的同一来源重放必须返回现有审批单；状态、步骤和原审批人
	// 均为当前值，且不能追加事件或审计。内存存储已持有写锁，等价于
	// Postgres 的事务级 advisory lock。
	if domain.IsNightReleaseApprovalSource(input.Kind, input.SourceType, input.SourceID) {
		if existing, ok := m.findApprovalBySourceLocked(
			orgID, requesterID, input.Kind, input.SourceType, input.SourceID, input.Payload,
		); ok {
			existing.HighRisk = m.effectiveApprovalPolicyLocked(orgID, existing.Kind).HighRisk
			return cloneApproval(existing), nil
		}
	}
	approval.Events = append(approval.Events, m.newApprovalEventLocked(
		requesterID, requester.DisplayName, eventAction, "",
	))
	m.approvals[approval.ID] = cloneApproval(approval)
	m.addAuditLocked(orgID, requesterID, eventAction, "approval", approval.ID, "", traceID)
	return approval, nil
}

func (m *Memory) ListApprovals(
	_ context.Context,
	orgID string,
	filter domain.ApprovalFilter,
) (domain.ApprovalList, error) {
	filter = domain.NormalizeApprovalFilter(filter)

	m.mu.RLock()
	defer m.mu.RUnlock()

	query := strings.ToLower(filter.Query)
	approvals := make([]domain.Approval, 0)
	for _, approval := range m.approvals {
		if approval.OrgID != orgID {
			continue
		}
		if filter.Status != "" && approval.Status != filter.Status {
			continue
		}
		if filter.Kind != "" && approval.Kind != filter.Kind {
			continue
		}
		if query != "" &&
			!strings.Contains(strings.ToLower(approval.Title), query) &&
			!strings.Contains(strings.ToLower(approval.Summary), query) {
			continue
		}
		switch filter.Scope {
		case "created":
			if approval.RequesterID != filter.ViewerID {
				continue
			}
		case "mine":
			if approval.Status != "pending" || !hasPendingApprovalStep(approval, filter.ViewerID) {
				continue
			}
		}
		cloned := cloneApproval(approval)
		cloned.HighRisk = m.effectiveApprovalPolicyLocked(orgID, approval.Kind).HighRisk
		approvals = append(approvals, cloned)
	}
	sort.Slice(approvals, func(i, j int) bool {
		return approvals[i].CreatedAt.After(approvals[j].CreatedAt)
	})

	total := len(approvals)
	if filter.Offset >= total {
		approvals = approvals[:0]
	} else {
		approvals = approvals[filter.Offset:]
	}
	if len(approvals) > filter.Limit {
		approvals = approvals[:filter.Limit]
	}
	return domain.ApprovalList{
		Items:  approvals,
		Total:  total,
		Limit:  filter.Limit,
		Offset: filter.Offset,
	}, nil
}

func hasPendingApprovalStep(approval domain.Approval, userID string) bool {
	for _, step := range approval.Steps {
		if step.ApproverID == userID && step.Status == "pending" {
			return true
		}
	}
	return false
}

func (m *Memory) ApprovalSummary(
	_ context.Context,
	orgID, userID string,
) (domain.ApprovalSummary, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	now := time.Now().UTC()
	summary := domain.ApprovalSummary{OverdueThresholdHours: domain.ApprovalOverdueHours}
	pendingMinutes := 0
	pendingCount := 0
	for _, approval := range m.approvals {
		if approval.OrgID != orgID {
			continue
		}
		summary.Total++
		switch approval.Status {
		case "draft":
			summary.Draft++
		case "pending":
			summary.Pending++
			start := approval.CreatedAt
			if approval.SubmittedAt != nil {
				start = *approval.SubmittedAt
			}
			waited := domain.ApprovalWaitingMinutes(start, now)
			pendingMinutes += waited
			pendingCount++
			if waited > summary.OldestPendingMinutes {
				summary.OldestPendingMinutes = waited
			}
			if domain.ApprovalIsOverdue(start, now) {
				summary.Overdue++
			}
			if hasPendingApprovalStep(approval, userID) {
				summary.PendingMine++
			}
		case "approved":
			summary.Approved++
		case "rejected":
			summary.Rejected++
		case "cancelled":
			summary.Cancelled++
		}
		if (approval.Status == "approved" || approval.Status == "rejected") &&
			approval.UpdatedAt.After(now.Add(-7*24*time.Hour)) {
			summary.DecidedLast7Days++
		}
	}
	if pendingCount > 0 {
		summary.AveragePendingMinutes = pendingMinutes / pendingCount
	}
	return summary, nil
}

func (m *Memory) GetApproval(
	_ context.Context,
	orgID, approvalID string,
) (domain.Approval, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	approval, ok := m.approvals[approvalID]
	if !ok || approval.OrgID != orgID {
		return domain.Approval{}, ErrNotFound
	}
	cloned := cloneApproval(approval)
	cloned.HighRisk = m.effectiveApprovalPolicyLocked(orgID, approval.Kind).HighRisk
	cloned.Comments = append([]domain.ApprovalComment(nil), m.approvalComments[approvalID]...)
	return cloned, nil
}

func (m *Memory) SubmitApproval(
	_ context.Context,
	orgID, approvalID, actorID, traceID string,
) (domain.Approval, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	approval, ok := m.approvals[approvalID]
	if !ok || approval.OrgID != orgID {
		return domain.Approval{}, ErrNotFound
	}
	if approval.RequesterID != actorID {
		return domain.Approval{}, ErrForbidden
	}
	if approval.Status != "draft" {
		return domain.Approval{}, ErrConflict
	}
	policy := m.effectiveApprovalPolicyLocked(orgID, approval.Kind)
	approvers := make([]string, 0, len(approval.Steps))
	for _, step := range approval.Steps {
		approvers = append(approvers, step.ApproverID)
	}
	if err := domain.ValidateApprovalPolicyWith(
		approval.Kind, approval.Mode, approvers, approval.RequesterID, policy,
	); err != nil {
		return domain.Approval{}, fmt.Errorf("%w: %v", ErrValidation, err)
	}
	now := time.Now().UTC()
	approval.Status = "pending"
	approval.HighRisk = policy.HighRisk
	approval.UpdatedAt = now
	if approval.SubmittedAt == nil {
		submitted := now
		approval.SubmittedAt = &submitted
	}
	actor := m.users[actorID]
	approval.Events = append(approval.Events, m.newApprovalEventLocked(actorID, actor.DisplayName, "approval.submit", ""))
	m.approvals[approvalID] = approval
	m.addAuditLocked(orgID, actorID, "approval.submit", "approval", approvalID, "", traceID)
	return cloneApproval(approval), nil
}

func (m *Memory) DecideApproval(
	_ context.Context,
	orgID, approvalID, actorID string,
	actorIsAdmin bool,
	action, comment, traceID string,
) (domain.Approval, error) {
	if action != "approved" && action != "rejected" {
		return domain.Approval{}, fmt.Errorf("%w: invalid approval action", ErrValidation)
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	approval, ok := m.approvals[approvalID]
	if !ok || approval.OrgID != orgID {
		return domain.Approval{}, ErrNotFound
	}
	if approval.Status != "pending" {
		return domain.Approval{}, ErrConflict
	}
	if approval.RequesterID == actorID {
		return domain.Approval{}, ErrSelfApproval
	}

	policy := m.effectiveApprovalPolicyLocked(orgID, approval.Kind)
	hasTarget := false
	for _, step := range approval.Steps {
		if step.ApproverID == actorID && step.Status == "pending" {
			hasTarget = true
		}
	}
	if !hasTarget && (!actorIsAdmin || policy.HighRisk) {
		return domain.Approval{}, ErrForbidden
	}

	now := time.Now().UTC()
	for index := range approval.Steps {
		step := &approval.Steps[index]
		if step.Status != "pending" {
			continue
		}
		if step.ApproverID == actorID || (!hasTarget && actorIsAdmin) {
			if action == "rejected" {
				step.Status = "rejected"
			} else {
				step.Status = "approved"
			}
			step.Comment = comment
			step.DecidedAt = &now
		}
	}

	if action == "rejected" {
		for index := range approval.Steps {
			if approval.Steps[index].Status == "pending" {
				approval.Steps[index].Status = "skipped"
			}
		}
		approval.Status = "rejected"
	} else {
		if approval.Mode == "any" {
			for index := range approval.Steps {
				if approval.Steps[index].Status == "pending" {
					approval.Steps[index].Status = "skipped"
				}
			}
		}
		pending := 0
		for _, step := range approval.Steps {
			if step.Status == "pending" {
				pending++
			}
		}
		if pending == 0 {
			approval.Status = "approved"
			if approval.Kind == "permission_change" {
				if err := m.applyPermissionChangeLocked(orgID, actorID, approvalID, approval.Payload); err != nil {
					return domain.Approval{}, err
				}
			}
		}
	}

	approval.UpdatedAt = now
	approval.HighRisk = policy.HighRisk
	actor := m.users[actorID]
	eventAction := "approval.approve"
	if action == "rejected" {
		eventAction = "approval.reject"
	}
	approval.Events = append(approval.Events, m.newApprovalEventLocked(actorID, actor.DisplayName, eventAction, comment))
	m.approvals[approvalID] = approval
	m.addAuditLocked(orgID, actorID, eventAction, "approval", approvalID, "", traceID)
	return cloneApproval(approval), nil
}

func (m *Memory) CancelApproval(
	_ context.Context,
	orgID, approvalID, actorID, traceID string,
) (domain.Approval, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	approval, ok := m.approvals[approvalID]
	if !ok || approval.OrgID != orgID {
		return domain.Approval{}, ErrNotFound
	}
	if approval.RequesterID != actorID {
		return domain.Approval{}, ErrForbidden
	}
	if approval.Status != "draft" && approval.Status != "pending" {
		return domain.Approval{}, ErrConflict
	}

	approval.Status = "cancelled"
	approval.HighRisk = m.effectiveApprovalPolicyLocked(orgID, approval.Kind).HighRisk
	approval.UpdatedAt = time.Now().UTC()
	for index := range approval.Steps {
		if approval.Steps[index].Status == "pending" {
			approval.Steps[index].Status = "skipped"
		}
	}
	actor := m.users[actorID]
	approval.Events = append(approval.Events, m.newApprovalEventLocked(actorID, actor.DisplayName, "approval.cancel", ""))
	m.approvals[approvalID] = approval
	m.addAuditLocked(orgID, actorID, "approval.cancel", "approval", approvalID, "", traceID)
	return cloneApproval(approval), nil
}

func (m *Memory) AddApprovalApprover(
	_ context.Context,
	orgID, approvalID, actorID string,
	actorIsAdmin bool,
	approverID, comment, traceID string,
) (domain.Approval, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	approval, ok := m.approvals[approvalID]
	if !ok || approval.OrgID != orgID {
		return domain.Approval{}, ErrNotFound
	}
	if approval.Status != "pending" {
		return domain.Approval{}, ErrConflict
	}
	if approval.RequesterID != actorID && !actorIsAdmin && !hasPendingApprovalStep(approval, actorID) {
		return domain.Approval{}, ErrForbidden
	}
	approver, err := m.validateApprovalApproverLocked(orgID, approval, approverID)
	if err != nil {
		return domain.Approval{}, err
	}

	now := time.Now().UTC()
	approval.Steps = append(approval.Steps, domain.ApprovalStep{
		ID:           uuid.NewString(),
		ApproverID:   approverID,
		ApproverName: approver.DisplayName,
		Status:       "pending",
	})
	approval.UpdatedAt = now
	actor := m.users[actorID]
	approval.Events = append(approval.Events, m.newApprovalEventLocked(
		actorID, actor.DisplayName, "approval.add_approver", comment,
	))
	m.approvals[approvalID] = approval
	m.addAuditLocked(orgID, actorID, "approval.add_approver", "approval", approvalID, "", traceID)
	return cloneApproval(approval), nil
}

func (m *Memory) TransferApprovalStep(
	_ context.Context,
	orgID, approvalID, actorID, toApproverID, comment, traceID string,
) (domain.Approval, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	approval, ok := m.approvals[approvalID]
	if !ok || approval.OrgID != orgID {
		return domain.Approval{}, ErrNotFound
	}
	if approval.Status != "pending" {
		return domain.Approval{}, ErrConflict
	}
	stepIndex := -1
	for index, step := range approval.Steps {
		if step.ApproverID == actorID && step.Status == "pending" {
			stepIndex = index
			break
		}
	}
	if stepIndex < 0 {
		return domain.Approval{}, ErrForbidden
	}
	approver, err := m.validateApprovalApproverLocked(orgID, approval, toApproverID)
	if err != nil {
		return domain.Approval{}, err
	}

	now := time.Now().UTC()
	approval.Steps[stepIndex].ApproverID = toApproverID
	approval.Steps[stepIndex].ApproverName = approver.DisplayName
	approval.UpdatedAt = now
	actor := m.users[actorID]
	approval.Events = append(approval.Events, m.newApprovalEventLocked(
		actorID, actor.DisplayName, "approval.transfer", comment,
	))
	m.approvals[approvalID] = approval
	m.addAuditLocked(orgID, actorID, "approval.transfer", "approval", approvalID, "", traceID)
	return cloneApproval(approval), nil
}

func (m *Memory) validateApprovalApproverLocked(
	orgID string,
	approval domain.Approval,
	approverID string,
) (domain.LoginUser, error) {
	if approverID == "" {
		return domain.LoginUser{}, fmt.Errorf("%w: approver is required", ErrValidation)
	}
	approver, ok := m.users[approverID]
	if !ok || approver.OrgID != orgID {
		return domain.LoginUser{}, fmt.Errorf("%w: approver is not a member of this org", ErrValidation)
	}
	if approverID == approval.RequesterID {
		return domain.LoginUser{}, fmt.Errorf("%w: approver cannot be the requester", ErrValidation)
	}
	if !hasBusinessApprovalRole(approver.Roles) {
		return domain.LoginUser{}, fmt.Errorf("%w: approver must have a business write role", ErrValidation)
	}
	for _, step := range approval.Steps {
		if step.ApproverID == approverID {
			return domain.LoginUser{}, fmt.Errorf("%w: approver is already assigned", ErrValidation)
		}
	}
	return approver, nil
}

func (m *Memory) AddApprovalComment(
	_ context.Context,
	orgID, approvalID, actorID, body, traceID string,
) (domain.Approval, error) {
	body = strings.TrimSpace(body)
	if body == "" || len([]rune(body)) > domain.MaxApprovalCommentLength {
		return domain.Approval{}, fmt.Errorf("%w: comment must be 1-%d characters", ErrValidation, domain.MaxApprovalCommentLength)
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	approval, ok := m.approvals[approvalID]
	if !ok || approval.OrgID != orgID {
		return domain.Approval{}, ErrNotFound
	}
	actor := m.users[actorID]
	m.nextApprovalCommentID++
	m.approvalComments[approvalID] = append(m.approvalComments[approvalID], domain.ApprovalComment{
		ID:         m.nextApprovalCommentID,
		AuthorID:   actorID,
		AuthorName: actor.DisplayName,
		Body:       body,
		CreatedAt:  time.Now().UTC(),
	})
	m.addAuditLocked(orgID, actorID, "approval.comment", "approval", approvalID, "", traceID)
	cloned := cloneApproval(approval)
	cloned.Comments = append([]domain.ApprovalComment(nil), m.approvalComments[approvalID]...)
	return cloned, nil
}

func (m *Memory) RemindApproval(
	_ context.Context,
	orgID, approvalID, actorID string,
	actorIsAdmin bool,
	traceID string,
) (domain.Approval, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	approval, ok := m.approvals[approvalID]
	if !ok || approval.OrgID != orgID {
		return domain.Approval{}, ErrNotFound
	}
	if approval.RequesterID != actorID && !actorIsAdmin {
		return domain.Approval{}, ErrForbidden
	}
	if approval.Status != "pending" {
		return domain.Approval{}, ErrConflict
	}
	now := time.Now().UTC()
	if !domain.ApprovalCanRemind(approval.LastRemindedAt, now) {
		return domain.Approval{}, ErrTooFrequent
	}
	reminded := now
	approval.LastRemindedAt = &reminded
	approval.UpdatedAt = now
	actor := m.users[actorID]
	approval.Events = append(approval.Events, m.newApprovalEventLocked(
		actorID, actor.DisplayName, "approval.remind", "",
	))
	m.approvals[approvalID] = approval
	m.addAuditLocked(orgID, actorID, "approval.remind", "approval", approvalID, "", traceID)
	return cloneApproval(approval), nil
}

func (m *Memory) ListApprovalTemplates(
	_ context.Context,
	orgID string,
) ([]domain.ApprovalTemplate, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	templates := make([]domain.ApprovalTemplate, 0)
	for _, template := range m.approvalTemplates {
		if template.Name == "" {
			continue
		}
		// Memory 没有独立的 org 字段，模板 ID 归属通过 createdBy 所在组织校验。
		creator := m.users[template.CreatedBy]
		if creator.OrgID != orgID {
			continue
		}
		templates = append(templates, cloneApprovalTemplate(template))
	}
	sort.Slice(templates, func(i, j int) bool {
		return templates[i].CreatedAt.After(templates[j].CreatedAt)
	})
	return templates, nil
}

func (m *Memory) CreateApprovalTemplate(
	_ context.Context,
	orgID, actorID, traceID string,
	input domain.ApprovalTemplateInput,
) (domain.ApprovalTemplate, error) {
	input.Name = strings.TrimSpace(input.Name)
	input.Title = strings.TrimSpace(input.Title)
	input.Summary = strings.TrimSpace(input.Summary)
	if err := domain.ValidateApprovalTemplateInput(input); err != nil {
		return domain.ApprovalTemplate{}, fmt.Errorf("%w: %v", ErrValidation, err)
	}
	kind := domain.NormalizeApprovalKind(input.Kind)
	if kind == "" {
		kind = "general"
	}
	mode := input.Mode
	if mode == "" {
		mode = "any"
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	actor, ok := m.users[actorID]
	if !ok || actor.OrgID != orgID {
		return domain.ApprovalTemplate{}, ErrNotFound
	}
	for _, existing := range m.approvalTemplates {
		if m.users[existing.CreatedBy].OrgID == orgID && strings.EqualFold(existing.Name, input.Name) {
			return domain.ApprovalTemplate{}, ErrConflict
		}
	}
	approvers := make([]string, 0, len(input.Approvers))
	seen := make(map[string]struct{}, len(input.Approvers))
	for _, approverID := range input.Approvers {
		if approverID == "" {
			continue
		}
		if _, duplicate := seen[approverID]; duplicate {
			continue
		}
		approver, ok := m.users[approverID]
		if !ok || approver.OrgID != orgID || !hasBusinessApprovalRole(approver.Roles) {
			return domain.ApprovalTemplate{}, fmt.Errorf("%w: template approver must have a business write role", ErrValidation)
		}
		seen[approverID] = struct{}{}
		approvers = append(approvers, approverID)
	}

	now := time.Now().UTC()
	template := domain.ApprovalTemplate{
		ID:            uuid.NewString(),
		Name:          input.Name,
		Kind:          kind,
		Title:         input.Title,
		Summary:       input.Summary,
		Mode:          mode,
		Approvers:     approvers,
		CreatedBy:     actorID,
		CreatedByName: actor.DisplayName,
		CreatedAt:     now,
		UpdatedAt:     now,
	}
	m.approvalTemplates[template.ID] = template
	m.addAuditLocked(orgID, actorID, "approval.template.create", "approval_template", template.ID, "", traceID)
	return cloneApprovalTemplate(template), nil
}

func (m *Memory) DeleteApprovalTemplate(
	_ context.Context,
	orgID, templateID, actorID, traceID string,
) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	template, ok := m.approvalTemplates[templateID]
	if !ok {
		return ErrNotFound
	}
	creator, found := m.users[template.CreatedBy]
	if !found || creator.OrgID != orgID {
		return ErrNotFound
	}
	delete(m.approvalTemplates, templateID)
	m.addAuditLocked(orgID, actorID, "approval.template.delete", "approval_template", templateID, "", traceID)
	return nil
}

func cloneApprovalTemplate(template domain.ApprovalTemplate) domain.ApprovalTemplate {
	cloned := template
	cloned.Approvers = append([]string(nil), template.Approvers...)
	return cloned
}

func (m *Memory) newApprovalEventLocked(
	actorID, actorName, action, comment string,
) domain.ApprovalEvent {
	m.nextApprovalEventID++
	return domain.ApprovalEvent{
		ID:        m.nextApprovalEventID,
		ActorID:   actorID,
		ActorName: actorName,
		Action:    action,
		Comment:   comment,
		CreatedAt: time.Now().UTC(),
	}
}

func cloneApproval(approval domain.Approval) domain.Approval {
	cloned := approval
	cloned.Steps = append([]domain.ApprovalStep(nil), approval.Steps...)
	cloned.Events = append([]domain.ApprovalEvent(nil), approval.Events...)
	cloned.Comments = append([]domain.ApprovalComment(nil), approval.Comments...)
	if approval.Payload != nil {
		payload := make(map[string]any, len(approval.Payload))
		for key, value := range approval.Payload {
			payload[key] = value
		}
		cloned.Payload = payload
	}
	return cloned
}

// findApprovalBySourceLocked 按组织、申请人、来源与规范化 JSON 载荷查找
// 已有审批单。历史重复数据保留不动，固定选择最早创建（同时间按 ID）的单据。
func (m *Memory) findApprovalBySourceLocked(
	orgID, requesterID, kind, sourceType, sourceID string,
	payload map[string]any,
) (domain.Approval, bool) {
	matches := make([]domain.Approval, 0, 1)
	for _, approval := range m.approvals {
		if approval.OrgID != orgID ||
			approval.RequesterID != requesterID ||
			approval.Kind != kind ||
			approval.SourceType != sourceType ||
			approval.SourceID != sourceID {
			continue
		}
		if !approvalPayloadMatchesJSON(approval.Payload, payload) {
			continue
		}
		matches = append(matches, approval)
	}
	if len(matches) == 0 {
		return domain.Approval{}, false
	}
	sort.Slice(matches, func(i, j int) bool {
		if !matches[i].CreatedAt.Equal(matches[j].CreatedAt) {
			return matches[i].CreatedAt.Before(matches[j].CreatedAt)
		}
		return matches[i].ID < matches[j].ID
	})
	return matches[0], true
}

// approvalPayloadMatchesJSON 使用 JSON 对象语义比较载荷：键顺序无关，数字
// 经一次 JSON 往返归一化，与 Postgres jsonb 相等比较保持一致。
func approvalPayloadMatchesJSON(left, right map[string]any) bool {
	leftJSON, leftErr := canonicalApprovalPayloadJSON(left)
	rightJSON, rightErr := canonicalApprovalPayloadJSON(right)
	if leftErr != nil || rightErr != nil {
		return false
	}
	return string(leftJSON) == string(rightJSON)
}

func canonicalApprovalPayloadJSON(payload map[string]any) ([]byte, error) {
	if len(payload) == 0 {
		return []byte("{}"), nil
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	var normalized any
	if err := json.Unmarshal(encoded, &normalized); err != nil {
		return nil, err
	}
	return json.Marshal(normalized)
}
