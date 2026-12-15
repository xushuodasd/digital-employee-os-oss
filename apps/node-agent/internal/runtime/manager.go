package runtime

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/deos/node-agent/internal/cgroup"
	"github.com/deos/node-agent/internal/containerruntime"
)

const (
	stateVersion        = 1
	maxColdStartSamples = 200
	defaultMaxRestarts  = 3
	readinessPollEvery  = 50 * time.Millisecond
	killWait            = 2 * time.Second

	// defaultMaxParallelContainerStarts bounds how many ordinary workspace
	// containers may be handed to the backend at once. Starts beyond the bound
	// queue, so a burst cannot exhaust the runtime or the node.
	defaultMaxParallelContainerStarts = 3

	browserSnapshotAppID    = "qiyao-browser-snapshot"
	browserSnapshotIDPrefix = "qy-browser-"
)

// browserSnapshotIDPattern matches the exact identity the control plane
// generates: the browser prefix followed by a canonical lowercase UUID. The
// derived container name stays under the runtime's truncation limit, so cleanup
// can never target a different workload that collides after name shortening.
var browserSnapshotIDPattern = regexp.MustCompile(
	"^" + regexp.QuoteMeta(browserSnapshotIDPrefix) +
		`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`,
)

// Options configures a runtime manager. Zero values are replaced with defaults.
type Options struct {
	NodeID                string
	StateDir              string
	CPUMillis             int
	MemoryMB              int
	MaxWorkloads          int
	DefaultMemoryLimitMB  int
	HealthInterval        time.Duration
	MemorySampleInterval  time.Duration
	StartupTimeout        time.Duration
	StopTimeout           time.Duration
	RestartBackoff        time.Duration
	Logger                *slog.Logger
	CgroupMode            string
	CgroupRoot            string
	WorkloadCPUMillis     int
	WorkloadPidsMax       int
	Backend               string
	ContainerBin          string
	ContainerPollInterval time.Duration
	ContainerRuntime      containerruntime.Runtime
	// MaxParallelContainerStarts bounds concurrent ordinary container starts
	// across distinct workloads. Program single-writer and browser-snapshot
	// starts remain serialized on the manager lock. Zero selects the default.
	MaxParallelContainerStarts int
	// WorkspaceNetworkBase is the IPv4 pool split into per-workspace /30s.
	WorkspaceNetworkBase string
	CNIConfDir           string
	CNIIPAMDir           string
	EgressUplink         string
	// ProgramAIEgress is the single destination isolated program containers may
	// reach. Nil keeps program containers at zero egress.
	ProgramAIEgress *EgressRule
	// Networks is optional injection for tests; NewManager builds the default
	// allocator for the nerdctl backend when it is nil.
	Networks NetworkManager
	// RSSReader samples resident memory for a pid. Defaults to the platform
	// implementation; tests can inject a deterministic reader.
	RSSReader func(pid int) (int64, error)
	// AllowLoopbackTargets permits proxying to a loopback container address.
	// Only tests set this; production workloads must use a bridged address.
	AllowLoopbackTargets bool
	// WorkspaceStartTrace enables the opt-in, node-local structured trace of
	// ordinary workspace container start stages. It has no effect on exec
	// workloads or disposable browser captures.
	WorkspaceStartTrace bool
}

type instance struct {
	cmd  *exec.Cmd
	done chan struct{}
}

type containerHandle struct {
	name string
	id   string
	pid  int
}

type workload struct {
	spec           Spec
	status         Status
	desired        DesiredState
	inst           *instance
	pid            int
	gen            uint64
	restarts       int
	ready          bool
	createdAt      time.Time
	updatedAt      time.Time
	startedAt      time.Time
	readyAt        time.Time
	coldStartMs    float64
	rssBytes       int64
	lastExitCode   *int
	lastError      string
	healthFailures int
	oomKilling     bool
	recovered      bool
	sleepSince     time.Time
	cg             *cgroup.Handle
	cgOOMBase      int64
	container      *containerHandle
	// launch marks an ordinary container start that is running while m.mu is
	// released. Mutating lifecycle operations wait for done before acting, and
	// persistence skips the reservation until the start is committed or rolled
	// back, so a crash cannot resurrect a failed create.
	launch *launchState
}

type launchState struct {
	done chan struct{}
}

type persistedState struct {
	Version   int                 `json:"version"`
	NodeID    string              `json:"nodeId"`
	SavedAt   time.Time           `json:"savedAt"`
	Workloads []persistedWorkload `json:"workloads"`
}

type persistedWorkload struct {
	Spec      Spec         `json:"spec"`
	Desired   DesiredState `json:"desired"`
	Restarts  int          `json:"restarts"`
	CreatedAt time.Time    `json:"createdAt"`
}

// Manager owns the lifecycle of tenant workloads on one node.
type Manager struct {
	workspaceGenerationLocks [64]workspaceGenerationLock

	mu             sync.Mutex
	opts           Options
	logger         *slog.Logger
	statePath      string
	workloads      map[string]*workload
	loaded         []persistedWorkload
	coldStarts     []float64
	startedAt      time.Time
	shutdown       bool
	stopCh         chan struct{}
	stopOnce       sync.Once
	loops          sync.WaitGroup
	procs          sync.WaitGroup
	health         *http.Client
	rssReader      func(pid int) (int64, error)
	cgroups        *cgroup.Manager
	backend        string
	containers     containerruntime.Runtime
	networks       NetworkManager
	browserSeccomp string
	// startSlots bounds concurrent ordinary container starts. Send to acquire,
	// receive to release. It is independent of m.mu so a blocked backend call
	// never serializes unrelated workspace lifecycle operations.
	startSlots chan struct{}
}

// NewManager validates options, loads persisted state and starts background
// sampling loops. Call Restore to bring persisted workloads back.
func NewManager(opts Options) (*Manager, error) {
	opts = withDefaults(opts)
	if err := validateOptions(opts); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(opts.StateDir, 0o750); err != nil {
		return nil, fmt.Errorf("create state dir: %w", err)
	}
	var cgroups *cgroup.Manager
	var containers containerruntime.Runtime
	var networks NetworkManager
	if opts.Backend == "nerdctl" {
		containers = opts.ContainerRuntime
		if containers == nil {
			if _, err := exec.LookPath(opts.ContainerBin); err != nil {
				return nil, fmt.Errorf("find container runtime %q: %w", opts.ContainerBin, err)
			}
			containers = containerruntime.NewNerdctl(opts.ContainerBin)
		}
		networks = opts.Networks
		if networks == nil {
			created, err := newNetworkAllocator(
				opts.WorkspaceNetworkBase, opts.StateDir, opts.CNIConfDir, opts.CNIIPAMDir,
				opts.EgressUplink, opts.Logger, nil,
			)
			if err != nil {
				return nil, fmt.Errorf("initialise workspace networks: %w", err)
			}
			networks = created
		}
	} else {
		created, err := cgroup.New(cgroup.Options{
			Mode:              cgroup.Mode(opts.CgroupMode),
			Root:              opts.CgroupRoot,
			WorkloadCPUMillis: opts.WorkloadCPUMillis,
			PidsMax:           opts.WorkloadPidsMax,
			Logger:            opts.Logger,
		})
		if err != nil {
			return nil, fmt.Errorf("initialise cgroup limits: %w", err)
		}
		cgroups = created
	}
	m := &Manager{
		opts:       opts,
		logger:     opts.Logger,
		statePath:  filepath.Join(opts.StateDir, "node-state.json"),
		workloads:  map[string]*workload{},
		startedAt:  time.Now().UTC(),
		stopCh:     make(chan struct{}),
		health:     &http.Client{},
		rssReader:  opts.RSSReader,
		cgroups:    cgroups,
		backend:    opts.Backend,
		containers: containers,
		networks:   networks,
		startSlots: make(chan struct{}, opts.MaxParallelContainerStarts),
	}
	if opts.Backend == "nerdctl" && networks != nil {
		profile, err := prepareBrowserSeccomp(opts.StateDir)
		if err == nil {
			m.browserSeccomp = profile
		} else if !errors.Is(err, os.ErrNotExist) {
			m.logger.Warn("browser snapshots unavailable", "err", err)
		}
	}
	loaded, err := loadState(m.statePath)
	if err != nil {
		return nil, err
	}
	m.loaded = loaded
	m.loops.Add(2)
	go m.memoryLoop()
	go m.healthLoop()
	if opts.Backend == "nerdctl" {
		m.loops.Add(1)
		go m.containerLoop()
	}
	return m, nil
}

func withDefaults(opts Options) Options {
	if opts.NodeID == "" {
		opts.NodeID = "node"
	}
	if opts.CPUMillis <= 0 {
		opts.CPUMillis = 4000
	}
	if opts.MemoryMB <= 0 {
		opts.MemoryMB = 8192
	}
	if opts.MaxWorkloads <= 0 {
		opts.MaxWorkloads = 40
	}
	if opts.DefaultMemoryLimitMB <= 0 {
		opts.DefaultMemoryLimitMB = 64
	}
	if opts.HealthInterval <= 0 {
		opts.HealthInterval = 2 * time.Second
	}
	if opts.MemorySampleInterval <= 0 {
		opts.MemorySampleInterval = 2 * time.Second
	}
	if opts.StartupTimeout <= 0 {
		opts.StartupTimeout = 10 * time.Second
	}
	if opts.StopTimeout <= 0 {
		opts.StopTimeout = 5 * time.Second
	}
	if opts.RestartBackoff <= 0 {
		opts.RestartBackoff = 200 * time.Millisecond
	}
	if opts.Logger == nil {
		opts.Logger = slog.Default()
	}
	if opts.RSSReader == nil {
		opts.RSSReader = readRSSBytes
	}
	if opts.CgroupMode == "" {
		opts.CgroupMode = string(cgroup.ModeAuto)
	}
	if opts.CgroupRoot == "" {
		opts.CgroupRoot = cgroup.DefaultRoot
	}
	if opts.WorkloadCPUMillis <= 0 {
		opts.WorkloadCPUMillis = 100
	}
	if opts.WorkloadPidsMax <= 0 {
		opts.WorkloadPidsMax = 256
	}
	if opts.Backend == "" {
		opts.Backend = "exec"
	}
	if opts.ContainerBin == "" {
		opts.ContainerBin = "nerdctl"
	}
	if opts.ContainerPollInterval <= 0 {
		opts.ContainerPollInterval = time.Second
	}
	if opts.MaxParallelContainerStarts <= 0 {
		opts.MaxParallelContainerStarts = defaultMaxParallelContainerStarts
	}
	if opts.WorkspaceNetworkBase == "" {
		opts.WorkspaceNetworkBase = defaultWorkspaceNetworkBase
	}
	if opts.CNIConfDir == "" {
		opts.CNIConfDir = defaultCNIConfDir
	}
	if opts.CNIIPAMDir == "" {
		opts.CNIIPAMDir = defaultCNIIPAMDir
	}
	return opts
}

func validateOptions(opts Options) error {
	if opts.StateDir == "" {
		return errors.New("state dir is required")
	}
	switch opts.Backend {
	case "exec", "nerdctl":
	default:
		return fmt.Errorf("invalid runtime backend %q", opts.Backend)
	}
	if opts.DefaultMemoryLimitMB > opts.MemoryMB {
		return errors.New("default memory limit exceeds node memory")
	}
	return nil
}

