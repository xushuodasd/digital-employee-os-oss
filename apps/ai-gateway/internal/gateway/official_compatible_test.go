package gateway

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/deos/ai-gateway/internal/config"
)

func TestCompatibleCatalogProbeAndChat(t *testing.T) {
	const upstream = "z.ai/glm-test"
	const origin = "https://relay.example/api/v1"
	const fixtureKey = "synthetic-provider-test"
	store, err := config.OpenOfficialStore(filepath.Join(t.TempDir(), "models.json"), base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	prices := []config.OfficialPrice{{Capability: "chat", Unit: "input_tokens_1k", PointsMicros: 1_000_000}, {Capability: "chat", Unit: "output_tokens_1k", PointsMicros: 2_000_000}}
	channel := config.OfficialChannel{ID: "relay", Name: "Relay", Protocol: "openai_compatible", Endpoints: []config.OfficialEndpoint{{ID: "base", URL: origin}}, Credentials: []config.OfficialCredential{{ID: "key", Label: "source", EndpointID: "base"}}}
	route := config.OfficialRouteConfig{ID: "relay-chat", ChannelID: "relay", EndpointID: "base", CredentialID: "key", UpstreamModel: upstream, Capabilities: []string{"chat"}}
	model := config.OfficialModel{ID: "public-chat", DisplayName: "Public Chat", MaxOutputTokens: 128, Capabilities: []string{"chat"}, Prices: prices, Routes: []config.OfficialRouteConfig{route}}
	if _, err := store.Save(config.OfficialSnapshot{Channels: []config.OfficialChannel{channel}, Models: []config.OfficialModel{model}}); err != nil {
		t.Fatal(err)
	}
	if err := store.SetCredential("key", fixtureKey, store.Snapshot().Revision); err != nil {
		t.Fatal(err)
	}
	svc := NewService(config.Config{Currency: "CNY", OfficialModels: store}, nil, nil)
	bills := &officialBillingStub{}
	svc.SetBilling(config.BillingEnforce, bills)
	calls := 0
	denied := true
	svc.officialHTTP.Transport = officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		if req.Header.Get("Authorization") != "Bearer "+fixtureKey || req.URL.Host != "relay.example" {
			t.Fatal("wrong credential binding")
		}
		status := 200
		var body string
		switch req.URL.Path {
		case "/api/v1/models":
			if req.Method != http.MethodGet {
				t.Fatal("catalog must be a GET")
			}
			body = `{"data":[{"id":"deepseek/deepseek-flash"},{"id":"z.ai/glm-test"},{"id":"minimax/synthetic"}]}`
		case "/api/v1/chat/completions":
			calls++
			var data struct {
				Model         string
				Messages      []json.RawMessage
				Stream        bool
				StreamOptions *StreamOptions `json:"stream_options"`
			}
			if req.Method != http.MethodPost || json.NewDecoder(req.Body).Decode(&data) != nil || data.Model != upstream || len(data.Messages) == 0 {
				t.Fatal("unexpected Chat Completions body")
			}
			if denied {
				status = 401
				body = "private " + fixtureKey
				break
			}
			if data.Stream {
				if data.StreamOptions == nil || !data.StreamOptions.IncludeUsage {
					t.Fatal("stream omitted usage request")
				}
				body = "data: " + `{"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}` + "\n\n" +
					"data: " + `{"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3,"total_tokens":15}}` + "\n\ndata: [DONE]\n\n"
			} else {
				if data.StreamOptions != nil {
					t.Fatal("stream options in non-stream request")
				}
				body = `{"choices":[{"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":3,"total_tokens":15}}`
			}
		default:
			t.Fatal("unexpected upstream route", req.URL.Path)
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	catalog, fail := svc.DiscoverOfficialModels(t.Context(), "key")
	if fail != nil || !slices.Equal(catalog, []string{"deepseek/deepseek-flash", "minimax/synthetic", upstream}) {
		t.Fatalf("mixed catalog %v, error %v", catalog, fail)
	}
	if _, fail := svc.TestOfficialRoute(t.Context(), "relay-chat", "chat"); fail == nil || strings.Contains(fail.Message, fixtureKey) || strings.Contains(fail.Message, "private") {
		t.Fatal("unauthorized probe succeeded or echoed upstream details")
	}
	denied = false
	if _, fail := svc.TestOfficialRoute(t.Context(), "relay-chat", "chat"); fail != nil {
		t.Fatal(fail)
	}
	edit := store.Snapshot()
	edit.Models[0].Enabled = true
	if _, err := store.Save(edit); err != nil {
		t.Fatal(err)
	}
	tenant := Principal{OrgID: "tenant", UserID: "operator"}
	req := ChatRequest{Model: "public-chat", Messages: []Message{{Role: "user", Content: "hello"}}, MaxTokens: 64}
	res, _, failure := svc.Chat(t.Context(), tenant, req, "tenant-1")
	if failure != nil || res.Choices[0].Message.Content != "ok" || res.Usage.PromptTokens != 12 || res.Usage.CompletionTokens != 3 || bills.settlement.ActualMicros != 180 {
		t.Fatalf("chat settlement: %+v %v", bills.settlement, failure)
	}
	var reply strings.Builder
	_, failure = svc.ChatStream(t.Context(), tenant, req, "tenant-2", func(chunk ChatChunk) error {
		if len(chunk.Choices) > 0 {
			reply.WriteString(chunk.Choices[0].Delta.Content)
		}
		return nil
	})
	if failure != nil || reply.String() != "ok" || bills.settlement.ActualMicros != 180 || calls != 5 {
		t.Fatalf("stream settlement/calls %+v, %d, %v", bills.settlement, calls, failure)
	}
}

func TestCompatibleResourceUsesConfiguredAPIRoot(t *testing.T) {
	for _, root := range []string{"https://relay.example", "https://relay.example/v1", "https://relay.example/api/v1/", "https://relay.example/custom"} {
		for _, resource := range []string{"/models", "/chat/completions"} {
			endpoint, err := nativeURL(root, compatibleResource(root, resource))
			want := strings.TrimRight(root, "/") + resource
			if root == "https://relay.example" {
				want = root + "/v1" + resource
			}
			if err != nil || endpoint != want {
				t.Fatalf("%s: got %s, want %s", root, endpoint, want)
			}
		}
	}
}

// The usage-only final SSE event and the non-streaming response use the same billing fields.
func TestCompatibleChatRequiresBothUsageFields(t *testing.T) {
	for _, tc := range []struct {
		name, usage string
		valid       bool
	}{
		{"absent", "", false}, {"total only", `,"usage":{"total_tokens":5}`, false},
		{"missing input", `,"usage":{"completion_tokens":1,"total_tokens":5}`, false},
		{"missing output", `,"usage":{"prompt_tokens":4,"total_tokens":5}`, false},
		{"explicit zero and computed total", `,"usage":{"prompt_tokens":4,"completion_tokens":0}`, true},
		{"both zero without a positive total", `,"usage":{"prompt_tokens":0,"completion_tokens":0}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, stream := range []bool{false, true} {
				client := &http.Client{Transport: officialHTTPFunc(func(*http.Request) (*http.Response, error) {
					body := `{"choices":[{"message":{"content":"ok"},"finish_reason":"stop"}]` + tc.usage + "}"
					if stream {
						body = "data: " + `{"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}` + "\n\n"
						if tc.usage != "" {
							body += "data: " + `{"choices":[]` + tc.usage + "}\n\n"
						}
						body += "data: " + `{"choices":[],"usage":{"total_tokens":0}}` + "\n\n"
						body += "data: [DONE]\n\n"
					}
					return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
				})}
				native := nativeUpstream{target: config.OfficialTarget{Protocol: "openai_compatible", URL: "https://relay.example"}, client: client}
				var sink StreamSink
				if stream {
					sink = func(ChatChunk) error { return nil }
				}
				result, err := native.chat(t.Context(), "brand/model", &ChatRequest{Messages: []Message{{Role: "user", Content: "test"}}}, sink)
				if (err == nil) != tc.valid {
					t.Errorf("stream=%v err=%v", stream, err)
				}
				if tc.valid && (result == nil || result.Usage.CompletionTokens != 0 || result.Usage.TotalTokens != 4) {
					t.Fatal("valid token counts were lost")
				}
			}
		})
	}
}

