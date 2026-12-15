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
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

var (
	ErrNotFound = errors.New("workload not found")
	ErrConflict = errors.New("workload conflict")
	ErrInvalid  = errors.New("invalid workload request")
	ErrCapacity = errors.New("node capacity exceeded")

	ErrEngineUnavailable = errors.New("ai engine runtime unavailable")

	ErrWorkspaceGenerationSuperseded = errors.New("workspace generation was superseded")
	ErrWorkspaceFenceUnsupported     = errors.New("node does not support workspace generation fencing")
	ErrProgramAIEgressUnsupported    = errors.New("node does not enable program AI egress")
)

// NetworkPolicy mirrors the node-agent isolated-network payload.
type NetworkPolicy struct {
	Mode   string       `json:"mode"`
	Egress []EgressRule `json:"egress,omitempty"`
}

// EgressRule is one allowed destination for an isolated workspace.
type EgressRule struct {
	CIDR     string `json:"cidr"`
	Protocol string `json:"protocol"`
	Ports    []int  `json:"ports,omitempty"`
}

// ContainerSpec mirrors the node-agent container payload.
type ContainerSpec struct {
	Image           string           `json:"image"`
	Network         string           `json:"network,omitempty"`
	NetworkPolicy   *NetworkPolicy   `json:"networkPolicy,omitempty"`
	ReadOnlyRootfs  bool             `json:"readOnlyRootfs,omitempty"`
	Tmpfs           []string         `json:"tmpfs,omitempty"`
	Mounts          []ContainerMount `json:"mounts,omitempty"`
	User            string           `json:"user,omitempty"`
	SecurityProfile string           `json:"securityProfile,omitempty"`
	BrowserSnapshot bool             `json:"browserSnapshot,omitempty"`
}

type ContainerMount struct {
	Source   string `json:"source"`
	Target   string `json:"target"`
	ReadOnly bool   `json:"readOnly,omitempty"`
}

type WorkloadSpec struct {
	ID             string            `json:"id,omitempty"`
	OrgID          string            `json:"orgId"`
	AppID          string            `json:"appId,omitempty"`
	Command        []string          `json:"command"`
	Env            map[string]string `json:"env,omitempty"`
	WorkDir        string            `json:"workDir,omitempty"`
	MemoryLimitMB  int               `json:"memoryLimitMb,omitempty"`
	CPUQuotaMillis int               `json:"cpuQuotaMillis,omitempty"`
	RestartPolicy  string            `json:"restartPolicy,omitempty"`
	MaxRestarts    int               `json:"maxRestarts,omitempty"`
	Labels         map[string]string `json:"labels,omitempty"`
	Container      *ContainerSpec    `json:"container,omitempty"`
}

type WorkloadView struct {
	Spec      WorkloadSpec `json:"spec"`
	Status    string       `json:"status"`
	Desired   string       `json:"desired"`
	Ready     bool         `json:"ready"`
	Restarts  int          `json:"restarts"`
	LastError string       `json:"lastError,omitempty"`
}

type NodeInfo struct {
	NodeID                      string `json:"nodeId"`
	Backend                     string `json:"backend"`
	PersonalProgramSingleWriter bool   `json:"personalProgramSingleWriter"`
	WorkspaceGenerationFence    bool   `json:"workspaceGenerationFence"`
	BrowserSnapshots            bool   `json:"browserSnapshots"`
	ProgramAIEgress             bool   `json:"programAIEgress"`
}

type apiError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// Runtime is the subset of node-agent used by workspace reconcile.
type Runtime interface {
	GetNode(ctx context.Context) (NodeInfo, error)
	GetWorkload(ctx context.Context, id, orgID string) (WorkloadView, error)
	CreateWorkload(ctx context.Context, spec WorkloadSpec) (WorkloadView, error)
	StartWorkload(ctx context.Context, id, orgID string) (WorkloadView, error)
	StopWorkload(ctx context.Context, id, orgID string) (WorkloadView, error)
	DeleteWorkload(ctx context.Context, id, orgID string) error
}

// Client talks to a single node-agent over HTTP.
type Client struct {
	baseURL    string
	token      string
	httpClient *http.Client
	nodeMu     sync.Mutex
	nodeID     string
}

func NewClient(baseURL, token string, httpClient *http.Client) (*Client, error) {
	trimmed := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if trimmed == "" {
		return nil, errors.New("node agent URL is required")
	}
	if _, err := url.Parse(trimmed); err != nil {
		return nil, fmt.Errorf("node agent URL: %w", err)
	}
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 30 * time.Second}
	}
	return &Client{baseURL: trimmed, token: token, httpClient: httpClient}, nil
}

