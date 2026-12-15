package dialog

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
)

type skillTestQueue struct {
	*personalAppQueue
	parents   []Job
	revisions []Job
	linked    bool
}

func (q *skillTestQueue) EnqueuePersonalAppFromDialog(_ context.Context, parent Job) (dialogstore.PersonalAppTurn, error) {
	q.parents = append(q.parents, parent)
	return dialogstore.PersonalAppTurn{ConversationID: "783ab275-2bf1-41e0-b640-6589df6f22c8"}, nil
}

func (q *skillTestQueue) HasPersonalAppForDialog(context.Context, Job) (bool, error) {
	return q.linked, nil
}

func (q *skillTestQueue) EnqueuePersonalAppRevisionFromDialog(_ context.Context, parent Job) (dialogstore.PersonalAppTurn, error) {
	q.revisions = append(q.revisions, parent)
	return dialogstore.PersonalAppTurn{ConversationID: "783ab275-2bf1-41e0-b640-6589df6f22c8"}, nil
}

func TestAppBuildSkillUsesAuthorizedParent(t *testing.T) {
	queue := &skillTestQueue{personalAppQueue: &personalAppQueue{fakeStore: &fakeStore{}}}
	job := *testJob()
	worker := personalAppTestWorker(t, queue, &fakeModel{}, nil, nil)
	if create, revise, err := worker.appSubmissionsForRun(t.Context(), job); err != nil || create != nil || revise != nil {
		t.Fatal("disabled build was advertised")
	}
	worker.personalAppDrafts = &fakeDraftWriter{}
	if create, revise, err := worker.appSubmissionsForRun(t.Context(), testPersonalAppJob()); err != nil || create != nil || revise != nil {
		t.Fatal("build exposed inside a child build")
	}
	build, revise, err := worker.appSubmissionsForRun(t.Context(), job)
	if err != nil || build == nil || revise != nil {
		t.Fatal("enabled build missing")
	}
	queue.checkErr = errors.New("revoked")
	if _, err := build(t.Context()); !errors.Is(err, ErrLeaseLost) || len(queue.parents) != 0 {
		t.Fatalf("revoked parent queued a child: %v, %v", err, queue.parents)
	}
	queue.checkErr = nil
	worker.directory = fakeDirectory{}
	if _, err := build(t.Context()); !errors.Is(err, ErrAuthorization) || len(queue.parents) != 0 {
		t.Fatalf("unauthorized owner queued a child: %v, %v", err, queue.parents)
	}
	worker.directory = activeDirectory()
	receipt, err := build(t.Context())
	if err != nil || len(queue.parents) != 1 || queue.parents[0] != job ||
		receipt != `{"status":"queued","conversationId":"783ab275-2bf1-41e0-b640-6589df6f22c8"}` {
		t.Fatalf("unexpected enqueue: %s, %v, %v", receipt, err, queue.parents)
	}
}

func TestLinkedAppRevisionUsesCurrentAuthorizedParent(t *testing.T) {
	job := *testJob()
	queue := &skillTestQueue{personalAppQueue: &personalAppQueue{fakeStore: &fakeStore{}}, linked: true}
	worker := personalAppTestWorker(t, queue, &fakeModel{}, nil, nil)
	worker.personalAppDrafts = &fakeDraftWriter{}
	create, revise, err := worker.appSubmissionsForRun(t.Context(), job)
	if err != nil || create == nil || revise == nil {
		t.Fatalf("missing enabled tools: %v", err)
	}
	queue.checkErr = errors.New("revoked")
	if _, err := revise(t.Context()); !errors.Is(err, ErrLeaseLost) || len(queue.revisions) != 0 {
		t.Fatalf("revoked revision queued: %v", err)
	}
	queue.checkErr = nil
	receipt, err := revise(t.Context())
	if err != nil || len(queue.revisions) != 1 || queue.revisions[0] != job || len(queue.parents) != 0 || !strings.Contains(receipt, "783ab275-2bf1-41e0-b640-6589df6f22c8") {
		t.Fatalf("unexpected revision receipt %s, err %v", receipt, err)
	}
}

func TestFollowupUsesRevisionToolOnBothTransports(t *testing.T) {
	for _, transport := range []string{"native", "legacy"} {
		t.Run(transport, func(t *testing.T) {
			files, _ := newTestFiles(t)
			calls, revisions := 0, 0
			cfg := RunnerConfig{Files: files, Check: func(context.Context) error { return nil },
				BuildPersonalApp:  func(context.Context) (string, error) { t.Fatal("created another app"); return "", nil },
				RevisePersonalApp: func(context.Context) (string, error) { revisions++; return "queued", nil },
				Record:            func(context.Context, string, string, string) error { t.Fatal("receipt stored twice"); return nil },
			}
			const feedback = "不好看，我想要炫酷的页面"
			if transport == "native" {
				cfg.Native = func(_ context.Context, step int, messages, tools json.RawMessage) (dialogofficial.ToolTurn, error) {
					calls++
					if step != 1 || !strings.Contains(string(tools), ActionRevisePersonalApp) || !strings.Contains(string(messages), feedback) || !strings.Contains(string(messages), "verified earlier app build") {
						t.Fatal("missing linked current request")
					}
					return dialogofficial.ToolTurn{Finish: "tool_calls", ToolCalls: json.RawMessage(`[{"id":"revise","type":"function","function":{"name":"revise_personal_app","arguments":"{}"}}]`)}, nil
				}
			} else {
				cfg.Chat = func(_ context.Context, messages []ChatMessage) (string, error) {
					calls++
					if !strings.Contains(messages[0].Content, ActionRevisePersonalApp) || !strings.Contains(messages[1].Content, feedback) {
						t.Fatal("missing linked current request")
					}
					return `{"action":"revise_personal_app"}`, nil
				}
			}
			result, err := Run(t.Context(), cfg, []Message{{Role: "user", Content: "做一个作品集"}, {Role: "assistant", Content: "喜欢什么风格？"}, {Role: "user", Content: feedback}})
			if err != nil || result.Content != buildSubmittedText || calls != 1 || revisions != 1 {
				t.Fatalf("result=%+v, calls=%d, revisions=%d, err=%v", result, calls, revisions, err)
			}
		})
	}
	action, err := parseAction(`{"action":"revise_personal_app","appId":"foreign"}`)
	if err != nil || action.argErr == nil {
		t.Fatalf("invalid targeting argument accepted: %+v, %v", action, err)
	}
}
