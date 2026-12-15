package domain

import "time"

const (
	// AppSubscriptionPeriod 为应用订阅的一个计费周期。
	AppSubscriptionPeriod = 30 * 24 * time.Hour
	// MicrosPerCent 是 1 分人民币对应的货币微单位。
	MicrosPerCent = 10_000
)

// AppMonthlyMicros 将应用目录中的月价（分）转换为钱包使用的微单位。
func AppMonthlyMicros(priceCents int) int64 {
	if priceCents <= 0 {
		return 0
	}
	return int64(priceCents) * MicrosPerCent
}

// EffectiveSubscriptionStatus 将已过期但尚未被定时任务标记的订阅归为 expired。
func EffectiveSubscriptionStatus(status string, periodEnd *time.Time, now time.Time) string {
	switch status {
	case "trialing", "active", "canceled":
		if periodEnd != nil && !periodEnd.After(now) {
			return "expired"
		}
	}
	return status
}

// AppSubscriptionActive checks that a trial or paid period still permits app access.
func AppSubscriptionActive(status string, trialEndsAt, currentPeriodEnd *time.Time, now time.Time) bool {
	switch EffectiveSubscriptionStatus(status, currentPeriodEnd, now) {
	case "trialing":
		return trialEndsAt != nil && trialEndsAt.After(now)
	case "active":
		return currentPeriodEnd != nil && currentPeriodEnd.After(now)
	default:
		return false
	}
}

// AppRefundMicros 按当前周期剩余时间计算退款，最多不超过一个月费用。
// 周期边界无效或已结束时返回 0，调用方仍可结束订阅但不再退款。
func AppRefundMicros(priceCents int, periodStart, periodEnd, now time.Time) int64 {
	monthly := AppMonthlyMicros(priceCents)
	if monthly <= 0 || !periodEnd.After(periodStart) || !periodEnd.After(now) {
		return 0
	}
	remaining := periodEnd.Sub(now)
	total := periodEnd.Sub(periodStart)
	if remaining > total {
		remaining = total
	}
	// 按秒计算，避免把纳秒级精度带入账本；整除向下取整，不虚增退款。
	totalSeconds := int64(total / time.Second)
	if totalSeconds <= 0 {
		return 0
	}
	remainingSeconds := int64(remaining / time.Second)
	return monthly * remainingSeconds / totalSeconds
}
