package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/webaccess"
	"github.com/deos/control-plane/internal/workspace"
)

// 请求体读取上限。正文本身受限，这里额外留出 JSON 转义与信封字段的空间，
// 使合法的最长地址和标题不会被误判为超限。
const (
	// webFetchBodyMaxBytes = 契约允许的最长地址（2048 字符）+ 信封余量。
	webFetchBodyMaxBytes = 4096
	// webSaveEnvelopeBytes 覆盖 url、title 与 JSON 转义带来的额外字节。
	webSaveEnvelopeBytes = 64 << 10
)

// webPageFetcher 是工作区网页抓取能力。Task 7 接入真实服务，测试使用固定结果的实现。
type webPageFetcher interface {
	Fetch(ctx context.Context, workspaceID, rawURL string) (webaccess.Page, error)
}

// WithWebAccess 配置网页访问能力。disabled 表示部署层面关闭，saveMaxBytes 限制保存正文的大小。
func WithWebAccess(fetcher webPageFetcher, disabled bool, saveMaxBytes int64) Option {
	return func(h *Handlers) {
		h.webFetcher = fetcher
		h.webAccessDisabled = disabled
		h.webSaveMaxBytes = saveMaxBytes
	}
}

// webPolicyReader 只读取工作区运行时策略，避免为抓取流程引入完整的策略存储接口。
type webPolicyReader interface {
	GetWorkspaceRuntimePolicy(ctx context.Context, orgID, workspaceID string) (workspace.RuntimePolicy, error)
}

// webAccessAvailable 判断部署是否配置了可用的网页访问能力。
func (m *workspaceHandlers) webAccessAvailable(w http.ResponseWriter, r *http.Request) bool {
	if m.webFetcher == nil || m.webAccessDisabled {
		writeError(w, http.StatusServiceUnavailable, "WEB_ACCESS_UNAVAILABLE",
			"web access is disabled in this deployment", traceIDFrom(r.Context()))
		return false
	}
	return true
}

// webAccessEnabled 校验工作区策略是否允许网页访问。
func (m *workspaceHandlers) webAccessEnabled(w http.ResponseWriter, r *http.Request, orgID, workspaceID string) bool {
	policies, ok := m.store.(webPolicyReader)
	if !ok {
		writeError(w, http.StatusServiceUnavailable, "WEB_ACCESS_UNAVAILABLE",
			"workspace runtime policy is unavailable", traceIDFrom(r.Context()))
		return false
	}
	policy, err := policies.GetWorkspaceRuntimePolicy(r.Context(), orgID, workspaceID)
	if err != nil {
		m.writeStoreError(w, r, err, "WORKSPACE_NOT_FOUND")
		return false
	}
	if !policy.WebAccessEnabled {
		writeError(w, http.StatusForbidden, "WEB_ACCESS_DISABLED",
			"web access is disabled for this workspace", traceIDFrom(r.Context()))
		return false
	}
	return true
}

// webFetch 抓取并提取工作区指定网页，审计只记录目标主机、响应大小与耗时。
func (m *workspaceHandlers) webFetch(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	ws, ok := m.loadOwnedWorkspace(w, r)
	if !ok {
		return
	}
	if !m.webAccessAvailable(w, r) {
		return
	}
	if !m.webAccessEnabled(w, r, ws.OrgID, ws.ID) {
		return
	}
	claims := claimsFrom(r.Context())
	if !m.allowRate(ws.OrgID, claims.Subject, "web.fetch", rateWebFetch) {
		m.rejectRateLimited(w, r, ws.OrgID, claims.Subject, "web.fetch", nil)
		return
	}
	if !m.allowRate(ws.OrgID, "workspace:"+ws.ID, "web.fetch", rateWebFetchWorkspace) {
		m.rejectRateLimited(w, r, ws.OrgID, claims.Subject, "web.fetch", nil)
		return
	}

	var req struct {
		URL string `json:"url"`
	}
	// 上限覆盖契约允许的最长地址（2048 字符）加信封，避免合法长地址被拒。
	r.Body = http.MaxBytesReader(w, r.Body, webFetchBodyMaxBytes)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	if strings.TrimSpace(req.URL) == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "url is required", traceIDFrom(r.Context()))
		return
	}

	page, err := m.webFetcher.Fetch(r.Context(), ws.ID, strings.TrimSpace(req.URL))
	if err != nil {
		m.writeWebFetchError(w, r, err, webHostOf(strings.TrimSpace(req.URL)))
		return
	}
	encoded, err := json.Marshal(page)
	if err != nil {
		m.logger.Error("encode web page", "err", err, "trace_id", traceIDFrom(r.Context()))
		writeError(w, http.StatusInternalServerError, "INTERNAL", "internal error", traceIDFrom(r.Context()))
		return
	}
	m.recordAction(r, ws.OrgID, claims.Subject, "web.fetch", "workspace", ws.ID, map[string]any{
		"host":       webPageHost(page),
		"status":     http.StatusOK,
		"bytes":      len(encoded),
		"durationMs": time.Since(started).Milliseconds(),
	})
	writeJSON(w, http.StatusOK, page)
}

