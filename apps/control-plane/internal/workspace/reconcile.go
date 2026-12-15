package workspace

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/nodeagent"
)

// Profile is the admin-approved runtime envelope for interactive workspaces.
type Profile struct {
	ID             string
	Image          string
	MemoryLimitMB  int
	CPUQuotaMillis int
	PidsMax        int
	User           string
	Network        string
	NetworkPolicy  *nodeagent.NetworkPolicy
	ReadOnlyRootfs bool
	Tmpfs          []string
}

func DefaultInteractiveProfile(image string) Profile {
	trimmed := strings.TrimSpace(image)
	if trimmed == "" {
		trimmed = "deos/linux-workspace:local"
	}
	return Profile{
		ID:             domain.WorkspaceRuntimeInteractiveDefault,
		Image:          trimmed,
		MemoryLimitMB:  128,
		CPUQuotaMillis: 100,
		PidsMax:        64,
		User:           "65532:65532",
		// Isolated workspaces get a dedicated bridge and /30 from the node; the
		// control plane supplies the egress allowlist. Shared mode is the
		// rollback path and uses the deployment-provided network.
		Network:        "",
		NetworkPolicy:  &nodeagent.NetworkPolicy{Mode: "isolated"},
		ReadOnlyRootfs: true,
		// /workspace comes from a durable bind mount; only scratch dirs stay on tmpfs.
		Tmpfs: []string{
			"/tmp:rw,nosuid,nodev,size=16m,mode=1777",
			"/dev/shm:rw,nosuid,nodev,size=4m,mode=1777",
			// Root writes the bundle; the workspace user may traverse to the
			// known 0444 entry but cannot list or create files here.
			"/run/deos-engine:rw,nosuid,nodev,size=8m,mode=0711",
		},
	}
}

// InteractiveProfileFromEnv builds the interactive workspace profile from the
// deployment variables the control plane also reads. An empty WORKSPACE_IMAGE is
// an error: a process that reconciles user containers must not silently pick a
// different image than the API that provisions them. getenv may be nil to read
// the process environment.
func InteractiveProfileFromEnv(getenv func(string) string) (Profile, error) {
	if getenv == nil {
		getenv = os.Getenv
	}
	image := strings.TrimSpace(getenv("WORKSPACE_IMAGE"))
	if image == "" {
		return Profile{}, errors.New("WORKSPACE_IMAGE is required when the AI engine runs in workspace mode")
	}
	return ApplyNetworkConfig(
		DefaultInteractiveProfile(image),
		getenv("WORKSPACE_NETWORK_MODE"),
		getenv("WORKSPACE_EGRESS_ALLOWLIST"),
	)
}

// Store is the persistence surface used by reconcile.
type Store interface {
	GetWorkspace(ctx context.Context, orgID, workspaceID string) (domain.Workspace, error)
	ApplyWorkspaceObservation(
		ctx context.Context,
		orgID, workspaceID string,
		obs domain.WorkspaceObservation,
	) (domain.Workspace, error)
}

// AIKeyProvider issues or returns the personal workspace's default AI token.
type AIKeyProvider interface {
	EnsureDefault(ctx context.Context, orgID, workspaceID string) (string, error)
}

// Reconciler converges one workspace desired state onto a node-agent runtime.
type Reconciler struct {
	Store   Store
	Runtime nodeagent.Runtime
	Volumes nodeagent.Volumes
	Profile Profile
	NodeID  string
	// AIKeys is nil when the workspace AI proxy is disabled. AIProxyURL and
	// AIDefaultModel are the deployment's injected endpoint defaults.
	AIKeys         AIKeyProvider
	AIProxyURL     string
	AIDefaultModel string
	// Logger is optional; when set it records recreate decisions without model,
	// prompt, or file content.
	Logger *slog.Logger

	inFlight sync.Map
}

type workspaceGenerationFencer interface {
	FenceWorkspaceGeneration(ctx context.Context, id, orgID string, generation int64) error
}

