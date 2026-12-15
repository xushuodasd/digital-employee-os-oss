package runtime

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/deos/node-agent/internal/containerruntime"
)

const (
	testBrowserUUID       = "123e4567-e89b-42d3-a456-426614174000"
	testLegacyBrowserUUID = "123e4567-e89b-42d3-a456-426614174001"
)

func TestIsolatedBrowserRequiresOnePinnedDestinationAndNoHostMounts(t *testing.T) {
	testCases := map[string]func(*Spec){
		"known browser":         nil,
		"missing flag":          func(spec *Spec) { spec.Container.BrowserSnapshot = false },
		"unknown profile":       func(spec *Spec) { spec.Container.SecurityProfile = "custom-browser" },
		"root":                  func(spec *Spec) { spec.Container.User = "0:0" },
		"shell override":        func(spec *Spec) { spec.Command = []string{"sh"} },
		"different peer":        func(spec *Spec) { spec.Env["QY_BROWSER_IP"] = "10.70.0.6" },
		"inherited environment": func(spec *Spec) { spec.Env["EXTRA"] = "unexpected" },
		"different port":        func(spec *Spec) { spec.Container.NetworkPolicy.Egress[0].Ports = []int{444} },
		"wide prefix":           func(spec *Spec) { spec.Container.NetworkPolicy.Egress[0].CIDR = "10.70.0.0/24" },
		"host mount":            func(spec *Spec) { spec.Container.Mounts = []ContainerMount{{Source: "/host", Target: "/data"}} },
		"retry on failure":      func(spec *Spec) { spec.RestartPolicy = RestartOnFailure },
	}
	for name, mutate := range testCases {
		t.Run(name, func(t *testing.T) {
			spec := Spec{
				ID: browserSnapshotIDPrefix + testBrowserUUID, OrgID: "org-a", AppID: "qiyao-browser-snapshot",
				Command:       []string{"node", "/opt/qiyao-browser/snapshot.mjs"},
				Env:           map[string]string{"QY_BROWSER_URL": "https://fixture.example.test/", "QY_BROWSER_IP": "10.70.0.5"},
				MemoryLimitMB: 256, CPUQuotaMillis: 500, RestartPolicy: RestartNever,
				Container: &ContainerSpec{
					Image: "qiyao/browser:test", User: "65532:65532", ReadOnlyRootfs: true, BrowserSnapshot: true,
					Tmpfs:         []string{"/tmp:rw,nosuid,nodev,noexec,size=64m,mode=1777"},
					NetworkPolicy: &NetworkPolicy{Mode: "isolated", Egress: []EgressRule{{CIDR: "10.70.0.5/32", Protocol: "tcp", Ports: []int{443}}}},
				},
			}
			if mutate != nil {
				mutate(&spec)
				spec = (&Manager{}).normalizeSpec(spec)
				if err := validateCreateSpec(spec, nil); !errors.Is(err, ErrInvalid) {
					t.Fatalf("invalid browser profile accepted: %v", err)
				}
			} else if err := validateCreateSpec((&Manager{}).normalizeSpec(spec), nil); err != nil {
				t.Fatalf("safe browser profile rejected: %v", err)
			}
		})
	}
}

// TestBrowserSnapshotClassificationRequiresFlagAndExactGeneratedIdentity pins
// the two independent guards: only the explicit flag makes a workload
// disposable, and cleanup only accepts the exact generated identifier.
func TestBrowserSnapshotClassificationRequiresFlagAndExactGeneratedIdentity(t *testing.T) {
	regular := containerSpec("org-a", RestartNever)
	regular.ID = browserSnapshotIDPrefix + testBrowserUUID
	regular.AppID = browserSnapshotAppID
	if isBrowserSnapshotSpec(regular) {
		t.Fatal("regular workload classified as disposable from its app ID or ID prefix")
	}
	if isManagedBrowserSnapshot(regular) {
		t.Fatal("regular workload is a cleanup target without the explicit flag")
	}

	exact := func() Spec {
		return testBrowserSnapshotSpec(browserSnapshotIDPrefix + testBrowserUUID)
	}
	if spec := exact(); !isManagedBrowserSnapshot(spec) {
		t.Fatalf("generated browser identity was not recognized: %+v", spec)
	}
	mutations := map[string]func(*Spec){
		"prefix only":      func(spec *Spec) { spec.ID = browserSnapshotIDPrefix },
		"not a UUID":       func(spec *Spec) { spec.ID = browserSnapshotIDPrefix + "legacy" },
		"uppercase UUID":   func(spec *Spec) { spec.ID = browserSnapshotIDPrefix + "123E4567-E89B-42D3-A456-426614174000" },
		"extra suffix":     func(spec *Spec) { spec.ID += "0" },
		"missing flag":     func(spec *Spec) { spec.Container.BrowserSnapshot = false },
		"different app ID": func(spec *Spec) { spec.AppID = "legacy-browser" },
		"missing org":      func(spec *Spec) { spec.OrgID = "  " },
	}
	for name, mutate := range mutations {
		spec := exact()
		mutate(&spec)
		if isManagedBrowserSnapshot(spec) {
			t.Fatalf("%s must not be a managed cleanup target: %+v", name, spec)
		}
	}
}

