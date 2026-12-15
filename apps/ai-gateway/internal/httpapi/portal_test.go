package httpapi

import (
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/deos/ai-gateway/internal/config"
)

func TestPortalCatalogUsesPrimaryEnabledRealPriceAndRequiresInternalToken(t *testing.T) {
	const token = "test-catalog-internal-token"
	cfg, err := config.Parse([]byte(`{
	  "currency":"USD",
	  "upstreams":[
	    {"id":"private-primary","kind":"openai","base_url":"https://example.test/v1","api_key_env":"PROVIDER_KEY"},
	    {"id":"private-disabled","kind":"openai","base_url":"https://example.test/v1","api_key_env":"MISSING_KEY"},
	    {"id":"private-mock","kind":"mock"}
	  ],
	  "models":[
	    {"id":"public-chat","display_name":"Cloud chat","max_output_tokens":8192,"candidates":[
	      {"upstream":"private-disabled","model":"not-enabled","input_micros_per_1k":1,"output_micros_per_1k":2},
	      {"upstream":"private-primary","model":"private-model","input_micros_per_1k":101,"output_micros_per_1k":205,"upstream_input_micros_per_1k":97},
	      {"upstream":"private-mock","model":"mock-model"}]},
	    {"id":"disabled","candidates":[{"upstream":"private-disabled","model":"disabled"}]},
	    {"id":"mock-primary","candidates":[{"upstream":"private-mock","model":"mock-model"},{"upstream":"private-primary","model":"private-model"}]}
	  ]
	}`), func(key string) string {
		return map[string]string{"INTERNAL_API_TOKEN": token, "PROVIDER_KEY": "test-provider-key"}[key]
	})
	if err != nil {
		t.Fatal(err)
	}
	router := NewRouter(slog.Default(), cfg)
	for _, provided := range []string{"", "wrong-token"} {
		req := httptest.NewRequest(http.MethodGet, "/internal/v1/catalog/models", nil)
		req.Header.Set("X-Internal-Token", provided)
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, req)
		if recorder.Code != http.StatusUnauthorized {
			t.Fatalf("unauthorized catalog: %d %s", recorder.Code, recorder.Body)
		}
	}
	req := httptest.NewRequest(http.MethodGet, "/internal/v1/catalog/models", nil)
	req.Header.Set("X-Internal-Token", token)
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, req)
	const want = `{"models":[{"id":"public-chat","displayName":"Cloud chat","currency":"USD","inputMicrosPer1K":101,"outputMicrosPer1K":205}]}`
	if recorder.Code != http.StatusOK || strings.TrimSpace(recorder.Body.String()) != want {
		t.Fatalf("catalog: %d %s", recorder.Code, recorder.Body)
	}

	unauthorizedModelRequest := httptest.NewRequest(http.MethodGet, "/v1/models", nil)
	unauthorizedModelRequest.Header.Set("X-Internal-Token", token)
	recorder = httptest.NewRecorder()
	router.ServeHTTP(recorder, unauthorizedModelRequest)
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("authenticated model API accepted internal token: %d", recorder.Code)
	}
	cfg.Models = cfg.Models[1:]
	recorder = httptest.NewRecorder()
	NewRouter(slog.Default(), cfg).ServeHTTP(recorder, req)
	if recorder.Code != http.StatusOK || strings.TrimSpace(recorder.Body.String()) != `{"models":[]}` {
		t.Fatalf("empty catalog: %d %s", recorder.Code, recorder.Body)
	}

	cfg.InternalAPIToken = ""
	recorder = httptest.NewRecorder()
	NewRouter(slog.Default(), cfg).ServeHTTP(recorder, req)
	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("unconfigured catalog: %d %s", recorder.Code, recorder.Body)
	}
}
