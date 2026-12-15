package programapp

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash/crc32"
	"mime"
	"net"
	"net/http"
	"net/url"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/google/uuid"
)

const readyTimeout = 12 * time.Second

// Node deletion stops the container, removes it, and releases its network.
const temporaryCleanupTimeout = 20 * time.Second

// Check pins the exact source to an immutable snapshot and runs the real
// program in a temporary workload. Preview or release cannot use its source
// until both startup endpoints have been observed through the node proxy.
func (s *Service) Check(ctx context.Context, p Project) (string, error) {
	if err := p.validate(); err != nil {
		return "", err
	}
	files, digest, err := s.snapshot(ctx, p, p.draft(), false)
	if errors.Is(err, nodeagent.ErrNotFound) {
		return "", fmt.Errorf("%w: write main.py before checking", ErrInvalid)
	}
	if err != nil {
		return "", err
	}
	source, err := s.provision(ctx, p, p.source(digest), maxSourceBytes, sourceInodes)
	if err != nil {
		return "", err
	}
	for _, file := range files {
		if err := s.writeImmutable(ctx, p, source.ID, file.name, file.data); err != nil {
			return "", err
		}
	}
	checkID := "qy-test-" + uuid.NewString()
	spec := s.workload(p, checkID, digest, source.Path, "", s.resolveProgramAI(ctx, p))
	cleaned := false
	defer func() {
		if !cleaned {
			_ = s.removeTemporaryWorkload(ctx, checkID, p.OrgID)
		}
	}()
	if _, err := s.client.CreateWorkload(ctx, spec); err != nil {
		return "", err
	}
	if err := s.awaitReady(ctx, p, checkID); err != nil {
		return "", err
	}
	if err := s.removeTemporaryWorkload(ctx, checkID, p.OrgID); err != nil {
		return "", err
	}
	cleaned = true
	if err := s.writeImmutable(ctx, p, source.ID, checkStamp, []byte(digest)); err != nil {
		return "", err
	}
	return digest, nil
}

func (s *Service) removeTemporaryWorkload(ctx context.Context, id, orgID string) error {
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), temporaryCleanupTimeout)
	defer cancel()
	err := s.client.DeleteWorkload(cleanup, id, orgID)
	if errors.Is(err, nodeagent.ErrNotFound) {
		return nil
	}
	return err
}

// Start opens a checked source version with data that survives both workload
// restarts and version changes. It never mounts the writable draft or the
// interactive workspace volume.
func (s *Service) Start(ctx context.Context, p Project, digest string) (string, error) {
	return s.start(ctx, p, digest, false)
}

// StartPreview opens the checked source in a separate workload with disposable
// data. Only Start can attach the published app's persistent data volume.
func (s *Service) StartPreview(ctx context.Context, p Project, digest string) (string, error) {
	return s.start(ctx, p, digest, true)
}

// RemoveVersionWorkloads stops a version's preview and published workloads
// without touching the project's source, persistent data or workspace AI key.
func (s *Service) RemoveVersionWorkloads(ctx context.Context, p Project, digest string) error {
	if err := p.validate(); err != nil {
		return err
	}
	sum, err := hex.DecodeString(digest)
	if err != nil || len(sum) != sha256.Size || hex.EncodeToString(sum) != digest {
		return fmt.Errorf("%w: invalid stored program digest", ErrInvalid)
	}
	for _, prefix := range []string{"qy-preview-", "qy-app-"} {
		id := p.key(prefix, p.VersionID, digest)
		view, err := s.client.GetWorkload(ctx, id, p.OrgID)
		if errors.Is(err, nodeagent.ErrNotFound) {
			continue
		}
		if err != nil {
			return err
		}
		spec := view.Spec
		if spec.ID != id || spec.OrgID != p.OrgID || spec.AppID != "qiyao-web-program" ||
			spec.Labels["deos.workspaceId"] != p.WorkspaceID || spec.Labels["deos.programId"] != p.AppID ||
			spec.Labels["deos.programVersion"] != p.VersionID || spec.Labels["deos.programDigest"] != digest {
			return fmt.Errorf("%w: workload does not belong to this program version", ErrInvalid)
		}
		if err := s.client.DeleteWorkload(ctx, id, p.OrgID); err != nil && !errors.Is(err, nodeagent.ErrNotFound) {
			return err
		}
	}
	return nil
}

