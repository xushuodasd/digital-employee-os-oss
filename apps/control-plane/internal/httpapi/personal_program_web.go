package httpapi

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
)

type personalProgramLauncher struct {
	start func(context.Context, domain.PersonalApp, string, string, bool) (string, error)
	port  int
}

// WithPersonalProgramLauncher binds the trusted program runner to personal app
// version sessions. Neither runtime workload nor port is chosen by the browser.
func WithPersonalProgramLauncher(start func(ctx context.Context, app domain.PersonalApp, versionID, digest string, preview bool) (string, error), port int) Option {
	return func(h *Handlers) {
		h.personalProgram = &personalProgramLauncher{start: start, port: port}
	}
}

// WithPersonalProgramStopper supplies owner-scoped cleanup for DELETE requests.
func WithPersonalProgramStopper(stop store.StopPersonalProgram) Option {
	return func(h *Handlers) { h.stopPersonalProgram = stop }
}

// WithPersonalProgramFrameOrigin limits embedded sessions to one WebOS origin.
func WithPersonalProgramFrameOrigin(origin string) Option {
	return func(h *Handlers) { h.personalProgramFrameOrigin = normalizeProgramOrigin(origin) }
}

func normalizeProgramOrigin(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Hostname() == "" || u.User != nil || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" ||
		(u.Path != "" && u.Path != "/") {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	if strings.ContainsAny(host, "%'*;,") || (u.Scheme != "https" &&
		(u.Scheme != "http" || (!isLoopbackHost(host) && !strings.HasSuffix(host, ".localhost")))) {
		return ""
	}
	if rawPort := u.Port(); rawPort != "" {
		port, err := strconv.Atoi(rawPort)
		if err != nil || port < 1 || port > 65535 {
			return ""
		}
		if !(u.Scheme == "https" && port == 443 || u.Scheme == "http" && port == 80) {
			return u.Scheme + "://" + net.JoinHostPort(host, strconv.Itoa(port))
		}
	}
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	return u.Scheme + "://" + host
}

type personalProgramWebTarget struct {
	appID            string
	versionID        string
	workloadID       string
	preview          bool
	frameOrigin      string
	accountSessionID string
}

func (m *workspaceHandlers) createPersonalProgramWebSession(w http.ResponseWriter, r *http.Request) {
	scope, ok := m.personalAppVersionScope(w, r)
	if !ok {
		return
	}
	traceID := traceIDFrom(r.Context())
	versionID, err := uuid.Parse(r.PathValue("versionId"))
	if err != nil {
		writeError(w, http.StatusNotFound, "PERSONAL_APP_VERSION_NOT_FOUND", "not found", traceID)
		return
	}
	var req struct {
		Preview *bool  `json:"preview"`
		Mode    string `json:"mode"`
	}
	if err := decodeJSON(w, r, &req); err != nil || req.Preview == nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "preview is required", traceID)
		return
	}
	if req.Mode != "" && req.Mode != "browser" && req.Mode != "window" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "mode must be browser or window", traceID)
		return
	}
	hub := m.ensureWebHub()
	if hub == nil || m.personalProgram == nil || m.personalProgram.start == nil {
		writeError(w, http.StatusServiceUnavailable, "PERSONAL_PROGRAM_UNAVAILABLE", "personal program launch is not configured", traceID)
		return
	}
	frameOrigin := ""
	if req.Mode == "window" {
		frameOrigin = m.personalProgramFrameOrigin
		frameURL, _ := url.Parse(frameOrigin)
		if frameOrigin == "" || hub.matchesHost(frameURL.Host) || normalizeProgramOrigin(hub.origin(versionID.String())) == "" {
			writeError(w, http.StatusServiceUnavailable, "PERSONAL_PROGRAM_WINDOW_UNAVAILABLE", "an isolated program window is not configured", traceID)
			return
		}
	}
	if !m.allowRate(scope.orgID, scope.ownerID, "personal-program-web-session", rateAppSession) {
		writeError(w, http.StatusTooManyRequests, "RATE_LIMITED", "too many program session requests", traceID)
		return
	}

	ctx := r.Context()
	app, err := m.store.GetPersonalApp(ctx, scope.orgID, scope.ownerID, scope.appID)
	if err != nil {
		m.writeStoreError(w, r, err, "PERSONAL_APP_NOT_FOUND")
		return
	}
	candidate, err := scope.repository.GetPersonalAppVersion(ctx, scope.orgID, scope.ownerID, app.ID, versionID.String())
	if err != nil {
		m.writeStoreError(w, r, err, "PERSONAL_APP_VERSION_NOT_FOUND")
		return
	}
	definition, err := domain.DecodePersonalProgramDefinition(candidate.Definition)
	if err != nil {
		writeError(w, http.StatusConflict, "PERSONAL_APP_NOT_PROGRAM", "this version does not contain a runnable program", traceID)
		return
	}
	var workloadID string
	// Both launch modes hold the application lock until node startup finishes,
	// so a concurrent delete cannot miss a preview created after cleanup.
	launchCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 70*time.Second)
	defer cancel()
	var launchErr error
	err = scope.repository.WithPersonalAppLaunch(launchCtx, scope.orgID, scope.ownerID, app.ID, candidate.ID, *req.Preview, func(ctx context.Context) error {
		workloadID, launchErr = m.personalProgram.start(ctx, app, candidate.ID, definition.Digest, *req.Preview)
		return launchErr
	})
	if errors.Is(err, store.ErrVersionConflict) {
		writeError(w, http.StatusConflict, "PERSONAL_PROGRAM_RELEASE_CHANGED", "open the currently published program version", traceID)
		return
	}
	if err != nil && launchErr == nil {
		m.writeStoreError(w, r, err, "PERSONAL_APP_RELEASE_NOT_FOUND")
		return
	}
	if err != nil || workloadID == "" {
		m.logger.Warn("personal program launch failed", "app_id", app.ID, "version_id", candidate.ID, "err", err)
		writeError(w, http.StatusServiceUnavailable, "PERSONAL_PROGRAM_NOT_READY", "the program could not be started", traceID)
		return
	}
	ticket, err := newWebToken()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL", "internal error", traceID)
		return
	}
	now := time.Now().UTC()
	session := domain.WorkspaceWebSession{
		ID: uuid.NewString(), OrgID: app.OrgID, WorkspaceID: app.WorkspaceID, UserID: scope.ownerID,
		Port: m.personalProgram.port, ExpiresAt: now.Add(workspaceWebSessionTTL), CreatedAt: now,
		TicketExpiresAt: now.Add(workspaceWebTicketTTL),
	}
	target := &personalProgramWebTarget{
		appID: app.ID, versionID: candidate.ID, workloadID: workloadID, preview: *req.Preview,
		frameOrigin: frameOrigin, accountSessionID: claimsFrom(r.Context()).SessionID,
	}
	created, ok := m.issueWorkspaceWebSession(ctx, hub, session, ticket, target)
	if !ok {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "program access was revoked", traceID)
		return
	}
	_ = m.store.AppendAudit(ctx, store.AuditRecord{
		OrgID: app.OrgID, ActorID: scope.ownerID, Action: "personal_app.web_session.create",
		ResourceType: "personal_app_version", ResourceID: candidate.ID, TraceID: traceID,
	})
	writeJSON(w, http.StatusCreated, created)
}

