package dialog

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
)

// These are the three assistant content fields from the 2026-12-10 md run.
// None of them arrived in a native tool_calls field.
var incidentMD = []string{
	"```json\n{\"action\":\"list_files\",\"path\":\".\"}\n```",
	`{"action":"list_files","path":"qiyao-document-check-1796309582062"}`,
	`<｜｜DSML｜｜ calls>
<｜｜DSML｜｜ invoke name="read_file">
<｜｜DSML｜｜ parameter name="path" string="true">qiyao-document-check-1796309582062/preview.md</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>`,
}

func TestWorkerReplayAmbiguousMD(t *testing.T) {
	store := &fakeStore{history: []Message{{Role: "user", Content: "哈喽"}, {Role: "assistant", Content: "模型返回了无法识别的动作，任务已失败。"}, {Role: "user", Content: "md"}}}
	model := &fakeModel{content: incidentMD[0]}
	worker := testWorker(t, store, activeDirectory(), model)
	// No workspace, catalog or model dependency should be touched even when a
	// model would choose the exact same first list_files as in the incident.
	worker.volumes = nil
	worker.model = nil
	worker.runJob(t.Context(), *testJob())
	_, records, finishes := store.snapshot()
	if records != 0 || len(finishes) != 1 || finishes[0].status != StatusSucceeded || !strings.Contains(finishes[0].content, "查找 Markdown") {
		t.Fatalf("records=%d finishes=%+v", records, finishes)
	}
	for i, raw := range incidentMD {
		a, err := parseAction(raw)
		if i < 2 && (err != nil || a.Kind != ActionListFiles) {
			t.Fatalf("historical list %d: %+v, %v", i, a, err)
		}
		if i == 2 && !errors.Is(err, ErrInvalidAction) {
			t.Fatalf("accepted historical DSML text: %+v, %v", a, err)
		}
	}
	if got := formatClarification([]Message{{Role: "assistant", Content: "你可以说「读一下 xxx.md 的内容」。想从哪儿开始？"}, {Role: "user", Content: "md"}}); got == "" {
		t.Fatal("example file name incorrectly approved access")
	}
	if got := formatClarification([]Message{{Role: "assistant", Content: "你希望用什么格式输出？"}, {Role: "user", Content: "md"}}); got != "" {
		t.Fatalf("blocked format answer: %s", got)
	}
}

