//go:build !formal_local

package gateway

import "net/http"

func configureOfficialTransport(*http.Transport) {}