// SeedDraft copies only verified source files into a new private draft for
// this app. It never copies the check stamp, preview data, or published data.
func (s *Service) SeedDraft(ctx context.Context, p Project, baseVersionID, digest string) ([]string, error) {
	if err := p.validate(); err != nil {
		return nil, err
	}
	if p.VersionID == baseVersionID {
		return nil, fmt.Errorf("%w: the draft requires a new version", ErrInvalid)
	}
	base := p
	base.VersionID = baseVersionID
	_, files, err := s.checkedSource(ctx, base, digest)
	if err != nil {
		return nil, err
	}
	draft, err := s.provision(ctx, p, p.draft(), maxSourceBytes, sourceInodes)
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(files))
	for _, file := range files {
		if err := s.writeImmutable(ctx, p, draft.ID, file.name, file.data); err != nil {
			return nil, err
		}
		names = append(names, file.name)
	}
	return names, nil
}

func (s *Service) checkedSource(ctx context.Context, p Project, digest string) (nodeagent.VolumeView, []programFile, error) {
	if err := p.validate(); err != nil {
		return nodeagent.VolumeView{}, nil, err
	}
	sum, err := hex.DecodeString(digest)
	if err != nil || len(sum) != 32 || hex.EncodeToString(sum) != digest {
		return nodeagent.VolumeView{}, nil, fmt.Errorf("%w: a checked version digest is required", ErrInvalid)
	}
	sourceID := p.source(digest)
	source, err := s.client.GetVolume(ctx, sourceID, p.OrgID)
	if errors.Is(err, nodeagent.ErrNotFound) {
		return nodeagent.VolumeView{}, nil, fmt.Errorf("%w: this source version has not passed the startup check", ErrInvalid)
	}
	if err != nil {
		return nodeagent.VolumeView{}, nil, err
	}
	source, err = validateVolume(source, p, sourceID, maxSourceBytes, sourceInodes)
	if err != nil {
		return nodeagent.VolumeView{}, nil, err
	}
	stamp, err := s.read(ctx, p, source.ID, checkStamp)
	if errors.Is(err, nodeagent.ErrNotFound) {
		return nodeagent.VolumeView{}, nil, fmt.Errorf("%w: this source version has not passed the startup check", ErrInvalid)
	}
	if err != nil {
		return nodeagent.VolumeView{}, nil, err
	}
	if string(stamp) != digest {
		return nodeagent.VolumeView{}, nil, fmt.Errorf("%w: this source version has not passed the startup check", ErrInvalid)
	}
	files, actual, err := s.snapshot(ctx, p, source.ID, true)
	if err != nil {
		return nodeagent.VolumeView{}, nil, err
	}
	if actual != digest {
		return nodeagent.VolumeView{}, nil, fmt.Errorf("%w: checked source has changed", ErrInvalid)
	}
	return source, files, nil
}

func (s *Service) start(ctx context.Context, p Project, digest string, preview bool) (string, error) {
	source, _, err := s.checkedSource(ctx, p, digest)
	if err != nil {
		return "", err
	}
	// Every lifecycle path (check, preview, published) must exercise the same
	// AI environment so a check can never pass in a container that differs from
	// the one that will serve users.
	ai := s.resolveProgramAI(ctx, p)
	previewID := p.key("qy-preview-", p.VersionID, digest)
	previewSpec := s.workload(p, previewID, digest, source.Path, "", ai)
	spec := previewSpec
	var beforeStart func() error
	if !preview {
		if err := s.client.RequirePersonalProgramSingleWriter(ctx); err != nil {
			return "", err
		}
		data, err := s.provision(ctx, p, p.data(), dataBytes, dataInodes)
		if err != nil {
			return "", err
		}
		spec = s.workload(p, p.key("qy-app-", p.VersionID, digest), digest, source.Path, data.Path, ai)
		beforeStart = func() error { return s.removePreview(ctx, previewSpec) }
	}
	// Keep the same preview from being recreated between cleanup and published
	// startup. Readiness probes do not need to hold this lock.
	lock := &s.startLocks[crc32.ChecksumIEEE([]byte(previewID))%uint32(len(s.startLocks))]
	lock.Lock()
	err = s.ensureWorkload(ctx, spec, beforeStart, ai)
	lock.Unlock()
	if err != nil {
		return "", err
	}
	if err := s.awaitReady(ctx, p, spec.ID); err != nil {
		return "", err
	}
	return spec.ID, nil
}

