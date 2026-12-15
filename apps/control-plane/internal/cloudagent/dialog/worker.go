package dialog

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/deos/control-plane/internal/browserpage"
	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
	"github.com/deos/control-plane/internal/cloudagent/qiyaoengine"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/workspace"
)

const (
	DefaultLeaseTTL     = 3 * time.Minute
	DefaultHeartbeat    = 10 * time.Second
	DefaultPollInterval = time.Second
	DefaultMaxRuntime   = 10 * time.Minute
	storeCallTimeout    = 8 * time.Second
	finishTimeout       = 10 * time.Second
	maxFinishBytes      = 32 << 10
)

// WorkerConfig wires the durable queue to the conversational loop. Model is
// only reached after the owner, personal workspace, node, lease, permission,
// and pilot admission have been revalidated. Every turn is an invocation of
// the tenant's official catalog through the configured official route; the
// dialog path never mints or attaches a platform JWT.
type WorkerConfig struct {
	Store         Store
	Directory     Directory
	Volumes       nodeagent.Volumes
	Model         ChatModel
	PilotEnforced bool
	NodeID        string

	// PersonalAppDrafts is optional. When set together with a Store that
	// implements PersonalAppClaimer, the worker also claims persisted personal
	// app build jobs from their independent queue. Ordinary dialog jobs are
	// unchanged when it is nil.
	PersonalAppDrafts    PersonalAppDraftWriter
	QiyaoAIEngineEnabled bool
	// AIEngineMode selects where personal app tool engine runs execute. The
	// "workspace" mode streams the engine into the user's workspace through
	// EngineHost; every other mode keeps the local node process.
	AIEngineMode string
	EngineHost   EngineHost
	// ProgramRuntime opts personal app builds into the isolated Linux program
	// path. It requires the engine and a draft writer supporting program versions.
	ProgramRuntime        PersonalProgramRuntime
	SearchSources         SourceSearchConfig
	WorkspaceProgramCheck WorkspaceProgramCheck
	BrowserCapture        BrowserCapture
	PlansAndRuns          PlanRunReader

	// decodeDefinition overrides the platform definition validator. It is a
	// test seam; nil uses domain.DecodePersonalAppDefinition.
	decodeDefinition personalAppDefinitionDecoder

	LeaseTTL     time.Duration
	Heartbeat    time.Duration
	PollInterval time.Duration
	MaxRuntime   time.Duration
	MaxCalls     int
	Logger       *slog.Logger
}

// Worker claims dialog jobs and, only when explicitly configured, personal app
// build jobs from their independent queue. It renews each lease on an
// independent heartbeat and never writes success after the lease is gone.
type Worker struct {
	store         Store
	directory     Directory
	volumes       nodeagent.Volumes
	model         ChatModel
	pilotEnforced bool
	nodeID        string

	personalAppDrafts     PersonalAppDraftWriter
	personalAppTools      personalAppToolModel
	aiEngineMode          string
	engineHost            EngineHost
	programRuntime        PersonalProgramRuntime
	programDrafts         programAppDraftWriter
	decodeDefinition      personalAppDefinitionDecoder
	searchSources         SourceSearchConfig
	workspaceProgramCheck WorkspaceProgramCheck
	browserCapture        BrowserCapture
	plansAndRuns          PlanRunReader

	leaseTTL     time.Duration
	heartbeat    time.Duration
	pollInterval time.Duration
	maxRuntime   time.Duration
	maxCalls     int
	programCalls int
	logger       *slog.Logger
}

