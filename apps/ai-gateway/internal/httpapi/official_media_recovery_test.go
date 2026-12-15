package httpapi

import (
	"encoding/base64"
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

func TestOfficialMediaFailureReplaysAfterGatewayRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "official.json")
	key := base64.StdEncoding.EncodeToString(make([]byte, 32))
	newGateway := func() http.Handler {
		t.Helper()
		store, err := config.OpenOfficialStore(path, key)
		if err != nil {
			t.Fatal(err)
		}
		return NewRouter(slog.New(slog.NewTextHandler(io.Discard, nil)), config.Config{
			OfficialModels: store, InternalAPIToken: "synthetic-internal-token", Currency: "CNY",
		})
	}
	const pathBase = "/internal/v1/official/model-invocations"
	const original = `{"model":"missing","capability":"speech","input":{"text":"hello"}}`
	send := func(h http.Handler, method, path, owner, body string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequestWithContext(t.Context(), method, path, strings.NewReader(body))
		req.Header.Set("X-Internal-Token", "synthetic-internal-token")
		req.Header.Set("X-Tenant-ID", "org")
		req.Header.Set("X-Subject-ID", owner)
		req.Header.Set("Idempotency-Key", "job-key")
		reply := httptest.NewRecorder()
		h.ServeHTTP(reply, req)
		return reply
	}
	first := newGateway()
	started := send(first, http.MethodPost, pathBase, "owner", original)
	if started.Code != http.StatusAccepted {
		t.Fatalf("submit: %d %s", started.Code, started.Body)
	}
	jobPath := pathBase + "/" + started.Header().Get("X-Deos-Trace-Id")
	deadline := time.Now().Add(3 * time.Second)
	for {
		result := send(first, http.MethodGet, jobPath, "owner", "")
		if result.Code == http.StatusOK && strings.Contains(result.Body.String(), "model_not_found") {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("first gateway did not finish: %d %s", result.Code, result.Body)
		}
		time.Sleep(10 * time.Millisecond)
	}

	restarted := newGateway()
	if found := send(restarted, http.MethodGet, jobPath, "owner", ""); found.Code != http.StatusOK ||
		!strings.Contains(found.Body.String(), "model_not_found") {
		t.Errorf("restarted gateway lookup: %d %s", found.Code, found.Body)
	}
	if found := send(restarted, http.MethodGet, jobPath, "other-owner", ""); found.Code != http.StatusNotFound {
		t.Errorf("cross-owner query: %d %s", found.Code, found.Body)
	}
	if replay := send(restarted, http.MethodPost, pathBase, "owner", original); replay.Code != http.StatusOK ||
		!strings.Contains(replay.Body.String(), "model_not_found") {
		t.Errorf("restarted gateway replay: %d %s", replay.Code, replay.Body)
	}
	changed := strings.Replace(original, "hello", "different", 1)
	if conflict := send(restarted, http.MethodPost, pathBase, "owner", changed); conflict.Code != http.StatusConflict {
		t.Errorf("changed replay input: %d %s", conflict.Code, conflict.Body)
	}
}
