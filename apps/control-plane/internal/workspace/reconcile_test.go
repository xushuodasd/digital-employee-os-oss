package workspace

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
)

type memStore struct {
	mu   sync.Mutex
	item domain.Workspace
}

func (m *memStore) GetWorkspace(context.Context, string, string) (domain.Workspace, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.item, nil
}

func (m *memStore) ApplyWorkspaceObservation(
	_ context.Context,
	_, _ string,
	obs domain.WorkspaceObservation,
) (domain.Workspace, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.item.Generation != obs.ExpectedGeneration {
		return m.item, nil
	}
	if obs.ObservedState != "" {
		m.item.ObservedState = obs.ObservedState
	}
	m.item.ObservedGen = obs.ObservedGen
	m.item.NodeID = obs.NodeID
	m.item.WorkloadID = obs.WorkloadID
	m.item.LastError = obs.LastError
	return m.item, nil
}

func TestInteractiveProfileFromEnvRequiresImage(t *testing.T) {
	env := map[string]string{"WORKSPACE_NETWORK_MODE": "shared"}
	if _, err := InteractiveProfileFromEnv(func(key string) string { return env[key] }); err == nil ||
		!strings.Contains(err.Error(), "WORKSPACE_IMAGE") {
		t.Fatalf("missing image error = %v, want one naming WORKSPACE_IMAGE", err)
	}

	env["WORKSPACE_IMAGE"] = " deos/linux-workspace:pinned "
	profile, err := InteractiveProfileFromEnv(func(key string) string { return env[key] })
	if err != nil {
		t.Fatalf("profile from env: %v", err)
	}
	if profile.Image != "deos/linux-workspace:pinned" {
		t.Fatalf("image = %q, want the configured image", profile.Image)
	}
	if profile.NetworkPolicy != nil || profile.Network != DefaultSharedNetwork {
		t.Fatalf("shared network profile = %+v", profile)
	}
}

func TestSameMountSetComparesReadOnlyAndIgnoresOrder(t *testing.T) {
	left := []nodeagent.ContainerMount{
		{Source: "/volumes/ws", Target: "/workspace"},
		{Source: "/volumes/scratch", Target: "/scratch", ReadOnly: true},
	}
	right := []nodeagent.ContainerMount{
		{Source: "/volumes/scratch", Target: "/scratch", ReadOnly: true},
		{Source: "/volumes/ws", Target: "/workspace"},
	}
	if !sameMountSet(left, right) {
		t.Fatal("order-insensitive mounts with equal read-only flags did not match")
	}
	right[0].ReadOnly = false
	if sameMountSet(left, right) {
		t.Fatal("sameMountSet ignored a read-only drift")
	}
}