func (r *Reconciler) RequireWorkspaceGenerationFence(ctx context.Context) error {
	if r == nil {
		return nodeagent.ErrWorkspaceFenceUnsupported
	}
	probe, ok := r.Runtime.(interface {
		RequireWorkspaceGenerationFence(context.Context) error
	})
	if !ok {
		return nodeagent.ErrWorkspaceFenceUnsupported
	}
	return probe.RequireWorkspaceGenerationFence(ctx)
}

func (r *Reconciler) Reconcile(ctx context.Context, orgID, workspaceID string) (domain.Workspace, error) {
	if r == nil || r.Store == nil {
		return domain.Workspace{}, errors.New("workspace reconciler is not configured")
	}
	// Serialize node calls for this workspace on this control-plane instance.
	// A waiter reads the latest intent after acquiring the slot.
	key := struct{ org, workspace string }{orgID, workspaceID}
	done := make(chan struct{})
	for {
		active, occupied := r.inFlight.LoadOrStore(key, done)
		if !occupied {
			break
		}
		select {
		case <-ctx.Done():
			return domain.Workspace{}, ctx.Err()
		case <-active.(chan struct{}):
		}
	}
	defer func() {
		r.inFlight.Delete(key)
		close(done)
	}()
	current, err := r.Store.GetWorkspace(ctx, orgID, workspaceID)
	if err != nil {
		return domain.Workspace{}, err
	}
	if r.Runtime == nil {
		return r.fail(ctx, current, "node agent is not configured")
	}
	policy := RuntimePolicy{NetworkMode: NetworkDeployment}
	if policyStore, ok := r.Store.(RuntimePolicyStore); ok {
		policy, err = policyStore.GetWorkspaceRuntimePolicy(ctx, current.OrgID, current.ID)
		if err != nil {
			return r.fail(ctx, current, err.Error())
		}
	}
	fencer, supportsFence := r.Runtime.(workspaceGenerationFencer)
	if !supportsFence && (policy.NetworkPending || (policy.NetworkMode != "" && policy.NetworkMode != NetworkDeployment)) {
		return r.fail(ctx, current, nodeagent.ErrWorkspaceFenceUnsupported.Error())
	}
	// Once opted in, continue publishing generations after a return to
	// manual mode and when the node already appears to be in the desired state.
	if supportsFence && policy.Revision > 0 {
		if err := fencer.FenceWorkspaceGeneration(ctx, stableWorkloadID(current), current.OrgID, current.Generation); err != nil {
			return r.fail(ctx, current, err.Error())
		}
		ctx = nodeagent.WithWorkspaceGeneration(ctx, current.Generation)
	}
	var observed domain.Workspace
	if current.DesiredState == domain.WorkspaceDesiredRunning {
		profile, profileErr := r.ProfileForNetworkMode(policy.NetworkMode)
		if profileErr != nil {
			return r.fail(ctx, current, profileErr.Error())
		}
		observed, err = r.ensureRunning(ctx, current, profile)
	} else {
		observed, err = r.ensureStopped(ctx, current)
	}
	if err == nil && policy.NetworkPending && observed.ObservedGen == current.Generation && observed.Generation == current.Generation &&
		(observed.ObservedState == domain.WorkspaceObservedReady || observed.ObservedState == domain.WorkspaceObservedStopped) {
		if confirm, ok := r.Store.(RuntimeNetworkConfirmationStore); ok {
			err = confirm.ConfirmWorkspaceNetworkPolicy(ctx, current.OrgID, current.ID, current.Generation, policy.NetworkMode)
		}
	}
	return observed, err
}

