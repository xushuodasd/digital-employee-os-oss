package nodeagent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
)

var (
	ErrQuota      = errors.New("volume quota exceeded")
	ErrFileExists = errors.New("file already exists")
)

type VolumeEnsureRequest struct {
	ID         string `json:"id"`
	OrgID      string `json:"orgId"`
	ByteLimit  int64  `json:"byteLimit,omitempty"`
	InodeLimit int64  `json:"inodeLimit,omitempty"`
}

type VolumeUsage struct {
	Bytes      int64 `json:"bytes"`
	Inodes     int64 `json:"inodes"`
	ByteLimit  int64 `json:"byteLimit"`
	InodeLimit int64 `json:"inodeLimit"`
}

type VolumeView struct {
	ID         string      `json:"id"`
	OrgID      string      `json:"orgId"`
	Path       string      `json:"path"`
	ProjectID  uint32      `json:"projectId"`
	ByteLimit  int64       `json:"byteLimit"`
	InodeLimit int64       `json:"inodeLimit"`
	HardQuota  bool        `json:"hardQuota"`
	QuotaMode  string      `json:"quotaMode"`
	Usage      VolumeUsage `json:"usage"`
}

type FileEntry struct {
	Name  string `json:"name"`
	Path  string `json:"path"`
	IsDir bool   `json:"isDir"`
	Size  int64  `json:"size"`
}

// Volumes is the node-agent durable volume and file surface.
type Volumes interface {
	EnsureVolume(ctx context.Context, req VolumeEnsureRequest) (VolumeView, error)
	GetVolume(ctx context.Context, id, orgID string) (VolumeView, error)
	ListFiles(ctx context.Context, id, orgID, path string) ([]FileEntry, error)
	Mkdir(ctx context.Context, id, orgID, path string) error
	Rename(ctx context.Context, id, orgID, from, to string) error
	DeleteFile(ctx context.Context, id, orgID, path string) error
	Download(ctx context.Context, id, orgID, path string) (io.ReadCloser, int64, error)
	Upload(ctx context.Context, id, orgID, path string, body io.Reader, size int64) error
	UploadIfAbsent(ctx context.Context, id, orgID, path string, body io.Reader, size int64) error
}

func (c *Client) EnsureVolume(ctx context.Context, req VolumeEnsureRequest) (VolumeView, error) {
	var view VolumeView
	if err := c.do(ctx, http.MethodPost, "/v1/volumes", req, &view); err != nil {
		return VolumeView{}, err
	}
	return view, nil
}

func (c *Client) GetVolume(ctx context.Context, id, orgID string) (VolumeView, error) {
	var view VolumeView
	path := "/v1/volumes/" + url.PathEscape(id) + "?orgId=" + url.QueryEscape(orgID)
	if err := c.do(ctx, http.MethodGet, path, nil, &view); err != nil {
		return VolumeView{}, err
	}
	return view, nil
}

func (c *Client) ListFiles(ctx context.Context, id, orgID, filePath string) ([]FileEntry, error) {
	path := "/v1/volumes/" + url.PathEscape(id) + "/files?orgId=" + url.QueryEscape(orgID) +
		"&path=" + url.QueryEscape(filePath)
	var body struct {
		Items []FileEntry `json:"items"`
	}
	if err := c.do(ctx, http.MethodGet, path, nil, &body); err != nil {
		return nil, err
	}
	if body.Items == nil {
		body.Items = []FileEntry{}
	}
	return body.Items, nil
}

func (c *Client) Mkdir(ctx context.Context, id, orgID, filePath string) error {
	path := "/v1/volumes/" + url.PathEscape(id) + "/files/mkdir?orgId=" + url.QueryEscape(orgID)
	return c.do(ctx, http.MethodPost, path, map[string]string{"path": filePath}, nil)
}

func (c *Client) Rename(ctx context.Context, id, orgID, from, to string) error {
	path := "/v1/volumes/" + url.PathEscape(id) + "/files/rename?orgId=" + url.QueryEscape(orgID)
	return c.do(ctx, http.MethodPost, path, map[string]string{"from": from, "to": to}, nil)
}

