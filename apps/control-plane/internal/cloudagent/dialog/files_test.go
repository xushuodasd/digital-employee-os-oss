package dialog

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/deos/control-plane/internal/nodeagent"
)

func newTestFiles(t *testing.T) (*Files, *nodeagent.FakeVolumes) {
	t.Helper()
	return newTestFilesAt(t, "")
}

func newTestFilesAt(t *testing.T, root string) (*Files, *nodeagent.FakeVolumes) {
	t.Helper()
	volumes := nodeagent.NewFakeVolumes()
	view, err := volumes.EnsureVolume(context.Background(), nodeagent.VolumeEnsureRequest{
		ID: "vol", OrgID: "org",
	})
	if err != nil {
		t.Fatalf("ensure fake volume: %v", err)
	}
	files, err := NewFiles(volumes, view.ID, view.OrgID, "run-1", root)
	if err != nil {
		t.Fatalf("NewFiles: %v", err)
	}
	return files, volumes
}

// missingRootVolumes reports unavailable conversation directories the way the
// node-agent does: a missing path as ErrNotFound and an unreadable path as a
// generic error. The shared fake returns an empty listing for a path without
// files, so the root check cannot be exercised against it directly.
type missingRootVolumes struct {
	*nodeagent.FakeVolumes
}

func (v *missingRootVolumes) ListFiles(ctx context.Context, id, orgID, path string) ([]nodeagent.FileEntry, error) {
	switch path {
	case "missing":
		return nil, nodeagent.ErrNotFound
	case "unreadable":
		return nil, errors.New("permission denied")
	}
	return v.FakeVolumes.ListFiles(ctx, id, orgID, path)
}

func TestFilesReadAndList(t *testing.T) {
	ctx := context.Background()
	files, volumes := newTestFiles(t)
	volumes.Files["vol"]["notes.txt"] = []byte("needle")
	volumes.Files["vol"]["dir/nested.txt"] = []byte("nested")

	content, err := files.Read(ctx, "notes.txt")
	if err != nil || content != "needle" {
		t.Fatalf("Read = %q, %v; want needle", content, err)
	}

	listing, err := files.List(ctx, ".")
	if err != nil {
		t.Fatalf("List root: %v", err)
	}
	if !strings.Contains(listing, `"notes.txt"`) || strings.Contains(listing, "nested.txt") {
		t.Fatalf("root listing = %s", listing)
	}

	nested, err := files.List(ctx, "dir")
	if err != nil {
		t.Fatalf("List dir: %v", err)
	}
	if !strings.Contains(nested, `"path":"dir/nested.txt"`) {
		t.Fatalf("nested listing = %s", nested)
	}
}

func TestFilesRejectUnsafePaths(t *testing.T) {
	ctx := context.Background()
	files, _ := newTestFiles(t)

	for _, raw := range []string{
		"", "..", "../secret", "/etc/passwd", "a/../b", "a//b", "./a",
		"a/", "a\\b", "C:/secret", "a\x00b", "a\nb",
	} {
		if _, err := files.Read(ctx, raw); !errors.Is(err, errInvalidPath) {
			t.Errorf("Read(%q) error = %v, want invalid path", raw, err)
		}
		if raw != "" {
			if _, err := files.List(ctx, raw); err == nil {
				t.Errorf("List(%q) accepted an unsafe path", raw)
			}
		}
	}
	if _, err := files.List(ctx, "."); err != nil {
		t.Fatalf("List(root): %v", err)
	}
}

func TestFilesRejectOversizedAndBinaryReads(t *testing.T) {
	ctx := context.Background()
	files, volumes := newTestFiles(t)

	volumes.Files["vol"]["big.txt"] = []byte(strings.Repeat("a", maxFileBytes+1))
	if _, err := files.Read(ctx, "big.txt"); !errors.Is(err, errFileTooLarge) {
		t.Fatalf("oversized read error = %v", err)
	}

	volumes.Files["vol"]["binary.txt"] = []byte{0xff, 0xfe}
	if _, err := files.Read(ctx, "binary.txt"); !errors.Is(err, errNotText) {
		t.Fatalf("binary read error = %v", err)
	}

	volumes.Files["vol"]["control.txt"] = []byte("ok\x01no")
	if _, err := files.Read(ctx, "control.txt"); !errors.Is(err, errBinary) {
		t.Fatalf("control read error = %v", err)
	}
}

