package webaccess

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"testing"
)

func TestIsBlockedAddr(t *testing.T) {
	tests := []struct {
		addr    string
		blocked bool
	}{
		{addr: "127.0.0.1", blocked: true},
		{addr: "10.0.0.1", blocked: true},
		{addr: "172.16.0.1", blocked: true},
		{addr: "192.168.1.1", blocked: true},
		{addr: "169.254.169.254", blocked: true},
		{addr: "100.100.100.200", blocked: true},
		{addr: "192.0.0.192", blocked: true},
		{addr: "::1", blocked: true},
		{addr: "fc00::1", blocked: true},
		{addr: "fe80::1", blocked: true},
		{addr: "224.0.0.1", blocked: true},
		{addr: "0.0.0.0", blocked: true},
		{addr: "::ffff:10.0.0.1", blocked: true},
		{addr: "8.8.8.8", blocked: false},
		{addr: "2001:4860:4860::8888", blocked: false},
	}

	for _, tt := range tests {
		t.Run(tt.addr, func(t *testing.T) {
			if got := IsBlockedAddr(netip.MustParseAddr(tt.addr)); got != tt.blocked {
				t.Fatalf("IsBlockedAddr(%s) = %v, want %v", tt.addr, got, tt.blocked)
			}
		})
	}
}

func TestSafeDialerPinsResolvedAddress(t *testing.T) {
	var dialedNetwork, dialedAddress string
	lookup := func(_ context.Context, host string) ([]netip.Addr, error) {
		if host != "example.com" {
			t.Fatalf("lookup host = %q, want example.com", host)
		}
		return []netip.Addr{netip.MustParseAddr("203.0.113.10")}, nil
	}
	dial := func(_ context.Context, network, address string) (net.Conn, error) {
		dialedNetwork, dialedAddress = network, address
		client, server := net.Pipe()
		server.Close()
		return client, nil
	}

	conn, err := NewSafeDialer(lookup, dial)(context.Background(), "tcp", "example.com:443")
	if err != nil {
		t.Fatalf("dial error = %v", err)
	}
	defer conn.Close()
	if dialedNetwork != "tcp" {
		t.Fatalf("dial network = %q, want tcp", dialedNetwork)
	}
	if dialedAddress != "203.0.113.10:443" {
		t.Fatalf("dial address = %q, want 203.0.113.10:443", dialedAddress)
	}
}

func TestSafeDialerSkipsBlockedAddresses(t *testing.T) {
	var dialedAddress string
	lookup := func(_ context.Context, _ string) ([]netip.Addr, error) {
		return []netip.Addr{
			netip.MustParseAddr("10.0.0.5"),
			netip.MustParseAddr("203.0.113.10"),
		}, nil
	}
	dial := func(_ context.Context, _, address string) (net.Conn, error) {
		dialedAddress = address
		client, server := net.Pipe()
		server.Close()
		return client, nil
	}

	conn, err := NewSafeDialer(lookup, dial)(context.Background(), "tcp", "example.com:443")
	if err != nil {
		t.Fatalf("dial error = %v", err)
	}
	defer conn.Close()
	if dialedAddress != "203.0.113.10:443" {
		t.Fatalf("dial address = %q, want 203.0.113.10:443", dialedAddress)
	}
}

func TestSafeDialerRejectsPrivateResolution(t *testing.T) {
	lookup := func(_ context.Context, _ string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("10.0.0.5")}, nil
	}
	dialed := false
	dial := func(_ context.Context, _, _ string) (net.Conn, error) {
		dialed = true
		return nil, errors.New("dial must not be called")
	}

	conn, err := NewSafeDialer(lookup, dial)(context.Background(), "tcp", "example.com:443")
	if err == nil {
		t.Fatal("dial error = nil, want error")
	}
	if !errors.Is(err, ErrURLNotAllowed) {
		t.Fatalf("dial error = %v, want ErrURLNotAllowed", err)
	}
	if dialed {
		t.Fatal("dial was called for a private address")
	}
	if conn != nil {
		t.Fatalf("conn = %v, want nil", conn)
	}
}
