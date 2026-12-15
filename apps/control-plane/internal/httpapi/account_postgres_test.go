package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/bootstrap"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/identity"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/google/uuid"
)

func TestPostgresQiyaoAccountSessionLifecycle(t *testing.T) {
	ctx := context.Background()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	suffix := uuid.NewString()
	testPassword := "local-qiyao-account-test"
	create := func(role, group string) (string, bootstrap.Result) {
		t.Helper()
		email := role + "-" + suffix + "@" + group + ".example"
		member, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
			OrgName: group + " test organization", OrgSlug: group + "-" + suffix,
			Email: email, Password: testPassword, Role: role, DisplayName: role + " account test",
		})
		if err != nil {
			t.Fatal(err)
		}
		if role == "owner" {
			t.Cleanup(func() {
				if _, err := ownerPool.Exec(ctx, "DELETE FROM orgs WHERE id=$1", member.OrgID); err != nil {
					t.Errorf("cleanup test organization: %v", err)
				}
			})
		}
		return email, member
	}

	ownerEmail, owner := create("owner", "identity")
	adminEmail, _ := create("admin", "identity")
	viewerEmail, viewer := create("viewer", "identity")
	otherEmail, other := create("owner", "identity-other")
	router := NewRouter(slog.New(slog.NewTextHandler(io.Discard, nil)), store.NewPostgres(appPool),
		auth.NewManager(testSecret, 15*time.Minute), internalToken, 12, testGatewayURL,
		WithCurrentAccount(), WithAccountSessions(identity.New(appPool), 24*time.Hour))
	const origin = "https://accounts.example.test"
	const authorizePath = "/v1/auth/desktop/authorize"
	const tokenPath = "/v1/auth/desktop/token"
	const revokePath = "/v1/auth/desktop/revoke"
	type accountToken struct {
		loginResponse
		RefreshToken string    `json:"refreshToken"`
		DeviceID     string    `json:"deviceId"`
		OfflineUntil time.Time `json:"offlineUntil"`
	}

	sendWithAccept := func(method, path, bearer, requestOrigin, accept string, body any, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		t.Helper()
		var reader io.Reader
		contentType := "application/json"
		if form, ok := body.(url.Values); ok {
			reader = strings.NewReader(form.Encode())
			contentType = "application/x-www-form-urlencoded"
		} else if body != nil {
			data, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			reader = strings.NewReader(string(data))
		}
		req := httptest.NewRequest(method, origin+path, reader)
		req.Header.Set("Content-Type", contentType)
		if accept != "" {
			req.Header.Set("Accept", accept)
		}
		if requestOrigin != "" {
			req.Header.Set("Origin", requestOrigin)
		}
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		for _, cookie := range cookies {
			req.AddCookie(cookie)
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
	send := func(method, path, bearer, requestOrigin string, body any, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		t.Helper()
		return sendWithAccept(method, path, bearer, requestOrigin, "", body, cookies...)
	}
	expectStatus := func(rec *httptest.ResponseRecorder, expected int) {
		t.Helper()
		if rec.Code != expected {
			t.Fatalf("expected HTTP %d, got %d: %s", expected, rec.Code, rec.Body.String())
		}
	}
	result := func(rec *httptest.ResponseRecorder) accountToken {
		t.Helper()
		expectStatus(rec, http.StatusOK)
		var response accountToken
		if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		return response
	}
	readCookie := func(rec *httptest.ResponseRecorder, name string) *http.Cookie {
		t.Helper()
		for _, cookie := range rec.Result().Cookies() {
			if cookie.Name == name {
				if !cookie.HttpOnly || !cookie.Secure || cookie.Path != "/" || cookie.SameSite != http.SameSiteLaxMode {
					t.Fatalf("unsafe cookie flags for %s", name)
				}
				return cookie
			}
		}
		t.Fatalf("missing cookie %s", name)
		return nil
	}
	webLogin := func(email string) (accountToken, *http.Cookie) {
		rec := send(http.MethodPost, "/v1/auth/login", "", origin, map[string]string{"email": email, "password": testPassword})
		return result(rec), readCookie(rec, "__Host-deos-browser")
	}

	ownerWeb, ownerCookie := webLogin(ownerEmail)
	adminWeb, _ := webLogin(adminEmail)
	viewerWeb, viewerCookie := webLogin(viewerEmail)
	otherWeb, otherCookie := webLogin(otherEmail)
	if ownerWeb.User.OrgName != "identity test organization" || ownerWeb.User.ID != owner.UserID {
		t.Fatal("browser profile does not identify the authenticated account and organization")
	}
	expectStatus(send(http.MethodPost, "/v1/auth/browser/restore", "", "https://other.example.test", nil, ownerCookie), http.StatusForbidden)
	restored := result(send(http.MethodPost, "/v1/auth/browser/restore", "", origin, nil, ownerCookie))
	if restored.User.ID != owner.UserID || restored.RefreshToken != "" {
		t.Fatal("browser restore did not resume only the browser account")
	}

	const redirect = "http://127.0.0.1:58732/qiyao/callback"
	type desktopGrant struct{ code, verifier string }
	startGrant := func(browser *http.Cookie, expectedDisplayName, expectedOrgName string) desktopGrant {
		t.Helper()
		verifier, state := identity.Token(), identity.Token()
		form := url.Values{
			"client_id": {identity.Desktop}, "response_type": {"code"}, "code_challenge_method": {"S256"},
			"redirect_uri": {redirect}, "code_challenge": {identity.Challenge(verifier)},
			"state": {state}, "device_name": {"Qiyao integration fixture"},
		}
		path := authorizePath + "?" + form.Encode()
		navigation := send(http.MethodGet, path+"&extra=ignored", "", "", nil)
		expectStatus(navigation, http.StatusSeeOther)
		if navigation.Header().Get("Location") != "/login#desktop-authorize?"+form.Encode() {
			t.Fatal("desktop navigation did not start on the website login with the original authorization parameters")
		}
		if navigation.Header().Get("Referrer-Policy") != "no-referrer" ||
			navigation.Header().Get("Cache-Control") != "no-store" ||
			navigation.Header().Get("Vary") != "Accept" || len(navigation.Result().Cookies()) != 0 {
			t.Fatal("desktop navigation exposed the authorization request or created a premature grant")
		}
		anonymous := sendWithAccept(http.MethodGet, path, "", origin, "application/json", nil)
		expectStatus(anonymous, http.StatusUnauthorized)
		if len(anonymous.Result().Cookies()) != 0 {
			t.Fatal("unauthenticated browser received a desktop grant")
		}
		expectStatus(sendWithAccept(http.MethodGet, path, "", "https://other.example.test", "application/json", nil, browser), http.StatusForbidden)

		info := sendWithAccept(http.MethodGet, path, "", origin, "application/json", nil, browser)
		expectStatus(info, http.StatusOK)
		if info.Header().Get("Referrer-Policy") != "no-referrer" ||
			info.Header().Get("Cache-Control") != "no-store" || info.Header().Get("Vary") != "Accept" {
			t.Fatal("desktop consent metadata must be private")
		}
		var consent map[string]string
		if err := json.Unmarshal(info.Body.Bytes(), &consent); err != nil {
			t.Fatal(err)
		}
		grant := readCookie(info, "__Host-deos-desktop-consent")
		if len(consent) != 4 || !identity.ValidCredential(consent["csrf"]) ||
			consent["csrf"] == grant.Value || !identity.ValidCredential(grant.Value) || grant.MaxAge != 300 ||
			consent["displayName"] != expectedDisplayName || consent["orgName"] != expectedOrgName ||
			consent["deviceName"] != form.Get("device_name") {
			t.Fatal("desktop consent did not describe the authenticated browser account and device")
		}
		form.Set("action", "continue")
		expectRejected := func(postOrigin string, cookies ...*http.Cookie) {
			t.Helper()
			rejected := send(http.MethodPost, authorizePath, "", postOrigin, form, cookies...)
			expectStatus(rejected, http.StatusBadRequest)
			if rejected.Header().Get("Location") != "" {
				t.Fatal("rejected authorization issued a callback")
			}
		}
		form.Set("csrf", identity.Token())
		expectRejected(origin, browser, grant)
		form.Set("csrf", grant.Value)
		expectRejected(origin, browser, grant)
		form.Set("csrf", consent["csrf"])
		expectRejected("https://other.example.test", browser, grant)
		expectRejected(origin, otherCookie, grant)
		form.Set("state", identity.Token())
		expectRejected(origin, browser, grant)
		form.Set("state", state)
		legacyGrant := &http.Cookie{Name: "__Host-deos-grant", Value: identity.Token()}
		form.Set("csrf", legacyGrant.Value)
		expectRejected(origin, browser, grant, legacyGrant)
		form.Set("csrf", consent["csrf"])
		approved := send(http.MethodPost, authorizePath, "", origin, form, browser, grant)
		expectStatus(approved, http.StatusSeeOther)
		if approved.Header().Get("Referrer-Policy") != "no-referrer" {
			t.Fatal("loopback redirect must omit the referring authorization URL")
		}
		callback, err := url.Parse(approved.Header().Get("Location"))
		if err != nil || callback.Scheme != "http" || callback.Host != "127.0.0.1:58732" ||
			callback.Path != callbackPath || callback.Query().Get("state") != state {
			t.Fatal("unexpected desktop redirect or state")
		}
		code := callback.Query().Get("code")
		if !identity.ValidCredential(code) || callback.Query().Has("token") || callback.Query().Has("refresh_token") {
			t.Fatal("only a one-time code should be returned to the loopback callback")
		}
		return desktopGrant{code, verifier}
	}
	exchange := func(grant desktopGrant, verifier, callback string) *httptest.ResponseRecorder {
		return send(http.MethodPost, tokenPath, "", "", map[string]string{
			"client_id": identity.Desktop, "grant_type": "authorization_code", "code": grant.code,
			"code_verifier": verifier, "redirect_uri": callback,
		})
	}
	refresh := func(token string) *httptest.ResponseRecorder {
		return send(http.MethodPost, tokenPath, "", "", map[string]string{
			"client_id": identity.Desktop, "grant_type": "refresh_token", "refresh_token": token,
		})
	}
	userDevices := func(org, user string) string { return "/v1/orgs/" + org + "/members/" + user + "/devices" }

	grant := startGrant(ownerCookie, ownerWeb.User.DisplayName, ownerWeb.User.OrgName)
	expectStatus(exchange(grant, identity.Token(), redirect), http.StatusUnauthorized)
	expectStatus(exchange(grant, grant.verifier, "http://127.0.0.1:58733/qiyao/callback"), http.StatusUnauthorized)
	desktop := result(exchange(grant, grant.verifier, redirect))
	if desktop.User.ID != owner.UserID || !identity.ValidCredential(desktop.RefreshToken) ||
		desktop.DeviceID == "" || time.Until(desktop.OfflineUntil) < 23*time.Hour {
		t.Fatal("desktop grant did not issue an independent device and offline allowance")
	}
	expectStatus(exchange(grant, grant.verifier, redirect), http.StatusUnauthorized)
	expectStatus(send(http.MethodGet, "/v1/me", desktop.Token, "", nil), http.StatusOK)
	ownerDevice := userDevices(owner.OrgID, owner.UserID) + "/" + desktop.DeviceID
	expectStatus(send(http.MethodDelete, ownerDevice, adminWeb.Token, origin, nil), http.StatusForbidden)
	expectStatus(send(http.MethodDelete, ownerDevice, otherWeb.Token, origin, nil), http.StatusForbidden)
	expectStatus(send(http.MethodGet, userDevices(owner.OrgID, owner.UserID), viewerWeb.Token, origin, nil), http.StatusForbidden)
	expectStatus(send(http.MethodGet, userDevices(other.OrgID, other.UserID), ownerWeb.Token, origin, nil), http.StatusForbidden)
	expectStatus(send(http.MethodGet, userDevices(owner.OrgID, owner.UserID), ownerWeb.Token, origin, nil), http.StatusOK)

	rotated := result(refresh(desktop.RefreshToken))
	if rotated.RefreshToken == desktop.RefreshToken || rotated.DeviceID != desktop.DeviceID {
		t.Fatal("refresh must rotate the credential within its existing device")
	}
	expectStatus(refresh(desktop.RefreshToken), http.StatusUnauthorized)
	expectStatus(refresh(rotated.RefreshToken), http.StatusUnauthorized)
	expectStatus(send(http.MethodGet, "/v1/me", rotated.Token, "", nil), http.StatusUnauthorized)

	viewerGrant := startGrant(viewerCookie, viewerWeb.User.DisplayName, viewerWeb.User.OrgName)
	viewerDesktop := result(exchange(viewerGrant, viewerGrant.verifier, redirect))
	viewerMember := "/v1/orgs/" + viewer.OrgID + "/members/" + viewer.UserID
	for _, status := range []string{"disabled", "active"} {
		expectStatus(send(http.MethodPatch, viewerMember, ownerWeb.Token, origin, map[string]string{"status": status}), http.StatusOK)
		expectStatus(refresh(viewerDesktop.RefreshToken), http.StatusUnauthorized)
		expectStatus(send(http.MethodGet, "/v1/me", viewerDesktop.Token, "", nil), http.StatusUnauthorized)
	}
	_, viewerCookie = webLogin(viewerEmail)
	viewerGrant = startGrant(viewerCookie, viewerWeb.User.DisplayName, viewerWeb.User.OrgName)
	viewerDesktop = result(exchange(viewerGrant, viewerGrant.verifier, redirect))
	expectStatus(send(http.MethodDelete, userDevices(viewer.OrgID, viewer.UserID)+"/"+viewerDesktop.DeviceID, adminWeb.Token, origin, nil), http.StatusNoContent)
	expectStatus(send(http.MethodGet, "/v1/me", viewerDesktop.Token, "", nil), http.StatusUnauthorized)

	freshGrant := startGrant(ownerCookie, ownerWeb.User.DisplayName, ownerWeb.User.OrgName)
	fresh := result(exchange(freshGrant, freshGrant.verifier, redirect))
	expectStatus(send(http.MethodPost, revokePath, "", "", map[string]string{"refresh_token": fresh.RefreshToken}), http.StatusNoContent)
	expectStatus(send(http.MethodGet, "/v1/me", fresh.Token, "", nil), http.StatusUnauthorized)
	expectStatus(send(http.MethodPost, "/v1/auth/browser/logout", "", origin, nil, ownerCookie), http.StatusNoContent)
	expectStatus(send(http.MethodPost, "/v1/auth/browser/restore", "", origin, nil, ownerCookie), http.StatusUnauthorized)
	expectStatus(send(http.MethodGet, "/v1/me", ownerWeb.Token, "", nil), http.StatusUnauthorized)
}

func TestQiyaoDesktopAuthorizationRedirect(t *testing.T) {
	for _, bad := range []string{
		"https://127.0.0.1:58732/qiyao/callback",
		"http://localhost:58732/qiyao/callback",
		"http://127.0.0.1:58732/qiyao/callback?test=1",
		"http://127.0.0.1:58732/qiyao/callback#test",
		"http://127.0.0.1:58732@remote.example/qiyao/callback",
		"http://127.0.0.1:80/qiyao/callback",
		"http://127.0.0.1:58732/qiyao/%63allback",
	} {
		if validRedirect(bad) {
			t.Fatalf("accepted unexpected callback %q", bad)
		}
	}
	if !validRedirect("http://127.0.0.1:58732/qiyao/callback") {
		t.Fatal("rejected the desktop's loopback callback")
	}
}

func TestPostgresDisabledAccountPersonalTokenRejected(t *testing.T) {
	ctx := t.Context()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	suffix := uuid.NewString()
	const password = "local-pat-status-test"
	orgSlug := "pat-status-" + suffix
	ownerResult, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
		OrgName: "PAT status organization", OrgSlug: orgSlug,
		Email: "owner-" + suffix + "@example.test", Password: password,
		Role: "owner", DisplayName: "PAT status owner",
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := ownerPool.Exec(context.Background(), "DELETE FROM orgs WHERE id=$1", ownerResult.OrgID); err != nil {
			t.Errorf("clean PAT status organization: %v", err)
		}
	})
	adminEmail := "admin-" + suffix + "@example.test"
	adminResult, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
		OrgName: "PAT status organization", OrgSlug: orgSlug,
		Email: adminEmail, Password: password,
		Role: "admin", DisplayName: "PAT status admin",
	})
	if err != nil {
		t.Fatal(err)
	}

	router := NewRouter(slog.New(slog.NewTextHandler(io.Discard, nil)), store.NewPostgres(appPool),
		auth.NewManager(testSecret, 15*time.Minute), internalToken, 12, testGatewayURL,
		WithCurrentAccount(), WithAccountSessions(identity.New(appPool), 24*time.Hour))

	owner := login(t, router, "owner-"+suffix+"@example.test", password)
	admin := login(t, router, adminEmail, password)

	orgPath := "/v1/orgs/" + ownerResult.OrgID
	created := doJSON(t, router, http.MethodPost, orgPath+"/desktop/tokens", admin.Token, "", map[string]any{
		"name":          "停用账号测试令牌",
		"scopes":        []string{"agent:task:read"},
		"expiresInDays": 30,
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create personal token = %d: %s", created.Code, created.Body.String())
	}
	pat := decodeDesktopToken(t, created)
	if pat.Token == "" || pat.UserID != adminResult.UserID {
		t.Fatalf("created token = %+v", pat)
	}
	if me := doJSON(t, router, http.MethodGet, "/v1/me", pat.Token, "", nil); me.Code != http.StatusOK {
		t.Fatalf("active account token /v1/me = %d: %s", me.Code, me.Body.String())
	}

	var sessions int
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM auth_sessions
		WHERE org_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
		adminResult.OrgID, adminResult.UserID).Scan(&sessions); err != nil {
		t.Fatal(err)
	}
	if sessions == 0 {
		t.Fatal("expected the disabled account to have an active login session")
	}

	memberPath := orgPath + "/members/" + adminResult.UserID
	disabled := doJSON(t, router, http.MethodPatch, memberPath, owner.Token, "", map[string]any{"status": "disabled"})
	if disabled.Code != http.StatusOK {
		t.Fatalf("disable member = %d: %s", disabled.Code, disabled.Body.String())
	}

	if me := doJSON(t, router, http.MethodGet, "/v1/me", pat.Token, "", nil); me.Code != http.StatusUnauthorized {
		t.Fatalf("disabled account token /v1/me = %d, want 401: %s", me.Code, me.Body.String())
	}

	var activeSessions, activeTokens int
	if err := ownerPool.QueryRow(ctx, `
		SELECT
		    (SELECT count(*) FROM auth_sessions
		     WHERE org_id = $1 AND user_id = $2 AND revoked_at IS NULL),
		    (SELECT count(*) FROM personal_access_tokens
		     WHERE org_id = $1 AND user_id = $2 AND revoked_at IS NULL)`,
		adminResult.OrgID, adminResult.UserID).Scan(&activeSessions, &activeTokens); err != nil {
		t.Fatal(err)
	}
	if activeSessions != 0 || activeTokens != 0 {
		t.Fatalf("disabled account still has %d active sessions and %d active tokens", activeSessions, activeTokens)
	}

	var revokedAt *time.Time
	if err := ownerPool.QueryRow(ctx,
		`SELECT revoked_at FROM personal_access_tokens WHERE id = $1`, pat.ID).Scan(&revokedAt); err != nil {
		t.Fatal(err)
	}
	if revokedAt == nil {
		t.Fatal("disabled account token was not revoked")
	}

	// 即使令牌行未撤销（例如触发器漏撤或数据修复），解析时也必须因账号停用而拒绝。
	if _, err := ownerPool.Exec(ctx,
		`UPDATE personal_access_tokens SET revoked_at = NULL WHERE id = $1`, pat.ID); err != nil {
		t.Fatal(err)
	}
	if me := doJSON(t, router, http.MethodGet, "/v1/me", pat.Token, "", nil); me.Code != http.StatusUnauthorized {
		t.Fatalf("disabled account token with unrevoked row /v1/me = %d, want 401: %s", me.Code, me.Body.String())
	}
}