func (r *Reconciler) ensureRunning(ctx context.Context, current domain.Workspace, profile Profile) (domain.Workspace, error) {
	workloadID := stableWorkloadID(current)
	observe := func(view nodeagent.WorkloadView) (domain.Workspace, error) {
		if !sameNetworkPolicy(containerNetworkPolicy(view), profile.NetworkPolicy) {
			return r.fail(ctx, current, "node did not confirm the workspace network policy")
		}
		return r.observeRunning(ctx, current, workloadID, view)
	}
	volume, err := EnsureVolume(ctx, r.Volumes, current)
	if err != nil {
		return r.fail(ctx, current, err.Error())
	}
	updated, err := r.observe(ctx, current, domain.WorkspaceObservation{
		ObservedState: current.ObservedState,
		ObservedGen:   current.ObservedGen,
		NodeID:        r.nodeID(),
		WorkloadID:    current.WorkloadID,
		VolumeID:      volume.ID,
	})
	if err != nil {
		return r.fail(ctx, current, err.Error())
	}
	if updated.Generation != current.Generation {
		return updated, nil
	}
	current.VolumeID = volume.ID
	volumePath := volume.Path
	// Build the desired container spec once so an existing workload can be
	// compared against it. The host volume lives outside the workload, so the
	// delete+create path below preserves user data.
	desiredSpec := r.buildSpec(current, workloadID, volumePath, profile, r.aiEnv(ctx, current, profile))
	view, err := r.Runtime.GetWorkload(ctx, workloadID, current.OrgID)
	switch {
	case err == nil:
		// Recreate when the network policy or the immutable container profile
		// drifts. Profile drift covers image, tmpfs and resource upgrades for
		// containers created before the change; identical specs keep the normal
		// start/sleeping behavior.
		networkDrift := !sameNetworkPolicy(containerNetworkPolicy(view), profile.NetworkPolicy)
		profileDrift := networkDrift || !sameWorkloadProfile(view.Spec, desiredSpec)
		// Env is mutable in the desired spec but the node reuses the spec
		// persisted at creation, so an AI credential or endpoint change only
		// converges through delete+create. The host volume lives outside the
		// workload, so recreating preserves user data.
		envDrift := !sameWorkloadEnv(view.Spec.Env, desiredSpec.Env)
		recreateReason := ""
		switch {
		case profileDrift:
			recreateReason = "profile drift"
		case envDrift:
			switch view.Status {
			case "running", "starting", "sleeping":
				// Recreating a live workspace would interrupt terminals and
				// builds; the pending change converges on the next reconcile
				// while the workload is stopped.
				if r.Logger != nil {
					r.Logger.Info("workspace AI environment change applies after the workspace stops",
						"org_id", current.OrgID, "workspace_id", current.ID, "workload_id", workloadID)
				}
			default:
				recreateReason = "AI environment drift"
			}
		}
		if recreateReason != "" {
			if r.Logger != nil {
				r.Logger.Info("recreate workspace workload",
					"reason", recreateReason,
					"org_id", current.OrgID, "workspace_id", current.ID, "workload_id", workloadID)
			}
			if deleteErr := r.Runtime.DeleteWorkload(ctx, workloadID, current.OrgID); deleteErr != nil &&
				!errors.Is(deleteErr, nodeagent.ErrNotFound) {
				return r.fail(ctx, current, deleteErr.Error())
			}
			created, createErr := r.Runtime.CreateWorkload(ctx, desiredSpec)
			if createErr != nil {
				if errors.Is(createErr, nodeagent.ErrConflict) {
					refreshed, getErr := r.Runtime.GetWorkload(ctx, workloadID, current.OrgID)
					if getErr == nil {
						return observe(refreshed)
					}
				}
				return r.fail(ctx, current, createErr.Error())
			}
			return observe(created)
		}
		if view.Status == "running" || view.Status == "starting" || view.Status == "sleeping" {
			if view.Status == "sleeping" {
				started, startErr := r.Runtime.StartWorkload(ctx, workloadID, current.OrgID)
				if startErr != nil && !errors.Is(startErr, nodeagent.ErrConflict) {
					return r.fail(ctx, current, startErr.Error())
				}
				if startErr == nil {
					view = started
				}
			}
			return observe(view)
		}
		started, startErr := r.Runtime.StartWorkload(ctx, workloadID, current.OrgID)
		if startErr != nil {
			if errors.Is(startErr, nodeagent.ErrConflict) {
				refreshed, getErr := r.Runtime.GetWorkload(ctx, workloadID, current.OrgID)
				if getErr == nil {
					return observe(refreshed)
				}
			}
			return r.fail(ctx, current, startErr.Error())
		}
		return observe(started)
	case errors.Is(err, nodeagent.ErrNotFound):
		created, createErr := r.Runtime.CreateWorkload(ctx, desiredSpec)
		if createErr != nil {
			if errors.Is(createErr, nodeagent.ErrConflict) {
				refreshed, getErr := r.Runtime.GetWorkload(ctx, workloadID, current.OrgID)
				if getErr == nil {
					return observe(refreshed)
				}
			}
			return r.fail(ctx, current, createErr.Error())
		}
		return observe(created)
	default:
		return r.fail(ctx, current, err.Error())
	}
}

