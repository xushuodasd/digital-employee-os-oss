package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"sync"
	"time"

	"github.com/deos/ai-gateway/internal/config"
	"github.com/deos/ai-gateway/internal/gateway"
)

const maxOfficialInvocationInput = 32 << 20

// retryOnUpstreamUnavailableHeader is the trusted internal marker used only by
// the scheduled summary worker adapter. It never grants a retry on the public
// dialog route, from request JSON, key prefixes, or tenant configuration.
const retryOnUpstreamUnavailableHeader = "X-Deos-Retry-On-Upstream-Unavailable"

var idempotencyPattern = regexp.MustCompile("^[A-Za-z0-9._:-]{1,128}$")

type officialOperations struct {
	config.OfficialSnapshot
	Health []gateway.RouteHealth `json:"health"`
}

type officialRequest struct {
	Model      string                `json:"model"`
	Capability string                `json:"capability"`
	Input      gateway.OfficialInput `json:"input"`
	Stream     bool                  `json:"stream,omitempty"`
}

func mountOfficialModels(mux *http.ServeMux, cfg config.Config, svc *gateway.Service) {
	requireOfficialAccess := func(handler http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-store")
			if cfg.InternalAPIToken == "" {
				writeOfficialError(w, http.StatusServiceUnavailable, "official_models_unavailable", "official models are unavailable")
				return
			}
			if !internalTokenMatches(cfg.InternalAPIToken, r) {
				writeOfficialError(w, http.StatusUnauthorized, "unauthorized", "missing or invalid internal token")
				return
			}
			if cfg.OfficialModels == nil {
				writeOfficialError(w, http.StatusServiceUnavailable, "official_models_unavailable", "official model storage is unavailable")
				return
			}
			handler(w, r)
		}
	}
	respond := func(w http.ResponseWriter, snapshot config.OfficialSnapshot) {
		writeJSON(w, http.StatusOK, officialOperations{OfficialSnapshot: snapshot, Health: svc.OfficialHealth(snapshot)})
	}

	mux.HandleFunc("GET /internal/v1/model-operations", requireOfficialAccess(func(w http.ResponseWriter, _ *http.Request) {
		respond(w, cfg.OfficialModels.Snapshot())
	}))
	mux.HandleFunc("PUT /internal/v1/model-operations", requireOfficialAccess(func(w http.ResponseWriter, r *http.Request) {
		var next officialOperations
		if err := decodeOfficialBody(w, r, config.MaxOfficialConfigBytes, &next); err != nil {
			writeOfficialError(w, http.StatusBadRequest, "invalid_request", "invalid official model configuration")
			return
		}
		snapshot, err := cfg.OfficialModels.Save(next.OfficialSnapshot)
		if err != nil {
			writeOfficialConfigError(w, err)
			return
		}
		respond(w, snapshot)
	}))
	mux.HandleFunc("PUT /internal/v1/model-operations/credentials/{credentialId}", requireOfficialAccess(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			APIKey   string `json:"apiKey"`
			Revision *int64 `json:"revision,omitempty"`
		}
		if err := decodeOfficialBody(w, r, 8192, &body); err != nil || body.Revision == nil ||
			!attributionPattern.MatchString(r.PathValue("credentialId")) {
			writeOfficialError(w, http.StatusBadRequest, "invalid_request", "invalid official credential request")
			return
		}
		if err := cfg.OfficialModels.SetCredential(r.PathValue("credentialId"), body.APIKey, *body.Revision); err != nil {
			writeOfficialConfigError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"configured": true})
	}))
	mux.HandleFunc("POST /internal/v1/model-operations/credentials/{credentialId}/models", requireOfficialAccess(func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("credentialId")
		if r.ContentLength != 0 || !attributionPattern.MatchString(id) {
			writeOfficialError(w, http.StatusBadRequest, "invalid_request", "model discovery requires only a credential identifier")
			return
		}
		ids, err := svc.DiscoverOfficialModels(r.Context(), id)
		if err != nil {
			writeGatewayError(w, requestTraceID(r), err)
			return
		}
		type item struct {
			ID string `json:"id"`
		}
		items := make([]item, 0, len(ids))
		for _, id := range ids {
			items = append(items, item{ID: id})
		}
		writeJSON(w, http.StatusOK, struct {
			Items []item `json:"items"`
		}{items})
	}))
	mux.HandleFunc("POST /internal/v1/model-operations/test", requireOfficialAccess(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			RouteID          string `json:"routeId"`
			Capability       string `json:"capability,omitempty"`
			ExpectedRevision *int64 `json:"expectedRevision,omitempty"`
		}
		if err := decodeOfficialBody(w, r, 8192, &body); err != nil || !attributionPattern.MatchString(body.RouteID) ||
			(body.ExpectedRevision != nil && *body.ExpectedRevision < 0) {
			writeOfficialError(w, http.StatusBadRequest, "invalid_request", "valid route identifier and configuration revision are required")
			return
		}
		result, err := svc.TestOfficialRouteAtRevision(r.Context(), body.RouteID, body.Capability, body.ExpectedRevision)
		if err != nil {
			writeGatewayError(w, requestTraceID(r), err)
			return
		}
		if result.Status == "running" {
			w.Header().Set("Retry-After", "5")
			writeJSON(w, http.StatusAccepted, result)
			return
		}
		writeJSON(w, http.StatusOK, result)
	}))
	mux.HandleFunc("GET /internal/v1/official/models", requireOfficialAccess(func(w http.ResponseWriter, r *http.Request) {
		if _, ok := officialPrincipal(w, r); ok {
			writeJSON(w, http.StatusOK, struct {
				Models []gateway.OfficialCatalogModel `json:"models"`
			}{Models: svc.OfficialModels()})
		}
	}))

	requests := invocationRegistry{entries: make(map[string]*invocation)}
	var admissions sync.Mutex
	mux.HandleFunc("POST /internal/v1/official/model-invocations", requireOfficialAccess(func(w http.ResponseWriter, r *http.Request) {
		principal, ok := officialPrincipal(w, r)
		if !ok {
			return
		}
		key := r.Header.Get("Idempotency-Key")
		if !idempotencyPattern.MatchString(key) {
			writeOfficialError(w, http.StatusBadRequest, "invalid_request", "valid Idempotency-Key is required")
			return
		}
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxOfficialInvocationInput))
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeOfficialError(w, http.StatusRequestEntityTooLarge, "request_too_large", "official invocation payload exceeds 32 MiB")
			return
		}
		var body officialRequest
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.DisallowUnknownFields()
		if err != nil || decoder.Decode(&body) != nil || decoder.Decode(new(any)) != io.EOF ||
			!attributionPattern.MatchString(body.Model) || !attributionPattern.MatchString(body.Capability) {
			writeOfficialError(w, http.StatusBadRequest, "invalid_request", "invalid official model invocation")
			return
		}
		isChat := gateway.IsOfficialChatCapability(body.Capability)
		var request gateway.ChatRequest
		var inputError *gateway.Error
		if isChat {
			request, inputError = svc.OfficialChatRequest(body.Model, body.Capability, body.Input)
			if inputError != nil {
				writeGatewayError(w, requestTraceID(r), inputError)
				return
			}
			if officialRetryOnUpstreamUnavailable(r, body.Stream) {
				request.EnableUpstreamUnavailableRetry()
			}
		} else if body.Stream {
			inputError = &gateway.Error{Status: http.StatusBadRequest, Code: "invalid_request",
				Message: "this capability uses an invocation status resource"}
		} else {
			inputError = svc.ValidateOfficialMediaInput(body.Model, body.Capability, body.Input)
		}
		sum := sha256.Sum256([]byte(principal.OrgID + "\x00" + principal.UserID + "\x00" + key))
		id := hex.EncodeToString(sum[:16])
		digest := sha256.Sum256(raw)
		admissions.Lock()
		if !isChat {
			if requests.lookup(id, principal) != nil {
				admissions.Unlock()
				writeOfficialError(w, http.StatusConflict, "idempotency_conflict", "Idempotency-Key was used with different input")
				return
			}
			job, created, failed := svc.BeginOfficialMedia(id, principal, digest, body.Model, body.Capability, inputError == nil)
			admissions.Unlock()
			switch {
			case failed != nil:
				w.Header().Set("X-Deos-Trace-Id", id)
				writeGatewayError(w, id, failed)
			case job == nil:
				writeGatewayError(w, requestTraceID(r), inputError)
			default:
				w.Header().Set("X-Deos-Trace-Id", id)
				if created {
					go svc.RunOfficialMedia(context.WithoutCancel(r.Context()), principal, body.Model, body.Capability, body.Input, id)
				}
				writeOfficialMediaJob(w, job)
			}
			return
		}
		media, lookupFailure := svc.LookupOfficialMedia(id, principal)
		if lookupFailure != nil || media != nil {
			admissions.Unlock()
			if lookupFailure != nil {
				writeGatewayError(w, id, lookupFailure)
				return
			}
			writeOfficialError(w, http.StatusConflict, "idempotency_conflict", "Idempotency-Key was used with different input")
			return
		}
		mark, created, conflict := requests.begin(id, principal, digest, body, inputError == nil)
		admissions.Unlock()
		if !conflict && mark == nil && inputError != nil {
			writeGatewayError(w, requestTraceID(r), inputError)
			return
		}
		w.Header().Set("X-Deos-Trace-Id", id)
		switch {
		case conflict:
			writeOfficialError(w, http.StatusConflict, "idempotency_conflict", "Idempotency-Key was used with different input")
			return
		case mark == nil:
			writeOfficialError(w, http.StatusTooManyRequests, "invocation_capacity", "official invocation status capacity is exhausted")
			return
		case !created:
			if body.Stream && mark.Status != "running" {
				writeOfficialError(w, http.StatusConflict, "invocation_already_processed", "this stream was already processed")
				return
			}
			if mark.Status == "completed" && len(mark.Result) > 0 {
				writeJSON(w, http.StatusOK, mark.Result)
				return
			}
			writeInvocation(w, mark, false)
			return
		}

		request.Stream = body.Stream
		if request.Stream {
			meta, failed := streamChat(w, r, svc, principal, request, id)
			requests.finish(id, meta.CustomerMeta(), failed)
			return
		}
		result, _, failed := svc.Chat(r.Context(), principal, request, id)
		requests.finish(id, result, failed)
		if failed != nil {
			writeGatewayError(w, id, failed)
			return
		}
		writeJSON(w, http.StatusOK, result)
	}))
	mux.HandleFunc("GET /internal/v1/official/model-invocations/{invocationId}", requireOfficialAccess(func(w http.ResponseWriter, r *http.Request) {
		if principal, ok := officialPrincipal(w, r); ok {
			current := requests.lookup(r.PathValue("invocationId"), principal)
			if current != nil {
				writeInvocation(w, current, false)
				return
			}
			job, failed := svc.LookupOfficialMedia(r.PathValue("invocationId"), principal)
			if failed != nil {
				writeGatewayError(w, requestTraceID(r), failed)
				return
			}
			if job == nil {
				writeOfficialError(w, http.StatusNotFound, "invocation_not_found", "official invocation was not found")
				return
			}
			writeOfficialMediaJob(w, job)
		}
	}))
}

