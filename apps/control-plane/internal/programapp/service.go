// Package programapp runs versioned personal web programs as isolated node workloads.
package programapp

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/google/uuid"
)

const (
	Port = 8000

	maxFileBytes   = 128 << 10
	maxSourceBytes = 2 << 20
	maxFiles       = 24
	sourceInodes   = 48
	dataBytes      = 16 << 20
	dataInodes     = 128

	mainFile   = "main.py"
	checkStamp = ".qiyao-program-checked"
)

var (
	ErrInvalid     = errors.New("invalid web program")
	ErrCheckFailed = errors.New("web program check failed")

	fileName = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_-]{0,47}\.(py|html|css|js|json|svg|txt|md)$`)
	imageRef = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9./:_@-]{0,255}$`)
)

// Project is assigned by the trusted job or owner-checked control-plane route.
// Model tools never supply any of these IDs. ProgramID is the real personal app
// identity exposed to the AI proxy; it is empty for an arbitrary workspace
// source check that has no app identity.
type Project struct {
	OrgID, WorkspaceID, AppID, VersionID string
	ProgramID                            string
}

func (p Project) validate() error {
	for _, id := range []string{p.OrgID, p.WorkspaceID, p.AppID, p.VersionID} {
		value, err := uuid.Parse(id)
		if err != nil || value == uuid.Nil || value.String() != id {
			return fmt.Errorf("%w: project identity is not bound", ErrInvalid)
		}
	}
	if p.ProgramID != "" {
		value, err := uuid.Parse(p.ProgramID)
		if err != nil || value == uuid.Nil || value.String() != p.ProgramID {
			return fmt.Errorf("%w: program identity is not bound", ErrInvalid)
		}
	}
	return nil
}

func (p Project) key(prefix, version, digest string) string {
	sum := sha256.Sum256([]byte(p.OrgID + "/" + p.WorkspaceID + "/" + p.AppID + "/" + version + "/" + digest))
	// The node's runtime name is derived from its first 50 ID characters.
	return prefix + hex.EncodeToString(sum[:16])
}

func (p Project) draft() string { return p.key("qy-draft-", p.VersionID, "") }

func (p Project) source(digest string) string { return p.key("qy-code-", p.VersionID, digest) }

func (p Project) data() string { return p.key("qy-data-", "", "") }

// AIKeyProvider resolves the personal workspace's default AI token for
// injection into program containers. The plaintext token is never logged.
type AIKeyProvider interface {
	EnsureDefault(ctx context.Context, orgID, workspaceID string) (string, error)
}

type Service struct {
	client     *nodeagent.Client
	image      string
	startLocks [32]sync.Mutex

	// AIKeys is nil when the workspace AI proxy is disabled. AIProxyURL and
	// AIDefaultModel are the deployment's injected endpoint defaults; the single
	// program egress rule is derived from AIProxyURL and must match the node's
	// PROGRAM_AI_EGRESS.
	AIKeys         AIKeyProvider
	AIProxyURL     string
	AIDefaultModel string
	// Logger is optional; when set it records why AI access was skipped without
	// ever recording the token.
	Logger *slog.Logger
}

func New(client *nodeagent.Client, image string) (*Service, error) {
	if client == nil || !imageRef.MatchString(image) {
		return nil, fmt.Errorf("%w: a node client and prepared Python image are required", ErrInvalid)
	}
	return &Service{client: client, image: image}, nil
}

// Write edits the private draft. Checked source snapshots use another volume
// and cannot be modified by project tools or by the running app.
func (s *Service) Write(ctx context.Context, p Project, name string, data []byte) error {
	if err := p.validate(); err != nil {
		return err
	}
	if !fileName.MatchString(name) {
		return fmt.Errorf("%w: use a supported flat program filename", ErrInvalid)
	}
	if !validSource(data) {
		return fmt.Errorf("%w: each file must be non-empty UTF-8 text up to 128 KiB", ErrInvalid)
	}
	if err := s.checkDraftCapacity(ctx, p, name); err != nil {
		return err
	}
	err := s.client.Upload(ctx, p.draft(), p.OrgID, name, bytes.NewReader(data), int64(len(data)))
	if errors.Is(err, nodeagent.ErrQuota) {
		return fmt.Errorf("%w: the program exceeds the source size limit", ErrInvalid)
	}
	return err
}

func (s *Service) checkDraftCapacity(ctx context.Context, p Project, name string) error {
	if _, err := s.provision(ctx, p, p.draft(), maxSourceBytes, sourceInodes); err != nil {
		return err
	}
	items, err := s.client.ListFiles(ctx, p.draft(), p.OrgID, "")
	if err != nil {
		return err
	}
	if len(items) >= maxFiles && !slices.ContainsFunc(items, func(item nodeagent.FileEntry) bool { return item.Name == name }) {
		return fmt.Errorf("%w: the project has reached the %d-file limit", ErrInvalid, maxFiles)
	}
	return nil
}

func (s *Service) Read(ctx context.Context, p Project, name string) ([]byte, error) {
	if err := p.validate(); err != nil {
		return nil, err
	}
	if !fileName.MatchString(name) {
		return nil, fmt.Errorf("%w: use a supported flat program filename", ErrInvalid)
	}
	if _, err := s.client.GetVolume(ctx, p.draft(), p.OrgID); err != nil {
		return nil, err
	}
	return s.read(ctx, p, p.draft(), name)
}

