package webaccess

import (
	"errors"
	"fmt"
	"net/url"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func mustURL(t *testing.T, raw string) *url.URL {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatalf("parse %q: %v", raw, err)
	}
	return u
}

func TestExtractHTML(t *testing.T) {
	body := `<!DOCTYPE html>
<html><head><title>示例标题</title><style>.x{color:red}</style></head>
<body>
<nav><a href="/nav">导航</a></nav>
<article>
<h1>文章大标题</h1>
<p>第一段正文内容。</p>
<script>var scriptText = "脚本文本";</script>
<style>.hidden{display:none}</style>
<p>第二段 <a href="2">下一条</a> <a href="javascript:alert(1)">禁止</a>
<a href="https://other.example/x">外部</a> <a href="#top">锚点</a>。</p>
<table>
<tr><th>标题</th><th>日期</th></tr>
<tr><td>甲</td><td>2026-12-05</td></tr>
</table>
</article>
</body></html>`

	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	page, err := extractPage(mustURL(t, "https://example.com/news/"), "text/html; charset=utf-8", []byte(body), now)
	if err != nil {
		t.Fatalf("extractPage: %v", err)
	}

	if page.Title != "示例标题" {
		t.Errorf("title = %q, want 示例标题", page.Title)
	}
	if !strings.Contains(page.Text, "第一段正文内容") {
		t.Errorf("text missing article body: %q", page.Text)
	}
	if strings.Contains(page.Text, "脚本文本") {
		t.Errorf("text contains script content: %q", page.Text)
	}
	if page.Notice != NoticeNone {
		t.Errorf("notice = %q, want %q", page.Notice, NoticeNone)
	}
	if page.URL != "https://example.com/news/" || page.FinalURL != "https://example.com/news/" {
		t.Errorf("url/finalUrl = %q/%q", page.URL, page.FinalURL)
	}
	if !page.FetchedAt.Equal(now) {
		t.Errorf("fetchedAt = %v, want %v", page.FetchedAt, now)
	}

	var sawRelative, sawExternal bool
	for _, link := range page.Links {
		if strings.Contains(link.URL, "javascript:") {
			t.Errorf("javascript link kept: %q", link.URL)
		}
		if link.URL == "https://example.com/news/2" {
			sawRelative = true
		}
		if link.URL == "https://other.example/x" {
			sawExternal = true
		}
	}
	if !sawRelative {
		t.Errorf("relative link not resolved: %+v", page.Links)
	}
	if !sawExternal {
		t.Errorf("absolute link missing: %+v", page.Links)
	}

	if len(page.Tables) != 1 {
		t.Fatalf("tables = %d, want 1", len(page.Tables))
	}
	table := page.Tables[0]
	if want := []string{"标题", "日期"}; !equalStrings(table.Headers, want) {
		t.Errorf("headers = %v, want %v", table.Headers, want)
	}
	if len(table.Rows) != 1 {
		t.Fatalf("rows = %d, want 1", len(table.Rows))
	}
	if want := []string{"甲", "2026-12-05"}; !equalStrings(table.Rows[0], want) {
		t.Errorf("row = %v, want %v", table.Rows[0], want)
	}
}

func TestExtractHTMLLinkLimit(t *testing.T) {
	var b strings.Builder
	b.WriteString("<html><body>")
	for i := 0; i < 250; i++ {
		fmt.Fprintf(&b, `<a href="/l/%d">链接 %d</a>`, i, i)
	}
	b.WriteString("</body></html>")

	page, err := extractPage(mustURL(t, "https://example.com/"), "text/html", []byte(b.String()), time.Now())
	if err != nil {
		t.Fatalf("extractPage: %v", err)
	}
	if len(page.Links) != maxLinks {
		t.Errorf("links = %d, want %d", len(page.Links), maxLinks)
	}
	if !page.Truncated {
		t.Error("truncated = false, want true")
	}
}

