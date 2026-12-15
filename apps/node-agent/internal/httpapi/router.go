package httpapi

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/deos/node-agent/internal/runtime"
	"github.com/deos/node-agent/internal/volume"
)

type contextKey string

const traceKey contextKey = "trace_id"

type Handlers struct {
	logger  *slog.Logger
	manager *runtime.Manager
	volumes *volume.Store
	token   string

	webClientOnce sync.Once
	webClient     *http.Transport
}

func NewRouter(logger *slog.Logger, manager *runtime.Manager, token string, volumes *volume.Store) http.Handler {
	h := &Handlers{logger: logger, manager: manager, volumes: volumes, token: token}
	mux := http.NewServeMux()

	mux.HandleFunc("GET /healthz", h.health)
	mux.HandleFunc("GET /readyz", h.ready)

	mux.HandleFunc("GET /v1/node", h.requireToken(h.nodeInfo))
	mux.HandleFunc("GET /v1/metrics", h.requireToken(h.metrics))
	mux.HandleFunc("GET /v1/workloads", h.requireToken(h.requireOrgQuery(h.listWorkloads)))
	mux.HandleFunc("POST /v1/workloads", h.requireToken(h.createWorkload))
	mux.HandleFunc("GET /v1/workloads/{id}", h.requireToken(h.requireOrgQuery(h.getWorkload)))
	mux.HandleFunc("PUT /v1/workloads/{id}/workspace-generation", h.requireToken(h.requireOrgQuery(h.setWorkspaceGeneration)))
	mux.HandleFunc("POST /v1/workloads/{id}/start", h.requireToken(h.requireOrgQuery(h.startWorkload)))
	mux.HandleFunc("POST /v1/workloads/{id}/stop", h.requireToken(h.requireOrgQuery(h.stopWorkload)))
	mux.HandleFunc("POST /v1/workloads/{id}/sleep", h.requireToken(h.requireOrgQuery(h.sleepWorkload)))
	mux.HandleFunc("POST /v1/workloads/{id}/wake", h.requireToken(h.requireOrgQuery(h.wakeWorkload)))
	mux.HandleFunc("DELETE /v1/workloads/{id}", h.requireToken(h.requireOrgQuery(h.deleteWorkload)))
	mux.HandleFunc("GET /v1/workloads/{id}/pty", h.requireToken(h.requireOrgQuery(h.workloadPTY)))
	// The AI engine route is a WebSocket upgrade; the handshake is GET. No POST
	// alias exists because websocket.Accept only upgrades GET requests.
	mux.HandleFunc("GET /v1/workloads/{id}/ai-engine", h.requireToken(h.requireOrgQuery(h.workloadAIEngine)))
	mux.HandleFunc("/v1/workloads/{id}/web/{port}", h.requireToken(h.requireOrgQuery(h.workloadWeb)))
	mux.HandleFunc("/v1/workloads/{id}/web/{port}/{rest...}", h.requireToken(h.requireOrgQuery(h.workloadWeb)))

	mux.HandleFunc("POST /v1/volumes", h.requireToken(h.ensureVolume))
	mux.HandleFunc("GET /v1/volumes/{id}", h.requireToken(h.getVolume))
	mux.HandleFunc("GET /v1/volumes/{id}/files", h.requireToken(h.listVolumeFiles))
	mux.HandleFunc("POST /v1/volumes/{id}/files/mkdir", h.requireToken(h.mkdirVolumeFile))
	mux.HandleFunc("POST /v1/volumes/{id}/files/rename", h.requireToken(h.renameVolumeFile))
	mux.HandleFunc("DELETE /v1/volumes/{id}/files", h.requireToken(h.deleteVolumeFile))
	mux.HandleFunc("GET /v1/volumes/{id}/content", h.requireToken(h.downloadVolumeFile))
	mux.HandleFunc("PUT /v1/volumes/{id}/content", h.requireToken(h.uploadVolumeFile))
	mux.HandleFunc("POST /v1/volumes/{id}/content", h.requireToken(h.uploadVolumeFile))

	return withTrace(logger, mux)
}

func withTrace(logger *slog.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		traceID := newTraceID()
		w.Header().Set("X-Trace-Id", traceID)
		ctx := context.WithValue(r.Context(), traceKey, traceID)
		start := time.Now()
		next.ServeHTTP(w, r.WithContext(ctx))
		logger.Info("http request",
			"method", r.Method,
			"path", r.URL.Path,
			"duration_ms", time.Since(start).Milliseconds(),
			"trace_id", traceID,
		)
	})
}

func traceIDFrom(ctx context.Context) string {
	value, _ := ctx.Value(traceKey).(string)
	return value
}

func newTraceID() string {
	var buffer [8]byte
	if _, err := rand.Read(buffer[:]); err != nil {
		return time.Now().UTC().Format("20060102T150405.000000000")
	}
	return hex.EncodeToString(buffer[:])
}

func (h *Handlers) requireToken(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		provided := bearerToken(r)
		if provided == "" {
			provided = strings.TrimSpace(r.Header.Get("X-Deos-Internal-Token"))
		}
		if subtle.ConstantTimeCompare([]byte(provided), []byte(h.token)) != 1 {
			writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "invalid internal token", traceIDFrom(r.Context()))
			return
		}
		next(w, r)
	}
}

// requireOrgQuery rejects workload requests without a tenant. The node never
// falls back to a cross-tenant listing or lookup.
func (h *Handlers) requireOrgQuery(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if strings.TrimSpace(r.URL.Query().Get("orgId")) == "" {
			writeError(w, http.StatusBadRequest, "ORG_REQUIRED", "orgId query parameter is required", traceIDFrom(r.Context()))
			return
		}
		next(w, r)
	}
}

func bearerToken(r *http.Request) string {
	header := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(header) < len("Bearer ") || !strings.EqualFold(header[:len("Bearer ")], "Bearer ") {
		return ""
	}
	return strings.TrimSpace(header[len("Bearer "):])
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

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) error {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	return decoder.Decode(dst)
}
