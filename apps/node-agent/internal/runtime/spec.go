package runtime

import (
	"errors"
	"fmt"
	"net"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var (
	ErrNotFound = errors.New("workload not found")
	ErrConflict = errors.New("workload conflict")
	ErrCapacity = errors.New("node capacity exceeded")
	ErrInvalid  = errors.New("invalid workload")
	ErrShutdown = errors.New("node agent is shutting down")
)

// Status is the observed lifecycle state of a workload.
type Status string

const (
	StatusStarting Status = "starting"
	StatusRunning  Status = "running"
	StatusSleeping Status = "sleeping"
	StatusStopping Status = "stopping"
	StatusStopped  Status = "stopped"
	StatusExited   Status = "exited"
	StatusCrashed  Status = "crashed"
	StatusOOM      Status = "oom"
)

// DesiredState is what the workload should converge to after a node restart.
type DesiredState string

const (
	DesiredRunning  DesiredState = "running"
	DesiredSleeping DesiredState = "sleeping"
	DesiredStopped  DesiredState = "stopped"
)

// RestartPolicy controls automatic restarts after the process exits.
type RestartPolicy string

const (
	RestartAlways    RestartPolicy = "always"
	RestartOnFailure RestartPolicy = "on-failure"
	RestartNever     RestartPolicy = "never"
)

// HealthCheck describes readiness and liveness probing for a workload.
type HealthCheck struct {
	Type             string `json:"type,omitempty"`
	URL              string `json:"url,omitempty"`
	IntervalSeconds  int    `json:"intervalSeconds,omitempty"`
	TimeoutSeconds   int    `json:"timeoutSeconds,omitempty"`
	FailureThreshold int    `json:"failureThreshold,omitempty"`
}

func (h *HealthCheck) interval() time.Duration {
	if h == nil || h.IntervalSeconds <= 0 {
		return 2 * time.Second
	}
	return time.Duration(h.IntervalSeconds) * time.Second
}

func (h *HealthCheck) timeout() time.Duration {
	if h == nil || h.TimeoutSeconds <= 0 {
		return time.Second
	}
	return time.Duration(h.TimeoutSeconds) * time.Second
}

func (h *HealthCheck) threshold() int {
	if h == nil || h.FailureThreshold <= 0 {
		return 3
	}
	return h.FailureThreshold
}

// ContainerMount is a bind mount for a container workload.
type ContainerMount struct {
	Source   string `json:"source"`
	Target   string `json:"target"`
	ReadOnly bool   `json:"readOnly,omitempty"`
}

// NetworkPolicy selects how a workspace container is attached to the network.
// Shared keeps the deployment-provided network; isolated gives the workload a
// dedicated bridge and applies an explicit egress allowlist.
type NetworkPolicy struct {
	Mode   string       `json:"mode"`
	Egress []EgressRule `json:"egress,omitempty"`
}

// EgressRule is one allowed destination for an isolated workload. Ports are
// required for tcp/udp and must be empty for any.
type EgressRule struct {
	CIDR     string `json:"cidr"`
	Protocol string `json:"protocol"`
	Ports    []int  `json:"ports,omitempty"`
}

// ParseProgramEgress parses the exact <IPv4>/32:<port> destination that
// isolated program containers may reach. Only one IPv4 host and one TCP port
// are accepted, so a configured rule can never be widened into a prefix, a
// port range or another protocol.
func ParseProgramEgress(value string) (*EgressRule, error) {
	raw := strings.TrimSpace(value)
	index := strings.LastIndex(raw, ":")
	if index <= 0 || index == len(raw)-1 {
		return nil, fmt.Errorf("%w: PROGRAM_AI_EGRESS must be <IPv4>/32:<port>", ErrInvalid)
	}
	cidrText, portText := raw[:index], raw[index+1:]
	cidr, ok := exactIPv4HostCIDR(cidrText)
	if !ok {
		return nil, fmt.Errorf("%w: PROGRAM_AI_EGRESS cidr %q is not an IPv4 /32", ErrInvalid, cidrText)
	}
	port, err := strconv.Atoi(portText)
	if err != nil || port < 1 || port > 65535 {
		return nil, fmt.Errorf("%w: PROGRAM_AI_EGRESS port %q is out of range", ErrInvalid, portText)
	}
	return &EgressRule{CIDR: cidr, Protocol: "tcp", Ports: []int{port}}, nil
}

// exactIPv4HostCIDR canonicalises an IPv4 /32 CIDR. Anything wider, any IPv6
// prefix or an unparseable value is rejected.
func exactIPv4HostCIDR(value string) (string, bool) {
	_, network, err := net.ParseCIDR(strings.TrimSpace(value))
	if err != nil || network.IP.To4() == nil {
		return "", false
	}
	if ones, bits := network.Mask.Size(); bits != 32 || ones != 32 {
		return "", false
	}
	return network.String(), true
}

// ContainerSpec selects the container backend for a workload.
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

const isolatedProgramProfile = "isolated-program"

// Spec is the desired definition of a tenant workload.
type Spec struct {
	ID             string            `json:"id,omitempty"`
	OrgID          string            `json:"orgId"`
	AppID          string            `json:"appId,omitempty"`
	Command        []string          `json:"command"`
	Env            map[string]string `json:"env,omitempty"`
	WorkDir        string            `json:"workDir,omitempty"`
	MemoryLimitMB  int               `json:"memoryLimitMb,omitempty"`
	CPUQuotaMillis int               `json:"cpuQuotaMillis,omitempty"`
	RestartPolicy  RestartPolicy     `json:"restartPolicy,omitempty"`
	MaxRestarts    int               `json:"maxRestarts,omitempty"`
	HealthCheck    *HealthCheck      `json:"healthCheck,omitempty"`
	Labels         map[string]string `json:"labels,omitempty"`
	Container      *ContainerSpec    `json:"container,omitempty"`
}

// View is the API representation of a workload and its current state.
type View struct {
	Spec         Spec         `json:"spec"`
	Status       Status       `json:"status"`
	Desired      DesiredState `json:"desired"`
	PID          int          `json:"pid,omitempty"`
	Ready        bool         `json:"ready"`
	Restarts     int          `json:"restarts"`
	CreatedAt    time.Time    `json:"createdAt"`
	UpdatedAt    time.Time    `json:"updatedAt"`
	StartedAt    *time.Time   `json:"startedAt,omitempty"`
	ReadyAt      *time.Time   `json:"readyAt,omitempty"`
	ColdStartMs  float64      `json:"coldStartMs"`
	RSSBytes     int64        `json:"rssBytes"`
	LastExitCode *int         `json:"lastExitCode,omitempty"`
	LastError    string       `json:"lastError,omitempty"`
	Recovered    bool         `json:"recovered"`
	SleepSince   *time.Time   `json:"sleepSince,omitempty"`
}

// Capacity is the resource envelope the node admits workloads against.
type Capacity struct {
	CPUMillis    int `json:"cpuMillis"`
	MemoryMB     int `json:"memoryMb"`
	MaxWorkloads int `json:"maxWorkloads"`
}

// Usage is live node utilisation.
type Usage struct {
	Workloads         int   `json:"workloads"`
	Starting          int   `json:"starting"`
	Running           int   `json:"running"`
	Sleeping          int   `json:"sleeping"`
	Stopping          int   `json:"stopping"`
	Stopped           int   `json:"stopped"`
	Exited            int   `json:"exited"`
	Crashed           int   `json:"crashed"`
	OOM               int   `json:"oom"`
	ReservedMemoryMB  int   `json:"reservedMemoryMb"`
	ReservedCPUMillis int   `json:"reservedCpuMillis"`
	RSSBytes          int64 `json:"rssBytes"`
}

// NodeInfo describes the node and its current usage.
type NodeInfo struct {
	NodeID                      string    `json:"nodeId"`
	Backend                     string    `json:"backend"`
	PersonalProgramSingleWriter bool      `json:"personalProgramSingleWriter,omitempty"`
	WorkspaceGenerationFence    bool      `json:"workspaceGenerationFence,omitempty"`
	BrowserSnapshots            bool      `json:"browserSnapshots,omitempty"`
	ProgramAIEgress             bool      `json:"programAIEgress,omitempty"`
	CgroupMode                  string    `json:"cgroupMode"`
	CgroupActive                bool      `json:"cgroupActive"`
	StartedAt                   time.Time `json:"startedAt"`
	Capacity                    Capacity  `json:"capacity"`
	Usage                       Usage     `json:"usage"`
}

// ColdStartStats summarises cold start measurements in milliseconds.
type ColdStartStats struct {
	Samples int     `json:"samples"`
	P50Ms   float64 `json:"p50Ms"`
	P95Ms   float64 `json:"p95Ms"`
	MaxMs   float64 `json:"maxMs"`
}

// WorkloadMetric is per-workload resource data for the metrics endpoint.
type WorkloadMetric struct {
	ID          string  `json:"id"`
	OrgID       string  `json:"orgId"`
	AppID       string  `json:"appId,omitempty"`
	Status      Status  `json:"status"`
	PID         int     `json:"pid,omitempty"`
	Restarts    int     `json:"restarts"`
	RSSBytes    int64   `json:"rssBytes"`
	ColdStartMs float64 `json:"coldStartMs"`
	Ready       bool    `json:"ready"`
}

// Metrics is the node-level observability payload.
type Metrics struct {
	Node      NodeInfo         `json:"node"`
	ColdStart ColdStartStats   `json:"coldStart"`
	Workloads []WorkloadMetric `json:"workloads"`
}

var idPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)

