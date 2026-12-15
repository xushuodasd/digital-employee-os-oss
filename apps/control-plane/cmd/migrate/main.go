package main

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"regexp"
	"time"

	"github.com/deos/control-plane/internal/config"
	"github.com/deos/control-plane/internal/db"
	"github.com/jackc/pgx/v5/pgxpool"
)

var productionPassword = regexp.MustCompile(`^[0-9a-fA-F]{64}$`)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	databaseURL, err := config.MigrationDatabaseURL()
	if err != nil {
		logger.Error("load migration database url", "err", err)
		os.Exit(1)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	pool, err := db.Open(ctx, databaseURL)
	if err != nil {
		logger.Error("connect database", "err", err)
		os.Exit(1)
	}
	defer pool.Close()

	if err := db.Migrate(ctx, pool); err != nil {
		logger.Error("apply migrations", "err", err)
		os.Exit(1)
	}
	if os.Getenv("DEOS_PRODUCTION") == "1" {
		if err := configureProduction(ctx, pool, os.Getenv("DEOS_APP_PASSWORD")); err != nil {
			logger.Error("configure production accounts", "err", err)
			os.Exit(1)
		}
	}
	logger.Info("migrations applied")
}

func configureProduction(ctx context.Context, pool *pgxpool.Pool, password string) error {
	if !productionPassword.MatchString(password) {
		return errors.New("DEOS_APP_PASSWORD must contain 64 hexadecimal characters")
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `
		UPDATE users SET status = 'disabled'
		WHERE lower(email) IN ('demo@deos.local', 'viewer@deos.local', 'other@deos.local',
			'member@deos.local', 'platform@deos.local')
		  AND status <> 'disabled'
	`); err != nil {
		return err
	}
	var statement string
	if err := tx.QueryRow(ctx, "SELECT format('ALTER ROLE deos_app PASSWORD %L', $1::text)", password).Scan(&statement); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, statement); err != nil {
		// The generated database statement contains a credential.
		return errors.New("could not set the database application role password")
	}
	return tx.Commit(ctx)
}
