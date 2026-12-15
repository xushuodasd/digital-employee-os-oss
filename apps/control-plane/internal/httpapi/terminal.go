package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/coder/websocket"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/terminal"
	"github.com/deos/control-plane/internal/workspace"
	"github.com/google/uuid"
)

func WithTerminalHub(hub *terminal.Hub) Option {
	return func(h *Handlers) { h.terminalHub = hub }
}

func WithTerminalEnabled(enabled bool) Option {
	return func(h *Handlers) { h.terminalDisabled = !enabled }
}

func (m *workspaceHandlers) terminalEnabled(w http.ResponseWriter, r *http.Request) bool {
	if m.terminalDisabled {
		writeError(w, http.StatusServiceUnavailable, "TERMINAL_DISABLED", "workspace terminal access is disabled", traceIDFrom(r.Context()))
		return false
	}
	return true
}

func (m *workspaceHandlers) createTerminalSession(w http.ResponseWriter, r *http.Request) {
	defer m.lockTerminalWorkspace(r)()
	ws, ok := m.loadOwnedWorkspace(w, r)
	if !ok {
		return
	}
	if !m.terminalEnabled(w, r) {
		return
	}
	claims := claimsFrom(r.Context())
	if m.terminalHub == nil {
		writeError(w, http.StatusServiceUnavailable, "TERMINAL_UNAVAILABLE",
			"terminal sessions are not configured", traceIDFrom(r.Context()))
		return
	}
	id := uuid.NewString()
	ws, ok = m.beginWorkspaceInteraction(w, r, ws, claims.Subject, id, workspace.ActivityTerminal)
	if !ok {
		return
	}
	workloadID := strings.TrimSpace(ws.WorkloadID)
	if workloadID == "" {
		workloadID = ws.ID
	}
	session, err := m.terminalHub.Create(terminal.CreateInput{
		ID:          id,
		OrgID:       ws.OrgID,
		WorkspaceID: ws.ID,
		UserID:      claims.Subject,
		WorkloadID:  workloadID,
		Generation:  ws.Generation,
		Authorize: func() error {
			user, err := m.store.GetUser(r.Context(), ws.OrgID, claims.Subject)
			if err != nil {
				return err
			}
			if user.Status != "active" {
				return terminal.ErrForbidden
			}
			return nil
		},
	})
	if err != nil {
		m.releaseWorkspaceInteraction(r.Context(), newWorkspaceActivity(ws, claims.Subject, id, workspace.ActivityTerminal))
		if errors.Is(err, terminal.ErrForbidden) {
			m.writeTerminalError(w, r, err)
			return
		}
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return
	}
	_ = m.store.AppendAudit(r.Context(), store.AuditRecord{
		OrgID:        ws.OrgID,
		ActorID:      claims.Subject,
		Action:       "terminal.open",
		ResourceType: "workspace",
		ResourceID:   ws.ID,
		TraceID:      traceIDFrom(r.Context()),
		Payload:      []byte(`{"sessionId":"` + session.ID + `"}`),
	})
	writeJSON(w, http.StatusCreated, map[string]any{
		"id":          session.ID,
		"workspaceId": session.WorkspaceID,
		"expiresAt":   session.ExpiresAt,
		"token":       session.Token,
		"websocketPath": "/v1/orgs/" + url.PathEscape(ws.OrgID) +
			"/workspaces/" + url.PathEscape(ws.ID) +
			"/terminal-sessions/" + url.PathEscape(session.ID) + "/ws",
	})
}

func (m *workspaceHandlers) lockTerminalWorkspace(r *http.Request) func() {
	workspaceID, err := uuid.Parse(r.PathValue("workspaceId"))
	if m.terminalHub == nil || err != nil {
		return func() {}
	}
	return m.terminalHub.LockWorkspace(r.PathValue("orgId"), workspaceID.String())
}

