package nodeagent

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestBrowserSnapshotProxyIsFixedBoundedAndRedirectFree(t *testing.T) {
	var hits atomic.Int32
	var redirects atomic.Int32
	fixture := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/outside" {
			redirects.Add(1)
			return
		}
		if r.URL.Path != "/v1/workloads/qy-browser-sample/web/8199/snapshot" || r.URL.Query().Get("orgId") != "fixture-org" ||
			r.Header.Get("X-Deos-Internal-Token") != "fixture-token" || r.Method != "GET" {
			t.Errorf("unexpected local request: %s %s", r.Method, r.URL)
		}
		if hits.Add(1) == 1 {
			http.Redirect(w, r, "/outside", 302)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		io.WriteString(w, strings.Repeat(" ", (32<<10)+1))
	}))
	defer fixture.Close()
	client, err := NewClient(fixture.URL, "fixture-token", nil)
	if err != nil {
		t.Fatal(err)
	}
	if status, body, err := client.ReadBrowserSnapshot(t.Context(), "qy-browser-sample", "fixture-org"); err != nil || status != 302 || body != nil {
		t.Fatalf("redirect was not stopped: %d, %d bytes, %v", status, len(body), err)
	}
	if _, body, err := client.ReadBrowserSnapshot(t.Context(), "qy-browser-sample", "fixture-org"); !errors.Is(err, ErrInvalid) || body != nil {
		t.Fatalf("oversized snapshot: %d bytes, %v", len(body), err)
	}
	if redirects.Load() != 0 {
		t.Fatal("browser result request followed a redirect outside its authenticated endpoint")
	}
}
