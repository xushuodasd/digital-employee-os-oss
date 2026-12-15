package webaccess

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"
	"time"
)

// newServiceTestConfig 返回服务测试用的宽松配置：允许 http 与 80/443 端口，
// 预算和体积上限足够大，避免干扰单个用例的断言。
func newServiceTestConfig() Config {
	return Config{
		AllowHTTP:              true,
		AllowedPorts:           []int{80, 443},
		MaxBytes:               2 << 20,
		Timeout:                2 * time.Second,
		Concurrency:            1,
		DailyBytesPerWorkspace: 1 << 20,
		SaveMaxBytes:           1 << 20,
		UserAgent:              "deos-webaccess-test/1.0",
	}
}

// newTestService 构造一个放行任意地址的服务，使 httptest 回环服务器可用。
func newTestService(cfg Config, now func() time.Time) *Service {
	if now == nil {
		now = time.Now
	}
	return newServiceWithValidate(cfg, (&net.Dialer{}).DialContext, now, func(*url.URL) error { return nil })
}

// concurrencyTracker 记录处理中的请求数与历史最大值。
type concurrencyTracker struct {
	mu     sync.Mutex
	active int
	max    int
}

func (c *concurrencyTracker) enter() {
	c.mu.Lock()
	c.active++
	if c.active > c.max {
		c.max = c.active
	}
	c.mu.Unlock()
}

func (c *concurrencyTracker) leave() {
	c.mu.Lock()
	c.active--
	c.mu.Unlock()
}

func (c *concurrencyTracker) maximum() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.max
}

func TestServiceFetchesPage(t *testing.T) {
	t.Parallel()

	const body = `<html><head><title>服务标题</title></head><body><article><p>服务正文</p></article></body></html>`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, body)
	}))
	defer srv.Close()

	fetchedAt := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	svc := newTestService(newServiceTestConfig(), func() time.Time { return fetchedAt })

	page, err := svc.Fetch(context.Background(), "workspace-1", srv.URL)
	if err != nil {
		t.Fatalf("Fetch error = %v", err)
	}
	if page.URL != srv.URL {
		t.Errorf("Page.URL = %q, want %q", page.URL, srv.URL)
	}
	if page.FinalURL != srv.URL {
		t.Errorf("Page.FinalURL = %q, want %q", page.FinalURL, srv.URL)
	}
	if page.Title != "服务标题" {
		t.Errorf("Page.Title = %q, want 服务标题", page.Title)
	}
	if !page.FetchedAt.Equal(fetchedAt) {
		t.Errorf("Page.FetchedAt = %v, want %v", page.FetchedAt, fetchedAt)
	}
	if page.ContentType != "text/html" {
		t.Errorf("Page.ContentType = %q, want text/html", page.ContentType)
	}
}

func TestServiceResolvesLinksAgainstFinalURL(t *testing.T) {
	t.Parallel()

	mux := http.NewServeMux()
	// /news 重定向到带尾斜杠的目录，相对链接 <a href="2"> 必须按重定向后的
	// 地址解析为 <final>/news/2，而不是 <final>/2。
	mux.HandleFunc("/news", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/news/", http.StatusMovedPermanently)
	})
	mux.HandleFunc("/news/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, `<html><body><article><a href="2">下一条</a></article></body></html>`)
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	svc := newTestService(newServiceTestConfig(), time.Now)

	requested := srv.URL + "/news"
	final := srv.URL + "/news/"
	page, err := svc.Fetch(context.Background(), "workspace-1", requested)
	if err != nil {
		t.Fatalf("Fetch error = %v", err)
	}
	if page.URL != requested {
		t.Errorf("Page.URL = %q, want the requested %q", page.URL, requested)
	}
	if page.FinalURL != final {
		t.Errorf("Page.FinalURL = %q, want %q", page.FinalURL, final)
	}
	if len(page.Links) != 1 {
		t.Fatalf("links = %+v, want exactly one", page.Links)
	}
	if want := final + "2"; page.Links[0].URL != want {
		t.Errorf("link URL = %q, want %q", page.Links[0].URL, want)
	}
}

func TestServiceRejectsPrivateTarget(t *testing.T) {
	t.Parallel()

	dialed := false
	svc := newService(newServiceTestConfig(), func(context.Context, string, string) (net.Conn, error) {
		dialed = true
		return nil, errors.New("dial must not be called")
	}, time.Now)

	_, err := svc.Fetch(context.Background(), "workspace-1", "http://127.0.0.1")
	if !errors.Is(err, ErrURLNotAllowed) {
		t.Fatalf("Fetch error = %v, want ErrURLNotAllowed", err)
	}
	if dialed {
		t.Fatal("dialer was called for a private target")
	}
}

func TestServiceBudgetExceeded(t *testing.T) {
	t.Parallel()

	const pageBody = "01234567890123456789" // 20 bytes
	if len(pageBody) != 20 {
		t.Fatalf("test page length = %d, want 20", len(pageBody))
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		io.WriteString(w, pageBody)
	}))
	defer srv.Close()

	cfg := newServiceTestConfig()
	cfg.DailyBytesPerWorkspace = 10
	svc := newTestService(cfg, time.Now)

	if _, err := svc.Fetch(context.Background(), "workspace-1", srv.URL); err != nil {
		t.Fatalf("first Fetch error = %v", err)
	}
	_, err := svc.Fetch(context.Background(), "workspace-1", srv.URL)
	if !errors.Is(err, ErrBudgetExceeded) {
		t.Fatalf("second Fetch error = %v, want ErrBudgetExceeded", err)
	}
}

func TestServiceBudgetResetsNextUTCDay(t *testing.T) {
	t.Parallel()

	const pageBody = "01234567890123456789" // 20 bytes
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		io.WriteString(w, pageBody)
	}))
	defer srv.Close()

	current := time.Date(2026, 12, 5, 23, 59, 0, 0, time.UTC)
	cfg := newServiceTestConfig()
	cfg.DailyBytesPerWorkspace = 10
	svc := newTestService(cfg, func() time.Time { return current })

	if _, err := svc.Fetch(context.Background(), "workspace-1", srv.URL); err != nil {
		t.Fatalf("first Fetch error = %v", err)
	}
	if _, err := svc.Fetch(context.Background(), "workspace-1", srv.URL); !errors.Is(err, ErrBudgetExceeded) {
		t.Fatalf("second Fetch error = %v, want ErrBudgetExceeded", err)
	}

	current = time.Date(2026, 12, 6, 0, 0, 1, 0, time.UTC)
	if _, err := svc.Fetch(context.Background(), "workspace-1", srv.URL); err != nil {
		t.Fatalf("Fetch after UTC day rollover error = %v, want nil", err)
	}
}

func TestServiceConcurrency(t *testing.T) {
	t.Parallel()

	tracker := &concurrencyTracker{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tracker.enter()
		defer tracker.leave()
		time.Sleep(50 * time.Millisecond)
		w.Header().Set("Content-Type", "text/html")
		io.WriteString(w, "<html><body><p>slow</p></body></html>")
	}))
	defer srv.Close()

	cfg := newServiceTestConfig()
	cfg.Concurrency = 1
	svc := newTestService(cfg, time.Now)

	var wg sync.WaitGroup
	errs := make(chan error, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := svc.Fetch(context.Background(), "workspace-1", srv.URL)
			errs <- err
		}()
	}
	wg.Wait()
	close(errs)

	for err := range errs {
		if err != nil {
			t.Fatalf("concurrent Fetch error = %v", err)
		}
	}
	if got := tracker.maximum(); got != 1 {
		t.Fatalf("max concurrent fetches = %d, want 1", got)
	}
}
