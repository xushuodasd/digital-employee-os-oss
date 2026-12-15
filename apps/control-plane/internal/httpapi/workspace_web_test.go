package httpapi

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/workspace"
)

const (
	testWebOrigin   = "http://ws-{id}.localhost:15384"
	testUpstreamCSP = "default-src *"
)

type webNodeCall struct {
	path   string
	host   string
	orgID  string
	token  string
	cookie string
}

func newWebNodeServer(t *testing.T, calls *[]webNodeCall) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		*calls = append(*calls, webNodeCall{
			path:   r.URL.Path,
			host:   r.Host,
			orgID:  r.URL.Query().Get("orgId"),
			token:  r.Header.Get("X-Deos-Internal-Token"),
			cookie: r.Header.Get("Cookie"),
		})
		w.Header().Set("Content-Type", "text/html")
		w.Header().Set("Content-Security-Policy", testUpstreamCSP)
		_, _ = w.Write([]byte("app-body:" + r.URL.Path))
	}))
	t.Cleanup(server.Close)
	return server
}

func newWebTestRouter(t *testing.T, nodeBase string) (http.Handler, *auth.Manager, *store.Memory) {
	t.Helper()
	memory := store.NewMemory()
	manager := auth.NewManager(testSecret, 15*time.Minute)
	fake := nodeagent.NewFakeRuntime("node-a")
	volumes := nodeagent.NewFakeVolumes()
	profile := workspace.DefaultInteractiveProfile("deos/linux-workspace:local")
	router := NewRouter(
		slog.Default(), memory, manager, internalToken, 12, "http://127.0.0.1:9",
		WithWorkspaceRuntime(fake, volumes, profile, "node-a", nodeBase),
		WithWorkspaceWeb(testWebOrigin),
	)
	return router, manager, memory
}

func createReadyWorkspace(t *testing.T, router http.Handler, token string) domain.Workspace {
	t.Helper()
	base := "/v1/orgs/" + demoOrgID + "/workspaces"
	created := doJSON(t, router, http.MethodPost, base, token, "", map[string]any{})
	if created.Code != http.StatusCreated && created.Code != http.StatusOK {
		t.Fatalf("ensure workspace = %d: %s", created.Code, created.Body.String())
	}
	var ws domain.Workspace
	if err := json.Unmarshal(created.Body.Bytes(), &ws); err != nil {
		t.Fatalf("decode workspace: %v", err)
	}
	started := doJSON(t, router, http.MethodPost, base+"/"+ws.ID+"/start", token, "", nil)
	if started.Code != http.StatusOK {
		t.Fatalf("start workspace = %d: %s", started.Code, started.Body.String())
	}
	if err := json.Unmarshal(started.Body.Bytes(), &ws); err != nil {
		t.Fatalf("decode started workspace: %v", err)
	}
	if ws.ObservedState != domain.WorkspaceObservedReady {
		t.Fatalf("workspace not ready: %+v", ws)
	}
	return ws
}

func doWebRequest(router http.Handler, host, path string, cookie *http.Cookie) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodGet, "http://"+host+path, nil)
	request.Host = host
	if cookie != nil {
		request.AddCookie(cookie)
	}
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, request)
	return recorder
}

