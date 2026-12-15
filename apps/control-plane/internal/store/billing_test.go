package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func TestMemoryBillingReserveSettleRelease(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	initial, err := st.GetWallet(ctx, testOrgID)
	if err != nil {
		t.Fatalf("GetWallet: %v", err)
	}
	if initial.BalanceMicros != 100_000_000 || initial.ReservedMicros != 0 {
		t.Fatalf("initial wallet = %+v", initial)
	}

	reservation, err := st.Reserve(ctx, domain.ReservationInput{
		OrgID: testOrgID, RequestID: "req-1", Model: "deos-fast", AmountMicros: 1000,
	})
	if err != nil {
		t.Fatalf("Reserve: %v", err)
	}
	if reservation.Status != "held" || reservation.ReservedMicros != 1000 {
		t.Fatalf("reservation = %+v", reservation)
	}

	wallet, _ := st.GetWallet(ctx, testOrgID)
	if wallet.BalanceMicros != initial.BalanceMicros || wallet.ReservedMicros != 1000 ||
		wallet.AvailableMicros != initial.BalanceMicros-1000 {
		t.Fatalf("wallet after reserve = %+v", wallet)
	}

	replay, err := st.Reserve(ctx, domain.ReservationInput{
		OrgID: testOrgID, RequestID: "req-1", Model: "deos-fast", AmountMicros: 1000,
	})
	if err != nil || replay.ID != reservation.ID {
		t.Fatalf("idempotent reserve = %+v err=%v", replay, err)
	}
	if _, err := st.Reserve(ctx, domain.ReservationInput{
		OrgID: testOrgID, RequestID: "req-1", Model: "deos-fast", AmountMicros: 2000,
	}); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("expected idempotency conflict, got %v", err)
	}

	settled, err := st.Settle(ctx, domain.SettlementInput{
		OrgID: testOrgID, RequestID: "req-1", ActualMicros: 600, PromptTokens: 10, CompletionTokens: 5,
	})
	if err != nil {
		t.Fatalf("Settle: %v", err)
	}
	if settled.Status != "settled" || settled.SettledMicros != 600 {
		t.Fatalf("settled = %+v", settled)
	}
	wallet, _ = st.GetWallet(ctx, testOrgID)
	if wallet.BalanceMicros != initial.BalanceMicros-600 || wallet.ReservedMicros != 0 {
		t.Fatalf("wallet after settle = %+v", wallet)
	}

	if _, err := st.Settle(ctx, domain.SettlementInput{
		OrgID: testOrgID, RequestID: "req-1", ActualMicros: 600,
	}); err != nil {
		t.Fatalf("idempotent settle: %v", err)
	}
	wallet, _ = st.GetWallet(ctx, testOrgID)
	if wallet.BalanceMicros != initial.BalanceMicros-600 {
		t.Fatalf("idempotent settle changed balance: %+v", wallet)
	}
	if _, err := st.Release(ctx, testOrgID, "req-1"); !errors.Is(err, ErrConflict) {
		t.Fatalf("release after settle err = %v, want conflict", err)
	}

	if _, err := st.Reserve(ctx, domain.ReservationInput{
		OrgID: testOrgID, RequestID: "req-2", Model: "deos-fast", AmountMicros: 5000,
	}); err != nil {
		t.Fatalf("Reserve req-2: %v", err)
	}
	released, err := st.Release(ctx, testOrgID, "req-2")
	if err != nil || released.Status != "released" {
		t.Fatalf("Release = %+v err=%v", released, err)
	}
	if _, err := st.Release(ctx, testOrgID, "req-2"); err != nil {
		t.Fatalf("idempotent release: %v", err)
	}
	wallet, _ = st.GetWallet(ctx, testOrgID)
	if wallet.ReservedMicros != 0 || wallet.BalanceMicros != initial.BalanceMicros-600 {
		t.Fatalf("wallet after release = %+v", wallet)
	}

	if _, err := st.Reserve(ctx, domain.ReservationInput{
		OrgID: testOrgID, RequestID: "req-3", Model: "deos-fast",
		AmountMicros: wallet.AvailableMicros + 1,
	}); !errors.Is(err, ErrInsufficientBalance) {
		t.Fatalf("expected insufficient balance, got %v", err)
	}
	wallet, _ = st.GetWallet(ctx, testOrgID)
	if wallet.ReservedMicros != 0 || wallet.BalanceMicros < 0 {
		t.Fatalf("failed reserve mutated wallet: %+v", wallet)
	}

	entries, err := st.ListLedger(ctx, testOrgID, 50, 0)
	if err != nil {
		t.Fatalf("ListLedger: %v", err)
	}
	charges := 0
	for _, entry := range entries {
		if entry.EntryType == "charge" {
			charges++
		}
	}
	if charges != 1 {
		t.Fatalf("charge entries = %d, want 1 (settle is idempotent)", charges)
	}
}