func (s *Service) removePreview(ctx context.Context, spec nodeagent.WorkloadSpec) error {
	view, err := s.client.GetWorkload(ctx, spec.ID, spec.OrgID)
	if errors.Is(err, nodeagent.ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if !sameProgramIdentity(view.Spec, spec) {
		return fmt.Errorf("%w: workload does not match the checked program preview", ErrInvalid)
	}
	return s.removeTemporaryWorkload(ctx, spec.ID, spec.OrgID)
}

// programAIStatus records why AI access is or is not present. A transient
// resolution failure must never strip AI from an already-running program.
type programAIStatus int

const (
	// programAIActive means env and egress are populated.
	programAIActive programAIStatus = iota
	// programAIDisabled means AI is definitely unavailable: not configured, or
	// the node explicitly reports that it does not support program egress.
	programAIDisabled
	// programAITransient means the AI endpoint could not be resolved now, for
	// example a node call or key lookup error. Existing AI access is preserved.
	programAITransient
)

// programAI carries the resolved AI environment and single egress rule for one
// program workload. The zero value means AI access is disabled.
type programAI struct {
	status programAIStatus
	env    map[string]string
	egress *nodeagent.EgressRule
}

// resolveProgramAI resolves the AI access for a program container. Missing
// deployment settings or an explicitly unsupported node disable AI; a retryable
// failure is recorded as transient so an existing AI workload keeps working.
// Either way a new program still starts without AI environment.
func (s *Service) resolveProgramAI(ctx context.Context, p Project) programAI {
	if s.AIKeys == nil || strings.TrimSpace(s.AIProxyURL) == "" {
		return programAI{status: programAIDisabled}
	}
	if err := s.client.RequireProgramAIEgress(ctx); err != nil {
		if errors.Is(err, nodeagent.ErrProgramAIEgressUnsupported) {
			s.logAISkip(p, "node does not enable program AI egress", err)
			return programAI{status: programAIDisabled}
		}
		s.logAISkip(p, "could not verify node program AI egress", err)
		return programAI{status: programAITransient}
	}
	host, port, err := aiProxyTarget(s.AIProxyURL)
	if err != nil {
		s.logAISkip(p, "AI proxy URL is not a literal IPv4 endpoint", err)
		return programAI{status: programAITransient}
	}
	token, err := s.AIKeys.EnsureDefault(ctx, p.OrgID, p.WorkspaceID)
	if err != nil {
		s.logAISkip(p, "program AI default key is unavailable", err)
		return programAI{status: programAITransient}
	}
	env := map[string]string{
		"DEOS_AI_BASE_URL": s.AIProxyURL,
		"DEOS_AI_API_KEY":  token,
	}
	if p.ProgramID != "" {
		env["DEOS_PROGRAM_ID"] = p.ProgramID
	}
	if model := strings.TrimSpace(s.AIDefaultModel); model != "" {
		env["DEOS_AI_MODEL"] = model
	}
	return programAI{
		status: programAIActive,
		env:    env,
		egress: &nodeagent.EgressRule{
			CIDR: host + "/32", Protocol: "tcp", Ports: []int{port},
		},
	}
}

// aiProxyTarget extracts the literal IPv4 host and port that the node's single
// program egress rule must match exactly.
func aiProxyTarget(raw string) (string, int, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", 0, err
	}
	host := parsed.Hostname()
	ip := net.ParseIP(host)
	if ip == nil || ip.To4() == nil || strings.Contains(host, ":") {
		return "", 0, fmt.Errorf("AI proxy host %q is not a literal IPv4 address", host)
	}
	port, err := strconv.Atoi(parsed.Port())
	if err != nil || port < 1 || port > 65535 {
		return "", 0, fmt.Errorf("AI proxy port is not valid")
	}
	return ip.To4().String(), port, nil
}

// logAISkip records why AI access was not injected. It never records the token.
func (s *Service) logAISkip(p Project, reason string, err error) {
	if s.Logger == nil {
		return
	}
	args := []any{
		"org_id", p.OrgID, "workspace_id", p.WorkspaceID, "program_id", p.AppID, "reason", reason,
	}
	if err != nil {
		args = append(args, "err", err)
	}
	s.Logger.Warn("program AI environment not injected", args...)
}