// officialRetryOnUpstreamUnavailable accepts only the exact internal marker on
// a non-streaming invocation. The surrounding handler already requires the
// internal token, so the public dialog route cannot grant this retry.
func officialRetryOnUpstreamUnavailable(r *http.Request, stream bool) bool {
	return !stream && r.Header.Get(retryOnUpstreamUnavailableHeader) == "1"
}

func decodeOfficialBody(w http.ResponseWriter, r *http.Request, limit int64, out any) error {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(out); err != nil {
		return err
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return errors.New("trailing data")
	}
	return nil
}

func officialPrincipal(w http.ResponseWriter, r *http.Request) (gateway.Principal, bool) {
	tenant, subject := r.Header.Get("X-Tenant-ID"), r.Header.Get("X-Subject-ID")
	if !attributionPattern.MatchString(tenant) || !attributionPattern.MatchString(subject) {
		writeOfficialError(w, http.StatusForbidden, "invalid_principal", "trusted tenant and subject are required")
		return gateway.Principal{}, false
	}
	return gateway.Principal{OrgID: tenant, UserID: subject, AppID: "qiyao-desktop"}, true
}

func writeOfficialError(w http.ResponseWriter, status int, code, message string) {
	writeError(w, status, errorBody{Code: code, Message: message})
}

