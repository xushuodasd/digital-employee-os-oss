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

func TestWorkspaceGenerationSurvivesNodeRestartAndMissingWorkload(t *testing.T) {
	dir := t.TempDir()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	openNode := func() (http.Handler, func()) {
		manager, err := runtime.NewManager(runtime.Options{
			StateDir: dir, Backend: "nerdctl", ContainerRuntime: &webFakeRuntime{},
			ContainerPollInterval: time.Hour, CNIConfDir: t.TempDir(), CNIIPAMDir: t.TempDir(), Logger: logger,
		})
		if err != nil {
			t.Fatal(err)
		}
		return NewRouter(logger, manager, testToken, nil), func() {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			if err := manager.Shutdown(ctx); err != nil {
				t.Fatal(err)
			}
		}
	}
	current, closeFirst := openNode()
	path := "/v1/workloads/workspace-a"
	if got := workspaceGenerationRequest(current, "PUT", path+"/workspace-generation?orgId=org-a", "2", nil); got.Code != 204 {
		closeFirst()
		t.Fatalf("set generation before workload exists: %d %s", got.Code, got.Body)
	}
	closeFirst()
	current, closeSecond := openNode()
	defer closeSecond()

	spec := &runtime.Spec{ID: "workspace-a", OrgID: "org-a", AppID: "workspace",
		Container: &runtime.ContainerSpec{Image: "deos/linux-workspace:test", Network: "bridge"}}
	for _, call := range []struct {
		method, path string
		spec         *runtime.Spec
	}{
		{"POST", "/v1/workloads", spec},
		{"POST", path + "/start?orgId=org-a", nil},
		{"POST", path + "/stop?orgId=org-a", nil},
		{"DELETE", path + "?orgId=org-a", nil},
	} {
		got := workspaceGenerationRequest(current, call.method, call.path, "1", call.spec)
		var body errorBody
		_ = json.Unmarshal(got.Body.Bytes(), &body)
		if got.Code != 409 || body.Code != "WORKSPACE_GENERATION_SUPERSEDED" {
			t.Fatalf("%s %s changed to an old generation: %d %s", call.method, call.path, got.Code, got.Body)
		}
	}
	if got := workspaceGenerationRequest(current, "POST", "/v1/workloads", "", spec); got.Code != 409 {
		t.Fatalf("legacy create bypassed the generation of a missing workload: %d %s", got.Code, got.Body)
	}
	if got := workspaceGenerationRequest(current, "PUT", path+"/workspace-generation?orgId=org-b", "0", nil); got.Code != 204 {
		t.Fatalf("zero generation of a different tenant was rejected: %d %s", got.Code, got.Body)
	}
	if got := workspaceGenerationRequest(current, "PUT", path+"/workspace-generation?orgId=org-a", "", nil); got.Code != 400 {
		t.Fatalf("missing fence generation = %d", got.Code)
	}
	if got := workspaceGenerationRequest(current, "POST", "/v1/workloads", "2", spec); got.Code != 201 {
		t.Fatalf("same generation create could not be retried: %d %s", got.Code, got.Body)
	}
	for _, call := range []struct {
		method, path string
	}{
		{"POST", path + "/start?orgId=org-a"},
		{"POST", path + "/stop?orgId=org-a"},
		{"POST", path + "/sleep?orgId=org-a"},
		{"POST", path + "/wake?orgId=org-a"},
		{"DELETE", path + "?orgId=org-a"},
	} {
		got := workspaceGenerationRequest(current, call.method, call.path, "", nil)
		var body errorBody
		_ = json.Unmarshal(got.Body.Bytes(), &body)
		if got.Code != 409 || body.Code != "WORKSPACE_GENERATION_REQUIRED" {
			t.Fatalf("legacy %s %s bypassed the workspace generation: %d %s", call.method, call.path, got.Code, got.Body)
		}
	}
	if got := workspaceGenerationRequest(current, "POST", path+"/stop?orgId=org-a", "2", nil); got.Code != 200 {
		t.Fatalf("current generation stop was rejected: %d %s", got.Code, got.Body)
	}
	legacy := *spec
	legacy.ID = "legacy-workload"
	if got := workspaceGenerationRequest(current, "POST", "/v1/workloads", "", &legacy); got.Code != 201 {
		t.Fatalf("legacy create was rejected for an unfenced workload: %d %s", got.Code, got.Body)
	}
	if got := workspaceGenerationRequest(current, "POST", "/v1/workloads/legacy-workload/stop?orgId=org-a", "", nil); got.Code != 200 {
		t.Fatalf("legacy stop was rejected for an unfenced workload: %d %s", got.Code, got.Body)
	}
	zero := *spec
	zero.ID = "workspace-zero"
	if got := workspaceGenerationRequest(current, "PUT", "/v1/workloads/workspace-zero/workspace-generation?orgId=org-a", "0", nil); got.Code != 204 {
		t.Fatalf("zero generation did not publish: %d %s", got.Code, got.Body)
	}
	if got := workspaceGenerationRequest(current, "POST", "/v1/workloads", "0", &zero); got.Code != 201 {
		t.Fatalf("explicit zero generation was treated as missing: %d %s", got.Code, got.Body)
	}
}

func workspaceGenerationRequest(handler http.Handler, method, path, generation string, spec *runtime.Spec) *httptest.ResponseRecorder {
	var data []byte
	if spec != nil {
		data, _ = json.Marshal(spec)
	}
	request := httptest.NewRequest(method, path, bytes.NewReader(data))
	request.Header.Set("X-Deos-Internal-Token", testToken)
	if generation != "" {
		request.Header.Set("X-Deos-Workspace-Generation", generation)
	}
	out := httptest.NewRecorder()
	handler.ServeHTTP(out, request)
	return out
}