func validSource(data []byte) bool {
	return len(data) > 0 && len(data) <= maxFileBytes && utf8.Valid(data) && bytes.IndexByte(data, 0) < 0
}

func (s *Service) provision(ctx context.Context, p Project, id string, maxBytes, maxInodes int64) (nodeagent.VolumeView, error) {
	volume, err := s.client.GetVolume(ctx, id, p.OrgID)
	if errors.Is(err, nodeagent.ErrNotFound) {
		volume, err = s.client.EnsureVolume(ctx, nodeagent.VolumeEnsureRequest{
			ID: id, OrgID: p.OrgID, ByteLimit: maxBytes, InodeLimit: maxInodes,
		})
	}
	if err != nil {
		return nodeagent.VolumeView{}, err
	}
	return validateVolume(volume, p, id, maxBytes, maxInodes)
}

func validateVolume(volume nodeagent.VolumeView, p Project, id string, maxBytes, maxInodes int64) (nodeagent.VolumeView, error) {
	if volume.ID != id || volume.OrgID != p.OrgID || !strings.HasPrefix(volume.Path, "/") || path.Clean(volume.Path) != volume.Path ||
		strings.ContainsAny(volume.Path, "\\:\r\n\x00") || volume.ByteLimit != maxBytes || volume.InodeLimit != maxInodes {
		return nodeagent.VolumeView{}, fmt.Errorf("%w: node volume does not match the program", ErrInvalid)
	}
	return volume, nil
}

func (s *Service) read(ctx context.Context, p Project, id, name string) ([]byte, error) {
	reader, _, err := s.client.Download(ctx, id, p.OrgID, name)
	if err != nil {
		return nil, err
	}
	defer reader.Close()
	imageFile := importedImageName.MatchString(name)
	limit := maxFileBytes
	if imageFile {
		limit = MaxImageBytes
	}
	data, err := io.ReadAll(io.LimitReader(reader, int64(limit)+1))
	if err != nil {
		return nil, err
	}
	if imageFile {
		info, err := InspectImage(data)
		if err != nil || info.Name != name {
			return nil, fmt.Errorf("%w: stored image does not match its source identity", ErrInvalid)
		}
		return data, nil
	}
	if !validSource(data) {
		return nil, fmt.Errorf("%w: stored program file exceeds the text limits", ErrInvalid)
	}
	return data, nil
}

type programFile struct {
	name string
	data []byte
}

func (s *Service) snapshot(ctx context.Context, p Project, id string, checked bool) ([]programFile, string, error) {
	entries, err := s.client.ListFiles(ctx, id, p.OrgID, "")
	if err != nil {
		return nil, "", err
	}
	if checked {
		entries = slices.DeleteFunc(entries, func(entry nodeagent.FileEntry) bool { return entry.Name == checkStamp })
	}
	if len(entries) > maxFiles {
		return nil, "", fmt.Errorf("%w: the program exceeds the %d-file limit", ErrInvalid, maxFiles)
	}
	slices.SortFunc(entries, func(a, b nodeagent.FileEntry) int { return strings.Compare(a.Name, b.Name) })
	files := make([]programFile, 0, len(entries))
	total := 0
	h := sha256.New()
	for _, entry := range entries {
		imageFile := importedImageName.MatchString(entry.Name)
		if entry.IsDir || (!fileName.MatchString(entry.Name) && !imageFile) {
			return nil, "", fmt.Errorf("%w: the program contains an unsupported file", ErrInvalid)
		}
		data, err := s.read(ctx, p, id, entry.Name)
		if err != nil {
			return nil, "", err
		}
		total += len(data)
		if total > maxSourceBytes {
			return nil, "", fmt.Errorf("%w: the program exceeds the source size limit", ErrInvalid)
		}
		// Preserve the text-only digest format. Length-frame imported binaries
		// because their contents may contain the text separator.
		h.Write([]byte(entry.Name))
		h.Write([]byte{0})
		if imageFile {
			h.Write([]byte(strconv.Itoa(len(data)) + ":"))
		}
		h.Write(data)
		h.Write([]byte{0})
		files = append(files, programFile{name: entry.Name, data: data})
	}
	if !slices.ContainsFunc(files, func(file programFile) bool { return file.name == mainFile }) {
		return nil, "", fmt.Errorf("%w: write main.py before checking", ErrInvalid)
	}
	return files, hex.EncodeToString(h.Sum(nil)), nil
}

func (s *Service) writeImmutable(ctx context.Context, p Project, id, name string, data []byte) error {
	err := s.client.UploadIfAbsent(ctx, id, p.OrgID, name, bytes.NewReader(data), int64(len(data)))
	if !errors.Is(err, nodeagent.ErrFileExists) {
		return err
	}
	current, err := s.read(ctx, p, id, name)
	if err != nil {
		return err
	}
	if !bytes.Equal(current, data) {
		return fmt.Errorf("%w: immutable program source does not match", ErrInvalid)
	}
	return nil
}
