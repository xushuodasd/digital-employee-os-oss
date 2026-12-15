package browserpage

import (
	"net"
	"net/netip"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/workspace"
)

var dnsName = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$`)

type target struct {
	address netip.Addr
	port    int
}

func normalizeURL(raw string, allowHTTP bool) (string, int, error) {
	if len(raw) > 2048 || strings.ContainsRune(raw, '\\') || strings.ContainsFunc(raw, func(r rune) bool {
		return unicode.IsControl(r) || unicode.IsSpace(r)
	}) {
		return "", 0, ErrDestinationDenied
	}
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Opaque != "" || u.RawQuery != "" || u.ForceQuery || strings.Contains(raw, "#") ||
		(u.Scheme != "https" && (u.Scheme != "http" || !allowHTTP)) {
		return "", 0, ErrDestinationDenied
	}
	host := strings.ToLower(u.Hostname())
	if ip, err := netip.ParseAddr(host); err == nil {
		if !ip.Is4() || !ip.IsGlobalUnicast() {
			return "", 0, ErrDestinationDenied
		}
	} else if len(host) > 253 || !dnsName.MatchString(host) || !strings.ContainsFunc(host[strings.LastIndexByte(host, '.')+1:], unicode.IsLetter) {
		return "", 0, ErrDestinationDenied
	}
	if u.Path == "" {
		u.Path = "/"
	}
	if canonical := path.Clean(u.Path); (u.Path != canonical && u.Path != canonical+"/") || u.RawPath != "" ||
		strings.ContainsRune(u.Path, '\\') || strings.ContainsFunc(u.Path, unicode.IsControl) {
		return "", 0, ErrDestinationDenied
	}
	defaultPort := 443
	if u.Scheme == "http" {
		defaultPort = 80
	}
	port := defaultPort
	if u.Port() != "" {
		port, err = strconv.Atoi(u.Port())
		if err != nil || port < 1 || port > 65535 {
			return "", 0, ErrDestinationDenied
		}
	}
	u.Host = host
	if port != defaultPort {
		u.Host = net.JoinHostPort(host, strconv.Itoa(port))
	}
	return u.String(), port, nil
}

func (s *Service) allowsDestination(current workspace.RuntimePolicy, destination target) bool {
	if current.NetworkPending || (current.NetworkMode != workspace.NetworkPrivate && current.NetworkMode != workspace.NetworkDeployment) {
		return false
	}
	profile, err := workspace.ApplyRuntimeNetworkMode(workspace.Profile{NetworkPolicy: s.deployment}, current.NetworkMode)
	if err != nil || profile.NetworkPolicy == nil || profile.NetworkPolicy.Mode != "isolated" {
		return false
	}
	for _, rule := range profile.NetworkPolicy.Egress {
		prefix, err := netip.ParsePrefix(rule.CIDR)
		if err == nil && prefix.Contains(destination.address) && (rule.Protocol == "any" ||
			(rule.Protocol == "tcp" && slices.Contains(rule.Ports, destination.port))) {
			return true
		}
	}
	return false
}

func (destination target) network() *nodeagent.NetworkPolicy {
	return &nodeagent.NetworkPolicy{Mode: "isolated", Egress: []nodeagent.EgressRule{{
		CIDR: netip.PrefixFrom(destination.address, 32).String(), Protocol: "tcp", Ports: []int{destination.port},
	}}}
}
