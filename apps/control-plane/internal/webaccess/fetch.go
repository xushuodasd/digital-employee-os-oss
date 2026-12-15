package webaccess

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"time"
)

var (
	// ErrFetchFailed 表示抓取在网络、超时、TLS、上游状态码或重定向层面失败。
	ErrFetchFailed = errors.New("web fetch failed")
	// ErrTooLarge 表示响应正文（含解压后）超过配置的上限。
	ErrTooLarge = errors.New("web fetch response too large")
	// ErrUnsupportedContent 表示内容类型不在支持的范围内。
	ErrUnsupportedContent = errors.New("unsupported content")
)

// maxRedirects 是单次抓取允许跟随的最大重定向次数。
const maxRedirects = 3

// Config 汇总网页抓取的部署配置。抓取层只消费其中的大小、超时和 UA，
// 其余字段供服务层与保存流程复用。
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

// fetchResult 是一次成功抓取的原始结果，由内容提取层继续处理。
type fetchResult struct {
	FinalURL    *url.URL
	ContentType string
	Body        []byte
}

// fetcher 使用受限的 HTTP 客户端抓取网页，重定向逐跳校验、正文大小受限。
type fetcher struct {
	cfg    Config
	client *http.Client
}

// newFetcher 构造 fetcher。dial 负责实际拨号（生产环境使用 NewSafeDialer），
// validate 负责校验每一次重定向的目标地址。
func newFetcher(cfg Config, dial func(context.Context, string, string) (net.Conn, error), validate func(*url.URL) error) *fetcher {
	transport := &http.Transport{
		Proxy:       nil,
		DialContext: dial,
		TLSClientConfig: &tls.Config{
			MinVersion: tls.VersionTLS12,
		},
	}
	client := &http.Client{
		Timeout:   cfg.Timeout,
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) > maxRedirects {
				return fmt.Errorf("%w: stopped after %d redirects", ErrFetchFailed, maxRedirects)
			}
			if err := validate(req.URL); err != nil {
				if errors.Is(err, ErrURLNotAllowed) {
					return err
				}
				return fmt.Errorf("%w: redirect rejected: %w", ErrFetchFailed, err)
			}
			// 跨主机重定时 Go 只复制部分请求头，这里显式补上 UA。
			req.Header.Set("User-Agent", cfg.UserAgent)
			return nil
		},
	}
	return &fetcher{cfg: cfg, client: client}
}

// fetch 抓取 target 并返回受限大小的正文。传输层错误统一包装为
// ErrFetchFailed，但拨号器或重定向校验产生的 ErrURLNotAllowed 原样透出。
func (f *fetcher) fetch(ctx context.Context, target *url.URL) (fetchResult, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return fetchResult{}, fmt.Errorf("%w: build request: %w", ErrFetchFailed, err)
	}
	req.Header.Set("User-Agent", f.cfg.UserAgent)

	resp, err := f.client.Do(req)
	if err != nil {
		return fetchResult{}, wrapFetchError(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return fetchResult{}, fmt.Errorf("%w: unexpected status %d", ErrFetchFailed, resp.StatusCode)
	}

	// LimitReader 作用于 Transport 自动解压后的流，gzip 解压结果同样受限。
	body, err := io.ReadAll(io.LimitReader(resp.Body, f.cfg.MaxBytes+1))
	if err != nil {
		return fetchResult{}, wrapFetchError(err)
	}
	if int64(len(body)) > f.cfg.MaxBytes {
		return fetchResult{}, ErrTooLarge
	}

	return fetchResult{
		FinalURL:    resp.Request.URL,
		ContentType: resp.Header.Get("Content-Type"),
		Body:        body,
	}, nil
}

// wrapFetchError 保留 ErrURLNotAllowed 语义，其余错误统一归入 ErrFetchFailed。
func wrapFetchError(err error) error {
	if errors.Is(err, ErrURLNotAllowed) || errors.Is(err, ErrFetchFailed) {
		return err
	}
	return fmt.Errorf("%w: %w", ErrFetchFailed, err)
}