func TestMemoryBillingTopUp(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	before, _ := st.GetWallet(ctx, testOrgID)
	wallet, replayed, err := st.TopUp(ctx, testOrgID, testUserID, "trace-topup", "topup-1", "hash-1", 5_000_000)
	if err != nil {
		t.Fatalf("TopUp: %v", err)
	}
	if replayed || wallet.BalanceMicros != before.BalanceMicros+5_000_000 {
		t.Fatalf("wallet = %+v replayed=%v", wallet, replayed)
	}

	replay, replayed, err := st.TopUp(ctx, testOrgID, testUserID, "trace-topup", "topup-1", "hash-1", 5_000_000)
	if err != nil || !replayed || replay.BalanceMicros != wallet.BalanceMicros {
		t.Fatalf("idempotent topup = %+v replayed=%v err=%v", replay, replayed, err)
	}
	if _, _, err := st.TopUp(ctx, testOrgID, testUserID, "trace-topup", "topup-1", "hash-2", 5_000_000); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("expected idempotency conflict, got %v", err)
	}

	entries, err := st.ListLedger(ctx, testOrgID, 50, 0)
	if err != nil {
		t.Fatalf("ListLedger: %v", err)
	}
	recharges := 0
	for _, entry := range entries {
		if entry.EntryType == "recharge" {
			recharges++
		}
	}
	if recharges != 1 {
		t.Fatalf("recharge entries = %d, want 1", recharges)
	}
}

