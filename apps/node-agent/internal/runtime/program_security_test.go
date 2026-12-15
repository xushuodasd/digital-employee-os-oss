package runtime

import (
	"errors"
	"testing"
)

func TestParseProgramEgress(t *testing.T) {
	rule, err := ParseProgramEgress("10.70.0.10/32:8090")
	if err != nil {
		t.Fatalf("parse configured egress: %v", err)
	}
	if rule == nil || rule.CIDR != "10.70.0.10/32" || rule.Protocol != "tcp" ||
		len(rule.Ports) != 1 || rule.Ports[0] != 8090 {
		t.Fatalf("unexpected parsed rule: %+v", rule)
	}
	for _, value := range []string{
		"",
		"10.70.0.10",
		"10.70.0.10:8090",
		"10.70.0.10/24:8090",
		"10.70.0.0/24:8090",
		"2001:db8::1/128:8090",
		"10.70.0.10/32:0",
		"10.70.0.10/32:70000",
		"10.70.0.10/32:",
		"10.70.0.10/32:8090:9",
		"not-an-ip/32:8090",
		"10.70.0.10/32:tcp",
	} {
		if _, err := ParseProgramEgress(value); err == nil {
			t.Fatalf("malformed program egress %q accepted", value)
		}
	}
}

func TestIsolatedProgramRejectsRootAndUnconfiguredNetworkEgress(t *testing.T) {
	container := ContainerSpec{
		Image: "python:3.12-alpine", User: "65532:65532", ReadOnlyRootfs: true,
		NetworkPolicy: &NetworkPolicy{Mode: "isolated"}, SecurityProfile: isolatedProgramProfile,
	}
	spec := Spec{OrgID: "org-a", MemoryLimitMB: 128, RestartPolicy: RestartNever, Container: &container}
	if err := validateSpec(spec, nil); err != nil {
		t.Fatalf("isolated program: %v", err)
	}
	container.User = "0:0"
	if err := validateSpec(spec, nil); !errors.Is(err, ErrInvalid) {
		t.Fatalf("root program should fail, got %v", err)
	}
	container.User = "65532:65532"
	container.NetworkPolicy.Egress = []EgressRule{{CIDR: "192.0.2.1/32", Protocol: "tcp", Ports: []int{443}}}
	if err := validateSpec(spec, nil); !errors.Is(err, ErrInvalid) {
		t.Fatalf("program with outbound rule should fail without configured egress, got %v", err)
	}
	if err := validateSpec(spec, &EgressRule{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("program with a different outbound rule should fail, got %v", err)
	}
}

func TestIsolatedProgramAllowsOnlyConfiguredAIEgress(t *testing.T) {
	allowed := &EgressRule{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}}
	program := func(egress []EgressRule) Spec {
		return Spec{
			OrgID: "org-a", MemoryLimitMB: 128, RestartPolicy: RestartNever,
			Container: &ContainerSpec{
				Image: "python:3.12-alpine", User: "65532:65532", ReadOnlyRootfs: true,
				SecurityProfile: isolatedProgramProfile,
				NetworkPolicy:   &NetworkPolicy{Mode: "isolated", Egress: egress},
			},
		}
	}
	exact := EgressRule{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}}
	tests := []struct {
		name   string
		egress []EgressRule
		grant  *EgressRule
		wantOK bool
	}{
		{"zero egress unconfigured", nil, nil, true},
		{"zero egress configured", nil, allowed, true},
		{"exact configured rule", []EgressRule{exact}, allowed, true},
		{"exact rule unconfigured", []EgressRule{exact}, nil, false},
		{"wide prefix", []EgressRule{{CIDR: "10.70.0.0/24", Protocol: "tcp", Ports: []int{8090}}}, allowed, false},
		{"multiple ports", []EgressRule{{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090, 8091}}}, allowed, false},
		{"different ip", []EgressRule{{CIDR: "10.70.0.11/32", Protocol: "tcp", Ports: []int{8090}}}, allowed, false},
		{"any protocol", []EgressRule{{CIDR: "10.70.0.10/32", Protocol: "any"}}, allowed, false},
		{"udp protocol", []EgressRule{{CIDR: "10.70.0.10/32", Protocol: "udp", Ports: []int{8090}}}, allowed, false},
		{"two rules", []EgressRule{exact, exact}, allowed, false},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			err := validateSpec(program(test.egress), test.grant)
			if test.wantOK && err != nil {
				t.Fatalf("expected allowed egress, got %v", err)
			}
			if !test.wantOK && !errors.Is(err, ErrInvalid) {
				t.Fatalf("expected ErrInvalid, got %v", err)
			}
		})
	}
}

func TestProgramEgressAllowedRequiresIsolatedMode(t *testing.T) {
	exact := []EgressRule{{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}}}
	allowed := &EgressRule{CIDR: "10.70.0.10/32", Protocol: "tcp", Ports: []int{8090}}
	if programEgressAllowed(&NetworkPolicy{Mode: "shared", Egress: exact}, allowed) {
		t.Fatal("shared policy accepted a program egress rule")
	}
	if programEgressAllowed(nil, allowed) {
		t.Fatal("nil policy accepted a program egress rule")
	}
}
