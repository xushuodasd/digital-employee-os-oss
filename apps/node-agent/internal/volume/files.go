package volume

import (
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	MaxUploadBytes int64 = 32 << 20
	MaxListEntries       = 1000
)

var (
	ErrNotADirectory = errors.New("not a directory")
	ErrExists        = errors.New("already exists")
	ErrFileExists    = errors.New("file already exists")
	ErrForbiddenPath = errors.New("path escapes volume")
)

// Entry is one directory listing row.
type Entry struct {
	Name    string    `json:"name"`
	Path    string    `json:"path"`
	IsDir   bool      `json:"isDir"`
	Size    int64     `json:"size"`
	ModTime time.Time `json:"modTime"`
}

func normalizeVolumePath(rel string) (string, error) {
	var clean []string
	for _, part := range strings.Split(rel, "/") {
		switch part {
		case "", ".":
			continue
		case "..":
			return "", ErrForbiddenPath
		default:
			if filepath.Separator == '\\' && strings.TrimRight(part, " .") != part {
				return "", ErrForbiddenPath
			}
			clean = append(clean, part)
		}
	}
	if len(clean) == 0 {
		return ".", nil
	}
	name, err := filepath.Localize(strings.Join(clean, "/"))
	if err != nil {
		return "", ErrForbiddenPath
	}
	return name, nil
}

func (s *Store) openFilePath(id, orgID, rel string) (*os.Root, string, error) {
	name, err := normalizeVolumePath(rel)
	if err != nil {
		return nil, "", err
	}
	volumePath, err := s.PathFor(id, orgID)
	if err != nil {
		return nil, "", err
	}
	root, err := os.OpenRoot(volumePath)
	if err != nil {
		return nil, "", err
	}
	if _, err := inspectVolumePath(root, name); err != nil {
		root.Close()
		return nil, "", err
	}
	return root, name, nil
}

// User paths exclude links. Root-relative operations also keep in-flight
// filesystem changes from redirecting an operation outside the volume.
// Return the number of directories or files still missing from the path.
func inspectVolumePath(root *os.Root, name string) (int64, error) {
	if name == "." {
		return 0, nil
	}
	current := ""
	parts := strings.Split(name, string(os.PathSeparator))
	for index, part := range parts {
		current = filepath.Join(current, part)
		info, err := root.Lstat(current)
		if errors.Is(err, os.ErrNotExist) {
			return int64(len(parts) - index), nil
		}
		if err != nil {
			return 0, err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return 0, fmt.Errorf("%w: symlink not allowed", ErrForbiddenPath)
		}
		if current != name && !info.IsDir() {
			return 0, ErrNotADirectory
		}
	}
	return 0, nil
}

func (s *Store) List(id, orgID, rel string) ([]Entry, error) {
	root, name, err := s.openFilePath(id, orgID, rel)
	if err != nil {
		return nil, err
	}
	defer root.Close()

	info, err := root.Lstat(name)
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, ErrNotADirectory
	}

	entries, err := fs.ReadDir(root.FS(), filepath.ToSlash(name))
	if err != nil {
		return nil, err
	}
	if len(entries) > MaxListEntries {
		entries = entries[:MaxListEntries]
	}
	out := make([]Entry, 0, len(entries))
	for _, entry := range entries {
		info, err := entry.Info()
		if err != nil || info.Mode()&os.ModeSymlink != 0 {
			continue
		}
		entryPath := filepath.ToSlash(filepath.Join(name, entry.Name()))
		if _, err := normalizeVolumePath(entryPath); err != nil {
			continue
		}
		out = append(out, Entry{
			Name:    entry.Name(),
			Path:    entryPath,
			IsDir:   info.IsDir(),
			Size:    info.Size(),
			ModTime: info.ModTime().UTC(),
		})
	}
	return out, nil
}

func (s *Store) Mkdir(id, orgID, rel string) error {
	if err := s.CheckQuota(id, orgID, 0, 1); err != nil {
		return err
	}
	root, name, err := s.openFilePath(id, orgID, rel)
	if err != nil {
		return err
	}
	defer root.Close()

	return mkdirWorkspace(root, name)
}

func mkdirWorkspace(root *os.Root, name string) error {
	if err := root.Mkdir(name, 0o700); err != nil {
		if errors.Is(err, os.ErrExist) {
			return ErrExists
		}
		return err
	}
	_ = chownWorkspaceEntry(root, name)
	return nil
}

