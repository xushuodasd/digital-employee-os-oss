// Package engine runs one cloud agent attempt in an isolated container and
// speaks a bounded, typed NDJSON protocol with the trusted host.
//
// The host side (Container) launches the runner image and answers tool and
// checkpoint messages. The container side (Serve) executes a fixed, bounded
// skill sequence; it never receives credentials, network access, host mounts or
// arbitrary shell commands.
package engine

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// Supported V0 skill names.
const (
	SkillDailyBrief = "daily-brief"
	SkillCSVSummary = "csv-summary"
)

// Deterministic step keys. A tool request is always made with the same key for
// the same logical step, including after a restart from a checkpoint.
const (
	StepSourcesRead    = "sources.read"
	StepFilesRead      = "files.read"
	StepCSVSummarize   = "csv.summarize"
	StepModelSummarize = "model.summarize"
	StepFilesWrite     = "files.write"
	StepMailSend       = "mail.send"
)

// Tool names exposed to the trusted host. The isolated runner can request only
// these names; the host still authorizes and executes them.
const (
	ToolSourcesRead    = "sources.read"
	ToolFilesRead      = "files.read"
	ToolModelSummarize = "model.summarize"
	ToolFilesWrite     = "files.write"
	ToolMailSend       = "mail.send"
)

// Typed error codes. Tool failures keep their code across the process boundary
// so the host can distinguish lease loss from an unknown delivery outcome.
const (
	CodeInvalidRequest   = "invalid_request"
	CodeProtocol         = "protocol_error"
	CodeUnknownTool      = "unknown_tool"
	CodeToolFailed       = "tool_failed"
	CodeCheckpointFailed = "checkpoint_failed"
	CodeRunnerFailed     = "runner_failed"
	CodeLeaseLost        = "lease_lost"
	CodeDeliveryUnknown  = "delivery_unknown"
	CodeTimeout          = "timeout"
	CodeCanceled         = "canceled"

	// Classified tool failure codes. They extend the same fixed vocabulary so
	// the queue can surface a short operator reason without carrying any tool,
	// provider, URL, path, or runner-supplied text. The wire decoder accepts any
	// lowercase code matching its existing pattern, so older runner images
	// round-trip these codes unchanged.
	CodeSourceUnavailable  = "source_unavailable"
	CodeNetworkBlocked     = "network_blocked"
	CodeModelUnavailable   = "model_unavailable"
	CodeVolumeUnavailable  = "volume_unavailable"
	CodeBillingUnavailable = "billing_unavailable"
)

const (
	// MaxRunDuration bounds one attempt even when the caller passes a longer
	// context.
	MaxRunDuration = 90 * time.Second

	maxSourceBytes   = 128 << 10
	maxMarkdownBytes = 128 << 10

	// Daily brief artifacts stay small enough to deliver and archive safely even
	// after trusted source references are appended.
	maxDailyBriefMarkdownBytes = 64 << 10
	maxSourceReferenceBytes    = 1024

	maxPathBytes     = 1024
	maxStatusBytes   = 128
	maxTopicRunes    = 120
	maxSourcePath    = 1024
	maxRecipient     = 320
	maxErrorMessage  = 512
	maxCSVRows       = 10000
	maxCSVColumns    = 128
	maxCSVHeaderRune = 64
)

var (
	runIDPattern   = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`)
	imageRef       = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,255}$`)
	stepKeyPattern = regexp.MustCompile(`^[a-z][a-z0-9._-]{0,63}$`)
	errorCode      = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)
)

// Spec is the authenticated, host-supplied description of what to act on. It
// never contains user tokens or provider credentials.
type Spec struct {
	Topic      string `json:"topic"`
	SourcePath string `json:"sourcePath"`
	Recipient  string `json:"recipient"`
}

// Start is one attempt. Checkpoint is the last host-acknowledged state, or nil
// for a fresh run.
type Start struct {
	RunID      string          `json:"runId"`
	Skill      string          `json:"skill"`
	Spec       Spec            `json:"spec"`
	Checkpoint json.RawMessage `json:"checkpoint,omitempty"`
}