func TestCompatibleChatToolsAndImageInputs(t *testing.T) {
	req := ChatRequest{Messages: []Message{{Role: "user", Content: "Describe this image"}}, officialFiles: []OfficialFile{{Name: "picture.png", MimeType: "image/png", Data: []byte{1, 2, 3}}}, Tools: json.RawMessage(`[{"type":"function","function":{"name":"work.describe","parameters":{"type":"object"}}}]`), ToolChoice: json.RawMessage(`{"type":"function","function":{"name":"work.describe"}}`)}
	native := nativeUpstream{target: config.OfficialTarget{Protocol: "openai_compatible", URL: "https://relay.example"}, client: &http.Client{Transport: officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
		var request struct {
			Messages []struct {
				Content []struct {
					Type  string
					Image struct{ URL string } `json:"image_url"`
				}
			}
			Tools  []ToolCall
			Choice ToolCall `json:"tool_choice"`
		}
		if json.NewDecoder(req.Body).Decode(&request) != nil || len(request.Messages) != 1 || len(request.Messages[0].Content) != 2 || request.Messages[0].Content[1].Image.URL != "data:image/png;base64,AQID" || len(request.Tools) != 1 {
			t.Fatal("missing standard tool or image payload")
		}
		name := request.Tools[0].Function.Name
		if name == "work.describe" || name != request.Choice.Function.Name {
			t.Fatal("forced tool and declaration names differ")
		}
		body := `{"choices":[{"message":{"tool_calls":[{"type":"function","function":{"name":"` + name + `","arguments":"{}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":6,"completion_tokens":3}}`
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}}
	res, err := native.Chat(t.Context(), "brand/model", &req)
	if err != nil || len(res.ToolCalls) != 1 || res.ToolCalls[0].Function.Name != "work.describe" {
		t.Fatalf("tool call was not round-tripped: %v", err)
	}
	if nativeCapabilitySupported("openai_compatible", "reasoning") || nativeCapabilitySupported("openai_compatible", "web_search") {
		t.Fatal("unimplemented capabilities advertised")
	}
}
