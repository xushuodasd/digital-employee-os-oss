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

	"github.com/deos/node-agent/internal/config"
	"github.com/deos/node-agent/internal/httpapi"
	"github.com/deos/node-agent/internal/runtime"
	"github.com/deos/node-agent/internal/volume"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	cfg, err := config.Load()
	if err != nil {
		logger.Error("load config", "err", err)
		os.Exit(1)
	}

	var programAIEgress *runtime.EgressRule
	if cfg.ProgramAIEgress != "" {
		programAIEgress, err = runtime.ParseProgramEgress(cfg.ProgramAIEgress)
		if err != nil {
			logger.Error("parse program AI egress", "err", err)
			os.Exit(1)
		}
	}

	manager, err := runtime.NewManager(runtime.Options{
		NodeID:                cfg.NodeID,
		StateDir:              cfg.StateDir,
		CPUMillis:             cfg.CPUMillis,
		MemoryMB:              cfg.MemoryMB,
		MaxWorkloads:          cfg.MaxWorkloads,
		DefaultMemoryLimitMB:  cfg.DefaultMemoryLimitMB,
		HealthInterval:        cfg.HealthInterval,
		MemorySampleInterval:  cfg.MemorySampleInterval,
		StartupTimeout:        cfg.StartupTimeout,
		StopTimeout:           cfg.StopTimeout,
		RestartBackoff:        cfg.RestartBackoff,
		CgroupMode:            cfg.CgroupMode,
		CgroupRoot:            cfg.CgroupRoot,
		WorkloadCPUMillis:     cfg.WorkloadCPUMillis,
		WorkloadPidsMax:       cfg.WorkloadPidsMax,
		Backend:               cfg.Backend,
		ContainerBin:          cfg.ContainerBin,
		ContainerPollInterval: cfg.ContainerPollInterval,
		WorkspaceNetworkBase:  cfg.WorkspaceNetworkBase,
		CNIConfDir:            cfg.CNIConfDir,
		CNIIPAMDir:            cfg.CNIIPAMDir,
		EgressUplink:          cfg.EgressUplink,
		ProgramAIEgress:       programAIEgress,
		WorkspaceStartTrace:   cfg.WorkspaceStartTrace,
		Logger:                logger,
	})
	if err != nil {
		logger.Error("initialise runtime", "err", err)
		os.Exit(1)
	}
	recovered, err := manager.Restore()
	if err != nil {
		logger.Error("restore workloads", "err", err)
		os.Exit(1)
	}

	var volumes *volume.Store
	if cfg.VolumeRoot != "" {
		volumes, err = volume.NewStore(cfg.VolumeRoot)
		if err != nil {
			logger.Error("initialise volumes", "err", err)
			os.Exit(1)
		}
	}

	srv := &http.Server{
		Addr:              cfg.HTTPAddr,
		Handler:           httpapi.NewRouter(logger, manager, cfg.InternalAPIToken, volumes),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       65 * time.Second,
		WriteTimeout:      65 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	go func() {
		logger.Info("node-agent listening", "addr", srv.Addr, "node_id", cfg.NodeID,
			"backend", cfg.Backend, "max_workloads", cfg.MaxWorkloads, "restored", recovered,
			"tls", cfg.TLSCertFile != "")
		var listenErr error
		if cfg.TLSCertFile != "" {
			listenErr = srv.ListenAndServeTLS(cfg.TLSCertFile, cfg.TLSKeyFile)
		} else {
			listenErr = srv.ListenAndServe()
		}
		if listenErr != nil && !errors.Is(listenErr, http.ErrServerClosed) {
			logger.Error("listen failed", "err", listenErr)
			os.Exit(1)
		}
	}()

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	<-ctx.Done()

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		logger.Error("http shutdown failed", "err", err)
	}
	if err := manager.Shutdown(shutdownCtx); err != nil {
		logger.Error("runtime shutdown failed", "err", err)
	}
	logger.Info("node-agent stopped")
}