// Restore reconciles persisted container stops and starts every workload whose
// desired state was running or sleeping. Legacy persisted browser snapshots are
// dropped and their exact managed containers are cleaned up instead of being
// restarted. Orphaned browser captures left by a daemon crash are removed (and
// their isolated network released) even when there is no persisted state at all.
// If browser ownership cannot be established from the container inventory,
// ordinary workloads are still restored but destructive network reconciliation
// is deferred for this pass.
// The count is workloads started.
func (m *Manager) Restore() (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	// Browser captures are deliberately absent from node-state.json, so a
	// daemon crash can leave a dead container and its isolated CNI allocation
	// behind with no persisted record at all. Scan for those orphans before the
	// empty-state return; otherwise they would survive every restart.
	retainedOrphans, orphanInventoryFailed := m.cleanupOrphanBrowserSnapshotsLocked()
	if len(m.loaded) == 0 {
		return 0, nil
	}
	// Disposable browser captures must never survive a node restart: their
	// authorization may already be stale and the opt-in seccomp profile may be
	// gone. Split them out before validation so an old browser record cannot
	// fail or replay the rest of the persisted workloads.
	loaded := make([]persistedWorkload, 0, len(m.loaded))
	legacyBrowser := make([]persistedWorkload, 0)
	for _, persisted := range m.loaded {
		persisted.Spec = m.normalizeSpec(persisted.Spec)
		if isBrowserSnapshotSpec(persisted.Spec) {
			legacyBrowser = append(legacyBrowser, persisted)
			continue
		}
		loaded = append(loaded, persisted)
	}
	containerNames := make(map[string]string)
	restorable := make([]persistedWorkload, 0, len(loaded))
	stalePrograms := make([]persistedWorkload, 0)
	for _, persisted := range loaded {
		if err := validateSpec(persisted.Spec, m.opts.ProgramAIEgress); err != nil {
			// A program workload whose single egress rule no longer matches the
			// node configuration is quarantined per workload. Treating it as a
			// node-wide validation failure would let one stale record block every
			// other workload after an operator changes PROGRAM_AIEgress. Only a
			// backend that can actually enforce the rule qualifies; anything else
			// stays fatal.
			if backendErr := m.validateBackendSpec(persisted.Spec); backendErr == nil &&
				programEgressStale(persisted.Spec, m.opts.ProgramAIEgress) {
				stalePrograms = append(stalePrograms, persisted)
				continue
			}
			return 0, fmt.Errorf("invalid persisted workload %q: %w", persisted.Spec.ID, err)
		}
		if err := m.validateBackendSpec(persisted.Spec); err != nil {
			return 0, fmt.Errorf("persisted workload %q is incompatible with backend %s: %w",
				persisted.Spec.ID, m.backend, err)
		}
		if persisted.Spec.Container != nil {
			name := containerName(persisted.Spec.ID)
			if previous, duplicate := containerNames[name]; duplicate {
				return 0, fmt.Errorf("%w: persisted workloads %q and %q share the container name %q", ErrConflict, previous, persisted.Spec.ID, name)
			}
			containerNames[name] = persisted.Spec.ID
		}
		restorable = append(restorable, persisted)
	}
	retainedStale := m.quarantineStaleProgramsLocked(stalePrograms)
	retainedLegacy, legacyInventoryFailed := m.cleanupLegacyBrowserSnapshotsLocked(legacyBrowser)
	for id := range retainedLegacy {
		retainedOrphans[id] = struct{}{}
	}
	restored := make([]*workload, 0, len(restorable))
	for _, persisted := range restorable {
		if _, exists := m.workloads[persisted.Spec.ID]; exists {
			continue
		}
		w := &workload{
			spec:      persisted.Spec,
			desired:   persisted.Desired,
			restarts:  persisted.Restarts,
			createdAt: persisted.CreatedAt,
			updatedAt: persisted.CreatedAt,
			recovered: true,
			status:    StatusStopped,
		}
		if w.spec.Container != nil && w.desired == DesiredStopped {
			w.status = StatusStopping
		}
		m.workloads[w.spec.ID] = w
		restored = append(restored, w)
	}
	if err := m.restoreProgramDataLocked(); err != nil {
		return 0, err
	}
	m.reconcileContainerStopsLocked()
	started := 0
	for _, w := range restored {
		if w.desired == DesiredStopped {
			continue
		}
		if err := m.spawnLocked(context.Background(), w, nil); err != nil {
			w.status = StatusCrashed
			w.lastError = "restore failed: " + err.Error()
			w.updatedAt = time.Now().UTC()
			m.logger.Error("restore workload", "id", w.spec.ID, "org_id", w.spec.OrgID, "err", err)
			continue
		}
		started++
		if w.desired == DesiredSleeping && w.inst != nil {
			if err := signalProcessGroup(w.pid, syscall.SIGSTOP); err == nil {
				w.status = StatusSleeping
				w.sleepSince = time.Now().UTC()
			}
		}
	}
	m.retainStaleProgramsLocked(stalePrograms, retainedStale)
	count := len(restorable)
	m.loaded = nil
	m.persistLocked()
	if m.networks != nil {
		if orphanInventoryFailed || legacyInventoryFailed {
			// The container inventory could not establish which browser captures
			// are still live. Generic reconciliation releases every allocation
			// outside the live set, so defer that destructive pass instead of
			// guessing ownership or retaining prefix matches. Ordinary workloads
			// above are already restored; stale allocations are pruned by a later
			// pass that has a complete inventory.
			m.logger.Warn("defer workspace network reconciliation after incomplete browser inventory",
				"orphan_inventory_failed", orphanInventoryFailed,
				"legacy_inventory_failed", legacyInventoryFailed)
		} else {
			live := make(map[string]struct{}, len(m.workloads)+len(retainedOrphans))
			for id := range m.workloads {
				live[id] = struct{}{}
			}
			// A verified managed browser orphan whose container could not be
			// confirmed gone still owns its exact isolated CNI allocation. Keep only
			// those verified identities live through reconciliation; an arbitrary
			// container name, prefix match, or unowned wildcard is never retained.
			for id := range retainedOrphans {
				live[id] = struct{}{}
			}
			if err := m.networks.Reconcile(context.Background(), live); err != nil {
				m.logger.Warn("reconcile workspace networks", "err", err)
			}
		}
	}
	m.logger.Info("restored workloads", "count", count, "started", started,
		"ignored_browser_snapshots", len(legacyBrowser), "quarantined_stale_programs", len(stalePrograms),
		"retained_stale_programs", len(retainedStale))
	return started, nil
}

// isBrowserSnapshotSpec reports whether a spec describes a disposable browser
// capture. Only the explicit BrowserSnapshot flag is authoritative: a regular
// workload that happens to reuse the browser app ID or identifier prefix must
// not be dropped from restore or persistence as if it were disposable.
func isBrowserSnapshotSpec(spec Spec) bool {
	return spec.Container != nil && spec.Container.BrowserSnapshot
}

// isManagedBrowserSnapshot requires every identity marker the control plane
// emits for a disposable capture, including the exact generated identifier
// (prefix plus canonical lowercase UUID). Cleanup must only act on this
// complete, tenant-scoped identity rather than on any browser-looking name.
func isManagedBrowserSnapshot(spec Spec) bool {
	return isBrowserSnapshotSpec(spec) &&
		spec.AppID == browserSnapshotAppID &&
		browserSnapshotIDPattern.MatchString(spec.ID) &&
		strings.TrimSpace(spec.OrgID) != ""
}

// canonicalBrowserSnapshotID maps a container name back to the exact generated
// browser workload identity. Only the name produced by containerName for a
// canonical qy-browser-<uuid> identifier is accepted, so same-prefix or
// truncated names can never become cleanup targets.
func canonicalBrowserSnapshotID(name string) (string, bool) {
	id := strings.TrimPrefix(name, "deos-")
	if id == name || !browserSnapshotIDPattern.MatchString(id) || containerName(id) != name {
		return "", false
	}
	return id, true
}

// cleanupOrphanBrowserSnapshotsLocked removes disposable browser captures that
// survived a node daemon crash. Browsers are excluded from persisted state, so
// without this scan a running or dead container (and its isolated network
// allocation) would leak forever whenever the ordinary state is empty.
//
// The scan is deliberately exact: the container name must be the canonical
// deos-qy-browser-<uuid> derived from a complete UUID, the inspected identity
// must match, and the reserved ownership label must carry that same canonical
// workload ID. Foreign names, same-prefix names, unlabeled containers, and
// ordinary account workloads are never touched. Network release is best-effort
// and happens only after the container is confirmed gone, independently of the
// normal restore path.
//
// The returned set contains only verified managed captures whose removal could
// not be confirmed. Callers must keep those exact identities live through the
// final network reconciliation so an unresolved orphan retains its allocation.
// The boolean reports an incomplete container inventory: either the initial
// listing failed or a canonical candidate could not be identified. Callers must
// then defer destructive network pruning for this pass, because a still-live
// capture may own an allocation that is absent from every observable identity.
func (m *Manager) cleanupOrphanBrowserSnapshotsLocked() (map[string]struct{}, bool) {
	retained := map[string]struct{}{}
	if m.containers == nil {
		return retained, false
	}
	// Never clean a container that a persisted ordinary workload is about to
	// reclaim, even if its name happens to look canonical.
	persisted := make(map[string]struct{}, len(m.loaded))
	for _, record := range m.loaded {
		if !isBrowserSnapshotSpec(record.Spec) {
			persisted[record.Spec.ID] = struct{}{}
		}
	}
	listCtx, cancel := context.WithTimeout(context.Background(), m.opts.StopTimeout+2*time.Second)
	states, err := m.containers.List(listCtx)
	cancel()
	if err != nil {
		m.logger.Warn("scan orphan browser snapshots", "err", err)
		return retained, true
	}
	identificationFailed := false
	for _, listed := range states {
		id, ok := canonicalBrowserSnapshotID(listed.Name)
		if !ok {
			continue
		}
		if _, live := m.workloads[id]; live {
			continue
		}
		if _, kept := persisted[id]; kept {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), m.opts.StopTimeout+2*time.Second)
		verified, cleaned, identifyFailed := m.cleanupOrphanBrowserSnapshotLocked(ctx, listed, id)
		cancel()
		if identifyFailed {
			identificationFailed = true
		}
		if !verified {
			continue
		}
		if !cleaned {
			// The matched container may still own its isolated network. Only the
			// verified canonical workload identity is retained; nothing is
			// inferred from the browser prefix.
			retained[id] = struct{}{}
			continue
		}
		if m.networks != nil {
			releaseCtx, releaseCancel := context.WithTimeout(context.Background(), m.opts.StopTimeout+2*time.Second)
			if err := m.networks.Release(releaseCtx, id); err != nil {
				m.logger.Warn("release orphan browser network", "id", id, "err", err)
			}
			releaseCancel()
		}
		m.logger.Info("cleaned up orphan browser snapshot", "id", id)
	}
	return retained, identificationFailed
}

