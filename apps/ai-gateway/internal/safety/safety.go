// Package safety implements provider-independent input/output checks:
// case-insensitive keyword blocking and PII redaction for phone, ID card and
// email. Rules come from gateway config; no business rules are hardcoded.
package safety

import (
	"regexp"
	"strings"

	"github.com/deos/ai-gateway/internal/config"
)

type piiRule struct {
	pattern     *regexp.Regexp
	replacement string
}

var piiRules = []piiRule{
	{regexp.MustCompile(`[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}`), "[邮箱]"},
	{regexp.MustCompile(`\b\d{17}[\dXx]\b`), "[身份证]"},
	{regexp.MustCompile(`\b1[3-9]\d{9}\b`), "[手机号]"},
}

type Filter struct {
	enabled  bool
	keywords []string
	pii      bool

	injectionEnabled  bool
	injectionMode     string
	injectionPatterns []string
}

func New(cfg config.Safety) *Filter {
	keywords := make([]string, 0, len(cfg.BlockedKeywords))
	for _, keyword := range cfg.BlockedKeywords {
		keyword = strings.ToLower(strings.TrimSpace(keyword))
		if keyword != "" {
			keywords = append(keywords, keyword)
		}
	}
	filter := &Filter{enabled: cfg.Enabled, keywords: keywords, pii: cfg.PIIRedaction}
	if cfg.PromptInjection != nil && cfg.PromptInjection.Enabled {
		filter.injectionEnabled = true
		filter.injectionMode = strings.ToLower(strings.TrimSpace(cfg.PromptInjection.Mode))
		if filter.injectionMode == "" {
			filter.injectionMode = "block"
		}
		for _, pattern := range cfg.PromptInjection.Patterns {
			normalized := normalizePrompt(pattern)
			if normalized != "" {
				filter.injectionPatterns = append(filter.injectionPatterns, normalized)
			}
		}
	}
	return filter
}

func (f *Filter) Enabled() bool {
	return f != nil && f.enabled
}

// Inspect checks keywords and redacts PII. A blocked keyword short-circuits
// before any redaction so the caller never forwards the original text.
func (f *Filter) Inspect(text string) (string, int, bool) {
	if !f.Enabled() {
		return text, 0, false
	}
	if f.ContainsKeyword(text) {
		return text, 0, true
	}
	if !f.pii {
		return text, 0, false
	}
	redactions := 0
	for _, rule := range piiRules {
		matches := rule.pattern.FindAllString(text, -1)
		if len(matches) == 0 {
			continue
		}
		redactions += len(matches)
		text = rule.pattern.ReplaceAllString(text, rule.replacement)
	}
	return text, redactions, false
}

func (f *Filter) ContainsKeyword(text string) bool {
	if !f.Enabled() {
		return false
	}
	lower := strings.ToLower(text)
	for _, keyword := range f.keywords {
		if strings.Contains(lower, keyword) {
			return true
		}
	}
	return false
}

// PromptInjectionMode returns block or monitor when prompt injection filtering
// is enabled.
func (f *Filter) PromptInjectionMode() string {
	if !f.Enabled() || !f.injectionEnabled {
		return ""
	}
	return f.injectionMode
}

// DetectPromptInjection matches literal, case-insensitive phrases on normalized
// whitespace. It returns the matched pattern for audit purposes; the pattern is
// configuration, not user content.
func (f *Filter) DetectPromptInjection(text string) (bool, string) {
	if !f.Enabled() || !f.injectionEnabled {
		return false, ""
	}
	normalized := normalizePrompt(text)
	for _, pattern := range f.injectionPatterns {
		if strings.Contains(normalized, pattern) {
			return true, pattern
		}
	}
	return false, ""
}

func normalizePrompt(text string) string {
	return strings.Join(strings.Fields(strings.ToLower(text)), " ")
}
