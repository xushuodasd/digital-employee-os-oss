package volume

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestVolumeFilesAndQuota(t *testing.T) {
	root := t.TempDir()
	store, err := NewStore(root)
	if err != nil {
		t.Fatal(err)
	}
	view, err := store.Ensure(EnsureRequest{ID: "ws-1", OrgID: "org-a", ByteLimit: 2048, InodeLimit: 16})
	if err != nil {
		t.Fatal(err)
	}
	if view.Path == "" || view.QuotaMode == "" {
		t.Fatalf("unexpected view: %+v", view)
	}
	again, err := store.Ensure(EnsureRequest{ID: "ws-1", OrgID: "org-a", ByteLimit: 2048, InodeLimit: 16})
	if err != nil || again.Path != view.Path {
		t.Fatalf("ensure idempotent: %+v %v", again, err)
	}
	unchanged, err := store.Ensure(EnsureRequest{ID: "ws-1", OrgID: "org-a"})
	if err != nil || unchanged.ByteLimit != 2048 || unchanged.InodeLimit != 16 {
		t.Fatalf("ensure existing without quota override: %+v %v", unchanged, err)
	}

	if err := store.Mkdir("ws-1", "org-a", "docs"); err != nil {
		t.Fatal(err)
	}
	if err := store.WriteFile("ws-1", "org-a", "docs/hello.txt", bytes.NewReader([]byte("hello")), 5); err != nil {
		t.Fatal(err)
	}
	entries, err := store.List("ws-1", "org-a", "docs")
	if err != nil || len(entries) != 1 || entries[0].Name != "hello.txt" {
		t.Fatalf("list=%v err=%v", entries, err)
	}
	if _, err := store.List("ws-1", "org-a", "../escape"); !errors.Is(err, ErrForbiddenPath) {
		t.Fatalf("escape path err=%v", err)
	}
	if err := store.WriteFile("ws-1", "org-a", "big.bin", bytes.NewReader(bytes.Repeat([]byte("a"), 3000)), 3000); !errors.Is(err, ErrQuota) {
		t.Fatalf("expected quota error, got %v", err)
	}
	if err := store.Rename("ws-1", "org-a", "docs/hello.txt", "docs/hi.txt"); err != nil {
		t.Fatal(err)
	}
	file, info, err := store.OpenRead("ws-1", "org-a", "docs/hi.txt")
	if err != nil {
		t.Fatal(err)
	}
	if info.Size() != 5 {
		file.Close()
		t.Fatalf("size=%d", info.Size())
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
	if err := store.Delete("ws-1", "org-a", "docs"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.List("ws-1", "org-a", "docs"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("deleted dir still listed: %v", err)
	}
	const artifact = "tasks/task-1/output.txt"
	if err := store.WriteFile("ws-1", "org-a", artifact, strings.NewReader("task output"), 11); err != nil {
		t.Fatal(err)
	}
	taskFiles, err := store.List("ws-1", "org-a", "/tasks//./task-1/")
	if err != nil || len(taskFiles) != 1 || taskFiles[0].Path != artifact {
		t.Fatalf("task files=%v err=%v", taskFiles, err)
	}
	if !strings.HasPrefix(view.Path, filepath.Clean(root)) {
		t.Fatalf("path outside root: %s", view.Path)
	}
}

func TestVolumeFilesDoNotNavigateLinks(t *testing.T) {
	store, err := NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	view, err := store.Ensure(EnsureRequest{ID: "files", OrgID: "org"})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Mkdir(view.ID, view.OrgID, "documents"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("documents", filepath.Join(view.Path, "alias")); err != nil {
		t.Skipf("symbolic links unavailable: %v", err)
	}
	entries, err := store.List(view.ID, view.OrgID, "")
	if err != nil || len(entries) != 1 || entries[0].Name != "documents" {
		t.Fatalf("root entries=%v err=%v", entries, err)
	}
	if _, err := store.List(view.ID, view.OrgID, "alias/unlisted"); !errors.Is(err, ErrForbiddenPath) {
		t.Fatalf("directory path through link err=%v, want ErrForbiddenPath", err)
	}
}

func TestVolumeUploadQuotaCountsStagedFileOnce(t *testing.T) {
	store, err := NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	view, err := store.Ensure(EnsureRequest{ID: "files", OrgID: "org", ByteLimit: 5, InodeLimit: 3})
	if err != nil {
		t.Fatal(err)
	}

	if err := store.WriteFile(view.ID, view.OrgID, "byte-limit.txt", strings.NewReader("too big"), 0); !errors.Is(err, ErrQuota) {
		t.Fatalf("upload above byte quota err=%v, want ErrQuota", err)
	}
	if err := store.WriteFile(view.ID, view.OrgID, "tasks/run/output.txt", strings.NewReader("hello"), 5); !errors.Is(err, ErrQuota) {
		t.Fatalf("upload above inode quota err=%v, want ErrQuota", err)
	}
	entries, err := store.List(view.ID, view.OrgID, "")
	if err != nil || len(entries) != 0 {
		t.Fatalf("rejected upload left entries=%v err=%v", entries, err)
	}

	if err := store.WriteFile(view.ID, view.OrgID, "tasks/output.txt", strings.NewReader("hello"), 5); err != nil {
		t.Fatalf("upload within quota: %v", err)
	}
	usage, err := store.Measure(view.ID, view.OrgID)
	if err != nil || usage.Bytes != 5 || usage.Inodes != 3 {
		t.Fatalf("usage=%+v err=%v", usage, err)
	}
}

func TestVolumeListPathsPreserveExactNames(t *testing.T) {
	store, err := NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	view, err := store.Ensure(EnsureRequest{ID: "files", OrgID: "org"})
	if err != nil {
		t.Fatal(err)
	}
	names := []string{"report.txt", " report.txt"}
	if filepath.Separator == '/' {
		names = append(names, "report.txt ", `folder\report.txt`)
	}
	for _, name := range names {
		if err := os.WriteFile(filepath.Join(view.Path, name), []byte(name), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if filepath.Separator == '/' {
		invalidName := string([]byte{0xff})
		if err := os.WriteFile(filepath.Join(view.Path, invalidName), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	entries, err := store.List(view.ID, view.OrgID, "")
	if err != nil || len(entries) != len(names) {
		t.Fatalf("entries=%v err=%v", entries, err)
	}
	for _, entry := range entries {
		file, _, err := store.OpenRead(view.ID, view.OrgID, entry.Path)
		if err != nil {
			t.Fatalf("open listed path %q: %v", entry.Path, err)
		}
		contents, err := io.ReadAll(file)
		file.Close()
		if err != nil || string(contents) != entry.Name {
			t.Fatalf("listed path %q opened %q err=%v", entry.Path, contents, err)
		}
		if entry.Name != "report.txt" {
			if err := store.Delete(view.ID, view.OrgID, entry.Path); err != nil {
				t.Fatalf("delete %q: %v", entry.Path, err)
			}
		}
	}
	remaining, err := store.List(view.ID, view.OrgID, "")
	if err != nil || len(remaining) != 1 || remaining[0].Path != "report.txt" {
		t.Fatalf("remaining entries=%v err=%v", remaining, err)
	}
}