// writeWebFetchError 把抓取错误映射为稳定状态码。原始 URL 不进入响应或日志：
// 502 分支只记录目标主机名和一个粗粒度错误类别，因为包装后的 *url.Error
// 含有完整路径与查询参数。
func (m *workspaceHandlers) writeWebFetchError(w http.ResponseWriter, r *http.Request, err error, host string) {
	traceID := traceIDFrom(r.Context())
	switch {
	case errors.Is(err, webaccess.ErrURLNotAllowed):
		writeError(w, http.StatusBadRequest, "URL_NOT_ALLOWED", "url is not allowed", traceID)
	case errors.Is(err, webaccess.ErrTooLarge):
		writeError(w, http.StatusRequestEntityTooLarge, "FETCH_TOO_LARGE", "web page is too large", traceID)
	case errors.Is(err, webaccess.ErrUnsupportedContent):
		writeError(w, http.StatusUnsupportedMediaType, "UNSUPPORTED_CONTENT", "unsupported content type", traceID)
	case errors.Is(err, webaccess.ErrBudgetExceeded):
		writeError(w, http.StatusTooManyRequests, "WEB_BUDGET_EXCEEDED", "web fetch budget exceeded", traceID)
	default:
		m.logger.Warn("web fetch failed", "host", host, "class", webFetchErrorClass(err), "trace_id", traceID)
		writeError(w, http.StatusBadGateway, "FETCH_FAILED", "web fetch failed", traceID)
	}
}

// webFetchErrorClass 把抓取错误归为可记录的粗粒度类别，不含地址、路径或原因文本。
func webFetchErrorClass(err error) string {
	switch {
	case errors.Is(err, webaccess.ErrURLNotAllowed):
		return "url_not_allowed"
	case errors.Is(err, webaccess.ErrFetchFailed):
		return "fetch_failed"
	case errors.Is(err, context.Canceled):
		return "canceled"
	case errors.Is(err, context.DeadlineExceeded):
		return "timeout"
	default:
		return "unknown"
	}
}

// webPageHost 返回页面最终地址的主机名，仅用于审计，不含路径、查询或凭据。
func webPageHost(page webaccess.Page) string {
	raw := page.FinalURL
	if raw == "" {
		raw = page.URL
	}
	return webHostOf(raw)
}

// webHostOf 从任意地址中只取出主机名，路径、查询、片段和凭据都被丢弃。
func webHostOf(raw string) string {
	parsed, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return parsed.Hostname()
}

// webSave 把抓取到的正文连同来源块写入工作区 web/ 目录。
func (m *workspaceHandlers) webSave(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	ws, ok := m.loadOwnedWorkspace(w, r)
	if !ok {
		return
	}
	if !m.webAccessAvailable(w, r) {
		return
	}
	if m.workspaceVolumes == nil {
		writeError(w, http.StatusServiceUnavailable, "VOLUMES_UNAVAILABLE",
			"workspace volumes are not configured", traceIDFrom(r.Context()))
		return
	}

	var req struct {
		URL     string `json:"url"`
		Title   string `json:"title"`
		Content string `json:"content"`
	}
	// 请求体上限 = 正文上限 + 固定信封余量。只按 webSaveMaxBytes+1 读取会让
	// JSON 转义、url 和 title 挤占正文额度，恰好 20MB 的正文会因标题较长而被拒。
	r.Body = http.MaxBytesReader(w, r.Body, m.webSaveMaxBytes+webSaveEnvelopeBytes)
	extendReadDeadline(w)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeError(w, http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE",
				"saved page exceeds the size limit", traceIDFrom(r.Context()))
			return
		}
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "invalid request body", traceIDFrom(r.Context()))
		return
	}
	req.URL = strings.TrimSpace(req.URL)
	if req.URL == "" || req.Content == "" {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", "url and content are required", traceIDFrom(r.Context()))
		return
	}

	now := time.Now().UTC()
	provenance := "> 来源：" + req.URL + "\n> 抓取时间：" + now.Format(time.RFC3339) + "\n\n"
	final := provenance + req.Content
	if int64(len(final)) > m.webSaveMaxBytes {
		writeError(w, http.StatusRequestEntityTooLarge, "PAYLOAD_TOO_LARGE",
			"saved page exceeds the size limit", traceIDFrom(r.Context()))
		return
	}

	volume, err := workspace.EnsureVolume(r.Context(), m.workspaceVolumes, ws)
	if err != nil {
		m.writeVolumeProxyError(w, r, err)
		return
	}
	if err := m.workspaceVolumes.Mkdir(r.Context(), volume.ID, ws.OrgID, "web"); err != nil &&
		!errors.Is(err, nodeagent.ErrFileExists) && !errors.Is(err, nodeagent.ErrConflict) {
		m.writeVolumeProxyError(w, r, err)
		return
	}

	ctx := r.Context()
	for attempt := 0; attempt < 20; attempt++ {
		path := "web/" + webaccess.SaveName(req.Title, now, attempt)
		err := m.workspaceVolumes.UploadIfAbsent(
			ctx, volume.ID, ws.OrgID, path, strings.NewReader(final), int64(len(final)),
		)
		if errors.Is(err, nodeagent.ErrFileExists) {
			continue
		}
		if err != nil {
			m.writeVolumeProxyError(w, r, err)
			return
		}
		m.recordAction(r, ws.OrgID, claimsFrom(ctx).Subject, "web.save", "workspace", ws.ID, map[string]any{
			"path":       path,
			"bytes":      len(final),
			"durationMs": time.Since(started).Milliseconds(),
		})
		writeJSON(w, http.StatusOK, map[string]any{"path": path, "bytes": len(final)})
		return
	}
	writeError(w, http.StatusConflict, "CONFLICT", "could not allocate a unique file name", traceIDFrom(ctx))
}
