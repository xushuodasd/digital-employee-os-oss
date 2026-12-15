package main

import (
	"context"
	"encoding/json"

	"github.com/deos/control-plane/internal/cloudagent/dialog"
	"github.com/deos/control-plane/internal/cloudagent/dialogstore"
	"github.com/deos/control-plane/internal/domain"
)

type personalAppDraftWriter struct {
	store *dialogstore.Store
}

func (w personalAppDraftWriter) RecordPersonalAppDraft(ctx context.Context, draft dialog.PersonalAppDraft) error {
	definition, err := json.Marshal(draft.Definition)
	if err != nil {
		return err
	}
	_, err = w.store.SavePersonalAppDraft(ctx, draft.Job, definition)
	return err
}

func (w personalAppDraftWriter) RecordProgramAppDraft(ctx context.Context, job dialog.Job, definition domain.PersonalProgramDefinition) error {
	_, err := w.store.SaveProgramAppDraft(ctx, job, definition)
	return err
}
