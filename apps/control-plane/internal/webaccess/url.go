// Package webaccess implements server-side web page fetching for workspaces.
package webaccess

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"strconv"
	"strings"

	"github.com/deos/control-plane/internal/netguard"
)

// ErrURLNotAllowed 是所有被拒绝的目标地址的统一哨兵错误，调用方可用 errors.Is 判断。
var ErrURLNotAllowed = errors.New("url not allowed")

// ValidateTarget 校验并规范化用户提交的抓取目标。
//
// 这里只拒绝无需域名解析即可判定的目标：协议、凭据、空主机、端口白名单和
// 字面量 IP 是否属于内网/回环/链路本地等阻断范围。域名解析与重定向后的
// 地址检查由后续的 dial 层负责。
func ValidateTarget(raw string, allowHTTP bool, allowedPorts []int) (*url.URL, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, fmt.Errorf("%w: empty url", ErrURLNotAllowed)
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return nil, fmt.Errorf("%w: malformed url", ErrURLNotAllowed)
	}
	switch parsed.Scheme {
	case "https":
	case "http":
		if !allowHTTP {
			return nil, fmt.Errorf("%w: http is not allowed", ErrURLNotAllowed)
		}
	default:
		return nil, fmt.Errorf("%w: unsupported scheme %q", ErrURLNotAllowed, parsed.Scheme)
	}
	if parsed.User != nil {
		return nil, fmt.Errorf("%w: credentials are not allowed", ErrURLNotAllowed)
	}
	host := parsed.Hostname()
	if host == "" {
		return nil, fmt.Errorf("%w: missing host", ErrURLNotAllowed)
	}
	port, err := effectivePort(parsed)
	if err != nil {
		return nil, err
	}
	if !portAllowed(port, allowedPorts) {
		return nil, fmt.Errorf("%w: port %d is not allowed", ErrURLNotAllowed, port)
	}
	if addr, err := netip.ParseAddr(host); err == nil {
		if !netguard.IsPublicIP(net.IP(addr.AsSlice())) {
			return nil, fmt.Errorf("%w: address %s is not public", ErrURLNotAllowed, host)
		}
	}
	return parsed, nil
}

// effectivePort 返回 URL 的显式端口，缺省时按协议取 80/443。
func effectivePort(parsed *url.URL) (int, error) {
	raw := parsed.Port()
	if raw == "" {
		if parsed.Scheme == "http" {
			return 80, nil
		}
		return 443, nil
	}
	port, err := strconv.Atoi(raw)
	if err != nil || port < 1 || port > 65535 {
		return 0, fmt.Errorf("%w: invalid port", ErrURLNotAllowed)
	}
	return port, nil
}

func portAllowed(port int, allowed []int) bool {
	for _, candidate := range allowed {
		if candidate == port {
			return true
		}
	}
	return false
}
