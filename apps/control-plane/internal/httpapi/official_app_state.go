package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

func (m *appHandlers) officialAppState(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	orgID, appID := r.PathValue("orgId"), r.PathValue("appId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	var state domain.OfficialAppUserState
	var err error
	if r.Method == http.MethodPut {
		var input domain.OfficialAppUserState
		input, err = decodeOfficialAppState(http.MaxBytesReader(w, r.Body, domain.OfficialAppStateMaxBytes))
		if err == nil {
			state, err = m.store.SaveOfficialAppState(r.Context(), orgID, claims.Subject, appID, input)
		}
	} else {
		state, err = m.store.GetOfficialAppState(r.Context(), orgID, claims.Subject, appID)
	}

	traceID := traceIDFrom(r.Context())
	switch {
	case err == nil:
		writeJSON(w, http.StatusOK, state)
	case errors.Is(err, store.ErrPayloadTooLarge):
		writeError(w, http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE", "request exceeds 256 KiB", traceID)
	case errors.Is(err, store.ErrOfficialAppAccountUnavailable):
		writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "account is unavailable", traceID)
	case errors.Is(err, store.ErrOfficialAppSubscription):
		writeError(w, http.StatusPaymentRequired, "SUBSCRIPTION_REQUIRED", "app subscription is not active", traceID)
	case errors.Is(err, store.ErrVersionConflict):
		writeError(w, http.StatusConflict, "APP_STATE_CONFLICT", "app state changed; reload the current revision", traceID)
	default:
		m.writeStoreError(w, r, err, "APP_NOT_FOUND")
	}
}

func decodeOfficialAppState(body io.Reader) (domain.OfficialAppUserState, error) {
	var state domain.OfficialAppUserState
	payload, err := io.ReadAll(body)
	var sizeError *http.MaxBytesError
	if errors.As(err, &sizeError) {
		return state, store.ErrPayloadTooLarge
	}
	if err != nil || !utf8.Valid(payload) {
		return state, store.ErrValidation
	}
	decoder := json.NewDecoder(bytes.NewReader(payload))
	start, err := decoder.Token()
	if err != nil || start != json.Delim('{') {
		return state, store.ErrValidation
	}
	var revision *int64
	for decoder.More() {
		key, err := decoder.Token()
		if err != nil {
			return state, store.ErrValidation
		}
		switch {
		case key == "revision" && revision == nil:
			if err := decoder.Decode(&revision); err != nil || revision == nil {
				return state, store.ErrValidation
			}
		case key == "data" && state.Data == nil:
			if err := decoder.Decode(&state.Data); err != nil {
				return state, store.ErrValidation
			}
		default:
			return state, store.ErrValidation
		}
	}
	end, err := decoder.Token()
	if err != nil || end != json.Delim('}') || revision == nil || state.Data == nil {
		return state, store.ErrValidation
	}
	if _, err := decoder.Token(); err != io.EOF {
		return state, store.ErrValidation
	}
	state.Revision = *revision
	return state, nil
}
