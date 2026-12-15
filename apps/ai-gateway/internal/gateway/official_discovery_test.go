package gateway

import (
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/deos/ai-gateway/internal/config"
)

func TestProviderModelDiscovery(t *testing.T) {
	for _, tc := range []struct {
		name, protocol, url, path string
		status                    int
	}{
		{"openai base path", "openai", "https://provider.example/proxy/v1", "/proxy/v1/models", 200},
		{"deepseek base", "deepseek", "https://deepseek.example", "/models", 200},
		{"qwen workspace pagination", "qwen", "https://ws-demo.cn-beijing.maas.aliyuncs.com/api/v1", "/api/v1/models", 200},
		{"qwen US", "qwen", "https://dashscope-us.aliyuncs.com", "/api/v1/models", 200},
		{"GLM manual entry", "glm", "https://open.bigmodel.cn", "", 422},
		{"Qwen shared origin", "qwen", "https://dashscope.aliyuncs.com", "", 422},
		{"Qwen different origin", "qwen", "https://example.cn-beijing.maas.aliyuncs.com.other.example", "", 422},
		{"redirect blocked", "openai", "https://provider.example", "/v1/models", 502},
		{"upstream failure", "openai", "https://provider.example", "/v1/models", 502},
		{"upstream rate limit", "openai", "https://provider.example", "/v1/models", 502},
		{"upstream timeout status", "openai", "https://provider.example", "/v1/models", 502},
		{"upstream request timeout", "openai", "https://provider.example", "/v1/models", 502},
		{"malformed listing", "openai", "https://provider.example", "/v1/models", 502},
		{"oversize listing", "openai", "https://provider.example", "/v1/models", 502},
		{"bounded catalog", "openai", "https://provider.example", "/v1/models", 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store, err := config.OpenOfficialStore(filepath.Join(t.TempDir(), "config.json"), base64.StdEncoding.EncodeToString(make([]byte, 32)))
			if err != nil {
				t.Fatal(err)
			}
			channel := config.OfficialChannel{ID: "catalog", Name: "catalog", Protocol: tc.protocol,
				Endpoints:   []config.OfficialEndpoint{{ID: "first", URL: "https://other.example"}, {ID: "selected", URL: tc.url}},
				Credentials: []config.OfficialCredential{{ID: "key", Label: "test key", EndpointID: "selected"}}}
			if _, err = store.Save(config.OfficialSnapshot{Channels: []config.OfficialChannel{channel}}); err != nil {
				t.Fatal(err)
			}
			svc := NewService(config.Config{OfficialModels: store}, nil, nil)
			calls := 0
			svc.officialHTTP.Transport = officialHTTPFunc(func(r *http.Request) (*http.Response, error) {
				calls++
				if !strings.HasPrefix(r.URL.String(), tc.url) || r.URL.Path != tc.path || r.Method != "GET" || r.Body != nil || r.Header.Get("Authorization") != "Bearer fixture-secret" {
					t.Fatal("unexpected request origin, path, method or credential")
				}
				status := 200
				body := `{"data":[{"id":"z"},{"id":"a"},{"id":"z"},{"id":"invalid id"},{"id":"fixture-secret"}]}`
				switch tc.name {
				case "redirect blocked":
					return &http.Response{StatusCode: 302, Header: http.Header{"Location": {"https://other.example/v1/models"}}, Body: io.NopCloser(strings.NewReader(""))}, nil
				case "upstream failure":
					status = 401
					body = "private upstream details"
				case "upstream rate limit":
					status = 429
					body = "private upstream details"
				case "upstream timeout status":
					status = 504
					body = "private upstream details"
				case "upstream request timeout":
					return nil, fmt.Errorf("private provider address: %w", context.DeadlineExceeded)
				case "malformed listing":
					body = `{"error":"forbidden"}`
				case "oversize listing":
					body = strings.Repeat(" ", maxDiscoveryBytes+1)
				case "bounded catalog":
					rows := make([]string, 0, 520)
					for n := 519; n >= 0; n-- {
						rows = append(rows, fmt.Sprintf(`{"id":"id-%03d"}`, n))
					}
					body = `{"data":[` + strings.Join(rows, ",") + `]}`
				}
				if tc.protocol == "qwen" {
					if r.URL.Query().Get("page_no") != strconv.Itoa(calls) || r.URL.Query().Get("page_size") != strconv.Itoa(discoveryPageSize) {
						t.Fatal("unexpected pagination")
					}
					if calls == 1 {
						rows := strings.Repeat(`{"model":"z"},`, discoveryPageSize-1) + `{"model":"a"}`
						body = fmt.Sprintf(`{"success":true,"output":{"total":%d,"models":[%s]}}`, discoveryPageSize+1, rows)
					} else {
						body = fmt.Sprintf(`{"success":true,"output":{"total":%d,"models":[{"model":"a"}]}}`, discoveryPageSize+1)
					}
				}
				return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
			})
			if _, fail := svc.DiscoverOfficialModels(t.Context(), "key"); fail == nil || fail.Status != 409 || calls != 0 {
				t.Fatal("discovery used an unconfigured credential")
			}
			if err = store.SetCredential("key", "fixture-secret", store.Snapshot().Revision); err != nil {
				t.Fatal(err)
			}
			models, fail := svc.DiscoverOfficialModels(t.Context(), "key")
			if tc.status != 200 {
				want := map[string]string{
					"upstream failure":         "model_discovery_auth",
					"upstream rate limit":      "model_discovery_rate_limited",
					"upstream timeout status":  "model_discovery_timeout",
					"upstream request timeout": "model_discovery_timeout",
				}[tc.name]
				if tc.status == 422 {
					want = "model_discovery_unsupported"
					if calls != 0 {
						t.Fatal("unsupported channel reached upstream")
					}
				} else if want == "" {
					want = "model_discovery_failed"
				}
				if fail == nil || fail.Status != tc.status || fail.Code != want || strings.Contains(fail.Message, "private") {
					t.Fatalf("unexpected discovery failure %+v", fail)
				}
				return
			}
			if fail != nil {
				t.Fatal(fail)
			}
			if tc.name == "bounded catalog" {
				if len(models) != 512 || models[0] != "id-000" || models[511] != "id-511" {
					t.Fatal("unexpected model limit/order")
				}
			} else if !slices.Equal(models, []string{"a", "z"}) {
				t.Fatalf("unexpected IDs %v", models)
			}
			if tc.protocol == "qwen" && calls != 2 {
				t.Fatal("expected two pages")
			}
			before := calls
			snapshot := store.Snapshot()
			snapshot.Channels[0].Credentials[0].Disabled = true
			if _, err = store.Save(snapshot); err != nil {
				t.Fatal(err)
			}
			if _, fail := svc.DiscoverOfficialModels(t.Context(), "key"); fail == nil || fail.Status != 409 || calls != before {
				t.Fatal("disabled credential reached upstream")
			}
		})
	}
}
