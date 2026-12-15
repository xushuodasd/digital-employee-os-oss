package httpapi

import (
	"net/http"

	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
)

type personalAppVersionRequest struct {
	repository store.PersonalAppVersionStore
	orgID      string
	ownerID    string
	appID      string
}

func (m *appHandlers) personalAppVersionScope(w http.ResponseWriter, r *http.Request) (personalAppVersionRequest, bool) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return personalAppVersionRequest{}, false
	}
	appID, err := uuid.Parse(r.PathValue("appId"))
	if err != nil {
		writeError(w, http.StatusNotFound, "PERSONAL_APP_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return personalAppVersionRequest{}, false
	}
	repository, ok := m.store.(store.PersonalAppVersionStore)
	if !ok {
		writeError(w, http.StatusServiceUnavailable, "PERSONAL_APP_VERSIONS_UNAVAILABLE",
			"personal app version storage is unavailable", traceIDFrom(r.Context()))
		return personalAppVersionRequest{}, false
	}
	return personalAppVersionRequest{repository: repository, orgID: orgID, ownerID: claims.Subject, appID: appID.String()}, true
}

func (m *appHandlers) listPersonalAppVersions(w http.ResponseWriter, r *http.Request) {
	scope, ok := m.personalAppVersionScope(w, r)
	if !ok {
		return
	}
	items, err := scope.repository.ListPersonalAppVersions(r.Context(), scope.orgID, scope.ownerID, scope.appID)
	if err != nil {
		m.writeStoreError(w, r, err, "PERSONAL_APP_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (m *appHandlers) getPersonalAppVersion(w http.ResponseWriter, r *http.Request) {
	scope, ok := m.personalAppVersionScope(w, r)
	if !ok {
		return
	}
	versionID, err := uuid.Parse(r.PathValue("versionId"))
	if err != nil {
		writeError(w, http.StatusNotFound, "PERSONAL_APP_VERSION_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	item, err := scope.repository.GetPersonalAppVersion(r.Context(), scope.orgID, scope.ownerID, scope.appID, versionID.String())
	if err != nil {
		m.writeStoreError(w, r, err, "PERSONAL_APP_VERSION_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (m *appHandlers) getPersonalAppRelease(w http.ResponseWriter, r *http.Request) {
	scope, ok := m.personalAppVersionScope(w, r)
	if !ok {
		return
	}
	release, err := scope.repository.GetPersonalAppRelease(r.Context(), scope.orgID, scope.ownerID, scope.appID)
	if err != nil {
		m.writeStoreError(w, r, err, "PERSONAL_APP_RELEASE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, release)
}

func (m *appHandlers) publishPersonalAppVersion(w http.ResponseWriter, r *http.Request) {
	scope, ok := m.personalAppVersionScope(w, r)
	if !ok {
		return
	}
	var req struct {
		VersionID         string  `json:"versionId"`
		ExpectedVersionID *string `json:"expectedVersionId"`
	}
	traceID := traceIDFrom(r.Context())
	if err := decodeJSON(w, r, &req); err != nil || req.ExpectedVersionID == nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "versionId and expectedVersionId are required", traceID)
		return
	}
	target, err := uuid.Parse(req.VersionID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "versionId must be a UUID", traceID)
		return
	}
	expected := *req.ExpectedVersionID
	if expected != "" {
		id, err := uuid.Parse(expected)
		if err != nil {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "expectedVersionId must be a UUID or empty", traceID)
			return
		}
		expected = id.String()
	}
	release, err := scope.repository.PublishPersonalAppVersion(r.Context(), scope.orgID, scope.ownerID, scope.appID, target.String(), expected, traceID)
	if err != nil {
		m.writeStoreError(w, r, err, "PERSONAL_APP_VERSION_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, release)
}
