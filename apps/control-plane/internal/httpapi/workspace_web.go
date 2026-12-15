package httpapi

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/workspace"
	"github.com/google/uuid"
)

const (
	workspaceWebTicketTTL   = 60 * time.Second
	workspaceWebSessionTTL  = 60 * time.Minute
	workspaceWebCookieName  = "deos_web_session"
	workspaceWebEnterPath   = "/__deos/enter"
	workspaceWebTransportMs = 100
)

// personalProgramBasePolicy sandboxes program responses. Keep its sandbox token
// set (allow-forms allow-scripts allow-same-origin) in sync with the iframe
// sandbox attribute in apps/shell/src/personal-apps/PersonalProgramHost.tsx.
const personalProgramBasePolicy = "sandbox allow-forms allow-scripts allow-same-origin; default-src 'self'; connect-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' data: blob:; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors "
const personalProgramContentSecurityPolicy = personalProgramBasePolicy + "'none'"

var (
	errWebSessionNotFound = errors.New("web session not found")
	errWebSessionExpired  = errors.New("web session expired")
	errWebTicketInvalid   = errors.New("web ticket invalid")
	errWebFrameForbidden  = errors.New("web frame origin forbidden")
)

// WithWorkspaceWeb enables the isolated origin used by workspace web entries.
// The template must contain {id}, for example http://ws-{id}.localhost:15375.
func WithWorkspaceWeb(origin string) Option {
	return func(h *Handlers) { h.workspaceWebOrigin = strings.TrimSpace(origin) }
}

type workspaceWebSession struct {
	domain.WorkspaceWebSession
	program         *personalProgramWebTarget
	ticketHash      string
	ticketExpiresAt time.Time
	cookieHash      string
	activeRequests  map[context.Context]context.CancelFunc
}

type workspaceWebHub struct {
	mu         sync.Mutex
	sessions   map[string]*workspaceWebSession
	template   string
	hostPrefix string
	hostSuffix string
	secure     bool
}

// newWorkspaceWebHub parses an origin template such as
// "http://ws-{id}.localhost:15375" into the host prefix/suffix used to route
// app-origin requests. The {id} placeholder becomes the session ID. Host
// templates contain braces, which net/url rejects, so parse them directly.
func newWorkspaceWebHub(template string) (*workspaceWebHub, bool) {
	template = strings.TrimSpace(template)
	scheme, rest, found := strings.Cut(template, "://")
	if !found || (scheme != "http" && scheme != "https") {
		return nil, false
	}
	hostPort := rest
	if index := strings.IndexAny(hostPort, "/?#"); index >= 0 {
		return nil, false
	}
	hostname := hostPort
	if host, _, err := net.SplitHostPort(hostPort); err == nil {
		hostname = host
	}
	hostname = strings.ToLower(hostname)
	index := strings.Index(hostname, "{id}")
	if index < 0 {
		return nil, false
	}
	prefix := hostname[:index]
	suffix := hostname[index+len("{id}"):]
	if prefix == "" && suffix == "" {
		return nil, false
	}
	return &workspaceWebHub{
		sessions:   make(map[string]*workspaceWebSession),
		template:   template,
		hostPrefix: prefix,
		hostSuffix: suffix,
		secure:     scheme == "https",
	}, true
}

func (hub *workspaceWebHub) origin(sessionID string) string {
	return strings.ReplaceAll(hub.template, "{id}", sessionID)
}

func (hub *workspaceWebHub) matchesHost(host string) bool {
	_, ok := hub.sessionIDFromHost(host)
	return ok
}

func (hub *workspaceWebHub) sessionIDFromHost(host string) (string, bool) {
	if host == "" {
		return "", false
	}
	if trimmed, _, err := net.SplitHostPort(host); err == nil {
		host = trimmed
	}
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	if !strings.HasPrefix(host, hub.hostPrefix) || !strings.HasSuffix(host, hub.hostSuffix) {
		return "", false
	}
	middle := host[len(hub.hostPrefix) : len(host)-len(hub.hostSuffix)]
	if _, err := uuid.Parse(middle); err != nil {
		return "", false
	}
	return middle, true
}

