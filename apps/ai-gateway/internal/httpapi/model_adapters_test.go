package httpapi

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/deos/ai-gateway/internal/config"
)

func TestModelAdapterIsPersistentAndAffectsChat(t *testing.T) {
	requests := make(chan map[string]any, 4)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload map[string]any
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Errorf("invalid upstream request: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if r.Header.Get("Authorization") != "Bearer test-provider-key" || r.URL.Path != "/v1/chat/completions" {
			t.Error("request did not use the provisioned deployment")
		}
		requests <- payload
		if payload["stream"] == true {
			_, _ = io.WriteString(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"ok\"}}],\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":3}}\n\ndata: [DONE]\n\n")
			return
		}
		_, _ = io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":3}}`)
	}))
	defer upstream.Close()

	path := filepath.Join(t.TempDir(), "adapters.json")
	cfg := config.Config{
		Currency: "CNY", RequestTimeout: time.Second, Retry: config.Retry{MaxAttemptsPerUpstream: 1},
		JWTSecret: testSecret, InternalAPIToken: "test-internal-token",
		Upstreams: []config.Upstream{
			{ID: "provider", Kind: config.KindOpenAI, Enabled: true, BaseURL: upstream.URL + "/v1", APIKey: "test-provider-key"},
			{ID: "unavailable", Kind: config.KindOpenAI},
		},
	}
	newRouter := func() http.Handler {
		var err error
		cfg.ModelAdapters, err = config.OpenModelAdapters(path, cfg.Upstreams)
		if err != nil {
			t.Fatal(err)
		}
		return NewRouter(slog.New(slog.NewTextHandler(nopWriter{}, nil)), cfg)
	}
	router := newRouter()
	admin := func(method, path, body, token string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("X-Internal-Token", token)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
	const catalog = "/internal/v1/model-adapters"
	const options = `{"displayName":"Test model","providerId":"provider","upstreamModel":"provider/model","maxOutputTokens":64,"maxTokensField":"max_completion_tokens","temperatureMode":"default","defaultTemperature":0,"inputMicrosPer1K":1000,"outputMicrosPer1K":2000}`
	if res := admin(http.MethodGet, catalog, "", ""); res.Code != http.StatusUnauthorized {
		t.Fatalf("unauthorized list: %d %s", res.Code, res.Body)
	}
	if res := admin(http.MethodGet, catalog, "", cfg.InternalAPIToken); res.Code != http.StatusOK ||
		!strings.Contains(res.Body.String(), `"providers":[{"id":"provider"}]`) ||
		strings.Contains(res.Body.String(), "test-provider-key") || strings.Contains(res.Body.String(), upstream.URL) {
		t.Fatalf("provider list: %d %s", res.Code, res.Body)
	}
	if res := admin(http.MethodPut, catalog+"/new", strings.Replace(options, `"providerId":"provider"`, `"providerId":"unavailable"`, 1), cfg.InternalAPIToken); res.Code != http.StatusBadRequest {
		t.Fatalf("unavailable provider: %d %s", res.Code, res.Body)
	}
	if res := admin(http.MethodPut, catalog+"/new", options, cfg.InternalAPIToken); res.Code != http.StatusOK {
		t.Fatalf("save: %d %s", res.Code, res.Body)
	}
	if res := admin(http.MethodGet, "/internal/v1/catalog/models", "", cfg.InternalAPIToken); !strings.Contains(res.Body.String(), `"id":"new"`) {
		t.Fatalf("live public catalog: %d %s", res.Code, res.Body)
	}

	router = newRouter()
	token := signToken(t)
	const chatPath = "/v1/chat/completions"
	const chatBody = `{"model":"new","messages":[{"role":"user","content":"hello"}]`
	if res := do(t, router, http.MethodPost, chatPath, chatBody+`,"max_tokens":65}`, token, ""); res.Code != http.StatusBadRequest {
		t.Fatalf("model ceiling: %d %s", res.Code, res.Body)
	}
	if res := do(t, router, http.MethodPost, chatPath, chatBody+`}`, token, ""); res.Code != http.StatusOK ||
		!strings.Contains(res.Body.String(), `"cost_micros":11`) {
		t.Fatalf("chat after restart: %d %s", res.Code, res.Body)
	}
	payload := <-requests
	if payload["model"] != "provider/model" || payload["temperature"] != float64(0) ||
		payload["max_completion_tokens"] != float64(64) || payload["max_tokens"] != nil {
		t.Fatalf("non-streaming mapping: %#v", payload)
	}
	omit := strings.Replace(options, `"temperatureMode":"default","defaultTemperature":0`, `"temperatureMode":"omit"`, 1)
	if res := admin(http.MethodPut, catalog+"/new", omit, cfg.InternalAPIToken); res.Code != http.StatusOK {
		t.Fatalf("update: %d %s", res.Code, res.Body)
	}
	if res := do(t, router, http.MethodPost, chatPath, chatBody+`,"stream":true,"max_tokens":32,"temperature":1}`, token, ""); res.Code != http.StatusOK ||
		!strings.Contains(res.Body.String(), "[DONE]") {
		t.Fatalf("stream after update: %d %s", res.Code, res.Body)
	}
	payload = <-requests
	if payload["stream"] != true || payload["temperature"] != nil ||
		payload["max_completion_tokens"] != float64(32) || payload["max_tokens"] != nil {
		t.Fatalf("streaming mapping: %#v", payload)
	}
}