func TestFilesWriteReportIsCreateOnly(t *testing.T) {
	ctx := context.Background()
	files, volumes := newTestFiles(t)

	path, err := files.WriteReport(ctx, "# First")
	if err != nil {
		t.Fatalf("WriteReport: %v", err)
	}
	if path != "agent-runs/run-1.md" {
		t.Fatalf("artifact = %q", path)
	}
	if got := string(volumes.Files["vol"][path]); got != "# First" {
		t.Fatalf("artifact content = %q", got)
	}
	if _, err := files.WriteReport(ctx, "# Second"); !errors.Is(err, errArtifactWritten) {
		t.Fatalf("second write error = %v", err)
	}
	if got := string(volumes.Files["vol"][path]); got != "# First" {
		t.Fatalf("artifact was overwritten: %q", got)
	}

	existing, err := NewFiles(volumes, "vol", "org", "run-1", "")
	if err != nil {
		t.Fatalf("NewFiles: %v", err)
	}
	if _, err := existing.WriteReport(ctx, "# Replacement"); !errors.Is(err, errArtifactExists) {
		t.Fatalf("existing artifact error = %v", err)
	}
	if got := string(volumes.Files["vol"][path]); got != "# First" {
		t.Fatalf("existing artifact changed: %q", got)
	}
	if _, err := files.WriteReport(ctx, strings.Repeat("a", maxReportBytes+1)); !errors.Is(err, errInvalidText) {
		t.Fatalf("oversized report error = %v", err)
	}
}

func TestNewFilesValidatesRunID(t *testing.T) {
	volumes := nodeagent.NewFakeVolumes()
	for _, runID := range []string{"", "../escape", "a/b", strings.Repeat("a", 130)} {
		if _, err := NewFiles(volumes, "vol", "org", runID, ""); err == nil {
			t.Errorf("NewFiles accepted run ID %q", runID)
		}
	}
}

func TestNewFilesRejectsInvalidRoot(t *testing.T) {
	volumes := nodeagent.NewFakeVolumes()
	for _, root := range []string{"/abs", "a/../b", "../escape", "a//b", `a\b`, "a\x00b"} {
		if _, err := NewFiles(volumes, "vol", "org", "run-1", root); err == nil {
			t.Errorf("NewFiles accepted root %q", root)
		}
	}
}

func TestFilesConversationRoot(t *testing.T) {
	ctx := context.Background()
	files, volumes := newTestFilesAt(t, "projects/账本")
	volumes.Files["vol"]["projects/账本/ledger.txt"] = []byte("ledger")
	volumes.Files["vol"]["outside.txt"] = []byte("outside")

	content, err := files.Read(ctx, "ledger.txt")
	if err != nil || content != "ledger" {
		t.Fatalf("Read = %q, %v; want ledger", content, err)
	}

	listing, err := files.List(ctx, ".")
	if err != nil {
		t.Fatalf("List root: %v", err)
	}
	if !strings.Contains(listing, `"ledger.txt"`) || strings.Contains(listing, "outside.txt") {
		t.Fatalf("root listing = %s", listing)
	}

	if _, err := files.List(ctx, ".."); err == nil {
		t.Fatal("List(..) accepted a path above the conversation root")
	}
	if _, err := files.Read(ctx, "../outside.txt"); err == nil {
		t.Fatal("Read(../outside.txt) escaped the conversation root")
	}
}

func TestFilesVerifyRoot(t *testing.T) {
	ctx := context.Background()
	volumes := &missingRootVolumes{FakeVolumes: nodeagent.NewFakeVolumes()}
	view, err := volumes.EnsureVolume(ctx, nodeagent.VolumeEnsureRequest{ID: "vol", OrgID: "org"})
	if err != nil {
		t.Fatalf("ensure fake volume: %v", err)
	}

	missing, err := NewFiles(volumes, view.ID, view.OrgID, "run-1", "missing")
	if err != nil {
		t.Fatalf("NewFiles: %v", err)
	}
	if err := missing.VerifyRoot(ctx); !errors.Is(err, ErrConversationDirectory) {
		t.Fatalf("VerifyRoot(missing) = %v, want ErrConversationDirectory", err)
	}

	unreadable, err := NewFiles(volumes, view.ID, view.OrgID, "run-1", "unreadable")
	if err != nil {
		t.Fatalf("NewFiles: %v", err)
	}
	if err := unreadable.VerifyRoot(ctx); !errors.Is(err, ErrConversationDirectory) {
		t.Fatalf("VerifyRoot(unreadable) = %v, want ErrConversationDirectory", err)
	}

	volumes.Files["vol"]["projects/账本/ledger.txt"] = []byte("ledger")
	present, err := NewFiles(volumes, view.ID, view.OrgID, "run-1", "projects/账本")
	if err != nil {
		t.Fatalf("NewFiles: %v", err)
	}
	if err := present.VerifyRoot(ctx); err != nil {
		t.Fatalf("VerifyRoot(present) = %v, want nil", err)
	}
}

func TestFailureContentConversationDirectory(t *testing.T) {
	if got := failureContent(ErrConversationDirectory); got != "会话工作目录不存在或已被删除，请恢复目录后重试。" {
		t.Fatalf("failureContent = %q", got)
	}
}