func (hub *workspaceWebHub) create(session domain.WorkspaceWebSession, ticket string, program *personalProgramWebTarget) domain.WorkspaceWebSession {
	hub.mu.Lock()
	defer hub.mu.Unlock()
	if hub.sessions == nil {
		hub.sessions = make(map[string]*workspaceWebSession)
	}
	now := time.Now().UTC()
	for id, item := range hub.sessions {
		if now.After(item.ExpiresAt) {
			hub.removeLocked(id)
		}
	}
	hub.sessions[session.ID] = &workspaceWebSession{
		WorkspaceWebSession: session,
		program:             program,
		ticketHash:          PATTokenHash(ticket),
		ticketExpiresAt:     session.TicketExpiresAt,
	}
	session.Ticket = ticket
	session.Origin = hub.origin(session.ID)
	session.EntryURL = session.Origin + workspaceWebEnterPath + "?ticket=" + url.QueryEscape(ticket)
	return session
}

func (hub *workspaceWebHub) removeLocked(sessionID string) {
	if session, ok := hub.sessions[sessionID]; ok {
		delete(hub.sessions, sessionID)
		for _, cancel := range session.activeRequests {
			cancel()
		}
	}
}

// An empty workspace ID revokes this account's sessions throughout the organization.
func (hub *workspaceWebHub) revoke(orgID, workspaceID, userID string) {
	hub.mu.Lock()
	defer hub.mu.Unlock()
	for id, session := range hub.sessions {
		if session.OrgID == orgID && session.UserID == userID && (workspaceID == "" || session.WorkspaceID == workspaceID) {
			hub.removeLocked(id)
		}
	}
}

func (hub *workspaceWebHub) revokeBeforeGeneration(orgID, workspaceID string, generation int64) {
	hub.mu.Lock()
	defer hub.mu.Unlock()
	for id, session := range hub.sessions {
		if session.program == nil && session.OrgID == orgID && session.WorkspaceID == workspaceID && session.Generation < generation {
			hub.removeLocked(id)
		}
	}
}

func (m *workspaceHandlers) revokeWorkspaceWebUser(orgID, userID string) {
	if m.workspaceWebHub != nil {
		m.workspaceWebHub.revoke(orgID, "", userID)
	}
}

// redeem exchanges the single-use ticket for a host-bound cookie token.
func (hub *workspaceWebHub) redeem(sessionID, ticket, frameOrigin string) (workspaceWebSession, string, error) {
	hub.mu.Lock()
	defer hub.mu.Unlock()
	item, ok := hub.sessions[sessionID]
	if !ok {
		return workspaceWebSession{}, "", errWebSessionNotFound
	}
	now := time.Now().UTC()
	if now.After(item.ExpiresAt) {
		hub.removeLocked(sessionID)
		return workspaceWebSession{}, "", errWebSessionExpired
	}
	if item.ticketHash == "" || now.After(item.ticketExpiresAt) {
		return workspaceWebSession{}, "", errWebTicketInvalid
	}
	if subtle.ConstantTimeCompare([]byte(item.ticketHash), []byte(PATTokenHash(ticket))) != 1 {
		return workspaceWebSession{}, "", errWebTicketInvalid
	}
	if item.program != nil && item.program.frameOrigin != "" && item.program.frameOrigin != frameOrigin {
		return workspaceWebSession{}, "", errWebFrameForbidden
	}
	cookie, err := newWebToken()
	if err != nil {
		return workspaceWebSession{}, "", err
	}
	item.ticketHash = ""
	item.cookieHash = PATTokenHash(cookie)
	out := *item
	out.Ticket = ""
	return out, cookie, nil
}

// Register the request under the same lock that validates the cookie and revokes sessions.
// A request can only proxy with a context that the hub can cancel.
func (hub *workspaceWebHub) beginRequest(ctx context.Context, sessionID, cookie string) (workspaceWebSession, context.Context, func(), bool) {
	if cookie == "" {
		return workspaceWebSession{}, nil, nil, false
	}
	hub.mu.Lock()
	defer hub.mu.Unlock()
	item, ok := hub.sessions[sessionID]
	if !ok {
		return workspaceWebSession{}, nil, nil, false
	}
	if time.Now().UTC().After(item.ExpiresAt) {
		hub.removeLocked(sessionID)
		return workspaceWebSession{}, nil, nil, false
	}
	if item.cookieHash == "" || subtle.ConstantTimeCompare([]byte(item.cookieHash), []byte(PATTokenHash(cookie))) != 1 {
		return workspaceWebSession{}, nil, nil, false
	}
	proxyCtx, cancel := context.WithCancel(ctx)
	if item.activeRequests == nil {
		item.activeRequests = make(map[context.Context]context.CancelFunc)
	}
	item.activeRequests[proxyCtx] = cancel
	out := *item
	out.Ticket = ""
	return out, proxyCtx, func() {
		cancel()
		hub.mu.Lock()
		defer hub.mu.Unlock()
		delete(item.activeRequests, proxyCtx)
	}, true
}

