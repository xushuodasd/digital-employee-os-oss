package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/deos/control-plane/internal/employee"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	handler, err := employee.NewWorkerHandler(os.Getenv("AI_GATEWAY_URL"), os.Getenv("QIYAO_WORKER_TOKEN"))
	if err != nil {
		logger.Error("configure Qiyao worker", "err", err)
		os.Exit(1)
	}
	addr := os.Getenv("QIYAO_WORKER_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8083"
	}
	server := &http.Server{
		Addr: addr, Handler: handler, ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 10 * time.Second, WriteTimeout: 125 * time.Second, IdleTimeout: 30 * time.Second,
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	serve := make(chan error, 1)
	go func() { serve <- server.ListenAndServe() }()
	logger.Info("Qiyao worker starting", "address", addr)
	select {
	case err := <-serve:
		if !errors.Is(err, http.ErrServerClosed) {
			logger.Error("Qiyao worker stopped", "err", err)
			os.Exit(1)
		}
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdown); err != nil {
			logger.Error("shutdown Qiyao worker", "err", err)
		}
	}
}
