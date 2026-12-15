package briefworker

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
)

const (
	maxSources   = 8
	maxFeedBytes = 1024 * 1024
	maxArticles  = 12
	fetchTimeout = 12 * time.Second

	digestTopicPrefix = "每日简报 · "
	// noMatchNotice is the deterministic paragraph emitted whenever no article
	// matched the topic, even if some sources could not be read. NoMatchDigest
	// accepts only the canonical zero-match digest, which excludes partial
	// fetches through their extra unavailable-source paragraphs.
	noMatchNotice = "已检查新闻源，未发现与当前主题匹配的新闻。"
)

type Source struct {
	Name string `json:"name"`
	URL  string `json:"url"`
}

type Input struct {
	RunID string `json:"runId"`
	Topic string `json:"topic"`
}

type Event struct {
	Stage    string `json:"stage"`
	Title    string `json:"title,omitempty"`
	Markdown string `json:"markdown,omitempty"`
	Error    string `json:"error,omitempty"`
}

// ParseSources validates deployment configuration. A job can select a topic,
// while only the operator chooses the network destinations.
func ParseSources(raw string, allowHTTP bool) ([]Source, error) {
	var sources []Source
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&sources); err != nil || decoder.Decode(new(any)) != io.EOF ||
		len(sources) == 0 || len(sources) > maxSources {
		return nil, fmt.Errorf("DEOS_BRIEF_SOURCES must contain 1 to %d named RSS/Atom URLs", maxSources)
	}
	seen := make(map[string]bool, len(sources))
	for i := range sources {
		source := &sources[i]
		source.Name = normalizeText(source.Name, 81)
		source.URL = strings.TrimSpace(source.URL)
		parsed := httpURL(source.URL)
		if source.Name == "" || len([]rune(source.Name)) > 80 || len(source.URL) > 2048 ||
			parsed == nil || seen[source.URL] {
			return nil, errors.New("DEOS_BRIEF_SOURCES contains an invalid or duplicated source")
		}
		if parsed.Scheme == "http" && !allowHTTP {
			return nil, errors.New("news sources require HTTPS unless DEOS_BRIEF_ALLOW_HTTP=1 is set for local fixtures")
		}
		seen[source.URL] = true
	}
	return sources, nil
}

func httpURL(raw string) *url.URL {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil ||
		(parsed.Scheme != "http" && parsed.Scheme != "https") {
		return nil
	}
	return parsed
}

type article struct {
	title     string
	link      string
	summary   string
	source    string
	published time.Time
}

type feedEntry struct {
	Title string `xml:"title"`
	Links []struct {
		Rel  string `xml:"rel,attr"`
		URL  string `xml:"href,attr"`
		Text string `xml:",chardata"`
	} `xml:"link"`
	Description string `xml:"description"`
	Summary     string `xml:"summary"`
	Content     string `xml:"content"`
	Publication string `xml:"pubDate"`
	Published   string `xml:"published"`
	Updated     string `xml:"updated"`
	Date        string `xml:"date"`
}

type feedDocument struct {
	XMLName     xml.Name
	RSSItems    []feedEntry `xml:"channel>item"`
	RDFItems    []feedEntry `xml:"item"`
	AtomEntries []feedEntry `xml:"entry"`
}

type feedResult struct {
	source   string
	articles []article
	err      error
}

// Work runs one bounded brief and emits progress before fetching and while
// composing. It uses the published titles and descriptions as its source.
func Work(ctx context.Context, sources []Source, topic string, emit func(Event) error) error {
	if err := emit(Event{Stage: "fetching"}); err != nil {
		return err
	}
	items, unavailable, err := fetchAll(ctx, sources, nil)
	if err != nil {
		return err
	}
	if len(unavailable) == len(sources) {
		return emit(Event{Stage: "failed", Error: "暂时无法读取已配置的新闻源，请稍后重试。"})
	}
	if err := emit(Event{Stage: "composing"}); err != nil {
		return err
	}
	title := digestTitle(topic)
	return emit(Event{Stage: "done", Title: title, Markdown: compose(title, topic, items, unavailable)})
}

// FetchDigest fetches operator-configured feeds and returns the same bounded
// Markdown digest Work emits, without progress events. Callers must pass the
// trusted source snapshot; runners never supply URLs. Redirects are never
// followed and each response is capped by fetchAll.
func FetchDigest(ctx context.Context, sources []Source, topic string) (string, error) {
	return FetchDigestWithTransport(ctx, sources, topic, nil)
}

