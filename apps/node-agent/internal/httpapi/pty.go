package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"github.com/coder/websocket"
)

type ptyControlMessage struct {
	Type string `json:"type"`
	Cols uint16 `json:"cols,omitempty"`
	Rows uint16 `json:"rows,omitempty"`
}

func (h *Handlers) workloadPTY(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	orgID := r.URL.Query().Get("orgId")
	shell, err := h.manager.OpenShell(id, orgID)
	if err != nil {
		h.writeManagerError(w, r, err)
		return
	}
	defer shell.Close()

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		OriginPatterns: []string{"*"},
	})
	if err != nil {
		return
	}
	defer conn.Close(websocket.StatusNormalClosure, "closed")

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	conn.SetReadLimit(64 << 10)

	go func() {
		buf := make([]byte, 32<<10)
		for {
			n, err := shell.Read(buf)
			if n > 0 {
				writeCtx, writeCancel := context.WithTimeout(ctx, 10*time.Second)
				err := conn.Write(writeCtx, websocket.MessageBinary, buf[:n])
				writeCancel()
				if err != nil {
					cancel()
					return
				}
			}
			if err != nil {
				_ = writeJSONMessage(ctx, conn, map[string]any{"type": "exit"})
				cancel()
				return
			}
		}
	}()

	for {
		msgType, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		switch msgType {
		case websocket.MessageBinary:
			if _, err := shell.Write(data); err != nil {
				return
			}
		case websocket.MessageText:
			var control ptyControlMessage
			if err := json.Unmarshal(data, &control); err != nil {
				continue
			}
			if control.Type == "resize" {
				_ = shell.Resize(control.Cols, control.Rows)
			}
		}
	}
}

func writeJSONMessage(ctx context.Context, conn *websocket.Conn, payload any) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	writeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return conn.Write(writeCtx, websocket.MessageText, raw)
}

var _ = io.EOF