func TestExtractHTMLTableLimit(t *testing.T) {
	var b strings.Builder
	b.WriteString("<html><body>")
	for tbl := 0; tbl < 6; tbl++ {
		b.WriteString("<table>")
		b.WriteString("<tr>")
		for col := 0; col < 25; col++ {
			fmt.Fprintf(&b, "<th>h%d</th>", col)
		}
		b.WriteString("</tr>")
		for row := 0; row < 120; row++ {
			b.WriteString("<tr>")
			for col := 0; col < 25; col++ {
				fmt.Fprintf(&b, "<td>c%d</td>", col)
			}
			b.WriteString("</tr>")
		}
		b.WriteString("</table>")
	}
	b.WriteString("</body></html>")

	page, err := extractPage(mustURL(t, "https://example.com/"), "text/html", []byte(b.String()), time.Now())
	if err != nil {
		t.Fatalf("extractPage: %v", err)
	}
	if len(page.Tables) != maxTables {
		t.Fatalf("tables = %d, want %d", len(page.Tables), maxTables)
	}
	for i, table := range page.Tables {
		if len(table.Headers) != maxTableCols {
			t.Errorf("table %d: headers = %d, want %d", i, len(table.Headers), maxTableCols)
		}
		if len(table.Rows) != maxTableRows {
			t.Errorf("table %d: rows = %d, want %d", i, len(table.Rows), maxTableRows)
		}
		for j, row := range table.Rows {
			if len(row) != maxTableCols {
				t.Errorf("table %d row %d: cells = %d, want %d", i, j, len(row), maxTableCols)
				break
			}
		}
	}
	if !page.Truncated {
		t.Error("truncated = false, want true")
	}
}

func TestExtractHTMLTruncatesText(t *testing.T) {
	long := strings.Repeat("a", 300<<10)
	body := "<html><body><article><p>" + long + "</p></article></body></html>"

	page, err := extractPage(mustURL(t, "https://example.com/"), "text/html", []byte(body), time.Now())
	if err != nil {
		t.Fatalf("extractPage: %v", err)
	}
	if !page.Truncated {
		t.Error("truncated = false, want true")
	}
	if len([]byte(page.Text)) > maxPageTextBytes {
		t.Errorf("text bytes = %d, want <= %d", len([]byte(page.Text)), maxPageTextBytes)
	}
	if !utf8.ValidString(page.Text) {
		t.Error("text is not valid UTF-8")
	}
}

func TestExtractRejectsNodeBomb(t *testing.T) {
	// 这些正文只占很少的字节，却能让 html.Parse 建出大量 DOM 节点，放大常驻内存。
	// 计数必须覆盖所有会建节点的 token，并在 DOM 建立之前拒绝。
	for _, tc := range []struct {
		name string
		body string
	}{
		{"element tags", strings.Repeat("<br>", 150_000)},
		{"comments", strings.Repeat("<!---->", 150_000)},
		{"text and comments", strings.Repeat("a<!---->", 150_000)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			start := time.Now()
			_, err := extractPage(mustURL(t, "https://example.com/bomb"), "text/html", []byte(tc.body), time.Now())
			elapsed := time.Since(start)
			if !errors.Is(err, ErrTooLarge) {
				t.Fatalf("node bomb error = %v, want ErrTooLarge", err)
			}
			if elapsed > 10*time.Second {
				t.Errorf("node bomb rejection took %v, want a fast streaming count", elapsed)
			}
		})
	}

	// 上限以内的普通文章仍然正常提取。
	const article = `<html><head><title>正常标题</title></head><body><article><p>正常正文</p></article></body></html>`
	page, err := extractPage(mustURL(t, "https://example.com/news/"), "text/html", []byte(article), time.Now())
	if err != nil {
		t.Fatalf("normal article error = %v", err)
	}
	if page.Title != "正常标题" || !strings.Contains(page.Text, "正常正文") {
		t.Fatalf("normal article = %+v", page)
	}
}

func TestExtractRSS(t *testing.T) {
	body := `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>示例频道</title>
<item><title>条目一</title><link>https://example.com/a</link><description>摘要一</description></item>
<item><title>条目二</title><link>https://example.com/b</link><description>摘要二</description></item>
</channel></rss>`

	page, err := extractPage(mustURL(t, "https://example.com/feed.xml"), "application/rss+xml", []byte(body), time.Now())
	if err != nil {
		t.Fatalf("extractPage: %v", err)
	}
	if page.Title != "示例频道" {
		t.Errorf("title = %q, want 示例频道", page.Title)
	}
	for _, want := range []string{"条目一", "https://example.com/a", "条目二", "https://example.com/b"} {
		if !strings.Contains(page.Text, want) {
			t.Errorf("text missing %q: %q", want, page.Text)
		}
	}
	if len(page.Links) != 2 {
		t.Errorf("links = %d, want 2", len(page.Links))
	}
	if len(page.Tables) != 0 {
		t.Errorf("tables = %d, want 0", len(page.Tables))
	}
}

