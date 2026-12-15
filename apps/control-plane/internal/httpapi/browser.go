package httpapi

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/deos/control-plane/internal/domain"
)

const (
	browserMaxURL      = 2048
	browserMaxTitle    = 512
	browserMaxViewport = 1 << 10
	browserMaxAction   = 32 << 10
	// browserSessionActionKind 是会话内动作复用的任务类型，动作细节放进 input。
	browserSessionActionKind = "browser.action"
	// browserSessionOpenKind 是创建会话时下发给设备的任务类型。
	browserSessionOpenKind = "browser.session.open"
)

// sensitiveBrowserActions 是需要人工审批才能下发的高风险浏览器动作：
// 上传/下载文件与在页面执行脚本，都可能外泄数据或越权操作本机。
var sensitiveBrowserActions = map[string]string{
	"browser.upload":     "上传本机文件到网页",
	"browser.download":   "下载文件到本机",
	"browser.file_input": "向页面文件框写入本机文件",
	"browser.eval":       "在页面内执行脚本",
}

// isSensitiveBrowserAction 判断动作是否属于高风险清单。
func isSensitiveBrowserAction(action string) bool {
	_, ok := sensitiveBrowserActions[strings.ToLower(strings.TrimSpace(action))]
	return ok
}

// ensureSensitiveApproval 校验敏感动作是否携带已通过审批。
// 返回 false 时已写好响应，调用方直接返回即可。
func (m *desktopHandlers) ensureSensitiveApproval(
	w http.ResponseWriter, r *http.Request, orgID, approvalID string,
) bool {
	approvalID = strings.TrimSpace(approvalID)
	if approvalID == "" {
		writeError(w, http.StatusPreconditionRequired, "APPROVAL_REQUIRED",
			"sensitive browser action requires an approved approvalId", traceIDFrom(r.Context()))
		return false
	}
	approval, err := m.store.GetApproval(r.Context(), orgID, approvalID)
	if err != nil {
		m.writeStoreError(w, r, err, "APPROVAL_NOT_FOUND")
		return false
	}
	if approval.Status != "approved" {
		writeError(w, http.StatusPreconditionRequired, "APPROVAL_REQUIRED",
			"approval is not approved yet", traceIDFrom(r.Context()))
		return false
	}
	return true
}

// browserViewportSize 校验视口尺寸，避免上报异常值影响内嵌视图。
func browserViewportSize(raw json.RawMessage) (json.RawMessage, bool) {
	if len(raw) == 0 {
		return json.RawMessage(`{}`), true
	}
	if len(raw) > browserMaxViewport {
		return nil, false
	}
	var viewport domain.BrowserViewport
	if err := json.Unmarshal(raw, &viewport); err != nil {
		return nil, false
	}
	if viewport.Width < 0 || viewport.Height < 0 || viewport.Width > 10000 || viewport.Height > 10000 {
		return nil, false
	}
	return raw, true
}