// A program may run independently of the interactive workspace process.
// Recheck owner/account and version authorization without forwarding the OS token.
func (m *workspaceHandlers) authorizePersonalProgramWeb(ctx context.Context, session workspaceWebSession) (string, int, string) {
	target := session.program
	if target.accountSessionID != "" && (m.accountSessions == nil ||
		m.accountSessions.Check(ctx, target.accountSessionID, session.OrgID, session.UserID) != nil) {
		return "", http.StatusUnauthorized, "program session ended; reopen the app from 七曜 OS"
	}
	if !m.workspaceWebAccountActive(ctx, session.OrgID, session.UserID) {
		return "", http.StatusForbidden, "program access was revoked"
	}
	app, err := m.store.GetPersonalApp(ctx, session.OrgID, session.UserID, target.appID)
	if err != nil || app.WorkspaceID != session.WorkspaceID {
		return "", http.StatusForbidden, "program access was revoked"
	}
	if !target.preview {
		repository, ok := m.store.(store.PersonalAppVersionStore)
		if !ok {
			return "", http.StatusServiceUnavailable, "program version storage is unavailable"
		}
		release, err := repository.GetPersonalAppRelease(ctx, session.OrgID, session.UserID, target.appID)
		if err != nil || release.VersionID != target.versionID {
			return "", http.StatusConflict, "program release changed; reopen the app from 七曜 OS"
		}
	}
	return target.workloadID, 0, ""
}
