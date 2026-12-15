package store

import (
	"strings"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func TestPostgresDesktopCollaborationFlow(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	ownerID := "00000000-0000-0000-0000-000000000002"
	// 集成测试只验证哈希查找路径，使用运行时拼出的占位摘要，避免被密钥扫描误报。
	digest := strings.Repeat("a", 64)
	prefix := "deos_pat_" + strings.Repeat("b", 6)

	// 个人令牌：保存哈希、解析身份、撤销后不可用。
	expiresAt := time.Now().UTC().Add(24 * time.Hour)
	token, err := st.CreatePersonalAccessToken(ctx, testOrgID, ownerID, ownerID, "trace-pg-pat", domain.PATInput{
		Name:           "PG 集成令牌",
		Scopes:         []string{domain.DesktopScopeTaskRead, domain.DesktopScopeTaskWrite, domain.AgentScopeTaskWrite},
		DailyTaskLimit: 5,
		ExpiresAt:      &expiresAt,
		TokenHash:      digest,
		TokenPrefix:    prefix,
	})
	if err != nil {
		t.Fatalf("create token: %v", err)
	}
	if token.ID == "" || len(token.Scopes) != 3 || token.DailyTaskLimit != 5 {
		t.Fatalf("token = %+v", token)
	}

	principal, err := st.ResolvePersonalAccessToken(ctx, digest)
	if err != nil {
		t.Fatalf("resolve token: %v", err)
	}
	if principal.OrgID != testOrgID || principal.UserID != ownerID || len(principal.Roles) == 0 {
		t.Fatalf("principal = %+v", principal)
	}
	if principal.DailyTaskLimit != 5 {
		t.Fatalf("principal daily limit = %d", principal.DailyTaskLimit)
	}
	if _, err := st.ResolvePersonalAccessToken(ctx, "unknown-hash"); err != ErrNotFound {
		t.Fatalf("unknown hash err = %v, want ErrNotFound", err)
	}

	otherTokens, err := st.ListPersonalAccessTokens(ctx, testOtherOrg, ownerID)
	if err != nil || len(otherTokens) != 0 {
		t.Fatalf("other org tokens = %+v, err = %v", otherTokens, err)
	}

	// 桌面任务：创建、启动、完成与读取都按 org + user 隔离。
	employee, err := st.CreateEmployee(ctx, testOrgID, ownerID, "trace-pg-employee", domain.EmployeeInput{
		Name: "桌面测试员工", Model: "deos-fast", Instruction: "输出摘要",
		Tools: []string{"bids.search"}, Timezone: "Asia/Shanghai", Enabled: true, OwnerID: ownerID,
	})
	if err != nil {
		t.Fatalf("create employee: %v", err)
	}
	task, replayed, err := st.CreateDesktopTask(ctx, testOrgID, ownerID, domain.DesktopTaskInput{
		EmployeeID: employee.ID, Title: "集成任务", Input: "总结今日标讯", Model: "deos-fast",
		Source: "agent-gateway", ExternalID: "crm-pg-1", IdempotencyKey: "idem-pg-1",
		Metadata: []byte(`{"crmTicket":"T-1"}`), PATTokenID: token.ID,
	}, "trace-pg-task")
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	if replayed {
		t.Fatalf("first task should not be a replay")
	}
	if task.Status != domain.DesktopTaskQueued || task.EmployeeName != employee.Name {
		t.Fatalf("task = %+v", task)
	}
	if task.Source != "agent-gateway" || task.ExternalID != "crm-pg-1" || len(task.Metadata) == 0 {
		t.Fatalf("agent task metadata = %+v", task)
	}

	// 幂等：同键重复提交返回原任务；按令牌统计不重复计数。
	duplicate, replayed, err := st.CreateDesktopTask(ctx, testOrgID, ownerID, domain.DesktopTaskInput{
		Input: "总结今日标讯", Model: "deos-fast", Source: "agent-gateway",
		ExternalID: "crm-pg-1", IdempotencyKey: "idem-pg-1", PATTokenID: token.ID,
	}, "trace-pg-task")
	if err != nil {
		t.Fatalf("replay task: %v", err)
	}
	if !replayed || duplicate.ID != task.ID {
		t.Fatalf("replay = %+v, replayed = %v", duplicate, replayed)
	}
	if found, err := st.FindDesktopTaskByIdempotencyKey(
		ctx, testOrgID, ownerID, "idem-pg-1",
	); err != nil || found.ID != task.ID {
		t.Fatalf("find by idempotency key = %+v, err = %v", found, err)
	}
	count, err := st.CountDesktopTasksSince(ctx, testOrgID, ownerID, token.ID, time.Now().UTC().Add(-time.Hour))
	if err != nil || count != 1 {
		t.Fatalf("count tasks = %d, err = %v", count, err)
	}
	if _, err := st.GetDesktopTask(ctx, testOrgID, viewerIDForDesktop, task.ID); err != ErrNotFound {
		t.Fatalf("other user task err = %v, want ErrNotFound", err)
	}
	if _, err := st.StartDesktopTask(ctx, testOrgID, task.ID); err != nil {
		t.Fatalf("start task: %v", err)
	}
	finished, err := st.FinishDesktopTask(ctx, testOrgID, task.ID, domain.DesktopTaskResult{
		Status: domain.DesktopTaskSucceeded, Output: "今日 3 条标讯",
		PromptTokens: 10, CompletionTokens: 5, CostMicros: 100, TraceID: "trace-gw",
	})
	if err != nil {
		t.Fatalf("finish task: %v", err)
	}
	if finished.Status != domain.DesktopTaskSucceeded || finished.Output == "" || finished.FinishedAt == nil {
		t.Fatalf("finished task = %+v", finished)
	}
	if _, err := st.FinishDesktopTask(ctx, testOrgID, task.ID, domain.DesktopTaskResult{
		Status: domain.DesktopTaskFailed,
	}); err != ErrConflict {
		t.Fatalf("finish terminal task err = %v, want ErrConflict", err)
	}

	// 回调：创建、按租户列出、记录投递结果。
	webhook, err := st.CreateDesktopWebhook(ctx, testOrgID, ownerID, domain.DesktopWebhookInput{
		URL: "https://example.com/hook", Events: []string{domain.DesktopEventTaskFinished},
	}, "pg-secret", "trace-pg-hook")
	if err != nil {
		t.Fatalf("create webhook: %v", err)
	}
	if webhook.Secret != "pg-secret" {
		t.Fatalf("webhook secret = %q", webhook.Secret)
	}
	active, err := st.ListActiveDesktopWebhooks(ctx, testOrgID)
	if err != nil || len(active) != 1 {
		t.Fatalf("active webhooks = %+v, err = %v", active, err)
	}
	if err := st.RecordDesktopWebhookDelivery(ctx, testOrgID, webhook.ID, 200, ""); err != nil {
		t.Fatalf("record delivery: %v", err)
	}
	listed, err := st.ListDesktopWebhooks(ctx, testOrgID, ownerID)
	if err != nil {
		t.Fatalf("list webhooks: %v", err)
	}
	if len(listed) != 1 || listed[0].LastStatus != 200 {
		t.Fatalf("listed webhooks = %+v", listed)
	}
	if _, err := st.ListDesktopWebhooks(ctx, testOtherOrg, ownerID); err != nil {
		t.Fatalf("list other org webhooks: %v", err)
	}
}

// viewerIDForDesktop 是演示租户的 viewer 用户，用于验证任务按用户隔离。
const viewerIDForDesktop = "00000000-0000-0000-0000-000000000003"
