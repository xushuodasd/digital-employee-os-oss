package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
	"github.com/deos/control-plane/internal/cloudagent/queue"
	"github.com/deos/control-plane/internal/config"
	"github.com/deos/control-plane/internal/dailybrief"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/employee"
	"github.com/deos/control-plane/internal/feishu"
	"github.com/deos/control-plane/internal/httpapi"
	"github.com/deos/control-plane/internal/identity"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/programapp"
	"github.com/deos/control-plane/internal/report"
	"github.com/deos/control-plane/internal/safe"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/terminal"
	"github.com/deos/control-plane/internal/webaccess"
	"github.com/deos/control-plane/internal/workspace"
	"github.com/deos/control-plane/internal/workspaceai"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	cfg, err := config.Load()
	if err != nil {
		logger.Error("load config", "err", err)
		os.Exit(1)
	}
	// Keep the shared-token deployment working, but remind operators once that
	// the gateway and node-agent boundaries can now use separate tokens. Never
	// log token values.
	if cfg.InternalAPIToken != "" &&
		os.Getenv("GATEWAY_INTERNAL_TOKEN") == "" && os.Getenv("NODE_AGENT_TOKEN") == "" {
		logger.Warn(
			"internal service token is still shared across the gateway and node-agent boundaries; " +
				"set GATEWAY_INTERNAL_TOKEN and NODE_AGENT_TOKEN to reduce the blast radius of a leak",
		)
	}
	qiyaoWorker, err := employee.NewRemoteWorker(os.Getenv("QIYAO_WORKER_URL"), os.Getenv("QIYAO_WORKER_TOKEN"))
	if err != nil {
		logger.Error("configure Qiyao worker", "err", err)
		os.Exit(1)
	}

	brief, err := loadBriefConfig(cfg.SchedulerDatabaseURL)
	if err != nil {
		logger.Error("configure daily brief", "err", err)
		os.Exit(1)
	}

	startupCtx, cancelStartup := context.WithTimeout(context.Background(), 10*time.Second)
	pool, err := db.Open(startupCtx, cfg.DatabaseURL)
	if err == nil {
		if verifyErr := db.VerifyTenantRole(startupCtx, pool); verifyErr != nil {
			pool.Close()
			err = verifyErr
		}
	}
	cancelStartup()
	if err != nil {
		logger.Error("connect database failed", "err", err)
		os.Exit(1)
	}
	defer pool.Close()

	st := store.NewPostgres(pool)
	authManager := auth.NewManager(cfg.JWTSecret, cfg.TokenTTL)
	accountSessions := identity.New(pool)

	var briefStore *dailybrief.Store
	if brief.runner != nil {
		briefStore = dailybrief.NewStore(pool)
	}

	billingOperatorIDs := make([]string, 0, len(cfg.BillingOperatorIDs))
	for operatorID := range cfg.BillingOperatorIDs {
		billingOperatorIDs = append(billingOperatorIDs, operatorID)
	}
	workspaceOpts := []httpapi.Option{
		httpapi.WithWebhookAllowPrivate(cfg.DesktopWebhookAllowPrivate),
		httpapi.WithQiyaoCatalog(os.Getenv("QIYAO_CATALOG_DIR")),
		httpapi.WithCurrentAccount(),
		httpapi.WithAccountSessions(accountSessions, cfg.DesktopOffline),
		httpapi.WithQiyaoWorker(qiyaoWorker),
		httpapi.WithDailyBrief(briefStore, brief.mailer != nil),
		httpapi.WithQiyaoPilot(cfg.PilotEnforced, cfg.PilotOperatorIDs),
		httpapi.WithBillingTopUp(cfg.BillingTopUpMode, billingOperatorIDs),
		httpapi.WithPortalDownloadURL(cfg.PortalDownloadURL),
		httpapi.WithModelAdapterOperators(os.Getenv("DEOS_MODEL_OPERATOR_USER_IDS")),
		httpapi.WithAIEngineMode(cfg.AIEngineMode),
	}
	// 七曜巡星默认关闭。API 管理计划与运行记录，但不启动容器运行时；
	// 只有显式启用时才注册云端 Agent 的管理接口。DEOS_CLOUD_AGENT_ENABLED
	// 继续同时启用计划/运行接口与对话接口；独立开关只启用对话接口，用于同栈
	// 部署，计划/运行接口保持 503。
	cloudAgent, err := cloudAgentFlagsFromEnv(os.Getenv)
	if err != nil {
		logger.Error("configure cloud agent", "err", err)
		os.Exit(1)
	}
	if cloudAgent.Legacy {
		workspaceOpts = append(workspaceOpts, httpapi.WithCloudAgent(queue.NewStore(pool)))
	}
	if cloudAgent.Dialog {
		workspaceOpts = append(workspaceOpts, httpapi.WithCloudAgentDialog(dialogstore.New(pool)))
	}
	workspaceProfile := workspace.DefaultInteractiveProfile(cfg.WorkspaceImage)
	workspaceProfile, profileErr := workspace.ApplyNetworkConfig(
		workspaceProfile, cfg.WorkspaceNetworkMode, cfg.WorkspaceEgressAllowlist,
	)
	if profileErr != nil {
		logger.Error("configure workspace network", "err", profileErr)
		os.Exit(1)
	}
	var workspaceReconciler *workspace.Reconciler
	var programService *programapp.Service
	if cfg.NodeAgentURL != "" {
		nodeClient, err := nodeagent.NewClient(cfg.NodeAgentURL, cfg.NodeAgentToken, nil)
		if err != nil {
			logger.Error("configure node agent failed", "err", err)
			os.Exit(1)
		}
		nodeID := cfg.WorkspaceNodeID
		if nodeID == "" {
			if info, err := nodeClient.GetNode(context.Background()); err == nil && info.NodeID != "" {
				nodeID = info.NodeID
			}
		}
		workspaceReconciler = &workspace.Reconciler{
			Store: st, Runtime: nodeClient, Volumes: nodeClient, Profile: workspaceProfile, NodeID: nodeID, Logger: logger,
			AIProxyURL: cfg.AIProxyURL, AIDefaultModel: cfg.AIDefaultModel,
		}
		workspaceOpts = append(workspaceOpts, httpapi.WithWorkspaceReconciler(workspaceReconciler, cfg.NodeAgentURL))
		if image := strings.TrimSpace(os.Getenv("DEOS_QIYAO_PROGRAM_IMAGE")); image != "" {
			programs, err := programapp.New(nodeClient, image)
			if err != nil {
				logger.Error("configure personal program runtime", "err", err)
				os.Exit(1)
			}
			programs.Logger = logger
			programService = programs
			workspaceOpts = append(workspaceOpts, httpapi.WithPersonalProgramLauncher(
				func(ctx context.Context, app domain.PersonalApp, versionID, digest string, preview bool) (string, error) {
					project := programapp.Project{
						OrgID: app.OrgID, WorkspaceID: app.WorkspaceID, AppID: app.ID,
						VersionID: versionID, ProgramID: app.ID,
					}
					if preview {
						return programService.StartPreview(ctx, project, digest)
					}
					return programService.Start(ctx, project, digest)
				},
				programapp.Port,
			), httpapi.WithPersonalProgramStopper(func(ctx context.Context, app domain.PersonalApp, versionID, digest string) error {
				return programs.RemoveVersionWorkloads(ctx, programapp.Project{
					OrgID: app.OrgID, WorkspaceID: app.WorkspaceID, AppID: app.ID, VersionID: versionID,
				}, digest)
			}))
		}
	} else {
		workspaceOpts = append(workspaceOpts, httpapi.WithWorkspaceRuntime(nil, nil, workspaceProfile, cfg.WorkspaceNodeID, ""))
	}
	workspaceOpts = append(workspaceOpts, httpapi.WithTerminalHub(terminal.NewHub()), httpapi.WithTerminalEnabled(cfg.WorkspaceTerminalEnabled))
	workspaceOpts = append(workspaceOpts, httpapi.WithWorkspaceIdleConfigured(cfg.SchedulerDatabaseURL != ""))
	if cfg.WorkspaceWebOrigin != "" {
		workspaceOpts = append(workspaceOpts, httpapi.WithWorkspaceWeb(cfg.WorkspaceWebOrigin),
			httpapi.WithPersonalProgramFrameOrigin(cfg.PersonalProgramFrameOrigin))
	}

	webService := webaccess.New(webaccess.Config{
		AllowHTTP:              cfg.WebFetchAllowHTTP,
		AllowedPorts:           cfg.WebFetchAllowedPorts,
		MaxBytes:               cfg.WebFetchMaxBytes,
		Timeout:                cfg.WebFetchTimeout,
		Concurrency:            cfg.WebFetchConcurrency,
		DailyBytesPerWorkspace: cfg.WebFetchDailyBytesPerWorkspace,
		SaveMaxBytes:           cfg.WebSaveMaxBytes,
		UserAgent:              cfg.WebFetchUserAgent,
	})
	workspaceOpts = append(workspaceOpts, httpapi.WithWebAccess(webService, cfg.WebAccessDisabled, cfg.WebSaveMaxBytes))

	// 工作区 AI 代理使用独立监听地址，不复用管理 API 端口。未配置 AI_PROXY_ADDR
	// 时既不启动代理监听，也不要求注入密钥；管理端密钥接口保持 503。
	var aiProxySrv *http.Server
	if cfg.AIProxyAddr != "" {
		sealer, err := workspaceai.NewSealer(cfg.WorkspaceAIKeyMasterKey)
		if err != nil {
			logger.Error("configure workspace AI sealer", "err", err)
			os.Exit(1)
		}
		aiKeys := workspaceai.NewService(st, st, sealer)
		workspaceOpts = append(workspaceOpts, httpapi.WithWorkspaceAIKeys(aiKeys))
		if workspaceReconciler != nil {
			workspaceReconciler.AIKeys = aiKeys
		}
		// 程序容器与工作区共用同一个密钥服务和部署配置；未配置代理时保持
		// 字段为零值，程序容器继续零出网且不注入 AI 环境。
		if programService != nil {
			programService.AIKeys = aiKeys
			programService.AIProxyURL = cfg.AIProxyURL
			programService.AIDefaultModel = cfg.AIDefaultModel
		}
		aiProxySrv = &http.Server{
			Addr: cfg.AIProxyAddr,
			Handler: httpapi.NewAIProxyRouter(
				logger, st, authManager, aiKeys, cfg.GatewayInternalToken, cfg.AIGatewayURL, cfg.AIDefaultModel,
			),
			ReadHeaderTimeout: 5 * time.Second,
			ReadTimeout:       60 * time.Second,
			// WriteTimeout 必须为 0：流式响应在两次写入之间可能长时间停顿。
			WriteTimeout: 0,
			IdleTimeout:  60 * time.Second,
		}
	} else {
		logger.Info("workspace and program AI injection disabled", "reason", "AI_PROXY_ADDR is not set")
	}

	srv := &http.Server{
		Addr: cfg.HTTPAddr,
		Handler: httpapi.NewRouter(
			logger, st, authManager, cfg.GatewayInternalToken, cfg.MarginAlertPercent, cfg.AIGatewayURL,
			append(workspaceOpts, httpapi.WithNodeAgentToken(cfg.NodeAgentToken))...,
		),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      180 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	go func() {
		logger.Info("control-plane listening", "addr", srv.Addr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("listen failed", "err", err)
			os.Exit(1)
		}
	}()

	if aiProxySrv != nil {
		go func() {
			logger.Info("workspace AI proxy listening", "addr", aiProxySrv.Addr)
			if err := aiProxySrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				logger.Error("workspace AI proxy listen failed", "err", err)
				os.Exit(1)
			}
		}()
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if workspaceReconciler != nil && cfg.SchedulerDatabaseURL == "" {
		logger.Info("automatic workspace idle stop unavailable", "reason", "scheduler database is not configured")
	}
	safe.Go(logger, "account session pruning", func() {
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for {
			pruneCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
			if err := accountSessions.Prune(pruneCtx); err != nil && ctx.Err() == nil {
				logger.Warn("prune account sessions", "err", err)
			}
			cancel()
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	})

	// 员工调度需要跨租户扫描到期任务，必须使用表所有者连接（绕过 RLS）。
	// 未配置时跳过内置调度器，运行记录仍可通过手动触发产生。
	if cfg.SchedulerDatabaseURL != "" {
		claimCtx, cancelClaim := context.WithTimeout(context.Background(), 10*time.Second)
		schedulerPool, err := db.Open(claimCtx, cfg.SchedulerDatabaseURL)
		cancelClaim()
		if err != nil {
			logger.Error("connect scheduler database failed", "err", err)
			os.Exit(1)
		}
		defer schedulerPool.Close()

		if workspaceReconciler != nil {
			idle := workspace.IdleSweeper{Store: st, Reconciler: workspaceReconciler}
			safe.Go(logger, "workspace idle sweeper", func() {
				idle.Run(ctx, store.NewPostgres(schedulerPool), logger)
			})
		}

		safe.Go(logger, "stale billing hold recovery", func() {
			ticker := time.NewTicker(5 * time.Minute)
			defer ticker.Stop()
			for {
				recoveryCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
				count, err := st.RecoverStaleBillingHolds(recoveryCtx, schedulerPool)
				cancel()
				if err != nil && ctx.Err() == nil {
					logger.Warn("recover stale billing holds", "err", err)
				}
				if count > 0 {
					logger.Info("released stale billing holds", "count", count)
				}
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
				}
			}
		})

		desktopScheduler := store.NewEmployeeScheduler(schedulerPool)
		safe.Go(logger, "desktop task recovery", func() {
			recoverDesktopTasks(ctx, logger, time.Minute, desktopScheduler.FailStaleDesktopTasks)
		})

		scheduler := employee.NewScheduler(
			store.NewEmployeeScheduler(schedulerPool),
			httpapi.NewEmployeeRunner(st, cfg.AIGatewayURL),
			authManager,
			logger,
			cfg.SchedulerInterval,
		)
		safe.Go(logger, "employee scheduler", func() {
			scheduler.Run(ctx)
		})

		if brief.runner != nil {
			briefScheduler := dailybrief.NewScheduler(dailybrief.NewSchedulerStore(schedulerPool), brief.runner,
				brief.mailer, logger, brief.concurrency)
			safe.Go(logger, "daily brief scheduler", func() {
				briefScheduler.Run(ctx)
			})
		}

		// M10.6：定时生成经营周报/月报，并重试飞书投递。
		// 使用管理员连接跨租户扫描汇报设置与待投递记录。
		reportScheduler := report.NewScheduler(
			store.NewPostgres(schedulerPool),
			feishu.NewClient(cfg.DesktopWebhookAllowPrivate),
			logger,
			10*time.Minute,
			time.Minute,
		)
		safe.Go(logger, "report scheduler", func() {
			reportScheduler.Run(ctx)
		})

		// M10.4：定期回收到期的临时角色授权。令牌在到期时也会立即失效，
		// 这里负责清理授权记录并写入审计，避免过期数据长期堆积。
		safe.Go(logger, "expired role assignment cleanup", func() {
			ticker := time.NewTicker(5 * time.Minute)
			defer ticker.Stop()
			for {
				cleanupCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
				count, err := store.ExpireRoleAssignments(cleanupCtx, schedulerPool, time.Now().UTC())
				cancel()
				if err != nil {
					logger.Warn("expire role assignments failed", "err", err)
				} else if count > 0 {
					logger.Info("expired role assignments", "count", count)
				}
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
				}
			}
		})
	} else {
		logger.Info("employee scheduler disabled: SCHEDULER_DATABASE_URL is empty")
	}

	<-ctx.Done()

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var shutdownErr error
	if err := srv.Shutdown(shutdownCtx); err != nil {
		shutdownErr = errors.Join(shutdownErr, fmt.Errorf("control-plane: %w", err))
	}
	if aiProxySrv != nil {
		if err := aiProxySrv.Shutdown(shutdownCtx); err != nil {
			shutdownErr = errors.Join(shutdownErr, fmt.Errorf("workspace AI proxy: %w", err))
		}
	}
	if shutdownErr != nil {
		logger.Error("shutdown failed", "err", shutdownErr)
	}
	logger.Info("control-plane stopped")
}

