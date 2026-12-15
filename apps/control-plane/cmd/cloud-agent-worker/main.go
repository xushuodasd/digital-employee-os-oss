package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/mail"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/browserpage"
	"github.com/deos/control-plane/internal/cloudagent/dialog"
	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
	"github.com/deos/control-plane/internal/cloudagent/engine"
	"github.com/deos/control-plane/internal/cloudagent/queue"
	"github.com/deos/control-plane/internal/cloudagent/tools"
	"github.com/deos/control-plane/internal/config"
	"github.com/deos/control-plane/internal/dailybrief"
	"github.com/deos/control-plane/internal/db"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/programapp"
	"github.com/deos/control-plane/internal/safe"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/workspace"
	"github.com/deos/control-plane/internal/workspaceai"
)

const (
	startupTimeout     = 10 * time.Second
	adapterCallTimeout = 5 * time.Second

	// gatewayTaskTTL is deliberately short: the token only authorizes model
	// turns for one execution container and is never stored in the runner.
	gatewayTaskTTL = 2 * time.Minute
)

var (
	errInvalidRun       = errors.New("run specification is invalid")
	errInvalidRecipient = errors.New("run recipient must be the owner's verified email")
)

// Fixed, user-visible run failure reasons. They classify a trusted tool stage
// without copying the underlying provider, URL, path, key, or runner-supplied
// text into the durable run record.
const (
	reasonSourceUnavailable  = "授权来源不可用"
	reasonNetworkBlocked     = "工作区网络策略阻止访问来源"
	reasonModelUnavailable   = "模型不可用或调用失败"
	reasonVolumeUnavailable  = "文件或卷不可用"
	reasonBillingUnavailable = "官方模型余额或额度不足"
	reasonToolFailed         = "工具执行失败"
)

