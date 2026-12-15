package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

type opportunityListResponse struct {
	Items []domain.Opportunity `json:"items"`
	Total int                  `json:"total"`
}

func TestOpportunityConversionFromBid(t *testing.T) {
	router, _ := newTestRouter()
	session := login(t, router, "demo@deos.local", "demo1234")
	base := "/v1/orgs/" + demoOrgID + "/opportunities"

	// 演示数据里 demo:1 已经转化过，先删除以便验证完整转换流程。
	if recorder := doJSON(t, router, http.MethodDelete,
		base+"/10000000-0000-0000-0000-000000000001", session.Token, "", nil); recorder.Code != http.StatusNoContent {
		t.Fatalf("delete seeded opportunity = %d: %s", recorder.Code, recorder.Body.String())
	}

	recorder := doJSON(t, router, http.MethodPost, base, session.Token, "", map[string]any{
		"sourceType": "bid",
		"sourceId":   "demo:1",
		"stage":      "qualified",
	})
	if recorder.Code != http.StatusCreated {
		t.Fatalf("create from bid = %d: %s", recorder.Code, recorder.Body.String())
	}
	var created domain.Opportunity
	if err := json.Unmarshal(recorder.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode opportunity: %v", err)
	}
	if created.SourceType != "bid" || created.SourceID != "demo:1" {
		t.Fatalf("unexpected source: %+v", created)
	}
	if created.Title != "某市政务云 AI 中台建设项目" || created.AmountYuan != 8_600_000 {
		t.Fatalf("bid fields were not inherited: %+v", created)
	}
	if created.Stage != "qualified" || created.Probability != 30 {
		t.Fatalf("unexpected stage/probability: %+v", created)
	}
	if len(created.Activities) != 0 {
		t.Fatalf("new opportunity should not have activities: %+v", created.Activities)
	}

	// 同一标讯重复转换应返回冲突，避免漏斗里出现重复商机。
	duplicate := doJSON(t, router, http.MethodPost, base, session.Token, "", map[string]any{
		"sourceType": "bid",
		"sourceId":   "demo:1",
	})
	if duplicate.Code != http.StatusConflict {
		t.Fatalf("duplicate conversion = %d, want 409: %s", duplicate.Code, duplicate.Body.String())
	}

	// 不存在的标讯应返回 404，而不是创建空商机。
	missing := doJSON(t, router, http.MethodPost, base, session.Token, "", map[string]any{
		"sourceType": "bid",
		"sourceId":   "missing:1",
	})
	if missing.Code != http.StatusNotFound {
		t.Fatalf("missing bid = %d, want 404: %s", missing.Code, missing.Body.String())
	}
}

