package httpapi

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

const (
	workBuddyTokenPrefix     = "wb_"
	workBuddyPairingTTL      = 10 * time.Minute
	workBuddyLeaseTTL        = 60 * time.Second
	workBuddyMaxCapability   = 16 << 10
	workBuddyMaxTaskInput    = 64 << 10
	workBuddyMaxTaskResult   = 64 << 10
	workBuddyMaxEventBatch   = 200
	workBuddyMaxEventData    = 64 << 10
	workBuddyPairingAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
)

var (
	workBuddyKindPattern  = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`)
	workBuddyEventPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`)
)

type workBuddyDeviceContextKey struct{}

// workBuddyDeviceFrom 返回设备端点鉴权后的设备身份。
func workBuddyDeviceFrom(ctx context.Context) domain.WorkBuddyDevicePrincipal {
	principal, _ := ctx.Value(workBuddyDeviceContextKey{}).(domain.WorkBuddyDevicePrincipal)
	return principal
}

// requireWorkBuddyDevice 校验 wb_ 设备令牌，只允许访问 /v1/workbuddy/devices/me/**。
func (m *desktopHandlers) requireWorkBuddyDevice(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		raw := bearerToken(r)
		if !strings.HasPrefix(raw, workBuddyTokenPrefix) {
			writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "missing workbuddy device token", traceIDFrom(r.Context()))
			return
		}
		principal, err := m.store.ResolveWorkBuddyDevice(r.Context(), PATTokenHash(raw))
		if err != nil {
			writeError(w, http.StatusUnauthorized, "UNAUTHENTICATED", "invalid or revoked workbuddy device token", traceIDFrom(r.Context()))
			return
		}
		ctx := context.WithValue(r.Context(), workBuddyDeviceContextKey{}, principal)
		next(w, r.WithContext(ctx))
	}
}

// generateWorkBuddyPairingCode 生成 8 位无易混字符的配对码。
func generateWorkBuddyPairingCode() (string, error) {
	buffer := make([]byte, 8)
	if _, err := rand.Read(buffer); err != nil {
		return "", err
	}
	code := make([]byte, len(buffer))
	for i, value := range buffer {
		code[i] = workBuddyPairingAlphabet[int(value)%len(workBuddyPairingAlphabet)]
	}
	return string(code), nil
}

// normalizeWorkBuddyCode 统一大写并去掉分隔符，方便用户手输。
func normalizeWorkBuddyCode(raw string) string {
	replacer := strings.NewReplacer("-", "", " ", "")
	return strings.ToUpper(replacer.Replace(strings.TrimSpace(raw)))
}

// generateWorkBuddyDeviceToken 生成设备令牌，原文只返回一次。
func generateWorkBuddyDeviceToken() (string, string, string, error) {
	buffer := make([]byte, 32)
	if _, err := rand.Read(buffer); err != nil {
		return "", "", "", err
	}
	raw := workBuddyTokenPrefix + base64.RawURLEncoding.EncodeToString(buffer)
	prefix := raw[:len(workBuddyTokenPrefix)+6]
	return raw, PATTokenHash(raw), prefix, nil
}

// validJSONObject 限制透传字段必须是 JSON 对象且不超过上限。
func validJSONObject(raw json.RawMessage, limit int) (json.RawMessage, bool) {
	if len(raw) == 0 {
		return json.RawMessage(`{}`), true
	}
	if len(raw) > limit {
		return nil, false
	}
	trimmed := strings.TrimSpace(string(raw))
	if !strings.HasPrefix(trimmed, "{") || !json.Valid(raw) {
		return nil, false
	}
	return raw, true
}