// cleanupOrphanBrowserSnapshotLocked verifies and then removes one candidate.
// The first return value reports whether the listed and inspected containers
// are the same canonical, owned managed capture; the second reports whether its
// removal was confirmed. The third reports that the candidate could not be
// identified at all, which callers must treat as an incomplete inventory. A
// verified capture that cannot be removed is retained by the caller rather than
// having its network released underneath it.
func (m *Manager) cleanupOrphanBrowserSnapshotLocked(ctx context.Context, listed containerruntime.State, id string) (verified, cleaned, identificationFailed bool) {
	inspected, err := m.containers.Inspect(ctx, listed.Name)
	if err != nil {
		return false, false, true
	}
	// Confirm the listing and inspection describe the same canonical container.
	// `ps` may abbreviate the ID, so the listed value must be a prefix of the
	// full inspected ID. Stop and remove always use the full inspected ID so a
	// name reused between the two calls cannot redirect the cleanup.
	if inspected.Name != listed.Name || inspected.ID == "" || listed.ID == "" ||
		!strings.HasPrefix(inspected.ID, listed.ID) {
		return false, false, true
	}
	if inspected.Labels[containerruntime.BrowserSnapshotOwnerLabel] != id {
		return false, false, false
	}
	if err := m.containers.Stop(ctx, inspected.ID, m.opts.StopTimeout); err != nil {
		if removeErr := m.containers.Remove(ctx, inspected.ID); removeErr != nil {
			m.logger.Warn("remove orphan browser snapshot", "id", id, "container_id", inspected.ID,
				"stop_err", err, "remove_err", removeErr)
			return true, false, false
		}
	}
	remaining, err := m.containers.List(ctx)
	if err != nil {
		m.logger.Warn("confirm orphan browser snapshot removal", "id", id, "container_id", inspected.ID, "err", err)
		return true, false, true
	}
	if containerStillPresent(remaining, inspected) {
		m.logger.Warn("orphan browser snapshot is still present after removal", "id", id, "container_id", inspected.ID)
		return true, false, false
	}
	return true, true, false
}

// containerStillPresent reports whether a second container inventory still
// contains the identified container. The runtime may abbreviate IDs in `ps`
// output, so a short ID that is a prefix of the full inspected ID (in either
// direction) identifies the same container. Treating that as present prevents
// a false absence from releasing a still-live capture's isolated network.
func containerStillPresent(states []containerruntime.State, inspected containerruntime.State) bool {
	for _, current := range states {
		if current.Name == inspected.Name {
			return true
		}
		if inspected.ID == "" || current.ID == "" {
			continue
		}
		if strings.HasPrefix(inspected.ID, current.ID) || strings.HasPrefix(current.ID, inspected.ID) {
			return true
		}
	}
	return false
}

// cleanupLegacyBrowserSnapshotsLocked removes containers left behind by
// browser snapshot workloads that older releases persisted. These requests are
// short-lived and may no longer be authorized, so they are never restarted.
// Cleanup is best-effort and deliberately narrow: only the exact container name
// derived from a fully identified managed browser workload is stopped, never a
// prefix scan or a broad container inventory deletion.
//
// Verified managed records whose container could not be removed are returned so
// the final network reconciliation retains their existing allocation. A record
// whose container is confirmed absent after stop/remove has its exact
// allocation released immediately. The boolean reports an incomplete
// inventory: an exact owned container could not be inspected or its absence
// could not be confirmed after stop/remove. Callers must defer destructive
// network pruning for that pass, because the allocation may still belong to a
// live capture.
func (m *Manager) cleanupLegacyBrowserSnapshotsLocked(legacy []persistedWorkload) (map[string]struct{}, bool) {
	retained := map[string]struct{}{}
	if m.containers == nil || len(legacy) == 0 {
		return retained, false
	}
	identificationFailed := false
	ctx, cancel := context.WithTimeout(context.Background(), m.opts.StopTimeout+2*time.Second)
	defer cancel()
	for _, persisted := range legacy {
		spec := persisted.Spec
		if !isManagedBrowserSnapshot(spec) {
			continue
		}
		name := containerName(spec.ID)
		state, err := m.containers.Inspect(ctx, name)
		if err != nil {
			// The exact owned identity could not be observed, so a still-live
			// container may own the allocation. Defer generic pruning instead of
			// guessing from the name or ID prefix.
			m.logger.Warn("inspect legacy browser snapshot", "id", spec.ID, "err", err)
			identificationFailed = true
			continue
		}
		if state.Name != name || state.ID == "" {
			m.logger.Warn("identify legacy browser snapshot", "id", spec.ID,
				"container_name", state.Name, "container_id", state.ID)
			identificationFailed = true
			continue
		}
		if err := m.containers.Stop(ctx, name, m.opts.StopTimeout); err != nil {
			// A container left behind by a crashed node may only be removable by
			// force. Still narrow the fallback to the same exact managed name.
			if removeErr := m.containers.Remove(ctx, name); removeErr != nil {
				m.logger.Warn("clean up legacy browser snapshot", "id", spec.ID, "org_id", spec.OrgID,
					"stop_err", err, "remove_err", removeErr)
				retained[spec.ID] = struct{}{}
				continue
			}
		}
		// Release only after a second inventory confirms the exact container is
		// gone. An abbreviated ID in that inventory still identifies the same
		// container, so it cannot be mistaken for absence.
		remaining, err := m.containers.List(ctx)
		if err != nil {
			m.logger.Warn("confirm legacy browser snapshot removal", "id", spec.ID, "org_id", spec.OrgID, "err", err)
			retained[spec.ID] = struct{}{}
			identificationFailed = true
			continue
		}
		if containerStillPresent(remaining, state) {
			m.logger.Warn("legacy browser snapshot is still present after removal",
				"id", spec.ID, "org_id", spec.OrgID, "container_id", state.ID)
			retained[spec.ID] = struct{}{}
			continue
		}
		// The exact owned container is confirmed gone, so its allocation can be
		// released now. Doing it explicitly keeps the release tied to this
		// verified identity even when generic reconciliation is deferred.
		if m.networks != nil {
			releaseCtx, releaseCancel := context.WithTimeout(context.Background(), m.opts.StopTimeout+2*time.Second)
			if releaseErr := m.networks.Release(releaseCtx, spec.ID); releaseErr != nil {
				m.logger.Warn("release legacy browser network", "id", spec.ID, "org_id", spec.OrgID, "err", releaseErr)
			}
			releaseCancel()
		}
		m.logger.Info("cleaned up legacy browser snapshot", "id", spec.ID, "org_id", spec.OrgID)
	}
	return retained, identificationFailed
}

// quarantineStaleProgramsLocked removes the exact container and isolated network
// allocation of persisted isolated-program workloads whose egress no longer
// matches the node configuration. They are deliberately not restored: the old
// firewall chain must not keep an ACCEPT rule for a destination the node no
// longer authorises. The isolated network is released only after the container
// is confirmed gone. IDs whose removal could not be confirmed are returned so
// the caller can retain the record and its allocation for a later retry.
func (m *Manager) quarantineStaleProgramsLocked(stale []persistedWorkload) map[string]struct{} {
	retained := make(map[string]struct{})
	for _, persisted := range stale {
		spec := persisted.Spec
		m.logger.Warn("skip program workload with stale AI egress",
			"id", spec.ID, "org_id", spec.OrgID)
		if m.containers != nil {
			ctx, cancel := context.WithTimeout(context.Background(), m.opts.StopTimeout+2*time.Second)
			err := m.stopAndConfirmContainerLocked(ctx, containerName(spec.ID))
			cancel()
			if err != nil {
				// Tearing down the bridge or firewall while the container may still
				// be running would hide a live workload. Keep the record and its
				// allocation so a later Restore retries the cleanup.
				m.logger.Warn("quarantine stale program: container removal unconfirmed",
					"id", spec.ID, "org_id", spec.OrgID, "err", err)
				retained[spec.ID] = struct{}{}
				continue
			}
		}
		if m.networks != nil {
			ctx, cancel := context.WithTimeout(context.Background(), m.opts.StopTimeout+2*time.Second)
			if err := m.networks.Release(ctx, spec.ID); err != nil {
				m.logger.Warn("release stale program network", "id", spec.ID, "err", err)
				retained[spec.ID] = struct{}{}
			}
			cancel()
		}
	}
	return retained
}

// retainStaleProgramsLocked persists quarantined program records whose removal
// could not be confirmed as stopped workloads. Keeping them in manager state
// makes the final network reconciliation keep their isolated allocation and
// gives the next Restore another chance to retry the quarantine.
func (m *Manager) retainStaleProgramsLocked(stale []persistedWorkload, retained map[string]struct{}) {
	for _, persisted := range stale {
		if _, ok := retained[persisted.Spec.ID]; !ok {
			continue
		}
		if _, exists := m.workloads[persisted.Spec.ID]; exists {
			continue
		}
		m.workloads[persisted.Spec.ID] = &workload{
			spec:      persisted.Spec,
			desired:   DesiredStopped,
			status:    StatusStopped,
			createdAt: persisted.CreatedAt,
			updatedAt: persisted.CreatedAt,
			recovered: true,
		}
	}
}

// Create registers and starts a workload.
func (m *Manager) Create(spec Spec) (View, error) {
	return m.CreateContext(context.Background(), spec)
}

// CreateContext rejects an expired published program activation after waiting
// for the manager lock, before it can replace a newer live writer.
func (m *Manager) CreateContext(ctx context.Context, spec Spec) (View, error) {
	spec = m.normalizeSpec(spec)
	if err := validateCreateSpec(spec, m.opts.ProgramAIEgress); err != nil {
		return View{}, err
	}
	if err := m.validateBackendSpec(spec); err != nil {
		return View{}, err
	}
	if spec.MemoryLimitMB > m.opts.MemoryMB {
		return View{}, fmt.Errorf("%w: memoryLimitMb exceeds node memory", ErrInvalid)
	}
	if spec.CPUQuotaMillis > m.opts.CPUMillis {
		return View{}, fmt.Errorf("%w: cpuQuotaMillis exceeds node cpu", ErrInvalid)
	}

	var trace *workspaceStartTrace
	if m.opts.WorkspaceStartTrace && traceableWorkspaceStart(spec) {
		trace = newWorkspaceStartTrace()
		trace.armed = true
		// Registered before the unlock defer so the trace is emitted after the
		// manager lock is released.
		defer trace.emit(m.logger)
	}

	m.mu.Lock()
	trace.recordLockAcquired()
	defer m.mu.Unlock()
	if spec.Container != nil && spec.Container.BrowserSnapshot && ctx.Err() != nil {
		return View{}, fmt.Errorf("%w: browser snapshot canceled", ErrConflict)
	}
	if programDataSource(spec) != "" && ctx.Err() != nil {
		return View{}, fmt.Errorf("%w: program activation canceled", ErrConflict)
	}
	if m.shutdown {
		return View{}, ErrShutdown
	}
	if _, exists := m.workloads[spec.ID]; exists {
		return View{}, fmt.Errorf("%w: workload %s already exists", ErrConflict, spec.ID)
	}
	if spec.Container != nil {
		name := containerName(spec.ID)
		for _, w := range m.workloads {
			if w.spec.Container != nil && containerName(w.spec.ID) == name {
				return View{}, fmt.Errorf("%w: container name %q already in use", ErrConflict, name)
			}
		}
	}
	if err := m.checkCapacityLocked(spec); err != nil {
		return View{}, err
	}
	now := time.Now().UTC()
	w := &workload{
		spec:      spec,
		status:    StatusStarting,
		desired:   DesiredRunning,
		createdAt: now,
		updatedAt: now,
	}
	m.workloads[spec.ID] = w
	if m.canStartContainerInParallel(w) {
		return m.createContainerInParallelLocked(spec, w, trace)
	}
	if err := m.spawnLocked(ctx, w, trace); err != nil {
		delete(m.workloads, spec.ID)
		if programDataSource(spec) != "" {
			_ = m.persistLocked()
		}
		return View{}, fmt.Errorf("%w: start workload: %v", ErrInvalid, err)
	}
	m.persistLocked()
	m.logger.Info("workload started", "id", spec.ID, "org_id", spec.OrgID, "app_id", spec.AppID, "pid", w.pid)
	return m.viewLocked(w), nil
}

