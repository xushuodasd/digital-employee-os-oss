package httpapi

import (
	"errors"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
)

const appSessionTTL = 15 * time.Minute

var errRemoteEntry = errors.New("invalid remote entry")

// remoteAppOrigin validates an approved remote app entry and returns a normalized
// origin plus an entry URL whose browser origin always matches it.
// Production allows public HTTPS hosts on default ports only; loopback HTTP is opt-in
// for local pilots/tests. IP literals, legacy IPv4 forms, localhost names and IDN hosts
// are rejected rather than resolved.
func remoteAppOrigin(entry string, allowLoopback bool) (string, string, error) {
	if entry == "" || strings.TrimSpace(entry) != entry {
		return "", "", errRemoteEntry
	}
	parsed, err := url.Parse(entry)
	if err != nil || !parsed.IsAbs() || parsed.Host == "" || parsed.Opaque != "" ||
		parsed.User != nil {
		return "", "", errRemoteEntry
	}

	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "https" && scheme != "http" {
		return "", "", errRemoteEntry
	}
	rawHost := strings.ToLower(parsed.Hostname())
	// A single trailing dot is a valid FQDN form; repeated trailing dots and
	// empty interior labels are not.
	if strings.HasSuffix(rawHost, "..") {
		return "", "", errRemoteEntry
	}
	host := strings.TrimRight(rawHost, ".")
	if host == "" || !isASCII(host) {
		return "", "", errRemoteEntry
	}
	for _, label := range strings.Split(host, ".") {
		if label == "" {
			return "", "", errRemoteEntry
		}
	}
	if strings.HasSuffix(host, ".localhost") {
		// Only the exact `localhost` name follows the loopback gate.
		return "", "", errRemoteEntry
	}
	if strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return "", "", errRemoteEntry
	}
	if ip := net.ParseIP(host); ip != nil {
		if ip.To4() != nil && strings.Contains(host, ":") {
			// IPv4-mapped IPv6 literals do not serialize consistently between
			// Go and browsers; reject them rather than return a broken origin.
			return "", "", errRemoteEntry
		}
		host = ip.String()
	}

	loopback := isLoopbackHost(host)
	if loopback {
		if !allowLoopback {
			return "", "", errRemoteEntry
		}
	} else {
		if net.ParseIP(host) != nil || isLegacyIPv4Host(host) {
			return "", "", errRemoteEntry
		}
		if !strings.Contains(host, ".") {
			return "", "", errRemoteEntry
		}
	}
	if scheme == "http" && !loopback {
		return "", "", errRemoteEntry
	}

	port := parsed.Port()
	switch {
	case port == "":
	case scheme == "https" && port == "443":
		port = ""
	case scheme == "http" && port == "80":
		port = ""
	case !loopback:
		// 生产远程应用只接受默认端口的 HTTPS 来源。
		return "", "", errRemoteEntry
	}

	origin := scheme + "://" + host
	if strings.Contains(host, ":") {
		origin = scheme + "://[" + host + "]"
	}
	if port != "" {
		origin += ":" + port
	}

	entryURL := origin + parsed.EscapedPath()
	if parsed.EscapedPath() == "" {
		entryURL += "/"
	}
	if parsed.RawQuery != "" {
		entryURL += "?" + parsed.RawQuery
	}
	if parsed.Fragment != "" {
		entryURL += "#" + parsed.Fragment
	}
	return origin, entryURL, nil
}

func isLegacyIPv4Host(host string) bool {
	labels := strings.Split(host, ".")
	if len(labels) == 0 {
		return false
	}
	// WHATWG only treats hosts ending in a number (or 0x hex label) as IPv4.
	last := labels[len(labels)-1]
	return allDigits(last) || isHexLabel(last)
}

func allDigits(value string) bool {
	if value == "" {
		return false
	}
	for index := 0; index < len(value); index += 1 {
		if value[index] < '0' || value[index] > '9' {
			return false
		}
	}
	return true
}

func isHexLabel(value string) bool {
	if !strings.HasPrefix(value, "0x") || len(value) <= 2 {
		return false
	}
	for index := 2; index < len(value); index += 1 {
		char := value[index]
		if (char < '0' || char > '9') && (char < 'a' || char > 'f') {
			return false
		}
	}
	return true
}

