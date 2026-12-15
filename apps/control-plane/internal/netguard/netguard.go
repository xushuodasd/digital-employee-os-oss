package netguard

import (
	"fmt"
	"net"
	"net/url"
)

const maxURLLength = 2048

// ValidatePublicURL 校验外发 URL。默认拒绝内网、回环、链路本地与元数据地址，
// 防止 Webhook 配置成为 SSRF 入口；本地开发可通过 allowPrivate 显式放开。
func ValidatePublicURL(raw string, allowPrivate bool) error {
	if raw == "" {
		return fmt.Errorf("回调地址不能为空")
	}
	if len(raw) > maxURLLength {
		return fmt.Errorf("回调地址过长")
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" {
		return fmt.Errorf("回调地址格式无效")
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return fmt.Errorf("回调地址只支持 http/https")
	}
	if parsed.User != nil {
		return fmt.Errorf("回调地址不能包含用户信息")
	}
	if allowPrivate {
		return nil
	}
	host := parsed.Hostname()
	if host == "" {
		return fmt.Errorf("回调地址缺少主机名")
	}
	addresses, err := net.LookupIP(host)
	if err != nil || len(addresses) == 0 {
		return fmt.Errorf("回调地址无法解析")
	}
	for _, address := range addresses {
		if !IsPublicIP(address) {
			return fmt.Errorf("回调地址不能指向内网、回环或链路本地地址")
		}
	}
	return nil
}

// IsPublicIP 判断地址是否为可外发的公网 IP。
func IsPublicIP(ip net.IP) bool {
	if ip == nil || ip.IsLoopback() || ip.IsPrivate() || ip.IsUnspecified() ||
		ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsInterfaceLocalMulticast() || ip.IsMulticast() {
		return false
	}
	// IPv6 唯一本地地址 fc00::/7。
	if len(ip) == net.IPv6len && ip[0]&0xfe == 0xfc {
		return false
	}
	if ip4 := ip.To4(); ip4 != nil {
		// 共享地址空间 100.64.0.0/10：运营商级 NAT，且包含阿里云元数据
		// 100.100.100.200。
		if ip4[0] == 100 && ip4[1]&0xc0 == 0x40 {
			return false
		}
		// IETF 协议分配 192.0.0.0/24：包含 Oracle 元数据 192.0.0.192。
		if ip4[0] == 192 && ip4[1] == 0 && ip4[2] == 0 {
			return false
		}
	}
	return true
}
