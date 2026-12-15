package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/deos/agentd/internal/agent"
	"github.com/deos/agentd/internal/config"
	"github.com/deos/agentd/internal/httpapi"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	configPath := flag.String("config", defaultConfigPath(), "path to agentd config JSON")
	flag.Parse()

	cfg, err := config.Load(*configPath)
	if err != nil {
		logger.Error("load config", "err", err)
		os.Exit(1)
	}
	instance, err := agent.New(cfg)
	if err != nil {
		logger.Error("initialise agent", "err", err)
		os.Exit(1)
	}

	listener, err := net.Listen("tcp", cfg.HTTPAddr)
	if err != nil {
		logger.Error("listen", "addr", cfg.HTTPAddr, "err", err)
		os.Exit(1)
	}
	address := listener.Addr().String()
	if cfg.ReadyFile != "" {
		if err := writeReadyFile(cfg.ReadyFile, address); err != nil {
			logger.Error("write ready file", "err", err)
			_ = listener.Close()
			os.Exit(1)
		}
	}

	server := &http.Server{
		Handler:           httpapi.NewRouter(logger, instance),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	go func() {
		logger.Info("agentd listening",
			"addr", address,
			"tenant_id", cfg.TenantID,
			"employee_set", cfg.EmployeeSet,
			"employees", len(cfg.Employees),
			"skills", len(cfg.Skills),
		)
		if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("serve failed", "err", err)
			os.Exit(1)
		}
	}()

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	<-ctx.Done()

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		logger.Error("shutdown failed", "err", err)
	}
	if cfg.ReadyFile != "" {
		_ = os.Remove(cfg.ReadyFile)
	}
	logger.Info("agentd stopped")
}

func defaultConfigPath() string {
	if value := strings.TrimSpace(os.Getenv("AGENTD_CONFIG")); value != "" {
		return value
	}
	return "./agentd.json"
}

func writeReadyFile(path, address string) error {
	if dir := filepath.Dir(path); dir != "." {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return fmt.Errorf("create ready dir: %w", err)
		}
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(address+"\n"), 0o640); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
