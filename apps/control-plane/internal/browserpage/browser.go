// Package browserpage renders one explicitly approved page in a disposable node workload.
package browserpage

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/workspace"
	"github.com/google/uuid"
)

var (
	ErrDestinationDenied = errors.New("page is not in the administrator-approved browser destinations")
	ErrNetworkDenied     = errors.New("workspace network policy blocks this browser capture")
	ErrUnavailable       = errors.New("isolated browser snapshot is unavailable")
	imageRef             = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9./:_@-]{0,255}$`)
)

type Config struct {
	Image            string
	TargetsJSON      string
	AllowHTTP        bool
	DeploymentPolicy *nodeagent.NetworkPolicy
}

type Scope struct{ OrgID, WorkspaceID, OwnerID, RunID string }

type Snapshot struct {
	URL   string `json:"url"`
	Title string `json:"title"`
	Text  string `json:"text"`
}

type node interface {
	GetNode(context.Context) (nodeagent.NodeInfo, error)
	CreateWorkload(context.Context, nodeagent.WorkloadSpec) (nodeagent.WorkloadView, error)
	ReadBrowserSnapshot(context.Context, string, string) (int, []byte, error)
	DeleteWorkload(context.Context, string, string) error
}

type Service struct {
	node       node
	image      string
	allowHTTP  bool
	deployment *nodeagent.NetworkPolicy
	targets    map[string]target
}

func New(client node, cfg Config) (*Service, error) {
	if client == nil || !imageRef.MatchString(cfg.Image) || cfg.DeploymentPolicy == nil || cfg.DeploymentPolicy.Mode != "isolated" {
		return nil, ErrUnavailable
	}
	var approved []struct {
		URL string `json:"url"`
		IP  string `json:"ip"`
	}
	decoder := json.NewDecoder(strings.NewReader(cfg.TargetsJSON))
	decoder.DisallowUnknownFields()
	if len(cfg.TargetsJSON) > 64<<10 || decoder.Decode(&approved) != nil || decoder.Decode(new(json.RawMessage)) != io.EOF ||
		len(approved) == 0 || len(approved) > 32 {
		return nil, ErrDestinationDenied
	}
	service := &Service{node: client, image: cfg.Image, allowHTTP: cfg.AllowHTTP,
		deployment: cfg.DeploymentPolicy, targets: make(map[string]target, len(approved))}
	for _, entry := range approved {
		canonical, port, err := normalizeURL(entry.URL, cfg.AllowHTTP)
		if err != nil {
			return nil, err
		}
		address, err := netip.ParseAddr(entry.IP)
		if err != nil || !address.Is4() || !address.IsGlobalUnicast() {
			return nil, ErrDestinationDenied
		}
		parsed, _ := url.Parse(canonical)
		if literal, err := netip.ParseAddr(parsed.Hostname()); err == nil && literal != address {
			return nil, ErrDestinationDenied
		}
		if _, exists := service.targets[canonical]; exists {
			return nil, ErrDestinationDenied
		}
		service.targets[canonical] = target{address: address, port: port}
	}
	return service, nil
}

// Capture uses a fresh revision and authorization check before starting and
// before the internal request that triggers the sole external browser GET.
func (s *Service) Capture(
	ctx context.Context, scope Scope, rawURL string,
	readPolicy func(context.Context) (workspace.RuntimePolicy, error),
) (result Snapshot, resultErr error) {
	if scope.OrgID == "" || scope.WorkspaceID == "" || scope.OwnerID == "" || scope.RunID == "" || readPolicy == nil {
		return Snapshot{}, ErrUnavailable
	}
	canonical, _, err := normalizeURL(rawURL, s.allowHTTP)
	approved, found := s.targets[canonical]
	if err != nil || !found {
		return Snapshot{}, ErrDestinationDenied
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	initial, err := readPolicy(ctx)
	if err != nil {
		return Snapshot{}, err
	}
	if !s.allowsDestination(initial, approved) {
		return Snapshot{}, ErrNetworkDenied
	}
	info, err := s.node.GetNode(ctx)
	if err != nil || info.Backend != "nerdctl" || !info.BrowserSnapshots {
		return Snapshot{}, ErrUnavailable
	}
	verify := func() error {
		current, err := readPolicy(ctx)
		if err != nil {
			return err
		}
		if current.Revision != initial.Revision || current.NetworkMode != initial.NetworkMode || !s.allowsDestination(current, approved) {
			return ErrNetworkDenied
		}
		return ctx.Err()
	}
	id := "qy-browser-" + uuid.NewString()
	spec := nodeagent.WorkloadSpec{
		ID: id, OrgID: scope.OrgID, AppID: "qiyao-browser-snapshot",
		Command:       []string{"node", "/opt/qiyao-browser/snapshot.mjs"},
		Env:           map[string]string{"QY_BROWSER_URL": canonical, "QY_BROWSER_IP": approved.address.String()},
		MemoryLimitMB: 256, CPUQuotaMillis: 500, RestartPolicy: "never",
		Labels: map[string]string{"deos.workspaceId": scope.WorkspaceID, "deos.ownerId": scope.OwnerID, "deos.runId": scope.RunID},
		Container: &nodeagent.ContainerSpec{
			Image: s.image, User: "65532:65532", ReadOnlyRootfs: true, BrowserSnapshot: true,
			NetworkPolicy: approved.network(), Tmpfs: []string{"/tmp:rw,nosuid,nodev,noexec,size=64m,mode=1777"},
		},
	}
	if err := verify(); err != nil {
		return Snapshot{}, err
	}
	defer func() {
		cleanup, stop := context.WithTimeout(context.WithoutCancel(ctx), 20*time.Second)
		defer stop()
		if err := s.node.DeleteWorkload(cleanup, id, scope.OrgID); err != nil && !errors.Is(err, nodeagent.ErrNotFound) && resultErr == nil {
			result, resultErr = Snapshot{}, ErrUnavailable
		}
	}()
	if _, err := s.node.CreateWorkload(ctx, spec); err != nil {
		return Snapshot{}, ErrUnavailable
	}
	return s.awaitSnapshot(ctx, id, scope.OrgID, canonical, verify)
}

func (s *Service) awaitSnapshot(ctx context.Context, id, orgID, expectedURL string, verify func() error) (Snapshot, error) {
	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	for {
		if err := verify(); err != nil {
			return Snapshot{}, err
		}
		probe, stop := context.WithTimeout(ctx, 800*time.Millisecond)
		status, body, err := s.node.ReadBrowserSnapshot(probe, id, orgID)
		stop()
		if err == nil {
			switch status {
			case http.StatusOK:
				if err := verify(); err != nil {
					return Snapshot{}, err
				}
				return decodeSnapshot(body, expectedURL)
			case http.StatusAccepted, http.StatusNotFound, http.StatusConflict, http.StatusBadGateway, http.StatusServiceUnavailable, http.StatusGatewayTimeout:
			default:
				return Snapshot{}, ErrUnavailable
			}
		} else if errors.Is(err, nodeagent.ErrInvalid) {
			return Snapshot{}, ErrUnavailable
		}
		select {
		case <-ctx.Done():
			return Snapshot{}, ctx.Err()
		case <-ticker.C:
		}
	}
}

func decodeSnapshot(raw []byte, expectedURL string) (Snapshot, error) {
	var snapshot Snapshot
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if len(raw) > 32<<10 || !utf8.Valid(raw) || decoder.Decode(&snapshot) != nil || decoder.Decode(new(json.RawMessage)) != io.EOF ||
		snapshot.URL != expectedURL || len(snapshot.Title) > 512 || len(snapshot.Text) > 12<<10 {
		return Snapshot{}, ErrUnavailable
	}
	return snapshot, nil
}
