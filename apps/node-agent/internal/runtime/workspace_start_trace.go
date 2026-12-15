package runtime

import (
	"log/slog"
	"time"
)

// Fixed workspace start trace outcomes. The trace deliberately records only
// this vocabulary so it can be enabled on a node without leaking workload,
// tenant, image, command or path details.
const (
	workspaceStartOutcomeStarted     = "started"
	workspaceStartOutcomeRejected    = "rejected"
	workspaceStartOutcomeCNIFailed   = "cni_failed"
	workspaceStartOutcomeStartFailed = "start_failed"
)

// workspaceStartTrace measures the server-side stages of one ordinary
// workspace container start. It is created only when the operator opts in with
// DEOS_NODE_WORKSPACE_START_TRACE=1 and is emitted after the manager lock is
// released.
type workspaceStartTrace struct {
	startedAt time.Time
	armed     bool
	outcome   string

	lockWait time.Duration

	cniEnsure   time.Duration
	cniMeasured bool

	containerStart    time.Duration
	containerMeasured bool
}

func newWorkspaceStartTrace() *workspaceStartTrace {
	return &workspaceStartTrace{startedAt: time.Now(), outcome: workspaceStartOutcomeRejected}
}

// traceableWorkspaceStart reports whether a spec launches an ordinary
// workspace container. Disposable browser captures and exec workloads are not
// traced.
func traceableWorkspaceStart(spec Spec) bool {
	return spec.Container != nil && !spec.Container.BrowserSnapshot
}

func (t *workspaceStartTrace) recordLockAcquired() {
	if t != nil {
		t.lockWait = time.Since(t.startedAt)
	}
}

func (t *workspaceStartTrace) recordCNIEnsure(elapsed time.Duration) {
	if t != nil {
		t.cniEnsure = elapsed
		t.cniMeasured = true
	}
}

func (t *workspaceStartTrace) recordContainerStart(elapsed time.Duration) {
	if t != nil {
		t.containerStart = elapsed
		t.containerMeasured = true
	}
}

func (t *workspaceStartTrace) setOutcome(outcome string) {
	if t != nil {
		t.outcome = outcome
	}
}

func (t *workspaceStartTrace) emit(logger *slog.Logger) {
	if t == nil || !t.armed || logger == nil {
		return
	}
	logger.Info("workspace container start trace",
		"lock_wait_ms", durationMillis(t.lockWait),
		"cni_ensure_ms", measuredMillis(t.cniEnsure, t.cniMeasured),
		"container_start_ms", measuredMillis(t.containerStart, t.containerMeasured),
		"total_ms", durationMillis(time.Since(t.startedAt)),
		"outcome", t.outcome,
	)
}

func durationMillis(elapsed time.Duration) float64 {
	return float64(elapsed) / float64(time.Millisecond)
}

func measuredMillis(elapsed time.Duration, measured bool) float64 {
	if !measured {
		return -1
	}
	return durationMillis(elapsed)
}