func TestReconcileStartStopIdempotent(t *testing.T) {
	fake := nodeagent.NewFakeRuntime("node-a")
	volumes := nodeagent.NewFakeVolumes()
	store := &memStore{item: domain.Workspace{
		ID:           "11111111-1111-1111-1111-111111111111",
		OrgID:        "00000000-0000-0000-0000-000000000001",
		Kind:         domain.WorkspaceKindPersonal,
		OwnerUserID:  "user-a",
		DesiredState: domain.WorkspaceDesiredRunning,
		Generation:   1,
		WorkloadID:   "11111111-1111-1111-1111-111111111111",
	}}
	reconciler := &Reconciler{
		Store:   store,
		Runtime: fake,
		Volumes: volumes,
		Profile: DefaultInteractiveProfile("deos/linux-workspace:local"),
		NodeID:  "node-a",
	}
	first, err := reconciler.Reconcile(context.Background(), store.item.OrgID, store.item.ID)
	if err != nil {
		t.Fatal(err)
	}
	if first.ObservedState != domain.WorkspaceObservedReady || fake.Creates != 1 {
		t.Fatalf("first reconcile: %+v creates=%d", first, fake.Creates)
	}
	created, ok := fake.Workloads[store.item.WorkloadID]
	if !ok {
		t.Fatalf("created workload %q not recorded", store.item.WorkloadID)
	}
	const engineTmpfs = "/run/deos-engine:rw,nosuid,nodev,size=8m,mode=0711"
	found := false
	for _, tmpfs := range created.Spec.Container.Tmpfs {
		if tmpfs == engineTmpfs {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("workspace tmpfs = %q, want %q", created.Spec.Container.Tmpfs, engineTmpfs)
	}
	second, err := reconciler.Reconcile(context.Background(), store.item.OrgID, store.item.ID)
	if err != nil {
		t.Fatal(err)
	}
	if second.ObservedState != domain.WorkspaceObservedReady || fake.Creates != 1 {
		t.Fatalf("second reconcile created extra workload: %+v creates=%d", second, fake.Creates)
	}

	store.item.DesiredState = domain.WorkspaceDesiredStopped
	store.item.Generation = 2
	stopped, err := reconciler.Reconcile(context.Background(), store.item.OrgID, store.item.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stopped.ObservedState != domain.WorkspaceObservedStopped || fake.Creates != 1 {
		t.Fatalf("stop reconcile: %+v creates=%d", stopped, fake.Creates)
	}
}

func TestReconcileRecreatesOnProfileDrift(t *testing.T) {
	for _, tc := range []struct {
		name   string
		mutate func(*nodeagent.WorkloadSpec)
	}{
		{
			name: "old image",
			mutate: func(spec *nodeagent.WorkloadSpec) {
				spec.Container.Image = "deos/linux-workspace:old"
			},
		},
		{
			name: "missing engine tmpfs",
			mutate: func(spec *nodeagent.WorkloadSpec) {
				spec.Container.Tmpfs = []string{
					"/tmp:rw,nosuid,nodev,size=16m,mode=1777",
					"/dev/shm:rw,nosuid,nodev,size=4m,mode=1777",
				}
			},
		},
		{
			name: "different memory limit",
			mutate: func(spec *nodeagent.WorkloadSpec) {
				spec.MemoryLimitMB++
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fake := nodeagent.NewFakeRuntime("node-a")
			volumes := nodeagent.NewFakeVolumes()
			store := &memStore{item: domain.Workspace{
				ID:           "33333333-3333-3333-3333-333333333333",
				OrgID:        "00000000-0000-0000-0000-000000000001",
				Kind:         domain.WorkspaceKindPersonal,
				OwnerUserID:  "user-a",
				DesiredState: domain.WorkspaceDesiredRunning,
				Generation:   1,
				WorkloadID:   "33333333-3333-3333-3333-333333333333",
			}}
			profile := DefaultInteractiveProfile("deos/linux-workspace:new")
			reconciler := &Reconciler{
				Store: store, Runtime: fake, Volumes: volumes,
				Profile: profile, NodeID: "node-a",
			}
			if _, err := reconciler.Reconcile(context.Background(), store.item.OrgID, store.item.ID); err != nil {
				t.Fatalf("initial reconcile: %v", err)
			}
			view, err := fake.GetWorkload(context.Background(), store.item.WorkloadID, store.item.OrgID)
			if err != nil {
				t.Fatalf("get workload: %v", err)
			}
			tc.mutate(&view.Spec)
			fake.Workloads[store.item.WorkloadID] = view
			fake.Deletes, fake.Creates, fake.Starts = 0, 0, 0

			observed, err := reconciler.Reconcile(context.Background(), store.item.OrgID, store.item.ID)
			if err != nil {
				t.Fatalf("reconcile: %v", err)
			}
			if fake.Deletes != 1 || fake.Creates != 1 || fake.Starts != 0 {
				t.Fatalf("deletes=%d creates=%d starts=%d, want 1/1/0", fake.Deletes, fake.Creates, fake.Starts)
			}
			created, err := fake.GetWorkload(context.Background(), store.item.WorkloadID, store.item.OrgID)
			if err != nil {
				t.Fatalf("get recreated workload: %v", err)
			}
			if created.Spec.Container == nil || created.Spec.Container.Image != profile.Image ||
				created.Spec.MemoryLimitMB != profile.MemoryLimitMB {
				t.Fatalf("recreated spec kept drift: %+v", created.Spec)
			}
			if !sameStringSet(created.Spec.Container.Tmpfs, profile.Tmpfs) {
				t.Fatalf("recreated tmpfs = %q, want %q", created.Spec.Container.Tmpfs, profile.Tmpfs)
			}
			if observed.ObservedState != domain.WorkspaceObservedReady {
				t.Fatalf("observed state = %q, want ready", observed.ObservedState)
			}
		})
	}
}

func TestReconcileStartsWhenProfileMatches(t *testing.T) {
	fake := nodeagent.NewFakeRuntime("node-a")
	volumes := nodeagent.NewFakeVolumes()
	store := &memStore{item: domain.Workspace{
		ID:           "44444444-4444-4444-4444-444444444444",
		OrgID:        "00000000-0000-0000-0000-000000000001",
		Kind:         domain.WorkspaceKindPersonal,
		OwnerUserID:  "user-a",
		DesiredState: domain.WorkspaceDesiredRunning,
		Generation:   1,
		WorkloadID:   "44444444-4444-4444-4444-444444444444",
	}}
	reconciler := &Reconciler{
		Store: store, Runtime: fake, Volumes: volumes,
		Profile: DefaultInteractiveProfile("deos/linux-workspace:local"), NodeID: "node-a",
	}
	if _, err := reconciler.Reconcile(context.Background(), store.item.OrgID, store.item.ID); err != nil {
		t.Fatalf("initial reconcile: %v", err)
	}
	view, err := fake.GetWorkload(context.Background(), store.item.WorkloadID, store.item.OrgID)
	if err != nil {
		t.Fatalf("get workload: %v", err)
	}
	view.Status, view.Desired, view.Ready = "stopped", "stopped", false
	fake.Workloads[store.item.WorkloadID] = view
	fake.Deletes, fake.Creates, fake.Starts = 0, 0, 0

	observed, err := reconciler.Reconcile(context.Background(), store.item.OrgID, store.item.ID)
	if err != nil {
		t.Fatalf("reconcile: %v", err)
	}
	if fake.Deletes != 0 || fake.Creates != 0 || fake.Starts != 1 {
		t.Fatalf("deletes=%d creates=%d starts=%d, want 0/0/1", fake.Deletes, fake.Creates, fake.Starts)
	}
	if observed.ObservedState != domain.WorkspaceObservedReady {
		t.Fatalf("observed state = %q, want ready", observed.ObservedState)
	}
}

func TestReconcileSerializesNodeMutationsForOneWorkspace(t *testing.T) {
	ctx := t.Context()
	fake := nodeagent.NewFakeRuntime("node-a")
	runtime := &pendingWorkloadCreate{
		Runtime: fake,
		entered: make(chan struct{}),
		release: make(chan struct{}),
	}
	store := &memStore{item: domain.Workspace{
		ID:            "11111111-1111-1111-1111-111111111111",
		OrgID:         "00000000-0000-0000-0000-000000000001",
		Kind:          domain.WorkspaceKindPersonal,
		OwnerUserID:   "user-a",
		DesiredState:  domain.WorkspaceDesiredRunning,
		ObservedState: domain.WorkspaceObservedStarting,
		Generation:    1,
	}}
	reconciler := &Reconciler{Store: store, Runtime: runtime, Volumes: nodeagent.NewFakeVolumes(), NodeID: "node-a"}
	orgID, id := store.item.OrgID, store.item.ID
	done := make(chan error, 1)
	go func() {
		_, err := reconciler.Reconcile(ctx, orgID, id)
		done <- err
	}()
	released := false
	defer func() {
		if !released {
			close(runtime.release)
		}
	}()
	select {
	case <-runtime.entered:
	case err := <-done:
		t.Fatalf("reconcile returned before the node operation: %v", err)
	case <-time.After(3 * time.Second):
		t.Fatal("reconcile did not reach the node")
	}

	store.mu.Lock()
	store.item.DesiredState = domain.WorkspaceDesiredStopped
	store.item.ObservedState = domain.WorkspaceObservedStopping
	store.item.Generation = 2
	store.mu.Unlock()
	waiter, cancel := context.WithTimeout(ctx, 100*time.Millisecond)
	defer cancel()
	if result, err := reconciler.Reconcile(waiter, orgID, id); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("stop reached the node before the pending start completed: result=%+v error=%v", result, err)
	}

	close(runtime.release)
	released = true
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	stopped, err := reconciler.Reconcile(ctx, orgID, id)
	if err != nil {
		t.Fatal(err)
	}
	if stopped.ObservedState != domain.WorkspaceObservedStopped || stopped.ObservedGen != 2 || fake.Creates != 1 {
		t.Fatalf("latest generation did not stop the original workload: result=%+v creates=%d", stopped, fake.Creates)
	}
}

type fakeAIKeyProvider struct {
	token string
	err   error
	calls int
}

func (f *fakeAIKeyProvider) EnsureDefault(context.Context, string, string) (string, error) {
	f.calls++
	return f.token, f.err
}

func aiProxyProfile() Profile {
	profile := DefaultInteractiveProfile("deos/linux-workspace:local")
	profile.NetworkPolicy = &nodeagent.NetworkPolicy{
		Mode: "isolated",
		Egress: []nodeagent.EgressRule{{
			CIDR:     "10.70.0.10/32",
			Protocol: "tcp",
			Ports:    []int{8090},
		}},
	}
	return profile
}

func newAIEnvReconciler(
	t *testing.T,
	kind string,
	keys AIKeyProvider,
	proxyURL, defaultModel string,
) (*memStore, *nodeagent.FakeRuntime, *Reconciler) {
	t.Helper()
	fake := nodeagent.NewFakeRuntime("node-a")
	store := &memStore{item: domain.Workspace{
		ID:           "55555555-5555-5555-5555-555555555555",
		OrgID:        "00000000-0000-0000-0000-000000000001",
		Kind:         kind,
		OwnerUserID:  "user-a",
		DesiredState: domain.WorkspaceDesiredRunning,
		Generation:   1,
		WorkloadID:   "55555555-5555-5555-5555-555555555555",
	}}
	return store, fake, &Reconciler{
		Store: store, Runtime: fake, Volumes: nodeagent.NewFakeVolumes(),
		Profile: aiProxyProfile(), NodeID: "node-a",
		AIKeys: keys, AIProxyURL: proxyURL, AIDefaultModel: defaultModel,
	}
}

func reconciledAIEnv(t *testing.T, store *memStore, fake *nodeagent.FakeRuntime, reconciler *Reconciler) map[string]string {
	t.Helper()
	observed, err := reconciler.Reconcile(context.Background(), store.item.OrgID, store.item.ID)
	if err != nil {
		t.Fatalf("reconcile: %v", err)
	}
	if observed.ObservedState != domain.WorkspaceObservedReady {
		t.Fatalf("observed state = %q, want ready", observed.ObservedState)
	}
	created, ok := fake.Workloads[store.item.WorkloadID]
	if !ok {
		t.Fatalf("workload %q not created", store.item.WorkloadID)
	}
	return created.Spec.Env
}

func TestAIEnvInjectsPersonalWorkspaceCredentials(t *testing.T) {
	keys := &fakeAIKeyProvider{token: "dwk_plaintext_token"}
	store, fake, reconciler := newAIEnvReconciler(
		t, domain.WorkspaceKindPersonal, keys, "http://10.70.0.10:8090/ai/v1", "gpt-platform-default",
	)
	env := reconciledAIEnv(t, store, fake, reconciler)
	want := map[string]string{
		"DEOS_AI_BASE_URL": "http://10.70.0.10:8090/ai/v1",
		"DEOS_AI_API_KEY":  "dwk_plaintext_token",
		"DEOS_AI_MODEL":    "gpt-platform-default",
	}
	if len(env) != len(want) {
		t.Fatalf("env = %v, want %v", env, want)
	}
	for key, value := range want {
		if env[key] != value {
			t.Fatalf("env[%q] = %q, want %q", key, env[key], value)
		}
	}
	if keys.calls != 1 {
		t.Fatalf("EnsureDefault calls = %d, want 1", keys.calls)
	}
}

func TestAIEnvSkipsTeamWorkspace(t *testing.T) {
	keys := &fakeAIKeyProvider{token: "dwk_plaintext_token"}
	store, fake, reconciler := newAIEnvReconciler(
		t, domain.WorkspaceKindTeam, keys, "http://10.70.0.10:8090/ai/v1", "gpt-platform-default",
	)
	env := reconciledAIEnv(t, store, fake, reconciler)
	if len(env) != 0 {
		t.Fatalf("team workspace env = %v, want none", env)
	}
	if keys.calls != 0 {
		t.Fatalf("EnsureDefault calls = %d, want 0 for team workspace", keys.calls)
	}
}

func TestAIEnvSkipsWhenProxyURLMissing(t *testing.T) {
	keys := &fakeAIKeyProvider{token: "dwk_plaintext_token"}
	store, fake, reconciler := newAIEnvReconciler(
		t, domain.WorkspaceKindPersonal, keys, "", "gpt-platform-default",
	)
	env := reconciledAIEnv(t, store, fake, reconciler)
	if len(env) != 0 {
		t.Fatalf("env without AIProxyURL = %v, want none", env)
	}
	if keys.calls != 0 {
		t.Fatalf("EnsureDefault calls = %d, want 0 without AIProxyURL", keys.calls)
	}
}

func TestAIEnvSkipsWhenEgressDoesNotAllowProxy(t *testing.T) {
	for _, tc := range []struct {
		name  string
		rules []nodeagent.EgressRule
	}{
		{
			name:  "different host",
			rules: []nodeagent.EgressRule{{CIDR: "10.70.0.11/32", Protocol: "tcp", Ports: []int{8090}}},
		},
		{
			name:  "different port",
			rules: []nodeagent.EgressRule{{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8080}}},
		},
		{
			name:  "no egress rules",
			rules: nil,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			keys := &fakeAIKeyProvider{token: "dwk_plaintext_token"}
			store, fake, reconciler := newAIEnvReconciler(
				t, domain.WorkspaceKindPersonal, keys, "http://10.70.0.10:8090/ai/v1", "gpt-platform-default",
			)
			reconciler.Profile.NetworkPolicy = &nodeagent.NetworkPolicy{Mode: "isolated", Egress: tc.rules}
			env := reconciledAIEnv(t, store, fake, reconciler)
			if len(env) != 0 {
				t.Fatalf("env with disallowed egress = %v, want none", env)
			}
			if keys.calls != 0 {
				t.Fatalf("EnsureDefault calls = %d, want 0 when egress denies the proxy", keys.calls)
			}
		})
	}
}

