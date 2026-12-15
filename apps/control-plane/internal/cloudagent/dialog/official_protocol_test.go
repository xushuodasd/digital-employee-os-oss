package dialog

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// The 385-byte second-turn greeting is replayed at the HTTP boundary.
// Both account routes must negotiate chat-only mode and preserve the full reply.
func TestWorkerOfficialLegacyGreetingReplay(t *testing.T) {
	job := testJob()
	for _, route := range []string{"same-stack", "legacy-account"} {
		t.Run(route, func(t *testing.T) {
			var invokes int
			handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				if r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/models") {
					_, _ = w.Write([]byte(`{"models":[{"id":"legacy","enabled":true,"default":true,"capabilities":["chat"]}]}`))
					return
				}
				if r.Method != http.MethodPost || !strings.HasSuffix(r.URL.Path, "/model-invocations") {
					http.NotFound(w, r)
					return
				}
				invokes++
				var request struct {
					Model, Capability string
					Input             struct {
						Messages []ChatMessage
						Tools    json.RawMessage
					}
				}
				if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
					t.Error(err)
					http.Error(w, "invalid request", http.StatusBadRequest)
					return
				}
				if request.Model != "legacy" || request.Capability != "chat" || len(request.Input.Tools) != 0 {
					t.Errorf("unexpected legacy request: %+v", request)
				}
				messages := request.Input.Messages
				if len(messages) != 2 || messages[1].Role != "user" || !strings.Contains(messages[1].Content, "哈喽") {
					t.Error("missing greeting in model input")
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{
					"message":       map[string]string{"role": "assistant", "content": greetingReplayRaw},
					"finish_reason": "stop",
				}}})
			})
			store := &fakeStore{history: []Message{{Role: "user", Content: "哈喽"}, {Role: "assistant", Content: "你好。"}, {Role: "user", Content: "哈喽"}}}
			worker := testWorker(t, store, activeDirectory(), &fakeModel{})
			worker.model = testOfficialWorkerModel(t, route, *job, handler)
			worker.runJob(t.Context(), *job)
			_, observations, finishes := store.snapshot()
			if invokes != 1 || observations != 0 || len(finishes) != 1 || finishes[0] != (finishCall{StatusSucceeded, greetingReplayText}) {
				t.Fatalf("model calls=%d, observations=%d, finishes=%+v", invokes, observations, finishes)
			}
		})
	}
}
