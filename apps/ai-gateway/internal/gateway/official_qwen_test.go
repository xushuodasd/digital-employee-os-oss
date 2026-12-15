package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"strings"
	"testing"

	"github.com/deos/ai-gateway/internal/billing"
	"github.com/deos/ai-gateway/internal/config"
)

func qwenTestUpstream(t *testing.T, path string, stream bool, body string, check func(map[string]any)) nativeUpstream {
	t.Helper()
	return nativeUpstream{
		target: config.OfficialTarget{
			Protocol: "qwen", URL: "https://mock.cn-beijing.maas.aliyuncs.com/api/v1", APIKey: "mock-key",
		},
		client: &http.Client{Transport: officialHTTPFunc(func(request *http.Request) (*http.Response, error) {
			if request.Method != http.MethodPost || request.URL.Path != path ||
				request.Header.Get("Authorization") != "Bearer mock-key" {
				t.Fatalf("unexpected DashScope request: %s %s", request.Method, request.URL)
			}
			if (request.Header.Get("X-DashScope-SSE") == "enable") != stream {
				t.Fatalf("unexpected DashScope stream header: %q", request.Header.Get("X-DashScope-SSE"))
			}
			var payload map[string]any
			if err := json.NewDecoder(request.Body).Decode(&payload); err != nil {
				t.Fatal(err)
			}
			check(payload)
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
		})},
	}
}

func TestOfficialQwenAggregatesNativeReasoningStream(t *testing.T) {
	body := "data: " + `{"request_id":"reasoning-id","output":{"choices":[{"message":{"reasoning_content":"thinking","content":""},"finish_reason":"null"}]}}` + "\n\n" +
		"data: " + `{"request_id":"reasoning-id","output":{"choices":[{"message":{"content":"Answer"},"finish_reason":"stop"}]},"usage":{"input_tokens":5,"output_tokens":20}}` + "\n\n"
	upstream := qwenTestUpstream(t, "/api/v1/services/aigc/text-generation/generation", true, body, func(payload map[string]any) {
		params := payload["parameters"].(map[string]any)
		if params["enable_thinking"] != true || params["incremental_output"] != true ||
			params["thinking_budget"] != float64(64) || params["max_tokens"] != float64(64) {
			t.Fatalf("incorrect DashScope thinking options: %v", params)
		}
	})
	result, err := upstream.Chat(t.Context(), "qwen-plus", &ChatRequest{
		Messages: []Message{{Role: "user", Content: "What is 2+2?"}}, MaxTokens: 128, officialCapability: "reasoning",
	})
	if err != nil || result.Content != "Answer" || result.ID != "reasoning-id" || result.Usage.TotalTokens != 25 {
		t.Fatalf("reasoning result %+v, error %v", result, err)
	}
}

func TestOfficialQwenCountsSearchOnlyWithSources(t *testing.T) {
	answer := `{"request_id":"search-id","output":{"choices":[{"message":{"content":[{"text":"Search answer"}]},"finish_reason":"stop"}],"search_info":{"search_results":[{"url":"https://example.com"}]}},"usage":{"input_tokens":32,"output_tokens":7,"plugins":{"search":{"count":1}}}}`
	for _, stream := range []bool{false, true} {
		response := answer
		if stream {
			response = "data: " + `{"request_id":"search-id","output":{"choices":[],"search_info":{"search_results":[]}},"usage":{"plugins":{"search":{"count":1}}}}` + "\n\n" +
				"data: " + answer + "\n\n"
		}
		upstream := qwenTestUpstream(t, qwenMultimodalPath, stream, response, func(payload map[string]any) {
			params := payload["parameters"].(map[string]any)
			search := params["search_options"].(map[string]any)
			if params["max_completion_tokens"] != float64(128) || params["enable_search"] != true ||
				search["enable_source"] != true || search["forced_search"] != true {
				t.Fatalf("incorrect DashScope search options: %v", params)
			}
		})
		req := &ChatRequest{Messages: []Message{{Role: "user", Content: "Search the web."}}, MaxTokens: 128, officialCapability: "web_search"}
		var result *Result
		var err error
		if stream {
			result, err = upstream.ChatStream(t.Context(), "qwen4-max", req, func(ChatChunk) error { return nil })
		} else {
			result, err = upstream.Chat(t.Context(), "qwen4-max", req)
		}
		if err != nil || result.Content != "Search answer" || result.SearchCalls != 1 || result.Usage.TotalTokens != 39 {
			t.Fatalf("stream=%v search result %+v, error %v", stream, result, err)
		}
	}
	withoutSources := strings.Replace(answer, `{"url":"https://example.com"}`, "", 1)
	upstream := qwenTestUpstream(t, qwenMultimodalPath, false, withoutSources, func(map[string]any) {})
	result, err := upstream.Chat(t.Context(), "qwen4-max", &ChatRequest{
		Messages: []Message{{Role: "user", Content: "Search the web."}}, officialCapability: "web_search",
	})
	if err != nil || result.SearchCalls != 0 {
		t.Fatalf("search intent without sources produced billable usage: result %+v, error %v", result, err)
	}
}

