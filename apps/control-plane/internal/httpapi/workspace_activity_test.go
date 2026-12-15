package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/terminal"
	"github.com/deos/control-plane/internal/workspace"
)

type workspaceActivityTestStore struct {
	store.Store
	policy       workspace.RuntimePolicy
	acquired     []workspace.ActivityLease
	renewed      []workspace.ActivityLease
	afterAcquire func()
}

func (s *workspaceActivityTestStore) GetWorkspace(ctx context.Context, orgID, workspaceID string) (domain.Workspace, error) {
	if err := ctx.Err(); err != nil {
		return domain.Workspace{}, err
	}
	return s.Store.GetWorkspace(ctx, orgID, workspaceID)
}

func (s *workspaceActivityTestStore) GetWorkspaceRuntimePolicy(context.Context, string, string) (workspace.RuntimePolicy, error) {
	return s.policy, nil
}

func (s *workspaceActivityTestStore) SetWorkspaceRuntimePolicy(context.Context, string, string, string, workspace.RuntimePolicy) (workspace.RuntimePolicy, error) {
	return s.policy, nil
}

func (s *workspaceActivityTestStore) AcquireWorkspaceActivity(ctx context.Context, lease workspace.ActivityLease, _ time.Duration) (domain.Workspace, error) {
	s.acquired = append(s.acquired, lease)
	ws, err := s.Store.SetWorkspaceDesiredState(ctx, lease.OrgID, lease.WorkspaceID, desktopUserID, domain.WorkspaceDesiredRunning)
	if err == nil && s.afterAcquire != nil {
		s.afterAcquire()
	}
	return ws, err
}

func (s *workspaceActivityTestStore) RenewWorkspaceActivity(_ context.Context, lease workspace.ActivityLease, _ time.Duration) error {
	s.renewed = append(s.renewed, lease)
	return nil
}

type workspaceFenceTestRuntime struct {
	nodeagent.Runtime
}

func (workspaceFenceTestRuntime) GetNode(context.Context) (nodeagent.NodeInfo, error) {
	return nodeagent.NodeInfo{NodeID: "node-a", Backend: "nerdctl", WorkspaceGenerationFence: true}, nil
}

func (workspaceFenceTestRuntime) RequireWorkspaceGenerationFence(context.Context) error {
	return nil
}

func (workspaceFenceTestRuntime) FenceWorkspaceGeneration(context.Context, string, string, int64) error {
	return nil
}

func TestWorkspaceActivityWakesAnOptedInWorkspace(t *testing.T) {
	for _, kind := range []workspace.ActivityKind{workspace.ActivityTerminal, workspace.ActivityWeb} {
		t.Run(string(kind), func(t *testing.T) {
			memory := store.NewMemory()
			before, _, err := memory.EnsurePersonalWorkspace(t.Context(), demoOrgID, desktopUserID, domain.WorkspaceRuntimeInteractiveDefault)
			if err != nil {
				t.Fatal(err)
			}
			timeout := 10
			db := &workspaceActivityTestStore{
				Store:  memory,
				policy: workspace.RuntimePolicy{IdleTimeoutSeconds: &timeout, NetworkMode: workspace.NetworkDeployment, Revision: 1},
			}
			manager := auth.NewManager(testSecret, time.Hour)
			runtime := workspaceFenceTestRuntime{nodeagent.NewFakeRuntime("node-a")}
			router := NewRouter(slog.Default(), db, manager, internalToken, 12, "http://127.0.0.1:9",
				WithWorkspaceRuntime(runtime, nodeagent.NewFakeVolumes(), workspace.DefaultInteractiveProfile("img"), "node-a", ""),
				WithTerminalHub(terminal.NewHub()), WithWorkspaceWeb(testWebOrigin))
			token := issueDesktopToken(t, manager, desktopUserID, "owner")
			base := "/v1/orgs/" + demoOrgID + "/workspaces/" + before.ID
			var path string
			var body any
			if kind == workspace.ActivityWeb {
				registered := doJSON(t, router, http.MethodPost, base+"/web-apps", token, "", map[string]any{"port": 8080, "label": "demo"})
				if registered.Code != http.StatusCreated {
					t.Fatalf("register port = %d: %s", registered.Code, registered.Body.String())
				}
				path, body = base+"/web-sessions", map[string]any{"port": 8080}
			} else {
				path = base + "/terminal-sessions"
			}
			created := doJSON(t, router, http.MethodPost, path, token, "", body)
			if created.Code != http.StatusCreated {
				t.Fatalf("open %s from idle = %d: %s", kind, created.Code, created.Body.String())
			}
			var ticket struct {
				ID string `json:"id"`
			}
			if err := json.Unmarshal(created.Body.Bytes(), &ticket); err != nil || ticket.ID == "" {
				t.Fatalf("decode ticket: %s, %v", created.Body.String(), err)
			}
			after, err := memory.GetWorkspace(t.Context(), demoOrgID, before.ID)
			if err != nil {
				t.Fatal(err)
			}
			if after.ObservedState != domain.WorkspaceObservedReady || after.Generation != before.Generation+1 || after.VolumeID != before.ID {
				t.Fatalf("auto-start did not preserve identity or advance state: %+v", after)
			}
			if len(db.acquired) != 1 || db.acquired[0].Kind != kind || db.acquired[0].ID != ticket.ID || db.acquired[0].WorkspaceID != before.ID {
				t.Fatalf("expected one server-bound activity, got %+v", db.acquired)
			}
			if len(db.renewed) != 1 || db.renewed[0].ID != ticket.ID || db.renewed[0].ActorID != desktopUserID ||
				db.renewed[0].Generation != after.Generation || db.renewed[0].WorkloadID != after.WorkloadID {
				t.Fatalf("ticket lease was not refreshed for the woken generation: %+v", db.renewed)
			}
		})
	}
}