func (c *Client) GetNode(ctx context.Context) (NodeInfo, error) {
	var info NodeInfo
	if err := c.do(ctx, http.MethodGet, "/v1/node", nil, &info); err != nil {
		return NodeInfo{}, err
	}
	c.nodeMu.Lock()
	defer c.nodeMu.Unlock()
	if info.NodeID == "" {
		info.NodeID = c.nodeID
	}
	if info.NodeID != "" {
		c.nodeID = info.NodeID
	}
	return info, nil
}

func (c *Client) RequirePersonalProgramSingleWriter(ctx context.Context) error {
	var info NodeInfo
	if err := c.do(ctx, http.MethodGet, "/v1/node", nil, &info); err != nil {
		return err
	}
	if !info.PersonalProgramSingleWriter {
		return errors.New("node does not support exclusive published program data")
	}
	return nil
}

func (c *Client) RequireWorkspaceGenerationFence(ctx context.Context) error {
	var info NodeInfo
	if err := c.do(ctx, http.MethodGet, "/v1/node", nil, &info); err != nil {
		return err
	}
	if !info.WorkspaceGenerationFence {
		return ErrWorkspaceFenceUnsupported
	}
	return nil
}

// RequireProgramAIEgress verifies the node accepts the single configured AI
// egress rule for isolated program containers. Older nodes keep programs fully
// isolated, so the caller must skip AI injection instead of failing startup.
func (c *Client) RequireProgramAIEgress(ctx context.Context) error {
	var info NodeInfo
	if err := c.do(ctx, http.MethodGet, "/v1/node", nil, &info); err != nil {
		return err
	}
	if !info.ProgramAIEgress {
		return ErrProgramAIEgressUnsupported
	}
	return nil
}

type workspaceGenerationKey struct{}

// WithWorkspaceGeneration carries the published generation on node mutations.
func WithWorkspaceGeneration(ctx context.Context, generation int64) context.Context {
	return context.WithValue(ctx, workspaceGenerationKey{}, generation)
}

func (c *Client) FenceWorkspaceGeneration(ctx context.Context, id, orgID string, generation int64) error {
	path := "/v1/workloads/" + url.PathEscape(id) + "/workspace-generation?orgId=" + url.QueryEscape(orgID)
	err := c.do(WithWorkspaceGeneration(ctx, generation), http.MethodPut, path, nil, nil)
	if errors.Is(err, ErrNotFound) {
		return ErrWorkspaceFenceUnsupported
	}
	return err
}

func (c *Client) GetWorkload(ctx context.Context, id, orgID string) (WorkloadView, error) {
	var view WorkloadView
	path := "/v1/workloads/" + url.PathEscape(id) + "?orgId=" + url.QueryEscape(orgID)
	err := c.do(ctx, http.MethodGet, path, nil, &view)
	if err != nil {
		return WorkloadView{}, err
	}
	return view, nil
}

func (c *Client) CreateWorkload(ctx context.Context, spec WorkloadSpec) (WorkloadView, error) {
	var view WorkloadView
	if err := c.do(ctx, http.MethodPost, "/v1/workloads", spec, &view); err != nil {
		return WorkloadView{}, err
	}
	return view, nil
}

func (c *Client) StartWorkload(ctx context.Context, id, orgID string) (WorkloadView, error) {
	var view WorkloadView
	path := "/v1/workloads/" + url.PathEscape(id) + "/start?orgId=" + url.QueryEscape(orgID)
	if err := c.do(ctx, http.MethodPost, path, nil, &view); err != nil {
		return WorkloadView{}, err
	}
	return view, nil
}

func (c *Client) StopWorkload(ctx context.Context, id, orgID string) (WorkloadView, error) {
	var view WorkloadView
	path := "/v1/workloads/" + url.PathEscape(id) + "/stop?orgId=" + url.QueryEscape(orgID)
	if err := c.do(ctx, http.MethodPost, path, nil, &view); err != nil {
		return WorkloadView{}, err
	}
	return view, nil
}

func (c *Client) DeleteWorkload(ctx context.Context, id, orgID string) error {
	path := "/v1/workloads/" + url.PathEscape(id) + "?orgId=" + url.QueryEscape(orgID)
	return c.do(ctx, http.MethodDelete, path, nil, nil)
}

// EngineSession is a bidirectional AI engine stream hosted by a node. The node
// runs the source sent by OpenEngine inside the workspace container; Write and
// Read carry the engine's stdio.
type EngineSession interface {
	io.Writer
	io.Reader
	Close() error
	Wait() error
}

const (
	engineSourceLimitBytes  = 8 << 20
	engineMessageLimitBytes = 4 << 20
	engineMaxBudgetSeconds  = 3600
	engineDialTimeout       = 15 * time.Second
)

// engineBudgetSeconds converts the run budget to the node's whole-second header
// contract (1..3600).
func engineBudgetSeconds(budget time.Duration) int {
	if budget < time.Second {
		return 1
	}
	if budget >= engineMaxBudgetSeconds*time.Second {
		return engineMaxBudgetSeconds
	}
	return int((budget + time.Second - 1) / time.Second)
}