func TestAIEnvStillReconcilesWhenEnsureDefaultFails(t *testing.T) {
	keys := &fakeAIKeyProvider{err: errors.New("sealer unavailable")}
	store, fake, reconciler := newAIEnvReconciler(
		t, domain.WorkspaceKindPersonal, keys, "http://10.70.0.10:8090/ai/v1", "gpt-platform-default",
	)
	env := reconciledAIEnv(t, store, fake, reconciler)
	if len(env) != 0 {
		t.Fatalf("env after EnsureDefault failure = %v, want none", env)
	}
	if fake.Creates != 1 {
		t.Fatalf("creates = %d, want the workspace to start anyway", fake.Creates)
	}
	if keys.calls != 1 {
		t.Fatalf("EnsureDefault calls = %d, want 1", keys.calls)
	}
}

func TestAIEnvOmitsModelWhenDefaultModelEmpty(t *testing.T) {
	keys := &fakeAIKeyProvider{token: "dwk_plaintext_token"}
	store, fake, reconciler := newAIEnvReconciler(
		t, domain.WorkspaceKindPersonal, keys, "http://10.70.0.10:8090/ai/v1", "",
	)
	env := reconciledAIEnv(t, store, fake, reconciler)
	if _, ok := env["DEOS_AI_MODEL"]; ok {
		t.Fatalf("DEOS_AI_MODEL = %q, want it absent", env["DEOS_AI_MODEL"])
	}
	if env["DEOS_AI_BASE_URL"] != "http://10.70.0.10:8090/ai/v1" || env["DEOS_AI_API_KEY"] != "dwk_plaintext_token" {
		t.Fatalf("env = %v, want base URL and token only", env)
	}
}

