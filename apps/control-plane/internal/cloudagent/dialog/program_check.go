package dialog

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"path"

	"github.com/deos/control-plane/internal/programapp"
)

type WorkspaceProgramCheck func(context.Context, programapp.Project, []byte, func(context.Context) error) error

var errProgramSourceChanged = errors.New("program source changed; send a fresh /check-program request")

type programRequest struct {
	source    string
	attempted bool
}

func approvedProgramPath(history []Message, cfg RunnerConfig) string {
	if cfg.CheckProgram == nil {
		return ""
	}
	source := approvedWorkspacePath(history, cfg.RunID, "/check-program")
	if path.Ext(source) != ".py" {
		return ""
	}
	return source
}

func (program *programRequest) check(ctx context.Context, cfg RunnerConfig, action Action) toolOutcome {
	if program.source == "" || action.Path != program.source {
		return toolOutcome{content: "error: this run has no user-approved Python entry point or the isolated runtime is unavailable"}
	}
	if program.attempted {
		return toolOutcome{content: "error: this run already attempted its program check"}
	}
	source, err := cfg.Files.Read(ctx, program.source)
	if err != nil {
		return toolOutcome{content: "error: " + err.Error()}
	}
	digest := sha256.Sum256([]byte(source))
	verify := func(verifyCtx context.Context) error {
		if err := cfg.Check(verifyCtx); err != nil {
			return err
		}
		current, err := cfg.Files.Read(verifyCtx, program.source)
		if err != nil || sha256.Sum256([]byte(current)) != digest {
			if verifyCtx.Err() != nil {
				return verifyCtx.Err()
			}
			return errProgramSourceChanged
		}
		return cfg.Check(verifyCtx)
	}
	program.attempted = true
	err = cfg.CheckProgram(ctx, []byte(source), verify)
	switch {
	case errors.Is(err, ErrLeaseLost) || errors.Is(err, ErrAuthorization) || errors.Is(err, ErrPilotAdmission):
		return toolOutcome{stop: err}
	case errors.Is(err, errProgramSourceChanged):
		return toolOutcome{content: "error: " + errProgramSourceChanged.Error()}
	case errors.Is(err, programapp.ErrCheckFailed):
		return toolOutcome{content: "error: the Python entry point must serve /healthz and an HTML homepage on port 8000"}
	case err != nil:
		return toolOutcome{content: "error: isolated program check is unavailable"}
	default:
		return toolOutcome{content: fmt.Sprintf("isolated Linux startup passed GET /healthz and GET /\nsource: %s\nsource SHA-256: %x", program.source, digest), ok: true}
	}
}

// programCheckProject scopes an arbitrary workspace source check to the owner's
// stable volume key. The check has no personal app identity, so ProgramID stays
// empty and the container never receives a DEOS_PROGRAM_ID that would resolve
// to the owner as an app.
func programCheckProject(job Job) programapp.Project {
	return programapp.Project{OrgID: job.OrgID, WorkspaceID: job.WorkspaceID, AppID: job.OwnerID, VersionID: job.RunID}
}

func (w *Worker) programCheckForRun(job Job) func(context.Context, []byte, func(context.Context) error) error {
	if w.workspaceProgramCheck == nil {
		return nil
	}
	project := programCheckProject(job)
	return func(ctx context.Context, source []byte, verify func(context.Context) error) error {
		return w.workspaceProgramCheck(ctx, project, source, verify)
	}
}
