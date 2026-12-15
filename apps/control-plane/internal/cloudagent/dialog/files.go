package dialog

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"path"
	"regexp"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/nodeagent"
)

const (
	maxFileBytes       = 64 << 10
	maxListEntries     = 50
	maxListEntryBytes  = 512
	maxListResultBytes = maxObservationBytes
)

var (
	errNotFound        = errors.New("file or directory not found")
	errFileTooLarge    = errors.New("file exceeds the size limit")
	errNotText         = errors.New("file is not valid UTF-8 text")
	errBinary          = errors.New("file contains binary or control characters")
	errArtifactExists  = errors.New("report artifact already exists and was not overwritten")
	errArtifactWritten = errors.New("a report artifact was already created for this run")
	errStorage         = errors.New("workspace storage is unavailable")
	errQuota           = errors.New("workspace storage quota is exhausted")

	// ErrConversationDirectory means the conversation's working directory is
	// absent from the workspace. The run stops before touching any file.
	ErrConversationDirectory = errors.New("conversation directory is not available")
)

var runIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)

// Files is the bounded file surface available to one dialog run. It exposes
// list/read of trusted workspace-relative paths and create-only report or
// edited copy artifacts. The node-agent volume layer rejects symlinked paths.
type Files struct {
	volumes  nodeagent.Volumes
	volumeID string
	orgID    string
	runID    string
	root     string

	mu          sync.Mutex
	wroteReport bool
}

func (f *Files) WriteEditedCopy(ctx context.Context, source, content string) (string, error) {
	cleaned, err := cleanPath(source, false)
	if err != nil {
		return "", err
	}
	if content != "" && validateText(content, maxEditableBytes) != nil {
		return "", errInvalidText
	}
	name := f.runID + "-edited-" + path.Base(cleaned)
	if !validEntryName(name) {
		return "", errInvalidPath
	}
	artifact := "agent-runs/" + name
	err = f.volumes.UploadIfAbsent(ctx, f.volumeID, f.orgID, artifact, strings.NewReader(content), int64(len(content)))
	switch {
	case err == nil:
		return artifact, nil
	case errors.Is(err, nodeagent.ErrFileExists):
		return "", errors.New("edited copy already exists and was not overwritten")
	case errors.Is(err, nodeagent.ErrQuota):
		return "", errQuota
	case ctx.Err() != nil:
		return "", ctx.Err()
	default:
		return "", storageError(err)
	}
}

// NewFiles binds the resolved workspace volume to one run. The run ID is used
// in the deterministic artifact path, so it is validated before any access.
// root is the conversation working directory relative to the workspace root;
// an empty root exposes the whole workspace. All file tools resolve paths
// inside it, while artifacts stay at the workspace root.
func NewFiles(volumes nodeagent.Volumes, volumeID, orgID, runID, root string) (*Files, error) {
	if volumes == nil || strings.TrimSpace(volumeID) == "" || strings.TrimSpace(orgID) == "" ||
		!runIDPattern.MatchString(runID) {
		return nil, errStorage
	}
	if root != "" {
		cleaned, err := cleanPath(root, false)
		if err != nil {
			return nil, err
		}
		root = cleaned
	}
	return &Files{volumes: volumes, volumeID: volumeID, orgID: orgID, runID: runID, root: root}, nil
}

// withRoot resolves a model-facing path against the conversation directory.
// "." is the directory itself, and an empty root keeps workspace paths as-is.
func (f *Files) withRoot(cleaned string) string {
	if f.root == "" {
		return cleaned
	}
	if cleaned == "." {
		return f.root
	}
	return f.root + "/" + cleaned
}

// VerifyRoot confirms the conversation directory exists and is readable before
// a run starts. An empty root is the workspace root and always exists. Any
// listing failure other than cancellation means the directory is unavailable
// (missing, not a directory, unreadable, or outside the volume).
func (f *Files) VerifyRoot(ctx context.Context) error {
	if f.root == "" {
		return nil
	}
	if _, err := f.volumes.ListFiles(ctx, f.volumeID, f.orgID, f.root); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return ErrConversationDirectory
	}
	return nil
}

// ArtifactPath is the deterministic per-run report location.
func (f *Files) ArtifactPath() string {
	return "agent-runs/" + f.runID + ".md"
}

type listEntry struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Dir  bool   `json:"dir"`
	Size int64  `json:"size"`
}