// ToolFunc relays a typed tool request to the control plane. The host decides
// authorization and execution; the isolated runner never supplies a shell
// command. The returned value must be a JSON object.
type ToolFunc func(ctx context.Context, name, key string, args json.RawMessage) (json.RawMessage, error)

// SaveCheckpoint persists one host-acknowledged step. It is called before the
// ACK is sent to the runner.
type SaveCheckpoint func(ctx context.Context, state json.RawMessage) error

// Container runs one attempt and returns the terminal result object.
type Container interface {
	Run(ctx context.Context, start Start, tool ToolFunc, save SaveCheckpoint) (json.RawMessage, error)
}

// Result is the terminal object handed back to the control plane.
type Result struct {
	Path           string `json:"path"`
	DeliveryStatus string `json:"deliveryStatus"`
}

// Error is a typed engine error. Cause is preserved for errors.Is/As checks
// such as context.Canceled; Code survives a round trip through the runner.
type Error struct {
	Code    string
	Message string
	Cause   error
}

func (e *Error) Error() string {
	if e == nil {
		return ""
	}
	message := strings.TrimSpace(e.Message)
	if message == "" && e.Cause != nil {
		message = e.Cause.Error()
	}
	switch {
	case e.Code == "":
		return message
	case message == "":
		return e.Code
	default:
		return e.Code + ": " + message
	}
}

func (e *Error) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Cause
}

// NewError builds a typed engine error.
func NewError(code, message string) *Error {
	return &Error{Code: code, Message: message}
}

// ErrorCode reports the typed code carried by err, if any.
func ErrorCode(err error) string {
	var typed *Error
	if errors.As(err, &typed) && typed.Code != "" {
		return typed.Code
	}
	switch {
	case errors.Is(err, context.Canceled):
		return CodeCanceled
	case errors.Is(err, context.DeadlineExceeded):
		return CodeTimeout
	default:
		return ""
	}
}

func codeOf(err error) string {
	if code := ErrorCode(err); code != "" && errorCode.MatchString(code) {
		return code
	}
	return CodeRunnerFailed
}

func contextError(err error) error {
	code := CodeCanceled
	message := "cloud agent run canceled"
	if errors.Is(err, context.DeadlineExceeded) {
		code = CodeTimeout
		message = "cloud agent run timed out"
	}
	return &Error{Code: code, Message: message, Cause: err}
}

func validateSpec(skill string, spec Spec) error {
	if utf8.RuneCountInString(spec.Topic) > maxTopicRunes || strings.ContainsFunc(spec.Topic, unicode.IsControl) {
		return NewError(CodeInvalidRequest, "topic is invalid")
	}
	if skill == SkillDailyBrief && strings.TrimSpace(spec.Topic) == "" {
		return NewError(CodeInvalidRequest, "daily-brief requires a topic")
	}
	if len(spec.SourcePath) > maxSourcePath || strings.ContainsFunc(spec.SourcePath, unicode.IsControl) {
		return NewError(CodeInvalidRequest, "source path is invalid")
	}
	if len(spec.Recipient) > maxRecipient || strings.ContainsFunc(spec.Recipient, unicode.IsControl) {
		return NewError(CodeInvalidRequest, "recipient is invalid")
	}
	return nil
}

func validPath(value string) bool {
	return value != "" && len(value) <= maxPathBytes && !strings.ContainsFunc(value, unicode.IsControl)
}

func validStatus(value string) bool {
	return value != "" && len(value) <= maxStatusBytes && !strings.ContainsFunc(value, unicode.IsControl)
}

func safeMessage(value string) string {
	value = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, value)
	value = strings.Join(strings.Fields(value), " ")
	if len(value) > maxErrorMessage {
		runes := []rune(value)
		for i := len(runes); i > 0; i-- {
			if len(string(runes[:i])) <= maxErrorMessage {
				value = string(runes[:i])
				break
			}
		}
	}
	return value
}
