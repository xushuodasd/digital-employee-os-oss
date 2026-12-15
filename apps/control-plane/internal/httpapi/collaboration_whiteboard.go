package httpapi

import (
	"net/http"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

func (m *appHandlers) collaborationWhiteboard(w http.ResponseWriter, r *http.Request) {
	const notFound = "COLLABORATION_ROOM_NOT_FOUND"
	if claims := claimsFrom(r.Context()); claims != nil && claims.OrgID != r.PathValue("orgId") {
		m.writeStoreError(w, r, store.ErrNotFound, notFound)
		return
	}
	scope, ok := m.collaborationRoomScope(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	var board domain.CollaborationWhiteboard
	var err error
	if r.Method == http.MethodPut {
		// Both endpoints use the same strict revision/data envelope. A bad
		// envelope cannot tell an outsider whether the room exists.
		input, decodeErr := decodeOfficialAppState(http.MaxBytesReader(w, r.Body, domain.OfficialAppStateMaxBytes))
		if decodeErr == nil {
			board, err = m.store.SaveCollaborationWhiteboard(ctx, scope, domain.CollaborationWhiteboard(input))
		} else {
			_, err = m.store.GetCollaborationWhiteboard(ctx, scope)
			if err == nil {
				err = decodeErr
			}
		}
	} else {
		board, err = m.store.GetCollaborationWhiteboard(ctx, scope)
	}
	if err != nil {
		m.writeStoreError(w, r, err, notFound)
		return
	}
	writeJSON(w, http.StatusOK, board)
}