func (m *workspaceHandlers) closeTerminalSession(w http.ResponseWriter, r *http.Request) {
	ws, ok := m.loadOwnedWorkspace(w, r)
	if !ok {
		return
	}
	claims := claimsFrom(r.Context())
	sessionID := r.PathValue("sessionId")
	if _, err := uuid.Parse(sessionID); err != nil {
		writeError(w, http.StatusNotFound, "TERMINAL_SESSION_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	if m.terminalHub == nil {
		writeError(w, http.StatusServiceUnavailable, "TERMINAL_UNAVAILABLE",
			"terminal sessions are not configured", traceIDFrom(r.Context()))
		return
	}
	session, err := m.terminalHub.Close(sessionID, ws.OrgID, claims.Subject, "client_close")
	if err != nil {
		m.writeTerminalError(w, r, err)
		return
	}
	m.releaseWorkspaceInteraction(r.Context(), terminalWorkspaceActivity(session))
	_ = m.store.AppendAudit(r.Context(), store.AuditRecord{
		OrgID:        ws.OrgID,
		ActorID:      claims.Subject,
		Action:       "terminal.close",
		ResourceType: "workspace",
		ResourceID:   ws.ID,
		TraceID:      traceIDFrom(r.Context()),
		Payload:      []byte(`{"sessionId":"` + session.ID + `","reason":"client_close"}`),
	})
	writeJSON(w, http.StatusOK, session)
}

func (m *workspaceHandlers) terminalSessionWS(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	workspaceID := r.PathValue("workspaceId")
	sessionID := r.PathValue("sessionId")
	if _, err := uuid.Parse(workspaceID); err != nil {
		writeError(w, http.StatusNotFound, "TERMINAL_SESSION_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	if _, err := uuid.Parse(sessionID); err != nil {
		writeError(w, http.StatusNotFound, "TERMINAL_SESSION_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	if m.terminalHub == nil {
		writeError(w, http.StatusServiceUnavailable, "TERMINAL_UNAVAILABLE",
			"terminal proxy is not configured", traceIDFrom(r.Context()))
		return
	}
	token := terminalTokenFromRequest(r)
	if token == "" {
		writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "missing terminal token", traceIDFrom(r.Context()))
		return
	}
	if !m.terminalEnabled(w, r) {
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	session, err := m.terminalHub.ClaimByToken(sessionID, token, cancel)
	if err != nil {
		m.writeTerminalError(w, r, err)
		return
	}
	closeReason := "disconnected"
	defer func() {
		_, _ = m.terminalHub.Close(sessionID, session.OrgID, session.UserID, closeReason)
	}()
	activity := terminalWorkspaceActivity(session)
	defer m.releaseWorkspaceInteraction(ctx, activity)
	if session.OrgID != orgID || session.WorkspaceID != workspaceID {
		closeReason = "path_mismatch"
		writeError(w, http.StatusForbidden, "FORBIDDEN", "session path mismatch", traceIDFrom(r.Context()))
		return
	}
	ws, err := m.store.GetWorkspace(ctx, orgID, workspaceID)
	if err != nil || ws.ID != session.WorkspaceID {
		m.writeStoreError(w, r, store.ErrNotFound, "WORKSPACE_NOT_FOUND")
		return
	}
	allowed, err := m.store.UserCanAccessWorkspace(ctx, orgID, workspaceID, session.UserID)
	if err != nil || !allowed {
		closeReason = "access_revoked"
		m.writeStoreError(w, r, store.ErrNotFound, "WORKSPACE_NOT_FOUND")
		return
	}
	user, err := m.store.GetUser(ctx, orgID, session.UserID)
	if err != nil || user.Status != "active" {
		closeReason = "access_revoked"
		m.writeStoreError(w, r, store.ErrNotFound, "WORKSPACE_NOT_FOUND")
		return
	}
	if session.Generation != ws.Generation || ws.DesiredState != domain.WorkspaceDesiredRunning {
		closeReason = "generation_mismatch"
		writeError(w, http.StatusConflict, "WORKSPACE_GENERATION_MISMATCH",
			"workspace changed; create a new terminal session", traceIDFrom(r.Context()))
		return
	}
	if ctx.Err() != nil {
		m.writeTerminalError(w, r, terminal.ErrExpired)
		return
	}
	if err := m.renewWorkspaceInteraction(ctx, activity); err != nil {
		m.writeWorkspaceInteractionError(w, r, workspace.ActivityTerminal, err)
		return
	}

	origin := strings.TrimSpace(r.Header.Get("Origin"))
	accept := &websocket.AcceptOptions{
		Subprotocols: []string{"deos.terminal.v1"},
	}
	if origin != "" {
		accept.OriginPatterns = []string{originHostPattern(r)}
	} else {
		accept.OriginPatterns = []string{"*"}
	}
	browser, err := websocket.Accept(w, r, accept)
	if err != nil {
		closeReason = "accept_failed"
		return
	}
	defer browser.CloseNow()

	nodeURL, err := m.nodePTYURL(session.WorkloadID, orgID)
	if err != nil {
		_ = writeWSJSON(ctx, browser, map[string]string{"type": "error", "message": err.Error()})
		return
	}
	dialCtx, cancelDial := context.WithTimeout(ctx, 15*time.Second)
	nodeConn, _, err := websocket.Dial(dialCtx, nodeURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"X-Deos-Internal-Token": []string{m.nodeAgentToken}},
	})
	cancelDial()
	if err != nil {
		_ = writeWSJSON(ctx, browser, map[string]string{
			"type": "error", "message": "node terminal unavailable",
		})
		return
	}
	defer nodeConn.CloseNow()

	errCh := make(chan error, 2)
	go proxyWS(ctx, browser, nodeConn, errCh)
	go proxyWS(ctx, nodeConn, browser, errCh)
	go watchWorkspaceInteraction(ctx, cancel, workspaceActivityInterval, func(check context.Context) bool {
		// The read proxy must be running to receive the browser's pong.
		if browser.Ping(check) != nil {
			return false
		}
		ws, err := m.store.GetWorkspace(check, session.OrgID, session.WorkspaceID)
		if err != nil || ws.Generation != session.Generation || ws.DesiredState != domain.WorkspaceDesiredRunning {
			return false
		}
		allowed, err := m.store.UserCanAccessWorkspace(check, session.OrgID, session.WorkspaceID, session.UserID)
		return err == nil && allowed && m.workspaceWebAccountActive(check, session.OrgID, session.UserID) &&
			m.renewWorkspaceInteraction(check, activity) == nil
	})
	select {
	case <-ctx.Done():
	case <-errCh:
	}
	cancel()
}

func terminalWorkspaceActivity(session terminal.Session) workspace.ActivityLease {
	return workspace.ActivityLease{
		OrgID: session.OrgID, WorkspaceID: session.WorkspaceID, WorkloadID: session.WorkloadID,
		Generation: session.Generation, ActorID: session.UserID, ID: session.ID, Kind: workspace.ActivityTerminal,
	}
}

func (m *workspaceHandlers) nodePTYURL(workloadID, orgID string) (string, error) {
	if m.workspaceNodeBase == "" {
		return "", errors.New("NODE_AGENT_URL is not configured")
	}
	u, err := url.Parse(m.workspaceNodeBase)
	if err != nil {
		return "", err
	}
	switch u.Scheme {
	case "http":
		u.Scheme = "ws"
	case "https":
		u.Scheme = "wss"
	}
	u.Path = "/v1/workloads/" + url.PathEscape(workloadID) + "/pty"
	u.RawQuery = "orgId=" + url.QueryEscape(orgID)
	return u.String(), nil
}

func proxyWS(ctx context.Context, dst, src *websocket.Conn, errCh chan<- error) {
	for {
		msgType, data, err := src.Read(ctx)
		if err != nil {
			errCh <- err
			return
		}
		writeCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		err = dst.Write(writeCtx, msgType, data)
		cancel()
		if err != nil {
			errCh <- err
			return
		}
	}
}

func writeWSJSON(ctx context.Context, conn *websocket.Conn, payload any) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	writeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return conn.Write(writeCtx, websocket.MessageText, raw)
}

