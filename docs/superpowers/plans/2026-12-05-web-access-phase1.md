# WebOS 网页访问（第一阶段）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 WebOS 用户和数字员工通过受控的服务端 HTTP 抓取读取任意公开网页的正文、链接和表格，并在工作区中保存，且不影响 2C2G 主机的承载能力。

**Architecture:** 新增独立的 `webaccess` 包负责 URL 校验、安全拨号、HTTP 抓取、正文提取、限流预算；控制面暴露两个工作区级接口（`web/fetch`、`web/save`），并用工作区运行策略中的 `webAccessEnabled` 控制访问。WebOS 新增 `system-web` 阅读窗口，只渲染纯文本和链接，不做第三方页面渲染。

**Tech Stack:** Go 1.26（控制面，`golang.org/x/net/html` v0.62.0）、PostgreSQL 16、React + TypeScript + Vite（WebOS）、Playwright、版本化 OpenAPI 0.49.0。

**Spec:** `docs/superpowers/specs/2026-12-05-web-access-design.md`

## Global Constraints

- 服务端不启动任何浏览器、不执行页面 JavaScript、不加载图片/CSS/字体/脚本。
- 单次抓取：响应上限 2MB、总超时 10s、全局并发 4、重定向最多 3 次。
- 私网、回环、链路本地、IPv6 ULA、组播、未指定地址、云元数据地址一律拒绝；DNS 解析后按 IP 直连。
- 默认只允许 HTTPS 和 80/443 端口；`WEB_FETCH_ALLOW_HTTP` 仅本地联调开启。
- 单工作区每日抓取预算 50MB，进程内状态，UTC 日界重置，重启清零。
- `web/save` 单文件上限 20MB（`WEB_SAVE_MAX_BYTES`），文件名安全清洗，同名追加 `-2/-3`。
- 页面正文不落库、不写日志；审计只记录组织、用户、工作区、域名、状态、字节数、耗时。
- 所有新接口必须鉴权、租户隔离、写入版本化 OpenAPI；路由在 `NewRouter` 用带方法的字面量注册。
- 契约只做加法，`info.version` 升至 `0.49.0` 并同步 `packages/contracts/versions.json`。
- 迁移编号为 `0065_workspace_web_access.sql`（当前最后一个迁移是 0064）。
- 前端 UI 文案使用中文，沿用现有 `settings-group`、`Button`、设计令牌和可访问性模式。
- 测试不得访问真实互联网；抓取测试使用 `httptest.Server` 和注入的拨号器。

## Review Focus

1. 用户输入 `http://127.0.0.1`、`http://10.0.0.1`、`http://[::1]`、`http://169.254.169.254` 或一个解析到私网的域名（含重定向后）时，必须返回 `URL_NOT_ALLOWED`，不能发起连接。
2. 上游返回 3MB 页面、无限重定向或 gzip 炸弹时，必须在上限处停止并返回 `FETCH_TOO_LARGE`/`FETCH_FAILED`，内存不能无界增长。
3. 工作区关闭网页访问后，抓取接口必须拒绝；客户端必须显示停用态而不是通用错误。
4. 保存的最终文件（含来源块）恰好 20MB 应成功，20MB+1 应 413；同名标题第二次保存生成 `-2`，不能覆盖。
5. 登录页、纯 JS 空壳、无正文页面必须返回明确 `notice`，不能表现为“成功但空白”；`javascript:`、`data:` 链接不能成为可点击目标。

---

### Task 1: 配置项与 URL 目标校验

**Files:**
- Modify: `apps/control-plane/internal/config/config.go`
- Test: `apps/control-plane/internal/config/config_test.go`
- Create: `apps/control-plane/internal/webaccess/url.go`
- Test: `apps/control-plane/internal/webaccess/url_test.go`

**Interfaces:**
- Consumes: 无。
- Produces: `config.Config` 新增 `WebAccessDisabled bool`、`WebFetchAllowHTTP bool`、`WebFetchAllowedPorts []int`、`WebFetchMaxBytes int64`、`WebFetchTimeout time.Duration`、`WebFetchConcurrency int`、`WebFetchDailyBytesPerWorkspace int64`、`WebSaveMaxBytes int64`、`WebFetchUserAgent string`；`webaccess.ValidateTarget(raw string, allowHTTP bool, allowedPorts []int) (*url.URL, error)`。

- [ ] **Step 1: 写配置失败的测试**

在 `config_test.go` 增加 `TestWebAccessConfig`，覆盖默认值和非法值：

```go
cfg, err := Load()
// 默认：WebAccessDisabled=false, AllowedPorts=[80,443], MaxBytes=2<<20,
// Timeout=10s, Concurrency=4, DailyBytes=50<<20, SaveMaxBytes=20<<20, UA 非空。
```

