package testdb

import "testing"

const (
	poolOwnerURL = "postgres://deos:fixture@127.0.0.1:49152/deos_test_9ba87eb6efaf94ad2c0e82c020606477?sslmode=disable"
	poolAppURL   = "postgres://deos_app:fixture@127.0.0.1:49152/deos_test_9ba87eb6efaf94ad2c0e82c020606477?sslmode=disable"
	poolProof    = "bec53349e9b20853770f2019a78a351a"
)

func TestPGXConfigUsesRunnerEndpointWithoutAnInheritedService(t *testing.T) {
	t.Setenv("PGSERVICE", "")
	t.Setenv("PGSERVICEFILE", "missing-service-file")
	t.Setenv("PGHOST", "example.invalid")
	t.Setenv("PGOPTIONS", "-c search_path=outside_fixture")
	cfg, _, err := parseConfiguration(poolOwnerURL, poolAppURL, poolProof)
	if err != nil {
		t.Fatal(err)
	}
	pool, err := cfg.poolConfig(cfg.appURL, AppRole)
	if err != nil {
		t.Fatal(err)
	}
	conn := pool.ConnConfig
	if conn.Host != "127.0.0.1" || conn.Port != 49152 || conn.User != "deos_app" ||
		conn.Database != "deos_test_9ba87eb6efaf94ad2c0e82c020606477" || len(conn.RuntimeParams) != 0 {
		t.Fatal("pgx parsed settings other than the runner's fixed endpoint and role")
	}
}

func TestPGXConfigRejectsInheritedServiceSelection(t *testing.T) {
	t.Setenv("PGSERVICE", "unrelated-service")
	t.Setenv("PGSERVICEFILE", "missing-service-file")
	cfg, _, err := parseConfiguration(poolOwnerURL, poolAppURL, poolProof)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := cfg.poolConfig(cfg.appURL, AppRole); err == nil {
		t.Fatal("unrelated libpq service can modify test database connection settings")
	}
}