func (s *Service) workload(p Project, id, digest, source, data string, ai programAI) nodeagent.WorkloadSpec {
	env := map[string]string{"QY_APP_PORT": strconv.Itoa(Port), "QY_DATA_DIR": "/data"}
	for key, value := range ai.env {
		env[key] = value
	}
	policy := &nodeagent.NetworkPolicy{Mode: "isolated"}
	if ai.egress != nil {
		policy.Egress = []nodeagent.EgressRule{*ai.egress}
	}
	spec := nodeagent.WorkloadSpec{
		ID: id, OrgID: p.OrgID, AppID: "qiyao-web-program",
		Command:       []string{"python3", "-B", "/program/main.py"},
		Env:           env,
		MemoryLimitMB: 128, CPUQuotaMillis: 250,
		RestartPolicy: "never",
		Labels: map[string]string{
			"deos.workspaceId": p.WorkspaceID, "deos.programId": p.AppID,
			"deos.programVersion": p.VersionID, "deos.programDigest": digest,
		},
		Container: &nodeagent.ContainerSpec{
			Image: s.image, User: "65532:65532", ReadOnlyRootfs: true,
			SecurityProfile: "isolated-program",
			NetworkPolicy:   policy,
			Mounts:          []nodeagent.ContainerMount{{Source: source, Target: "/program", ReadOnly: true}},
			Tmpfs:           []string{"/tmp:rw,nosuid,nodev,noexec,size=8m,mode=1777"},
		},
	}
	if data == "" {
		spec.Container.Tmpfs = append(spec.Container.Tmpfs, "/data:rw,nosuid,nodev,noexec,size=8m,uid=65532,gid=65532,mode=0700")
	} else {
		spec.RestartPolicy, spec.MaxRestarts = "on-failure", 2
		spec.Container.Mounts = append(spec.Container.Mounts, nodeagent.ContainerMount{Source: data, Target: "/data"})
	}
	return spec
}

func (s *Service) ensureWorkload(
	ctx context.Context, spec nodeagent.WorkloadSpec, beforeStart func() error, ai programAI,
) error {
	view, err := s.client.GetWorkload(ctx, spec.ID, spec.OrgID)
	if errors.Is(err, nodeagent.ErrNotFound) {
		if beforeStart != nil {
			if err := beforeStart(); err != nil {
				return err
			}
			beforeStart = nil
		}
		view, err = s.client.CreateWorkload(ctx, spec)
		if errors.Is(err, nodeagent.ErrConflict) {
			view, err = s.client.GetWorkload(ctx, spec.ID, spec.OrgID)
		}
	}
	if err != nil {
		return err
	}
	if !sameProgramIdentity(view.Spec, spec) {
		return fmt.Errorf("%w: workload does not match the checked program", ErrInvalid)
	}
	// Only AI-driven fields may differ from the running workload. Recreate so
	// enabling or disabling AI, a credential refresh, a model change, or an
	// egress transition converges, while the source snapshot and data volumes
	// survive. A transient resolution failure keeps the running AI configuration
	// instead of replacing it with the zero-egress request.
	if programAIAccessChanged(view.Spec, spec) && !(ai.status == programAITransient && hasProgramAI(view.Spec)) {
		if beforeStart != nil {
			if err := beforeStart(); err != nil {
				return err
			}
			beforeStart = nil
		}
		if err := s.client.DeleteWorkload(ctx, spec.ID, spec.OrgID); err != nil && !errors.Is(err, nodeagent.ErrNotFound) {
			return fmt.Errorf("recreate program workload for AI access change: %w", err)
		}
		view, err = s.client.CreateWorkload(ctx, spec)
		if errors.Is(err, nodeagent.ErrConflict) {
			view, err = s.client.GetWorkload(ctx, spec.ID, spec.OrgID)
		}
		if err != nil {
			return err
		}
		if !sameProgramIdentity(view.Spec, spec) {
			return fmt.Errorf("%w: workload does not match the checked program", ErrInvalid)
		}
	}
	if view.Status == "running" || view.Status == "starting" {
		return nil
	}
	if beforeStart != nil {
		if err := beforeStart(); err != nil {
			return err
		}
	}
	_, err = s.client.StartWorkload(ctx, spec.ID, spec.OrgID)
	if errors.Is(err, nodeagent.ErrConflict) {
		current, getErr := s.client.GetWorkload(ctx, spec.ID, spec.OrgID)
		if getErr == nil && sameProgramIdentity(current.Spec, spec) &&
			(current.Status == "running" || current.Status == "starting") {
			return nil
		}
	}
	return err
}

// sameProgramIdentity compares every field except the AI-driven environment
// and egress. Any other difference is genuine spec tampering and invalid.
func sameProgramIdentity(current, requested nodeagent.WorkloadSpec) bool {
	return current.ID == requested.ID && current.OrgID == requested.OrgID &&
		current.AppID == requested.AppID && slices.Equal(current.Command, requested.Command) &&
		sameProgramEnv(current.Env, requested.Env) && reflect.DeepEqual(current.Labels, requested.Labels) &&
		sameProgramContainer(current.Container, requested.Container)
}