非法用例：`WEB_ACCESS_DISABLED=maybe`、`WEB_FETCH_ALLOWED_PORTS=0,70000`、`WEB_FETCH_MAX_BYTES=-1`、`WEB_FETCH_TIMEOUT=0s`、`WEB_FETCH_CONCURRENCY=0`、`WEB_SAVE_MAX_BYTES=0` 均返回错误。

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/config -run TestWebAccessConfig -count=1`
Expected: FAIL（字段不存在或断言失败）。

- [ ] **Step 3: 实现配置解析**

在 `Config` 增加上述字段；在 `Load()` 中解析：

- 布尔用 `strconv.ParseBool`；
- 端口用逗号分隔，去空白，范围 1–65535，去重后不能为空；
- 字节和时间必须为正；
- 并发 1–16；
- 默认 UA：`DeosWebReader/1.0 (+https://deos.local/web-reader)`。

- [ ] **Step 4: 写 URL 校验测试**

`url_test.go` 表驱动：

- 接受 `https://example.com/a`、`https://example.com:443/`、`http://example.com/`（`allowHTTP=true`）、`https://[2001:db8::1]/`。
- 拒绝 `file:///etc/passwd`、`ftp://...`、`https://user:pass@example.com/`、`http://example.com/`（`allowHTTP=false`）、`https://example.com:8080/`、`https://127.0.0.1/`、`https://10.1.2.3/`、`https://[::1]/`、`https://169.254.169.254/`、空字符串。

- [ ] **Step 5: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/webaccess -run TestValidateTarget -count=1`
Expected: FAIL（包/函数不存在）。

- [ ] **Step 6: 实现 `ValidateTarget`**

`url.go` 中：

```go
func ValidateTarget(raw string, allowHTTP bool, allowedPorts []int) (*url.URL, error)
```

解析后拒绝：非 http/https、带 User、Host 为空、端口不在允许集合、字面量 IP 属于阻断范围。域名解析留给 `dial.go`。返回规范化后的 `*url.URL`。定义 `ErrURLNotAllowed = errors.New("url not allowed")`，所有拒绝用 `fmt.Errorf("%w: ...", ErrURLNotAllowed)`。

- [ ] **Step 7: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/config ./internal/webaccess -run 'TestWebAccessConfig|TestValidateTarget' -count=1`
Expected: PASS。

- [ ] **Step 8: 提交**

```bash
git add apps/control-plane/internal/config/config.go apps/control-plane/internal/config/config_test.go apps/control-plane/internal/webaccess/url.go apps/control-plane/internal/webaccess/url_test.go
git commit -m "feat: add web access config and target validation"
```

---

### Task 2: 安全拨号器

**Files:**
- Create: `apps/control-plane/internal/webaccess/dial.go`
- Test: `apps/control-plane/internal/webaccess/dial_test.go`
- Modify: `apps/control-plane/internal/netguard/netguard.go`
- Test: `apps/control-plane/internal/netguard/netguard_test.go`（若不存在则新建）

**Interfaces:**
- Consumes: `ErrURLNotAllowed`（Task 1）、`netguard.IsPublicIP`。
- Produces: `webaccess.NewSafeDialer(lookup func(context.Context, string) ([]netip.Addr, error), dial func(context.Context, string, string) (net.Conn, error)) func(context.Context, string, string) (net.Conn, error)`；`webaccess.IsBlockedAddr(netip.Addr) bool`。

- [ ] **Step 1: 写拨号器测试**

表驱动 `TestIsBlockedAddr`：`127.0.0.1`、`10.0.0.1`、`172.16.0.1`、`192.168.1.1`、`169.254.169.254`、`100.100.100.200`（阿里云元数据）、`192.0.0.192`（Oracle 元数据）、`::1`、`fc00::1`、`fe80::1`、`224.0.0.1`、`0.0.0.0` 全部 blocked；`8.8.8.8`、`2001:4860:4860::8888` 不 blocked。

`TestSafeDialerPinsResolvedAddress`：注入 lookup 返回 `203.0.113.10`，注入 dial 记录目标地址；调用 `dial(ctx, "tcp", "example.com:443")`，断言实际拨号地址是 `203.0.113.10:443`。

`TestSafeDialerRejectsPrivateResolution`：lookup 返回 `10.0.0.5`，断言返回错误且 dial 未被调用。

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/webaccess -run 'TestIsBlockedAddr|TestSafeDialer' -count=1`
Expected: FAIL。

- [ ] **Step 3: 实现拨号器与共享阻断范围**

在 `netguard.IsPublicIP` 增加：CGNAT `100.64.0.0/10` 和 IETF `192.0.0.0/24` 返回 false；补对应单测。

`IsBlockedAddr` 用 `addr.Unmap()` 转成 `net.IP` 后复用 `netguard.IsPublicIP`，并显式拒绝 `net.IPv4(169,254,169,254)`。`NewSafeDialer` 解析 `host:port`，调用 lookup，取第一个公网地址，用注入的 dial 连接该 IP；没有任何可用地址时返回 `fmt.Errorf("%w: private address", ErrURLNotAllowed)`。Task 1 的 `ValidateTarget` 已复用 `netguard.IsPublicIP`，因此自动获得新增范围。

- [ ] **Step 4: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/webaccess -run 'TestIsBlockedAddr|TestSafeDialer' -count=1`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/webaccess/dial.go apps/control-plane/internal/webaccess/dial_test.go
git commit -m "feat: pin web fetches to validated addresses"
```

---

### Task 3: 带限制的 HTTP 抓取

**Files:**
- Create: `apps/control-plane/internal/webaccess/fetch.go`
- Test: `apps/control-plane/internal/webaccess/fetch_test.go`

**Interfaces:**
- Consumes: `ValidateTarget`、`NewSafeDialer`。
- Produces: `webaccess.Config`、`type fetchResult struct { FinalURL *url.URL; ContentType string; Body []byte }`、`func newFetcher(cfg Config, dial func(context.Context, string, string) (net.Conn, error), validate func(*url.URL) error) *fetcher`、`func (f *fetcher) fetch(ctx context.Context, target *url.URL) (fetchResult, error)`。定义 `ErrFetchFailed`、`ErrTooLarge`、`ErrUnsupportedContent`。

- [ ] **Step 1: 写抓取测试**

用 `httptest.NewServer`，测试用 `newFetcher(cfg, (&net.Dialer{}).DialContext, func(*url.URL) error { return nil })` 允许回环和重定向：

- `TestFetchReadsBody`：返回 HTML，断言 body、contentType、finalURL。
- `TestFetchCapsBody`：写 2MB+1KB，断言 `errors.Is(err, ErrTooLarge)`。
- `TestFetchTimeout`：handler sleep 200ms，cfg.Timeout=50ms，断言 `ErrFetchFailed`。
- `TestFetchFollowsRedirect`：302 到 `/next`，断言 finalURL 以 `/next` 结尾。
- `TestFetchStopsRedirectLoop`：3 次以上重定向，断言 `ErrFetchFailed`。
- `TestFetchSendsUserAgent`：断言请求头等于 cfg.UserAgent。
- `TestFetchRejectsNon2xx`：500，断言 `ErrFetchFailed`。
- `TestFetchDecodesGzipWithinLimit`：gzip 压缩的 3MB 内容，断言 `ErrTooLarge` 而不是内存增长；解压后小于上限时正文正确。

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/webaccess -run TestFetch -count=1`
Expected: FAIL。

- [ ] **Step 3: 实现 fetcher**

`Config` 定义在 `fetch.go`：

```go
type Config struct {
    AllowHTTP              bool
    AllowedPorts           []int
    MaxBytes               int64
    Timeout                time.Duration
    Concurrency            int
    DailyBytesPerWorkspace int64
    SaveMaxBytes           int64
    UserAgent              string
}
```

`newFetcher` 构造 `http.Client{Timeout: cfg.Timeout, Transport: &http.Transport{Proxy: nil, DialContext: dial, TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12}}}`。`CheckRedirect` 对每一跳调用注入的 `validate`，超过 3 次返回错误。响应读取用 `io.LimitReader(body, cfg.MaxBytes+1)`；长度超过 `cfg.MaxBytes` 返回 `ErrTooLarge`。状态码非 2xx 返回 `ErrFetchFailed`。传输错误用 `%w` 包装；拨号器返回的 `ErrURLNotAllowed`（例如域名解析到私网）必须透出，不能被统一成 `ErrFetchFailed`。

- [ ] **Step 4: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/webaccess -run TestFetch -count=1`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/control-plane/internal/webaccess/fetch.go apps/control-plane/internal/webaccess/fetch_test.go
git commit -m "feat: fetch web pages with bounded redirects and size"
```

---

### Task 4: 正文、链接、表格与多内容类型提取

**Files:**
- Create: `apps/control-plane/internal/webaccess/extract.go`
- Test: `apps/control-plane/internal/webaccess/extract_test.go`
- Modify: `apps/control-plane/go.mod`、`apps/control-plane/go.sum`

**Interfaces:**
- Consumes: `fetchResult`（Task 3）。
- Produces: `func extractPage(base *url.URL, contentType string, body []byte, now time.Time) (Page, error)`；`Page`、`Link`、`Table` 与 `Notice*` 常量。

- [ ] **Step 1: 添加依赖**

Run: `GOPROXY=off GOFLAGS=-mod=mod go -C apps/control-plane get golang.org/x/net@v0.62.0`
Expected: `go.mod` 出现 `golang.org/x/net v0.62.0`；`go.sum` 有记录。若模块缓存缺失，停止并报告，不要联网。

- [ ] **Step 2: 写提取测试**

`extract_test.go`：

- `TestExtractHTML`：含 `<title>`、`<article>`、导航、`script/style`、相对链接、`javascript:` 链接、一张表格；断言标题、正文包含正文文本、不含脚本文本、链接解析为绝对地址且没有 `javascript:`、表格行列正确。
- `TestExtractHTMLLinkLimit`：250 个链接，断言 `len(links)==200`。
- `TestExtractHTMLTableLimit`：6 张表、120 行、25 列，断言最多 5 张、100 行、20 列。
- `TestExtractHTMLTruncatesText`：正文 300KB，断言 `truncated=true` 且 `len([]byte(text)) <= 200<<10`。
- `TestExtractRSS`：2 条 item，断言标题、text 含两条标题/链接、links 2 条。
- `TestExtractAtom`：1 条 entry，断言映射。
- `TestExtractJSON`：`{"a":1}`，断言 text 是格式化 JSON，title 为空。
- `TestExtractText`：纯文本，断言原样。
- `TestNoticeLoginRequired`：HTML 含 `<input type="password">` 且正文为空，断言 `NoticeLoginRequired`。
- `TestNoticeScriptRequired`：HTML 只有 `<script>` 和空 div，断言 `NoticeScriptRequired`。
- `TestNoticeEmptyContent`：空 HTML，断言 `NoticeEmptyContent`。

- [ ] **Step 3: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/webaccess -run 'TestExtract|TestNotice' -count=1`
Expected: FAIL。

- [ ] **Step 4: 实现提取**

`Page`：

```go
type Page struct {
    URL         string    `json:"url"`
    FinalURL    string    `json:"finalUrl"`
    Title       string    `json:"title"`
    Text        string    `json:"text"`
    Links       []Link    `json:"links"`
    Tables      []Table   `json:"tables"`
    ContentType string    `json:"contentType"`
    Notice      string    `json:"notice"`
    Truncated   bool      `json:"truncated"`
    FetchedAt   time.Time `json:"fetchedAt"`
}
```

HTML 用 `x/net/html` 解析；跳过 `script/style/noscript/template/svg/iframe`；优先 `article`/`main`，否则 `body`；块级元素之间补换行。链接用 `base.ResolveReference`，只保留 http/https，按 URL 去重。表格取 `tr`/`th`/`td` 文本。RSS/Atom 用 `encoding/xml` 结构体解析，条目最多 100。JSON 用 `json.Indent`，非法 JSON 返回 `ErrUnsupportedContent`。所有文本按 200KB 截断并保证 UTF-8 完整。

- [ ] **Step 5: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/webaccess -run 'TestExtract|TestNotice' -count=1`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add apps/control-plane/go.mod apps/control-plane/go.sum apps/control-plane/internal/webaccess/extract.go apps/control-plane/internal/webaccess/extract_test.go
git commit -m "feat: extract readable web page content"
```

---

### Task 5: 抓取服务、预算与文件名

**Files:**
- Create: `apps/control-plane/internal/webaccess/service.go`
- Test: `apps/control-plane/internal/webaccess/service_test.go`
- Create: `apps/control-plane/internal/webaccess/filename.go`
- Test: `apps/control-plane/internal/webaccess/filename_test.go`

**Interfaces:**
- Consumes: `Config`（Task 3）、`newFetcher`、`extractPage`。
- Produces: `func New(cfg Config) *Service`；`func newService(cfg Config, dial func(context.Context, string, string) (net.Conn, error), now func() time.Time) *Service`（测试用）；`func (s *Service) Fetch(ctx context.Context, workspaceID, rawURL string) (Page, error)`；`func SaveName(title string, now time.Time, attempt int) string`。

- [ ] **Step 1: 写服务测试**

- `TestServiceFetchesPage`：httptest 页面，断言 `Page.URL` 是请求地址、`FinalURL`/`Title`/`FetchedAt` 填充。
- `TestServiceRejectsPrivateTarget`：`http://127.0.0.1`，断言 `ErrURLNotAllowed`。
- `TestServiceBudgetExceeded`：cfg.DailyBytesPerWorkspace=10，页面 20 字节，第一次成功、第二次 `ErrBudgetExceeded`。
- `TestServiceBudgetResetsNextUTCDay`：注入 `now` 函数，跨 UTC 日界后恢复额度。
- `TestServiceConcurrency`：cfg.Concurrency=1，两个并发 Fetch 对慢服务器，断言最大并发为 1。
- 服务内部提供 `withNow`/`withDial` 测试钩子（同包未导出字段或函数），不暴露到生产 API。

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/webaccess -run TestService -count=1`
Expected: FAIL。

- [ ] **Step 3: 实现 Service**

`Service` 持有 `cfg`、`fetcher`、`sem chan struct{}`、`mu sync.Mutex`、`budget map[string]budgetDay`、`now func() time.Time`。`New(cfg)` 用 `NewSafeDialer` 包装 `net.DefaultResolver.LookupNetIP`，拨号器签名差异由一个小适配函数处理；同时传入生产校验函数 `func(u *url.URL) error { _, err := ValidateTarget(u.String(), cfg.AllowHTTP, cfg.AllowedPorts); return err }`。`newService(cfg, dial, now)` 供测试注入。`Fetch`：

1. `ValidateTarget`；
2. 信号量获取；
3. `fetcher.fetch`；
4. 记录字节到预算（先检查剩余额度，再计入；超限返回 `ErrBudgetExceeded`）；
5. `extractPage`，补 `URL` 和 `ContentType`。

预算按 `workspaceID` 分桶，结构 `{day string; bytes int64}`，`day` 用 `now().UTC().Format("2006-01-02")`。

- [ ] **Step 4: 写文件名测试**

`filename_test.go`：

- `" 示例/新闻:标题? "` → 不含 `/ : ?`，以 `.md` 结尾；
- 空标题 → `page-20261205-120000.md`；
- 超过 60 个字符截断；
- `SaveName("标题", now, 0)` = `标题.md`，`attempt 1` = `标题-2.md`，`attempt 2` = `标题-3.md`；
- 保留名 `.`、`..`、全空白 → 回退时间戳。

- [ ] **Step 5: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/webaccess -run 'TestSaveName|TestFilename' -count=1`
Expected: FAIL。

- [ ] **Step 6: 实现 `SaveName`**

使用 `golang.org/x/text/unicode/norm` 做 NFC；替换 `/ \ : * ? " < > |` 和控制字符为 `-`；压缩空白；去首尾点和空格；最多 60 个 rune；回退 `page-<UTC 时间>`；`attempt` 0 返回基础名，>0 在扩展名前追加 `-<attempt+1>`。

- [ ] **Step 7: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/webaccess -run 'TestService|TestSaveName|TestFilename' -count=1`
Expected: PASS。

- [ ] **Step 8: 提交**

```bash
git add apps/control-plane/internal/webaccess/service.go apps/control-plane/internal/webaccess/service_test.go apps/control-plane/internal/webaccess/filename.go apps/control-plane/internal/webaccess/filename_test.go
git commit -m "feat: add web access budget and safe save names"
```

---

### Task 6: 工作区网页访问策略与迁移

**Files:**
- Create: `apps/control-plane/migrations/0065_workspace_web_access.sql`
- Modify: `apps/control-plane/internal/workspace/idle.go`
- Modify: `apps/control-plane/internal/store/postgres_workspace_idle.go`
- Modify: `apps/control-plane/internal/httpapi/workspace_runtime_policy.go`
- Create: `apps/control-plane/internal/httpapi/web_access.go`（先放接口与 `WithWebAccess` 选项）
- Modify: `apps/control-plane/internal/httpapi/handlers.go`（新增字段）
- Test: `apps/control-plane/internal/httpapi/workspace_runtime_policy_test.go`
- Test: `apps/control-plane/internal/store/postgres_workspace_idle_test.go`（若不存在则新建）

**Interfaces:**
- Consumes: 无。
- Produces: `workspace.RuntimePolicy.WebAccessEnabled bool`（JSON `webAccessEnabled`）；`workspacePolicyView.WebAccessAvailable bool`（JSON `webAccessAvailable`）；`Handlers.webFetcher`、`Handlers.webAccessDisabled`、`Handlers.webSaveMaxBytes`；`func WithWebAccess(fetcher webPageFetcher, disabled bool, saveMaxBytes int64) Option`。

- [ ] **Step 1: 写迁移和存储测试**

迁移文件：

```sql
ALTER TABLE workspaces
    ADD COLUMN web_access_enabled boolean NOT NULL DEFAULT true;
```

存储测试（Postgres 集成）：创建团队工作区后 `GetWorkspaceRuntimePolicy` 返回 `WebAccessEnabled=true`；`SetWorkspaceRuntimePolicy` 关闭后返回 false 且 revision 加一。

- [ ] **Step 2: 运行存储测试确认失败**

Run: `go -C apps/control-plane test ./internal/store -run TestPostgresWorkspaceWebAccess -count=1`
Expected: FAIL（字段/迁移不存在）。需要本地 Docker；不可用则记录并继续，最终在 Linux/WSL 运行 `npm run check:postgres`。

- [ ] **Step 3: 实现模型与存储**

- `workspace.RuntimePolicy` 增加 `WebAccessEnabled bool \`json:"webAccessEnabled"\``。
- `workspaceRuntimePolicyColumns` 增加 `web_access_enabled`；`scanWorkspaceRuntimePolicy` 增加扫描字段。
- `SetWorkspaceRuntimePolicy` 的 UPDATE 增加 `web_access_enabled = $6`，revision 增量条件加入 `web_access_enabled IS DISTINCT FROM $6`；网络相关列只在网络模式变化时更新。
- 校验逻辑不变。
- 更新现有 `postgres_workspace_idle_test.go` 和 handler 测试中的 `workspace.RuntimePolicy` 字面量：期望保持启用的场景补 `WebAccessEnabled: true`，避免零值把网页访问关掉。

- [ ] **Step 4: 写 handler 测试**

在 `workspace_runtime_policy_test.go`：

- 现有“missing explicit idle timeout → 400”改为：只提交 `{"webAccessEnabled": false, "revision": 0}` 返回 200，`IdleTimeoutSeconds` 和 `NetworkMode` 保持原值，`WebAccessEnabled=false`，revision+1。
- 只提交 `{"idleTimeoutSeconds": 30, "revision": N}` 返回 200，网络模式和网页开关不变。
- 部署关闭时（`WithWebAccess(..., disabled=true, ...)`）`webAccessAvailable=false`；提交 `webAccessEnabled=true` 返回 503 `WEB_ACCESS_UNAVAILABLE`。
- 成员读取视图可见 `webAccessAvailable`，但不能修改。

- [ ] **Step 5: 运行 handler 测试确认失败**

Run: `go -C apps/control-plane test ./internal/httpapi -run TestPostgresWorkspaceRuntimePolicyAPI -count=1`
Expected: FAIL（字段/行为未实现）。

- [ ] **Step 6: 实现 handler**

`decodeWorkspaceRuntimePolicy` 改为：先 `GetWorkspaceRuntimePolicy` 读当前值；`webAccessEnabled`、`idleTimeoutSeconds`、`networkMode` 用 `json.RawMessage`/指针判断是否出现，出现才覆盖；`revision` 仍必填。构造后的 policy 交给 `SetWorkspaceRuntimePolicy`。

`workspacePolicyView` 增加 `WebAccessAvailable bool`；`workspaceRuntimePolicyView` 传入 `!h.webAccessDisabled && h.webFetcher != nil`，没有配置抓取服务时视为部署未开放。在 `web_access.go` 先定义 `webPageFetcher` 接口与 `WithWebAccess(fetcher webPageFetcher, disabled bool, saveMaxBytes int64) Option`，Task 7 沿用同一选项接入真实服务；本任务的 handler 测试使用一个返回固定 Page 的 stub fetcher。

- [ ] **Step 7: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/httpapi -run TestPostgresWorkspaceRuntimePolicyAPI -count=1`
Expected: PASS（需要 PostgreSQL 测试环境）。

- [ ] **Step 8: 提交**

```bash
git add apps/control-plane/migrations/0065_workspace_web_access.sql apps/control-plane/internal/workspace/idle.go apps/control-plane/internal/store/postgres_workspace_idle.go apps/control-plane/internal/httpapi/workspace_runtime_policy.go apps/control-plane/internal/httpapi/workspace_runtime_policy_test.go
git commit -m "feat: add per-workspace web access policy"
```

---

### Task 7: `web/fetch` 与 `web/save` 接口、路由和审计

**Files:**
- Modify: `apps/control-plane/internal/httpapi/web_access.go`（加入两个 handler）
- Test: `apps/control-plane/internal/httpapi/web_access_test.go`
- Modify: `apps/control-plane/internal/httpapi/router.go`
- Modify: `apps/control-plane/internal/httpapi/ratelimit.go`
- Modify: `apps/control-plane/cmd/server/main.go`

**Interfaces:**
- Consumes: `webaccess.Service`、`WithWebAccess`、`workspace.RuntimePolicy.WebAccessEnabled`、`Volumes.UploadIfAbsent`、`store.AppendAudit`。
- Produces: 两个 handler 与路由。

- [ ] **Step 1: 写 handler 测试**

`web_access_test.go` 使用 `store.NewMemory()` + `webAccessTestStore`（内嵌 `store.Store`，实现 `GetWorkspaceRuntimePolicy` 返回可控策略）+ `webaccessFake`（实现 `Fetch` 返回固定 Page/错误）+ `nodeagent.NewFakeVolumes()`：

- `TestWebFetchRequiresEnabledPolicy`：策略 false → 403 `WEB_ACCESS_DISABLED`。
- `TestWebFetchDeploymentDisabled`：`WithWebAccess(..., true, ...)` → 503 `WEB_ACCESS_UNAVAILABLE`。
- `TestWebFetchReturnsPageAndAudits`：200，返回字段齐全；审计 action `web.fetch`，payload 不含 URL 路径。
- `TestWebFetchMapsErrors`：`ErrURLNotAllowed`→400、`ErrTooLarge`→413、`ErrUnsupportedContent`→415、`ErrBudgetExceeded`→429 `WEB_BUDGET_EXCEEDED`、`ErrFetchFailed`→502。
- `TestWebFetchRateLimited`：连续 31 次第 31 次 429。
- `TestWebFetchCrossTenant`：其他组织 token → 403/404。
- `TestWebSaveWritesFile`：返回 `web/<name>.md`，FakeVolumes 中有内容，含来源行。
- `TestWebSaveTwiceAddsSuffix`：第二次 `-2.md`。
- `TestWebSaveRejectsOverLimit`：最终写入字节（来源块 + content）恰好 20MB 成功；20MB+1 返回 413。请求体读取上限为 `saveMaxBytes+1`。
- `TestWebSaveVolumesUnavailable`：未配置卷 → 503 `VOLUMES_UNAVAILABLE`。

- [ ] **Step 2: 运行测试确认失败**

Run: `go -C apps/control-plane test ./internal/httpapi -run TestWeb -count=1`
Expected: FAIL（路由/处理器不存在）。

- [ ] **Step 3: 实现选项与路由**

在 `web_access.go`：

```go
type webPageFetcher interface {
    Fetch(ctx context.Context, workspaceID, rawURL string) (webaccess.Page, error)
}
func WithWebAccess(fetcher webPageFetcher, disabled bool, saveMaxBytes int64) Option
```

`Handlers` 增加 `web *webPageFetcher`（或字段 `webFetcher webPageFetcher`）、`webAccessDisabled bool`、`webSaveMaxBytes int64`。

`router.go`：

```go
mux.HandleFunc("POST /v1/orgs/{orgId}/workspaces/{workspaceId}/web/fetch", h.requireAuth(h.webFetch))
mux.HandleFunc("POST /v1/orgs/{orgId}/workspaces/{workspaceId}/web/save", h.requireAuth(h.webSave))
```

`ratelimit.go` 增加 `rateWebFetch = rateRule{limit: 30, window: time.Minute}` 和 `rateWebFetchWorkspace = rateRule{limit: 120, window: time.Minute}`。

- [ ] **Step 4: 实现 `webFetch`**

流程：`loadOwnedWorkspace` → `h.webFetcher == nil || h.webAccessDisabled` 时 503 `WEB_ACCESS_UNAVAILABLE` → 读取策略（`interface{ GetWorkspaceRuntimePolicy(...) }`；不支持时 503 `WEB_ACCESS_UNAVAILABLE`）→ `webAccessEnabled` 检查 → 双限流 → 解码 `{url}`（限制 2048 字节）→ `fetcher.Fetch(ctx, ws.ID, url)` → 错误映射 → 审计 → `writeJSON(200, page)`。

审计 payload 只含 `{"host": "...", "status": 200, "bytes": N}`，不写路径和正文。

- [ ] **Step 5: 实现 `webSave`**

流程：`loadOwnedWorkspace` → 卷可用检查 → `MaxBytesReader` 限制 `saveMaxBytes+1` → 解码 `{url,title,content}` → 组装 `> 来源：<url>\n> 抓取时间：<RFC3339>\n\n` + content，按最终字节数校验不超过 `saveMaxBytes` → `EnsureVolume` → `Mkdir(ctx, volume.ID, orgID, "web")`（忽略 `ErrFileExists`/`ErrConflict`）→ 循环 `attempt=0..19`：`SaveName(title, now, attempt)`，`UploadIfAbsent`；`ErrFileExists` 继续，其它错误映射 → 审计 `web.save` → `{"path": "...", "bytes": N}`。

- [ ] **Step 6: 接入 main**

在 `cmd/server/main.go`：

```go
webService := webaccess.New(webaccess.Config{
    AllowHTTP: cfg.WebFetchAllowHTTP,
    AllowedPorts: cfg.WebFetchAllowedPorts,
    MaxBytes: cfg.WebFetchMaxBytes,
    Timeout: cfg.WebFetchTimeout,
    Concurrency: cfg.WebFetchConcurrency,
    DailyBytesPerWorkspace: cfg.WebFetchDailyBytesPerWorkspace,
    SaveMaxBytes: cfg.WebSaveMaxBytes,
    UserAgent: cfg.WebFetchUserAgent,
})
workspaceOpts = append(workspaceOpts, httpapi.WithWebAccess(webService, cfg.WebAccessDisabled, cfg.WebSaveMaxBytes))
```

- [ ] **Step 7: 运行测试确认通过**

Run: `go -C apps/control-plane test ./internal/httpapi -run TestWeb -count=1`
Expected: PASS。

- [ ] **Step 8: 提交**

```bash
git add apps/control-plane/internal/httpapi/web_access.go apps/control-plane/internal/httpapi/web_access_test.go apps/control-plane/internal/httpapi/handlers.go apps/control-plane/internal/httpapi/router.go apps/control-plane/internal/httpapi/ratelimit.go apps/control-plane/cmd/server/main.go
git commit -m "feat: add workspace web fetch and save endpoints"
```

---

### Task 8: OpenAPI 与契约冻结

**Files:**
- Modify: `packages/contracts/openapi/control-plane.v1.yaml`
- Modify: `packages/contracts/versions.json`

**Interfaces:**
- Consumes: Task 7 的路径、请求/响应结构。
- Produces: 版本 `0.49.0` 的公开契约。

- [ ] **Step 1: 更新 OpenAPI**

- `info.version: 0.49.0`。
- 新增 `/v1/orgs/{orgId}/workspaces/{workspaceId}/web/fetch`（POST）和 `/web/save`（POST），参数引用 `OrgId`、`WorkspaceId`。
- `WebFetchRequest`：`url` 必填，string，maxLength 2048。
- `WebPage`：`url`、`finalUrl`、`title`、`text`、`links`、`tables`、`contentType`、`notice`、`truncated`、`fetchedAt`；`notice` enum 四个值。
- `WebPageLink`：`text`、`url`。
- `WebPageTable`：`headers`、`rows`。
- `WebSaveRequest`：`url`、`title`、`content` 必填。
- `WebSaveResult`：`path`、`bytes`。
- `WorkspaceRuntimePolicy` 增加可选 `webAccessEnabled`；`WorkspaceRuntimePolicyView` 增加可选 `webAccessAvailable`。
- 错误响应引用现有 `ValidationError`、`Unauthorized`、`Forbidden`、`NotFound`、`Conflict`、`PayloadTooLarge`（若没有则用 `Error` 并写明状态码）。

- [ ] **Step 2: 更新版本冻结记录**

`versions.json` 的 `control-plane.v1.yaml` 改为 `0.49.0`，`frozenAt` 改为 `2026-12-05`。

- [ ] **Step 3: 运行契约检查**

Run: `npm run test:contracts`
Expected: PASS，路由双向一致。

Run: `npm run test:contracts:compatibility`
Expected: PASS，无新增破坏性差异。

- [ ] **Step 4: 提交**

```bash
git add packages/contracts/openapi/control-plane.v1.yaml packages/contracts/versions.json
git commit -m "feat: publish web access API contract"
```

---

### Task 9: WebOS API 客户端

**Files:**
- Modify: `apps/shell/src/api/client.ts`

**Interfaces:**
- Consumes: 契约字段。
- Produces: `ApiWebPage`、`ApiWebPageLink`、`ApiWebPageTable`、`ApiWebSaveRequest`、`ApiWebSaveResult`；`api.webFetch(token, orgId, workspaceId, url, signal)`；`api.webSavePage(token, orgId, workspaceId, body, signal)`；`ApiWorkspaceRuntimePolicy.webAccessEnabled?`、`ApiWorkspaceRuntimePolicyView.webAccessAvailable?`。

- [ ] **Step 1: 添加类型和方法**

在现有 workspace API 区段：

```ts
export type ApiWebPageLink = { text: string; url: string };
export type ApiWebPageTable = { headers: string[]; rows: string[][] };
export type ApiWebPage = {
  url: string;
  finalUrl: string;
  title: string;
  text: string;
  links: ApiWebPageLink[];
  tables: ApiWebPageTable[];
  contentType: string;
  notice: 'none' | 'login_required' | 'script_required' | 'empty_content';
  truncated: boolean;
  fetchedAt: string;
};
export type ApiWebSaveRequest = { url: string; title: string; content: string };
export type ApiWebSaveResult = { path: string; bytes: number };
```

方法使用现有 `request<T>` 和 `workspacePath(orgId, workspaceId)`，`POST` + `token` + `signal`。

- [ ] **Step 2: 类型检查**

Run: `npm run typecheck`
Expected: PASS。

- [ ] **Step 3: 提交**

```bash
git add apps/shell/src/api/client.ts
git commit -m "feat: add web access client methods"
```

---

### Task 10: WebOS「网页」应用

**Files:**
- Modify: `apps/shell/src/shell/types.ts`
- Modify: `apps/shell/src/shell/appRegistry.tsx`
- Create: `apps/shell/src/shell/SystemWeb.tsx`
- Create: `apps/shell/src/shell/system-web.css`
- Test: `apps/shell/src/shell/SystemWeb.test.tsx`
- Test: `apps/shell/src/shell/appRegistry.test.ts`

**Interfaces:**
- Consumes: Task 9 的客户端方法；`useSessionStore`、`useDesktopStore`、`systemWorkspaceOf`。
- Produces: `system-web` 应用，个人与团队工作区都可见。

- [ ] **Step 1: 写组件测试**

`SystemWeb.test.tsx` mock `../api/client`：

- `TestRendersFetchedPage`：输入 URL、回车，`webFetch` 返回 title/text/links/table，断言标题、正文、链接按钮和表格单元格可见。
- `TestFollowsLinkInWindow`：点击链接，第二次 `webFetch` 以该链接调用。
- `TestShowsDisabledState`：策略返回 `webAccessEnabled=false, webAccessAvailable=true`，断言停用文案和“去设置”按钮，且不调用 fetch。
- `TestShowsNotice`：`notice='login_required'`，断言“需要真实浏览器”提示和“在系统浏览器打开”按钮。
- `TestSavesPage`：点击保存，`webSavePage` 收到 title/text/url，成功后显示路径。
- `TestRejectsUnsafeLink`：`javascript:` 链接不渲染为按钮。
- `TestKeyboardFocusesAddress`：`Ctrl+L` 聚焦地址栏。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm run test --workspace @deos/shell -- SystemWeb`
Expected: FAIL（组件不存在）。

- [ ] **Step 3: 注册应用**

- `types.ts` 的 `AppId` 增加 `'system-web'`。
- `appRegistry.tsx` 在 `systemApps` 增加：

```ts
{ id: 'system-web', name: '网页', description: '读取公开网页正文、链接和表格', category: '系统', icon: Globe, accent: '#8fb7ff', component: lazy(() => import('./SystemWeb')), defaultSize: { w: 900, h: 640 }, minSize: { w: 360, h: 300 }, singleton: true }
```

从 `lucide-react` 引 `Globe`。

- [ ] **Step 4: 实现 `SystemWeb`**

结构：

- 外层解析 token/user/workspace；个人用 `api.ensureWorkspace`，团队用 `api.listWorkspaces`（多个时提供 `<select>`），只读当前工作区。
- 打开时读取 `api.getWorkspaceRuntimePolicy`：`webAccessAvailable=false` 显示“部署未开放”，`webAccessEnabled=false` 显示停用态和「去设置」入口；两种情况都不发抓取请求。
- 状态：`url`、`page`、`history: string[]`、`index`、`loading`、`error`、`notice`、`savedPath`、`policy`。
- 顶部工具栏：后退/前进/刷新按钮（`aria-label`）、地址输入（`aria-label="网址"`）、`Ctrl/Cmd+L` 聚焦、回车抓取、Esc 取消（AbortController）。
- 阅读区：`<h2>` 标题、`<p>` 正文（`white-space: pre-wrap`）、链接按钮列表、表格 `<table>`。
- 错误映射：401/403 → 权限/停用；429 → 频率或预算；413 → 页面过大；415 → 不支持的内容；502 → 抓取失败；网络错误 → 重试提示。
- `notice` 非 `none` 时显示提示条，并提供「在系统浏览器打开」。
- 保存：`api.webSavePage`，成功后 `role="status"` 显示路径。
- 链接只接受 `http(s)`；渲染前过滤。
- 关闭窗口即清空状态（组件卸载自然清空）。

- [ ] **Step 5: 运行组件测试**

Run: `npm run test --workspace @deos/shell -- SystemWeb`
Expected: PASS。

- [ ] **Step 6: 更新注册表测试**

`appRegistry.test.ts` 增加：

```ts
expect(systemAppsForWorkspace('personal').map(({ id }) => id)).toContain('system-web');
expect(systemAppsForWorkspace('team').map(({ id }) => id)).toContain('system-web');
expect(apps.map(({ id }) => id)).not.toContain('system-web');
```

Run: `npm run test --workspace @deos/shell -- appRegistry`
Expected: PASS。

- [ ] **Step 7: 提交**

```bash
git add apps/shell/src/shell/types.ts apps/shell/src/shell/appRegistry.tsx apps/shell/src/shell/SystemWeb.tsx apps/shell/src/shell/system-web.css apps/shell/src/shell/SystemWeb.test.tsx apps/shell/src/shell/appRegistry.test.ts
git commit -m "feat: add the WebOS web reader app"
```

---

### Task 11: 设置页网页访问开关

**Files:**
- Modify: `apps/shell/src/shell/WorkspaceRuntimePolicySettings.tsx`
- Modify: `apps/shell/src/shell/SystemSettings.test.tsx`

**Interfaces:**
- Consumes: `ApiWorkspaceRuntimePolicyView.webAccessEnabled/webAccessAvailable`。
- Produces: 运行策略中的开关，个人和团队工作区都可用。

- [ ] **Step 1: 写设置测试**

在 `SystemSettings.test.tsx`：

- `webAccessAvailable=true` 时显示复选框「允许网页访问」，默认勾选；取消后保存调用 `updateWorkspaceRuntimePolicy` 带上 `webAccessEnabled: false` 和当前 revision。
- `webAccessAvailable=false` 时复选框禁用，显示“部署未开放网页访问”。
- 只改网页开关时，保存请求保留当前 `idleTimeoutSeconds` 和 `networkMode`。

- [ ] **Step 2: 运行测试确认失败**

Run: `npm run test --workspace @deos/shell -- SystemSettings`
Expected: FAIL（控件不存在）。

- [ ] **Step 3: 实现开关**

在 `WorkspaceRuntimePolicySettings` 增加 `webDraft` 状态和 `webChanged`；保存条件包含它；提交体加入 `webAccessEnabled`。UI 放在运行策略表单内，使用现有 checkbox 样式和 `aria-describedby` 说明。`webAccessAvailable !== true` 时禁用并提示。

- [ ] **Step 4: 运行测试确认通过**

Run: `npm run test --workspace @deos/shell -- SystemSettings`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add apps/shell/src/shell/WorkspaceRuntimePolicySettings.tsx apps/shell/src/shell/SystemSettings.test.tsx
git commit -m "feat: expose the workspace web access switch"
```

---

### Task 12: 浏览器回归、文档与整体验证

**Files:**
- Create: `tests/e2e/web-access.spec.ts`
- Modify: `tests/e2e/api-mock.ts`
- Modify: `docs/development.md`
- Modify: `docs/qiyao-os-workspace.md`

**Interfaces:**
- Consumes: 全部前置任务。
- Produces: 可交付的第一阶段。

- [ ] **Step 1: 增加 API mock**

在 `api-mock.ts` 增加：

- `POST .../web/fetch` → 200 `WebPage`；
- `POST .../web/save` → 200 `{path, bytes}`；
- `runtime-policy` 响应加 `webAccessEnabled: true, webAccessAvailable: true`。

- [ ] **Step 2: 写 e2e**

`web-access.spec.ts`：

- 登录、打开启动台、点击「网页」；
- 输入网址并回车，断言正文、链接、表格出现；
- 点击链接，断言第二次请求；
- 点击保存，断言“已保存”与路径；
- 停用态：mock 策略 `webAccessEnabled=false`，断言停用文案；
- 401/403 错误态。

Run: `npx playwright test tests/e2e/web-access.spec.ts`
Expected: PASS。

- [ ] **Step 3: 更新文档**

- `docs/development.md` 任务索引增加一行「网页访问与阅读」，指向 `SystemWeb.tsx`、`webaccess`、设计稿和验证命令。
- `docs/qiyao-os-workspace.md` 增加「网页」应用说明、覆盖范围、失败状态和 20MB 限制。

- [ ] **Step 4: 全量检查**

Run: `npm run lint`
Run: `npm run typecheck`
Run: `npm run test:web`
Run: `npm run build`
Run: `go -C apps/control-plane test ./internal/webaccess ./internal/config`（无 Postgres 依赖）
Run: `go -C apps/control-plane test ./internal/httpapi -run TestWeb -count=1`（无 Postgres 依赖）
Run: `node scripts/check-migrations.mjs <已核对的基线提交>`
Run: `npm run test:contracts`
Run: `npm run test:contracts:compatibility`
Expected: 全部 PASS。

Postgres 相关（Linux/WSL 或本机 Docker）：
Run: `npm run check:postgres`
Expected: PASS，或记录未运行项。

- [ ] **Step 5: 本地真实栈验收**

在已启动的 `qiyao-local-dev`：

1. 打开 `http://127.0.0.1:5173/console/os`，登录 `demo@deos.local`。
2. 打开「网页」，抓取一个新闻列表页和一个招标公告页，记录标题/正文/链接结果。
3. 抓取 `http://127.0.0.1:18981/readyz`，确认被拒绝为 `URL_NOT_ALLOWED`。
4. 关闭工作区「允许网页访问」，确认抓取返回停用态；重新开启。
5. 保存一次页面，确认 `web/` 下文件存在且带来源行。
6. 记录日期、提交、环境、通过项和未验证项到验收记录或交付说明。

- [ ] **Step 6: 提交**

```bash
git add tests/e2e/web-access.spec.ts tests/e2e/api-mock.ts docs/development.md docs/qiyao-os-workspace.md docs/superpowers/specs/2026-12-05-web-access-design.md docs/superpowers/plans/2026-12-05-web-access-phase1.md
git commit -m "docs: document the web reader and its boundaries"
```

---

## Self-Review

- **Spec coverage:** 抓取接口、保存接口、开关、20MB、SSRF、限制、通知提示、WebOS 应用、设置页、契约、文档、验收均有对应任务。
- **Type consistency:** `Page`/`Link`/`Table`、`Config`、`WithWebAccess`、`ApiWebPage`、`SaveName` 在任务间命名一致。
- **Review Focus tests:** 私网/重定向在 Task 1–3；大小/超时在 Task 3；停用态在 Task 7/10；20MB 边界和同名在 Task 7；notice 与链接过滤在 Task 4/10。
- **Proportion:** 计划按任务给出签名、测试断言和关键值，未逐行复写实现。
