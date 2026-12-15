package store

import (
	"context"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

type memoryBillingIdempotency struct {
	requestHash string
	wallet      domain.Wallet
}

type memoryBudgetHold struct {
	budget *domain.Budget
	amount int64
}

func (m *Memory) seedWallet(orgID string, balanceMicros int64) {
	m.wallets[orgID] = &domain.Wallet{
		OrgID:         orgID,
		Currency:      "CNY",
		BalanceMicros: balanceMicros,
		UpdatedAt:     time.Now().UTC(),
	}
}

func (m *Memory) seedBudget(orgID, scope, scopeID string, limitMicros int64) {
	now := time.Now().UTC()
	budget := &domain.Budget{
		ID:          uuid.NewString(),
		OrgID:       orgID,
		Scope:       scope,
		ScopeID:     scopeID,
		Period:      "monthly",
		Currency:    "CNY",
		LimitMicros: limitMicros,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	m.budgets[budgetKey(orgID, scope, scopeID)] = budget
	m.budgetsByID[budget.ID] = budget
}

func budgetKey(orgID, scope, scopeID string) string {
	return orgID + "|" + scope + "|" + scopeID
}

func (m *Memory) walletLocked(orgID string) *domain.Wallet {
	wallet, ok := m.wallets[orgID]
	if !ok {
		wallet = &domain.Wallet{
			OrgID:     orgID,
			Currency:  "CNY",
			UpdatedAt: time.Now().UTC(),
		}
		m.wallets[orgID] = wallet
	}
	return wallet
}

func walletSnapshot(wallet *domain.Wallet) domain.Wallet {
	copy := *wallet
	copy.AvailableMicros = copy.BalanceMicros - copy.ReservedMicros
	return copy
}

func (m *Memory) appendLedgerLocked(entry domain.LedgerEntry, wallet *domain.Wallet) {
	m.nextLedgerID++
	entry.ID = m.nextLedgerID
	entry.BalanceAfterMicros = wallet.BalanceMicros
	entry.ReservedAfterMicros = wallet.ReservedMicros
	entry.Currency = wallet.Currency
	entry.CreatedAt = time.Now().UTC()
	m.billingLedger = append(m.billingLedger, entry)
}

func monthStartUTC() time.Time {
	now := time.Now().UTC()
	return time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
}

func dayStartUTC() time.Time {
	now := time.Now().UTC()
	return time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
}

func (m *Memory) budgetSpentLocked(orgID, scope, scopeID string) int64 {
	start := monthStartUTC()
	var spent int64
	for _, entry := range m.billingLedger {
		if entry.OrgID != orgID || entry.EntryType != "charge" || entry.CreatedAt.Before(start) {
			continue
		}
		switch scope {
		case "tenant":
			spent -= entry.AmountMicros
		case "model":
			if entry.Model == scopeID {
				spent -= entry.AmountMicros
			}
		case "app":
			if entry.AppID == scopeID {
				spent -= entry.AmountMicros
			}
		}
	}
	return spent
}

func (m *Memory) holdBudgetsLocked(orgID, requestID, model, appID string, amountMicros int64) error {
	if amountMicros <= 0 {
		return nil
	}
	scopes := []struct{ scope, scopeID string }{
		{"tenant", ""},
		{"model", model},
		{"app", appID},
	}
	for _, scope := range scopes {
		if scope.scope != "tenant" && scope.scopeID == "" {
			continue
		}
		budget, ok := m.budgets[budgetKey(orgID, scope.scope, scope.scopeID)]
		if !ok {
			continue
		}
		spent := m.budgetSpentLocked(orgID, scope.scope, scope.scopeID)
		if spent+budget.ReservedMicros+amountMicros > budget.LimitMicros {
			return fmt.Errorf("%w: %s budget %q", ErrBudgetExceeded, scope.scope, scope.scopeID)
		}
		budget.ReservedMicros += amountMicros
		budget.UpdatedAt = time.Now().UTC()
		m.budgetHolds[orgID+"|"+requestID] = append(
			m.budgetHolds[orgID+"|"+requestID],
			memoryBudgetHold{budget: budget, amount: amountMicros},
		)
	}
	return nil
}

func (m *Memory) releaseBudgetHoldsLocked(orgID, requestID string) error {
	key := orgID + "|" + requestID
	holds := m.budgetHolds[key]
	for _, hold := range holds {
		if hold.budget.ReservedMicros < hold.amount {
			return fmt.Errorf("%w: budget hold mismatch", ErrConflict)
		}
		hold.budget.ReservedMicros -= hold.amount
		hold.budget.UpdatedAt = time.Now().UTC()
	}
	delete(m.budgetHolds, key)
	return nil
}

func (m *Memory) listBudgetsLocked(orgID string) []domain.Budget {
	budgets := make([]domain.Budget, 0, len(m.budgets))
	for _, budget := range m.budgets {
		if budget.OrgID != orgID {
			continue
		}
		copy := *budget
		copy.SpentMicros = m.budgetSpentLocked(orgID, budget.Scope, budget.ScopeID)
		copy.AvailableMicros = copy.LimitMicros - copy.SpentMicros - copy.ReservedMicros
		budgets = append(budgets, copy)
	}
	sort.Slice(budgets, func(i, j int) bool {
		order := func(scope string) int {
			switch scope {
			case "tenant":
				return 0
			case "app":
				return 1
			default:
				return 2
			}
		}
		if order(budgets[i].Scope) != order(budgets[j].Scope) {
			return order(budgets[i].Scope) < order(budgets[j].Scope)
		}
		return budgets[i].ScopeID < budgets[j].ScopeID
	})
	return budgets
}

func (m *Memory) GetWallet(_ context.Context, orgID string) (domain.Wallet, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	wallet, ok := m.wallets[orgID]
	if !ok {
		return domain.Wallet{}, ErrNotFound
	}
	return walletSnapshot(wallet), nil
}

func (m *Memory) ListLedger(_ context.Context, orgID string, limit, offset int) ([]domain.LedgerEntry, error) {
	limit, offset, err := normalizeLedgerPage(limit, offset)
	if err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()

	entries := make([]domain.LedgerEntry, 0, limit)
	seen := 0
	for i := len(m.billingLedger) - 1; i >= 0; i-- {
		entry := m.billingLedger[i]
		if entry.OrgID != orgID {
			continue
		}
		if seen < offset {
			seen++
			continue
		}
		if len(entries) < limit {
			entries = append(entries, entry)
		}
		seen++
	}
	return entries, nil
}

func (m *Memory) TopUp(
	_ context.Context,
	orgID, actorID, traceID, idempotencyKey, requestHash string,
	amountMicros int64,
) (domain.Wallet, bool, error) {
	if strings.TrimSpace(idempotencyKey) == "" {
		return domain.Wallet{}, false, fmt.Errorf("%w: idempotency key is required", ErrValidation)
	}
	if amountMicros <= 0 || amountMicros > maxTopUpMicros {
		return domain.Wallet{}, false, fmt.Errorf("%w: amountMicros must be between 1 and %d", ErrValidation, maxTopUpMicros)
	}
	if requestHash == "" {
		requestHash = "-"
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	key := orgID + "|" + actorID + "|" + idempotencyKey
	if existing, ok := m.billingIdempotency[key]; ok {
		if existing.requestHash != requestHash {
			return domain.Wallet{}, false, ErrIdempotencyConflict
		}
		return existing.wallet, true, nil
	}

	wallet := m.walletLocked(orgID)
	wallet.BalanceMicros += amountMicros
	wallet.UpdatedAt = time.Now().UTC()
	snapshot := walletSnapshot(wallet)
	m.appendLedgerLocked(domain.LedgerEntry{
		OrgID: orgID, RequestID: idempotencyKey, EntryType: "recharge",
		AmountMicros: amountMicros,
	}, wallet)

	m.nextAuditID++
	m.audit = append(m.audit, domain.AuditEntry{
		ID:           m.nextAuditID,
		OrgID:        orgID,
		ActorID:      actorID,
		Action:       "billing.topup",
		ResourceType: "wallet",
		ResourceID:   orgID,
		PayloadHash:  requestHash,
		TraceID:      traceID,
		CreatedAt:    time.Now().UTC(),
	})
	m.billingIdempotency[key] = memoryBillingIdempotency{requestHash: requestHash, wallet: snapshot}
	return snapshot, false, nil
}

func (m *Memory) Reserve(_ context.Context, input domain.ReservationInput) (domain.Reservation, error) {
	if err := validateReservationInput(input); err != nil {
		return domain.Reservation{}, err
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	wallet := m.walletLocked(input.OrgID)
	currency := input.Currency
	if currency == "" {
		currency = wallet.Currency
	}
	if currency != wallet.Currency {
		return domain.Reservation{}, fmt.Errorf("%w: currency mismatch", ErrValidation)
	}

	key := input.OrgID + "|" + input.RequestID
	if existing, ok := m.reservations[key]; ok {
		if existing.Model != input.Model || existing.Currency != currency || existing.ReservedMicros != input.AmountMicros {
			return domain.Reservation{}, ErrIdempotencyConflict
		}
		replay := *existing
		replay.Replayed = true
		return replay, nil
	}
	if wallet.BalanceMicros-wallet.ReservedMicros < input.AmountMicros {
		return domain.Reservation{}, fmt.Errorf("%w: available %d, required %d",
			ErrInsufficientBalance, wallet.BalanceMicros-wallet.ReservedMicros, input.AmountMicros)
	}

	wallet.ReservedMicros += input.AmountMicros
	wallet.UpdatedAt = time.Now().UTC()
	if err := m.holdBudgetsLocked(
		input.OrgID, input.RequestID, input.Model, input.AppID, input.AmountMicros,
	); err != nil {
		wallet.ReservedMicros -= input.AmountMicros
		_ = m.releaseBudgetHoldsLocked(input.OrgID, input.RequestID)
		return domain.Reservation{}, err
	}

	now := time.Now().UTC()
	reservation := domain.Reservation{
		ID:             uuid.NewString(),
		OrgID:          input.OrgID,
		RequestID:      input.RequestID,
		Model:          input.Model,
		AppID:          input.AppID,
		AgentID:        input.AgentID,
		RunID:          input.RunID,
		Currency:       currency,
		ReservedMicros: input.AmountMicros,
		Status:         "held",
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	m.reservations[key] = &reservation
	m.appendLedgerLocked(domain.LedgerEntry{
		OrgID: input.OrgID, RequestID: input.RequestID, EntryType: "reserve",
		Model: input.Model, AppID: input.AppID, AgentID: input.AgentID, RunID: input.RunID,
	}, wallet)
	return reservation, nil
}

func (m *Memory) Settle(_ context.Context, input domain.SettlementInput) (domain.Reservation, error) {
	if input.ActualMicros < 0 {
		return domain.Reservation{}, fmt.Errorf("%w: actualMicros must be >= 0", ErrValidation)
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	key := input.OrgID + "|" + input.RequestID
	reservation, ok := m.reservations[key]
	if !ok {
		return domain.Reservation{}, ErrNotFound
	}
	if reservation.Status == "settled" {
		return *reservation, nil
	}
	if reservation.Status == "released" {
		return domain.Reservation{}, fmt.Errorf("%w: reservation already released", ErrConflict)
	}

	wallet := m.walletLocked(input.OrgID)
	if wallet.BalanceMicros < input.ActualMicros || wallet.ReservedMicros < reservation.ReservedMicros {
		return domain.Reservation{}, fmt.Errorf("%w: cannot settle %d micros", ErrInsufficientBalance, input.ActualMicros)
	}
	wallet.BalanceMicros -= input.ActualMicros
	wallet.ReservedMicros -= reservation.ReservedMicros
	wallet.UpdatedAt = time.Now().UTC()

	reservation.Status = "settled"
	reservation.SettledMicros = input.ActualMicros
	reservation.UpdatedAt = time.Now().UTC()
	m.appendLedgerLocked(domain.LedgerEntry{
		OrgID: input.OrgID, RequestID: input.RequestID, EntryType: "charge",
		AmountMicros: -input.ActualMicros, Model: reservation.Model,
		AppID: reservation.AppID, AgentID: reservation.AgentID, RunID: reservation.RunID,
		Upstream: input.Upstream, UpstreamModel: input.UpstreamModel,
		UpstreamRequestID:  input.UpstreamRequestID,
		UpstreamCostMicros: input.UpstreamCostMicros,
		UpstreamCostKnown:  input.UpstreamCostKnown,
		PromptTokens:       input.PromptTokens, CompletionTokens: input.CompletionTokens,
		QiyaoSettlement: input.QiyaoSettlement,
	}, wallet)
	if err := m.releaseBudgetHoldsLocked(input.OrgID, input.RequestID); err != nil {
		return domain.Reservation{}, err
	}
	return *reservation, nil
}

func (m *Memory) Release(_ context.Context, orgID, requestID string) (domain.Reservation, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	key := orgID + "|" + requestID
	reservation, ok := m.reservations[key]
	if !ok {
		return domain.Reservation{}, ErrNotFound
	}
	if reservation.Status == "released" {
		return *reservation, nil
	}
	if reservation.Status == "settled" {
		return domain.Reservation{}, fmt.Errorf("%w: reservation already settled", ErrConflict)
	}

	wallet := m.walletLocked(orgID)
	wallet.ReservedMicros -= reservation.ReservedMicros
	if wallet.ReservedMicros < 0 {
		wallet.ReservedMicros = 0
	}
	wallet.UpdatedAt = time.Now().UTC()

	reservation.Status = "released"
	reservation.UpdatedAt = time.Now().UTC()
	m.appendLedgerLocked(domain.LedgerEntry{
		OrgID: orgID, RequestID: requestID, EntryType: "release",
		Model: reservation.Model, AppID: reservation.AppID,
		AgentID: reservation.AgentID, RunID: reservation.RunID,
	}, wallet)
	if err := m.releaseBudgetHoldsLocked(orgID, requestID); err != nil {
		return domain.Reservation{}, err
	}
	return *reservation, nil
}

func (m *Memory) ListBudgets(_ context.Context, orgID string) ([]domain.Budget, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.listBudgetsLocked(orgID), nil
}

func (m *Memory) UpsertBudget(
	_ context.Context,
	orgID, actorID, traceID string,
	input domain.BudgetInput,
) (domain.Budget, error) {
	scope, scopeID, err := normalizeBudgetInput(input)
	if err != nil {
		return domain.Budget{}, err
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	key := budgetKey(orgID, scope, scopeID)
	spent := m.budgetSpentLocked(orgID, scope, scopeID)
	budget, ok := m.budgets[key]
	now := time.Now().UTC()
	if ok {
		if spent+budget.ReservedMicros > input.LimitMicros {
			return domain.Budget{}, fmt.Errorf("%w: limit is below current spend plus holds", ErrValidation)
		}
		budget.LimitMicros = input.LimitMicros
		budget.UpdatedAt = now
	} else {
		budget = &domain.Budget{
			ID:          uuid.NewString(),
			OrgID:       orgID,
			Scope:       scope,
			ScopeID:     scopeID,
			Period:      "monthly",
			Currency:    "CNY",
			LimitMicros: input.LimitMicros,
			CreatedAt:   now,
			UpdatedAt:   now,
		}
		m.budgets[key] = budget
		m.budgetsByID[budget.ID] = budget
	}

	m.nextAuditID++
	m.audit = append(m.audit, domain.AuditEntry{
		ID:           m.nextAuditID,
		OrgID:        orgID,
		ActorID:      actorID,
		Action:       "billing.budget.upsert",
		ResourceType: "budget",
		ResourceID:   budget.ID,
		TraceID:      traceID,
		CreatedAt:    now,
	})

	result := *budget
	result.SpentMicros = spent
	result.AvailableMicros = result.LimitMicros - spent - result.ReservedMicros
	return result, nil
}

func (m *Memory) DeleteBudget(_ context.Context, orgID, budgetID, actorID, traceID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	budget, ok := m.budgetsByID[budgetID]
	if !ok || budget.OrgID != orgID {
		return ErrNotFound
	}
	if budget.ReservedMicros > 0 {
		return fmt.Errorf("%w: budget still has %d micros on hold", ErrConflict, budget.ReservedMicros)
	}
	delete(m.budgets, budgetKey(orgID, budget.Scope, budget.ScopeID))
	delete(m.budgetsByID, budgetID)

	m.nextAuditID++
	m.audit = append(m.audit, domain.AuditEntry{
		ID:           m.nextAuditID,
		OrgID:        orgID,
		ActorID:      actorID,
		Action:       "billing.budget.delete",
		ResourceType: "budget",
		ResourceID:   budgetID,
		TraceID:      traceID,
		CreatedAt:    time.Now().UTC(),
	})
	return nil
}

func (m *Memory) BillingSummary(ctx context.Context, orgID string, days int) (domain.BillingSummary, error) {
	days = normalizeSummaryDays(days)
	m.mu.RLock()
	defer m.mu.RUnlock()

	wallet, ok := m.wallets[orgID]
	if !ok {
		return domain.BillingSummary{}, ErrNotFound
	}
	summary := domain.BillingSummary{
		Currency: wallet.Currency,
		Wallet:   walletSnapshot(wallet),
		Budgets:  m.listBudgetsLocked(orgID),
		ByModel:  []domain.BillingBreakdown{},
		ByApp:    []domain.BillingBreakdown{},
		ByAgent:  []domain.BillingBreakdown{},
		ByRun:    []domain.BillingBreakdown{},
		Daily:    []domain.BillingDaily{},
	}

	monthStart := monthStartUTC()
	todayStart := dayStartUTC()
	rangeStart := todayStart.AddDate(0, 0, -(days - 1))
	byModel := make(map[string]*domain.BillingBreakdown)
	byApp := make(map[string]*domain.BillingBreakdown)
	byAgent := make(map[string]*domain.BillingBreakdown)
	byRun := make(map[string]*domain.BillingBreakdown)
	byDay := make(map[string]*domain.BillingDaily)

	for _, entry := range m.billingLedger {
		if entry.OrgID != orgID || entry.EntryType != "charge" {
			continue
		}
		spend := -entry.AmountMicros
		if !entry.CreatedAt.Before(monthStart) {
			summary.Month.SpendMicros += spend
			summary.Month.PromptTokens += int64(entry.PromptTokens)
			summary.Month.CompletionTokens += int64(entry.CompletionTokens)
			summary.Month.Requests++
			if entry.QiyaoSettlement != nil {
				summary.IncludesQiyaoSettlement = true
			}
			if entry.UpstreamCostKnown {
				summary.CostedSpendMicros += spend
				summary.UpstreamCostMicros += entry.UpstreamCostMicros
			}
		}
		if !entry.CreatedAt.Before(todayStart) {
			summary.Today.SpendMicros += spend
			summary.Today.PromptTokens += int64(entry.PromptTokens)
			summary.Today.CompletionTokens += int64(entry.CompletionTokens)
			summary.Today.Requests++
		}
		if entry.CreatedAt.Before(rangeStart) {
			continue
		}

		modelItem, ok := byModel[entry.Model]
		if !ok {
			modelItem = &domain.BillingBreakdown{Key: entry.Model}
			byModel[entry.Model] = modelItem
		}
		modelItem.SpendMicros += spend
		modelItem.PromptTokens += int64(entry.PromptTokens)
		modelItem.CompletionTokens += int64(entry.CompletionTokens)
		modelItem.Requests++

		appItem, ok := byApp[entry.AppID]
		if !ok {
			appItem = &domain.BillingBreakdown{Key: entry.AppID}
			byApp[entry.AppID] = appItem
		}
		appItem.SpendMicros += spend
		appItem.PromptTokens += int64(entry.PromptTokens)
		appItem.CompletionTokens += int64(entry.CompletionTokens)
		appItem.Requests++

		agentItem, ok := byAgent[entry.AgentID]
		if !ok {
			agentItem = &domain.BillingBreakdown{Key: entry.AgentID}
			byAgent[entry.AgentID] = agentItem
		}
		agentItem.SpendMicros += spend
		agentItem.PromptTokens += int64(entry.PromptTokens)
		agentItem.CompletionTokens += int64(entry.CompletionTokens)
		agentItem.Requests++

		runItem, ok := byRun[entry.RunID]
		if !ok {
			runItem = &domain.BillingBreakdown{Key: entry.RunID}
			byRun[entry.RunID] = runItem
		}
		runItem.SpendMicros += spend
		runItem.PromptTokens += int64(entry.PromptTokens)
		runItem.CompletionTokens += int64(entry.CompletionTokens)
		runItem.Requests++

		date := entry.CreatedAt.UTC().Format("2006-01-02")
		dayItem, ok := byDay[date]
		if !ok {
			dayItem = &domain.BillingDaily{Date: date}
			byDay[date] = dayItem
		}
		dayItem.SpendMicros += spend
		dayItem.PromptTokens += int64(entry.PromptTokens)
		dayItem.CompletionTokens += int64(entry.CompletionTokens)
		dayItem.Requests++
	}

	summary.ByModel = sortedBreakdowns(byModel, 10)
	summary.ByApp = sortedBreakdowns(byApp, 10)
	summary.ByAgent = sortedBreakdowns(byAgent, 10)
	summary.ByRun = sortedBreakdowns(byRun, 10)
	summary.MarginMicros = summary.CostedSpendMicros - summary.UpstreamCostMicros
	if summary.CostedSpendMicros > 0 {
		summary.MarginPercent = math.Round(
			float64(summary.MarginMicros)/float64(summary.CostedSpendMicros)*1000,
		) / 10
	}

	today := time.Now().UTC()
	start := time.Date(today.Year(), today.Month(), today.Day(), 0, 0, 0, 0, time.UTC)
	for offset := days - 1; offset >= 0; offset-- {
		date := start.AddDate(0, 0, -offset).Format("2006-01-02")
		if item, ok := byDay[date]; ok {
			summary.Daily = append(summary.Daily, *item)
			continue
		}
		summary.Daily = append(summary.Daily, domain.BillingDaily{Date: date})
	}
	return summary, nil
}

func (m *Memory) UpstreamUsage(
	_ context.Context,
	orgID string,
	from, to time.Time,
	includeOfficialCosts bool,
) ([]domain.UpstreamUsage, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	byKey := make(map[string]*domain.UpstreamUsage)
	for _, entry := range m.billingLedger {
		if entry.OrgID != orgID || entry.EntryType != "charge" ||
			(entry.QiyaoSettlement != nil && !includeOfficialCosts) ||
			entry.CreatedAt.Before(from) || !entry.CreatedAt.Before(to) {
			continue
		}
		key := entry.Upstream + "|" + entry.UpstreamModel
		item, ok := byKey[key]
		if !ok {
			item = &domain.UpstreamUsage{
				Upstream:      entry.Upstream,
				UpstreamModel: entry.UpstreamModel,
			}
			byKey[key] = item
		}
		item.Requests++
		item.PromptTokens += int64(entry.PromptTokens)
		item.CompletionTokens += int64(entry.CompletionTokens)
		item.UpstreamCostMicros += entry.UpstreamCostMicros
		item.CustomerCostMicros -= entry.AmountMicros
	}

	items := make([]domain.UpstreamUsage, 0, len(byKey))
	for _, item := range byKey {
		items = append(items, *item)
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].Upstream != items[j].Upstream {
			return items[i].Upstream < items[j].Upstream
		}
		return items[i].UpstreamModel < items[j].UpstreamModel
	})
	return items, nil
}

func sortedBreakdowns(items map[string]*domain.BillingBreakdown, limit int) []domain.BillingBreakdown {
	result := make([]domain.BillingBreakdown, 0, len(items))
	for _, item := range items {
		result = append(result, *item)
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].SpendMicros != result[j].SpendMicros {
			return result[i].SpendMicros > result[j].SpendMicros
		}
		return result[i].Key < result[j].Key
	})
	if len(result) > limit {
		result = result[:limit]
	}
	return result
}