// executionAdapter is the trusted boundary between the durable run queue and
// one short-lived execution container. It validates the owner, workspace, node
// binding, and lease, then exposes only the authorized tool broker to the
// runner. It never hands the container the database owner connection, internal
// token, JWT secret, SMTP credentials, or container runtime.
type executionAdapter struct {
	store     *store.Postgres
	scheduler *queue.SchedulerStore
	volumes   nodeagent.Volumes
	container engine.Container
	auth      *auth.Manager
	logger    *slog.Logger

	nodeID string

	sourcesJSON   string
	privateEgress *nodeagent.NetworkPolicy
	allowHTTP     bool
	gatewayURL    string
	gatewayModel  string
	officialModel *dialogofficial.Client
	// retryOfficialModel is the dedicated daily-brief client that opts into the
	// gateway's single retry after an explicit upstream HTTP 503. It stays nil
	// unless the operator explicitly certified the relay and set the worker
	// configuration value.
	retryOfficialModel *dialogofficial.Client
	mailer             *dailybrief.Mailer
}

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	// Docker uses this bounded probe after startup. It exercises the same
	// configuration, scheduler database, and node-agent identity checks as
	// startup, so a container is healthy only while both dependencies are
	// reachable. It never starts a worker, claims a job, or opens a port.
	if len(os.Args) == 2 && os.Args[1] == "healthcheck" {
		if err := healthcheck(); err != nil {
			logger.Error("healthcheck failed", "err", err)
			os.Exit(1)
		}
		return
	}

	cfg, err := Load()
	if err != nil {
		logger.Error("load config", "err", err)
		os.Exit(1)
	}

	startupCtx, cancelStartup := context.WithTimeout(context.Background(), startupTimeout)
	pool, err := db.Open(startupCtx, cfg.SchedulerDatabaseURL)
	if err != nil {
		cancelStartup()
		logger.Error("connect scheduler database failed")
		os.Exit(1)
	}
	defer pool.Close()

	nodeClient, err := nodeagent.NewClient(cfg.NodeAgentURL, cfg.NodeAgentToken, nil)
	if err != nil {
		cancelStartup()
		logger.Error("configure node agent failed")
		os.Exit(1)
	}
	nodeInfo, err := nodeClient.GetNode(startupCtx)
	if err != nil {
		cancelStartup()
		logger.Error("read node identity failed")
		os.Exit(1)
	}
	cancelStartup()

	pgStore := store.NewPostgres(pool)

	// One sealer and one key service serve both workspace and program AI
	// injection. When AI_PROXY_URL is unset the worker leaves both nil and the
	// containers keep running without AI environment.
	var aiKeys *workspaceai.Service
	if cfg.AIProxyURL != "" {
		sealer, err := workspaceai.NewSealer(cfg.WorkspaceAIKeyMasterKey)
		if err != nil {
			logger.Error("configure workspace AI sealer", "err", err)
			os.Exit(1)
		}
		aiKeys = workspaceai.NewService(pgStore, pgStore, sealer)
	} else {
		logger.Info("workspace and program AI injection disabled", "reason", "AI_PROXY_URL is not set")
	}

	// The conversational engine shares the durable database, workspace volumes,
	// and node identity with the V0 worker. Every dialog turn invokes the
	// tenant's official model catalog through either the managed public Qiyao
	// binding or the trusted internal gateway, which owns metering and
	// settlement; the dialog path never mints or attaches a platform JWT.
	var dialogModel dialog.ChatModel
	dialogRoute := "internal"
	if cfg.DialogAccountFile != "" {
		dialogRoute = "public"
		dialogModel, err = dialogofficial.NewPublic(cfg.DialogAccountFile, cfg.DialogModelID, logger)
	} else {
		dialogModel, err = dialogofficial.New(cfg.AIGatewayURL, cfg.GatewayInternalToken, cfg.DialogModelID, dialogofficial.WithCompleteAction())
	}
	if err != nil {
		logger.Error("configure dialog model", "err", err)
		os.Exit(1)
	}
	dialogStore := dialogstore.New(pool)
	personalAppEnabled, _ := strconv.ParseBool(strings.TrimSpace(os.Getenv("DEOS_PERSONAL_APP_BUILD_ENABLED")))
	aiEngineMode, err := config.AIEngineModeFromEnv()
	if err != nil {
		logger.Error("configure AI engine mode", "err", err)
		os.Exit(1)
	}
	var personalAppDrafts dialog.PersonalAppDraftWriter
	if personalAppEnabled {
		personalAppDrafts = personalAppDraftWriter{store: dialogStore}
	}
	var programRuntime dialog.PersonalProgramRuntime
	var workspaceProgramCheck dialog.WorkspaceProgramCheck
	if image := strings.TrimSpace(os.Getenv("DEOS_QIYAO_PROGRAM_IMAGE")); image != "" {
		programs, err := programapp.New(nodeClient, image)
		if err != nil {
			logger.Error("configure Linux program runtime", "err", err)
			os.Exit(1)
		}
		programs.Logger = logger
		if aiKeys != nil {
			programs.AIKeys = aiKeys
			programs.AIProxyURL = cfg.AIProxyURL
			programs.AIDefaultModel = cfg.AIDefaultModel
		}
		programRuntime = programs
		workspaceProgramCheck = programs.CheckWorkspaceSource
	}
	// Dialog search and scheduled briefs use the same operator-selected feeds.
	var sourcesJSON string
	if len(cfg.Sources) != 0 {
		raw, err := json.Marshal(cfg.Sources)
		if err != nil {
			logger.Error("encode permitted sources", "err", err)
			os.Exit(1)
		}
		sourcesJSON = string(raw)
	}
	var browserCapture dialog.BrowserCapture
	browserImage := strings.TrimSpace(os.Getenv("DEOS_QIYAO_BROWSER_IMAGE"))
	browserTargets := strings.TrimSpace(os.Getenv("DEOS_QIYAO_BROWSER_TARGETS"))
	if browserImage != "" || browserTargets != "" {
		egress, err := workspace.NetworkPolicyFromConfig(os.Getenv("WORKSPACE_NETWORK_MODE"), os.Getenv("WORKSPACE_EGRESS_ALLOWLIST"))
		if err != nil {
			logger.Error("configure browser deployment network policy", "err", err)
			os.Exit(1)
		}
		browser, err := browserpage.New(nodeClient, browserpage.Config{
			Image: browserImage, TargetsJSON: browserTargets, AllowHTTP: cfg.AllowHTTP, DeploymentPolicy: egress,
		})
		if err != nil {
			logger.Error("configure isolated browser", "err", err)
			os.Exit(1)
		}
		browserCapture = func(ctx context.Context, job dialog.Job, destination string, verify func(context.Context) error) (browserpage.Snapshot, error) {
			return browser.Capture(ctx, browserpage.Scope{OrgID: job.OrgID, OwnerID: job.OwnerID, WorkspaceID: job.WorkspaceID, RunID: job.RunID},
				destination, func(ctx context.Context) (workspace.RuntimePolicy, error) {
					if err := verify(ctx); err != nil {
						return workspace.RuntimePolicy{}, err
					}
					callCtx, cancel := context.WithTimeout(ctx, adapterCallTimeout)
					defer cancel()
					return pgStore.GetWorkspaceRuntimePolicy(callCtx, job.OrgID, job.WorkspaceID)
				})
		}
	}
	// In workspace mode the per-user engine streams into the user's own
	// workspace container. The host reuses the worker's database and node
	// client; every other mode keeps the local node process and leaves it nil.
	var engineHost dialog.EngineHost
	if aiEngineMode == "workspace" {
		// Source the same image and network variables as the control plane. An
		// unset image aborts startup instead of defaulting to a different image
		// than the API, which would recreate user containers on profile drift.
		profile, profileErr := workspace.InteractiveProfileFromEnv(os.Getenv)
		if profileErr != nil {
			logger.Error("configure workspace profile", "err", profileErr)
			os.Exit(1)
		}
		reconciler := &workspace.Reconciler{
			Store: pgStore, Runtime: nodeClient, Volumes: nodeClient,
			Profile: profile, NodeID: nodeInfo.NodeID, Logger: logger,
		}
		if aiKeys != nil {
			reconciler.AIKeys = aiKeys
			reconciler.AIProxyURL = cfg.AIProxyURL
			reconciler.AIDefaultModel = cfg.AIDefaultModel
		}
		engineHost = &dialog.WorkspaceEngineHost{
			Directory: pgStore, Policies: pgStore, Activities: pgStore, Releaser: pgStore,
			Reconciler: reconciler, Locks: pgStore, Runtime: nodeClient, Logger: logger,
		}
	}
	var planReader dialog.PlanRunReader
	if cfg.PlansAPIEnabled {
		planReader = queue.NewStore(pool)
	}
	dialogWorker, err := dialog.NewWorker(dialog.WorkerConfig{
		Store:                 dialogStore,
		Directory:             pgStore,
		Volumes:               nodeClient,
		Model:                 dialogModel,
		PilotEnforced:         cfg.PilotEnforced,
		NodeID:                nodeInfo.NodeID,
		PersonalAppDrafts:     personalAppDrafts,
		QiyaoAIEngineEnabled:  config.AIEngineEnabled(aiEngineMode),
		AIEngineMode:          aiEngineMode,
		EngineHost:            engineHost,
		ProgramRuntime:        programRuntime,
		WorkspaceProgramCheck: workspaceProgramCheck,
		BrowserCapture:        browserCapture,
		PlansAndRuns:          planReader,
		SearchSources: dialog.SourceSearchConfig{
			SourcesJSON: sourcesJSON, AllowHTTP: cfg.AllowHTTP, PrivateEgress: cfg.WorkspaceEgress,
			ReadPolicy: pgStore.GetWorkspaceRuntimePolicy,
		},
		Logger: logger,
	})
	if err != nil {
		logger.Error("configure dialog worker", "err", err)
		os.Exit(1)
	}

	// The legacy plan/run path starts only in both mode. A dialog-only process
	// never probes the container runtime, reads an execution image, builds a
	// mailer, or creates platform gateway tokens.
	var worker *queue.Worker
	if cfg.Mode == ModeBoth {
		container, err := engine.NewContainer(cfg.Runtime, cfg.Image)
		if err != nil {
			logger.Error("configure execution container", "err", err)
			os.Exit(1)
		}

		// NewMailer returns nil when delivery is not configured. Keep the
		// interface nil in that case so the tool broker does not advertise a
		// mailer.
		var mailer *dailybrief.Mailer
		if cfg.SMTP.Address != "" || cfg.SMTP.From != "" || cfg.SMTP.Username != "" || cfg.SMTP.Password != "" {
			mailer, err = dailybrief.NewMailer(
				cfg.SMTP.Address, cfg.SMTP.From, cfg.SMTP.Username, cfg.SMTP.Password, cfg.SMTP.AllowInsecure,
			)
			if err != nil {
				logger.Error("configure delivery mailer", "err", err)
				os.Exit(1)
			}
		}

		adapter := &executionAdapter{
			store:         pgStore,
			scheduler:     queue.NewSchedulerStore(pool),
			volumes:       nodeClient,
			container:     container,
			logger:        logger,
			nodeID:        nodeInfo.NodeID,
			sourcesJSON:   sourcesJSON,
			privateEgress: cfg.WorkspaceEgress,
			allowHTTP:     cfg.AllowHTTP,
			mailer:        mailer,
		}
		if cfg.ModelRoute == modelRouteOfficial {
			// The default scheduled client never asks for the extra call. The
			// dedicated retry client exists only when the operator explicitly
			// certified that the configured relay rejects before acceptance.
			adapter.officialModel, err = dialogofficial.New(cfg.AIGatewayURL, cfg.GatewayInternalToken, cfg.ModelID)
			if err != nil {
				logger.Error("configure official scheduled model", "err", err)
				os.Exit(1)
			}
			if cfg.RetryScheduledModelOnUnavailable {
				adapter.retryOfficialModel, err = dialogofficial.New(
					cfg.AIGatewayURL, cfg.GatewayInternalToken, cfg.ModelID,
					dialogofficial.WithUpstreamUnavailableRetry(),
				)
				if err != nil {
					logger.Error("configure official scheduled retry model", "err", err)
					os.Exit(1)
				}
			}
		} else {
			adapter.auth = auth.NewManager(cfg.JWTSecret, gatewayTaskTTL)
			adapter.gatewayURL = cfg.AIGatewayURL
			adapter.gatewayModel = cfg.ModelID
		}
		worker = queue.NewWorker(adapter.scheduler, adapter.execute, queue.WithWorkerLogger(logger))
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	logger.Info("cloud agent worker starting", "node_id", nodeInfo.NodeID, "mode", cfg.Mode,
		"runtime", cfg.Runtime, "dialog_route", dialogRoute, "scheduled_model_route", cfg.ModelRoute,
		"scheduled_model_retry", cfg.RetryScheduledModelOnUnavailable)
	var workers sync.WaitGroup
	workers.Add(1)
	safe.Go(logger, "cloud agent worker", func() {
		defer workers.Done()
		dialogWorker.Run(ctx)
	})
	if worker != nil {
		workers.Add(1)
		safe.Go(logger, "cloud agent worker", func() {
			defer workers.Done()
			worker.Run(ctx)
		})
	}
	workers.Wait()
	logger.Info("cloud agent worker stopped")
}