func TestWorkerNegotiatesNativeSkillsAndFinishes(t *testing.T) {
	// Synthetic native response for an explicit operation; the historical md
	// incident did not contain any structured function calls.
	job := testJob()
	for _, route := range []string{"same-stack", "legacy-account"} {
		t.Run(route, func(t *testing.T) {
			var invokes int
			var firstKey string
			handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				if strings.HasSuffix(r.URL.Path, "/models") {
					_, _ = w.Write([]byte(`{"models":[{"id":"native","enabled":true,"default":true,"capabilities":["chat","tools"]}]}`))
					return
				}
				var req struct {
					Capability string
					Input      struct {
						Messages []nativeMessage
						Tools    []struct{ Function struct{ Name string } }
					}
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
					t.Error(err)
					w.WriteHeader(400)
					return
				}
				if req.Capability != "tools" {
					t.Errorf("wrong capability %q", req.Capability)
				}
				var names []string
				for _, tool := range req.Input.Tools {
					names = append(names, tool.Function.Name)
				}
				invokes++
				key := r.Header.Get("Idempotency-Key")
				switch invokes {
				case 1:
					if len(req.Input.Messages) != 2 || !strings.Contains(req.Input.Messages[1].Content, "工作目录是根目录。") || !strings.Contains(req.Input.Messages[1].Content, "列一下刚才那个目录。") {
						t.Errorf("lost follow-up context: %+v", req.Input.Messages)
					}
					firstKey = key
					w.WriteHeader(http.StatusServiceUnavailable)
					_, _ = w.Write([]byte(`{"error":{"code":"gateway_unavailable"}}`))
				case 2:
					if !strings.Contains(strings.Join(names, ","), ActionListFiles) {
						t.Errorf("missing list skill: %v", names)
					}
					if key == "" || key != firstKey {
						t.Errorf("retry did not reuse gateway key: %q != %q", key, firstKey)
					}
					_, _ = w.Write([]byte(`{"model":"native","choices":[{"message":{"role":"assistant","tool_calls":[{"id":"call-1","type":"function","function":{"name":"list_files","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}`))
				case 3:
					if key == "" || key == firstKey {
						t.Errorf("next model turn did not get a fresh key: %q", key)
					}
					h := req.Input.Messages
					if len(h) != 4 || h[2].Role != "assistant" || len(h[2].Calls) != 1 || h[2].Calls[0].ID != "call-1" || h[3].CallID != "call-1" || h[3].Role != "tool" || !strings.Contains(h[3].Content, "\nstatus: ok\n") {
						t.Errorf("native observation not paired: %+v", h)
					}
					_, _ = w.Write([]byte(`{"model":"native","choices":[{"message":{"role":"assistant","content":"已查看目录。"},"finish_reason":"stop"}]}`))
				default:
					t.Errorf("unexpected call %d", invokes)
					w.WriteHeader(500)
				}
			})
			store := &fakeStore{history: []Message{{Role: "user", Content: "请列出工作区根目录。"}, {Role: "assistant", Content: "工作目录是根目录。"}, {Role: "user", Content: "列一下刚才那个目录。"}}}
			worker := testWorker(t, store, activeDirectory(), &fakeModel{})
			worker.model = testOfficialWorkerModel(t, route, *job, handler)
			worker.runJob(t.Context(), *job)
			_, records, finishes := store.snapshot()
			if invokes != 3 || records != 1 || len(finishes) != 1 || finishes[0] != (finishCall{StatusSucceeded, "已查看目录。"}) {
				t.Fatalf("calls=%d observations=%d finishes=%v", invokes, records, finishes)
			}
		})
	}
}

func TestNativeRejectsInvalidBatchBeforeDispatch(t *testing.T) {
	for _, tc := range []struct {
		name  string
		turn  dialogofficial.ToolTurn
		limit int
		want  error
	}{
		{"DSML text", dialogofficial.ToolTurn{Finish: "stop", Text: incidentMD[2]}, 2, ErrInvalidAction},
		{"unknown sibling", dialogofficial.ToolTurn{Finish: "tool_calls", ToolCalls: json.RawMessage(`[{"id":"one","type":"function","function":{"name":"list_files","arguments":"{}"}},{"id":"two","type":"function","function":{"name":"hidden","arguments":"{}"}}]`)}, 3, ErrInvalidAction},
		{"extra argument", dialogofficial.ToolTurn{Finish: "tool_calls", ToolCalls: json.RawMessage(`[{"id":"one","type":"function","function":{"name":"list_files","arguments":"{\"action\":\"write_report\"}"}}]`)}, 3, ErrInvalidAction},
		{"batch over budget", dialogofficial.ToolTurn{Finish: "tool_calls", ToolCalls: json.RawMessage(`[{},{}]`)}, 1, ErrStepLimit},
	} {
		t.Run(tc.name, func(t *testing.T) {
			files, _ := newTestFiles(t)
			checks := 0
			_, err := Run(t.Context(), RunnerConfig{Files: files, MaxCalls: tc.limit, Check: func(context.Context) error { checks++; return nil }, Native: func(context.Context, int, json.RawMessage, json.RawMessage) (dialogofficial.ToolTurn, error) {
				return tc.turn, nil
			}}, []Message{{Role: "user", Content: "查看文件"}})
			if !errors.Is(err, tc.want) || checks != 1 {
				t.Fatalf("error=%v checks=%d; tool dispatch must not start", err, checks)
			}
		})
	}
}

