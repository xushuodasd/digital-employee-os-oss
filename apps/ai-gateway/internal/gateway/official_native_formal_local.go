//go:build formal_local

package gateway

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/http"
	"os"
	"time"
)

const formalFixtureHost = "deos-formal-fixture"
const formalFixtureAddress = formalFixtureHost + ":8443"

func configureOfficialTransport(transport *http.Transport) {
	roots := x509.NewCertPool()
	// An absent or invalid certificate leaves the pool empty and TLS closed.
	if pem, err := os.ReadFile("/formal-fixture/tls/ca.pem"); err == nil {
		roots.AppendCertsFromPEM(pem)
	}
	dialer := &net.Dialer{Timeout: 8 * time.Second, KeepAlive: 30 * time.Second}
	configureFormalFixtureTransport(transport, roots, dialer.DialContext)
}

func configureFormalFixtureTransport(
	transport *http.Transport, roots *x509.CertPool,
	dial func(context.Context, string, string) (net.Conn, error),
) {
	transport.TLSClientConfig = &tls.Config{
		MinVersion: tls.VersionTLS12, RootCAs: roots, ServerName: formalFixtureHost,
	}
	transport.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		if address != formalFixtureAddress && address != minimaxVideoDownloadHost+":443" {
			return nil, errors.New("formal local gateway can dial only its certified fixture")
		}
		// Keep the provider's production download URL checks while serving the
		// approved CDN host from the same certificate-pinned local fixture.
		return dial(ctx, network, formalFixtureAddress)
	}
}
