package volume

import (
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	DefaultBytes  int64 = 256 << 20
	DefaultInodes int64 = 8192
	workspaceUID        = 65532
	workspaceGID        = 65532
)

var (
	ErrNotFound = errors.New("volume not found")
	ErrConflict = errors.New("volume conflict")
	ErrInvalid  = errors.New("invalid volume request")
	ErrQuota    = errors.New("volume quota exceeded")
	idPattern   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
)

// Meta is the durable volume record kept under the volume root.
type Meta struct {
	ID         string    `json:"id"`
	OrgID      string    `json:"orgId"`
	Path       string    `json:"path"`
	ProjectID  uint32    `json:"projectId"`
	ByteLimit  int64     `json:"byteLimit"`
	InodeLimit int64     `json:"inodeLimit"`
	HardQuota  bool      `json:"hardQuota"`
	QuotaMode  string    `json:"quotaMode"`
	CreatedAt  time.Time `json:"createdAt"`
	UpdatedAt  time.Time `json:"updatedAt"`
}

// Usage is observed occupancy under the volume root.
type Usage struct {
	Bytes      int64 `json:"bytes"`
	Inodes     int64 `json:"inodes"`
	ByteLimit  int64 `json:"byteLimit"`
	InodeLimit int64 `json:"inodeLimit"`
}

// View is the API representation of a volume.
type View struct {
	Meta
	Usage Usage `json:"usage"`
}

// Store manages per-workspace host directories under a fixed root.
type Store struct {
	root string
	mu   sync.Mutex
}

func NewStore(root string) (*Store, error) {
	trimmed := filepath.Clean(strings.TrimSpace(root))
	if trimmed == "" || trimmed == "." {
		return nil, fmt.Errorf("%w: volume root is required", ErrInvalid)
	}
	if err := os.MkdirAll(trimmed, 0o700); err != nil {
		return nil, fmt.Errorf("create volume root: %w", err)
	}
	return &Store{root: trimmed}, nil
}

func (s *Store) Root() string { return s.root }

type EnsureRequest struct {
	ID         string `json:"id"`
	OrgID      string `json:"orgId"`
	ByteLimit  int64  `json:"byteLimit,omitempty"`
	InodeLimit int64  `json:"inodeLimit,omitempty"`
}

func (s *Store) Ensure(req EnsureRequest) (View, error) {
	id := strings.TrimSpace(req.ID)
	orgID := strings.TrimSpace(req.OrgID)
	if !idPattern.MatchString(id) || !idPattern.MatchString(orgID) {
		return View{}, fmt.Errorf("%w: id and orgId must match %s", ErrInvalid, idPattern.String())
	}
	byteLimit := req.ByteLimit
	if byteLimit <= 0 {
		byteLimit = DefaultBytes
	}
	inodeLimit := req.InodeLimit
	if inodeLimit <= 0 {
		inodeLimit = DefaultInodes
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if existing, err := s.readMetaLocked(orgID, id); err == nil {
		if existing.OrgID != orgID {
			return View{}, fmt.Errorf("%w: volume belongs to another org", ErrConflict)
		}
		if req.ByteLimit <= 0 && req.InodeLimit <= 0 {
			return s.viewLocked(existing)
		}
		if req.ByteLimit > 0 {
			existing.ByteLimit = req.ByteLimit
		}
		if req.InodeLimit > 0 {
			existing.InodeLimit = req.InodeLimit
		}
		existing.UpdatedAt = time.Now().UTC()
		hard, mode := applyQuota(existing.Path, existing.ProjectID, existing.ByteLimit, existing.InodeLimit)
		existing.HardQuota = hard
		existing.QuotaMode = mode
		if err := s.writeMetaLocked(existing); err != nil {
			return View{}, err
		}
		return s.viewLocked(existing)
	} else if !errors.Is(err, ErrNotFound) {
		return View{}, err
	}

	path := filepath.Join(s.root, orgID, id)
	if err := os.MkdirAll(path, 0o700); err != nil {
		return View{}, fmt.Errorf("create volume dir: %w", err)
	}
	_ = chownWorkspace(path)
	now := time.Now().UTC()
	meta := Meta{
		ID:         id,
		OrgID:      orgID,
		Path:       path,
		ProjectID:  projectIDFor(id),
		ByteLimit:  byteLimit,
		InodeLimit: inodeLimit,
		CreatedAt:  now,
		UpdatedAt:  now,
	}
	hard, mode := applyQuota(path, meta.ProjectID, byteLimit, inodeLimit)
	meta.HardQuota = hard
	meta.QuotaMode = mode
	if err := s.writeMetaLocked(meta); err != nil {
		return View{}, err
	}
	return s.viewLocked(meta)
}

func (s *Store) Get(id, orgID string) (View, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	meta, err := s.readMetaLocked(orgID, id)
	if err != nil {
		return View{}, err
	}
	if orgID != "" && meta.OrgID != orgID {
		return View{}, ErrNotFound
	}
	return s.viewLocked(meta)
}

func (s *Store) PathFor(id, orgID string) (string, error) {
	view, err := s.Get(id, orgID)
	if err != nil {
		return "", err
	}
	return view.Path, nil
}

func (s *Store) Measure(id, orgID string) (Usage, error) {
	view, err := s.Get(id, orgID)
	if err != nil {
		return Usage{}, err
	}
	return view.Usage, nil
}

func (s *Store) CheckQuota(id, orgID string, addBytes, addInodes int64) error {
	usage, err := s.Measure(id, orgID)
	if err != nil {
		return err
	}
	if usage.Bytes+addBytes > usage.ByteLimit || usage.Inodes+addInodes > usage.InodeLimit {
		return fmt.Errorf("%w: bytes %d/%d inodes %d/%d", ErrQuota, usage.Bytes, usage.ByteLimit, usage.Inodes, usage.InodeLimit)
	}
	return nil
}

func (s *Store) viewLocked(meta Meta) (View, error) {
	usage, err := measurePath(meta.Path)
	if err != nil {
		return View{}, err
	}
	usage.ByteLimit = meta.ByteLimit
	usage.InodeLimit = meta.InodeLimit
	return View{Meta: meta, Usage: usage}, nil
}

func (s *Store) metaPath(orgID, id string) string {
	return filepath.Join(s.root, orgID, id+".meta.json")
}

func (s *Store) readMetaLocked(orgID, id string) (Meta, error) {
	if !idPattern.MatchString(orgID) || !idPattern.MatchString(id) {
		return Meta{}, ErrNotFound
	}
	raw, err := os.ReadFile(s.metaPath(orgID, id))
	if errors.Is(err, os.ErrNotExist) {
		return Meta{}, ErrNotFound
	}
	if err != nil {
		return Meta{}, err
	}
	var meta Meta
	if err := json.Unmarshal(raw, &meta); err != nil {
		return Meta{}, err
	}
	return meta, nil
}

func (s *Store) writeMetaLocked(meta Meta) error {
	raw, err := json.MarshalIndent(meta, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.metaPath(meta.OrgID, meta.ID) + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.metaPath(meta.OrgID, meta.ID))
}

func projectIDFor(id string) uint32 {
	sum := fnv.New32a()
	_, _ = sum.Write([]byte(id))
	value := sum.Sum32()
	if value == 0 {
		return 1
	}
	return value
}

func measurePath(root string) (Usage, error) {
	var usage Usage
	err := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		usage.Inodes++
		if info.Mode().IsRegular() {
			usage.Bytes += info.Size()
		}
		return nil
	})
	if err != nil {
		return Usage{}, err
	}
	return usage, nil
}