// createContainerInParallelLocked commits an ordinary container Create while
// releasing m.mu across the blocking backend start. The caller holds m.mu and
// the reservation (workload record, capacity and container-name ownership) is
// already recorded. The lock is held again when this returns.
func (m *Manager) createContainerInParallelLocked(spec Spec, w *workload, trace *workspaceStartTrace) (View, error) {
	done := make(chan struct{})
	w.launch = &launchState{done: done}
	m.mu.Unlock()
	err := m.launchContainer(w, trace)
	m.mu.Lock()
	w.launch = nil
	if err != nil {
		// Remove the reservation under the same lock that clears the launch
		// marker so a concurrent Stop that just woke up observes "not found"
		// rather than reporting a failed create as stopped.
		delete(m.workloads, spec.ID)
		_ = m.persistLocked()
		close(done)
		return View{}, fmt.Errorf("%w: start workload: %v", ErrInvalid, err)
	}
	m.persistLocked()
	view := m.viewLocked(w)
	close(done)
	m.logger.Info("workload started", "id", spec.ID, "org_id", spec.OrgID, "app_id", spec.AppID, "pid", w.pid)
	return view, nil
}

// Start resumes a stopped, exited, crashed or oom workload.
func (m *Manager) Start(id, orgID string) (View, error) {
	return m.StartContext(context.Background(), id, orgID)
}

// StartContext applies the same request deadline when resuming a published
// version already known to the node.
func (m *Manager) StartContext(ctx context.Context, id, orgID string) (View, error) {
	var trace *workspaceStartTrace
	if m.opts.WorkspaceStartTrace {
		trace = newWorkspaceStartTrace()
		// Registered before the unlock defer so the trace is emitted after the
		// manager lock is released. It stays unarmed for operations that do not
		// launch an ordinary workspace container.
		defer trace.emit(m.logger)
	}
	m.mu.Lock()
	trace.recordLockAcquired()
	defer m.mu.Unlock()
	w, err := m.lookupLocked(id, orgID)
	if err != nil {
		return View{}, err
	}
	// A retained quarantined program record keeps its old NetworkPolicy. Starting
	// it without re-validating would recreate the container with an egress rule
	// the node no longer approves, so the current configuration is enforced here
	// before any container or network work.
	if err := validateSpec(w.spec, m.opts.ProgramAIEgress); err != nil {
		return View{}, err
	}
	if programDataSource(w.spec) != "" && ctx.Err() != nil {
		return View{}, fmt.Errorf("%w: program activation canceled", ErrConflict)
	}
	switch w.status {
	case StatusRunning, StatusStarting:
		return View{}, fmt.Errorf("%w: workload is already running", ErrConflict)
	case StatusStopping:
		return View{}, fmt.Errorf("%w: workload is stopping", ErrConflict)
	case StatusSleeping:
		return m.wakeLocked(w)
	}
	if trace != nil && traceableWorkspaceStart(w.spec) {
		trace.armed = true
	}
	if m.shutdown {
		return View{}, ErrShutdown
	}
	if err := m.checkCapacityLocked(w.spec); err != nil {
		return View{}, err
	}
	previousDesired := w.desired
	w.desired = DesiredRunning
	w.restarts = 0
	w.oomKilling = false
	w.healthFailures = 0
	w.lastExitCode = nil
	if m.canStartContainerInParallel(w) {
		return m.startContainerInParallelLocked(w, trace)
	}
	if err := m.spawnLocked(ctx, w, trace); err != nil {
		if programDataSource(w.spec) != "" {
			w.desired = previousDesired
		}
		m.persistLocked()
		return View{}, fmt.Errorf("%w: start workload: %v", ErrInvalid, err)
	}
	m.persistLocked()
	return m.viewLocked(w), nil
}

// startContainerInParallelLocked resumes an ordinary container while releasing
// m.mu across the blocking backend start. The caller holds m.mu and the desired
// state change is already recorded. The lock is held again when this returns.
func (m *Manager) startContainerInParallelLocked(w *workload, trace *workspaceStartTrace) (View, error) {
	done := make(chan struct{})
	w.status = StatusStarting
	w.launch = &launchState{done: done}
	m.mu.Unlock()
	err := m.launchContainer(w, trace)
	m.mu.Lock()
	w.launch = nil
	if err != nil {
		// Preparation can fail before the backend is reached (for example a
		// missing network manager). Record a terminal state instead of leaving
		// the resume stuck in "starting"; commit already sets crashed errors.
		if w.status == StatusStarting {
			w.status = StatusCrashed
			w.lastError = err.Error()
			w.updatedAt = time.Now().UTC()
		}
		m.persistLocked()
		close(done)
		return View{}, fmt.Errorf("%w: start workload: %v", ErrInvalid, err)
	}
	m.persistLocked()
	view := m.viewLocked(w)
	close(done)
	return view, nil
}

// Stop terminates a workload and keeps its record in stopped state.
func (m *Manager) Stop(id, orgID string) (View, error) {
	m.mu.Lock()
	w, err := m.lookupLocked(id, orgID)
	if err != nil {
		m.mu.Unlock()
		return View{}, err
	}
	if w = m.awaitLaunchLocked(w); w == nil {
		m.mu.Unlock()
		return View{}, ErrNotFound
	}
	if w.spec.Container != nil {
		defer m.mu.Unlock()
		return m.stopContainerLocked(w)
	}
	w.desired = DesiredStopped
	inst := w.inst
	if inst == nil {
		w.status = StatusStopped
		w.pid = 0
		w.ready = false
		w.updatedAt = time.Now().UTC()
		m.persistLocked()
		view := m.viewLocked(w)
		m.mu.Unlock()
		return view, nil
	}
	w.status = StatusStopping
	w.updatedAt = time.Now().UTC()
	pid := w.pid
	wasSleeping := w.sleepSince != time.Time{}
	m.persistLocked()
	m.mu.Unlock()

	if wasSleeping {
		_ = signalProcessGroup(pid, syscall.SIGCONT)
	}
	_ = signalProcessGroup(pid, syscall.SIGTERM)
	select {
	case <-inst.done:
	case <-time.After(m.opts.StopTimeout):
		_ = signalProcessGroup(pid, syscall.SIGKILL)
		select {
		case <-inst.done:
		case <-time.After(killWait):
		}
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	return m.viewLocked(w), nil
}

// Sleep freezes a running workload with SIGSTOP or container pause.
func (m *Manager) Sleep(id, orgID string) (View, error) {
	m.mu.Lock()
	w, err := m.lookupLocked(id, orgID)
	if err != nil {
		m.mu.Unlock()
		return View{}, err
	}
	if w = m.awaitLaunchLocked(w); w == nil {
		m.mu.Unlock()
		return View{}, ErrNotFound
	}
	if w.status == StatusSleeping {
		view := m.viewLocked(w)
		m.mu.Unlock()
		return view, nil
	}
	if w.status != StatusRunning {
		m.mu.Unlock()
		return View{}, fmt.Errorf("%w: only running workloads can sleep", ErrConflict)
	}
	if w.container != nil {
		defer m.mu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := m.containers.Pause(ctx, w.container.name); err != nil {
			return View{}, fmt.Errorf("pause container: %w", err)
		}
		w.desired = DesiredSleeping
		w.status = StatusSleeping
		w.sleepSince = time.Now().UTC()
		w.updatedAt = w.sleepSince
		m.persistLocked()
		return m.viewLocked(w), nil
	}
	if w.inst == nil {
		m.mu.Unlock()
		return View{}, fmt.Errorf("%w: only running workloads can sleep", ErrConflict)
	}
	defer m.mu.Unlock()
	if err := signalProcessGroup(w.pid, syscall.SIGSTOP); err != nil {
		return View{}, fmt.Errorf("freeze workload: %w", err)
	}
	w.desired = DesiredSleeping
	w.status = StatusSleeping
	w.sleepSince = time.Now().UTC()
	w.updatedAt = w.sleepSince
	m.persistLocked()
	return m.viewLocked(w), nil
}

// Wake resumes a sleeping workload with SIGCONT or container unpause.
func (m *Manager) Wake(id, orgID string) (View, error) {
	m.mu.Lock()
	w, err := m.lookupLocked(id, orgID)
	if err != nil {
		m.mu.Unlock()
		return View{}, err
	}
	if w = m.awaitLaunchLocked(w); w == nil {
		m.mu.Unlock()
		return View{}, ErrNotFound
	}
	if w.status == StatusRunning {
		view := m.viewLocked(w)
		m.mu.Unlock()
		return view, nil
	}
	if w.status != StatusSleeping {
		m.mu.Unlock()
		return View{}, fmt.Errorf("%w: only sleeping workloads can wake", ErrConflict)
	}
	if w.container != nil {
		defer m.mu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := m.containers.Unpause(ctx, w.container.name); err != nil {
			return View{}, fmt.Errorf("unpause container: %w", err)
		}
		w.desired = DesiredRunning
		w.status = StatusRunning
		w.sleepSince = time.Time{}
		w.healthFailures = 0
		w.updatedAt = time.Now().UTC()
		m.persistLocked()
		return m.viewLocked(w), nil
	}
	if w.inst == nil {
		m.mu.Unlock()
		return View{}, fmt.Errorf("%w: only sleeping workloads can wake", ErrConflict)
	}
	defer m.mu.Unlock()
	return m.wakeLocked(w)
}

func (m *Manager) wakeLocked(w *workload) (View, error) {
	if err := signalProcessGroup(w.pid, syscall.SIGCONT); err != nil {
		return View{}, fmt.Errorf("resume workload: %w", err)
	}
	w.desired = DesiredRunning
	w.status = StatusRunning
	w.sleepSince = time.Time{}
	w.healthFailures = 0
	w.updatedAt = time.Now().UTC()
	m.persistLocked()
	return m.viewLocked(w), nil
}

// Delete stops the workload and removes its record. Persisted state no longer
// contains it, so a node restart will not bring it back.
func (m *Manager) Delete(id, orgID string) error {
	m.mu.Lock()
	w, err := m.lookupLocked(id, orgID)
	if err != nil {
		m.mu.Unlock()
		return err
	}
	if w = m.awaitLaunchLocked(w); w == nil {
		m.mu.Unlock()
		return ErrNotFound
	}
	if w.spec.Container != nil {
		defer m.mu.Unlock()
		if _, err := m.stopContainerLocked(w); err != nil {
			return err
		}
		return m.deleteLocked(id, orgID)
	}
	m.mu.Unlock()
	if _, err := m.Stop(id, orgID); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.deleteLocked(id, orgID)
}

func (m *Manager) deleteLocked(id, orgID string) error {
	if _, exists := m.workloads[id]; !exists {
		return ErrNotFound
	}
	delete(m.workloads, id)
	m.persistLocked()
	if m.networks != nil {
		if err := m.networks.Release(context.Background(), id); err != nil {
			m.logger.Warn("release workspace network", "id", id, "err", err)
		}
	}
	m.logger.Info("workload deleted", "id", id, "org_id", orgID)
	return nil
}

func (m *Manager) Get(id, orgID string) (View, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	w, err := m.lookupLocked(id, orgID)
	if err != nil {
		return View{}, err
	}
	return m.viewLocked(w), nil
}

// ResolveContainer returns the live state of a running container workload,
// including the address the node can reach it on. It is only used by the
// node-internal web entry proxy; callers must already be authorised by the
// control plane. The generation guard prevents a proxy request from following a
// container that was replaced while the request was in flight.
func (m *Manager) ResolveContainer(ctx context.Context, id, orgID string) (containerruntime.State, error) {
	m.mu.Lock()
	w, err := m.lookupLocked(id, orgID)
	if err != nil {
		m.mu.Unlock()
		return containerruntime.State{}, err
	}
	if w = m.awaitLaunchLocked(w); w == nil {
		m.mu.Unlock()
		return containerruntime.State{}, ErrNotFound
	}
	if w.container == nil {
		m.mu.Unlock()
		return containerruntime.State{}, fmt.Errorf("%w: workload is not a container", ErrConflict)
	}
	if w.status != StatusRunning && w.status != StatusStarting {
		m.mu.Unlock()
		return containerruntime.State{}, fmt.Errorf("%w: workload is %s", ErrConflict, w.status)
	}
	name := w.container.name
	gen := w.gen
	m.mu.Unlock()

	if m.containers == nil {
		return containerruntime.State{}, fmt.Errorf("%w: container runtime is not configured", ErrInvalid)
	}
	state, err := m.containers.Inspect(ctx, name)
	if err != nil {
		return containerruntime.State{}, fmt.Errorf("%w: inspect container: %v", ErrNotFound, err)
	}

	m.mu.Lock()
	current := m.workloads[id]
	changed := current != w || w.gen != gen || (w.status != StatusRunning && w.status != StatusStarting)
	m.mu.Unlock()
	if changed {
		return containerruntime.State{}, fmt.Errorf("%w: workload changed", ErrConflict)
	}
	if !state.Running || state.Paused {
		return containerruntime.State{}, fmt.Errorf("%w: container is not running", ErrConflict)
	}
	if strings.TrimSpace(state.Address) == "" {
		return containerruntime.State{}, fmt.Errorf("%w: container has no network address", ErrConflict)
	}
	// The proxy must only dial a normal container address. Loopback, link-local
	// and unspecified addresses would mean the workload escaped its bridge.
	ip := net.ParseIP(strings.TrimSpace(state.Address))
	loopback := ip != nil && ip.IsLoopback()
	if ip == nil || ip.IsUnspecified() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		(loopback && !m.opts.AllowLoopbackTargets) {
		return containerruntime.State{}, fmt.Errorf("%w: container address is not routable", ErrConflict)
	}
	return state, nil
}

// List returns the workloads owned by orgID. An empty tenant is rejected so a
// caller can never enumerate every tenant's workloads.
func (m *Manager) List(orgID string) ([]View, error) {
	orgID = strings.TrimSpace(orgID)
	if orgID == "" {
		return nil, fmt.Errorf("%w: orgId is required", ErrInvalid)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	items := make([]View, 0, len(m.workloads))
	for _, w := range m.workloads {
		if w.spec.OrgID != orgID {
			continue
		}
		items = append(items, m.viewLocked(w))
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].CreatedAt.Equal(items[j].CreatedAt) {
			return items[i].Spec.ID < items[j].Spec.ID
		}
		return items[i].CreatedAt.Before(items[j].CreatedAt)
	})
	return items, nil
}