func writeOfficialConfigError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, config.ErrOfficialRevision):
		writeOfficialError(w, http.StatusConflict, "configuration_changed", "reload the latest official model configuration")
	case errors.Is(err, config.ErrOfficialRotationBlocked):
		writeOfficialError(w, http.StatusConflict, "credential_rotation_needs_backup", err.Error())
	case errors.Is(err, config.ErrOfficialIncompletePricing):
		writeOfficialError(w, http.StatusBadRequest, "incomplete_chat_pricing", err.Error())
	case errors.Is(err, config.ErrOfficialConfig), errors.Is(err, config.ErrOfficialCredential):
		writeOfficialError(w, http.StatusBadRequest, "invalid_configuration", err.Error())
	default:
		writeOfficialError(w, http.StatusServiceUnavailable, "official_models_unavailable", "could not persist official model configuration")
	}
}

type invocation struct {
	ID         string          `json:"id"`
	Model      string          `json:"model"`
	Capability string          `json:"capability"`
	Status     string          `json:"status"`
	Result     json.RawMessage `json:"result,omitempty"`
	Error      *errorBody      `json:"error,omitempty"`

	owner               gateway.Principal
	digest              [32]byte
	completed           time.Time
	httpStatus          int
	retryBeforeDispatch int
}

type invocationRegistry struct {
	mu          sync.Mutex
	entries     map[string]*invocation
	cachedBytes int
}

