package store

import (
	"context"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

func TestMemoryTaskConfirmationDecideOnce(t *testing.T) {
	memory := NewMemory()
	ctx := context.Background()
	orgID := "00000000-0000-0000-0000-000000000001"
	userID := "00000000-0000-0000-0000-000000000002"

	task, _, err := memory.CreateDesktopTask(ctx, orgID, userID, domain.DesktopTaskInput{
		Title: "确认测试",
		Input: "需要确认",
		Model: "deos-fast",
	}, "trace-confirm")
	if err != nil {
		t.Fatalf("create task: %v", err)
	}
	if _, err := memory.StartDesktopTask(ctx, orgID, task.ID); err != nil {
		t.Fatalf("start task: %v", err)
	}
	if _, err := memory.FinishDesktopTask(ctx, orgID, task.ID, domain.DesktopTaskResult{
		Status: domain.DesktopTaskAwaitingConfirmation,
		Output: "等待确认",
		Steps: []domain.EmployeeRunStep{{
			Tool: "bids.follow", Status: domain.RunAwaitingConfirmation, RequiresConfirmation: true,
		}},
	}); err != nil {
		t.Fatalf("finish awaiting: %v", err)
	}

	item, err := memory.CreateTaskConfirmation(
		ctx, orgID, task.ID, userID, "bids.follow", "follow bid", 0, time.Now().UTC().Add(time.Hour),
	)
	if err != nil {
		t.Fatalf("create confirmation: %v", err)
	}
	again, err := memory.CreateTaskConfirmation(
		ctx, orgID, task.ID, userID, "bids.follow", "follow bid", 0, time.Now().UTC().Add(time.Hour),
	)
	if err != nil || again.ID != item.ID {
		t.Fatalf("idempotent create = %+v err=%v", again, err)
	}

	approved, updated, err := memory.DecideTaskConfirmation(
		ctx, orgID, item.ID, userID, domain.ConfirmationApproved, "ok",
	)
	if err != nil || approved.Status != domain.ConfirmationApproved || updated == nil || updated.Status != domain.DesktopTaskSucceeded {
		t.Fatalf("approve = %+v task=%+v err=%v", approved, updated, err)
	}
	if _, _, err := memory.DecideTaskConfirmation(
		ctx, orgID, item.ID, userID, domain.ConfirmationRejected, "",
	); err != ErrConflict {
		t.Fatalf("second decide = %v, want conflict", err)
	}
	finished, err := memory.GetDesktopTask(ctx, orgID, userID, task.ID)
	if err != nil || finished.Status != domain.DesktopTaskSucceeded {
		t.Fatalf("task after approve = %+v err=%v", finished, err)
	}
}