func (m *workspaceHandlers) workspaceWebAccountActive(ctx context.Context, orgID, userID string) bool {
	user, err := m.store.GetUser(ctx, orgID, userID)
	return err == nil && user.Status == "active"
}

func (m *workspaceHandlers) issueWorkspaceWebSession(ctx context.Context, hub *workspaceWebHub, session domain.WorkspaceWebSession, ticket string, program *personalProgramWebTarget) (domain.WorkspaceWebSession, bool) {
	// Register the ticket before checking current authority. A concurrent revocation
	// either removes this ticket or commits first and is visible to the check.
	created := hub.create(session, ticket, program)
	active := m.workspaceWebAccountActive(ctx, session.OrgID, session.UserID)
	if active && program == nil {
		allowed, err := m.store.UserCanAccessWorkspace(ctx, session.OrgID, session.WorkspaceID, session.UserID)
		active = err == nil && allowed
	}
	if !active {
		hub.mu.Lock()
		hub.removeLocked(session.ID)
		hub.mu.Unlock()
		return domain.WorkspaceWebSession{}, false
	}
	return created, true
}

func (m *workspaceHandlers) ensureWebHub() *workspaceWebHub {
	if m.workspaceWebHub == nil && strings.TrimSpace(m.workspaceWebOrigin) != "" {
		hub, ok := newWorkspaceWebHub(m.workspaceWebOrigin)
		if !ok {
			m.logger.Error("invalid WORKSPACE_WEB_ORIGIN", "value", m.workspaceWebOrigin)
			return nil
		}
		m.workspaceWebHub = hub
	}
	return m.workspaceWebHub
}

