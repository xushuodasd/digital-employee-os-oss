package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/deos/control-plane/internal/domain"
)

func TestWorkspaceWebMemberRevocationClosesExistingAppSockets(t *testing.T) {
	upstreamClosed := make(chan struct{})
	node := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer conn.CloseNow()
		if r.URL.Query().Get("fixture") == "removed" {
			defer close(upstreamClosed)
		}
		for {
			kind, data, err := conn.Read(r.Context())
			if err != nil || conn.Write(r.Context(), kind, data) != nil {
				return
			}
		}
	}))
	t.Cleanup(node.Close)
	router, manager, _ := newWebTestRouter(t, node.URL)
	server := httptest.NewServer(router)
	t.Cleanup(server.Close)
	owner := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	member := issueWorkspaceToken(t, manager, terminalTeamMember, demoOrgID, "viewer")
	base := createReadyWebTeam(t, router, owner)
	siblingBase := createReadyWebTeam(t, router, owner)
	addWebTeamMember(t, router, base, owner)
	addWebTeamMember(t, router, siblingBase, owner)

	removed := createWebRevocationSession(t, router, base, member)
	removedCookie := redeemWebRevocationSession(t, router, removed)
	pending := createWebRevocationSession(t, router, base, member)
	retained := createWebRevocationSession(t, router, base, owner)
	retainedCookie := redeemWebRevocationSession(t, router, retained)
	sibling := createWebRevocationSession(t, router, siblingBase, member)
	siblingCookie := redeemWebRevocationSession(t, router, sibling)

	removedSocket := openWebRevocationSocket(t, server.URL, removed.host(), removedCookie, "removed")
	retainedSocket := openWebRevocationSocket(t, server.URL, retained.host(), retainedCookie, "retained")
	siblingSocket := openWebRevocationSocket(t, server.URL, sibling.host(), siblingCookie, "sibling")
	assertWebSocketEcho(t, removedSocket)
	assertWebSocketEcho(t, retainedSocket)
	assertWebSocketEcho(t, siblingSocket)

	response := doJSON(t, router, http.MethodDelete, base+"/members/"+terminalTeamMember, owner, "", nil)
	if response.Code != http.StatusNoContent {
		t.Fatalf("remove workspace member: HTTP %d: %s", response.Code, response.Body.String())
	}
	closedCtx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	if _, _, err := removedSocket.Read(closedCtx); err == nil || closedCtx.Err() != nil {
		t.Fatalf("removed member's app socket did not close: %v", err)
	}
	select {
	case <-upstreamClosed:
	case <-closedCtx.Done():
		t.Fatal("removed member's upstream app socket did not close")
	}
	assertWebSocketEcho(t, retainedSocket)
	assertWebSocketEcho(t, siblingSocket)

	addWebTeamMember(t, router, base, owner)
	if response := doWebRequest(router, removed.host(), "/", removedCookie); response.Code != http.StatusUnauthorized {
		t.Errorf("old web cookie after rejoin: HTTP %d, want 401", response.Code)
	}
	if response := doWebRequest(router, pending.host(), pending.entryPath(), nil); response.Code != http.StatusUnauthorized {
		t.Errorf("old web ticket after rejoin: HTTP %d, want 401", response.Code)
	}
	fresh := createWebRevocationSession(t, router, base, member)
	freshCookie := redeemWebRevocationSession(t, router, fresh)
	assertWebSocketEcho(t, openWebRevocationSocket(t, server.URL, fresh.host(), freshCookie, "rejoined"))
}

