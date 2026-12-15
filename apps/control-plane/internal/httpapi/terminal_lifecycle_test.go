package httpapi

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/terminal"
)

const terminalTeamMember = "00000000-0000-0000-0000-000000000003"

type terminalLifecycleFixture struct {
	store        *store.Memory
	hub          *terminal.Hub
	router       http.Handler
	workspaceID  string
	ownerToken   string
	memberToken  string
	terminalPath string
	memberPath   string
}

func newTerminalLifecycleFixture(t *testing.T, nodeURL string) terminalLifecycleFixture {
	t.Helper()
	ctx := t.Context()
	memory := store.NewMemory()
	ws, _, err := memory.EnsureTeamWorkspace(ctx, demoOrgID, desktopUserID, domain.WorkspaceRuntimeInteractiveDefault)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := memory.AddWorkspaceMember(ctx, demoOrgID, ws.ID, desktopUserID, terminalTeamMember, "member"); err != nil {
		t.Fatal(err)
	}
	if _, err := memory.SetWorkspaceDesiredState(ctx, demoOrgID, ws.ID, desktopUserID, domain.WorkspaceDesiredRunning); err != nil {
		t.Fatal(err)
	}
	manager := auth.NewManager(testSecret, 15*time.Minute)
	hub := terminal.NewHub()
	router := NewRouter(slog.Default(), memory, manager, internalToken, 12, "http://127.0.0.1:9", WithTerminalHub(hub), func(h *Handlers) {
		h.workspaceNodeBase = nodeURL
	})
	base := "/v1/orgs/" + demoOrgID + "/workspaces/" + ws.ID
	return terminalLifecycleFixture{
		store: memory, hub: hub, router: router, workspaceID: ws.ID,
		ownerToken:   issueDesktopToken(t, manager, desktopUserID, "owner"),
		memberToken:  issueDesktopToken(t, manager, terminalTeamMember, "viewer"),
		terminalPath: base + "/terminal-sessions",
		memberPath:   base + "/members/" + terminalTeamMember,
	}
}

type terminalLifecycleTicket struct {
	ID            string `json:"id"`
	Token         string `json:"token"`
	WebSocketPath string `json:"websocketPath"`
}

func (f terminalLifecycleFixture) createTerminal(t *testing.T, bearer string) terminalLifecycleTicket {
	t.Helper()
	result := doJSON(t, f.router, http.MethodPost, f.terminalPath, bearer, "", nil)
	var ticket terminalLifecycleTicket
	if err := json.Unmarshal(result.Body.Bytes(), &ticket); err != nil || result.Code != http.StatusCreated || ticket.Token == "" {
		t.Fatalf("create terminal HTTP %d, err = %v", result.Code, err)
	}
	return ticket
}

func (f terminalLifecycleFixture) removeMember(t *testing.T) {
	t.Helper()
	result := doJSON(t, f.router, http.MethodDelete, f.memberPath, f.ownerToken, "", nil)
	if result.Code != http.StatusNoContent {
		t.Fatalf("remove member HTTP %d: %s", result.Code, result.Body.String())
	}
}

func (f terminalLifecycleFixture) updateAccountStatus(t *testing.T, status string) {
	t.Helper()
	path := "/v1/orgs/" + demoOrgID + "/members/" + terminalTeamMember
	result := doJSON(t, f.router, http.MethodPatch, path, f.ownerToken, "", map[string]string{"status": status})
	if result.Code != http.StatusOK {
		t.Fatalf("update account status HTTP %d: %s", result.Code, result.Body.String())
	}
}