// createWorkBuddyPairingCode 管理员生成一次性配对码。
func (m *desktopHandlers) createWorkBuddyPairingCode(w http.ResponseWriter, r *http.Request) {
	if !m.requirePermission(w, r, string(domain.PermissionDeviceManage)) {
		return
	}
	claims := claimsFrom(r.Context())
	orgID := r.PathValue("orgId")
	if claims.OrgID != orgID {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "org mismatch", traceIDFrom(r.Context()))
		return
	}

	code, err := generateWorkBuddyPairingCode()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL", "failed to generate pairing code", traceIDFrom(r.Context()))
		return
	}
	expiresAt := time.Now().UTC().Add(workBuddyPairingTTL)
	if err := m.store.CreateWorkBuddyPairingCode(
		r.Context(), orgID, claims.Subject, PATTokenHash(code), expiresAt,
	); err != nil {
		m.writeStoreError(w, r, err, "VALIDATION_ERROR")
		return
	}
	writeJSON(w, http.StatusCreated, domain.WorkBuddyPairingCode{Code: code, ExpiresAt: expiresAt})
}

// pairWorkBuddyDevice 客户端使用配对码换取一次性设备令牌。
func (m *desktopHandlers) pairWorkBuddyDevice(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Code         string          `json:"code"`
		Name         string          `json:"name"`
		Platform     string          `json:"platform"`
		AppVersion   string          `json:"appVersion"`
		Fingerprint  string          `json:"fingerprint"`
		Capabilities json.RawMessage `json:"capabilities"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	code := normalizeWorkBuddyCode(req.Code)
	if len(code) != 8 || strings.TrimSpace(req.Name) == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "code and name are required", traceIDFrom(r.Context()))
		return
	}
	if len(req.Name) > 64 || len(req.Platform) > 64 || len(req.AppVersion) > 64 || len(req.Fingerprint) > 128 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "device metadata is too long", traceIDFrom(r.Context()))
		return
	}
	capabilities, ok := validJSONObject(req.Capabilities, workBuddyMaxCapability)
	if !ok {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "capabilities must be a JSON object under 16KB", traceIDFrom(r.Context()))
		return
	}

	token, tokenHash, tokenPrefix, err := generateWorkBuddyDeviceToken()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "INTERNAL", "failed to issue device token", traceIDFrom(r.Context()))
		return
	}
	device, err := m.store.ConsumeWorkBuddyPairingCode(r.Context(), domain.WorkBuddyPairInput{
		CodeHash:     PATTokenHash(code),
		Name:         strings.TrimSpace(req.Name),
		Platform:     strings.TrimSpace(req.Platform),
		AppVersion:   strings.TrimSpace(req.AppVersion),
		Fingerprint:  strings.TrimSpace(req.Fingerprint),
		Capabilities: capabilities,
		TokenHash:    tokenHash,
		TokenPrefix:  tokenPrefix,
	})
	if err != nil {
		writeError(w, http.StatusUnauthorized, "PAIRING_CODE_INVALID", "pairing code is invalid or expired", traceIDFrom(r.Context()))
		return
	}
	m.recordAction(r, device.OrgID, device.UserID, "device.pair", "workbuddy_device", device.ID,
		map[string]any{
			"name":     device.Name,
			"platform": device.Platform,
			"userId":   device.UserID,
		})
	writeJSON(w, http.StatusCreated, map[string]any{
		"deviceId":    device.ID,
		"deviceToken": token,
		"orgId":       device.OrgID,
		"userId":      device.UserID,
		"name":        device.Name,
		"pairedAt":    device.PairedAt,
	})
}

// listWorkBuddyDevices 返回租户设备列表。
func (m *desktopHandlers) listWorkBuddyDevices(w http.ResponseWriter, r *http.Request) {
	if !m.requirePermission(w, r, string(domain.PermissionDeviceRead)) {
		return
	}
	claims := claimsFrom(r.Context())
	orgID := r.PathValue("orgId")
	if claims.OrgID != orgID {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "org mismatch", traceIDFrom(r.Context()))
		return
	}
	devices, err := m.store.ListWorkBuddyDevices(r.Context(), orgID)
	if err != nil {
		m.writeStoreError(w, r, err, "VALIDATION_ERROR")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": devices})
}

// revokeWorkBuddyDevice 撤销设备，令牌立即失效。
func (m *desktopHandlers) revokeWorkBuddyDevice(w http.ResponseWriter, r *http.Request) {
	if !m.requirePermission(w, r, string(domain.PermissionDeviceManage)) {
		return
	}
	claims := claimsFrom(r.Context())
	orgID := r.PathValue("orgId")
	if claims.OrgID != orgID {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "org mismatch", traceIDFrom(r.Context()))
		return
	}
	deviceID := r.PathValue("deviceId")
	if err := m.store.RevokeWorkBuddyDevice(
		r.Context(), orgID, deviceID, claims.Subject, traceIDFrom(r.Context()),
	); err != nil {
		m.writeStoreError(w, r, err, "DEVICE_NOT_FOUND")
		return
	}
	m.recordAction(r, orgID, claims.Subject, "device.revoke", "workbuddy_device", deviceID, nil)
	w.WriteHeader(http.StatusNoContent)
}

// updateWorkBuddyCapabilities 设备上报能力清单。
func (m *desktopHandlers) updateWorkBuddyCapabilities(w http.ResponseWriter, r *http.Request) {
	device := workBuddyDeviceFrom(r.Context())
	var req struct {
		AppVersion   string          `json:"appVersion"`
		Capabilities json.RawMessage `json:"capabilities"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	capabilities, ok := validJSONObject(req.Capabilities, workBuddyMaxCapability)
	if !ok {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "capabilities must be a JSON object under 16KB", traceIDFrom(r.Context()))
		return
	}
	if len(req.AppVersion) > 64 {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "appVersion is too long", traceIDFrom(r.Context()))
		return
	}
	updated, err := m.store.UpdateWorkBuddyCapabilities(
		r.Context(), device.OrgID, device.DeviceID, strings.TrimSpace(req.AppVersion), capabilities,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "DEVICE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

// workBuddyHeartbeat 返回服务端时间与队列统计，客户端据此校时与重连。
func (m *desktopHandlers) workBuddyHeartbeat(w http.ResponseWriter, r *http.Request) {
	device := workBuddyDeviceFrom(r.Context())
	heartbeat, err := m.store.HeartbeatWorkBuddyDevice(r.Context(), device.OrgID, device.DeviceID)
	if err != nil {
		m.writeStoreError(w, r, err, "DEVICE_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, heartbeat)
}

// createWorkBuddyTask 向设备下发任务。
func (m *desktopHandlers) createWorkBuddyTask(w http.ResponseWriter, r *http.Request) {
	if !m.requirePermission(w, r, string(domain.PermissionDeviceTask)) {
		return
	}
	claims := claimsFrom(r.Context())
	orgID := r.PathValue("orgId")
	if claims.OrgID != orgID {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "org mismatch", traceIDFrom(r.Context()))
		return
	}
	var req struct {
		DeviceID string          `json:"deviceId"`
		Kind     string          `json:"kind"`
		Input    json.RawMessage `json:"input"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	if strings.TrimSpace(req.DeviceID) == "" || !workBuddyKindPattern.MatchString(req.Kind) {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "deviceId and kind are required", traceIDFrom(r.Context()))
		return
	}
	input, ok := validJSONObject(req.Input, workBuddyMaxTaskInput)
	if !ok {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "input must be a JSON object under 64KB", traceIDFrom(r.Context()))
		return
	}
	deviceID := strings.TrimSpace(req.DeviceID)
	if !m.allowRate(orgID, claims.Subject, "device.task", rateDeviceTask) {
		m.rejectRateLimited(w, r, orgID, claims.Subject, "device.task",
			map[string]any{"deviceId": deviceID, "kind": req.Kind})
		return
	}
	task, err := m.store.CreateWorkBuddyTask(r.Context(), orgID, claims.Subject, domain.WorkBuddyTaskInput{
		DeviceID: deviceID,
		Kind:     req.Kind,
		Input:    input,
	})
	if err != nil {
		m.writeStoreError(w, r, err, "DEVICE_NOT_FOUND")
		return
	}
	m.recordAction(r, orgID, claims.Subject, "device.task.create", "workbuddy_device", deviceID,
		map[string]any{"kind": req.Kind, "taskId": task.ID})
	writeJSON(w, http.StatusCreated, task)
}

// listWorkBuddyTasks 返回租户任务列表。
func (m *desktopHandlers) listWorkBuddyTasks(w http.ResponseWriter, r *http.Request) {
	if !m.requirePermission(w, r, string(domain.PermissionDeviceRead)) {
		return
	}
	claims := claimsFrom(r.Context())
	orgID := r.PathValue("orgId")
	if claims.OrgID != orgID {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "org mismatch", traceIDFrom(r.Context()))
		return
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	tasks, err := m.store.ListWorkBuddyTasks(r.Context(), orgID, limit)
	if err != nil {
		m.writeStoreError(w, r, err, "VALIDATION_ERROR")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": tasks})
}

// leaseWorkBuddyTask 设备领取一条任务；无任务时返回 task=null。
func (m *desktopHandlers) leaseWorkBuddyTask(w http.ResponseWriter, r *http.Request) {
	device := workBuddyDeviceFrom(r.Context())
	task, found, err := m.store.LeaseWorkBuddyTask(
		r.Context(), device.OrgID, device.DeviceID, workBuddyLeaseTTL,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "VALIDATION_ERROR")
		return
	}
	if !found {
		writeJSON(w, http.StatusOK, map[string]any{"task": nil})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"task": task})
}

// appendWorkBuddyTaskEvents 批量上报流式事件，重复 seq 幂等忽略。
func (m *desktopHandlers) appendWorkBuddyTaskEvents(w http.ResponseWriter, r *http.Request) {
	device := workBuddyDeviceFrom(r.Context())
	taskID := r.PathValue("taskId")
	var req struct {
		Events []struct {
			Seq  int64           `json:"seq"`
			Type string          `json:"type"`
			Data json.RawMessage `json:"data"`
		} `json:"events"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	if len(req.Events) == 0 || len(req.Events) > workBuddyMaxEventBatch {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "events must contain 1-200 items", traceIDFrom(r.Context()))
		return
	}
	events := make([]domain.WorkBuddyTaskEventInput, 0, len(req.Events))
	total := 0
	for _, event := range req.Events {
		if event.Seq <= 0 || !workBuddyEventPattern.MatchString(event.Type) {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "event seq and type are invalid", traceIDFrom(r.Context()))
			return
		}
		data, ok := validJSONObject(event.Data, workBuddyMaxEventData)
		if !ok {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "event data must be a JSON object", traceIDFrom(r.Context()))
			return
		}
		total += len(data)
		if total > workBuddyMaxEventData {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "events payload is too large", traceIDFrom(r.Context()))
			return
		}
		events = append(events, domain.WorkBuddyTaskEventInput{
			Seq: event.Seq, Type: event.Type, Data: data,
		})
	}
	lastSeq, accepted, err := m.store.AppendWorkBuddyTaskEvents(
		r.Context(), device.OrgID, device.DeviceID, taskID, events,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "TASK_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"lastSeq": lastSeq, "accepted": accepted})
}

