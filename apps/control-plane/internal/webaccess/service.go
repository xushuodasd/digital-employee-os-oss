package webaccess

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"time"
)

// ErrBudgetExceeded 表示工作区当天的抓取字节额度已用完，需要在下一个 UTC 日再试。
var ErrBudgetExceeded = errors.New("web fetch budget exceeded")

// Service 在受限抓取和内容提取之上提供按工作区计量的抓取入口。
type Service struct {
	cfg      Config
	fetcher  *fetcher
	sem      chan struct{}
	mu       sync.Mutex
	budget   map[string]budgetDay
	now      func() time.Time
	validate func(*url.URL) error
}

// budgetDay 记录工作区在某个 UTC 日已抓取的字节数。
type budgetDay struct {
	day   string
	bytes int64
}

// New 构造生产环境的 Service：拨号走 NewSafeDialer，地址校验使用 ValidateTarget。
func New(cfg Config) *Service {
	dialer := &net.Dialer{}
	lookup := func(ctx context.Context, host string) ([]netip.Addr, error) {
		return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	}
	dial := NewSafeDialer(lookup, dialer.DialContext)
	return newService(cfg, dial, time.Now)
}

// newService 供测试注入拨号器与时钟；地址校验仍是生产规则。
func newService(cfg Config, dial func(context.Context, string, string) (net.Conn, error), now func() time.Time) *Service {
	return newServiceWithValidate(cfg, dial, now, productionValidate(cfg))
}

// newServiceWithValidate 是测试钩子：允许服务用例放行 httptest 回环地址。
func newServiceWithValidate(cfg Config, dial func(context.Context, string, string) (net.Conn, error), now func() time.Time, validate func(*url.URL) error) *Service {
	if cfg.Concurrency < 1 {
		cfg.Concurrency = 1
	}
	return &Service{
		cfg:      cfg,
		fetcher:  newFetcher(cfg, dial, validate),
		sem:      make(chan struct{}, cfg.Concurrency),
		budget:   make(map[string]budgetDay),
		now:      now,
		validate: validate,
	}
}

// productionValidate 把 ValidateTarget 适配为按 URL 校验的函数，供服务层和
// 抓取层的重定向校验共用同一套生产规则。
func productionValidate(cfg Config) func(*url.URL) error {
	return func(u *url.URL) error {
		_, err := ValidateTarget(u.String(), cfg.AllowHTTP, cfg.AllowedPorts)
		return err
	}
}

// Fetch 校验目标、在预算和并发限制内抓取页面并提取正文。
func (s *Service) Fetch(ctx context.Context, workspaceID, rawURL string) (Page, error) {
	target, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return Page{}, fmt.Errorf("%w: malformed url", ErrURLNotAllowed)
	}
	if err := s.validate(target); err != nil {
		return Page{}, err
	}
	if s.budgetReached(workspaceID) {
		return Page{}, ErrBudgetExceeded
	}

	select {
	case s.sem <- struct{}{}:
		defer func() { <-s.sem }()
	case <-ctx.Done():
		return Page{}, ctx.Err()
	}

	result, err := s.fetcher.fetch(ctx, target)
	if err != nil {
		return Page{}, err
	}
	s.recordBytes(workspaceID, int64(len(result.Body)))

	// 相对链接必须按重定向后的地址解析，否则 <a href="2"> 会落在重定向前
	// 的目录上。抓取层未给出最终地址时退回请求地址。
	base := target
	if result.FinalURL != nil {
		base = result.FinalURL
	}
	page, err := extractPage(base, result.ContentType, result.Body, s.now())
	if err != nil {
		return Page{}, err
	}
	// Page.URL 始终是用户请求的地址，Page.FinalURL 才是正文实际来源。
	page.URL = target.String()
	if result.FinalURL != nil {
		page.FinalURL = result.FinalURL.String()
	}
	page.ContentType = mediaTypeOf(result.ContentType)
	return page, nil
}

// budgetReached 判断工作区当天的累计字节是否已达到配置的日额度。
// 额度非正时视为不限额，避免零值配置拒绝所有抓取。
func (s *Service) budgetReached(workspaceID string) bool {
	if s.cfg.DailyBytesPerWorkspace <= 0 {
		return false
	}
	day := s.today()
	s.mu.Lock()
	defer s.mu.Unlock()
	entry := s.budget[workspaceID]
	if entry.day != day {
		return false
	}
	return entry.bytes >= s.cfg.DailyBytesPerWorkspace
}

// recordBytes 把一次成功抓取的正文大小计入工作区当天额度；跨 UTC 日会重置。
func (s *Service) recordBytes(workspaceID string, n int64) {
	day := s.today()
	s.mu.Lock()
	defer s.mu.Unlock()
	entry := s.budget[workspaceID]
	if entry.day != day {
		entry = budgetDay{day: day}
	}
	entry.bytes += n
	s.budget[workspaceID] = entry
}

// today 返回当前 UTC 日期，作为预算分桶的键。
func (s *Service) today() string {
	return s.now().UTC().Format("2006-01-02")
}