func (m *workspaceHandlers) listWorkspaceWebApps(w http.ResponseWriter, r *http.Request) {
	ws, ok := m.loadOwnedWorkspace(w, r)
	if !ok {
		return
	}
	claims := claimsFrom(r.Context())
	items, err := m.store.ListWorkspaceWebApps(r.Context(), ws.OrgID, ws.ID, claims.Subject)
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (m *workspaceHandlers) registerWorkspaceWebApp(w http.ResponseWriter, r *http.Request) {
	ws, ok := m.loadOwnedWorkspace(w, r)
	if !ok {
		return
	}
	claims := claimsFrom(r.Context())
	var req struct {
		Port  int    `json:"port"`
		Label string `json:"label"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	app, err := m.store.RegisterWorkspaceWebApp(
		r.Context(), ws.OrgID, ws.ID, claims.Subject, req.Port, req.Label,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusCreated, app)
}

func (m *workspaceHandlers) createWorkspaceWebSession(w http.ResponseWriter, r *http.Request) {
	ws, ok := m.loadOwnedWorkspace(w, r)
	if !ok {
		return
	}
	claims := claimsFrom(r.Context())
	var req struct {
		Port int `json:"port"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	hub := m.ensureWebHub()
	if hub == nil {
		writeError(w, http.StatusServiceUnavailable, "WEB_ENTRY_DISABLED",
			"workspace web entry is not configured", traceIDFrom(r.Context()))
		return
	}
	if _, err := m.store.GetWorkspaceWebAppByPort(r.Context(), ws.OrgID, ws.ID, req.Port); err != nil {
		m.writeStoreError(w, r, err, "WEB_APP_NOT_FOUND")
		return
	}
	ticket, err := newWebToken()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL", "internal error", traceIDFrom(r.Context()))
		return
	}
	sessionID := uuid.NewString()
	ws, ok = m.beginWorkspaceInteraction(w, r, ws, claims.Subject, sessionID, workspace.ActivityWeb)
	if !ok {
		return
	}
	now := time.Now().UTC()
	session := domain.WorkspaceWebSession{
		ID: sessionID, OrgID: ws.OrgID, WorkspaceID: ws.ID, UserID: claims.Subject,
		Port: req.Port, Generation: ws.Generation,
		ExpiresAt: now.Add(workspaceWebSessionTTL), CreatedAt: now,
		TicketExpiresAt: now.Add(workspaceWebTicketTTL),
	}
	created, ok := m.issueWorkspaceWebSession(r.Context(), hub, session, ticket, nil)
	if !ok {
		m.releaseWorkspaceInteraction(r.Context(), newWorkspaceActivity(ws, claims.Subject, sessionID, workspace.ActivityWeb))
		writeError(w, http.StatusForbidden, "FORBIDDEN", "workspace web access was revoked", traceIDFrom(r.Context()))
		return
	}
	_ = m.store.AppendAudit(r.Context(), store.AuditRecord{
		OrgID: ws.OrgID, ActorID: claims.Subject, Action: "workspace.web_session.create",
		ResourceType: "workspace", ResourceID: ws.ID, TraceID: traceIDFrom(r.Context()),
	})
	writeJSON(w, http.StatusCreated, created)
}

// routeWorkspaceWeb sends requests addressed to a session origin to the
// workspace web entry instead of the control-plane API.
func (m *workspaceHandlers) routeWorkspaceWeb(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hub := m.workspaceWebHub
		if hub != nil && hub.matchesHost(r.Host) {
			m.serveWorkspaceWeb(w, r, hub)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (m *workspaceHandlers) serveWorkspaceWeb(w http.ResponseWriter, r *http.Request, hub *workspaceWebHub) {
	sessionID, ok := hub.sessionIDFromHost(r.Host)
	if !ok {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if r.URL.Path == workspaceWebEnterPath {
		m.enterWorkspaceWeb(w, r, hub, sessionID)
		return
	}
	cookie, err := r.Cookie(workspaceWebCookieName)
	if err != nil {
		http.Error(w, "workspace web session required; reopen the app from 七曜 OS", http.StatusUnauthorized)
		return
	}
	session, ctx, endRequest, ok := hub.beginRequest(r.Context(), sessionID, cookie.Value)
	if !ok {
		http.Error(w, "workspace web session expired; reopen the app from 七曜 OS", http.StatusUnauthorized)
		return
	}
	defer endRequest()
	r = r.WithContext(ctx)
	workloadID, status, message := m.authorizeWorkspaceWeb(r, session)
	if status != 0 {
		http.Error(w, message, status)
		return
	}
	if session.program == nil {
		activity := webWorkspaceActivity(session, workloadID)
		if err := m.touchWorkspaceWebInteraction(ctx, activity); err != nil {
			http.Error(w, "workspace activity expired; reopen the app from 七曜 OS", http.StatusConflict)
			return
		}
		proxyCtx, cancel := context.WithCancel(ctx)
		defer cancel()
		request := r
		go watchWorkspaceInteraction(proxyCtx, cancel, workspaceActivityInterval, func(check context.Context) bool {
			_, status, _ := m.authorizeWorkspaceWeb(request.WithContext(check), session)
			return status == 0 && m.renewWorkspaceInteraction(check, activity) == nil
		})
		r = r.WithContext(proxyCtx)
	}
	m.forwardWorkspaceWeb(w, r, session, workloadID)
}

func (m *workspaceHandlers) enterWorkspaceWeb(w http.ResponseWriter, r *http.Request, hub *workspaceWebHub, sessionID string) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	frameOrigin := ""
	if r.Header.Get("Sec-Fetch-Dest") == "iframe" {
		frameOrigin = normalizeProgramOrigin(r.Referer())
	}
	session, cookie, err := hub.redeem(sessionID, strings.TrimSpace(r.URL.Query().Get("ticket")), frameOrigin)
	if errors.Is(err, errWebFrameForbidden) {
		http.Error(w, "program window origin is not authorized", http.StatusForbidden)
		return
	}
	if err != nil {
		http.Error(w, "workspace web ticket is invalid or expired; reopen the app from 七曜 OS", http.StatusUnauthorized)
		return
	}
	workloadID, status, message := m.authorizeWorkspaceWeb(r, session)
	if status != 0 {
		http.Error(w, message, status)
		return
	}
	if session.program == nil {
		if err := m.touchWorkspaceWebInteraction(r.Context(), webWorkspaceActivity(session, workloadID)); err != nil {
			http.Error(w, "workspace activity expired; reopen the app from 七曜 OS", http.StatusConflict)
			return
		}
	}
	maxAge := int(time.Until(session.ExpiresAt).Seconds())
	if maxAge < 1 {
		maxAge = 1
	}
	credential := &http.Cookie{
		Name: workspaceWebCookieName, Value: cookie, Path: "/", MaxAge: maxAge,
		HttpOnly: true, Secure: hub.secure, SameSite: http.SameSiteLaxMode,
	}
	if session.program != nil && session.program.frameOrigin != "" {
		credential.Secure = true
		credential.SameSite = http.SameSiteNoneMode
		credential.Partitioned = true
		w.Header().Set("Content-Security-Policy", personalProgramBasePolicy+session.program.frameOrigin)
	}
	http.SetCookie(w, credential)
	http.Redirect(w, r, safeWebNext(r.URL.Query().Get("next")), http.StatusFound)
}

func webWorkspaceActivity(session workspaceWebSession, workloadID string) workspace.ActivityLease {
	return workspace.ActivityLease{
		OrgID: session.OrgID, WorkspaceID: session.WorkspaceID, WorkloadID: workloadID,
		Generation: session.Generation, ActorID: session.UserID, ID: session.ID, Kind: workspace.ActivityWeb,
	}
}

// authorizeWorkspaceWeb re-checks access and runtime state on every proxied
// request. A revoked membership, a stopped workspace, a restart (generation
// change) or a removed port registration all close the entry immediately.
func (m *workspaceHandlers) authorizeWorkspaceWeb(r *http.Request, session workspaceWebSession) (string, int, string) {
	ctx := r.Context()
	if session.program != nil {
		return m.authorizePersonalProgramWeb(ctx, session)
	}
	if time.Now().After(session.ExpiresAt) {
		return "", http.StatusUnauthorized, "workspace web session expired; reopen the app from 七曜 OS"
	}
	if !m.workspaceWebAccountActive(ctx, session.OrgID, session.UserID) {
		return "", http.StatusForbidden, "workspace web access was revoked"
	}
	ws, err := m.store.GetWorkspace(ctx, session.OrgID, session.WorkspaceID)
	if err != nil {
		return "", http.StatusForbidden, "workspace is no longer available"
	}
	if ws.Kind == domain.WorkspaceKindPersonal && ws.OwnerUserID != session.UserID {
		return "", http.StatusForbidden, "workspace is no longer available"
	}
	allowed, err := m.store.UserCanAccessWorkspace(ctx, session.OrgID, session.WorkspaceID, session.UserID)
	if err != nil || !allowed {
		return "", http.StatusForbidden, "workspace access was revoked"
	}
	if _, err := m.store.GetWorkspaceWebAppByPort(ctx, session.OrgID, session.WorkspaceID, session.Port); err != nil {
		return "", http.StatusForbidden, "port is no longer registered"
	}
	if ws.Generation != session.Generation {
		return "", http.StatusConflict, "workspace changed; reopen the app from 七曜 OS"
	}
	if ws.DesiredState != domain.WorkspaceDesiredRunning || ws.ObservedState != domain.WorkspaceObservedReady {
		return "", http.StatusServiceUnavailable, "workspace is not ready"
	}
	workloadID := strings.TrimSpace(ws.WorkloadID)
	if workloadID == "" {
		workloadID = ws.ID
	}
	return workloadID, 0, ""
}

func (m *workspaceHandlers) forwardWorkspaceWeb(
	w http.ResponseWriter,
	r *http.Request,
	session workspaceWebSession,
	workloadID string,
) {
	base, err := url.Parse(m.workspaceNodeBase)
	if err != nil || base.Scheme == "" || base.Host == "" {
		http.Error(w, "workspace node is not configured", http.StatusServiceUnavailable)
		return
	}
	prefix := "/v1/workloads/" + url.PathEscape(workloadID) + "/web/" + strconv.Itoa(session.Port)

	proxy := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.Out.URL.Scheme = base.Scheme
			pr.Out.URL.Host = base.Host
			pr.Out.URL.Path = prefix + pr.In.URL.Path
			pr.Out.URL.RawPath = ""
			query := pr.In.URL.Query()
			query.Set("orgId", session.OrgID)
			pr.Out.URL.RawQuery = query.Encode()
			pr.Out.Host = pr.In.Host
			pr.Out.Header.Del("X-Forwarded-For")
			pr.Out.Header.Del("X-Forwarded-Host")
			pr.SetXForwarded()
			proto := strings.TrimSpace(r.Header.Get("X-Forwarded-Proto"))
			if proto != "http" && proto != "https" {
				proto = "http"
				if r.TLS != nil {
					proto = "https"
				}
			}
			pr.Out.Header.Set("X-Forwarded-Proto", proto)
			pr.Out.Header.Set("X-Deos-Internal-Token", m.nodeAgentToken)
			pr.Out.Header.Del("Authorization")
			if cookie := stripPlatformCookies(pr.In.Header.Get("Cookie")); cookie != "" {
				pr.Out.Header.Set("Cookie", cookie)
			} else {
				pr.Out.Header.Del("Cookie")
			}
		},
		Transport:     m.workspaceWebTransport(),
		FlushInterval: workspaceWebTransportMs * time.Millisecond,
		ErrorHandler: func(w http.ResponseWriter, req *http.Request, proxyErr error) {
			m.logger.Warn("workspace web proxy failed",
				"workspace_id", session.WorkspaceID, "port", session.Port, "err", proxyErr)
			http.Error(w, "workspace web app is unreachable", http.StatusBadGateway)
		},
	}
	if session.program != nil {
		proxy.ModifyResponse = func(resp *http.Response) error {
			// Browsers enforce every policy, so a program may further restrict the platform policy.
			policy := personalProgramContentSecurityPolicy
			if session.program.frameOrigin != "" {
				policy = personalProgramBasePolicy + session.program.frameOrigin
			}
			resp.Header.Add("Content-Security-Policy", policy)
			resp.Header.Set("Cache-Control", "no-store")
			return nil
		}
	}
	clearUpgradeDeadlines(w, r)
	if strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		upgrade := &workspaceWebUpgradeWriter{ResponseWriter: w, ctx: r.Context()}
		defer upgrade.release()
		w = upgrade
	}
	proxy.ServeHTTP(w, r)
}

