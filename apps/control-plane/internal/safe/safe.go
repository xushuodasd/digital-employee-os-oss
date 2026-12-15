// Package safe runs background work with panic recovery so that a single
// failing task cannot terminate the whole process.
//
// It is intentionally small: HTTP handlers already rely on net/http's own
// recovery and must not be wrapped by these helpers.
package safe

import (
	"log/slog"
	"runtime/debug"
)

const panicMessage = "background task panicked"

// Go starts fn in a new goroutine and recovers any panic raised by fn.
// The panic value and stack are logged with the task name; the panic is not
// re-raised.
func Go(logger *slog.Logger, task string, fn func()) {
	go Run(logger, task, fn)
}

// Run executes fn synchronously and recovers any panic raised by fn.
// The panic value and stack are logged with the task name; the panic is not
// re-raised, so the caller continues.
func Run(logger *slog.Logger, task string, fn func()) {
	defer func() {
		value := recover()
		if value == nil {
			return
		}
		if logger == nil {
			logger = slog.Default()
		}
		logger.Error(panicMessage,
			"task", task,
			"panic", value,
			"stack", string(debug.Stack()),
		)
	}()
	fn()
}
