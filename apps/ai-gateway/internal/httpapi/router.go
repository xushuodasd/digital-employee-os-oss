package httpapi

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/deos/ai-gateway/internal/auth"
	"github.com/deos/ai-gateway/internal/billing"
	"github.com/deos/ai-gateway/internal/config"
	"github.com/deos/ai-gateway/internal/gateway"
	"github.com/deos/ai-gateway/internal/safety"
)

type healthResponse struct {
	Status string `json:"status"`
}

type readyResponse struct {
	Status    string `json:"status"`
	Models    int    `json:"models"`
	Upstreams int    `json:"upstreams"`
}

type errorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	TraceID string `json:"trace_id,omitempty"`
	Details any    `json:"details,omitempty"`
}

type authedHandler func(http.ResponseWriter, *http.Request, *auth.Claims)

func NewRouter(logger *slog.Logger, cfg config.Config) http.Handler {
	return newRouter(nil, logger, cfg)
}

func NewRouterWithRecovery(ctx context.Context, logger *slog.Logger, cfg config.Config) http.Handler {
	return newRouter(ctx, logger, cfg)
}

func newRouter(recoveryCtx context.Context, logger *slog.Logger, cfg config.Config) http.Handler {
	verifier := auth.NewVerifier(cfg.JWTSecret)
	upstreams := make(map[string]gateway.Upstream, len(cfg.Upstreams))
	enabled := 0
	for _, upstream := range cfg.Upstreams {
		if !upstream.Enabled {
			logger.Warn("upstream disabled", "upstream", upstream.ID, "reason", upstream.DisabledCause)
			continue
		}
		enabled++
		switch upstream.Kind {
		case config.KindOpenAI:
			upstreams[upstream.ID] = gateway.NewOpenAI(upstream)
		case config.KindMock:
			upstreams[upstream.ID] = gateway.NewMock(upstream)
		}
	}
	svc := gateway.NewService(cfg, upstreams, logger)
	if cfg.Billing.Mode == config.BillingShadow || cfg.Billing.Mode == config.BillingEnforce {
		svc.SetBilling(cfg.Billing.Mode, billing.NewClient(cfg.Billing))
	}
	if cfg.Safety.Enabled {
		svc.SetSafety(safety.New(cfg.Safety))
	}
	if recoveryCtx != nil && cfg.OfficialModels != nil {
		go svc.RecoverOfficialInvocations(recoveryCtx)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, healthResponse{Status: "ok"})
	})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, _ *http.Request) {
		status := http.StatusOK
		payload := readyResponse{Status: "ok", Models: len(svc.Models()), Upstreams: enabled}
		if !svc.OfficialJournalReady() || (enabled == 0 && !slices.ContainsFunc(svc.OfficialModels(), func(model gateway.OfficialCatalogModel) bool { return model.Enabled })) {
			status = http.StatusServiceUnavailable
			payload.Status = "degraded"
		}
		writeJSON(w, status, payload)
	})
	mux.Handle("GET /v1/models", withAuth(verifier, handleModels(svc)))
	mux.HandleFunc("GET /internal/v1/catalog/models", handlePortalModels(svc, cfg.Upstreams, cfg.InternalAPIToken))
	mountModelAdapters(mux, cfg, logger)
	mountOfficialModels(mux, cfg, svc)
	mux.Handle("POST /v1/chat/completions", withAuth(verifier, handleChat(svc)))
	return withLogging(logger, mux)
}