// healthcheck reports whether the worker's required dependencies are reachable.
// The context bounds every dependency call, including the node-agent HTTP
// client's own 30-second timeout, so Docker never waits on a stuck probe.
func healthcheck() error {
	cfg, err := Load()
	if err != nil {
		return err
	}

	ctx, cancel := context.WithTimeout(context.Background(), startupTimeout)
	defer cancel()

	pool, err := db.Open(ctx, cfg.SchedulerDatabaseURL)
	if err != nil {
		return errors.New("scheduler database is unavailable")
	}
	defer pool.Close()

	nodeClient, err := nodeagent.NewClient(cfg.NodeAgentURL, cfg.NodeAgentToken, nil)
	if err != nil {
		return errors.New("node agent configuration is invalid")
	}
	if _, err := nodeClient.GetNode(ctx); err != nil {
		return errors.New("node agent is unavailable")
	}
	return nil
}

// execute runs one claimed job. Any error returned here is either one of the
// queue sentinels or a fixed message; dependency errors, recipient addresses,
// and run data are never persisted or logged.
func (a *executionAdapter) execute(
	ctx context.Context, job queue.Job, saveCheckpoint func(context.Context, json.RawMessage) error,
) (json.RawMessage, error) {
	spec, err := decodeSpec(job.Spec)
	if err != nil {
		return nil, err
	}
	if saveCheckpoint == nil {
		saveCheckpoint = func(context.Context, json.RawMessage) error { return nil }
	}

	owner, err := a.store.GetUser(ctx, job.OrgID, job.OwnerID)
	if err != nil || owner.Status != "active" || owner.ID != job.OwnerID || owner.OrgID != job.OrgID {
		return nil, errors.New("run owner is not active")
	}

	ws, err := a.store.GetWorkspace(ctx, job.OrgID, job.WorkspaceID)
	if err != nil {
		return nil, errors.New("run workspace is not available")
	}
	if ws.OrgID != job.OrgID || ws.Kind != domain.WorkspaceKindPersonal || ws.OwnerUserID != job.OwnerID {
		return nil, errors.New("run workspace is not owned by the run owner")
	}
	if ws.NodeID != "" && ws.NodeID != a.nodeID {
		return nil, errors.New("run workspace is bound to a different node")
	}

	recipient, err := authorizeRecipient(spec.Recipient, owner.Email)
	if err != nil {
		return nil, err
	}

	// Provision storage even when the interactive workspace is stopped. The
	// execution container only reaches it through authorized tool calls.
	volume, err := workspace.EnsureVolume(ctx, a.volumes, ws)
	if err != nil {
		return nil, errors.New("run workspace volume is not available")
	}

	scope := tools.Scope{
		RunID:       job.ID,
		OrgID:       job.OrgID,
		OwnerID:     job.OwnerID,
		WorkspaceID: job.WorkspaceID,
		VolumeID:    volume.ID,
		Skill:       job.Skill,
		Topic:       spec.Topic,
		SourcePath:  spec.SourcePath,
		Recipient:   recipient,
	}

	broker, err := tools.New(a.toolsConfig(job, recipient))
	if err != nil {
		return nil, errors.New("tool broker is not available")
	}

	// Bind the exact job and scope. The runner never sees queue, database, or
	// credential handles; every tool call is re-authorized by the broker.
	tool := func(ctx context.Context, name, key string, args json.RawMessage) (json.RawMessage, error) {
		result, err := broker.Call(ctx, scope, name, key, args)
		if err == nil {
			return result, nil
		}
		return nil, toolError(ctx, name, err)
	}

	// Keep checkpoint persistence owned by the queue, but surface a lost lease
	// with the engine's dedicated code so the runner stops instead of retrying.
	checkpoint := func(ctx context.Context, state json.RawMessage) error {
		if err := saveCheckpoint(ctx, state); err != nil {
			if errors.Is(err, queue.ErrLeaseLost) {
				return engine.NewError(engine.CodeLeaseLost, "run lease is no longer valid")
			}
			return err
		}
		return nil
	}

	result, err := a.container.Run(ctx, engine.Start{
		RunID:      job.ID,
		Skill:      job.Skill,
		Spec:       spec,
		Checkpoint: job.Checkpoint,
	}, tool, checkpoint)
	if err == nil {
		return result, nil
	}
	return a.runError(ctx, job, volume, err)
}

