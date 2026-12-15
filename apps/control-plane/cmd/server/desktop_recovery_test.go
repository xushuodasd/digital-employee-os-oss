package main

import (
	"context"
	"errors"
	"log/slog"
	"testing"
	"time"
)

func TestDesktopRecoveryRetriesAfterStartup(t *testing.T) {
	ctx, stop := context.WithTimeout(t.Context(), time.Second)
	defer stop()
	var calls int
	recoverDesktopTasks(ctx, slog.Default(), time.Millisecond, func(_ context.Context, before time.Time) (int64, error) {
		calls++
		if elapsed := time.Since(before); elapsed < 30*time.Minute || elapsed > 31*time.Minute {
			t.Fatalf("unexpected age threshold: %v", elapsed)
		}
		if calls == 1 {
			return 0, errors.New("temporary database failure")
		}
		stop()
		return 1, nil
	})
	if calls != 2 {
		t.Fatalf("recovery calls = %d, want startup and next scan", calls)
	}
}
