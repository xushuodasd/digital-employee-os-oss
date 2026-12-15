package gateway

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"testing"

	"github.com/deos/ai-gateway/internal/config"
)

func glmTestUpstream(transport officialHTTPFunc) nativeUpstream {
	return nativeUpstream{
		target: config.OfficialTarget{Protocol: "glm", URL: "https://open.bigmodel.cn/api/paas/v4", APIKey: "test-key"},
		client: &http.Client{Transport: transport},
	}
}

func glmTestResponse(body string) *http.Response {
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}
}

func TestGLMFunctionCallUsesNativeToolChoiceAndLegacyFunctions(t *testing.T) {
	var requests int
	upstream := glmTestUpstream(func(req *http.Request) (*http.Response, error) {
		requests++
		if req.URL.Path != "/api/paas/v4/chat/completions" || req.Header.Get("Authorization") != "Bearer test-key" {
			t.Fatalf("unexpected GLM request %s", req.URL)
		}
		var body struct {
			Model      string `json:"model"`
			ToolChoice string `json:"tool_choice"`
			Tools      []struct {
				Type     string       `json:"type"`
				Function ToolFunction `json:"function"`
			} `json:"tools"`
		}
		if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if body.Model != "glm-4.7" || (body.ToolChoice != "" && body.ToolChoice != "auto") ||
			len(body.Tools) != 1 || body.Tools[0].Type != "function" || body.Tools[0].Function.Name != "test" {
			t.Fatalf("unexpected GLM request body %+v", body)
		}
		return glmTestResponse(`{"id":"completion","choices":[{"index":0,"message":{"role":"assistant","content":null,"tool_calls":[{"id":"call_1","type":"function","function":{"name":"test","arguments":"{}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}`), nil
	})
	req := &ChatRequest{
		Messages:           []Message{{Role: "user", Content: "Call test."}},
		Functions:          json.RawMessage(`[{"name":"test","parameters":{"type":"object"}}]`),
		ToolChoice:         json.RawMessage(`"auto"`),
		officialCapability: "tools",
	}
	result, err := upstream.Chat(t.Context(), "glm-4.7", req)
	if err != nil || len(result.ToolCalls) != 1 || result.ToolCalls[0].ID != "call_1" || result.Usage.TotalTokens != 12 {
		t.Fatalf("unexpected GLM result %+v, %v", result, err)
	}
	req.ToolChoice = json.RawMessage(`{"type":"function","function":{"name":"test"}}`)
	if _, err := upstream.Chat(t.Context(), "glm-4.7", req); err == nil || requests != 1 {
		t.Fatalf("named choice must be rejected before sending it to GLM: requests=%d error=%v", requests, err)
	}
}

