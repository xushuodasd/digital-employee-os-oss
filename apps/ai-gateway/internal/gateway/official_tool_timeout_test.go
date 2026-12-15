package gateway

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/deos/ai-gateway/internal/config"
)

func TestOfficialToolTransportKeepsDialPolicy(t *testing.T) {
	client := newOfficialHTTPClient()
	t.Cleanup(client.CloseIdleConnections)
	base := client.Transport.(*officialTransport).Transport
	toolsClient := officialToolsHTTPClient(client)
	tools := toolsClient.Transport.(*http.Transport)
	if base == tools || base.ResponseHeaderTimeout != 30*time.Second || tools.ResponseHeaderTimeout != 90*time.Second {
		t.Fatalf("response header timeouts: normal %v, tools %v", base.ResponseHeaderTimeout, tools.ResponseHeaderTimeout)
	}
	if again := officialToolsHTTPClient(client); again.Transport != tools {
		t.Fatal("tool calls must share the same transport")
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	for _, transport := range []*http.Transport{base, tools} {
		if conn, err := transport.DialContext(t.Context(), "tcp", listener.Addr().String()); err == nil {
			conn.Close()
			t.Fatal("official dialer must reject loopback")
		}
	}
	if toolsClient.CheckRedirect(nil, nil) != http.ErrUseLastResponse {
		t.Fatal("tool client must keep the redirect policy")
	}
}

func TestOfficialBufferedToolsKeepRequestAndCallerDeadlines(t *testing.T) {
	store, err := config.OpenOfficialStore(filepath.Join(t.TempDir(), "models.json"), base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	capabilities := []string{"chat", "tools"}
	const modelID, routeID, vendorModel = "fixture-model", "fixture-route", "vendor/fixture"
	snapshot := config.OfficialSnapshot{
		Channels: []config.OfficialChannel{{
			ID: "provider", Name: "Provider", Protocol: "deepseek",
			Endpoints:   []config.OfficialEndpoint{{ID: "origin", URL: "https://fixture.example"}},
			Credentials: []config.OfficialCredential{{ID: "key", Label: "Fixture", EndpointID: "origin"}},
		}},
		Models: []config.OfficialModel{{
			ID: modelID, DisplayName: "Fixture", Capabilities: capabilities, MaxOutputTokens: 65_536, ContextTokens: 1_000_000,
			Prices: []config.OfficialPrice{{Capability: "chat", Unit: "input_tokens_1k", PointsMicros: 1000},
				{Capability: "chat", Unit: "output_tokens_1k", PointsMicros: 0},
				{Capability: "tools", Unit: "input_tokens_1k", PointsMicros: 1000}},
			Routes: []config.OfficialRouteConfig{{ID: routeID, ChannelID: "provider", EndpointID: "origin", CredentialID: "key",
				UpstreamModel: vendorModel, Capabilities: capabilities}},
		}},
	}
	if _, err := store.Save(snapshot); err != nil {
		t.Fatal(err)
	}
	if err := store.SetCredential("key", "synthetic-key", store.Snapshot().Revision); err != nil {
		t.Fatal(err)
	}
	for _, capability := range capabilities {
		_, target, err := store.Route(routeID)
		if err != nil {
			t.Fatal(err)
		}
		if err := store.VerifyRoute(routeID, capability, target.Version); err != nil {
			t.Fatal(err)
		}
	}
	snapshot = store.Snapshot()
	snapshot.Models[0].Enabled = true
	if _, err := store.Save(snapshot); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name, capability string
		stream           bool
		gateway, caller  time.Duration
		want             time.Duration
	}{
		{"buffered tools", "tools", false, 140 * time.Second, 150 * time.Second, 120 * time.Second},
		{"local gateway budget", "tools", false, 60 * time.Second, 150 * time.Second, 60 * time.Second},
		{"caller budget", "tools", false, 140 * time.Second, 15 * time.Second, 15 * time.Second},
		{"streaming tools", "tools", true, 140 * time.Second, 150 * time.Second, 45 * time.Second},
		{"ordinary chat", "chat", false, 140 * time.Second, 150 * time.Second, 45 * time.Second},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc := NewService(config.Config{Currency: "CNY", OfficialModels: store, RequestTimeout: tc.gateway}, nil, nil)
			bills := &officialBillingStub{}
			svc.SetBilling(config.BillingEnforce, bills)
			calls := 0
			svc.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
				calls++
				deadline, present := req.Context().Deadline()
				if remaining := time.Until(deadline); !present || remaining > tc.want || remaining < tc.want-2*time.Second {
					t.Fatalf("attempt deadline = %v, want %v", remaining, tc.want)
				}
				var input struct {
					Model     string `json:"model"`
					Stream    bool   `json:"stream"`
					MaxTokens int    `json:"max_output_tokens"`
				}
				if err := json.NewDecoder(req.Body).Decode(&input); err != nil || input.Model != vendorModel || input.Stream != tc.stream || input.MaxTokens != 65_536 {
					t.Fatalf("upstream payload = %+v, %v", input, err)
				}
				body := `{"status":"completed","output":[],"usage":{"input_tokens":40,"output_tokens":10}}`
				if tc.stream {
					body = "data: {\"type\":\"response.completed\",\"response\":" + body + "}\n\n"
				}
				return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
			})
			request := ChatRequest{Model: modelID, Messages: []Message{{Role: "user", Content: "Build a ledger"}}, officialCapability: tc.capability}
			ctx, cancel := context.WithTimeout(t.Context(), tc.caller)
			defer cancel()
			var sink StreamSink
			if tc.stream {
				sink = func(ChatChunk) error { return nil }
			}
			_, meta, failure := svc.run(ctx, Principal{OrgID: "tenant", UserID: "member"}, request, tc.name, tc.stream, sink)
			if failure != nil || calls != 1 || meta.RouteID != routeID || bills.reservation.RequestID != tc.name || bills.settlement.ActualMicros <= 0 {
				t.Fatalf("route=%q, calls=%d, failure=%v, settlement=%+v", meta.RouteID, calls, failure, bills.settlement)
			}
		})
	}
}