func isASCII(value string) bool {
	for index := 0; index < len(value); index += 1 {
		if value[index] > 127 {
			return false
		}
	}
	return true
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func remoteAppLoopbackAllowed() bool {
	return os.Getenv("REMOTE_APP_ALLOW_LOOPBACK") == "1"
}

func (m *appHandlers) auditAppSessionDenied(r *http.Request, orgID, actorID, appID, reason string) {
	_ = m.store.AppendAudit(r.Context(), store.AuditRecord{
		OrgID: orgID, ActorID: actorID, Action: "app.session.denied",
		ResourceType: "app", ResourceID: appID, TraceID: traceIDFrom(r.Context()),
		Payload: []byte("reason=" + reason),
	})
}

func (m *appHandlers) createAppSession(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	appID := r.PathValue("appId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.allowRate(orgID, claims.Subject, "app-session", rateAppSession) {
		// 限流拒绝只在每分钟首次写入审计，避免轮换应用 ID 放大审计链写入。
		if m.allowRate(orgID, claims.Subject, "app-session-denied", rateAppSessionDenied) {
			m.auditAppSessionDenied(r, orgID, claims.Subject, appID, "rate_limited")
		}
		writeError(w, http.StatusTooManyRequests, "RATE_LIMITED",
			"too many app session requests", traceIDFrom(r.Context()))
		return
	}

	detail, err := m.store.GetAppDetail(r.Context(), orgID, appID)
	if err != nil {
		m.auditAppSessionDenied(r, orgID, claims.Subject, appID, "not_found")
		m.writeStoreError(w, r, err, "APP_NOT_FOUND")
		return
	}
	if detail.Status != "published" {
		m.auditAppSessionDenied(r, orgID, claims.Subject, appID, "not_published")
		writeError(w, http.StatusNotFound, "APP_NOT_FOUND", "app not found", traceIDFrom(r.Context()))
		return
	}
	if detail.Distribution != "remote" {
		m.auditAppSessionDenied(r, orgID, claims.Subject, appID, "not_remote")
		writeError(w, http.StatusConflict, "APP_NOT_REMOTE",
			"app is not a remote app", traceIDFrom(r.Context()))
		return
	}
	if !detail.Installed {
		m.auditAppSessionDenied(r, orgID, claims.Subject, appID, "not_installed")
		writeError(w, http.StatusConflict, "APP_NOT_INSTALLED",
			"app is not installed", traceIDFrom(r.Context()))
		return
	}

	now := time.Now().UTC()
	if detail.PriceCents > 0 && !domain.AppSubscriptionActive(
		detail.SubscriptionStatus, detail.TrialEndsAt, detail.CurrentPeriodEnd, now,
	) {
		m.auditAppSessionDenied(r, orgID, claims.Subject, appID, "subscription_inactive")
		writeError(w, http.StatusPaymentRequired, "SUBSCRIPTION_REQUIRED",
			"app subscription is not active", traceIDFrom(r.Context()))
		return
	}

	origin, entryURL, err := remoteAppOrigin(detail.Entry, remoteAppLoopbackAllowed())
	if err != nil {
		m.auditAppSessionDenied(r, orgID, claims.Subject, appID, "invalid_entry")
		writeError(w, http.StatusBadRequest, "INVALID_REMOTE_ENTRY",
			"remote app entry is not an approved URL", traceIDFrom(r.Context()))
		return
	}

	// A grant that outlives the app's current declared permissions must not
	// keep a shrunken capability usable.
	declared := make(map[string]struct{}, len(detail.Permissions))
	for _, permission := range detail.Permissions {
		declared[permission] = struct{}{}
	}
	permissions := make([]string, 0, len(detail.GrantedScopes))
	for _, scope := range detail.GrantedScopes {
		if _, ok := declared[scope]; ok {
			permissions = append(permissions, scope)
		}
	}
	session := domain.AppSession{
		SessionID:   uuid.NewString(),
		AppID:       detail.ID,
		Title:       detail.Name,
		EntryURL:    entryURL,
		Origin:      origin,
		Permissions: permissions,
		ExpiresAt:   now.Add(appSessionTTL),
	}
	_ = m.store.AppendAudit(r.Context(), store.AuditRecord{
		OrgID: orgID, ActorID: claims.Subject, Action: "app.session.create",
		ResourceType: "app", ResourceID: detail.ID, TraceID: traceIDFrom(r.Context()),
	})
	writeJSON(w, http.StatusCreated, session)
}
