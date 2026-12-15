package gateway

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/deos/ai-gateway/internal/config"
)

func newOpenAI(t *testing.T, serverURL string) *OpenAI {
	t.Helper()
	return NewOpenAI(config.Upstream{
		ID:        "fake",
		Kind:      config.KindOpenAI,
		BaseURL:   serverURL,
		APIKey:    "sk-test",
		TimeoutMS: 1000,
	})
}

func TestOpenAIChatSuccess(t *testing.T) {
	var gotPath, gotAuth string
	var gotBody map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{
			"id": "chatcmpl-9",
			"object": "chat.completion",
			"created": 1700000000,
			"model": "deepseek-chat",
			"choices": [{"index": 0, "message": {"role": "assistant", "content": "hi"}, "finish_reason": "stop"}],
			"usage": {"prompt_tokens": 10, "completion_tokens": 5}
		}`)
	}))
	defer server.Close()

	upstream := newOpenAI(t, server.URL)
	req := testRequest()
	result, err := upstream.Chat(context.Background(), "deepseek-chat", &req)
	if err != nil {
		t.Fatalf("Chat: %v", err)
	}
	if gotPath != "/chat/completions" {
		t.Fatalf("path = %q", gotPath)
	}
	if gotAuth != "Bearer sk-test" {
		t.Fatalf("authorization = %q", gotAuth)
	}
	if gotBody["model"] != "deepseek-chat" {
		t.Fatalf("upstream model = %v", gotBody["model"])
	}
	if _, ok := gotBody["stream_options"]; ok {
		t.Fatalf("stream_options should not be sent for non-stream requests")
	}
	if result.Content != "hi" || result.FinishReason != "stop" {
		t.Fatalf("result = %+v", result)
	}
	if result.Usage.TotalTokens != 15 {
		t.Fatalf("usage total = %d, want normalized 15", result.Usage.TotalTokens)
	}
}

func TestOpenAIHTTPErrorClassification(t *testing.T) {
	cases := []struct {
		name      string
		status    int
		body      string
		kind      string
		retryable bool
	}{
		{name: "auth", status: 401, body: `{"error":{"message":"bad key"}}`, kind: kindAuth, retryable: false},
		{name: "rate limit", status: 429, body: `{"error":{"message":"slow down"}}`, kind: kindRateLimit, retryable: true},
		{name: "server", status: 503, body: `upstream down`, kind: kindServer, retryable: true},
		{name: "bad request", status: 400, body: `{"error":{"message":"bad request"}}`, kind: kindBadResponse, retryable: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tc.status)
				fmt.Fprint(w, tc.body)
			}))
			defer server.Close()

			upstream := newOpenAI(t, server.URL)
			req := testRequest()
			_, err := upstream.Chat(context.Background(), "m", &req)
			upstreamErr, ok := err.(*UpstreamError)
			if !ok {
				t.Fatalf("err = %T %v", err, err)
			}
			if upstreamErr.Kind != tc.kind || upstreamErr.Retryable != tc.retryable {
				t.Fatalf("error = %+v", upstreamErr)
			}
			if upstreamErr.Status != tc.status {
				t.Fatalf("status = %d", upstreamErr.Status)
			}
		})
	}
}

func TestOpenAITimeout(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(150 * time.Millisecond)
		fmt.Fprint(w, `{}`)
	}))
	defer server.Close()

	upstream := newOpenAI(t, server.URL)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()

	req := testRequest()
	_, err := upstream.Chat(ctx, "m", &req)
	upstreamErr, ok := err.(*UpstreamError)
	if !ok || upstreamErr.Kind != kindTimeout || !upstreamErr.Retryable {
		t.Fatalf("error = %+v", err)
	}
}

func TestOpenAIChatStream(t *testing.T) {
	var gotBody map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.Header().Set("Content-Type", "text/event-stream")
		flusher := w.(http.Flusher)
		events := []string{
			`{"id":"c1","model":"deepseek-chat","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}`,
			`{"id":"c1","model":"deepseek-chat","choices":[{"index":0,"delta":{"content":"你"},"finish_reason":null}]}`,
			`{"id":"c1","model":"deepseek-chat","choices":[{"index":0,"delta":{"content":"好"},"finish_reason":null}]}`,
			`{"id":"c1","model":"deepseek-chat","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}`,
			`{"id":"c1","model":"deepseek-chat","choices":[],"usage":{"prompt_tokens":7,"completion_tokens":2,"total_tokens":9}}`,
		}
		for _, event := range events {
			fmt.Fprintf(w, "data: %s\n\n", event)
			flusher.Flush()
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer server.Close()

	upstream := newOpenAI(t, server.URL)
	req := testRequest()
	var chunks []ChatChunk
	result, err := upstream.ChatStream(context.Background(), "deepseek-chat", &req, func(chunk ChatChunk) error {
		chunks = append(chunks, chunk)
		return nil
	})
	if err != nil {
		t.Fatalf("ChatStream: %v", err)
	}
	if len(chunks) != 4 {
		t.Fatalf("forwarded chunks = %d, want 4 (usage-only chunk suppressed)", len(chunks))
	}
	if result.Content != "你好" || result.FinishReason != "stop" {
		t.Fatalf("result = %+v", result)
	}
	if result.Usage.TotalTokens != 9 || result.Usage.PromptTokens != 7 {
		t.Fatalf("usage = %+v", result.Usage)
	}
	if gotBody["stream"] != true {
		t.Fatalf("stream = %v", gotBody["stream"])
	}
	options, ok := gotBody["stream_options"].(map[string]any)
	if !ok || options["include_usage"] != true {
		t.Fatalf("stream_options = %#v", gotBody["stream_options"])
	}
}

func TestOpenAIStreamError(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"error\":{\"message\":\"boom\"}}\n\n")
	}))
	defer server.Close()

	upstream := newOpenAI(t, server.URL)
	req := testRequest()
	_, err := upstream.ChatStream(context.Background(), "m", &req, func(ChatChunk) error { return nil })
	upstreamErr, ok := err.(*UpstreamError)
	if !ok || upstreamErr.Kind != kindBadResponse || !strings.Contains(upstreamErr.Message, "boom") {
		t.Fatalf("error = %+v", err)
	}
}
