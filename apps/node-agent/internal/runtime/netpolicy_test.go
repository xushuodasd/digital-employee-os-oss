package runtime

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type recordCommander struct {
	mu    sync.Mutex
	calls []string
}

func (r *recordCommander) Run(_ context.Context, name string, args ...string) ([]byte, error) {
	r.mu.Lock()
	r.calls = append(r.calls, name+" "+strings.Join(args, " "))
	r.mu.Unlock()
	switch name {
	case "ip":
		if len(args) > 0 && args[0] == "route" {
			return []byte("default via 172.24.0.1 dev eth0\n"), nil
		}
		return nil, nil
	case "iptables", "ip6tables":
		for _, arg := range args {
			if arg == "-C" {
				return nil, errors.New("rule does not exist")
			}
		}
		return nil, nil
	default:
		return nil, nil
	}
}

func (r *recordCommander) has(fragment string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, call := range r.calls {
		if strings.Contains(call, fragment) {
			return true
		}
	}
	return false
}

func silentLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func newTestAllocator(t *testing.T, base string) (*networkAllocator, *recordCommander, string) {
	t.Helper()
	dir := t.TempDir()
	confDir := filepath.Join(dir, "cni")
	run := &recordCommander{}
	allocator, err := newNetworkAllocator(base, dir, confDir, filepath.Join(dir, "ipam"), "", silentLogger(), run)
	if err != nil {
		t.Fatalf("new allocator: %v", err)
	}
	return allocator, run, confDir
}

func conflistPath(confDir, network string) string {
	return filepath.Join(confDir, "90-"+network+".conflist")
}

func TestAllocatorAssignsDistinctSubnets(t *testing.T) {
	allocator, _, confDir := newTestAllocator(t, "10.89.0.0/16")
	ctx := context.Background()
	first, created, err := allocator.Ensure(ctx, "ws-one", NetworkPolicy{Mode: "isolated"})
	if err != nil || !created {
		t.Fatalf("ensure one: %v created=%v", err, created)
	}
	second, created, err := allocator.Ensure(ctx, "ws-two", NetworkPolicy{Mode: "isolated"})
	if err != nil || !created {
		t.Fatalf("ensure two: %v created=%v", err, created)
	}
	if first.Network == second.Network || first.Subnet == second.Subnet || first.Bridge == second.Bridge {
		t.Fatalf("allocations collide: %+v %+v", first, second)
	}
	if len(first.Bridge) > 15 {
		t.Fatalf("bridge name %q exceeds IFNAMSIZ", first.Bridge)
	}
	_, subnet, err := net.ParseCIDR(first.Subnet)
	if err != nil {
		t.Fatalf("subnet: %v", err)
	}
	container := offsetIP(subnet.IP, 2)
	data, err := os.ReadFile(conflistPath(confDir, first.Network))
	if err != nil {
		t.Fatalf("read conflist: %v", err)
	}
	text := string(data)
	if !strings.Contains(text, `"rangeStart": "`+container.String()+`"`) ||
		!strings.Contains(text, `"rangeEnd": "`+container.String()+`"`) {
		t.Fatalf("conflist does not pin the container address:\n%s", text)
	}
	if !strings.Contains(text, `"routes": []`) {
		t.Fatalf("deny-all conflist must not add a default route:\n%s", text)
	}
}

func TestAllocatorPersistsAndReloads(t *testing.T) {
	allocator, _, _ := newTestAllocator(t, "10.89.0.0/16")
	ctx := context.Background()
	first, created, err := allocator.Ensure(ctx, "ws-stable", NetworkPolicy{Mode: "isolated"})
	if err != nil || !created {
		t.Fatalf("ensure: %v created=%v", err, created)
	}
	reloaded, err := newNetworkAllocator("10.89.0.0/16", filepath.Dir(allocator.statePath),
		allocator.confDir, allocator.ipamDir, "", silentLogger(), &recordCommander{})
	if err != nil {
		t.Fatalf("reload allocator: %v", err)
	}
	again, created, err := reloaded.Ensure(ctx, "ws-stable", NetworkPolicy{Mode: "isolated"})
	if err != nil || created {
		t.Fatalf("re-ensure: %v created=%v", err, created)
	}
	if again != first {
		t.Fatalf("allocation changed across reload: %+v -> %+v", first, again)
	}
}

