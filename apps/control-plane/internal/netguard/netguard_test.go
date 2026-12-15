package netguard

import (
	"net"
	"testing"
)

func TestIsPublicIP(t *testing.T) {
	tests := []struct {
		ip     string
		public bool
	}{
		{ip: "8.8.8.8", public: true},
		{ip: "2001:4860:4860::8888", public: true},
		{ip: "100.128.0.1", public: true},
		{ip: "192.0.1.1", public: true},
		{ip: "127.0.0.1", public: false},
		{ip: "10.0.0.1", public: false},
		{ip: "172.16.0.1", public: false},
		{ip: "192.168.1.1", public: false},
		{ip: "169.254.169.254", public: false},
		{ip: "100.64.0.1", public: false},
		{ip: "100.127.255.255", public: false},
		{ip: "100.100.100.200", public: false},
		{ip: "192.0.0.1", public: false},
		{ip: "192.0.0.192", public: false},
		{ip: "::1", public: false},
		{ip: "fc00::1", public: false},
		{ip: "fe80::1", public: false},
		{ip: "224.0.0.1", public: false},
		{ip: "0.0.0.0", public: false},
	}

	for _, tt := range tests {
		t.Run(tt.ip, func(t *testing.T) {
			ip := net.ParseIP(tt.ip)
			if ip == nil {
				t.Fatalf("net.ParseIP(%q) = nil", tt.ip)
			}
			if got := IsPublicIP(ip); got != tt.public {
				t.Fatalf("IsPublicIP(%s) = %v, want %v", tt.ip, got, tt.public)
			}
		})
	}
}
