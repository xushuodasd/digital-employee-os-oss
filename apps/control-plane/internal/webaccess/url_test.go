package webaccess

import (
	"errors"
	"testing"
)

func TestValidateTarget(t *testing.T) {
	ports := []int{80, 443}
	tests := []struct {
		name      string
		raw       string
		allowHTTP bool
		wantHost  string
		wantErr   bool
	}{
		{name: "https with path", raw: "https://example.com/a", wantHost: "example.com"},
		{name: "https explicit default port", raw: "https://example.com:443/", wantHost: "example.com"},
		{name: "http when allowed", raw: "http://example.com/", allowHTTP: true, wantHost: "example.com"},
		{name: "ipv6 literal", raw: "https://[2001:db8::1]/", wantHost: "2001:db8::1"},
		{name: "file scheme", raw: "file:///etc/passwd", wantErr: true},
		{name: "ftp scheme", raw: "ftp://example.com/", wantErr: true},
		{name: "userinfo", raw: "https://user:pass@example.com/", wantErr: true},
		{name: "http when disallowed", raw: "http://example.com/", wantErr: true},
		{name: "port not allowed", raw: "https://example.com:8080/", wantErr: true},
		{name: "ipv4 loopback", raw: "https://127.0.0.1/", wantErr: true},
		{name: "ipv4 private", raw: "https://10.1.2.3/", wantErr: true},
		{name: "ipv6 loopback", raw: "https://[::1]/", wantErr: true},
		{name: "ipv4 link local metadata", raw: "https://169.254.169.254/", wantErr: true},
		{name: "empty", raw: "", wantErr: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := ValidateTarget(tt.raw, tt.allowHTTP, ports)
			if tt.wantErr {
				if err == nil {
					t.Fatalf("ValidateTarget(%q) = %v, want error", tt.raw, got)
				}
				if !errors.Is(err, ErrURLNotAllowed) {
					t.Fatalf("ValidateTarget(%q) error = %v, want ErrURLNotAllowed", tt.raw, err)
				}
				return
			}
			if err != nil {
				t.Fatalf("ValidateTarget(%q) error = %v", tt.raw, err)
			}
			if got == nil {
				t.Fatalf("ValidateTarget(%q) returned nil URL", tt.raw)
			}
			if got.Hostname() != tt.wantHost {
				t.Fatalf("ValidateTarget(%q) host = %q, want %q", tt.raw, got.Hostname(), tt.wantHost)
			}
		})
	}
}