// toolsConfig builds the per-job broker configuration. The lease check and
// gateway token closures capture the exact claimed job so a late or stale run
// cannot borrow another run's authorization.
func (a *executionAdapter) toolsConfig(job queue.Job, recipient string) tools.Config {
	cfg := tools.Config{
		CheckLease: func(ctx context.Context, _ tools.Scope) error {
			_, err := a.authorizeLease(ctx, job)
			return err
		},
		NetworkMode:   runNetworkMode(job, a.store.GetWorkspaceRuntimePolicy),
		SourcesJSON:   a.sourcesJSON,
		PrivateEgress: a.privateEgress,
		AllowHTTP:     a.allowHTTP,
		OfficialModel: a.officialModelFor(job),
		Volumes:       a.volumes,
		Recipient:     recipient,
		Logger:        a.logger,
	}
	if a.auth != nil {
		cfg.GatewayURL = a.gatewayURL
		cfg.GatewayModel = a.gatewayModel
		cfg.GatewayToken = func(ctx context.Context, _ tools.Scope) (string, error) {
			owner, err := a.authorizeLease(ctx, job)
			if err != nil {
				return "", err
			}
			token, _, err := a.auth.IssueGatewayTask(loginUser(owner))
			if err != nil {
				return "", errors.New("gateway token could not be issued")
			}
			return token, nil
		}
	}
	// The broker requires a mailer and a journal together; wiring the journal
	// without delivery configured would fail closed at startup.
	if a.mailer != nil {
		cfg.Mailer = a.mailer
		cfg.Journal = a.journal(job)
	}
	return cfg
}