func testBrowserSnapshotSpec(id string) Spec {
	return Spec{
		ID: id, OrgID: "org-a", AppID: browserSnapshotAppID,
		Command:       []string{"node", "/opt/qiyao-browser/snapshot.mjs"},
		Env:           map[string]string{"QY_BROWSER_URL": "https://fixture.example.test/", "QY_BROWSER_IP": "10.70.0.5"},
		MemoryLimitMB: 256, CPUQuotaMillis: 500, RestartPolicy: RestartNever,
		Labels: map[string]string{"deos.workspaceId": "ws-a", "deos.ownerId": "owner-a", "deos.runId": "run-a"},
		Container: &ContainerSpec{
			Image: "qiyao/browser:test", User: "65532:65532", ReadOnlyRootfs: true, BrowserSnapshot: true,
			Tmpfs:         []string{"/tmp:rw,nosuid,nodev,noexec,size=64m,mode=1777"},
			NetworkPolicy: &NetworkPolicy{Mode: "isolated", Egress: []EgressRule{{CIDR: "10.70.0.5/32", Protocol: "tcp", Ports: []int{443}}}},
		},
	}
}

// TestBrowserSnapshotWorkloadsAreNeverPersisted covers the node restart path:
// a disposable capture is a live request, not desired state.
func TestBrowserSnapshotWorkloadsAreNeverPersisted(t *testing.T) {
	backend := newFakeContainerRuntime()
	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.Networks = &fakeNetworkManager{}
	})
	manager.mu.Lock()
	manager.browserSeccomp = "/var/lib/deos/browser-seccomp-v1.65.1.json"
	manager.mu.Unlock()

	ordinary, err := manager.Create(containerSpec("org-a", RestartNever))
	if err != nil {
		t.Fatalf("create ordinary workload: %v", err)
	}
	browser, err := manager.Create(testBrowserSnapshotSpec(browserSnapshotIDPrefix + testBrowserUUID))
	if err != nil {
		t.Fatalf("create browser snapshot: %v", err)
	}

	data, err := os.ReadFile(manager.statePath)
	if err != nil {
		t.Fatalf("read state: %v", err)
	}
	var state persistedState
	if err := json.Unmarshal(data, &state); err != nil {
		t.Fatalf("parse state: %v", err)
	}
	if len(state.Workloads) != 1 || state.Workloads[0].Spec.ID != ordinary.Spec.ID {
		t.Fatalf("browser snapshot leaked into persisted state: %+v", state.Workloads)
	}
	if strings.Contains(string(data), browser.Spec.ID) {
		t.Fatalf("state file contains disposable browser workload %s", browser.Spec.ID)
	}
	if _, err := manager.Get(browser.Spec.ID, browser.Spec.OrgID); err != nil {
		t.Fatalf("persistence filter must not remove the live workload: %v", err)
	}
}

