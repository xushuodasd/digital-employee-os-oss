package db

import (
	"context"
	"fmt"
	"io/fs"
	"os"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/deos/control-plane/internal/testdb"
	"github.com/deos/control-plane/migrations"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// qiyaoReleaseStartMigration is the first migration of the 47-app release.
// Everything before it is the pre-upgrade production baseline.
const qiyaoReleaseStartMigration = "0048_official_policy_intelligence.sql"

// qiyaoReleaseAppVersion is the catalog version introduced for every app of
// that release. Later versions may be appended, but these rows must survive.
const qiyaoReleaseAppVersion = "1.0.0"

// TestQiyaoReleaseUpgradePreservesLegacyDataAndIsolation upgrades a disposable
// PostgreSQL database across the 47-app release. It applies the pre-release
// migrations, persists synthetic legacy workspace/account rows, applies the
// release suffix non-destructively, and then reruns every pending migration to
// verify the ledger and catalog stay stable.
func TestQiyaoReleaseUpgradePreservesLegacyDataAndIsolation(t *testing.T) {
	ownerPool, appPool := testdb.Open(t)
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()

	var initialized bool
	if err := ownerPool.QueryRow(ctx, `SELECT to_regclass('schema_migrations') IS NOT NULL`).Scan(&initialized); err != nil {
		t.Fatal(err)
	}
	if initialized {
		if os.Getenv("DEOS_TEST_EXPECT_LEGACY_UPGRADE") == "1" {
			t.Fatal("the qiyao release upgrade requires an unused disposable database")
		}
		// The regular integration run shares one database, so a preceding test
		// may already have migrated it. CI runs this test in its own container.
		t.Skip("qiyao release upgrade requires an unused disposable database; run go run ./cmd/test-postgres ./internal/db -run TestQiyaoReleaseUpgradePreservesLegacyDataAndIsolation")
	}

	if err := migrate(ctx, ownerPool, qiyaoPreReleaseMigrations(t)); err != nil {
		t.Fatalf("apply the pre-release migrations: %v", err)
	}
	allMigrations := qiyaoMigrationNames(t)
	wantPre := 0
	for _, name := range allMigrations {
		if name < qiyaoReleaseStartMigration {
			wantPre++
		}
	}
	preReleaseLedger := qiyaoMigrationLedger(t, ctx, ownerPool)
	if len(preReleaseLedger) != wantPre {
		t.Fatalf("pre-release migration ledger has %d entries, want %d", len(preReleaseLedger), wantPre)
	}
	if _, applied := preReleaseLedger[qiyaoReleaseStartMigration]; applied {
		t.Fatalf("%s must not be applied before the release upgrade", qiyaoReleaseStartMigration)
	}

	// Prove the fixture is genuinely pre-upgrade: release tables and columns
	// are absent and no official catalog app exists yet.
	for _, table := range []string{
		"official_app_user_state",
		"workspace_activity_leases",
		"collaboration_rooms",
		"deck_create_receipts",
		"collaboration_room_whiteboards",
	} {
		var exists bool
		if err := ownerPool.QueryRow(ctx, `SELECT to_regclass($1::text) IS NOT NULL`, table).Scan(&exists); err != nil {
			t.Fatal(err)
		}
		if exists {
			t.Fatalf("release table %s exists before the upgrade", table)
		}
	}
	var legacyColumns int
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM pg_attribute
		WHERE attrelid = 'workspaces'::regclass
		  AND attname::text = ANY($1)
		  AND NOT attisdropped
	`, []string{
		"idle_timeout_seconds", "runtime_network_mode", "runtime_policy_revision",
		"idle_stop_generation", "idle_stop_retry_at", "runtime_network_pending",
	}).Scan(&legacyColumns); err != nil {
		t.Fatal(err)
	}
	if legacyColumns != 0 {
		t.Fatalf("release columns already exist on workspaces: %d", legacyColumns)
	}
	var preReleaseCatalog int
	if err := ownerPool.QueryRow(ctx, `SELECT count(*) FROM apps WHERE id LIKE 'official-%'`).Scan(&preReleaseCatalog); err != nil {
		t.Fatal(err)
	}
	if preReleaseCatalog != 0 {
		t.Fatalf("official catalog has %d apps before the upgrade", preReleaseCatalog)
	}

	const (
		legacyOrgA       = "a0000000-0000-4000-8000-000000000001"
		legacyOrgB       = "b0000000-0000-4000-8000-000000000002"
		legacyUserA      = "a1000000-0000-4000-8000-000000000001"
		legacyUserB      = "b1000000-0000-4000-8000-000000000002"
		legacyWorkspaceA = "a2000000-0000-4000-8000-000000000001"
		legacyWorkspaceB = "b2000000-0000-4000-8000-000000000002"
		legacyApp        = "a3000000-0000-4000-8000-000000000001"
		legacyRec        = "a4000000-0000-4000-8000-000000000001"
		legacyInst       = "a5000000-0000-4000-8000-000000000001"
	)
	t.Cleanup(func() {
		if _, err := ownerPool.Exec(context.Background(),
			`DELETE FROM orgs WHERE id = $1 OR id = $2`, legacyOrgA, legacyOrgB); err != nil {
			t.Errorf("remove the legacy upgrade fixtures: %v", err)
		}
	})

	seed := func(query string, args ...any) {
		t.Helper()
		if _, err := ownerPool.Exec(ctx, query, args...); err != nil {
			t.Fatalf("seed the legacy upgrade fixture: %v", err)
		}
	}
	seed(`INSERT INTO orgs (id, name, slug) VALUES ($1, 'Legacy upgrade org A', $2), ($3, 'Legacy upgrade org B', $4)`,
		legacyOrgA, "legacy-upgrade-a", legacyOrgB, "legacy-upgrade-b")
	seed(`INSERT INTO users (id, org_id, email, password_hash, display_name) VALUES
		($1, $2, $3, 'unused', 'Legacy owner A'),
		($4, $5, $6, 'unused', 'Legacy owner B')`,
		legacyUserA, legacyOrgA, "legacy-owner-a@example.invalid",
		legacyUserB, legacyOrgB, "legacy-owner-b@example.invalid")
	seed(`INSERT INTO user_roles (user_id, role_id, org_id) VALUES ($1, 'owner', $2)`, legacyUserA, legacyOrgA)
	seed(`INSERT INTO workspaces
		(id, org_id, kind, owner_user_id, runtime_profile_id, desired_state, observed_state, node_id, workload_id, volume_id)
		VALUES
		($1, $2, 'personal', $3, 'legacy-upgrade-profile', 'stopped', 'stopped', 'legacy-node-a', 'legacy-workload-a', 'legacy-volume-a'),
		($4, $5, 'personal', $6, 'legacy-upgrade-profile', 'stopped', 'stopped', 'legacy-node-b', 'legacy-workload-b', 'legacy-volume-b')`,
		legacyWorkspaceA, legacyOrgA, legacyUserA, legacyWorkspaceB, legacyOrgB, legacyUserB)
	seed(`INSERT INTO workspace_memberships (org_id, workspace_id, user_id, role) VALUES ($1, $2, $3, 'owner'), ($4, $5, $6, 'owner')`,
		legacyOrgA, legacyWorkspaceA, legacyUserA, legacyOrgB, legacyWorkspaceB, legacyUserB)
	seed(`INSERT INTO app_installs (id, org_id, app_id, version, status, granted_scopes, installed_by)
		VALUES ($1, $2, 'app-store', '1.0.0', 'installed', ARRAY[]::text[], $3)`,
		legacyInst, legacyOrgA, legacyUserA)
	seed(`INSERT INTO personal_apps (id, org_id, owner_user_id, workspace_id, name, description)
		VALUES ($1, $2, $3, $4, 'Legacy personal app', 'Persisted before the 47-app release')`,
		legacyApp, legacyOrgA, legacyUserA, legacyWorkspaceA)
	seed(`INSERT INTO personal_app_records (id, org_id, owner_user_id, app_id, data, size_bytes, version)
		VALUES ($1, $2, $3, $4, '{"legacy":true}'::jsonb, 15, 3)`,
		legacyRec, legacyOrgA, legacyUserA, legacyApp)

	var seededRecords int
	if err := ownerPool.QueryRow(ctx, `SELECT count(*) FROM personal_app_records WHERE id = $1`, legacyRec).Scan(&seededRecords); err != nil {
		t.Fatal(err)
	}
	if seededRecords != 1 {
		t.Fatal("the legacy fixture was not persisted before the upgrade")
	}

	// Apply the candidate suffix once.
	if err := Migrate(ctx, ownerPool); err != nil {
		t.Fatalf("apply the 47-app release migrations: %v", err)
	}
	upgradedLedger := qiyaoMigrationLedger(t, ctx, ownerPool)
	if len(upgradedLedger) != len(allMigrations) {
		t.Fatalf("upgraded migration ledger has %d entries, want %d", len(upgradedLedger), len(allMigrations))
	}
	for _, name := range allMigrations {
		if _, applied := upgradedLedger[name]; !applied {
			t.Fatalf("release migration %s was not recorded", name)
		}
	}
	for version, applied := range preReleaseLedger {
		if current, ok := upgradedLedger[version]; !ok || !current.Equal(applied) {
			t.Fatalf("pre-release migration %s changed during the upgrade", version)
		}
	}

	// Old workspace and account rows survive with the new workspace defaults.
	var (
		orgName, userEmail, displayName        string
		wsKind, runtimeProfile, nodeID, volume string
		networkMode                            string
		networkPending                         bool
		idleUnset                              bool
		policyRevision                         int64
		appName                                string
		recordMatches                          bool
		recordVersion                          int64
	)
	err := ownerPool.QueryRow(ctx, `
		SELECT o.name, u.email, u.display_name,
		       w.kind, w.runtime_profile_id, w.node_id, w.volume_id,
		       w.runtime_network_mode, w.runtime_network_pending,
		       w.idle_timeout_seconds IS NULL, w.runtime_policy_revision,
		       pa.name, par.data = '{"legacy":true}'::jsonb, par.version
		FROM orgs o
		JOIN users u ON u.org_id = o.id
		JOIN workspaces w ON w.org_id = o.id AND w.owner_user_id = u.id
		JOIN personal_apps pa ON pa.org_id = o.id AND pa.owner_user_id = u.id
		JOIN personal_app_records par
		  ON par.org_id = o.id AND par.owner_user_id = u.id AND par.app_id = pa.id
		WHERE o.id = $1 AND u.id = $2 AND w.id = $3 AND pa.id = $4 AND par.id = $5
	`, legacyOrgA, legacyUserA, legacyWorkspaceA, legacyApp, legacyRec).Scan(
		&orgName, &userEmail, &displayName,
		&wsKind, &runtimeProfile, &nodeID, &volume,
		&networkMode, &networkPending, &idleUnset, &policyRevision,
		&appName, &recordMatches, &recordVersion,
	)
	if err != nil {
		t.Fatalf("read the upgraded legacy fixture: %v", err)
	}
	switch {
	case orgName != "Legacy upgrade org A":
		t.Fatalf("legacy org name = %q", orgName)
	case userEmail != "legacy-owner-a@example.invalid" || displayName != "Legacy owner A":
		t.Fatal("legacy account identity changed during the upgrade")
	case wsKind != "personal" || runtimeProfile != "legacy-upgrade-profile" ||
		nodeID != "legacy-node-a" || volume != "legacy-volume-a":
		t.Fatal("legacy workspace identity changed during the upgrade")
	case networkMode != "deployment" || networkPending || !idleUnset || policyRevision != 0:
		t.Fatalf("new workspace columns did not default non-destructively: mode=%q pending=%t idle_unset=%t revision=%d",
			networkMode, networkPending, idleUnset, policyRevision)
	case appName != "Legacy personal app" || !recordMatches || recordVersion != 3:
		t.Fatal("legacy personal app data changed during the upgrade")
	}

	var installVersion string
	if err := ownerPool.QueryRow(ctx,
		`SELECT version FROM app_installs WHERE id = $1 AND org_id = $2 AND app_id = 'app-store'`,
		legacyInst, legacyOrgA).Scan(&installVersion); err != nil {
		t.Fatalf("read the legacy app install after the upgrade: %v", err)
	}
	if installVersion != "1.0.0" {
		t.Fatalf("legacy app install version = %q", installVersion)
	}

	// Release tables, columns, and the 47-app catalog are available.
	for _, table := range []string{
		"official_app_user_state",
		"workspace_activity_leases",
		"collaboration_rooms",
		"deck_create_receipts",
		"collaboration_room_whiteboards",
	} {
		var exists, rlsEnabled, canSelect bool
		if err := ownerPool.QueryRow(ctx, `
			SELECT to_regclass($1::text) IS NOT NULL,
			       COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass($1::text)), false),
			       CASE WHEN to_regclass($1::text) IS NULL THEN false
			            ELSE has_table_privilege('deos_app'::name, $1::text, 'SELECT'::text) END
		`, table).Scan(&exists, &rlsEnabled, &canSelect); err != nil {
			t.Fatal(err)
		}
		if !exists || !rlsEnabled || !canSelect {
			t.Fatalf("release table %s: exists=%t rls=%t select=%t", table, exists, rlsEnabled, canSelect)
		}
	}
	if err := ownerPool.QueryRow(ctx, `
		SELECT count(*) FROM pg_attribute
		WHERE attrelid = 'workspaces'::regclass
		  AND attname::text = ANY($1)
		  AND NOT attisdropped
	`, []string{
		"idle_timeout_seconds", "runtime_network_mode", "runtime_policy_revision",
		"idle_stop_generation", "idle_stop_retry_at", "runtime_network_pending",
	}).Scan(&legacyColumns); err != nil {
		t.Fatal(err)
	}
	if legacyColumns != 6 {
		t.Fatalf("release columns on workspaces = %d, want 6", legacyColumns)
	}

	// The release introduced these 47 apps at 1.0.0. Later migrations may add
	// more official-* apps, so only the named release entries are required here.
	expectedApps := []string{
		"official-handoff", "official-collaboration", "official-expert-distill",
		"official-employee-training", "official-enterprise-qa", "official-tender",
		"official-order-tracker", "official-ad-operations", "official-content",
		"official-geo", "official-campaign", "official-support",
		"official-customer-success", "official-contract-review", "official-finance",
		"official-data-analysis", "official-policy-intelligence", "official-government-writing",
		"official-presentation", "official-meeting", "official-multidimensional-table",
		"official-survey", "official-whiteboard", "official-diagram",
		"official-kanban", "official-sop", "official-customer-profile",
		"official-quote", "official-poster", "official-video-generation",
		"official-music", "official-screen-recorder", "official-video-editor",
		"official-hr", "official-expenses", "official-tower-rpg",
		"official-spoken-english", "official-campus-food", "official-accompaniment",
		"official-desktop-pet", "official-milk-tea", "official-sleep",
		"official-match-three", "official-gesture-tree", "official-research-writing",
		"official-three-kingdoms", "official-product-3d",
	}
	catalogCount, versionCount := qiyaoCatalogCounts(t, ctx, ownerPool, expectedApps)
	if catalogCount != len(expectedApps) || versionCount != len(expectedApps) {
		t.Fatalf("official catalog after upgrade: apps=%d versions=%d, want %d",
			catalogCount, versionCount, len(expectedApps))
	}

	// The application role still sees exactly its own tenant and owner.
	checkTenant := func(orgID string, wantWS, wantUsers, wantInstalls int, visibleWS string) error {
		return WithTenant(ctx, appPool, orgID, func(tx pgx.Tx) error {
			var workspaces, users, installs int
			if err := tx.QueryRow(ctx, `
				SELECT (SELECT count(*) FROM workspaces),
				       (SELECT count(*) FROM users),
				       (SELECT count(*) FROM app_installs)
			`).Scan(&workspaces, &users, &installs); err != nil {
				return err
			}
			if workspaces != wantWS || users != wantUsers || installs != wantInstalls {
				return fmt.Errorf("tenant %s sees workspaces=%d users=%d installs=%d, want %d/%d/%d",
					orgID, workspaces, users, installs, wantWS, wantUsers, wantInstalls)
			}
			var visible int
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM workspaces WHERE id = $1`, visibleWS).Scan(&visible); err != nil {
				return err
			}
			want := 1
			if orgID != legacyOrgA {
				want = 0
			}
			if visible != want {
				return fmt.Errorf("tenant %s sees %d rows for workspace %s, want %d", orgID, visible, visibleWS, want)
			}
			return nil
		})
	}
	if err := checkTenant(legacyOrgA, 1, 1, 1, legacyWorkspaceA); err != nil {
		t.Fatal(err)
	}
	if err := checkTenant(legacyOrgB, 1, 1, 0, legacyWorkspaceA); err != nil {
		t.Fatal(err)
	}
	checkPersonal := func(orgID, ownerID string, wantApps, wantRecords int) error {
		return WithPersonalAppOwner(ctx, appPool, orgID, ownerID, func(tx pgx.Tx) error {
			var apps, records int
			if err := tx.QueryRow(ctx, `
				SELECT (SELECT count(*) FROM personal_apps),
				       (SELECT count(*) FROM personal_app_records)
			`).Scan(&apps, &records); err != nil {
				return err
			}
			if apps != wantApps || records != wantRecords {
				return fmt.Errorf("personal app scope %s/%s sees apps=%d records=%d, want %d/%d",
					orgID, ownerID, apps, records, wantApps, wantRecords)
			}
			if wantApps == 0 {
				res, err := tx.Exec(ctx, `UPDATE personal_apps SET name = name WHERE id = $1`, legacyApp)
				if err != nil {
					return err
				}
				if res.RowsAffected() != 0 {
					return fmt.Errorf("personal app scope %s/%s updated %d foreign rows", orgID, ownerID, res.RowsAffected())
				}
			}
			return nil
		})
	}
	if err := checkPersonal(legacyOrgA, legacyUserA, 1, 1); err != nil {
		t.Fatal(err)
	}
	if err := checkPersonal(legacyOrgA, legacyUserB, 0, 0); err != nil {
		t.Fatal(err)
	}
	if err := checkPersonal(legacyOrgB, legacyUserB, 0, 0); err != nil {
		t.Fatal(err)
	}
	if err := checkPersonal(legacyOrgB, legacyUserA, 0, 0); err != nil {
		t.Fatal(err)
	}

	// A second pass must be a no-op: same ledger timestamps and catalog counts.
	if err := Migrate(ctx, ownerPool); err != nil {
		t.Fatalf("rerun the 47-app release migrations: %v", err)
	}
	retriedLedger := qiyaoMigrationLedger(t, ctx, ownerPool)
	if len(retriedLedger) != len(upgradedLedger) {
		t.Fatalf("retried migration ledger has %d entries, want %d", len(retriedLedger), len(upgradedLedger))
	}
	for version, applied := range upgradedLedger {
		if current, ok := retriedLedger[version]; !ok || !current.Equal(applied) {
			t.Fatalf("migration %s was applied again on retry", version)
		}
	}
	retriedCatalog, retriedVersions := qiyaoCatalogCounts(t, ctx, ownerPool, expectedApps)
	if retriedCatalog != catalogCount || retriedVersions != versionCount {
		t.Fatalf("catalog changed on retry: apps=%d versions=%d, want %d/%d",
			retriedCatalog, retriedVersions, catalogCount, versionCount)
	}
}

