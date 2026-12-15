package workspace

import (
	"context"
	"errors"
	"strings"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
)

type volumeProvisioner interface {
	GetVolume(context.Context, string, string) (nodeagent.VolumeView, error)
	EnsureVolume(context.Context, nodeagent.VolumeEnsureRequest) (nodeagent.VolumeView, error)
}

// EnsureVolume provisions storage for a workspace independently of its runtime.
func EnsureVolume(ctx context.Context, volumes volumeProvisioner, ws domain.Workspace) (nodeagent.VolumeView, error) {
	if volumes == nil {
		return nodeagent.VolumeView{}, errors.New("workspace volumes are not configured on the node agent")
	}

	id := strings.TrimSpace(ws.VolumeID)
	if id == "" {
		id = ws.ID
	}
	view, err := volumes.GetVolume(ctx, id, ws.OrgID)
	if !errors.Is(err, nodeagent.ErrNotFound) {
		return view, err
	}
	return volumes.EnsureVolume(ctx, nodeagent.VolumeEnsureRequest{ID: id, OrgID: ws.OrgID})
}
