package dialog

import (
	"context"
	"errors"

	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
)

type personalAppBuildQueue interface {
	EnqueuePersonalAppFromDialog(context.Context, Job) (dialogstore.PersonalAppTurn, error)
	HasPersonalAppForDialog(context.Context, Job) (bool, error)
	EnqueuePersonalAppRevisionFromDialog(context.Context, Job) (dialogstore.PersonalAppTurn, error)
}

type appSubmission func(context.Context) (string, error)

func (w *Worker) appSubmissionsForRun(ctx context.Context, job Job) (create, revise appSubmission, err error) {
	queue, ok := w.store.(personalAppBuildQueue)
	if !ok || w.personalAppDrafts == nil || isPersonalAppJob(job) {
		return nil, nil, nil
	}
	callCtx, cancel := context.WithTimeout(ctx, storeCallTimeout)
	defer cancel()
	linked, err := queue.HasPersonalAppForDialog(callCtx, job)
	if err != nil {
		return nil, nil, appQueueError(err)
	}
	create = w.submitApp(job, queue.EnqueuePersonalAppFromDialog)
	if linked {
		revise = w.submitApp(job, queue.EnqueuePersonalAppRevisionFromDialog)
	}
	return create, revise, nil
}

func (w *Worker) submitApp(job Job, enqueue func(context.Context, Job) (dialogstore.PersonalAppTurn, error)) appSubmission {
	return func(ctx context.Context) (string, error) {
		if _, _, err := w.authorize(ctx, job); err != nil {
			return "", err
		}
		callCtx, cancel := context.WithTimeout(ctx, storeCallTimeout)
		defer cancel()
		turn, err := enqueue(callCtx, job)
		if err != nil {
			return "", appQueueError(err)
		}
		return turn.BuildReceipt(), nil
	}
}

func appQueueError(err error) error {
	switch {
	case errors.Is(err, dialogstore.ErrLeaseLost):
		return ErrLeaseLost
	case errors.Is(err, dialogstore.ErrWorkspaceForbidden):
		return ErrAuthorization
	case errors.Is(err, dialogstore.ErrTurnActive), errors.Is(err, dialogstore.ErrConversationArchived), errors.Is(err, dialogstore.ErrPersonalAppNotFound):
		return err
	default:
		return ErrPersistence
	}
}
