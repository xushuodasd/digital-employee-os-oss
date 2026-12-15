package dialog

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/deos/control-plane/internal/cloudagent/tools"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/workspace"
)

// SourceSearchConfig supplies operator-approved feeds and the live workspace
// policy lookup. The model selects a topic, never a source or an identity.
type SourceSearchConfig struct {
	SourcesJSON   string
	AllowHTTP     bool
	PrivateEgress *nodeagent.NetworkPolicy
	ReadPolicy    func(context.Context, string, string) (workspace.RuntimePolicy, error)
}

func (w *Worker) sourceSearch(job Job, volumeID string) (func(context.Context, string) (string, error), error) {
	if w.searchSources.SourcesJSON == "" {
		return nil, nil
	}
	broker, err := tools.New(tools.Config{
		SourcesJSON:   w.searchSources.SourcesJSON,
		AllowHTTP:     w.searchSources.AllowHTTP,
		PrivateEgress: w.searchSources.PrivateEgress,
		CheckLease: func(ctx context.Context, _ tools.Scope) error {
			_, _, err := w.authorize(ctx, job)
			return err
		},
		NetworkMode: func(ctx context.Context, _ tools.Scope) (workspace.NetworkMode, error) {
			callCtx, cancel := context.WithTimeout(ctx, storeCallTimeout)
			defer cancel()
			policy, err := w.searchSources.ReadPolicy(callCtx, job.OrgID, job.WorkspaceID)
			if err != nil {
				return "", err
			}
			if policy.NetworkPending {
				return workspace.NetworkDisabled, nil
			}
			return policy.NetworkMode, nil
		},
	})
	if err != nil {
		return nil, errors.New("approved source search is unavailable")
	}
	return func(ctx context.Context, query string) (string, error) {
		response, err := broker.Call(ctx, tools.Scope{
			RunID: job.RunID, OrgID: job.OrgID, OwnerID: job.OwnerID, WorkspaceID: job.WorkspaceID,
			VolumeID: volumeID, Skill: tools.SkillDailyBrief, Topic: query,
		}, tools.ToolSourcesRead, "source-search", nil)
		if errors.Is(err, ErrLeaseLost) || errors.Is(err, ErrAuthorization) || errors.Is(err, ErrPilotAdmission) ||
			errors.Is(err, tools.ErrNetworkDenied) {
			return "", err
		}
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		if err != nil {
			return "", errors.New("could not read the administrator-approved sources")
		}
		var parsed struct {
			Content string `json:"content"`
		}
		if json.Unmarshal(response, &parsed) != nil {
			return "", errors.New("could not read the administrator-approved sources")
		}
		return parsed.Content, nil
	}, nil
}
