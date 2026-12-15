package store

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
	"github.com/google/uuid"
)

// withManifestDefaults 补齐清单默认值，保证旧应用也能返回稳定的协议字段。
func withManifestDefaults(app domain.App) domain.App {
	if app.MinCoreVersion == "" {
		app.MinCoreVersion = "0.0.0"
	}
	if app.Distribution == "" {
		app.Distribution = "builtin"
	}
	return app
}

func reviewKey(orgID, appID, userID string) string {
	return orgID + "|" + appID + "|" + userID
}

// SeedApp adds or replaces an app in the in-memory catalog. It exists for tests
// and local pilots; the Postgres store is populated by migrations.
func (m *Memory) SeedApp(app domain.App) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.apps[app.ID] = app
}

// SeedInstall adds or replaces an install record for tests that need an
// already-installed or expired state without going through the API.
func (m *Memory) SeedInstall(orgID string, install domain.Install) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.installs[installKey(orgID, install.AppID)] = install
}

// versionGreater 比较点分版本号，用于判断是否有可用更新。
func versionGreater(latest, installed string) bool {
	left := strings.Split(latest, ".")
	right := strings.Split(installed, ".")
	for i := 0; i < len(left) || i < len(right); i++ {
		var a, b int
		if i < len(left) {
			a, _ = strconv.Atoi(left[i])
		}
		if i < len(right) {
			b, _ = strconv.Atoi(right[i])
		}
		if a != b {
			return a > b
		}
	}
	return false
}

func (m *Memory) GetAppDetail(_ context.Context, orgID, appID string) (domain.AppDetail, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	app, ok := m.apps[appID]
	if !ok {
		return domain.AppDetail{}, ErrNotFound
	}
	app = withManifestDefaults(app)
	install, installed := m.installs[installKey(orgID, appID)]
	installed = installed && install.Status == "installed"
	if app.Status != "published" && !installed {
		return domain.AppDetail{}, ErrNotFound
	}

	detail := domain.AppDetail{
		App:           cloneApp(app),
		Versions:      append([]domain.AppVersion(nil), m.appVersions[appID]...),
		GrantedScopes: []string{},
	}
	if installed {
		detail.Installed = true
		detail.InstalledVersion = install.Version
		detail.UpdateAvailable = versionGreater(app.Version, install.Version)
		detail.TrialEndsAt = install.TrialEndsAt
		detail.SubscriptionStatus = domain.EffectiveSubscriptionStatus(
			install.SubscriptionStatus, install.CurrentPeriodEnd, time.Now().UTC(),
		)
		detail.SubscribedPriceCents = install.SubscribedPriceCents
		detail.CurrentPeriodEnd = install.CurrentPeriodEnd
		detail.GrantedScopes = append([]string{}, install.GrantedScopes...)
	}
	detail.Description = app.Summary

	ratingCount := 0
	ratingSum := 0
	for key, review := range m.appReviews {
		if !strings.HasPrefix(key, orgID+"|"+appID+"|") {
			continue
		}
		detail.Reviews = append(detail.Reviews, review)
		ratingCount++
		ratingSum += review.Rating
	}
	detail.RatingCount = ratingCount
	if ratingCount > 0 {
		detail.RatingAvg = float64(ratingSum) / float64(ratingCount)
	}

	sort.Slice(detail.Reviews, func(i, j int) bool {
		return detail.Reviews[i].UpdatedAt.After(detail.Reviews[j].UpdatedAt)
	})
	sort.Slice(detail.Versions, func(i, j int) bool {
		return detail.Versions[i].ReleasedAt.After(detail.Versions[j].ReleasedAt)
	})
	return detail, nil
}

