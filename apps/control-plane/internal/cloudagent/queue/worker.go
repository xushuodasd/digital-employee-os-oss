package queue

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"sync"
	"time"
)

// WorkerOption configures a Worker. Zero values fall back to the package
// defaults.
type WorkerOption func(*Worker)

func WithWorkerLogger(logger *slog.Logger) WorkerOption {
	return func(w *Worker) {
		if logger != nil {
			w.logger = logger
		}
	}
}

func WithWorkerConcurrency(concurrency int) WorkerOption {
	return func(w *Worker) {
		if concurrency > 0 {
			w.concurrency = concurrency
		}
	}
}

func WithLeaseTTL(ttl time.Duration) WorkerOption {
	return func(w *Worker) {
		if ttl > 0 {
			w.leaseTTL = ttl
		}
	}
}

func WithHeartbeatInterval(interval time.Duration) WorkerOption {
	return func(w *Worker) {
		if interval > 0 {
			w.heartbeatInterval = interval
		}
	}
}

func WithMaxRunDuration(duration time.Duration) WorkerOption {
	return func(w *Worker) {
		if duration > 0 {
			w.maxDuration = duration
		}
	}
}

func WithMaxAttempts(attempts int) WorkerOption {
	return func(w *Worker) {
		if attempts > 0 {
			w.maxAttempts = attempts
		}
	}
}

// Worker is the durable scheduling and execution loop. It polls due plans,
// reclaims expired leases, claims at most one active attempt per workspace, and
// executes jobs with a heartbeat-renewed lease. It releases and waits when no
// job is available and never writes a checkpoint or completion after losing its
// lease.
type Worker struct {
	store             *SchedulerStore
	executor          Execute
	logger            *slog.Logger
	concurrency       int
	leaseTTL          time.Duration
	heartbeatInterval time.Duration
	maxDuration       time.Duration
	maxAttempts       int
}

func NewWorker(store *SchedulerStore, executor Execute, opts ...WorkerOption) *Worker {
	worker := &Worker{
		store:             store,
		executor:          executor,
		logger:            slog.Default(),
		concurrency:       1,
		leaseTTL:          DefaultLeaseTTL,
		heartbeatInterval: DefaultHeartbeat,
		maxDuration:       DefaultMaxRunDuration,
		maxAttempts:       DefaultMaxAttempts,
	}
	for _, opt := range opts {
		opt(worker)
	}
	if worker.heartbeatInterval >= worker.leaseTTL {
		worker.heartbeatInterval = worker.leaseTTL / 3
	}
	if worker.heartbeatInterval <= 0 {
		worker.heartbeatInterval = time.Second
	}
	return worker
}