func (m *Manager) NodeInfo() NodeInfo {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.nodeInfoLocked()
}

func (m *Manager) Metrics() Metrics {
	m.mu.Lock()
	defer m.mu.Unlock()
	metrics := Metrics{
		Node:      m.nodeInfoLocked(),
		ColdStart: m.coldStartStatsLocked(),
		Workloads: make([]WorkloadMetric, 0, len(m.workloads)),
	}
	for _, w := range m.workloads {
		metrics.Workloads = append(metrics.Workloads, WorkloadMetric{
			ID:          w.spec.ID,
			OrgID:       w.spec.OrgID,
			AppID:       w.spec.AppID,
			Status:      w.status,
			PID:         w.pid,
			Restarts:    w.restarts,
			RSSBytes:    w.rssBytes,
			ColdStartMs: w.coldStartMs,
			Ready:       w.ready,
		})
	}
	sort.Slice(metrics.Workloads, func(i, j int) bool { return metrics.Workloads[i].ID < metrics.Workloads[j].ID })
	return metrics
}

// Shutdown stops background loops and terminates local processes while keeping
// each workload's desired state so the next start can restore it.
func (m *Manager) Shutdown(ctx context.Context) error {
	m.stopOnce.Do(func() { close(m.stopCh) })
	m.loops.Wait()

	m.mu.Lock()
	m.shutdown = true
	// In-flight ordinary container starts run without m.mu. Wait for them to
	// commit or roll back before taking the container inventory that Shutdown
	// stops; otherwise a start racing this call could create a container after
	// the stop pass and leak it past process exit. No new launch can register
	// after shutdown is set, because both reservation paths check it under m.mu.
	launching := make([]<-chan struct{}, 0)
	for _, w := range m.workloads {
		if w.launch != nil {
			launching = append(launching, w.launch.done)
		}
	}
	m.mu.Unlock()
	for _, done := range launching {
		<-done
	}

	m.mu.Lock()
	active := make([]*workload, 0, len(m.workloads))
	sleeping := map[*workload]bool{}
	containerNames := []string{}
	for _, w := range m.workloads {
		if w.spec.Container != nil {
			containerNames = append(containerNames, containerName(w.spec.ID))
		}
		if w.inst != nil {
			sleeping[w] = w.status == StatusSleeping
			w.status = StatusStopping
			w.updatedAt = time.Now().UTC()
			active = append(active, w)
		}
		if w.container != nil {
			w.status = StatusStopping
			w.updatedAt = time.Now().UTC()
		}
	}
	m.persistLocked()
	m.mu.Unlock()

	for _, name := range containerNames {
		stopCtx, cancel := context.WithTimeout(ctx, m.opts.StopTimeout+2*time.Second)
		if err := m.containers.Stop(stopCtx, name, m.opts.StopTimeout); err != nil {
			m.logger.Warn("stop container", "name", name, "err", err)
		}
		cancel()
	}

	for _, w := range active {
		m.mu.Lock()
		pid := w.pid
		inst := w.inst
		m.mu.Unlock()
		if inst == nil {
			continue
		}
		if sleeping[w] {
			_ = signalProcessGroup(pid, syscall.SIGCONT)
		}
		_ = signalProcessGroup(pid, syscall.SIGTERM)
	}

	deadline := time.Now().Add(m.opts.StopTimeout)
	if ctxDeadline, ok := ctx.Deadline(); ok && ctxDeadline.Before(deadline) {
		deadline = ctxDeadline
	}
	for _, w := range active {
		m.mu.Lock()
		inst := w.inst
		m.mu.Unlock()
		if inst == nil {
			continue
		}
		remaining := time.Until(deadline)
		if remaining <= 0 {
			break
		}
		select {
		case <-inst.done:
		case <-time.After(remaining):
		}
	}

	m.mu.Lock()
	for _, w := range active {
		if w.inst != nil && w.pid > 0 {
			_ = signalProcessGroup(w.pid, syscall.SIGKILL)
		}
	}
	m.mu.Unlock()
	for _, w := range active {
		m.mu.Lock()
		inst := w.inst
		m.mu.Unlock()
		if inst == nil {
			continue
		}
		select {
		case <-inst.done:
		case <-time.After(killWait):
		}
	}

	m.mu.Lock()
	for _, w := range m.workloads {
		if w.inst == nil && w.status == StatusStopping {
			w.status = StatusStopped
			w.pid = 0
			w.ready = false
			w.container = nil
			w.updatedAt = time.Now().UTC()
		}
	}
	m.persistLocked()
	m.mu.Unlock()
	m.procs.Wait()
	m.logger.Info("node agent stopped")
	return nil
}

func (m *Manager) spawnLocked(ctx context.Context, w *workload, trace *workspaceStartTrace) error {
	if w.spec.Container != nil {
		return m.spawnContainerLocked(ctx, w, trace)
	}
	cmd := buildCommand(w.spec)
	start := time.Now()
	if err := cmd.Start(); err != nil {
		w.status = StatusCrashed
		w.lastError = "start failed: " + err.Error()
		w.updatedAt = time.Now().UTC()
		return err
	}
	cgHandle, cgOOMBase, err := m.attachCgroupLocked(w, cmd.Process.Pid)
	if err != nil {
		_ = signalProcessGroup(cmd.Process.Pid, syscall.SIGKILL)
		_ = cmd.Wait()
		w.status = StatusCrashed
		w.lastError = "cgroup limits: " + err.Error()
		w.updatedAt = time.Now().UTC()
		return err
	}
	inst := &instance{cmd: cmd, done: make(chan struct{})}
	w.gen++
	w.inst = inst
	w.container = nil
	w.pid = cmd.Process.Pid
	w.status = StatusRunning
	w.ready = false
	w.readyAt = time.Time{}
	w.sleepSince = time.Time{}
	w.healthFailures = 0
	w.oomKilling = false
	w.rssBytes = 0
	w.lastError = ""
	w.startedAt = start.UTC()
	w.updatedAt = start.UTC()
	w.cg = cgHandle
	w.cgOOMBase = cgOOMBase
	m.procs.Add(1)
	go m.wait(w, inst)
	if w.spec.HealthCheck != nil && w.spec.HealthCheck.Type == "http" {
		m.procs.Add(1)
		go m.awaitReady(w, w.gen)
	} else {
		w.ready = true
		w.readyAt = start.UTC()
		w.coldStartMs = float64(time.Since(start).Microseconds()) / 1000
		m.recordColdStartLocked(w.coldStartMs)
	}
	return nil
}

// canStartContainerInParallel reports whether an ordinary container start may
// run while the manager mutex is released. Program single-writer activations and
// disposable browser captures stay on the serialized path: they inspect or
// mutate global backend inventory and must keep their existing ordering.
func (m *Manager) canStartContainerInParallel(w *workload) bool {
	if m.backend != "nerdctl" || w.spec.Container == nil {
		return false
	}
	if w.spec.Container.BrowserSnapshot || w.spec.Container.SecurityProfile != "" {
		return false
	}
	// Program activation identifiers are reserved for the single-writer path.
	// Keep even a malformed record that skipped the profile validation out of
	// the parallel path so program inventory scans cannot race its start.
	return !strings.HasPrefix(w.spec.ID, "qy-app-")
}

