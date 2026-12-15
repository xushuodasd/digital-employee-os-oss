package webaccess

import (
	"bytes"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/net/html"
	"golang.org/x/net/html/charset"
)

// notice 取值：提取正常或无法归类时的提示，只用于界面提示，不影响状态码。
const (
	NoticeNone           = "none"
	NoticeLoginRequired  = "login_required"
	NoticeScriptRequired = "script_required"
	NoticeEmptyContent   = "empty_content"
)

// 提取上限，与设计文档保持一致。
const (
	maxPageTextBytes = 200 << 10
	maxLinks         = 200
	maxTables        = 5
	maxTableRows     = 100
	maxTableCols     = 20
	maxCellChars     = 500
	maxLinkTextChars = 500
	maxFeedEntries   = 100
	// maxHTMLNodes 限制一次解析允许创建的 DOM 节点数，用于约束解析内存放大。
	// html.Parse 会为元素、文本、注释和 doctype 各建一个节点，且对节点数没有上限：
	// 实测 `<br>` 或注释密集的 2MB 正文会占用约 60MB 常驻内存，远超单次抓取预算。
	// 这里在建立 DOM 之前用流式 tokenizer 统计所有会建节点的 token，超过上限即按
	// 过大拒绝。上限取 40000：既覆盖提取层最密集的合法表格页（现有表格上限用例约
	// 3.7 万个节点），又把最坏情况压到约 4.6MB。计数在 DOM 建立之前完成。
	maxHTMLNodes = 40_000
)

// Link 是页面内的一个可跟随链接，URL 已解析为绝对地址。
type Link struct {
	Text string `json:"text"`
	URL  string `json:"url"`
}

// Table 是一个被裁剪到上限内的表格。
type Table struct {
	Headers []string   `json:"headers"`
	Rows    [][]string `json:"rows"`
}

// Page 是一次正文提取的结果。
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

var skippedElements = map[string]bool{
	"script":   true,
	"style":    true,
	"noscript": true,
	"template": true,
	"svg":      true,
	"iframe":   true,
}

var blockElements = map[string]bool{
	"p":          true,
	"div":        true,
	"section":    true,
	"article":    true,
	"main":       true,
	"header":     true,
	"footer":     true,
	"h1":         true,
	"h2":         true,
	"h3":         true,
	"h4":         true,
	"h5":         true,
	"h6":         true,
	"li":         true,
	"br":         true,
	"tr":         true,
	"blockquote": true,
	"pre":        true,
}

// extractPage 把一次抓取的正文转换为可读页面。base 是相对链接的解析基准，
// 调用方应传入重定向后的最终地址；Page 的 URL/FinalURL 初值取自 base，
// 服务层会在返回前覆写为请求地址与最终地址。
func extractPage(base *url.URL, contentType string, body []byte, now time.Time) (Page, error) {
	page := Page{
		URL:         base.String(),
		FinalURL:    base.String(),
		ContentType: contentType,
		Notice:      NoticeNone,
		FetchedAt:   now,
		Links:       []Link{},
		Tables:      []Table{},
	}

	mediaType := mediaTypeOf(contentType)
	var err error
	switch mediaType {
	case "text/html", "application/xhtml+xml":
		err = extractHTMLPage(&page, base, contentType, body)
	case "application/rss+xml", "application/atom+xml":
		err = extractFeedPage(&page, base, body)
	case "application/json", "text/json":
		err = extractJSONPage(&page, body)
	case "text/plain":
		err = extractTextPage(&page, contentType, body)
	default:
		return Page{}, ErrUnsupportedContent
	}
	if err != nil {
		return Page{}, err
	}
	return page, nil
}

// mediaTypeOf 取出 Content-Type 的媒体类型部分，忽略参数并统一小写。
func mediaTypeOf(contentType string) string {
	if i := strings.IndexByte(contentType, ';'); i >= 0 {
		contentType = contentType[:i]
	}
	return strings.ToLower(strings.TrimSpace(contentType))
}

