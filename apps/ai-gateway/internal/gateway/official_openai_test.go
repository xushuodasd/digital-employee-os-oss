package gateway

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/deos/ai-gateway/internal/config"
)

func mockOfficialOpenAI(t *testing.T, respond func(*http.Request) (string, http.Header)) nativeUpstream {
	t.Helper()
	return nativeUpstream{
		target: config.OfficialTarget{Protocol: "openai", URL: "https://openai.example/v1", APIKey: "mock-key"},
		client: &http.Client{Transport: officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
			if req.Method != http.MethodPost || req.Header.Get("Authorization") != "Bearer mock-key" {
				t.Fatalf("unexpected upstream request: %s %s", req.Method, req.URL)
			}
			body, headers := respond(req)
			return &http.Response{StatusCode: http.StatusOK, Header: headers, Body: io.NopCloser(strings.NewReader(body))}, nil
		})},
	}
}

func TestOfficialOpenAIFunctionNamesRoundTrip(t *testing.T) {
	for _, streaming := range []bool{false, true} {
		t.Run(fmt.Sprintf("stream=%v", streaming), func(t *testing.T) {
			const originalName = "bids.search"
			upstream := mockOfficialOpenAI(t, func(req *http.Request) (string, http.Header) {
				var body struct {
					Input []struct {
						Type   string `json:"type"`
						Name   string `json:"name"`
						CallID string `json:"call_id"`
					} `json:"input"`
					Tools []struct {
						Name string `json:"name"`
					} `json:"tools"`
					ToolChoice struct {
						Name string `json:"name"`
					} `json:"tool_choice"`
				}
				if req.URL.Path != "/v1/responses" || json.NewDecoder(req.Body).Decode(&body) != nil ||
					len(body.Tools) != 2 || len(body.Input) != 3 {
					t.Fatalf("invalid Responses request: %s %+v", req.URL, body)
				}
				alias := body.Tools[0].Name
				if !regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`).MatchString(alias) ||
					body.Tools[1].Name != "bids_search" || body.Tools[1].Name == alias ||
					body.ToolChoice.Name != alias || body.Input[1].Type != "function_call" ||
					body.Input[1].Name != alias || body.Input[2].Type != "function_call_output" ||
					body.Input[2].CallID != "call_previous" {
					t.Fatalf("incorrect function mapping: %+v", body)
				}
				item := fmt.Sprintf(`{"type":"function_call","id":"fc_mock","call_id":"call_mock","name":%q,"arguments":"{}","status":"completed"}`, alias)
				response := fmt.Sprintf(`{"id":"resp_mock","status":"completed","output":[{"type":"reasoning"},%s],"usage":{"input_tokens":11,"output_tokens":7,"total_tokens":18}}`, item)
				if !streaming {
					return response, nil
				}
				initialItem := strings.Replace(item, `"arguments":"{}"`, `"arguments":""`, 1)
				return fmt.Sprintf("data: {\"type\":\"response.output_item.added\",\"output_index\":1,\"item\":%s}\n\n"+
					"data: {\"type\":\"response.function_call_arguments.delta\",\"output_index\":1,\"delta\":\"{}\"}\n\n"+
					"data: {\"type\":\"response.completed\",\"response\":%s}\n\n", initialItem, response), nil
			})
			req := &ChatRequest{
				Messages: []Message{
					{Role: "user", Content: "Search bids."},
					{Role: "assistant", ToolCalls: []ToolCall{{ID: "call_previous", Function: ToolFunction{Name: originalName, Arguments: "{}"}}}},
					{Role: "tool", ToolCallID: "call_previous", Content: "[]"},
				},
				Tools: json.RawMessage(`[
					{"type":"function","function":{"name":"bids.search","parameters":{"type":"object","properties":{}}}},
					{"type":"function","function":{"name":"bids_search","parameters":{"type":"object","properties":{}}}}]`),
				ToolChoice: json.RawMessage(`{"type":"function","function":{"name":"bids.search"}}`),
			}
			var chunks []ToolCall
			var sink StreamSink
			if streaming {
				sink = func(chunk ChatChunk) error {
					chunks = append(chunks, chunk.Choices[0].Delta.ToolCalls...)
					return nil
				}
			}
			result, err := upstream.chat(t.Context(), "gpt-example", req, sink)
			if err != nil || result.FinishReason != "tool_calls" || len(result.ToolCalls) != 1 ||
				result.ToolCalls[0].Function.Name != originalName || result.Usage.TotalTokens != 18 {
				t.Fatalf("incorrect tool response: %+v %v", result, err)
			}
			if streaming && (len(chunks) != 2 || chunks[0].Function.Name != originalName ||
				chunks[0].Index == nil || chunks[1].Index == nil ||
				*chunks[0].Index != 0 || *chunks[1].Index != 0 || chunks[1].Function.Arguments != "{}") {
				t.Fatalf("incorrect tool deltas: %+v", chunks)
			}
		})
	}
}

func TestOfficialOpenAITranscriptionAccountsForWAVWithoutUpstreamDuration(t *testing.T) {
	wav := probeWAV()
	upstream := mockOfficialOpenAI(t, func(req *http.Request) (string, http.Header) {
		if req.URL.Path != "/v1/audio/transcriptions" || req.ParseMultipartForm(1<<20) != nil {
			t.Fatalf("incorrect transcription request: %s", req.URL)
		}
		file, header, err := req.FormFile("file")
		if err != nil {
			t.Fatal(err)
		}
		defer file.Close()
		data, err := io.ReadAll(file)
		if err != nil || string(data) != string(wav) || header.Filename != "录音.wav" ||
			header.Header.Get("Content-Disposition") != `form-data; name="file"; filename="录音.wav"` ||
			header.Header.Get("Content-Type") != "audio/wav" || req.FormValue("model") != "gpt-transcribe" {
			t.Fatalf("incorrect multipart transcription input: filename %q, headers %v, size %d", header.Filename, header.Header, len(data))
		}
		return `{"text":"Bonjour.","languages":[{"code":"fr"}]}`, http.Header{"X-Request-Id": {"req_mock"}}
	})
	output, usage, providerID, err := upstream.media(t.Context(), "gpt-transcribe", "transcription",
		OfficialInput{Attachments: []OfficialFile{{Name: "录音.wav", MimeType: "audio/wav", Data: wav}}})
	if err != nil || output.Text != "Bonjour." || providerID != "req_mock" || usage["call"] != 1 || usage["minute"] != 1.0/60 {
		t.Fatalf("incorrect transcription output: %+v %v %q %v", output, usage, providerID, err)
	}
}

func TestOfficialOpenAIWebSearchUsesBillableRequests(t *testing.T) {
	reported := `"tool_usage":{"web_search":{"num_requests":2}},`
	upstream := mockOfficialOpenAI(t, func(req *http.Request) (string, http.Header) {
		var body struct {
			MaxToolCalls int `json:"max_tool_calls"`
		}
		if req.URL.Path != "/v1/responses" || json.NewDecoder(req.Body).Decode(&body) != nil || body.MaxToolCalls != 8 {
			t.Fatalf("incorrect web-search request: %s %+v", req.URL, body)
		}
		return `{"id":"resp_mock","status":"completed","output":[
			{"type":"web_search_call","id":"ws_search","status":"completed","action":{"type":"search"}},
			{"type":"web_search_call","id":"ws_open","status":"completed","action":{"type":"open_page"}},
			{"type":"message","content":[{"type":"output_text","text":"Result."}]}],
			` + reported + `"usage":{"input_tokens":15,"output_tokens":5,"total_tokens":20}}`, nil
	})
	req := &ChatRequest{
		Messages: []Message{{Role: "user", Content: "Search example.com."}}, officialCapability: "web_search",
	}
	for _, count := range []int{2, 1} {
		result, err := upstream.Chat(t.Context(), "gpt-example", req)
		if err != nil || result.Content != "Result." || result.SearchCalls != count || result.Usage.TotalTokens != 20 {
			t.Fatalf("incorrect search accounting, expected %d requests: %+v %v", count, result, err)
		}
		reported = ""
	}
}

func TestOfficialOpenAIResponsesImageAndFileParts(t *testing.T) {
	image := OfficialFile{Name: "sample.png", MimeType: "image/png", Data: []byte{1, 2, 3}}
	document := OfficialFile{Name: "sample.pdf", MimeType: "application/pdf", Data: []byte{4, 5, 6}}
	upstream := mockOfficialOpenAI(t, func(req *http.Request) (string, http.Header) {
		var body struct {
			Input []struct {
				Role    string              `json:"role"`
				Content []map[string]string `json:"content"`
			} `json:"input"`
			Reasoning struct {
				Effort string `json:"effort"`
			} `json:"reasoning"`
			Store bool `json:"store"`
		}
		if req.URL.Path != "/v1/responses" || json.NewDecoder(req.Body).Decode(&body) != nil ||
			len(body.Input) != 1 || body.Input[0].Role != "user" || len(body.Input[0].Content) != 3 ||
			body.Reasoning.Effort != "high" || body.Store {
			t.Fatalf("incorrect multimodal request: %s %+v", req.URL, body)
		}
		parts := body.Input[0].Content
		if parts[0]["type"] != "input_text" || parts[1]["type"] != "input_image" ||
			parts[1]["image_url"] != "data:image/png;base64,AQID" || parts[1]["detail"] != "auto" ||
			parts[2]["type"] != "input_file" || parts[2]["filename"] != "sample.pdf" ||
			parts[2]["file_data"] != "data:application/pdf;base64,BAUG" {
			t.Fatalf("incorrect multimodal content: %v", parts)
		}
		return `{"id":"resp_mock","status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"Extracted text."}]}],"usage":{"input_tokens":15,"output_tokens":5,"total_tokens":20}}`, nil
	})
	result, err := upstream.Chat(t.Context(), "gpt-6.2-sol", &ChatRequest{
		Messages:           []Message{{Role: "user", Content: "Read the attachments."}},
		officialCapability: "reasoning",
		officialFiles:      []OfficialFile{image, document},
	})
	if err != nil || result.Content != "Extracted text." || result.Usage.TotalTokens != 20 {
		t.Fatalf("incorrect multimodal response: %+v %v", result, err)
	}
}

func TestOfficialOpenAIWebSearchEmitsCitations(t *testing.T) {
	store, err := config.OpenOfficialStore(filepath.Join(t.TempDir(), "official.json"),
		base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	const keyID, routeID, modelID = "openai-key", "openai-search", "search-model"
	capabilities := []string{"web_search"}
	_, err = store.Save(config.OfficialSnapshot{
		Channels: []config.OfficialChannel{{
			ID: "openai", Name: "OpenAI", Protocol: "openai",
			Endpoints:   []config.OfficialEndpoint{{ID: "primary", URL: "https://openai.example/v1"}},
			Credentials: []config.OfficialCredential{{ID: keyID, EndpointID: "primary", Label: "OpenAI"}},
		}},
		Models: []config.OfficialModel{{
			ID: modelID, DisplayName: "Search", MaxOutputTokens: 256, Capabilities: capabilities,
			Prices: []config.OfficialPrice{{Capability: "web_search", Unit: "call", PointsMicros: 1_000_000}},
			Routes: []config.OfficialRouteConfig{{
				ID: routeID, ChannelID: "openai", EndpointID: "primary", CredentialID: keyID,
				UpstreamModel: "gpt-example", Capabilities: capabilities,
			}},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SetCredential(keyID, "mock-key", store.Snapshot().Revision); err != nil {
		t.Fatal(err)
	}
	_, target, err := store.Route(routeID)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.VerifyRoute(routeID, "web_search", target.Version); err != nil {
		t.Fatal(err)
	}
	snapshot := store.Snapshot()
	snapshot.Models[0].Enabled = true
	if _, err := store.Save(snapshot); err != nil {
		t.Fatal(err)
	}
	svc := NewService(config.Config{Currency: "CNY", RequestTimeout: officialInvocationTimeout, OfficialModels: store}, nil, nil)
	bills := &officialBillingStub{}
	svc.SetBilling(config.BillingEnforce, bills)

	const fixture = `{"id":"resp_mock","status":"completed","output":[
		{"type":"web_search_call","id":"ws_search","status":"completed","action":{"type":"search"}},
		{"type":"message","content":[{"type":"output_text","text":"Result.","annotations":[
			{"type":"url_citation","url":"https://example.com/report#intro","title":"First report","start_index":0,"end_index":6},
			{"type":"url_citation","url":"https://example.com/report#intro","title":"Duplicate"},
			{"type":"file_citation","url":"https://example.com/file","title":"Not a web citation"},
			{"type":"url_citation","url":"http://example.com/insecure","title":"Insecure"},
			{"type":"url_citation","url":"https://user:password@example.com/private","title":"Credentials"},
			{"type":"url_citation","url":"https://127.1/private","title":"Loopback"},
			{"type":"url_citation","url":"https://localhost/private","title":"Local host"}
		]},{"type":"output_text","text":"","annotations":[
			{"type":"url_citation","url":"https://news.example.org/story?q=1","title":"Second article"},
			{"type":"url_citation","url":"https://example.edu/untitled","title":"\t\u0000 "}
		]}]}],"usage":{"input_tokens":15,"output_tokens":5,"total_tokens":20}}`
	for _, streaming := range []bool{false, true} {
		t.Run(fmt.Sprintf("stream=%v", streaming), func(t *testing.T) {
			upstream := mockOfficialOpenAI(t, func(req *http.Request) (string, http.Header) {
				var input struct {
					Stream bool `json:"stream"`
				}
				if req.URL.Path != "/v1/responses" || json.NewDecoder(req.Body).Decode(&input) != nil || input.Stream != streaming {
					t.Fatalf("unexpected Responses request: %s %+v", req.URL, input)
				}
				if !streaming {
					return fixture, nil
				}
				stream := "data: {\"type\":\"response.output_text.delta\",\"delta\":\"Result.\"}\n\n" +
					"data: {\"type\":\"response.completed\",\"response\":" + strings.ReplaceAll(fixture, "\n", "") + "}\n\n"
				return stream, nil
			})
			svc.officialHTTP = upstream.client
			request := ChatRequest{Model: modelID, Messages: []Message{{Role: "user", Content: "Search the web."}},
				officialCapability: "web_search"}
			principal := Principal{OrgID: "tenant", UserID: "owner"}
			trace := fmt.Sprintf("search-%v", streaming)

			var messages []any
			if streaming {
				_, failure := svc.ChatStream(t.Context(), principal, request, trace, func(chunk ChatChunk) error {
					messages = append(messages, chunk)
					return nil
				})
				if failure != nil || len(messages) != 2 {
					t.Fatalf("invalid stream: %v, failure: %v", messages, failure)
				}
			} else {
				response, _, failure := svc.Chat(t.Context(), principal, request, trace)
				if failure != nil || response.Choices[0].Message.Content != "Result." {
					t.Fatalf("invalid response: %+v, failure: %v", response, failure)
				}
				messages = append(messages, response)
			}
			raw, err := json.Marshal(messages[len(messages)-1])
			if err != nil {
				t.Fatal(err)
			}
			var wire struct {
				Sources json.RawMessage `json:"sources"`
			}
			if err := json.Unmarshal(raw, &wire); err != nil {
				t.Fatal(err)
			}
			want := `[{"url":"https://example.com/report#intro","title":"First report"},{"url":"https://news.example.org/story?q=1","title":"Second article"},{"url":"https://example.edu/untitled","title":"https://example.edu/untitled"}]`
			if string(wire.Sources) != want {
				t.Fatalf("wrong citation payload: got %s, want %s", wire.Sources, want)
			}
			if billed := bills.settlement.UsageUnits["call"]; billed != 1 {
				t.Fatalf("citation count changed search request usage: %v", billed)
			}
		})
	}
}
