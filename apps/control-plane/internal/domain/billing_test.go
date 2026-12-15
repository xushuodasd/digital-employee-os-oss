package domain

import (
	"testing"
	"time"
)

func TestBillingAlerts(t *testing.T) {
	now := time.Now().UTC()
	from := now.Add(-time.Hour)
	to := now.Add(time.Hour)

	low := BillingSummary{CostedSpendMicros: 1000, MarginPercent: 8}
	alerts := BillingAlerts(low, 12)
	if len(alerts) != 1 || alerts[0].Code != "LOW_MARGIN" || alerts[0].Value != 8 {
		t.Fatalf("alerts = %+v", alerts)
	}
	healthy := BillingSummary{CostedSpendMicros: 1000, MarginPercent: 20}
	if alerts := BillingAlerts(healthy, 12); len(alerts) != 0 {
		t.Fatalf("alerts = %+v", alerts)
	}
	unknown := BillingSummary{CostedSpendMicros: 0, MarginPercent: 0}
	if alerts := BillingAlerts(unknown, 12); len(alerts) != 0 {
		t.Fatalf("unknown cost should not alert: %+v", alerts)
	}

	result := BuildReconciliation(
		[]UpstreamUsage{
			{Upstream: "deepseek", UpstreamModel: "chat", Requests: 10, UpstreamCostMicros: 1000, CustomerCostMicros: 2000},
		},
		[]ProviderUsage{
			{Upstream: "deepseek", UpstreamModel: "chat", Requests: 10, UpstreamCostMicros: 1005},
		},
		from, to, 1,
	)
	if len(result.Items) != 1 || result.DiffMicros != -5 || result.DiffPercent != 0.5 || !result.Matched {
		t.Fatalf("result = %+v", result)
	}

	mismatch := BuildReconciliation(
		[]UpstreamUsage{
			{Upstream: "deepseek", UpstreamModel: "chat", Requests: 10, UpstreamCostMicros: 1000},
		},
		[]ProviderUsage{
			{Upstream: "deepseek", UpstreamModel: "chat", Requests: 10, UpstreamCostMicros: 800},
			{Upstream: "qwen", UpstreamModel: "max", Requests: 1, UpstreamCostMicros: 100},
		},
		from, to, 1,
	)
	if mismatch.Matched || mismatch.DiffPercent != 10 || mismatch.LocalCostMicros != 1000 ||
		mismatch.ProviderCostMicros != 900 {
		t.Fatalf("mismatch total = %+v", mismatch)
	}
	if len(mismatch.Items) != 2 {
		t.Fatalf("items = %+v", mismatch.Items)
	}
	if mismatch.Items[0].DiffPercent != 20 {
		t.Fatalf("deepseek diff = %+v", mismatch.Items[0])
	}
	if mismatch.Items[1].DiffPercent != 100 || mismatch.Items[1].LocalCostMicros != 0 {
		t.Fatalf("unknown provider item = %+v", mismatch.Items[1])
	}
}