func (r *Reconciler) ensureStopped(ctx context.Context, current domain.Workspace) (domain.Workspace, error) {
	workloadID := stableWorkloadID(current)
	if workloadID == "" {
		return r.observe(ctx, current, domain.WorkspaceObservation{
			ObservedState: domain.WorkspaceObservedStopped,
			ObservedGen:   current.Generation,
			NodeID:        r.nodeID(),
			WorkloadID:    "",
		})
	}
	view, err := r.Runtime.GetWorkload(ctx, workloadID, current.OrgID)
	switch {
	case errors.Is(err, nodeagent.ErrNotFound):
		return r.observe(ctx, current, domain.WorkspaceObservation{
			ObservedState: domain.WorkspaceObservedStopped,
			ObservedGen:   current.Generation,
			NodeID:        r.nodeID(),
			WorkloadID:    workloadID,
		})
	case err != nil:
		return r.fail(ctx, current, err.Error())
	}
	if view.Status == "stopped" || view.Status == "exited" {
		return r.observe(ctx, current, domain.WorkspaceObservation{
			ObservedState: domain.WorkspaceObservedStopped,
			ObservedGen:   current.Generation,
			NodeID:        r.nodeID(),
			WorkloadID:    workloadID,
		})
	}
	stopped, stopErr := r.Runtime.StopWorkload(ctx, workloadID, current.OrgID)
	if stopErr != nil && !errors.Is(stopErr, nodeagent.ErrNotFound) {
		return r.fail(ctx, current, stopErr.Error())
	}
	if stopErr == nil {
		view = stopped
	}
	state := domain.WorkspaceObservedStopping
	if view.Status == "stopped" || view.Status == "exited" {
		state = domain.WorkspaceObservedStopped
	}
	return r.observe(ctx, current, domain.WorkspaceObservation{
		ObservedState: state,
		ObservedGen:   current.Generation,
		NodeID:        r.nodeID(),
		WorkloadID:    workloadID,
	})
}

func (r *Reconciler) observeRunning(
	ctx context.Context,
	current domain.Workspace,
	workloadID string,
	view nodeagent.WorkloadView,
) (domain.Workspace, error) {
	state := domain.WorkspaceObservedStarting
	if view.Ready || view.Status == "running" || view.Status == "sleeping" {
		state = domain.WorkspaceObservedReady
	}
	return r.observe(ctx, current, domain.WorkspaceObservation{
		ObservedState: state,
		ObservedGen:   current.Generation,
		NodeID:        r.nodeID(),
		WorkloadID:    workloadID,
		VolumeID:      firstNonEmpty(current.VolumeID, current.ID),
		Ready:         state == domain.WorkspaceObservedReady,
	})
}

func (r *Reconciler) fail(ctx context.Context, current domain.Workspace, message string) (domain.Workspace, error) {
	updated, err := r.observe(ctx, current, domain.WorkspaceObservation{
		ObservedState: domain.WorkspaceObservedError,
		ObservedGen:   current.ObservedGen,
		NodeID:        firstNonEmpty(current.NodeID, r.nodeID()),
		WorkloadID:    current.WorkloadID,
		LastError:     truncate(message, 1024),
	})
	if err != nil {
		return domain.Workspace{}, err
	}
	if updated.Generation != current.Generation {
		return updated, nil
	}
	return updated, fmt.Errorf("reconcile workspace %s: %s", current.ID, message)
}

