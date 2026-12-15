// Package dialog implements the conversational execution loop for 七曜巡星
// (Xunxing). A worker claims a durable dialog job, revalidates the owner,
// workspace, node, lease, and pilot admission, then lets the configured
// official model inspect the workspace, create bounded artifacts and search
// administrator-approved feeds when the workspace network policy allows it.
//
// The package deliberately owns no durable schema and no provider credentials.
// The durable queue is injected through Store and workspace access through
// Directory and nodeagent.Volumes. Every model turn is a non-streaming
// invocation of the tenant's official catalog through the trusted internal
// gateway or the managed public Qiyao account route, which own metering and
// settlement. Unit tests can drive the business loop with in-memory boundaries
// and never need PostgreSQL.
package dialog

import (
	"context"
	"time"

	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
	"github.com/deos/control-plane/internal/domain"
)

// Job and Message are the durable dialog queue rows. Aliasing the store types
// keeps a single shape at the persistence boundary instead of a lossy
// conversion, so the worker can consume dialogstore.Store directly.
type (
	Job     = dialogstore.Job
	Message = dialogstore.Message
)

// Store is the durable dialog queue contract. The production implementation
// lives in internal/cloudagent/dialogstore; this package depends only on the
// narrow interface so the execution loop stays independently testable.
type Store interface {
	// Claim returns the next job for nodeID, or nil when no job is ready.
	Claim(ctx context.Context, nodeID string, lease time.Duration) (*Job, error)
	// Renew extends the lease. Any error means the run must stop.
	Renew(ctx context.Context, job Job, lease time.Duration) error
	// CheckLease verifies the exact job/lease/status binding.
	CheckLease(ctx context.Context, job Job) error
	// History returns the persisted conversation, including the latest user
	// message that triggered this run.
	History(ctx context.Context, job Job) ([]Message, error)
	// RecordTool appends one bounded tool observation. artifactPath is empty
	// unless the tool created an artifact.
	RecordTool(ctx context.Context, job Job, tool, content, artifactPath string) error
	// Finish marks the run succeeded or failed. It must be lease-fenced.
	Finish(ctx context.Context, job Job, status, content string) error
}

// The production durable queue satisfies the worker contract directly; the
// alias types above keep the method sets identical.
var _ Store = (*dialogstore.Store)(nil)

// Directory is the narrow read-only tenant directory used to revalidate the
// owner, personal workspace, and 七曜 pilot admission before any volume or
// model access.
type Directory interface {
	GetUser(ctx context.Context, orgID, userID string) (domain.User, error)
	GetWorkspace(ctx context.Context, orgID, workspaceID string) (domain.Workspace, error)
	// CheckPilotAdmission fails when the pilot is required and the owner has
	// no active seat. enforce mirrors QIYAO_PILOT_ENFORCE exactly as the
	// control-plane API parses it.
	CheckPilotAdmission(ctx context.Context, orgID, userID string, enforce bool) error
}

const (
	// StatusSucceeded and StatusFailed are the only terminal states this worker
	// writes. A lost lease is never reported as success.
	StatusSucceeded = "succeeded"
	StatusFailed    = "failed"
)
