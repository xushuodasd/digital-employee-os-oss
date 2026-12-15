package store

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

func cloneWorkspace(item domain.Workspace) domain.Workspace {
	cloned := item
	if item.LastActivityAt != nil {
		value := *item.LastActivityAt
		cloned.LastActivityAt = &value
	}
	return cloned
}

func (m *Memory) EnsurePersonalWorkspace(
	_ context.Context,
	orgID, ownerUserID, runtimeProfileID string,
) (domain.Workspace, bool, error) {
	orgID = strings.TrimSpace(orgID)
	ownerUserID = strings.TrimSpace(ownerUserID)
	runtimeProfileID = strings.TrimSpace(runtimeProfileID)
	if orgID == "" || ownerUserID == "" || runtimeProfileID == "" {
		return domain.Workspace{}, false, ErrValidation
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if m.workspaces == nil {
		m.workspaces = make(map[string]domain.Workspace)
	}
	for _, item := range m.workspaces {
		if item.OrgID == orgID && item.Kind == domain.WorkspaceKindPersonal && item.OwnerUserID == ownerUserID {
			return cloneWorkspace(item), false, nil
		}
	}
	now := time.Now().UTC()
	item := domain.Workspace{
		ID:               uuid.NewString(),
		OrgID:            orgID,
		Kind:             domain.WorkspaceKindPersonal,
		OwnerUserID:      ownerUserID,
		RuntimeProfileID: runtimeProfileID,
		DesiredState:     domain.WorkspaceDesiredStopped,
		ObservedState:    domain.WorkspaceObservedStopped,
		CreatedAt:        now,
		UpdatedAt:        now,
	}
	m.workspaces[item.ID] = item
	return cloneWorkspace(item), true, nil
}

func (m *Memory) GetWorkspace(_ context.Context, orgID, workspaceID string) (domain.Workspace, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	item, ok := m.workspaces[workspaceID]
	if !ok || item.OrgID != orgID {
		return domain.Workspace{}, ErrNotFound
	}
	return cloneWorkspace(item), nil
}

func (m *Memory) ListWorkspaces(_ context.Context, orgID, viewerUserID string) ([]domain.Workspace, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	items := make([]domain.Workspace, 0)
	for _, item := range m.workspaces {
		if item.OrgID != orgID {
			continue
		}
		if item.Kind == domain.WorkspaceKindPersonal {
			if item.OwnerUserID != viewerUserID {
				continue
			}
		} else if !m.isWorkspaceMemberLocked(item.ID, viewerUserID) {
			continue
		}
		items = append(items, cloneWorkspace(item))
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].CreatedAt.Equal(items[j].CreatedAt) {
			return items[i].ID < items[j].ID
		}
		return items[i].CreatedAt.Before(items[j].CreatedAt)
	})
	return items, nil
}

