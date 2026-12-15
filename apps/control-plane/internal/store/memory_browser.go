package store

import (
	"context"
	"sort"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

// CreateBrowserSession 在指定设备上开一个共享浏览器会话。
// 会话只做状态编排，真正的浏览器实例运行在用户本机，由设备随后上报 CDP 端点。
func (m *Memory) CreateBrowserSession(
	_ context.Context,
	orgID, userID string,
	input domain.BrowserSessionInput,
) (domain.BrowserSession, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	device, ok := m.workbuddyDevices[input.DeviceID]
	if !ok || device.OrgID != orgID || device.Status != domain.WorkBuddyDeviceActive {
		return domain.BrowserSession{}, ErrNotFound
	}
	now := time.Now().UTC()
	viewport := input.Viewport
	if len(viewport) == 0 {
		viewport = []byte(`{}`)
	}
	session := domain.BrowserSession{
		ID:         uuid.NewString(),
		OrgID:      orgID,
		DeviceID:   input.DeviceID,
		TaskID:     input.TaskID,
		CreatedBy:  userID,
		Status:     domain.BrowserSessionCreating,
		CurrentURL: input.CurrentURL,
		Viewport:   viewport,
		CreatedAt:  now,
		UpdatedAt:  now,
	}
	m.browserSessions[session.ID] = session
	return session, nil
}

// ListBrowserSessions 返回租户会话，可按设备过滤，最近创建优先。
func (m *Memory) ListBrowserSessions(
	_ context.Context,
	orgID, deviceID string,
	limit int,
) ([]domain.BrowserSession, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	items := make([]domain.BrowserSession, 0)
	for _, session := range m.browserSessions {
		if session.OrgID != orgID {
			continue
		}
		if deviceID != "" && session.DeviceID != deviceID {
			continue
		}
		items = append(items, session)
	}
	sort.Slice(items, func(i, j int) bool { return items[i].CreatedAt.After(items[j].CreatedAt) })
	if limit > 0 && len(items) > limit {
		items = items[:limit]
	}
	return items, nil
}

// GetBrowserSession 读取单个会话。
func (m *Memory) GetBrowserSession(
	_ context.Context,
	orgID, sessionID string,
) (domain.BrowserSession, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	session, ok := m.browserSessions[sessionID]
	if !ok || session.OrgID != orgID {
		return domain.BrowserSession{}, ErrNotFound
	}
	return session, nil
}

// ReportBrowserSession 设备上报 CDP 端点与页面状态；上报 active 即视为浏览器已就绪。
func (m *Memory) ReportBrowserSession(
	_ context.Context,
	orgID, deviceID, sessionID string,
	report domain.BrowserSessionReport,
) (domain.BrowserSession, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	session, ok := m.browserSessions[sessionID]
	if !ok || session.OrgID != orgID || session.DeviceID != deviceID {
		return domain.BrowserSession{}, ErrNotFound
	}
	if domain.IsTerminalBrowserSession(session.Status) {
		return domain.BrowserSession{}, ErrConflict
	}
	switch report.Status {
	case domain.BrowserSessionActive, domain.BrowserSessionPaused, domain.BrowserSessionClosed:
	default:
		if report.Status != "" {
			return domain.BrowserSession{}, ErrValidation
		}
	}

	now := time.Now().UTC()
	// 真人接管期间设备只允许刷页面状态，不允许把会话改回 active。
	if session.Status == domain.BrowserSessionTakenOver &&
		report.Status != domain.BrowserSessionClosed {
		report.Status = ""
	}
	if report.CDPEndpoint != "" {
		session.CDPEndpoint = report.CDPEndpoint
	}
	if report.WSURL != "" {
		session.WSURL = report.WSURL
	}
	if report.CurrentURL != "" {
		session.CurrentURL = report.CurrentURL
	}
	if report.Title != "" {
		session.Title = report.Title
	}
	if len(report.Viewport) > 0 {
		session.Viewport = report.Viewport
	}
	if report.Status != "" {
		session.Status = report.Status
		if report.Status == domain.BrowserSessionClosed {
			session.ClosedAt = &now
			session.TakeoverBy = ""
			session.TakeoverAt = nil
		}
	}
	session.UpdatedAt = now
	m.browserSessions[sessionID] = session
	return session, nil
}

// TakeoverBrowserSession 真人接管或释放会话。
// 接管期间 AI 下发的动作应排队，直到真人释放并恢复 active。
func (m *Memory) TakeoverBrowserSession(
	_ context.Context,
	orgID, sessionID, actorID string,
	takeover bool,
) (domain.BrowserSession, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	session, ok := m.browserSessions[sessionID]
	if !ok || session.OrgID != orgID {
		return domain.BrowserSession{}, ErrNotFound
	}
	if domain.IsTerminalBrowserSession(session.Status) {
		return domain.BrowserSession{}, ErrConflict
	}
	now := time.Now().UTC()
	if takeover {
		if session.Status == domain.BrowserSessionTakenOver {
			return session, nil
		}
		session.Status = domain.BrowserSessionTakenOver
		session.TakeoverBy = actorID
		session.TakeoverAt = &now
	} else {
		if session.Status != domain.BrowserSessionTakenOver {
			return session, nil
		}
		session.Status = domain.BrowserSessionActive
		session.TakeoverBy = ""
		session.TakeoverAt = nil
	}
	session.UpdatedAt = now
	m.browserSessions[sessionID] = session
	return session, nil
}

// CloseBrowserSession 关闭会话；重复关闭保持幂等。
func (m *Memory) CloseBrowserSession(
	_ context.Context,
	orgID, sessionID, actorID, traceID, ip string,
) (domain.BrowserSession, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	session, ok := m.browserSessions[sessionID]
	if !ok || session.OrgID != orgID {
		return domain.BrowserSession{}, ErrNotFound
	}
	if domain.IsTerminalBrowserSession(session.Status) {
		return session, nil
	}
	now := time.Now().UTC()
	session.Status = domain.BrowserSessionClosed
	session.TakeoverBy = ""
	session.TakeoverAt = nil
	session.ClosedAt = &now
	session.UpdatedAt = now
	m.browserSessions[sessionID] = session
	m.addAuditWithIPLocked(
		orgID, actorID, "browser.session.close", "browser_session", sessionID, "", traceID, ip,
	)
	return session, nil
}