// networkNamePattern restricts tenant workloads to node-local networks created
// by the deployment (for example deos-workspaces) or well-known runtime names.
var networkNamePattern = regexp.MustCompile(`^deos-[a-z0-9][a-z0-9-]{0,31}$`)

func validateSpec(spec Spec, programEgress *EgressRule) error {
	if strings.TrimSpace(spec.OrgID) == "" {
		return fmt.Errorf("%w: orgId is required", ErrInvalid)
	}
	if len(spec.OrgID) > 128 {
		return fmt.Errorf("%w: orgId is too long", ErrInvalid)
	}
	if spec.ID != "" && !idPattern.MatchString(spec.ID) {
		return fmt.Errorf("%w: id must match %s", ErrInvalid, idPattern.String())
	}
	if len(spec.Command) == 0 && spec.Container == nil {
		return fmt.Errorf("%w: command is required", ErrInvalid)
	}
	for _, part := range spec.Command {
		if strings.TrimSpace(part) == "" {
			return fmt.Errorf("%w: command contains an empty argument", ErrInvalid)
		}
	}
	if len(spec.Command) > 64 {
		return fmt.Errorf("%w: command has too many arguments", ErrInvalid)
	}
	if spec.Container != nil {
		if strings.TrimSpace(spec.Container.Image) == "" {
			return fmt.Errorf("%w: container.image is required", ErrInvalid)
		}
		if len(spec.Container.Image) > 512 {
			return fmt.Errorf("%w: container.image is too long", ErrInvalid)
		}
		switch spec.Container.Network {
		case "", "host", "none", "bridge":
		default:
			if !networkNamePattern.MatchString(spec.Container.Network) {
				return fmt.Errorf("%w: container.network must be host, none, bridge or a deos-* network", ErrInvalid)
			}
		}
		if err := validateNetworkPolicy(spec.Container.NetworkPolicy, spec.Container.Network); err != nil {
			return err
		}
		if spec.Container.SecurityProfile != "" {
			policy := spec.Container.NetworkPolicy
			if spec.Container.SecurityProfile != isolatedProgramProfile ||
				spec.Container.User != "65532:65532" || !spec.Container.ReadOnlyRootfs ||
				!programEgressAllowed(policy, programEgress) {
				return fmt.Errorf("%w: isolated-program requires a fixed non-root user, a read-only root and isolated networking with at most the configured AI egress", ErrInvalid)
			}
		}
		if spec.Container.BrowserSnapshot {
			// New captures must carry the complete identity the control plane
			// generates: the reserved app ID plus the exact lowercase
			// qy-browser-<uuid> form. The same identity is what earns the
			// reserved ownership label and can later be cleaned up safely;
			// accepting a broader prefix would create a capture whose orphan
			// network allocation could never be matched and released.
			if !isManagedBrowserSnapshot(spec) {
				return fmt.Errorf("%w: browser snapshots require the generated qy-browser-<uuid> identity", ErrInvalid)
			}
			if err := validateIsolatedBrowser(spec); err != nil {
				return err
			}
		}
		if len(spec.Container.Mounts) > 8 {
			return fmt.Errorf("%w: too many container mounts", ErrInvalid)
		}
		for _, mount := range spec.Container.Mounts {
			if !strings.HasPrefix(mount.Source, "/") || !strings.HasPrefix(mount.Target, "/") {
				return fmt.Errorf("%w: container mount source and target must be absolute paths", ErrInvalid)
			}
		}
		if len(spec.Container.Tmpfs) > 8 {
			return fmt.Errorf("%w: too many container tmpfs mounts", ErrInvalid)
		}
		if len(spec.Container.User) > 64 {
			return fmt.Errorf("%w: container.user is too long", ErrInvalid)
		}
	}
	if spec.MemoryLimitMB <= 0 {
		return fmt.Errorf("%w: memoryLimitMb must be positive", ErrInvalid)
	}
	if spec.CPUQuotaMillis < 0 || spec.CPUQuotaMillis > 64000 {
		return fmt.Errorf("%w: cpuQuotaMillis must be between 0 and 64000", ErrInvalid)
	}
	switch spec.RestartPolicy {
	case RestartAlways, RestartOnFailure, RestartNever:
	default:
		return fmt.Errorf("%w: restartPolicy must be always, on-failure or never", ErrInvalid)
	}
	if spec.MaxRestarts < 0 || spec.MaxRestarts > 20 {
		return fmt.Errorf("%w: maxRestarts must be between 0 and 20", ErrInvalid)
	}
	if spec.HealthCheck != nil {
		switch spec.HealthCheck.Type {
		case "", "process", "http":
		default:
			return fmt.Errorf("%w: healthCheck.type must be process or http", ErrInvalid)
		}
		if spec.HealthCheck.Type == "http" && strings.TrimSpace(spec.HealthCheck.URL) == "" {
			return fmt.Errorf("%w: healthCheck.url is required for http checks", ErrInvalid)
		}
	}
	return nil
}

