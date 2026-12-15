package httpapi

import (
	"net/http"
	"strings"
	"testing"
)

func TestLegacyQiyaoTaskRouteAdvertisesSuccessor(t *testing.T) {
	router, manager, _ := newDesktopTestRouter(t)
	token := issueDesktopToken(t, manager, desktopUserID, "owner")
	base := "/v1/orgs/" + demoOrgID

	legacy := doJSON(t, router, http.MethodPost, base+"/qiyao/tasks", token, "11111111-1111-4111-8111-111111111111", map[string]any{
		"input": "写一份简报",
	})
	if legacy.Code != http.StatusAccepted {
		t.Fatalf("legacy task = %d: %s", legacy.Code, legacy.Body.String())
	}
	if got := legacy.Header().Get("Deprecation"); got != "true" {
		t.Fatalf("Deprecation = %q, want true", got)
	}
	link := legacy.Header().Get("Link")
	if !strings.Contains(link, base+"/desktop/tasks") || !strings.Contains(link, `rel="successor-version"`) {
		t.Fatalf("Link = %q, want the desktop successor", link)
	}

	canonical := doJSON(t, router, http.MethodPost, base+"/desktop/tasks", token, "22222222-2222-4222-8222-222222222222", map[string]any{
		"input": "写一份简报",
	})
	if canonical.Code != http.StatusAccepted {
		t.Fatalf("canonical task = %d: %s", canonical.Code, canonical.Body.String())
	}
	if got := canonical.Header().Get("Deprecation"); got != "" {
		t.Fatalf("canonical Deprecation = %q, want empty", got)
	}
}