// TestRestoreIgnoresLegacyBrowserSnapshotsAndPreservesOtherWorkloads covers
// state files written by releases that persisted browser captures. A missing
// seccomp profile must not fail the whole restore, the stale request must not
// restart, and cleanup must stay scoped to the exact managed workload.
func TestRestoreIgnoresLegacyBrowserSnapshotsAndPreservesOtherWorkloads(t *testing.T) {
	dir := t.TempDir()
	backend := newFakeContainerRuntime()

	legacy := testBrowserSnapshotSpec(browserSnapshotIDPrefix + testLegacyBrowserUUID)
	// A browser-shaped identifier that is not the exact generated UUID identity
	// must never become a cleanup target, even with the explicit flag.
	notExact := testBrowserSnapshotSpec(browserSnapshotIDPrefix + "legacy")
	bystander := "deos-qy-browser-bystander"
	unmanaged := testBrowserSnapshotSpec("browser-unmanaged")
	unmanaged.AppID = "legacy-browser"
	personal := containerSpec("org-b", RestartNever)
	personal.ID = "workspace-personal"

	for _, name := range []string{containerName(legacy.ID), containerName(notExact.ID), bystander, containerName(unmanaged.ID)} {
		if _, err := backend.Start(context.Background(), containerruntime.Spec{Name: name}); err != nil {
			t.Fatalf("seed container %s: %v", name, err)
		}
	}
	stateData, err := json.Marshal(persistedState{
		Version: stateVersion,
		Workloads: []persistedWorkload{
			{Spec: legacy, Desired: DesiredRunning},
			{Spec: notExact, Desired: DesiredRunning},
			{Spec: unmanaged, Desired: DesiredRunning},
			{Spec: personal, Desired: DesiredRunning},
		},
	})
	if err != nil {
		t.Fatalf("marshal state: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "node-state.json"), stateData, 0o600); err != nil {
		t.Fatalf("write state: %v", err)
	}

	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.StateDir = dir
		opts.ContainerPollInterval = time.Hour
		opts.Networks = &fakeNetworkManager{}
	})
	// Simulate the opt-in hardened seccomp file having disappeared between runs.
	manager.mu.Lock()
	manager.browserSeccomp = ""
	manager.mu.Unlock()
	startsBefore := backend.startCount()

	started, err := manager.Restore()
	if err != nil {
		t.Fatalf("legacy browser snapshot poisoned restore: %v", err)
	}
	if started != 1 || backend.startCount() != startsBefore+1 {
		t.Fatalf("expected only the personal workload to start: started=%d starts=%d->%d",
			started, startsBefore, backend.startCount())
	}
	for _, id := range []string{legacy.ID, notExact.ID, unmanaged.ID} {
		if _, err := manager.Get(id, "org-a"); !errors.Is(err, ErrNotFound) {
			t.Fatalf("legacy browser workload %s was restored: %v", id, err)
		}
	}

	states := backend.snapshot()
	if _, ok := states[containerName(legacy.ID)]; ok {
		t.Fatalf("exact legacy browser container %s was not cleaned up", containerName(legacy.ID))
	}
	if !states[bystander].Running {
		t.Fatalf("cleanup scanned the browser name prefix and removed %s", bystander)
	}
	if !states[containerName(notExact.ID)].Running {
		t.Fatalf("cleanup touched a non-canonical browser identity %s", notExact.ID)
	}
	if !states[containerName(unmanaged.ID)].Running {
		t.Fatalf("cleanup touched a browser-shaped but unmanaged workload %s", unmanaged.ID)
	}
	if !states[containerName(personal.ID)].Running {
		t.Fatalf("personal workload was not restored: %+v", states)
	}

	persisted, err := os.ReadFile(filepath.Join(dir, "node-state.json"))
	if err != nil {
		t.Fatalf("read rewritten state: %v", err)
	}
	if strings.Contains(string(persisted), legacy.ID) || strings.Contains(string(persisted), notExact.ID) ||
		strings.Contains(string(persisted), unmanaged.ID) {
		t.Fatalf("legacy browser entries remain persisted: %s", persisted)
	}
	if !strings.Contains(string(persisted), personal.ID) {
		t.Fatalf("normal workload persistence was lost: %s", persisted)
	}
}

func seedFakeContainer(t *testing.T, backend *fakeContainerRuntime, name, id string, labels map[string]string, running bool) {
	t.Helper()
	status := "Exited (0)"
	if running {
		status = "Up"
	}
	backend.mu.Lock()
	backend.states[name] = containerruntime.State{
		Name: name, ID: id, Status: status, Running: running, Labels: labels,
	}
	backend.mu.Unlock()
}

// TestRestoreCleansOrphanBrowserSnapshotsWithoutPersistedState covers the
// confirmed daemon-crash leak: browser captures are absent from node-state.json,
// so Restore previously returned before touching a running or dead container
// and its isolated CNI allocation. Only the exact canonical name plus the
// reserved ownership label with the same workload ID may be removed.
func TestRestoreCleansOrphanBrowserSnapshotsWithoutPersistedState(t *testing.T) {
	backend := newFakeContainerRuntime()
	networks := &fakeNetworkManager{}

	runningID := browserSnapshotIDPrefix + testBrowserUUID
	runningName := containerName(runningID)
	runningContainerID := strings.Repeat("a", 64)
	seedFakeContainer(t, backend, runningName, runningContainerID,
		map[string]string{containerruntime.BrowserSnapshotOwnerLabel: runningID}, true)

	deadID := browserSnapshotIDPrefix + testLegacyBrowserUUID
	deadName := containerName(deadID)
	deadContainerID := strings.Repeat("b", 64)
	seedFakeContainer(t, backend, deadName, deadContainerID,
		map[string]string{containerruntime.BrowserSnapshotOwnerLabel: deadID}, false)

	// Canonical name without the reserved marker must never be touched.
	missingID := browserSnapshotIDPrefix + "123e4567-e89b-42d3-a456-426614174002"
	missingName := containerName(missingID)
	seedFakeContainer(t, backend, missingName, strings.Repeat("c", 64), nil, true)

	// A marker that names a different workload is not an ownership match.
	wrongID := browserSnapshotIDPrefix + "123e4567-e89b-42d3-a456-426614174003"
	wrongName := containerName(wrongID)
	seedFakeContainer(t, backend, wrongName, strings.Repeat("d", 64),
		map[string]string{containerruntime.BrowserSnapshotOwnerLabel: runningID}, true)

	// Same prefix but not a complete canonical UUID.
	prefixName := "deos-qy-browser-legacy"
	seedFakeContainer(t, backend, prefixName, strings.Repeat("e", 64),
		map[string]string{containerruntime.BrowserSnapshotOwnerLabel: prefixName}, true)

	// An ordinary account workload with no browser marker.
	personal := containerSpec("org-b", RestartNever)
	personal.ID = "workspace-personal"
	personalName := containerName(personal.ID)
	seedFakeContainer(t, backend, personalName, strings.Repeat("f", 64), nil, true)

	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.ContainerPollInterval = time.Hour
		opts.Networks = networks
	})
	started, err := manager.Restore()
	if err != nil {
		t.Fatalf("restore without persisted state: %v", err)
	}
	if started != 0 {
		t.Fatalf("orphan cleanup started %d workloads, want 0", started)
	}

	states := backend.snapshot()
	for _, removed := range []string{runningName, deadName} {
		if _, ok := states[removed]; ok {
			t.Fatalf("orphan browser container %s was not removed", removed)
		}
	}
	for _, untouched := range []string{missingName, wrongName, prefixName, personalName} {
		if !states[untouched].Running {
			t.Fatalf("cleanup touched a non-matching container %s: %+v", untouched, states[untouched])
		}
	}

	networks.mu.Lock()
	released := append([]string(nil), networks.released...)
	networks.mu.Unlock()
	if len(released) != 2 {
		t.Fatalf("released allocations = %v, want only the two confirmed orphans", released)
	}
	allowed := map[string]bool{runningID: true, deadID: true}
	for _, id := range released {
		if !allowed[id] {
			t.Fatalf("released unexpected allocation %q: %v", id, released)
		}
	}
}