func handleModels(svc *gateway.Service) authedHandler {
	return func(w http.ResponseWriter, _ *http.Request, _ *auth.Claims) {
		infos := svc.Models()
		data := make([]map[string]any, 0, len(infos))
		for _, info := range infos {
			data = append(data, map[string]any{
				"id":       info.ID,
				"object":   "model",
				"owned_by": "deos",
				"deos":     info,
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"object": "list", "data": data})
	}
}

func handleChat(svc *gateway.Service) authedHandler {
	return func(w http.ResponseWriter, r *http.Request, claims *auth.Claims) {
		traceID := requestTraceID(r)
		w.Header().Set("X-Deos-Trace-Id", traceID)
		setModeHeaders(w, svc)

		r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
		var req gateway.ChatRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, errorBody{
				Code:    "invalid_request",
				Message: "request body must be valid JSON",
				TraceID: traceID,
			})
			return
		}

		principal := gateway.Principal{OrgID: claims.OrgID, UserID: claims.Subject, Roles: claims.Roles}
		appID, ok := attributionHeader(w, r, "X-Deos-App-Id", traceID)
		if !ok {
			return
		}
		agentID, ok := attributionHeader(w, r, "X-Deos-Agent-Id", traceID)
		if !ok {
			return
		}
		runID, ok := attributionHeader(w, r, "X-Deos-Run-Id", traceID)
		if !ok {
			return
		}
		principal.AppID = appID
		principal.AgentID = agentID
		principal.RunID = runID

		if req.Stream {
			streamChat(w, r, svc, principal, req, traceID)
			return
		}

		resp, meta, gerr := svc.Chat(r.Context(), principal, req, traceID)
		if gerr != nil {
			writeGatewayError(w, traceID, gerr)
			return
		}
		setMetaHeaders(w, meta)
		writeJSON(w, http.StatusOK, resp)
	}
}

func streamChat(
	w http.ResponseWriter,
	r *http.Request,
	svc *gateway.Service,
	principal gateway.Principal,
	req gateway.ChatRequest,
	traceID string,
) (*gateway.Meta, *gateway.Error) {
	flusher, _ := w.(http.Flusher)
	started := false
	start := func() {
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Connection", "keep-alive")
		w.Header().Set("X-Accel-Buffering", "no")
		w.WriteHeader(http.StatusOK)
		started = true
	}
	sink := func(chunk gateway.ChatChunk) error {
		if !started {
			start()
		}
		return writeSSE(w, flusher, "", chunk)
	}

	meta, gerr := svc.ChatStream(r.Context(), principal, req, traceID, sink)
	if gerr != nil {
		if !started {
			writeGatewayError(w, traceID, gerr)
			return meta, gerr
		}
		_ = writeSSE(w, flusher, "error", errorBody{
			Code:    gerr.Code,
			Message: gerr.Message,
			TraceID: traceID,
			Details: gerr.Details,
		})
		return meta, gerr
	}
	if !started {
		start()
	}

	final := gateway.ChatChunk{
		ID:      "chatcmpl-" + traceID,
		Object:  "chat.completion.chunk",
		Created: time.Now().Unix(),
		Model:   req.Model,
		Choices: []gateway.ChunkChoice{},
		Usage:   &meta.Usage,
	}
	_ = writeSSE(w, flusher, "", final)
	_ = writeSSE(w, flusher, "deos", meta.CustomerMeta())
	_, _ = io.WriteString(w, "data: [DONE]\n\n")
	if flusher != nil {
		flusher.Flush()
	}
	return meta, nil
}

func withAuth(verifier *auth.Verifier, fn authedHandler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, err := verifier.Verify(bearerToken(r))
		if err != nil {
			writeError(w, http.StatusUnauthorized, errorBody{
				Code:    "unauthorized",
				Message: "missing or invalid bearer token",
				TraceID: requestTraceID(r),
			})
			return
		}
		fn(w, r, claims)
	})
}

func bearerToken(r *http.Request) string {
	const prefix = "Bearer "
	value := r.Header.Get("Authorization")
	if len(value) <= len(prefix) || !strings.EqualFold(value[:len(prefix)], prefix) {
		return ""
	}
	return strings.TrimSpace(value[len(prefix):])
}

var traceIDPattern = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,64}$`)
var attributionPattern = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,64}$`)