func TestExtractAtom(t *testing.T) {
	body := `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<title>Atom 频道</title>
<entry><title>Atom 条目</title><link href="https://example.com/atom/1"/><summary>Atom 摘要</summary></entry>
</feed>`

	page, err := extractPage(mustURL(t, "https://example.com/atom.xml"), "application/atom+xml", []byte(body), time.Now())
	if err != nil {
		t.Fatalf("extractPage: %v", err)
	}
	if page.Title != "Atom 频道" {
		t.Errorf("title = %q, want Atom 频道", page.Title)
	}
	for _, want := range []string{"Atom 条目", "https://example.com/atom/1", "Atom 摘要"} {
		if !strings.Contains(page.Text, want) {
			t.Errorf("text missing %q: %q", want, page.Text)
		}
	}
	if len(page.Links) != 1 || page.Links[0].URL != "https://example.com/atom/1" {
		t.Errorf("links = %+v, want one atom link", page.Links)
	}
}

func TestExtractJSON(t *testing.T) {
	page, err := extractPage(mustURL(t, "https://example.com/data.json"), "application/json", []byte(`{"a":1}`), time.Now())
	if err != nil {
		t.Fatalf("extractPage: %v", err)
	}
	if page.Title != "" {
		t.Errorf("title = %q, want empty", page.Title)
	}
	if want := "{\n  \"a\": 1\n}"; page.Text != want {
		t.Errorf("text = %q, want %q", page.Text, want)
	}
	if len(page.Links) != 0 || len(page.Tables) != 0 {
		t.Errorf("links/tables = %d/%d, want 0/0", len(page.Links), len(page.Tables))
	}
	if page.Notice != NoticeNone {
		t.Errorf("notice = %q, want %q", page.Notice, NoticeNone)
	}
}

func TestExtractText(t *testing.T) {
	raw := "hello\nworld\n"
	page, err := extractPage(mustURL(t, "https://example.com/a.txt"), "text/plain; charset=utf-8", []byte(raw), time.Now())
	if err != nil {
		t.Fatalf("extractPage: %v", err)
	}
	if page.Text != raw {
		t.Errorf("text = %q, want %q", page.Text, raw)
	}
	if page.Title != "" {
		t.Errorf("title = %q, want empty", page.Title)
	}
	if len(page.Links) != 0 || len(page.Tables) != 0 {
		t.Errorf("links/tables = %d/%d, want 0/0", len(page.Links), len(page.Tables))
	}
}

func TestNoticeLoginRequired(t *testing.T) {
	body := `<html><body><form><input type="password" name="p"></form></body></html>`
	page, err := extractPage(mustURL(t, "https://example.com/account"), "text/html", []byte(body), time.Now())
	if err != nil {
		t.Fatalf("extractPage: %v", err)
	}
	if page.Text != "" {
		t.Errorf("text = %q, want empty", page.Text)
	}
	if page.Notice != NoticeLoginRequired {
		t.Errorf("notice = %q, want %q", page.Notice, NoticeLoginRequired)
	}
}

func TestNoticeScriptRequired(t *testing.T) {
	body := `<html><body><script>var x = 1;</script><div></div></body></html>`
	page, err := extractPage(mustURL(t, "https://example.com/app"), "text/html", []byte(body), time.Now())
	if err != nil {
		t.Fatalf("extractPage: %v", err)
	}
	if page.Text != "" {
		t.Errorf("text = %q, want empty", page.Text)
	}
	if page.Notice != NoticeScriptRequired {
		t.Errorf("notice = %q, want %q", page.Notice, NoticeScriptRequired)
	}
}

func TestNoticeEmptyContent(t *testing.T) {
	body := `<html><body></body></html>`
	page, err := extractPage(mustURL(t, "https://example.com/empty"), "text/html", []byte(body), time.Now())
	if err != nil {
		t.Fatalf("extractPage: %v", err)
	}
	if page.Text != "" {
		t.Errorf("text = %q, want empty", page.Text)
	}
	if page.Notice != NoticeEmptyContent {
		t.Errorf("notice = %q, want %q", page.Notice, NoticeEmptyContent)
	}
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
