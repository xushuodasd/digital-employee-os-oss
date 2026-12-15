package httpapi

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

func doInternal(t *testing.T, router http.Handler, path string, body any, token string) *httptest.ResponseRecorder {
	t.Helper()
	payload, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("marshal body: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("X-Internal-Token", token)
	}
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, req)
	return recorder
}

func TestBillingInternalAuth(t *testing.T) {
	router, _ := newTestRouter()
	body := map[string]any{
		"orgId": demoOrgID, "requestId": "req-auth", "model": "deos-fast", "amountMicros": 1000,
	}
	recorder := doInternal(t, router, "/internal/v1/billing/reserve", body, "")
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("missing token status = %d", recorder.Code)
	}
	recorder = doInternal(t, router, "/internal/v1/billing/reserve", body, "wrong-token")
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("wrong token status = %d", recorder.Code)
	}

	manager := auth.NewManager(testSecret, 15*time.Minute)
	disabled := NewRouter(slog.Default(), store.NewMemory(), manager, "", 12, testGatewayURL)
	recorder = doInternal(t, disabled, "/internal/v1/billing/reserve", body, internalToken)
	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("disabled status = %d, want 503", recorder.Code)
	}
}

func TestBillingInternalReserveSettleRelease(t *testing.T) {
	router, _ := newTestRouter()

	recorder := doInternal(t, router, "/internal/v1/billing/reserve", map[string]any{
		"orgId": demoOrgID, "requestId": "req-1", "model": "deos-fast", "amountMicros": 1000,
	}, internalToken)
	if recorder.Code != http.StatusOK {
		t.Fatalf("reserve status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var reservation domain.Reservation
	if err := json.Unmarshal(recorder.Body.Bytes(), &reservation); err != nil {
		t.Fatalf("decode reservation: %v", err)
	}
	if reservation.Status != "held" || reservation.ReservedMicros != 1000 ||
		bytes.Contains(recorder.Body.Bytes(), []byte(`"replayed"`)) {
		t.Fatalf("reservation = %+v", reservation)
	}

	replay := doInternal(t, router, "/internal/v1/billing/reserve", map[string]any{
		"orgId": demoOrgID, "requestId": "req-1", "model": "deos-fast", "amountMicros": 1000,
	}, internalToken)
	var replayReservation domain.Reservation
	if err := json.Unmarshal(replay.Body.Bytes(), &replayReservation); err != nil {
		t.Fatalf("decode replay: %v", err)
	}
	if replayReservation.ID != reservation.ID || !replayReservation.Replayed {
		t.Fatalf("idempotent reserve should identify replay of %s: %+v", reservation.ID, replayReservation)
	}

	recorder = doInternal(t, router, "/internal/v1/billing/settle", map[string]any{
		"orgId": demoOrgID, "requestId": "req-1", "actualMicros": 600,
		"promptTokens": 10, "completionTokens": 5,
	}, internalToken)
	if recorder.Code != http.StatusOK {
		t.Fatalf("settle status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var settled domain.Reservation
	if err := json.Unmarshal(recorder.Body.Bytes(), &settled); err != nil {
		t.Fatalf("decode settled: %v", err)
	}
	if settled.Status != "settled" || settled.SettledMicros != 600 ||
		bytes.Contains(recorder.Body.Bytes(), []byte(`"replayed"`)) {
		t.Fatalf("settled = %+v", settled)
	}

	recorder = doInternal(t, router, "/internal/v1/billing/release", map[string]any{
		"orgId": demoOrgID, "requestId": "req-1",
	}, internalToken)
	if recorder.Code != http.StatusConflict {
		t.Fatalf("release after settle status = %d, want 409", recorder.Code)
	}

	if recorder := doInternal(t, router, "/internal/v1/billing/reserve", map[string]any{
		"orgId": demoOrgID, "requestId": "req-2", "model": "deos-fast", "amountMicros": 5000,
	}, internalToken); recorder.Code != http.StatusOK {
		t.Fatalf("second reserve status = %d", recorder.Code)
	}
	for i := 0; i < 2; i++ {
		recorder = doInternal(t, router, "/internal/v1/billing/release", map[string]any{
			"orgId": demoOrgID, "requestId": "req-2",
		}, internalToken)
		if recorder.Code != http.StatusOK {
			t.Fatalf("release #%d status = %d, body = %s", i+1, recorder.Code, recorder.Body.String())
		}
	}
}

func TestBillingInternalInsufficientBalance(t *testing.T) {
	router, _ := newTestRouter()
	recorder := doInternal(t, router, "/internal/v1/billing/reserve", map[string]any{
		"orgId": demoOrgID, "requestId": "req-poor", "model": "deos-fast",
		"amountMicros": 100_000_001,
	}, internalToken)
	if recorder.Code != http.StatusPaymentRequired {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var body errorBody
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if body.Code != "INSUFFICIENT_BALANCE" {
		t.Fatalf("body = %+v", body)
	}
}

func TestBillingWalletLedgerAndTopUp(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")
	viewer := login(t, router, "viewer@deos.local", "viewer1234")

	recorder := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/billing/wallet", owner.Token, "", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("wallet status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var wallet domain.Wallet
	if err := json.Unmarshal(recorder.Body.Bytes(), &wallet); err != nil {
		t.Fatalf("decode wallet: %v", err)
	}
	if wallet.BalanceMicros != 100_000_000 || wallet.AvailableMicros != 100_000_000 {
		t.Fatalf("wallet = %+v", wallet)
	}

	if recorder := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/billing/wallet", viewer.Token, "", nil); recorder.Code != http.StatusOK {
		t.Fatalf("viewer wallet status = %d", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodGet, "/v1/orgs/"+otherOrgID+"/billing/wallet", owner.Token, "", nil); recorder.Code != http.StatusForbidden {
		t.Fatalf("cross-tenant wallet status = %d, want 403", recorder.Code)
	}

	topUpBody := map[string]any{"amountMicros": 50_000_000}
	if recorder := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/billing/topup", viewer.Token, "topup-viewer", topUpBody); recorder.Code != http.StatusForbidden {
		t.Fatalf("viewer topup status = %d, want 403", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/billing/topup", owner.Token, "", topUpBody); recorder.Code != http.StatusBadRequest {
		t.Fatalf("topup without idempotency key status = %d", recorder.Code)
	}

	recorder = doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/billing/topup", owner.Token, "topup-1", topUpBody)
	if recorder.Code != http.StatusOK {
		t.Fatalf("topup status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &wallet); err != nil {
		t.Fatalf("decode topup wallet: %v", err)
	}
	if wallet.BalanceMicros != 150_000_000 {
		t.Fatalf("wallet after topup = %+v", wallet)
	}

	replay := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/billing/topup", owner.Token, "topup-1", topUpBody)
	if replay.Code != http.StatusOK || replay.Header().Get("Idempotent-Replay") != "true" {
		t.Fatalf("replay status = %d header = %q", replay.Code, replay.Header().Get("Idempotent-Replay"))
	}
	var replayWallet domain.Wallet
	if err := json.Unmarshal(replay.Body.Bytes(), &replayWallet); err != nil {
		t.Fatalf("decode replay wallet: %v", err)
	}
	if replayWallet.BalanceMicros != 150_000_000 {
		t.Fatalf("idempotent topup doubled balance: %+v", replayWallet)
	}

	recorder = doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/billing/ledger?limit=10", owner.Token, "", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("ledger status = %d", recorder.Code)
	}
	var ledger struct {
		Items []domain.LedgerEntry `json:"items"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &ledger); err != nil {
		t.Fatalf("decode ledger: %v", err)
	}
	if len(ledger.Items) != 1 || ledger.Items[0].EntryType != "recharge" || ledger.Items[0].AmountMicros != 50_000_000 {
		t.Fatalf("ledger = %+v", ledger.Items)
	}
}

func TestBillingLowMarginAlert(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")

	if recorder := doInternal(t, router, "/internal/v1/billing/reserve", map[string]any{
		"orgId": demoOrgID, "requestId": "margin-req", "model": "deos-fast", "amountMicros": 1_000,
	}, internalToken); recorder.Code != http.StatusOK {
		t.Fatalf("reserve status = %d", recorder.Code)
	}
	if recorder := doInternal(t, router, "/internal/v1/billing/settle", map[string]any{
		"orgId": demoOrgID, "requestId": "margin-req", "actualMicros": 1_000,
		"promptTokens": 10, "completionTokens": 5,
		"upstream": "deepseek", "upstreamModel": "deepseek-chat",
		"upstreamCostMicros": 950, "upstreamCostKnown": true,
	}, internalToken); recorder.Code != http.StatusOK {
		t.Fatalf("settle status = %d", recorder.Code)
	}

	recorder := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/billing/summary", owner.Token, "", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("summary status = %d", recorder.Code)
	}
	var summary domain.BillingSummary
	if err := json.Unmarshal(recorder.Body.Bytes(), &summary); err != nil {
		t.Fatalf("decode summary: %v", err)
	}
	if summary.MarginPercent != 5 || len(summary.Alerts) != 1 || summary.Alerts[0].Code != "LOW_MARGIN" {
		t.Fatalf("summary margin/alerts = %+v", summary)
	}
}

func TestBillingReconciliationValidation(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")

	if recorder := doJSON(t, router, http.MethodGet,
		"/v1/orgs/"+demoOrgID+"/billing/reconciliation?from=2026-12-01&to=2026-11-01",
		owner.Token, "", nil); recorder.Code != http.StatusBadRequest {
		t.Fatalf("reversed period status = %d, want 400", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/billing/reconciliation/check", owner.Token, "", map[string]any{
			"from": "2026-01-01", "to": "2026-02-01", "tolerancePercent": 101,
		}); recorder.Code != http.StatusBadRequest {
		t.Fatalf("invalid tolerance status = %d, want 400", recorder.Code)
	}
}

func TestBillingBudgetsAndSummary(t *testing.T) {
	router, _ := newTestRouter()
	owner := login(t, router, "demo@deos.local", "demo1234")
	viewer := login(t, router, "viewer@deos.local", "viewer1234")

	recorder := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/billing/budgets", owner.Token, "", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("list budgets status = %d", recorder.Code)
	}
	var list struct {
		Items []domain.Budget `json:"items"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &list); err != nil {
		t.Fatalf("decode budgets: %v", err)
	}
	if len(list.Items) != 1 || list.Items[0].Scope != "tenant" || list.Items[0].LimitMicros != 50_000_000 {
		t.Fatalf("budgets = %+v", list.Items)
	}

	budgetBody := map[string]any{"scope": "tenant", "scopeId": "", "limitMicros": 10_000}
	if recorder := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/billing/budgets", viewer.Token, "", budgetBody); recorder.Code != http.StatusForbidden {
		t.Fatalf("viewer upsert status = %d, want 403", recorder.Code)
	}
	recorder = doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/billing/budgets", owner.Token, "", budgetBody)
	if recorder.Code != http.StatusOK {
		t.Fatalf("upsert budget status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var budget domain.Budget
	if err := json.Unmarshal(recorder.Body.Bytes(), &budget); err != nil {
		t.Fatalf("decode budget: %v", err)
	}

	if recorder := doInternal(t, router, "/internal/v1/billing/reserve", map[string]any{
		"orgId": demoOrgID, "requestId": "budget-req-1", "model": "deos-fast",
		"appId": "bid-radar", "agentId": "agent-1", "runId": "run-1", "amountMicros": 6_000,
	}, internalToken); recorder.Code != http.StatusOK {
		t.Fatalf("reserve status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	recorder = doInternal(t, router, "/internal/v1/billing/reserve", map[string]any{
		"orgId": demoOrgID, "requestId": "budget-req-2", "model": "deos-fast", "amountMicros": 5_000,
	}, internalToken)
	if recorder.Code != http.StatusPaymentRequired {
		t.Fatalf("over budget status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var errorPayload errorBody
	if err := json.Unmarshal(recorder.Body.Bytes(), &errorPayload); err != nil {
		t.Fatalf("decode budget error: %v", err)
	}
	if errorPayload.Code != "BUDGET_EXCEEDED" {
		t.Fatalf("budget error = %+v", errorPayload)
	}

	if recorder := doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/billing/budgets", owner.Token, "", map[string]any{
		"scope": "tenant", "limitMicros": 3_000,
	}); recorder.Code != http.StatusBadRequest {
		t.Fatalf("shrink below holds status = %d, want 400", recorder.Code)
	}

	if recorder := doInternal(t, router, "/internal/v1/billing/settle", map[string]any{
		"orgId": demoOrgID, "requestId": "budget-req-1", "actualMicros": 4_000,
		"promptTokens": 10, "completionTokens": 5,
		"upstream": "deepseek", "upstreamModel": "deepseek-chat", "upstreamRequestId": "up-1",
		"upstreamCostMicros": 1_000, "upstreamCostKnown": true,
	}, internalToken); recorder.Code != http.StatusOK {
		t.Fatalf("settle status = %d, body = %s", recorder.Code, recorder.Body.String())
	}

	recorder = doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/billing/summary?days=7", owner.Token, "", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("summary status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var summary domain.BillingSummary
	if err := json.Unmarshal(recorder.Body.Bytes(), &summary); err != nil {
		t.Fatalf("decode summary: %v", err)
	}
	if summary.Month.SpendMicros != 4_000 || summary.Month.Requests != 1 {
		t.Fatalf("summary month = %+v", summary.Month)
	}
	if len(summary.ByModel) != 1 || summary.ByModel[0].Key != "deos-fast" || summary.ByModel[0].SpendMicros != 4_000 {
		t.Fatalf("summary by model = %+v", summary.ByModel)
	}
	if len(summary.ByApp) != 1 || summary.ByApp[0].Key != "bid-radar" {
		t.Fatalf("summary by app = %+v", summary.ByApp)
	}
	if len(summary.ByAgent) != 1 || summary.ByAgent[0].Key != "agent-1" {
		t.Fatalf("summary by agent = %+v", summary.ByAgent)
	}
	if len(summary.ByRun) != 1 || summary.ByRun[0].Key != "run-1" {
		t.Fatalf("summary by run = %+v", summary.ByRun)
	}
	if len(summary.Daily) != 7 || summary.Daily[6].SpendMicros != 4_000 {
		t.Fatalf("summary daily = %+v", summary.Daily)
	}
	if len(summary.Budgets) != 1 || summary.Budgets[0].SpentMicros != 4_000 ||
		summary.Budgets[0].AvailableMicros != 6_000 {
		t.Fatalf("summary budgets = %+v", summary.Budgets)
	}
	if summary.CostedSpendMicros != 4_000 || summary.UpstreamCostMicros != 1_000 ||
		summary.MarginMicros != 3_000 || summary.MarginPercent != 75 {
		t.Fatalf("summary margin = %+v", summary)
	}

	recorder = doJSON(t, router, http.MethodGet,
		"/v1/orgs/"+demoOrgID+"/billing/reconciliation?from=2000-01-01&to=2100-01-01",
		owner.Token, "", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("reconciliation status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var report struct {
		Items []domain.UpstreamUsage `json:"items"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &report); err != nil {
		t.Fatalf("decode reconciliation: %v", err)
	}
	if len(report.Items) != 1 || report.Items[0].Upstream != "deepseek" ||
		report.Items[0].UpstreamModel != "deepseek-chat" ||
		report.Items[0].UpstreamCostMicros != 1_000 || report.Items[0].CustomerCostMicros != 4_000 {
		t.Fatalf("reconciliation items = %+v", report.Items)
	}

	recorder = doJSON(t, router, http.MethodPost,
		"/v1/orgs/"+demoOrgID+"/billing/reconciliation/check", owner.Token, "", map[string]any{
			"from": "2000-01-01", "to": "2100-01-01", "tolerancePercent": 1,
			"items": []map[string]any{{
				"upstream": "deepseek", "upstreamModel": "deepseek-chat", "requests": 1,
				"promptTokens": 10, "completionTokens": 5, "upstreamCostMicros": 1005,
			}},
		})
	if recorder.Code != http.StatusOK {
		t.Fatalf("reconciliation check status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var check domain.ReconciliationResult
	if err := json.Unmarshal(recorder.Body.Bytes(), &check); err != nil {
		t.Fatalf("decode check: %v", err)
	}
	if !check.Matched || check.DiffPercent != 0.5 || check.LocalCostMicros != 1_000 ||
		check.ProviderCostMicros != 1_005 {
		t.Fatalf("check = %+v", check)
	}

	if recorder := doJSON(t, router, http.MethodGet, "/v1/orgs/"+demoOrgID+"/billing/summary?days=0", owner.Token, "", nil); recorder.Code != http.StatusBadRequest {
		t.Fatalf("invalid days status = %d, want 400", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodDelete, "/v1/orgs/"+demoOrgID+"/billing/budgets/"+budget.ID, viewer.Token, "", nil); recorder.Code != http.StatusForbidden {
		t.Fatalf("viewer delete status = %d, want 403", recorder.Code)
	}
	if recorder := doJSON(t, router, http.MethodDelete, "/v1/orgs/"+demoOrgID+"/billing/budgets/"+budget.ID, owner.Token, "", nil); recorder.Code != http.StatusNoContent {
		t.Fatalf("delete budget status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
}

func newTopUpModeRouter(mode string, operators []string) http.Handler {
	manager := auth.NewManager(testSecret, 15*time.Minute)
	return NewRouter(slog.Default(), store.NewMemory(), manager, internalToken, 12, testGatewayURL,
		WithBillingTopUp(mode, operators))
}

func topUpCall(t *testing.T, router http.Handler, token, key string) *httptest.ResponseRecorder {
	t.Helper()
	return doJSON(t, router, http.MethodPost, "/v1/orgs/"+demoOrgID+"/billing/topup", token, key,
		map[string]any{"amountMicros": 1_000_000})
}

func assertErrorCode(t *testing.T, recorder *httptest.ResponseRecorder, want string) {
	t.Helper()
	var body errorBody
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode error body: %v; body = %s", err, recorder.Body.String())
	}
	if body.Code != want {
		t.Fatalf("error code = %q, want %q; body = %s", body.Code, want, recorder.Body.String())
	}
}

func TestBillingTopUpModeGate(t *testing.T) {
	t.Run("default mode denies owners without an allowlist", func(t *testing.T) {
		manager := auth.NewManager(testSecret, 15*time.Minute)
		router := NewRouter(slog.Default(), store.NewMemory(), manager, internalToken, 12, testGatewayURL)
		owner := login(t, router, "demo@deos.local", "demo1234")
		recorder := topUpCall(t, router, owner.Token, "topup-default")
		if recorder.Code != http.StatusForbidden {
			t.Fatalf("topup status = %d, want 403; body = %s", recorder.Code, recorder.Body.String())
		}
		assertErrorCode(t, recorder, "TOPUP_FORBIDDEN")
	})

	t.Run("operators with an empty allowlist deny everyone", func(t *testing.T) {
		router := newTopUpModeRouter("operators", nil)
		owner := login(t, router, "demo@deos.local", "demo1234")
		recorder := topUpCall(t, router, owner.Token, "topup-empty")
		if recorder.Code != http.StatusForbidden {
			t.Fatalf("topup status = %d, want 403; body = %s", recorder.Code, recorder.Body.String())
		}
		assertErrorCode(t, recorder, "TOPUP_FORBIDDEN")
	})

	t.Run("operators allow a listed user", func(t *testing.T) {
		router := newTopUpModeRouter("operators", []string{ownerID})
		owner := login(t, router, "demo@deos.local", "demo1234")
		recorder := topUpCall(t, router, owner.Token, "topup-operator")
		if recorder.Code != http.StatusOK {
			t.Fatalf("topup status = %d, want 200; body = %s", recorder.Code, recorder.Body.String())
		}
	})

	t.Run("operators deny an unlisted user", func(t *testing.T) {
		router := newTopUpModeRouter("operators", []string{viewerID})
		owner := login(t, router, "demo@deos.local", "demo1234")
		recorder := topUpCall(t, router, owner.Token, "topup-unlisted")
		if recorder.Code != http.StatusForbidden {
			t.Fatalf("topup status = %d, want 403; body = %s", recorder.Code, recorder.Body.String())
		}
		assertErrorCode(t, recorder, "TOPUP_FORBIDDEN")
	})

	t.Run("disabled denies every user", func(t *testing.T) {
		router := newTopUpModeRouter("disabled", []string{ownerID})
		owner := login(t, router, "demo@deos.local", "demo1234")
		recorder := topUpCall(t, router, owner.Token, "topup-disabled")
		if recorder.Code != http.StatusForbidden {
			t.Fatalf("topup status = %d, want 403; body = %s", recorder.Code, recorder.Body.String())
		}
		assertErrorCode(t, recorder, "TOPUP_DISABLED")
	})

	t.Run("unknown mode fails closed", func(t *testing.T) {
		router := newTopUpModeRouter("everyone", []string{ownerID})
		owner := login(t, router, "demo@deos.local", "demo1234")
		recorder := topUpCall(t, router, owner.Token, "topup-unknown")
		if recorder.Code != http.StatusForbidden {
			t.Fatalf("topup status = %d, want 403; body = %s", recorder.Code, recorder.Body.String())
		}
		assertErrorCode(t, recorder, "TOPUP_FORBIDDEN")
	})

	t.Run("tenant admins mode still requires billing write", func(t *testing.T) {
		router := newTopUpModeRouter("tenant_admins", nil)
		viewer := login(t, router, "viewer@deos.local", "viewer1234")
		recorder := topUpCall(t, router, viewer.Token, "topup-viewer")
		if recorder.Code != http.StatusForbidden {
			t.Fatalf("viewer topup status = %d, want 403; body = %s", recorder.Code, recorder.Body.String())
		}
		assertErrorCode(t, recorder, "FORBIDDEN")
	})
}
