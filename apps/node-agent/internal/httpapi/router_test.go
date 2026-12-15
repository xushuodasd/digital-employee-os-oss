package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/deos/node-agent/internal/runtime"
)

const testToken = "test-internal-token"

func newTestServer(t *testing.T) *httptest.Server {
	t.Helper()
	manager, err := runtime.NewManager(runtime.Options{
		NodeID:               "http-node",
		StateDir:             t.TempDir(),
		CPUMillis:            4000,
		MemoryMB:             8192,
		MaxWorkloads:         40,
		DefaultMemoryLimitMB: 64,
		HealthInterval:       100 * time.Millisecond,
		MemorySampleInterval: 100 * time.Millisecond,
		StartupTimeout:       2 * time.Second,
		StopTimeout:          2 * time.Second,
		RestartBackoff:       20 * time.Millisecond,
		Logger:               slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatalf("new manager: %v", err)
	}
	server := httptest.NewServer(NewRouter(slog.New(slog.NewTextHandler(io.Discard, nil)), manager, testToken, nil))
	t.Cleanup(func() {
		server.Close()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = manager.Shutdown(ctx)
	})
	return server
}

func doRequest(t *testing.T, method, url string, body any, token string) *http.Response {
	t.Helper()
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(data)
	}
	request, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatalf("request %s %s: %v", method, url, err)
	}
	t.Cleanup(func() { response.Body.Close() })
	return response
}

func decodeBody[T any](t *testing.T, response *http.Response) T {
	t.Helper()
	var value T
	if err := json.NewDecoder(response.Body).Decode(&value); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	return value
}

func TestAPIAuthAndLifecycle(t *testing.T) {
	server := newTestServer(t)

	if response := doRequest(t, http.MethodGet, server.URL+"/healthz", nil, ""); response.StatusCode != http.StatusOK {
		t.Fatalf("healthz status = %d", response.StatusCode)
	}
	if response := doRequest(t, http.MethodGet, server.URL+"/v1/node", nil, ""); response.StatusCode != http.StatusUnauthorized {
		t.Fatalf("missing token status = %d", response.StatusCode)
	}
	if response := doRequest(t, http.MethodGet, server.URL+"/v1/node", nil, "wrong-token"); response.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong token status = %d", response.StatusCode)
	}
	if response := doRequest(t, http.MethodGet, server.URL+"/v1/node", nil, testToken); response.StatusCode != http.StatusOK {
		t.Fatalf("node status = %d", response.StatusCode)
	}

	create := map[string]any{
		"orgId":         "org-a",
		"appId":         "bid-radar",
		"command":       []string{"sleep", "30"},
		"memoryLimitMb": 32,
		"restartPolicy": "never",
	}
	response := doRequest(t, http.MethodPost, server.URL+"/v1/workloads", create, testToken)
	if response.StatusCode != http.StatusCreated {
		t.Fatalf("create status = %d", response.StatusCode)
	}
	view := decodeBody[runtime.View](t, response)
	if view.Status != runtime.StatusRunning || view.PID <= 0 || view.Spec.ID == "" {
		t.Fatalf("unexpected create view: %+v", view)
	}
	id := view.Spec.ID

	response = doRequest(t, http.MethodGet, server.URL+"/v1/workloads/"+id+"?orgId=org-b", nil, testToken)
	if response.StatusCode != http.StatusNotFound {
		t.Fatalf("tenant mismatch status = %d", response.StatusCode)
	}

	response = doRequest(t, http.MethodGet, server.URL+"/v1/workloads?orgId=org-b", nil, testToken)
	list := decodeBody[struct {
		Items []runtime.View `json:"items"`
		Total int            `json:"total"`
	}](t, response)
	if list.Total != 0 {
		t.Fatalf("tenant b saw %d workloads", list.Total)
	}

	response = doRequest(t, http.MethodGet, server.URL+"/v1/workloads?orgId=org-a", nil, testToken)
	list = decodeBody[struct {
		Items []runtime.View `json:"items"`
		Total int            `json:"total"`
	}](t, response)
	if list.Total != 1 || list.Items[0].Spec.ID != id {
		t.Fatalf("tenant a list = %+v", list)
	}

	response = doRequest(t, http.MethodPost, server.URL+"/v1/workloads/"+id+"/sleep?orgId=org-a", nil, testToken)
	if slept := decodeBody[runtime.View](t, response); slept.Status != runtime.StatusSleeping {
		t.Fatalf("sleep status = %s", slept.Status)
	}
	response = doRequest(t, http.MethodPost, server.URL+"/v1/workloads/"+id+"/wake?orgId=org-a", nil, testToken)
	if awake := decodeBody[runtime.View](t, response); awake.Status != runtime.StatusRunning {
		t.Fatalf("wake status = %s", awake.Status)
	}
	response = doRequest(t, http.MethodPost, server.URL+"/v1/workloads/"+id+"/stop?orgId=org-a", nil, testToken)
	if stopped := decodeBody[runtime.View](t, response); stopped.Status != runtime.StatusStopped {
		t.Fatalf("stop status = %s", stopped.Status)
	}
	response = doRequest(t, http.MethodPost, server.URL+"/v1/workloads/"+id+"/start?orgId=org-a", nil, testToken)
	if started := decodeBody[runtime.View](t, response); started.Status != runtime.StatusRunning {
		t.Fatalf("start status = %s", started.Status)
	}

	response = doRequest(t, http.MethodGet, server.URL+"/v1/metrics", nil, testToken)
	metrics := decodeBody[runtime.Metrics](t, response)
	if metrics.ColdStart.Samples < 2 || metrics.ColdStart.P95Ms <= 0 {
		t.Fatalf("unexpected metrics: %+v", metrics.ColdStart)
	}

	invalid := map[string]any{"orgId": "org-a", "command": []string{}}
	response = doRequest(t, http.MethodPost, server.URL+"/v1/workloads", invalid, testToken)
	if response.StatusCode != http.StatusBadRequest {
		t.Fatalf("invalid create status = %d", response.StatusCode)
	}
	errorBody := decodeBody[struct {
		Code string `json:"code"`
	}](t, response)
	if errorBody.Code != "VALIDATION_ERROR" {
		t.Fatalf("invalid create code = %q", errorBody.Code)
	}

	response = doRequest(t, http.MethodDelete, server.URL+"/v1/workloads/"+id+"?orgId=org-a", nil, testToken)
	if response.StatusCode != http.StatusNoContent {
		t.Fatalf("delete status = %d", response.StatusCode)
	}
	response = doRequest(t, http.MethodGet, server.URL+"/v1/workloads/"+id+"?orgId=org-a", nil, testToken)
	if response.StatusCode != http.StatusNotFound {
		t.Fatalf("get after delete status = %d", response.StatusCode)
	}
}

