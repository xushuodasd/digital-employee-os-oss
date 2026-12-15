package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/deos/control-plane/internal/auth"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/store"
	"github.com/deos/control-plane/internal/webaccess"
	"github.com/deos/control-plane/internal/workspace"
)

// webAccessTestStore 在内存存储之上提供可控的运行时策略，并捕获审计记录。
// 审计载荷在内存实现中被替换为哈希，测试只能通过包装 AppendAudit 观察明文。
type webAccessTestStore struct {
	store.Store
	policy    workspace.RuntimePolicy
	policyErr error

	mu     sync.Mutex
	audits []store.AuditRecord
}

func (s *webAccessTestStore) GetWorkspaceRuntimePolicy(context.Context, string, string) (workspace.RuntimePolicy, error) {
	return s.policy, s.policyErr
}

func (s *webAccessTestStore) AppendAudit(_ context.Context, rec store.AuditRecord) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.audits = append(s.audits, rec)
	return nil
}

func (s *webAccessTestStore) auditRecords(action string) []store.AuditRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []store.AuditRecord
	for _, rec := range s.audits {
		if rec.Action == action {
			out = append(out, rec)
		}
	}
	return out
}

// webaccessFake 是固定结果的抓取实现；名称区别于 workspace_runtime_policy_test.go 的 stub。
type webaccessFake struct {
	page webaccess.Page
	err  error
}

func (f *webaccessFake) Fetch(context.Context, string, string) (webaccess.Page, error) {
	return f.page, f.err
}

func newWebAccessTestRouter(
	t *testing.T,
	st *webAccessTestStore,
	fetcher webPageFetcher,
	disabled bool,
	saveMaxBytes int64,
	volumes nodeagent.Volumes,
) (http.Handler, *auth.Manager, string) {
	t.Helper()
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(
		slog.Default(), st, manager, internalToken, 12, "http://127.0.0.1:9",
		WithWorkspaceRuntime(nil, volumes, workspace.Profile{}, "", ""),
		WithWebAccess(fetcher, disabled, saveMaxBytes),
	)
	token := issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
	return router, manager, token
}

// newWebAccessTestRouterWithLog 让日志断言用例可以把输出写入 buffer。
func newWebAccessTestRouterWithLog(
	t *testing.T,
	st *webAccessTestStore,
	fetcher webPageFetcher,
	logger *slog.Logger,
	saveMaxBytes int64,
	volumes nodeagent.Volumes,
) (http.Handler, string) {
	t.Helper()
	manager := auth.NewManager(testSecret, 15*time.Minute)
	router := NewRouter(
		logger, st, manager, internalToken, 12, "http://127.0.0.1:9",
		WithWorkspaceRuntime(nil, volumes, workspace.Profile{}, "", ""),
		WithWebAccess(fetcher, false, saveMaxBytes),
	)
	return router, issueWorkspaceToken(t, manager, desktopUserID, demoOrgID, "owner")
}

func webAccessPath(orgID, workspaceID, action string) string {
	return "/v1/orgs/" + orgID + "/workspaces/" + workspaceID + "/web/" + action
}

func TestWebFetchRequiresEnabledPolicy(t *testing.T) {
	st := &webAccessTestStore{Store: store.NewMemory()}
	router, _, token := newWebAccessTestRouter(t, st, &webaccessFake{}, false, 1<<20, nil)
	ws := createPersonalWorkspace(t, router, demoOrgID, token)

	reply := doJSON(t, router, http.MethodPost, webAccessPath(demoOrgID, ws.ID, "fetch"), token, "",
		map[string]string{"url": "https://example.com/"})
	if reply.Code != http.StatusForbidden || !strings.Contains(reply.Body.String(), `"code":"WEB_ACCESS_DISABLED"`) {
		t.Fatalf("disabled workspace policy = %d: %s", reply.Code, reply.Body.String())
	}
}

func TestWebFetchDeploymentDisabled(t *testing.T) {
	st := &webAccessTestStore{Store: store.NewMemory(), policy: workspace.RuntimePolicy{WebAccessEnabled: true}}
	router, _, token := newWebAccessTestRouter(t, st, &webaccessFake{}, true, 1<<20, nil)
	ws := createPersonalWorkspace(t, router, demoOrgID, token)

	reply := doJSON(t, router, http.MethodPost, webAccessPath(demoOrgID, ws.ID, "fetch"), token, "",
		map[string]string{"url": "https://example.com/"})
	if reply.Code != http.StatusServiceUnavailable || !strings.Contains(reply.Body.String(), `"code":"WEB_ACCESS_UNAVAILABLE"`) {
		t.Fatalf("deployment-disabled fetch = %d: %s", reply.Code, reply.Body.String())
	}
}

