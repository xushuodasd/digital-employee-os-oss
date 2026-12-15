package dialog

import (
	"context"
	"crypto/sha256"
	"fmt"
	"strings"
)

type editRequest struct {
	source string
	digest [sha256.Size]byte
	read   bool
}

func approvedWorkspacePath(history []Message, runID, command string) string {
	cleaned, err := cleanPath(approvedWorkspaceArgument(history, runID, command), false)
	if err != nil {
		return ""
	}
	return cleaned
}

func approvedWorkspaceArgument(history []Message, runID, command string) string {
	if runID == "" {
		return ""
	}
	for i := len(history) - 1; i >= 0; i-- {
		message := history[i]
		if message.RunID != runID || message.Role != "user" || message.Tool != "" {
			continue
		}
		firstLine, _, _ := strings.Cut(message.Content, "\n")
		argument, ok := strings.CutPrefix(strings.TrimSuffix(firstLine, "\r"), command+" ")
		if !ok {
			return ""
		}
		return argument
	}
	return ""
}

func (edit *editRequest) writeCopy(ctx context.Context, cfg RunnerConfig, action Action) toolOutcome {
	if edit.source == "" || edit.source != action.Path {
		return toolOutcome{content: "error: this run has no user authorization to edit that path"}
	}
	if !edit.read {
		return toolOutcome{content: "error: read the authorized source first; it must be up to 12 KiB"}
	}
	current, err := cfg.Files.Read(ctx, edit.source)
	if err != nil {
		return toolOutcome{content: "error: " + err.Error()}
	}
	if sha256.Sum256([]byte(current)) != edit.digest {
		edit.read = false
		return toolOutcome{content: "error: source changed; reread it before producing the edited copy"}
	}
	if err := cfg.Check(ctx); err != nil {
		return toolOutcome{stop: err}
	}
	artifact, err := cfg.Files.WriteEditedCopy(ctx, edit.source, action.Content)
	if err != nil {
		return toolOutcome{content: "error: " + err.Error()}
	}
	return toolOutcome{
		content:  fmt.Sprintf("edited copy created at %s\nsource: %s\nsource SHA-256: %x", artifact, edit.source, edit.digest),
		artifact: artifact,
		ok:       true,
	}
}
