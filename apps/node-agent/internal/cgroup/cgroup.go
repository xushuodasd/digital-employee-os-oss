// Package cgroup manages cgroup v2 resource limits for tenant workloads.
//
// The implementation only performs filesystem operations so it can be tested
// with a temporary directory. On a real Linux node the root must be a cgroup v2
// hierarchy the node-agent is allowed to write to.
package cgroup

import (
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	// DefaultRoot is the standard cgroup v2 mount point.
	DefaultRoot = "/sys/fs/cgroup"
	workloadDir = "deos-workloads"
	cpuPeriod   = 100000
)

// Mode controls whether cgroup limits are disabled, best-effort or mandatory.
type Mode string

const (
	ModeOff     Mode = "off"
	ModeAuto    Mode = "auto"
	ModeEnforce Mode = "enforce"
)

// Options configures a cgroup Manager.
type Options struct {
	Mode              Mode
	Root              string
	WorkloadCPUMillis int
	PidsMax           int
	Logger            *slog.Logger
}

// Limits are the per-workload hard limits.
type Limits struct {
	MemoryBytes    int64
	CPUQuotaMillis int
	PidsMax        int
}

// Manager detects cgroup v2 once and creates per-workload cgroups.
type Manager struct {
	configured        Mode
	root              string
	enabled           bool
	enforce           bool
	cpuAvailable      bool
	workloadCPUMillis int
	pidsMax           int
	logger            *slog.Logger
}

// New validates the cgroup hierarchy. In enforce mode any missing capability is
// an error; in auto mode the manager logs and stays disabled.
func New(opts Options) (*Manager, error) {
	mode := Mode(strings.ToLower(strings.TrimSpace(string(opts.Mode))))
	if mode == "" {
		mode = ModeAuto
	}
	switch mode {
	case ModeOff, ModeAuto, ModeEnforce:
	default:
		return nil, fmt.Errorf("invalid cgroup mode %q", opts.Mode)
	}
	root := strings.TrimSpace(opts.Root)
	if root == "" {
		root = DefaultRoot
	}
	cpuMillis := opts.WorkloadCPUMillis
	if cpuMillis <= 0 {
		cpuMillis = 100
	}
	pidsMax := opts.PidsMax
	if pidsMax <= 0 {
		pidsMax = 256
	}
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}
	manager := &Manager{
		configured:        mode,
		root:              root,
		workloadCPUMillis: cpuMillis,
		pidsMax:           pidsMax,
		logger:            logger,
	}
	if mode == ModeOff {
		return manager, nil
	}

	controllers, err := os.ReadFile(filepath.Join(root, "cgroup.controllers"))
	if err != nil {
		if mode == ModeEnforce {
			return nil, fmt.Errorf("cgroup v2 unavailable at %s: %w", root, err)
		}
		logger.Info("cgroup limits disabled", "root", root, "reason", err.Error())
		return manager, nil
	}
	available := map[string]bool{}
	for _, controller := range strings.Fields(string(controllers)) {
		available[controller] = true
	}
	if !available["memory"] || !available["pids"] {
		message := fmt.Sprintf("cgroup v2 controllers missing memory/pids: %s", strings.TrimSpace(string(controllers)))
		if mode == ModeEnforce {
			return nil, errors.New(message)
		}
		logger.Info("cgroup limits disabled", "root", root, "reason", message)
		return manager, nil
	}
	manager.cpuAvailable = available["cpu"]
	parent := filepath.Join(root, workloadDir)
	if err := os.MkdirAll(parent, 0o755); err != nil {
		if mode == ModeEnforce {
			return nil, fmt.Errorf("prepare cgroup subtree: %w", err)
		}
		logger.Info("cgroup limits disabled", "root", root, "reason", err.Error())
		return manager, nil
	}
	controllersToEnable := "+memory +pids"
	if manager.cpuAvailable {
		controllersToEnable += " +cpu"
	}
	if err := os.WriteFile(filepath.Join(parent, "cgroup.subtree_control"), []byte(controllersToEnable), 0o644); err != nil {
		if mode == ModeEnforce {
			return nil, fmt.Errorf("enable cgroup controllers: %w", err)
		}
		logger.Info("cgroup limits disabled", "root", root, "reason", err.Error())
		return manager, nil
	}
	manager.enabled = true
	manager.enforce = mode == ModeEnforce
	logger.Info("cgroup limits enabled", "root", root, "mode", mode,
		"cpu", manager.cpuAvailable, "workload_cpu_millis", cpuMillis, "pids_max", pidsMax)
	return manager, nil
}

// Active reports whether limits can be applied.
func (m *Manager) Active() bool { return m != nil && m.enabled }

// Enforce reports whether failures to apply limits must fail the workload.
func (m *Manager) Enforce() bool { return m != nil && m.enforce }

// Mode returns the configured mode.
func (m *Manager) Mode() string {
	if m == nil {
		return string(ModeOff)
	}
	return string(m.configured)
}

