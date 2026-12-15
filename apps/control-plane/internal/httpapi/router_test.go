package httpapi

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

const (
	demoOrgID     = "00000000-0000-0000-0000-000000000001"
	otherOrgID    = "00000000-0000-0000-0000-000000000010"
	ownerID       = "00000000-0000-0000-0000-000000000002"
	viewerID      = "00000000-0000-0000-0000-000000000003"
	testSecret    = "test-secret-with-enough-length"
	internalToken = "test-internal-token"
	// testGatewayURL 指向一个不可达端口：默认测试用例不会真的调用 AI 网关。
	testGatewayURL = "http://127.0.0.1:1"
)

func newTestRouter() (http.Handler, *auth.Manager) {
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(slog.Default(), store.NewMemory(), manager, internalToken, 12, testGatewayURL,
		WithBillingTopUp("tenant_admins", nil))
	return router, manager
}

func doJSON(
	t *testing.T,
	router http.Handler,
	method, path, token, idempotencyKey string,
	body any,
) *httptest.ResponseRecorder {
	t.Helper()

	var reader io.Reader
	if body != nil {
		payload, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(payload)
	}

	req := httptest.NewRequest(method, path, reader)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if idempotencyKey != "" {
		req.Header.Set("Idempotency-Key", idempotencyKey)
	}

	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, req)
	return recorder
}

func login(t *testing.T, router http.Handler, email, password string) loginResponse {
	t.Helper()

	recorder := doJSON(t, router, http.MethodPost, "/v1/auth/login", "", "", map[string]string{
		"email":    email,
		"password": password,
	})
	if recorder.Code != http.StatusOK {
		t.Fatalf("login status = %d, body = %s", recorder.Code, recorder.Body.String())
	}

	var response loginResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode login response: %v", err)
	}
	return response
}

func TestHealthz(t *testing.T) {
	router, _ := newTestRouter()
	recorder := doJSON(t, router, http.MethodGet, "/healthz", "", "", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusOK)
	}
}

