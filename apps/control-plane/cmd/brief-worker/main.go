package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/deos/control-plane/internal/briefworker"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stderr, nil))
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	var err error
	switch {
	case len(os.Args) == 1 || (len(os.Args) == 2 && os.Args[1] == "work"):
		err = work(ctx)
	case len(os.Args) == 2 && os.Args[1] == "serve":
		err = serve(ctx, logger)
	default:
		err = errors.New("usage: brief-worker [work|serve]")
	}
	if err != nil {
		logger.Error("daily brief worker stopped", "err", err)
		os.Exit(1)
	}
}

func work(ctx context.Context) error {
	input, err := briefworker.ReadInput(os.Stdin)
	if err != nil {
		return err
	}
	sources, err := briefworker.ParseSources(os.Getenv("DEOS_BRIEF_SOURCES"), os.Getenv("DEOS_BRIEF_ALLOW_HTTP") == "1")
	if err != nil {
		return err
	}
	workCtx, cancel := context.WithTimeout(ctx, briefworker.RunTimeout)
	defer cancel()
	encoder := json.NewEncoder(os.Stdout)
	return briefworker.Work(workCtx, sources, input.Topic, func(event briefworker.Event) error {
		return encoder.Encode(event)
	})
}

func serve(ctx context.Context, logger *slog.Logger) error {
	handler, err := briefworker.NewRunner()
	if err != nil {
		return err
	}
	addr := os.Getenv("DEOS_BRIEF_RUNNER_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8094"
	}
	server := &http.Server{
		Addr:              addr,
		Handler:           handler,
		BaseContext:       func(_ net.Listener) context.Context { return ctx },
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      briefworker.RunTimeout + 8*time.Second,
		IdleTimeout:       30 * time.Second,
	}
	stopped := make(chan error, 1)
	go func() { stopped <- server.ListenAndServe() }()
	logger.Info("daily brief runner ready to listen", "address", addr)
	select {
	case err := <-stopped:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		return server.Shutdown(shutdown)
	}
}
