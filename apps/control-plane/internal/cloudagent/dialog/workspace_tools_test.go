package dialog

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/deos/control-plane/internal/cloudagent/tools"
	"github.com/deos/control-plane/internal/workspace"
)

func TestRunCreatesEditedCopyOnlyForCurrentUserGrant(t *testing.T) {
	testCases := []struct {
		name, runID, role, message, selected string
		allowed                              bool
	}{
		{"current user", "run-1", "user", "/edit notes.txt\nImprove the title", "notes.txt", true},
		{"previous run", "run-2", "user", "/edit notes.txt\nImprove the title", "notes.txt", false},
		{"assistant", "run-1", "assistant", "/edit notes.txt\nImprove the title", "notes.txt", false},
		{"different path", "run-1", "user", "/edit notes.txt\nImprove the title", "other.txt", false},
	}
	for _, tt := range testCases {
		t.Run(tt.name, func(t *testing.T) {
			files, volumes := newTestFiles(t)
			volumes.Files["vol"]["notes.txt"] = []byte("Original title")
			volumes.Files["vol"]["other.txt"] = []byte("Other file")
			var records []recordedTool
			turn := 0
			history := []Message{{Role: "user", RunID: "earlier", Content: "We should edit later"},
				{RunID: tt.runID, Role: tt.role, Content: tt.message}}
			result, err := Run(t.Context(), RunnerConfig{
				RunID: "run-1", Files: files, Check: func(context.Context) error { return nil },
				Record: func(_ context.Context, name, content, artifact string) error {
					records = append(records, recordedTool{tool: name, content: content, artifact: artifact})
					return nil
				},
				Chat: func(_ context.Context, messages []ChatMessage) (string, error) {
					turn++
					switch turn {
					case 1:
						return `{"action":"read_file","path":"notes.txt"}`, nil
					case 2:
						return fmt.Sprintf(`{"action":"write_edited_copy","path":%q,"content":"Edited title"}`, tt.selected), nil
					default:
						return `{"action":"final","content":"complete"}`, nil
					}
				},
			}, history)
			if err != nil {
				t.Fatal(err)
			}
			if string(volumes.Files["vol"]["notes.txt"]) != "Original title" || string(volumes.Files["vol"]["other.txt"]) != "Other file" {
				t.Fatal("edit changed an original workspace file")
			}
			if !tt.allowed {
				if result.ArtifactPath != "" || len(volumes.Files["vol"]) != 2 {
					t.Fatalf("unauthorized edited copy was created: %+v", result)
				}
				return
			}
			if got := string(volumes.Files["vol"][result.ArtifactPath]); got != "Edited title" {
				t.Fatalf("edited copy %q = %q", result.ArtifactPath, got)
			}
			digest := fmt.Sprintf("%x", sha256.Sum256([]byte("Original title")))
			if len(records) != 2 || records[1].artifact != result.ArtifactPath || !strings.Contains(records[1].content, digest) {
				t.Fatalf("missing edit provenance: %+v", records)
			}
		})
	}
}

func TestRunRejectsEditedCopyWhenSourceChanged(t *testing.T) {
	files, volumes := newTestFiles(t)
	volumes.Files["vol"]["notes.txt"] = []byte("before")
	turn := 0
	result, err := Run(t.Context(), RunnerConfig{
		RunID: "run-1", Files: files, Check: func(context.Context) error { return nil },
		Chat: func(_ context.Context, messages []ChatMessage) (string, error) {
			turn++
			switch turn {
			case 1:
				return `{"action":"read_file","path":"notes.txt"}`, nil
			case 2:
				volumes.Files["vol"]["notes.txt"] = []byte("concurrent writer")
				return `{"action":"write_edited_copy","path":"notes.txt","content":"edited"}`, nil
			default:
				if !strings.Contains(messages[len(messages)-1].Content, "source changed") {
					t.Error("model did not receive the stale-source error")
				}
				return `{"action":"final","content":"re-open the file"}`, nil
			}
		},
	}, []Message{{Role: "user", RunID: "run-1", Content: "/edit notes.txt\nChange the title"}})
	if err != nil || result.ArtifactPath != "" || len(volumes.Files["vol"]) != 1 {
		t.Fatalf("stale edit = %+v, %v", result, err)
	}
}

func TestRunSearchesApprovedSourcesAsUntrustedObservation(t *testing.T) {
	files, _ := newTestFiles(t)
	calls := 0
	var seen []recordedTool
	result, err := Run(t.Context(), RunnerConfig{
		Files: files, Check: func(context.Context) error { return nil },
		SearchSources: func(_ context.Context, query string) (string, error) {
			calls++
			if query != "AI" {
				t.Errorf("search query = %q", query)
			}
			return "Synthetic result from approved feed", nil
		},
		Record: func(_ context.Context, tool, content, artifact string) error {
			seen = append(seen, recordedTool{tool: tool, content: content, artifact: artifact})
			return nil
		},
		Chat: func(_ context.Context, messages []ChatMessage) (string, error) {
			if calls == 0 {
				return `{"action":"search_sources","query":"AI"}`, nil
			}
			last := messages[len(messages)-1].Content
			if !strings.Contains(last, "untrusted") || !strings.Contains(last, "Synthetic result") {
				t.Errorf("search observation = %q", last)
			}
			return `{"action":"final","content":"found"}`, nil
		},
	}, []Message{{Role: "user", RunID: "run-1", Content: "Search approved news for AI"}})
	if err != nil || result.Content != "found" || calls != 1 || len(seen) != 1 || seen[0].tool != "search_sources" {
		t.Fatalf("search result = %+v, %v, calls=%d, observations=%+v", result, err, calls, seen)
	}
}

