package httpapi

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/identity"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
)

const callbackPath = "/qiyao/callback"
const desktopConsentCookie = "desktop-consent"

var verifierPattern = regexp.MustCompile(`^[a-zA-Z0-9._~-]{43,128}$`)

type authorization struct {
	Redirect, Challenge, State, Label string
}

func validRedirect(raw string) bool {
	endpoint, err := url.Parse(raw)
	if err != nil || endpoint.Scheme != "http" || endpoint.Hostname() != "127.0.0.1" ||
		endpoint.Path != callbackPath || endpoint.RawPath != "" || endpoint.RawQuery != "" ||
		endpoint.ForceQuery || endpoint.Fragment != "" || endpoint.User != nil {
		return false
	}
	port, err := strconv.Atoi(endpoint.Port())
	return err == nil && port >= 1024 && port <= 65535 && endpoint.Host == "127.0.0.1:"+strconv.Itoa(port)
}

func parseAuthorization(values url.Values) (authorization, bool) {
	req := authorization{Redirect: values.Get("redirect_uri"), Challenge: values.Get("code_challenge"),
		State: values.Get("state"), Label: strings.TrimSpace(values.Get("device_name"))}
	if req.Label == "" {
		req.Label = "七曜 Windows"
	}
	valid := values.Get("client_id") == identity.Desktop && values.Get("response_type") == "code" &&
		values.Get("code_challenge_method") == "S256" && validRedirect(req.Redirect) &&
		identity.ValidCredential(req.State) && identity.ValidCredential(req.Challenge) &&
		utf8.RuneCountInString(req.Label) <= 80 && !strings.ContainsAny(req.Label, "\r\n")
	return req, valid
}

func (req authorization) parameters() url.Values {
	return url.Values{
		"client_id": {identity.Desktop}, "response_type": {"code"},
		"code_challenge_method": {"S256"}, "code_challenge": {req.Challenge},
		"redirect_uri": {req.Redirect}, "state": {req.State}, "device_name": {req.Label},
	}
}

func desktopConsentProof(browser, nonce string, req authorization) string {
	mac := hmac.New(sha256.New, []byte(browser))
	_, _ = mac.Write([]byte("deos:desktop-consent:v1\n" + nonce + "\n" + req.parameters().Encode()))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func secureAccountCookie(r *http.Request) bool {
	if r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" {
		return true
	}
	host, _, err := net.SplitHostPort(r.Host)
	if err != nil {
		host = r.Host
	}
	return host != "127.0.0.1" && !strings.EqualFold(host, "localhost") && host != "::1"
}

func sameAccountOrigin(r *http.Request) bool {
	if r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		return false
	}
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	scheme := "http"
	if secureAccountCookie(r) {
		scheme = "https"
	}
	return strings.EqualFold(origin, scheme+"://"+r.Host)
}

func accountCookieName(r *http.Request, kind string) string {
	if secureAccountCookie(r) {
		return "__Host-deos-" + kind
	}
	return "deos-" + kind
}

func readAccountCookie(r *http.Request, kind string) string {
	cookie, err := r.Cookie(accountCookieName(r, kind))
	if err != nil || !identity.ValidCredential(cookie.Value) {
		return ""
	}
	return cookie.Value
}

func setAccountCookie(w http.ResponseWriter, r *http.Request, kind, value string, age int) {
	http.SetCookie(w, &http.Cookie{Name: accountCookieName(r, kind), Value: value, Path: "/",
		MaxAge: age, HttpOnly: true, Secure: secureAccountCookie(r), SameSite: http.SameSiteLaxMode})
}

func accountResponseHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
}

func (m *authHandlers) accountAvailable(w http.ResponseWriter, r *http.Request) bool {
	accountResponseHeaders(w)
	if m.accountSessions != nil {
		return true
	}
	writeError(w, http.StatusServiceUnavailable, "ACCOUNT_UNAVAILABLE", "account sessions unavailable", traceIDFrom(r.Context()))
	return false
}

func (m *authHandlers) writeAccountError(w http.ResponseWriter, r *http.Request, err error) {
	trace := traceIDFrom(r.Context())
	if errors.Is(err, identity.ErrInvalid) || errors.Is(err, store.ErrNotFound) {
		writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "invalid or expired account session", trace)
		return
	}
	m.logger.Error("account session operation", "err", err, "trace_id", trace)
	writeError(w, http.StatusServiceUnavailable, "ACCOUNT_UNAVAILABLE", "account service unavailable", trace)
}