// officialModelFor selects the per-job official client. The opted-in retry
// client is reserved for the daily-brief skill, which covers approved scheduled
// runs and manual runs of the same saved brief. CSV summaries and every other
// job keep the default single-call client.
func (a *executionAdapter) officialModelFor(job queue.Job) *dialogofficial.Client {
	if job.Skill == queue.SkillDailyBrief && a.retryOfficialModel != nil {
		return a.retryOfficialModel
	}
	return a.officialModel
}

// journal adapts the durable effect journal to the tool contract. The step key
// is supplied by the trusted tool layer and used unchanged; each store call is
// bounded so a stuck database cannot pin an execution slot.
func (a *executionAdapter) journal(job queue.Job) tools.Journal {
	return tools.Journal{
		Acquire: func(
			ctx context.Context, _ tools.Scope, stepKey string,
		) (tools.DeliveryState, bool, error) {
			callCtx, cancel := context.WithTimeout(ctx, adapterCallTimeout)
			defer cancel()
			status, claimed, err := a.scheduler.ClaimEffect(callCtx, job, stepKey)
			return tools.DeliveryState(status), claimed, err
		},
		Finish: func(
			ctx context.Context, _ tools.Scope, stepKey string, state tools.DeliveryState, detail string,
		) error {
			callCtx, cancel := context.WithTimeout(ctx, adapterCallTimeout)
			defer cancel()
			return a.scheduler.CompleteEffect(
				callCtx, job, stepKey, queue.EffectStatus(state), detail,
			)
		},
	}
}

