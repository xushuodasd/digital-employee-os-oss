package dialog

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
	"github.com/deos/control-plane/internal/cloudagent/queue"
)

type testPlanRunReader struct {
	t                   *testing.T
	job                 Job
	err                 error
	planCalls, runCalls int
}

func (r *testPlanRunReader) check(org, workspace, owner string) {
	r.t.Helper()
	if org != r.job.OrgID || workspace != r.job.WorkspaceID || owner != r.job.OwnerID {
		r.t.Fatalf("unbound lookup: %s %s %s", org, workspace, owner)
	}
}

func (r *testPlanRunReader) ListPlans(_ context.Context, org, workspace, owner string) ([]queue.Plan, error) {
	r.check(org, workspace, owner)
	r.planCalls++
	return []queue.Plan{{Skill: queue.SkillDailyBrief, Enabled: true, Time: "09:30", Timezone: "Asia/Shanghai",
		Weekdays: []int{1, 2}, Spec: json.RawMessage(`{"recipient":"private"}`)}}, nil
}

func (r *testPlanRunReader) ListRuns(_ context.Context, org, workspace, owner, skill string, limit int) ([]queue.Run, error) {
	r.check(org, workspace, owner)
	r.runCalls++
	if skill != "" || limit != 8 {
		r.t.Fatalf("unexpected filters %q %d", skill, limit)
	}
	return []queue.Run{{Skill: queue.SkillCSVSummary, Trigger: queue.TriggerManual, Status: queue.StatusFailed,
		CreatedAt: time.Date(2026, 12, 11, 5, 0, 0, 0, time.UTC), Error: "private diagnostic"}}, r.err
}

func TestPlanRunLookupOnBothDialogRoutes(t *testing.T) {
	for _, route := range []string{"legacy", "native"} {
		t.Run(route, func(t *testing.T) {
			job := *testJob()
			reader := &testPlanRunReader{t: t, job: job}
			worker := Worker{plansAndRuns: reader}
			files, _ := newTestFiles(t)
			records := 0
			cfg := RunnerConfig{Files: files, ListPlansAndRuns: worker.planRunLookup(job), Check: func(context.Context) error { return nil },
				Record: func(_ context.Context, name, content, artifact string) error {
					records++
					if name != ActionListPlansAndRuns || content != plansAndRunsReceipt || artifact != "" {
						t.Fatalf("unexpected receipt %q %q %q", name, content, artifact)
					}
					return nil
				}}
			checkObservation := func(content string) {
				t.Helper()
				for _, want := range []string{"daily-brief", "09:30", "Asia/Shanghai", "2026-12-11T05:00:00Z", "csv-summary", "manual", "failed"} {
					if !strings.Contains(content, want) {
						t.Errorf("missing %q in %q", want, content)
					}
				}
				if strings.Contains(content, "private") {
					t.Fatal("unnecessary private data reached model")
				}
			}
			if route == "legacy" {
				cfg.Chat = func(_ context.Context, messages []ChatMessage) (string, error) {
					if len(messages) == 2 {
						if !strings.Contains(messages[0].Content, ActionListPlansAndRuns) {
							t.Fatal("tool not advertised")
						}
						return `{"action":"list_plans_and_runs"}`, nil
					}
					checkObservation(messages[len(messages)-1].Content)
					return `{"action":"final","content":"查到了。"}`, nil
				}
			} else {
				cfg.Native = func(_ context.Context, step int, messages, tools json.RawMessage) (dialogofficial.ToolTurn, error) {
					if step == 1 {
						if !strings.Contains(string(tools), ActionListPlansAndRuns) {
							t.Fatal("tool not advertised")
						}
						return dialogofficial.ToolTurn{Finish: "tool_calls", ToolCalls: json.RawMessage(`[{"id":"lookup","type":"function","function":{"name":"list_plans_and_runs","arguments":"{}"}}]`)}, nil
					}
					var history []nativeMessage
					if err := json.Unmarshal(messages, &history); err != nil {
						t.Fatal(err)
					}
					checkObservation(history[len(history)-1].Content)
					return dialogofficial.ToolTurn{Finish: "stop", Text: "查到了。"}, nil
				}
			}
			result, err := Run(t.Context(), cfg, []Message{{Role: "user", Content: "看一下我的计划和最近运行"}})
			if err != nil || result.Content != "查到了。" || records != 1 || reader.planCalls != 1 || reader.runCalls != 1 {
				t.Fatalf("result=%+v err=%v records=%d reads=%d/%d", result, err, records, reader.planCalls, reader.runCalls)
			}
		})
	}
}