// FetchDigestWithTransport checks each source request through a caller-provided
// transport. The fetcher still enforces its timeout, redirect and body limits.
func FetchDigestWithTransport(ctx context.Context, sources []Source, topic string, transport http.RoundTripper) (string, error) {
	if len(sources) == 0 {
		return "", errors.New("no configured news sources")
	}
	items, unavailable, err := fetchAll(ctx, sources, transport)
	if err != nil {
		return "", err
	}
	if len(unavailable) == len(sources) {
		return "", errors.New("configured news sources are unavailable")
	}
	title := digestTitle(topic)
	return compose(title, topic, items, unavailable), nil
}

// fetchAll reads every source concurrently with a redirect-free bounded client.
func fetchAll(ctx context.Context, sources []Source, transport http.RoundTripper) ([]article, []string, error) {
	results := make(chan feedResult, len(sources))
	client := &http.Client{
		Transport: transport,
		Timeout:   fetchTimeout,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	for _, source := range sources {
		go func(source Source) {
			items, err := fetchFeed(ctx, client, source)
			results <- feedResult{source: source.Name, articles: items, err: err}
		}(source)
	}

	var items []article
	var unavailable []string
	for range sources {
		result := <-results
		if result.err != nil {
			unavailable = append(unavailable, result.source)
			continue
		}
		items = append(items, result.articles...)
	}
	if ctx.Err() != nil {
		return nil, nil, ctx.Err()
	}
	slices.Sort(unavailable)
	slices.SortFunc(items, func(a, b article) int {
		if byDate := b.published.Compare(a.published); byDate != 0 {
			return byDate
		}
		if byTitle := strings.Compare(a.title, b.title); byTitle != 0 {
			return byTitle
		}
		return strings.Compare(a.link, b.link)
	})
	return items, unavailable, nil
}

func fetchFeed(ctx context.Context, client *http.Client, source Source) ([]article, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, source.URL, nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("User-Agent", "QiyaoDailyBrief/1.0")
	request.Header.Set("Accept", "application/rss+xml, application/atom+xml, application/xml, text/xml")
	response, err := client.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("news source returned HTTP %d", response.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, maxFeedBytes+1))
	if err != nil {
		return nil, err
	}
	if len(body) > maxFeedBytes {
		return nil, errors.New("news feed exceeded the response limit")
	}
	var feed feedDocument
	if err := xml.Unmarshal(body, &feed); err != nil {
		return nil, err
	}

	var entries []feedEntry
	switch feed.XMLName.Local {
	case "rss":
		entries = feed.RSSItems
	case "RDF":
		entries = feed.RDFItems
	case "feed":
		entries = feed.AtomEntries
	default:
		return nil, errors.New("unsupported news feed format")
	}

	articles := make([]article, 0, len(entries))
	for _, entry := range entries {
		title := normalizeText(entry.Title, 160)
		link := entry.articleLink()
		if title == "" || link == "" {
			continue
		}
		articles = append(articles, article{
			title:     title,
			link:      link,
			summary:   normalizeText(firstText(entry.Summary, entry.Description, entry.Content), 220),
			source:    source.Name,
			published: publicationDate(entry.Publication, entry.Published, entry.Updated, entry.Date),
		})
	}
	return articles, nil
}

func (entry feedEntry) articleLink() string {
	for _, link := range entry.Links {
		if link.Rel != "" && link.Rel != "alternate" {
			continue
		}
		found := strings.TrimSpace(firstText(link.URL, link.Text))
		if len(found) <= 2048 {
			if parsed := httpURL(found); parsed != nil {
				return parsed.String()
			}
		}
	}
	return ""
}

func firstText(texts ...string) string {
	for _, text := range texts {
		if strings.TrimSpace(text) != "" {
			return text
		}
	}
	return ""
}

func publicationDate(dates ...string) time.Time {
	for _, date := range dates {
		for _, layout := range []string{
			time.RFC3339,
			time.RFC1123Z,
			time.RFC1123,
			time.RFC822Z,
			time.RFC822,
			"Mon, 2 Jan 2006 15:04:05 MST",
			time.DateOnly,
		} {
			if parsed, err := time.Parse(layout, strings.TrimSpace(date)); err == nil {
				return parsed.UTC()
			}
		}
	}
	return time.Time{}
}