func (c *Client) DeleteFile(ctx context.Context, id, orgID, filePath string) error {
	path := "/v1/volumes/" + url.PathEscape(id) + "/files?orgId=" + url.QueryEscape(orgID) +
		"&path=" + url.QueryEscape(filePath)
	return c.do(ctx, http.MethodDelete, path, nil, nil)
}

func (c *Client) Download(ctx context.Context, id, orgID, filePath string) (io.ReadCloser, int64, error) {
	path := "/v1/volumes/" + url.PathEscape(id) + "/content?orgId=" + url.QueryEscape(orgID) +
		"&path=" + url.QueryEscape(filePath)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+path, nil)
	if err != nil {
		return nil, 0, err
	}
	if c.token != "" {
		req.Header.Set("X-Deos-Internal-Token", c.token)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, 0, err
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return resp.Body, resp.ContentLength, nil
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	return nil, 0, c.mapStatus(resp.StatusCode, raw)
}

func (c *Client) Upload(ctx context.Context, id, orgID, filePath string, body io.Reader, size int64) error {
	return c.upload(ctx, id, orgID, filePath, body, size, false)
}

func (c *Client) UploadIfAbsent(ctx context.Context, id, orgID, filePath string, body io.Reader, size int64) error {
	return c.upload(ctx, id, orgID, filePath, body, size, true)
}