// cloudAgentFlags describes which 七曜巡星 APIs the control plane exposes.
// Legacy (DEOS_CLOUD_AGENT_ENABLED) keeps its original both-APIs meaning, while
// Dialog (DEOS_CLOUD_AGENT_DIALOG_ENABLED) can opt into conversational turns
// without enabling plan/run management.
type cloudAgentFlags struct {
	Legacy bool
	Dialog bool
}

// cloudAgentFlagsFromEnv treats unset values as disabled, rejects any explicit
// value that is not a valid boolean, and lets the legacy switch keep enabling
// both API families.
func cloudAgentFlagsFromEnv(getenv func(string) string) (cloudAgentFlags, error) {
	legacy, err := cloudAgentEnabled(getenv)
	if err != nil {
		return cloudAgentFlags{}, err
	}
	dialog, err := booleanEnv(getenv, "DEOS_CLOUD_AGENT_DIALOG_ENABLED")
	if err != nil {
		return cloudAgentFlags{}, err
	}
	return cloudAgentFlags{Legacy: legacy, Dialog: legacy || dialog}, nil
}

func booleanEnv(getenv func(string) string, key string) (bool, error) {
	raw := strings.TrimSpace(getenv(key))
	if raw == "" {
		return false, nil
	}
	enabled, err := strconv.ParseBool(raw)
	if err != nil {
		return false, fmt.Errorf("%s must be a boolean", key)
	}
	return enabled, nil
}

// cloudAgentEnabled preserves the original legacy-only helper. Unset stays
// disabled and the legacy switch keeps enabling both API families.
func cloudAgentEnabled(getenv func(string) string) (bool, error) {
	return booleanEnv(getenv, "DEOS_CLOUD_AGENT_ENABLED")
}
