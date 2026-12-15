package gateway

import (
	"encoding/json"
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"
)

// OpenAI accepts a restricted alphabet for standalone function names, while
// the gateway's caller-visible tools can use dotted names such as bids.search.
func rewriteOpenAIFunctionNames(payload map[string]any) (functionAliases, error) {
	aliases := make(functionAliases)
	rewrite := func(function map[string]any) error {
		name, _ := function["name"].(string)
		alias, err := aliases.register(name)
		if err != nil {
			return err
		}
		function["name"] = alias
		return nil
	}

	tools, _ := payload["tools"].([]map[string]any)
	for _, tool := range tools {
		if tool["type"] == "function" {
			if err := rewrite(tool); err != nil {
				return nil, err
			}
		}
	}
	input, _ := payload["input"].([]any)
	for _, item := range input {
		if function, ok := item.(map[string]any); ok && function["type"] == "function_call" {
			if err := rewrite(function); err != nil {
				return nil, err
			}
		}
	}
	if choice, ok := payload["tool_choice"].(map[string]any); ok && choice["type"] == "function" {
		if err := rewrite(choice); err != nil {
			return nil, err
		}
	}
	return aliases, nil
}

func openAIWebSearchRequests(output responsesOutput) (int, error) {
	var reported struct {
		WebSearch struct {
			NumRequests *int `json:"num_requests"`
		} `json:"web_search"`
	}
	if len(output.ToolUsage) > 0 {
		if err := json.Unmarshal(output.ToolUsage, &reported); err != nil {
			return 0, invalidNative("invalid upstream hosted tool usage")
		}
		if reported.WebSearch.NumRequests != nil {
			return *reported.WebSearch.NumRequests, nil
		}
	}
	// Older responses omit tool usage. Count completed search actions without
	// charging for following a result link or finding text on a result page.
	searched := make(map[string]bool)
	for _, item := range output.Output {
		if item.Type != "web_search_call" || item.Status != "completed" || item.ID == "" || len(item.Action) == 0 {
			continue
		}
		var action struct {
			Type string `json:"type"`
		}
		if err := json.Unmarshal(item.Action, &action); err != nil {
			return 0, invalidNative("invalid upstream search action")
		}
		if action.Type == "search" {
			searched[item.ID] = true
		}
	}
	return len(searched), nil
}

const (
	maxOpenAISearchSources     = 16
	maxOpenAISourceURLLength   = 4096
	maxOpenAISourceTitleLength = 300
)

func openAIWebSearchSources(output responsesOutput) []ChatSource {
	var sources []ChatSource
	seen := make(map[string]bool)
	for _, item := range output.Output {
		if item.Type != "message" {
			continue
		}
		for _, part := range item.Content {
			if part.Type != "output_text" {
				continue
			}
			for _, raw := range part.Annotations {
				var annotation struct {
					Type  string `json:"type"`
					URL   string `json:"url"`
					Title string `json:"title"`
				}
				if json.Unmarshal(raw, &annotation) != nil || annotation.Type != "url_citation" {
					continue
				}
				if seen[annotation.URL] || !safeOpenAISourceURL(annotation.URL) {
					continue
				}
				seen[annotation.URL] = true
				title := openAISourceTitle(annotation.Title)
				if title == "" {
					title = openAISourceTitle(annotation.URL)
				}
				sources = append(sources, ChatSource{URL: annotation.URL, Title: title})
				if len(sources) == maxOpenAISearchSources {
					return sources
				}
			}
		}
	}
	return sources
}

func safeOpenAISourceURL(raw string) bool {
	if len(raw) > maxOpenAISourceURLLength || strings.ContainsRune(raw, '\\') ||
		strings.ContainsFunc(raw, unicode.IsControl) {
		return false
	}
	link, err := url.Parse(raw)
	if err != nil || link.Scheme != "https" || link.User != nil || link.Opaque != "" {
		return false
	}
	host := strings.TrimSuffix(strings.ToLower(link.Hostname()), ".")
	dot := strings.LastIndexByte(host, '.')
	if dot <= 0 || strings.ContainsAny(host, ":[]%") || strings.HasSuffix(host, ".home.arpa") {
		return false
	}
	suffix := host[dot+1:]
	first, _ := utf8.DecodeRuneInString(suffix)
	// A DNS suffix excludes single labels and the alternative numeric hosts
	// that a browser can resolve to a loopback IP.
	return unicode.IsLetter(first) && suffix != "localhost" && suffix != "local" && suffix != "internal"
}

func openAISourceTitle(raw string) string {
	var title strings.Builder
	remaining := maxOpenAISourceTitleLength
	for _, character := range strings.TrimSpace(raw) {
		if remaining == 0 {
			break
		}
		if unicode.IsControl(character) {
			character = ' '
		}
		title.WriteRune(character)
		remaining--
	}
	return strings.TrimSpace(title.String())
}