func (m *authHandlers) startBrowserSession(w http.ResponseWriter, r *http.Request, user domain.LoginUser) (identity.Session, error) {
	if raw := readAccountCookie(r, "browser"); raw != "" {
		if err := m.accountSessions.RevokeToken(r.Context(), raw, identity.Browser); err != nil {
			return identity.Session{}, err
		}
	}
	session, raw, err := m.accountSessions.NewBrowser(r.Context(), user.OrgID, user.ID)
	if err == nil {
		setAccountCookie(w, r, "browser", raw, int((12 * time.Hour).Seconds()))
	}
	return session, err
}

func (m *authHandlers) restoreBrowserSession(w http.ResponseWriter, r *http.Request) {
	if !m.accountAvailable(w, r) {
		return
	}
	if !sameAccountOrigin(r) {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "cross-origin session", traceIDFrom(r.Context()))
		return
	}
	session, err := m.accountSessions.Browser(r.Context(), readAccountCookie(r, "browser"))
	if err != nil {
		m.writeAccountError(w, r, err)
		return
	}
	m.respondAccountToken(w, r, session, "")
}

func (m *authHandlers) logoutBrowserSession(w http.ResponseWriter, r *http.Request) {
	if !sameAccountOrigin(r) {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "cross-origin sign-out", traceIDFrom(r.Context()))
		return
	}
	accountResponseHeaders(w)
	if raw := readAccountCookie(r, "browser"); raw != "" && m.accountSessions != nil {
		if err := m.accountSessions.RevokeToken(r.Context(), raw, identity.Browser); err != nil {
			m.writeAccountError(w, r, err)
			return
		}
	}
	setAccountCookie(w, r, "browser", "", -1)
	w.WriteHeader(http.StatusNoContent)
}

func (m *authHandlers) respondAccountToken(w http.ResponseWriter, r *http.Request, session identity.Session, refresh string) {
	user, err := m.store.GetUser(r.Context(), session.OrgID, session.UserID)
	if err != nil {
		m.writeAccountError(w, r, err)
		return
	}
	if user.Status != "active" {
		m.writeAccountError(w, r, identity.ErrInvalid)
		return
	}
	orgName, err := m.accountSessions.OrgName(r.Context(), user.OrgID)
	if err != nil {
		m.writeAccountError(w, r, err)
		return
	}
	identityUser := domain.LoginUser{ID: user.ID, OrgID: user.OrgID, Email: user.Email,
		DisplayName: user.DisplayName, Roles: user.Roles, RolePermissions: user.Permissions,
		DataScope: user.DataScope, Department: user.Department}
	token, expiresAt, err := m.auth.IssueForSession(identityUser, session.ID)
	if err != nil {
		m.writeAccountError(w, r, err)
		return
	}
	profile := loginProfile(identityUser)
	profile.OrgName = orgName
	accountResponseHeaders(w)
	if refresh == "" {
		writeJSON(w, http.StatusOK, loginResponse{Token: token, ExpiresAt: expiresAt, User: profile})
		return
	}
	offlineUntil := time.Now().UTC().Add(m.desktopOffline)
	if session.ExpiresAt.Before(offlineUntil) {
		offlineUntil = session.ExpiresAt
	}
	writeJSON(w, http.StatusOK, struct {
		loginResponse
		RefreshToken string    `json:"refreshToken"`
		DeviceID     string    `json:"deviceId"`
		OfflineUntil time.Time `json:"offlineUntil"`
	}{loginResponse{Token: token, ExpiresAt: expiresAt, User: profile}, refresh, session.ID, offlineUntil})
}