func (r *Reconciler) observe(
	ctx context.Context,
	current domain.Workspace,
	obs domain.WorkspaceObservation,
) (domain.Workspace, error) {
	obs.ExpectedGeneration = current.Generation
	return r.Store.ApplyWorkspaceObservation(ctx, current.OrgID, current.ID, obs)
}

func (r *Reconciler) effectiveProfile() Profile {
	profile := r.Profile
	if profile.ID == "" {
		profile = DefaultInteractiveProfile("")
	}
	return profile
}

func (r *Reconciler) ProfileForNetworkMode(mode NetworkMode) (Profile, error) {
	if r == nil {
		return Profile{}, ErrWorkspaceNetworkIsolationRequired
	}
	return ApplyRuntimeNetworkMode(r.effectiveProfile(), mode)
}

func containerNetworkPolicy(view nodeagent.WorkloadView) *nodeagent.NetworkPolicy {
	if view.Spec.Container == nil {
		return nil
	}
	return view.Spec.Container.NetworkPolicy
}

func (r *Reconciler) buildSpec(current domain.Workspace, workloadID, volumePath string, profile Profile, aiEnv map[string]string) nodeagent.WorkloadSpec {
	spec := nodeagent.WorkloadSpec{
		ID:             workloadID,
		OrgID:          current.OrgID,
		AppID:          "workspace",
		Command:        []string{},
		MemoryLimitMB:  profile.MemoryLimitMB,
		CPUQuotaMillis: profile.CPUQuotaMillis,
		RestartPolicy:  "never",
		MaxRestarts:    0,
		Labels: map[string]string{
			"deos.workspaceId": current.ID,
			"deos.kind":        current.Kind,
			"deos.profile":     profile.ID,
			"deos.volumeId":    firstNonEmpty(current.VolumeID, current.ID),
		},
		Container: &nodeagent.ContainerSpec{
			Image:          profile.Image,
			Network:        profile.Network,
			NetworkPolicy:  cloneNetworkPolicy(profile.NetworkPolicy),
			ReadOnlyRootfs: profile.ReadOnlyRootfs,
			Tmpfs:          append([]string(nil), profile.Tmpfs...),
			User:           profile.User,
		},
	}
	if len(aiEnv) > 0 {
		if spec.Env == nil {
			spec.Env = make(map[string]string, len(aiEnv))
		}
		for key, value := range aiEnv {
			spec.Env[key] = value
		}
	}
	if volumePath != "" {
		spec.Container.Mounts = []nodeagent.ContainerMount{{
			Source: volumePath,
			Target: "/workspace",
		}}
	}
	return spec
}

// aiEnv resolves the AI environment for a personal workspace when the
// deployment runs the proxy and the egress allowlist reaches it. Failures are
// logged by reason only (never the token) and leave the workspace env empty so
// the workspace still starts.
func (r *Reconciler) aiEnv(ctx context.Context, current domain.Workspace, profile Profile) map[string]string {
	if r.AIKeys == nil || strings.TrimSpace(r.AIProxyURL) == "" {
		return nil
	}
	if current.Kind != domain.WorkspaceKindPersonal {
		return nil
	}
	proxy, err := url.Parse(r.AIProxyURL)
	if err != nil {
		r.logAISkip(current, "AI proxy URL is invalid", err)
		return nil
	}
	if !networkAllows(profile.NetworkPolicy, proxy) {
		r.logAISkip(current, "workspace network policy does not allow the AI proxy", nil)
		return nil
	}
	token, err := r.AIKeys.EnsureDefault(ctx, current.OrgID, current.ID)
	if err != nil {
		r.logAISkip(current, "workspace AI default key is unavailable", err)
		return nil
	}
	env := map[string]string{
		"DEOS_AI_BASE_URL": r.AIProxyURL,
		"DEOS_AI_API_KEY":  token,
	}
	if model := strings.TrimSpace(r.AIDefaultModel); model != "" {
		env["DEOS_AI_MODEL"] = model
	}
	return env
}

func (r *Reconciler) logAISkip(current domain.Workspace, reason string, err error) {
	if r.Logger == nil {
		return
	}
	args := []any{"org_id", current.OrgID, "workspace_id", current.ID, "reason", reason}
	if err != nil {
		args = append(args, "err", err)
	}
	r.Logger.Warn("workspace AI environment not injected", args...)
}