func TestWebFetchReturnsPageAndAudits(t *testing.T) {
	page := webaccess.Page{
		URL:         "https://example.com/private/path?token=abc",
		FinalURL:    "https://example.com/final/secret?token=abc",
		Title:       "Example",
		Text:        "readable body",
		Links:       []webaccess.Link{{Text: "next", URL: "https://example.com/next"}},
		Tables:      []webaccess.Table{},
		ContentType: "text/html",
		Notice:      webaccess.NoticeNone,
		Truncated:   false,
		FetchedAt:   time.Date(2026, 12, 5, 8, 30, 0, 0, time.UTC),
	}
	st := &webAccessTestStore{Store: store.NewMemory(), policy: workspace.RuntimePolicy{WebAccessEnabled: true}}
	router, _, token := newWebAccessTestRouter(t, st, &webaccessFake{page: page}, false, 1<<20, nil)
	ws := createPersonalWorkspace(t, router, demoOrgID, token)

	reply := doJSON(t, router, http.MethodPost, webAccessPath(demoOrgID, ws.ID, "fetch"), token, "",
		map[string]string{"url": page.URL})
	if reply.Code != http.StatusOK {
		t.Fatalf("fetch = %d: %s", reply.Code, reply.Body.String())
	}
	var got webaccess.Page
	if err := json.Unmarshal(reply.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.URL != page.URL || got.FinalURL != page.FinalURL || got.Title != page.Title ||
		got.Text != page.Text || got.ContentType != page.ContentType || got.Notice != page.Notice ||
		!got.FetchedAt.Equal(page.FetchedAt) || len(got.Links) != 1 || got.Links[0].URL != "https://example.com/next" {
		t.Fatalf("page = %+v", got)
	}

	records := st.auditRecords("web.fetch")
	if len(records) != 1 {
		t.Fatalf("web.fetch audits = %d, want 1", len(records))
	}
	rec := records[0]
	if rec.OrgID != demoOrgID || rec.ActorID != desktopUserID || rec.ResourceType != "workspace" ||
		rec.ResourceID != ws.ID || rec.TraceID == "" {
		t.Fatalf("audit identity = %+v", rec)
	}
	var payload struct {
		Host   string `json:"host"`
		Status int    `json:"status"`
		Bytes  int    `json:"bytes"`
	}
	if err := json.Unmarshal(rec.Payload, &payload); err != nil {
		t.Fatalf("audit payload: %v", err)
	}
	if payload.Host != "example.com" || payload.Status != http.StatusOK {
		t.Fatalf("audit payload = %+v", payload)
	}
	encoded, err := json.Marshal(page)
	if err != nil {
		t.Fatal(err)
	}
	if payload.Bytes != len(encoded) {
		t.Fatalf("audit bytes = %d, want %d", payload.Bytes, len(encoded))
	}
	raw := string(rec.Payload)
	for _, leaked := range []string{"/private", "/final", "secret", "token=abc"} {
		if strings.Contains(raw, leaked) {
			t.Fatalf("audit payload leaked %q: %s", leaked, raw)
		}
	}
}

func TestWebFetchMapsErrors(t *testing.T) {
	st := &webAccessTestStore{Store: store.NewMemory(), policy: workspace.RuntimePolicy{WebAccessEnabled: true}}
	fake := &webaccessFake{}
	router, _, token := newWebAccessTestRouter(t, st, fake, false, 1<<20, nil)
	ws := createPersonalWorkspace(t, router, demoOrgID, token)

	for _, tc := range []struct {
		name   string
		err    error
		status int
		code   string
	}{
		{"url not allowed", fmt.Errorf("blocked: %w", webaccess.ErrURLNotAllowed), http.StatusBadRequest, "URL_NOT_ALLOWED"},
		{"too large", fmt.Errorf("oversize: %w", webaccess.ErrTooLarge), http.StatusRequestEntityTooLarge, "FETCH_TOO_LARGE"},
		{"unsupported", fmt.Errorf("media: %w", webaccess.ErrUnsupportedContent), http.StatusUnsupportedMediaType, "UNSUPPORTED_CONTENT"},
		{"budget", webaccess.ErrBudgetExceeded, http.StatusTooManyRequests, "WEB_BUDGET_EXCEEDED"},
		{"fetch failed", fmt.Errorf("transport: %w", webaccess.ErrFetchFailed), http.StatusBadGateway, "FETCH_FAILED"},
		{"unknown", fmt.Errorf("boom"), http.StatusBadGateway, "FETCH_FAILED"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fake.err = tc.err
			reply := doJSON(t, router, http.MethodPost, webAccessPath(demoOrgID, ws.ID, "fetch"), token, "",
				map[string]string{"url": "https://example.com/"})
			if reply.Code != tc.status || !strings.Contains(reply.Body.String(), `"code":"`+tc.code+`"`) {
				t.Fatalf("%s = %d: %s", tc.name, reply.Code, reply.Body.String())
			}
		})
	}
}

