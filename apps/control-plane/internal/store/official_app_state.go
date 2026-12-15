package store

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/domain"
)

var (
	ErrOfficialAppAccountUnavailable = errors.New("account is unavailable")
	ErrOfficialAppSubscription       = errors.New("app subscription is not active")
)

func isOfficialStateAppID(appID string) bool {
	return strings.HasPrefix(appID, "official-") && len(appID) > len("official-")
}

func initialOfficialAppState() domain.OfficialAppUserState {
	return domain.OfficialAppUserState{Data: json.RawMessage(`{}`)}
}

func validateOfficialAppState(state domain.OfficialAppUserState) error {
	if len(state.Data) > domain.OfficialAppStateMaxBytes {
		return ErrPayloadTooLarge
	}
	data := bytes.TrimSpace(state.Data)
	if state.Revision < 0 || len(data) == 0 || data[0] != '{' || !utf8.Valid(state.Data) || !json.Valid(state.Data) {
		return ErrValidation
	}
	return nil
}
