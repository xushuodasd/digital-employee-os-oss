package tools

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"path"
	"strings"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/nodeagent"
)

// ArtifactPath is the deterministic per-run artifact location. Replaying a run
// targets the same file and never replaces an existing one.
func ArtifactPath(runID string) string {
	return "agent-runs/" + runID + ".md"
}

func (b *Broker) filesRead(ctx context.Context, scope Scope) ([]byte, error) {
	if b.volumes == nil {
		return nil, fmt.Errorf("%w: workspace volumes", ErrToolUnavailable)
	}
	sourcePath, err := validateSourcePath(scope.SourcePath)
	if err != nil {
		return nil, err
	}
	body, size, err := b.volumes.Download(ctx, scope.VolumeID, scope.OrgID, sourcePath)
	if err != nil {
		return nil, fmt.Errorf("read workspace source: %w", err)
	}
	defer body.Close()
	if size > maxContentBytes {
		return nil, fmt.Errorf("%w: source file exceeds the size limit", ErrInvalidArgs)
	}
	content, err := io.ReadAll(io.LimitReader(body, maxContentBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read workspace source: %w", err)
	}
	if len(content) > maxContentBytes {
		return nil, fmt.Errorf("%w: source file exceeds the size limit", ErrInvalidArgs)
	}
	if !utf8.Valid(content) {
		return nil, fmt.Errorf("%w: source file must be UTF-8", ErrInvalidArgs)
	}
	return marshal(struct {
		Content string `json:"content"`
	}{Content: string(content)})
}

func (b *Broker) filesWrite(ctx context.Context, scope Scope, markdown string) ([]byte, error) {
	if b.volumes == nil {
		return nil, fmt.Errorf("%w: workspace volumes", ErrToolUnavailable)
	}
	if err := b.ensureLease(ctx, scope); err != nil {
		return nil, err
	}
	artifact := ArtifactPath(scope.RunID)
	body := []byte(markdown)
	digest := sha256.Sum256(body)
	err := b.volumes.UploadIfAbsent(ctx, scope.VolumeID, scope.OrgID, artifact, bytes.NewReader(body), int64(len(body)))
	switch {
	case err == nil:
		return marshal(struct {
			Path string `json:"path"`
		}{Path: artifact})
	case errors.Is(err, nodeagent.ErrFileExists):
		// A retry may find the artifact written by an earlier attempt. Accept it
		// only when the bytes match; never overwrite user or earlier output.
		existing, size, readErr := b.volumes.Download(ctx, scope.VolumeID, scope.OrgID, artifact)
		if readErr != nil {
			return nil, fmt.Errorf("verify existing artifact: %w", readErr)
		}
		defer existing.Close()
		if size > int64(len(body)) {
			return nil, ErrArtifactConflict
		}
		content, readErr := io.ReadAll(io.LimitReader(existing, int64(len(body))+1))
		if readErr != nil {
			return nil, fmt.Errorf("verify existing artifact: %w", readErr)
		}
		if len(content) != len(body) || sha256.Sum256(content) != digest {
			return nil, ErrArtifactConflict
		}
		return marshal(struct {
			Path string `json:"path"`
		}{Path: artifact})
	default:
		return nil, fmt.Errorf("write workspace artifact: %w", err)
	}
}

// validateSourcePath accepts only a canonical, relative .csv path. The trusted
// integration supplies it from the frozen plan; traversal is still rejected.
func validateSourcePath(raw string) (string, error) {
	if raw == "" || len(raw) > 1024 || strings.ContainsAny(raw, "\x00\r\n\\") {
		return "", fmt.Errorf("%w: source path", ErrInvalidScope)
	}
	if strings.HasPrefix(raw, "/") || strings.HasSuffix(raw, "/") || path.Clean(raw) != raw {
		return "", fmt.Errorf("%w: source path", ErrInvalidScope)
	}
	if !strings.EqualFold(path.Ext(raw), ".csv") {
		return "", fmt.Errorf("%w: source path must be CSV", ErrInvalidScope)
	}
	for _, part := range strings.Split(raw, "/") {
		if part == "" || part == "." || part == ".." {
			return "", fmt.Errorf("%w: source path", ErrInvalidScope)
		}
	}
	return raw, nil
}
