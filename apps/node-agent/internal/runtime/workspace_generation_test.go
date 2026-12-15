package runtime

import (
	"errors"
	"path/filepath"
	"testing"
)

func TestWorkspaceGenerationRequiresSyncBeforeMutationAndOnRetry(t *testing.T) {
	m := newTestManager(t, nil)
	const orgID, workloadID = "tenant-a", "workspace-a"
	previous, next := int64(1), int64(2)
	noop := func() error { return nil }
	if err := m.WithWorkspaceGeneration(t.Context(), orgID, workloadID, &previous, noop); err != nil {
		t.Fatal(err)
	}

	mutations := 0
	mutate := func() error {
		mutations++
		return nil
	}
	failedSync := errors.New("simulated storage sync failure")
	failBeforeRename := func(path string) error {
		if filepath.Ext(path) == ".tmp" {
			return failedSync
		}
		return syncWorkspaceGenerationPath(path)
	}
	if err := m.withWorkspaceGeneration(t.Context(), orgID, workloadID, &next, failBeforeRename, mutate); !errors.Is(err, failedSync) {
		t.Fatalf("advance with unsynced temporary file returned %v", err)
	}
	if err := m.WithWorkspaceGeneration(t.Context(), orgID, workloadID, &previous, noop); err != nil {
		t.Fatalf("unflushed file replaced the existing fence: %v", err)
	}

	failAfterRename := func(path string) error {
		if filepath.Base(path) == "workspace-generations" {
			return failedSync
		}
		return syncWorkspaceGenerationPath(path)
	}
	for range 2 {
		if err := m.withWorkspaceGeneration(t.Context(), orgID, workloadID, &next, failAfterRename, mutate); !errors.Is(err, failedSync) {
			t.Fatalf("advance or retry with unsynced directory returned %v", err)
		}
	}
	if mutations != 0 {
		t.Fatalf("node mutated %d times before the fence was durable", mutations)
	}
	if err := m.WithWorkspaceGeneration(t.Context(), orgID, workloadID, &previous, mutate); !errors.Is(err, ErrWorkspaceGenerationSuperseded) {
		t.Fatalf("older generation entered after the higher generation was renamed: %v", err)
	}
	if err := m.WithWorkspaceGeneration(t.Context(), orgID, workloadID, &next, mutate); err != nil || mutations != 1 {
		t.Fatalf("retry after sync recovery ran %d mutations, %v", mutations, err)
	}
}