// requestTraceID reuses a caller-supplied X-Request-Id when it is safe, which
// lets the shell correlate gateway calls with control-plane requests.
func requestTraceID(r *http.Request) string {
	if candidate := r.Header.Get("X-Request-Id"); traceIDPattern.MatchString(candidate) {
		return candidate
	}
	buf := make([]byte, 12)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("trace-%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(buf)
}

func attributionHeader(w http.ResponseWriter, r *http.Request, name, traceID string) (string, bool) {
	value := strings.TrimSpace(r.Header.Get(name))
	if value == "" {
		return "", true
	}
	if !attributionPattern.MatchString(value) {
		writeError(w, http.StatusBadRequest, errorBody{
			Code:    "invalid_request",
			Message: name + " must be 1-64 characters of letters, digits, dot, colon, dash or underscore",
			TraceID: traceID,
		})
		return "", false
	}
	return value, true
}

// setModeHeaders advertises deployment-level behavior before any response body
// (including SSE) is written, so clients can verify offline/watermark modes.
func setModeHeaders(w http.ResponseWriter, svc *gateway.Service) {
	if svc.Offline() {
		w.Header().Set("X-Deos-Offline", "true")
	}
	if svc.WatermarkEnabled() {
		w.Header().Set("X-Deos-Watermark", "enabled")
	}
}

func setMetaHeaders(w http.ResponseWriter, meta *gateway.Meta) {
	w.Header().Set("X-Deos-Model", meta.RequestedModel)
	if meta.Capability == "" {
		w.Header().Set("X-Deos-Upstream", meta.Upstream)
	}
	w.Header().Set("X-Deos-Cost-Micros", strconv.FormatInt(meta.CostMicros, 10))
	w.Header().Set("X-Deos-Latency-Ms", strconv.FormatInt(meta.LatencyMS, 10))
	if meta.Safety != nil && meta.Safety.PromptInjection {
		w.Header().Set("X-Deos-Safety", "prompt_injection")
	}
}

func writeGatewayError(w http.ResponseWriter, traceID string, err *gateway.Error) {
	if err.RetryBeforeDispatch > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(err.RetryBeforeDispatch))
	}
	writeError(w, err.Status, errorBody{
		Code:    err.Code,
		Message: err.Message,
		TraceID: traceID,
		Details: err.Details,
	})
}

func writeError(w http.ResponseWriter, status int, body errorBody) {
	if body.TraceID != "" {
		w.Header().Set("X-Deos-Trace-Id", body.TraceID)
	}
	writeJSON(w, status, body)
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func writeSSE(w io.Writer, flusher http.Flusher, event string, data any) error {
	raw, err := json.Marshal(data)
	if err != nil {
		return err
	}
	if event != "" {
		if _, err := fmt.Fprintf(w, "event: %s\n", event); err != nil {
			return err
		}
	}
	if _, err := fmt.Fprintf(w, "data: %s\n\n", raw); err != nil {
		return err
	}
	if flusher != nil {
		flusher.Flush()
	}
	return nil
}

func withLogging(logger *slog.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		recorder := &statusRecorder{ResponseWriter: w}
		next.ServeHTTP(recorder, r)
		status := recorder.status
		if status == 0 {
			status = http.StatusOK
		}
		logger.Info("http request",
			"method", r.Method,
			"path", r.URL.Path,
			"status", status,
			"duration_ms", time.Since(start).Milliseconds(),
			"trace_id", recorder.Header().Get("X-Deos-Trace-Id"),
		)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(status int) {
	if s.status == 0 {
		s.status = status
	}
	s.ResponseWriter.WriteHeader(status)
}

func (s *statusRecorder) Write(body []byte) (int, error) {
	if s.status == 0 {
		s.status = http.StatusOK
	}
	return s.ResponseWriter.Write(body)
}

func (s *statusRecorder) Flush() {
	if flusher, ok := s.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}
