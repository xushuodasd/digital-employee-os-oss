package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/employee"
	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
)

func TestQiyaoCloudTaskRunsInWorkerAndReplays(t *testing.T) {
	var calls atomic.Int32
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if bearerToken(r) == "" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		calls.Add(1)
		fakeGatewayHandler(w, r)
	}))
	defer gateway.Close()
	const workerToken = "example-worker-secret-only-used-in-tests"
	handler, err := employee.NewWorkerHandler(gateway.URL, workerToken)
	if err != nil {
		t.Fatal(err)
	}
	workerServer := httptest.NewServer(handler)
	defer workerServer.Close()
	worker, err := employee.NewRemoteWorker(workerServer.URL, workerToken)
	if err != nil {
		t.Fatal(err)
	}
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(slog.Default(), store.NewMemory(), manager, internalToken, 12, testGatewayURL,
		WithCurrentAccount(), WithQiyaoWorker(worker))
	session := login(t, router, "demo@deos.local", "demo1234")
	base := "/v1/orgs/" + session.User.OrgID
	idempotencyKey := uuid.NewString()
	input := map[string]string{"input": "把项目进展整理成三句话"}

	create := doJSON(t, router, http.MethodPost, base+"/qiyao/tasks", session.Token, idempotencyKey, input)
	if create.Code != http.StatusAccepted {
		t.Fatalf("create %d: %s", create.Code, create.Body.String())
	}
	var task domain.DesktopTask
	if err := json.Unmarshal(create.Body.Bytes(), &task); err != nil {
		t.Fatal(err)
	}
	replay := doJSON(t, router, http.MethodPost, base+"/qiyao/tasks", session.Token, idempotencyKey, input)
	var replayed domain.DesktopTask
	if err := json.Unmarshal(replay.Body.Bytes(), &replayed); err != nil {
		t.Fatal(err)
	}
	if replay.Code != http.StatusOK || replayed.ID != task.ID {
		t.Fatalf("replay %d: %s", replay.Code, replay.Body.String())
	}
	conflict := doJSON(t, router, http.MethodPost, base+"/qiyao/tasks", session.Token, idempotencyKey,
		map[string]string{"input": "不同的任务"})
	if conflict.Code != http.StatusConflict {
		t.Fatalf("idempotency conflict %d: %s", conflict.Code, conflict.Body.String())
	}
	final := waitDesktopTask(t, router, session.Token, base+"/desktop", task.ID, 2*time.Second)
	if final.Status != domain.DesktopTaskSucceeded || final.Source != qiyaoTaskSource ||
		final.Output == "" || final.CostMicros != 320 || calls.Load() != 1 {
		t.Fatalf("cloud task %+v, gateway calls %d", final, calls.Load())
	}
}

func TestQiyaoCatalogTenantVisibilityUpdatesAndDisabledAccount(t *testing.T) {
	root := t.TempDir()
	packageID := "qiyao-briefing"
	path := filepath.Join(root, "packages", packageID)
	if err := os.MkdirAll(path, 0o755); err != nil {
		t.Fatal(err)
	}
	writeRelease := func(version, data string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(path, version+".qydlc"), []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
		digest := sha256.Sum256([]byte(data))
		index, err := json.Marshal(qiyaoCatalog{Items: []qiyaoRelease{{
			ID: packageID, Version: version, Kind: "dlc", Name: "简报",
			SHA256: hex.EncodeToString(digest[:]), OrgIDs: []string{demoOrgID},
		}}})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, "catalog.json"), index, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	writeRelease("1.0.0", "first package")
	router, _, _ := newDesktopTestRouter(t, WithCurrentAccount(), WithQiyaoCatalog(root))
	owner := login(t, router, "demo@deos.local", "demo1234")
	viewer := login(t, router, "viewer@deos.local", "viewer1234")
	other := login(t, router, "other@deos.local", "other1234")
	base := "/v1/orgs/" + demoOrgID
	catalogURL := base + "/qiyao/releases"
	download := catalogURL + "/" + packageID + "/"
	check := func(path, token string, code int, expected string) {
		t.Helper()
		response := doJSON(t, router, http.MethodGet, path, token, "", nil)
		if response.Code != code || (expected != "" && response.Body.String() != expected) {
			t.Fatalf("GET %s = %d: %s", path, response.Code, response.Body.String())
		}
	}
	check(download+"1.0.0", viewer.Token, http.StatusOK, "first package")
	check(download+"1.0.0", other.Token, http.StatusForbidden, "")
	check("/v1/orgs/"+otherOrgID+"/qiyao/releases", other.Token, http.StatusOK, "{\"items\":[]}\n")
	check("/v1/orgs/"+otherOrgID+"/qiyao/releases/"+packageID+"/1.0.0", other.Token, http.StatusNotFound, "")

	writeRelease("1.1.0", "updated package")
	check(download+"1.0.0", viewer.Token, http.StatusNotFound, "")
	check(download+"1.1.0", viewer.Token, http.StatusOK, "updated package")
	if err := os.WriteFile(filepath.Join(path, "1.1.0.qydlc"), []byte("changed contents"), 0o644); err != nil {
		t.Fatal(err)
	}
	check(download+"1.1.0", viewer.Token, http.StatusServiceUnavailable, "")

	update := doJSON(t, router, http.MethodPatch, base+"/members/"+viewer.User.ID, owner.Token, "",
		map[string]string{"status": "disabled"})
	if update.Code != http.StatusOK {
		t.Fatalf("disable account %d: %s", update.Code, update.Body.String())
	}
	check(catalogURL, viewer.Token, http.StatusUnauthorized, "")
	check(base+"/desktop/tasks", viewer.Token, http.StatusUnauthorized, "")
}
