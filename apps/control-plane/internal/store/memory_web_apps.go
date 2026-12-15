package store

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

func (m *Memory) RegisterWorkspaceWebApp(
	_ context.Context,
	orgID, workspaceID, actorUserID string,
	port int,
	label string,
) (domain.WorkspaceWebApp, error) {
	if port < 1024 || port > 65535 {
		return domain.WorkspaceWebApp{}, ErrValidation
	}
	label = strings.TrimSpace(label)
	if len([]rune(label)) > 80 {
		return domain.WorkspaceWebApp{}, ErrValidation
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	item, ok := m.workspaces[workspaceID]
	if !ok || item.OrgID != orgID {
		return domain.WorkspaceWebApp{}, ErrNotFound
	}
	if item.Kind == domain.WorkspaceKindPersonal {
		if item.OwnerUserID != actorUserID {
			return domain.WorkspaceWebApp{}, ErrForbidden
		}
	} else if !m.isWorkspaceMemberLocked(workspaceID, actorUserID) {
		return domain.WorkspaceWebApp{}, ErrForbidden
	}
	if m.workspaceWebApps == nil {
		m.workspaceWebApps = make(map[string]domain.WorkspaceWebApp)
	}
	for _, app := range m.workspaceWebApps {
		if app.WorkspaceID == workspaceID && app.Port == port {
			return app, nil
		}
	}
	app := domain.WorkspaceWebApp{
		ID: uuid.NewString(), OrgID: orgID, WorkspaceID: workspaceID,
		Port: port, Label: label, CreatedBy: actorUserID, CreatedAt: time.Now().UTC(),
	}
	m.workspaceWebApps[app.ID] = app
	return app, nil
}

func (m *Memory) ListWorkspaceWebApps(
	_ context.Context, orgID, workspaceID, actorUserID string,
) ([]domain.WorkspaceWebApp, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	item, ok := m.workspaces[workspaceID]
	if !ok || item.OrgID != orgID {
		return nil, ErrNotFound
	}
	if item.Kind == domain.WorkspaceKindPersonal {
		if item.OwnerUserID != actorUserID {
			return nil, ErrForbidden
		}
	} else if !m.isWorkspaceMemberLocked(workspaceID, actorUserID) {
		return nil, ErrForbidden
	}
	out := make([]domain.WorkspaceWebApp, 0)
	for _, app := range m.workspaceWebApps {
		if app.WorkspaceID == workspaceID && app.OrgID == orgID {
			out = append(out, app)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Port < out[j].Port })
	return out, nil
}

func (m *Memory) GetWorkspaceWebAppByPort(
	_ context.Context, orgID, workspaceID string, port int,
) (domain.WorkspaceWebApp, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	for _, app := range m.workspaceWebApps {
		if app.OrgID == orgID && app.WorkspaceID == workspaceID && app.Port == port {
			return app, nil
		}
	}
	return domain.WorkspaceWebApp{}, ErrNotFound
}