// authorizeLease revalidates the lease and the owner/workspace binding
// immediately before a tool or model turn. Revocation is reported as a lost
// lease so the run stops before producing an external side effect.
func (a *executionAdapter) authorizeLease(ctx context.Context, job queue.Job) (domain.User, error) {
	callCtx, cancel := context.WithTimeout(ctx, adapterCallTimeout)
	defer cancel()

	// CheckLease revalidates the exact run binding, lease, and run status.
	// Lease renewal is owned by the worker's periodic heartbeat.
	if err := a.scheduler.CheckLease(callCtx, job); err != nil {
		return domain.User{}, err
	}

	owner, err := a.store.GetUser(callCtx, job.OrgID, job.OwnerID)
	if err != nil || owner.Status != "active" || owner.ID != job.OwnerID || owner.OrgID != job.OrgID {
		return domain.User{}, queue.ErrLeaseLost
	}
	return owner, nil
}

// toolError keeps tool failures behind fixed messages while preserving the
// engine's dedicated lease-lost and delivery-unknown codes. name is the step's
// trusted tool name, already matched against the fixed skill sequence by the
// host protocol loop.
func toolError(ctx context.Context, name string, err error) error {
	switch {
	case errors.Is(err, tools.ErrDeliveryUnknown), errors.Is(err, queue.ErrDeliveryUnknown):
		return engine.NewError(
			engine.CodeDeliveryUnknown, "delivery result is unknown; the artifact is preserved",
		)
	case errors.Is(err, queue.ErrLeaseLost):
		return engine.NewError(engine.CodeLeaseLost, "run lease is no longer valid")
	case errors.Is(err, tools.ErrNetworkDenied):
		return engine.NewError(engine.CodeNetworkBlocked, "workspace network policy blocks this operation")
	case engine.ErrorCode(err) != "":
		return err
	case ctx.Err() != nil:
		return ctx.Err()
	default:
		return classifyToolFailure(name, err)
	}
}

// classifyToolFailure selects a fixed category from the trusted tool name and
// typed broker error. Only a typed official-client billing failure becomes a
// billing reason; raw provider text is never inspected.
func classifyToolFailure(name string, err error) error {
	switch name {
	case engine.ToolSourcesRead:
		return engine.NewError(engine.CodeSourceUnavailable, "authorized sources are unavailable")
	case engine.ToolFilesRead, engine.ToolFilesWrite:
		return engine.NewError(engine.CodeVolumeUnavailable, "workspace file or volume is unavailable")
	case engine.ToolModelSummarize:
		if isOfficialBillingFailure(err) {
			return engine.NewError(engine.CodeBillingUnavailable, "official model billing is unavailable")
		}
		return engine.NewError(engine.CodeModelUnavailable, "model is unavailable or failed")
	default:
		return engine.NewError(engine.CodeToolFailed, "tool execution failed")
	}
}

// isOfficialBillingFailure reports only the typed official-client billing
// codes. Gateway text such as "insufficient_balance" is deliberately ignored.
func isOfficialBillingFailure(err error) bool {
	var failure *dialogofficial.Error
	if !errors.As(err, &failure) {
		return false
	}
	return failure.Code == dialogofficial.CodeInsufficientBalance ||
		failure.Code == dialogofficial.CodeBudgetExceeded
}

