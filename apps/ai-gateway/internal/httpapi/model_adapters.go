package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"

	"github.com/deos/ai-gateway/internal/config"
)

func mountModelAdapters(mux *http.ServeMux, cfg config.Config, logger *slog.Logger) {
	requireAdapterAccess := func(handle http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-store")
			if cfg.InternalAPIToken == "" {
				writeError(w, http.StatusServiceUnavailable, errorBody{
					Code: "model_adapters_unavailable", Message: "model adapters are unavailable",
				})
				return
			}
			if !internalTokenMatches(cfg.InternalAPIToken, r) {
				writeError(w, http.StatusUnauthorized, errorBody{
					Code: "unauthorized", Message: "missing or invalid internal token",
				})
				return
			}
			if cfg.ModelAdapters == nil {
				writeError(w, http.StatusServiceUnavailable, errorBody{
					Code: "model_adapters_unavailable", Message: "model adapter storage is unavailable",
				})
				return
			}
			handle(w, r)
		}
	}
	mux.HandleFunc("GET /internal/v1/model-adapters", requireAdapterAccess(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, struct {
			Providers []config.ModelProvider `json:"providers"`
			Models    []config.ModelAdapter  `json:"models"`
		}{Providers: cfg.ModelAdapters.Providers(), Models: cfg.ModelAdapters.List()})
	}))
	mux.HandleFunc("PUT /internal/v1/model-adapters/{modelId}", requireAdapterAccess(func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, 8192)
		var body struct {
			config.ModelAdapter
			InputRate  *int64 `json:"inputMicrosPer1K"`
			OutputRate *int64 `json:"outputMicrosPer1K"`
		}
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()
		if err := dec.Decode(&body); err != nil || dec.Decode(new(any)) != io.EOF ||
			body.ID != "" || body.InputRate == nil || body.OutputRate == nil {
			writeError(w, http.StatusBadRequest, errorBody{
				Code: "invalid_model_adapter", Message: "valid settings and explicit input/output prices are required",
			})
			return
		}
		model := body.ModelAdapter
		model.ID = r.PathValue("modelId")
		model.InputMicrosPer1K = *body.InputRate
		model.OutputMicrosPer1K = *body.OutputRate
		if err := cfg.ModelAdapters.Save(model); err != nil {
			if errors.Is(err, config.ErrModelAdapter) {
				writeError(w, http.StatusBadRequest, errorBody{Code: "invalid_model_adapter", Message: err.Error()})
				return
			}
			logger.Error("persist model adapter", "error", err)
			writeError(w, http.StatusServiceUnavailable, errorBody{
				Code: "model_adapters_unavailable", Message: "model adapter storage is unavailable",
			})
			return
		}
		writeJSON(w, http.StatusOK, model)
	}))
}