func TestWorkspaceWebRequestAndTicketRecheckActiveAccount(t *testing.T) {
	node := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(node.Close)
	router, manager, memory := newWebTestRouter(t, node.URL)
	owner := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	member := issueWorkspaceToken(t, manager, terminalTeamMember, demoOrgID, "viewer")
	base := createReadyWebTeam(t, router, owner)
	addWebTeamMember(t, router, base, owner)
	entered := createWebRevocationSession(t, router, base, member)
	cookie := redeemWebRevocationSession(t, router, entered)
	pending := createWebRevocationSession(t, router, base, member)
	if response := doWebRequest(router, entered.host(), "/", cookie); response.Code != http.StatusOK {
		t.Fatalf("initial web access: HTTP %d", response.Code)
	}

	// An account status persisted independently of this Web hub must also be enforced.
	disabled := "disabled"
	if _, err := memory.UpdateMember(t.Context(), demoOrgID, desktopUserID, "", terminalTeamMember, domain.MemberUpdate{Status: &disabled}); err != nil {
		t.Fatal(err)
	}
	if response := doWebRequest(router, entered.host(), "/", cookie); response.Code != http.StatusForbidden {
		t.Errorf("web access after account disable: HTTP %d, want 403", response.Code)
	}
	if response := doWebRequest(router, pending.host(), pending.entryPath(), nil); response.Code != http.StatusForbidden {
		t.Errorf("web ticket after account disable: HTTP %d, want 403", response.Code)
	}
}

func TestWorkspaceWebAccountRevocationOnlyCancelsTheAccountSessions(t *testing.T) {
	hub, _ := newWorkspaceWebHub(testWebOrigin)
	handlers := &Handlers{}
	handlers.initModules()
	handlers.workspaceWebHub = hub
	makeSession := func(id, orgID, workspaceID, userID string, program *personalProgramWebTarget) domain.WorkspaceWebSession {
		return hub.create(domain.WorkspaceWebSession{
			ID: id, OrgID: orgID, WorkspaceID: workspaceID, UserID: userID,
			ExpiresAt: time.Now().Add(time.Minute), TicketExpiresAt: time.Now().Add(time.Minute),
		}, "ticket", program)
	}
	beginRequest := func(session domain.WorkspaceWebSession) (context.Context, string) {
		t.Helper()
		_, cookie, err := hub.redeem(session.ID, session.Ticket, "")
		if err != nil {
			t.Fatal(err)
		}
		_, ctx, finish, ok := hub.beginRequest(t.Context(), session.ID, cookie)
		if !ok {
			t.Fatal("request was not admitted")
		}
		t.Cleanup(finish)
		return ctx, cookie
	}
	workspace := makeSession("workspace", demoOrgID, "a", terminalTeamMember, nil)
	program := makeSession("program", demoOrgID, "b", terminalTeamMember, &personalProgramWebTarget{appID: "personal"})
	pending := makeSession("pending", demoOrgID, "b", terminalTeamMember, nil)
	otherUser := makeSession("otherUser", demoOrgID, "a", desktopUserID, nil)
	otherOrg := makeSession("otherOrg", "other_org", "a", terminalTeamMember, nil)
	workspaceContext, workspaceCookie := beginRequest(workspace)
	programContext, _ := beginRequest(program)
	otherUserContext, _ := beginRequest(otherUser)
	otherOrgContext, _ := beginRequest(otherOrg)

	handlers.revokeWorkspaceWebUser(demoOrgID, terminalTeamMember)
	if workspaceContext.Err() != context.Canceled || programContext.Err() != context.Canceled {
		t.Fatal("account's workspace and personal program requests were not canceled")
	}
	if otherUserContext.Err() != nil || otherOrgContext.Err() != nil {
		t.Fatal("another account's or organization's requests were canceled")
	}
	if _, _, err := hub.redeem(pending.ID, pending.Ticket, ""); err != errWebSessionNotFound {
		t.Errorf("redeem revoked ticket = %v, want missing session", err)
	}
	if _, _, finish, ok := hub.beginRequest(t.Context(), workspace.ID, workspaceCookie); ok {
		finish()
		t.Error("request admitted using revoked cookie")
	}
}