// NewWorker validates the trusted configuration and applies bounded defaults.
func NewWorker(cfg WorkerConfig) (*Worker, error) {
	if cfg.Store == nil || cfg.Directory == nil || cfg.Volumes == nil || cfg.Model == nil {
		return nil, errors.New("dialog worker requires a store, directory, volumes, and model")
	}
	if cfg.NodeID == "" {
		return nil, errors.New("dialog worker requires a node identity")
	}
	if cfg.SearchSources.SourcesJSON != "" && cfg.SearchSources.ReadPolicy == nil {
		return nil, errors.New("approved source search requires a workspace network policy reader")
	}
	var personalAppTools personalAppToolModel
	if cfg.QiyaoAIEngineEnabled {
		var ok bool
		personalAppTools, ok = cfg.Model.(personalAppToolModel)
		if !ok || cfg.PersonalAppDrafts == nil {
			return nil, errors.New("七曜AI引擎 requires personal app builds and the internal official gateway")
		}
	}
	if cfg.AIEngineMode == "workspace" && cfg.EngineHost == nil {
		return nil, errors.New("workspace AI engine mode requires an engine host")
	}
	var programDrafts programAppDraftWriter
	if cfg.ProgramRuntime != nil {
		var ok bool
		programDrafts, ok = cfg.PersonalAppDrafts.(programAppDraftWriter)
		if personalAppTools == nil || !ok {
			return nil, errors.New("Linux program builds require 七曜AI引擎 and a program draft writer")
		}
	}
	leaseTTL := cfg.LeaseTTL
	if leaseTTL <= 0 {
		leaseTTL = DefaultLeaseTTL
	}
	heartbeat := cfg.Heartbeat
	if heartbeat <= 0 {
		heartbeat = DefaultHeartbeat
	}
	if heartbeat >= leaseTTL {
		heartbeat = leaseTTL / 3
	}
	if heartbeat <= 0 {
		heartbeat = time.Second
	}
	poll := cfg.PollInterval
	if poll <= 0 {
		poll = DefaultPollInterval
	}
	maxRuntime := cfg.MaxRuntime
	if maxRuntime <= 0 {
		maxRuntime = DefaultMaxRuntime
	}
	maxCalls := cfg.MaxCalls
	if maxCalls <= 0 {
		maxCalls = defaultMaxCalls
	}
	if maxCalls > defaultMaxCalls {
		maxCalls = defaultMaxCalls
	}
	programCalls := cfg.MaxCalls
	if programCalls <= 0 || programCalls > qiyaoProgramMaxCalls {
		programCalls = qiyaoProgramMaxCalls
	}
	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}
	return &Worker{
		store: cfg.Store, directory: cfg.Directory, volumes: cfg.Volumes,
		model: cfg.Model, pilotEnforced: cfg.PilotEnforced,
		nodeID: cfg.NodeID, personalAppDrafts: cfg.PersonalAppDrafts,
		personalAppTools: personalAppTools,
		aiEngineMode:     cfg.AIEngineMode, engineHost: cfg.EngineHost,
		programRuntime: cfg.ProgramRuntime, programDrafts: programDrafts,
		decodeDefinition:      cfg.decodeDefinition,
		searchSources:         cfg.SearchSources,
		workspaceProgramCheck: cfg.WorkspaceProgramCheck,
		browserCapture:        cfg.BrowserCapture,
		plansAndRuns:          cfg.PlansAndRuns,
		leaseTTL:              leaseTTL, heartbeat: heartbeat,
		pollInterval: poll, maxRuntime: maxRuntime, maxCalls: maxCalls, programCalls: programCalls, logger: logger,
	}, nil
}