// sameProgramContainer compares containers while ignoring only the egress rule.
func sameProgramContainer(current, requested *nodeagent.ContainerSpec) bool {
	if current == nil || requested == nil {
		return current == nil && requested == nil
	}
	a, b := *current, *requested
	a.NetworkPolicy = programNetworkMode(a.NetworkPolicy)
	b.NetworkPolicy = programNetworkMode(b.NetworkPolicy)
	return reflect.DeepEqual(a, b)
}

func programNetworkMode(policy *nodeagent.NetworkPolicy) *nodeagent.NetworkPolicy {
	if policy == nil {
		return nil
	}
	return &nodeagent.NetworkPolicy{Mode: policy.Mode}
}

// sameProgramEnv compares program environments while ignoring the injected AI
// values. A credential rotation must not look like an immutable spec change.
func sameProgramEnv(current, requested map[string]string) bool {
	return reflect.DeepEqual(withoutProgramAIEnv(current), withoutProgramAIEnv(requested))
}

func withoutProgramAIEnv(env map[string]string) map[string]string {
	filtered := make(map[string]string, len(env))
	for key, value := range env {
		if isProgramAIEnv(key) {
			continue
		}
		filtered[key] = value
	}
	return filtered
}

func programAIEnv(env map[string]string) map[string]string {
	filtered := make(map[string]string)
	for key, value := range env {
		if isProgramAIEnv(key) {
			filtered[key] = value
		}
	}
	return filtered
}

func isProgramAIEnv(key string) bool {
	return strings.HasPrefix(key, "DEOS_AI_") || key == "DEOS_PROGRAM_ID"
}

func programEgress(container *nodeagent.ContainerSpec) []nodeagent.EgressRule {
	if container == nil || container.NetworkPolicy == nil {
		return nil
	}
	return container.NetworkPolicy.Egress
}

func hasProgramAI(spec nodeagent.WorkloadSpec) bool {
	return len(programAIEnv(spec.Env)) > 0 || len(programEgress(spec.Container)) > 0
}

// programAIAccessChanged reports whether any AI-driven value differs: the
// DEOS_AI_* / DEOS_PROGRAM_ID environment or the isolated egress rule. Both
// enabling and disabling AI, a credential or model change, and a zero/single
// egress transition drive a recreate.
func programAIAccessChanged(current, requested nodeagent.WorkloadSpec) bool {
	if !reflect.DeepEqual(programAIEnv(current.Env), programAIEnv(requested.Env)) {
		return true
	}
	return !reflect.DeepEqual(programEgress(current.Container), programEgress(requested.Container))
}

func (s *Service) awaitReady(ctx context.Context, p Project, id string) error {
	readyCtx, cancel := context.WithTimeout(ctx, readyTimeout)
	defer cancel()
	ticker := time.NewTicker(150 * time.Millisecond)
	defer ticker.Stop()
	for {
		probeCtx, stop := context.WithTimeout(readyCtx, 1500*time.Millisecond)
		status, _, _, err := s.client.ProbeWorkloadWeb(probeCtx, id, p.OrgID, Port, "/healthz")
		stop()
		if err == nil && status == http.StatusOK {
			return s.checkPage(readyCtx, p, id)
		}
		if err == nil && status != http.StatusBadGateway && status != http.StatusServiceUnavailable &&
			status != http.StatusGatewayTimeout && status != http.StatusConflict {
			return fmt.Errorf("%w: GET /healthz returned %d; return HTTP 200 when ready", ErrCheckFailed, status)
		}
		select {
		case <-readyCtx.Done():
			if err := ctx.Err(); err != nil {
				return err
			}
			return fmt.Errorf("%w: main.py did not become ready on port %d; bind to 0.0.0.0 and serve /healthz", ErrCheckFailed, Port)
		case <-ticker.C:
		}
	}
}

func (s *Service) checkPage(ctx context.Context, p Project, id string) error {
	status, contentType, size, err := s.client.ProbeWorkloadWeb(ctx, id, p.OrgID, Port, "/")
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		return fmt.Errorf("%w: the page did not respond", ErrCheckFailed)
	}
	mediaType, _, _ := mime.ParseMediaType(contentType)
	if status != http.StatusOK || mediaType != "text/html" || size == 0 || size > 256<<10 {
		return fmt.Errorf("%w: GET / must return a non-empty HTML page up to 256 KiB (HTTP %d)", ErrCheckFailed, status)
	}
	return nil
}