func TestTerminalSessionClosesBrowserAndNodeConnections(t *testing.T) {
	for _, action := range []string{"member_revoked", "account_disabled", "replaced", "client_close"} {
		t.Run(action, func(t *testing.T) {
			nodeClosed := make(chan struct{})
			node := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				defer close(nodeClosed)
				conn, err := websocket.Accept(w, r, nil)
				if err != nil {
					return
				}
				defer conn.CloseNow()
				if err := conn.Write(r.Context(), websocket.MessageBinary, []byte("ready")); err != nil {
					return
				}
				_, _, _ = conn.Read(r.Context())
			}))
			t.Cleanup(node.Close)
			fixture := newTerminalLifecycleFixture(t, node.URL)
			server := httptest.NewServer(fixture.router)
			t.Cleanup(server.Close)
			ticket := fixture.createTerminal(t, fixture.memberToken)
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			browser, _, err := websocket.Dial(ctx, server.URL+ticket.WebSocketPath, &websocket.DialOptions{
				Subprotocols: []string{"deos.terminal.v1", ticket.Token},
			})
			if err != nil {
				t.Fatalf("connect terminal: %v", err)
			}
			t.Cleanup(func() { _ = browser.CloseNow() })
			if _, data, err := browser.Read(ctx); err != nil || string(data) != "ready" {
				t.Fatalf("terminal readiness = %q, err = %v", data, err)
			}
			switch action {
			case "member_revoked":
				fixture.removeMember(t)
			case "account_disabled":
				fixture.updateAccountStatus(t, "disabled")
			case "replaced":
				fixture.createTerminal(t, fixture.ownerToken)
			case "client_close":
				result := doJSON(t, fixture.router, http.MethodPost, fixture.terminalPath+"/"+ticket.ID+"/close", fixture.memberToken, "", nil)
				if result.Code != http.StatusOK {
					t.Fatalf("close terminal HTTP %d", result.Code)
				}
			}
			closedCtx, cancelClosed := context.WithTimeout(t.Context(), time.Second)
			defer cancelClosed()
			if _, _, err := browser.Read(closedCtx); err == nil || closedCtx.Err() != nil {
				t.Fatalf("browser connection remained open after %s: %v", action, err)
			}
			select {
			case <-nodeClosed:
			case <-closedCtx.Done():
				t.Fatalf("node connection remained open after %s", action)
			}
			closed, err := fixture.hub.Get(ticket.ID, demoOrgID, terminalTeamMember)
			if err != nil || closed.Status != terminal.StatusClosed || closed.CloseReason != action {
				t.Fatalf("terminal status = %q (%q), err = %v", closed.Status, closed.CloseReason, err)
			}
		})
	}
}

func TestTerminalMemberRevocationInvalidatesPendingTicket(t *testing.T) {
	fixture := newTerminalLifecycleFixture(t, "")
	ticket := fixture.createTerminal(t, fixture.memberToken)
	fixture.memberPath = strings.Replace(fixture.memberPath, fixture.workspaceID, strings.ToUpper(fixture.workspaceID), 1)
	fixture.removeMember(t)
	if _, err := fixture.store.AddWorkspaceMember(t.Context(), demoOrgID, fixture.workspaceID, desktopUserID, terminalTeamMember, "member"); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, ticket.WebSocketPath, nil)
	req.Header.Set("Sec-WebSocket-Protocol", "deos.terminal.v1, "+ticket.Token)
	result := httptest.NewRecorder()
	fixture.router.ServeHTTP(result, req)
	if result.Code != http.StatusGone {
		t.Fatalf("previous terminal ticket HTTP %d after membership restored", result.Code)
	}
	fixture.createTerminal(t, fixture.memberToken)
}

func TestTerminalAccountDisableInvalidatesPendingTicket(t *testing.T) {
	fixture := newTerminalLifecycleFixture(t, "")
	ticket := fixture.createTerminal(t, fixture.memberToken)
	fixture.updateAccountStatus(t, "disabled")
	denied := doJSON(t, fixture.router, http.MethodPost, fixture.terminalPath, fixture.memberToken, "", nil)
	if denied.Code != http.StatusForbidden {
		t.Fatalf("disabled account terminal creation HTTP %d", denied.Code)
	}
	fixture.updateAccountStatus(t, "active")
	req := httptest.NewRequest(http.MethodGet, ticket.WebSocketPath, nil)
	req.Header.Set("Sec-WebSocket-Protocol", "deos.terminal.v1, "+ticket.Token)
	result := httptest.NewRecorder()
	fixture.router.ServeHTTP(result, req)
	if result.Code != http.StatusGone {
		t.Fatalf("previous terminal ticket HTTP %d after account restored", result.Code)
	}
	fixture.createTerminal(t, fixture.memberToken)
}

