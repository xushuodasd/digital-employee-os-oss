package httpapi

import (
	"context"
	"testing"

	"github.com/deos/control-plane/internal/domain"
)

type recordingArtifactWriter struct {
	outputs []string
}

func (w *recordingArtifactWriter) WriteTaskOutput(_ context.Context, task domain.DesktopTask) error {
	w.outputs = append(w.outputs, task.Output)
	return nil
}

func TestDesktopArtifactsUseOnlyTheConfiguredWriter(t *testing.T) {
	writer := &recordingArtifactWriter{}
	// No root Handlers, store, runtime, or volume client is available to the desktop module.
	h := desktopHandlers{desktopDeps: desktopDeps{taskArtifacts: writer}}
	for _, task := range []domain.DesktopTask{
		{Status: domain.DesktopTaskFailed, Output: "partial"},
		{Status: domain.DesktopTaskAwaitingConfirmation, Output: "pending"},
		{Status: domain.DesktopTaskSucceeded, Output: " "},
		{Status: domain.DesktopTaskSucceeded, Output: "完成"},
	} {
		h.writeDesktopTaskArtifact(task)
	}
	if len(writer.outputs) != 1 || writer.outputs[0] != "完成" {
		t.Fatalf("unexpected artifact writes: %q", writer.outputs)
	}
}