func (c *Client) upload(ctx context.Context, id, orgID, filePath string, body io.Reader, size int64, createOnly bool) error {
	path := "/v1/volumes/" + url.PathEscape(id) + "/content?orgId=" + url.QueryEscape(orgID) +
		"&path=" + url.QueryEscape(filePath)
	method := http.MethodPut
	if createOnly {
		// Legacy nodes only accept PUT and could ignore a conditional header.
		method = http.MethodPost
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/octet-stream")
	if createOnly {
		req.Header.Set("If-None-Match", "*")
	}
	if size > 0 {
		req.ContentLength = size
	}
	if c.token != "" {
		req.Header.Set("X-Deos-Internal-Token", c.token)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return nil
	}
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	return c.mapStatus(resp.StatusCode, raw)
}

func (c *Client) mapStatus(status int, raw []byte) error {
	var apiErr apiError
	_ = json.Unmarshal(raw, &apiErr)
	message := strings.TrimSpace(apiErr.Message)
	if message == "" {
		message = strings.TrimSpace(string(raw))
	}
	switch status {
	case http.StatusNotFound:
		return fmt.Errorf("%w: %s", ErrNotFound, message)
	case http.StatusConflict:
		return fmt.Errorf("%w: %s", ErrConflict, message)
	case http.StatusBadRequest:
		return fmt.Errorf("%w: %s", ErrInvalid, message)
	case http.StatusPreconditionFailed:
		return fmt.Errorf("%w: %s", ErrFileExists, message)
	case http.StatusInsufficientStorage:
		return fmt.Errorf("%w: %s", ErrQuota, message)
	default:
		return fmt.Errorf("node-agent volume: %s", message)
	}
}

// Ensure FakeRuntime also satisfies optional volume usage in tests via embedding is not required;
// FakeVolumes is the dedicated test double.

// FakeVolumes keeps files in memory for control-plane tests.
type FakeVolumes struct {
	mu    sync.Mutex
	Views map[string]VolumeView
	Files map[string]map[string][]byte // volumeID -> path -> content
}

func NewFakeVolumes() *FakeVolumes {
	return &FakeVolumes{
		Views: make(map[string]VolumeView),
		Files: make(map[string]map[string][]byte),
	}
}

func (f *FakeVolumes) EnsureVolume(_ context.Context, req VolumeEnsureRequest) (VolumeView, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if view, ok := f.Views[req.ID]; ok {
		return view, nil
	}
	byteLimit := req.ByteLimit
	if byteLimit <= 0 {
		byteLimit = 256 << 20
	}
	inodeLimit := req.InodeLimit
	if inodeLimit <= 0 {
		inodeLimit = 8192
	}
	view := VolumeView{
		ID: req.ID, OrgID: req.OrgID, Path: "/tmp/deos-volumes/" + req.OrgID + "/" + req.ID,
		ByteLimit: byteLimit, InodeLimit: inodeLimit, HardQuota: false, QuotaMode: "soft",
		Usage: VolumeUsage{ByteLimit: byteLimit, InodeLimit: inodeLimit},
	}
	f.Views[req.ID] = view
	f.Files[req.ID] = map[string][]byte{}
	return view, nil
}

func (f *FakeVolumes) GetVolume(_ context.Context, id, orgID string) (VolumeView, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.getVolume(id, orgID)
}

// getVolume assumes that the caller holds mu.
func (f *FakeVolumes) getVolume(id, orgID string) (VolumeView, error) {
	view, ok := f.Views[id]
	if !ok || view.OrgID != orgID {
		return VolumeView{}, ErrNotFound
	}
	return view, nil
}

func (f *FakeVolumes) ListFiles(_ context.Context, id, orgID, path string) ([]FileEntry, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, err := f.getVolume(id, orgID); err != nil {
		return nil, err
	}
	prefix := strings.Trim(path, "/")
	items := []FileEntry{}
	for name, content := range f.Files[id] {
		if prefix == "" || strings.HasPrefix(name, prefix+"/") || name == prefix {
			base := name
			if prefix != "" && strings.HasPrefix(name, prefix+"/") {
				base = strings.TrimPrefix(name, prefix+"/")
			}
			if strings.Contains(base, "/") {
				continue
			}
			items = append(items, FileEntry{Name: base, Path: name, Size: int64(len(content))})
		}
	}
	return items, nil
}

func (f *FakeVolumes) Mkdir(context.Context, string, string, string) error { return nil }

func (f *FakeVolumes) Rename(_ context.Context, id, orgID, from, to string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, err := f.getVolume(id, orgID); err != nil {
		return err
	}
	content, ok := f.Files[id][from]
	if !ok {
		return ErrNotFound
	}
	delete(f.Files[id], from)
	f.Files[id][to] = content
	return nil
}

func (f *FakeVolumes) DeleteFile(_ context.Context, id, orgID, path string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, err := f.getVolume(id, orgID); err != nil {
		return err
	}
	delete(f.Files[id], path)
	return nil
}

func (f *FakeVolumes) Download(_ context.Context, id, orgID, path string) (io.ReadCloser, int64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, err := f.getVolume(id, orgID); err != nil {
		return nil, 0, err
	}
	content, ok := f.Files[id][path]
	if !ok {
		return nil, 0, ErrNotFound
	}
	return io.NopCloser(bytes.NewReader(content)), int64(len(content)), nil
}

func (f *FakeVolumes) Upload(_ context.Context, id, orgID, path string, body io.Reader, _ int64) error {
	return f.upload(id, orgID, path, body, false)
}

func (f *FakeVolumes) UploadIfAbsent(_ context.Context, id, orgID, path string, body io.Reader, _ int64) error {
	return f.upload(id, orgID, path, body, true)
}

func (f *FakeVolumes) upload(id, orgID, path string, body io.Reader, createOnly bool) error {
	raw, err := io.ReadAll(io.LimitReader(body, (32<<20)+1))
	if err != nil {
		return err
	}
	if int64(len(raw)) > 32<<20 {
		return ErrQuota
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	view, err := f.getVolume(id, orgID)
	if err != nil {
		return err
	}
	if _, exists := f.Files[id][path]; createOnly && exists {
		return ErrFileExists
	}
	used := int64(0)
	for _, content := range f.Files[id] {
		used += int64(len(content))
	}
	if used+int64(len(raw)) > view.ByteLimit {
		return ErrQuota
	}
	f.Files[id][path] = raw
	return nil
}
