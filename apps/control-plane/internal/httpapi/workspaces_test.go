package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/workspace"
)

func TestWorkspaceLifecycleIdempotentAndIsolated(t *testing.T) {
	memory := store.NewMemory()
	manager := auth.NewManager(testSecret, 15*time.Minute)
	fake := nodeagent.NewFakeRuntime("node-a")
	volumes := nodeagent.NewFakeVolumes()
	profile := workspace.DefaultInteractiveProfile("deos/linux-workspace:local")
	router := NewRouter(
		slog.Default(), memory, manager, internalToken, 12, "http://127.0.0.1:9",
		WithWorkspaceRuntime(fake, volumes, profile, "node-a", ""),
	)

	ownerA := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	member := issueWorkspaceToken(t, manager, "00000000-0000-0000-0000-000000000004", demoOrgID, "viewer")
	otherOrg := issueWorkspaceToken(t, manager, "00000000-0000-0000-0000-000000000011", "00000000-0000-0000-0000-000000000010", "owner")

	base := "/v1/orgs/" + demoOrgID + "/workspaces"
	first := doJSON(t, router, http.MethodPost, base, ownerA, "", nil)
	if first.Code != http.StatusCreated {
		t.Fatalf("create status=%d body=%s", first.Code, first.Body.String())
	}
	var created domain.Workspace
	if err := json.Unmarshal(first.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	replay := doJSON(t, router, http.MethodPost, base, ownerA, "", nil)
	if replay.Code != http.StatusOK {
		t.Fatalf("create replay status=%d body=%s", replay.Code, replay.Body.String())
	}
	var same domain.Workspace
	if err := json.Unmarshal(replay.Body.Bytes(), &same); err != nil {
		t.Fatal(err)
	}
	if same.ID != created.ID {
		t.Fatalf("expected idempotent workspace id %s got %s", created.ID, same.ID)
	}

	start1 := doJSON(t, router, http.MethodPost, base+"/"+created.ID+"/start", ownerA, "", nil)
	if start1.Code != http.StatusOK {
		t.Fatalf("start status=%d body=%s", start1.Code, start1.Body.String())
	}
	var running domain.Workspace
	if err := json.Unmarshal(start1.Body.Bytes(), &running); err != nil {
		t.Fatal(err)
	}
	if running.DesiredState != domain.WorkspaceDesiredRunning || running.ObservedState != domain.WorkspaceObservedReady {
		t.Fatalf("unexpected running state: %+v", running)
	}
	if running.WorkloadID != created.ID {
		t.Fatalf("expected stable workload id %s got %s", created.ID, running.WorkloadID)
	}
	start2 := doJSON(t, router, http.MethodPost, base+"/"+created.ID+"/start", ownerA, "", nil)
	if start2.Code != http.StatusOK {
		t.Fatalf("start replay status=%d body=%s", start2.Code, start2.Body.String())
	}
	if fake.Creates != 1 {
		t.Fatalf("expected one create, got %d", fake.Creates)
	}

	foreign := doJSON(t, router, http.MethodGet, base+"/"+created.ID, member, "", nil)
	if foreign.Code != http.StatusNotFound {
		t.Fatalf("member should not see owner workspace, status=%d body=%s", foreign.Code, foreign.Body.String())
	}
	crossOrg := doJSON(t, router, http.MethodGet, base+"/"+created.ID, otherOrg, "", nil)
	if crossOrg.Code != http.StatusForbidden {
		t.Fatalf("cross-org should be forbidden, status=%d body=%s", crossOrg.Code, crossOrg.Body.String())
	}

	stop1 := doJSON(t, router, http.MethodPost, base+"/"+created.ID+"/stop", ownerA, "", nil)
	if stop1.Code != http.StatusOK {
		t.Fatalf("stop status=%d body=%s", stop1.Code, stop1.Body.String())
	}
	stop2 := doJSON(t, router, http.MethodPost, base+"/"+created.ID+"/stop", ownerA, "", nil)
	if stop2.Code != http.StatusOK {
		t.Fatalf("stop replay status=%d body=%s", stop2.Code, stop2.Body.String())
	}
	if fake.Creates != 1 {
		t.Fatalf("stop/start retries must not create another workload, creates=%d", fake.Creates)
	}
}

func issueWorkspaceToken(t *testing.T, manager *auth.Manager, userID, orgID, role string) string {
	t.Helper()
	token, _, err := manager.Issue(domain.LoginUser{ID: userID, OrgID: orgID, Roles: []string{role}})
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}
	return token
}
func TestWorkspaceSupersededStartPreservesNewerObservation(t *testing.T) {
	for _, tc := range []struct {
		name      string
		volumeErr error
	}{
		{name: "late volume reply"},
		{name: "late volume error", volumeErr: errors.New("old volume error")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			runtime := nodeagent.NewFakeRuntime("node-a")
			entered := make(chan struct{})
			release := make(chan struct{})
			volumes := &pendingWorkspaceVolume{
				Volumes: nodeagent.NewFakeVolumes(),
				entered: entered,
				release: release,
				err:     tc.volumeErr,
			}
			router, manager, memory := newDesktopTestRouter(t,
				WithWorkspaceRuntime(runtime, volumes, workspace.DefaultInteractiveProfile("img"), "node-a", ""))
			token := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
			ws := createPersonalWorkspace(t, router, demoOrgID, token)
			path := "/v1/orgs/" + demoOrgID + "/workspaces/" + ws.ID
			started := make(chan *httptest.ResponseRecorder, 1)
			go func() {
				started <- doJSON(t, router, http.MethodPost, path+"/start", token, "", nil)
			}()
			released := false
			defer func() {
				if !released {
					close(release)
				}
			}()
			select {
			case <-entered:
			case response := <-started:
				t.Fatalf("start returned before reaching node storage: %d %s", response.Code, response.Body)
			case <-time.After(3 * time.Second):
				t.Fatal("start did not reach node storage")
			}

			ctx := t.Context()
			stop, err := memory.SetWorkspaceDesiredState(ctx, demoOrgID, ws.ID, desktopUserID, domain.WorkspaceDesiredStopped)
			if err != nil {
				t.Fatal(err)
			}
			latest, err := memory.ApplyWorkspaceObservation(ctx, demoOrgID, ws.ID, domain.WorkspaceObservation{
				ExpectedGeneration: stop.Generation,
				ObservedState:      domain.WorkspaceObservedStopped,
				ObservedGen:        stop.Generation,
				NodeID:             "node-a",
				WorkloadID:         ws.ID,
			})
			if err != nil {
				t.Fatal(err)
			}
			close(release)
			released = true

			var response *httptest.ResponseRecorder
			select {
			case response = <-started:
			case <-time.After(3 * time.Second):
				t.Fatal("superseded start did not return")
			}
			var result domain.Workspace
			if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
			if response.Code != http.StatusOK || result.DesiredState != domain.WorkspaceDesiredStopped ||
				result.ObservedState != domain.WorkspaceObservedStopped || result.Generation != latest.Generation ||
				result.ObservedGen != latest.ObservedGen || result.LastError != "" || !result.UpdatedAt.Equal(latest.UpdatedAt) {
				t.Fatalf("superseded start returned changed observation: status=%d body=%s", response.Code, response.Body)
			}
			current, err := memory.GetWorkspace(ctx, demoOrgID, ws.ID)
			if err != nil {
				t.Fatal(err)
			}
			if current.DesiredState != latest.DesiredState || current.ObservedState != latest.ObservedState ||
				current.Generation != latest.Generation || current.ObservedGen != latest.ObservedGen ||
				current.VolumeID != latest.VolumeID || current.WorkloadID != latest.WorkloadID ||
				current.LastError != "" || !current.UpdatedAt.Equal(latest.UpdatedAt) || runtime.Creates != 0 {
				t.Fatalf("superseded start changed the workspace or created a workload: current=%+v creates=%d", current, runtime.Creates)
			}
		})
	}
}

