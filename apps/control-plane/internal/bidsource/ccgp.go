package bidsource

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"html"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/deos/control-plane/internal/domain"
)

const defaultUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " +
	"AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

var (
	liBlockRe  = regexp.MustCompile(`(?s)<li>(.*?)</li>`)
	anchorRe   = regexp.MustCompile(`(?s)<a[^>]*href="([^"]+)"[^>]*>(.*?)</a\s*>`)
	titleRe    = regexp.MustCompile(`title="([^"]*)"`)
	emRe       = regexp.MustCompile(`(?s)<em[^>]*>(.*?)</em>`)
	detailH2Re = regexp.MustCompile(`(?s)<div class="vF_detail_header">\s*<h2[^>]*>(.*?)</h2>`)
	tablePair  = regexp.MustCompile(`(?s)<td class=['"]title['"][^>]*>(.*?)</td>\s*<td[^>]*>(.*?)</td>`)
	scriptRe   = regexp.MustCompile(`(?s)<script.*?</script>`)
	styleRe    = regexp.MustCompile(`(?s)<style.*?</style>`)
	tagRe      = regexp.MustCompile(`(?s)<[^>]*>`)
	numberRe   = regexp.MustCompile(`([0-9]+(?:\.[0-9]+)?)`)
)

var beijing = time.FixedZone("CST", 8*3600)

var opportunityTypes = map[string]bool{
	"公开招标":   true,
	"竞争性磋商":  true,
	"竞争性谈判":  true,
	"询价公告":   true,
	"邀请招标":   true,
	"资格预审公告": true,
	"单一来源公告": true,
}

type CCGP struct {
	BaseURL     string
	Pages       int
	DetailLimit int
	Delay       time.Duration
	UserAgent   string
	Client      *http.Client
	Logger      *slog.Logger

	activeBase string
}

func (c *CCGP) Name() string { return "ccgp" }

func (c *CCGP) Fetch(ctx context.Context) ([]domain.BidNotice, error) {
	pages := c.Pages
	if pages < 1 {
		pages = 1
	}
	logger := c.Logger
	if logger == nil {
		logger = slog.Default()
	}

	seen := make(map[string]bool)
	notices := make([]domain.BidNotice, 0)
	for page := 0; page < pages; page++ {
		body, pageURL, err := c.fetch(ctx, c.listPath(page))
		if err != nil {
			return nil, err
		}
		items := parseCCGPList(body, pageURL)
		for _, notice := range items {
			if seen[notice.ExternalID] {
				continue
			}
			seen[notice.ExternalID] = true
			notices = append(notices, notice)
		}
		if page < pages-1 {
			c.sleep(ctx)
		}
	}

	limit := c.DetailLimit
	if limit > len(notices) {
		limit = len(notices)
	}
	for index := 0; index < limit; index++ {
		c.sleep(ctx)
		body, _, err := c.fetch(ctx, notices[index].URL)
		if err != nil {
			logger.Warn("fetch bid detail", "url", notices[index].URL, "err", err)
			continue
		}
		enrichCCGPDetail(&notices[index], body)
	}

	logger.Info("ccgp bids fetched", "notices", len(notices), "details", limit)
	return notices, nil
}

func (c *CCGP) listPath(page int) string {
	if page == 0 {
		return "/cggg/dfgg/"
	}
	return fmt.Sprintf("/cggg/dfgg/index_%d.htm", page)
}

func (c *CCGP) fetch(ctx context.Context, path string) ([]byte, string, error) {
	if strings.HasPrefix(path, "http://") || strings.HasPrefix(path, "https://") {
		parsed, err := url.Parse(path)
		if err != nil {
			return nil, "", err
		}
		origin := parsed.Scheme + "://" + parsed.Host
		body, err := c.get(ctx, origin, parsed.RequestURI())
		return body, path, err
	}

	var lastErr error
	for _, origin := range c.origins() {
		body, err := c.get(ctx, origin, path)
		if err == nil {
			c.activeBase = origin
			return body, origin + path, nil
		}
		lastErr = err
	}
	return nil, "", lastErr
}