func (r *invocationRegistry) begin(id string, owner gateway.Principal, digest [32]byte, req officialRequest, allowCreate bool) (*invocation, bool, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.removeExpired(time.Now())
	if previous := r.entries[id]; previous != nil {
		if previous.digest != digest || previous.owner.OrgID != owner.OrgID || previous.owner.UserID != owner.UserID {
			return nil, false, true
		}
		if previous.retryBeforeDispatch == 0 || !allowCreate {
			snapshot := *previous
			return &snapshot, false, false
		}
		// This failure was recorded before an upstream call or wallet hold.
		delete(r.entries, id)
	}
	// Current validation governs new submissions. Existing invocations were
	// accepted against the configuration in effect when they were created.
	if !allowCreate {
		return nil, false, false
	}
	if len(r.entries) >= 4096 {
		var oldest *invocation
		for _, candidate := range r.entries {
			if !candidate.completed.IsZero() && (oldest == nil || candidate.completed.Before(oldest.completed)) {
				oldest = candidate
			}
		}
		if oldest == nil {
			return nil, false, false
		}
		r.cachedBytes -= len(oldest.Result)
		delete(r.entries, oldest.ID)
	}
	entry := &invocation{ID: id, Model: req.Model, Capability: req.Capability, Status: "running",
		owner: owner, digest: digest}
	r.entries[id] = entry
	snapshot := *entry
	return &snapshot, true, false
}

func (r *invocationRegistry) lookup(id string, owner gateway.Principal) *invocation {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.removeExpired(time.Now())
	entry := r.entries[id]
	if entry == nil || entry.owner.OrgID != owner.OrgID || entry.owner.UserID != owner.UserID {
		return nil
	}
	snapshot := *entry
	return &snapshot
}

func (r *invocationRegistry) finish(id string, result any, failed *gateway.Error) {
	raw, _ := json.Marshal(result)
	r.mu.Lock()
	defer r.mu.Unlock()
	entry := r.entries[id]
	if entry == nil || entry.Status != "running" {
		return
	}
	entry.completed = time.Now()
	if failed != nil {
		entry.Status = "failed"
		entry.Error = &errorBody{Code: failed.Code, Message: failed.Message, TraceID: id}
		entry.httpStatus = failed.Status
		entry.retryBeforeDispatch = failed.RetryBeforeDispatch
		return
	}
	entry.Status = "completed"
	// Cache only short-lived result copies. Keep invocation state separately
	// when the cache is full so retries never dispatch the upstream job twice.
	for r.cachedBytes+len(raw) > 48<<20 {
		var oldest *invocation
		for _, candidate := range r.entries {
			if len(candidate.Result) > 0 && (oldest == nil || candidate.completed.Before(oldest.completed)) {
				oldest = candidate
			}
		}
		if oldest == nil {
			return
		}
		r.cachedBytes -= len(oldest.Result)
		oldest.Result = nil
	}
	entry.Result = raw
	r.cachedBytes += len(raw)
}

func (r *invocationRegistry) removeExpired(now time.Time) {
	for key, entry := range r.entries {
		if !entry.completed.IsZero() && now.Sub(entry.completed) > 15*time.Minute {
			r.cachedBytes -= len(entry.Result)
			delete(r.entries, key)
		}
	}
}

func writeInvocation(w http.ResponseWriter, entry *invocation, media bool) {
	if entry.Status == "running" {
		w.Header().Set("Retry-After", "1")
		writeJSON(w, http.StatusAccepted, entry)
		return
	}
	if media && len(entry.Result) > 0 {
		writeJSON(w, http.StatusOK, entry.Result)
		return
	}
	if entry.Error != nil && !media {
		if entry.retryBeforeDispatch > 0 {
			w.Header().Set("Retry-After", strconv.Itoa(entry.retryBeforeDispatch))
		}
		writeError(w, entry.httpStatus, *entry.Error)
		return
	}
	writeJSON(w, http.StatusOK, entry)
}

func writeOfficialMediaJob(w http.ResponseWriter, job *gateway.OfficialMediaJob) {
	response := &invocation{ID: job.ID, Model: job.Model, Capability: job.Capability,
		Status: job.Status, Result: job.Result}
	if job.Failure != nil {
		response.Error = &errorBody{Code: job.Failure.Code, Message: job.Failure.Message, TraceID: job.ID}
	}
	writeInvocation(w, response, true)
}