func TestAllocatorExhaustion(t *testing.T) {
	allocator, _, _ := newTestAllocator(t, "10.89.0.0/30")
	ctx := context.Background()
	if _, _, err := allocator.Ensure(ctx, "ws-one", NetworkPolicy{Mode: "isolated"}); err != nil {
		t.Fatalf("first ensure: %v", err)
	}
	if _, _, err := allocator.Ensure(ctx, "ws-two", NetworkPolicy{Mode: "isolated"}); !errors.Is(err, ErrCapacity) {
		t.Fatalf("expected capacity error, got %v", err)
	}
}

func TestAllocatorEgressAndFirewall(t *testing.T) {
	allocator, run, confDir := newTestAllocator(t, "10.89.0.0/16")
	ctx := context.Background()
	policy := NetworkPolicy{Mode: "isolated", Egress: []EgressRule{
		{CIDR: "172.16.0.0/12", Protocol: "tcp", Ports: []int{9090}},
	}}
	allocation, _, err := allocator.Ensure(ctx, "ws-egress", policy)
	if err != nil {
		t.Fatalf("ensure: %v", err)
	}
	chain := workspaceChainPrefix + allocation.Key
	for _, fragment := range []string{
		"-N " + chain,
		"-A " + chain + " -m conntrack --ctstate RELATED,ESTABLISHED --ctdir REPLY -j ACCEPT",
		"-A " + chain + " -o eth0 -d 172.16.0.0/12 -p tcp -m tcp --dport 9090 -j ACCEPT",
		"-A " + chain + " -j DROP",
		"-I FORWARD 1 -i " + allocation.Bridge + " -j " + chain,
		"-I FORWARD 1 -i " + allocation.Bridge + " -o " + allocation.Bridge + " -j DROP",
		"-I INPUT 1 -i " + allocation.Bridge + " -m conntrack --ctstate NEW -j DROP",
		"sysctl -w net.ipv4.ip_forward=1",
		"-A POSTROUTING -s " + allocation.Subnet + " ! -d " + allocation.Subnet + " -o eth0 -j MASQUERADE",
	} {
		if !run.has(fragment) {
			t.Fatalf("missing command %q", fragment)
		}
	}
	data, err := os.ReadFile(conflistPath(confDir, allocation.Network))
	if err != nil {
		t.Fatalf("read conflist: %v", err)
	}
	if !strings.Contains(string(data), `"dst": "0.0.0.0/0"`) {
		t.Fatalf("allowlisted conflist needs a default route:\n%s", data)
	}

	denyAll := NetworkPolicy{Mode: "isolated"}
	if _, _, err := allocator.Ensure(ctx, "ws-egress", denyAll); err != nil {
		t.Fatalf("switch to deny-all: %v", err)
	}
	data, err = os.ReadFile(conflistPath(confDir, allocation.Network))
	if err != nil {
		t.Fatalf("read conflist after deny-all: %v", err)
	}
	if strings.Contains(string(data), `"0.0.0.0/0"`) {
		t.Fatalf("deny-all conflist kept the default route:\n%s", data)
	}
	if !run.has("-D POSTROUTING -s " + allocation.Subnet) {
		t.Fatal("deny-all did not remove the MASQUERADE rule")
	}
}

func TestAllocatorRelease(t *testing.T) {
	allocator, run, confDir := newTestAllocator(t, "10.89.0.0/16")
	ctx := context.Background()
	allocation, _, err := allocator.Ensure(ctx, "ws-release", NetworkPolicy{Mode: "isolated"})
	if err != nil {
		t.Fatalf("ensure: %v", err)
	}
	if err := allocator.Release(ctx, "ws-release"); err != nil {
		t.Fatalf("release: %v", err)
	}
	if _, err := os.Stat(conflistPath(confDir, allocation.Network)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("conflist still exists: %v", err)
	}
	for _, fragment := range []string{
		"-F " + workspaceChainPrefix + allocation.Key,
		"-X " + workspaceChainPrefix + allocation.Key,
		"ip link del " + allocation.Bridge,
	} {
		if !run.has(fragment) {
			t.Fatalf("missing release command %q", fragment)
		}
	}
	state, err := loadNetworkState(allocator.statePath)
	if err != nil {
		t.Fatalf("load state: %v", err)
	}
	if _, ok := state["ws-release"]; ok {
		t.Fatal("allocation was not removed from state")
	}
}

