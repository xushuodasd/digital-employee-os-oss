package dialog

import (
	"context"
	"errors"
	"fmt"

	"github.com/deos/control-plane/internal/browserpage"
)

type BrowserCapture func(ctx context.Context, job Job, destination string, verify func(context.Context) error) (browserpage.Snapshot, error)

type browserRequest struct {
	destination string
	attempted   bool
}

func (request *browserRequest) capture(ctx context.Context, cfg RunnerConfig) toolOutcome {
	if request.destination == "" || cfg.BrowsePage == nil {
		return toolOutcome{content: "error: this user turn has no approved browser destination or the browser is unavailable"}
	}
	if request.attempted {
		return toolOutcome{content: "error: this turn already requested its browser snapshot"}
	}
	request.attempted = true
	snapshot, err := cfg.BrowsePage(ctx, request.destination)
	switch {
	case errors.Is(err, ErrLeaseLost) || errors.Is(err, ErrAuthorization) || errors.Is(err, ErrPilotAdmission):
		return toolOutcome{stop: err}
	case errors.Is(err, browserpage.ErrNetworkDenied) || errors.Is(err, browserpage.ErrDestinationDenied):
		return toolOutcome{content: "error: " + err.Error()}
	case err != nil:
		return toolOutcome{content: "error: isolated browser snapshot is unavailable"}
	default:
		return toolOutcome{content: fmt.Sprintf("source: %s\ntitle: %s\n\n%s", snapshot.URL, snapshot.Title, snapshot.Text), ok: true}
	}
}