// TestRestoreDoesNotReleaseOrphanNetworkWithoutConfirmedStop pins the safety
// rule that the isolated CNI allocation is only released after the matched
// container is confirmed gone.
func TestRestoreDoesNotReleaseOrphanNetworkWithoutConfirmedStop(t *testing.T) {
	backend := newFakeContainerRuntime()
	networks := &fakeNetworkManager{}
	id := browserSnapshotIDPrefix + testBrowserUUID
	name := containerName(id)
	seedFakeContainer(t, backend, name, strings.Repeat("a", 64),
		map[string]string{containerruntime.BrowserSnapshotOwnerLabel: id}, true)
	backend.mu.Lock()
	backend.stopErr = errors.New("stop failed")
	backend.removeErr = errors.New("remove failed")
	backend.keepOnStop = true
	backend.mu.Unlock()

	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.ContainerPollInterval = time.Hour
		opts.Networks = networks
	})
	started, err := manager.Restore()
	if err != nil || started != 0 {
		t.Fatalf("restore started=%d err=%v", started, err)
	}
	if _, ok := backend.snapshot()[name]; !ok {
		t.Fatalf("matched orphan %s was removed despite an unconfirmed stop", name)
	}
	networks.mu.Lock()
	released := append([]string(nil), networks.released...)
	networks.mu.Unlock()
	if len(released) != 0 {
		t.Fatalf("network released before a confirmed stop: %v", released)
	}
}

