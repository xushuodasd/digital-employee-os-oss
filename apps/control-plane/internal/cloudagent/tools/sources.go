package tools

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/deos/control-plane/internal/briefworker"
)

func (b *Broker) sourcesRead(ctx context.Context, scope Scope) ([]byte, error) {
	if len(b.sources) == 0 {
		return nil, fmt.Errorf("%w: news sources", ErrToolUnavailable)
	}
	if err := validateTopic(scope.Topic); err != nil {
		return nil, err
	}
	fetchCtx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	transport := feedTransport{
		broker: b,
		scope:  scope,
		cancel: cancel,
	}
	if b.privateFeeds != nil {
		transport.private = b.privateFeeds.transport()
	}
	content, err := briefworker.FetchDigestWithTransport(fetchCtx, b.sources, scope.Topic, transport)
	if cause := context.Cause(fetchCtx); cause != nil {
		return nil, cause
	}
	if err != nil {
		// The underlying error carries no URLs or feed content.
		return nil, fmt.Errorf("read configured sources: %w", err)
	}
	if len(content) > maxContentBytes {
		return nil, fmt.Errorf("%w: source digest exceeds the size limit", ErrInvalidArgs)
	}
	return marshal(struct {
		Content string `json:"content"`
	}{Content: content})
}

func marshal(value any) ([]byte, error) {
	raw, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	if len(raw) > maxResponseBytes {
		return nil, fmt.Errorf("%w: response exceeds the size limit", ErrInvalidArgs)
	}
	return raw, nil
}
