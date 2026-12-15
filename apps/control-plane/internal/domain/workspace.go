package domain

import "time"

const (
	WorkspaceKindPersonal = "personal"
	WorkspaceKindTeam     = "team"

	WorkspaceDesiredRunning = "running"
	WorkspaceDesiredStopped = "stopped"

	WorkspaceObservedStopped  = "stopped"
	WorkspaceObservedStarting = "starting"
	WorkspaceObservedReady    = "ready"
	WorkspaceObservedStopping = "stopping"
	WorkspaceObservedError    = "error"

	WorkspaceRuntimeInteractiveDefault = "interactive-default"

	WorkspaceMemberRoleOwner  = "owner"
	WorkspaceMemberRoleMember = "member"
)

// WorkspaceMembership grants a user access to a team workspace.
type WorkspaceMembership struct {
	OrgID       string    `json:"orgId"`
	WorkspaceID string    `json:"workspaceId"`
	UserID      string    `json:"userId"`
	Role        string    `json:"role"`
	CreatedAt   time.Time `json:"createdAt"`
}

// WorkspaceWebApp is an allowlisted localhost port inside a running workspace.
type WorkspaceWebApp struct {
	ID          string    `json:"id"`
	OrgID       string    `json:"orgId"`
	WorkspaceID string    `json:"workspaceId"`
	Port        int       `json:"port"`
	Label       string    `json:"label,omitempty"`
	CreatedBy   string    `json:"createdBy"`
	CreatedAt   time.Time `json:"createdAt"`
}

// WorkspaceWebSession is a short-lived authorized entry to one allowlisted port.
// The ticket is single-use and only valid for a few seconds; the entry URL points
// at an origin that is isolated from the OS origin.
type WorkspaceWebSession struct {
	ID              string    `json:"id"`
	OrgID           string    `json:"orgId"`
	WorkspaceID     string    `json:"workspaceId"`
	UserID          string    `json:"userId"`
	Port            int       `json:"port"`
	Generation      int64     `json:"generation"`
	ExpiresAt       time.Time `json:"expiresAt"`
	CreatedAt       time.Time `json:"createdAt"`
	Ticket          string    `json:"ticket,omitempty"`
	TicketExpiresAt time.Time `json:"ticketExpiresAt,omitempty"`
	Origin          string    `json:"origin,omitempty"`
	EntryURL        string    `json:"entryUrl,omitempty"`
}

// Workspace is the durable product record for a Linux interactive workspace.
type Workspace struct {
	ID               string     `json:"id"`
	OrgID            string     `json:"orgId"`
	Kind             string     `json:"kind"`
	OwnerUserID      string     `json:"ownerUserId,omitempty"`
	RuntimeProfileID string     `json:"runtimeProfileId"`
	DesiredState     string     `json:"desiredState"`
	ObservedState    string     `json:"observedState"`
	NodeID           string     `json:"nodeId,omitempty"`
	WorkloadID       string     `json:"workloadId,omitempty"`
	VolumeID         string     `json:"volumeId,omitempty"`
	Generation       int64      `json:"generation"`
	ObservedGen      int64      `json:"observedGeneration"`
	LastError        string     `json:"lastError,omitempty"`
	LastActivityAt   *time.Time `json:"lastActivityAt,omitempty"`
	CreatedAt        time.Time  `json:"createdAt"`
	UpdatedAt        time.Time  `json:"updatedAt"`
}

// WorkspaceObservation is applied by the reconciler after talking to a node.
type WorkspaceObservation struct {
	// ExpectedGeneration is the intent the node operation was based on.
	// Intermediate and failed observations may retain an earlier ObservedGen.
	ExpectedGeneration int64
	ObservedState      string
	ObservedGen        int64
	NodeID             string
	WorkloadID         string
	VolumeID           string
	LastError          string
	Ready              bool
}
