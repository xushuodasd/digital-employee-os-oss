package programapp

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"path"

	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/google/uuid"
)

// CheckWorkspaceSource checks exactly one selected source in the existing
// isolated program runtime. Its caller revalidates permissions and source
// bytes before the platform launches the temporary workload.
func (s *Service) CheckWorkspaceSource(
	ctx context.Context, p Project, source []byte, authorize func(context.Context) error,
) (result error) {
	if err := p.validate(); err != nil {
		return err
	}
	if authorize == nil || !validSource(source) {
		return fmt.Errorf("%w: a verified UTF-8 Python entry point is required", ErrInvalid)
	}
	if err := authorize(ctx); err != nil {
		return err
	}
	// The stable quota is per user and workspace. Temporary source directories
	// are unique, and never come from the interactive user's writable mount.
	stageID := p.key("qy-work-check-", "", "")
	stage, err := s.provision(ctx, p, stageID, maxSourceBytes, sourceInodes)
	if err != nil {
		return err
	}
	stageDir := uuid.NewString()
	workloadID := "qy-test-" + stageDir
	launchAttempted := false
	discardStage := true
	defer func() {
		if !discardStage {
			return
		}
		if launchAttempted {
			if err := s.removeTemporaryWorkload(ctx, workloadID, p.OrgID); err != nil {
				result = errors.Join(result, err)
				return
			}
		}
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), temporaryCleanupTimeout)
		defer cancel()
		if err := s.client.DeleteFile(cleanup, stageID, p.OrgID, stageDir); err != nil && !errors.Is(err, nodeagent.ErrNotFound) {
			result = errors.Join(result, err)
		}
	}()
	if err := s.client.UploadIfAbsent(ctx, stageID, p.OrgID, path.Join(stageDir, mainFile), bytes.NewReader(source), int64(len(source))); err != nil {
		if errors.Is(err, nodeagent.ErrFileExists) {
			discardStage = false
		}
		return err
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(source))
	if err := authorize(ctx); err != nil {
		return err
	}
	// The workspace source check exercises the same AI environment and single
	// egress rule as preview and release.
	spec := s.workload(p, workloadID, digest, path.Join(stage.Path, stageDir), "", s.resolveProgramAI(ctx, p))
	launchAttempted = true
	if _, err := s.client.CreateWorkload(ctx, spec); err != nil {
		return err
	}
	if err := s.awaitReady(ctx, p, workloadID); err != nil {
		return err
	}
	return authorize(ctx)
}