// launchContainer performs the blocking part of an ordinary container start
// without holding m.mu around the backend call. It takes the bounded start slot,
// prepares backend-visible resources under the lock, releases the lock for the
// nerdctl run/inspect, and commits or rolls back under the lock. The caller must
// have registered w.launch and must hold no lock when calling it.
func (m *Manager) launchContainer(w *workload, trace *workspaceStartTrace) error {
	// Measure from before queuing for a start slot so reported cold starts and
	// startedAt include bounded-parallelism wait instead of hiding it.
	startedAt := time.Now()
	m.startSlots <- struct{}{}
	defer func() { <-m.startSlots }()

	ctx := context.Background()
	m.mu.Lock()
	start, err := m.prepareContainerStartLocked(ctx, w, trace)
	if err != nil {
		m.mu.Unlock()
		return err
	}
	m.mu.Unlock()

	startBegan := time.Now()
	state, startErr := m.containers.Start(ctx, start.spec)
	trace.recordContainerStart(time.Since(startBegan))
	if startErr != nil {
		trace.setOutcome(workspaceStartOutcomeStartFailed)
		// A failed CLI run can still leave a Created container behind. The name
		// is reserved for this workload, so best-effort removal can only target
		// this attempt. Do it without m.mu so the cleanup timeout cannot stall
		// unrelated lifecycle operations.
		m.cleanupFailedContainerStart(start.spec.Name)
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	return m.commitContainerStartLocked(w, start, state, startedAt, startErr, trace)
}

// cleanupFailedContainerStart removes the exact name reserved by a failed
// container start. Missing containers are ignored by the backend adapter.
func (m *Manager) cleanupFailedContainerStart(name string) {
	if m.containers == nil || name == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), m.opts.StopTimeout+2*time.Second)
	defer cancel()
	if err := m.containers.Stop(ctx, name, m.opts.StopTimeout); err != nil {
		m.logger.Warn("clean up container after failed start", "name", name, "err", err)
	}
}

// awaitLaunchLocked waits for an in-flight ordinary container start without
// holding m.mu. It returns the workload re-read under the lock, or nil when the
// record disappeared because the start failed and its Create rolled back.
func (m *Manager) awaitLaunchLocked(w *workload) *workload {
	for w != nil && w.launch != nil {
		done := w.launch.done
		m.mu.Unlock()
		<-done
		m.mu.Lock()
		current := m.workloads[w.spec.ID]
		if current != w {
			return nil
		}
	}
	return w
}

func (m *Manager) spawnContainerLocked(requestCtx context.Context, w *workload, trace *workspaceStartTrace) error {
	if m.containers == nil || w.spec.Container == nil {
		return fmt.Errorf("%w: container runtime is not configured", ErrInvalid)
	}
	ctx := context.Background()
	if source := programDataSource(w.spec); source != "" {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(requestCtx, 25*time.Second)
		defer cancel()
		if err := m.prepareProgramDataLocked(ctx, w, source); err != nil {
			w.status = StatusCrashed
			w.lastError = err.Error()
			w.updatedAt = time.Now().UTC()
			return err
		}
	}
	start, err := m.prepareContainerStartLocked(ctx, w, trace)
	if err != nil {
		return err
	}
	startedAt := time.Now()
	state, startErr := m.containers.Start(ctx, start.spec)
	trace.recordContainerStart(time.Since(startedAt))
	if startErr != nil {
		trace.setOutcome(workspaceStartOutcomeStartFailed)
		m.cleanupFailedContainerStart(start.spec.Name)
	}
	return m.commitContainerStartLocked(w, start, state, startedAt, startErr, trace)
}

type containerStart struct {
	spec           containerruntime.Spec
	networkCreated bool
}

// prepareContainerStartLocked reserves the backend-visible resources for one
// container start. It requires m.mu, so network allocation and the single-writer
// program ordering stay serialized exactly as before.
func (m *Manager) prepareContainerStartLocked(ctx context.Context, w *workload, trace *workspaceStartTrace) (containerStart, error) {
	if m.containers == nil || w.spec.Container == nil {
		return containerStart{}, fmt.Errorf("%w: container runtime is not configured", ErrInvalid)
	}
	name := containerName(w.spec.ID)
	network := w.spec.Container.Network
	browserSeccomp := ""
	browserOwnerID := ""
	if w.spec.Container.BrowserSnapshot {
		if m.browserSeccomp == "" {
			return containerStart{}, fmt.Errorf("%w: hardened browser is unavailable", ErrInvalid)
		}
		browserSeccomp = m.browserSeccomp
		// The ownership label is reserved for an exactly canonical, validated
		// disposable capture. User-provided spec labels are never forwarded.
		if isManagedBrowserSnapshot(w.spec) {
			browserOwnerID = w.spec.ID
		}
	}
	networkCreated := false
	if policy := w.spec.Container.NetworkPolicy; policy != nil && policy.Mode == "isolated" {
		if m.networks == nil {
			return containerStart{}, fmt.Errorf("%w: an isolated network policy requires a network manager", ErrInvalid)
		}
		cniStart := time.Now()
		allocation, created, ensureErr := m.networks.Ensure(ctx, w.spec.ID, *policy)
		trace.recordCNIEnsure(time.Since(cniStart))
		if ensureErr != nil {
			trace.setOutcome(workspaceStartOutcomeCNIFailed)
			w.status = StatusCrashed
			w.lastError = "workspace network setup failed: " + ensureErr.Error()
			w.updatedAt = time.Now().UTC()
			return containerStart{}, ensureErr
		}
		network = allocation.Network
		networkCreated = created
	}
	return containerStart{
		spec: containerruntime.Spec{
			Name:           name,
			Image:          w.spec.Container.Image,
			Args:           append([]string(nil), w.spec.Command...),
			Env:            w.spec.Env,
			Network:        network,
			ReadOnlyRootfs: w.spec.Container.ReadOnlyRootfs,
			Hardened:       w.spec.Container.SecurityProfile == isolatedProgramProfile || w.spec.Container.BrowserSnapshot,
			BrowserSeccomp: browserSeccomp,
			BrowserOwnerID: browserOwnerID,
			Tmpfs:          append([]string(nil), w.spec.Container.Tmpfs...),
			Mounts:         containerMounts(w.spec.Container.Mounts),
			User:           w.spec.Container.User,
			MemoryMB:       w.spec.MemoryLimitMB,
			CPUMillis:      w.spec.CPUQuotaMillis,
			PidsMax:        m.opts.WorkloadPidsMax,
		},
		networkCreated: networkCreated,
	}, nil
}

// commitContainerStartLocked applies the result of a backend start. It requires
// m.mu so the workload transition and any network rollback are atomic with the
// reservation.
func (m *Manager) commitContainerStartLocked(w *workload, start containerStart, state containerruntime.State, startedAt time.Time, err error, trace *workspaceStartTrace) error {
	if err != nil {
		if start.networkCreated && m.networks != nil {
			if releaseErr := m.networks.Release(context.Background(), w.spec.ID); releaseErr != nil {
				m.logger.Warn("release workspace network after start failure", "id", w.spec.ID, "err", releaseErr)
			}
		}
		w.status = StatusCrashed
		w.lastError = "container start failed: " + err.Error()
		w.updatedAt = time.Now().UTC()
		return err
	}
	w.gen++
	w.inst = nil
	w.cg = nil
	w.cgOOMBase = 0
	w.container = &containerHandle{name: start.spec.Name, id: state.ID, pid: state.PID}
	w.pid = state.PID
	w.status = StatusRunning
	w.ready = false
	w.readyAt = time.Time{}
	w.sleepSince = time.Time{}
	w.healthFailures = 0
	w.oomKilling = false
	w.rssBytes = 0
	w.lastError = ""
	w.startedAt = startedAt.UTC()
	w.updatedAt = startedAt.UTC()
	if w.spec.HealthCheck != nil && w.spec.HealthCheck.Type == "http" {
		m.procs.Add(1)
		go m.awaitReady(w, w.gen)
	} else {
		w.ready = true
		w.readyAt = startedAt.UTC()
		w.coldStartMs = float64(time.Since(startedAt).Microseconds()) / 1000
		m.recordColdStartLocked(w.coldStartMs)
	}
	trace.setOutcome(workspaceStartOutcomeStarted)
	return nil
}

func containerMounts(mounts []ContainerMount) []containerruntime.Mount {
	result := make([]containerruntime.Mount, 0, len(mounts))
	for _, mount := range mounts {
		result = append(result, containerruntime.Mount{
			Source:   mount.Source,
			Target:   mount.Target,
			ReadOnly: mount.ReadOnly,
		})
	}
	return result
}

func containerName(id string) string {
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
	if len(cleaned) > 50 {
		cleaned = cleaned[:50]
	}
	return "deos-" + cleaned
}

func (m *Manager) wait(w *workload, inst *instance) {
	defer m.procs.Done()
	err := inst.cmd.Wait()
	m.handleExit(w, inst, err)
	close(inst.done)
}

// attachCgroupLocked applies hard limits immediately after the process starts.
// In auto mode failures fall back to RSS sampling; in enforce mode they abort
// the start.
func (m *Manager) attachCgroupLocked(w *workload, pid int) (*cgroup.Handle, int64, error) {
	if m.cgroups == nil || !m.cgroups.Active() {
		return nil, 0, nil
	}
	handle, err := m.cgroups.Create(w.spec.ID, cgroup.Limits{
		MemoryBytes:    int64(w.spec.MemoryLimitMB) * 1024 * 1024,
		CPUQuotaMillis: w.spec.CPUQuotaMillis,
		PidsMax:        m.opts.WorkloadPidsMax,
	})
	if err != nil {
		m.logger.Error("apply cgroup limits", "id", w.spec.ID, "org_id", w.spec.OrgID, "err", err)
		if m.cgroups.Enforce() {
			return nil, 0, err
		}
		return nil, 0, nil
	}
	if handle == nil {
		return nil, 0, nil
	}
	oomBase, _ := handle.OOMKills()
	if err := handle.AddPID(pid); err != nil {
		_ = handle.Remove()
		m.logger.Error("attach workload to cgroup", "id", w.spec.ID, "org_id", w.spec.OrgID, "err", err)
		if m.cgroups.Enforce() {
			return nil, 0, err
		}
		return nil, 0, nil
	}
	return handle, oomBase, nil
}

func (m *Manager) handleExit(w *workload, inst *instance, waitErr error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if w.inst != inst {
		return
	}
	w.inst = nil
	w.pid = 0
	w.ready = false
	if w.cg != nil {
		if kills, err := w.cg.OOMKills(); err == nil && kills > w.cgOOMBase {
			w.oomKilling = true
		}
		if err := w.cg.Remove(); err != nil {
			m.logger.Warn("remove cgroup", "id", w.spec.ID, "org_id", w.spec.OrgID, "err", err)
		}
		w.cg = nil
		w.cgOOMBase = 0
	}
	errorText := ""
	if waitErr != nil {
		errorText = "exited: " + waitErr.Error()
	}
	m.finalizeExitLocked(w, exitCode(waitErr), w.oomKilling || w.status == StatusOOM, errorText)
}

// finalizeExitLocked applies the terminal state and restart policy for a
// workload that is no longer running. The caller holds m.mu.
func (m *Manager) finalizeExitLocked(w *workload, code *int, oom bool, errorText string) {
	w.lastExitCode = code
	w.updatedAt = time.Now().UTC()
	if m.shutdown || w.desired == DesiredStopped || w.status == StatusStopping {
		w.status = StatusStopped
		m.persistLocked()
		return
	}

	clean := code != nil && *code == 0
	switch {
	case oom:
		w.status = StatusOOM
		if w.lastError == "" {
			w.lastError = "memory limit exceeded"
		}
	case clean:
		w.status = StatusExited
		w.lastError = ""
	default:
		w.status = StatusCrashed
		if errorText != "" {
			w.lastError = errorText
		} else {
			w.lastError = "exited"
		}
	}

	restart := false
	switch w.spec.RestartPolicy {
	case RestartAlways:
		restart = true
	case RestartOnFailure:
		restart = oom || !clean
	case RestartNever:
		restart = false
	}
	if restart && w.restarts >= w.spec.MaxRestarts {
		restart = false
	}
	if !restart {
		w.desired = DesiredStopped
		m.persistLocked()
		if oom {
			m.logger.Warn("workload oom", "id", w.spec.ID, "org_id", w.spec.OrgID, "error", w.lastError)
		}
		return
	}

	w.restarts++
	gen := w.gen
	delay := m.restartDelay(w.restarts)
	m.persistLocked()
	m.logger.Warn("workload exited; restart scheduled",
		"id", w.spec.ID, "org_id", w.spec.OrgID, "restarts", w.restarts, "delay_ms", delay.Milliseconds())
	go m.restartAfter(w, gen, delay)
}

