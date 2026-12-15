package httpapi

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/url"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

func remoteAppFixture(id, entry, plan string, priceCents int) domain.App {
	return domain.App{
		ID: id, Name: "远程演示", Version: "0.1.0", Type: "remote", Category: "demo",
		Entry: entry, Permissions: []string{"host.notify"}, Status: "published",
		Plan: plan, PriceCents: priceCents, MinCoreVersion: "0.0.0", Distribution: "remote",
	}
}

func newRemoteTestRouter(t *testing.T, apps ...domain.App) (http.Handler, *auth.Manager) {
	t.Helper()
	memory := store.NewMemory()
	for _, app := range apps {
		memory.SeedApp(app)
	}
	manager := auth.NewManager(testSecret, 15*time.Minute)
	return NewRouter(slog.Default(), memory, manager, internalToken, 12, testGatewayURL), manager
}

func newRemoteTestRouterWithInstall(t *testing.T, install domain.Install, apps ...domain.App) (http.Handler, *auth.Manager) {
	t.Helper()
	memory := store.NewMemory()
	for _, app := range apps {
		memory.SeedApp(app)
	}
	memory.SeedInstall(demoOrgID, install)
	manager := auth.NewManager(testSecret, 15*time.Minute)
	return NewRouter(slog.Default(), memory, manager, internalToken, 12, testGatewayURL), manager
}