var htmlTag = regexp.MustCompile(`<[^>]+>`)
var markdownText = strings.NewReplacer(
	`\`, `\\`, "[", `\[`, "]", `\]`, "*", `\*`, "_", `\_`,
	"`", "\\`", "#", `\#`, "|", `\|`, "<", "&lt;", ">", "&gt;",
)
var markdownURL = strings.NewReplacer("(", "%28", ")", "%29", "\\", "%5C", "<", "%3C", ">", "%3E")

func normalizeText(raw string, max int) string {
	text := html.UnescapeString(raw)
	text = htmlTag.ReplaceAllString(text, " ")
	text = strings.Join(strings.Fields(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, text)), " ")
	runes := []rune(text)
	if len(runes) > max {
		return strings.TrimSpace(string(runes[:max-1])) + "…"
	}
	return text
}

func digestTitle(topic string) string {
	return digestTopicPrefix + topic
}

// NoMatchDigest reports whether digest is exactly the canonical zero-match
// digest FetchDigest produces for topic: the canonical heading, a valid UTC
// generation date, and the exact no-match notice with no article or
// unavailable-source paragraphs. The date does not have to be today so a
// checkpoint stored by an earlier attempt still matches.
func NoMatchDigest(digest, topic string) bool {
	topic = strings.TrimSpace(topic)
	if topic == "" {
		return false
	}
	prefix := "# " + markdownText.Replace(digestTitle(topic)) + "\n\n生成日期："
	suffix := "（UTC）\n\n" + noMatchNotice
	if len(digest) < len(prefix)+len(suffix) ||
		!strings.HasPrefix(digest, prefix) || !strings.HasSuffix(digest, suffix) {
		return false
	}
	date := digest[len(prefix) : len(digest)-len(suffix)]
	_, err := time.Parse(time.DateOnly, date)
	return err == nil
}

func compose(title, topic string, articles []article, unavailable []string) string {
	var digest strings.Builder
	fmt.Fprintf(&digest, "# %s\n\n生成日期：%s（UTC）\n\n", markdownText.Replace(title), time.Now().UTC().Format(time.DateOnly))

	match := topicMatcher(topic)
	seen := make(map[string]bool)
	for _, item := range articles {
		if seen[item.link] || !match(item.title+" "+item.summary) {
			continue
		}
		seen[item.link] = true
		fmt.Fprintf(&digest, "## [%s](%s)\n\n来源：%s",
			markdownText.Replace(item.title), markdownURL.Replace(item.link), markdownText.Replace(item.source))
		if !item.published.IsZero() {
			fmt.Fprintf(&digest, " · %s", item.published.Format(time.DateOnly))
		}
		digest.WriteString("\n\n")
		if item.summary != "" {
			fmt.Fprintf(&digest, "%s\n\n", markdownText.Replace(item.summary))
		}
		if len(seen) == maxArticles {
			break
		}
	}
	if len(seen) == 0 {
		digest.WriteString(noMatchNotice + "\n\n")
	}
	if len(unavailable) > 0 {
		digest.WriteString("## 暂未读取的来源\n\n")
		for _, source := range unavailable {
			fmt.Fprintf(&digest, "- %s\n", markdownText.Replace(source))
		}
	}
	return strings.TrimSpace(digest.String())
}

func topicMatcher(topic string) func(string) bool {
	topic = strings.ToLower(strings.TrimSpace(topic))
	switch topic {
	case "", "新闻", "要闻", "今日要闻", "每日简报", "general", "news", "headlines":
		return func(string) bool { return true }
	}
	terms := strings.FieldsFunc(topic, func(r rune) bool {
		return unicode.IsSpace(r) || strings.ContainsRune(",，、;；", r)
	})
	patterns := make([]*regexp.Regexp, 0, len(terms))
	for _, term := range terms {
		query := regexp.QuoteMeta(term)
		if first := term[0]; first >= 'a' && first <= 'z' || first >= '0' && first <= '9' {
			query = "\\b" + query + "\\b"
		}
		patterns = append(patterns, regexp.MustCompile(query))
	}
	return func(text string) bool {
		text = strings.ToLower(text)
		return slices.ContainsFunc(patterns, func(pattern *regexp.Regexp) bool { return pattern.MatchString(text) })
	}
}