// Run blocks until ctx is canceled. On shutdown, in-flight executors receive
// the cancellation and any unexpired lease is simply left to expire so another
// worker can resume from the last checkpoint.
func (w *Worker) Run(ctx context.Context) {
	if w.store == nil || w.executor == nil {
		w.logger.Error("cloud agent worker is not configured")
		return
	}
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	slots := make(chan struct{}, w.concurrency)
	var workers sync.WaitGroup
	defer workers.Wait()
	for {
		pollCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
		w.dispatch(ctx, pollCtx, slots, &workers)
		cancel()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (w *Worker) dispatch(
	ctx, pollCtx context.Context, slots chan struct{}, workers *sync.WaitGroup,
) {
	if err := w.store.EnqueueDue(pollCtx, time.Now().UTC()); err != nil {
		w.logger.Error("enqueue scheduled cloud agent runs", "error", err)
	}
	recovery, err := w.store.reap(pollCtx, w.maxAttempts)
	if err != nil {
		w.logger.Error("recover interrupted cloud agent runs", "error", err)
	} else if !recovery.empty() {
		// One aggregate event per recovery pass, emitted only after the reaper
		// transaction committed. It carries counts derived from committed state
		// transitions and no run, tenant, user, provider, or content identity.
		level := slog.LevelInfo
		if recovery.needsReview > 0 || recovery.attemptsExhausted > 0 {
			level = slog.LevelWarn
		}
		w.logger.Log(ctx, level, "cloud_agent_lease_recovery",
			"requeued", recovery.requeued,
			"attempts_exhausted", recovery.attemptsExhausted,
			"needs_review", recovery.needsReview)
	}
	for len(slots) < cap(slots) {
		job, err := w.store.claim(pollCtx, w.maxAttempts, w.leaseTTL)
		if err != nil {
			w.logger.Error("claim cloud agent run", "error", err)
			return
		}
		if job == nil {
			return
		}
		slots <- struct{}{}
		workers.Go(func() {
			defer func() { <-slots }()
			w.execute(ctx, *job)
		})
	}
}

func (w *Worker) execute(ctx context.Context, job Job) {
	runCtx, cancel := context.WithTimeout(ctx, w.maxDuration)
	defer cancel()

	done := make(chan struct{})
	go w.heartbeat(runCtx, job, cancel, done)

	checkpoint := func(callCtx context.Context, value json.RawMessage) error {
		writeCtx, writeCancel := context.WithTimeout(context.WithoutCancel(callCtx), 5*time.Second)
		defer writeCancel()
		return w.store.SaveCheckpoint(writeCtx, job, value)
	}
	result, err := w.executor(runCtx, job, checkpoint)
	close(done)

	switch {
	case err == nil:
		w.write(ctx, job.ID, func(writeCtx context.Context) error {
			return w.store.Succeed(writeCtx, job, result)
		})
		return
	case errors.Is(err, ErrDeliveryUnknown):
		// The external effect may have happened. Keep the checkpoint and result
		// and park the run for manual review; never retry automatically.
		w.write(ctx, job.ID, func(writeCtx context.Context) error {
			return w.store.NeedsReview(writeCtx, job, result, "外部投递结果待核实，未自动重发")
		})
		return
	case ctx.Err() != nil:
		// Parent shutdown: leave the lease to expire so another worker resumes.
		return
	case errors.Is(err, context.Canceled):
		// Canceled by the user or by a lost lease; the database row is already
		// terminal or owned by another attempt.
		return
	case errors.Is(err, context.DeadlineExceeded) || runCtx.Err() == context.DeadlineExceeded:
		w.write(ctx, job.ID, func(writeCtx context.Context) error {
			return w.store.Fail(writeCtx, job, "运行超过最长执行时间", job.Attempt < w.maxAttempts)
		})
		return
	default:
		message := truncateRunes(err.Error(), 2048)
		w.write(ctx, job.ID, func(writeCtx context.Context) error {
			return w.store.Fail(writeCtx, job, message, job.Attempt < w.maxAttempts)
		})
	}
}

// heartbeat renews the lease and cancels the executor as soon as the run is no
// longer running (canceled, succeeded, or reaped by another worker).
func (w *Worker) heartbeat(ctx context.Context, job Job, cancel context.CancelFunc, done <-chan struct{}) {
	ticker := time.NewTicker(w.heartbeatInterval)
	defer ticker.Stop()
	for {
		select {
		case <-done:
			return
		case <-ctx.Done():
			return
		case <-ticker.C:
			status, err := w.store.RenewLease(ctx, job, w.leaseTTL)
			if err != nil || status != StatusRunning {
				cancel()
				return
			}
		}
	}
}

func (w *Worker) write(ctx context.Context, runID string, f func(context.Context) error) {
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := f(writeCtx); err != nil && !errors.Is(err, ErrLeaseLost) && ctx.Err() == nil {
		w.logger.Error("update durable cloud agent run", "run_id", runID, "error", err)
	}
}

func truncateRunes(value string, limit int) string {
	runes := []rune(value)
	if len(runes) <= limit {
		return value
	}
	return string(runes[:limit])
}