// TestRestoreRetainsVerifiedOrphanNetworksForUnresolvedStop reproduces the
// reconciliation leak: a verified managed browser could not be stopped, yet the
// normal restore reconciliation previously received only ordinary workload IDs
// and released the remaining capture's isolated CNI allocation. Verified,
// unresolved identities (including persisted legacy captures) must stay in the
// live set with their exact existing allocation. Unlabeled prefix matches are
// never retained.
func TestRestoreRetainsVerifiedOrphanNetworksForUnresolvedStop(t *testing.T) {
	dir := t.TempDir()
	backend := newFakeContainerRuntime()
	networks := &fakeNetworkManager{allocations: map[string]NetworkAllocation{}}

	orphanID := browserSnapshotIDPrefix + testBrowserUUID
	orphanName := containerName(orphanID)
	seedFakeContainer(t, backend, orphanName, strings.Repeat("a", 64),
		map[string]string{containerruntime.BrowserSnapshotOwnerLabel: orphanID}, true)

	// A legacy persisted capture with a complete managed identity. Older
	// releases may not have written the ownership label, so verification comes
	// from the exact persisted identity plus the exact container name.
	legacyID := browserSnapshotIDPrefix + testLegacyBrowserUUID
	legacyName := containerName(legacyID)
	seedFakeContainer(t, backend, legacyName, strings.Repeat("b", 64), nil, true)

	// A canonical-looking name without the reserved marker is unowned. It must
	// not be retained by a prefix or wildcard rule.
	unownedID := browserSnapshotIDPrefix + "123e4567-e89b-42d3-a456-426614174002"
	unownedName := containerName(unownedID)
	seedFakeContainer(t, backend, unownedName, strings.Repeat("c", 64), nil, true)

	backend.mu.Lock()
	backend.stopErr = errors.New("stop failed")
	backend.removeErr = errors.New("remove failed")
	backend.keepOnStop = true
	backend.mu.Unlock()

	networks.mu.Lock()
	networks.allocations[orphanID] = NetworkAllocation{
		WorkloadID: orphanID, Key: "cni-key-orphan", Network: "deos-ws-orphan",
		Bridge: "deoswsorphan", Subnet: "10.89.4.0/30", Gateway: "10.89.4.1",
	}
	networks.allocations[legacyID] = NetworkAllocation{
		WorkloadID: legacyID, Key: "cni-key-legacy", Network: "deos-ws-legacy",
		Bridge: "deoswslegacy", Subnet: "10.89.8.0/30", Gateway: "10.89.8.1",
	}
	networks.allocations[unownedID] = NetworkAllocation{
		WorkloadID: unownedID, Key: "cni-key-unowned", Network: "deos-ws-unowned",
		Bridge: "deoswsunowned", Subnet: "10.89.12.0/30", Gateway: "10.89.12.1",
	}
	networks.mu.Unlock()

	// A persisted ordinary running workspace and a dormant one make Restore
	// execute validation, startup and the final reconciliation while the owned
	// browser capture remains unresolved.
	active := containerSpec("org-a", RestartNever)
	active.ID = "workspace-active"
	dormant := containerSpec("org-a", RestartNever)
	dormant.ID = "workspace-dormant"
	legacy := testBrowserSnapshotSpec(legacyID)
	stateData, err := json.Marshal(persistedState{
		Version: stateVersion,
		Workloads: []persistedWorkload{
			{Spec: active, Desired: DesiredRunning},
			{Spec: dormant, Desired: DesiredStopped},
			{Spec: legacy, Desired: DesiredRunning},
		},
	})
	if err != nil {
		t.Fatalf("marshal state: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "node-state.json"), stateData, 0o600); err != nil {
		t.Fatalf("write state: %v", err)
	}

	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.StateDir = dir
		opts.ContainerPollInterval = time.Hour
		opts.Networks = networks
	})
	started, err := manager.Restore()
	if err != nil {
		t.Fatalf("unresolved browser stop failed the ordinary restore: %v", err)
	}
	if started != 1 {
		t.Fatalf("ordinary restore started %d workloads, want 1", started)
	}
	for _, id := range []string{active.ID, dormant.ID} {
		if _, err := manager.Get(id, "org-a"); err != nil {
			t.Fatalf("ordinary workspace %s was not preserved: %v", id, err)
		}
	}

	states := backend.snapshot()
	for _, retained := range []string{orphanName, legacyName} {
		if !states[retained].Running {
			t.Fatalf("verified managed capture %s was removed despite an unresolved stop", retained)
		}
	}

	networks.mu.Lock()
	orphanAllocation, orphanKept := networks.allocations[orphanID]
	legacyAllocation, legacyKept := networks.allocations[legacyID]
	_, unownedKept := networks.allocations[unownedID]
	if len(networks.liveSets) == 0 {
		networks.mu.Unlock()
		t.Fatal("restore did not reconcile workspace networks")
	}
	live := networks.liveSets[len(networks.liveSets)-1]
	networks.mu.Unlock()

	if !orphanKept || orphanAllocation.Key != "cni-key-orphan" {
		t.Fatalf("unresolved orphan lost its exact CNI allocation: kept=%v allocation=%+v",
			orphanKept, orphanAllocation)
	}
	if !legacyKept || legacyAllocation.Key != "cni-key-legacy" {
		t.Fatalf("unresolved legacy capture lost its exact CNI allocation: kept=%v allocation=%+v",
			legacyKept, legacyAllocation)
	}
	if unownedKept {
		t.Fatalf("unowned canonical-looking allocation was retained: %v", networks.allocations)
	}
	for _, expected := range []string{orphanID, legacyID, active.ID, dormant.ID} {
		if _, ok := live[expected]; !ok {
			t.Fatalf("verified live identity %q missing from reconciliation set: %v", expected, live)
		}
	}
	if _, ok := live[unownedID]; ok {
		t.Fatalf("unowned prefix match appeared in reconciliation set: %v", live)
	}
}

// TestRestoreDefersNetworkReconcileWhenContainerListFails reproduces the
// destructive-pruning risk: the orphan scan cannot inventory containers at all,
// so a still-running browser may own its isolated CNI allocation while being
// absent from every identity Restore can observe. Ordinary workspaces must
// still be preserved, but generic reconciliation must be deferred for this pass
// instead of guessing ownership from the browser prefix.
func TestRestoreDefersNetworkReconcileWhenContainerListFails(t *testing.T) {
	testRestoreDefersReconcileOnInventoryFailure(t, func(backend *fakeContainerRuntime) {
		backend.mu.Lock()
		backend.listErr = errors.New("container inventory unavailable")
		backend.mu.Unlock()
	})
}

