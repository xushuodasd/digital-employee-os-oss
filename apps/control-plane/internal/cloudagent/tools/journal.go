package tools

import "context"

// DeliveryState is the durable state of one external delivery intent.
type DeliveryState string

const (
	// DeliverySending means an intent was recorded but no verifiable outcome
	// exists yet. A crash or timeout in this state is treated as unknown.
	DeliverySending DeliveryState = "sending"
	DeliverySent    DeliveryState = "sent"
	DeliveryFailed  DeliveryState = "failed"
	// DeliveryUnknown means the side effect may have happened. Never resend.
	DeliveryUnknown DeliveryState = "unknown"
)

// Journal records a mail intent before the irreversible side effect and its
// terminal outcome afterwards. Persistence is owned by the control plane.
//
// Acquire must atomically claim (scope.RunID, stepKey) or return the existing
// state with acquired=false. It must persist the intent before returning
// acquired=true, and must key records by both run and step. Implementations
// should verify scope.OrgID/OwnerID against the persisted run. Scope never
// carries content, so it is safe to persist.
type Journal struct {
	Acquire func(ctx context.Context, scope Scope, stepKey string) (state DeliveryState, acquired bool, err error)
	Finish  func(ctx context.Context, scope Scope, stepKey string, state DeliveryState, detail string) error
}

func (j Journal) configured() bool {
	return j.Acquire != nil && j.Finish != nil
}