func TestWorkspaceWebEntryProxyFlow(t *testing.T) {
	var calls []webNodeCall
	node := newWebNodeServer(t, &calls)
	router, manager, _ := newWebTestRouter(t, node.URL)
	owner := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	ws := createReadyWorkspace(t, router, owner)
	base := "/v1/orgs/" + demoOrgID + "/workspaces/" + ws.ID

	registered := doJSON(t, router, http.MethodPost, base+"/web-apps", owner, "", map[string]any{
		"port": 8080, "label": "demo",
	})
	if registered.Code != http.StatusCreated {
		t.Fatalf("register web app = %d: %s", registered.Code, registered.Body.String())
	}
	missing := doJSON(t, router, http.MethodPost, base+"/web-sessions", owner, "", map[string]any{"port": 8081})
	if missing.Code != http.StatusNotFound {
		t.Fatalf("unregistered port session = %d, want 404", missing.Code)
	}

	created := doJSON(t, router, http.MethodPost, base+"/web-sessions", owner, "", map[string]any{"port": 8080})
	if created.Code != http.StatusCreated {
		t.Fatalf("create web session = %d: %s", created.Code, created.Body.String())
	}
	var session domain.WorkspaceWebSession
	if err := json.Unmarshal(created.Body.Bytes(), &session); err != nil {
		t.Fatalf("decode session: %v", err)
	}
	host := strings.TrimPrefix(strings.TrimPrefix(session.Origin, "http://"), "/")
	if host != "ws-"+session.ID+".localhost:15384" {
		t.Fatalf("origin = %q", session.Origin)
	}
	if !strings.Contains(session.EntryURL, "/__deos/enter?ticket="+session.Ticket) {
		t.Fatalf("entry url = %q", session.EntryURL)
	}
	if session.Generation != ws.Generation {
		t.Fatalf("session generation = %d, workspace = %d", session.Generation, ws.Generation)
	}

	enterPath := "/__deos/enter?ticket=" + session.Ticket
	entered := doWebRequest(router, host, enterPath, nil)
	if entered.Code != http.StatusFound {
		t.Fatalf("enter = %d: %s", entered.Code, entered.Body.String())
	}
	cookies := entered.Result().Cookies()
	if len(cookies) == 0 || cookies[0].Name != workspaceWebCookieName || !cookies[0].HttpOnly {
		t.Fatalf("entry cookie = %+v", cookies)
	}
	cookie := cookies[0]

	// The ticket is single use.
	if replay := doWebRequest(router, host, enterPath, nil); replay.Code != http.StatusUnauthorized {
		t.Fatalf("ticket replay = %d, want 401", replay.Code)
	}
	// Without the host-bound cookie the app origin is closed.
	if denied := doWebRequest(router, host, "/", nil); denied.Code != http.StatusUnauthorized {
		t.Fatalf("missing cookie = %d, want 401", denied.Code)
	}
	// A cookie issued for another session host does not work.
	otherHost := "ws-" + "00000000-0000-0000-0000-0000000000ff" + ".localhost:15384"
	if denied := doWebRequest(router, otherHost, "/", cookie); denied.Code != http.StatusUnauthorized {
		t.Fatalf("foreign host cookie = %d, want 401", denied.Code)
	}

	proxied := doWebRequest(router, host, "/hello/world?x=1", cookie)
	if proxied.Code != http.StatusOK || len(calls) != 1 {
		t.Fatalf("proxy = %d %q calls=%d", proxied.Code, proxied.Body.String(), len(calls))
	}
	call := calls[0]
	if proxied.Body.String() != "app-body:"+call.path {
		t.Fatalf("proxy body = %q", proxied.Body.String())
	}
	if policies := proxied.Header().Values("Content-Security-Policy"); !slices.Equal(policies, []string{testUpstreamCSP}) {
		t.Fatalf("workspace proxy security policies = %q", policies)
	}
	if call.path != "/v1/workloads/"+ws.WorkloadID+"/web/8080/hello/world" {
		t.Fatalf("node path = %q", call.path)
	}
	if call.host != host {
		t.Fatalf("node host = %q, want %q", call.host, host)
	}
	if call.orgID != demoOrgID || call.token != internalToken {
		t.Fatalf("node auth = org %q token %q", call.orgID, call.token)
	}
	if strings.Contains(call.cookie, workspaceWebCookieName) {
		t.Fatalf("platform cookie leaked to node/app: %q", call.cookie)
	}

	// Stopping the workspace increments the generation and closes the entry.
	stopped := doJSON(t, router, http.MethodPost, base+"/stop", owner, "", nil)
	if stopped.Code != http.StatusOK {
		t.Fatalf("stop workspace = %d", stopped.Code)
	}
	if closed := doWebRequest(router, host, "/hello", cookie); closed.Code != http.StatusConflict {
		t.Fatalf("after restart = %d, want 409", closed.Code)
	}
}

func TestWorkspaceWebEntryIsolatedFromAPIRoutes(t *testing.T) {
	var calls []webNodeCall
	node := newWebNodeServer(t, &calls)
	router, manager, _ := newWebTestRouter(t, node.URL)
	owner := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	ws := createReadyWorkspace(t, router, owner)
	base := "/v1/orgs/" + demoOrgID + "/workspaces/" + ws.ID
	doJSON(t, router, http.MethodPost, base+"/web-apps", owner, "", map[string]any{"port": 8080})
	created := doJSON(t, router, http.MethodPost, base+"/web-sessions", owner, "", map[string]any{"port": 8080})
	var session domain.WorkspaceWebSession
	_ = json.Unmarshal(created.Body.Bytes(), &session)
	host := "ws-" + session.ID + ".localhost:15384"
	entered := doWebRequest(router, host, "/__deos/enter?ticket="+session.Ticket, nil)
	cookie := entered.Result().Cookies()[0]

	// An API path on the app origin is proxied to the app, never handled by the
	// control-plane API with the OS session.
	proxied := doWebRequest(router, host, "/v1/me", cookie)
	if proxied.Code != http.StatusOK || !strings.HasPrefix(proxied.Body.String(), "app-body:/v1/workloads/") {
		t.Fatalf("app-origin API path = %d %q", proxied.Code, proxied.Body.String())
	}
	if calls[len(calls)-1].path != "/v1/workloads/"+ws.WorkloadID+"/web/8080/v1/me" {
		t.Fatalf("node path = %q", calls[len(calls)-1].path)
	}
}

