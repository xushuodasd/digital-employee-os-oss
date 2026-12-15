package webaccess

import (
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

// testFetchConfig 返回测试用配置：2MB 上限、宽松超时和非空 UA。
func testFetchConfig() Config {
	return Config{
		MaxBytes:  2 << 20,
		Timeout:   2 * time.Second,
		UserAgent: "deos-webaccess-test/1.0",
	}
}

// newTestFetcher 使用直连拨号器与放行一切地址的校验函数构造 fetcher，
// 让 httptest 回环服务器和重定向可用于测试。
func newTestFetcher(cfg Config) *fetcher {
	return newFetcher(cfg, (&net.Dialer{}).DialContext, func(*url.URL) error { return nil })
}

func mustParseURL(t *testing.T, raw string) *url.URL {
	t.Helper()
	parsed, err := url.Parse(raw)
	if err != nil {
		t.Fatalf("url.Parse(%q) error = %v", raw, err)
	}
	return parsed
}

func TestFetchReadsBody(t *testing.T) {
	t.Parallel()

	const page = "<html><body><p>hello</p></body></html>"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		io.WriteString(w, page)
	}))
	defer srv.Close()

	got, err := newTestFetcher(testFetchConfig()).fetch(context.Background(), mustParseURL(t, srv.URL))
	if err != nil {
		t.Fatalf("fetch error = %v", err)
	}
	if string(got.Body) != page {
		t.Fatalf("body = %q, want %q", got.Body, page)
	}
	if got.ContentType != "text/html; charset=utf-8" {
		t.Fatalf("content type = %q, want text/html; charset=utf-8", got.ContentType)
	}
	if got.FinalURL == nil {
		t.Fatal("final url = nil, want server url")
	}
	if got.FinalURL.String() != srv.URL {
		t.Fatalf("final url = %q, want %q", got.FinalURL.String(), srv.URL)
	}
}

func TestFetchCapsBody(t *testing.T) {
	t.Parallel()

	cfg := testFetchConfig()
	payload := bytes.Repeat([]byte("a"), int(cfg.MaxBytes)+1024)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.Write(payload)
	}))
	defer srv.Close()

	_, err := newTestFetcher(cfg).fetch(context.Background(), mustParseURL(t, srv.URL))
	if !errors.Is(err, ErrTooLarge) {
		t.Fatalf("fetch error = %v, want ErrTooLarge", err)
	}
}

func TestFetchTimeout(t *testing.T) {
	t.Parallel()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-time.After(200 * time.Millisecond):
		case <-r.Context().Done():
		}
	}))
	defer srv.Close()

	cfg := testFetchConfig()
	cfg.Timeout = 50 * time.Millisecond

	_, err := newTestFetcher(cfg).fetch(context.Background(), mustParseURL(t, srv.URL))
	if !errors.Is(err, ErrFetchFailed) {
		t.Fatalf("fetch error = %v, want ErrFetchFailed", err)
	}
}

func TestFetchFollowsRedirect(t *testing.T) {
	t.Parallel()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/next" {
			w.Header().Set("Content-Type", "text/plain")
			io.WriteString(w, "arrived")
			return
		}
		http.Redirect(w, r, "/next", http.StatusFound)
	}))
	defer srv.Close()

	got, err := newTestFetcher(testFetchConfig()).fetch(context.Background(), mustParseURL(t, srv.URL))
	if err != nil {
		t.Fatalf("fetch error = %v", err)
	}
	if got.FinalURL == nil || !strings.HasSuffix(got.FinalURL.String(), "/next") {
		t.Fatalf("final url = %v, want suffix /next", got.FinalURL)
	}
}

func TestFetchStopsRedirectLoop(t *testing.T) {
	t.Parallel()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/loop", http.StatusFound)
	}))
	defer srv.Close()

	_, err := newTestFetcher(testFetchConfig()).fetch(context.Background(), mustParseURL(t, srv.URL))
	if !errors.Is(err, ErrFetchFailed) {
		t.Fatalf("fetch error = %v, want ErrFetchFailed", err)
	}
}

func TestFetchSendsUserAgent(t *testing.T) {
	t.Parallel()

	cfg := testFetchConfig()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, r.UserAgent())
	}))
	defer srv.Close()

	got, err := newTestFetcher(cfg).fetch(context.Background(), mustParseURL(t, srv.URL))
	if err != nil {
		t.Fatalf("fetch error = %v", err)
	}
	if string(got.Body) != cfg.UserAgent {
		t.Fatalf("user agent = %q, want %q", got.Body, cfg.UserAgent)
	}
}

func TestFetchRejectsNon2xx(t *testing.T) {
	t.Parallel()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "boom", http.StatusInternalServerError)
	}))
	defer srv.Close()

	_, err := newTestFetcher(testFetchConfig()).fetch(context.Background(), mustParseURL(t, srv.URL))
	if !errors.Is(err, ErrFetchFailed) {
		t.Fatalf("fetch error = %v, want ErrFetchFailed", err)
	}
}

func TestFetchDecodesGzipWithinLimit(t *testing.T) {
	t.Parallel()

	gzipBytes := func(t *testing.T, payload []byte) []byte {
		t.Helper()
		var buf bytes.Buffer
		zw := gzip.NewWriter(&buf)
		if _, err := zw.Write(payload); err != nil {
			t.Fatalf("gzip write error = %v", err)
		}
		if err := zw.Close(); err != nil {
			t.Fatalf("gzip close error = %v", err)
		}
		return buf.Bytes()
	}

	t.Run("decompressed body over limit", func(t *testing.T) {
		t.Parallel()

		cfg := testFetchConfig()
		compressed := gzipBytes(t, bytes.Repeat([]byte("x"), 3<<20))
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/plain")
			w.Header().Set("Content-Encoding", "gzip")
			w.Write(compressed)
		}))
		defer srv.Close()

		_, err := newTestFetcher(cfg).fetch(context.Background(), mustParseURL(t, srv.URL))
		if !errors.Is(err, ErrTooLarge) {
			t.Fatalf("fetch error = %v, want ErrTooLarge", err)
		}
	})

	t.Run("decompressed body within limit", func(t *testing.T) {
		t.Parallel()

		cfg := testFetchConfig()
		payload := bytes.Repeat([]byte("hello "), 1000)
		compressed := gzipBytes(t, payload)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/plain")
			w.Header().Set("Content-Encoding", "gzip")
			w.Write(compressed)
		}))
		defer srv.Close()

		got, err := newTestFetcher(cfg).fetch(context.Background(), mustParseURL(t, srv.URL))
		if err != nil {
			t.Fatalf("fetch error = %v", err)
		}
		if !bytes.Equal(got.Body, payload) {
			t.Fatalf("body length = %d, want %d", len(got.Body), len(payload))
		}
	})
}