func TestMemoryBudgetsEnforceAndCrud(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	budget, err := st.UpsertBudget(ctx, testOrgID, testUserID, "trace-budget", domain.BudgetInput{
		Scope: "tenant", LimitMicros: 10_000,
	})
	if err != nil {
		t.Fatalf("upsert tenant budget: %v", err)
	}
	if budget.SpentMicros != 0 || budget.AvailableMicros != 10_000 {
		t.Fatalf("budget = %+v", budget)
	}

	if _, err := st.Reserve(ctx, domain.ReservationInput{
		OrgID: testOrgID, RequestID: "budget-a", Model: "deos-fast",
		AppID: "bid-radar", AgentID: "agent-1", RunID: "run-1", AmountMicros: 6_000,
	}); err != nil {
		t.Fatalf("first reserve: %v", err)
	}
	if _, err := st.Reserve(ctx, domain.ReservationInput{
		OrgID: testOrgID, RequestID: "budget-b", Model: "deos-fast", AmountMicros: 5_000,
	}); !errors.Is(err, ErrBudgetExceeded) {
		t.Fatalf("expected budget exceeded, got %v", err)
	}
	wallet, _ := st.GetWallet(ctx, testOrgID)
	if wallet.ReservedMicros != 6_000 {
		t.Fatalf("wallet reserved = %d, want 6000", wallet.ReservedMicros)
	}

	if _, err := st.Settle(ctx, domain.SettlementInput{
		OrgID: testOrgID, RequestID: "budget-a", ActualMicros: 4_000,
		PromptTokens: 10, CompletionTokens: 5,
	}); err != nil {
		t.Fatalf("settle: %v", err)
	}
	if _, err := st.Reserve(ctx, domain.ReservationInput{
		OrgID: testOrgID, RequestID: "budget-b", Model: "deos-fast", AmountMicros: 5_000,
	}); err != nil {
		t.Fatalf("reserve after settle: %v", err)
	}
	if _, err := st.Reserve(ctx, domain.ReservationInput{
		OrgID: testOrgID, RequestID: "budget-c", Model: "deos-fast", AmountMicros: 1_001,
	}); !errors.Is(err, ErrBudgetExceeded) {
		t.Fatalf("expected budget exceeded for 1001, got %v", err)
	}
	if _, err := st.Release(ctx, testOrgID, "budget-b"); err != nil {
		t.Fatalf("release: %v", err)
	}
	if _, err := st.UpsertBudget(ctx, testOrgID, testUserID, "trace-budget", domain.BudgetInput{
		Scope: "tenant", LimitMicros: 5_000,
	}); err != nil {
		t.Fatalf("shrink budget to 5000: %v", err)
	}
	if _, err := st.UpsertBudget(ctx, testOrgID, testUserID, "trace-budget", domain.BudgetInput{
		Scope: "tenant", LimitMicros: 3_000,
	}); !errors.Is(err, ErrValidation) {
		t.Fatalf("expected validation error shrinking below spend, got %v", err)
	}

	if _, err := st.UpsertBudget(ctx, testOrgID, testUserID, "trace-budget", domain.BudgetInput{
		Scope: "tenant", LimitMicros: 20_000,
	}); err != nil {
		t.Fatalf("raise tenant budget: %v", err)
	}
	if _, err := st.UpsertBudget(ctx, testOrgID, testUserID, "trace-budget", domain.BudgetInput{
		Scope: "model", ScopeID: "deos-fast", LimitMicros: 6_000,
	}); err != nil {
		t.Fatalf("upsert model budget: %v", err)
	}
	if _, err := st.Reserve(ctx, domain.ReservationInput{
		OrgID: testOrgID, RequestID: "model-a", Model: "deos-fast", AmountMicros: 1_500,
	}); err != nil {
		t.Fatalf("model reserve: %v", err)
	}
	if _, err := st.Reserve(ctx, domain.ReservationInput{
		OrgID: testOrgID, RequestID: "model-b", Model: "deos-fast", AmountMicros: 600,
	}); !errors.Is(err, ErrBudgetExceeded) {
		t.Fatalf("expected model budget exceeded, got %v", err)
	}
	if err := st.DeleteBudget(ctx, testOrgID, budget.ID, testUserID, "trace-budget"); !errors.Is(err, ErrConflict) {
		t.Fatalf("delete budget with active holds = %v, want conflict", err)
	}
	if _, err := st.Release(ctx, testOrgID, "model-a"); err != nil {
		t.Fatalf("release model hold: %v", err)
	}

	budgets, err := st.ListBudgets(ctx, testOrgID)
	if err != nil {
		t.Fatalf("list budgets: %v", err)
	}
	if len(budgets) != 2 {
		t.Fatalf("budgets = %+v", budgets)
	}

	summary, err := st.BillingSummary(ctx, testOrgID, 7)
	if err != nil {
		t.Fatalf("summary: %v", err)
	}
	if summary.Month.SpendMicros != 4_000 || summary.Month.Requests != 1 {
		t.Fatalf("month totals = %+v", summary.Month)
	}
	if len(summary.ByModel) != 1 || summary.ByModel[0].Key != "deos-fast" ||
		summary.ByModel[0].SpendMicros != 4_000 {
		t.Fatalf("by model = %+v", summary.ByModel)
	}
	if len(summary.ByApp) != 1 || summary.ByApp[0].Key != "bid-radar" {
		t.Fatalf("by app = %+v", summary.ByApp)
	}
	if len(summary.ByAgent) != 1 || summary.ByAgent[0].Key != "agent-1" {
		t.Fatalf("by agent = %+v", summary.ByAgent)
	}
	if len(summary.ByRun) != 1 || summary.ByRun[0].Key != "run-1" {
		t.Fatalf("by run = %+v", summary.ByRun)
	}
	if len(summary.Daily) != 7 || summary.Daily[6].SpendMicros != 4_000 {
		t.Fatalf("daily = %+v", summary.Daily)
	}
}