func (c *CCGP) origins() []string {
	if c.BaseURL != "" {
		return []string{strings.TrimRight(c.BaseURL, "/")}
	}
	if c.activeBase != "" {
		return []string{c.activeBase, "https://www.ccgp.gov.cn", "http://www.ccgp.gov.cn"}
	}
	return []string{"https://www.ccgp.gov.cn", "http://www.ccgp.gov.cn"}
}

func (c *CCGP) get(ctx context.Context, origin, path string) ([]byte, error) {
	client := c.Client
	if client == nil {
		client = &http.Client{Timeout: 20 * time.Second}
	}
	userAgent := c.UserAgent
	if userAgent == "" {
		userAgent = defaultUserAgent
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, origin+path, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
	req.Header.Set("Accept-Language", "zh-CN,zh;q=0.9")

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetch %s: %w", origin+path, err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", origin+path, err)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("fetch %s: status %d", origin+path, resp.StatusCode)
	}
	if strings.Contains(string(body), "频繁访问") || strings.Contains(string(body), "403 Forbidden") {
		return nil, fmt.Errorf("fetch %s: access restricted", origin+path)
	}
	return body, nil
}

func (c *CCGP) sleep(ctx context.Context) {
	delay := c.Delay
	if delay <= 0 {
		delay = 1500 * time.Millisecond
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
	case <-timer.C:
	}
}

func parseCCGPList(body []byte, pageURL string) []domain.BidNotice {
	base, err := url.Parse(pageURL)
	if err != nil {
		return nil
	}

	notices := make([]domain.BidNotice, 0)
	for _, block := range liBlockRe.FindAllStringSubmatch(string(body), -1) {
		content := block[1]
		if !strings.Contains(content, `rel="bxlx"`) {
			continue
		}
		anchor := anchorRe.FindStringSubmatch(content)
		if anchor == nil {
			continue
		}
		href := anchor[1]
		title := cleanText(anchor[2])
		if attr := titleRe.FindStringSubmatch(content); attr != nil {
			title = cleanText(attr[1])
		}
		ems := emRe.FindAllStringSubmatch(content, -1)
		if len(ems) < 4 || title == "" {
			continue
		}
		noticeType := cleanText(ems[0][1])
		if !opportunityTypes[noticeType] {
			continue
		}
		region := cleanText(ems[2][1])
		buyer := cleanText(ems[3][1])

		ref, err := url.Parse(href)
		if err != nil {
			continue
		}
		absolute := base.ResolveReference(ref)
		externalID := externalIDFromURL(absolute.Path)
		if externalID == "" {
			continue
		}

		notices = append(notices, domain.BidNotice{
			Source:      "ccgp",
			ExternalID:  externalID,
			NoticeType:  noticeType,
			Title:       title,
			Buyer:       buyer,
			Region:      region,
			PublishedAt: parsePublished(cleanText(ems[1][1])),
			URL:         absolute.String(),
			RawHash:     hashNotice(title, buyer, region, "", ""),
		})
	}
	return notices
}

func enrichCCGPDetail(notice *domain.BidNotice, body []byte) {
	raw := string(body)
	if match := detailH2Re.FindStringSubmatch(raw); match != nil {
		if title := cleanText(match[1]); title != "" {
			notice.Title = title
		}
	}

	fields := make(map[string]string)
	for _, pair := range tablePair.FindAllStringSubmatch(raw, -1) {
		key := cleanText(pair[1])
		value := cleanText(pair[2])
		if key != "" && value != "" {
			if _, exists := fields[key]; !exists {
				fields[key] = value
			}
		}
	}

	if buyer := firstField(fields, "采购单位"); buyer != "" {
		notice.Buyer = buyer
	}
	if region := firstField(fields, "行政区域"); region != "" && notice.Region == "" {
		notice.Region = region
	}
	if published := firstField(fields, "公告时间"); published != "" {
		notice.PublishedAt = parsePublished(published)
	}
	notice.BudgetYuan = parseBudget(firstField(fields, "预算金额"))
	notice.DeadlineAt = parseDeadline(fields)

	text := cleanText(raw)
	notice.Content = truncateRunes(text, 20_000)
	notice.Summary = summarize(text, notice.Title)
	notice.RawHash = hashNotice(
		notice.Title,
		notice.Buyer,
		notice.Region,
		formatBudget(notice.BudgetYuan),
		formatTime(notice.DeadlineAt),
	)
}

