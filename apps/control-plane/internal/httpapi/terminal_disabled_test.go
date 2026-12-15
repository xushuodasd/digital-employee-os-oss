package httpapi

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/terminal"
)

func TestDisabledWorkspaceTerminal(t *testing.T) {
	manager := auth.NewManager(testSecret, 15*time.Minute)
	hub := terminal.NewHub()
	router := NewRouter(slog.Default(), store.NewMemory(), manager, internalToken, 12, "http://127.0.0.1:9", WithTerminalHub(hub), WithTerminalEnabled(false))
	owner := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	other := issueWorkspaceToken(t, manager, "00000000-0000-0000-0000-000000000004", demoOrgID, "viewer")
	base := "/v1/orgs/" + demoOrgID + "/workspaces"
	created := doJSON(t, router, http.MethodPost, base, owner, "", nil)
	var ws domain.Workspace
	if err := json.Unmarshal(created.Body.Bytes(), &ws); err != nil || created.Code != 201 {
		t.Fatalf("create workspace: %d, %v", created.Code, err)
	}
	sessions := base + "/" + ws.ID + "/terminal-sessions"
	assertDisabled := func(w *httptest.ResponseRecorder) {
		t.Helper()
		var result struct {
			Code string `json:"code"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || w.Code != 503 || result.Code != "TERMINAL_DISABLED" {
			t.Fatalf("expected disabled; HTTP %d, code %q, err %v", w.Code, result.Code, err)
		}
	}
	assertDisabled(doJSON(t, router, http.MethodPost, sessions, owner, "", nil))
	if w := doJSON(t, router, http.MethodPost, sessions, other, "", nil); w.Code != 404 {
		t.Fatalf("other account: HTTP %d", w.Code)
	}
	session, err := hub.Create(terminal.CreateInput{OrgID: ws.OrgID, WorkspaceID: ws.ID, UserID: desktopUserID, WorkloadID: ws.ID, Generation: ws.Generation})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, sessions+"/"+session.ID+"/ws", nil)
	req.Header.Set("Sec-WebSocket-Protocol", "deos.terminal.v1, "+session.Token)
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, req)
	assertDisabled(recorder)
	if w := doJSON(t, router, http.MethodPost, sessions+"/"+session.ID+"/close", owner, "", nil); w.Code != 200 {
		t.Fatalf("close: HTTP %d", w.Code)
	}
}