func extractHTMLPage(page *Page, base *url.URL, contentType string, body []byte) error {
	doc, err := parseHTMLDocument(contentType, body)
	if err != nil {
		return err
	}

	bodyNode := findFirstElement(doc, "body")
	root := bodyNode
	if root == nil {
		root = doc
	}

	page.Title = singleLineText(findFirstElement(doc, "title"))
	if page.Title == "" {
		page.Title = singleLineText(findFirstElement(root, "h1"))
	}
	if truncateBytes(&page.Title, maxPageTextBytes) {
		page.Truncated = true
	}

	main := findFirstElement(root, "article")
	if main == nil {
		main = findFirstElement(root, "main")
	}
	if main == nil {
		main = root
	}
	page.Text = nodeText(main)
	if truncateBytes(&page.Text, maxPageTextBytes) {
		page.Truncated = true
	}

	collectLinks(page, base, doc)
	collectTables(page, doc)

	if page.Text == "" {
		page.Notice = emptyPageNotice(bodyNode, doc, base)
	}
	return nil
}

func parseHTMLDocument(contentType string, body []byte) (*html.Node, error) {
	if err := countHTMLNodes(contentType, body); err != nil {
		return nil, err
	}
	doc, err := html.Parse(decodedReader(contentType, body))
	if err != nil {
		return nil, fmt.Errorf("%w: parse html: %v", ErrUnsupportedContent, err)
	}
	return doc, nil
}

// decodedReader 在字符集可识别时返回解码后的读取器，否则原样读取字节流。
func decodedReader(contentType string, body []byte) io.Reader {
	if decoded, err := charset.NewReader(bytes.NewReader(body), contentType); err == nil {
		return decoded
	}
	return bytes.NewReader(body)
}

// countHTMLNodes 在建立 DOM 之前流式统计会创建节点的 token 数量。html.Parse 为
// 元素、文本、注释和 doctype 各建节点，标签或注释密集的正文会把 2MB 响应放大到
// 数十 MB 常驻内存，超出单次抓取预算；超过 maxHTMLNodes 直接判定为过大，DOM 不会
// 建立。结束标签不建节点、故不计数。
func countHTMLNodes(contentType string, body []byte) error {
	tokenizer := html.NewTokenizer(decodedReader(contentType, body))
	nodes := 0
	for {
		switch tokenizer.Next() {
		case html.ErrorToken:
			if err := tokenizer.Err(); err != nil && !errors.Is(err, io.EOF) {
				return fmt.Errorf("%w: scan html: %v", ErrUnsupportedContent, err)
			}
			return nil
		case html.StartTagToken, html.SelfClosingTagToken, html.TextToken,
			html.CommentToken, html.DoctypeToken:
			nodes++
			if nodes > maxHTMLNodes {
				return fmt.Errorf("%w: html exceeds %d nodes", ErrTooLarge, maxHTMLNodes)
			}
		}
	}
}

// findFirstElement 按文档顺序返回第一个指定标签的元素。
func findFirstElement(n *html.Node, tag string) *html.Node {
	if n.Type == html.ElementNode && n.Data == tag {
		return n
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if found := findFirstElement(c, tag); found != nil {
			return found
		}
	}
	return nil
}

// writeText 收集节点的可见文本，跳过脚本等子树，并在块级元素之间补换行。
func writeText(b *strings.Builder, n *html.Node) {
	if n.Type == html.ElementNode {
		if skippedElements[n.Data] {
			return
		}
		if blockElements[n.Data] {
			b.WriteByte('\n')
		}
	}
	if n.Type == html.TextNode {
		b.WriteString(n.Data)
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		writeText(b, c)
	}
	if n.Type == html.ElementNode && blockElements[n.Data] {
		b.WriteByte('\n')
	}
}

