package store

import (
	"bytes"
	"context"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

type officialAppStateKey struct {
	orgID, ownerID, appID string
}

func (m *Memory) GetOfficialAppState(
	_ context.Context, orgID, ownerID, appID string,
) (domain.OfficialAppUserState, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	key := officialAppStateKey{orgID, ownerID, appID}
	if err := m.authorizeOfficialAppState(key); err != nil {
		return domain.OfficialAppUserState{}, err
	}
	current, exists := m.officialAppStates[key]
	if !exists {
		return initialOfficialAppState(), nil
	}
	current.Data = bytes.Clone(current.Data)
	return current, nil
}

func (m *Memory) SaveOfficialAppState(
	_ context.Context, orgID, ownerID, appID string, state domain.OfficialAppUserState,
) (domain.OfficialAppUserState, error) {
	if err := validateOfficialAppState(state); err != nil {
		return domain.OfficialAppUserState{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	key := officialAppStateKey{orgID, ownerID, appID}
	if err := m.authorizeOfficialAppState(key); err != nil {
		return domain.OfficialAppUserState{}, err
	}
	if m.officialAppStates[key].Revision != state.Revision {
		return domain.OfficialAppUserState{}, ErrVersionConflict
	}
	state.Revision++
	m.officialAppStates[key] = domain.OfficialAppUserState{Revision: state.Revision, Data: bytes.Clone(state.Data)}
	return state, nil
}

// authorizeOfficialAppState requires the caller to hold the store lock.
func (m *Memory) authorizeOfficialAppState(key officialAppStateKey) error {
	user, exists := m.users[key.ownerID]
	if !exists || user.OrgID != key.orgID || userStatus(user.Status) != "active" {
		return ErrOfficialAppAccountUnavailable
	}
	app := m.apps[key.appID]
	install := m.installs[installKey(key.orgID, key.appID)]
	if !isOfficialStateAppID(key.appID) || app.Distribution != "builtin" ||
		(app.Status != "published" && app.Status != "hidden") || install.Status != "installed" {
		return ErrNotFound
	}
	if app.PriceCents > 0 && !domain.AppSubscriptionActive(
		install.SubscriptionStatus, install.TrialEndsAt, install.CurrentPeriodEnd, time.Now(),
	) {
		return ErrOfficialAppSubscription
	}
	return nil
}