type pendingWorkloadCreate struct {
	nodeagent.Runtime
	entered chan struct{}
	release chan struct{}
}

func (r *pendingWorkloadCreate) CreateWorkload(ctx context.Context, spec nodeagent.WorkloadSpec) (nodeagent.WorkloadView, error) {
	close(r.entered)
	select {
	case <-r.release:
	case <-ctx.Done():
		return nodeagent.WorkloadView{}, ctx.Err()
	}
	return r.Runtime.CreateWorkload(ctx, spec)
}

// stopFakeWorkload models a workspace that is not running, so the reconciler is
// allowed to recreate it for an environment change.
func stopFakeWorkload(t *testing.T, fake *nodeagent.FakeRuntime, workloadID, orgID string) {
	t.Helper()
	view, err := fake.GetWorkload(context.Background(), workloadID, orgID)
	if err != nil {
		t.Fatalf("get workload: %v", err)
	}
	view.Status, view.Desired, view.Ready = "stopped", "stopped", false
	fake.Workloads[workloadID] = view
}

func TestReconcileRotatesWorkspaceAIEnvWhileStopped(t *testing.T) {
	keys := &fakeAIKeyProvider{token: "dwk_old_token"}
	store, fake, reconciler := newAIEnvReconciler(
		t, domain.WorkspaceKindPersonal, keys, "http://10.70.0.10:8090/ai/v1", "gpt-platform-default",
	)
	env := reconciledAIEnv(t, store, fake, reconciler)
	if env["DEOS_AI_API_KEY"] != "dwk_old_token" {
		t.Fatalf("initial token = %q, want the old token", env["DEOS_AI_API_KEY"])
	}
	stopFakeWorkload(t, fake, store.item.WorkloadID, store.item.OrgID)

	// The provider now returns the rotated plaintext for the same default key.
	keys.token = "dwk_new_token"
	fake.Deletes, fake.Creates, fake.Starts = 0, 0, 0

	env = reconciledAIEnv(t, store, fake, reconciler)
	if fake.Deletes != 1 || fake.Creates != 1 || fake.Starts != 0 {
		t.Fatalf("deletes=%d creates=%d starts=%d, want 1/1/0", fake.Deletes, fake.Creates, fake.Starts)
	}
	if env["DEOS_AI_API_KEY"] != "dwk_new_token" {
		t.Fatalf("rotated env token = %q, want the new token", env["DEOS_AI_API_KEY"])
	}
}