// completeWorkBuddyTask 设备回写任务终态。
func (m *desktopHandlers) completeWorkBuddyTask(w http.ResponseWriter, r *http.Request) {
	device := workBuddyDeviceFrom(r.Context())
	var req struct {
		Status       string          `json:"status"`
		Result       json.RawMessage `json:"result"`
		ErrorMessage string          `json:"errorMessage"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	switch req.Status {
	case domain.WorkBuddyTaskSucceeded, domain.WorkBuddyTaskFailed, domain.WorkBuddyTaskCancelled:
	default:
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "status must be succeeded, failed or cancelled", traceIDFrom(r.Context()))
		return
	}
	result, ok := validJSONObject(req.Result, workBuddyMaxTaskResult)
	if !ok {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "result must be a JSON object under 64KB", traceIDFrom(r.Context()))
		return
	}
	if len(req.ErrorMessage) > 500 {
		req.ErrorMessage = req.ErrorMessage[:500]
	}
	task, err := m.store.CompleteWorkBuddyTask(
		r.Context(), device.OrgID, device.DeviceID, r.PathValue("taskId"),
		req.Status, req.ErrorMessage, result,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "TASK_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, task)
}

// listWorkBuddyTaskEvents 供前端按 afterSeq 拉取历史事件与断线重连。
func (m *desktopHandlers) listWorkBuddyTaskEvents(w http.ResponseWriter, r *http.Request) {
	if !m.requirePermission(w, r, string(domain.PermissionDeviceRead)) {
		return
	}
	claims := claimsFrom(r.Context())
	orgID := r.PathValue("orgId")
	if claims.OrgID != orgID {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "org mismatch", traceIDFrom(r.Context()))
		return
	}
	afterSeq, _ := strconv.ParseInt(r.URL.Query().Get("afterSeq"), 10, 64)
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	events, err := m.store.ListWorkBuddyTaskEvents(
		r.Context(), orgID, r.PathValue("taskId"), afterSeq, limit,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "TASK_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": events})
}

// streamWorkBuddyTaskEvents 以 SSE 推送任务事件；支持 Last-Event-ID 断线续传。
func (m *desktopHandlers) streamWorkBuddyTaskEvents(w http.ResponseWriter, r *http.Request) {
	if !m.requirePermission(w, r, string(domain.PermissionDeviceRead)) {
		return
	}
	claims := claimsFrom(r.Context())
	orgID := r.PathValue("orgId")
	if claims.OrgID != orgID {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "org mismatch", traceIDFrom(r.Context()))
		return
	}
	taskID := r.PathValue("taskId")
	afterSeq, _ := strconv.ParseInt(r.URL.Query().Get("afterSeq"), 10, 64)
	if header := strings.TrimSpace(r.Header.Get("Last-Event-ID")); header != "" {
		if parsed, err := strconv.ParseInt(header, 10, 64); err == nil && parsed > afterSeq {
			afterSeq = parsed
		}
	}
	if _, err := m.store.GetWorkBuddyTask(r.Context(), orgID, taskID); err != nil {
		m.writeStoreError(w, r, err, "TASK_NOT_FOUND")
		return
	}

	if _, ok := w.(http.Flusher); !ok {
		writeError(w, http.StatusInternalServerError, "INTERNAL", "streaming unsupported", traceIDFrom(r.Context()))
		return
	}
	flush := streamFlush(w)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	_, _ = fmt.Fprint(w, "retry: 2000\n\n")
	_ = flush()

	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	deadline := time.NewTimer(60 * time.Second)
	defer deadline.Stop()

	for {
		events, err := m.store.ListWorkBuddyTaskEvents(r.Context(), orgID, taskID, afterSeq, 200)
		if err != nil {
			return
		}
		for _, event := range events {
			payload, _ := json.Marshal(event)
			_, _ = fmt.Fprintf(w, "id: %d\nevent: %s\ndata: %s\n\n", event.Seq, event.Type, payload)
			afterSeq = event.Seq
		}
		if len(events) > 0 {
			_ = flush()
		}

		task, err := m.store.GetWorkBuddyTask(r.Context(), orgID, taskID)
		if err != nil {
			return
		}
		if domain.IsTerminalWorkBuddyTask(task.Status) && len(events) == 0 {
			_, _ = fmt.Fprintf(w, "event: done\ndata: {\"status\":%q}\n\n", task.Status)
			_ = flush()
			return
		}

		select {
		case <-r.Context().Done():
			return
		case <-deadline.C:
			_, _ = fmt.Fprint(w, "event: timeout\ndata: {}\n\n")
			_ = flush()
			return
		case <-ticker.C:
		}
	}
}