func TestGLMWebSearchUsesOneSearchWithStreamingUsage(t *testing.T) {
	for _, mode := range []string{"synchronous", "streaming"} {
		t.Run(mode, func(t *testing.T) {
			stream := mode == "streaming"
			upstream := glmTestUpstream(func(req *http.Request) (*http.Response, error) {
				var body struct {
					Stream bool `json:"stream"`
					Tools  []struct {
						Type      string `json:"type"`
						WebSearch struct {
							Enable         bool   `json:"enable"`
							Engine         string `json:"search_engine"`
							IncludeResults bool   `json:"search_result"`
						} `json:"web_search"`
					} `json:"tools"`
				}
				if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
					t.Fatal(err)
				}
				if body.Stream != stream || len(body.Tools) != 1 || body.Tools[0].Type != "web_search" ||
					!body.Tools[0].WebSearch.Enable || !body.Tools[0].WebSearch.IncludeResults || body.Tools[0].WebSearch.Engine != "search_std" {
					t.Fatalf("unexpected search request %+v", body)
				}
				if stream && req.Header.Get("Accept") != "text/event-stream" {
					t.Fatal("streaming request did not request SSE")
				}
				if !stream {
					return glmTestResponse(`{"id":"completion","choices":[{"message":{"role":"assistant","content":"Found it"},"finish_reason":"stop"}],"web_search":[{"link":"https://example.com"},{"link":"https://example.org"}],"usage":{"prompt_tokens":100,"completion_tokens":3,"total_tokens":103}}`), nil
				}
				return glmTestResponse(`data: {"id":"completion","choices":[{"delta":{"role":"assistant","reasoning_content":"thinking"}}]}

data: {"id":"completion","choices":[{"delta":{"content":"Found it"}}]}

data: {"id":"completion","choices":[{"finish_reason":"stop"}]}

data: {"choices":[],"web_search":[{"link":"https://example.com"},{"link":"https://example.org"}],"usage":{"prompt_tokens":100,"completion_tokens":3,"total_tokens":103}}

data: [DONE]
`), nil
			})
			req := &ChatRequest{Messages: []Message{{Role: "user", Content: "Find example.com"}}, officialCapability: "web_search"}
			var result *Result
			var err error
			if stream {
				var content strings.Builder
				result, err = upstream.ChatStream(t.Context(), "glm-4.7", req, func(chunk ChatChunk) error {
					content.WriteString(chunk.Choices[0].Delta.Content)
					return nil
				})
				if content.String() != "Found it" {
					t.Fatalf("customer streamed text = %q", content.String())
				}
			} else {
				result, err = upstream.Chat(t.Context(), "glm-4.7", req)
			}
			if err != nil || result.Content != "Found it" || result.SearchCalls != 1 || result.Usage.TotalTokens != 103 {
				t.Fatalf("result = %+v, error = %v", result, err)
			}
		})
	}
}

func TestGLMFileParsingUsesMeasuredOCRUsage(t *testing.T) {
	calls := 0
	upstream := glmTestUpstream(func(req *http.Request) (*http.Response, error) {
		calls++
		if req.URL.Path != "/api/paas/v4/layout_parsing" {
			t.Fatalf("OCR request path %s", req.URL.Path)
		}
		var body map[string]string
		if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if body["model"] != "glm-ocr" || body["file"] != "data:application/pdf;base64,JVBERi0xLjQK" {
			t.Fatalf("OCR request body %+v", body)
		}
		return glmTestResponse(`{"id":"ocr-task","md_results":"Extracted text","data_info":{"num_pages":2},"usage":{"prompt_tokens":10,"completion_tokens":20,"total_tokens":30}}`), nil
	})
	input := OfficialInput{Attachments: []OfficialFile{{Name: "scan.pdf", MimeType: "application/pdf", Data: []byte("%PDF-1.4\n")}}}
	output, usage, id, err := upstream.media(t.Context(), "glm-ocr", "file_parse", input)
	if err != nil || output.Text != "Extracted text" || id != "ocr-task" || usage["call"] != 1 ||
		usage["page"] != 2 || usage["input_tokens_1k"] != 0.01 || usage["output_tokens_1k"] != 0.02 {
		t.Fatalf("file result = %+v, usage = %+v, id = %q, error = %v", output, usage, id, err)
	}
	if _, _, _, err := upstream.media(t.Context(), "prime-sync", "file_parse", input); err == nil || calls != 1 {
		t.Fatalf("file parser without measured pages must be rejected before dispatch: calls = %d, err = %v", calls, err)
	}
}

