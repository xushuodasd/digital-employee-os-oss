package store

import (
	"context"
	"errors"

	"github.com/deos/control-plane/internal/domain"
)

var (
	ErrPilotRequired        = errors.New("pilot activation required")
	ErrPilotExpired         = errors.New("pilot has expired")
	ErrPilotWallet          = errors.New("pilot credits require approval")
	ErrPilotSeatLimit       = errors.New("pilot seat limit reached")
	ErrPilotCreditLimit     = errors.New("pilot credit limit exceeded")
	ErrPilotCreditPending   = errors.New("pilot credit request already pending")
	ErrPilotCreditNotNeeded = errors.New("pilot credit request requires insufficient balance")
)

// PilotStore shares the organization wallet and its transaction with the pilot
// state. Its operations always receive an explicit destination tenant.
type PilotStore interface {
	PilotStatus(ctx context.Context, orgID, userID string, admin bool) (domain.PilotStatus, error)
	CheckPilotAdmission(ctx context.Context, orgID, userID string, enforce bool) error
	ListPilotInvites(ctx context.Context, orgID string) ([]domain.PilotInvite, error)
	CreatePilotInvite(ctx context.Context, orgID, actorID, userID, tier, traceID string, digest []byte, grantPoints int64) (domain.PilotInvite, error)
	RevokePilotInvite(ctx context.Context, orgID, actorID, inviteID, traceID string) error
	RedeemPilotInvite(ctx context.Context, orgID, userID, traceID string, digest []byte, admin bool) (domain.PilotStatus, error)
	PilotCreditRequests(ctx context.Context, orgID, actorID string, admin, operator bool) ([]domain.PilotCreditRequest, error)
	CreatePilotCreditRequest(ctx context.Context, orgID, actorID, key, reason, traceID string, amount int64, admin bool) (domain.PilotCreditRequest, bool, error)
	DecidePilotCreditRequest(ctx context.Context, orgID, actorID, requestID, traceID string, decision domain.PilotCreditDecision) (domain.PilotCreditRequest, error)
}