func createReadyWebTeam(t *testing.T, router http.Handler, owner string) string {
	t.Helper()
	base := "/v1/orgs/" + demoOrgID + "/workspaces"
	response := doJSON(t, router, http.MethodPost, base, owner, "", map[string]string{"kind": "team"})
	var ws domain.Workspace
	if err := json.Unmarshal(response.Body.Bytes(), &ws); err != nil || response.Code != http.StatusCreated {
		t.Fatalf("create team workspace: HTTP %d: %s (decode %v)", response.Code, response.Body.String(), err)
	}
	base += "/" + ws.ID
	response = doJSON(t, router, http.MethodPost, base+"/start", owner, "", nil)
	if err := json.Unmarshal(response.Body.Bytes(), &ws); err != nil || response.Code != http.StatusOK || ws.ObservedState != domain.WorkspaceObservedReady {
		t.Fatalf("start team workspace: HTTP %d: %s (decode %v)", response.Code, response.Body.String(), err)
	}
	response = doJSON(t, router, http.MethodPost, base+"/web-apps", owner, "", map[string]any{"port": 8080, "label": "test app"})
	if response.Code != http.StatusCreated {
		t.Fatalf("register team web app: HTTP %d: %s", response.Code, response.Body.String())
	}
	return base
}

func addWebTeamMember(t *testing.T, router http.Handler, base, owner string) {
	t.Helper()
	response := doJSON(t, router, http.MethodPost, base+"/members", owner, "", map[string]string{"userId": terminalTeamMember})
	if response.Code != http.StatusCreated {
		t.Fatalf("add workspace member: HTTP %d: %s", response.Code, response.Body.String())
	}
}

type webRevocationSession struct {
	domain.WorkspaceWebSession
}

func (session webRevocationSession) host() string {
	return strings.TrimPrefix(session.Origin, "http://")
}

func (session webRevocationSession) entryPath() string {
	return "/__deos/enter?ticket=" + url.QueryEscape(session.Ticket)
}

func createWebRevocationSession(t *testing.T, router http.Handler, base, token string) webRevocationSession {
	t.Helper()
	response := doJSON(t, router, http.MethodPost, base+"/web-sessions", token, "", map[string]int{"port": 8080})
	var session webRevocationSession
	if err := json.Unmarshal(response.Body.Bytes(), &session); err != nil || response.Code != http.StatusCreated || session.Ticket == "" {
		t.Fatalf("create web session: HTTP %d: %s (decode %v)", response.Code, response.Body.String(), err)
	}
	return session
}

func redeemWebRevocationSession(t *testing.T, router http.Handler, session webRevocationSession) *http.Cookie {
	t.Helper()
	response := doWebRequest(router, session.host(), session.entryPath(), nil)
	cookies := response.Result().Cookies()
	if response.Code != http.StatusFound || len(cookies) != 1 || cookies[0].Name != workspaceWebCookieName {
		t.Fatalf("redeem web session: HTTP %d: %s", response.Code, response.Body.String())
	}
	return cookies[0]
}

func openWebRevocationSocket(t *testing.T, serverURL, host string, cookie *http.Cookie, fixture string) *websocket.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	socket, _, err := websocket.Dial(ctx, serverURL+"/ws?fixture="+url.QueryEscape(fixture), &websocket.DialOptions{
		Host: host, HTTPHeader: http.Header{"Cookie": {cookie.String()}},
	})
	if err != nil {
		t.Fatalf("connect app socket: %v", err)
	}
	t.Cleanup(func() { _ = socket.CloseNow() })
	return socket
}

func assertWebSocketEcho(t *testing.T, socket *websocket.Conn) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	if err := socket.Write(ctx, websocket.MessageText, []byte("ready")); err != nil {
		t.Fatalf("app socket write: %v", err)
	}
	if _, data, err := socket.Read(ctx); err != nil || string(data) != "ready" {
		t.Fatalf("app socket echo = %q, err = %v", data, err)
	}
}