func (m *authHandlers) authorizeDesktop(w http.ResponseWriter, r *http.Request) {
	w.Header().Add("Vary", "Accept")
	if !m.accountAvailable(w, r) {
		return
	}
	req, ok := parseAuthorization(r.URL.Query())
	if !ok {
		http.Error(w, "授权请求无效。请从七曜重新打开登录。", http.StatusBadRequest)
		return
	}
	if r.Header.Get("Accept") != "application/json" {
		http.Redirect(w, r, "/login#desktop-authorize?"+req.parameters().Encode(), http.StatusSeeOther)
		return
	}
	if !sameAccountOrigin(r) {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "cross-origin desktop authorization", traceIDFrom(r.Context()))
		return
	}
	browser := readAccountCookie(r, "browser")
	session, err := m.accountSessions.Browser(r.Context(), browser)
	if err != nil {
		m.writeAccountError(w, r, err)
		return
	}
	user, err := m.store.GetUser(r.Context(), session.OrgID, session.UserID)
	if err != nil {
		m.writeAccountError(w, r, err)
		return
	}
	if user.Status != "active" {
		m.writeAccountError(w, r, identity.ErrInvalid)
		return
	}
	name := user.DisplayName
	if name == "" {
		name = user.Email
	}
	org, err := m.accountSessions.OrgName(r.Context(), user.OrgID)
	if err != nil {
		m.writeAccountError(w, r, err)
		return
	}
	nonce := identity.Token()
	setAccountCookie(w, r, desktopConsentCookie, nonce, 300)
	writeJSON(w, http.StatusOK, struct {
		CSRF        string `json:"csrf"`
		DisplayName string `json:"displayName"`
		OrgName     string `json:"orgName"`
		DeviceName  string `json:"deviceName"`
	}{CSRF: desktopConsentProof(browser, nonce, req), DisplayName: name, OrgName: org, DeviceName: req.Label})
}

