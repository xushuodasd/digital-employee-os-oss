package gateway

import (
	"fmt"
	"net/http"
	"strings"
)

// Error is a platform error envelope: stable code plus an HTTP status.
type Error struct {
	Status  int
	Code    string
	Message string
	Details map[string]any
	// RetryBeforeDispatch is the advised delay in seconds before resubmitting
	// the same invocation. It is set only when no upstream call or hold began.
	RetryBeforeDispatch int
}

func (e *Error) Error() string {
	return e.Code + ": " + e.Message
}

func newError(status int, code, message string) *Error {
	return &Error{Status: status, Code: code, Message: message}
}

func officialCapacityError() *Error {
	err := newError(http.StatusTooManyRequests, "upstream_rate_limited", "no official model route has available capacity")
	err.RetryBeforeDispatch = 1
	return err
}

// Upstream error kinds, used for retry and fallback decisions.
const (
	kindAuth         = "auth"
	kindRateLimit    = "rate_limit"
	kindTimeout      = "timeout"
	kindServer       = "server"
	kindNetwork      = "network"
	kindBadResponse  = "bad_response"
	kindInvalidUsage = "invalid_upstream_usage"
	kindCanceled     = "canceled"
)

// UpstreamError carries provider-specific failure details. Retryable errors
// may be retried on the same upstream before falling back.
type UpstreamError struct {
	Kind      string
	Status    int
	Message   string
	Retryable bool
	Err       error
}

func (e *UpstreamError) Error() string {
	if e.Err != nil {
		return fmt.Sprintf("%s upstream error: %v", e.Kind, e.Err)
	}
	return fmt.Sprintf("%s upstream error: %s", e.Kind, e.Message)
}

func (e *UpstreamError) Unwrap() error {
	return e.Err
}

func truncate(text string, limit int) string {
	text = strings.TrimSpace(text)
	if len(text) <= limit {
		return text
	}
	return text[:limit] + "…"
}