// Run blocks until ctx is canceled. In-flight runs receive the cancellation,
// their heartbeat goroutine is joined, and the unexpired lease is left to
// expire. Expired runs are reaped as failed by Claim; a conversational turn is
// never replayed because it may already have produced an external effect.
func (w *Worker) Run(ctx context.Context) {
	ticker := time.NewTicker(w.pollInterval)
	defer ticker.Stop()
	for {
		if ctx.Err() != nil {
			return
		}
		w.poll(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (w *Worker) poll(ctx context.Context) {
	for ctx.Err() == nil {
		claimCtx, cancel := context.WithTimeout(ctx, storeCallTimeout)
		job, err := w.store.Claim(claimCtx, w.nodeID, w.leaseTTL)
		cancel()
		if err != nil {
			if ctx.Err() == nil {
				// Database errors can contain SQL and connection details.
				w.logger.Error("claim dialog run failed")
			}
			return
		}
		// The personal app queue is a separate, opt-in capability. It is only
		// consulted after the ordinary dialog queue is empty, and only when the
		// operator explicitly injected a draft writer. A normal dialog job never
		// routes here, regardless of its user text.
		if job == nil && w.personalAppDrafts != nil {
			if claimer, ok := w.store.(PersonalAppClaimer); ok {
				claimCtx, cancel = context.WithTimeout(ctx, storeCallTimeout)
				job, err = claimer.ClaimPersonalApp(claimCtx, w.nodeID, w.leaseTTL)
				cancel()
				if err != nil {
					if ctx.Err() == nil {
						w.logger.Error("claim personal app build failed")
					}
					return
				}
				if job != nil && !isPersonalAppJob(*job) {
					// A durable personal app claim must carry the personal app
					// purpose. Leave it to the store's lease expiry rather than
					// running it through the ordinary dialog tool loop.
					w.logger.Error("personal app claim returned an unexpected job", "run_id", job.RunID)
					return
				}
			}
		}
		if job == nil {
			return
		}
		w.runJob(ctx, *job)
	}
}

func (w *Worker) runJob(parent context.Context, job Job) {
	w.logger.Info("dialog run claimed", "run_id", job.RunID)

	runCtx, cancel := context.WithTimeout(parent, w.maxRuntime)
	defer cancel()

	var lost atomic.Bool
	done := make(chan struct{})
	var heartbeat sync.WaitGroup
	heartbeat.Add(1)
	go func() {
		defer heartbeat.Done()
		w.renewLoop(parent, job, &lost, cancel, done)
	}()

	var (
		result Result
		err    error
	)
	if isPersonalAppJob(job) {
		result, err = w.executePersonalApp(runCtx, job)
	} else {
		result, err = w.execute(runCtx, job)
	}
	close(done)
	heartbeat.Wait()

	if parent.Err() != nil {
		// Shutdown: leave the lease to expire. The reaper marks the run failed
		// after expiry rather than replaying a turn that may have run.
		w.logger.Info("dialog run interrupted by shutdown", "run_id", job.RunID)
		return
	}
	if err == nil && !lost.Load() {
		// Only report success after the lease-fenced write commits. A stale
		// lease must never produce a "finished succeeded" log line.
		if finishErr := w.finish(parent, job, StatusSucceeded, result.Content); finishErr != nil {
			w.logger.Warn("dialog run success was not committed", "run_id", job.RunID)
			return
		}
		w.logger.Info("dialog run finished", "run_id", job.RunID, "status", StatusSucceeded)
		return
	}
	if lost.Load() || errors.Is(err, ErrLeaseLost) {
		// Never report success after a lost lease. The lease fence should reject
		// this write if the job has already been reaped.
		if finishErr := w.finish(parent, job, StatusFailed, "运行租约已失效，任务已停止。"); finishErr != nil {
			w.logger.Warn("dialog run failure was not committed", "run_id", job.RunID)
			return
		}
		w.logger.Warn("dialog run lost its lease", "run_id", job.RunID)
		return
	}
	content := failureContent(err)
	if isPersonalAppJob(job) {
		content = personalAppFailureContent(err)
	}
	if errors.Is(err, context.DeadlineExceeded) || runCtx.Err() == context.DeadlineExceeded {
		content = "运行超过最长执行时间，任务已失败。"
	}
	if finishErr := w.finish(parent, job, StatusFailed, content); finishErr != nil {
		w.logger.Warn("dialog run failure was not committed", "run_id", job.RunID)
		return
	}
	w.logger.Warn("dialog run failed", "run_id", job.RunID)
}

// renewLoop is the independent lease heartbeat. Renewal uses its own bounded
// context so a stuck renewal cannot pin the run indefinitely.
func (w *Worker) renewLoop(
	parent context.Context, job Job, lost *atomic.Bool, cancel context.CancelFunc, done <-chan struct{},
) {
	ticker := time.NewTicker(w.heartbeat)
	defer ticker.Stop()
	for {
		select {
		case <-done:
			return
		case <-parent.Done():
			return
		case <-ticker.C:
			renewCtx, renewCancel := context.WithTimeout(parent, storeCallTimeout)
			err := w.store.Renew(renewCtx, job, w.leaseTTL)
			renewCancel()
			if err != nil {
				lost.Store(true)
				cancel()
				return
			}
		}
	}
}

// execute revalidates access, provisions the workspace volume, loads history,
// and runs the model loop with a lease/owner check before every turn. Personal
// app build jobs never reach this file-tool loop.
func (w *Worker) execute(ctx context.Context, job Job) (Result, error) {
	if isPersonalAppJob(job) {
		return Result{}, fmt.Errorf("%w", ErrPersonalAppUnavailable)
	}
	_, ws, err := w.authorize(ctx, job)
	if err != nil {
		return Result{}, err
	}
	history, err := w.history(ctx, job)
	if err != nil {
		return Result{}, err
	}
	images := currentProgramImages(history, job.RunID)
	if question := formatClarification(history); question != "" && len(images) == 0 {
		return Result{Content: question}, nil
	}
	volume, err := workspace.EnsureVolume(ctx, w.volumes, ws)
	if err != nil {
		if ctx.Err() != nil {
			return Result{}, ctx.Err()
		}
		return Result{}, fmt.Errorf("%w", ErrWorkspace)
	}
	files, err := NewFiles(w.volumes, volume.ID, job.OrgID, job.RunID, job.Directory)
	if err != nil {
		return Result{}, fmt.Errorf("%w", ErrWorkspace)
	}
	if err := files.VerifyRoot(ctx); err != nil {
		return Result{}, err
	}
	search, err := w.sourceSearch(job, volume.ID)
	if err != nil {
		return Result{}, err
	}

	// Run calls Check immediately before each model turn and each tool, so the
	// chat closure only dispatches the official invocation. The step is
	// per-run and monotonically distinct (1..MaxCalls); retrying the same turn
	// reuses the same step and therefore the same gateway Idempotency-Key.
	selected, err := w.model.ForDialogRun(ctx, job.OrgID, job.OwnerID, job.RunID)
	if err != nil {
		return Result{}, err
	}
	maxCalls := w.maxCalls
	var buildPersonalApp, revisePersonalApp appSubmission
	var manageApp func(context.Context, string, int, string) (string, error)
	var referencePrompt string
	if len(images) != 0 {
		if maxCalls <= 1 {
			return Result{}, ErrStepLimit
		}
		verified, err := w.loadCurrentImages(ctx, job, volume.ID, images)
		if err != nil {
			return Result{}, err
		}
		referencePrompt, err = w.describeAuthorizedImages(ctx, job, selected.DescribeReferenceImages, referenceImageInputs(verified))
		if err != nil {
			return Result{}, err
		}
		maxCalls--
		// This ordinary turn has its own read consent. A child build must
		// start from its explicit build entry with its own image selection.
		referencePrompt += "\n如果用户要求用图片制作网页，请引导从 WebOS「我的应用」打开「制作新应用」，由用户在制作回合重新选择图片及读图方式。"
	} else {
		buildPersonalApp, revisePersonalApp, err = w.appSubmissionsForRun(ctx, job)
		if err != nil {
			return Result{}, err
		}
		manageApp = w.appManagementForRun(job, history)
	}
	var chat ChatFunc
	if selected.Legacy != nil {
		step := 0
		chat = func(callCtx context.Context, messages []ChatMessage) (string, error) {
			step++
			return selected.Legacy(callCtx, step, messages)
		}
	}
	check := func(checkCtx context.Context) error {
		_, _, checkErr := w.authorize(checkCtx, job)
		return checkErr
	}
	var browse func(context.Context, string) (browserpage.Snapshot, error)
	if w.browserCapture != nil {
		browse = func(callCtx context.Context, destination string) (browserpage.Snapshot, error) {
			return w.browserCapture(callCtx, job, destination, check)
		}
	}
	record := func(recordCtx context.Context, tool, content, artifact string) error {
		if err := w.checkLease(recordCtx, job); err != nil {
			return err
		}
		callCtx, cancel := context.WithTimeout(recordCtx, storeCallTimeout)
		defer cancel()
		if err := w.store.RecordTool(callCtx, job, tool, content, artifact); err != nil {
			if recordCtx.Err() != nil {
				return recordCtx.Err()
			}
			return fmt.Errorf("%w", ErrPersistence)
		}
		return nil
	}

	return Run(ctx, RunnerConfig{
		RunID: job.RunID, WorkingDir: job.Directory, Files: files, SearchSources: search,
		ListPlansAndRuns: w.planRunLookup(job),
		CheckProgram:     w.programCheckForRun(job), BrowsePage: browse, Chat: chat, Check: check, Record: record,
		MaxCalls: maxCalls, Logger: w.logger, Native: selected.Native, BuildPersonalApp: buildPersonalApp, RevisePersonalApp: revisePersonalApp, ManagePersonalApp: manageApp,
		ModelID: selected.ModelID, ContextTokens: selected.ContextTokens, MaxOutputTokens: selected.MaxOutputTokens,
		ImageReferencePrompt: referencePrompt,
	}, history)
}

// authorize revalidates every authority boundary immediately before a volume,
// tool, or model operation: the lease, the active owner, the copilot
// permission, the owned personal workspace, and 七曜 pilot admission.
// Store/check failures are reported as a lost lease; owner, permission,
// workspace, and pilot failures are reported without any tenant detail.
func (w *Worker) authorize(ctx context.Context, job Job) (domain.User, domain.Workspace, error) {
	if err := w.checkLease(ctx, job); err != nil {
		return domain.User{}, domain.Workspace{}, err
	}

	user, err := w.getUser(ctx, job)
	if err != nil || user.Status != "active" || user.ID != job.OwnerID || user.OrgID != job.OrgID ||
		!domain.HasPermission(user.Permissions, string(domain.PermissionCopilotUse)) {
		return domain.User{}, domain.Workspace{}, fmt.Errorf("%w", ErrAuthorization)
	}
	ws, err := w.getWorkspace(ctx, job)
	if err != nil {
		return domain.User{}, domain.Workspace{}, fmt.Errorf("%w", ErrAuthorization)
	}
	if ws.ID != job.WorkspaceID || ws.OrgID != job.OrgID ||
		ws.Kind != domain.WorkspaceKindPersonal || ws.OwnerUserID != job.OwnerID ||
		(ws.NodeID != "" && ws.NodeID != w.nodeID) {
		return domain.User{}, domain.Workspace{}, fmt.Errorf("%w", ErrAuthorization)
	}
	if pilotErr := w.checkPilot(ctx, job); pilotErr != nil {
		if ctx.Err() != nil {
			return domain.User{}, domain.Workspace{}, ctx.Err()
		}
		return domain.User{}, domain.Workspace{}, fmt.Errorf("%w", ErrPilotAdmission)
	}
	return user, ws, nil
}

func (w *Worker) checkLease(ctx context.Context, job Job) error {
	callCtx, cancel := context.WithTimeout(ctx, storeCallTimeout)
	defer cancel()
	if err := w.store.CheckLease(callCtx, job); err != nil {
		return fmt.Errorf("%w", ErrLeaseLost)
	}
	return nil
}

func (w *Worker) getUser(ctx context.Context, job Job) (domain.User, error) {
	callCtx, cancel := context.WithTimeout(ctx, storeCallTimeout)
	defer cancel()
	return w.directory.GetUser(callCtx, job.OrgID, job.OwnerID)
}

func (w *Worker) getWorkspace(ctx context.Context, job Job) (domain.Workspace, error) {
	callCtx, cancel := context.WithTimeout(ctx, storeCallTimeout)
	defer cancel()
	return w.directory.GetWorkspace(callCtx, job.OrgID, job.WorkspaceID)
}

func (w *Worker) checkPilot(ctx context.Context, job Job) error {
	callCtx, cancel := context.WithTimeout(ctx, storeCallTimeout)
	defer cancel()
	return w.directory.CheckPilotAdmission(callCtx, job.OrgID, job.OwnerID, w.pilotEnforced)
}

func (w *Worker) history(ctx context.Context, job Job) ([]Message, error) {
	if err := w.checkLease(ctx, job); err != nil {
		return nil, err
	}
	callCtx, cancel := context.WithTimeout(ctx, storeCallTimeout)
	defer cancel()
	history, err := w.store.History(callCtx, job)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, fmt.Errorf("%w", ErrPersistence)
	}
	return history, nil
}

// finish commits a terminal state under the lease. It returns the store error
// so callers never log success when the fence rejected the write.
func (w *Worker) finish(parent context.Context, job Job, status, content string) error {
	if status != StatusSucceeded && status != StatusFailed {
		status = StatusFailed
	}
	content = truncateUTF8(content, maxFinishBytes)
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(parent), finishTimeout)
	defer cancel()
	if err := w.store.Finish(writeCtx, job, status, content); err != nil {
		// The error may contain SQL or connection details; log only the outcome.
		w.logger.Error("finish dialog run failed", "run_id", job.RunID, "status", status)
		return err
	}
	return nil
}

// failureContent maps internal failures to fixed user-facing text. It never
// includes provider, database, or workspace diagnostics. Official gateway
// failures are recognized with errors.As and mapped by their stable code.
func failureContent(err error) string {
	if content := programImageFailure(err); content != "" {
		return content
	}
	var official *dialogofficial.Error
	if errors.As(err, &official) {
		return officialFailureContent(official.Code)
	}
	switch {
	case errors.Is(err, ErrNoUserMessage):
		return "对话中没有可回答的用户消息。"
	case errors.Is(err, ErrInvalidAction):
		return "模型返回了无法识别的动作，任务已失败。"
	case errors.Is(err, ErrStepLimit):
		return "模型在达到调用上限前未给出最终答复。"
	case errors.Is(err, qiyaoengine.ErrUnavailable):
		return "七曜 AI 引擎暂时不可用，请稍后重试。"
	case errors.Is(err, qiyaoengine.ErrProtocol), errors.Is(err, qiyaoengine.ErrExecution):
		return "七曜 AI 引擎运行中断，任务已失败。"
	case errors.Is(err, ErrPilotAdmission):
		return "七曜内测准入未通过，任务已停止。"
	case errors.Is(err, ErrModelFailed):
		return "模型服务调用失败，任务已失败。"
	case errors.Is(err, errAppRequestUnclear):
		return "请在这条消息里说明要预览、发布还是打开正式版，以及要操作的版本。"
	case errors.Is(err, errAppVersionUnavailable):
		return "请求的应用版本当前无法执行此操作，请核对候选版本及已发布版本。"
	case errors.Is(err, ErrPersistence):
		return "任务状态无法保存，任务已失败。"
	case errors.Is(err, dialogstore.ErrTurnActive):
		return "原应用有进行中的制作任务，请等它完成后再提交修改。"
	case errors.Is(err, dialogstore.ErrConversationArchived):
		return "原制作会话已归档，请恢复该会话后再提交修改。"
	case errors.Is(err, dialogstore.ErrPersonalAppNotFound):
		return "原应用当前不可用，无法提交修改。"
	case errors.Is(err, ErrWorkspace):
		return "工作区存储不可用，任务已失败。"
	case errors.Is(err, ErrConversationDirectory):
		return "会话工作目录不存在或已被删除，请恢复目录后重试。"
	case errors.Is(err, ErrAuthorization):
		return "运行授权已失效，任务已停止。"
	case errors.Is(err, ErrLeaseLost):
		return "运行租约已失效，任务已停止。"
	default:
		return "任务执行失败。"
	}
}

// officialFailureContent is a whitelist of stable gateway codes. Unknown
// codes fall back to a generic message so upstream detail is never surfaced.
func officialFailureContent(code string) string {
	switch code {
	case dialogofficial.CodeInsufficientBalance:
		return "账户余额不足，无法调用官方模型，任务已失败。"
	case dialogofficial.CodeBudgetExceeded:
		return "租户模型预算已用尽，任务已失败。"
	case dialogofficial.CodeUnauthorized, dialogofficial.CodeForbidden:
		return "模型服务授权失败，任务已失败。"
	case dialogofficial.CodeModelUnavailable:
		return "当前没有可用的官方对话模型，任务已失败。"
	case dialogofficial.CodeRateLimited:
		return "模型服务请求过于频繁，任务已失败。"
	case dialogofficial.CodeUnavailable:
		return "模型服务暂时不可用，任务已失败。"
	case dialogofficial.CodeTimeout:
		return "模型服务调用超时，任务已失败。"
	case dialogofficial.CodePending:
		return "模型调用仍在处理中，请稍后重试。"
	case dialogofficial.CodeRejected:
		return "官方模型拒绝了本次对话请求，任务已失败。"
	case dialogofficial.CodeOutputTokenLimit:
		return "模型达到输出上限，未生成可显示的答复。请缩小任务范围后重试。"
	case dialogofficial.CodeInvalidResponse:
		return "官方模型返回了无效响应，任务已失败。"
	case dialogofficial.CodeRedirectDenied:
		return "模型网关重定向被拒绝，任务已失败。"
	case dialogofficial.CodeConflict, dialogofficial.CodeAlreadyProcessed:
		return "官方模型调用状态冲突，任务已失败。"
	case dialogofficial.CodeInvalidConfig, dialogofficial.CodeInvalidInput:
		return "官方模型调用配置无效，任务已失败。"
	default:
		return "官方模型调用失败，任务已失败。"
	}
}