// engineWebSocketURL maps the node's HTTP baseURL onto the engine stream path.
func engineWebSocketURL(baseURL, workloadID, orgID string) string {
	endpoint := baseURL
	switch {
	case strings.HasPrefix(endpoint, "https://"):
		endpoint = "wss://" + strings.TrimPrefix(endpoint, "https://")
	case strings.HasPrefix(endpoint, "http://"):
		endpoint = "ws://" + strings.TrimPrefix(endpoint, "http://")
	}
	return strings.TrimRight(endpoint, "/") +
		"/v1/workloads/" + url.PathEscape(workloadID) +
		"/ai-engine?orgId=" + url.QueryEscape(orgID)
}

// OpenEngine starts an engine run in the workspace container behind workloadID.
// The source is sent as the first binary frame; the returned session carries
// subsequent stdio until the node closes the stream.
func (c *Client) OpenEngine(ctx context.Context, workloadID, orgID string, source []byte, budget time.Duration) (EngineSession, error) {
	if strings.TrimSpace(workloadID) == "" || strings.TrimSpace(orgID) == "" {
		return nil, ErrInvalid
	}
	if len(source) > engineSourceLimitBytes {
		return nil, fmt.Errorf("%w: ai engine source exceeds %d bytes", ErrInvalid, engineSourceLimitBytes)
	}

	header := http.Header{}
	if c.token != "" {
		header.Set("Authorization", "Bearer "+c.token)
	}
	header.Set("X-Deos-Engine-Budget-Seconds", strconv.Itoa(engineBudgetSeconds(budget)))
	options := &websocket.DialOptions{HTTPHeader: header}
	if c.httpClient != nil {
		// The node connection outlives the handshake, so the HTTP timeout must
		// not cancel it. The transport is kept for custom TLS configuration.
		httpClient := *c.httpClient
		httpClient.Timeout = 0
		options.HTTPClient = &httpClient
	}

	dialCtx, cancelDial := context.WithTimeout(ctx, engineDialTimeout)
	defer cancelDial()
	conn, resp, err := websocket.Dial(dialCtx, engineWebSocketURL(c.baseURL, workloadID, orgID), options)
	if err != nil {
		if resp != nil {
			if resp.Body != nil {
				_ = resp.Body.Close()
			}
			switch resp.StatusCode {
			case http.StatusNotFound:
				return nil, fmt.Errorf("%w: ai engine endpoint not found", ErrNotFound)
			case http.StatusBadRequest:
				return nil, fmt.Errorf("%w: ai engine request rejected", ErrInvalid)
			}
		}
		return nil, fmt.Errorf("dial node ai engine: %w", err)
	}
	conn.SetReadLimit(engineSourceLimitBytes)

	if err := conn.Write(ctx, websocket.MessageBinary, source); err != nil {
		_ = conn.CloseNow()
		return nil, fmt.Errorf("send ai engine source: %w", err)
	}
	// After the source frame, stdio messages keep the engine's 4MB single-message
	// limit.
	conn.SetReadLimit(engineMessageLimitBytes)
	return &engineSession{conn: conn, ctx: ctx}, nil
}

// engineSession adapts the node engine websocket to io.Reader/io.Writer. Text
// frames are control messages; binary frames are stdio. Once the connection
// closes, Read reports io.EOF, or ErrEngineUnavailable when the node declared
// the runtime unavailable. Wait reports the same declaration.
type engineSession struct {
	conn *websocket.Conn
	ctx  context.Context

	mu          sync.Mutex
	buf         []byte
	closed      bool
	unavailable bool
}

func (s *engineSession) Write(p []byte) (int, error) {
	if len(p) > engineMessageLimitBytes {
		return 0, fmt.Errorf("%w: engine message exceeds 4MB", ErrInvalid)
	}
	if err := s.conn.Write(s.ctx, websocket.MessageBinary, p); err != nil {
		return 0, err
	}
	return len(p), nil
}

func (s *engineSession) Read(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for len(s.buf) == 0 {
		if s.closed {
			if s.unavailable {
				return 0, ErrEngineUnavailable
			}
			return 0, io.EOF
		}
		if err := s.readFrameLocked(); err != nil {
			if s.unavailable {
				return 0, ErrEngineUnavailable
			}
			return 0, err
		}
	}
	n := copy(p, s.buf)
	s.buf = s.buf[n:]
	return n, nil
}

