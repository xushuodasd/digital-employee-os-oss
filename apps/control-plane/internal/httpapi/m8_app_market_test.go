package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func TestAppMarketAPI(t *testing.T) {
	router, manager := newTestRouter()
	ownerToken, _, err := manager.Issue(domain.LoginUser{
		ID: "00000000-0000-0000-0000-000000000002", OrgID: demoOrgID, Roles: []string{"owner"},
	})
	if err != nil {
		t.Fatalf("issue owner: %v", err)
	}
	auditorToken, _, err := manager.Issue(domain.LoginUser{
		ID: "market-auditor", OrgID: demoOrgID, Roles: []string{"auditor"},
	})
	if err != nil {
		t.Fatalf("issue auditor: %v", err)
	}

	base := "/v1/orgs/" + demoOrgID
	recorder := doJSON(t, router, http.MethodGet, base+"/apps/bid-radar", ownerToken, "", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("detail status = %d: %s", recorder.Code, recorder.Body.String())
	}
	var detail domain.AppDetail
	if err := json.Unmarshal(recorder.Body.Bytes(), &detail); err != nil {
		t.Fatalf("decode detail: %v", err)
	}
	if detail.Tagline == "" || len(detail.Highlights) < 3 || len(detail.Versions) < 2 {
		t.Fatalf("detail incomplete: %+v", detail)
	}
	if detail.RatingCount != 1 || !detail.CanReview {
		t.Fatalf("unexpected detail flags: %+v", detail)
	}

	auditorDetail := doJSON(t, router, http.MethodGet, base+"/apps/bid-radar", auditorToken, "", nil)
	if auditorDetail.Code != http.StatusOK {
		t.Fatalf("auditor detail status = %d", auditorDetail.Code)
	}
	var auditorView domain.AppDetail
	if err := json.Unmarshal(auditorDetail.Body.Bytes(), &auditorView); err != nil {
		t.Fatalf("decode auditor detail: %v", err)
	}
	if auditorView.CanReview {
		t.Fatalf("auditor should not review")
	}

	empty := doJSON(t, router, http.MethodGet, base+"/apps/official-presentation", ownerToken, "", nil)
	if empty.Code != http.StatusOK {
		t.Fatalf("empty detail status = %d: %s", empty.Code, empty.Body.String())
	}
	var emptyFields map[string]json.RawMessage
	if err := json.Unmarshal(empty.Body.Bytes(), &emptyFields); err != nil {
		t.Fatal(err)
	}
	for _, field := range []string{"versions", "reviews", "grantedScopes"} {
		if value := emptyFields[field]; len(value) == 0 || value[0] != '[' {
			t.Fatalf("%s = %s, want an array", field, value)
		}
	}
	if string(emptyFields["reviews"]) != "[]" || string(emptyFields["grantedScopes"]) != "[]" {
		t.Fatalf("empty detail fields = %s / %s", emptyFields["reviews"], emptyFields["grantedScopes"])
	}

	review := doJSON(t, router, http.MethodPost, base+"/apps/bid-radar/reviews", ownerToken, "",
		map[string]any{"rating": 4, "comment": "  结构清楚  "})
	if review.Code != http.StatusCreated {
		t.Fatalf("review status = %d: %s", review.Code, review.Body.String())
	}
	recorder = doJSON(t, router, http.MethodGet, base+"/apps/bid-radar", ownerToken, "", nil)
	if err := json.Unmarshal(recorder.Body.Bytes(), &detail); err != nil {
		t.Fatalf("decode detail: %v", err)
	}
	if detail.RatingCount != 2 || detail.RatingAvg != 4.5 {
		t.Fatalf("rating after review = %v/%d", detail.RatingAvg, detail.RatingCount)
	}

	invalid := doJSON(t, router, http.MethodPost, base+"/apps/bid-radar/reviews", ownerToken, "",
		map[string]any{"rating": 6})
	if invalid.Code != http.StatusBadRequest {
		t.Fatalf("invalid rating status = %d", invalid.Code)
	}
	forbidden := doJSON(t, router, http.MethodPost, base+"/apps/bid-radar/reviews", auditorToken, "",
		map[string]any{"rating": 5})
	if forbidden.Code != http.StatusForbidden {
		t.Fatalf("auditor review status = %d", forbidden.Code)
	}

	install := doJSON(t, router, http.MethodPost, base+"/apps/bid-radar/install", ownerToken, "market-install-1",
		map[string]any{"version": "1.0.0", "scopes": []string{"bid.read"}})
	if install.Code != http.StatusCreated {
		t.Fatalf("install status = %d: %s", install.Code, install.Body.String())
	}
	upgrade := doJSON(t, router, http.MethodPost, base+"/apps/bid-radar/upgrade", ownerToken, "",
		map[string]any{"scopes": []string{"bid.read", "bid.export"}})
	if upgrade.Code != http.StatusOK {
		t.Fatalf("upgrade status = %d: %s", upgrade.Code, upgrade.Body.String())
	}
	var upgraded domain.Install
	if err := json.Unmarshal(upgrade.Body.Bytes(), &upgraded); err != nil {
		t.Fatalf("decode upgrade: %v", err)
	}
	if upgraded.Version != "1.1.0" {
		t.Fatalf("upgraded version = %s", upgraded.Version)
	}
	again := doJSON(t, router, http.MethodPost, base+"/apps/bid-radar/upgrade", ownerToken, "",
		map[string]any{"scopes": nil})
	if again.Code != http.StatusConflict {
		t.Fatalf("second upgrade status = %d: %s", again.Code, again.Body.String())
	}

	trial := doJSON(t, router, http.MethodPost, base+"/apps/deck/install", ownerToken, "market-install-2",
		map[string]any{"version": "1.0.0", "scopes": []string{"deck.read"}})
	if trial.Code != http.StatusCreated {
		t.Fatalf("trial install status = %d: %s", trial.Code, trial.Body.String())
	}
	var trialInstall domain.Install
	if err := json.Unmarshal(trial.Body.Bytes(), &trialInstall); err != nil {
		t.Fatalf("decode trial: %v", err)
	}
	if trialInstall.Plan != "trial" || trialInstall.TrialEndsAt == nil ||
		trialInstall.TrialEndsAt.Before(time.Now()) {
		t.Fatalf("trial install = %+v", trialInstall)
	}

	missing := doJSON(t, router, http.MethodGet, base+"/apps/not-exist", ownerToken, "", nil)
	if missing.Code != http.StatusNotFound {
		t.Fatalf("missing app status = %d", missing.Code)
	}
}