func TestWorkspaceWebAccountDisableInvalidatesEarlierSession(t *testing.T) {
	node := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(node.Close)
	router, manager, _ := newWebTestRouter(t, node.URL)
	owner := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	member := issueWorkspaceToken(t, manager, terminalTeamMember, demoOrgID, "viewer")
	fixture := terminalLifecycleFixture{router: router, ownerToken: owner}
	base := createReadyWebTeam(t, router, owner)
	addWebTeamMember(t, router, base, owner)
	entered := createWebRevocationSession(t, router, base, member)
	cookie := redeemWebRevocationSession(t, router, entered)
	pending := createWebRevocationSession(t, router, base, member)
	if response := doWebRequest(router, entered.host(), "/", cookie); response.Code != http.StatusOK {
		t.Fatalf("initial web access: HTTP %d", response.Code)
	}

	fixture.updateAccountStatus(t, "disabled")
	if response := doWebRequest(router, entered.host(), "/", cookie); response.Code != http.StatusUnauthorized {
		t.Errorf("disabled account's old web cookie: HTTP %d, want 401", response.Code)
	}
	fixture.updateAccountStatus(t, "active")
	if response := doWebRequest(router, entered.host(), "/", cookie); response.Code != http.StatusUnauthorized {
		t.Errorf("old web cookie after account restored: HTTP %d, want 401", response.Code)
	}
	if response := doWebRequest(router, pending.host(), pending.entryPath(), nil); response.Code != http.StatusUnauthorized {
		t.Errorf("old web ticket after account restored: HTTP %d, want 401", response.Code)
	}
	fresh := createWebRevocationSession(t, router, base, member)
	if response := doWebRequest(router, fresh.host(), "/", redeemWebRevocationSession(t, router, fresh)); response.Code != http.StatusOK {
		t.Errorf("new Web session after account restored: HTTP %d, want 200", response.Code)
	}
}

func TestTerminalAccountDisableApprovalRevokesTicket(t *testing.T) {
	for _, mode := range []string{"single", "batch"} {
		t.Run(mode, func(t *testing.T) {
			fixture := newTerminalLifecycleFixture(t, "")
			ticket := fixture.createTerminal(t, fixture.memberToken)
			approval, err := fixture.store.CreateApproval(t.Context(), demoOrgID, terminalTeamMember, "approval-test", domain.ApprovalCreate{
				Kind:      "permission_change",
				Title:     "Disable a workspace account",
				Mode:      "any",
				Approvers: []string{desktopUserID},
				Submit:    true,
				Payload: map[string]any{
					"operation": "role_change", "targetUserId": terminalTeamMember, "status": "disabled",
					"roles": []domain.RoleAssignment{{RoleID: "viewer"}},
				},
			})
			if err != nil {
				t.Fatal(err)
			}
			path := "/v1/orgs/" + demoOrgID + "/approvals/" + approval.ID + "/approve"
			var body any
			if mode == "batch" {
				path = "/v1/orgs/" + demoOrgID + "/approvals/batch"
				body = map[string]any{"action": "approve", "ids": []string{approval.ID}}
			}
			result := doJSON(t, fixture.router, http.MethodPost, path, fixture.ownerToken, "", body)
			if result.Code != http.StatusOK {
				t.Fatalf("approve account disable HTTP %d: %s", result.Code, result.Body.String())
			}
			user, err := fixture.store.GetUser(t.Context(), demoOrgID, terminalTeamMember)
			if err != nil || user.Status != "disabled" {
				t.Fatalf("approved account status = %q, err = %v", user.Status, err)
			}
			session, err := fixture.hub.Get(ticket.ID, demoOrgID, terminalTeamMember)
			if err != nil || session.Status != terminal.StatusClosed || session.CloseReason != "account_disabled" {
				t.Fatalf("approved account disable left terminal status %q (%q), err = %v", session.Status, session.CloseReason, err)
			}
		})
	}
}

type terminalAccountAdmissionStore struct {
	store.Store
	paused atomic.Bool
	read   chan struct{}
	resume context.Context
}

func (s *terminalAccountAdmissionStore) GetUser(ctx context.Context, orgID, userID string) (domain.User, error) {
	user, err := s.Store.GetUser(ctx, orgID, userID)
	if userID == terminalTeamMember && s.paused.CompareAndSwap(false, true) {
		close(s.read)
		<-s.resume.Done()
	}
	return user, err
}