func TestWorkerReplayGreeting(t *testing.T) {
	// The recorded 385-byte assistant message ends after the JSON object.
	const raw = "```json\n" + `{"action":"final","content":"哈喽！我是七曜巡星 👋\n\n我可以帮你查看当前工作区的文件：列目录、读文本内容，也可以把结果整理成一份报告。\n\n你可以直接说想做什么，比如：\n- 「看看根目录有哪些文件」\n- 「读一下 xxx.md 的内容」\n- 「把刚才的了解整理成报告」\n\n想从哪儿开始？"}`
	store := &fakeStore{history: []Message{{Role: "user", Content: "哈喽"}, {Role: "assistant", Content: "你好。"}, {Role: "user", Content: "哈喽"}}}
	model := &fakeModel{content: raw}
	worker := testWorker(t, store, activeDirectory(), model)
	worker.runJob(t.Context(), *testJob())
	_, records, finishes := store.snapshot()
	var expected struct{ Content string }
	if len(raw) != 385 || json.Unmarshal([]byte(strings.TrimPrefix(raw, "```json\n")), &expected) != nil {
		t.Fatal("invalid incident fixture")
	}
	if len(model.snapshot()) != 1 || records != 0 || len(finishes) != 1 || finishes[0] != (finishCall{StatusSucceeded, expected.Content}) {
		t.Fatalf("records=%d finishes=%+v", records, finishes)
	}
}

func TestNativeSkillStopsAfterLeaseLoss(t *testing.T) {
	files, _ := newTestFiles(t)
	checks := 0
	_, err := Run(t.Context(), RunnerConfig{Files: files, Check: func(context.Context) error {
		checks++
		if checks > 1 {
			return ErrLeaseLost
		}
		return nil
	}, Native: func(context.Context, int, json.RawMessage, json.RawMessage) (dialogofficial.ToolTurn, error) {
		return dialogofficial.ToolTurn{Finish: "tool_calls", ToolCalls: json.RawMessage(`[{"id":"write","type":"function","function":{"name":"write_report","arguments":"{\"content\":\"draft\"}"}}]`)}, nil
	}}, []Message{{Role: "user", Content: "写报告"}})
	if !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("lease error=%v", err)
	}
}

func TestNativeBuildSkillSubmitsOnce(t *testing.T) {
	files, _ := newTestFiles(t)
	builds := 0
	result, err := Run(t.Context(), RunnerConfig{Files: files, BuildPersonalApp: func(context.Context) (string, error) { builds++; return `{"status":"queued"}`, nil }, Check: func(context.Context) error { return nil }, Record: func(context.Context, string, string, string) error {
		t.Fatal("build already has a durable receipt")
		return nil
	}, Native: func(_ context.Context, step int, _ json.RawMessage, tools json.RawMessage) (dialogofficial.ToolTurn, error) {
		if step != 1 || !strings.Contains(string(tools), "build_personal_app") {
			t.Fatal("missing first-turn build skill")
		}
		return dialogofficial.ToolTurn{Finish: "tool_calls", ToolCalls: json.RawMessage(`[{"id":"build","type":"function","function":{"name":"build_personal_app","arguments":"{}"}}]`)}, nil
	}}, []Message{{Role: "user", Content: "请制作一个笔记应用"}})
	if err != nil || builds != 1 || !strings.Contains(result.Content, "已提交") {
		t.Fatalf("result=%+v builds=%d err=%v", result, builds, err)
	}
}