func mkdirWorkspaceParents(root *os.Root, name string) error {
	if name == "." {
		return nil
	}
	if err := mkdirWorkspaceParents(root, filepath.Dir(name)); err != nil {
		return err
	}
	if err := mkdirWorkspace(root, name); !errors.Is(err, ErrExists) {
		return err
	}
	info, err := root.Lstat(name)
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return ErrForbiddenPath
	}
	if !info.IsDir() {
		return ErrNotADirectory
	}
	return nil
}

func (s *Store) Rename(id, orgID, fromRel, toRel string) error {
	root, from, err := s.openFilePath(id, orgID, fromRel)
	if err != nil {
		return err
	}
	defer root.Close()

	to, err := normalizeVolumePath(toRel)
	if err != nil {
		return err
	}
	if from == "." {
		return fmt.Errorf("%w: cannot rename volume root", ErrInvalid)
	}
	if _, err := inspectVolumePath(root, to); err != nil {
		return err
	}
	if _, err := root.Lstat(from); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return ErrNotFound
		}
		return err
	}
	if _, err := root.Lstat(to); err == nil {
		return ErrExists
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return root.Rename(from, to)
}

func (s *Store) Delete(id, orgID, rel string) error {
	root, name, err := s.openFilePath(id, orgID, rel)
	if err != nil {
		return err
	}
	defer root.Close()

	if name == "." {
		return fmt.Errorf("%w: cannot delete volume root", ErrInvalid)
	}
	if _, err := root.Lstat(name); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return ErrNotFound
		}
		return err
	}
	return root.RemoveAll(name)
}

func (s *Store) OpenRead(id, orgID, rel string) (*os.File, os.FileInfo, error) {
	root, name, err := s.openFilePath(id, orgID, rel)
	if err != nil {
		return nil, nil, err
	}
	defer root.Close()

	info, err := root.Lstat(name)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil, ErrNotFound
	}
	if err != nil {
		return nil, nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, nil, ErrInvalid
	}
	file, err := root.Open(name)
	if err != nil {
		return nil, nil, err
	}
	opened, err := file.Stat()
	if err != nil {
		file.Close()
		return nil, nil, err
	}
	if !opened.Mode().IsRegular() || !os.SameFile(info, opened) {
		file.Close()
		return nil, nil, ErrInvalid
	}
	return file, opened, nil
}

// WriteFile streams content into a temp file then renames into place.
func (s *Store) WriteFile(id, orgID, rel string, body io.Reader, sizeHint int64) error {
	return s.writeFile(id, orgID, rel, body, sizeHint, false)
}

// WriteFileIfAbsent publishes only if no file already occupies the destination.
func (s *Store) WriteFileIfAbsent(id, orgID, rel string, body io.Reader, sizeHint int64) error {
	return s.writeFile(id, orgID, rel, body, sizeHint, true)
}

func (s *Store) writeFile(id, orgID, rel string, body io.Reader, sizeHint int64, createOnly bool) error {
	root, name, err := s.openFilePath(id, orgID, rel)
	if err != nil {
		return err
	}
	defer root.Close()

	if name == "." {
		return fmt.Errorf("%w: cannot write volume root", ErrInvalid)
	}
	if createOnly {
		if _, err := root.Lstat(name); err == nil {
			return ErrFileExists
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	if sizeHint > MaxUploadBytes {
		return fmt.Errorf("%w: file exceeds %d bytes", ErrQuota, MaxUploadBytes)
	}
	if err := s.CheckQuota(id, orgID, sizeHint, 1); err != nil {
		return err
	}
	tmpName := ".upload-" + rand.Text()
	tmp, err := root.OpenFile(tmpName, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	defer func() {
		_ = tmp.Close()
		_ = root.Remove(tmpName)
	}()
	limited := io.LimitReader(body, MaxUploadBytes+1)
	written, err := io.Copy(tmp, limited)
	if err != nil {
		return err
	}
	if written > MaxUploadBytes {
		return fmt.Errorf("%w: file exceeds %d bytes", ErrQuota, MaxUploadBytes)
	}
	parent := filepath.Dir(name)
	missingParents, err := inspectVolumePath(root, parent)
	if err != nil {
		return err
	}
	// The staged upload already counts toward measured bytes and inodes.
	if err := s.CheckQuota(id, orgID, 0, missingParents); err != nil {
		return err
	}
	if err := mkdirWorkspaceParents(root, parent); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	_ = chownWorkspaceEntry(root, tmpName)
	if _, err := inspectVolumePath(root, name); err != nil {
		return err
	}
	if !createOnly {
		return root.Rename(tmpName, name)
	}
	// Link publishes the completed file atomically without replacing a sibling.
	err = root.Link(tmpName, name)
	if errors.Is(err, os.ErrExist) {
		return ErrFileExists
	}
	return err
}