func TestMemoryMarginAndReconciliation(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	if _, err := st.Reserve(ctx, domain.ReservationInput{
		OrgID: testOrgID, RequestID: "margin-1", Model: "deos-fast", AmountMicros: 1_000,
	}); err != nil {
		t.Fatalf("reserve: %v", err)
	}
	if _, err := st.Settle(ctx, domain.SettlementInput{
		OrgID: testOrgID, RequestID: "margin-1", ActualMicros: 600,
		PromptTokens: 100, CompletionTokens: 50,
		Upstream: "deepseek", UpstreamModel: "deepseek-chat", UpstreamRequestID: "up-1",
		UpstreamCostMicros: 300, UpstreamCostKnown: true,
	}); err != nil {
		t.Fatalf("settle: %v", err)
	}

	summary, err := st.BillingSummary(ctx, testOrgID, 7)
	if err != nil {
		t.Fatalf("summary: %v", err)
	}
	if summary.CostedSpendMicros != 600 || summary.UpstreamCostMicros != 300 ||
		summary.MarginMicros != 300 || summary.MarginPercent != 50 {
		t.Fatalf("margin summary = %+v", summary)
	}

	usage, err := st.UpstreamUsage(
		ctx, testOrgID, time.Now().UTC().Add(-time.Hour), time.Now().UTC().Add(time.Hour), true,
	)
	if err != nil {
		t.Fatalf("upstream usage: %v", err)
	}
	if len(usage) != 1 || usage[0].Upstream != "deepseek" ||
		usage[0].UpstreamModel != "deepseek-chat" || usage[0].Requests != 1 ||
		usage[0].UpstreamCostMicros != 300 || usage[0].CustomerCostMicros != 600 {
		t.Fatalf("usage = %+v", usage)
	}

	if alerts := domain.BillingAlerts(summary, 60); len(alerts) != 1 || alerts[0].Code != "LOW_MARGIN" {
		t.Fatalf("alerts at 60%% = %+v", alerts)
	}
	if alerts := domain.BillingAlerts(summary, 40); len(alerts) != 0 {
		t.Fatalf("alerts at 40%% = %+v", alerts)
	}
}

func TestMemoryBillingSummaryDailyTokens(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	if _, err := st.Reserve(ctx, domain.ReservationInput{
		OrgID: testOrgID, RequestID: "daily-tokens", Model: "deos-fast", AmountMicros: 1_000,
	}); err != nil {
		t.Fatalf("reserve: %v", err)
	}
	if _, err := st.Settle(ctx, domain.SettlementInput{
		OrgID: testOrgID, RequestID: "daily-tokens", ActualMicros: 600,
		PromptTokens: 120, CompletionTokens: 80,
	}); err != nil {
		t.Fatalf("settle: %v", err)
	}

	summary, err := st.BillingSummary(ctx, testOrgID, 7)
	if err != nil {
		t.Fatalf("summary: %v", err)
	}
	last := summary.Daily[len(summary.Daily)-1]
	if last.PromptTokens != 120 || last.CompletionTokens != 80 {
		t.Fatalf("daily tokens = %+v", last)
	}
	if len(summary.ByModel) != 1 ||
		summary.ByModel[0].PromptTokens != 120 || summary.ByModel[0].CompletionTokens != 80 {
		t.Fatalf("model tokens = %+v", summary.ByModel)
	}
}

func TestMemoryBillingSummaryBreakdownsFollowDaysWindow(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	if _, err := st.Reserve(ctx, domain.ReservationInput{
		OrgID: testOrgID, RequestID: "windowed", Model: "deos-fast", AmountMicros: 1_000,
	}); err != nil {
		t.Fatalf("reserve: %v", err)
	}
	if _, err := st.Settle(ctx, domain.SettlementInput{
		OrgID: testOrgID, RequestID: "windowed", ActualMicros: 600,
		PromptTokens: 10, CompletionTokens: 5,
	}); err != nil {
		t.Fatalf("settle: %v", err)
	}

	st.mu.Lock()
	for i := range st.billingLedger {
		st.billingLedger[i].CreatedAt = time.Now().UTC().Add(-10 * 24 * time.Hour)
	}
	st.mu.Unlock()

	seven, err := st.BillingSummary(ctx, testOrgID, 7)
	if err != nil {
		t.Fatalf("summary 7: %v", err)
	}
	if len(seven.ByModel) != 0 {
		t.Fatalf("7-day by model = %+v", seven.ByModel)
	}
	for _, day := range seven.Daily {
		if day.Requests != 0 {
			t.Fatalf("7-day daily = %+v", seven.Daily)
		}
	}

	thirty, err := st.BillingSummary(ctx, testOrgID, 30)
	if err != nil {
		t.Fatalf("summary 30: %v", err)
	}
	if len(thirty.ByModel) != 1 || thirty.ByModel[0].Key != "deos-fast" {
		t.Fatalf("30-day by model = %+v", thirty.ByModel)
	}
	var requests int64
	for _, day := range thirty.Daily {
		requests += day.Requests
	}
	if requests != 1 {
		t.Fatalf("30-day daily requests = %d", requests)
	}
}