// createBrowserSession 在指定设备上创建共享浏览器会话，并下发打开任务。
func (m *desktopHandlers) createBrowserSession(w http.ResponseWriter, r *http.Request) {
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
		URL      string          `json:"url"`
		Viewport json.RawMessage `json:"viewport"`
		OpenTask bool            `json:"openTask"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	deviceID := strings.TrimSpace(req.DeviceID)
	if deviceID == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "deviceId is required", traceIDFrom(r.Context()))
		return
	}
	url := strings.TrimSpace(req.URL)
	if len(url) > browserMaxURL {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "url is too long", traceIDFrom(r.Context()))
		return
	}
	viewport, ok := browserViewportSize(req.Viewport)
	if !ok {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "viewport must be {width,height}", traceIDFrom(r.Context()))
		return
	}
	if !m.allowRate(orgID, claims.Subject, "browser.session", rateBrowserSession) {
		m.rejectRateLimited(w, r, orgID, claims.Subject, "browser.session",
			map[string]any{"deviceId": deviceID})
		return
	}

	// 先建任务再建会话：设备领取到 browser.session.open 后拉起浏览器并上报 CDP 端点。
	taskID := ""
	if req.OpenTask || url != "" {
		payload, _ := json.Marshal(map[string]any{"url": url})
		task, err := m.store.CreateWorkBuddyTask(r.Context(), orgID, claims.Subject, domain.WorkBuddyTaskInput{
			DeviceID: deviceID,
			Kind:     browserSessionOpenKind,
			Input:    payload,
		})
		if err != nil {
			m.writeStoreError(w, r, err, "DEVICE_NOT_FOUND")
			return
		}
		taskID = task.ID
	}

	session, err := m.store.CreateBrowserSession(r.Context(), orgID, claims.Subject, domain.BrowserSessionInput{
		DeviceID:   deviceID,
		TaskID:     taskID,
		CurrentURL: url,
		Viewport:   viewport,
	})
	if err != nil {
		m.writeStoreError(w, r, err, "DEVICE_NOT_FOUND")
		return
	}
	m.recordAction(r, orgID, claims.Subject, "browser.session.create", "browser_session", session.ID,
		map[string]any{"deviceId": deviceID, "url": url, "taskId": taskID})
	writeJSON(w, http.StatusCreated, session)
}

// listBrowserSessions 按设备过滤返回会话列表。
func (m *desktopHandlers) listBrowserSessions(w http.ResponseWriter, r *http.Request) {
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
	sessions, err := m.store.ListBrowserSessions(
		r.Context(), orgID, strings.TrimSpace(r.URL.Query().Get("deviceId")), limit,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "VALIDATION_ERROR")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": sessions})
}

// getBrowserSession 读取单个会话，前端据此渲染内嵌视图与接管入口。
func (m *desktopHandlers) getBrowserSession(w http.ResponseWriter, r *http.Request) {
	if !m.requirePermission(w, r, string(domain.PermissionDeviceRead)) {
		return
	}
	claims := claimsFrom(r.Context())
	orgID := r.PathValue("orgId")
	if claims.OrgID != orgID {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "org mismatch", traceIDFrom(r.Context()))
		return
	}
	session, err := m.store.GetBrowserSession(r.Context(), orgID, r.PathValue("sessionId"))
	if err != nil {
		m.writeStoreError(w, r, err, "SESSION_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, session)
}

// takeoverBrowserSession 真人接管或释放会话。
// 接管后 AI 动作会被 409 拒绝，直到释放；强制接管额外要求设备管理权限。
func (m *desktopHandlers) takeoverBrowserSession(w http.ResponseWriter, r *http.Request) {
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
		Takeover *bool `json:"takeover"`
	}
	// 不带请求体视为接管（前端点一次「接管」按钮即可）。
	if r.ContentLength != 0 {
		if err := decodeJSON(w, r, &req); err != nil {
			writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
			return
		}
	}
	takeover := true
	if req.Takeover != nil {
		takeover = *req.Takeover
	}
	if takeover && !m.requirePermission(w, r, string(domain.PermissionDeviceManage)) {
		return
	}
	sessionID := r.PathValue("sessionId")
	session, err := m.store.TakeoverBrowserSession(
		r.Context(), orgID, sessionID, claims.Subject, takeover,
	)
	if err != nil {
		m.writeStoreError(w, r, err, "SESSION_NOT_FOUND")
		return
	}
	action := "browser.session.release"
	if takeover {
		action = "browser.session.takeover"
	}
	m.recordAction(r, orgID, claims.Subject, action, "browser_session", sessionID,
		map[string]any{"takeover": takeover, "deviceId": session.DeviceID})
	writeJSON(w, http.StatusOK, session)
}

// closeBrowserSession 关闭会话，同时向设备下发关闭任务回收浏览器实例。
func (m *desktopHandlers) closeBrowserSession(w http.ResponseWriter, r *http.Request) {
	if !m.requirePermission(w, r, string(domain.PermissionDeviceTask)) {
		return
	}
	claims := claimsFrom(r.Context())
	orgID := r.PathValue("orgId")
	if claims.OrgID != orgID {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "org mismatch", traceIDFrom(r.Context()))
		return
	}
	sessionID := r.PathValue("sessionId")
	session, err := m.store.GetBrowserSession(r.Context(), orgID, sessionID)
	if err != nil {
		m.writeStoreError(w, r, err, "SESSION_NOT_FOUND")
		return
	}
	closed, err := m.store.CloseBrowserSession(
		r.Context(), orgID, sessionID, claims.Subject, traceIDFrom(r.Context()), clientIP(r),
	)
	if err != nil {
		m.writeStoreError(w, r, err, "SESSION_NOT_FOUND")
		return
	}
	if !domain.IsTerminalBrowserSession(session.Status) {
		payload, _ := json.Marshal(map[string]any{"sessionId": sessionID})
		_, _ = m.store.CreateWorkBuddyTask(r.Context(), orgID, claims.Subject, domain.WorkBuddyTaskInput{
			DeviceID: session.DeviceID,
			Kind:     "browser.session.close",
			Input:    payload,
		})
	}
	writeJSON(w, http.StatusOK, closed)
}

// dispatchBrowserAction 把一次浏览器动作（导航/点击/截图等）下发给会话所属设备。
// 真人接管期间拒绝 AI 动作，避免与手工操作互相踩踏。
func (m *desktopHandlers) dispatchBrowserAction(w http.ResponseWriter, r *http.Request) {
	if !m.requirePermission(w, r, string(domain.PermissionDeviceTask)) {
		return
	}
	claims := claimsFrom(r.Context())
	orgID := r.PathValue("orgId")
	if claims.OrgID != orgID {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "org mismatch", traceIDFrom(r.Context()))
		return
	}
	sessionID := r.PathValue("sessionId")
	session, err := m.store.GetBrowserSession(r.Context(), orgID, sessionID)
	if err != nil {
		m.writeStoreError(w, r, err, "SESSION_NOT_FOUND")
		return
	}
	if domain.IsTerminalBrowserSession(session.Status) {
		writeError(w, http.StatusConflict, "SESSION_CLOSED", "session is closed", traceIDFrom(r.Context()))
		return
	}
	if session.Status == domain.BrowserSessionTakenOver {
		writeError(w, http.StatusConflict, "SESSION_TAKEN_OVER",
			"session is under human takeover, retry after release", traceIDFrom(r.Context()))
		return
	}
	var req struct {
		Action     string          `json:"action"`
		Params     json.RawMessage `json:"params"`
		ApprovalID string          `json:"approvalId"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	if !workBuddyKindPattern.MatchString(req.Action) {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "action must match [a-zA-Z0-9._-]", traceIDFrom(r.Context()))
		return
	}
	params, ok := validJSONObject(req.Params, browserMaxAction)
	if !ok {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "params must be a JSON object under 32KB", traceIDFrom(r.Context()))
		return
	}
	if !m.allowRate(orgID, claims.Subject, "browser.action", rateBrowserAction) {
		m.rejectRateLimited(w, r, orgID, claims.Subject, "browser.action",
			map[string]any{"sessionId": sessionID, "action": req.Action})
		return
	}
	// 敏感动作必须携带已通过的审批，避免 AI 自主外发或读取本机文件。
	sensitive := isSensitiveBrowserAction(req.Action)
	if sensitive && !m.ensureSensitiveApproval(w, r, orgID, req.ApprovalID) {
		return
	}
	payload, _ := json.Marshal(map[string]any{
		"sessionId": sessionID,
		"action":    req.Action,
		"params":    json.RawMessage(params),
	})
	task, err := m.store.CreateWorkBuddyTask(r.Context(), orgID, claims.Subject, domain.WorkBuddyTaskInput{
		DeviceID: session.DeviceID,
		Kind:     browserSessionActionKind,
		Input:    payload,
	})
	if err != nil {
		m.writeStoreError(w, r, err, "DEVICE_NOT_FOUND")
		return
	}
	m.recordAction(r, orgID, claims.Subject, "browser.action", "browser_session", sessionID,
		map[string]any{
			"action":     req.Action,
			"taskId":     task.ID,
			"deviceId":   session.DeviceID,
			"sensitive":  sensitive,
			"approvalId": strings.TrimSpace(req.ApprovalID),
		})
	writeJSON(w, http.StatusCreated, task)
}