func TestWebFetchRateLimited(t *testing.T) {
	page := webaccess.Page{URL: "https://example.com/", FinalURL: "https://example.com/"}
	st := &webAccessTestStore{Store: store.NewMemory(), policy: workspace.RuntimePolicy{WebAccessEnabled: true}}
	router, _, token := newWebAccessTestRouter(t, st, &webaccessFake{page: page}, false, 1<<20, nil)
	ws := createPersonalWorkspace(t, router, demoOrgID, token)
	path := webAccessPath(demoOrgID, ws.ID, "fetch")

	for i := 1; i <= 30; i++ {
		reply := doJSON(t, router, http.MethodPost, path, token, "", map[string]string{"url": page.URL})
		if reply.Code != http.StatusOK {
			t.Fatalf("request %d = %d: %s", i, reply.Code, reply.Body.String())
		}
	}
	limited := doJSON(t, router, http.MethodPost, path, token, "", map[string]string{"url": page.URL})
	if limited.Code != http.StatusTooManyRequests || !strings.Contains(limited.Body.String(), `"code":"TOO_MANY_REQUESTS"`) {
		t.Fatalf("31st request = %d: %s", limited.Code, limited.Body.String())
	}
}

func TestWebFetchCrossTenant(t *testing.T) {
	st := &webAccessTestStore{Store: store.NewMemory(), policy: workspace.RuntimePolicy{WebAccessEnabled: true}}
	router, manager, token := newWebAccessTestRouter(t, st, &webaccessFake{}, false, 1<<20, nil)
	ws := createPersonalWorkspace(t, router, demoOrgID, token)
	other := issueWorkspaceToken(t, manager, "00000000-0000-0000-0000-000000000011", otherOrgID, "owner")

	reply := doJSON(t, router, http.MethodPost, webAccessPath(demoOrgID, ws.ID, "fetch"), other, "",
		map[string]string{"url": "https://example.com/"})
	if reply.Code != http.StatusForbidden && reply.Code != http.StatusNotFound {
		t.Fatalf("cross-tenant fetch = %d: %s", reply.Code, reply.Body.String())
	}
}