func TestPiDialogRejectsLateBuild(t *testing.T) {
	files, _ := newTestFiles(t)
	_, err := Run(t.Context(), RunnerConfig{
		Files: files, Check: func(context.Context) error { return nil },
		BuildPersonalApp: func(context.Context) (string, error) {
			t.Fatal("a tool observation must not initiate a build")
			return "", nil
		},
		Native: func(_ context.Context, step int, _ json.RawMessage, tools json.RawMessage) (dialogofficial.ToolTurn, error) {
			if step == 1 {
				return dialogofficial.ToolTurn{Finish: "tool_calls", ToolCalls: json.RawMessage(`[ {"id":"list","type":"function","function":{"name":"list_files","arguments":"{}"}} ]`)}, nil
			}
			if step != 2 || strings.Contains(string(tools), ActionBuildPersonalApp) {
				t.Fatalf("unexpected declarations for step %d: %s", step, tools)
			}
			return dialogofficial.ToolTurn{Finish: "tool_calls", ToolCalls: json.RawMessage(`[ {"id":"build","type":"function","function":{"name":"build_personal_app","arguments":"{}"}} ]`)}, nil
		},
	}, []Message{{Role: "user", Content: "查看目录"}})
	if !errors.Is(err, ErrInvalidAction) {
		t.Fatalf("late build error = %v", err)
	}
}

func TestPiDialogKeepsFinalTextWithEmptyCalls(t *testing.T) {
	for _, empty := range []string{"[]", "null"} {
		t.Run(empty, func(t *testing.T) {
			files, _ := newTestFiles(t)
			result, err := Run(t.Context(), RunnerConfig{
				Files: files, Check: func(context.Context) error { return nil },
				Native: func(context.Context, int, json.RawMessage, json.RawMessage) (dialogofficial.ToolTurn, error) {
					return dialogofficial.ToolTurn{Finish: "stop", Text: "你好！", ToolCalls: json.RawMessage(empty)}, nil
				},
			}, []Message{{Role: "user", Content: "你好"}})
			if err != nil || result.Content != "你好！" {
				t.Fatalf("result=%+v err=%v", result, err)
			}
		})
	}
}

func TestPiDialogDoesNotRetryAuthorizationOrBillingErrors(t *testing.T) {
	for _, code := range []string{dialogofficial.CodeForbidden, dialogofficial.CodeInsufficientBalance, dialogofficial.CodeBudgetExceeded} {
		t.Run(code, func(t *testing.T) {
			files, _ := newTestFiles(t)
			calls := 0
			failure := &dialogofficial.Error{Code: code}
			_, err := Run(t.Context(), RunnerConfig{
				Files: files, Check: func(context.Context) error { return nil },
				Native: func(context.Context, int, json.RawMessage, json.RawMessage) (dialogofficial.ToolTurn, error) {
					calls++
					return dialogofficial.ToolTurn{}, failure
				},
			}, []Message{{Role: "user", Content: "你好"}})
			if !errors.Is(err, failure) || calls != 1 {
				t.Fatalf("error=%v calls=%d", err, calls)
			}
		})
	}
}

