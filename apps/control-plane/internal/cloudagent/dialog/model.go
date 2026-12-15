package dialog

import (
	"context"

	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
)

// ChatMessage is one official chat turn. It is the official gateway's message
// type, so the runner and the model client share one representation and no
// lossy conversion is needed at the boundary.
type ChatMessage = dialogofficial.Message

// ChatModel is the narrow official-model boundary used by the runner. The
// production implementations are dialogofficial.Client, which resolves the
// tenant's official catalog through the trusted internal gateway, and
// dialogofficial.PublicClient, which uses the managed public Qiyao account
// binding. Both invoke one non-streaming chat turn per run step, and the
// serving side owns metering and settlement, so this package never debits a
// run again.
//
// The step must be monotonically distinct per run (1..MaxCalls) and must be
// reused when the same turn is retried, because it is part of the gateway's
// Idempotency-Key.
type ChatModel interface {
	ForDialogRun(ctx context.Context, orgID, ownerID, runID string) (dialogofficial.DialogRun, error)
	ForRun(orgID, ownerID, runID string) dialogofficial.RunCompletion
}

// The production clients satisfy ChatModel. These assertions keep the
// contracts in lockstep.
var (
	_ ChatModel = (*dialogofficial.Client)(nil)
	_ ChatModel = (*dialogofficial.PublicClient)(nil)
)
