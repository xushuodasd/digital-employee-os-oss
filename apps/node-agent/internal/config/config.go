package config

import (
	"errors"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
	"time"
)

// Config holds node-agent process configuration.
type Config struct {
	HTTPAddr         string
	StateDir         string
	InternalAPIToken string
	// RequireSplitInternalTokens fails Load unless NODE_AGENT_TOKEN is set
	// independently of INTERNAL_API_TOKEN. Enabled by
	// DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS for production deployments.
	RequireSplitInternalTokens bool
	NodeID                     string
	CPUMillis                  int
	MemoryMB                   int
	MaxWorkloads               int
	DefaultMemoryLimitMB       int
	// TLSCertFile and TLSKeyFile enable HTTPS on the node-agent listener. Both
	// must be set together; leaving both empty keeps plaintext HTTP for
	// private-network deployments.
	TLSCertFile          string
	TLSKeyFile           string
	HealthInterval       time.Duration
	MemorySampleInterval time.Duration
	StartupTimeout       time.Duration
	StopTimeout          time.Duration
	RestartBackoff       time.Duration
	CgroupMode           string
	CgroupRoot           string
	WorkloadCPUMillis    int
	WorkloadPidsMax      int
	Backend              string
	// AllowHostExec permits NODE_RUNTIME_BACKEND=exec. The exec backend runs
	// workloads directly on the host, so it is only for local development and
	// requires explicit operator opt-in.
	AllowHostExec         bool
	ContainerBin          string
	ContainerPollInterval time.Duration
	// VolumeRoot holds durable workspace directories mounted into containers as /workspace.
	VolumeRoot string
	// WorkspaceNetworkBase is split into /30s for isolated workspaces.
	WorkspaceNetworkBase string
	CNIConfDir           string
	CNIIPAMDir           string
	EgressUplink         string
	// ProgramAIEgress is the optional <IPv4>/32:<port> destination that isolated
	// program containers may reach. Empty keeps them at zero egress.
	ProgramAIEgress string
	// WorkspaceStartTrace enables the opt-in, node-local structured trace of
	// ordinary workspace container start stages. Default off.
	WorkspaceStartTrace bool
}

