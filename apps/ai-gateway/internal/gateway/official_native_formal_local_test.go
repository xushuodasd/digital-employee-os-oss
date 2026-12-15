//go:build formal_local

package gateway

import (
	"context"
	"crypto/x509"
	"errors"
	"net"
	"net/http"
	"os"
	"testing"
)

func TestFormalOfficialTransportDialsOnlyTheFixture(t *testing.T) {
	transport := &http.Transport{}
	var calls []string
	dial := func(_ context.Context, _, address string) (net.Conn, error) {
		calls = append(calls, address)
		return nil, os.ErrDeadlineExceeded
	}
	configureFormalFixtureTransport(transport, x509.NewCertPool(), dial)
	for _, address := range []string{"api.example.com:443", "127.0.0.1:8443", "deos-formal-fixture:443"} {
		if _, err := transport.DialContext(t.Context(), "tcp", address); err == nil || errors.Is(err, os.ErrDeadlineExceeded) {
			t.Fatalf("formal fixture transport dialed %s: %v", address, err)
		}
	}
	if _, err := transport.DialContext(t.Context(), "tcp", "deos-formal-fixture:8443"); !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatalf("formal fixture transport did not use the fixture: %v", err)
	}
	if _, err := transport.DialContext(t.Context(), "tcp", "cdn.hailuoai.com:443"); !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatalf("formal fixture transport did not route the video through the fixture: %v", err)
	}
	if len(calls) != 2 || calls[0] != formalFixtureAddress || calls[1] != formalFixtureAddress {
		t.Fatalf("formal fixture dial destinations = %v", calls)
	}
	if transport.TLSClientConfig.ServerName != "deos-formal-fixture" ||
		transport.TLSClientConfig.InsecureSkipVerify || transport.TLSClientConfig.RootCAs == nil {
		t.Fatal("formal fixture transport did not pin its name and certificate trust")
	}
}