func TestOfficialQwenFunctionToolMessages(t *testing.T) {
	upstream := nativeUpstream{target: config.OfficialTarget{Protocol: "qwen"}}
	route, payload, err := upstream.chatPayload("qwen4-max", &ChatRequest{
		Messages: []Message{
			{Role: "user", Content: "Call the lookup tool."},
			{Role: "assistant", ToolCalls: []ToolCall{{ID: "call_1", Type: "function", Function: ToolFunction{Name: "lookup"}}}},
			{Role: "tool", ToolCallID: "call_1", Content: "Tool result"},
		},
		Functions:          json.RawMessage(`[{"name":"lookup"}]`),
		officialCapability: "tools",
	}, true)
	if err != nil || route != qwenMultimodalPath {
		t.Fatalf("Qwen tool route %s, error %v", route, err)
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	for _, expected := range []string{
		`"enable_thinking":false`, `"tools":[{"function":{"name":"lookup"},"type":"function"}]`,
		`"content":[{"text":"Tool result"}],"role":"tool","tool_call_id":"call_1"`,
	} {
		if !strings.Contains(string(encoded), expected) {
			t.Fatalf("expected %s in %s", expected, encoded)
		}
	}
}

func TestOfficialQwenMedia(t *testing.T) {
	const imageURL = "https://dashscope-output.oss-accelerate.aliyuncs.com/result.png?signature=mock"
	tests := []struct {
		name, model, path, response string
		input                       OfficialInput
		check                       func(map[string]any)
		stream                      bool
		text, mediaType, url        string
		unit                        string
		quantity                    float64
	}{
		{
			name: "transcription", model: "qwen-audio-3.0-asr-flash", path: qwenMultimodalPath,
			input:    OfficialInput{Attachments: []OfficialFile{{Name: "audio.wav", MimeType: "audio/wav", Data: probeWAV()}}},
			response: `{"request_id":"media-id","output":{"text":"transcript"},"usage":{"duration":1}}`,
			check: func(payload map[string]any) {
				params := payload["parameters"].(map[string]any)
				messages := payload["input"].(map[string]any)["messages"].([]any)
				item := messages[0].(map[string]any)["content"].([]any)[0].(map[string]any)
				audio := item["input_audio"].(map[string]any)
				if params["format"] != "wav" || item["type"] != "input_audio" || !strings.HasPrefix(audio["data"].(string), "data:audio/wav;base64,") {
					t.Fatalf("incorrect DashScope ASR input: params=%v type=%v", params, item["type"])
				}
			},
			text: "transcript", unit: "minute", quantity: 1.0 / 60,
		},
		{
			name: "file_parse", model: "qwen4-max", path: qwenMultimodalPath, stream: true,
			input:    OfficialInput{Attachments: []OfficialFile{qwenProbePDF()}},
			response: "data: " + `{"request_id":"media-id","output":{"choices":[{"message":{"content":[{"text":"document"}]},"finish_reason":"stop"}]},"usage":{"input_tokens":43,"output_tokens":11,"plugins":{"pdf_page_parser":{"count":1}}}}` + "\n\n",
			check: func(payload map[string]any) {
				messages := payload["input"].(map[string]any)["messages"].([]any)
				parts := messages[0].(map[string]any)["content"].([]any)
				attachment := parts[1].(map[string]any)
				if attachment["filename"] != "probe.pdf" || !strings.HasPrefix(attachment["file_data"].(string), "data:application/pdf;base64,JVBERi0") {
					t.Fatal("incorrect DashScope inline PDF attachment")
				}
			},
			text: "document", unit: "page", quantity: 1,
		},
		{
			name: "image_generation", model: "qwen-image-2.0-pro", path: qwenMultimodalPath,
			input:    OfficialInput{Text: "Draw a circle."},
			response: `{"request_id":"media-id","output":{"choices":[{"message":{"content":[{"image":"` + imageURL + `"}]}}]},"usage":{"image_count":1}}`,
			check: func(payload map[string]any) {
				params := payload["parameters"].(map[string]any)
				if params["n"] != float64(1) || params["size"] != "1024*1024" {
					t.Fatalf("incorrect DashScope image options: %v", params)
				}
			},
			mediaType: "image/png", url: imageURL, unit: "image", quantity: 1,
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			upstream := qwenTestUpstream(t, test.path, test.stream, test.response, func(payload map[string]any) {
				if payload["model"] != test.model {
					t.Fatalf("unexpected DashScope model: %v", payload["model"])
				}
				test.check(payload)
			})
			result, usage, id, err := upstream.media(t.Context(), test.model, test.name, test.input)
			if err != nil || result.Text != test.text || result.MediaType != test.mediaType || result.URL != test.url ||
				usage[test.unit] != test.quantity || usage["call"] != 1 || id != "media-id" {
				t.Fatalf("media result %+v, usage %v, request ID %q, error %v", result, usage, id, err)
			}
		})
	}
}