func TestOpportunityStageAndActivities(t *testing.T) {
	router, _ := newTestRouter()
	session := login(t, router, "demo@deos.local", "demo1234")
	base := "/v1/orgs/" + demoOrgID + "/opportunities"

	recorder := doJSON(t, router, http.MethodPost, base, session.Token, "", map[string]any{
		"title":      "测试商机",
		"customer":   "测试客户",
		"amountYuan": 1_000_000,
	})
	if recorder.Code != http.StatusCreated {
		t.Fatalf("create = %d: %s", recorder.Code, recorder.Body.String())
	}
	var created domain.Opportunity
	if err := json.Unmarshal(recorder.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode opportunity: %v", err)
	}
	if created.Stage != "lead" || created.Probability != 10 {
		t.Fatalf("unexpected defaults: %+v", created)
	}

	itemPath := base + "/" + created.ID
	stage := doJSON(t, router, http.MethodPost, itemPath+"/stage", session.Token, "", map[string]any{
		"stage": "negotiation",
		"note":  "进入商务谈判",
	})
	if stage.Code != http.StatusOK {
		t.Fatalf("stage change = %d: %s", stage.Code, stage.Body.String())
	}
	var negotiated domain.Opportunity
	if err := json.Unmarshal(stage.Body.Bytes(), &negotiated); err != nil {
		t.Fatalf("decode stage: %v", err)
	}
	if negotiated.Stage != "negotiation" || negotiated.Probability != 70 {
		t.Fatalf("unexpected stage result: %+v", negotiated)
	}
	if negotiated.ActivityCount != 1 || len(negotiated.Activities) != 1 ||
		negotiated.Activities[0].Kind != "stage" {
		t.Fatalf("stage change should append activity: %+v", negotiated.Activities)
	}

	// 输单必须填写原因。
	lostWithoutReason := doJSON(t, router, http.MethodPost, itemPath+"/stage", session.Token, "", map[string]any{
		"stage": "lost",
	})
	if lostWithoutReason.Code != http.StatusBadRequest {
		t.Fatalf("lost without reason = %d, want 400", lostWithoutReason.Code)
	}

	lost := doJSON(t, router, http.MethodPost, itemPath+"/stage", session.Token, "", map[string]any{
		"stage":      "lost",
		"lostReason": "预算取消",
	})
	if lost.Code != http.StatusOK {
		t.Fatalf("lost stage = %d: %s", lost.Code, lost.Body.String())
	}
	var closed domain.Opportunity
	if err := json.Unmarshal(lost.Body.Bytes(), &closed); err != nil {
		t.Fatalf("decode lost: %v", err)
	}
	if closed.Probability != 0 || closed.ClosedAt == nil || closed.LostReason != "预算取消" {
		t.Fatalf("lost opportunity not closed properly: %+v", closed)
	}

	var latestOccurrence time.Time
	for _, prior := range closed.Activities {
		if prior.OccurredAt.After(latestOccurrence) {
			latestOccurrence = prior.OccurredAt
		}
	}
	activity := doJSON(t, router, http.MethodPost, itemPath+"/activities", session.Token, "", map[string]any{
		"kind":       "call",
		"content":    "电话回访，客户希望重新评估",
		"occurredAt": latestOccurrence.Add(time.Millisecond),
	})
	if activity.Code != http.StatusCreated {
		t.Fatalf("add activity = %d: %s", activity.Code, activity.Body.String())
	}
	var withActivity domain.Opportunity
	if err := json.Unmarshal(activity.Body.Bytes(), &withActivity); err != nil {
		t.Fatalf("decode activity: %v", err)
	}
	if withActivity.ActivityCount != 3 {
		t.Fatalf("activity count = %d, want 3", withActivity.ActivityCount)
	}
	if withActivity.Activities[0].Kind != "call" {
		t.Fatalf("latest activity should be first: %+v", withActivity.Activities[0])
	}

	// 重新打开商机应清空关闭时间。
	reopen := doJSON(t, router, http.MethodPost, itemPath+"/stage", session.Token, "", map[string]any{
		"stage": "proposal",
	})
	if reopen.Code != http.StatusOK {
		t.Fatalf("reopen = %d: %s", reopen.Code, reopen.Body.String())
	}
	var reopened domain.Opportunity
	if err := json.Unmarshal(reopen.Body.Bytes(), &reopened); err != nil {
		t.Fatalf("decode reopen: %v", err)
	}
	if reopened.ClosedAt != nil || reopened.LostReason != "" || reopened.Probability != 50 {
		t.Fatalf("reopened opportunity not reset: %+v", reopened)
	}
}

func TestOpportunityUpdateSummaryAndDelete(t *testing.T) {
	router, _ := newTestRouter()
	session := login(t, router, "demo@deos.local", "demo1234")
	base := "/v1/orgs/" + demoOrgID + "/opportunities"

	list := doJSON(t, router, http.MethodGet, base, session.Token, "", nil)
	if list.Code != http.StatusOK {
		t.Fatalf("list = %d: %s", list.Code, list.Body.String())
	}
	var seeded opportunityListResponse
	if err := json.Unmarshal(list.Body.Bytes(), &seeded); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	if seeded.Total != 4 {
		t.Fatalf("seeded total = %d, want 4", seeded.Total)
	}

	summaryRecorder := doJSON(t, router, http.MethodGet, base+"/summary", session.Token, "", nil)
	if summaryRecorder.Code != http.StatusOK {
		t.Fatalf("summary = %d: %s", summaryRecorder.Code, summaryRecorder.Body.String())
	}
	var summary domain.OpportunitySummary
	if err := json.Unmarshal(summaryRecorder.Body.Bytes(), &summary); err != nil {
		t.Fatalf("decode summary: %v", err)
	}
	if summary.TotalCount != 4 || summary.OpenCount != 3 || summary.WonCount != 1 {
		t.Fatalf("unexpected summary counts: %+v", summary)
	}
	if summary.WinRate != 100 || summary.WonAmountYuan != 5_200_000 {
		t.Fatalf("unexpected summary win data: %+v", summary)
	}
	if len(summary.Funnel) != len(domain.OpportunityStages) {
		t.Fatalf("funnel stages = %d", len(summary.Funnel))
	}
	if len(summary.ByOwner) == 0 || summary.ByOwner[0].OwnerName != "Demo Owner" {
		t.Fatalf("unexpected owner stats: %+v", summary.ByOwner)
	}

	itemPath := base + "/10000000-0000-0000-0000-000000000003"
	update := doJSON(t, router, http.MethodPut, itemPath, session.Token, "", map[string]any{
		"title":       "国企供应链风险监测系统（二期）",
		"customer":    "某大型能源集团",
		"region":      "北京",
		"amountYuan":  4_000_000,
		"probability": 40,
		"note":        "范围扩展到二级供应商",
	})
	if update.Code != http.StatusOK {
		t.Fatalf("update = %d: %s", update.Code, update.Body.String())
	}
	var updated domain.Opportunity
	if err := json.Unmarshal(update.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode update: %v", err)
	}
	if updated.AmountYuan != 4_000_000 || updated.Probability != 40 ||
		updated.Title != "国企供应链风险监测系统（二期）" {
		t.Fatalf("unexpected update result: %+v", updated)
	}

	recorder := doJSON(t, router, http.MethodDelete, base+"/10000000-0000-0000-0000-000000000002",
		session.Token, "", nil)
	if recorder.Code != http.StatusNoContent {
		t.Fatalf("delete = %d: %s", recorder.Code, recorder.Body.String())
	}
	missing := doJSON(t, router, http.MethodGet, base+"/10000000-0000-0000-0000-000000000002",
		session.Token, "", nil)
	if missing.Code != http.StatusNotFound {
		t.Fatalf("get deleted = %d, want 404", missing.Code)
	}
}

