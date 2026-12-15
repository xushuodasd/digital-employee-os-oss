package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

type rejectConfirmationStore struct{ store.Store }

func (s rejectConfirmationStore) FinishDesktopTask(ctx context.Context, orgID, taskID string, result domain.DesktopTaskResult) (domain.DesktopTask, error) {
	if result.Status == domain.DesktopTaskAwaitingConfirmation {
		return domain.DesktopTask{}, errors.New("confirmation insert failed")
	}
	return s.Store.FinishDesktopTask(ctx, orgID, taskID, result)
}

func TestAgentFailsWhenConfirmationCannotBeSaved(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"tool_calls":[{"id":"high","type":"function","function":{"name":"bids.follow","arguments":"{}"}}]}}]}`)
	}))
	defer gateway.Close()
	manager := auth.NewManager(testSecret, 15*time.Minute)
	st := rejectConfirmationStore{store.NewMemory()}
	router := NewRouter(slog.Default(), st, manager, internalToken, 12, gateway.URL)
	token := issueDesktopToken(t, manager, desktopUserID, "owner")
	base := "/v1/orgs/" + demoOrgID + "/agent"
	submit := doJSON(t, router, http.MethodPost, base+"/tasks", token, "", map[string]any{
		"employeeId": desktopSeedEmployeeID, "input": "执行需要确认的操作",
	})
	if submit.Code != http.StatusAccepted {
		t.Fatalf("submit=%d %s", submit.Code, submit.Body.String())
	}
	id := decodeAgentEnvelope(t, submit.Body.Bytes()).Task.ID
	final := waitAgentTask(t, router, token, base, id, 3*time.Second)
	if final.Status != domain.DesktopTaskFailed || final.ErrorMessage == "" || final.FinishedAt == nil {
		t.Fatalf("task after failed confirmation = %+v", final)
	}
	items, err := st.ListTaskConfirmations(t.Context(), demoOrgID, desktopUserID, domain.ConfirmationPending, 10)
	if err != nil || len(items) != 0 {
		t.Fatalf("pending confirmations = %+v, err=%v", items, err)
	}
}

func TestAgentPausesForHighRiskToolConfirmation(t *testing.T) {
	router, manager, _ := newDesktopTestRouterWithGateway(t, func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Messages []struct{ Role string } `json:"messages"`
			Tools    []struct {
				Function struct{ Name string } `json:"function"`
			} `json:"tools"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil || len(request.Messages) == 0 {
			http.Error(w, "invalid gateway request", http.StatusBadRequest)
			return
		}
		for _, tool := range request.Tools {
			if tool.Function.Name != "bids.search" {
				t.Errorf("unexpected advertised tool %q", tool.Function.Name)
			}
		}
		w.Header().Set("Content-Type", "application/json")
		if request.Messages[len(request.Messages)-1].Role == "tool" {
			_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"已跳过不可自动执行的操作。"}}]}`)
			return
		}
		_, _ = io.WriteString(w, `{"choices":[{"message":{"tool_calls":[
			{"id":"high","type":"function","function":{"name":"bids.follow","arguments":"{\"bidId\":\"demo:1\"}"}},
			{"id":"read","type":"function","function":{"name":"approvals.list","arguments":"{}"}},
			{"id":"unknown","type":"function","function":{"name":"unknown.tool","arguments":"{}"}}
		]}}]}`)
	})
	token := issueDesktopToken(t, manager, desktopUserID, "owner")
	base := "/v1/orgs/" + demoOrgID + "/agent"
	submit := doJSON(t, router, http.MethodPost, base+"/tasks", token, "", map[string]any{
		"employeeId": desktopSeedEmployeeID,
		"input":      "检查需要人工处理的操作",
	})
	if submit.Code != http.StatusAccepted {
		t.Fatalf("submit task = %d: %s", submit.Code, submit.Body.String())
	}
	taskID := decodeAgentEnvelope(t, submit.Body.Bytes()).Task.ID
	final := waitAgentTask(t, router, token, base, taskID, 3*time.Second)
	if final.Status != domain.DesktopTaskAwaitingConfirmation || len(final.Steps) != 1 {
		t.Fatalf("unexpected task result: %+v", final)
	}
	if final.Steps[0].Tool != "bids.follow" || !final.Steps[0].RequiresConfirmation ||
		final.Steps[0].Status != domain.RunAwaitingConfirmation {
		t.Fatalf("expected high-risk confirmation pause: %+v", final.Steps[0])
	}

	desktopBase := "/v1/orgs/" + demoOrgID + "/desktop"
	listed := doJSON(t, router, http.MethodGet, desktopBase+"/confirmations?status=pending", token, "", nil)
	var confirmations struct {
		Items []domain.TaskConfirmation `json:"items"`
	}
	if listed.Code != http.StatusOK || json.Unmarshal(listed.Body.Bytes(), &confirmations) != nil ||
		len(confirmations.Items) != 1 || confirmations.Items[0].TaskID != taskID ||
		confirmations.Items[0].Tool != "bids.follow" {
		t.Fatalf("confirmations = %d: %s", listed.Code, listed.Body.String())
	}
	rejected := doJSON(t, router, http.MethodPost,
		desktopBase+"/confirmations/"+confirmations.Items[0].ID+"/decide", token, "",
		map[string]any{"decision": domain.ConfirmationRejected, "note": "危险操作"},
	)
	if rejected.Code != http.StatusOK {
		t.Fatalf("reject confirmation = %d: %s", rejected.Code, rejected.Body.String())
	}
	replay := doJSON(t, router, http.MethodPost,
		desktopBase+"/confirmations/"+confirmations.Items[0].ID+"/decide", token, "",
		map[string]any{"decision": domain.ConfirmationApproved},
	)
	if replay.Code != http.StatusConflict {
		t.Fatalf("double decide = %d, want 409: %s", replay.Code, replay.Body.String())
	}
	after := waitAgentTask(t, router, token, base, taskID, time.Second)
	if after.Status != domain.DesktopTaskFailed || after.ErrorCode != "CONFIRMATION_REJECTED" {
		t.Fatalf("rejected task = %+v", after)
	}
	peer := login(t, router, "viewer@deos.local", "viewer1234")
	if detail := doJSON(t, router, http.MethodGet, base+"/tasks/"+taskID, peer.Token, "", nil); detail.Code != http.StatusNotFound {
		t.Fatalf("peer accessed task = %d: %s", detail.Code, detail.Body.String())
	}
	other := login(t, router, "other@deos.local", "other1234")
	if detail := doJSON(t, router, http.MethodGet, base+"/tasks/"+taskID, other.Token, "", nil); detail.Code != http.StatusForbidden {
		t.Fatalf("other tenant accessed task = %d: %s", detail.Code, detail.Body.String())
	}
}

func decodeAgentEnvelope(t *testing.T, body []byte) agentTaskEnvelope {
	t.Helper()
	var envelope agentTaskEnvelope
	if err := json.Unmarshal(body, &envelope); err != nil {
		t.Fatalf("decode agent envelope: %v", err)
	}
	if envelope.SpecVersion != agentSpecVersion {
		t.Fatalf("specVersion = %q", envelope.SpecVersion)
	}
	return envelope
}

func TestAgentGatewayIdempotencyAndDailyLimit(t *testing.T) {
	router, manager, _ := newDesktopTestRouter(t)
	session := issueDesktopToken(t, manager, desktopUserID, "owner")

	create := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/desktop/tokens", session, "", map[string]any{
		"name":           "外部 Agent",
		"scopes":         []string{domain.AgentScopeTaskRead, domain.AgentScopeTaskWrite, domain.AgentScopeEventsRead},
		"expiresInDays":  30,
		"dailyTaskLimit": 1,
	})
	if create.Code != http.StatusCreated {
		t.Fatalf("create agent token = %d: %s", create.Code, create.Body.String())
	}
	token := decodeDesktopToken(t, create)
	if token.DailyTaskLimit != 1 {
		t.Fatalf("token daily limit = %d", token.DailyTaskLimit)
	}
	base := "/v1/orgs/" + demoOrgID + "/agent"

	submit := doJSON(t, router, http.MethodPost, base+"/tasks", token.Token, "agent-task-1", map[string]any{
		"employeeId": desktopSeedEmployeeID,
		"input":      "汇总今日标讯",
		"externalId": "crm-1001",
		"metadata":   map[string]any{"crmTicket": "T-1001"},
	})
	if submit.Code != http.StatusAccepted {
		t.Fatalf("submit agent task = %d: %s", submit.Code, submit.Body.String())
	}
	envelope := decodeAgentEnvelope(t, submit.Body.Bytes())
	if envelope.Task.ID == "" || envelope.Task.Source != "agent-gateway" {
		t.Fatalf("submitted task = %+v", envelope.Task)
	}
	if envelope.Task.ExternalID != "crm-1001" {
		t.Fatalf("external id = %q", envelope.Task.ExternalID)
	}

	final := waitAgentTask(t, router, token.Token, base, envelope.Task.ID, 3*time.Second)
	if final.Status != domain.DesktopTaskSucceeded || final.PromptTokens == 0 {
		t.Fatalf("agent task did not succeed: %+v", final)
	}

	// 相同幂等键重放：返回原任务，不重复执行，也不消耗日限额。
	replay := doJSON(t, router, http.MethodPost, base+"/tasks", token.Token, "agent-task-1", map[string]any{
		"input": "汇总今日标讯",
	})
	if replay.Code != http.StatusOK {
		t.Fatalf("replay = %d: %s", replay.Code, replay.Body.String())
	}
	if replay.Header().Get("Idempotent-Replay") != "true" {
		t.Fatalf("expected replay header")
	}
	replayed := decodeAgentEnvelope(t, replay.Body.Bytes())
	if replayed.Task.ID != envelope.Task.ID {
		t.Fatalf("replay task id = %s, want %s", replayed.Task.ID, envelope.Task.ID)
	}

	// 新任务超过该令牌每日上限（1），返回 429。
	limited := doJSON(t, router, http.MethodPost, base+"/tasks", token.Token, "agent-task-2", map[string]any{
		"input": "再汇总一次",
	})
	if limited.Code != http.StatusTooManyRequests {
		t.Fatalf("daily limit = %d: %s", limited.Code, limited.Body.String())
	}
	if !strings.Contains(limited.Body.String(), "DAILY_TASK_LIMIT_EXCEEDED") {
		t.Fatalf("daily limit body = %s", limited.Body.String())
	}

	detail := doJSON(t, router, http.MethodGet, base+"/tasks/"+envelope.Task.ID, token.Token, "", nil)
	if detail.Code != http.StatusOK {
		t.Fatalf("agent task detail = %d: %s", detail.Code, detail.Body.String())
	}
	loaded := decodeAgentEnvelope(t, detail.Body.Bytes())
	if loaded.Usage.TotalTokens == 0 || loaded.Usage.CostMicros == 0 {
		t.Fatalf("usage = %+v", loaded.Usage)
	}

	stream := doJSON(t, router, http.MethodGet, base+"/tasks/"+envelope.Task.ID+"/events", token.Token, "", nil)
	body := stream.Body.String()
	if !strings.Contains(body, "event: task") || !strings.Contains(body, "event: end") {
		t.Fatalf("agent sse body = %q", body)
	}
}

// waitAgentTask 轮询 Agent Gateway 的封装响应，直到任务进入终态。
func waitAgentTask(
	t *testing.T,
	router http.Handler,
	token, base, taskID string,
	timeout time.Duration,
) domain.DesktopTask {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		recorder := doJSON(t, router, http.MethodGet, base+"/tasks/"+taskID, token, "", nil)
		if recorder.Code == http.StatusOK {
			var envelope agentTaskEnvelope
			if err := json.Unmarshal(recorder.Body.Bytes(), &envelope); err != nil {
				t.Fatalf("decode agent task: %v", err)
			}
			if domain.IsTerminalDesktopTask(envelope.Task.Status) ||
				envelope.Task.Status == domain.DesktopTaskAwaitingConfirmation {
				return envelope.Task
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("agent task %s did not reach terminal state", taskID)
	return domain.DesktopTask{}
}

func TestAgentGatewayRejectsMissingScopeAndLeavesDesktopCompatible(t *testing.T) {
	router, manager, _ := newDesktopTestRouter(t)
	session := issueDesktopToken(t, manager, desktopUserID, "owner")

	create := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/desktop/tokens", session, "", map[string]any{
		"name":          "只读桌面令牌",
		"scopes":        []string{domain.DesktopScopeTaskRead},
		"expiresInDays": 30,
	})
	if create.Code != http.StatusCreated {
		t.Fatalf("create token = %d", create.Code)
	}
	token := decodeDesktopToken(t, create)
	base := "/v1/orgs/" + demoOrgID

	// 桌面端原路径保持兼容。
	if recorder := doJSON(t, router, http.MethodGet, base+"/desktop/tasks", token.Token, "", nil); recorder.Code != http.StatusOK {
		t.Fatalf("desktop tasks with legacy token = %d: %s", recorder.Code, recorder.Body.String())
	}
	// 没有 agent 作用域时不能调用 Agent Gateway。
	if recorder := doJSON(t, router, http.MethodGet, base+"/agent/tasks", token.Token, "", nil); recorder.Code != http.StatusForbidden {
		t.Fatalf("agent tasks with desktop token = %d, want 403", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodPost, base+"/agent/tasks", token.Token, "", map[string]any{
		"input": "越权提交",
	}); recorder.Code != http.StatusForbidden {
		t.Fatalf("agent submit with desktop token = %d, want 403", recorder.Code)
	}
}