// validateCreateSpec applies validation for new workloads only. The browser
// identifier reservation is deliberately not part of validateSpec: node-state
// files written before the reservation existed may contain ordinary, unflagged
// workloads whose IDs merely look like browser captures, and restore must keep
// those records rather than rejecting the whole node.
func validateCreateSpec(spec Spec, programEgress *EgressRule) error {
	if err := validateSpec(spec, programEgress); err != nil {
		return err
	}
	if (spec.AppID == browserSnapshotAppID || strings.HasPrefix(spec.ID, browserSnapshotIDPrefix)) &&
		(spec.Container == nil || !spec.Container.BrowserSnapshot) {
		return fmt.Errorf("%w: browser workload identifiers require browserSnapshot", ErrInvalid)
	}
	return nil
}

func validateNetworkPolicy(policy *NetworkPolicy, network string) error {
	if policy == nil {
		return nil
	}
	switch policy.Mode {
	case "shared":
		if len(policy.Egress) > 0 {
			return fmt.Errorf("%w: a shared network policy cannot carry egress rules", ErrInvalid)
		}
		return nil
	case "isolated":
		switch network {
		case "", "none":
		default:
			return fmt.Errorf("%w: an isolated network policy cannot also select network %q", ErrInvalid, network)
		}
	default:
		return fmt.Errorf("%w: networkPolicy.mode must be shared or isolated", ErrInvalid)
	}
	if len(policy.Egress) > 32 {
		return fmt.Errorf("%w: networkPolicy.egress has too many rules", ErrInvalid)
	}
	for _, rule := range policy.Egress {
		address, _, err := net.ParseCIDR(strings.TrimSpace(rule.CIDR))
		if err != nil || address.To4() == nil {
			return fmt.Errorf("%w: networkPolicy.egress cidr %q is not an IPv4 CIDR", ErrInvalid, rule.CIDR)
		}
		switch rule.Protocol {
		case "tcp", "udp":
			if len(rule.Ports) == 0 || len(rule.Ports) > 16 {
				return fmt.Errorf("%w: networkPolicy.egress %s needs 1-16 ports", ErrInvalid, rule.CIDR)
			}
			for _, port := range rule.Ports {
				if port < 1 || port > 65535 {
					return fmt.Errorf("%w: networkPolicy.egress port %d is out of range", ErrInvalid, port)
				}
			}
		case "any":
			if len(rule.Ports) != 0 {
				return fmt.Errorf("%w: networkPolicy.egress any cannot carry ports", ErrInvalid)
			}
		default:
			return fmt.Errorf("%w: networkPolicy.egress protocol must be tcp, udp or any", ErrInvalid)
		}
	}
	return nil
}