type qwenSpeechBillingStub struct {
	*officialBillingStub
	released billing.ReleaseRequest
}

func (b *qwenSpeechBillingStub) Release(_ context.Context, req billing.ReleaseRequest) error {
	b.released = req
	return nil
}

func TestOfficialQwenSpeechDeliversWAVBeforeSettlement(t *testing.T) {
	const speechURL = "https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/result.wav?signature=mock"
	const upstreamResult = `{"request_id":"media-id","output":{"finish_reason":"stop","audio":{"url":"http://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/result.wav?signature=mock"}},"usage":{"characters":5}}`
	wav := probeWAV()
	for _, tc := range []struct {
		name   string
		status int
		body   []byte
	}{
		{name: "valid", status: http.StatusOK, body: wav},
		{name: "invalid WAV", status: http.StatusOK, body: wav[:45]},
		{name: "oversized WAV", status: http.StatusOK, body: make([]byte, (12<<20)+1)},
		{name: "expired URL", status: http.StatusForbidden},
		{name: "redirect", status: http.StatusFound},
	} {
		t.Run(tc.name, func(t *testing.T) {
			target := config.OfficialTarget{
				OfficialRouteConfig: config.OfficialRouteConfig{ID: "qwen-speech", UpstreamModel: "qwen-audio-3.0-tts-flash"},
				Protocol:            "qwen",
			}
			svc, baseBilling := officialMediaTestService(t, "speech", "characters_1k", target)
			bills := &qwenSpeechBillingStub{officialBillingStub: baseBilling}
			svc.SetBilling(config.BillingEnforce, bills)
			jar, err := cookiejar.New(nil)
			if err != nil {
				t.Fatal(err)
			}
			ossURL, err := url.Parse(speechURL)
			if err != nil {
				t.Fatal(err)
			}
			jar.SetCookies(ossURL, []*http.Cookie{{Name: "fixture", Value: "must-not-be-sent", Path: "/"}})
			downloads := 0
			svc.officialHTTP = &http.Client{Jar: jar, Transport: officialHTTPFunc(func(req *http.Request) (*http.Response, error) {
				switch {
				case req.Method == http.MethodPost && req.URL.Path == "/api/v1/services/audio/tts/SpeechSynthesizer":
					var payload struct {
						Model string            `json:"model"`
						Input map[string]string `json:"input"`
					}
					if err := json.NewDecoder(req.Body).Decode(&payload); err != nil {
						t.Fatal(err)
					}
					if req.Header.Get("Authorization") != "Bearer mock-key" || payload.Model != target.UpstreamModel ||
						payload.Input["format"] != "wav" || payload.Input["voice"] != "longanhuan_v3.6" || payload.Input["text"] != "Hello" {
						t.Fatalf("incorrect DashScope speech request: %+v", payload)
					}
					return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(upstreamResult))}, nil
				case req.Method == http.MethodGet && req.URL.String() == speechURL:
					downloads++
					if req.Header.Get("Authorization") != "" || req.Header.Get("Cookie") != "" || bills.settlement.RequestID != "" {
						t.Fatal("audio GET must be credential-free and precede settlement")
					}
					return &http.Response{
						StatusCode: tc.status,
						Header:     http.Header{"Location": {"https://unexpected.example/redirected.wav"}},
						Body:       io.NopCloser(bytes.NewReader(tc.body)),
					}, nil
				default:
					t.Fatalf("unexpected speech request: %s %s", req.Method, req.URL)
					return nil, nil
				}
			})}

			principal := Principal{OrgID: "tenant", UserID: "owner"}
			result, failed := svc.InvokeOfficialMedia(t.Context(), principal, "media", "speech", OfficialInput{Text: "Hello"}, "speech-request")
			if downloads != 1 {
				t.Fatalf("expected one signed WAV download, got %d", downloads)
			}
			if tc.name != "valid" {
				if result != nil || failed == nil || failed.Status != http.StatusBadGateway || bills.settlement.RequestID != "" ||
					bills.released.OrgID != principal.OrgID || bills.released.RequestID != bills.reservation.RequestID {
					t.Fatalf("undeliverable WAV must release its hold without settling: result=%+v error=%v settlement=%+v release=%+v",
						result, failed, bills.settlement, bills.released)
				}
				return
			}
			if failed != nil || result == nil || result.Status != "completed" {
				t.Fatalf("valid WAV did not complete: result=%+v error=%v", result, failed)
			}
			audio, ok := result.Result.(MediaOutput)
			if !ok || audio.MediaType != "audio/wav" || audio.URL != "" || !bytes.Equal(audio.Data, wav) {
				t.Fatal("completed result must contain the original inline WAV")
			}
			if result.Usage["characters_1k"] != 0.005 || result.Usage["call"] != 1 ||
				result.PointsMicros != 5000 || bills.settlement.ActualMicros != 50 || bills.released.RequestID != "" {
				t.Fatalf("unexpected usage or settlement: usage=%v points=%d settlement=%+v", result.Usage, result.PointsMicros, bills.settlement)
			}
		})
	}
}

func TestQwenMediaURLRejectsUnexpectedOrigins(t *testing.T) {
	for _, raw := range []string{
		"https://dashscope-result.oss-cn-beijing.aliyuncs.com.evil.example/test.wav",
		"http://dashscope-result.oss-cn-beijing-internal.aliyuncs.com/test.wav",
		"https://dashscope-result.oss-cn-beijing.aliyuncs.com:8443/test.wav",
		"https://dashscope-result.oss-cn-beijing.aliyuncs.com@evil.example/test.wav",
	} {
		if result := qwenMediaURL(raw); result != "" {
			t.Errorf("unexpected DashScope media URL %q", result)
		}
	}
}
