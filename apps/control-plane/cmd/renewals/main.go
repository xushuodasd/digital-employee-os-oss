package main

import (
	"context"
	"flag"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/store"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	interval := flag.Duration("interval", time.Hour, "repeat interval; 0 runs once")
	limit := flag.Int("limit", 200, "max subscriptions per run")
	flag.Parse()

	// 跨租户批处理需要绕过 RLS，使用表所有者连接；不要用租户应用角色运行本命令。
	databaseURL := os.Getenv("RENEWAL_DATABASE_URL")
	if databaseURL == "" {
		databaseURL = os.Getenv("MIGRATION_DATABASE_URL")
	}
	if databaseURL == "" {
		logger.Error("RENEWAL_DATABASE_URL or MIGRATION_DATABASE_URL is required (owner connection)")
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	startupCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	pool, err := db.Open(startupCtx, databaseURL)
	cancel()
	if err != nil {
		logger.Error("connect database", "err", err)
		os.Exit(1)
	}
	defer pool.Close()

	runner := store.NewAppRenewalRunner(pool)
	run := func() bool {
		report, err := runner.Run(ctx, time.Now().UTC(), *limit)
		if err != nil {
			logger.Error("app renewal finished with errors",
				"scanned", report.Scanned,
				"renewed", report.Renewed,
				"expired", report.Expired,
				"err", err,
			)
			return false
		}
		logger.Info("app renewal finished",
			"scanned", report.Scanned,
			"renewed", report.Renewed,
			"expired", report.Expired,
		)
		return true
	}

	if !run() && *interval <= 0 {
		os.Exit(1)
	}
	if *interval <= 0 {
		return
	}

	ticker := time.NewTicker(*interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			run()
		}
	}
}