func parseDeadline(fields map[string]string) *time.Time {
	keys := []string{
		"提交投标文件截止时间",
		"响应文件递交截止时间",
		"响应文件提交截止时间",
		"投标截止时间",
		"开标时间",
		"响应文件开启时间",
	}
	for _, key := range keys {
		if value, ok := fields[key]; ok {
			if parsed, valid := parseChineseTime(value); valid {
				return &parsed
			}
		}
	}
	for key, value := range fields {
		if strings.Contains(key, "截止时间") || strings.Contains(key, "开启时间") {
			if parsed, valid := parseChineseTime(value); valid {
				return &parsed
			}
		}
	}
	return nil
}

func parseBudget(raw string) *int64 {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	text := strings.NewReplacer(
		",", "", "，", "", "￥", "", "¥", "", " ", "",
	).Replace(raw)
	match := numberRe.FindStringSubmatch(text)
	if match == nil {
		return nil
	}
	value, err := strconv.ParseFloat(match[1], 64)
	if err != nil {
		return nil
	}
	switch {
	case strings.Contains(text, "亿元"):
		value *= 100_000_000
	case strings.Contains(text, "万元"):
		value *= 10_000
	}
	yuan := int64(math.Round(value))
	if yuan <= 0 {
		return nil
	}
	return &yuan
}

func parsePublished(raw string) time.Time {
	if parsed, ok := parseChineseTime(raw); ok {
		return parsed
	}
	layouts := []string{"2006-01-02 15:04:05", "2006-01-02 15:04", "2006-01-02"}
	for _, layout := range layouts {
		if parsed, err := time.ParseInLocation(layout, strings.TrimSpace(raw), beijing); err == nil {
			return parsed
		}
	}
	return time.Now().In(beijing)
}

func parseChineseTime(raw string) (time.Time, bool) {
	cleaned := strings.Join(strings.Fields(raw), " ")
	layouts := []string{
		"2006年1月2日 15:04",
		"2006年01月02日 15:04",
		"2006年1月2日 15:04:05",
		"2006年01月02日 15:04:05",
		"2006-01-02 15:04",
		"2006-01-02 15:04:05",
	}
	for _, layout := range layouts {
		if parsed, err := time.ParseInLocation(layout, cleaned, beijing); err == nil {
			return parsed, true
		}
	}
	return time.Time{}, false
}

func summarize(text, title string) string {
	marker := "项目概况"
	snippet := text
	if index := strings.Index(text, marker); index >= 0 {
		snippet = text[index+len(marker):]
	} else if index := strings.Index(text, title); index >= 0 {
		snippet = text[index+len(title):]
	}
	snippet = strings.TrimSpace(snippet)
	if snippet == "" {
		return ""
	}
	runes := []rune(snippet)
	if len(runes) > 160 {
		return strings.TrimSpace(string(runes[:160])) + "…"
	}
	return snippet
}

func cleanText(raw string) string {
	text := scriptRe.ReplaceAllString(raw, " ")
	text = styleRe.ReplaceAllString(text, " ")
	text = tagRe.ReplaceAllString(text, " ")
	text = html.UnescapeString(text)
	return strings.Join(strings.Fields(text), " ")
}

func truncateRunes(value string, limit int) string {
	runes := []rune(value)
	if len(runes) <= limit {
		return value
	}
	return string(runes[:limit])
}

func externalIDFromURL(path string) string {
	base := path
	if index := strings.LastIndex(base, "/"); index >= 0 {
		base = base[index+1:]
	}
	base = strings.TrimSuffix(base, ".htm")
	base = strings.TrimSuffix(base, ".html")
	return base
}

func firstField(fields map[string]string, keys ...string) string {
	for _, key := range keys {
		if value, ok := fields[key]; ok {
			return value
		}
	}
	return ""
}

func formatBudget(value *int64) string {
	if value == nil {
		return ""
	}
	return strconv.FormatInt(*value, 10)
}

func formatTime(value *time.Time) string {
	if value == nil {
		return ""
	}
	return value.Format(time.RFC3339)
}

func hashNotice(parts ...string) string {
	digest := sha256.Sum256([]byte(strings.Join(parts, "|")))
	return hex.EncodeToString(digest[:])
}
