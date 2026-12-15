package tools

import (
	"context"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"time"

	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/workspace"
)

type privateFeedRule struct {
	prefix   netip.Prefix
	allPorts bool
	ports    []int
}

type privateFeedNetwork struct {
	rules []privateFeedRule
	dial  func(context.Context, string, string) (net.Conn, error)
}

func newPrivateFeedNetwork(policy *nodeagent.NetworkPolicy) (*privateFeedNetwork, error) {
	if policy == nil {
		return nil, nil
	}
	profile, err := workspace.ApplyRuntimeNetworkMode(workspace.Profile{NetworkPolicy: policy}, workspace.NetworkPrivate)
	if err != nil {
		return nil, err
	}
	var rules []privateFeedRule
	for _, entry := range profile.NetworkPolicy.Egress {
		if entry.Protocol != "tcp" && entry.Protocol != "any" {
			continue
		}
		prefix, err := netip.ParsePrefix(entry.CIDR)
		if err != nil {
			return nil, err
		}
		rules = append(rules, privateFeedRule{prefix: prefix, allPorts: entry.Protocol == "any", ports: entry.Ports})
	}
	if len(rules) == 0 {
		return nil, nil
	}
	return &privateFeedNetwork{rules: rules, dial: (&net.Dialer{}).DialContext}, nil
}

func (n *privateFeedNetwork) transport() *http.Transport {
	// A fresh direct connection lets the dialer verify every destination. The
	// outer feed fetcher also rejects redirects, including same-origin ones.
	return &http.Transport{
		DialContext:         n.dialContext,
		DisableKeepAlives:   true,
		TLSHandshakeTimeout: 10 * time.Second,
	}
}

func (n *privateFeedNetwork) dialContext(ctx context.Context, _, address string) (net.Conn, error) {
	target, err := netip.ParseAddrPort(address)
	if err != nil || !target.Addr().Is4() || !target.Addr().IsPrivate() || target.Port() == 0 || !n.permits(target) {
		return nil, ErrNetworkDenied
	}
	conn, err := n.dial(ctx, "tcp4", target.String())
	if err != nil {
		return nil, err
	}
	remote, ok := conn.RemoteAddr().(*net.TCPAddr)
	if !ok || remote.AddrPort().Addr().Unmap() != target.Addr() || remote.Port != int(target.Port()) {
		conn.Close()
		return nil, ErrNetworkDenied
	}
	return conn, nil
}

func (n *privateFeedNetwork) permits(target netip.AddrPort) bool {
	for _, rule := range n.rules {
		if rule.prefix.Contains(target.Addr()) && (rule.allPorts || slices.Contains(rule.ports, int(target.Port()))) {
			return true
		}
	}
	return false
}
