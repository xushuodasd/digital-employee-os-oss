package engine

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"
)

// step is one deterministic unit of a skill. tool is empty for work performed
// inside the isolated runner (the CSV summary).
type step struct {
	key  string
	tool string
	run  func(*runnerConn, *Spec, *runState) error
}

type runState struct {
	Source         string
	Markdown       string
	Path           string
	DeliveryStatus string
}

type emptyArgs struct{}

type summarizeArgs struct {
	Content string `json:"content"`
	Topic   string `json:"topic"`
}

type writeArgs struct {
	Markdown string `json:"markdown"`
}

type contentResult struct {
	Content *string `json:"content"`
}

type pathResult struct {
	Path *string `json:"path"`
}

type statusResult struct {
	Status *string `json:"status"`
}

// stepsFor returns the fixed skill sequence for this start. Optional steps are
// included deterministically from the trusted spec, so the same start and
// checkpoint always produce the same keys.
func stepsFor(skill string, spec Spec) ([]step, error) {
	switch skill {
	case SkillDailyBrief:
		steps := []step{
			{key: StepSourcesRead, tool: ToolSourcesRead, run: readSources},
			{key: StepModelSummarize, tool: ToolModelSummarize, run: summarizeDailyBrief},
			{key: StepFilesWrite, tool: ToolFilesWrite, run: writeDailyBrief},
		}
		if strings.TrimSpace(spec.Recipient) != "" {
			steps = append(steps, step{key: StepMailSend, tool: ToolMailSend, run: sendDailyBrief})
		}
		return steps, nil
	case SkillCSVSummary:
		steps := []step{
			{key: StepFilesRead, tool: ToolFilesRead, run: readCSVFile},
			{key: StepCSVSummarize, run: summarizeCSVStep},
		}
		if strings.TrimSpace(spec.Topic) != "" {
			steps = append(steps, step{key: StepModelSummarize, tool: ToolModelSummarize, run: summarizeCSVModel})
		}
		steps = append(steps, step{key: StepFilesWrite, tool: ToolFilesWrite, run: writeCSVSummary})
		return steps, nil
	default:
		return nil, NewError(CodeInvalidRequest, "unknown skill")
	}
}

func readSources(conn *runnerConn, _ *Spec, state *runState) error {
	content, err := conn.contentTool(StepSourcesRead, ToolSourcesRead, emptyArgs{}, maxSourceBytes, false)
	if err != nil {
		return err
	}
	state.Source = content
	return nil
}

func summarizeDailyBrief(conn *runnerConn, spec *Spec, state *runState) error {
	content, err := conn.contentTool(StepModelSummarize, ToolModelSummarize, summarizeArgs{
		Content: state.Source,
		Topic:   spec.Topic,
	}, maxDailyBriefMarkdownBytes, true)
	if err != nil {
		return err
	}
	// The model may omit citations. Source references derived from the trusted
	// source tool result are always appended, before the source is released, so
	// a resumed run and the delivered mail carry the same references.
	state.Markdown = attachSourceReferences(content, *spec, state.Source)
	state.Source = ""
	return nil
}

func writeDailyBrief(conn *runnerConn, _ *Spec, state *runState) error {
	return conn.writeMarkdown(StepFilesWrite, state)
}

func sendDailyBrief(conn *runnerConn, _ *Spec, state *runState) error {
	raw, err := conn.tool(StepMailSend, ToolMailSend, writeArgs{Markdown: state.Markdown})
	if err != nil {
		return err
	}
	var result statusResult
	if err := decodeToolResult(raw, &result); err != nil {
		return err
	}
	if result.Status == nil || !validStatus(*result.Status) {
		return NewError(CodeProtocol, "mail.send returned an invalid status")
	}
	state.DeliveryStatus = *result.Status
	return nil
}

func readCSVFile(conn *runnerConn, _ *Spec, state *runState) error {
	content, err := conn.contentTool(StepFilesRead, ToolFilesRead, emptyArgs{}, maxSourceBytes, false)
	if err != nil {
		return err
	}
	state.Source = content
	return nil
}

func summarizeCSVStep(_ *runnerConn, _ *Spec, state *runState) error {
	summary, err := summarizeCSV(state.Source)
	if err != nil {
		return err
	}
	state.Markdown = summary
	state.Source = ""
	return nil
}

func summarizeCSVModel(conn *runnerConn, spec *Spec, state *runState) error {
	content, err := conn.contentTool(StepModelSummarize, ToolModelSummarize, summarizeArgs{
		Content: state.Markdown,
		Topic:   spec.Topic,
	}, maxMarkdownBytes, true)
	if err != nil {
		return err
	}
	state.Markdown = content
	return nil
}

func writeCSVSummary(conn *runnerConn, _ *Spec, state *runState) error {
	return conn.writeMarkdown(StepFilesWrite, state)
}

func (conn *runnerConn) contentTool(key, name string, args any, limit int, requireNonEmpty bool) (string, error) {
	raw, err := conn.tool(key, name, args)
	if err != nil {
		return "", err
	}
	var result contentResult
	if err := decodeToolResult(raw, &result); err != nil {
		return "", err
	}
	if result.Content == nil {
		return "", NewError(CodeProtocol, "tool result is missing content")
	}
	content := *result.Content
	if len(content) > limit {
		return "", NewError(CodeProtocol, "tool result content exceeds limit")
	}
	if requireNonEmpty && strings.TrimSpace(content) == "" {
		return "", NewError(CodeRunnerFailed, "tool returned empty content")
	}
	return content, nil
}