// runError maps an execution failure onto the queue contract. A delivery whose
// outcome cannot be observed is reported as unknown together with the
// deterministic artifact reference when it was already published. Classified
// tool failures become fixed Chinese reasons; the underlying error text never
// reaches the durable run record.
func (a *executionAdapter) runError(
	ctx context.Context, job queue.Job, volume nodeagent.VolumeView, err error,
) (json.RawMessage, error) {
	code := engine.ErrorCode(err)
	switch {
	case code == engine.CodeDeliveryUnknown, errors.Is(err, tools.ErrDeliveryUnknown),
		errors.Is(err, queue.ErrDeliveryUnknown):
		return a.recoverableResult(ctx, job, volume),
			fmt.Errorf("%w: artifact is preserved for review", queue.ErrDeliveryUnknown)
	case code == engine.CodeLeaseLost, errors.Is(err, queue.ErrLeaseLost):
		return nil, fmt.Errorf("%w: run lease is no longer valid", queue.ErrLeaseLost)
	case ctx.Err() != nil:
		return nil, ctx.Err()
	case code == engine.CodeSourceUnavailable:
		return nil, errors.New(reasonSourceUnavailable)
	case code == engine.CodeNetworkBlocked:
		return nil, errors.New(reasonNetworkBlocked)
	case code == engine.CodeModelUnavailable:
		return nil, errors.New(reasonModelUnavailable)
	case code == engine.CodeVolumeUnavailable:
		return nil, errors.New(reasonVolumeUnavailable)
	case code == engine.CodeBillingUnavailable:
		return nil, errors.New(reasonBillingUnavailable)
	case code == engine.CodeToolFailed:
		return nil, errors.New(reasonToolFailed)
	default:
		return nil, errors.New("run execution failed")
	}
}

// recoverableResult returns the published artifact reference when the run's
// deterministic path already exists on the authorized volume. It deliberately
// inspects existence through the volume interface rather than trusting runner
// output.
func (a *executionAdapter) recoverableResult(
	ctx context.Context, job queue.Job, volume nodeagent.VolumeView,
) json.RawMessage {
	artifact := tools.ArtifactPath(job.ID)
	if artifact == "" || volume.ID == "" {
		return nil
	}
	callCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), adapterCallTimeout)
	defer cancel()
	body, _, err := a.volumes.Download(callCtx, volume.ID, job.OrgID, artifact)
	if err != nil {
		return nil
	}
	_ = body.Close()

	payload, err := json.Marshal(engine.Result{Path: artifact, DeliveryStatus: "unknown"})
	if err != nil {
		return nil
	}
	return payload
}

// decodeSpec strictly decodes the frozen run specification stored by the
// control plane. Unknown fields indicate a version mismatch and are rejected.
func decodeSpec(raw json.RawMessage) (engine.Spec, error) {
	if len(bytes.TrimSpace(raw)) == 0 {
		return engine.Spec{}, nil
	}
	var spec engine.Spec
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&spec); err != nil {
		return engine.Spec{}, errInvalidRun
	}
	if err := decoder.Decode(new(any)); !errors.Is(err, io.EOF) {
		return engine.Spec{}, errInvalidRun
	}
	return spec, nil
}

// authorizeRecipient accepts only the owner's own address, parsed as a single
// bare mailbox. Any other target, display name, or address list is rejected.
func authorizeRecipient(raw, ownerEmail string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", nil
	}
	if ownerEmail == "" || len(value) > 254 || strings.ContainsAny(value, "\r\n\x00") {
		return "", errInvalidRecipient
	}
	address, err := mail.ParseAddress(value)
	if err != nil || address.Name != "" || address.Address != value || value != ownerEmail {
		return "", errInvalidRecipient
	}
	return value, nil
}

// loginUser converts a verified store user into the identity shape expected by
// the token manager. Permissions are the already-effective permission set.
func loginUser(user domain.User) domain.LoginUser {
	return domain.LoginUser{
		ID:              user.ID,
		OrgID:           user.OrgID,
		Email:           user.Email,
		DisplayName:     user.DisplayName,
		Status:          user.Status,
		Department:      user.Department,
		DataScope:       user.DataScope,
		Roles:           user.Roles,
		RoleAssignments: user.RoleAssignments,
		RolePermissions: user.Permissions,
		CreatedAt:       user.CreatedAt,
	}
}
