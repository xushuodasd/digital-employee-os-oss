package store

import (
	"context"
	"fmt"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func (m *Memory) ListApprovalPolicies(
	_ context.Context,
	orgID string,
) ([]domain.ApprovalPolicy, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	overrides := make([]domain.ApprovalPolicy, 0, len(m.approvalPolicies[orgID]))
	for _, policy := range m.approvalPolicies[orgID] {
		overrides = append(overrides, policy)
	}
	return domain.MergeApprovalPolicies(overrides), nil
}

func (m *Memory) GetApprovalPolicy(
	_ context.Context,
	orgID, kind string,
) (domain.ApprovalPolicy, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	return m.effectiveApprovalPolicyLocked(orgID, domain.NormalizeApprovalKind(kind)), nil
}

func (m *Memory) UpsertApprovalPolicy(
	_ context.Context,
	orgID, actorID, traceID string,
	policy domain.ApprovalPolicy,
) (domain.ApprovalPolicy, error) {
	kind := domain.NormalizeApprovalKind(policy.Kind)
	if err := domain.ValidateApprovalPolicyInput(kind, policy.HighRisk, policy.MinApprovers); err != nil {
		return domain.ApprovalPolicy{}, fmt.Errorf("%w: %v", ErrValidation, err)
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	now := time.Now().UTC()
	stored := domain.ApprovalPolicy{
		Kind:         kind,
		HighRisk:     policy.HighRisk,
		MinApprovers: policy.MinApprovers,
		Configured:   true,
		UpdatedAt:    &now,
	}
	if m.approvalPolicies[orgID] == nil {
		m.approvalPolicies[orgID] = make(map[string]domain.ApprovalPolicy)
	}
	m.approvalPolicies[orgID][kind] = stored
	m.addAuditLocked(orgID, actorID, "approval.policy.update", "approval_policy", kind, "", traceID)
	return stored, nil
}

func (m *Memory) effectiveApprovalPolicyLocked(orgID, kind string) domain.ApprovalPolicy {
	if policies, ok := m.approvalPolicies[orgID]; ok {
		if policy, found := policies[kind]; found {
			policy.Configured = true
			return policy
		}
	}
	return domain.DefaultApprovalPolicy(kind)
}

func (m *Memory) AuditAnchor(_ context.Context, orgID string) (domain.AuditAnchor, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	anchor := domain.AuditAnchor{OrgID: orgID}
	for _, entry := range m.audit {
		if entry.OrgID != orgID {
			continue
		}
		anchor.EntryCount++
		anchor.HeadHash = entry.EntryHash
		createdAt := entry.CreatedAt
		anchor.LatestAt = &createdAt
	}
	return anchor, nil
}
