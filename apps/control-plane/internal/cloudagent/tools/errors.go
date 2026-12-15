package tools

import "errors"

var (
	// ErrInvalidScope reports a scope that is not a trusted, complete run snapshot.
	ErrInvalidScope = errors.New("invalid cloud agent tool scope")
	// ErrToolNotAllowed reports a tool outside the selected skill's allowlist.
	ErrToolNotAllowed = errors.New("tool is not allowed for this skill")
	// ErrInvalidArgs reports malformed, unknown, or out-of-bounds arguments.
	ErrInvalidArgs = errors.New("invalid tool arguments")
	// ErrToolUnavailable reports a dependency the trusted deployment did not configure.
	ErrToolUnavailable = errors.New("tool is not configured")
	// ErrNetworkDenied reports an external operation incompatible with the live workspace policy.
	ErrNetworkDenied = errors.New("workspace network policy blocks this operation")
	// ErrArtifactConflict reports an existing artifact with different content.
	// The broker never overwrites it.
	ErrArtifactConflict = errors.New("artifact already exists with different content")
	// ErrDeliveryUnknown reports a mail intent whose outcome cannot be verified.
	// Integrators must surface this for reconciliation and must never resend.
	ErrDeliveryUnknown = errors.New("mail delivery outcome is unknown")
)
