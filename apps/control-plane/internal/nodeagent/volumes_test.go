package nodeagent

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestGuardedUploadCannotWriteThroughLegacyNode(t *testing.T) {
	writes := make(chan string, 2)
	router := http.NewServeMux()
	router.HandleFunc("PUT /v1/volumes/{id}/content", func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, "invalid body", http.StatusBadRequest)
			return
		}
		writes <- string(body)
		w.WriteHeader(http.StatusNoContent)
	})
	server := httptest.NewServer(router)
	defer server.Close()
	client, err := NewClient(server.URL, "", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()

	if err := client.UploadIfAbsent(ctx, "workspace", "org", "report.txt", strings.NewReader("new"), 3); err == nil {
		t.Fatal("legacy node accepted guarded upload")
	}
	select {
	case value := <-writes:
		t.Fatalf("guarded upload reached legacy writer with %q", value)
	default:
	}

	if err := client.Upload(ctx, "workspace", "org", "report.txt", strings.NewReader("replace"), 7); err != nil {
		t.Fatal(err)
	}
	select {
	case value := <-writes:
		if value != "replace" {
			t.Fatalf("legacy writer got %q, want replace", value)
		}
	default:
		t.Fatal("replacement did not reach legacy writer")
	}
}
