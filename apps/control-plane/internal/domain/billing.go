package domain

import (
	"fmt"
	"math"
	"sort"
	"time"
)

// BillingAlerts evaluates configured guardrails against the current month.
func BillingAlerts(summary BillingSummary, marginThreshold float64) []BillingAlert {
	alerts := make([]BillingAlert, 0)
	if summary.CostedSpendMicros > 0 && summary.MarginPercent < marginThreshold {
		alerts = append(alerts, BillingAlert{
			Code:     "LOW_MARGIN",
			Severity: "warning",
			Message: fmt.Sprintf("本月毛利率 %.1f%%，低于 %.0f%% 预警阈值",
				summary.MarginPercent, marginThreshold),
			Value: summary.MarginPercent,
		})
	}
	return alerts
}

type reconciliationKey struct {
	upstream      string
	upstreamModel string
}

func BuildReconciliation(
	local []UpstreamUsage,
	provider []ProviderUsage,
	from, to time.Time,
	tolerancePercent float64,
) ReconciliationResult {
	localByKey := make(map[reconciliationKey]UpstreamUsage, len(local))
	for _, item := range local {
		key := reconciliationKey{item.Upstream, item.UpstreamModel}
		existing := localByKey[key]
		existing.Upstream = item.Upstream
		existing.UpstreamModel = item.UpstreamModel
		existing.Requests += item.Requests
		existing.PromptTokens += item.PromptTokens
		existing.CompletionTokens += item.CompletionTokens
		existing.UpstreamCostMicros += item.UpstreamCostMicros
		existing.CustomerCostMicros += item.CustomerCostMicros
		localByKey[key] = existing
	}
	providerByKey := make(map[reconciliationKey]ProviderUsage, len(provider))
	for _, item := range provider {
		key := reconciliationKey{item.Upstream, item.UpstreamModel}
		existing := providerByKey[key]
		existing.Upstream = item.Upstream
		existing.UpstreamModel = item.UpstreamModel
		existing.Requests += item.Requests
		existing.PromptTokens += item.PromptTokens
		existing.CompletionTokens += item.CompletionTokens
		existing.UpstreamCostMicros += item.UpstreamCostMicros
		providerByKey[key] = existing
	}

	keys := make([]reconciliationKey, 0, len(localByKey)+len(providerByKey))
	seen := make(map[reconciliationKey]struct{})
	for key := range localByKey {
		keys = append(keys, key)
		seen[key] = struct{}{}
	}
	for key := range providerByKey {
		if _, ok := seen[key]; !ok {
			keys = append(keys, key)
		}
	}
	sort.Slice(keys, func(i, j int) bool {
		if keys[i].upstream != keys[j].upstream {
			return keys[i].upstream < keys[j].upstream
		}
		return keys[i].upstreamModel < keys[j].upstreamModel
	})

	result := ReconciliationResult{
		From:             from.UTC().Format(time.RFC3339),
		To:               to.UTC().Format(time.RFC3339),
		TolerancePercent: tolerancePercent,
		Items:            make([]ReconciliationItem, 0, len(keys)),
	}
	for _, key := range keys {
		localItem := localByKey[key]
		providerItem := providerByKey[key]
		diff := localItem.UpstreamCostMicros - providerItem.UpstreamCostMicros
		diffPercent := percentDiff(localItem.UpstreamCostMicros, providerItem.UpstreamCostMicros)
		result.Items = append(result.Items, ReconciliationItem{
			Upstream:           key.upstream,
			UpstreamModel:      key.upstreamModel,
			LocalRequests:      localItem.Requests,
			ProviderRequests:   providerItem.Requests,
			LocalCostMicros:    localItem.UpstreamCostMicros,
			ProviderCostMicros: providerItem.UpstreamCostMicros,
			DiffMicros:         diff,
			DiffPercent:        diffPercent,
		})
		result.LocalCostMicros += localItem.UpstreamCostMicros
		result.ProviderCostMicros += providerItem.UpstreamCostMicros
	}
	result.DiffMicros = result.LocalCostMicros - result.ProviderCostMicros
	result.DiffPercent = percentDiff(result.LocalCostMicros, result.ProviderCostMicros)
	result.Matched = result.DiffPercent < tolerancePercent
	return result
}

func percentDiff(local, provider int64) float64 {
	if local == 0 && provider == 0 {
		return 0
	}
	if local == 0 {
		return 100
	}
	diff := math.Abs(float64(local - provider))
	return math.Round(diff/float64(local)*1000) / 10
}
