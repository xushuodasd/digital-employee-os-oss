package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/deos/node-agent/internal/runtime"
)

type programTestNetworks struct{}

func (programTestNetworks) Ensure(context.Context, string, runtime.NetworkPolicy) (runtime.NetworkAllocation, bool, error) {
	return runtime.NetworkAllocation{Network: "deos-test-program"}, false, nil
}

func (programTestNetworks) Release(context.Context, string) error                { return nil }
func (programTestNetworks) Reconcile(context.Context, map[string]struct{}) error { return nil }

func TestCanceledPublishedProgramRequestDoesNotChangeWriter(t *testing.T) {
	manager, err := runtime.NewManager(runtime.Options{
		NodeID: "program-node", StateDir: t.TempDir(), Backend: "nerdctl",
		ContainerRuntime: &webFakeRuntime{}, Networks: programTestNetworks{},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })
	router := NewRouter(slog.Default(), manager, testToken, nil)
	makeRequest := func(id string, ctx context.Context) *httptest.ResponseRecorder {
		t.Helper()
		body := strings.NewReader(`{"id":"` + id + `","orgId":"org-a","appId":"qiyao-web-program",
		"command":["python3","/program/main.py"],"memoryLimitMb":32,
		"container":{"image":"python:3.12-alpine","user":"65532:65532","readOnlyRootfs":true,
		"securityProfile":"isolated-program","networkPolicy":{"mode":"isolated"},
		"mounts":[{"source":"/volumes/org-a/qy-data-sample","target":"/data"}]}}`)
		req := httptest.NewRequest(http.MethodPost, "/v1/workloads", body).WithContext(ctx)
		req.Header.Set("Authorization", "Bearer "+testToken)
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		return res
	}
	if res := makeRequest("qy-app-current", t.Context()); res.Code != http.StatusCreated {
		t.Fatalf("create current program: %d %s", res.Code, res.Body)
	}
	canceled, cancel := context.WithCancel(t.Context())
	cancel()
	res := makeRequest("qy-app-old", canceled)
	current, err := manager.Get("qy-app-current", "org-a")
	if res.Code == http.StatusCreated || err != nil || current.Status != runtime.StatusRunning {
		t.Fatalf("canceled release replaced the current writer: response=%d current=%q err=%v", res.Code, current.Status, err)
	}
}
