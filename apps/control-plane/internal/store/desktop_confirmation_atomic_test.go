package store

import (
	"errors"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

func TestDesktopFinishConfirmationAtomic(t *testing.T) {
	t.Run("memory", func(t *testing.T) { checkDesktopFinishConfirmation(t, NewMemory()) })
	t.Run("postgres", func(t *testing.T) {
		st, _, _ := setupPostgres(t)
		checkDesktopFinishConfirmation(t, st)
	})
}

func checkDesktopFinishConfirmation(t *testing.T, st Store) {
	t.Helper()
	ctx := t.Context()
	const owner = "00000000-0000-0000-0000-000000000002"
	task, _, err := st.CreateDesktopTask(ctx, testOrgID, owner, domain.DesktopTaskInput{Title: "confirmation", Input: "confirm", Model: "deos-fast"}, "trace")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.StartDesktopTask(ctx, testOrgID, task.ID); err != nil {
		t.Fatal(err)
	}
	result := domain.DesktopTaskResult{Status: domain.DesktopTaskAwaitingConfirmation, Steps: []domain.EmployeeRunStep{{RequiresConfirmation: true}}}
	if _, err := st.FinishDesktopTask(ctx, testOrgID, task.ID, result); !errors.Is(err, ErrValidation) {
		t.Fatalf("invalid approval step: got %v, want validation failure", err)
	}
	current, err := st.GetDesktopTask(ctx, testOrgID, owner, task.ID)
	if err != nil || current.Status != domain.DesktopTaskRunning {
		t.Fatalf("invalid step committed task: %+v err=%v", current, err)
	}
	result.Steps[0].Tool = "bids.follow"
	result.Steps[0].Detail = "follow bid"
	if _, err := st.FinishDesktopTask(ctx, testOrgID, task.ID, result); err != nil {
		t.Fatal(err)
	}
	items, err := st.ListTaskConfirmations(ctx, testOrgID, owner, domain.ConfirmationPending, 10)
	if err != nil || len(items) != 1 || items[0].TaskID != task.ID || items[0].Action != "follow bid" {
		t.Fatalf("confirmations=%+v err=%v", items, err)
	}
}
