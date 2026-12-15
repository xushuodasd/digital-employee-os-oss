package dialog

import (
	"encoding/json"
	"errors"
	"path"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Action kinds are the complete allowlist. There is no keyword routing: the
// model must return one structured action and the loop executes exactly that.
const (
	ActionListFiles         = "list_files"
	ActionListPlansAndRuns  = "list_plans_and_runs"
	ActionReadFile          = "read_file"
	ActionWrite             = "write_report"
	ActionWriteEditedCopy   = "write_edited_copy"
	ActionSearchSources     = "search_sources"
	ActionCheckProgram      = "check_workspace_program"
	ActionBrowsePage        = "browse_page"
	ActionBuildPersonalApp  = "build_personal_app"
	ActionRevisePersonalApp = "revise_personal_app"
	ActionManagePersonalApp = "manage_personal_app"
	ActionFinal             = "final"
	ActionAsk               = "ask"
)

const (
	maxActionBytes   = 512 << 10
	maxReportBytes   = 64 << 10
	maxEditableBytes = 12 << 10
	maxReplyBytes    = 32 << 10
	maxPathBytes     = 1024
)

var (
	errInvalidPath = errors.New("path is invalid")
	errInvalidText = errors.New("content is not valid text")
)

// Action is one validated model decision. argErr records a recoverable tool
// argument problem (bad path or report content); the runner feeds it back to
// the model as an observation instead of failing the whole run.
type Action struct {
	Kind      string
	Path      string
	Content   string
	Query     string
	Operation string
	AppName   string
	Version   int

	argErr error
}

// Reasons are fixed labels safe for logs. Never embed model output in them.
type actionRejection string

func (r actionRejection) Error() string { return string(r) }
func (r actionRejection) Unwrap() error { return ErrInvalidAction }

type actionFields struct {
	Action  string  `json:"action"`
	Path    string  `json:"path"`
	Content *string `json:"content"`
	Query   string  `json:"query"`
}

// parseAction accepts a bare JSON action or exactly one Markdown json code
// fence containing it. A complete final or ask may omit the closing JSON fence.
// Prose, multiple fences, and any non-JSON static reply
// are rejected so a run can never report a canned success.
func parseAction(raw string) (Action, error) {
	if len(raw) == 0 || len(raw) > maxActionBytes || !utf8.ValidString(raw) {
		return Action{}, actionRejection("invalid_size_or_encoding")
	}
	payload, openFence, err := actionPayload(raw)
	if err != nil {
		return Action{}, err
	}
	var decoded actionFields
	if err := json.Unmarshal(payload, &decoded); err != nil {
		return Action{}, actionRejection("invalid_fields")
	}

	if openFence && decoded.Action != ActionFinal && decoded.Action != ActionAsk {
		return Action{}, actionRejection("unclosed_tool_fence")
	}
	if decoded.Action == ActionManagePersonalApp {
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(payload, &fields); err != nil {
			return Action{}, actionRejection("invalid_arguments")
		}
		delete(fields, "action")
		args, err := json.Marshal(fields)
		if err != nil {
			return Action{}, err
		}
		return managementAction(args)
	}
	if decoded.Action == ActionListPlansAndRuns || isAppSubmission(decoded.Action) {
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(payload, &fields); err != nil || len(fields) != 1 {
			return Action{Kind: decoded.Action, argErr: errors.New("this tool accepts no arguments")}, nil
		}
	}
	return validateAction(decoded)
}

func validateAction(decoded actionFields) (Action, error) {
	action := Action{Kind: decoded.Action}
	if decoded.Content != nil {
		action.Content = *decoded.Content
	}
	switch decoded.Action {
	case ActionListFiles:
		cleaned, err := cleanPath(decoded.Path, true)
		if err != nil {
			action.argErr = err
			break
		}
		action.Path = cleaned
	case ActionReadFile, ActionCheckProgram:
		cleaned, err := cleanPath(decoded.Path, false)
		if err != nil {
			action.argErr = err
			break
		}
		action.Path = cleaned
	case ActionWrite:
		action.argErr = validateText(action.Content, maxReportBytes)
	case ActionWriteEditedCopy:
		action.Path, action.argErr = cleanPath(decoded.Path, false)
		if action.argErr == nil && (decoded.Content == nil || (action.Content != "" && validateText(action.Content, maxEditableBytes) != nil)) {
			action.argErr = errInvalidText
		}
	case ActionSearchSources:
		action.Query = strings.TrimSpace(decoded.Query)
		if action.Query == "" || utf8.RuneCountInString(action.Query) > 120 || strings.ContainsFunc(action.Query, unicode.IsControl) {
			action.argErr = errors.New("search topic must be 1 to 120 characters on one line")
		}
	case ActionListPlansAndRuns, ActionBrowsePage, ActionBuildPersonalApp, ActionRevisePersonalApp:
		// The host binds the destination or build request to the authenticated user turn.
	case ActionFinal, ActionAsk:
		if err := validateText(action.Content, maxReplyBytes); err != nil || strings.TrimSpace(action.Content) == "" {
			return Action{}, actionRejection("invalid_reply")
		}
	default:
		return Action{}, actionRejection("unknown_action")
	}
	return action, nil
}

// actionPayload validates the whole response. openFence is true only for an
// explicit JSON opening fence with a complete payload and no closing fence.
func actionPayload(raw string) (payload []byte, openFence bool, err error) {
	trimmed := strings.TrimSpace(raw)
	if !strings.HasPrefix(trimmed, "```") {
		if strings.HasPrefix(trimmed, "<") {
			return nil, false, actionRejection("markup")
		}
		if !json.Valid([]byte(trimmed)) {
			return nil, false, actionRejection("not_json")
		}
		return []byte(trimmed), false, nil
	}
	header, body, ok := strings.Cut(trimmed[3:], "\n")
	if !ok {
		return nil, false, actionRejection("invalid_fence")
	}
	language := strings.TrimSpace(header)
	isJSON := strings.EqualFold(language, "json")
	body, closed := strings.CutSuffix(body, "```")
	if !isJSON && (language != "" || !closed) {
		return nil, false, actionRejection("invalid_fence")
	}
	body = strings.TrimSpace(body)
	if strings.Contains(body, "```") || !json.Valid([]byte(body)) {
		return nil, false, actionRejection("invalid_fence")
	}
	return []byte(body), !closed, nil
}

// cleanPath accepts only a canonical workspace-relative path. The root "."
// is allowed for list_files. Traversal, absolute paths, Windows separators,
// drive prefixes, control characters, and non-canonical forms are rejected.
func cleanPath(raw string, allowRoot bool) (string, error) {
	if raw == "" {
		if allowRoot {
			return ".", nil
		}
		return "", errInvalidPath
	}
	if raw == "." {
		if allowRoot {
			return ".", nil
		}
		return "", errInvalidPath
	}
	if len(raw) > maxPathBytes || !utf8.ValidString(raw) ||
		strings.ContainsAny(raw, "\x00\r\n\\") || strings.ContainsFunc(raw, unicode.IsControl) {
		return "", errInvalidPath
	}
	if strings.HasPrefix(raw, "/") || (len(raw) >= 2 && raw[1] == ':' &&
		((raw[0] >= 'a' && raw[0] <= 'z') || (raw[0] >= 'A' && raw[0] <= 'Z'))) {
		return "", errInvalidPath
	}
	if path.Clean(raw) != raw {
		return "", errInvalidPath
	}
	for _, part := range strings.Split(raw, "/") {
		if part == "" || part == "." || part == ".." {
			return "", errInvalidPath
		}
	}
	return raw, nil
}

// validateText bounds model-supplied text and rejects binary/control content.
// Tabs and line breaks are allowed; every other control rune is not.
func validateText(value string, limit int) error {
	if value == "" || len(value) > limit || !utf8.ValidString(value) || strings.ContainsRune(value, '\x00') {
		return errInvalidText
	}
	for _, r := range value {
		switch r {
		case '\n', '\r', '\t':
			continue
		}
		if unicode.IsControl(r) {
			return errInvalidText
		}
	}
	return nil
}

// truncateUTF8 cuts s to at most limit bytes without splitting a rune.
func truncateUTF8(s string, limit int) string {
	if limit <= 0 {
		return ""
	}
	if len(s) <= limit {
		return s
	}
	cut := s[:limit]
	for !utf8.ValidString(cut) {
		cut = cut[:len(cut)-1]
	}
	return cut
}