func TestListWorkspacesReportsRuntimeConfigured(t *testing.T) {
	for _, tc := range []struct {
		name       string
		configured bool
	}{
		{name: "runtime missing", configured: false},
		{name: "runtime configured", configured: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			manager := auth.NewManager(testSecret, 15*time.Minute)
			var opts []Option
			if tc.configured {
				opts = append(opts, WithWorkspaceRuntime(
					nodeagent.NewFakeRuntime("node-a"),
					nodeagent.NewFakeVolumes(),
					workspace.DefaultInteractiveProfile("deos/linux-workspace:local"),
					"node-a",
					"",
				))
			}
			router := NewRouter(slog.Default(), store.NewMemory(), manager, internalToken, 12, testGatewayURL, opts...)
			token := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")

			response := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/workspaces", token, "", nil)
			if response.Code != http.StatusOK {
				t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
			}
			var body struct {
				Items             []domain.Workspace `json:"items"`
				RuntimeConfigured *bool              `json:"runtimeConfigured"`
			}
			if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body.RuntimeConfigured == nil {
				t.Fatalf("runtimeConfigured missing: %s", response.Body.String())
			}
			if *body.RuntimeConfigured != tc.configured {
				t.Fatalf("runtimeConfigured=%v want %v", *body.RuntimeConfigured, tc.configured)
			}
		})
	}
}

func TestWorkspaceMutationsRequireConfiguredRuntime(t *testing.T) {
	router, manager, memory := newDesktopTestRouter(t)
	token := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	created := createPersonalWorkspace(t, router, demoOrgID, token)
	path := "/v1/orgs/" + demoOrgID + "/workspaces/" + created.ID

	for _, action := range []string{"start", "stop"} {
		response := doJSON(t, router, http.MethodPost, path+"/"+action, token, "", nil)
		if response.Code != http.StatusConflict {
			t.Fatalf("%s status=%d body=%s", action, response.Code, response.Body.String())
		}
		var body errorBody
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Code != "WORKSPACE_RUNTIME_UNAVAILABLE" {
			t.Fatalf("%s code=%q body=%s", action, body.Code, response.Body.String())
		}
		if body.Message != "工作区运行时未配置，请联系管理员启用工作区节点" {
			t.Fatalf("%s message=%q", action, body.Message)
		}
	}

	stored, err := memory.GetWorkspace(t.Context(), demoOrgID, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.DesiredState != created.DesiredState || stored.Generation != created.Generation || stored.LastError != created.LastError {
		t.Fatalf("rejected mutation changed the workspace: created=%+v stored=%+v", created, stored)
	}
}

type pendingWorkspaceVolume struct {
	nodeagent.Volumes
	entered chan struct{}
	release chan struct{}
	err     error
}

func (v *pendingWorkspaceVolume) EnsureVolume(ctx context.Context, req nodeagent.VolumeEnsureRequest) (nodeagent.VolumeView, error) {
	close(v.entered)
	select {
	case <-v.release:
	case <-ctx.Done():
		return nodeagent.VolumeView{}, ctx.Err()
	}
	if v.err != nil {
		return nodeagent.VolumeView{}, v.err
	}
	return v.Volumes.EnsureVolume(ctx, req)
}