func (m *Memory) CreateAppReview(
	_ context.Context,
	orgID, userID, appID, traceID string,
	rating int,
	comment string,
) (domain.AppReview, error) {
	if err := domain.ValidateAppReview(rating, comment); err != nil {
		return domain.AppReview{}, err
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	app, ok := m.apps[appID]
	if !ok || app.Status != "published" {
		return domain.AppReview{}, ErrNotFound
	}
	user, ok := m.users[userID]
	if !ok || user.OrgID != orgID {
		return domain.AppReview{}, ErrNotFound
	}

	now := time.Now().UTC()
	key := reviewKey(orgID, appID, userID)
	review, exists := m.appReviews[key]
	if !exists {
		review = domain.AppReview{ID: uuid.NewString(), UserID: userID, CreatedAt: now}
	}
	review.UserName = user.DisplayName
	review.Rating = rating
	review.Comment = strings.TrimSpace(comment)
	review.UpdatedAt = now
	m.appReviews[key] = review
	m.addAuditLocked(orgID, userID, "app.review", "app", appID, "", traceID)
	return review, nil
}

func (m *Memory) UpgradeApp(
	_ context.Context,
	orgID, actorID, appID, traceID string,
	scopes []string,
) (domain.Install, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	app, ok := m.apps[appID]
	if !ok {
		return domain.Install{}, ErrNotFound
	}
	key := installKey(orgID, appID)
	install, ok := m.installs[key]
	if !ok || install.Status != "installed" {
		return domain.Install{}, ErrNotFound
	}
	if !versionGreater(app.Version, install.Version) {
		return domain.Install{}, ErrConflict
	}
	scopes = uniqueSorted(scopes)
	if len(scopes) == 0 {
		scopes = append([]string(nil), install.GrantedScopes...)
	}
	if !isSubset(scopes, app.Permissions) {
		return domain.Install{}, ErrValidation
	}

	install.Version = app.Version
	install.GrantedScopes = scopes
	install.Plan = app.Plan
	m.installs[key] = install
	m.addAuditLocked(orgID, actorID, "app.upgrade", "app", appID, "", traceID)
	return install, nil
}

func (m *Memory) appRating(orgID, appID string) (float64, int) {
	sum := 0
	count := 0
	for key, review := range m.appReviews {
		if !strings.HasPrefix(key, orgID+"|"+appID+"|") {
			continue
		}
		sum += review.Rating
		count++
	}
	if count == 0 {
		return 0, 0
	}
	return float64(sum) / float64(count), count
}

func (m *Memory) SubscribeApp(
	_ context.Context,
	orgID, actorID, appID, traceID string,
) (domain.Install, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	app, ok := m.apps[appID]
	if !ok || app.Status != "published" || app.PriceCents <= 0 {
		return domain.Install{}, ErrValidation
	}
	key := installKey(orgID, appID)
	install, ok := m.installs[key]
	if !ok || install.Status != "installed" {
		return domain.Install{}, ErrNotFound
	}

	now := time.Now().UTC()
	status := domain.EffectiveSubscriptionStatus(install.SubscriptionStatus, install.CurrentPeriodEnd, now)
	if status == "active" && install.CurrentPeriodEnd != nil && install.CurrentPeriodEnd.After(now) {
		return install, nil
	}

	start := now
	if install.CurrentPeriodEnd != nil && install.CurrentPeriodEnd.After(now) {
		start = *install.CurrentPeriodEnd
	}
	if err := m.chargeAppLocked(orgID, appID, app.PriceCents, start); err != nil {
		return domain.Install{}, err
	}
	ends := start.Add(domain.AppSubscriptionPeriod)
	install.Plan = "paid"
	install.SubscriptionStatus = "active"
	install.SubscribedPriceCents = app.PriceCents
	install.CurrentPeriodEnd = &ends
	m.installs[key] = install
	m.addAuditLocked(orgID, actorID, "app.subscribe", "app", appID, "", traceID)
	return install, nil
}

func (m *Memory) CancelAppSubscription(
	_ context.Context,
	orgID, actorID, appID, traceID string,
) (domain.Install, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	key := installKey(orgID, appID)
	install, ok := m.installs[key]
	if !ok || install.Status != "installed" {
		return domain.Install{}, ErrNotFound
	}
	status := domain.EffectiveSubscriptionStatus(install.SubscriptionStatus, install.CurrentPeriodEnd, time.Now().UTC())
	switch status {
	case "active", "trialing":
		install.SubscriptionStatus = "canceled"
		m.installs[key] = install
		m.addAuditLocked(orgID, actorID, "app.subscription.cancel", "app", appID, "", traceID)
		return install, nil
	case "canceled":
		return install, nil
	default:
		return domain.Install{}, ErrConflict
	}
}

// RefundAppSubscription 按当前周期剩余时间退款并立即结束订阅。
func (m *Memory) RefundAppSubscription(
	_ context.Context,
	orgID, actorID, appID, traceID string,
) (domain.Install, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	key := installKey(orgID, appID)
	install, ok := m.installs[key]
	if !ok || install.Status != "installed" {
		return domain.Install{}, ErrNotFound
	}
	now := time.Now().UTC()
	status := domain.EffectiveSubscriptionStatus(install.SubscriptionStatus, install.CurrentPeriodEnd, now)
	if status == "trialing" {
		return domain.Install{}, fmt.Errorf("%w: trial has no charge to refund", ErrValidation)
	}
	if (status != "active" && status != "canceled") ||
		install.CurrentPeriodEnd == nil || !install.CurrentPeriodEnd.After(now) ||
		install.SubscribedPriceCents <= 0 {
		return domain.Install{}, ErrConflict
	}

	periodEnd := *install.CurrentPeriodEnd
	periodStart := periodEnd.Add(-domain.AppSubscriptionPeriod)
	refund := domain.AppRefundMicros(install.SubscribedPriceCents, periodStart, periodEnd, now)
	if refund > 0 {
		wallet := m.walletLocked(orgID)
		wallet.BalanceMicros += refund
		wallet.UpdatedAt = now
		m.appendLedgerLocked(domain.LedgerEntry{
			OrgID:        orgID,
			RequestID:    "app-refund:" + install.ID + ":" + strconv.FormatInt(periodEnd.Unix(), 10),
			EntryType:    "refund",
			AmountMicros: refund,
			AppID:        appID,
		}, wallet)
	}
	install.SubscriptionStatus = "expired"
	install.CurrentPeriodEnd = &now
	m.installs[key] = install
	m.addAuditLocked(orgID, actorID, "app.subscription.refund", "app", appID, "", traceID)
	return install, nil
}

// chargeAppLocked 从钱包扣除一个订阅周期费用并写入账本。
func (m *Memory) chargeAppLocked(orgID, appID string, priceCents int, periodStart time.Time) error {
	amount := domain.AppMonthlyMicros(priceCents)
	wallet := m.walletLocked(orgID)
	available := wallet.BalanceMicros - wallet.ReservedMicros
	if available < amount {
		return ErrInsufficientBalance
	}
	wallet.BalanceMicros -= amount
	wallet.UpdatedAt = time.Now().UTC()
	m.appendLedgerLocked(domain.LedgerEntry{
		OrgID:        orgID,
		RequestID:    "app-sub:" + appID + ":" + strconv.FormatInt(periodStart.Unix(), 10),
		EntryType:    "charge",
		AmountMicros: -amount,
		Model:        "",
		AppID:        appID,
	}, wallet)
	return nil
}

func (m *Memory) appVersionKnownLocked(appID, version string) bool {
	if app, ok := m.apps[appID]; ok && app.Version == version {
		return true
	}
	for _, item := range m.appVersions[appID] {
		if item.Version == version {
			return true
		}
	}
	return false
}

func cloneApp(app domain.App) domain.App {
	app.Permissions = append([]string(nil), app.Permissions...)
	app.Highlights = append([]string(nil), app.Highlights...)
	app.Steps = append([]domain.AppStep(nil), app.Steps...)
	app.DataAccess = append([]string(nil), app.DataAccess...)
	return app
}

func (m *Memory) ListPlatformApps(_ context.Context) ([]domain.App, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	result := make([]domain.App, 0, len(m.apps))
	for _, app := range m.apps {
		result = append(result, cloneApp(app))
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].Category == result[j].Category {
			return result[i].Name < result[j].Name
		}
		return result[i].Category < result[j].Category
	})
	return result, nil
}

func (m *Memory) SetAppStatus(
	_ context.Context,
	orgID, actorID, appID, status, traceID string,
) (domain.App, error) {
	if err := domain.ValidateAppStatus(status); err != nil {
		return domain.App{}, fmt.Errorf("%w: %s", ErrValidation, err.Error())
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	app, ok := m.apps[appID]
	if !ok {
		return domain.App{}, ErrNotFound
	}
	app.Status = status
	m.apps[appID] = app
	m.addAuditLocked(orgID, actorID, "app.status", "app", appID, status, traceID)
	return cloneApp(app), nil
}
