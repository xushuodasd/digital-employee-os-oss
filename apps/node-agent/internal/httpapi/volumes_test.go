package httpapi

import (
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/deos/node-agent/internal/volume"
)

type pausedUpload struct {
	*strings.Reader
	started chan struct{}
	resume  chan struct{}
}

func (p *pausedUpload) Read(buf []byte) (int, error) {
	if p.started != nil {
		close(p.started)
		p.started = nil
		<-p.resume
	}
	return p.Reader.Read(buf)
}

func TestVolumeConditionalUploadRejectsFileCreatedWhileStreaming(t *testing.T) {
	store, err := volume.NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.Ensure(volume.EnsureRequest{ID: "files", OrgID: "org"}); err != nil {
		t.Fatal(err)
	}
	router := NewRouter(slog.Default(), nil, testToken, store)
	path := "/v1/volumes/files/content?orgId=org&path=report.txt"
	started := make(chan struct{})
	resume := make(chan struct{})
	defer close(resume)
	body := &pausedUpload{Reader: strings.NewReader("first"), started: started, resume: resume}
	req := httptest.NewRequest(http.MethodPost, path, body)
	req.Header.Set("X-Deos-Internal-Token", testToken)
	req.Header.Set("If-None-Match", "*")
	first := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		router.ServeHTTP(first, req)
		close(done)
	}()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("first upload did not start streaming")
	}

	req = httptest.NewRequest(http.MethodPost, path, strings.NewReader("second"))
	req.Header.Set("X-Deos-Internal-Token", testToken)
	second := httptest.NewRecorder()
	router.ServeHTTP(second, req)
	if second.Code != http.StatusNoContent {
		t.Fatalf("concurrent create=%d %s", second.Code, second.Body.String())
	}
	// This upload began first but must never replace the published sibling.
	resume <- struct{}{}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("first upload did not finish")
	}
	if first.Code != http.StatusPreconditionFailed || !strings.Contains(first.Body.String(), `"code":"FILE_EXISTS"`) {
		t.Fatalf("first upload=%d %s", first.Code, first.Body.String())
	}

	req = httptest.NewRequest(http.MethodGet, path, nil)
	req.Header.Set("X-Deos-Internal-Token", testToken)
	current := httptest.NewRecorder()
	router.ServeHTTP(current, req)
	if current.Code != http.StatusOK || current.Body.String() != "second" {
		t.Fatalf("published file=%d %s", current.Code, current.Body.String())
	}
}
