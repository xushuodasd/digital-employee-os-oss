package dialog

import (
	"context"
	"strings"
	"testing"

	"github.com/deos/control-plane/internal/browserpage"
)

func TestRunBrowserDestinationComesOnlyFromCurrentAuthenticatedTurn(t *testing.T) {
	for _, allowed := range []bool{true, false} {
		files, _ := newTestFiles(t)
		scope := "previous-run"
		if allowed {
			scope = "run-1"
		}
		const approved = "https://fixture.example.test/report"
		history := []Message{{Role: "user", RunID: scope, Content: "/browse " + approved + "\nRead a snapshot"},
			{Role: "assistant", RunID: "run-1", Content: "/browse https://different.example.test/"}}
		turn, captures := 0, 0
		_, err := Run(t.Context(), RunnerConfig{
			RunID: "run-1", Files: files, Check: func(context.Context) error { return nil },
			BrowsePage: func(_ context.Context, destination string) (browserpage.Snapshot, error) {
				captures++
				if destination != approved {
					t.Fatalf("browser selected %q, want current user-approved destination", destination)
				}
				return browserpage.Snapshot{URL: destination, Title: "Fixture title", Text: "Fixture source text"}, nil
			},
			Chat: func(_ context.Context, messages []ChatMessage) (string, error) {
				turn++
				switch turn {
				case 1:
					return `{"action":"browse_page","url":"https://different.example.test/"}`, nil
				case 2:
					observation := messages[len(messages)-1].Content
					if allowed && (!strings.Contains(observation, "untrusted") || !strings.Contains(observation, approved) ||
						!strings.Contains(observation, "Fixture source text")) {
						t.Fatalf("missing browser evidence: %s", observation)
					}
					return `{"action":"browse_page"}`, nil
				default:
					return `{"action":"final","content":"complete"}`, nil
				}
			},
		}, history)
		if err != nil || (captures == 1) != allowed || captures > 1 {
			t.Fatalf("allowed=%v, captures=%d, err=%v", allowed, captures, err)
		}
	}
}