func saveContent(t *testing.T, router http.Handler, path, token, url, title, content string) map[string]any {
	t.Helper()
	reply := doJSON(t, router, http.MethodPost, path, token, "", map[string]string{
		"url": url, "title": title, "content": content,
	})
	if reply.Code != http.StatusOK {
		t.Fatalf("save = %d: %s", reply.Code, reply.Body.String())
	}
	var saved map[string]any
	if err := json.Unmarshal(reply.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	return saved
}

func TestWebSaveWritesFile(t *testing.T) {
	volumes := nodeagent.NewFakeVolumes()
	st := &webAccessTestStore{Store: store.NewMemory(), policy: workspace.RuntimePolicy{WebAccessEnabled: true}}
	router, _, token := newWebAccessTestRouter(t, st, &webaccessFake{}, false, 1<<20, volumes)
	ws := createPersonalWorkspace(t, router, demoOrgID, token)

	const (
		url     = "https://example.com/article"
		title   = "My Article"
		content = "# Heading\n\nbody text"
	)
	saved := saveContent(t, router, webAccessPath(demoOrgID, ws.ID, "save"), token, url, title, content)
	path, _ := saved["path"].(string)
	if !strings.HasPrefix(path, "web/") || !strings.HasSuffix(path, ".md") {
		t.Fatalf("saved path = %q", path)
	}
	written := volumes.Files[ws.ID][path]
	if len(written) == 0 {
		t.Fatalf("no file at %q", path)
	}
	if !strings.Contains(string(written), "> 来源："+url) || !strings.Contains(string(written), content) {
		t.Fatalf("saved body missing provenance or content: %s", written)
	}
	if bytes, _ := saved["bytes"].(float64); int(bytes) != len(written) {
		t.Fatalf("reported bytes = %v, file = %d", saved["bytes"], len(written))
	}

	records := st.auditRecords("web.save")
	if len(records) != 1 {
		t.Fatalf("web.save audits = %d, want 1", len(records))
	}
	var payload struct {
		Path  string `json:"path"`
		Bytes int    `json:"bytes"`
	}
	if err := json.Unmarshal(records[0].Payload, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Path != path || payload.Bytes != len(written) {
		t.Fatalf("audit payload = %+v", payload)
	}
}

func TestWebSaveTwiceAddsSuffix(t *testing.T) {
	volumes := nodeagent.NewFakeVolumes()
	st := &webAccessTestStore{Store: store.NewMemory(), policy: workspace.RuntimePolicy{WebAccessEnabled: true}}
	router, _, token := newWebAccessTestRouter(t, st, &webaccessFake{}, false, 1<<20, volumes)
	ws := createPersonalWorkspace(t, router, demoOrgID, token)
	path := webAccessPath(demoOrgID, ws.ID, "save")

	first := saveContent(t, router, path, token, "https://example.com/a", "Same Title", "one")
	second := saveContent(t, router, path, token, "https://example.com/b", "Same Title", "two")
	firstPath, _ := first["path"].(string)
	secondPath, _ := second["path"].(string)
	if firstPath == secondPath || !strings.HasSuffix(secondPath, "-2.md") {
		t.Fatalf("paths = %q, %q", firstPath, secondPath)
	}
	if len(volumes.Files[ws.ID][firstPath]) == 0 || len(volumes.Files[ws.ID][secondPath]) == 0 {
		t.Fatalf("both files should exist: %q %q", firstPath, secondPath)
	}
}

func TestWebSaveRejectsOverLimit(t *testing.T) {
	const saveMaxBytes = int64(20 << 20)
	volumes := nodeagent.NewFakeVolumes()
	st := &webAccessTestStore{Store: store.NewMemory(), policy: workspace.RuntimePolicy{WebAccessEnabled: true}}
	router, _, token := newWebAccessTestRouter(t, st, &webaccessFake{}, false, saveMaxBytes, volumes)
	ws := createPersonalWorkspace(t, router, demoOrgID, token)
	path := webAccessPath(demoOrgID, ws.ID, "save")

	const url = "https://example.com/article"
	// RFC3339 时间戳固定 20 字节，因此来源块长度可精确计算。
	provenance := "> 来源：" + url + "\n> 抓取时间：" + time.Now().UTC().Format(time.RFC3339) + "\n\n"
	exact := strings.Repeat("a", int(saveMaxBytes)-len(provenance))

	saved := saveContent(t, router, path, token, url, "exact", exact)
	savedPath, _ := saved["path"].(string)
	if size := len(volumes.Files[ws.ID][savedPath]); int64(size) != saveMaxBytes {
		t.Fatalf("exact save size = %d, want %d", size, saveMaxBytes)
	}
	if bytes, _ := saved["bytes"].(float64); int64(bytes) != saveMaxBytes {
		t.Fatalf("exact reported bytes = %v", saved["bytes"])
	}

	over := doJSON(t, router, http.MethodPost, path, token, "", map[string]string{
		"url": url, "title": "over", "content": exact + "b",
	})
	if over.Code != http.StatusRequestEntityTooLarge || !strings.Contains(over.Body.String(), `"code":"PAYLOAD_TOO_LARGE"`) {
		t.Fatalf("over-limit save = %d: %s", over.Code, over.Body.String())
	}
}

func TestWebSaveVolumesUnavailable(t *testing.T) {
	st := &webAccessTestStore{Store: store.NewMemory(), policy: workspace.RuntimePolicy{WebAccessEnabled: true}}
	router, _, token := newWebAccessTestRouter(t, st, &webaccessFake{}, false, 1<<20, nil)
	ws := createPersonalWorkspace(t, router, demoOrgID, token)

	reply := doJSON(t, router, http.MethodPost, webAccessPath(demoOrgID, ws.ID, "save"), token, "", map[string]string{
		"url": "https://example.com/", "content": "body",
	})
	if reply.Code != http.StatusServiceUnavailable || !strings.Contains(reply.Body.String(), `"code":"VOLUMES_UNAVAILABLE"`) {
		t.Fatalf("save without volumes = %d: %s", reply.Code, reply.Body.String())
	}
}

// TestWebFetchFailureDoesNotLogURL 确认 502 分支只记录主机名和错误类别，
// 包装后的 *url.Error 里的路径与查询参数不得进入日志。
func TestWebFetchFailureDoesNotLogURL(t *testing.T) {
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	st := &webAccessTestStore{Store: store.NewMemory(), policy: workspace.RuntimePolicy{WebAccessEnabled: true}}
	// 用 *url.Error 模拟真实传输层错误，它内含完整路径与查询。
	fake := &webaccessFake{err: &url.Error{Op: "Get", URL: "https://example.com/private/secret?token=abc", Err: fmt.Errorf("%w: dial tcp", webaccess.ErrFetchFailed)}}
	router, token := newWebAccessTestRouterWithLog(t, st, fake, logger, 1<<20, nil)
	ws := createPersonalWorkspace(t, router, demoOrgID, token)

	reply := doJSON(t, router, http.MethodPost, webAccessPath(demoOrgID, ws.ID, "fetch"), token, "",
		map[string]string{"url": "https://example.com/private/secret?token=abc"})
	if reply.Code != http.StatusBadGateway || !strings.Contains(reply.Body.String(), `"code":"FETCH_FAILED"`) {
		t.Fatalf("fetch failure = %d: %s", reply.Code, reply.Body.String())
	}

	logged := logBuf.String()
	if !strings.Contains(logged, "host=example.com") || !strings.Contains(logged, "class=fetch_failed") {
		t.Fatalf("log missing redacted host/class: %s", logged)
	}
	for _, leaked := range []string{"/private", "secret", "token=abc", "dial tcp"} {
		if strings.Contains(logged, leaked) {
			t.Fatalf("fetch failure log leaked %q: %s", leaked, logged)
		}
	}
}

// TestWebFetchRejectsInvalidBody 区分解码失败（VALIDATION_ERROR）与空地址。
func TestWebFetchRejectsInvalidBody(t *testing.T) {
	st := &webAccessTestStore{Store: store.NewMemory(), policy: workspace.RuntimePolicy{WebAccessEnabled: true}}
	router, _, token := newWebAccessTestRouter(t, st, &webaccessFake{}, false, 1<<20, nil)
	ws := createPersonalWorkspace(t, router, demoOrgID, token)
	path := webAccessPath(demoOrgID, ws.ID, "fetch")

	for _, tc := range []struct {
		name string
		body any
		want string
	}{
		{"empty url", map[string]string{"url": "  "}, "url is required"},
		{"invalid json", "not-json", "invalid request body"},
		{"unknown field", map[string]string{"url": "https://example.com/", "extra": "x"}, "invalid request body"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reply := doJSON(t, router, http.MethodPost, path, token, "", tc.body)
			if reply.Code != http.StatusBadRequest || !strings.Contains(reply.Body.String(), `"code":"VALIDATION_ERROR"`) {
				t.Fatalf("%s = %d: %s", tc.name, reply.Code, reply.Body.String())
			}
			if !strings.Contains(reply.Body.String(), tc.want) {
				t.Fatalf("%s message = %s, want to contain %q", tc.name, reply.Body.String(), tc.want)
			}
		})
	}
}

// TestWebFetchAcceptsLongURL 确认契约允许的最长地址（2048 字符）不会被请求体上限拒绝。
func TestWebFetchAcceptsLongURL(t *testing.T) {
	// 构造一个 2048 字符的合法地址：主机名 + 长路径。
	query := strings.Repeat("a", 2048-len("https://example.com/p?x="))
	longURL := "https://example.com/p?x=" + query
	if len(longURL) != 2048 {
		t.Fatalf("test url length = %d, want 2048", len(longURL))
	}
	st := &webAccessTestStore{Store: store.NewMemory(), policy: workspace.RuntimePolicy{WebAccessEnabled: true}}
	page := webaccess.Page{URL: longURL, FinalURL: longURL}
	router, _, token := newWebAccessTestRouter(t, st, &webaccessFake{page: page}, false, 1<<20, nil)
	ws := createPersonalWorkspace(t, router, demoOrgID, token)

	reply := doJSON(t, router, http.MethodPost, webAccessPath(demoOrgID, ws.ID, "fetch"), token, "",
		map[string]string{"url": longURL})
	if reply.Code != http.StatusOK {
		t.Fatalf("2048-char url = %d: %s", reply.Code, reply.Body.String())
	}
}

// TestWebSaveExactLimitWithLongTitle 确认标题较长时，恰好 20MB 的最终文件仍能保存，
// 多一个字节才返回 413（信封不得挤占正文额度）。
func TestWebSaveExactLimitWithLongTitle(t *testing.T) {
	const saveMaxBytes = int64(20 << 20)
	volumes := nodeagent.NewFakeVolumes()
	st := &webAccessTestStore{Store: store.NewMemory(), policy: workspace.RuntimePolicy{WebAccessEnabled: true}}
	router, _, token := newWebAccessTestRouter(t, st, &webaccessFake{}, false, saveMaxBytes, volumes)
	ws := createPersonalWorkspace(t, router, demoOrgID, token)
	path := webAccessPath(demoOrgID, ws.ID, "save")

	const url = "https://example.com/article"
	title := strings.Repeat("标", 60) // 60 个中文字符标题
	provenance := "> 来源：" + url + "\n> 抓取时间：" + time.Now().UTC().Format(time.RFC3339) + "\n\n"
	content := strings.Repeat("a", int(saveMaxBytes)-len(provenance))

	saved := saveContent(t, router, path, token, url, title, content)
	savedPath, _ := saved["path"].(string)
	if size := int64(len(volumes.Files[ws.ID][savedPath])); size != saveMaxBytes {
		t.Fatalf("exact save size = %d, want %d", size, saveMaxBytes)
	}
	// 文件名标题被安全截断到 60 rune，仍是中文标题，验证标题进入了文件名。
	if !strings.HasSuffix(savedPath, ".md") || !strings.Contains(savedPath, "标") {
		t.Fatalf("saved path = %q, want a Chinese-title markdown file", savedPath)
	}

	over := doJSON(t, router, http.MethodPost, path, token, "", map[string]string{
		"url": url, "title": title, "content": content + "b",
	})
	if over.Code != http.StatusRequestEntityTooLarge || !strings.Contains(over.Body.String(), `"code":"PAYLOAD_TOO_LARGE"`) {
		t.Fatalf("over-limit save = %d: %s", over.Code, over.Body.String())
	}
}

// TestWebAuditRecordsDuration 确认 web.fetch 与 web.save 审计载荷带 durationMs，且不含 URL 路径。
func TestWebAuditRecordsDuration(t *testing.T) {
	volumes := nodeagent.NewFakeVolumes()
	st := &webAccessTestStore{Store: store.NewMemory(), policy: workspace.RuntimePolicy{WebAccessEnabled: true}}
	page := webaccess.Page{URL: "https://example.com/article", FinalURL: "https://example.com/article", Title: "t", Text: "body"}
	router, _, token := newWebAccessTestRouter(t, st, &webaccessFake{page: page}, false, 1<<20, volumes)
	ws := createPersonalWorkspace(t, router, demoOrgID, token)

	fetch := doJSON(t, router, http.MethodPost, webAccessPath(demoOrgID, ws.ID, "fetch"), token, "",
		map[string]string{"url": page.URL})
	if fetch.Code != http.StatusOK {
		t.Fatalf("fetch = %d: %s", fetch.Code, fetch.Body.String())
	}
	saveContent(t, router, webAccessPath(demoOrgID, ws.ID, "save"), token, page.URL, "t", "body")

	for _, action := range []string{"web.fetch", "web.save"} {
		records := st.auditRecords(action)
		if len(records) != 1 {
			t.Fatalf("%s audits = %d, want 1", action, len(records))
		}
		var payload map[string]any
		if err := json.Unmarshal(records[0].Payload, &payload); err != nil {
			t.Fatalf("%s payload: %v", action, err)
		}
		if _, ok := payload["durationMs"]; !ok {
			t.Fatalf("%s payload missing durationMs: %+v", action, payload)
		}
		if _, isFloat := payload["durationMs"].(float64); !isFloat {
			t.Fatalf("%s durationMs not an integer: %+v", action, payload)
		}
		if strings.Contains(string(records[0].Payload), "/article") {
			t.Fatalf("%s payload leaked a URL path: %s", action, records[0].Payload)
		}
	}
}