func TestTerminalAccountDisableOrdersConcurrentTicketCreation(t *testing.T) {
	fixture := newTerminalLifecycleFixture(t, "")
	ownerTicket := fixture.createTerminal(t, fixture.ownerToken)
	resume, resumeAdmission := context.WithCancel(t.Context())
	defer resumeAdmission()
	admission := &terminalAccountAdmissionStore{Store: fixture.store, read: make(chan struct{}), resume: resume}
	manager := auth.NewManager(testSecret, 15*time.Minute)
	fixture.router = NewRouter(slog.Default(), admission, manager, internalToken, 12, "http://127.0.0.1:9", WithTerminalHub(fixture.hub))
	created := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		created <- doJSON(t, fixture.router, http.MethodPost, fixture.terminalPath, fixture.memberToken, "", nil)
	}()
	select {
	case <-admission.read:
	case response := <-created:
		t.Fatalf("terminal creation returned HTTP %d without rechecking account status", response.Code)
	case <-time.After(time.Second):
		t.Fatal("ticket creation did not reach the current account check")
	}
	fixture.updateAccountStatus(t, "disabled")
	fixture.updateAccountStatus(t, "active")
	resumeAdmission()
	select {
	case response := <-created:
		if response.Code != http.StatusForbidden {
			t.Fatalf("terminal creation HTTP %d after concurrent account revocation", response.Code)
		}
	case <-time.After(time.Second):
		t.Fatal("ticket creation did not finish")
	}
	owner, err := fixture.hub.Get(ownerTicket.ID, demoOrgID, desktopUserID)
	if err != nil || owner.Status != terminal.StatusPending {
		t.Fatalf("racing admission replaced the unrelated terminal: status %q, err = %v", owner.Status, err)
	}
}

type terminalAdmissionStore struct {
	store.Store
	checked chan struct{}
	resume  context.Context
}

func (s terminalAdmissionStore) UserCanAccessWorkspace(ctx context.Context, orgID, workspaceID, userID string) (bool, error) {
	allowed, err := s.Store.UserCanAccessWorkspace(ctx, orgID, workspaceID, userID)
	if userID == terminalTeamMember {
		close(s.checked)
		<-s.resume.Done()
	}
	return allowed, err
}

func TestTerminalMemberRevocationOrdersConcurrentTicketCreation(t *testing.T) {
	fixture := newTerminalLifecycleFixture(t, "")
	resume, resumeAdmission := context.WithCancel(t.Context())
	defer resumeAdmission()
	admission := terminalAdmissionStore{Store: fixture.store, checked: make(chan struct{}), resume: resume}
	manager := auth.NewManager(testSecret, 15*time.Minute)
	fixture.router = NewRouter(slog.Default(), admission, manager, internalToken, 12, "http://127.0.0.1:9", WithTerminalHub(fixture.hub))
	created := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		created <- doJSON(t, fixture.router, http.MethodPost, fixture.terminalPath, fixture.memberToken, "", nil)
	}()
	select {
	case <-admission.checked:
	case <-time.After(time.Second):
		t.Fatal("ticket creation did not reach the membership check")
	}
	removed := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		removed <- doJSON(t, fixture.router, http.MethodDelete, fixture.memberPath, fixture.ownerToken, "", nil)
	}()
	select {
	case response := <-removed:
		t.Fatalf("member removal completed with HTTP %d while an authorized ticket was still being created", response.Code)
	case <-time.After(50 * time.Millisecond):
	}
	resumeAdmission()
	var ticket terminalLifecycleTicket
	select {
	case response := <-created:
		if err := json.Unmarshal(response.Body.Bytes(), &ticket); err != nil || response.Code != http.StatusCreated {
			t.Fatalf("create terminal HTTP %d, err = %v", response.Code, err)
		}
	case <-time.After(time.Second):
		t.Fatal("ticket creation did not finish")
	}
	select {
	case response := <-removed:
		if response.Code != http.StatusNoContent {
			t.Fatalf("remove member HTTP %d", response.Code)
		}
	case <-time.After(time.Second):
		t.Fatal("member removal did not finish")
	}
	session, err := fixture.hub.Get(ticket.ID, demoOrgID, terminalTeamMember)
	if err != nil || session.Status != terminal.StatusClosed || session.CloseReason != "member_revoked" {
		t.Fatalf("concurrent ticket status = %q (%q), err = %v", session.Status, session.CloseReason, err)
	}
}

func TestTerminalHandshakeRechecksWorkspaceMembership(t *testing.T) {
	fixture := newTerminalLifecycleFixture(t, "")
	ticket := fixture.createTerminal(t, fixture.memberToken)
	if err := fixture.store.RemoveWorkspaceMember(t.Context(), demoOrgID, fixture.workspaceID, desktopUserID, terminalTeamMember); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, ticket.WebSocketPath, nil)
	req.Header.Set("Sec-WebSocket-Protocol", "deos.terminal.v1, "+ticket.Token)
	result := httptest.NewRecorder()
	fixture.router.ServeHTTP(result, req)
	if result.Code != http.StatusNotFound {
		t.Fatalf("terminal handshake HTTP %d after access changed", result.Code)
	}
}