// Root returns the configured cgroup v2 root.
func (m *Manager) Root() string {
	if m == nil {
		return ""
	}
	return m.root
}

// Create makes a cgroup for a workload and writes its hard limits.
func (m *Manager) Create(id string, limits Limits) (*Handle, error) {
	if !m.Active() {
		return nil, nil
	}
	dir := filepath.Join(m.root, workloadDir, sanitizeID(id))
	if err := os.Remove(dir); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("remove stale cgroup: %w", err)
	}
	if err := os.Mkdir(dir, 0o755); err != nil {
		return nil, fmt.Errorf("create cgroup: %w", err)
	}
	memoryBytes := limits.MemoryBytes
	if memoryBytes <= 0 {
		memoryBytes = 1 << 20
	}
	cpuMillis := limits.CPUQuotaMillis
	if cpuMillis <= 0 {
		cpuMillis = m.workloadCPUMillis
	}
	pids := limits.PidsMax
	if pids <= 0 {
		pids = m.pidsMax
	}
	writes := []struct {
		name  string
		value string
	}{
		{"memory.max", strconv.FormatInt(memoryBytes, 10)},
		{"memory.swap.max", "0"},
		{"pids.max", strconv.Itoa(pids)},
	}
	if m.cpuAvailable {
		writes = append(writes, struct {
			name  string
			value string
		}{"cpu.max", fmt.Sprintf("%d %d", cpuMillis*100, cpuPeriod)})
	}
	for _, write := range writes {
		if err := os.WriteFile(filepath.Join(dir, write.name), []byte(write.value+"\n"), 0o644); err != nil {
			if write.name == "memory.swap.max" && errors.Is(err, os.ErrNotExist) {
				continue
			}
			_ = os.Remove(dir)
			return nil, fmt.Errorf("write %s: %w", write.name, err)
		}
	}
	return &Handle{dir: dir}, nil
}

// Handle is a created workload cgroup.
type Handle struct {
	dir string
}

// Path returns the cgroup directory.
func (h *Handle) Path() string { return h.dir }

// AddPID moves a process into the cgroup.
func (h *Handle) AddPID(pid int) error {
	if pid <= 0 {
		return errors.New("pid is required")
	}
	if err := os.WriteFile(filepath.Join(h.dir, "cgroup.procs"), []byte(strconv.Itoa(pid)+"\n"), 0o644); err != nil {
		return fmt.Errorf("write cgroup.procs: %w", err)
	}
	return nil
}

// CurrentMemoryBytes reads memory.current.
func (h *Handle) CurrentMemoryBytes() (int64, error) {
	data, err := os.ReadFile(filepath.Join(h.dir, "memory.current"))
	if err != nil {
		return 0, err
	}
	value, err := strconv.ParseInt(strings.TrimSpace(string(data)), 10, 64)
	if err != nil {
		return 0, fmt.Errorf("parse memory.current: %w", err)
	}
	return value, nil
}

// OOMKills reads the cumulative oom_kill counter from memory.events.
func (h *Handle) OOMKills() (int64, error) {
	data, err := os.ReadFile(filepath.Join(h.dir, "memory.events"))
	if errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	for _, line := range strings.Split(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) != 2 || fields[0] != "oom_kill" {
			continue
		}
		value, err := strconv.ParseInt(fields[1], 10, 64)
		if err != nil {
			return 0, fmt.Errorf("parse memory.events: %w", err)
		}
		return value, nil
	}
	return 0, nil
}

// Remove deletes the cgroup, retrying briefly while the kernel releases it.
func (h *Handle) Remove() error {
	var lastErr error
	for attempt := 0; attempt < 5; attempt++ {
		err := os.Remove(h.dir)
		if err == nil || errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if errors.Is(err, syscall.ENOTEMPTY) {
			// A real cgroup removes its virtual files with rmdir. Regular files
			// only exist in tests or non-cgroup roots; clean them up and retry.
			removeRegularFiles(h.dir)
			if err := os.Remove(h.dir); err == nil || errors.Is(err, os.ErrNotExist) {
				return nil
			} else {
				lastErr = err
			}
		} else {
			lastErr = err
		}
		time.Sleep(20 * time.Millisecond)
	}
	return lastErr
}

func removeRegularFiles(dir string) {
	for _, name := range []string{
		"memory.max", "memory.swap.max", "memory.current", "memory.events",
		"pids.max", "cpu.max", "cgroup.procs",
	} {
		_ = os.Remove(filepath.Join(dir, name))
	}
}

func sanitizeID(id string) string {
	cleaned := strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			return r
		case r == '.', r == '_', r == '-':
			return r
		default:
			return '_'
		}
	}, id)
	cleaned = strings.Trim(cleaned, ".-_")
	if cleaned == "" {
		cleaned = "workload"
	}
	if len(cleaned) > 180 {
		cleaned = cleaned[:180]
	}
	return "deos-" + cleaned
}