type workspaceInterruptedWakeRuntime struct {
	workspaceFenceTestRuntime
	unavailable bool
}

func (n *workspaceInterruptedWakeRuntime) RequireWorkspaceGenerationFence(context.Context) error {
	if n.unavailable {
		return errors.New("test: node is unreachable")
	}
	return nil
}

func TestWorkspaceActivityRetriesWakeInterruptedAfterIntentCommit(t *testing.T) {
	for _, kind := range []workspace.ActivityKind{workspace.ActivityTerminal, workspace.ActivityWeb} {
		t.Run(string(kind), func(t *testing.T) {
			memory := store.NewMemory()
			before, _, err := memory.EnsurePersonalWorkspace(t.Context(), demoOrgID, desktopUserID, domain.WorkspaceRuntimeInteractiveDefault)
			if err != nil {
				t.Fatal(err)
			}
			firstRequest, cancel := context.WithCancel(t.Context())
			defer cancel()
			timeout := 10
			db := &workspaceActivityTestStore{
				Store: memory, afterAcquire: cancel,
				policy: workspace.RuntimePolicy{IdleTimeoutSeconds: &timeout, NetworkMode: workspace.NetworkDeployment, Revision: 1},
			}
			manager := auth.NewManager(testSecret, time.Hour)
			runtime := &workspaceInterruptedWakeRuntime{workspaceFenceTestRuntime: workspaceFenceTestRuntime{nodeagent.NewFakeRuntime("node-a")}}
			router := NewRouter(slog.Default(), db, manager, internalToken, 12, "http://127.0.0.1:9",
				WithWorkspaceRuntime(runtime, nodeagent.NewFakeVolumes(), workspace.DefaultInteractiveProfile("img"), "node-a", ""),
				WithTerminalHub(terminal.NewHub()), WithWorkspaceWeb(testWebOrigin))
			token := issueDesktopToken(t, manager, desktopUserID, "owner")
			base := "/v1/orgs/" + demoOrgID + "/workspaces/" + before.ID
			path := base + "/terminal-sessions"
			var body io.Reader
			var retryBody any
			if kind == workspace.ActivityWeb {
				registered := doJSON(t, router, http.MethodPost, base+"/web-apps", token, "", map[string]any{"port": 8080, "label": "demo"})
				if registered.Code != http.StatusCreated {
					t.Fatalf("register port = %d: %s", registered.Code, registered.Body.String())
				}
				path = base + "/web-sessions"
				body, retryBody = strings.NewReader(`{"port":8080}`), map[string]any{"port": 8080}
			}
			req := httptest.NewRequestWithContext(firstRequest, http.MethodPost, path, body)
			req.Header.Set("Authorization", "Bearer "+token)
			req.Header.Set("Content-Type", "application/json")
			response := httptest.NewRecorder()
			router.ServeHTTP(response, req)
			if response.Code == http.StatusCreated {
				t.Fatal("cancelled request received a ticket")
			}
			starting, err := memory.GetWorkspace(t.Context(), demoOrgID, before.ID)
			if err != nil || starting.Generation != before.Generation+1 || starting.ObservedState != domain.WorkspaceObservedStarting {
				t.Fatalf("cancellation did not leave a committed starting intent: %+v, %v", starting, err)
			}
			if _, err := runtime.GetWorkload(t.Context(), starting.WorkloadID, starting.OrgID); !errors.Is(err, nodeagent.ErrNotFound) {
				t.Fatalf("no node workload should exist after cancellation: %v", err)
			}
			db.afterAcquire = nil
			runtime.unavailable = true
			unavailable := doJSON(t, router, http.MethodPost, path, token, "", retryBody)
			if unavailable.Code != http.StatusServiceUnavailable {
				t.Fatalf("unreconciled %s must not issue a ticket when the node is unavailable: got %d", kind, unavailable.Code)
			}
			runtime.unavailable = false
			retry := doJSON(t, router, http.MethodPost, path, token, "", retryBody)
			if retry.Code != http.StatusCreated {
				t.Fatalf("retry %s wake = %d: %s", kind, retry.Code, retry.Body.String())
			}
			ready, err := memory.GetWorkspace(t.Context(), demoOrgID, before.ID)
			if err != nil || ready.Generation != starting.Generation || ready.ObservedGen != ready.Generation ||
				ready.ObservedState != domain.WorkspaceObservedReady || ready.WorkloadID != starting.WorkloadID || ready.VolumeID != before.ID {
				t.Fatalf("retry did not reconcile the same intent and volume: %+v, %v", ready, err)
			}
		})
	}
}