// TestRestoreDefersNetworkReconcileWhenBrowserInspectFails is the companion
// case: the listing succeeds, but inspecting a canonically named candidate
// fails, so its ownership and liveness cannot be established. Releasing any
// allocation outside the incomplete live set could isolate-kill that capture.
func TestRestoreDefersNetworkReconcileWhenBrowserInspectFails(t *testing.T) {
	testRestoreDefersReconcileOnInventoryFailure(t, func(backend *fakeContainerRuntime) {
		backend.mu.Lock()
		backend.inspectErr = errors.New("container inspect unavailable")
		backend.mu.Unlock()
	})
}

func testRestoreDefersReconcileOnInventoryFailure(t *testing.T, configure func(*fakeContainerRuntime)) {
	t.Helper()
	dir := t.TempDir()
	backend := newFakeContainerRuntime()
	networks := &fakeNetworkManager{allocations: map[string]NetworkAllocation{}}

	// The capture is actually running and has a real isolated CNI allocation.
	browserID := browserSnapshotIDPrefix + testBrowserUUID
	browserName := containerName(browserID)
	seedFakeContainer(t, backend, browserName, strings.Repeat("a", 64),
		map[string]string{containerruntime.BrowserSnapshotOwnerLabel: browserID}, true)
	networks.mu.Lock()
	networks.allocations[browserID] = NetworkAllocation{
		WorkloadID: browserID, Key: "cni-key-live", Network: "deos-ws-live",
		Bridge: "deoswslive", Subnet: "10.89.16.0/30", Gateway: "10.89.16.1",
	}
	networks.mu.Unlock()

	// A dormant ordinary row forces Restore through validation and the network
	// reconciliation path while the browser inventory is incomplete.
	dormant := containerSpec("org-a", RestartNever)
	dormant.ID = "workspace-dormant"
	stateData, err := json.Marshal(persistedState{
		Version: stateVersion,
		Workloads: []persistedWorkload{
			{Spec: dormant, Desired: DesiredStopped},
		},
	})
	if err != nil {
		t.Fatalf("marshal state: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "node-state.json"), stateData, 0o600); err != nil {
		t.Fatalf("write state: %v", err)
	}

	configure(backend)
	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.StateDir = dir
		opts.ContainerPollInterval = time.Hour
		opts.Networks = networks
	})
	started, err := manager.Restore()
	if err != nil {
		t.Fatalf("incomplete browser inventory failed restore: %v", err)
	}
	if started != 0 {
		t.Fatalf("restore started %d workloads, want 0", started)
	}
	if _, err := manager.Get(dormant.ID, "org-a"); err != nil {
		t.Fatalf("ordinary dormant workspace was not preserved: %v", err)
	}
	if !backend.snapshot()[browserName].Running {
		t.Fatalf("running browser capture %s was modified during an incomplete inventory", browserName)
	}

	networks.mu.Lock()
	allocation, kept := networks.allocations[browserID]
	liveSets := len(networks.liveSets)
	released := append([]string(nil), networks.released...)
	networks.mu.Unlock()
	if !kept || allocation.Key != "cni-key-live" {
		t.Fatalf("running browser lost its exact CNI allocation: kept=%v allocation=%+v",
			kept, allocation)
	}
	if liveSets != 0 {
		t.Fatalf("destructive network reconciliation ran with an incomplete inventory: %d calls", liveSets)
	}
	if len(released) != 0 {
		t.Fatalf("network released during an incomplete inventory: %v", released)
	}
}

// TestContainerStillPresentUsesShortAndFullIDs pins the second-inventory
// comparison used before releasing a CNI allocation. A runtime may abbreviate
// IDs, and treating an abbreviated match as absence would release a network
// still owned by a live container.
func TestContainerStillPresentUsesShortAndFullIDs(t *testing.T) {
	fullID := strings.Repeat("a", 64)
	shortID := fullID[:12]
	cases := []struct {
		name      string
		current   containerruntime.State
		inspected containerruntime.State
		want      bool
	}{
		{
			name:      "short id from inventory",
			current:   containerruntime.State{Name: "other-name", ID: shortID},
			inspected: containerruntime.State{Name: "deos-ws", ID: fullID},
			want:      true,
		},
		{
			name:      "full id from inventory",
			current:   containerruntime.State{Name: "other-name", ID: fullID},
			inspected: containerruntime.State{Name: "deos-ws", ID: shortID},
			want:      true,
		},
		{
			name:      "same name",
			current:   containerruntime.State{Name: "deos-ws", ID: strings.Repeat("b", 64)},
			inspected: containerruntime.State{Name: "deos-ws", ID: fullID},
			want:      true,
		},
		{
			name:      "different container",
			current:   containerruntime.State{Name: "deos-other", ID: strings.Repeat("b", 64)},
			inspected: containerruntime.State{Name: "deos-ws", ID: fullID},
			want:      false,
		},
		{
			name:      "missing ids",
			current:   containerruntime.State{Name: "deos-other"},
			inspected: containerruntime.State{Name: "deos-ws"},
			want:      false,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := containerStillPresent([]containerruntime.State{tc.current}, tc.inspected); got != tc.want {
				t.Fatalf("containerStillPresent = %v, want %v", got, tc.want)
			}
		})
	}
}

