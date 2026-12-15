package testdb

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Open verifies both roles before any caller can migrate or reset fixtures.
func Open(t testing.TB) (*pgxpool.Pool, *pgxpool.Pool) {
	t.Helper()
	cfg, ready, err := parseConfiguration(os.Getenv(OwnerURLEnv), os.Getenv(AppURLEnv), os.Getenv(ProofEnv))
	if err != nil {
		t.Fatal(err)
	}
	if !ready {
		t.Skip("PostgreSQL integration test; run go run ./cmd/test-postgres")
	}

	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	owner, err := cfg.open(ctx, cfg.ownerURL, OwnerRole)
	if err != nil {
		t.Fatalf("verify disposable PostgreSQL owner connection: %v", err)
	}
	t.Cleanup(owner.Close)
	app, err := cfg.open(ctx, cfg.appURL, AppRole)
	if err != nil {
		t.Fatalf("verify disposable PostgreSQL application connection: %v", err)
	}
	t.Cleanup(app.Close)
	return owner, app
}

// Owner verifies the application connection even for owner-only fixtures.
func Owner(t testing.TB) *pgxpool.Pool {
	t.Helper()
	owner, _ := Open(t)
	return owner
}

func (cfg configuration) poolConfig(raw, role string) (*pgxpool.Config, error) {
	if os.Getenv("PGSERVICE") != "" {
		return nil, errors.New("PostgreSQL test connections require the runner's explicit connection settings")
	}
	poolConfig, err := pgxpool.ParseConfig(raw)
	if err != nil {
		return nil, errors.New("cannot parse verified test database connection")
	}
	connConfig := poolConfig.ConnConfig
	if connConfig.Host != "127.0.0.1" || connConfig.Port != cfg.port || connConfig.Database != cfg.database ||
		connConfig.User != role || connConfig.TLSConfig != nil || len(connConfig.Fallbacks) != 0 {
		return nil, errors.New("unexpected test database connection settings")
	}
	// Do not let inherited PostgreSQL startup settings change the role or
	// search path of fixture SQL.
	connConfig.RuntimeParams = nil
	poolConfig.MaxConns = 10
	poolConfig.MinConns = 0
	poolConfig.MinIdleConns = 0
	return poolConfig, nil
}

func (cfg configuration) open(ctx context.Context, raw, role string) (*pgxpool.Pool, error) {
	poolConfig, err := cfg.poolConfig(raw, role)
	if err != nil {
		return nil, err
	}
	poolConfig.AfterConnect = func(ctx context.Context, conn *pgx.Conn) error {
		var database, currentUser, sessionUser, proof string
		var bypassRLS bool
		err := conn.QueryRow(ctx, verifyDatabase).Scan(&database, &currentUser, &sessionUser, &proof, &bypassRLS)
		if err != nil || !matchesIdentity(cfg.database, role, cfg.proof, database, currentUser, sessionUser, proof) {
			return errors.New("test connection does not match the runner database proof and role")
		}
		if role == AppRole && bypassRLS {
			return errors.New("test application role must enforce row-level security")
		}
		return nil
	}

	pool, err := pgxpool.NewWithConfig(ctx, poolConfig)
	if err != nil {
		return nil, errors.New("cannot create test database pool")
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, errors.New("cannot authenticate and verify the disposable database; start it with ./cmd/test-postgres")
	}
	return pool, nil
}

const verifyDatabase = `
	SELECT current_database(), current_user, session_user,
	       COALESCE(pg_catalog.shobj_description(d.oid, 'pg_database'), ''),
	       r.rolsuper OR r.rolbypassrls
	FROM pg_catalog.pg_database AS d
	JOIN pg_catalog.pg_roles AS r ON r.rolname = current_user
	WHERE d.datname = current_database()
`