// reportBrowserSession 由设备上报 CDP 端点、页面地址与视口。
func (m *desktopHandlers) reportBrowserSession(w http.ResponseWriter, r *http.Request) {
	device := workBuddyDeviceFrom(r.Context())
	var req struct {
		Status      string          `json:"status"`
		CDPEndpoint string          `json:"cdpEndpoint"`
		WSURL       string          `json:"wsUrl"`
		CurrentURL  string          `json:"currentUrl"`
		Title       string          `json:"title"`
		Viewport    json.RawMessage `json:"viewport"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	if len(req.CDPEndpoint) > browserMaxURL || len(req.WSURL) > browserMaxURL || len(req.CurrentURL) > browserMaxURL {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "endpoint or url is too long", traceIDFrom(r.Context()))
		return
	}
	if len(req.Title) > browserMaxTitle {
		req.Title = req.Title[:browserMaxTitle]
	}
	viewport, ok := browserViewportSize(req.Viewport)
	if !ok {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "viewport must be {width,height}", traceIDFrom(r.Context()))
		return
	}
	session, err := m.store.ReportBrowserSession(
		r.Context(), device.OrgID, device.DeviceID, r.PathValue("sessionId"),
		domain.BrowserSessionReport{
			Status:      strings.TrimSpace(req.Status),
			CDPEndpoint: strings.TrimSpace(req.CDPEndpoint),
			WSURL:       strings.TrimSpace(req.WSURL),
			CurrentURL:  strings.TrimSpace(req.CurrentURL),
			Title:       strings.TrimSpace(req.Title),
			Viewport:    viewport,
		},
	)
	if err != nil {
		m.writeStoreError(w, r, err, "SESSION_NOT_FOUND")
		return
	}
	writeJSON(w, http.StatusOK, session)
}