func TestGLMAudioUsesOfficialPayloadsAndValidatedDuration(t *testing.T) {
	t.Run("transcription", func(t *testing.T) {
		upstream := glmTestUpstream(func(req *http.Request) (*http.Response, error) {
			if req.URL.Path != "/api/paas/v4/audio/transcriptions" {
				t.Fatalf("transcription request path %s", req.URL.Path)
			}
			if err := req.ParseMultipartForm(64000); err != nil {
				t.Fatal(err)
			}
			if req.FormValue("model") != "glm-asr-2512" || len(req.MultipartForm.File["file"]) != 1 ||
				req.MultipartForm.File["file"][0].Size != 32044 {
				t.Fatalf("transcription request form %+v", req.MultipartForm)
			}
			return glmTestResponse(`{"id":"transcript","created":1760000000,"model":"glm-asr-2512","text":"Hello"}`), nil
		})
		input := OfficialInput{Attachments: []OfficialFile{{Name: "sample.wav", MimeType: "audio/wav", Data: probeWAV()}}}
		output, usage, id, err := upstream.media(t.Context(), "glm-asr-2512", "transcription", input)
		if err != nil || output.Text != "Hello" || usage["call"] != 1 || usage["minute"] != 1.0/60 || id != "transcript" {
			t.Fatalf("transcription output = %+v, usage = %+v, id = %q, error = %v", output, usage, id, err)
		}
	})

	t.Run("speech", func(t *testing.T) {
		calls := 0
		upstream := glmTestUpstream(func(req *http.Request) (*http.Response, error) {
			calls++
			if req.URL.Path != "/api/paas/v4/audio/speech" {
				t.Fatalf("speech request path %s", req.URL.Path)
			}
			var body map[string]string
			if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
				t.Fatal(err)
			}
			if body["model"] != "glm-tts" || body["response_format"] != "wav" || body["voice"] != "tongtong" || body["input"] != "你好" {
				t.Fatalf("speech request body %+v", body)
			}
			return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"X-Request-Id": []string{"audio-id"}}, Body: io.NopCloser(strings.NewReader(string(probeWAV())))}, nil
		})
		output, usage, id, err := upstream.media(t.Context(), "glm-tts", "speech", OfficialInput{Text: "你好"})
		if err != nil || output.MediaType != "audio/wav" || usage["characters_1k"] != 0.002 || id != "audio-id" {
			t.Fatalf("speech output type = %q, usage = %+v, id = %q, error = %v", output.MediaType, usage, id, err)
		}
		if _, _, _, err := upstream.media(t.Context(), "glm-tts", "speech", OfficialInput{Text: strings.Repeat("好", 1025)}); err == nil || calls != 1 {
			t.Fatalf("speech over 1024 characters should be rejected before sending: calls = %d, error = %v", calls, err)
		}
	})
}

func TestGLMVisualMessagesUseSupportedInlineImages(t *testing.T) {
	calls := 0
	upstream := glmTestUpstream(func(req *http.Request) (*http.Response, error) {
		calls++
		var body struct {
			Messages []struct {
				Role    string `json:"role"`
				Content []struct {
					Type     string `json:"type"`
					Text     string `json:"text"`
					ImageURL struct {
						URL string `json:"url"`
					} `json:"image_url"`
				} `json:"content"`
			} `json:"messages"`
		}
		if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if req.URL.Path != "/api/paas/v4/chat/completions" || len(body.Messages) != 1 ||
			body.Messages[0].Role != "user" || len(body.Messages[0].Content) != 2 ||
			body.Messages[0].Content[0].Text == "" ||
			body.Messages[0].Content[1].Type != "image_url" ||
			!strings.HasPrefix(body.Messages[0].Content[1].ImageURL.URL, "data:image/png;base64,") {
			t.Fatalf("unexpected visual request %+v", body)
		}
		return glmTestResponse(`{"choices":[{"message":{"content":"Blue"},"finish_reason":"stop"}],"usage":{"prompt_tokens":100,"completion_tokens":1,"total_tokens":101}}`), nil
	})
	probe := officialProbe("image_understanding")
	req := probe.ChatRequest
	req.officialCapability, req.officialFiles = "image_understanding", probe.Attachments
	if out, err := upstream.Chat(t.Context(), "glm-5.3-flash", &req); err != nil || out.Content != "Blue" {
		t.Fatalf("visual result = %+v, error = %v", out, err)
	}
	req.officialFiles[0].MimeType = "image/webp"
	if _, err := upstream.Chat(t.Context(), "glm-5.3-flash", &req); err == nil || calls != 1 {
		t.Fatalf("unsupported image format was sent to upstream: calls = %d, err = %v", calls, err)
	}
}