func TestReconcileInjectsAIEnvIntoExistingStoppedWorkload(t *testing.T) {
	keys := &fakeAIKeyProvider{token: "dwk_plaintext_token"}
	store, fake, reconciler := newAIEnvReconciler(
		t, domain.WorkspaceKindPersonal, keys, "", "",
	)
	if env := reconciledAIEnv(t, store, fake, reconciler); len(env) != 0 {
		t.Fatalf("initial env = %v, want none without AI configuration", env)
	}
	stopFakeWorkload(t, fake, store.item.WorkloadID, store.item.OrgID)

	reconciler.AIProxyURL = "http://10.70.0.10:8090/ai/v1"
	reconciler.AIDefaultModel = "gpt-platform-default"
	fake.Deletes, fake.Creates, fake.Starts = 0, 0, 0

	env := reconciledAIEnv(t, store, fake, reconciler)
	if fake.Deletes != 1 || fake.Creates != 1 || fake.Starts != 0 {
		t.Fatalf("deletes=%d creates=%d starts=%d, want 1/1/0", fake.Deletes, fake.Creates, fake.Starts)
	}
	want := map[string]string{
		"DEOS_AI_BASE_URL": "http://10.70.0.10:8090/ai/v1",
		"DEOS_AI_API_KEY":  "dwk_plaintext_token",
		"DEOS_AI_MODEL":    "gpt-platform-default",
	}
	if len(env) != len(want) {
		t.Fatalf("env = %v, want %v", env, want)
	}
	for key, value := range want {
		if env[key] != value {
			t.Fatalf("env[%q] = %q, want %q", key, env[key], value)
		}
	}
}

