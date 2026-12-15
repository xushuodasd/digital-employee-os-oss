package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/deos/control-plane/internal/buildinfo"
)

func TestVersionReportsInjectedBuildInfo(t *testing.T) {
	router, _ := newTestRouter()
	original := buildinfo.Version
	buildinfo.Version = "test-version"
	t.Cleanup(func() { buildinfo.Version = original })

	recorder := doJSON(t, router, http.MethodGet, "/v1/version", "", "", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("version = %d: %s", recorder.Code, recorder.Body.String())
	}
	var payload struct {
		Service string `json:"service"`
		Version string `json:"version"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode version: %v", err)
	}
	if payload.Service != "control-plane" || payload.Version != "test-version" {
		t.Fatalf("version payload = %+v, want injected version", payload)
	}
}