func TestAllocatorReconcileReleasesOrphans(t *testing.T) {
	allocator, _, confDir := newTestAllocator(t, "10.89.0.0/16")
	ctx := context.Background()
	kept, _, err := allocator.Ensure(ctx, "ws-keep", NetworkPolicy{Mode: "isolated"})
	if err != nil {
		t.Fatalf("ensure kept: %v", err)
	}
	orphan, _, err := allocator.Ensure(ctx, "ws-orphan", NetworkPolicy{Mode: "isolated"})
	if err != nil {
		t.Fatalf("ensure orphan: %v", err)
	}
	if err := allocator.Reconcile(ctx, map[string]struct{}{"ws-keep": {}}); err != nil {
		t.Fatalf("reconcile: %v", err)
	}
	if _, ok := allocator.allocations["ws-orphan"]; ok {
		t.Fatal("orphan allocation was not released")
	}
	if _, ok := allocator.allocations["ws-keep"]; !ok {
		t.Fatal("live allocation was released")
	}
	if _, err := os.Stat(conflistPath(confDir, orphan.Network)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("orphan conflist still exists: %v", err)
	}
	if _, err := os.Stat(conflistPath(confDir, kept.Network)); err != nil {
		t.Fatalf("live conflist missing: %v", err)
	}
}

func TestValidateNetworkPolicy(t *testing.T) {
	base := func(policy *NetworkPolicy) Spec {
		return Spec{
			OrgID: "org", Command: []string{"run"}, MemoryLimitMB: 64, RestartPolicy: RestartNever,
			Container: &ContainerSpec{Image: "img", NetworkPolicy: policy},
		}
	}
	valid := []*NetworkPolicy{
		nil,
		{Mode: "shared"},
		{Mode: "isolated"},
		{Mode: "isolated", Egress: []EgressRule{{CIDR: "172.16.0.0/12", Protocol: "any"}}},
		{Mode: "isolated", Egress: []EgressRule{{CIDR: "203.0.113.7/32", Protocol: "tcp", Ports: []int{443}}}},
	}
	for _, policy := range valid {
		if err := validateSpec(base(policy), nil); err != nil {
			t.Fatalf("valid policy %+v rejected: %v", policy, err)
		}
	}
	invalid := []*NetworkPolicy{
		{Mode: "open"},
		{Mode: "shared", Egress: []EgressRule{{CIDR: "10.0.0.0/8", Protocol: "any"}}},
		{Mode: "isolated", Egress: []EgressRule{{CIDR: "2001:db8::/32", Protocol: "any"}}},
		{Mode: "isolated", Egress: []EgressRule{{CIDR: "10.0.0.0/8", Protocol: "tcp"}}},
		{Mode: "isolated", Egress: []EgressRule{{CIDR: "10.0.0.0/8", Protocol: "any", Ports: []int{80}}}},
	}
	for _, policy := range invalid {
		if err := validateSpec(base(policy), nil); !errors.Is(err, ErrInvalid) {
			t.Fatalf("invalid policy %+v accepted: %v", policy, err)
		}
	}
	host := base(&NetworkPolicy{Mode: "isolated"})
	host.Container.Network = "host"
	if err := validateSpec(host, nil); !errors.Is(err, ErrInvalid) {
		t.Fatalf("isolated host network accepted: %v", err)
	}
}

type fakeNetworkManager struct {
	mu          sync.Mutex
	policies    map[string]NetworkPolicy
	released    []string
	created     bool
	err         error
	releaseErr  error
	allocations map[string]NetworkAllocation
	liveSets    []map[string]struct{}
	ensureDelay time.Duration
}

func (f *fakeNetworkManager) Ensure(_ context.Context, workloadID string, policy NetworkPolicy) (NetworkAllocation, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.ensureDelay > 0 {
		time.Sleep(f.ensureDelay)
	}
	if f.err != nil {
		return NetworkAllocation{}, false, f.err
	}
	if f.policies == nil {
		f.policies = map[string]NetworkPolicy{}
	}
	if f.allocations == nil {
		f.allocations = map[string]NetworkAllocation{}
	}
	f.policies[workloadID] = policy
	allocation := NetworkAllocation{WorkloadID: workloadID, Key: "test0001", Network: "deos-ws-test", Bridge: "deoswstest", Subnet: "10.89.0.0/30", Gateway: "10.89.0.1"}
	f.allocations[workloadID] = allocation
	return allocation, f.created, nil
}

func (f *fakeNetworkManager) Release(_ context.Context, workloadID string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.releaseErr != nil {
		return f.releaseErr
	}
	f.released = append(f.released, workloadID)
	delete(f.allocations, workloadID)
	return nil
}