func Load() (Config, error) {
	cfg := Config{
		HTTPAddr:              envOr("NODE_AGENT_HTTP_ADDR", ":8083"),
		StateDir:              envOr("NODE_AGENT_STATE_DIR", "./.node-agent"),
		InternalAPIToken:      envTokenOr("NODE_AGENT_TOKEN", "INTERNAL_API_TOKEN"),
		TLSCertFile:           strings.TrimSpace(os.Getenv("NODE_AGENT_TLS_CERT_FILE")),
		TLSKeyFile:            strings.TrimSpace(os.Getenv("NODE_AGENT_TLS_KEY_FILE")),
		HealthInterval:        2 * time.Second,
		MemorySampleInterval:  2 * time.Second,
		StartupTimeout:        10 * time.Second,
		StopTimeout:           5 * time.Second,
		RestartBackoff:        200 * time.Millisecond,
		CgroupMode:            strings.ToLower(envOr("NODE_CGROUP_MODE", "auto")),
		CgroupRoot:            envOr("NODE_CGROUP_ROOT", "/sys/fs/cgroup"),
		Backend:               strings.ToLower(envOr("NODE_RUNTIME_BACKEND", "nerdctl")),
		AllowHostExec:         envFlag("NODE_ALLOW_HOST_EXEC"),
		ContainerBin:          envOr("NODE_CONTAINER_BIN", "nerdctl"),
		ContainerPollInterval: time.Second,
		VolumeRoot:            strings.TrimSpace(os.Getenv("NODE_VOLUME_ROOT")),
		WorkspaceNetworkBase:  envOr("NODE_WORKSPACE_NETWORK_BASE", "10.89.0.0/16"),
		CNIConfDir:            envOr("NODE_CNI_CONF_DIR", "/etc/cni/net.d"),
		CNIIPAMDir:            envOr("NODE_CNI_IPAM_DIR", "/var/lib/cni/networks"),
		EgressUplink:          strings.TrimSpace(os.Getenv("NODE_EGRESS_UPLINK")),
		ProgramAIEgress:       strings.TrimSpace(os.Getenv("PROGRAM_AI_EGRESS")),
		WorkspaceStartTrace:   envFlag("DEOS_NODE_WORKSPACE_START_TRACE"),
	}

	var err error
	if cfg.RequireSplitInternalTokens, err = boolEnv("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS"); err != nil {
		return Config{}, err
	}
	if cfg.RequireSplitInternalTokens {
		if err := requireSplitNodeAgentToken(os.Getenv("NODE_AGENT_TOKEN"), os.Getenv("INTERNAL_API_TOKEN")); err != nil {
			return Config{}, err
		}
	}
	if cfg.NodeID, err = defaultNodeID(); err != nil {
		return Config{}, err
	}
	if cfg.CPUMillis, err = intEnv("NODE_CPU_MILLIS", 4000); err != nil {
		return Config{}, err
	}
	if cfg.MemoryMB, err = intEnv("NODE_MEMORY_MB", 8192); err != nil {
		return Config{}, err
	}
	if cfg.MaxWorkloads, err = intEnv("NODE_MAX_WORKLOADS", 40); err != nil {
		return Config{}, err
	}
	if cfg.DefaultMemoryLimitMB, err = intEnv("NODE_DEFAULT_MEMORY_LIMIT_MB", 64); err != nil {
		return Config{}, err
	}
	if cfg.WorkloadCPUMillis, err = intEnv("NODE_WORKLOAD_CPU_MILLIS", 100); err != nil {
		return Config{}, err
	}
	if cfg.WorkloadPidsMax, err = intEnv("NODE_WORKLOAD_PIDS_MAX", 256); err != nil {
		return Config{}, err
	}
	if cfg.HealthInterval, err = durationEnv("NODE_HEALTH_INTERVAL", cfg.HealthInterval); err != nil {
		return Config{}, err
	}
	if cfg.MemorySampleInterval, err = durationEnv("NODE_MEMORY_SAMPLE_INTERVAL", cfg.MemorySampleInterval); err != nil {
		return Config{}, err
	}
	if cfg.StartupTimeout, err = durationEnv("NODE_STARTUP_TIMEOUT", cfg.StartupTimeout); err != nil {
		return Config{}, err
	}
	if cfg.StopTimeout, err = durationEnv("NODE_STOP_TIMEOUT", cfg.StopTimeout); err != nil {
		return Config{}, err
	}
	if cfg.RestartBackoff, err = durationEnv("NODE_RESTART_BACKOFF", cfg.RestartBackoff); err != nil {
		return Config{}, err
	}
	if cfg.ContainerPollInterval, err = durationEnv("NODE_CONTAINER_POLL_INTERVAL", cfg.ContainerPollInterval); err != nil {
		return Config{}, err
	}

	if strings.TrimSpace(cfg.InternalAPIToken) == "" {
		return Config{}, errors.New("INTERNAL_API_TOKEN is required")
	}
	if (cfg.TLSCertFile == "") != (cfg.TLSKeyFile == "") {
		return Config{}, errors.New("NODE_AGENT_TLS_CERT_FILE and NODE_AGENT_TLS_KEY_FILE must be set together")
	}
	if cfg.CPUMillis <= 0 || cfg.MemoryMB <= 0 || cfg.MaxWorkloads <= 0 || cfg.DefaultMemoryLimitMB <= 0 {
		return Config{}, errors.New("node capacity values must be positive")
	}
	if cfg.WorkloadCPUMillis <= 0 || cfg.WorkloadPidsMax <= 0 {
		return Config{}, errors.New("workload cpu and pids limits must be positive")
	}
	if cfg.WorkloadCPUMillis > cfg.CPUMillis {
		return Config{}, errors.New("NODE_WORKLOAD_CPU_MILLIS must not exceed NODE_CPU_MILLIS")
	}
	switch cfg.CgroupMode {
	case "off", "auto", "enforce":
	default:
		return Config{}, errors.New("NODE_CGROUP_MODE must be off, auto or enforce")
	}
	switch cfg.Backend {
	case "exec":
		if !cfg.AllowHostExec {
			return Config{}, errors.New("exec backend runs workloads on the host; set NODE_ALLOW_HOST_EXEC=true only for local development")
		}
	case "nerdctl":
	default:
		return Config{}, errors.New("NODE_RUNTIME_BACKEND must be exec or nerdctl")
	}
	if cfg.ContainerPollInterval <= 0 {
		return Config{}, errors.New("NODE_CONTAINER_POLL_INTERVAL must be positive")
	}
	if cfg.HealthInterval <= 0 || cfg.MemorySampleInterval <= 0 || cfg.StartupTimeout <= 0 ||
		cfg.StopTimeout <= 0 || cfg.RestartBackoff <= 0 {
		return Config{}, errors.New("node timing values must be positive")
	}
	if cfg.ProgramAIEgress != "" {
		canonical, err := normalizeProgramAIEgress(cfg.ProgramAIEgress)
		if err != nil {
			return Config{}, err
		}
		cfg.ProgramAIEgress = canonical
	}
	return cfg, nil
}

