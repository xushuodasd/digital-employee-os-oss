package workspace

import (
	"context"
	"reflect"
	"testing"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
)

type networkPolicyRuntimeStore struct {
	*memStore
	policy RuntimePolicy
}

func (s networkPolicyRuntimeStore) GetWorkspaceRuntimePolicy(context.Context, string, string) (RuntimePolicy, error) {
	return s.policy, nil
}

func (s networkPolicyRuntimeStore) SetWorkspaceRuntimePolicy(context.Context, string, string, string, RuntimePolicy) (RuntimePolicy, error) {
	return s.policy, nil
}

type networkPolicyRuntime struct {
	nodeagent.Runtime
}

func (networkPolicyRuntime) FenceWorkspaceGeneration(context.Context, string, string, int64) error {
	return nil
}

func TestReconcileNarrowsPerWorkspaceNetworkMode(t *testing.T) {
	for _, tc := range []struct {
		mode        NetworkMode
		network     string
		want        []nodeagent.EgressRule
		unsupported bool
	}{
		{mode: NetworkPrivate, network: "isolated", want: []nodeagent.EgressRule{{CIDR: "10.10.20.0/24", Protocol: "tcp", Ports: []int{8090}}}},
		{mode: NetworkDisabled, network: "isolated"},
		{mode: NetworkDisabled, network: "shared", unsupported: true},
	} {
		t.Run(string(tc.mode)+"/"+tc.network, func(t *testing.T) {
			profile := DefaultInteractiveProfile("test-image")
			allowlist := "10.10.20.0/24:tcp:8090,192.0.2.25/32:tcp:8090,0.0.0.0/0:udp:53"
			if tc.network == "shared" {
				allowlist = ""
			}
			profile, err := ApplyNetworkConfig(profile, tc.network, allowlist)
			if err != nil {
				t.Fatal(err)
			}
			ws := domain.Workspace{
				ID: "22222222-2222-2222-2222-222222222222", OrgID: "org-a",
				Kind: domain.WorkspaceKindPersonal, DesiredState: domain.WorkspaceDesiredRunning,
				ObservedState: domain.WorkspaceObservedStarting, Generation: 1,
			}
			st := networkPolicyRuntimeStore{&memStore{item: ws}, RuntimePolicy{NetworkMode: tc.mode, Revision: 1}}
			runtime := networkPolicyRuntime{nodeagent.NewFakeRuntime("test-node")}
			service := Reconciler{Store: st, Runtime: runtime, Volumes: nodeagent.NewFakeVolumes(), Profile: profile}
			result, err := service.Reconcile(t.Context(), ws.OrgID, ws.ID)
			if tc.unsupported {
				if err == nil {
					t.Fatal("shared topology silently accepted network narrowing")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			actual, err := runtime.GetWorkload(t.Context(), result.WorkloadID, ws.OrgID)
			if err != nil {
				t.Fatal(err)
			}
			policy := actual.Spec.Container.NetworkPolicy
			if policy == nil || !reflect.DeepEqual(policy.Egress, tc.want) {
				t.Fatalf("workspace network is broader than the policy: %+v, want %+v", policy, tc.want)
			}
		})
	}
}

func TestParseEgressAllowlist(t *testing.T) {
	rules, err := ParseEgressAllowlist("172.16.0.0/12:tcp:9090,10.0.0.0/8:any,203.0.113.7/32:udp:53-55")
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if len(rules) != 3 {
		t.Fatalf("rules = %d", len(rules))
	}
	if rules[0].CIDR != "172.16.0.0/12" || rules[0].Protocol != "tcp" || len(rules[0].Ports) != 1 || rules[0].Ports[0] != 9090 {
		t.Fatalf("unexpected tcp rule: %+v", rules[0])
	}
	if rules[1].Protocol != "any" || len(rules[1].Ports) != 0 {
		t.Fatalf("unexpected any rule: %+v", rules[1])
	}
	if len(rules[2].Ports) != 3 || rules[2].Ports[0] != 53 || rules[2].Ports[2] != 55 {
		t.Fatalf("unexpected udp rule: %+v", rules[2])
	}
	for _, raw := range []string{
		"10.0.0.0/8:any:80",
		"2001:db8::/32:any",
		"10.0.0.0/8:tcp",
		"10.0.0.0/8:icmp",
		"10.0.0.0/8:tcp:70000",
		"10.0.0.0/8:tcp:1-20",
		"not-a-cidr",
	} {
		if _, err := ParseEgressAllowlist(raw); err == nil {
			t.Fatalf("accepted invalid entry %q", raw)
		}
	}
}

func TestNetworkPolicyFromConfig(t *testing.T) {
	shared, err := NetworkPolicyFromConfig("shared", "")
	if err != nil || shared != nil {
		t.Fatalf("shared: %+v %v", shared, err)
	}
	if _, err := NetworkPolicyFromConfig("shared", "10.0.0.0/8:any"); err == nil {
		t.Fatal("shared mode accepted an allowlist")
	}
	isolated, err := NetworkPolicyFromConfig("", "10.0.0.0/8:any")
	if err != nil || isolated == nil || isolated.Mode != "isolated" || len(isolated.Egress) != 1 {
		t.Fatalf("isolated: %+v %v", isolated, err)
	}
	if _, err := NetworkPolicyFromConfig("open", ""); err == nil {
		t.Fatal("unknown mode accepted")
	}
}

func TestApplyNetworkConfig(t *testing.T) {
	profile := DefaultInteractiveProfile("image")
	shared, err := ApplyNetworkConfig(profile, "shared", "")
	if err != nil {
		t.Fatalf("shared: %v", err)
	}
	if shared.Network != DefaultSharedNetwork || shared.NetworkPolicy != nil {
		t.Fatalf("unexpected shared profile: %+v", shared)
	}
	isolated, err := ApplyNetworkConfig(profile, "isolated", "172.16.0.0/12:tcp:9090")
	if err != nil {
		t.Fatalf("isolated: %v", err)
	}
	if isolated.Network != "" || isolated.NetworkPolicy == nil || isolated.NetworkPolicy.Mode != "isolated" {
		t.Fatalf("unexpected isolated profile: %+v", isolated)
	}
	if len(isolated.NetworkPolicy.Egress) != 1 || isolated.NetworkPolicy.Egress[0].Ports[0] != 9090 {
		t.Fatalf("unexpected egress: %+v", isolated.NetworkPolicy.Egress)
	}
}

func TestSameNetworkPolicy(t *testing.T) {
	first := &nodeagent.NetworkPolicy{Mode: "isolated", Egress: []nodeagent.EgressRule{
		{CIDR: "10.0.0.0/8", Protocol: "tcp", Ports: []int{443}},
	}}
	second := &nodeagent.NetworkPolicy{Mode: "isolated", Egress: []nodeagent.EgressRule{
		{CIDR: "10.0.0.0/8", Protocol: "tcp", Ports: []int{443}},
	}}
	if !sameNetworkPolicy(first, second) {
		t.Fatal("identical policies differ")
	}
	second.Egress[0].Ports[0] = 8443
	if sameNetworkPolicy(first, second) {
		t.Fatal("different policies match")
	}
	if sameNetworkPolicy(nil, first) || !sameNetworkPolicy(nil, nil) {
		t.Fatal("nil policy comparison is wrong")
	}
}

func TestReconcileRecreatesOnNetworkPolicyChange(t *testing.T) {
	fake := nodeagent.NewFakeRuntime("node-a")
	volumes := nodeagent.NewFakeVolumes()
	store := &memStore{item: domain.Workspace{
		ID:           "22222222-2222-2222-2222-222222222222",
		OrgID:        "00000000-0000-0000-0000-000000000001",
		Kind:         domain.WorkspaceKindPersonal,
		OwnerUserID:  "user-a",
		DesiredState: domain.WorkspaceDesiredRunning,
		Generation:   1,
		WorkloadID:   "22222222-2222-2222-2222-222222222222",
	}}
	fake.Workloads[store.item.WorkloadID] = nodeagent.WorkloadView{
		Spec: nodeagent.WorkloadSpec{
			ID: store.item.ID, OrgID: store.item.OrgID,
			Container: &nodeagent.ContainerSpec{Image: "image", Network: DefaultSharedNetwork},
		},
		Status: "running", Desired: "running", Ready: true,
	}
	reconciler := &Reconciler{
		Store: store, Runtime: fake, Volumes: volumes,
		Profile: DefaultInteractiveProfile("image"), NodeID: "node-a",
	}
	if _, err := reconciler.Reconcile(context.Background(), store.item.OrgID, store.item.ID); err != nil {
		t.Fatalf("reconcile: %v", err)
	}
	if fake.Deletes != 1 || fake.Creates != 1 {
		t.Fatalf("deletes=%d creates=%d", fake.Deletes, fake.Creates)
	}
	view, err := fake.GetWorkload(context.Background(), store.item.WorkloadID, store.item.OrgID)
	if err != nil {
		t.Fatalf("get workload: %v", err)
	}
	if view.Spec.Container == nil || view.Spec.Container.NetworkPolicy == nil ||
		view.Spec.Container.NetworkPolicy.Mode != "isolated" {
		t.Fatalf("recreated workload kept the old policy: %+v", view.Spec.Container)
	}
}