func TestWorkspaceWebEntryDeniesOtherAccountsAndTenants(t *testing.T) {
	var calls []webNodeCall
	node := newWebNodeServer(t, &calls)
	router, manager, _ := newWebTestRouter(t, node.URL)
	owner := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	peer := issueWorkspaceToken(t, manager, "00000000-0000-0000-0000-000000000003", demoOrgID, "viewer")
	otherOrg := issueWorkspaceToken(t, manager, "00000000-0000-0000-0000-000000000011", "00000000-0000-0000-0000-000000000010", "owner")
	ws := createReadyWorkspace(t, router, owner)
	base := "/v1/orgs/" + demoOrgID + "/workspaces/" + ws.ID

	if denied := doJSON(t, router, http.MethodPost, base+"/web-apps", peer, "", map[string]any{"port": 8080}); denied.Code != http.StatusNotFound {
		t.Fatalf("peer register = %d, want 404", denied.Code)
	}
	if denied := doJSON(t, router, http.MethodPost, base+"/web-sessions", peer, "", map[string]any{"port": 8080}); denied.Code != http.StatusNotFound {
		t.Fatalf("peer session = %d, want 404", denied.Code)
	}
	if denied := doJSON(t, router, http.MethodPost, base+"/web-sessions", otherOrg, "", map[string]any{"port": 8080}); denied.Code != http.StatusForbidden {
		t.Fatalf("cross tenant session = %d, want 403", denied.Code)
	}
}

func TestWorkspaceWebEntryDisabledWithoutOrigin(t *testing.T) {
	memory := store.NewMemory()
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(slog.Default(), memory, manager, internalToken, 12, "http://127.0.0.1:9")
	owner := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	created := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/workspaces", owner, "", map[string]any{})
	var ws domain.Workspace
	_ = json.Unmarshal(created.Body.Bytes(), &ws)
	response := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/workspaces/"+ws.ID+"/web-sessions", owner, "", map[string]any{"port": 8080})
	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("disabled entry = %d, want 503", response.Code)
	}
}

func TestSafeWebNextRejectsOpenRedirects(t *testing.T) {
	cases := map[string]string{
		"":             "/",
		"/apps":        "/apps",
		"https://evil": "/",
		"//evil.test":  "/",
		"/\\evil.test": "/",
		"/\t/evil":     "/",
		"/\x00/evil":   "/",
		"/ok?x=1":      "/ok?x=1",
	}
	for input, want := range cases {
		if got := safeWebNext(input); got != want {
			t.Fatalf("safeWebNext(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestWorkspaceWebHubExpiresTicketsAndSessions(t *testing.T) {
	hub, ok := newWorkspaceWebHub(testWebOrigin)
	if !ok {
		t.Fatal("hub not parsed")
	}
	session := domain.WorkspaceWebSession{
		ID: "11111111-1111-1111-1111-111111111111", OrgID: demoOrgID, WorkspaceID: "w", UserID: "u",
		Port: 8080, ExpiresAt: time.Now().Add(time.Minute), TicketExpiresAt: time.Now().Add(-time.Second),
	}
	hub.create(session, "ticket", nil)
	if _, _, err := hub.redeem(session.ID, "ticket", ""); err != errWebTicketInvalid {
		t.Fatalf("expired ticket err = %v", err)
	}
	if _, _, err := hub.redeem(session.ID, "wrong", ""); err != errWebTicketInvalid {
		t.Fatalf("wrong ticket err = %v", err)
	}
	if _, _, err := hub.redeem("22222222-2222-2222-2222-222222222222", "ticket", ""); err != errWebSessionNotFound {
		t.Fatalf("unknown session err = %v", err)
	}

	fresh := domain.WorkspaceWebSession{
		ID: "33333333-3333-3333-3333-333333333333", OrgID: demoOrgID, WorkspaceID: "w", UserID: "u",
		Port: 8080, ExpiresAt: time.Now().Add(time.Minute), TicketExpiresAt: time.Now().Add(time.Minute),
	}
	hub.create(fresh, "ticket-2", nil)
	if _, _, err := hub.redeem(fresh.ID, "ticket-2", ""); err != nil {
		t.Fatalf("redeem: %v", err)
	}
	if _, _, err := hub.redeem(fresh.ID, "ticket-2", ""); err != errWebTicketInvalid {
		t.Fatalf("second redeem err = %v", err)
	}
}