func TestOpportunityValidationAndIsolation(t *testing.T) {
	router, manager := newTestRouter()
	session := login(t, router, "demo@deos.local", "demo1234")
	base := "/v1/orgs/" + demoOrgID + "/opportunities"

	invalid := []struct {
		name string
		body map[string]any
	}{
		{"missing title", map[string]any{"customer": "x"}},
		{"invalid stage", map[string]any{"title": "x", "stage": "unknown"}},
		{"negative amount", map[string]any{"title": "x", "amountYuan": -1}},
		{"invalid probability", map[string]any{"title": "x", "probability": 101}},
		{"invalid source", map[string]any{"title": "x", "sourceType": "email"}},
		{"bid without source", map[string]any{"title": "x", "sourceType": "bid"}},
	}
	for _, testCase := range invalid {
		recorder := doJSON(t, router, http.MethodPost, base, session.Token, "", testCase.body)
		if recorder.Code != http.StatusBadRequest {
			t.Fatalf("%s = %d, want 400: %s", testCase.name, recorder.Code, recorder.Body.String())
		}
	}

	invalidFilter := doJSON(t, router, http.MethodGet, base+"?stage=unknown", session.Token, "", nil)
	if invalidFilter.Code != http.StatusBadRequest {
		t.Fatalf("invalid filter = %d, want 400", invalidFilter.Code)
	}

	// 审计只读，不能写商机。
	auditorToken, _, err := manager.Issue(domain.LoginUser{
		ID: "opportunity-auditor", OrgID: demoOrgID, Roles: []string{"auditor"},
	})
	if err != nil {
		t.Fatalf("issue auditor token: %v", err)
	}
	if recorder := doJSON(t, router, http.MethodPost, base, auditorToken, "",
		map[string]any{"title": "审计越权"}); recorder.Code != http.StatusForbidden {
		t.Fatalf("auditor create = %d, want 403", recorder.Code)
	}

	// 普通业务角色（viewer）可以写商机。
	viewer := login(t, router, "viewer@deos.local", "viewer1234")
	if recorder := doJSON(t, router, http.MethodPost, base, viewer.Token, "",
		map[string]any{"title": "viewer 商机", "stage": "qualified"}); recorder.Code != http.StatusCreated {
		t.Fatalf("viewer create = %d: %s", recorder.Code, recorder.Body.String())
	}

	// 跨租户：其他租户访问演示租户路径应 403，且自身租户看不到演示商机。
	other := login(t, router, "other@deos.local", "other1234")
	if recorder := doJSON(t, router, http.MethodGet, base, other.Token, "", nil); recorder.Code != http.StatusForbidden {
		t.Fatalf("cross tenant = %d, want 403", recorder.Code)
	}
	otherBase := "/v1/orgs/" + otherOrgID + "/opportunities"
	otherList := doJSON(t, router, http.MethodGet, otherBase, other.Token, "", nil)
	if otherList.Code != http.StatusOK {
		t.Fatalf("other list = %d: %s", otherList.Code, otherList.Body.String())
	}
	var otherItems opportunityListResponse
	if err := json.Unmarshal(otherList.Body.Bytes(), &otherItems); err != nil {
		t.Fatalf("decode other list: %v", err)
	}
	if otherItems.Total != 0 {
		t.Fatalf("other tenant should not see demo opportunities, got %d", otherItems.Total)
	}
}
