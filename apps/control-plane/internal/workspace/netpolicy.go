package workspace

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"strings"

	"github.com/deos/control-plane/internal/nodeagent"
)

// DefaultSharedNetwork is the deployment-provided network used when isolated
// per-workspace networking is disabled.
const DefaultSharedNetwork = "deos-workspaces"

var ErrWorkspaceNetworkIsolationRequired = errors.New("workspace network restriction requires isolated networking")

var workspacePrivateRanges = [...]netip.Prefix{
	netip.MustParsePrefix("10.0.0.0/8"),
	netip.MustParsePrefix("172.16.0.0/12"),
	netip.MustParsePrefix("192.168.0.0/16"),
}

// ApplyRuntimeNetworkMode narrows the administrator's deployment profile.
// Private mode retains only rules explicitly scoped to RFC 1918 networks.
func ApplyRuntimeNetworkMode(profile Profile, mode NetworkMode) (Profile, error) {
	switch mode {
	case "", NetworkDeployment:
		return profile, nil
	case NetworkPrivate, NetworkDisabled:
		if profile.NetworkPolicy == nil || profile.NetworkPolicy.Mode != "isolated" {
			return Profile{}, ErrWorkspaceNetworkIsolationRequired
		}
	default:
		return Profile{}, fmt.Errorf("invalid workspace network mode %q", mode)
	}
	policy := cloneNetworkPolicy(profile.NetworkPolicy)
	policy.Egress = nil
	if mode == NetworkPrivate {
		for _, rule := range profile.NetworkPolicy.Egress {
			prefix, err := netip.ParsePrefix(rule.CIDR)
			if err != nil {
				return Profile{}, err
			}
			for _, allowed := range workspacePrivateRanges {
				if prefix.Bits() >= allowed.Bits() && allowed.Contains(prefix.Addr()) {
					rule.Ports = append([]int(nil), rule.Ports...)
					policy.Egress = append(policy.Egress, rule)
					break
				}
			}
		}
	}
	profile.NetworkPolicy = policy
	profile.Network = ""
	return profile, nil
}

// NetworkPolicyFromConfig builds the workspace network policy from admin
// configuration. An empty allowlist means deny all egress.
func NetworkPolicyFromConfig(mode, allowlist string) (*nodeagent.NetworkPolicy, error) {
	mode = strings.ToLower(strings.TrimSpace(mode))
	if mode == "" {
		mode = "isolated"
	}
	allowlist = strings.TrimSpace(allowlist)
	switch mode {
	case "shared":
		if allowlist != "" {
			return nil, fmt.Errorf("WORKSPACE_EGRESS_ALLOWLIST requires WORKSPACE_NETWORK_MODE=isolated")
		}
		return nil, nil
	case "isolated":
	default:
		return nil, fmt.Errorf("WORKSPACE_NETWORK_MODE must be isolated or shared")
	}
	egress, err := ParseEgressAllowlist(allowlist)
	if err != nil {
		return nil, err
	}
	return &nodeagent.NetworkPolicy{Mode: "isolated", Egress: egress}, nil
}