func (m *Memory) EnsureTeamWorkspace(
	_ context.Context,
	orgID, actorUserID, runtimeProfileID string,
) (domain.Workspace, bool, error) {
	orgID = strings.TrimSpace(orgID)
	actorUserID = strings.TrimSpace(actorUserID)
	runtimeProfileID = strings.TrimSpace(runtimeProfileID)
	if orgID == "" || actorUserID == "" || runtimeProfileID == "" {
		return domain.Workspace{}, false, ErrValidation
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.workspaces == nil {
		m.workspaces = make(map[string]domain.Workspace)
	}
	if m.workspaceMembers == nil {
		m.workspaceMembers = make(map[string]domain.WorkspaceMembership)
	}
	now := time.Now().UTC()
	item := domain.Workspace{
		ID:               uuid.NewString(),
		OrgID:            orgID,
		Kind:             domain.WorkspaceKindTeam,
		RuntimeProfileID: runtimeProfileID,
		DesiredState:     domain.WorkspaceDesiredStopped,
		ObservedState:    domain.WorkspaceObservedStopped,
		CreatedAt:        now,
		UpdatedAt:        now,
	}
	m.workspaces[item.ID] = item
	member := domain.WorkspaceMembership{
		OrgID: orgID, WorkspaceID: item.ID, UserID: actorUserID,
		Role: domain.WorkspaceMemberRoleOwner, CreatedAt: now,
	}
	m.workspaceMembers[memberKey(item.ID, actorUserID)] = member
	return cloneWorkspace(item), true, nil
}

func memberKey(workspaceID, userID string) string {
	return workspaceID + "|" + userID
}

func (m *Memory) isWorkspaceMemberLocked(workspaceID, userID string) bool {
	if m.workspaceMembers == nil {
		return false
	}
	_, ok := m.workspaceMembers[memberKey(workspaceID, userID)]
	return ok
}

func (m *Memory) isWorkspaceOwnerLocked(orgID, workspaceID, userID string) bool {
	member := m.workspaceMembers[memberKey(workspaceID, userID)]
	return member.OrgID == orgID && member.Role == domain.WorkspaceMemberRoleOwner && m.users[userID].OrgID == orgID
}

func (m *Memory) UserCanAccessWorkspace(
	_ context.Context, orgID, workspaceID, userID string,
) (bool, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	item, ok := m.workspaces[workspaceID]
	if !ok || item.OrgID != orgID {
		return false, ErrNotFound
	}
	if item.Kind == domain.WorkspaceKindPersonal {
		return item.OwnerUserID == userID, nil
	}
	return m.isWorkspaceMemberLocked(workspaceID, userID), nil
}

func (m *Memory) ListWorkspaceMembers(
	_ context.Context, orgID, workspaceID string,
) ([]domain.WorkspaceMembership, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	item, ok := m.workspaces[workspaceID]
	if !ok || item.OrgID != orgID {
		return nil, ErrNotFound
	}
	if item.Kind != domain.WorkspaceKindTeam {
		return nil, ErrValidation
	}
	out := make([]domain.WorkspaceMembership, 0)
	for _, member := range m.workspaceMembers {
		if member.WorkspaceID == workspaceID && member.OrgID == orgID {
			out = append(out, member)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAt.Before(out[j].CreatedAt)
	})
	return out, nil
}

func (m *Memory) AddWorkspaceMember(
	_ context.Context, orgID, workspaceID, actorUserID, userID, role string,
) (domain.WorkspaceMembership, error) {
	userID = strings.TrimSpace(userID)
	role = strings.TrimSpace(role)
	if role == "" {
		role = domain.WorkspaceMemberRoleMember
	}
	if role != domain.WorkspaceMemberRoleOwner && role != domain.WorkspaceMemberRoleMember {
		return domain.WorkspaceMembership{}, ErrValidation
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	item, ok := m.workspaces[workspaceID]
	if !ok || item.OrgID != orgID {
		return domain.WorkspaceMembership{}, ErrNotFound
	}
	if item.Kind != domain.WorkspaceKindTeam {
		return domain.WorkspaceMembership{}, ErrValidation
	}
	if !m.isWorkspaceOwnerLocked(orgID, workspaceID, actorUserID) {
		return domain.WorkspaceMembership{}, ErrForbidden
	}
	if role == domain.WorkspaceMemberRoleOwner && m.users[userID].OrgID != orgID {
		return domain.WorkspaceMembership{}, ErrNotFound
	}
	key := memberKey(workspaceID, userID)
	member, exists := m.workspaceMembers[key]
	if !exists {
		member = domain.WorkspaceMembership{
			OrgID: orgID, WorkspaceID: workspaceID, UserID: userID, CreatedAt: time.Now().UTC(),
		}
	}
	if role == domain.WorkspaceMemberRoleMember && m.isLastWorkspaceOwnerLocked(member) {
		return domain.WorkspaceMembership{}, ErrConflict
	}
	member.Role = role
	m.workspaceMembers[key] = member
	return member, nil
}

func (m *Memory) RemoveWorkspaceMember(
	_ context.Context, orgID, workspaceID, actorUserID, userID string,
) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	item, ok := m.workspaces[workspaceID]
	if !ok || item.OrgID != orgID {
		return ErrNotFound
	}
	if item.Kind != domain.WorkspaceKindTeam {
		return ErrValidation
	}
	if !m.isWorkspaceOwnerLocked(orgID, workspaceID, actorUserID) {
		return ErrForbidden
	}
	key := memberKey(workspaceID, userID)
	member, ok := m.workspaceMembers[key]
	if !ok {
		return ErrNotFound
	}
	if m.isLastWorkspaceOwnerLocked(member) {
		return ErrConflict
	}
	delete(m.workspaceMembers, key)
	return nil
}

func (m *Memory) isLastWorkspaceOwnerLocked(target domain.WorkspaceMembership) bool {
	if !m.isWorkspaceOwnerLocked(target.OrgID, target.WorkspaceID, target.UserID) {
		return false
	}
	for _, member := range m.workspaceMembers {
		if member.OrgID == target.OrgID && member.WorkspaceID == target.WorkspaceID &&
			member.UserID != target.UserID && member.Role == domain.WorkspaceMemberRoleOwner &&
			m.users[member.UserID].OrgID == target.OrgID {
			return false
		}
	}
	return true
}

func (m *Memory) SetWorkspaceDesiredState(
	_ context.Context,
	orgID, workspaceID, actorUserID, desired string,
) (domain.Workspace, error) {
	if desired != domain.WorkspaceDesiredRunning && desired != domain.WorkspaceDesiredStopped {
		return domain.Workspace{}, ErrValidation
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	item, ok := m.workspaces[workspaceID]
	if !ok || item.OrgID != orgID {
		return domain.Workspace{}, ErrNotFound
	}
	if item.Kind == domain.WorkspaceKindPersonal {
		if item.OwnerUserID != actorUserID {
			return domain.Workspace{}, ErrForbidden
		}
	} else if !m.isWorkspaceMemberLocked(workspaceID, actorUserID) {
		return domain.Workspace{}, ErrForbidden
	}
	if item.DesiredState == desired {
		switch desired {
		case domain.WorkspaceDesiredRunning:
			if item.ObservedState == domain.WorkspaceObservedStarting ||
				item.ObservedState == domain.WorkspaceObservedReady {
				now := time.Now().UTC()
				item.LastActivityAt = &now
				m.workspaces[workspaceID] = item
				return cloneWorkspace(item), nil
			}
		case domain.WorkspaceDesiredStopped:
			if item.ObservedState == domain.WorkspaceObservedStopping ||
				item.ObservedState == domain.WorkspaceObservedStopped {
				return cloneWorkspace(item), nil
			}
		}
	}
	now := time.Now().UTC()
	item.DesiredState = desired
	item.Generation++
	item.LastError = ""
	item.UpdatedAt = now
	if desired == domain.WorkspaceDesiredRunning {
		item.ObservedState = domain.WorkspaceObservedStarting
		if item.WorkloadID == "" {
			item.WorkloadID = item.ID
		}
	} else {
		item.ObservedState = domain.WorkspaceObservedStopping
	}
	item.LastActivityAt = &now
	m.workspaces[workspaceID] = item
	return cloneWorkspace(item), nil
}

func (m *Memory) ApplyWorkspaceObservation(
	_ context.Context,
	orgID, workspaceID string,
	obs domain.WorkspaceObservation,
) (domain.Workspace, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	item, ok := m.workspaces[workspaceID]
	if !ok || item.OrgID != orgID {
		return domain.Workspace{}, ErrNotFound
	}
	if item.Generation != obs.ExpectedGeneration {
		return cloneWorkspace(item), nil
	}
	now := time.Now().UTC()
	if obs.ObservedState != "" {
		item.ObservedState = obs.ObservedState
	}
	item.ObservedGen = obs.ObservedGen
	if obs.NodeID != "" {
		item.NodeID = obs.NodeID
	}
	if obs.WorkloadID != "" || obs.ObservedState == domain.WorkspaceObservedStopped {
		item.WorkloadID = obs.WorkloadID
	}
	if obs.VolumeID != "" {
		item.VolumeID = obs.VolumeID
	}
	item.LastError = strings.TrimSpace(obs.LastError)
	item.UpdatedAt = now
	if obs.Ready || obs.ObservedState == domain.WorkspaceObservedReady {
		item.LastActivityAt = &now
	}
	m.workspaces[workspaceID] = item
	return cloneWorkspace(item), nil
}