// ReverseProxy closes the back end on cancellation. Also close its hijacked
// client connection, even if it has a blocked write or has stopped reading.
type workspaceWebUpgradeWriter struct {
	http.ResponseWriter
	ctx  context.Context
	stop func() bool
}

func (w *workspaceWebUpgradeWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *workspaceWebUpgradeWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	conn, buf, err := http.NewResponseController(w.ResponseWriter).Hijack()
	if err == nil {
		w.stop = context.AfterFunc(w.ctx, func() { _ = conn.Close() })
	}
	return conn, buf, err
}

func (w *workspaceWebUpgradeWriter) release() {
	if w.stop != nil {
		w.stop()
	}
}

func (m *workspaceHandlers) workspaceWebTransport() *http.Transport {
	m.workspaceWebTransportOnce.Do(func() {
		m.workspaceWebTransportClient = &http.Transport{
			Proxy: nil,
			DialContext: (&net.Dialer{
				Timeout:   5 * time.Second,
				KeepAlive: 30 * time.Second,
			}).DialContext,
			ForceAttemptHTTP2:     false,
			MaxIdleConns:          64,
			MaxIdleConnsPerHost:   16,
			IdleConnTimeout:       60 * time.Second,
			ResponseHeaderTimeout: 30 * time.Second,
		}
	})
	return m.workspaceWebTransportClient
}

