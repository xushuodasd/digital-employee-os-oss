package httpapi

import (
	"encoding/json"
	"math/big"

	"github.com/deos/control-plane/internal/domain"
)

// The existing CNY ledger stores micros. Each micro is exactly 0.0001 point,
// so its point projection can be encoded directly without floating-point arithmetic.
func qiyaoPoints(currency string, micros int64) json.Number {
	if currency != "CNY" {
		return ""
	}
	return json.Number(big.NewRat(micros, domain.QiyaoMicrosPerPoint).FloatString(4))
}

type walletPointView struct {
	domain.Wallet
	BalancePoints   json.Number `json:"balancePoints,omitempty"`
	ReservedPoints  json.Number `json:"reservedPoints,omitempty"`
	AvailablePoints json.Number `json:"availablePoints,omitempty"`
}

func walletWithPoints(wallet domain.Wallet) walletPointView {
	return walletPointView{
		Wallet:          wallet,
		BalancePoints:   qiyaoPoints(wallet.Currency, wallet.BalanceMicros),
		ReservedPoints:  qiyaoPoints(wallet.Currency, wallet.ReservedMicros),
		AvailablePoints: qiyaoPoints(wallet.Currency, wallet.AvailableMicros),
	}
}

type pilotStatusPointView struct {
	domain.PilotStatus
	Wallet                *walletPointView `json:"wallet,omitempty"`
	RequestLimitPoints    json.Number      `json:"requestLimitPoints,omitempty"`
	RemainingCreditPoints json.Number      `json:"remainingCreditPoints,omitempty"`
}

func pilotStatusWithPoints(status domain.PilotStatus) pilotStatusPointView {
	view := pilotStatusPointView{PilotStatus: status}
	if status.Wallet != nil {
		wallet := walletWithPoints(*status.Wallet)
		view.Wallet = &wallet
	}
	if status.RequestLimitMicros != nil {
		view.RequestLimitPoints = qiyaoPoints("CNY", *status.RequestLimitMicros)
	}
	if status.RemainingCreditMicros != nil {
		view.RemainingCreditPoints = qiyaoPoints("CNY", *status.RemainingCreditMicros)
	}
	return view
}

type ledgerPointView struct {
	domain.LedgerEntry
	AmountPoints        json.Number `json:"amountPoints,omitempty"`
	BalanceAfterPoints  json.Number `json:"balanceAfterPoints,omitempty"`
	ReservedAfterPoints json.Number `json:"reservedAfterPoints,omitempty"`
}

func ledgerWithPoints(entries []domain.LedgerEntry, includeOfficialCosts bool) []ledgerPointView {
	items := make([]ledgerPointView, 0, len(entries))
	for _, entry := range entries {
		if entry.QiyaoSettlement != nil && !includeOfficialCosts {
			settlement := *entry.QiyaoSettlement
			settlement.RouteID = ""
			settlement.UpstreamCurrency = ""
			settlement.UpstreamOriginalCostMicros = nil
			entry.QiyaoSettlement = &settlement
			entry.Upstream = ""
			entry.UpstreamModel = ""
			entry.UpstreamRequestID = ""
			entry.UpstreamCostMicros = 0
			entry.UpstreamCostKnown = false
		}
		items = append(items, ledgerPointView{
			LedgerEntry:         entry,
			AmountPoints:        qiyaoPoints(entry.Currency, entry.AmountMicros),
			BalanceAfterPoints:  qiyaoPoints(entry.Currency, entry.BalanceAfterMicros),
			ReservedAfterPoints: qiyaoPoints(entry.Currency, entry.ReservedAfterMicros),
		})
	}
	return items
}

type spendPoints struct {
	SpendPoints json.Number `json:"spendPoints,omitempty"`
}

type billingTotalPointView struct {
	domain.BillingTotals
	spendPoints
}

type billingDailyPointView struct {
	domain.BillingDaily
	spendPoints
}

type billingBreakdownPointView struct {
	domain.BillingBreakdown
	spendPoints
}

type billingSummaryPointView struct {
	domain.BillingSummary
	Wallet             walletPointView             `json:"wallet"`
	Today              billingTotalPointView       `json:"today"`
	Month              billingTotalPointView       `json:"month"`
	ByModel            []billingBreakdownPointView `json:"byModel"`
	ByApp              []billingBreakdownPointView `json:"byApp"`
	ByAgent            []billingBreakdownPointView `json:"byAgent"`
	ByRun              []billingBreakdownPointView `json:"byRun"`
	Daily              []billingDailyPointView     `json:"daily"`
	CostedSpendMicros  *int64                      `json:"costedSpendMicros,omitempty"`
	UpstreamCostMicros *int64                      `json:"upstreamCostMicros,omitempty"`
	MarginMicros       *int64                      `json:"marginMicros,omitempty"`
	MarginPercent      *float64                    `json:"marginPercent,omitempty"`
}

func billingSummaryWithPoints(summary domain.BillingSummary, includeOfficialCosts bool) billingSummaryPointView {
	points := func(micros int64) spendPoints {
		return spendPoints{SpendPoints: qiyaoPoints(summary.Currency, micros)}
	}
	breakdowns := func(items []domain.BillingBreakdown) []billingBreakdownPointView {
		result := make([]billingBreakdownPointView, 0, len(items))
		for _, item := range items {
			result = append(result, billingBreakdownPointView{item, points(item.SpendMicros)})
		}
		return result
	}
	view := billingSummaryPointView{
		BillingSummary: summary,
		Wallet:         walletWithPoints(summary.Wallet),
		Today:          billingTotalPointView{summary.Today, points(summary.Today.SpendMicros)},
		Month:          billingTotalPointView{summary.Month, points(summary.Month.SpendMicros)},
		ByModel:        breakdowns(summary.ByModel),
		ByApp:          breakdowns(summary.ByApp),
		ByAgent:        breakdowns(summary.ByAgent),
		ByRun:          breakdowns(summary.ByRun),
		Daily:          make([]billingDailyPointView, 0, len(summary.Daily)),
	}
	for _, item := range summary.Daily {
		view.Daily = append(view.Daily, billingDailyPointView{item, points(item.SpendMicros)})
	}
	if !summary.IncludesQiyaoSettlement || includeOfficialCosts {
		view.CostedSpendMicros = &summary.CostedSpendMicros
		view.UpstreamCostMicros = &summary.UpstreamCostMicros
		view.MarginMicros = &summary.MarginMicros
		view.MarginPercent = &summary.MarginPercent
	} else {
		view.Alerts = []domain.BillingAlert{}
	}
	return view
}