func terminalTokenFromRequest(r *http.Request) string {
	if proto := strings.TrimSpace(r.Header.Get("Sec-WebSocket-Protocol")); proto != "" {
		parts := strings.Split(proto, ",")
		for i := range parts {
			parts[i] = strings.TrimSpace(parts[i])
		}
		if len(parts) >= 2 && parts[0] == "deos.terminal.v1" {
			return parts[1]
		}
		for _, part := range parts {
			if part != "deos.terminal.v1" && part != "" {
				return part
			}
		}
	}
	return strings.TrimSpace(r.URL.Query().Get("ticket"))
}

func originHostPattern(r *http.Request) string {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return "*"
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return "*"
	}
	return u.Scheme + "://" + u.Host
}

func (m *workspaceHandlers) writeTerminalError(w http.ResponseWriter, r *http.Request, err error) {
	traceID := traceIDFrom(r.Context())
	switch {
	case errors.Is(err, terminal.ErrNotFound):
		writeError(w, http.StatusNotFound, "TERMINAL_SESSION_NOT_FOUND", "not found", traceID)
	case errors.Is(err, terminal.ErrForbidden):
		writeError(w, http.StatusForbidden, "FORBIDDEN", "forbidden", traceID)
	case errors.Is(err, terminal.ErrExpired):
		writeError(w, http.StatusGone, "TERMINAL_SESSION_EXPIRED", "session expired", traceID)
	case errors.Is(err, terminal.ErrConflict):
		writeError(w, http.StatusConflict, "TERMINAL_SESSION_IN_USE", "session already connected", traceID)
	default:
		m.logger.Error("terminal request failed", "err", err, "trace_id", traceID)
		writeError(w, http.StatusInternalServerError, "INTERNAL", "internal error", traceID)
	}
}