func TestGLMChatNetworkFinishIsFailure(t *testing.T) {
	upstream := glmTestUpstream(func(*http.Request) (*http.Response, error) {
		return glmTestResponse(`data: {"choices":[{"delta":{},"finish_reason":"network_error"}]}

data: [DONE]
`), nil
	})
	req := &ChatRequest{Messages: []Message{{Role: "user", Content: "Hello"}}}
	result, err := upstream.ChatStream(t.Context(), "glm-4.7", req, func(ChatChunk) error {
		t.Fatal("network failure must not be sent as a successful finish")
		return nil
	})
	if result != nil || nativeErrorKind(err) != kindServer {
		t.Fatalf("network failure result = %+v, error = %v", result, err)
	}
}

func TestGLMRestoresDottedFunctionNames(t *testing.T) {
	for _, mode := range []string{"synchronous", "streaming"} {
		t.Run(mode, func(t *testing.T) {
			stream := mode == "streaming"
			upstream := glmTestUpstream(func(req *http.Request) (*http.Response, error) {
				var body struct {
					Messages []Message `json:"messages"`
					Tools    []struct {
						Function struct {
							Name        string         `json:"name"`
							Description string         `json:"description"`
							Parameters  map[string]any `json:"parameters"`
						} `json:"function"`
					} `json:"tools"`
				}
				if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
					t.Fatal(err)
				}
				function := body.Tools[0].Function
				alias := function.Name
				if !regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`).MatchString(alias) ||
					body.Messages[1].ToolCalls[0].Function.Name != alias || body.Messages[2].ToolCallID != "past_call" ||
					function.Description != "Search bids" || function.Parameters["type"] != "object" {
					t.Fatalf("unexpected function payload %+v", body)
				}
				if !stream {
					return glmTestResponse(fmt.Sprintf(`{"choices":[{"message":{"content":null,"tool_calls":[{"id":"next_call","type":"function","function":{"name":%q,"arguments":"{}"}}]},"finish_reason":"tool_calls"}]}`, alias)), nil
				}
				return glmTestResponse(fmt.Sprintf(`data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"next_call","type":"function","function":{"name":%q}}]}}]}

data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":%q}}]}}]}

data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{"}}]}}]}

data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"}"}}]},"finish_reason":"tool_calls"}]}

data: [DONE]

`, alias[:8], alias[8:])), nil
			})

			req := &ChatRequest{
				Messages: []Message{
					{Role: "user", Content: "Search for bids"},
					{Role: "assistant", ToolCalls: []ToolCall{{ID: "past_call", Type: "function", Function: ToolFunction{Name: "bids.search", Arguments: "{}"}}}},
					{Role: "tool", ToolCallID: "past_call", Content: "{}"},
				},
				Tools:              json.RawMessage(`[{"type":"function","function":{"name":"bids.search","description":"Search bids","parameters":{"type":"object"}}}]`),
				officialCapability: "tools",
			}
			var out *Result
			var err error
			if stream {
				var name, arguments strings.Builder
				out, err = upstream.ChatStream(t.Context(), "glm-4.7", req, func(chunk ChatChunk) error {
					for _, call := range chunk.Choices[0].Delta.ToolCalls {
						name.WriteString(call.Function.Name)
						arguments.WriteString(call.Function.Arguments)
					}
					return nil
				})
				if name.String() != "bids.search" || arguments.String() != "{}" {
					t.Fatalf("streamed function name and arguments = %q, %q", name.String(), arguments.String())
				}
			} else {
				out, err = upstream.Chat(t.Context(), "glm-4.7", req)
			}
			if err != nil || len(out.ToolCalls) != 1 || out.ToolCalls[0].Function.Name != "bids.search" ||
				out.ToolCalls[0].Function.Arguments != "{}" || req.Messages[1].ToolCalls[0].Function.Name != "bids.search" {
				t.Fatalf("unexpected result %+v, error %v, or changed request %+v", out, err, req)
			}
		})
	}
}