func installTestApp(t *testing.T, router http.Handler, token, appID string, scopes []string, subscribe bool) {
	t.Helper()
	recorder := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/apps/"+appID+"/install", token, "install-"+appID,
		map[string]any{"version": "0.1.0", "scopes": scopes, "subscribe": subscribe})
	if recorder.Code != http.StatusCreated {
		t.Fatalf("install status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
}

func TestAppSessionHappyPath(t *testing.T) {
	router, _ := newRemoteTestRouter(t, remoteAppFixture("remote-demo", "https://apps.example.com/demo/", "free", 0))
	owner := login(t, router, "demo@deos.local", "demo1234")
	installTestApp(t, router, owner.Token, "remote-demo", []string{"host.notify"}, false)

	recorder := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/apps/remote-demo/session", owner.Token, "", nil)
	if recorder.Code != http.StatusCreated {
		t.Fatalf("session status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var session domain.AppSession
	if err := json.Unmarshal(recorder.Body.Bytes(), &session); err != nil {
		t.Fatalf("decode session: %v", err)
	}
	if session.SessionID == "" || session.AppID != "remote-demo" || session.Title != "远程演示" {
		t.Fatalf("unexpected session: %+v", session)
	}
	if session.Origin != "https://apps.example.com" || session.EntryURL != "https://apps.example.com/demo/" {
		t.Fatalf("unexpected entry: %+v", session)
	}
	if len(session.Permissions) != 1 || session.Permissions[0] != "host.notify" {
		t.Fatalf("unexpected permissions: %+v", session.Permissions)
	}
	if !session.ExpiresAt.After(time.Now().UTC()) {
		t.Fatalf("session should expire in the future: %s", session.ExpiresAt)
	}

	audit := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/audit", owner.Token, "", nil)
	if audit.Code != http.StatusOK || !bytes.Contains(audit.Body.Bytes(), []byte("app.session.create")) {
		t.Fatalf("audit missing app.session.create: %s", audit.Body.String())
	}
}

func TestAppSessionRequiresInstall(t *testing.T) {
	router, _ := newRemoteTestRouter(t, remoteAppFixture("remote-demo", "https://apps.example.com/demo/", "free", 0))
	owner := login(t, router, "demo@deos.local", "demo1234")

	recorder := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/apps/remote-demo/session", owner.Token, "", nil)
	if recorder.Code != http.StatusConflict || !bytes.Contains(recorder.Body.Bytes(), []byte("APP_NOT_INSTALLED")) {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
}

func TestAppSessionRejectsBuiltinApp(t *testing.T) {
	router, _ := newRemoteTestRouter(t)
	owner := login(t, router, "demo@deos.local", "demo1234")

	recorder := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/apps/bid-radar/session", owner.Token, "", nil)
	if recorder.Code != http.StatusConflict || !bytes.Contains(recorder.Body.Bytes(), []byte("APP_NOT_REMOTE")) {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
}

func TestAppSessionRejectsHiddenApp(t *testing.T) {
	hidden := remoteAppFixture("remote-hidden", "https://apps.example.com/hidden/", "free", 0)
	hidden.Status = "hidden"
	router, _ := newRemoteTestRouter(t, hidden)
	owner := login(t, router, "demo@deos.local", "demo1234")

	recorder := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/apps/remote-hidden/session", owner.Token, "", nil)
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
}

func TestAppSessionRejectsInvalidEntry(t *testing.T) {
	router, _ := newRemoteTestRouter(t, remoteAppFixture("remote-bad", "javascript:alert(1)", "free", 0))
	owner := login(t, router, "demo@deos.local", "demo1234")
	installTestApp(t, router, owner.Token, "remote-bad", []string{"host.notify"}, false)

	recorder := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/apps/remote-bad/session", owner.Token, "", nil)
	if recorder.Code != http.StatusBadRequest || !bytes.Contains(recorder.Body.Bytes(), []byte("INVALID_REMOTE_ENTRY")) {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
}

func TestAppSessionLoopbackRequiresOptIn(t *testing.T) {
	router, _ := newRemoteTestRouter(t, remoteAppFixture("remote-local", "http://127.0.0.1:4174/", "free", 0))
	owner := login(t, router, "demo@deos.local", "demo1234")
	installTestApp(t, router, owner.Token, "remote-local", []string{"host.notify"}, false)

	blocked := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/apps/remote-local/session", owner.Token, "", nil)
	if blocked.Code != http.StatusBadRequest {
		t.Fatalf("loopback should be blocked by default: %d, %s", blocked.Code, blocked.Body.String())
	}

	t.Setenv("REMOTE_APP_ALLOW_LOOPBACK", "1")
	allowed := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/apps/remote-local/session", owner.Token, "", nil)
	if allowed.Code != http.StatusCreated {
		t.Fatalf("loopback opt-in status = %d, body = %s", allowed.Code, allowed.Body.String())
	}
	var session domain.AppSession
	if err := json.Unmarshal(allowed.Body.Bytes(), &session); err != nil {
		t.Fatalf("decode session: %v", err)
	}
	if session.Origin != "http://127.0.0.1:4174" {
		t.Fatalf("unexpected origin: %s", session.Origin)
	}
}

func TestAppSessionPaidRequiresSubscription(t *testing.T) {
	router, _ := newRemoteTestRouter(t, remoteAppFixture("remote-paid", "https://apps.example.com/paid/", "paid", 9900))
	owner := login(t, router, "demo@deos.local", "demo1234")
	installTestApp(t, router, owner.Token, "remote-paid", []string{"host.notify"}, false)

	blocked := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/apps/remote-paid/session", owner.Token, "", nil)
	if blocked.Code != http.StatusPaymentRequired || !bytes.Contains(blocked.Body.Bytes(), []byte("SUBSCRIPTION_REQUIRED")) {
		t.Fatalf("status = %d, body = %s", blocked.Code, blocked.Body.String())
	}
	audit := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/audit", owner.Token, "", nil)
	if !bytes.Contains(audit.Body.Bytes(), []byte("app.session.denied")) {
		t.Fatalf("audit missing app.session.denied: %s", audit.Body.String())
	}

	subscribe := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/apps/remote-paid/subscribe", owner.Token, "", nil)
	if subscribe.Code != http.StatusOK {
		t.Fatalf("subscribe status = %d, body = %s", subscribe.Code, subscribe.Body.String())
	}
	allowed := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/apps/remote-paid/session", owner.Token, "", nil)
	if allowed.Code != http.StatusCreated {
		t.Fatalf("subscribed session status = %d, body = %s", allowed.Code, allowed.Body.String())
	}
}

func TestAppSessionRejectsExpiredTrial(t *testing.T) {
	paid := remoteAppFixture("remote-trial", "https://apps.example.com/trial/", "paid", 9900)
	paid.TrialDays = 7
	past := time.Now().UTC().Add(-time.Hour)
	future := time.Now().UTC().Add(24 * time.Hour)
	router, _ := newRemoteTestRouterWithInstall(t, domain.Install{
		ID: "install-remote-trial", AppID: "remote-trial", Version: "0.1.0", Status: "installed",
		Plan: "paid", SubscriptionStatus: "trialing", TrialEndsAt: &past, CurrentPeriodEnd: &future,
	}, paid)
	owner := login(t, router, "demo@deos.local", "demo1234")

	recorder := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/apps/remote-trial/session", owner.Token, "", nil)
	if recorder.Code != http.StatusPaymentRequired {
		t.Fatalf("expired trial status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
}

func TestAppSessionReturnsGrantedScopesOnly(t *testing.T) {
	app := remoteAppFixture("remote-scoped", "https://apps.example.com/scoped/", "free", 0)
	app.Permissions = []string{"host.notify", "host.close"}
	router, _ := newRemoteTestRouter(t, app)
	owner := login(t, router, "demo@deos.local", "demo1234")
	installTestApp(t, router, owner.Token, "remote-scoped", []string{"host.notify"}, false)

	recorder := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/apps/remote-scoped/session", owner.Token, "", nil)
	if recorder.Code != http.StatusCreated {
		t.Fatalf("session status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var session domain.AppSession
	if err := json.Unmarshal(recorder.Body.Bytes(), &session); err != nil {
		t.Fatalf("decode session: %v", err)
	}
	if len(session.Permissions) != 1 || session.Permissions[0] != "host.notify" {
		t.Fatalf("session must return granted scopes, got %+v", session.Permissions)
	}
}

func TestAppSessionFiltersStaleGrants(t *testing.T) {
	app := remoteAppFixture("remote-shrunk", "https://apps.example.com/shrunk/", "free", 0)
	app.Permissions = []string{"host.notify"}
	router, _ := newRemoteTestRouterWithInstall(t, domain.Install{
		ID: "install-remote-shrunk", AppID: "remote-shrunk", Version: "0.1.0", Status: "installed",
		GrantedScopes: []string{"host.close", "host.notify"},
	}, app)
	owner := login(t, router, "demo@deos.local", "demo1234")

	recorder := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/apps/remote-shrunk/session", owner.Token, "", nil)
	if recorder.Code != http.StatusCreated {
		t.Fatalf("session status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var session domain.AppSession
	if err := json.Unmarshal(recorder.Body.Bytes(), &session); err != nil {
		t.Fatalf("decode session: %v", err)
	}
	if len(session.Permissions) != 1 || session.Permissions[0] != "host.notify" {
		t.Fatalf("session must intersect grants with declared permissions, got %+v", session.Permissions)
	}
}

func TestAppSessionNormalizesEntryURL(t *testing.T) {
	router, _ := newRemoteTestRouter(t,
		remoteAppFixture("remote-normal", "https://Apps.Example.COM./demo/?x=1", "free", 0))
	owner := login(t, router, "demo@deos.local", "demo1234")
	installTestApp(t, router, owner.Token, "remote-normal", []string{"host.notify"}, false)

	recorder := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/apps/remote-normal/session", owner.Token, "", nil)
	if recorder.Code != http.StatusCreated {
		t.Fatalf("session status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var session domain.AppSession
	if err := json.Unmarshal(recorder.Body.Bytes(), &session); err != nil {
		t.Fatalf("decode session: %v", err)
	}
	if session.Origin != "https://apps.example.com" {
		t.Fatalf("unexpected origin: %s", session.Origin)
	}
	parsed, err := url.Parse(session.EntryURL)
	if err != nil {
		t.Fatalf("parse entry: %v", err)
	}
	if parsed.Scheme+"://"+parsed.Host != session.Origin {
		t.Fatalf("entry origin %s does not match %s", parsed.Scheme+"://"+parsed.Host, session.Origin)
	}
	if session.EntryURL != "https://apps.example.com/demo/?x=1" {
		t.Fatalf("unexpected entry url: %s", session.EntryURL)
	}
}

func TestAppSessionRateLimit(t *testing.T) {
	router, _ := newRemoteTestRouter(t,
		remoteAppFixture("remote-rate", "https://apps.example.com/rate/", "free", 0),
		remoteAppFixture("remote-rate-2", "https://apps.example.com/rate2/", "free", 0))
	owner := login(t, router, "demo@deos.local", "demo1234")
	installTestApp(t, router, owner.Token, "remote-rate", []string{"host.notify"}, false)
	installTestApp(t, router, owner.Token, "remote-rate-2", []string{"host.notify"}, false)

	for attempt := 0; attempt < 10; attempt++ {
		appID := "remote-rate"
		if attempt%2 == 1 {
			appID = "remote-rate-2"
		}
		recorder := doJSON(t, router, http.MethodPost,
			"/v1/orgs/"+demoOrgID+"/apps/"+appID+"/session", owner.Token, "", nil)
		if recorder.Code != http.StatusCreated {
			t.Fatalf("session %d status = %d, body = %s", attempt+1, recorder.Code, recorder.Body.String())
		}
	}
	limited := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/apps/remote-rate/session", owner.Token, "", nil)
	if limited.Code != http.StatusTooManyRequests || !bytes.Contains(limited.Body.Bytes(), []byte("RATE_LIMITED")) {
		t.Fatalf("rate limit status = %d, body = %s", limited.Code, limited.Body.String())
	}
	if again := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/apps/remote-rate-2/session", owner.Token, "", nil); again.Code != http.StatusTooManyRequests {
		t.Fatalf("rotating app id must stay limited: %d, %s", again.Code, again.Body.String())
	}
	audit := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/audit", owner.Token, "", nil)
	if !bytes.Contains(audit.Body.Bytes(), []byte("app.session.denied")) {
		t.Fatalf("audit missing denial: %s", audit.Body.String())
	}
	if count := bytes.Count(audit.Body.Bytes(), []byte("app.session.denied")); count != 1 {
		t.Fatalf("rate-limit denials must audit once per window, got %d: %s", count, audit.Body.String())
	}
}

func TestRemoteAppOrigin(t *testing.T) {
	cases := []struct {
		name          string
		entry         string
		allowLoopback bool
		want          string
		wantEntry     string
		wantErr       bool
	}{
		{"https", "https://apps.example.com/demo/?x=1", false, "https://apps.example.com", "https://apps.example.com/demo/?x=1", false},
		{"uppercase and trailing dot", "https://Apps.Example.COM./demo/", false, "https://apps.example.com", "https://apps.example.com/demo/", false},
		{"double trailing dot domain", "https://example.com../", false, "", "", true},
		{"double trailing dot ip", "https://127.0.0.1../", true, "", "", true},
		{"double trailing dot localhost", "https://localhost../", true, "", "", true},
		{"empty interior label", "https://example..com/", false, "", "", true},
		{"default https port", "https://apps.example.com:443/demo/", false, "https://apps.example.com", "https://apps.example.com/demo/", false},
		{"fragment ignored in origin", "https://apps.example.com/#/route", false, "https://apps.example.com", "https://apps.example.com/#/route", false},
		{"root path normalized", "https://apps.example.com", false, "https://apps.example.com", "https://apps.example.com/", false},
		{"loopback ip opt-in", "http://127.0.0.1:4174/", true, "http://127.0.0.1:4174", "http://127.0.0.1:4174/", false},
		{"ipv6 loopback opt-in", "http://[::1]:4174/", true, "http://[::1]:4174", "http://[::1]:4174/", false},
		{"canonical ipv6 loopback", "http://[0:0:0:0:0:0:0:1]:4174/", true, "http://[::1]:4174", "http://[::1]:4174/", false},
		{"ipv4 mapped ipv6 rejected", "http://[::ffff:127.0.0.1]:4174/", true, "", "", true},
		{"localhost opt-in", "http://localhost:4174/", true, "http://localhost:4174", "http://localhost:4174/", false},
		{"localhost blocked without opt-in", "http://localhost:4174/", false, "", "", true},
		{"localhost suffix rejected", "https://app.localhost/", true, "", "", true},
		{"hex-like domain allowed", "https://abc.de/", false, "https://abc.de", "https://abc.de/", false},
		{"hex-like labels allowed", "https://cafe.example.com/", false, "https://cafe.example.com", "https://cafe.example.com/", false},
		{"dead domain allowed", "https://dead.de/", false, "https://dead.de", "https://dead.de/", false},
		{"loopback blocked", "http://127.0.0.1:4174/", false, "", "", true},
		{"remote http blocked", "http://apps.example.com/", false, "", "", true},
		{"non-default https port", "https://apps.example.com:8443/", false, "", "", true},
		{"javascript", "javascript:alert(1)", false, "", "", true},
		{"data", "data:text/html,<script></script>", false, "", "", true},
		{"userinfo", "https://user:pass@apps.example.com/", false, "", "", true},
		{"relative", "/demo/", false, "", "", true},
		{"empty host", "https:///demo/", false, "", "", true},
		{"ip literal", "https://192.168.1.10/", false, "", "", true},
		{"public ip literal", "https://203.0.113.10/", false, "", "", true},
		{"legacy ipv4 short", "https://127.1/", true, "", "", true},
		{"legacy ipv4 hex", "https://0x7f.0.0.1/", true, "", "", true},
		{"legacy ipv4 octal", "https://0177.0.0.1/", true, "", "", true},
		{"single label", "https://intranet/", false, "", "", true},
		{"internal suffix", "https://app.internal/", false, "", "", true},
		{"local suffix", "https://app.local/", false, "", "", true},
		{"idn rejected", "https://例子.测试/", false, "", "", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, gotEntry, err := remoteAppOrigin(tc.entry, tc.allowLoopback)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error, got %q %q", got, gotEntry)
				}
				return
			}
			if err != nil || got != tc.want || gotEntry != tc.wantEntry {
				t.Fatalf("origin = %q, entry = %q, err = %v, want %q %q", got, gotEntry, err, tc.want, tc.wantEntry)
			}
			parsed, err := url.Parse(gotEntry)
			if err != nil {
				t.Fatalf("parse normalized entry: %v", err)
			}
			if parsed.Scheme+"://"+parsed.Host != got {
				t.Fatalf("entry origin %s does not match %s", parsed.Scheme+"://"+parsed.Host, got)
			}
		})
	}
}