// List returns a bounded JSON listing of one workspace directory. Provider
// paths are never trusted; entries are reconstructed from validated names.
func (f *Files) List(ctx context.Context, rawPath string) (string, error) {
	cleaned, err := cleanPath(rawPath, true)
	if err != nil {
		return "", err
	}
	providerPath := f.withRoot(cleaned)
	if providerPath == "." {
		providerPath = ""
	}
	entries, err := f.volumes.ListFiles(ctx, f.volumeID, f.orgID, providerPath)
	if err != nil {
		return "", storageError(err)
	}

	list := make([]listEntry, 0, min(len(entries), maxListEntries))
	truncated := false
	for _, entry := range entries {
		if len(list) == maxListEntries {
			truncated = true
			break
		}
		if !validEntryName(entry.Name) {
			continue
		}
		entryPath := entry.Name
		if cleaned != "." {
			entryPath = cleaned + "/" + entry.Name
		}
		if len(entryPath) > maxListEntryBytes {
			truncated = true
			continue
		}
		size := entry.Size
		if size < 0 {
			size = 0
		}
		list = append(list, listEntry{
			Name: entry.Name, Path: entryPath, Dir: entry.IsDir, Size: size,
		})
	}

	for {
		payload, err := json.Marshal(struct {
			Path      string      `json:"path"`
			Entries   []listEntry `json:"entries"`
			Truncated bool        `json:"truncated,omitempty"`
		}{Path: cleaned, Entries: list, Truncated: truncated})
		if err != nil {
			return "", errStorage
		}
		if len(payload) <= maxListResultBytes || len(list) == 0 {
			return string(payload), nil
		}
		list = list[:len(list)-1]
		truncated = true
	}
}

// Read returns one bounded UTF-8 text file. Oversized, binary, and invalid
// files are reported as tool failures, never partially treated as success.
func (f *Files) Read(ctx context.Context, rawPath string) (string, error) {
	cleaned, err := cleanPath(rawPath, false)
	if err != nil {
		return "", err
	}
	body, size, err := f.volumes.Download(ctx, f.volumeID, f.orgID, f.withRoot(cleaned))
	if err != nil {
		return "", storageError(err)
	}
	defer body.Close()
	if size > maxFileBytes {
		return "", errFileTooLarge
	}
	content, err := io.ReadAll(io.LimitReader(body, maxFileBytes+1))
	if err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", errStorage
	}
	if len(content) > maxFileBytes {
		return "", errFileTooLarge
	}
	if !utf8.Valid(content) {
		return "", errNotText
	}
	for _, r := range string(content) {
		switch r {
		case '\n', '\r', '\t':
			continue
		}
		if unicode.IsControl(r) {
			return "", errBinary
		}
	}
	return string(content), nil
}

// WriteReport creates the run artifact exactly once. An existing artifact is
// never overwritten, including one created by an earlier attempt.
func (f *Files) WriteReport(ctx context.Context, content string) (string, error) {
	if err := validateText(content, maxReportBytes); err != nil {
		return "", errInvalidText
	}
	f.mu.Lock()
	if f.wroteReport {
		f.mu.Unlock()
		return "", errArtifactWritten
	}
	f.mu.Unlock()

	artifact := f.ArtifactPath()
	body := []byte(content)
	err := f.volumes.UploadIfAbsent(
		ctx, f.volumeID, f.orgID, artifact, bytes.NewReader(body), int64(len(body)),
	)
	switch {
	case err == nil:
		f.mu.Lock()
		f.wroteReport = true
		f.mu.Unlock()
		return artifact, nil
	case errors.Is(err, nodeagent.ErrFileExists):
		return "", errArtifactExists
	case errors.Is(err, nodeagent.ErrQuota):
		return "", errQuota
	case ctx.Err() != nil:
		return "", ctx.Err()
	default:
		return "", errStorage
	}
}

// storageError maps provider failures onto fixed, non-leaking messages.
func storageError(err error) error {
	switch {
	case errors.Is(err, nodeagent.ErrNotFound):
		return errNotFound
	case errors.Is(err, nodeagent.ErrInvalid), errors.Is(err, nodeagent.ErrConflict):
		return errInvalidPath
	default:
		return errStorage
	}
}

func validEntryName(name string) bool {
	if name == "" || name == "." || name == ".." || len(name) > 255 ||
		!utf8.ValidString(name) || strings.ContainsAny(name, "/\\\x00\r\n") ||
		strings.ContainsFunc(name, unicode.IsControl) {
		return false
	}
	return true
}