// readFrameLocked reads one frame, buffering binary payloads and recording the
// unavailable control frame. Any read failure ends the stream as io.EOF.
func (s *engineSession) readFrameLocked() error {
	msgType, data, err := s.conn.Read(s.ctx)
	if err != nil {
		s.closed = true
		return io.EOF
	}
	switch msgType {
	case websocket.MessageBinary:
		s.buf = append(s.buf, data...)
	case websocket.MessageText:
		var frame struct {
			Type string `json:"type"`
			Code string `json:"code"`
		}
		if json.Unmarshal(data, &frame) == nil && frame.Type == "error" && frame.Code == "engine_unavailable" {
			s.unavailable = true
		}
	}
	return nil
}

func (s *engineSession) Wait() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for !s.closed {
		if err := s.readFrameLocked(); err != nil {
			break
		}
		// Output read while waiting for the exit frame is discarded.
		s.buf = nil
	}
	if s.unavailable {
		return ErrEngineUnavailable
	}
	return nil
}

func (s *engineSession) Close() error {
	return s.conn.Close(websocket.StatusNormalClosure, "")
}

// ProbeWorkloadWeb reads only the response metadata needed for the program
// readiness check. The bound node token must not follow a redirect from app code.
func (c *Client) ProbeWorkloadWeb(ctx context.Context, id, orgID string, port int, path string) (int, string, int, error) {
	if path != "/" && path != "/healthz" {
		return 0, "", 0, ErrInvalid
	}
	resp, err := c.getWorkloadWeb(ctx, id, orgID, port, path)
	if err != nil {
		return 0, "", 0, err
	}
	defer resp.Body.Close()
	const maxProbeBody = 256 << 10
	size, err := io.Copy(io.Discard, io.LimitReader(resp.Body, maxProbeBody+1))
	return resp.StatusCode, resp.Header.Get("Content-Type"), int(size), err
}

// ReadBrowserSnapshot uses the node's existing authenticated proxy and a fixed
// response endpoint. It returns only a small JSON result from the browser.
func (c *Client) ReadBrowserSnapshot(ctx context.Context, id, orgID string) (int, []byte, error) {
	if !strings.HasPrefix(id, "qy-browser-") || orgID == "" {
		return 0, nil, ErrInvalid
	}
	resp, err := c.getWorkloadWeb(ctx, id, orgID, 8199, "/snapshot")
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return resp.StatusCode, nil, nil
	}
	const maxBody = 32 << 10
	if media, _, _ := strings.Cut(resp.Header.Get("Content-Type"), ";"); media != "application/json" {
		return resp.StatusCode, nil, ErrInvalid
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxBody+1))
	if len(raw) > maxBody {
		return resp.StatusCode, nil, ErrInvalid
	}
	return resp.StatusCode, raw, err
}

func (c *Client) getWorkloadWeb(ctx context.Context, id, orgID string, port int, path string) (*http.Response, error) {
	endpoint := fmt.Sprintf("%s/v1/workloads/%s/web/%d%s?orgId=%s",
		c.baseURL, url.PathEscape(id), port, path, url.QueryEscape(orgID))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	if c.token != "" {
		req.Header.Set("X-Deos-Internal-Token", c.token)
	}
	client := *c.httpClient
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return client.Do(req)
}

func (c *Client) do(ctx context.Context, method, path string, body any, out any) error {
	var reader io.Reader
	if body != nil {
		payload, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.token != "" {
		req.Header.Set("X-Deos-Internal-Token", c.token)
	}
	if generation, ok := ctx.Value(workspaceGenerationKey{}).(int64); ok &&
		method != http.MethodGet && strings.HasPrefix(path, "/v1/workloads") {
		req.Header.Set("X-Deos-Workspace-Generation", strconv.FormatInt(generation, 10))
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		if out == nil || len(raw) == 0 {
			return nil
		}
		if err := json.Unmarshal(raw, out); err != nil {
			return fmt.Errorf("decode node-agent response: %w", err)
		}
		return nil
	}
	var apiErr apiError
	_ = json.Unmarshal(raw, &apiErr)
	message := strings.TrimSpace(apiErr.Message)
	if message == "" {
		message = strings.TrimSpace(string(raw))
	}
	switch resp.StatusCode {
	case http.StatusNotFound:
		return fmt.Errorf("%w: %s", ErrNotFound, message)
	case http.StatusConflict:
		if apiErr.Code == "WORKSPACE_GENERATION_SUPERSEDED" {
			return ErrWorkspaceGenerationSuperseded
		}
		if strings.Contains(strings.ToUpper(apiErr.Code), "CAPACITY") ||
			strings.Contains(strings.ToLower(message), "capacity") {
			return fmt.Errorf("%w: %s", ErrCapacity, message)
		}
		return fmt.Errorf("%w: %s", ErrConflict, message)
	case http.StatusBadRequest:
		return fmt.Errorf("%w: %s", ErrInvalid, message)
	case http.StatusInsufficientStorage:
		return fmt.Errorf("%w: %s", ErrQuota, message)
	default:
		return fmt.Errorf("node-agent %s %s: %s", method, path, message)
	}
}
