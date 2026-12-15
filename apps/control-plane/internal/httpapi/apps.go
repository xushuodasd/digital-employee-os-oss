package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/domain"
	"github.com/deos/control-plane/internal/store"
)

type appReviewBody struct {
	Rating  int    `json:"rating"`
	Comment string `json:"comment"`
}

type appUpgradeBody struct {
	Scopes []string `json:"scopes"`
}

func (m *appHandlers) getAppDetail(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	detail, err := m.store.GetAppDetail(r.Context(), orgID, r.PathValue("appId"))
	if err != nil {
		m.writeStoreError(w, r, err, "APP_NOT_FOUND")
		return
	}
	detail.CanReview = auth.HasPermission(claims, string(domain.PermissionAppReview))
	// The contract documents arrays; nil slices must not serialize as null.
	if detail.Versions == nil {
		detail.Versions = []domain.AppVersion{}
	}
	if detail.Reviews == nil {
		detail.Reviews = []domain.AppReview{}
	}
	if detail.GrantedScopes == nil {
		detail.GrantedScopes = []string{}
	}
	writeJSON(w, http.StatusOK, detail)
}

func (m *appHandlers) createAppReview(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionAppReview)) {
		return
	}

	var body appReviewBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	comment := strings.TrimSpace(body.Comment)
	if err := domain.ValidateAppReview(body.Rating, comment); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
		return
	}

	review, err := m.store.CreateAppReview(
		r.Context(), orgID, claims.Subject, r.PathValue("appId"), traceIDFrom(r.Context()),
		body.Rating, comment,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "APP_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusCreated, review)
}

type appStatusBody struct {
	Status string `json:"status"`
}

func (m *appHandlers) listPlatformApps(w http.ResponseWriter, r *http.Request) {
	if !m.requirePermission(w, r, string(domain.PermissionPlatformAppManage)) {
		return
	}
	apps, err := m.store.ListPlatformApps(r.Context())
	if err != nil {
		m.writeStoreError(w, r, err, "NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": apps})
}

func (m *appHandlers) setPlatformAppStatus(w http.ResponseWriter, r *http.Request) {
	claims := claimsFrom(r.Context())
	if claims == nil {
		writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "missing claims", traceIDFrom(r.Context()))
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionPlatformAppManage)) {
		return
	}
	var body appStatusBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	if err := domain.ValidateAppStatus(body.Status); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
		return
	}
	app, err := m.store.SetAppStatus(
		r.Context(), claims.OrgID, claims.Subject, r.PathValue("appId"), body.Status, traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "APP_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, app)
}

func (m *appHandlers) subscribeApp(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionAppSubscribe)) {
		return
	}
	install, err := m.store.SubscribeApp(
		r.Context(), orgID, claims.Subject, r.PathValue("appId"), traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "APP_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, install)
}

func (m *appHandlers) cancelAppSubscription(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionAppUnsubscribe)) {
		return
	}
	install, err := m.store.CancelAppSubscription(
		r.Context(), orgID, claims.Subject, r.PathValue("appId"), traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "APP_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, install)
}

func (m *appHandlers) refundAppSubscription(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionAppUnsubscribe)) {
		return
	}
	install, err := m.store.RefundAppSubscription(
		r.Context(), orgID, claims.Subject, r.PathValue("appId"), traceIDFrom(r.Context()),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "APP_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, install)
}

func (m *appHandlers) upgradeApp(w http.ResponseWriter, r *http.Request) {
	orgID := r.PathValue("orgId")
	claims, ok := m.requireOrg(w, r, orgID)
	if !ok {
		return
	}
	if !m.requirePermission(w, r, string(domain.PermissionAppInstall)) {
		return
	}

	var body appUpgradeBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}

	install, err := m.store.UpgradeApp(
		r.Context(), orgID, claims.Subject, r.PathValue("appId"), traceIDFrom(r.Context()), body.Scopes,
	)
	if err != nil {
		if errors.Is(err, store.ErrConflict) {
			writeError(w, http.StatusConflict, "APP_ALREADY_LATEST",
				"app is already at the latest version", traceIDFrom(r.Context()))
			return
		}
		m.writeStoreError(w, r, err, "APP_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, install)
}
