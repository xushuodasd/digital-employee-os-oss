package main

import (
	"context"
	"flag"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/deos/control-plane/internal/bidsource"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/store"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	sourceName := flag.String("source", "ccgp", "bid source: ccgp or fixture")
	pages := flag.Int("pages", 1, "list pages to fetch")
	details := flag.Int("details", 10, "detail pages to enrich per run")
	delay := flag.Duration("delay", 1500*time.Millisecond, "delay between HTTP requests")
	baseURL := flag.String("base", "", "source base URL (default: auto https/http)")
	interval := flag.Duration("interval", 0, "repeat interval; 0 runs once")
	userAgent := flag.String("user-agent", "", "HTTP user agent")
	flag.Parse()

	databaseURL := os.Getenv("DATABASE_URL")
	if databaseURL == "" {
		logger.Error("DATABASE_URL is required")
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

	var source bidsource.Source
	switch *sourceName {
	case "ccgp":
		source = &bidsource.CCGP{
			BaseURL:     *baseURL,
			Pages:       *pages,
			DetailLimit: *details,
			Delay:       *delay,
			UserAgent:   *userAgent,
			Logger:      logger,
		}
	case "fixture":
		source = bidsource.Fixture{}
	default:
		logger.Error("unknown source", "source", *sourceName)
		os.Exit(1)
	}

	st := store.NewPostgres(pool)
	run := func() bool {
		notices, err := source.Fetch(ctx)
		if err != nil {
			logger.Error("fetch bids", "source", source.Name(), "err", err)
			return false
		}
		count, err := st.UpsertBidNotices(ctx, notices)
		if err != nil {
			logger.Error("persist bids", "source", source.Name(), "err", err)
			return false
		}
		logger.Info("bid collection finished",
			"source", source.Name(),
			"fetched", len(notices),
			"upserted", count,
		)
		return true
	}

	if *interval <= 0 {
		if !run() {
			os.Exit(1)
		}
		return
	}

	ticker := time.NewTicker(*interval)
	defer ticker.Stop()
	run()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			run()
		}
	}
}