// normalizeProgramAIEgress validates the exact <IPv4>/32:<port> form and returns
// the canonical destination. Only one IPv4 host and one TCP port are accepted so
// a configured rule can never be widened into a prefix, a port range or another
// protocol.
func normalizeProgramAIEgress(value string) (string, error) {
	raw := strings.TrimSpace(value)
	index := strings.LastIndex(raw, ":")
	if index <= 0 || index == len(raw)-1 {
		return "", errors.New("PROGRAM_AI_EGRESS must be <IPv4>/32:<port>")
	}
	cidrText, portText := raw[:index], raw[index+1:]
	_, network, err := net.ParseCIDR(cidrText)
	if err != nil || network.IP.To4() == nil {
		return "", fmt.Errorf("PROGRAM_AI_EGRESS cidr %q is not an IPv4 /32", cidrText)
	}
	if ones, bits := network.Mask.Size(); bits != 32 || ones != 32 {
		return "", fmt.Errorf("PROGRAM_AI_EGRESS cidr %q is not an IPv4 /32", cidrText)
	}
	port, err := strconv.Atoi(portText)
	if err != nil || port < 1 || port > 65535 {
		return "", fmt.Errorf("PROGRAM_AI_EGRESS port %q is out of range", portText)
	}
	return network.String() + ":" + strconv.Itoa(port), nil
}

func defaultNodeID() (string, error) {
	if value := strings.TrimSpace(os.Getenv("NODE_ID")); value != "" {
		return value, nil
	}
	host, err := os.Hostname()
	if err != nil {
		return "", fmt.Errorf("resolve hostname: %w", err)
	}
	return host, nil
}

func envOr(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}

// envTokenOr returns the boundary-specific token when set, falling back to the
// legacy shared variable.
func envTokenOr(primary, fallback string) string {
	if value := os.Getenv(primary); value != "" {
		return value
	}
	return os.Getenv(fallback)
}

// boolEnv reads a boolean environment value; an unset value is false and an
// invalid value names the variable.
func boolEnv(key string) (bool, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return false, nil
	}
	value, err := strconv.ParseBool(raw)
	if err != nil {
		return false, fmt.Errorf("%s must be a boolean", key)
	}
	return value, nil
}

// requireSplitNodeAgentToken enforces the fail-closed node-agent boundary:
// NODE_AGENT_TOKEN must be set independently of INTERNAL_API_TOKEN. Errors name
// the variables only; token values are never included.
func requireSplitNodeAgentToken(nodeAgent, legacy string) error {
	if nodeAgent == "" {
		return errors.New("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS requires NODE_AGENT_TOKEN to be set")
	}
	if nodeAgent == legacy {
		return errors.New("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS requires NODE_AGENT_TOKEN to differ from INTERNAL_API_TOKEN")
	}
	return nil
}

// envFlag treats the documented trusted-operator values as enabled. Any other
// value, including unset, keeps the feature off.
func envFlag(key string) bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(key))) {
	case "1", "true", "yes", "on":
		return true
	default:
		return false
	}
}

func intEnv(key string, fallback int) (int, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback, nil
	}
	value, err := strconv.Atoi(raw)
	if err != nil {
		return 0, fmt.Errorf("%s must be an integer", key)
	}
	return value, nil
}

func durationEnv(key string, fallback time.Duration) (time.Duration, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback, nil
	}
	value, err := time.ParseDuration(raw)
	if err != nil {
		return 0, fmt.Errorf("%s must be a duration such as 2s", key)
	}
	return value, nil
}
