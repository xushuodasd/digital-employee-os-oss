package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/store"
	"github.com/google/uuid"
)

const (
	modelOperationsPath     = "internal/v1/model-operations"
	officialModelsPath      = "internal/v1/official/models"
	officialInvocationsPath = "internal/v1/official/model-invocations"
	maxModelSettingsBytes   = 2 << 20
	maxModelInvocationBytes = 32 << 20
	maxModelResultBytes     = 32 << 20
)

var (
	rateOfficialInvocation = rateRule{limit: 60, window: time.Minute}
	officialRequestID      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`)
	modelGatewayClient     = newModelGatewayClient()
	// Streaming submissions hold connections for the duration of the response.
	modelInvocationGatewayClient = newModelGatewayClient()
)

func newModelGatewayClient() *http.Client {
	return &http.Client{
		Transport:     portalGatewayClient.Transport.(*http.Transport).Clone(),
		CheckRedirect: portalGatewayClient.CheckRedirect,
	}
}

func (m *desktopHandlers) newInternalModelRequest(r *http.Request, path string, body []byte) (*http.Request, error) {
	base, err := url.Parse(m.aiGatewayURL)
	if err != nil || m.internalToken == "" || (base.Scheme != "http" && base.Scheme != "https") ||
		base.Hostname() == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" {
		return nil, errors.New("model gateway unavailable")
	}
	req, err := http.NewRequestWithContext(r.Context(), r.Method, base.JoinPath(path).String(), bytes.NewReader(body)) // #nosec G704 -- URL is the deployment-configured AI gateway, validated above
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-Internal-Token", m.internalToken)
	req.Header.Set("X-Trace-Id", traceIDFrom(r.Context()))
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	return req, nil
}

func (m *desktopHandlers) modelOperations(w http.ResponseWriter, r *http.Request) {
	if !m.requireConfiguredBrowserOperator(w, r, m.modelOperators) {
		return
	}
	path := modelOperationsPath
	credentialID := r.PathValue("credentialId")
	action, target := "", "configuration"
	var body []byte
	var err error
	switch {
	case credentialID != "":
		if !modelAdapterIDPattern.MatchString(credentialID) {
			writeError(w, http.StatusBadRequest, "INVALID_MODEL_OPERATIONS", "invalid credential id", traceIDFrom(r.Context()))
			return
		}
		path += "/credentials/" + credentialID
		if r.Method == http.MethodPost {
			path += "/models"
			action, target = "model.credential.discover", credentialID
			if r.ContentLength != 0 {
				err = errors.New("model discovery takes no input")
			}
		} else {
			action, target = "model.credential.save", credentialID
			body, err = readModelJSON(w, r, 8192)
		}
	case r.Method == http.MethodPost:
		path += "/test"
		action = "model.route.test"
		body, err = readModelJSON(w, r, 8192)
		if err == nil {
			var submitted struct {
				RouteID string `json:"routeId"`
			}
			if json.Unmarshal(body, &submitted) != nil || !officialRequestID.MatchString(submitted.RouteID) {
				err = errors.New("invalid route id")
			} else {
				target = submitted.RouteID
			}
		}
	case r.Method == http.MethodPut:
		action = "model.configuration.save"
		body, err = readModelJSON(w, r, maxModelSettingsBytes)
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, "INVALID_MODEL_OPERATIONS", "invalid model settings", traceIDFrom(r.Context()))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	req, err := m.newInternalModelRequest(r.WithContext(ctx), path, body)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "MODEL_OPERATIONS_UNAVAILABLE", "model operations are unavailable", traceIDFrom(r.Context()))
		return
	}
	resp, err := modelGatewayClient.Do(req) // #nosec G704 -- request targets the deployment-configured AI gateway
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "MODEL_OPERATIONS_UNAVAILABLE", "model operations are unavailable", traceIDFrom(r.Context()))
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		if action != "" {
			claims := claimsFrom(r.Context())
			m.logger.Info("model operation rejected", "action", action, "operator_id", claims.Subject,
				"resource_id", target, "status", resp.StatusCode, "trace_id", traceIDFrom(r.Context()))
		}
		m.writeOfficialGatewayError(w, r, resp, "MODEL_OPERATIONS_UNAVAILABLE")
		return
	}
	if action != "" {
		m.auditModelOperation(r, action, target)
	}
	if action == "model.credential.save" || resp.StatusCode == http.StatusNoContent {
		// A credential mutation has no response payload.
		w.WriteHeader(http.StatusNoContent)
		return
	}
	m.copyOfficialJSON(w, r, resp, maxModelSettingsBytes)
}

func readModelJSON(w http.ResponseWriter, r *http.Request, limit int64) ([]byte, error) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		return nil, err
	}
	body := bytes.TrimSpace(raw)
	if len(body) == 0 || body[0] != '{' || !json.Valid(body) {
		return nil, errors.New("expected a JSON object")
	}
	return raw, nil
}

func (m *desktopHandlers) auditModelOperation(r *http.Request, action, target string) {
	claims := claimsFrom(r.Context())
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 3*time.Second)
	defer cancel()
	err := m.store.AppendAudit(ctx, store.AuditRecord{
		OrgID: claims.OrgID, ActorID: claims.Subject, Action: action,
		ResourceType: "model_operations", ResourceID: target, TraceID: traceIDFrom(r.Context()),
	})
	if err != nil {
		m.logger.Error("model operation audit failed", "action", action, "operator_id", claims.Subject,
			"resource_id", target, "trace_id", traceIDFrom(r.Context()))
	}
}

func (m *desktopHandlers) canViewOfficialModelCosts(r *http.Request) bool {
	claims := claimsFrom(r.Context())
	return claims != nil && m.modelOperators[claims.Subject] && m.pilotBrowser(r, claims)
}

func (m *desktopHandlers) officialModels(w http.ResponseWriter, r *http.Request) {
	m.proxyOfficialModel(w, r, officialModelsPath)
}

func (m *desktopHandlers) qiyaoDefaultModel(r *http.Request, orgID, subjectID string) string {
	ctx, cancel := context.WithTimeout(r.Context(), 1500*time.Millisecond)
	defer cancel()
	req, err := m.newInternalModelRequest(r.WithContext(ctx), officialModelsPath, nil)
	if err != nil {
		return copilotDefaultModel
	}
	req.Method = http.MethodGet
	req.Header.Set("X-Tenant-ID", orgID)
	req.Header.Set("X-Subject-ID", subjectID)
	resp, err := modelGatewayClient.Do(req) // #nosec G704 -- request targets the deployment-configured AI gateway
	if err != nil {
		return copilotDefaultModel
	}
	defer resp.Body.Close()
	var catalog struct {
		Models []struct {
			ID           string   `json:"id"`
			Enabled      bool     `json:"enabled"`
			Default      bool     `json:"default"`
			Capabilities []string `json:"capabilities"`
		} `json:"models"`
	}
	if resp.StatusCode == http.StatusOK && json.NewDecoder(io.LimitReader(resp.Body, maxModelSettingsBytes)).Decode(&catalog) == nil {
		for _, model := range catalog.Models {
			if model.Enabled && model.Default && slices.Contains(model.Capabilities, "chat") && modelAdapterIDPattern.MatchString(model.ID) {
				return model.ID
			}
		}
	}
	return copilotDefaultModel
}

func (m *desktopHandlers) officialInvocation(w http.ResponseWriter, r *http.Request) {
	path := officialInvocationsPath
	if r.Method == http.MethodGet {
		id := r.PathValue("invocationId")
		if !officialRequestID.MatchString(id) {
			writeError(w, http.StatusNotFound, "MODEL_INVOCATION_NOT_FOUND", "invocation not found", traceIDFrom(r.Context()))
			return
		}
		path += "/" + id
	}
	m.proxyOfficialModel(w, r, path)
}

// requirePaidModelAdmission applies the account, Copilot permission, and pilot
// gates shared by every surface that can spend paid official-model credits.
// Callers must resolve the tenant with requireOrg first. Read-only owner
// history stays outside this helper so it remains available without admission.
func (m *desktopHandlers) requirePaidModelAdmission(w http.ResponseWriter, r *http.Request, orgID, subjectID string) bool {
	if !m.requireCopilotAccess(w, r) {
		return false
	}
	if !m.checkCurrentAccount {
		user, err := m.store.GetUser(r.Context(), orgID, subjectID)
		if errors.Is(err, store.ErrNotFound) || (err == nil && user.Status != "active") {
			writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "account is unavailable", traceIDFrom(r.Context()))
			return false
		}
		if err != nil {
			m.writeStoreError(w, r, err, "USER_NOT_FOUND")
			return false
		}
	}
	return m.checkPilotAdmission(w, r, orgID, subjectID)
}

func (m *desktopHandlers) proxyOfficialModel(w http.ResponseWriter, r *http.Request, path string) {
	accountResponseHeaders(w)
	orgID, err := uuid.Parse(r.PathValue("orgId"))
	if err != nil {
		writeError(w, http.StatusNotFound, "ORGANIZATION_NOT_FOUND", "not found", traceIDFrom(r.Context()))
		return
	}
	claims, ok := m.requireOrg(w, r, orgID.String())
	if !ok {
		return
	}
	if !m.requirePaidModelAdmission(w, r, orgID.String(), claims.Subject) {
		return
	}
	var body []byte
	var idempotencyKey string
	client := modelGatewayClient
	if r.Method == http.MethodPost {
		client = modelInvocationGatewayClient
		if !m.allowRate(orgID.String(), claims.Subject, "qiyao.official.invoke", rateOfficialInvocation) {
			w.Header().Set("Retry-After", "60")
			writeError(w, http.StatusTooManyRequests, "RATE_LIMITED", "too many model invocations", traceIDFrom(r.Context()))
			return
		}
		idempotencyKey = strings.TrimSpace(r.Header.Get("Idempotency-Key"))
		if !officialRequestID.MatchString(idempotencyKey) {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "a valid Idempotency-Key is required", traceIDFrom(r.Context()))
			return
		}
		extendReadDeadline(w)
		body, err = readModelJSON(w, r, maxModelInvocationBytes)
		if err != nil {
			var sizeError *http.MaxBytesError
			if errors.As(err, &sizeError) {
				writeError(w, http.StatusRequestEntityTooLarge, "MODEL_INPUT_TOO_LARGE", "model input is too large", traceIDFrom(r.Context()))
				return
			}
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "expected a model invocation object", traceIDFrom(r.Context()))
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 170*time.Second)
	defer cancel()
	req, err := m.newInternalModelRequest(r.WithContext(ctx), path, body)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "OFFICIAL_MODELS_UNAVAILABLE", "official models are unavailable", traceIDFrom(r.Context()))
		return
	}
	req.Header.Set("X-Tenant-ID", claims.OrgID)
	req.Header.Set("X-Subject-ID", claims.Subject)
	if idempotencyKey != "" {
		req.Header.Set("Idempotency-Key", idempotencyKey)
	}
	resp, err := client.Do(req) // #nosec G704 -- request targets the deployment-configured AI gateway
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			writeError(w, http.StatusGatewayTimeout, "AI_GATEWAY_TIMEOUT", "the model gateway timed out", traceIDFrom(r.Context()))
			return
		}
		writeError(w, http.StatusServiceUnavailable, "OFFICIAL_MODELS_UNAVAILABLE", "official models are unavailable", traceIDFrom(r.Context()))
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		m.writeOfficialGatewayError(w, r, resp, "OFFICIAL_MODELS_UNAVAILABLE")
		return
	}
	if resp.Header.Get("Idempotent-Replay") == "true" {
		w.Header().Set("Idempotent-Replay", "true")
	}
	mediaType, _, _ := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	if mediaType == "text/event-stream" && r.Method == http.MethodPost {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("X-Accel-Buffering", "no")
		w.WriteHeader(resp.StatusCode)
		controller := http.NewResponseController(w)
		_ = controller.SetWriteDeadline(time.Time{})
		if controller.Flush() == nil {
			_, _ = io.Copy(modelStreamWriter{writer: w, controller: controller}, resp.Body)
		}
		return
	}
	m.copyOfficialJSON(w, r, resp, maxModelResultBytes)
}

type modelStreamWriter struct {
	writer     http.ResponseWriter
	controller *http.ResponseController
}

func (s modelStreamWriter) Write(body []byte) (int, error) {
	n, err := s.writer.Write(body)
	if err != nil {
		return n, err
	}
	return n, s.controller.Flush()
}

func (m *desktopHandlers) copyOfficialJSON(w http.ResponseWriter, r *http.Request, resp *http.Response, limit int64) {
	raw, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || int64(len(raw)) > limit || !json.Valid(raw) {
		writeError(w, http.StatusBadGateway, "INVALID_GATEWAY_RESPONSE", "invalid model gateway response", traceIDFrom(r.Context()))
		return
	}
	if resp.StatusCode == http.StatusAccepted {
		officialRetryAfter(w, resp)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(resp.StatusCode)
	_, _ = w.Write(raw)
}

func officialRetryAfter(w http.ResponseWriter, resp *http.Response) {
	values := resp.Header.Values("Retry-After")
	if len(values) != 1 || len(values[0]) > 4 || strings.Trim(values[0], "0123456789") != "" {
		return
	}
	if seconds := parseIntDefault(values[0], 0); seconds > 0 && seconds <= 3600 {
		w.Header().Set("Retry-After", values[0])
	}
}

func (m *desktopHandlers) writeOfficialGatewayError(w http.ResponseWriter, r *http.Request, resp *http.Response, unavailableCode string) {
	status := resp.StatusCode
	if status == http.StatusUnauthorized || status < 400 || status > 599 {
		writeError(w, http.StatusBadGateway, unavailableCode, "model gateway is unavailable", traceIDFrom(r.Context()))
		return
	}
	code := map[int]string{
		http.StatusBadRequest: "VALIDATION_ERROR", http.StatusPaymentRequired: "INSUFFICIENT_BALANCE",
		http.StatusForbidden: "FORBIDDEN", http.StatusNotFound: "MODEL_NOT_FOUND", http.StatusConflict: "CONFLICT",
		http.StatusRequestEntityTooLarge: "MODEL_INPUT_TOO_LARGE", http.StatusUnprocessableEntity: "MODEL_INPUT_UNSUPPORTED",
		http.StatusTooManyRequests: "RATE_LIMITED", http.StatusGatewayTimeout: "AI_GATEWAY_TIMEOUT",
	}[status]
	if code == "" {
		code = unavailableCode
	}
	var remote struct {
		Code  string `json:"code"`
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&remote) == nil {
		candidate := remote.Code
		if candidate == "" {
			candidate = remote.Error.Code
		}
		if modelAdapterIDPattern.MatchString(candidate) {
			code = strings.ToUpper(candidate)
		}
	}
	officialRetryAfter(w, resp)
	// Upstream messages can quote credentials, content, or private addresses.
	writeError(w, status, code, "the model gateway could not complete the request", traceIDFrom(r.Context()))
}
