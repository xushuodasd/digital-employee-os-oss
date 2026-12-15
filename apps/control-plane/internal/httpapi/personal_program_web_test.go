package httpapi

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/workspace"
	"github.com/google/uuid"
)

type programWebTestStore struct {
	*store.Memory
	store.PersonalAppVersionStore
	candidate        domain.PersonalAppVersion
	release          string
	beforeLockedOpen func()
}

func (s *programWebTestStore) GetPersonalAppVersion(ctx context.Context, orgID, userID, appID, versionID string) (domain.PersonalAppVersion, error) {
	if _, err := s.GetPersonalApp(ctx, orgID, userID, appID); err != nil {
		return domain.PersonalAppVersion{}, err
	}
	if s.candidate.AppID != appID || s.candidate.ID != versionID {
		return domain.PersonalAppVersion{}, store.ErrNotFound
	}
	return s.candidate, nil
}

func (s *programWebTestStore) GetPersonalAppRelease(ctx context.Context, orgID, userID, appID string) (domain.PersonalAppRelease, error) {
	if _, err := s.GetPersonalApp(ctx, orgID, userID, appID); err != nil {
		return domain.PersonalAppRelease{}, err
	}
	if s.release == "" {
		return domain.PersonalAppRelease{}, store.ErrNotFound
	}
	return domain.PersonalAppRelease{AppID: appID, VersionID: s.release}, nil
}

func (s *programWebTestStore) WithPersonalAppLaunch(ctx context.Context, orgID, userID, appID, versionID string, preview bool, launch func(context.Context) error) error {
	if preview {
		return launch(ctx)
	}
	if s.beforeLockedOpen != nil {
		s.beforeLockedOpen()
	}
	release, err := s.GetPersonalAppRelease(ctx, orgID, userID, appID)
	if err == store.ErrNotFound || err == nil && release.VersionID != versionID {
		return store.ErrVersionConflict
	}
	if err != nil {
		return err
	}
	return launch(ctx)
}

