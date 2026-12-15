package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/bootstrap"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/employee"
	"github.com/deos/control-plane/internal/identity"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/testdb"
	"github.com/google/uuid"
)

func TestPostgresQiyaoPilotLifecycle(t *testing.T) {
	ctx := context.Background()
	ownerPool, appPool := testdb.Open(t)
	if err := db.Migrate(ctx, ownerPool); err != nil {
		t.Fatal(err)
	}

	const testPassword = "local-qiyao-pilot-test"
	suffix := uuid.NewString()
	create := func(role, group string) (string, bootstrap.Result) {
		t.Helper()
		email := role + "-" + suffix + "@" + group + ".example"
		member, err := bootstrap.Run(ctx, ownerPool, bootstrap.Options{
			OrgName: group, OrgSlug: group + "-" + suffix, Email: email, Password: testPassword,
			Role: role, DisplayName: role,
		})
		if err != nil {
			t.Fatal(err)
		}
		return email, member
	}
	teamEmail, team := create("owner", "pilot-team")
	memberEmail, member := create("viewer", "pilot-team")
	operatorEmail, operator := create("owner", "pilot-operations")
	defer func() {
		if _, err := ownerPool.Exec(ctx, "DELETE FROM orgs WHERE id = $1 OR id = $2", team.OrgID, operator.OrgID); err != nil {
			t.Errorf("cleanup organizations: %v", err)
		}
	}()

	var insufficient atomic.Bool
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		errorCode := "budget_exceeded"
		if insufficient.Load() {
			errorCode = "insufficient_balance"
		}
		w.WriteHeader(http.StatusPaymentRequired)
		_, _ = fmt.Fprintf(w, `{"code":%q,"message":"test gateway limit"}`, errorCode)
	}))
	defer gateway.Close()
	const fixtureWorkerSecret = "qiyao-pilot-worker-auth-fixture-only"
	workerHandler, err := employee.NewWorkerHandler(gateway.URL, fixtureWorkerSecret)
	if err != nil {
		t.Fatal(err)
	}
	workerServer := httptest.NewServer(workerHandler)
	defer workerServer.Close()
	worker, err := employee.NewRemoteWorker(workerServer.URL, fixtureWorkerSecret)
	if err != nil {
		t.Fatal(err)
	}

	st := store.NewPostgres(appPool)
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(slog.New(slog.NewTextHandler(io.Discard, nil)), st, manager, internalToken, 12, gateway.URL,
		WithCurrentAccount(), WithAccountSessions(identity.New(appPool), 24*time.Hour), WithQiyaoWorker(worker),
		WithQiyaoPilot(true, []string{operator.UserID}))
	type browser struct {
		token  string
		cookie *http.Cookie
	}
	send := func(who browser, method, path, key string, body any) *httptest.ResponseRecorder {
		encoded, _ := json.Marshal(body)
		req := httptest.NewRequest(method, "https://pilot.example.test"+path, bytes.NewReader(encoded))
		req.Header.Set("Content-Type", "application/json")
		if who.token != "" {
			req.Header.Set("Authorization", "Bearer "+who.token)
		}
		if who.cookie != nil {
			req.AddCookie(who.cookie)
		}
		if key != "" {
			req.Header.Set("Idempotency-Key", key)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}
	check := func(w *httptest.ResponseRecorder, status int, code string) {
		t.Helper()
		if w.Code != status {
			t.Fatalf("status %d, want %d, body %s", w.Code, status, w.Body.String())
		}
		if code != "" {
			var body errorBody
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || body.Code != code {
				t.Fatalf("code %q, want %q", body.Code, code)
			}
		}
	}
	login := func(email string) browser {
		t.Helper()
		w := send(browser{}, http.MethodPost, "/v1/auth/login", "", loginRequest{Email: email, Password: testPassword})
		check(w, http.StatusOK, "")
		var result loginResponse
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		for _, cookie := range w.Result().Cookies() {
			if strings.HasSuffix(cookie.Name, "browser") {
				return browser{token: result.Token, cookie: cookie}
			}
		}
		t.Fatal("login did not set browser cookie")
		return browser{}
	}
	teamBrowser, memberBrowser, opsBrowser := login(teamEmail), login(memberEmail), login(operatorEmail)
	orgPath := "/v1/orgs/" + team.OrgID
	pilotPath := orgPath + "/qiyao/pilot"
	reserve := func() *httptest.ResponseRecorder {
		body, _ := json.Marshal(reserveRequest{
			OrgID: team.OrgID, UserID: team.UserID, RequestID: uuid.NewString(), Model: "deos-fast", AmountMicros: 1,
		})
		req := httptest.NewRequest(http.MethodPost, "/internal/v1/billing/reserve", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Internal-Token", internalToken)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}
	check(reserve(), http.StatusForbidden, "PILOT_REQUIRED")
	check(send(teamBrowser, http.MethodPost, orgPath+"/qiyao/tasks", uuid.NewString(), map[string]string{"input": "test"}), http.StatusForbidden, "PILOT_REQUIRED")
	check(send(teamBrowser, http.MethodGet, orgPath+"/qiyao/models", "", nil), http.StatusForbidden, "PILOT_REQUIRED")
	check(send(teamBrowser, http.MethodPost, orgPath+"/billing/topup", "test", topUpRequest{AmountMicros: 100}), http.StatusForbidden, "PILOT_WALLET_RESTRICTED")
	check(send(teamBrowser, http.MethodPost, pilotPath+"/invites", "", nil), http.StatusForbidden, "PILOT_OPERATOR_REQUIRED")
	check(send(browser{token: opsBrowser.token}, http.MethodGet, pilotPath+"/invites", "", nil), http.StatusForbidden, "PILOT_OPERATOR_REQUIRED")
	const initialPoints = 8125
	const initialMicros = initialPoints * domain.QiyaoMicrosPerPoint
	issue := func(userID string, override *int64) domain.PilotInvite {
		t.Helper()
		body := map[string]any{"userId": userID, "tier": "team", "grantPoints": override}
		w := send(opsBrowser, http.MethodPost, pilotPath+"/invites", "", body)
		check(w, http.StatusCreated, "")
		var invite domain.PilotInvite
		if err := json.Unmarshal(w.Body.Bytes(), &invite); err != nil || len(invite.Code) != 32 || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("invalid issued code or caching headers")
		}
		want := int64(8000)
		if override != nil {
			want = *override
		}
		if invite.GrantPoints != want || invite.IssuedBy != operator.UserID {
			t.Fatal("invitation did not capture grant points and operator")
		}
		return invite
	}
	check(send(opsBrowser, http.MethodPost, pilotPath+"/invites", "", map[string]any{
		"userId": team.UserID, "tier": "team", "grantPoints": 0,
	}), http.StatusBadRequest, "VALIDATION_ERROR")
	revoked := issue(team.UserID, nil)
	check(send(opsBrowser, http.MethodDelete, pilotPath+"/invites/"+revoked.ID, "", nil), http.StatusNoContent, "")
	check(send(teamBrowser, http.MethodPost, pilotPath+"/redeem", "", map[string]string{"code": revoked.Code}), http.StatusNotFound, "PILOT_INVITE_NOT_FOUND")
	initialOverride, teammateOverride := int64(initialPoints), int64(9000)
	initial, teammate := issue(team.UserID, &initialOverride), issue(member.UserID, &teammateOverride)
	w := send(opsBrowser, http.MethodGet, pilotPath+"/invites", "", nil)
	check(w, http.StatusOK, "")
	if strings.Contains(w.Body.String(), initial.Code) || strings.Contains(w.Body.String(), teammate.Code) {
		t.Fatal("list leaked issued codes")
	}
	initialCode := map[string]string{"code": initial.Code}
	check(send(memberBrowser, http.MethodPost, pilotPath+"/redeem", "", initialCode), http.StatusNotFound, "PILOT_INVITE_NOT_FOUND")
	check(send(teamBrowser, http.MethodGet, "/v1/orgs/"+operator.OrgID+"/qiyao/pilot", "", nil), http.StatusForbidden, "FORBIDDEN")

	concurrent := func(who browser, body any, paths ...string) {
		t.Helper()
		results := make(chan *httptest.ResponseRecorder, len(paths))
		for _, path := range paths {
			go func() { results <- send(who, http.MethodPost, path, "", body) }()
		}
		for range paths {
			check(<-results, http.StatusOK, "")
		}
	}
	redeemPath := pilotPath + "/redeem"
	concurrent(teamBrowser, initialCode, redeemPath, redeemPath, redeemPath, redeemPath)
	w = send(memberBrowser, http.MethodGet, pilotPath, "", nil)
	check(w, http.StatusOK, "")
	var pendingInvite domain.PilotStatus
	if err := json.Unmarshal(w.Body.Bytes(), &pendingInvite); err != nil || pendingInvite.Status != "invited" ||
		pendingInvite.ExpiresAt == nil || !pendingInvite.ExpiresAt.Equal(teammate.ExpiresAt) {
		t.Fatalf("invited member deadline must match the code expiry: %v, status %+v", err, pendingInvite)
	}
	check(send(memberBrowser, http.MethodPost, pilotPath+"/redeem", "", map[string]string{"code": teammate.Code}), http.StatusOK, "")
	assertWallet := func(want int64) {
		t.Helper()
		wallet, err := st.GetWallet(ctx, team.OrgID)
		if err != nil || wallet.BalanceMicros != want {
			t.Fatalf("wallet balance %d, want %d: %v", wallet.BalanceMicros, want, err)
		}
	}
	assertWallet(initialMicros)
	teamStatus := send(memberBrowser, http.MethodGet, pilotPath, "", nil)
	check(teamStatus, http.StatusOK, "")
	if !strings.Contains(teamStatus.Body.String(), `"availablePoints":8125.0000`) {
		t.Fatalf("shared pilot point balance: %s", teamStatus.Body.String())
	}
	requestPath := pilotPath + "/credit-requests"
	request := map[string]any{"amountMicros": 10_000_000, "reason": "继续测试"}
	check(send(memberBrowser, http.MethodPost, requestPath, "member-key", request), http.StatusForbidden, "FORBIDDEN")
	check(send(teamBrowser, http.MethodPost, requestPath, "full-wallet-key", request), http.StatusConflict, "PILOT_CREDIT_NOT_NEEDED")
	run := func(code string) {
		t.Helper()
		w := send(teamBrowser, http.MethodPost, orgPath+"/qiyao/tasks", uuid.NewString(), map[string]string{"input": "test credit gate"})
		check(w, http.StatusAccepted, "")
		var task domain.DesktopTask
		if err := json.Unmarshal(w.Body.Bytes(), &task); err != nil {
			t.Fatal(err)
		}
		final := waitDesktopTask(t, router, teamBrowser.token, orgPath+"/desktop", task.ID, 2*time.Second)
		if final.Status != domain.DesktopTaskFailed || final.ErrorCode != code {
			t.Fatalf("task status %q code %q, want failed %q", final.Status, final.ErrorCode, code)
		}
	}
	run("budget_exceeded")
	check(send(teamBrowser, http.MethodPost, requestPath, "budget-only-key", request), http.StatusConflict, "PILOT_CREDIT_NOT_NEEDED")
	insufficient.Store(true)
	run("insufficient_balance")
	w = send(teamBrowser, http.MethodGet, pilotPath, "", nil)
	check(w, http.StatusOK, "")
	var status domain.PilotStatus
	if err := json.Unmarshal(w.Body.Bytes(), &status); err != nil || !status.CanRequestCredit {
		t.Fatalf("status missing eligible request: %v", err)
	}

	w = send(teamBrowser, http.MethodPost, requestPath, "credit-key", request)
	check(w, http.StatusCreated, "")
	var created domain.PilotCreditRequest
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	check(send(teamBrowser, http.MethodPost, requestPath, "credit-key", request), http.StatusOK, "")
	check(send(teamBrowser, http.MethodPost, requestPath, "second-credit-key", request), http.StatusConflict, "PILOT_CREDIT_PENDING")
	check(send(teamBrowser, http.MethodPost, requestPath+"/"+created.ID+"/decision", "", map[string]string{"decision": "approve"}), http.StatusForbidden, "PILOT_OPERATOR_REQUIRED")

	w = send(opsBrowser, http.MethodGet, requestPath, "", nil)
	check(w, http.StatusOK, "")
	var reviews struct{ Items []domain.PilotCreditRequest }
	if err := json.Unmarshal(w.Body.Bytes(), &reviews); err != nil || len(reviews.Items) != 1 ||
		reviews.Items[0].Review == nil || reviews.Items[0].Review.GrantedMicros != initialMicros {
		t.Fatalf("invalid operator review: %v", err)
	}
	decisionPath := requestPath + "/" + created.ID + "/decision"
	uppercaseOrgDecision := strings.Replace(decisionPath, team.OrgID, strings.ToUpper(team.OrgID), 1)
	concurrent(opsBrowser, map[string]any{"decision": "approve", "amountMicros": 7_000_000},
		decisionPath, uppercaseOrgDecision, decisionPath, uppercaseOrgDecision)
	assertWallet(initialMicros + 7_000_000)
	check(send(teamBrowser, http.MethodPost, requestPath, "another-high-balance-key", request), http.StatusConflict, "PILOT_CREDIT_NOT_NEEDED")

	requestID := uuid.NewString()
	check(doInternal(t, router, "/internal/v1/billing/reserve", reserveRequest{
		OrgID: team.OrgID, UserID: team.UserID, RequestID: requestID, Model: "fake-official", AmountMicros: 20003,
	}, internalToken), http.StatusOK, "")
	check(doInternal(t, router, "/internal/v1/billing/settle", map[string]any{
		"orgId": team.OrgID, "requestId": requestID, "actualMicros": 10001,
		"capability": "image_generation", "usageUnits": map[string]any{"image": 1}, "pricingRevision": 5,
		"customerPrices": []map[string]any{{"unit": "image", "pointsMicros": 1_000_100}},
		"routeId":        "fixture-private-route", "upstreamOriginalCostMicros": 4, "upstreamCurrency": "USD",
		"upstreamCostMicros": 30, "upstreamCostKnown": true,
	}, internalToken), http.StatusOK, "")
	entries, err := st.ListLedger(ctx, team.OrgID, 40, 0)
	if err != nil || len(entries) == 0 || entries[0].QiyaoSettlement == nil ||
		entries[0].RouteID != "fixture-private-route" || entries[0].UsageUnits["image"] != "1" {
		t.Fatalf("official pricing metadata round-trip: %v", err)
	}
	ledger := send(teamBrowser, http.MethodGet, orgPath+"/billing/ledger", "", nil)
	check(ledger, http.StatusOK, "")
	if strings.Contains(ledger.Body.String(), "fixture-private-route") ||
		!strings.Contains(ledger.Body.String(), `"amountPoints":-1.0001`) ||
		!strings.Contains(ledger.Body.String(), `"pricingRevision":5`) {
		t.Fatalf("official ledger projection: %s", ledger.Body.String())
	}
	check(send(opsBrowser, http.MethodGet, orgPath+"/billing/ledger", "", nil), http.StatusForbidden, "FORBIDDEN")
	if _, err := ownerPool.Exec(ctx, `UPDATE qiyao_pilots
		SET opened_at = now() - interval '2 days', expires_at = now() - interval '1 day' WHERE org_id = $1`, team.OrgID); err != nil {
		t.Fatal(err)
	}
	check(send(teamBrowser, http.MethodPost, orgPath+"/qiyao/tasks", uuid.NewString(), map[string]string{"input": "test"}),
		http.StatusForbidden, "PILOT_EXPIRED")
	check(reserve(), http.StatusForbidden, "PILOT_EXPIRED")
}

func TestQiyaoGatewayCredentialCannotAccessControlPlane(t *testing.T) {
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(slog.Default(), store.NewMemory(), manager, internalToken, 12, testGatewayURL)
	token, _, err := manager.IssueGatewayTask(domain.LoginUser{ID: desktopUserID, OrgID: demoOrgID, Roles: []string{"owner"}})
	if err != nil {
		t.Fatal(err)
	}
	w := doJSON(t, router, http.MethodGet, "/v1/me", token, "", nil)
	var body errorBody
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || w.Code != http.StatusForbidden || body.Code != "GATEWAY_TASK_SCOPE" {
		t.Fatalf("worker credential was not rejected by control plane: %d %s", w.Code, w.Body.String())
	}
}