// networkAllows reports whether the egress policy admits a TCP connection to
// the proxy's literal IPv4 host and port. It mirrors the node-agent firewall:
// protocol "any" accepts the whole CIDR, while "tcp" (or empty) requires the
// port to be listed; empty Ports adds no ACCEPT rule, so it allows nothing.
func networkAllows(policy *nodeagent.NetworkPolicy, proxy *url.URL) bool {
	if policy == nil || proxy == nil {
		return false
	}
	ip := net.ParseIP(proxy.Hostname())
	if ip == nil {
		return false
	}
	ip = ip.To4()
	port, err := strconv.Atoi(proxy.Port())
	if ip == nil || err != nil || port < 1 || port > 65535 {
		return false
	}
	for _, rule := range policy.Egress {
		_, network, err := net.ParseCIDR(strings.TrimSpace(rule.CIDR))
		if err != nil || !network.Contains(ip) {
			continue
		}
		switch strings.ToLower(strings.TrimSpace(rule.Protocol)) {
		case "any":
			return true
		case "", "tcp":
			for _, allowed := range rule.Ports {
				if allowed == port {
					return true
				}
			}
		}
	}
	return false
}

// sameWorkloadProfile reports whether the existing workload already runs the
// immutable container profile the reconciler wants. Mutable fields such as
// labels, restart policy and Env are intentionally ignored here; Env is
// compared by the caller, which decides separately whether it is safe to
// recreate the workload for an environment change.
func sameWorkloadProfile(existing, desired nodeagent.WorkloadSpec) bool {
	if existing.MemoryLimitMB != desired.MemoryLimitMB ||
		existing.CPUQuotaMillis != desired.CPUQuotaMillis {
		return false
	}
	have, want := existing.Container, desired.Container
	if have == nil || want == nil {
		return have == nil && want == nil
	}
	if have.Image != want.Image || have.User != want.User || have.ReadOnlyRootfs != want.ReadOnlyRootfs {
		return false
	}
	return sameStringSet(have.Tmpfs, want.Tmpfs) && sameMountSet(have.Mounts, want.Mounts)
}

// sameWorkloadEnv compares the full environment map. A rotated AI token or a
// changed endpoint always differs, while nil and empty maps are equivalent.
func sameWorkloadEnv(existing, desired map[string]string) bool {
	if len(existing) != len(desired) {
		return false
	}
	for key, value := range existing {
		other, ok := desired[key]
		if !ok || other != value {
			return false
		}
	}
	return true
}

// sameStringSet compares two string slices without depending on order.
func sameStringSet(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	counts := make(map[string]int, len(left))
	for _, value := range left {
		counts[value]++
	}
	for _, value := range right {
		counts[value]--
		if counts[value] < 0 {
			return false
		}
	}
	return true
}

// sameMountSet compares container mounts by source, target, and read-only flag,
// ignoring order.
func sameMountSet(left, right []nodeagent.ContainerMount) bool {
	if len(left) != len(right) {
		return false
	}
	type mountKey struct {
		source, target string
		readOnly       bool
	}
	counts := make(map[mountKey]int, len(left))
	for _, mount := range left {
		counts[mountKey{mount.Source, mount.Target, mount.ReadOnly}]++
	}
	for _, mount := range right {
		key := mountKey{mount.Source, mount.Target, mount.ReadOnly}
		counts[key]--
		if counts[key] < 0 {
			return false
		}
	}
	return true
}

func (r *Reconciler) nodeID() string {
	if strings.TrimSpace(r.NodeID) != "" {
		return r.NodeID
	}
	return "default"
}

func stableWorkloadID(ws domain.Workspace) string {
	if strings.TrimSpace(ws.WorkloadID) != "" {
		return ws.WorkloadID
	}
	return ws.ID
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func truncate(value string, max int) string {
	value = strings.TrimSpace(value)
	if max <= 0 || len(value) <= max {
		return value
	}
	return value[:max]
}
