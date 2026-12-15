package tools

import (
	"context"
	"net/http"

	"github.com/deos/control-plane/internal/workspace"
)

func (b *Broker) ensureExternalNetwork(ctx context.Context, scope Scope) error {
	mode, err := b.externalNetworkMode(ctx, scope)
	if err != nil {
		return err
	}
	// Shared SMTP cannot uphold private workspace destination rules.
	if mode != workspace.NetworkDeployment {
		return ErrNetworkDenied
	}
	return nil
}

func (b *Broker) externalNetworkMode(ctx context.Context, scope Scope) (workspace.NetworkMode, error) {
	if b.networkMode == nil {
		return "", ErrNetworkDenied
	}
	mode, err := b.networkMode(ctx, scope)
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if err != nil || (mode != workspace.NetworkDeployment && mode != workspace.NetworkPrivate) {
		return "", ErrNetworkDenied
	}
	return mode, nil
}

type feedTransport struct {
	broker  *Broker
	scope   Scope
	cancel  context.CancelCauseFunc
	private http.RoundTripper
}

func (t feedTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	ctx := req.Context()
	if err := t.broker.ensureLease(ctx, t.scope); err != nil {
		t.cancel(err)
		return nil, err
	}
	mode, err := t.broker.externalNetworkMode(ctx, t.scope)
	if err != nil {
		t.cancel(err)
		return nil, err
	}
	if mode == workspace.NetworkPrivate {
		if t.private == nil {
			t.cancel(ErrNetworkDenied)
			return nil, ErrNetworkDenied
		}
		return t.private.RoundTrip(req)
	}
	return http.DefaultTransport.RoundTrip(req)
}