// TestRestoreDoesNotReleaseLegacyBrowserNetworkWhileContainerRemains pins the
// release ordering for persisted legacy captures: even when stop reports
// success, the CNI allocation is held until a second inventory proves the exact
// container is gone.
func TestRestoreDoesNotReleaseLegacyBrowserNetworkWhileContainerRemains(t *testing.T) {
	dir := t.TempDir()
	backend := newFakeContainerRuntime()
	networks := &fakeNetworkManager{allocations: map[string]NetworkAllocation{}}

	legacyID := browserSnapshotIDPrefix + testLegacyBrowserUUID
	legacyName := containerName(legacyID)
	seedFakeContainer(t, backend, legacyName, strings.Repeat("a", 64), nil, true)
	backend.mu.Lock()
	backend.keepOnStop = true
	backend.mu.Unlock()

	networks.mu.Lock()
	networks.allocations[legacyID] = NetworkAllocation{
		WorkloadID: legacyID, Key: "cni-key-legacy", Network: "deos-ws-legacy",
		Bridge: "deoswslegacy", Subnet: "10.89.20.0/30", Gateway: "10.89.20.1",
	}
	networks.mu.Unlock()

	dormant := containerSpec("org-a", RestartNever)
	dormant.ID = "workspace-dormant"
	legacy := testBrowserSnapshotSpec(legacyID)
	stateData, err := json.Marshal(persistedState{
		Version: stateVersion,
		Workloads: []persistedWorkload{
			{Spec: dormant, Desired: DesiredStopped},
			{Spec: legacy, Desired: DesiredRunning},
		},
	})
	if err != nil {
		t.Fatalf("marshal state: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "node-state.json"), stateData, 0o600); err != nil {
		t.Fatalf("write state: %v", err)
	}

	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.StateDir = dir
		opts.ContainerPollInterval = time.Hour
		opts.Networks = networks
	})
	started, err := manager.Restore()
	if err != nil || started != 0 {
		t.Fatalf("restore started=%d err=%v", started, err)
	}
	if _, ok := backend.snapshot()[legacyName]; !ok {
		t.Fatalf("legacy capture %s disappeared despite a successful stop", legacyName)
	}

	networks.mu.Lock()
	allocation, kept := networks.allocations[legacyID]
	released := append([]string(nil), networks.released...)
	networks.mu.Unlock()
	if !kept || allocation.Key != "cni-key-legacy" {
		t.Fatalf("legacy capture lost its allocation while still present: kept=%v allocation=%+v",
			kept, allocation)
	}
	if len(released) != 0 {
		t.Fatalf("legacy network released while its container remains: %v", released)
	}
}

// TestBrowserSnapshotCreateUsesReservedOwnerLabel verifies the marker is only
// attached to a validation-eligible, exactly canonical capture and never to an
// ordinary workload or user-provided labels.
func TestBrowserSnapshotCreateUsesReservedOwnerLabel(t *testing.T) {
	backend := newFakeContainerRuntime()
	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.Networks = &fakeNetworkManager{}
	})
	manager.mu.Lock()
	manager.browserSeccomp = "/var/lib/deos/browser-seccomp-v1.65.1.json"
	manager.mu.Unlock()

	ordinary := containerSpec("org-a", RestartNever)
	// A tenant-supplied label must never become the reserved ownership marker.
	ordinary.Labels = map[string]string{
		containerruntime.BrowserSnapshotOwnerLabel: browserSnapshotIDPrefix + testBrowserUUID,
	}
	if _, err := manager.Create(ordinary); err != nil {
		t.Fatalf("create ordinary workload: %v", err)
	}
	backend.mu.Lock()
	ordinarySpec := backend.lastSpec
	backend.mu.Unlock()
	if ordinarySpec.BrowserOwnerID != "" {
		t.Fatalf("ordinary workload received browser owner label %q", ordinarySpec.BrowserOwnerID)
	}

	browserID := browserSnapshotIDPrefix + testBrowserUUID
	if _, err := manager.Create(testBrowserSnapshotSpec(browserID)); err != nil {
		t.Fatalf("create browser snapshot: %v", err)
	}
	backend.mu.Lock()
	browserSpec := backend.lastSpec
	backend.mu.Unlock()
	if browserSpec.BrowserOwnerID != browserID {
		t.Fatalf("browser owner label = %q, want %q", browserSpec.BrowserOwnerID, browserID)
	}

	// The same browser flags with a non-canonical identifier are no longer a
	// valid capture: it could never earn the reserved ownership label, so its
	// orphan network allocation could never be matched safely.
	legacy := testBrowserSnapshotSpec(browserSnapshotIDPrefix + "legacy")
	if _, err := manager.Create(legacy); !errors.Is(err, ErrInvalid) {
		t.Fatalf("non-canonical browser snapshot was accepted: %v", err)
	}
	backend.mu.Lock()
	lastSpec := backend.lastSpec
	backend.mu.Unlock()
	if lastSpec.BrowserOwnerID != browserID {
		t.Fatalf("rejected capture changed the last started owner label: %q", lastSpec.BrowserOwnerID)
	}
}