func TestWorkloadRoutesRequireOrgID(t *testing.T) {
	server := newTestServer(t)

	create := map[string]any{
		"orgId":         "org-a",
		"appId":         "bid-radar",
		"command":       []string{"sleep", "30"},
		"memoryLimitMb": 32,
		"restartPolicy": "never",
	}
	response := doRequest(t, http.MethodPost, server.URL+"/v1/workloads", create, testToken)
	if response.StatusCode != http.StatusCreated {
		t.Fatalf("create status = %d", response.StatusCode)
	}
	id := decodeBody[runtime.View](t, response).Spec.ID

	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/v1/workloads"},
		{http.MethodGet, "/v1/workloads?orgId=%20"},
		{http.MethodGet, "/v1/workloads/" + id},
		{http.MethodGet, "/v1/workloads/" + id + "/pty"},
		{http.MethodGet, "/v1/workloads/" + id + "/ai-engine"},
		{http.MethodGet, "/v1/workloads/" + id + "/web/8080"},
		{http.MethodPost, "/v1/workloads/" + id + "/start"},
		{http.MethodPost, "/v1/workloads/" + id + "/stop"},
		{http.MethodPost, "/v1/workloads/" + id + "/sleep"},
		{http.MethodPost, "/v1/workloads/" + id + "/wake"},
		{http.MethodDelete, "/v1/workloads/" + id},
	} {
		response := doRequest(t, tc.method, server.URL+tc.path, nil, testToken)
		body := decodeBody[errorBody](t, response)
		if response.StatusCode != http.StatusBadRequest || body.Code != "ORG_REQUIRED" {
			t.Fatalf("%s %s = %d %q, want 400 ORG_REQUIRED", tc.method, tc.path, response.StatusCode, body.Code)
		}
	}
}