func TestPlanRunReceiptRequiresSuccessfulOwnedRead(t *testing.T) {
	job := *testJob()
	reader := &testPlanRunReader{t: t, job: job, err: errors.New("private database details")}
	w := Worker{plansAndRuns: reader}
	records := 0
	cfg := RunnerConfig{ListPlansAndRuns: w.planRunLookup(job), Check: func(context.Context) error { return nil },
		Record: func(_ context.Context, name, body, artifact string) error {
			records++
			if name != ActionListPlansAndRuns || body == plansAndRunsReceipt || !strings.Contains(body, "status: error") || strings.Contains(body, "private") {
				t.Fatalf("unexpected failure receipt %q", body)
			}
			return nil
		}}
	files, _ := newTestFiles(t)
	cfg.Files = files
	skill, _ := availableSkills(cfg, &workspaceToolState{}).byName(ActionListPlansAndRuns)
	bad, err := parseAction(`{"action":"list_plans_and_runs","owner":"another"}`)
	if err != nil || bad.argErr == nil {
		t.Fatal("legacy accepted a scope override")
	}
	if _, err := skill.action(`{"workspace":"another"}`); err == nil {
		t.Fatal("native accepted a scope override")
	}
	if _, outcome, err := executeSkill(t.Context(), cfg, skill, bad); err != nil || outcome.ok || reader.planCalls != 0 {
		t.Fatalf("invalid args did a lookup: %v", err)
	}
	action := Action{Kind: ActionListPlansAndRuns}
	if _, outcome, err := executeSkill(t.Context(), cfg, skill, action); err != nil || outcome.ok {
		t.Fatalf("partial read was successful: %v", err)
	}
	reader.err = queue.ErrWorkspaceForbidden
	if _, _, err := executeSkill(t.Context(), cfg, skill, action); !errors.Is(err, ErrAuthorization) || records != 2 {
		t.Fatalf("revocation: %v, records=%d", err, records)
	}
	cfg.Check = func(context.Context) error { return ErrLeaseLost }
	if _, _, err := executeSkill(t.Context(), cfg, skill, action); !errors.Is(err, ErrLeaseLost) || reader.planCalls != 2 {
		t.Fatalf("lost lease: %v, reads=%d", err, reader.planCalls)
	}
}

func TestDisabledPlanLookupHasNoToolOrSuccessReceipt(t *testing.T) {
	files, _ := newTestFiles(t)
	var w Worker
	cfg := RunnerConfig{Files: files, ListPlansAndRuns: w.planRunLookup(*testJob())}
	if _, ok := availableSkills(cfg, &workspaceToolState{}).byName(ActionListPlansAndRuns); ok {
		t.Fatal("disabled plans tool is advertised")
	}
	cfg.Check = func(context.Context) error { return nil }
	cfg.Chat = func(_ context.Context, messages []ChatMessage) (string, error) {
		if len(messages) == 2 {
			if strings.Contains(messages[0].Content, ActionListPlansAndRuns) {
				t.Fatal("disabled tool is advertised in legacy prompt")
			}
			return `{"action":"list_plans_and_runs"}`, nil
		}
		return `{"action":"final","content":"计划查询未启用。"}`, nil
	}
	var failureReceipt bool
	cfg.Record = func(_ context.Context, name, body, artifact string) error {
		failureReceipt = name == ActionListPlansAndRuns && strings.Contains(body, "status: error") && body != plansAndRunsReceipt
		return nil
	}
	result, err := Run(t.Context(), cfg, []Message{{Role: "user", Content: "看看我的计划"}})
	if err != nil || !failureReceipt || result.Content != "计划查询未启用。" {
		t.Fatalf("result=%+v err=%v failureReceipt=%v", result, err, failureReceipt)
	}
}
