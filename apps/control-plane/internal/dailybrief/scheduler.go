package dailybrief

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"
)

type Scheduler struct {
	store       *SchedulerStore
	runner      *Runner
	mailer      *Mailer
	logger      *slog.Logger
	concurrency int
}

func NewScheduler(store *SchedulerStore, runner *Runner, mailer *Mailer, logger *slog.Logger, concurrency int) *Scheduler {
	return &Scheduler{store: store, runner: runner, mailer: mailer, logger: logger, concurrency: concurrency}
}

func (s *Scheduler) Run(ctx context.Context) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	slots := make(chan struct{}, s.concurrency)
	workers := sync.WaitGroup{}
	defer workers.Wait()
	for {
		pollCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
		s.dispatch(ctx, pollCtx, slots, &workers)
		cancel()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Scheduler) dispatch(ctx, pollCtx context.Context, slots chan struct{}, workers *sync.WaitGroup) {
	if err := s.store.EnqueueDue(pollCtx, time.Now().UTC()); err != nil {
		s.logger.Error("queue scheduled briefs", "error", err)
	}
	if err := s.store.reap(pollCtx); err != nil {
		s.logger.Error("recover interrupted briefs", "error", err)
	}
	for len(slots) < cap(slots) {
		job, err := s.store.claim(pollCtx)
		if err != nil {
			s.logger.Error("claim brief job", "error", err)
			return
		}
		if job == nil {
			return
		}
		slots <- struct{}{}
		workers.Go(func() {
			defer func() { <-slots }()
			s.execute(ctx, *job)
		})
	}
}

func (s *Scheduler) execute(ctx context.Context, run job) {
	result, err := s.runner.Run(ctx, run.ID, run.Topic, func(stage string) error {
		progressCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		return s.store.progress(progressCtx, run, stage)
	})
	if ctx.Err() != nil {
		// Let the persisted lease expire so another scheduler can resume after shutdown.
		return
	}
	if err != nil {
		message := "暂时无法保存简报进度"
		retry := true
		var busy *runnerBusyError
		if errors.As(err, &busy) {
			s.write(ctx, run.ID, func(writeCtx context.Context) error {
				return s.store.deferBusyJob(writeCtx, run, busy.delay)
			})
			return
		}
		var remoteErr *runnerError
		if errors.As(err, &remoteErr) {
			message, retry = remoteErr.message, remoteErr.retryable
		}
		s.write(ctx, run.ID, func(writeCtx context.Context) error {
			return s.store.fail(writeCtx, run, message, retry)
		})
		return
	}
	var saved, deliver bool
	s.write(ctx, run.ID, func(writeCtx context.Context) error {
		var saveErr error
		saved, deliver, saveErr = s.store.saveResult(writeCtx, run, result.Title, result.Markdown)
		return saveErr
	})
	if !saved || !deliver {
		return
	}
	// The durable sending marker prevents an automatic resend after an
	// interruption whose SMTP outcome cannot be determined.
	deliveryStatus, detail := "failed", "邮件投递未配置"
	if s.mailer != nil {
		deliveryStatus, detail = s.mailer.Send(ctx, run.ID, run.Recipient, result.Title, result.Markdown)
	}
	s.write(ctx, run.ID, func(writeCtx context.Context) error {
		return s.store.recordDelivery(writeCtx, run, deliveryStatus, detail)
	})
}

func (s *Scheduler) write(ctx context.Context, runID string, f func(context.Context) error) {
	writeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := f(writeCtx); err != nil && ctx.Err() == nil {
		s.logger.Error("update durable brief job", "run_id", runID, "error", err)
	}
}