// ParseEgressAllowlist parses comma-separated entries of the form
// CIDR[:protocol[:port[-port]]]. A missing protocol means any.
func ParseEgressAllowlist(raw string) ([]nodeagent.EgressRule, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	entries := strings.Split(raw, ",")
	if len(entries) > 32 {
		return nil, fmt.Errorf("WORKSPACE_EGRESS_ALLOWLIST has more than 32 entries")
	}
	rules := make([]nodeagent.EgressRule, 0, len(entries))
	for _, entry := range entries {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			return nil, fmt.Errorf("WORKSPACE_EGRESS_ALLOWLIST contains an empty entry")
		}
		parts := strings.Split(entry, ":")
		if len(parts) > 3 {
			return nil, fmt.Errorf("workspace egress entry %q must be CIDR[:protocol[:port[-port]]]", entry)
		}
		address, network, err := net.ParseCIDR(strings.TrimSpace(parts[0]))
		if err != nil || address.To4() == nil {
			return nil, fmt.Errorf("workspace egress entry %q is not an IPv4 CIDR", entry)
		}
		rule := nodeagent.EgressRule{CIDR: network.String(), Protocol: "any"}
		if len(parts) >= 2 && strings.TrimSpace(parts[1]) != "" {
			rule.Protocol = strings.ToLower(strings.TrimSpace(parts[1]))
		}
		switch rule.Protocol {
		case "any":
			if len(parts) == 3 && strings.TrimSpace(parts[2]) != "" {
				return nil, fmt.Errorf("workspace egress entry %q cannot use ports with protocol any", entry)
			}
		case "tcp", "udp":
			if len(parts) < 3 || strings.TrimSpace(parts[2]) == "" {
				return nil, fmt.Errorf("workspace egress entry %q needs a port for protocol %s", entry, rule.Protocol)
			}
			ports, err := parsePortRange(strings.TrimSpace(parts[2]))
			if err != nil {
				return nil, fmt.Errorf("workspace egress entry %q: %w", entry, err)
			}
			rule.Ports = ports
		default:
			return nil, fmt.Errorf("workspace egress entry %q has unsupported protocol %q", entry, rule.Protocol)
		}
		rules = append(rules, rule)
	}
	return rules, nil
}

func parsePortRange(raw string) ([]int, error) {
	first, last, found := strings.Cut(raw, "-")
	start, err := strconv.Atoi(strings.TrimSpace(first))
	if err != nil || start < 1 || start > 65535 {
		return nil, fmt.Errorf("port %q is out of range", first)
	}
	end := start
	if found {
		end, err = strconv.Atoi(strings.TrimSpace(last))
		if err != nil || end < start || end > 65535 {
			return nil, fmt.Errorf("port range %q is invalid", raw)
		}
	}
	if end-start+1 > 16 {
		return nil, fmt.Errorf("port range %q exceeds 16 ports", raw)
	}
	ports := make([]int, 0, end-start+1)
	for port := start; port <= end; port++ {
		ports = append(ports, port)
	}
	return ports, nil
}

// ApplyNetworkConfig updates the interactive profile's network mode.
func ApplyNetworkConfig(profile Profile, mode, allowlist string) (Profile, error) {
	policy, err := NetworkPolicyFromConfig(mode, allowlist)
	if err != nil {
		return Profile{}, err
	}
	profile.NetworkPolicy = policy
	if policy == nil {
		profile.Network = DefaultSharedNetwork
	} else {
		profile.Network = ""
	}
	return profile, nil
}

func cloneNetworkPolicy(policy *nodeagent.NetworkPolicy) *nodeagent.NetworkPolicy {
	if policy == nil {
		return nil
	}
	cloned := &nodeagent.NetworkPolicy{Mode: policy.Mode}
	if len(policy.Egress) > 0 {
		cloned.Egress = make([]nodeagent.EgressRule, len(policy.Egress))
		for index, rule := range policy.Egress {
			cloned.Egress[index] = nodeagent.EgressRule{
				CIDR:     rule.CIDR,
				Protocol: rule.Protocol,
				Ports:    append([]int(nil), rule.Ports...),
			}
		}
	}
	return cloned
}

func sameNetworkPolicy(left, right *nodeagent.NetworkPolicy) bool {
	if left == nil || right == nil {
		return left == nil && right == nil
	}
	if left.Mode != right.Mode || len(left.Egress) != len(right.Egress) {
		return false
	}
	for index := range left.Egress {
		first, second := left.Egress[index], right.Egress[index]
		if first.CIDR != second.CIDR || first.Protocol != second.Protocol || len(first.Ports) != len(second.Ports) {
			return false
		}
		for port := range first.Ports {
			if first.Ports[port] != second.Ports[port] {
				return false
			}
		}
	}
	return true
}
