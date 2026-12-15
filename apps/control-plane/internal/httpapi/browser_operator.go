package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"github.com/deos/control-plane/internal/identity"
)

func configuredOperatorUserIDs(raw string) map[string]bool {
	ids := make(map[string]bool)
	for part := range strings.SplitSeq(raw, ",") {
		if id := strings.TrimSpace(part); id != "" {
			ids[id] = true
		}
	}
	return ids
}

// A task token can have the same subject as a platform operator. Bind elevated
// operations to the active browser session and the configured operator identity.
func (m *desktopHandlers) requireConfiguredBrowserOperator(w http.ResponseWriter, r *http.Request, operators map[string]bool) bool {
	accountResponseHeaders(w)
	trace := traceIDFrom(r.Context())
	claims := claimsFrom(r.Context())
	rawSession := readAccountCookie(r, "browser")
	if claims == nil || !operators[claims.Subject] || claims.SessionID == "" || rawSession == "" ||
		m.accountSessions == nil || !sameAccountOrigin(r) {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "an authorized operator browser session is required", trace)
		return false
	}
	session, err := m.accountSessions.Browser(r.Context(), rawSession)
	if err != nil && !errors.Is(err, identity.ErrInvalid) {
		m.writeAccountError(w, r, err)
		return false
	}
	if err != nil || session.ID != claims.SessionID || session.OrgID != claims.OrgID || session.UserID != claims.Subject {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "an authorized operator browser session is required", trace)
		return false
	}
	return true
}
