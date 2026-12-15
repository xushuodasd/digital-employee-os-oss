package httpapi

import (
	"encoding/json"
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

func TestReportLifecycleAndPermissions(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")
	base := "/v1/orgs/" + demoOrgID

	created := doJSON(t, router, http.MethodPost, base+"/reports", owner.Token, "", map[string]any{
		"kind": "manual", "from": "2026-11-01", "to": "2026-11-15", "title": "11 月上半月经营汇报",
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create report status = %d, body = %s", created.Code, created.Body.String())
	}
	var report domain.Report
	if err := json.Unmarshal(created.Body.Bytes(), &report); err != nil {
		t.Fatalf("decode report: %v", err)
	}
	if report.Title != "11 月上半月经营汇报" || report.Status != domain.ReportStatusReady {
		t.Fatalf("unexpected report: %+v", report)
	}
	if len(report.Content.Sections) == 0 || report.Summary == "" {
		t.Fatalf("empty report content: %+v", report)
	}
	if report.Metrics.Sales.OpenCount == 0 {
		t.Fatalf("report metrics should reuse dashboard: %+v", report.Metrics.Sales)
	}

	weekly := doJSON(t, router, http.MethodPost, base+"/reports", owner.Token, "", map[string]any{
		"kind": "weekly",
	})
	if weekly.Code != http.StatusCreated {
		t.Fatalf("create weekly status = %d, body = %s", weekly.Code, weekly.Body.String())
	}
	replayed := doJSON(t, router, http.MethodPost, base+"/reports", owner.Token, "", map[string]any{
		"kind": "weekly",
	})
	if replayed.Code != http.StatusOK || replayed.Header().Get("X-Report-Replayed") != "true" {
		t.Fatalf("weekly replay status = %d, header = %q", replayed.Code, replayed.Header().Get("X-Report-Replayed"))
	}

	list := doJSON(t, router, http.MethodGet, base+"/reports", owner.Token, "", nil)
	if list.Code != http.StatusOK {
		t.Fatalf("list reports status = %d", list.Code)
	}
	var listBody domain.ReportList
	if err := json.Unmarshal(list.Body.Bytes(), &listBody); err != nil {
		t.Fatalf("decode report list: %v", err)
	}
	if listBody.Total < 2 || len(listBody.Items) < 2 {
		t.Fatalf("report list = %+v", listBody)
	}

	detail := doJSON(t, router, http.MethodGet, base+"/reports/"+report.ID, owner.Token, "", nil)
	if detail.Code != http.StatusOK {
		t.Fatalf("get report status = %d, body = %s", detail.Code, detail.Body.String())
	}

	exported := doJSON(t, router, http.MethodGet, base+"/reports/"+report.ID+"/export?format=markdown", owner.Token, "", nil)
	if exported.Code != http.StatusOK {
		t.Fatalf("export status = %d, body = %s", exported.Code, exported.Body.String())
	}
	if !strings.Contains(exported.Header().Get("Content-Type"), "text/markdown") {
		t.Fatalf("export content type = %q", exported.Header().Get("Content-Type"))
	}
	if !strings.Contains(exported.Body.String(), "## 核心指标") {
		t.Fatalf("export body missing sections: %s", exported.Body.String())
	}

	templates := doJSON(t, router, http.MethodGet, base+"/report-templates", owner.Token, "", nil)
	if templates.Code != http.StatusOK {
		t.Fatalf("list templates status = %d", templates.Code)
	}
	createdTemplate := doJSON(t, router, http.MethodPost, base+"/report-templates", owner.Token, "", map[string]any{
		"name": "周报精简版", "kind": "weekly",
		"sections": []string{"kpi", "risks", "conclusion"},
	})
	if createdTemplate.Code != http.StatusCreated {
		t.Fatalf("create template status = %d, body = %s", createdTemplate.Code, createdTemplate.Body.String())
	}
	var template domain.ReportTemplate
	if err := json.Unmarshal(createdTemplate.Body.Bytes(), &template); err != nil {
		t.Fatalf("decode template: %v", err)
	}
	updatedTemplate := doJSON(t, router, http.MethodPut, base+"/report-templates/"+template.ID, owner.Token, "", map[string]any{
		"name": "周报精简版", "kind": "all", "isDefault": true,
		"sections": []string{"kpi", "sales", "conclusion"},
	})
	if updatedTemplate.Code != http.StatusOK {
		t.Fatalf("update template status = %d, body = %s", updatedTemplate.Code, updatedTemplate.Body.String())
	}
	if deleted := doJSON(t, router, http.MethodDelete, base+"/report-templates/"+template.ID, owner.Token, "", nil); deleted.Code != http.StatusNoContent {
		t.Fatalf("delete template status = %d", deleted.Code)
	}

	channel := doJSON(t, router, http.MethodPost, base+"/report-channels", owner.Token, "", map[string]any{
		"name": "飞书经营群", "type": "feishu_webhook",
		"targetUrl": "https://192.0.2.1/hook", "enabled": true,
	})
	if channel.Code != http.StatusCreated {
		t.Fatalf("create channel status = %d, body = %s", channel.Code, channel.Body.String())
	}
	var reportChannel domain.ReportChannel
	if err := json.Unmarshal(channel.Body.Bytes(), &reportChannel); err != nil {
		t.Fatalf("decode channel: %v", err)
	}
	if reportChannel.ID == "" || reportChannel.HasSecret {
		t.Fatalf("unexpected channel: %+v", reportChannel)
	}

	settings := doJSON(t, router, http.MethodGet, base+"/report-settings", owner.Token, "", nil)
	if settings.Code != http.StatusOK {
		t.Fatalf("get settings status = %d", settings.Code)
	}
	updatedSettings := doJSON(t, router, http.MethodPut, base+"/report-settings", owner.Token, "", map[string]any{
		"weeklyEnabled": false, "monthlyEnabled": true,
	})
	if updatedSettings.Code != http.StatusOK {
		t.Fatalf("update settings status = %d, body = %s", updatedSettings.Code, updatedSettings.Body.String())
	}
	var schedule domain.ReportSchedule
	if err := json.Unmarshal(updatedSettings.Body.Bytes(), &schedule); err != nil {
		t.Fatalf("decode settings: %v", err)
	}
	if schedule.WeeklyEnabled || !schedule.MonthlyEnabled {
		t.Fatalf("unexpected schedule: %+v", schedule)
	}

	// 业务成员可查看汇报，但不能生成或改配置。
	viewer := login(t, router, "viewer@deos.local", "viewer1234")
	if viewerReports := doJSON(t, router, http.MethodGet, base+"/reports", viewer.Token, "", nil); viewerReports.Code != http.StatusOK {
		t.Fatalf("viewer list reports status = %d", viewerReports.Code)
	}
	if forbidden := doJSON(t, router, http.MethodPost, base+"/reports", viewer.Token, "", map[string]any{"kind": "weekly"}); forbidden.Code != http.StatusForbidden {
		t.Fatalf("viewer create report status = %d, want 403", forbidden.Code)
	}

	// 仅本人数据范围不能查看组织级汇报。
	scoped := doJSON(t, router, http.MethodPost, base+"/members", owner.Token, "", map[string]any{
		"email": "reportscoped@deos.local", "displayName": "范围汇报成员", "password": "scoped1234",
		"dataScope": "self", "roles": []map[string]any{{"roleId": "viewer"}},
	})
	if scoped.Code != http.StatusCreated {
		t.Fatalf("create scoped member status = %d, body = %s", scoped.Code, scoped.Body.String())
	}
	scopedSession := login(t, router, "reportscoped@deos.local", "scoped1234")
	scopeForbidden := doJSON(t, router, http.MethodGet, base+"/reports", scopedSession.Token, "", nil)
	if scopeForbidden.Code != http.StatusForbidden || !strings.Contains(scopeForbidden.Body.String(), "REPORT_SCOPE_FORBIDDEN") {
		t.Fatalf("scoped reports status = %d, body = %s", scopeForbidden.Code, scopeForbidden.Body.String())
	}

	// 自定义角色未授予 report.read 时不可查看。
	role := doJSON(t, router, http.MethodPost, base+"/roles", owner.Token, "", map[string]any{
		"id": "custom_no_report", "name": "无汇报角色",
		"permissions": []string{string(domain.PermissionDashboardRead)},
	})
	if role.Code != http.StatusCreated {
		t.Fatalf("create role status = %d, body = %s", role.Code, role.Body.String())
	}
	member := doJSON(t, router, http.MethodPost, base+"/members", owner.Token, "", map[string]any{
		"email": "noreport@deos.local", "displayName": "无汇报成员", "password": "noreport1234",
		"dataScope": "all", "roles": []map[string]any{{"roleId": "custom_no_report"}},
	})
	if member.Code != http.StatusCreated {
		t.Fatalf("create no-report member status = %d, body = %s", member.Code, member.Body.String())
	}
	noReport := login(t, router, "noreport@deos.local", "noreport1234")
	if denied := doJSON(t, router, http.MethodGet, base+"/reports", noReport.Token, "", nil); denied.Code != http.StatusForbidden {
		t.Fatalf("no-report member status = %d, want 403", denied.Code)
	}
}

func TestReportFeishuDelivery(t *testing.T) {
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(
		slog.Default(), store.NewMemory(), manager, internalToken, 12, testGatewayURL,
		WithWebhookAllowPrivate(true),
	)

	received := make(chan []byte, 1)
	sender := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		received <- body
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"code":0,"msg":"success"}`))
	}))
	defer sender.Close()

	owner := login(t, router, "demo@deos.local", "demo1234")
	base := "/v1/orgs/" + demoOrgID

	created := doJSON(t, router, http.MethodPost, base+"/reports", owner.Token, "", map[string]any{
		"kind": "weekly",
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create report status = %d, body = %s", created.Code, created.Body.String())
	}
	var report domain.Report
	if err := json.Unmarshal(created.Body.Bytes(), &report); err != nil {
		t.Fatalf("decode report: %v", err)
	}

	channel := doJSON(t, router, http.MethodPost, base+"/report-channels", owner.Token, "", map[string]any{
		"name": "本地飞书群", "type": "feishu_webhook",
		"targetUrl": sender.URL + "/hook", "secret": "test-secret", "enabled": true,
	})
	if channel.Code != http.StatusCreated {
		t.Fatalf("create channel status = %d, body = %s", channel.Code, channel.Body.String())
	}
	var reportChannel domain.ReportChannel
	if err := json.Unmarshal(channel.Body.Bytes(), &reportChannel); err != nil {
		t.Fatalf("decode channel: %v", err)
	}
	if !reportChannel.HasSecret {
		t.Fatalf("channel should report hasSecret")
	}

	delivery := doJSON(t, router, http.MethodPost, base+"/reports/"+report.ID+"/deliveries", owner.Token, "", map[string]any{
		"channelId": reportChannel.ID,
	})
	if delivery.Code != http.StatusCreated {
		t.Fatalf("deliver status = %d, body = %s", delivery.Code, delivery.Body.String())
	}
	var delivered domain.ReportDelivery
	if err := json.Unmarshal(delivery.Body.Bytes(), &delivered); err != nil {
		t.Fatalf("decode delivery: %v", err)
	}
	if delivered.Status != domain.ReportDeliverySent || delivered.Attempts != 1 {
		t.Fatalf("unexpected delivery: %+v", delivered)
	}

	select {
	case body := <-received:
		payload := string(body)
		for _, needle := range []string{`"msg_type":"interactive"`, report.Title, `"sign"`} {
			if !strings.Contains(payload, needle) {
				t.Fatalf("feishu payload missing %q: %s", needle, payload)
			}
		}
	case <-time.After(3 * time.Second):
		t.Fatal("feishu webhook not received")
	}

	history := doJSON(t, router, http.MethodGet, base+"/reports/"+report.ID+"/deliveries", owner.Token, "", nil)
	if history.Code != http.StatusOK {
		t.Fatalf("list deliveries status = %d", history.Code)
	}
	var historyBody struct {
		Items []domain.ReportDelivery `json:"items"`
	}
	if err := json.Unmarshal(history.Body.Bytes(), &historyBody); err != nil {
		t.Fatalf("decode deliveries: %v", err)
	}
	if len(historyBody.Items) != 1 || historyBody.Items[0].Status != domain.ReportDeliverySent {
		t.Fatalf("delivery history = %+v", historyBody.Items)
	}
}