func (m *authHandlers) confirmDesktop(w http.ResponseWriter, r *http.Request) {
	if !m.accountAvailable(w, r) {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	if err := r.ParseForm(); err != nil || !sameAccountOrigin(r) {
		http.Error(w, "授权请求无效。请从七曜重新打开登录。", http.StatusBadRequest)
		return
	}
	req, ok := parseAuthorization(r.PostForm)
	action := r.PostForm.Get("action")
	browser := readAccountCookie(r, "browser")
	csrf := readAccountCookie(r, "grant")
	if cookie, err := r.Cookie(accountCookieName(r, desktopConsentCookie)); err == nil {
		// Only a browser submitting an older page without a consent cookie may use its legacy grant.
		csrf = ""
		if action == "continue" && browser != "" && identity.ValidCredential(cookie.Value) {
			csrf = desktopConsentProof(browser, cookie.Value, req)
		}
	}
	if !ok || csrf == "" || subtle.ConstantTimeCompare([]byte(csrf), []byte(r.PostForm.Get("csrf"))) != 1 {
		http.Error(w, "授权已过期。请从七曜重新打开登录。", http.StatusBadRequest)
		return
	}
	var session identity.Session
	var err error
	switch action {
	case "continue":
		session, err = m.accountSessions.Browser(r.Context(), browser)
		if errors.Is(err, identity.ErrInvalid) {
			http.Error(w, "网页会话已过期。请从七曜重新打开登录。", http.StatusUnauthorized)
			return
		}
	case "login":
		user, status, _, _ := m.authenticatePassword(r, loginRequest{Email: r.PostForm.Get("email"), Password: r.PostForm.Get("password")})
		if status != 0 {
			message := "登录失败。请核对账号和密码后重试。"
			if status == http.StatusTooManyRequests {
				message = "登录尝试过多，请稍后重试。"
				w.Header().Set("Retry-After", "60")
			}
			http.Error(w, message, status)
			return
		}
		session, err = m.startBrowserSession(w, r, user)
	default:
		http.Error(w, "请选择登录操作。", http.StatusBadRequest)
		return
	}
	if err != nil {
		m.writeAccountError(w, r, err)
		return
	}
	code, err := m.accountSessions.NewCode(r.Context(), session.ID, req.Redirect, req.Challenge, req.Label)
	if err != nil {
		m.writeAccountError(w, r, err)
		return
	}
	setAccountCookie(w, r, "grant", "", -1)
	setAccountCookie(w, r, desktopConsentCookie, "", -1)
	query := url.Values{"code": {code}, "state": {req.State}}
	http.Redirect(w, r, req.Redirect+"?"+query.Encode(), http.StatusSeeOther)
}

func (m *authHandlers) desktopAccountToken(w http.ResponseWriter, r *http.Request) {
	if !m.accountAvailable(w, r) {
		return
	}
	var req struct {
		Grant    string `json:"grant_type"`
		Client   string `json:"client_id"`
		Code     string `json:"code"`
		Redirect string `json:"redirect_uri"`
		Verifier string `json:"code_verifier"`
		Refresh  string `json:"refresh_token"`
	}
	if err := decodeJSON(w, r, &req); err != nil || req.Client != identity.Desktop {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid desktop token request", traceIDFrom(r.Context()))
		return
	}
	var session identity.Session
	var refresh string
	var err error
	switch {
	case req.Grant == "authorization_code" && identity.ValidCredential(req.Code) && validRedirect(req.Redirect) &&
		verifierPattern.MatchString(req.Verifier):
		session, refresh, err = m.accountSessions.Exchange(r.Context(), req.Code, req.Redirect, identity.Challenge(req.Verifier))
	case req.Grant == "refresh_token" && identity.ValidCredential(req.Refresh):
		session, refresh, err = m.accountSessions.Refresh(r.Context(), req.Refresh)
	default:
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid desktop token request", traceIDFrom(r.Context()))
		return
	}
	if err != nil {
		m.writeAccountError(w, r, err)
		return
	}
	m.respondAccountToken(w, r, session, refresh)
}

func (m *authHandlers) revokeDesktopSession(w http.ResponseWriter, r *http.Request) {
	if !m.accountAvailable(w, r) {
		return
	}
	var req struct {
		Token string `json:"refresh_token"`
	}
	if err := decodeJSON(w, r, &req); err != nil || !identity.ValidCredential(req.Token) {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid revocation request", traceIDFrom(r.Context()))
		return
	}
	if err := m.accountSessions.RevokeToken(r.Context(), req.Token, identity.Desktop); err != nil {
		m.writeAccountError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *authHandlers) listAccountDevices(w http.ResponseWriter, r *http.Request) {
	claims := claimsFrom(r.Context())
	m.listDevices(w, r, claims.OrgID, claims.Subject)
}

func (m *authHandlers) listMemberDevices(w http.ResponseWriter, r *http.Request) {
	org := r.PathValue("orgId")
	if _, ok := m.requireOrg(w, r, org); !ok || !m.requirePermission(w, r, string(domain.PermissionMemberManage)) {
		return
	}
	m.listDevices(w, r, org, r.PathValue("userId"))
}

func (m *authHandlers) listDevices(w http.ResponseWriter, r *http.Request, org, user string) {
	if !m.accountAvailable(w, r) {
		return
	}
	if _, err := uuid.Parse(user); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid member", traceIDFrom(r.Context()))
		return
	}
	items, err := m.accountSessions.List(r.Context(), org, user)
	if err != nil {
		m.writeAccountError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (m *authHandlers) revokeAccountDevice(w http.ResponseWriter, r *http.Request) {
	claims := claimsFrom(r.Context())
	m.revokeDevice(w, r, claims.OrgID, claims.Subject)
}

func (m *authHandlers) revokeMemberDevice(w http.ResponseWriter, r *http.Request) {
	org := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, org)
	if !ok || !m.requirePermission(w, r, string(domain.PermissionMemberManage)) {
		return
	}
	userID := r.PathValue("userId")
	if _, err := uuid.Parse(userID); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid member", traceIDFrom(r.Context()))
		return
	}
	if claims.Subject != userID && !auth.HasRole(claims, "owner") {
		member, err := m.store.GetUser(r.Context(), org, userID)
		if err != nil {
			m.writeAccessError(w, r, err)
			return
		}
		if containsSensitiveRole(currentAssignments(member)) {
			writeError(w, http.StatusForbidden, "FORBIDDEN",
				"only owners can revoke another owner or admin's desktop device", traceIDFrom(r.Context()))
			return
		}
	}
	m.revokeDevice(w, r, org, userID)
}

func (m *authHandlers) revokeDevice(w http.ResponseWriter, r *http.Request, org, user string) {
	if !m.accountAvailable(w, r) {
		return
	}
	device := r.PathValue("deviceId")
	if _, err := uuid.Parse(user); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid member", traceIDFrom(r.Context()))
		return
	}
	if _, err := uuid.Parse(device); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid device", traceIDFrom(r.Context()))
		return
	}
	revoked, err := m.accountSessions.Revoke(r.Context(), org, user, device)
	if err != nil {
		m.writeAccountError(w, r, err)
		return
	}
	if revoked {
		trace := traceIDFrom(r.Context())
		if err := m.store.AppendAudit(r.Context(), store.AuditRecord{
			OrgID: org, ActorID: claimsFrom(r.Context()).Subject, TraceID: trace, IP: clientIP(r),
			Action: "account.device.revoke", ResourceType: "account_device", ResourceID: device,
		}); err != nil {
			m.logger.Error("audit device revocation", "err", err, "trace_id", trace)
		}
	}
	w.WriteHeader(http.StatusNoContent)
}
