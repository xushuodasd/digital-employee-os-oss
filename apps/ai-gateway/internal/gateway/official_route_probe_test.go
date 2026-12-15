package gateway

import (
	"encoding/base64"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/deos/ai-gateway/internal/config"
)

func TestOfficialChatRouteRequiresUsableMeteredStreamBeforePublish(t *testing.T) {
	const response = `{"id":"probe","status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"OK"}]}],"usage":{"input_tokens":6,"output_tokens":2,"total_tokens":8}}`
	const delta = "data: {\"type\":\"response.output_text.delta\",\"delta\":\"OK\"}\n\n"
	complete := func(result string) string {
		return "data: {\"type\":\"response.completed\",\"response\":" + result + "}\n\n"
	}
	for _, test := range []struct {
		name, streamBody, errorCode string
	}{
		{name: "JSON instead of SSE", streamBody: response, errorCode: "route_test_server"},
		{name: "truncated SSE", streamBody: delta, errorCode: "route_test_server"},
		{name: "omitted usage", streamBody: delta + complete(strings.Replace(response, `,"usage":{"input_tokens":6,"output_tokens":2,"total_tokens":8}`, "", 1)), errorCode: "route_test_usage_missing"},
		{name: "no streamed text", streamBody: complete(response), errorCode: "route_test_output_missing"},
		{name: "complete metered SSE", streamBody: delta + complete(response)},
	} {
		t.Run(test.name, func(t *testing.T) {
			store := newOfficialRouteProbeStore(t, "openai", "chat")
			svc := NewService(config.Config{OfficialModels: store}, nil, nil)
			var standard, streaming int
			svc.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
				payload, err := io.ReadAll(req.Body)
				if err != nil {
					t.Fatal(err)
				}
				body := response
				if strings.Contains(string(payload), `"stream":true`) {
					streaming++
					body = test.streamBody
				} else {
					standard++
				}
				return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
			})
			_, failure := svc.TestOfficialRoute(t.Context(), "probe-route", "chat")
			snapshot := store.Snapshot()
			snapshot.Models[0].Enabled = true
			_, publishErr := store.Save(snapshot)
			canPublish := test.errorCode == ""
			if (publishErr == nil) != canPublish || (failure == nil) != canPublish || (failure != nil && failure.Code != test.errorCode) {
				t.Fatalf("publish allowed = %t, probe error = %v, want publish allowed = %t and error code %q", publishErr == nil, failure, canPublish, test.errorCode)
			}
			if standard != 1 || streaming != 1 {
				t.Fatalf("requests = %d non-streaming and %d streaming, want one of each", standard, streaming)
			}
		})
	}
}

func TestQwenReasoningRouteProbeSendsOneNativeStreamRequest(t *testing.T) {
	store := newOfficialRouteProbeStore(t, "qwen", "reasoning")
	svc := NewService(config.Config{OfficialModels: store}, nil, nil)
	requests := 0
	svc.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		requests++
		if req.Header.Get("X-DashScope-SSE") != "enable" {
			t.Fatal("reasoning route must request DashScope SSE")
		}
		stream := "data: " + `{"output":{"choices":[{"message":{"content":"OK"},"finish_reason":"null"}]}}` + "\n\n" +
			"data: " + `{"output":{"choices":[{"message":{"content":""},"finish_reason":"stop"}]},"usage":{"input_tokens":6,"output_tokens":2}}` + "\n\n"
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(stream))}, nil
	})
	if _, failure := svc.TestOfficialRoute(t.Context(), "probe-route", "reasoning"); failure != nil || requests != 1 {
		t.Fatalf("reasoning probe sent %d requests and returned %v", requests, failure)
	}
}

func newOfficialRouteProbeStore(t *testing.T, protocol, capability string) *config.OfficialStore {
	t.Helper()
	store, err := config.OpenOfficialStore(filepath.Join(t.TempDir(), "official.json"), base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	snapshot := config.OfficialSnapshot{
		Channels: []config.OfficialChannel{{ID: "provider", Name: "Provider", Protocol: protocol,
			Endpoints:   []config.OfficialEndpoint{{ID: "endpoint", URL: "https://provider.example"}},
			Credentials: []config.OfficialCredential{{ID: "credential", Label: "Probe", EndpointID: "endpoint"}},
		}},
		Models: []config.OfficialModel{{ID: "probe-model", DisplayName: "Probe Model", MaxOutputTokens: 128, Capabilities: []string{capability},
			Prices: []config.OfficialPrice{{Capability: capability, Unit: "input_tokens_1k", PointsMicros: 10},
				{Capability: capability, Unit: "output_tokens_1k", PointsMicros: 10}},
			Routes: []config.OfficialRouteConfig{{ID: "probe-route", ChannelID: "provider", EndpointID: "endpoint",
				CredentialID: "credential", UpstreamModel: "probe-model", Capabilities: []string{capability}}},
		}},
	}
	if _, err := store.Save(snapshot); err != nil {
		t.Fatal(err)
	}
	if err := store.SetCredential("credential", "synthetic-probe-key", store.Snapshot().Revision); err != nil {
		t.Fatal(err)
	}
	return store
}
