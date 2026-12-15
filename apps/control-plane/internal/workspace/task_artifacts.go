package workspace

import (
	"context"
	"fmt"
	"io"
	"strings"

	"github.com/deos/control-plane/internal/domain"
)

// TaskArtifacts writes a task owner's output without starting the workspace.
type TaskArtifacts struct {
	Workspaces interface {
		EnsurePersonalWorkspace(context.Context, string, string, string) (domain.Workspace, bool, error)
	}
	Volumes interface {
		volumeProvisioner
		Upload(context.Context, string, string, string, io.Reader, int64) error
	}
	ProfileID string
}

func (a TaskArtifacts) WriteTaskOutput(ctx context.Context, task domain.DesktopTask) error {
	profile := a.ProfileID
	if profile == "" {
		profile = domain.WorkspaceRuntimeInteractiveDefault
	}
	ws, _, err := a.Workspaces.EnsurePersonalWorkspace(ctx, task.OrgID, task.UserID, profile)
	if err != nil {
		return fmt.Errorf("ensure personal workspace: %w", err)
	}
	volume, err := EnsureVolume(ctx, a.Volumes, ws)
	if err != nil {
		return fmt.Errorf("ensure workspace volume: %w", err)
	}
	path := "tasks/" + task.ID + "/output.txt"
	if err := a.Volumes.Upload(ctx, volume.ID, ws.OrgID, path, strings.NewReader(task.Output), int64(len(task.Output))); err != nil {
		return fmt.Errorf("upload %s: %w", path, err)
	}
	return nil
}