func (f *fakeNetworkManager) Reconcile(_ context.Context, live map[string]struct{}) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	snapshot := make(map[string]struct{}, len(live))
	for id := range live {
		snapshot[id] = struct{}{}
	}
	f.liveSets = append(f.liveSets, snapshot)
	for id := range f.allocations {
		if _, ok := live[id]; !ok {
			delete(f.allocations, id)
		}
	}
	return nil
}

func TestContainerIsolatedNetworkUsesAllocation(t *testing.T) {
	fake := newFakeContainerRuntime()
	networks := &fakeNetworkManager{created: true}
	manager := newContainerTestManager(t, fake, func(opts *Options) { opts.Networks = networks })
	spec := containerSpec("org-a", RestartNever)
	spec.ID = "ws-isolated"
	spec.Container.Network = ""
	spec.Container.NetworkPolicy = &NetworkPolicy{Mode: "isolated", Egress: []EgressRule{{CIDR: "172.16.0.0/12", Protocol: "tcp", Ports: []int{9090}}}}
	if _, err := manager.Create(spec); err != nil {
		t.Fatalf("create: %v", err)
	}
	if policy, ok := networks.policies["ws-isolated"]; !ok || policy.Mode != "isolated" {
		t.Fatalf("network policy not passed to allocator: %+v", networks.policies)
	}
	if fake.lastSpec.Network != "deos-ws-test" {
		t.Fatalf("container network = %q", fake.lastSpec.Network)
	}
}

func TestContainerSharedNetworkSkipsAllocator(t *testing.T) {
	fake := newFakeContainerRuntime()
	networks := &fakeNetworkManager{created: true}
	manager := newContainerTestManager(t, fake, func(opts *Options) { opts.Networks = networks })
	spec := containerSpec("org-a", RestartNever)
	spec.ID = "ws-shared"
	if _, err := manager.Create(spec); err != nil {
		t.Fatalf("create: %v", err)
	}
	if len(networks.policies) != 0 {
		t.Fatalf("shared workload used the allocator: %+v", networks.policies)
	}
	if fake.lastSpec.Network != "host" {
		t.Fatalf("container network = %q", fake.lastSpec.Network)
	}
}

func TestContainerStartFailureReleasesCreatedNetwork(t *testing.T) {
	fake := newFakeContainerRuntime()
	fake.startErr = errors.New("boom")
	networks := &fakeNetworkManager{created: true}
	manager := newContainerTestManager(t, fake, func(opts *Options) { opts.Networks = networks })
	spec := containerSpec("org-a", RestartNever)
	spec.ID = "ws-fail"
	spec.Container.NetworkPolicy = &NetworkPolicy{Mode: "isolated"}
	if _, err := manager.Create(spec); err == nil {
		t.Fatal("create unexpectedly succeeded")
	}
	if len(networks.released) != 1 || networks.released[0] != "ws-fail" {
		t.Fatalf("created network was not released: %+v", networks.released)
	}
}

func TestContainerDeleteReleasesNetwork(t *testing.T) {
	fake := newFakeContainerRuntime()
	networks := &fakeNetworkManager{created: true}
	manager := newContainerTestManager(t, fake, func(opts *Options) { opts.Networks = networks })
	spec := containerSpec("org-a", RestartNever)
	spec.ID = "ws-delete"
	spec.Container.NetworkPolicy = &NetworkPolicy{Mode: "isolated"}
	if _, err := manager.Create(spec); err != nil {
		t.Fatalf("create: %v", err)
	}
	if err := manager.Delete("ws-delete", "org-a"); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if len(networks.released) != 1 || networks.released[0] != "ws-delete" {
		t.Fatalf("delete did not release the network: %+v", networks.released)
	}
}

func TestAllocatorStateFileIsJSON(t *testing.T) {
	allocator, _, _ := newTestAllocator(t, "10.89.0.0/16")
	if _, _, err := allocator.Ensure(context.Background(), "ws-json", NetworkPolicy{Mode: "isolated"}); err != nil {
		t.Fatalf("ensure: %v", err)
	}
	data, err := os.ReadFile(allocator.statePath)
	if err != nil {
		t.Fatalf("read state: %v", err)
	}
	var state networkState
	if err := json.Unmarshal(data, &state); err != nil {
		t.Fatalf("decode state: %v", err)
	}
	if state.Version != networkStateVersion || len(state.Allocations) != 1 {
		t.Fatalf("unexpected state: %+v", state)
	}
}