func TestReconcileRemovesAIEnvFromExistingStoppedWorkload(t *testing.T) {
	keys := &fakeAIKeyProvider{token: "dwk_plaintext_token"}
	store, fake, reconciler := newAIEnvReconciler(
		t, domain.WorkspaceKindPersonal, keys, "http://10.70.0.10:8090/ai/v1", "gpt-platform-default",
	)
	if env := reconciledAIEnv(t, store, fake, reconciler); env["DEOS_AI_API_KEY"] == "" {
		t.Fatalf("initial env = %v, want the AI token", env)
	}
	stopFakeWorkload(t, fake, store.item.WorkloadID, store.item.OrgID)

	reconciler.AIKeys = nil
	fake.Deletes, fake.Creates, fake.Starts = 0, 0, 0

	env := reconciledAIEnv(t, store, fake, reconciler)
	if fake.Deletes != 1 || fake.Creates != 1 || fake.Starts != 0 {
		t.Fatalf("deletes=%d creates=%d starts=%d, want 1/1/0", fake.Deletes, fake.Creates, fake.Starts)
	}
	if len(env) != 0 {
		t.Fatalf("env after disabling AI = %v, want none", env)
	}
}

func TestReconcileKeepsAIEnvWhileWorkloadRuns(t *testing.T) {
	keys := &fakeAIKeyProvider{token: "dwk_old_token"}
	store, fake, reconciler := newAIEnvReconciler(
		t, domain.WorkspaceKindPersonal, keys, "http://10.70.0.10:8090/ai/v1", "gpt-platform-default",
	)
	if env := reconciledAIEnv(t, store, fake, reconciler); env["DEOS_AI_API_KEY"] != "dwk_old_token" {
		t.Fatalf("initial token = %q", env["DEOS_AI_API_KEY"])
	}

	keys.token = "dwk_new_token"
	var logs bytes.Buffer
	reconciler.Logger = slog.New(slog.NewTextHandler(&logs, nil))
	fake.Deletes, fake.Creates, fake.Starts = 0, 0, 0

	env := reconciledAIEnv(t, store, fake, reconciler)
	if fake.Deletes != 0 || fake.Creates != 0 || fake.Starts != 0 {
		t.Fatalf("live workload was recreated: deletes=%d creates=%d starts=%d", fake.Deletes, fake.Creates, fake.Starts)
	}
	if env["DEOS_AI_API_KEY"] != "dwk_old_token" {
		t.Fatalf("running workload env token = %q, want the old token", env["DEOS_AI_API_KEY"])
	}
	if !strings.Contains(logs.String(), "applies after the workspace stops") {
		t.Fatalf("missing deferred AI environment log line: %s", logs.String())
	}
}