func TestAppSubscriptionAPI(t *testing.T) {
	router, manager := newTestRouter()
	ownerToken, _, err := manager.Issue(domain.LoginUser{
		ID: "00000000-0000-0000-0000-000000000002", OrgID: demoOrgID, Roles: []string{"owner"},
	})
	if err != nil {
		t.Fatalf("issue owner: %v", err)
	}
	viewerToken, _, err := manager.Issue(domain.LoginUser{
		ID: "00000000-0000-0000-0000-000000000003", OrgID: demoOrgID, Roles: []string{"viewer"},
	})
	if err != nil {
		t.Fatalf("issue viewer: %v", err)
	}
	base := "/v1/orgs/" + demoOrgID

	install := doJSON(t, router, http.MethodPost, base+"/apps/copilot/install", ownerToken, "sub-install-1",
		map[string]any{"version": "1.0.0", "scopes": []string{"ai.invoke"}, "subscribe": true})
	if install.Code != http.StatusCreated {
		t.Fatalf("subscribe install status = %d: %s", install.Code, install.Body.String())
	}
	var subscribed domain.Install
	if err := json.Unmarshal(install.Body.Bytes(), &subscribed); err != nil {
		t.Fatalf("decode install: %v", err)
	}
	if subscribed.SubscriptionStatus != "active" || subscribed.CurrentPeriodEnd == nil {
		t.Fatalf("install subscription = %+v", subscribed)
	}

	walletAt := func() int64 {
		t.Helper()
		recorder := doJSON(t, router, http.MethodGet, base+"/billing/wallet", ownerToken, "", nil)
		if recorder.Code != http.StatusOK {
			t.Fatalf("wallet status = %d", recorder.Code)
		}
		var wallet domain.Wallet
		if err := json.Unmarshal(recorder.Body.Bytes(), &wallet); err != nil {
			t.Fatalf("decode wallet: %v", err)
		}
		return wallet.BalanceMicros
	}
	if balance := walletAt(); balance != 1_000_000 {
		t.Fatalf("wallet after subscribe = %d", balance)
	}

	repeat := doJSON(t, router, http.MethodPost, base+"/apps/copilot/subscribe", ownerToken, "", nil)
	if repeat.Code != http.StatusOK {
		t.Fatalf("repeat subscribe status = %d: %s", repeat.Code, repeat.Body.String())
	}
	if balance := walletAt(); balance != 1_000_000 {
		t.Fatalf("repeat subscribe charged again: %d", balance)
	}

	forbidden := doJSON(t, router, http.MethodPost, base+"/apps/copilot/subscribe", viewerToken, "", nil)
	if forbidden.Code != http.StatusForbidden {
		t.Fatalf("viewer subscribe status = %d", forbidden.Code)
	}

	cancel := doJSON(t, router, http.MethodDelete, base+"/apps/copilot/subscription", ownerToken, "", nil)
	if cancel.Code != http.StatusOK {
		t.Fatalf("cancel status = %d: %s", cancel.Code, cancel.Body.String())
	}
	var canceled domain.Install
	if err := json.Unmarshal(cancel.Body.Bytes(), &canceled); err != nil {
		t.Fatalf("decode cancel: %v", err)
	}
	if canceled.SubscriptionStatus != "canceled" {
		t.Fatalf("cancel status = %s", canceled.SubscriptionStatus)
	}

	refund := doJSON(t, router, http.MethodPost, base+"/apps/copilot/subscription/refund", ownerToken, "", nil)
	if refund.Code != http.StatusOK {
		t.Fatalf("refund status = %d: %s", refund.Code, refund.Body.String())
	}
	var refunded domain.Install
	if err := json.Unmarshal(refund.Body.Bytes(), &refunded); err != nil {
		t.Fatalf("decode refund: %v", err)
	}
	if refunded.SubscriptionStatus != "expired" {
		t.Fatalf("refund status = %s", refunded.SubscriptionStatus)
	}
	if balance := walletAt(); balance < 99_990_000 || balance > 100_000_000 {
		t.Fatalf("wallet after refund = %d, want ~100000000", balance)
	}
	secondRefund := doJSON(t, router, http.MethodPost, base+"/apps/copilot/subscription/refund", ownerToken, "", nil)
	if secondRefund.Code != http.StatusConflict {
		t.Fatalf("second refund status = %d: %s", secondRefund.Code, secondRefund.Body.String())
	}
	viewerRefund := doJSON(t, router, http.MethodPost, base+"/apps/copilot/subscription/refund", viewerToken, "", nil)
	if viewerRefund.Code != http.StatusForbidden {
		t.Fatalf("viewer refund status = %d", viewerRefund.Code)
	}

	insufficient := doJSON(t, router, http.MethodPost, base+"/apps/ai-governance/install", ownerToken, "sub-install-2",
		map[string]any{"version": "1.0.0", "scopes": []string{"model.read"}, "subscribe": true})
	if insufficient.Code != http.StatusPaymentRequired {
		t.Fatalf("insufficient status = %d: %s", insufficient.Code, insufficient.Body.String())
	}

	free := doJSON(t, router, http.MethodPost, base+"/apps/deck/subscribe", ownerToken, "", nil)
	if free.Code != http.StatusBadRequest {
		t.Fatalf("free subscribe status = %d: %s", free.Code, free.Body.String())
	}
}
