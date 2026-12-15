package httpapi

import (
	"net/http"
	"time"
)

// largeUploadReadWindow bounds how long a client may take to send a large body.
// It only applies to the handlers that opt in; small requests keep the server
// ReadTimeout, so slowloris protection is unchanged.
const largeUploadReadWindow = 10 * time.Minute

// streamFlush clears the server write deadline for an SSE response and returns
// the flush function. Wrappers that do not expose deadline support keep
// streaming with the global deadline; the failure is intentionally ignored.
func streamFlush(w http.ResponseWriter) func() error {
	controller := http.NewResponseController(w)
	_ = controller.SetWriteDeadline(time.Time{})
	return controller.Flush
}

// extendReadDeadline raises the request read deadline before a handler reads a
// large body. The failure is ignored: the global ReadTimeout remains in force.
func extendReadDeadline(w http.ResponseWriter) {
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(largeUploadReadWindow))
}
