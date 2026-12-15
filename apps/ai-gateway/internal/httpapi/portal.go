package httpapi

import (
	"crypto/sha256"
	"crypto/subtle"
	"net/http"

	"github.com/deos/ai-gateway/internal/config"
	"github.com/deos/ai-gateway/internal/gateway"
)

type portalModel struct {
	ID                string `json:"id"`
	DisplayName       string `json:"displayName"`
	Currency          string `json:"currency"`
	InputMicrosPer1K  int64  `json:"inputMicrosPer1K"`
	OutputMicrosPer1K int64  `json:"outputMicrosPer1K"`
	Official          bool   `json:"official,omitempty"`
	Default           bool   `json:"default,omitempty"`
}

func internalTokenMatches(token string, r *http.Request) bool {
	expected := sha256.Sum256([]byte(token))
	provided := sha256.Sum256([]byte(r.Header.Get("X-Internal-Token")))
	return token != "" && subtle.ConstantTimeCompare(provided[:], expected[:]) == 1
}

func handlePortalModels(svc *gateway.Service, upstreams []config.Upstream, token string) http.HandlerFunc {
	realUpstreams := make(map[string]bool, len(upstreams))
	for _, upstream := range upstreams {
		realUpstreams[upstream.ID] = upstream.Kind != config.KindMock
	}
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if token == "" {
			writeError(w, http.StatusServiceUnavailable, errorBody{
				Code: "catalog_unavailable", Message: "internal catalog is unavailable",
			})
			return
		}
		if !internalTokenMatches(token, r) {
			writeError(w, http.StatusUnauthorized, errorBody{
				Code: "unauthorized", Message: "missing or invalid internal token",
			})
			return
		}
		catalog := svc.Models()
		models := make([]portalModel, 0, len(catalog))
		for _, model := range catalog {
			// Models prices the first enabled candidate in routing order.
			if len(model.Candidates) == 0 || (!model.Official && !realUpstreams[model.Candidates[0]]) {
				continue
			}
			models = append(models, portalModel{
				ID: model.ID, DisplayName: model.DisplayName, Currency: model.Currency,
				InputMicrosPer1K: model.InputMicrosPer1K, OutputMicrosPer1K: model.OutputMicrosPer1K,
				Official: model.Official, Default: model.Default,
			})
		}
		writeJSON(w, http.StatusOK, struct {
			Models []portalModel `json:"models"`
		}{Models: models})
	}
}
