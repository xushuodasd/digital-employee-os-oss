package dialog

import "errors"

// Sentinel errors are fixed and safe to map to a failed run. Underlying
// database, provider, and workspace diagnostics are never included.
var (
	ErrLeaseLost      = errors.New("agent run lease is no longer active")
	ErrAuthorization  = errors.New("agent run authorization is no longer valid")
	ErrPilotAdmission = errors.New("qiyao pilot admission is not available")
	ErrPersistence    = errors.New("agent run state could not be persisted")
	ErrWorkspace      = errors.New("workspace storage is not available")
	ErrNoUserMessage  = errors.New("conversation has no user message")
	ErrInvalidAction  = errors.New("model response is not a valid action")
	ErrStepLimit      = errors.New("agent reached the model call limit without a final reply")
	ErrModelFailed    = errors.New("model request failed")
)