// handleContainerExit finalizes a container workload observed as exited by the
// container monitor. The generation guards against stale poll results arriving
// after a restart created a new container with the same name.
func (m *Manager) handleContainerExit(w *workload, gen uint64, state containerruntime.State) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.workloads[w.spec.ID] != w || w.gen != gen || w.container == nil || w.status == StatusStopping {
		return
	}
	w.container = nil
	w.pid = 0
	w.ready = false
	code := state.ExitCode
	oom := code == 137
	errorText := fmt.Sprintf("container exited with code %d", code)
	m.finalizeExitLocked(w, &code, oom, errorText)
}

func (m *Manager) containerLoop() {
	defer m.loops.Done()
	ticker := time.NewTicker(m.opts.ContainerPollInterval)
	defer ticker.Stop()
	for {
		select {
		case <-m.stopCh:
			return
		case <-ticker.C:
			m.pollContainers()
		}
	}
}

func (m *Manager) pollContainers() {
	if m.containers == nil {
		return
	}
	type target struct {
		w    *workload
		name string
		gen  uint64
	}
	m.mu.Lock()
	m.reconcileContainerStopsLocked()
	targets := make([]target, 0, len(m.workloads))
	for _, w := range m.workloads {
		if w.container == nil {
			continue
		}
		if w.status != StatusStarting && w.status != StatusRunning && w.status != StatusSleeping {
			continue
		}
		targets = append(targets, target{w: w, name: w.container.name, gen: w.gen})
	}
	m.mu.Unlock()
	if len(targets) == 0 {
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	states, err := m.containers.List(ctx)
	if err != nil {
		m.logger.Warn("list containers", "err", err)
		return
	}
	byName := make(map[string]containerruntime.State, len(states))
	for _, state := range states {
		byName[state.Name] = state
	}
	for _, item := range targets {
		state, present := byName[item.name]
		if present {
			if state.Status == "Created" {
				continue
			}
			if state.Running || state.Paused {
				continue
			}
			inspected, err := m.containers.Inspect(ctx, item.name)
			if err != nil || inspected.Running || inspected.Paused {
				continue
			}
			state = inspected
		} else {
			state = containerruntime.State{Name: item.name, ExitCode: -1}
		}
		// The generation snapshot predates List; a restart after the snapshot
		// increments the generation and makes this exit observation stale.
		m.handleContainerExit(item.w, item.gen, state)
	}
}

func (m *Manager) restartAfter(w *workload, gen uint64, delay time.Duration) {
	select {
	case <-m.stopCh:
		return
	case <-time.After(delay):
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.shutdown || m.workloads[w.spec.ID] != w {
		return
	}
	if w.launch != nil {
		// A manual Start is already running without m.mu. Wait for it, then
		// re-evaluate: a successful start bumps the generation and cancels this
		// restart, while a failed start leaves the original generation so the
		// restart policy still gets its attempt.
		if w = m.awaitLaunchLocked(w); w == nil {
			return
		}
		if m.shutdown || m.workloads[w.spec.ID] != w {
			return
		}
	}
	if w.gen != gen || w.inst != nil || w.container != nil {
		return
	}
	if w.desired != DesiredRunning && w.desired != DesiredSleeping {
		return
	}
	if err := m.spawnLocked(context.Background(), w, nil); err != nil {
		m.persistLocked()
		return
	}
	if w.desired == DesiredSleeping {
		if err := signalProcessGroup(w.pid, syscall.SIGSTOP); err == nil {
			w.status = StatusSleeping
			w.sleepSince = time.Now().UTC()
		}
	}
	m.persistLocked()
}

func (m *Manager) restartDelay(attempt int) time.Duration {
	delay := m.opts.RestartBackoff * time.Duration(attempt)
	if delay > 2*time.Second {
		delay = 2 * time.Second
	}
	return delay
}

func (m *Manager) awaitReady(w *workload, gen uint64) {
	defer m.procs.Done()
	deadline := time.Now().Add(m.opts.StartupTimeout)
	for {
		if m.probeReady(w, gen) {
			return
		}
		select {
		case <-m.stopCh:
			return
		case <-time.After(readinessPollEvery):
		}
		if time.Now().After(deadline) {
			m.failStartup(w, gen)
			return
		}
	}
}

// probeReady returns true when polling should stop: either readiness passed or
// the workload generation is no longer current.
func (m *Manager) probeReady(w *workload, gen uint64) bool {
	m.mu.Lock()
	health := w.spec.HealthCheck
	if w.gen != gen || w.status != StatusRunning || health == nil || health.Type != "http" {
		m.mu.Unlock()
		return true
	}
	url := health.URL
	timeout := health.timeout()
	m.mu.Unlock()

	if !probeHTTP(m.health, url, timeout) {
		return false
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if m.workloads[w.spec.ID] != w || w.gen != gen || w.status != StatusRunning {
		return true
	}
	if !w.ready {
		now := time.Now()
		w.ready = true
		w.readyAt = now.UTC()
		w.coldStartMs = float64(now.Sub(w.startedAt).Microseconds()) / 1000
		w.updatedAt = now.UTC()
		m.recordColdStartLocked(w.coldStartMs)
		m.persistLocked()
	}
	return true
}

func (m *Manager) failStartup(w *workload, gen uint64) {
	m.mu.Lock()
	if m.workloads[w.spec.ID] != w || w.gen != gen {
		m.mu.Unlock()
		return
	}
	if w.container != nil {
		defer m.mu.Unlock()
		if w.status != StatusRunning || w.ready {
			return
		}
		w.gen++
		w.status = StatusStopping
		w.lastError = "startup health check timed out"
		w.updatedAt = time.Now().UTC()
		ctx, cancel := context.WithTimeout(context.Background(), m.opts.StopTimeout+2*time.Second)
		defer cancel()
		if err := m.stopAndConfirmContainerLocked(ctx, w.container.name); err != nil {
			w.lastError += ": " + err.Error()
			return
		}
		m.completeContainerStopLocked(w)
		return
	}
	if w.inst == nil {
		m.mu.Unlock()
		return
	}
	w.lastError = "startup health check timed out"
	w.updatedAt = time.Now().UTC()
	m.persistLocked()
	_ = signalProcessGroup(w.pid, syscall.SIGKILL)
	m.mu.Unlock()
}

func (m *Manager) healthLoop() {
	defer m.loops.Done()
	ticker := time.NewTicker(m.opts.HealthInterval)
	defer ticker.Stop()
	for {
		select {
		case <-m.stopCh:
			return
		case <-ticker.C:
			m.runHealthChecks()
		}
	}
}

type healthTarget struct {
	id        string
	inst      *instance
	url       string
	timeout   time.Duration
	threshold int
}

func (m *Manager) runHealthChecks() {
	m.mu.Lock()
	targets := make([]healthTarget, 0, len(m.workloads))
	for _, w := range m.workloads {
		if w.inst == nil || w.status != StatusRunning || !w.ready {
			continue
		}
		health := w.spec.HealthCheck
		if health == nil || health.Type != "http" {
			continue
		}
		targets = append(targets, healthTarget{
			id:        w.spec.ID,
			inst:      w.inst,
			url:       health.URL,
			timeout:   health.timeout(),
			threshold: health.threshold(),
		})
	}
	m.mu.Unlock()
	if len(targets) == 0 {
		return
	}

	results := make([]bool, len(targets))
	var wg sync.WaitGroup
	for i, target := range targets {
		wg.Add(1)
		go func(index int, target healthTarget) {
			defer wg.Done()
			results[index] = probeHTTP(m.health, target.url, target.timeout)
		}(i, target)
	}
	wg.Wait()

	m.mu.Lock()
	defer m.mu.Unlock()
	for i, target := range targets {
		w := m.workloads[target.id]
		if w == nil || w.inst != target.inst {
			continue
		}
		if results[i] {
			w.healthFailures = 0
			continue
		}
		w.healthFailures++
		if w.healthFailures < target.threshold {
			continue
		}
		w.lastError = fmt.Sprintf("health check failed %d times", w.healthFailures)
		w.updatedAt = time.Now().UTC()
		m.persistLocked()
		m.logger.Warn("workload unhealthy", "id", w.spec.ID, "org_id", w.spec.OrgID, "failures", w.healthFailures)
		_ = signalProcessGroup(w.pid, syscall.SIGKILL)
	}
}

func (m *Manager) memoryLoop() {
	defer m.loops.Done()
	ticker := time.NewTicker(m.opts.MemorySampleInterval)
	defer ticker.Stop()
	for {
		select {
		case <-m.stopCh:
			return
		case <-ticker.C:
			m.sampleMemory()
		}
	}
}

type memorySample struct {
	id        string
	inst      *instance
	container *containerHandle
	gen       uint64
	pid       int
	cg        *cgroup.Handle
	rss       int64
	err       error
	oomKills  int64
	oomErr    error
}

func (m *Manager) sampleMemory() {
	m.mu.Lock()
	targets := make([]memorySample, 0, len(m.workloads))
	for _, w := range m.workloads {
		if w.status == StatusStopping {
			continue
		}
		if w.container != nil {
			if w.pid > 0 {
				targets = append(targets, memorySample{id: w.spec.ID, container: w.container, gen: w.gen, pid: w.pid})
			}
			continue
		}
		if w.inst == nil || w.pid <= 0 {
			continue
		}
		targets = append(targets, memorySample{id: w.spec.ID, inst: w.inst, pid: w.pid, cg: w.cg})
	}
	m.mu.Unlock()
	if len(targets) == 0 {
		return
	}

	var wg sync.WaitGroup
	for i := range targets {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			sample := &targets[index]
			if sample.cg != nil {
				sample.oomKills, sample.oomErr = sample.cg.OOMKills()
				cgroupRSS, cgroupErr := sample.cg.CurrentMemoryBytes()
				processRSS, processErr := m.rssReader(sample.pid)
				// Pages allocated before the process joined the cgroup may stay
				// charged to the parent, so keep the larger of both readings for
				// observability. Enforcement still relies on memory.max.
				switch {
				case cgroupErr == nil && processErr == nil:
					sample.rss = maxInt64(cgroupRSS, processRSS)
				case cgroupErr == nil:
					sample.rss, sample.err = cgroupRSS, nil
				case processErr == nil:
					sample.rss, sample.err = processRSS, nil
				default:
					sample.err = cgroupErr
				}
				return
			}
			sample.rss, sample.err = m.rssReader(sample.pid)
		}(i)
	}
	wg.Wait()

	m.mu.Lock()
	defer m.mu.Unlock()
	for _, sample := range targets {
		w := m.workloads[sample.id]
		if w == nil {
			continue
		}
		if sample.container != nil {
			if w.container != sample.container || w.gen != sample.gen {
				continue
			}
		} else if w.inst != sample.inst {
			continue
		}
		if sample.cg != nil && sample.oomErr == nil && sample.oomKills > w.cgOOMBase && !w.oomKilling {
			w.oomKilling = true
			w.lastError = fmt.Sprintf("cgroup oom_kill=%d", sample.oomKills)
			w.updatedAt = time.Now().UTC()
			m.persistLocked()
			m.logger.Warn("workload cgroup oom kill", "id", w.spec.ID, "org_id", w.spec.OrgID,
				"oom_kill", sample.oomKills)
			_ = signalProcessGroup(w.pid, syscall.SIGKILL)
			continue
		}
		if sample.err == nil {
			w.rssBytes = sample.rss
		}
		if w.cg != nil {
			// The kernel enforces memory.max; RSS heuristics would double-kill.
			continue
		}
		limit := int64(w.spec.MemoryLimitMB) * 1024 * 1024
		if sample.err != nil || limit <= 0 || w.oomKilling || sample.rss <= limit {
			continue
		}
		w.oomKilling = true
		w.lastError = fmt.Sprintf("memory limit exceeded: rss=%dMB limit=%dMB", sample.rss/(1024*1024), w.spec.MemoryLimitMB)
		w.updatedAt = time.Now().UTC()
		m.persistLocked()
		m.logger.Warn("workload memory limit exceeded", "id", w.spec.ID, "org_id", w.spec.OrgID,
			"rss_mb", sample.rss/(1024*1024), "limit_mb", w.spec.MemoryLimitMB)
		_ = signalProcessGroup(w.pid, syscall.SIGKILL)
	}
}

func maxInt64(first, second int64) int64 {
	if first > second {
		return first
	}
	return second
}

func probeHTTP(client *http.Client, url string, timeout time.Duration) bool {
	if url == "" {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return false
	}
	response, err := client.Do(request)
	if err != nil {
		return false
	}
	defer response.Body.Close()
	return response.StatusCode >= 200 && response.StatusCode < 400
}

func (m *Manager) checkCapacityLocked(spec Spec) error {
	active := 0
	reservedMemory := 0
	reservedCPU := 0
	source := programDataSource(spec)
	for _, w := range m.workloads {
		if source != "" && programDataSource(w.spec) == source {
			continue
		}
		switch w.status {
		case StatusStarting, StatusRunning, StatusSleeping, StatusStopping:
			active++
			reservedMemory += w.spec.MemoryLimitMB
			reservedCPU += w.spec.CPUQuotaMillis
		}
	}
	if active >= m.opts.MaxWorkloads {
		return fmt.Errorf("%w: max workloads %d reached", ErrCapacity, m.opts.MaxWorkloads)
	}
	if reservedMemory+spec.MemoryLimitMB > m.opts.MemoryMB {
		return fmt.Errorf("%w: memory reservation %dMB exceeds node memory %dMB",
			ErrCapacity, reservedMemory+spec.MemoryLimitMB, m.opts.MemoryMB)
	}
	if reservedCPU+spec.CPUQuotaMillis > m.opts.CPUMillis {
		return fmt.Errorf("%w: cpu reservation %dm exceeds node cpu %dm",
			ErrCapacity, reservedCPU+spec.CPUQuotaMillis, m.opts.CPUMillis)
	}
	return nil
}

func (m *Manager) lookupLocked(id, orgID string) (*workload, error) {
	orgID = strings.TrimSpace(orgID)
	if orgID == "" {
		return nil, fmt.Errorf("%w: orgId is required", ErrInvalid)
	}
	w, exists := m.workloads[id]
	if !exists {
		return nil, ErrNotFound
	}
	if w.spec.OrgID != orgID {
		return nil, ErrNotFound
	}
	return w, nil
}

func (m *Manager) viewLocked(w *workload) View {
	return View{
		Spec:         w.spec,
		Status:       w.status,
		Desired:      w.desired,
		PID:          w.pid,
		Ready:        w.ready,
		Restarts:     w.restarts,
		CreatedAt:    w.createdAt,
		UpdatedAt:    w.updatedAt,
		StartedAt:    timePointer(w.startedAt),
		ReadyAt:      timePointer(w.readyAt),
		ColdStartMs:  w.coldStartMs,
		RSSBytes:     w.rssBytes,
		LastExitCode: w.lastExitCode,
		LastError:    w.lastError,
		Recovered:    w.recovered,
		SleepSince:   timePointer(w.sleepSince),
	}
}

func (m *Manager) nodeInfoLocked() NodeInfo {
	usage := Usage{}
	for _, w := range m.workloads {
		usage.Workloads++
		switch w.status {
		case StatusStarting:
			usage.Starting++
		case StatusRunning:
			usage.Running++
		case StatusSleeping:
			usage.Sleeping++
		case StatusStopping:
			usage.Stopping++
		case StatusStopped:
			usage.Stopped++
		case StatusExited:
			usage.Exited++
		case StatusCrashed:
			usage.Crashed++
		case StatusOOM:
			usage.OOM++
		}
		switch w.status {
		case StatusStarting, StatusRunning, StatusSleeping, StatusStopping:
			usage.ReservedMemoryMB += w.spec.MemoryLimitMB
			usage.ReservedCPUMillis += w.spec.CPUQuotaMillis
		}
		usage.RSSBytes += w.rssBytes
	}
	cgroupMode := "off"
	cgroupActive := false
	if m.cgroups != nil {
		cgroupMode = m.cgroups.Mode()
		cgroupActive = m.cgroups.Active()
	}
	return NodeInfo{
		NodeID:                      m.opts.NodeID,
		Backend:                     m.backend,
		PersonalProgramSingleWriter: m.backend == "nerdctl",
		WorkspaceGenerationFence:    true,
		BrowserSnapshots:            m.backend == "nerdctl" && m.networks != nil && m.browserSeccomp != "",
		ProgramAIEgress:             m.backend == "nerdctl" && m.opts.ProgramAIEgress != nil,
		CgroupMode:                  cgroupMode,
		CgroupActive:                cgroupActive,
		StartedAt:                   m.startedAt,
		Capacity: Capacity{
			CPUMillis:    m.opts.CPUMillis,
			MemoryMB:     m.opts.MemoryMB,
			MaxWorkloads: m.opts.MaxWorkloads,
		},
		Usage: usage,
	}
}

func (m *Manager) validateBackendSpec(spec Spec) error {
	if m.backend == "nerdctl" {
		if spec.Container == nil {
			return fmt.Errorf("%w: container spec is required for the nerdctl backend", ErrInvalid)
		}
		if spec.Container.BrowserSnapshot && m.browserSeccomp == "" {
			return fmt.Errorf("%w: hardened browser is unavailable", ErrInvalid)
		}
		return nil
	}
	if spec.Container != nil {
		return fmt.Errorf("%w: container spec requires NODE_RUNTIME_BACKEND=nerdctl", ErrInvalid)
	}
	return nil
}

func (m *Manager) normalizeSpec(spec Spec) Spec {
	if spec.ID == "" {
		spec.ID = generateID()
	}
	if spec.MemoryLimitMB == 0 {
		spec.MemoryLimitMB = m.opts.DefaultMemoryLimitMB
	}
	if spec.CPUQuotaMillis == 0 {
		spec.CPUQuotaMillis = m.opts.WorkloadCPUMillis
	}
	if spec.Container != nil && !spec.Container.BrowserSnapshot {
		if spec.Container.NetworkPolicy != nil && spec.Container.NetworkPolicy.Mode == "isolated" {
			spec.Container.Network = ""
		} else if spec.Container.Network == "" {
			spec.Container.Network = "none"
		}
	}
	if spec.RestartPolicy == "" {
		spec.RestartPolicy = RestartOnFailure
	}
	if spec.MaxRestarts == 0 && (spec.Container == nil || !spec.Container.BrowserSnapshot) {
		spec.MaxRestarts = defaultMaxRestarts
	}
	if spec.HealthCheck != nil && spec.HealthCheck.Type == "" {
		spec.HealthCheck.Type = "process"
	}
	return spec
}

func (m *Manager) recordColdStartLocked(milliseconds float64) {
	m.coldStarts = append(m.coldStarts, milliseconds)
	if len(m.coldStarts) > maxColdStartSamples {
		m.coldStarts = m.coldStarts[len(m.coldStarts)-maxColdStartSamples:]
	}
}

func (m *Manager) coldStartStatsLocked() ColdStartStats {
	if len(m.coldStarts) == 0 {
		return ColdStartStats{}
	}
	sorted := append([]float64(nil), m.coldStarts...)
	sort.Float64s(sorted)
	return ColdStartStats{
		Samples: len(sorted),
		P50Ms:   percentile(sorted, 0.50),
		P95Ms:   percentile(sorted, 0.95),
		MaxMs:   sorted[len(sorted)-1],
	}
}

func percentile(sorted []float64, ratio float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	index := int(math.Ceil(ratio*float64(len(sorted)))) - 1
	if index < 0 {
		index = 0
	}
	if index >= len(sorted) {
		index = len(sorted) - 1
	}
	return sorted[index]
}

func (m *Manager) persistLocked() error {
	ids := make([]string, 0, len(m.workloads))
	for id := range m.workloads {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	state := persistedState{
		Version:   stateVersion,
		NodeID:    m.opts.NodeID,
		SavedAt:   time.Now().UTC(),
		Workloads: make([]persistedWorkload, 0, len(ids)),
	}
	for _, id := range ids {
		w := m.workloads[id]
		// An ordinary container start runs without m.mu. Until it commits or
		// rolls back, the record is only a reservation: persisting it would let
		// a node crash resurrect a create or resume that never reached the
		// backend. The successful commit persists it immediately afterwards.
		if w.launch != nil {
			continue
		}
		// Browser captures are disposable requests tied to one authorization
		// check. Persisting them would replay a stale request after a node
		// restart, and the new node may no longer have the opt-in seccomp
		// profile. Their lifecycle ends with the request that created them.
		if isBrowserSnapshotSpec(w.spec) {
			continue
		}
		state.Workloads = append(state.Workloads, persistedWorkload{
			Spec:      w.spec,
			Desired:   w.desired,
			Restarts:  w.restarts,
			CreatedAt: w.createdAt,
		})
	}
	data, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		m.logger.Error("marshal state", "err", err)
		return err
	}
	tmp := m.statePath + ".tmp"
	if err := os.WriteFile(tmp, data, 0o640); err != nil {
		m.logger.Error("write state", "err", err)
		return err
	}
	if err := os.Rename(tmp, m.statePath); err != nil {
		m.logger.Error("replace state", "err", err)
		return err
	}
	return nil
}

func loadState(path string) ([]persistedWorkload, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read state file: %w", err)
	}
	var state persistedState
	if err := json.Unmarshal(data, &state); err != nil {
		return nil, fmt.Errorf("parse state file %s: %w", path, err)
	}
	if state.Version != stateVersion {
		return nil, fmt.Errorf("unsupported state version %d in %s", state.Version, path)
	}
	return state.Workloads, nil
}

func exitCode(err error) *int {
	if err == nil {
		code := 0
		return &code
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		code := exitErr.ExitCode()
		return &code
	}
	return nil
}

func timePointer(value time.Time) *time.Time {
	if value.IsZero() {
		return nil
	}
	copied := value
	return &copied
}

func generateID() string {
	var buffer [8]byte
	if _, err := rand.Read(buffer[:]); err != nil {
		return fmt.Sprintf("wl_%d", time.Now().UnixNano())
	}
	return "wl_" + hex.EncodeToString(buffer[:])
}
