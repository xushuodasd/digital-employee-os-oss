package webaccess

import (
	"context"
	"fmt"
	"net"
	"net/netip"

	"github.com/deos/control-plane/internal/netguard"
)

// metadataAddr 是云厂商通用的链路本地元数据地址。链路本地范围已由
// netguard.IsPublicIP 拒绝，这里显式保留以固定这条安全约束。
var metadataAddr = netip.AddrFrom4([4]byte{169, 254, 169, 254})

// IsBlockedAddr 判断解析得到的地址是否禁止拨号：统一复用
// netguard.IsPublicIP，并显式拒绝云元数据地址。
func IsBlockedAddr(addr netip.Addr) bool {
	addr = addr.Unmap()
	if addr == metadataAddr {
		return true
	}
	return !netguard.IsPublicIP(net.IP(addr.AsSlice()))
}

// NewSafeDialer 返回一个只连接已解析公网地址的拨号函数。
//
// 主机名在这里解析一次，连接固定使用校验通过的 IP，后续不会再次解析，
// 避免 DNS 重绑定把请求带到内网。注入的 dial 必须直连且不读取环境代理
// 设置；传入的拨号器自己也不接触代理配置。
func NewSafeDialer(lookup func(context.Context, string) ([]netip.Addr, error), dial func(context.Context, string, string) (net.Conn, error)) func(context.Context, string, string) (net.Conn, error) {
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, fmt.Errorf("%w: invalid dial address %q", ErrURLNotAllowed, address)
		}
		addrs, err := lookup(ctx, host)
		if err != nil {
			return nil, fmt.Errorf("resolve %q: %w", host, err)
		}
		for _, addr := range addrs {
			if IsBlockedAddr(addr) {
				continue
			}
			return dial(ctx, network, net.JoinHostPort(addr.Unmap().String(), port))
		}
		return nil, fmt.Errorf("%w: private address", ErrURLNotAllowed)
	}
}
