package store

import (
	"context"
	"errors"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

func TestMemoryCoreVersionGate(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	app := st.apps["bid-radar"]
	app.MinCoreVersion = "99.0.0"
	st.apps["bid-radar"] = app

	_, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, "bid-radar", "1.0.0", "trace-core", "idem-core", "hash-core",
		[]string{"bid.read"}, false,
	)
	if !errors.Is(err, ErrCoreVersionTooLow) {
		t.Fatalf("expected core version error, got %v", err)
	}
}

func TestMemoryProtectsAppStore(t *testing.T) {
	ctx := context.Background()
	st := NewMemory()

	err := st.UninstallApp(ctx, testOrgID, testUserID, domain.AppStoreID, "trace-core")
	if !errors.Is(err, ErrCoreAppProtected) {
		t.Fatalf("expected protected app error, got %v", err)
	}
}

func TestMemoryPolicyIntelligenceCatalog(t *testing.T) {
	assertPolicyIntelligenceCatalog(t, context.Background(), NewMemory())
}

func TestPostgresPolicyIntelligenceCatalog(t *testing.T) {
	st, _, ctx := setupPostgres(t)
	assertPolicyIntelligenceCatalog(t, ctx, st)
}

// policyIntelligenceCatalogStore 只声明断言用到的方法，避免测试辅助函数
// 依赖完整 Store 接口。
type policyIntelligenceCatalogStore interface {
	GetAppDetail(ctx context.Context, orgID, appID string) (domain.AppDetail, error)
	InstallApp(
		ctx context.Context,
		orgID, actorID, appID, version, traceID, idempotencyKey, requestHash string,
		scopes []string,
		subscribe bool,
	) (domain.Install, bool, error)
}

func assertPolicyIntelligenceCatalog(t *testing.T, ctx context.Context, st policyIntelligenceCatalogStore) {
	t.Helper()
	const appID = "official-policy-intelligence"
	detail, err := st.GetAppDetail(ctx, testOrgID, appID)
	if err != nil {
		t.Fatalf("load policy intelligence detail: %v", err)
	}
	if detail.Distribution != "builtin" || detail.Status != "published" || detail.Installed {
		t.Fatalf("expected publishable, uninstalled builtin: %+v", detail.App)
	}
	if len(detail.Versions) != 1 || detail.Versions[0].Version != detail.Version {
		t.Fatalf("expected a version matching the catalog record: %+v", detail.Versions)
	}

	if _, _, err := st.InstallApp(
		ctx, testOrgID, testUserID, appID, detail.Version, "trace-policy", "idem-policy", "hash-policy",
		detail.Permissions, false,
	); err != nil {
		t.Fatalf("install policy intelligence: %v", err)
	}
	detail, err = st.GetAppDetail(ctx, testOrgID, appID)
	if err != nil || !detail.Installed {
		t.Fatalf("expected installed catalog entry, err=%v", err)
	}
	otherDetail, err := st.GetAppDetail(ctx, testOtherOrg, appID)
	if err != nil || otherDetail.Installed {
		t.Fatalf("expected other tenant to retain its own install state, err=%v", err)
	}
}
