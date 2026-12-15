package employee

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

type fakeToolbox struct {
	allowed  []ToolSpec
	executed []string
	result   string
}

func (f *fakeToolbox) Specs(allowed []string) []ToolSpec {
	if len(allowed) == 0 {
		return nil
	}
	return f.allowed
}

func (f *fakeToolbox) Run(
	_ context.Context,
	_, _, tool string,
	_ json.RawMessage,
) (json.RawMessage, error) {
	f.executed = append(f.executed, tool)
	if f.result != "" {
		return json.RawMessage(f.result), nil
	}
	return json.RawMessage(`{"count":2,"items":[{"id":"demo:1"}]}`), nil
}

type gatewayRequest struct {
	Messages []chatMessage `json:"messages"`
	Tools    []chatTool    `json:"tools"`
}

// newEmployeeGateway 模拟两步对话：先申请工具，拿到工具结果后再给最终答案。
func newEmployeeGateway(t *testing.T, toolName, toolArgs string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		var req gatewayRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		last := req.Messages[len(req.Messages)-1]
		w.Header().Set("Content-Type", "application/json")
		if last.Role == "tool" {
			_, _ = io.WriteString(w, `{
				"model":"deos-fast",
				"choices":[{"message":{"role":"assistant","content":"已根据工具结果完成本次巡检。"}}],
				"usage":{"prompt_tokens":80,"completion_tokens":40,"total_tokens":120},
				"deos":{"trace_id":"trace-run-1","cost_micros":320}
			}`)
			return
		}
		payload := map[string]any{
			"model": "deos-fast",
			"choices": []map[string]any{{
				"message": map[string]any{
					"role":    "assistant",
					"content": "",
					"tool_calls": []map[string]any{{
						"id":   "call-1",
						"type": "function",
						"function": map[string]any{
							"name":      toolName,
							"arguments": toolArgs,
						},
					}},
				},
			}},
			"usage": map[string]any{"prompt_tokens": 20, "completion_tokens": 10, "total_tokens": 30},
			"deos":  map[string]any{"trace_id": "trace-tool", "cost_micros": 100},
		}
		raw, _ := json.Marshal(payload)
		_, _ = w.Write(raw)
	}))
}

func newRunnerFixture(t *testing.T, gatewayURL string, box Toolbox) (*Runner, *store.Memory, domain.DigitalEmployee) {
	t.Helper()
	memory := store.NewMemory()
	employee, err := memory.GetEmployee(context.Background(), "00000000-0000-0000-0000-000000000001", "00000000-0000-0000-0000-00000000e001")
	if err != nil {
		t.Fatalf("get seeded employee: %v", err)
	}
	return NewRunner(memory, gatewayURL, box), memory, employee
}

func TestExecuteRunsLowRiskToolAndRecordsUsage(t *testing.T) {
	gateway := newEmployeeGateway(t, "bids.search", `{"keyword":"AI","limit":3}`)
	defer gateway.Close()

	box := &fakeToolbox{allowed: []ToolSpec{{Name: "bids.search", Parameters: map[string]any{"type": "object"}}}}
	runner, memory, employee := newRunnerFixture(t, gateway.URL, box)

	run, err := runner.Start(context.Background(), employee, domain.RunTriggerSchedule, employee.OwnerID, "", "trace-start")
	if err != nil {
		t.Fatalf("start run: %v", err)
	}
	finished, err := runner.Execute(context.Background(), employee, run, "test-token")
	if err != nil {
		t.Fatalf("execute run: %v", err)
	}

	if finished.Status != domain.RunSucceeded {
		t.Fatalf("status = %s, error = %s", finished.Status, finished.ErrorMessage)
	}
	if !strings.Contains(finished.Output, "完成本次巡检") {
		t.Fatalf("output = %q", finished.Output)
	}
	if len(box.executed) != 1 || box.executed[0] != "bids.search" {
		t.Fatalf("executed tools = %v", box.executed)
	}
	if finished.PromptTokens != 100 || finished.CompletionTokens != 50 || finished.CostMicros != 420 {
		t.Fatalf("usage = %d/%d/%d", finished.PromptTokens, finished.CompletionTokens, finished.CostMicros)
	}
	if finished.TraceID != "trace-run-1" {
		t.Fatalf("trace = %s", finished.TraceID)
	}
	if len(finished.Steps) != 1 || finished.Steps[0].Status != "executed" {
		t.Fatalf("steps = %+v", finished.Steps)
	}

	// 运行结束后员工的最后运行时间应被刷新。
	updated, err := memory.GetEmployee(context.Background(), employee.OrgID, employee.ID)
	if err != nil {
		t.Fatalf("reload employee: %v", err)
	}
	if updated.LastRunAt == nil || updated.LastRunAt.Before(time.Now().Add(-time.Minute)) {
		t.Fatalf("last run at not updated: %v", updated.LastRunAt)
	}
}

