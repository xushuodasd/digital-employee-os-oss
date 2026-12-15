package main

import (
	"context"
	"log/slog"
	"time"

	"github.com/deos/control-plane/internal/store"
)

// Each scan fails abandoned tasks without replaying external side effects.
func recoverDesktopTasks(ctx context.Context, logger *slog.Logger, interval time.Duration, scan func(context.Context, time.Time) (int64, error)) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for ctx.Err() == nil {
		scanCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		count, err := scan(scanCtx, time.Now().UTC().Add(-store.DesktopTaskStaleAfter))
		cancel()
		if err != nil && ctx.Err() == nil {
			logger.Warn("recover stale desktop tasks failed", "err", err)
		} else if count > 0 {
			logger.Warn("marked stale desktop tasks failed", "count", count)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