func TestLoginAndMe(t *testing.T) {
	router, _ := newTestRouter()
	session := login(t, router, "demo@deos.local", "demo1234")

	if session.Token == "" || session.User.OrgID != demoOrgID {
		t.Fatalf("unexpected login response: %+v", session)
	}

	recorder := doJSON(t, router, http.MethodGet, "/v1/me", session.Token, "", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("me status = %d, body = %s", recorder.Code, recorder.Body.String())
	}

	var user struct {
		ID    string   `json:"id"`
		OrgID string   `json:"orgId"`
		Roles []string `json:"roles"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &user); err != nil {
		t.Fatalf("decode me: %v", err)
	}
	if user.OrgID != demoOrgID || len(user.Roles) != 1 || user.Roles[0] != "owner" {
		t.Fatalf("unexpected user: %+v", user)
	}
}

func TestLoginRejectsBadPassword(t *testing.T) {
	router, _ := newTestRouter()
	recorder := doJSON(t, router, http.MethodPost, "/v1/auth/login", "", "", map[string]string{
		"email":    "demo@deos.local",
		"password": "wrong",
	})
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusUnauthorized)
	}
}

func TestMeRequiresAuth(t *testing.T) {
	router, _ := newTestRouter()
	recorder := doJSON(t, router, http.MethodGet, "/v1/me", "", "", nil)
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusUnauthorized)
	}
}

func TestTenantMismatchForbidden(t *testing.T) {
	router, _ := newTestRouter()
	session := login(t, router, "demo@deos.local", "demo1234")

	recorder := doJSON(t, router, http.MethodGet, "/v1/orgs/"+otherOrgID+"/apps", session.Token, "", nil)
	if recorder.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusForbidden)
	}
}

func TestInstallAppIdempotency(t *testing.T) {
	router, _ := newTestRouter()
	session := login(t, router, "demo@deos.local", "demo1234")
	body := map[string]any{"version": "1.0.0", "scopes": []string{"bid.read"}}

	first := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/apps/bid-radar/install", session.Token, "install-1", body)
	if first.Code != http.StatusCreated {
		t.Fatalf("first install status = %d, body = %s", first.Code, first.Body.String())
	}

	second := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/apps/bid-radar/install", session.Token, "install-1", body)
	if second.Code != http.StatusCreated {
		t.Fatalf("replay status = %d, body = %s", second.Code, second.Body.String())
	}
	if second.Header().Get("Idempotent-Replay") != "true" {
		t.Fatalf("expected replay header")
	}

	conflict := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/apps/bid-radar/install", session.Token, "install-1", map[string]any{"version": "1.0.0", "scopes": []string{"bid.export"}})
	if conflict.Code != http.StatusConflict {
		t.Fatalf("conflict status = %d, want %d", conflict.Code, http.StatusConflict)
	}
}

func TestViewerCannotInstall(t *testing.T) {
	router, _ := newTestRouter()
	session := login(t, router, "viewer@deos.local", "viewer1234")

	recorder := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/apps/bid-radar/install", session.Token, "viewer-install", map[string]any{
		"version": "1.0.0",
		"scopes":  []string{"bid.read"},
	})
	if recorder.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusForbidden)
	}
}

func TestInstallRejectsScopeEscalation(t *testing.T) {
	router, _ := newTestRouter()
	session := login(t, router, "demo@deos.local", "demo1234")

	recorder := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/apps/bid-radar/install", session.Token, "escalate-1", map[string]any{
		"version": "1.0.0",
		"scopes":  []string{"bid.write"},
	})
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusBadRequest)
	}
}

func TestGrantAndAudit(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")
	viewer := login(t, router, "viewer@deos.local", "viewer1234")

	install := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/apps/bid-radar/install", owner.Token, "grant-install", map[string]any{
		"version": "1.0.0",
		"scopes":  []string{"bid.read"},
	})
	if install.Code != http.StatusCreated {
		t.Fatalf("install status = %d, body = %s", install.Code, install.Body.String())
	}

	grant := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/apps/bid-radar/grants", owner.Token, "", map[string]any{
		"subjectType": "user",
		"subjectId":   viewerID,
		"scopes":      []string{"bid.read"},
	})
	if grant.Code != http.StatusCreated {
		t.Fatalf("grant status = %d, body = %s", grant.Code, grant.Body.String())
	}

	audit := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/audit", owner.Token, "", nil)
	if audit.Code != http.StatusOK {
		t.Fatalf("audit status = %d, body = %s", audit.Code, audit.Body.String())
	}
	if !bytes.Contains(audit.Body.Bytes(), []byte("app.install")) || !bytes.Contains(audit.Body.Bytes(), []byte("app.grant")) {
		t.Fatalf("audit body missing events: %s", audit.Body.String())
	}

	forbidden := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/audit", viewer.Token, "", nil)
	if forbidden.Code != http.StatusForbidden {
		t.Fatalf("viewer audit status = %d, want %d", forbidden.Code, http.StatusForbidden)
	}
}

func TestUninstallApp(t *testing.T) {
	router, _ := newTestRouter()
	session := login(t, router, "demo@deos.local", "demo1234")

	install := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/apps/bid-radar/install", session.Token, "uninstall-1", map[string]any{
		"version": "1.0.0",
		"scopes":  []string{"bid.read"},
	})
	if install.Code != http.StatusCreated {
		t.Fatalf("install status = %d, body = %s", install.Code, install.Body.String())
	}

	remove := doJSON(t, router, http.MethodDelete, "/v1/orgs/"+demoOrgID+"/apps/bid-radar", session.Token, "", nil)
	if remove.Code != http.StatusNoContent {
		t.Fatalf("uninstall status = %d, body = %s", remove.Code, remove.Body.String())
	}

	again := doJSON(t, router, http.MethodDelete, "/v1/orgs/"+demoOrgID+"/apps/bid-radar", session.Token, "", nil)
	if again.Code != http.StatusNotFound {
		t.Fatalf("second uninstall status = %d, want %d", again.Code, http.StatusNotFound)
	}
}

func TestBidRadarFlow(t *testing.T) {
	router, _ := newTestRouter()
	session := login(t, router, "demo@deos.local", "demo1234")

	list := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/bids?limit=10", session.Token, "", nil)
	if list.Code != http.StatusOK {
		t.Fatalf("list bids status = %d, body = %s", list.Code, list.Body.String())
	}
	var payload struct {
		Items []domain.BidListItem `json:"items"`
		Total int                  `json:"total"`
	}
	if err := json.Unmarshal(list.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode bids: %v", err)
	}
	if len(payload.Items) == 0 || payload.Total == 0 {
		t.Fatalf("expected seeded bids, got %+v", payload)
	}
	first := payload.Items[0]
	if first.Match.Level == "" || first.Match.Score == 0 {
		t.Fatalf("missing match info: %+v", first.Match)
	}

	detail := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/bids/"+first.ID, session.Token, "", nil)
	if detail.Code != http.StatusOK {
		t.Fatalf("bid detail status = %d, body = %s", detail.Code, detail.Body.String())
	}

	follow := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/bids/"+first.ID+"/follow", session.Token, "", map[string]any{
		"status": "following",
		"note":   "重点关注",
	})
	if follow.Code != http.StatusOK {
		t.Fatalf("follow status = %d, body = %s", follow.Code, follow.Body.String())
	}
	var followBody domain.BidFollow
	if err := json.Unmarshal(follow.Body.Bytes(), &followBody); err != nil {
		t.Fatalf("decode follow: %v", err)
	}
	if followBody.Status != "following" {
		t.Fatalf("follow status = %s", followBody.Status)
	}

	afterFollow := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/bids?limit=10", session.Token, "", nil)
	if !bytes.Contains(afterFollow.Body.Bytes(), []byte(`"followed":true`)) {
		t.Fatalf("expected followed bid in list: %s", afterFollow.Body.String())
	}

	unfollow := doJSON(t, router, http.MethodDelete, "/v1/orgs/"+demoOrgID+"/bids/"+first.ID+"/follow", session.Token, "", nil)
	if unfollow.Code != http.StatusNoContent {
		t.Fatalf("unfollow status = %d, body = %s", unfollow.Code, unfollow.Body.String())
	}

	missing := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/bids/missing/follow", session.Token, "", map[string]any{
		"status": "following",
	})
	if missing.Code != http.StatusNotFound {
		t.Fatalf("missing bid follow status = %d, want %d", missing.Code, http.StatusNotFound)
	}
}

func TestApprovalFlow(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")
	viewer := login(t, router, "viewer@deos.local", "viewer1234")

	members := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/members", owner.Token, "", nil)
	if members.Code != http.StatusOK || !bytes.Contains(members.Body.Bytes(), []byte("Demo Viewer")) {
		t.Fatalf("members status = %d, body = %s", members.Code, members.Body.String())
	}

	created := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals", owner.Token, "", map[string]any{
		"kind":       "opportunity_draft",
		"title":      "商机草稿：某市政务云 AI 中台建设项目",
		"summary":    "预算 860 万，建议本周跟进。",
		"mode":       "any",
		"sourceType": "bid",
		"sourceId":   "demo:1",
		"payload":    map[string]any{"bidId": "demo:1", "buyer": "某市大数据局"},
		"approvers":  []string{viewerID},
		"submit":     false,
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create approval status = %d, body = %s", created.Code, created.Body.String())
	}
	var draft domain.Approval
	if err := json.Unmarshal(created.Body.Bytes(), &draft); err != nil {
		t.Fatalf("decode approval: %v", err)
	}
	if draft.Status != "draft" || !draft.IsRequester || draft.CanDecide {
		t.Fatalf("unexpected draft: %+v", draft)
	}

	submitted := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals/"+draft.ID+"/submit", owner.Token, "", nil)
	if submitted.Code != http.StatusOK {
		t.Fatalf("submit status = %d, body = %s", submitted.Code, submitted.Body.String())
	}

	viewerList := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/approvals?limit=10", viewer.Token, "", nil)
	if !bytes.Contains(viewerList.Body.Bytes(), []byte(`"canDecide":true`)) {
		t.Fatalf("viewer should be able to decide: %s", viewerList.Body.String())
	}

	approved := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals/"+draft.ID+"/approve", viewer.Token, "", map[string]any{
		"comment": "同意跟进",
	})
	if approved.Code != http.StatusOK {
		t.Fatalf("approve status = %d, body = %s", approved.Code, approved.Body.String())
	}
	var approvedBody domain.Approval
	if err := json.Unmarshal(approved.Body.Bytes(), &approvedBody); err != nil {
		t.Fatalf("decode approved: %v", err)
	}
	if approvedBody.Status != "approved" || len(approvedBody.Events) == 0 {
		t.Fatalf("unexpected approved approval: %+v", approvedBody)
	}

	second := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals", viewer.Token, "", map[string]any{
		"title":      "测试审批",
		"mode":       "all",
		"approvers":  []string{viewerID, owner.User.ID},
		"submit":     true,
		"sourceType": "manual",
	})
	if second.Code != http.StatusCreated {
		t.Fatalf("second create status = %d, body = %s", second.Code, second.Body.String())
	}
	var secondBody domain.Approval
	if err := json.Unmarshal(second.Body.Bytes(), &secondBody); err != nil {
		t.Fatalf("decode second: %v", err)
	}

	partiallyApproved := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals/"+secondBody.ID+"/approve", owner.Token, "", nil)
	if partiallyApproved.Code != http.StatusOK {
		t.Fatalf("partial approve status = %d, body = %s", partiallyApproved.Code, partiallyApproved.Body.String())
	}
	if !bytes.Contains(partiallyApproved.Body.Bytes(), []byte(`"status":"pending"`)) {
		t.Fatalf("all-mode should stay pending: %s", partiallyApproved.Body.String())
	}

	selfApproved := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals/"+secondBody.ID+"/approve", viewer.Token, "", nil)
	if selfApproved.Code != http.StatusForbidden || !bytes.Contains(selfApproved.Body.Bytes(), []byte(`"code":"SELF_APPROVAL_FORBIDDEN"`)) {
		t.Fatalf("self approve status = %d, body = %s", selfApproved.Code, selfApproved.Body.String())
	}

	rejected := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals/"+secondBody.ID+"/reject", owner.Token, "", map[string]any{
		"comment": "预算不清晰",
	})
	if rejected.Code != http.StatusOK || !bytes.Contains(rejected.Body.Bytes(), []byte(`"status":"rejected"`)) {
		t.Fatalf("reject status = %d, body = %s", rejected.Code, rejected.Body.String())
	}

	draftToCancel := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals", owner.Token, "", map[string]any{
		"title":     "待撤回审批",
		"mode":      "any",
		"approvers": []string{viewerID},
	})
	if draftToCancel.Code != http.StatusCreated {
		t.Fatalf("draft create status = %d", draftToCancel.Code)
	}
	var cancelBody domain.Approval
	if err := json.Unmarshal(draftToCancel.Body.Bytes(), &cancelBody); err != nil {
		t.Fatalf("decode cancel draft: %v", err)
	}
	cancelled := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals/"+cancelBody.ID+"/cancel", owner.Token, "", nil)
	if cancelled.Code != http.StatusOK || !bytes.Contains(cancelled.Body.Bytes(), []byte(`"status":"cancelled"`)) {
		t.Fatalf("cancel status = %d, body = %s", cancelled.Code, cancelled.Body.String())
	}

	other := login(t, router, "other@deos.local", "other1234")
	foreign := doJSON(t, router, http.MethodGet, "/v1/orgs/"+otherOrgID+"/approvals/"+draft.ID, other.Token, "", nil)
	if foreign.Code != http.StatusNotFound {
		t.Fatalf("foreign approval status = %d, want %d", foreign.Code, http.StatusNotFound)
	}
}

func TestDeckFlow(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")
	viewer := login(t, router, "viewer@deos.local", "viewer1234")

	list := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/decks", owner.Token, "", nil)
	if list.Code != http.StatusOK {
		t.Fatalf("list decks status = %d, body = %s", list.Code, list.Body.String())
	}
	var listBody struct {
		Items []domain.Deck `json:"items"`
	}
	if err := json.Unmarshal(list.Body.Bytes(), &listBody); err != nil {
		t.Fatalf("decode decks: %v", err)
	}
	if len(listBody.Items) != 1 || listBody.Items[0].SlideCount != 3 {
		t.Fatalf("unexpected seeded decks: %+v", listBody.Items)
	}
	seedID := listBody.Items[0].ID

	detail := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/decks/"+seedID, owner.Token, "", nil)
	if detail.Code != http.StatusOK || !bytes.Contains(detail.Body.Bytes(), []byte("本周关键标讯")) {
		t.Fatalf("deck detail status = %d, body = %s", detail.Code, detail.Body.String())
	}

	created := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/decks", owner.Token, "", map[string]any{
		"title": "Q1 汇报",
		"theme": "dark",
		"slides": []map[string]any{
			{"id": "s1", "title": "封面", "bullets": []string{"2027 规划"}, "layout": "cover"},
			{"title": "关键数据", "bullets": []string{"营收增长 20%", "新增 30 家客户"}, "notes": "备注"},
		},
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create deck status = %d, body = %s", created.Code, created.Body.String())
	}
	var createdBody domain.Deck
	if err := json.Unmarshal(created.Body.Bytes(), &createdBody); err != nil {
		t.Fatalf("decode created deck: %v", err)
	}
	if createdBody.Version != 1 || createdBody.SlideCount != 2 || len(createdBody.Slides) != 2 {
		t.Fatalf("unexpected created deck: %+v", createdBody)
	}
	if createdBody.Slides[1].ID == "" {
		t.Fatalf("missing slide id should be generated")
	}

	updated := doJSON(t, router, http.MethodPut, "/v1/orgs/"+demoOrgID+"/decks/"+createdBody.ID, owner.Token, "", map[string]any{
		"title": "Q1 汇报 v2",
		"theme": "minimal",
		"slides": []map[string]any{
			{"id": "s1", "title": "封面", "bullets": []string{"2027 规划"}},
			{"id": "s2", "title": "关键数据", "bullets": []string{"营收增长 20%"}},
			{"id": "s3", "title": "下一步", "bullets": []string{"锁定 3 个重点商机"}},
		},
	})
	if updated.Code != http.StatusOK {
		t.Fatalf("update deck status = %d, body = %s", updated.Code, updated.Body.String())
	}
	var updatedBody domain.Deck
	if err := json.Unmarshal(updated.Body.Bytes(), &updatedBody); err != nil {
		t.Fatalf("decode updated deck: %v", err)
	}
	if updatedBody.Version != 2 || updatedBody.SlideCount != 3 || updatedBody.Theme != "minimal" {
		t.Fatalf("unexpected updated deck: %+v", updatedBody)
	}

	viewerList := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/decks", viewer.Token, "", nil)
	if viewerList.Code != http.StatusOK || !bytes.Contains(viewerList.Body.Bytes(), []byte("Q1 汇报 v2")) {
		t.Fatalf("viewer list status = %d, body = %s", viewerList.Code, viewerList.Body.String())
	}

	invalid := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/decks", owner.Token, "", map[string]any{
		"title": "非法主题",
		"theme": "neon",
	})
	if invalid.Code != http.StatusBadRequest {
		t.Fatalf("invalid theme status = %d, want %d", invalid.Code, http.StatusBadRequest)
	}

	other := login(t, router, "other@deos.local", "other1234")
	foreign := doJSON(t, router, http.MethodGet, "/v1/orgs/"+otherOrgID+"/decks/"+seedID, other.Token, "", nil)
	if foreign.Code != http.StatusNotFound {
		t.Fatalf("foreign deck status = %d, want %d", foreign.Code, http.StatusNotFound)
	}
}

func TestAuditVerifyEndpoint(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")

	install := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/apps/bid-radar/install", owner.Token,
		"audit-verify-install", map[string]any{"version": "1.0.0", "scopes": []string{}})
	if install.Code != http.StatusCreated {
		t.Fatalf("install status = %d, body = %s", install.Code, install.Body.String())
	}

	recorder := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/audit/verify", owner.Token, "", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("verify status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var verification domain.AuditVerification
	if err := json.Unmarshal(recorder.Body.Bytes(), &verification); err != nil {
		t.Fatalf("decode verification: %v", err)
	}
	if !verification.Valid || verification.Checked < 1 || verification.HeadHash == "" {
		t.Fatalf("verification = %+v", verification)
	}
}

func TestHighRiskApprovalPolicy(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")

	anyMode := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals", owner.Token, "", map[string]any{
		"kind":      "contract",
		"title":     "高风险合同",
		"mode":      "any",
		"approvers": []string{viewerID},
		"submit":    true,
	})
	if anyMode.Code != http.StatusBadRequest {
		t.Fatalf("high-risk any mode = %d, body = %s", anyMode.Code, anyMode.Body.String())
	}

	oneApprover := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/approvals", owner.Token, "", map[string]any{
		"kind":      "payment",
		"title":     "高风险付款",
		"mode":      "all",
		"approvers": []string{viewerID},
		"submit":    true,
	})
	if oneApprover.Code != http.StatusBadRequest {
		t.Fatalf("high-risk one approver = %d, body = %s", oneApprover.Code, oneApprover.Body.String())
	}
}
