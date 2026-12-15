package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

const (
	// engineMaxSourceBytes bounds the engine bundle accepted in the first
	// binary frame.
	engineMaxSourceBytes       = 8 << 20
	engineMaxMessageBytes      = 4 << 20
	engineDefaultBudgetSeconds = 300
	engineMaxBudgetSeconds     = 3600
	engineReadBufferBytes      = 32 << 10
	engineWriteTimeout         = 10 * time.Second
)

// engineBudgetSeconds parses the per-run budget header. An absent header keeps
// the default; values outside the control-plane contract are rejected before
// the connection upgrades.
func engineBudgetSeconds(raw string) (int, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return engineDefaultBudgetSeconds, nil
	}
	seconds, err := strconv.Atoi(raw)
	if err != nil || seconds < 1 || seconds > engineMaxBudgetSeconds {
		return 0, fmt.Errorf("X-Deos-Engine-Budget-Seconds must be an integer between 1 and %d", engineMaxBudgetSeconds)
	}
	return seconds, nil
}

// workloadAIEngine streams an engine process inside a running workspace
// container. The first binary frame carries the engine source; later binary
// frames are stdin/stdout. Text frames carry {"type":"exit"} or
// {"type":"error","code":"engine_unavailable"}.
func (h *Handlers) workloadAIEngine(w http.ResponseWriter, r *http.Request) {
	budget, err := engineBudgetSeconds(r.Header.Get("X-Deos-Engine-Budget-Seconds"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "VALIDATION_ERROR", err.Error(), traceIDFrom(r.Context()))
		return
	}

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		OriginPatterns: []string{"*"},
	})
	if err != nil {
		return
	}
	defer conn.Close(websocket.StatusNormalClosure, "closed")
	conn.SetReadLimit(2 * engineMaxSourceBytes)

	ctx, cancel := context.WithTimeout(r.Context(), time.Duration(budget)*time.Second)
	defer cancel()

	msgType, source, err := conn.Read(ctx)
	if err != nil {
		return
	}
	if msgType != websocket.MessageBinary {
		_ = conn.Close(websocket.StatusUnsupportedData, "engine source must be binary")
		return
	}
	if len(source) > engineMaxSourceBytes {
		_ = conn.Close(websocket.StatusMessageTooBig, "engine source too large")
		return
	}
	// After the source frame, stdio frames keep the engine's published 4MB
	// single-message limit. Exceeding it closes the connection.
	conn.SetReadLimit(engineMaxMessageBytes)

	session, err := h.manager.OpenEngine(ctx, r.PathValue("id"), r.URL.Query().Get("orgId"), source)
	if err != nil {
		h.logger.Warn("open AI engine", "workload_id", r.PathValue("id"), "err", err)
		_ = writeJSONMessage(ctx, conn, map[string]any{"type": "error", "code": "engine_unavailable"})
		return
	}
	defer session.Close()
	started := time.Now()
	h.logger.Info("ai engine exec started",
		"workload_id", r.PathValue("id"), "org_id", r.URL.Query().Get("orgId"))

	runCtx, runCancel := context.WithCancel(ctx)
	defer runCancel()

	// stdout is forwarded until the engine exits. An engine that exits without
	// producing any output never reached the host protocol, so it is reported
	// as unavailable rather than as a clean exit.
	var wroteOutput atomic.Bool
	go func() {
		buffer := make([]byte, engineReadBufferBytes)
		for {
			n, readErr := session.Read(buffer)
			if n > 0 {
				wroteOutput.Store(true)
				writeCtx, writeCancel := context.WithTimeout(runCtx, engineWriteTimeout)
				writeErr := conn.Write(writeCtx, websocket.MessageBinary, buffer[:n])
				writeCancel()
				if writeErr != nil {
					runCancel()
					return
				}
			}
			if readErr != nil {
				result := "exit"
				payload := map[string]any{"type": "exit"}
				if !wroteOutput.Load() {
					result = "engine_unavailable"
					payload = map[string]any{"type": "error", "code": "engine_unavailable"}
				}
				h.logger.Info("ai engine exec finished",
					"workload_id", r.PathValue("id"), "org_id", r.URL.Query().Get("orgId"),
					"result", result, "duration_ms", time.Since(started).Milliseconds())
				_ = writeJSONMessage(runCtx, conn, payload)
				runCancel()
				return
			}
		}
	}()

	for {
		msgType, data, err := conn.Read(runCtx)
		if err != nil {
			return
		}
		if msgType != websocket.MessageBinary {
			continue
		}
		if _, err := session.Write(data); err != nil {
			return
		}
	}
}