func TestPersonalProgramWebSessionUsesOwnerAndVersion(t *testing.T) {
	var calls []webNodeCall
	node := newWebNodeServer(t, &calls)
	memory := &programWebTestStore{Memory: store.NewMemory()}
	manager := auth.NewManager(testSecret, 15*time.Minute)
	digest := strings.Repeat("a", 64)
	previewWorkloadID, releaseWorkloadID := uuid.NewString(), uuid.NewString()
	var launches []bool
	var handlers *Handlers
	router := NewRouter(slog.Default(), memory, manager, internalToken, 12, "http://127.0.0.1:9",
		WithWorkspaceRuntime(nodeagent.NewFakeRuntime("node-a"), nodeagent.NewFakeVolumes(),
			workspace.DefaultInteractiveProfile("deos/linux-workspace:local"), "node-a", node.URL),
		WithWorkspaceWeb(testWebOrigin),
		func(h *Handlers) { handlers = h },
		WithPersonalProgramLauncher(func(_ context.Context, app domain.PersonalApp, versionID, suppliedDigest string, preview bool) (string, error) {
			launches = append(launches, preview)
			if app.ID != memory.candidate.AppID || versionID != memory.candidate.ID || suppliedDigest != digest {
				t.Fatalf("launch target = %s %s %s", app.ID, versionID, suppliedDigest)
			}
			if preview {
				return previewWorkloadID, nil
			}
			return releaseWorkloadID, nil
		}, 8000),
	)
	owner := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	viewer := issueWorkspaceToken(t, manager, viewerID, demoOrgID, "viewer")
	ws := createPersonalWorkspace(t, router, demoOrgID, owner)
	app, err := memory.CreatePersonalApp(t.Context(), ws.OrgID, desktopUserID, "test-trace", domain.PersonalAppInput{
		WorkspaceID: ws.ID, Name: "七曜小账程序",
	})
	if err != nil {
		t.Fatal(err)
	}
	definition, err := json.Marshal(domain.PersonalProgramDefinition{
		Version: domain.PersonalAppDefinitionVersion, Kind: domain.PersonalAppKindLinuxWebProgram,
		Title: app.Name, Summary: "运行在 Linux 的记账程序", Digest: digest,
	})
	if err != nil {
		t.Fatal(err)
	}
	memory.candidate = domain.PersonalAppVersion{
		ID: uuid.NewString(), AppID: app.ID, Definition: definition,
	}
	endpoint := "/v1/orgs/" + ws.OrgID + "/personal-apps/" + app.ID + "/versions/" + memory.candidate.ID + "/web-session"
	if got := doJSON(t, router, http.MethodPost, endpoint, owner, "", map[string]any{"preview": true, "mode": "window"}); got.Code != http.StatusServiceUnavailable {
		t.Fatalf("window mode with no configured parent = %d, want 503", got.Code)
	}
	if got := doJSON(t, router, http.MethodPost, endpoint, viewer, "", map[string]any{"preview": true}); got.Code != http.StatusNotFound {
		t.Fatalf("other account status = %d, body %s", got.Code, got.Body)
	}
	if got := doJSON(t, router, http.MethodPost, endpoint, owner, "", map[string]any{"preview": false}); got.Code != http.StatusConflict {
		t.Fatalf("unreleased version status = %d, body %s", got.Code, got.Body)
	}
	memory.candidate.Definition = json.RawMessage(`{"version":1,"kind":"personal-records"}`)
	if got := doJSON(t, router, http.MethodPost, endpoint, owner, "", map[string]any{"preview": true}); got.Code != http.StatusConflict {
		t.Fatalf("declarative version status = %d, body %s", got.Code, got.Body)
	}
	memory.candidate.Definition = definition
	if len(launches) != 0 {
		t.Fatal("unauthorized requests started the program")
	}

	openSession := func(preview bool) (*url.URL, *http.Cookie) {
		t.Helper()
		got := doJSON(t, router, http.MethodPost, endpoint, owner, "", map[string]any{"preview": preview})
		if got.Code != http.StatusCreated {
			t.Fatalf("session status = %d, body %s", got.Code, got.Body)
		}
		var session domain.WorkspaceWebSession
		if err := json.Unmarshal(got.Body.Bytes(), &session); err != nil {
			t.Fatal(err)
		}
		entry, err := url.Parse(session.EntryURL)
		if err != nil {
			t.Fatal(err)
		}
		entered := doWebRequest(router, entry.Host, entry.RequestURI(), nil)
		if entered.Code != http.StatusFound || len(entered.Result().Cookies()) != 1 {
			t.Fatalf("entry status = %d, body %s", entered.Code, entered.Body)
		}
		return entry, entered.Result().Cookies()[0]
	}

	previewOrigin, previewCookie := openSession(true)
	memory.release = memory.candidate.ID
	memory.beforeLockedOpen = func() { memory.release = uuid.NewString() }
	if got := doJSON(t, router, http.MethodPost, endpoint, owner, "", map[string]any{"preview": false}); got.Code != http.StatusConflict || len(launches) != 1 {
		t.Fatalf("a release changed while opening should not launch: status %d, launches %v", got.Code, launches)
	}
	memory.beforeLockedOpen = nil
	memory.release = memory.candidate.ID
	releaseOrigin, releaseCookie := openSession(false)
	if !slices.Equal(launches, []bool{true, false}) {
		t.Fatalf("preview and release must launch in distinct modes, got %v", launches)
	}
	proxied := doWebRequest(router, releaseOrigin.Host, "/ledger", releaseCookie)
	if proxied.Code != http.StatusOK {
		t.Fatalf("program proxy status = %d, body %s", proxied.Code, proxied.Body)
	}
	if policies := proxied.Header().Values("Content-Security-Policy"); !slices.Equal(policies, []string{testUpstreamCSP, personalProgramContentSecurityPolicy}) {
		t.Fatalf("program proxy security policies = %q", policies)
	}
	if len(calls) != 1 || calls[0].path != "/v1/workloads/"+releaseWorkloadID+"/web/8000/ledger" || calls[0].cookie != "" {
		t.Fatalf("unexpected proxy target: %+v", calls)
	}
	memory.release = uuid.NewString()
	if got := doWebRequest(router, releaseOrigin.Host, "/ledger", releaseCookie); got.Code != http.StatusConflict {
		t.Fatalf("stale release status = %d, body %s", got.Code, got.Body)
	}
	if got := doWebRequest(router, previewOrigin.Host, "/ledger", previewCookie); got.Code != http.StatusOK {
		t.Fatalf("pinned preview status = %d, body %s", got.Code, got.Body)
	}
	if len(calls) != 2 || calls[1].path != "/v1/workloads/"+previewWorkloadID+"/web/8000/ledger" || calls[1].cookie != "" {
		t.Fatalf("preview was not routed to its own workload: %+v", calls)
	}

	WithPersonalProgramFrameOrigin(strings.ReplaceAll(testWebOrigin, "{id}", uuid.NewString()))(handlers)
	if got := doJSON(t, router, http.MethodPost, endpoint, owner, "", map[string]any{"preview": true, "mode": "window"}); got.Code != http.StatusServiceUnavailable {
		t.Fatalf("program origin cannot serve as desktop parent, status %d", got.Code)
	}
	WithPersonalProgramFrameOrigin("https://DESKTOP.example.test:443/")(handlers)
	open := doJSON(t, router, http.MethodPost, endpoint, owner, "", map[string]any{"preview": true, "mode": "window"})
	if open.Code != http.StatusCreated {
		t.Fatalf("window session issuance: %d %s", open.Code, open.Body)
	}
	var embedded domain.WorkspaceWebSession
	if err := json.Unmarshal(open.Body.Bytes(), &embedded); err != nil {
		t.Fatal(err)
	}
	entry := func(parent, dest string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, embedded.EntryURL, nil)
		req.Header.Set("Referer", parent)
		req.Header.Set("Sec-Fetch-Dest", dest)
		resp := httptest.NewRecorder()
		router.ServeHTTP(resp, req)
		return resp
	}
	for _, unauthorized := range []*httptest.ResponseRecorder{
		entry("https://elsewhere.example.test/", "iframe"),
		entry("https://desktop.example.test/", "document"),
	} {
		if unauthorized.Code != http.StatusForbidden || len(unauthorized.Result().Cookies()) != 0 {
			t.Fatalf("window ticket admitted from wrong parent or destination: %d", unauthorized.Code)
		}
	}
	entered := entry("https://desktop.example.test/", "iframe")
	cookies := entered.Result().Cookies()
	if entered.Code != http.StatusFound || len(cookies) != 1 || !cookies[0].HttpOnly || !cookies[0].Secure ||
		!cookies[0].Partitioned || cookies[0].SameSite != http.SameSiteNoneMode || cookies[0].Domain != "" {
		t.Fatalf("invalid embedded session cookie: HTTP %d, %d cookies", entered.Code, len(cookies))
	}
	if replayed := entry("https://desktop.example.test/", "iframe"); replayed.Code != http.StatusUnauthorized {
		t.Fatalf("embedded ticket was not single use: HTTP %d", replayed.Code)
	}
	appOrigin, err := url.Parse(embedded.Origin)
	if err != nil {
		t.Fatal(err)
	}
	forwarded := doWebRequest(router, appOrigin.Host, "/ledger", cookies[0])
	if forwarded.Code != http.StatusOK || !slices.Equal(forwarded.Header().Values("Content-Security-Policy"), []string{
		testUpstreamCSP, personalProgramBasePolicy + "https://desktop.example.test",
	}) || forwarded.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("embedded response: HTTP %d, policies %v", forwarded.Code, forwarded.Header().Values("Content-Security-Policy"))
	}
}

func TestPersonalProgramCSPBlocksTopLevelNavigation(t *testing.T) {
	wantSandbox := []string{"allow-forms", "allow-scripts", "allow-same-origin"}
	forbidden := []string{
		"allow-popups",
		"allow-top-navigation",
		"allow-top-navigation-by-user-activation",
	}
	for _, policy := range []string{personalProgramContentSecurityPolicy, personalProgramBasePolicy + "https://ws-test.localhost"} {
		var sandbox []string
		for _, directive := range strings.Split(policy, ";") {
			fields := strings.Fields(directive)
			if len(fields) > 0 && fields[0] == "sandbox" {
				sandbox = fields[1:]
			}
		}
		if !slices.Equal(sandbox, wantSandbox) {
			t.Fatalf("program sandbox tokens = %q, want %q", sandbox, wantSandbox)
		}
		for _, token := range forbidden {
			if strings.Contains(policy, token) {
				t.Fatalf("program policy must not grant %q: %q", token, policy)
			}
		}
	}
}