func qiyaoMigrationNames(t *testing.T) []string {
	t.Helper()
	entries, err := fs.ReadDir(migrations.FS, ".")
	if err != nil {
		t.Fatal(err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".sql") {
			names = append(names, entry.Name())
		}
	}
	return names
}

func qiyaoPreReleaseMigrations(t *testing.T) fs.FS {
	t.Helper()
	legacy := fstest.MapFS{}
	for _, name := range qiyaoMigrationNames(t) {
		if name >= qiyaoReleaseStartMigration {
			continue
		}
		data, err := migrations.FS.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		legacy[name] = &fstest.MapFile{Data: data}
	}
	return legacy
}

func qiyaoMigrationLedger(t *testing.T, ctx context.Context, pool *pgxpool.Pool) map[string]time.Time {
	t.Helper()
	rows, err := pool.Query(ctx, `SELECT version, applied_at FROM schema_migrations`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	ledger := make(map[string]time.Time)
	for rows.Next() {
		var version string
		var applied time.Time
		if err := rows.Scan(&version, &applied); err != nil {
			t.Fatal(err)
		}
		ledger[version] = applied
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return ledger
}

func qiyaoCatalogCounts(t *testing.T, ctx context.Context, pool *pgxpool.Pool, appIDs []string) (apps, versions int) {
	t.Helper()
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM apps
		WHERE id = ANY($1)
		  AND status = 'published'
		  AND distribution = 'builtin'
		  AND publisher = 'DEOS'
	`, appIDs).Scan(&apps); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM app_versions
		WHERE app_id = ANY($1) AND version = $2
	`, appIDs, qiyaoReleaseAppVersion).Scan(&versions); err != nil {
		t.Fatal(err)
	}
	return apps, versions
}