// TestBrowserSnapshotCreationRequiresCanonicalGeneratedIdentity proves that a
// newly created, explicitly marked browser capture is rejected unless its
// identity is exactly the reserved app ID plus qy-browser-<lowercase uuid>.
func TestBrowserSnapshotCreationRequiresCanonicalGeneratedIdentity(t *testing.T) {
	backend := newFakeContainerRuntime()
	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.Networks = &fakeNetworkManager{}
	})
	manager.mu.Lock()
	manager.browserSeccomp = "/var/lib/deos/browser-seccomp-v1.65.1.json"
	manager.mu.Unlock()

	cases := map[string]func(*Spec){
		"prefix only":     func(spec *Spec) { spec.ID = browserSnapshotIDPrefix },
		"non uuid":        func(spec *Spec) { spec.ID = browserSnapshotIDPrefix + "legacy" },
		"uppercase uuid":  func(spec *Spec) { spec.ID = browserSnapshotIDPrefix + "123E4567-E89B-42D3-A456-426614174000" },
		"extra suffix":    func(spec *Spec) { spec.ID = browserSnapshotIDPrefix + testBrowserUUID + "0" },
		"missing app id":  func(spec *Spec) { spec.AppID = "legacy-browser" },
		"missing org id":  func(spec *Spec) { spec.OrgID = "  " },
		"missing flag":    func(spec *Spec) { spec.Container.BrowserSnapshot = false },
		"wildcard prefix": func(spec *Spec) { spec.ID = "qy-browser-" + strings.Repeat("x", 8) },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			spec := testBrowserSnapshotSpec(browserSnapshotIDPrefix + testBrowserUUID)
			mutate(&spec)
			if _, err := manager.Create(spec); !errors.Is(err, ErrInvalid) {
				t.Fatalf("malformed browser capture accepted: %v", err)
			}
		})
	}
	if starts := backend.startCount(); starts != 0 {
		t.Fatalf("rejected browser captures started %d containers", starts)
	}
}

// TestRestorePreservesBrowserShapedRegularState verifies that an app ID or
// identifier prefix alone cannot mark persisted regular state as disposable or
// invalid. Such records were legal before the create-time reservation existed,
// so restore keeps them, skips their IDs during orphan cleanup, and resumes them
// normally.
func TestRestorePreservesBrowserShapedRegularState(t *testing.T) {
	dir := t.TempDir()
	backend := newFakeContainerRuntime()
	networks := &fakeNetworkManager{}

	regular := containerSpec("org-a", RestartNever)
	regular.ID = browserSnapshotIDPrefix + testBrowserUUID
	regular.AppID = browserSnapshotAppID
	name := containerName(regular.ID)
	if _, err := backend.Start(context.Background(), containerruntime.Spec{Name: name}); err != nil {
		t.Fatalf("seed container %s: %v", name, err)
	}
	stateData, err := json.Marshal(persistedState{
		Version: stateVersion,
		Workloads: []persistedWorkload{
			{Spec: regular, Desired: DesiredRunning},
		},
	})
	if err != nil {
		t.Fatalf("marshal state: %v", err)
	}
	statePath := filepath.Join(dir, "node-state.json")
	if err := os.WriteFile(statePath, stateData, 0o600); err != nil {
		t.Fatalf("write state: %v", err)
	}

	manager := newContainerTestManager(t, backend, func(opts *Options) {
		opts.StateDir = dir
		opts.ContainerPollInterval = time.Hour
		opts.Networks = networks
	})
	manager.mu.Lock()
	manager.browserSeccomp = ""
	manager.mu.Unlock()

	started, err := manager.Restore()
	if err != nil {
		t.Fatalf("browser-shaped regular state poisoned restore: %v", err)
	}
	if started != 1 {
		t.Fatalf("restored workloads = %d, want 1", started)
	}
	if _, err := manager.Get(regular.ID, "org-a"); err != nil {
		t.Fatalf("browser-shaped regular workload was not restored: %v", err)
	}
	if !backend.snapshot()[name].Running {
		t.Fatalf("regular container %s was removed as a browser snapshot", name)
	}
	persisted, err := os.ReadFile(statePath)
	if err != nil {
		t.Fatalf("read state: %v", err)
	}
	if !strings.Contains(string(persisted), regular.ID) {
		t.Fatalf("regular state was deleted: %s", persisted)
	}
	networks.mu.Lock()
	released := append([]string(nil), networks.released...)
	networks.mu.Unlock()
	if len(released) != 0 {
		t.Fatalf("regular workload network was released during orphan cleanup: %v", released)
	}
}