func TestExecuteSkipsUnexpectedTool(t *testing.T) {
	gateway := newEmployeeGateway(t, "bids.follow", `{"bidId":"demo:1"}`)
	defer gateway.Close()

	// 工具箱只提供低危检索工具，高危的 bids.follow 不应被执行。
	box := &fakeToolbox{allowed: []ToolSpec{{Name: "bids.search"}}}
	runner, _, employee := newRunnerFixture(t, gateway.URL, box)

	run, err := runner.Start(context.Background(), employee, domain.RunTriggerManual, employee.OwnerID, "", "trace-skip")
	if err != nil {
		t.Fatalf("start run: %v", err)
	}
	finished, err := runner.Execute(context.Background(), employee, run, "test-token")
	if err != nil {
		t.Fatalf("execute run: %v", err)
	}
	if len(box.executed) != 0 {
		t.Fatalf("high-risk tool should not run: %v", box.executed)
	}
	if len(finished.Steps) != 1 || finished.Steps[0].Status != "skipped" {
		t.Fatalf("steps = %+v", finished.Steps)
	}
	if !strings.Contains(finished.Output, "完成本次巡检") {
		t.Fatalf("output = %q", finished.Output)
	}
}

func TestExecuteRecordsGatewayFailure(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusPaymentRequired)
		_, _ = io.WriteString(w, `{"code":"insufficient_balance","message":"余额不足"}`)
	}))
	defer gateway.Close()

	box := &fakeToolbox{}
	runner, memory, employee := newRunnerFixture(t, gateway.URL, box)
	run, err := runner.Start(context.Background(), employee, domain.RunTriggerManual, employee.OwnerID, "", "trace-fail")
	if err != nil {
		t.Fatalf("start run: %v", err)
	}
	if _, err := runner.Execute(context.Background(), employee, run, "test-token"); err == nil {
		t.Fatal("expected execute error")
	}

	stored, err := memory.GetEmployeeRun(context.Background(), employee.OrgID, run.ID)
	if err != nil {
		t.Fatalf("get run: %v", err)
	}
	if stored.Status != domain.RunFailed || !strings.Contains(stored.ErrorMessage, "钱包余额不足") {
		t.Fatalf("run = %+v", stored)
	}
}

func TestExecuteRequiresQueuedRunNotAlreadyFinished(t *testing.T) {
	gateway := newEmployeeGateway(t, "bids.search", `{"keyword":"AI"}`)
	defer gateway.Close()

	runner, memory, employee := newRunnerFixture(t, gateway.URL, &fakeToolbox{})
	run, err := runner.Start(context.Background(), employee, domain.RunTriggerManual, employee.OwnerID, "", "trace-twice")
	if err != nil {
		t.Fatalf("start run: %v", err)
	}
	if _, err := runner.Execute(context.Background(), employee, run, "token"); err != nil {
		t.Fatalf("first execute: %v", err)
	}
	if _, err := runner.Execute(context.Background(), employee, run, "token"); err == nil {
		t.Fatal("second execute should fail with conflict")
	}
	stored, err := memory.GetEmployeeRun(context.Background(), employee.OrgID, run.ID)
	if err != nil {
		t.Fatalf("get run: %v", err)
	}
	if stored.Status != domain.RunSucceeded {
		t.Fatalf("status changed unexpectedly: %s", stored.Status)
	}
}
