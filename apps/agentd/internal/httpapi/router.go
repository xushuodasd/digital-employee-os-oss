package httpapi

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"time"

	"github.com/deos/agentd/internal/agent"
)

// Handlers serves agentd status endpoints.
type Handlers struct {
	logger *slog.Logger
	agent  *agent.Agent
}

// NewRouter serves the loopback-only agentd API.
func NewRouter(logger *slog.Logger, instance *agent.Agent) http.Handler {
	handlers := &Handlers{logger: logger, agent: instance}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", handlers.health)
	mux.HandleFunc("GET /readyz", handlers.ready)
	mux.HandleFunc("GET /v1/info", handlers.info)
	mux.HandleFunc("GET /v1/manifest", handlers.manifest)
	mux.HandleFunc("/", handlers.notFound)
	return withTrace(logger, mux)
}

func withTrace(logger *slog.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		traceID := newTraceID()
		w.Header().Set("X-Trace-Id", traceID)
		start := time.Now()
		next.ServeHTTP(w, r)
		logger.Info("http request",
			"method", r.Method,
			"path", r.URL.Path,
			"duration_ms", time.Since(start).Milliseconds(),
			"trace_id", traceID,
		)
	})
}

func (h *Handlers) health(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *Handlers) ready(w http.ResponseWriter, r *http.Request) {
	info := h.agent.Info(time.Now())
	body := map[string]string{
		"status":    "ready",
		"tenantId":  info.TenantID,
		"expiresAt": info.TokenExpiresAt.Format(time.RFC3339),
	}
	if !info.Ready {
		body["status"] = "not_ready"
		body["reason"] = info.ReadinessReason
		writeJSON(w, http.StatusServiceUnavailable, body)
		return
	}
	writeJSON(w, http.StatusOK, body)
}

func (h *Handlers) info(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, h.agent.Info(time.Now()))
}

func (h *Handlers) manifest(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, h.agent.Manifest())
}

func (h *Handlers) notFound(w http.ResponseWriter, r *http.Request) {
	writeError(w, http.StatusNotFound, "NOT_FOUND", "not found", w.Header().Get("X-Trace-Id"))
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

type errorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	TraceID string `json:"traceId"`
}

func writeError(w http.ResponseWriter, status int, code, message, traceID string) {
	writeJSON(w, status, errorBody{Code: code, Message: message, TraceID: traceID})
}

func newTraceID() string {
	var buffer [8]byte
	if _, err := rand.Read(buffer[:]); err != nil {
		return time.Now().UTC().Format("20060102T150405.000000000")
	}
	return hex.EncodeToString(buffer[:])
}
