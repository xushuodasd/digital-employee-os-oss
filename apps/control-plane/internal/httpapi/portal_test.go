package httpapi

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/store"
)

func TestPublicPortalExplicitResponseAndGatewayBoundaries(t *testing.T) {
	const available = `{"models":[{"id":"public-chat","displayName":"Cloud chat","currency":"CNY","inputMicrosPer1K":100,"outputMicrosPer1K":250}],"modelsAvailable":true,"desktopDownloadUrl":"https://downloads.example.test/qiyao.exe"}`
	const empty = `{"models":[],"modelsAvailable":true,"desktopDownloadUrl":"https://downloads.example.test/qiyao.exe"}`
	const unavailable = `{"models":[],"modelsAvailable":false,"desktopDownloadUrl":"https://downloads.example.test/qiyao.exe"}`
	var redirected atomic.Bool
	redirect := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		redirected.Store(true)
	}))
	defer redirect.Close()

	for _, tc := range []struct {
		name, body, want string
		status           int
	}{
		{"public projection", `{"models":[{"id":"public-chat","displayName":"Cloud chat","currency":"CNY","inputMicrosPer1K":100,"outputMicrosPer1K":250,"upstream":"secret-route","upstreamCost":98}],"secret":"test-secret-field"}`, available, http.StatusOK},
		{"reachable but empty", `{"models":[]}`, empty, http.StatusOK},
		{"wrong response shape", `{"models":null}`, unavailable, http.StatusOK},
		{"missing price", `{"models":[{"id":"public-chat","displayName":"Cloud chat","currency":"CNY","outputMicrosPer1K":250}]}`, unavailable, http.StatusOK},
		{"invalid price", `{"models":[{"id":"public-chat","displayName":"Cloud chat","currency":"CNY","inputMicrosPer1K":-1,"outputMicrosPer1K":250}]}`, unavailable, http.StatusOK},
		{"malformed response", `{"models":[`, unavailable, http.StatusOK},
		{"gateway failure", `internal details`, unavailable, http.StatusBadGateway},
		{"gateway body too large", `{"models":[]}` + strings.Repeat(" ", 256<<10), unavailable, http.StatusOK},
		{"gateway redirect", ``, unavailable, http.StatusTemporaryRedirect},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.URL.Path != "/internal/v1/catalog/models" || r.URL.RawQuery != "" || r.Header.Get("X-Internal-Token") != internalToken {
					t.Error("gateway request does not match the private catalog contract")
				}
				if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
					t.Error("visitor credentials forwarded to gateway")
				}
				if tc.status == http.StatusTemporaryRedirect {
					w.Header().Set("Location", redirect.URL)
				}
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer gateway.Close()
			router := NewRouter(slog.Default(), store.NewMemory(), auth.NewManager(testSecret, time.Minute), internalToken, 12, gateway.URL,
				WithPortalDownloadURL("https://downloads.example.test/qiyao.exe"))
			req := httptest.NewRequest(http.MethodGet, "/v1/public/portal?orgId=foreign", nil)
			req.Header.Set("Cookie", "test_visitor=private")
			req.Header.Set("X-Internal-Token", "untrusted-visitor-value")
			if tc.name == "public projection" {
				req.Header.Set("Authorization", "Bearer untrusted-visitor-value")
			}
			recorder := httptest.NewRecorder()
			router.ServeHTTP(recorder, req)
			if recorder.Code != http.StatusOK || strings.TrimSpace(recorder.Body.String()) != tc.want {
				t.Fatalf("portal: %d %s", recorder.Code, recorder.Body)
			}
			if recorder.Header().Get("Cache-Control") != "no-store" {
				t.Fatal("portal response must not be cached")
			}
		})
	}
	if redirected.Load() {
		t.Fatal("gateway catalog redirected the private token to another host")
	}
}

func TestPublicPortalGatewayTimeout(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	}))
	defer gateway.Close()
	router := NewRouter(slog.Default(), store.NewMemory(), auth.NewManager(testSecret, time.Minute), internalToken, 12, gateway.URL)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequestWithContext(ctx, http.MethodGet, "/v1/public/portal", nil))
	if recorder.Code != http.StatusOK || strings.TrimSpace(recorder.Body.String()) != `{"models":[],"modelsAvailable":false}` || ctx.Err() != nil {
		t.Fatalf("portal: %d %s (%v)", recorder.Code, recorder.Body, ctx.Err())
	}
}

func TestPublicPortalWithoutGatewayAndProtectedTopUp(t *testing.T) {
	router := NewRouter(slog.Default(), store.NewMemory(), auth.NewManager(testSecret, time.Minute), "", 12, "")
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/v1/public/portal", nil))
	if recorder.Code != http.StatusOK || strings.TrimSpace(recorder.Body.String()) != `{"models":[],"modelsAvailable":false}` {
		t.Fatalf("portal: %d %s", recorder.Code, recorder.Body)
	}
	recorder = httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/v1/orgs/"+demoOrgID+"/billing/topup", strings.NewReader(`{"amountMicros":1}`)))
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous manual top-up: %d %s", recorder.Code, recorder.Body)
	}
}