func stripPlatformCookies(header string) string {
	parts := strings.Split(header, ";")
	kept := make([]string, 0, len(parts))
	for _, part := range parts {
		trimmed := strings.TrimSpace(part)
		if trimmed == "" {
			continue
		}
		name := trimmed
		if index := strings.IndexByte(trimmed, '='); index >= 0 {
			name = trimmed[:index]
		}
		if strings.HasPrefix(strings.ToLower(strings.TrimSpace(name)), "deos_") {
			continue
		}
		kept = append(kept, trimmed)
	}
	return strings.Join(kept, "; ")
}

func safeWebNext(raw string) string {
	raw = strings.TrimSpace(raw)
	if !strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "//") || strings.Contains(raw, "\\") {
		return "/"
	}
	for _, r := range raw {
		if r < 0x20 || r == 0x7f {
			return "/"
		}
	}
	return raw
}

func newWebToken() (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(raw), nil
}

// clearUpgradeDeadlines removes the server read/write deadlines for WebSocket
// upgrades so long-lived app sockets are not closed by the HTTP timeouts.
func clearUpgradeDeadlines(w http.ResponseWriter, r *http.Request) {
	if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		return
	}
	controller := http.NewResponseController(w)
	_ = controller.SetReadDeadline(time.Time{})
	_ = controller.SetWriteDeadline(time.Time{})
}