func (conn *runnerConn) writeMarkdown(key string, state *runState) error {
	raw, err := conn.tool(key, ToolFilesWrite, writeArgs{Markdown: state.Markdown})
	if err != nil {
		return err
	}
	var result pathResult
	if err := decodeToolResult(raw, &result); err != nil {
		return err
	}
	if result.Path == nil || !validPath(*result.Path) {
		return NewError(CodeProtocol, "files.write returned an invalid path")
	}
	state.Path = *result.Path
	return nil
}

func decodeToolResult(raw json.RawMessage, value any) error {
	if err := decodeStrict(raw, value); err != nil {
		return NewError(CodeProtocol, "invalid tool result: "+safeMessage(err.Error()))
	}
	return nil
}

// attachSourceReferences appends a deterministic reference section derived from
// the trusted source tool result, independent of model output. Article links
// come only from the digest's exact "## [title](http(s) URL)" headings; the
// digest hash remains as a fallback and provenance marker. The returned
// markdown never exceeds maxDailyBriefMarkdownBytes.
func attachSourceReferences(markdown string, spec Spec, source string) string {
	reference := sourceReference(spec, source)
	var section strings.Builder
	section.WriteString("\n\n## Sources\n\n")
	for _, item := range articleReferences(source) {
		section.WriteString(item)
	}
	section.WriteString("- ")
	section.WriteString(reference)
	section.WriteString("\n")
	text := section.String()
	limit := maxDailyBriefMarkdownBytes - len(text)
	if limit < 0 {
		return truncateUTF8(text, maxDailyBriefMarkdownBytes)
	}
	return truncateUTF8(markdown, limit) + text
}

const maxSourceArticleLinks = 12

var articleURLMarkdown = strings.NewReplacer(
	"(", "%28", ")", "%29", "\\", "%5C", "<", "%3C", ">", "%3E",
)

// articleReferences derives a bounded, ordered, deduplicated list of Markdown
// reference lines from the trusted digest headings. Link-like text anywhere
// else in the digest (descriptions, the title, unavailable-source notes) is
// ignored, so a feed cannot inject references.
func articleReferences(source string) []string {
	references := make([]string, 0, maxSourceArticleLinks)
	seen := make(map[string]bool, maxSourceArticleLinks)
	used := 0
	for _, line := range strings.Split(source, "\n") {
		if len(references) == maxSourceArticleLinks {
			break
		}
		title, rawURL, ok := parseArticleHeading(strings.TrimRight(line, " \t\r"))
		if !ok {
			continue
		}
		title = sanitizeArticleTitle(title)
		link, ok := safeArticleURL(rawURL)
		if title == "" || !ok || seen[link] {
			continue
		}
		item := "- [" + title + "](" + link + ")\n"
		if used+len(item) > maxSourceReferenceBytes {
			break
		}
		seen[link] = true
		references = append(references, item)
		used += len(item)
	}
	return references
}

// parseArticleHeading accepts exactly "## [title](URL)". Escaped brackets in
// the title (as produced by the digest composer) do not close the link text.
func parseArticleHeading(line string) (title, link string, ok bool) {
	const prefix = "## ["
	if !strings.HasPrefix(line, prefix) {
		return "", "", false
	}
	rest := line[len(prefix):]
	end := -1
	for i := 0; i < len(rest); i++ {
		switch rest[i] {
		case '\\':
			i++
		case ']':
			end = i
		}
		if end >= 0 {
			break
		}
	}
	if end <= 0 || end+1 >= len(rest) || rest[end+1] != '(' || !strings.HasSuffix(rest, ")") {
		return "", "", false
	}
	title = rest[:end]
	link = rest[end+2 : len(rest)-1]
	if title == "" || link == "" {
		return "", "", false
	}
	return title, link, true
}

// sanitizeArticleTitle removes control characters and Markdown-significant
// characters so a feed title cannot break out of the reconstructed link.
func sanitizeArticleTitle(raw string) string {
	title := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || strings.ContainsRune("[]()<>\\`*_#|", r) {
			return ' '
		}
		return r
	}, raw)
	title = strings.Join(strings.Fields(title), " ")
	return truncateUTF8(title, 120)
}

// safeArticleURL rebuilds an absolute HTTP(S) URL, rejecting any other scheme,
// embedded credentials, whitespace, control characters and malformed escapes.
func safeArticleURL(raw string) (string, bool) {
	if raw == "" || len(raw) > 2048 {
		return "", false
	}
	for _, r := range raw {
		if unicode.IsControl(r) || unicode.IsSpace(r) {
			return "", false
		}
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.User != nil || parsed.Hostname() == "" {
		return "", false
	}
	parsed.Scheme = strings.ToLower(parsed.Scheme)
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", false
	}
	return articleURLMarkdown.Replace(parsed.String()), true
}

func sourceReference(spec Spec, source string) string {
	digest := sha256.Sum256([]byte(source))
	label := strings.Join(strings.Fields(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, spec.SourcePath)), " ")
	label = truncateUTF8(label, maxSourceReferenceBytes-80)
	if label == "" {
		label = "sources.read"
	}
	return label + " (sha256:" + hex.EncodeToString(digest[:]) + ")"
}

func truncateUTF8(value string, limit int) string {
	if limit <= 0 {
		return ""
	}
	if len(value) <= limit {
		return value
	}
	for limit > 0 && !utf8.ValidString(value[:limit]) {
		limit--
	}
	return value[:limit]
}
