package httpapi

import (
	"io"
	"log/slog"
	"net/http"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
	"github.com/deos/control-plane/internal/cloudagent/queue"
	"github.com/deos/control-plane/internal/store"
)

func testCloudAgentRouter(opts ...Option) (http.Handler, *auth.Manager) {
	manager := auth.NewManager(testSecret, 15*time.Minute)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	return NewRouter(logger, store.NewMemory(), manager, internalToken, 12, testGatewayURL, opts...), manager
}

// TestDialogGateDialogOnlyPreservesLegacyAPIs verifies that the opt-in dialog
// store serves conversational routes while the legacy plan/run routes stay
// unavailable when DEOS_CLOUD_AGENT_ENABLED is disabled.
func TestDialogGateDialogOnlyPreservesLegacyAPIs(t *testing.T) {
	router, _ := testCloudAgentRouter(WithCloudAgentDialog(dialogstore.New(nil)))
	session := login(t, router, "demo@deos.local", "demo1234")
	base := "/v1/orgs/" + demoOrgID + "/workspaces/"

	// The gate accepts the request and reaches UUID validation; the nil-pool
	// store is never called because the workspace id is invalid.
	dialog := doJSON(t, router, http.MethodGet,
		base+"not-a-uuid/agent/conversations", session.Token, "", nil)
	if dialog.Code != http.StatusNotFound {
		t.Fatalf("dialog status = %d, body = %s, want 404 from workspace validation",
			dialog.Code, dialog.Body.String())
	}

	legacy := doJSON(t, router, http.MethodGet,
		base+"00000000-0000-0000-0000-000000000002/agent/plans", session.Token, "", nil)
	if legacy.Code != http.StatusServiceUnavailable {
		t.Fatalf("legacy plans status = %d, body = %s, want 503", legacy.Code, legacy.Body.String())
	}
}

// TestDialogGateLegacyOnlyAndDisabled checks backward compatibility: enabling
// only the legacy store does not expose dialog APIs, and the default entirely
// disabled configuration answers 503 for both families.
func TestDialogGateLegacyOnlyAndDisabled(t *testing.T) {
	base := "/v1/orgs/" + demoOrgID + "/workspaces/00000000-0000-0000-0000-000000000002"

	t.Run("legacy only", func(t *testing.T) {
		router, _ := testCloudAgentRouter(WithCloudAgent(queue.NewStore(nil)))
		session := login(t, router, "demo@deos.local", "demo1234")
		dialog := doJSON(t, router, http.MethodGet, base+"/agent/conversations", session.Token, "", nil)
		if dialog.Code != http.StatusServiceUnavailable {
			t.Fatalf("dialog status = %d, body = %s, want 503", dialog.Code, dialog.Body.String())
		}
	})

	t.Run("disabled", func(t *testing.T) {
		router, _ := testCloudAgentRouter()
		session := login(t, router, "demo@deos.local", "demo1234")
		for _, path := range []string{"/agent/conversations", "/agent/plans"} {
			recorder := doJSON(t, router, http.MethodGet, base+path, session.Token, "", nil)
			if recorder.Code != http.StatusServiceUnavailable {
				t.Fatalf("%s status = %d, body = %s, want 503", path, recorder.Code, recorder.Body.String())
			}
		}
	})
}