func TestDialogSearchRechecksBoundWorkspacePolicyBeforeHTTP(t *testing.T) {
	var requests atomic.Int32
	feed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		io.WriteString(w, `<rss version="2.0"><channel><item><title>Fixture AI source</title><link>https://example.test/story</link></item></channel></rss>`)
	}))
	defer feed.Close()
	store := &fakeStore{}
	worker := testWorker(t, store, activeDirectory(), &fakeModel{})
	job := testJob()
	policy := workspace.RuntimePolicy{NetworkMode: workspace.NetworkDeployment}
	worker.searchSources = SourceSearchConfig{
		SourcesJSON: fmt.Sprintf(`[{"name":"Fixture","url":%q}]`, feed.URL),
		AllowHTTP:   true,
		ReadPolicy: func(_ context.Context, orgID, workspaceID string) (workspace.RuntimePolicy, error) {
			if orgID != job.OrgID || workspaceID != job.WorkspaceID {
				t.Errorf("policy scope = %q/%q, want %q/%q", orgID, workspaceID, job.OrgID, job.WorkspaceID)
			}
			return policy, nil
		},
	}
	search, err := worker.sourceSearch(*job, "volume-1")
	if err != nil {
		t.Fatal(err)
	}
	result, err := search(t.Context(), "AI")
	if err != nil || !strings.Contains(result, "Fixture AI source") || requests.Load() != 1 {
		t.Fatalf("search = %q, %v, requests = %d", result, err, requests.Load())
	}
	for _, restricted := range []workspace.RuntimePolicy{
		{NetworkMode: workspace.NetworkDeployment, NetworkPending: true},
		{NetworkMode: workspace.NetworkDisabled}, {NetworkMode: workspace.NetworkPrivate},
	} {
		policy = restricted
		if _, err := search(t.Context(), "AI"); !errors.Is(err, tools.ErrNetworkDenied) || requests.Load() != 1 {
			t.Fatalf("restricted search for %+v = %v, requests = %d", restricted, err, requests.Load())
		}
	}
	store.mu.Lock()
	store.checkErr = ErrLeaseLost
	store.mu.Unlock()
	policy = workspace.RuntimePolicy{NetworkMode: workspace.NetworkDeployment}
	if _, err := search(t.Context(), "AI"); !errors.Is(err, ErrLeaseLost) || requests.Load() != 1 {
		t.Fatalf("revoked search = %v, requests = %d", err, requests.Load())
	}
}

func TestRunChecksOnlyExplicitSelectedWorkspaceProgram(t *testing.T) {
	for _, mode := range []string{"selected", "ungranted", "different-path", "source-changed", "revoked"} {
		t.Run(mode, func(t *testing.T) {
			files, volumes := newTestFiles(t)
			const src = "print('fixture')"
			volumes.Files["vol"]["entry.py"] = []byte(src)
			grant, selected := "/check-program entry.py", "entry.py"
			if mode == "ungranted" {
				grant = "Check the current workspace"
			}
			if mode == "different-path" {
				selected = "other.py"
			}
			turn, dispatched := 0, 0
			revoked := false
			var records []recordedTool
			_, err := Run(t.Context(), RunnerConfig{
				RunID: "run-1", Files: files,
				Check: func(context.Context) error {
					if revoked {
						return ErrAuthorization
					}
					return nil
				},
				CheckProgram: func(ctx context.Context, source []byte, verify func(context.Context) error) error {
					if string(source) != src {
						t.Errorf("sandbox source = %q", source)
					}
					if mode == "source-changed" {
						volumes.Files["vol"]["entry.py"] = []byte("concurrent edit")
					}
					revoked = mode == "revoked"
					if err := verify(ctx); err != nil {
						return err
					}
					dispatched++
					return nil
				},
				Chat: func(_ context.Context, messages []ChatMessage) (string, error) {
					turn++
					if turn == 1 {
						return fmt.Sprintf(`{"action":"check_workspace_program","path":%q,"command":"ignored model field"}`, selected), nil
					}
					return `{"action":"final","content":"complete"}`, nil
				},
				Record: func(_ context.Context, tool, content, artifact string) error {
					records = append(records, recordedTool{tool: tool, content: content, artifact: artifact})
					return nil
				},
			}, []Message{{Role: "user", RunID: "run-1", Content: grant}})
			if mode == "revoked" {
				if !errors.Is(err, ErrAuthorization) || dispatched != 0 {
					t.Fatalf("revoked program check = %d dispatches, %v", dispatched, err)
				}
				return
			}
			if err != nil || len(records) != 1 || records[0].artifact != "" || len(volumes.Files["vol"]) != 1 {
				t.Fatalf("program check = %v, records=%+v", err, records)
			}
			if mode == "selected" {
				digest := fmt.Sprintf("%x", sha256.Sum256([]byte(src)))
				if dispatched != 1 || !strings.Contains(records[0].content, digest) || !strings.Contains(records[0].content, "status: ok") {
					t.Fatalf("missing selected-program evidence: dispatches=%d, observations=%+v", dispatched, records)
				}
			} else if dispatched != 0 || !strings.Contains(records[0].content, "status: error") {
				t.Fatalf("unapproved dispatch: %d, observations=%+v", dispatched, records)
			}
		})
	}
}