// programEgressAllowed reports whether an isolated program policy keeps zero
// egress or carries exactly the node-configured AI destination. It never widens
// the allowance: a prefix, extra ports, another protocol or a different address
// is rejected even when the configured rule would be a subset.
func programEgressAllowed(policy *NetworkPolicy, allowed *EgressRule) bool {
	if policy == nil || policy.Mode != "isolated" {
		return false
	}
	if len(policy.Egress) == 0 {
		return true
	}
	if allowed == nil || len(policy.Egress) != 1 {
		return false
	}
	rule := policy.Egress[0]
	if rule.Protocol != "tcp" || allowed.Protocol != "tcp" {
		return false
	}
	if len(rule.Ports) != 1 || len(allowed.Ports) != 1 || rule.Ports[0] != allowed.Ports[0] {
		return false
	}
	requested, ok := exactIPv4HostCIDR(rule.CIDR)
	if !ok {
		return false
	}
	configured, ok := exactIPv4HostCIDR(allowed.CIDR)
	if !ok || requested != configured {
		return false
	}
	return true
}

// programEgressStale reports whether a persisted isolated-program spec is
// otherwise valid but carries a single egress rule that differs from the node's
// current PROGRAM_AIEgress. Restore quarantines only this class so one stale
// record cannot block every other workload; all other validation failures stay
// fatal. Re-validating with the spec's own rule as the allowed destination
// proves the egress mismatch is its only defect.
func programEgressStale(spec Spec, allowed *EgressRule) bool {
	container := spec.Container
	if container == nil || container.SecurityProfile != isolatedProgramProfile {
		return false
	}
	policy := container.NetworkPolicy
	if policy == nil || len(policy.Egress) != 1 || programEgressAllowed(policy, allowed) {
		return false
	}
	own := policy.Egress[0]
	return validateSpec(spec, &own) == nil
}