// normalizeText 合并空白、压缩空行并去掉首尾空白，保留块级之间的换行。
func normalizeText(s string) string {
	lines := strings.Split(s, "\n")
	out := make([]string, 0, len(lines))
	for _, line := range lines {
		line = strings.Join(strings.Fields(line), " ")
		if line == "" {
			continue
		}
		out = append(out, line)
	}
	return strings.Join(out, "\n")
}

// singleLineText 返回适合作为标题、链接文字或单元格的单行文本。
func singleLineText(n *html.Node) string {
	if n == nil {
		return ""
	}
	var b strings.Builder
	writeText(&b, n)
	return singleLineString(b.String())
}

func singleLineString(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

func nodeText(n *html.Node) string {
	if n == nil {
		return ""
	}
	var b strings.Builder
	writeText(&b, n)
	return normalizeText(b.String())
}

// collectLinks 收集全文档的 http(s) 链接，按绝对地址去重并保留首次出现顺序。
func collectLinks(page *Page, base *url.URL, doc *html.Node) {
	baseNoFragment := *base
	baseNoFragment.Fragment = ""
	baseNoFragment.RawFragment = ""
	baseString := baseNoFragment.String()
	seen := make(map[string]bool)

	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.ElementNode {
			if skippedElements[n.Data] {
				return
			}
			if n.Data == "a" {
				if href, ok := attrValue(n, "href"); ok {
					if resolved, ok := resolveHTTPURL(base, baseString, href); ok && !seen[resolved] {
						seen[resolved] = true
						text := singleLineText(n)
						if truncateRunes(&text, maxLinkTextChars) {
							page.Truncated = true
						}
						if len(page.Links) >= maxLinks {
							page.Truncated = true
						} else {
							page.Links = append(page.Links, Link{Text: text, URL: resolved})
						}
					}
				}
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(doc)
}

// resolveHTTPURL 解析并过滤链接：只保留 http(s)，去掉片段，跳过同文档链接。
func resolveHTTPURL(base *url.URL, baseString, href string) (string, bool) {
	raw := strings.TrimSpace(href)
	if raw == "" || strings.HasPrefix(raw, "#") {
		return "", false
	}
	ref, err := url.Parse(raw)
	if err != nil {
		return "", false
	}
	ref.Fragment = ""
	ref.RawFragment = ""
	resolved := base.ResolveReference(ref)
	if resolved.Host == "" {
		return "", false
	}
	switch strings.ToLower(resolved.Scheme) {
	case "http", "https":
	default:
		return "", false
	}
	if resolved.String() == baseString {
		return "", false
	}
	return resolved.String(), true
}

func attrValue(n *html.Node, key string) (string, bool) {
	for _, a := range n.Attr {
		if strings.EqualFold(a.Key, key) {
			return a.Val, true
		}
	}
	return "", false
}

// collectTables 收集文档中的表格，最多 maxTables 张。
func collectTables(page *Page, doc *html.Node) {
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.ElementNode {
			if skippedElements[n.Data] {
				return
			}
			if n.Data == "table" {
				if len(page.Tables) >= maxTables {
					page.Truncated = true
					return
				}
				page.Tables = append(page.Tables, extractTable(n, &page.Truncated))
				return
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(doc)
}

// extractTable 读取一张表格的标题行与数据行，并应用行/列/单元格上限。
func extractTable(table *html.Node, truncated *bool) Table {
	var rowNodes []*html.Node
	collectRowNodes(table, &rowNodes)

	result := Table{Headers: []string{}, Rows: [][]string{}}

	headerIndex := -1
	for i, tr := range rowNodes {
		cells := directCells(tr)
		for _, cell := range cells {
			if cell.Data == "th" {
				headerIndex = i
				result.Headers = cellTexts(cells, truncated)
				break
			}
		}
		if headerIndex >= 0 {
			break
		}
	}

	for i, tr := range rowNodes {
		if i == headerIndex {
			continue
		}
		cells := directCells(tr)
		hasDataCell := false
		for _, cell := range cells {
			if cell.Data == "td" {
				hasDataCell = true
				break
			}
		}
		if !hasDataCell {
			continue
		}
		if len(result.Rows) >= maxTableRows {
			*truncated = true
			break
		}
		result.Rows = append(result.Rows, cellTexts(cells, truncated))
	}
	return result
}

// collectRowNodes 按文档顺序收集表格行，跳过嵌套表格。
func collectRowNodes(n *html.Node, out *[]*html.Node) {
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if c.Type != html.ElementNode {
			continue
		}
		switch c.Data {
		case "table":
			continue
		case "tr":
			*out = append(*out, c)
		default:
			collectRowNodes(c, out)
		}
	}
}

func directCells(tr *html.Node) []*html.Node {
	var cells []*html.Node
	for c := tr.FirstChild; c != nil; c = c.NextSibling {
		if c.Type == html.ElementNode && (c.Data == "td" || c.Data == "th") {
			cells = append(cells, c)
		}
	}
	return cells
}

func cellTexts(cells []*html.Node, truncated *bool) []string {
	out := make([]string, 0, len(cells))
	for i, cell := range cells {
		if i >= maxTableCols {
			*truncated = true
			break
		}
		text := singleLineText(cell)
		if truncateRunes(&text, maxCellChars) {
			*truncated = true
		}
		out = append(out, text)
	}
	return out
}

// emptyPageNotice 在正文为空时给出保守的提示分类。
func emptyPageNotice(bodyNode, doc *html.Node, base *url.URL) string {
	if hasPasswordInput(doc) || looksLikeLoginPath(base.Path) {
		return NoticeLoginRequired
	}
	// 有脚本，或正文容器里仍有元素却提取不到文字，视为脚本渲染的空壳。
	if findFirstElement(doc, "script") != nil || hasElementChild(bodyNode) {
		return NoticeScriptRequired
	}
	return NoticeEmptyContent
}

func hasPasswordInput(n *html.Node) bool {
	if n.Type == html.ElementNode && n.Data == "input" {
		if value, ok := attrValue(n, "type"); ok && strings.EqualFold(strings.TrimSpace(value), "password") {
			return true
		}
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if hasPasswordInput(c) {
			return true
		}
	}
	return false
}

func looksLikeLoginPath(path string) bool {
	path = strings.ToLower(path)
	return strings.Contains(path, "login") ||
		strings.Contains(path, "signin") ||
		strings.Contains(path, "sign-in")
}

func hasElementChild(n *html.Node) bool {
	if n == nil {
		return false
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if c.Type == html.ElementNode {
			return true
		}
	}
	return false
}

// feedDoc 同时承载 RSS 与 Atom 的根结构。
type feedDoc struct {
	XMLName xml.Name
	Channel *feedChannel `xml:"channel"`
	Title   string       `xml:"title"`
	Entries []feedEntry  `xml:"entry"`
}

type feedChannel struct {
	Title string      `xml:"title"`
	Items []feedEntry `xml:"item"`
}

type feedEntry struct {
	Title       string     `xml:"title"`
	Links       []feedLink `xml:"link"`
	Description string     `xml:"description"`
	Summary     string     `xml:"summary"`
	Content     string     `xml:"content"`
}

type feedLink struct {
	Href string `xml:"href,attr"`
	Text string `xml:",chardata"`
}

func (e feedEntry) entryLink() string {
	for _, l := range e.Links {
		if href := strings.TrimSpace(l.Href); href != "" {
			return href
		}
	}
	for _, l := range e.Links {
		if text := strings.TrimSpace(l.Text); text != "" {
			return text
		}
	}
	return ""
}

func (e feedEntry) entrySummary() string {
	for _, s := range []string{e.Description, e.Summary, e.Content} {
		if text := strings.TrimSpace(s); text != "" {
			return text
		}
	}
	return ""
}

func extractFeedPage(page *Page, base *url.URL, body []byte) error {
	decoder := xml.NewDecoder(bytes.NewReader(body))
	decoder.CharsetReader = charset.NewReaderLabel
	var doc feedDoc
	if err := decoder.Decode(&doc); err != nil {
		return fmt.Errorf("%w: parse feed: %v", ErrUnsupportedContent, err)
	}

	title := strings.TrimSpace(doc.Title)
	entries := doc.Entries
	if doc.Channel != nil {
		title = strings.TrimSpace(doc.Channel.Title)
		entries = doc.Channel.Items
	}
	page.Title = singleLineString(title)
	if truncateBytes(&page.Title, maxPageTextBytes) {
		page.Truncated = true
	}

	seen := make(map[string]bool)
	blocks := make([]string, 0, len(entries))
	for i, entry := range entries {
		if i >= maxFeedEntries {
			page.Truncated = true
			break
		}
		entryTitle := singleLineString(entry.Title)
		link := resolveFeedLink(base, entry.entryLink())
		summary := singleLineString(entry.entrySummary())

		parts := make([]string, 0, 3)
		if entryTitle != "" {
			parts = append(parts, entryTitle)
		}
		if link != "" {
			parts = append(parts, link)
		}
		if summary != "" {
			parts = append(parts, summary)
		}
		if len(parts) > 0 {
			blocks = append(blocks, strings.Join(parts, "\n"))
		}

		if link != "" && !seen[link] {
			seen[link] = true
			if len(page.Links) >= maxLinks {
				page.Truncated = true
			} else {
				page.Links = append(page.Links, Link{Text: entryTitle, URL: link})
			}
		}
	}
	page.Text = strings.Join(blocks, "\n\n")
	if truncateBytes(&page.Text, maxPageTextBytes) {
		page.Truncated = true
	}
	if page.Text == "" {
		page.Notice = NoticeEmptyContent
	}
	return nil
}

func resolveFeedLink(base *url.URL, raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	ref, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	resolved := base.ResolveReference(ref)
	if resolved.Host == "" {
		return ""
	}
	switch strings.ToLower(resolved.Scheme) {
	case "http", "https":
		return resolved.String()
	default:
		return ""
	}
}

func extractJSONPage(page *Page, body []byte) error {
	var compact bytes.Buffer
	if err := json.Compact(&compact, body); err != nil {
		return fmt.Errorf("%w: invalid json: %v", ErrUnsupportedContent, err)
	}
	var pretty bytes.Buffer
	if err := json.Indent(&pretty, compact.Bytes(), "", "  "); err != nil {
		return fmt.Errorf("%w: indent json: %v", ErrUnsupportedContent, err)
	}
	page.Text = pretty.String()
	if truncateBytes(&page.Text, maxPageTextBytes) {
		page.Truncated = true
	}
	if page.Text == "" {
		page.Notice = NoticeEmptyContent
	}
	return nil
}

func extractTextPage(page *Page, contentType string, body []byte) error {
	text := string(body)
	if decoded, err := charset.NewReader(bytes.NewReader(body), contentType); err == nil {
		var buf bytes.Buffer
		if _, err := io.Copy(&buf, decoded); err == nil {
			text = buf.String()
		}
	}
	page.Text = text
	if truncateBytes(&page.Text, maxPageTextBytes) {
		page.Truncated = true
	}
	if page.Text == "" {
		page.Notice = NoticeEmptyContent
	}
	return nil
}

// truncateBytes 把字符串按字节上限截断，并且不切断 UTF-8 编码。
func truncateBytes(s *string, max int) bool {
	if len(*s) <= max {
		return false
	}
	b := []byte(*s)
	cut := max
	for cut > 0 && !utf8.RuneStart(b[cut]) {
		cut--
	}
	*s = string(b[:cut])
	return true
}

// truncateRunes 把字符串按字符数上限截断。
func truncateRunes(s *string, max int) bool {
	if utf8.RuneCountInString(*s) <= max {
		return false
	}
	r := []rune(*s)
	*s = string(r[:max])
	return true
}
