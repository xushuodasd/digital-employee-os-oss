package httpapi

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
)

const gatewayModelAdaptersPath = "internal/v1/model-adapters"

var modelAdapterIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`)

func WithModelAdapterOperators(rawIDs string) Option {
	return func(h *Handlers) { h.modelOperators = configuredOperatorUserIDs(rawIDs) }
}

func (m *desktopHandlers) modelAdapters(w http.ResponseWriter, r *http.Request) {
	if !m.requireConfiguredBrowserOperator(w, r, m.modelOperators) {
		return
	}
	trace := traceIDFrom(r.Context())
	gatewayURL, err := url.Parse(m.aiGatewayURL)
	if m.internalToken == "" || err != nil || (gatewayURL.Scheme != "https" && gatewayURL.Scheme != "http") ||
		gatewayURL.Hostname() == "" || gatewayURL.User != nil || gatewayURL.RawQuery != "" || gatewayURL.Fragment != "" {
		writeError(w, http.StatusServiceUnavailable, "MODEL_ADAPTERS_UNAVAILABLE", "model adapters are unavailable", trace)
		return
	}
	target := gatewayURL.JoinPath(gatewayModelAdaptersPath)
	var body []byte
	var modelID string
	if r.Method == http.MethodPut {
		modelID = r.PathValue("modelId")
		if !modelAdapterIDPattern.MatchString(modelID) {
			writeError(w, http.StatusBadRequest, "INVALID_MODEL_ADAPTER", "invalid model id", trace)
			return
		}
		target = target.JoinPath(modelID)
		body, err = io.ReadAll(http.MaxBytesReader(w, r.Body, 8192))
		if err != nil || !json.Valid(body) {
			writeError(w, http.StatusBadRequest, "INVALID_MODEL_ADAPTER", "invalid model settings", trace)
			return
		}
	}
	req, err := http.NewRequestWithContext(r.Context(), r.Method, target.String(), bytes.NewReader(body)) // #nosec G704 -- URL is the deployment-configured AI gateway, validated above
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "MODEL_ADAPTERS_UNAVAILABLE", "model adapters are unavailable", trace)
		return
	}
	req.Header.Set("X-Internal-Token", m.internalToken)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	// The shared internal gateway client disables proxies and redirects.
	resp, err := portalGatewayClient.Do(req) // #nosec G704 -- request targets the deployment-configured AI gateway
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "MODEL_ADAPTERS_UNAVAILABLE", "model adapters are unavailable", trace)
		return
	}
	defer resp.Body.Close()
	const maxResponseBytes = 512 << 10
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
	if err != nil || len(raw) > maxResponseBytes || !json.Valid(raw) {
		writeError(w, http.StatusServiceUnavailable, "MODEL_ADAPTERS_UNAVAILABLE", "model adapters are unavailable", trace)
		return
	}
	switch resp.StatusCode {
	case http.StatusOK:
		if r.Method == http.MethodPut {
			claims := claimsFrom(r.Context())
			m.logger.Info("model adapter saved", "model_id", modelID, "operator_id", claims.Subject, "trace_id", trace)
		}
		writeJSON(w, http.StatusOK, json.RawMessage(raw))
	case http.StatusBadRequest:
		var problem struct {
			Message string `json:"message"`
		}
		if json.Unmarshal(raw, &problem) != nil || problem.Message == "" {
			problem.Message = "invalid model settings"
		}
		writeError(w, http.StatusBadRequest, "INVALID_MODEL_ADAPTER", problem.Message, trace)
	default:
		writeError(w, http.StatusServiceUnavailable, "MODEL_ADAPTERS_UNAVAILABLE", "model adapters are unavailable", trace)
	}
}