func TestPiDialogRetriesAfterReportWithoutRepeatingWrite(t *testing.T) {
	files, volumes := newTestFiles(t)
	const report = "report to keep out of the next tool transcript"
	var records, calls int
	var previousRequest string
	result, err := Run(t.Context(), RunnerConfig{
		Files: files, Check: func(context.Context) error { return nil },
		BuildPersonalApp: func(context.Context) (string, error) {
			t.Fatal("report run invoked app build")
			return "", nil
		},
		Record: func(_ context.Context, tool, content, path string) error {
			records++
			if tool != ActionWrite || path != files.ArtifactPath() || !strings.Contains(content, "status: ok") {
				t.Fatalf("unexpected journal entry: %s %s %s", tool, path, content)
			}
			return nil
		},
		Native: func(_ context.Context, step int, messages, tools json.RawMessage) (dialogofficial.ToolTurn, error) {
			calls++
			if step == 1 {
				if !strings.Contains(string(tools), ActionBuildPersonalApp) {
					t.Fatal("missing build declaration for the first step")
				}
				return dialogofficial.ToolTurn{Finish: "tool_calls", ToolCalls: json.RawMessage(`[ {"id":"write","type":"function","function":{"name":"write_report","arguments":"{\"content\":\"` + report + `\"}"}} ]`)}, nil
			}
			if strings.Contains(string(tools), ActionBuildPersonalApp) || strings.Contains(string(tools), `"name":""`) {
				t.Fatalf("invalid follow-up tools: %s", tools)
			}
			if step != 2 || strings.Contains(string(messages), report) || !strings.Contains(string(messages), "previous write content omitted") || !strings.Contains(string(messages), `"tool_call_id":"write"`) {
				t.Fatalf("invalid write history at step %d: %s", step, messages)
			}
			request := string(messages) + string(tools)
			if calls == 2 {
				previousRequest = request
				return dialogofficial.ToolTurn{}, &dialogofficial.Error{Code: dialogofficial.CodeUnavailable}
			}
			if calls != 3 || request != previousRequest {
				t.Fatalf("unexpected retry number %d or altered request", calls)
			}
			return dialogofficial.ToolTurn{Finish: "stop", Text: "已保存"}, nil
		},
	}, []Message{{Role: "user", Content: "写报告"}})
	artifact := files.ArtifactPath()
	if err != nil || result != (Result{Content: "已保存", ArtifactPath: artifact}) || records != 1 || calls != 3 || string(volumes.Files["vol"][artifact]) != report {
		t.Fatalf("result=%+v err=%v records=%d calls=%d files=%v", result, err, records, calls, volumes.Files["vol"])
	}
}

// Keep all native call IDs paired when one provider response batches several
// large observations. Each result must remain a valid nonempty tool message.
func TestNativeTrimPreservesExchange(t *testing.T) {
	messages := []nativeMessage{
		{Role: "system", Content: "instructions"}, {Role: "user", Content: "list both"},
		{Role: "assistant", Calls: []nativeCall{{ID: "old"}}}, {Role: "tool", CallID: "old", Content: "old result"},
		{Role: "assistant", Calls: []nativeCall{{ID: "a"}, {ID: "b"}}},
		{Role: "tool", CallID: "a", Content: strings.Repeat("中文", 128)}, {Role: "tool", CallID: "b", Content: strings.Repeat("内容", 128)},
	}
	messages, err := trimNativeHistory(messages, 140)
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 5 || messages[2].Calls[0].ID != "a" {
		t.Fatalf("broken group: %+v", messages)
	}
	for i, id := range []string{"a", "b"} {
		m := messages[3+i]
		if m.CallID != id || !strings.HasSuffix(m.Content, "[truncated]") || !utf8.ValidString(m.Content) {
			t.Fatalf("bad result: %+v", m)
		}
	}
}

func TestLegacyBuildSkillUnavailableAfterReadingWorkspace(t *testing.T) {
	files, _ := newTestFiles(t)
	calls := 0
	result, err := Run(t.Context(), RunnerConfig{
		Files: files, Check: func(context.Context) error { return nil },
		BuildPersonalApp: func(context.Context) (string, error) { t.Fatal("build after workspace read"); return "", nil },
		Chat: func(_ context.Context, history []ChatMessage) (string, error) {
			calls++
			switch calls {
			case 1:
				if !strings.Contains(history[0].Content, "build_personal_app") {
					t.Fatal("missing build skill")
				}
				return `{"action":"list_files","path":"."}`, nil
			case 2:
				if strings.Contains(history[0].Content, "build_personal_app") {
					t.Fatal("still advertising build after read")
				}
				return `{"action":"build_personal_app"}`, nil
			default:
				if !strings.Contains(history[len(history)-1].Content, "unavailable") {
					t.Fatalf("missing rejection: %+v", history)
				}
				return `{"action":"final","content":"Done."}`, nil
			}
		}}, []Message{{Role: "user", Content: "list files"}})
	if err != nil || result.Content != "Done." {
		t.Fatalf("result=%+v error=%v", result, err)
	}
}
