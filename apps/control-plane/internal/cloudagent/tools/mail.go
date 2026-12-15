package tools

import (
	"context"
	"fmt"
	"net/mail"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// Mailer is the narrow delivery surface used by mail.send. *dailybrief.Mailer
// satisfies it. The returned status must be "sent", "failed", or "unknown";
// detail must not contain message content or the recipient.
type Mailer interface {
	Send(ctx context.Context, runID, recipient, subject, markdown string) (status, detail string)
}

var stepKeyPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`)

// finishDeliveryTimeout bounds the durable journal write. A variable so tests
// can shorten it; production keeps a few seconds.
var finishDeliveryTimeout = 5 * time.Second

func (b *Broker) mailSend(ctx context.Context, scope Scope, key string, markdown string) ([]byte, error) {
	if b.mailer == nil || !b.journal.configured() || b.recipient == "" {
		return nil, fmt.Errorf("%w: mail delivery", ErrToolUnavailable)
	}
	if !stepKeyPattern.MatchString(key) {
		return nil, fmt.Errorf("%w: step key", ErrInvalidArgs)
	}
	if !validMailbox(scope.Recipient) || !strings.EqualFold(scope.Recipient, b.recipient) {
		return nil, fmt.Errorf("%w: recipient", ErrInvalidScope)
	}
	if err := b.ensureLease(ctx, scope); err != nil {
		return nil, err
	}
	if err := b.ensureExternalNetwork(ctx, scope); err != nil {
		return nil, err
	}

	state, acquired, err := b.journal.Acquire(ctx, scope, key)
	if err != nil {
		return nil, fmt.Errorf("acquire mail delivery intent: %w", err)
	}
	if !acquired {
		switch state {
		case DeliverySent:
			b.logger.Info("cloud agent tool state", "tool", ToolMailSend, "run_id", scope.RunID, "step_key", key, "state", "replayed_sent")
			return mailStatus("sent")
		case DeliveryFailed:
			b.logger.Info("cloud agent tool state", "tool", ToolMailSend, "run_id", scope.RunID, "step_key", key, "state", "replayed_failed")
			return mailStatus("failed")
		case DeliveryUnknown, DeliverySending:
			b.logger.Warn("cloud agent tool state", "tool", ToolMailSend, "run_id", scope.RunID, "step_key", key, "state", "not_retried")
			return nil, ErrDeliveryUnknown
		default:
			// Fail closed: an unrecognized durable state must not trigger a send.
			return nil, fmt.Errorf("%w: unrecognized delivery state", ErrDeliveryUnknown)
		}
	}

	// The journal intent is recorded. Re-check the lease immediately before the
	// irreversible side effect; a lost lease records a terminal failure without
	// sending.
	if err := b.ensureLease(ctx, scope); err != nil {
		b.finishDelivery(ctx, scope, key, DeliveryFailed, "lease lost before send")
		return nil, err
	}
	if err := b.ensureExternalNetwork(ctx, scope); err != nil {
		b.finishDelivery(ctx, scope, key, DeliveryFailed, "workspace network policy blocked send")
		return nil, err
	}

	subject := b.mailSubject(scope)
	b.logger.Info("cloud agent tool state", "tool", ToolMailSend, "run_id", scope.RunID, "step_key", key, "state", string(DeliverySending))
	status, detail := b.mailer.Send(ctx, scope.RunID, scope.Recipient, subject, markdown)

	var final DeliveryState
	switch status {
	case "sent":
		final = DeliverySent
	case "failed":
		final = DeliveryFailed
	default:
		// Anything else, including an explicit "unknown", is unresolved.
		final = DeliveryUnknown
		status = "unknown"
	}
	b.logger.Info("cloud agent tool state", "tool", ToolMailSend, "run_id", scope.RunID, "step_key", key, "state", string(final))
	if err := b.finishDelivery(ctx, scope, key, final, detail); err != nil {
		// The send happened but the outcome is not durable. Treat as unknown so
		// the integrator reconciles instead of retrying the raw send.
		b.logger.Error("cloud agent tool state", "tool", ToolMailSend, "run_id", scope.RunID, "step_key", key, "state", "finish_failed")
		return nil, ErrDeliveryUnknown
	}
	if final == DeliveryUnknown {
		return nil, ErrDeliveryUnknown
	}
	return mailStatus(status)
}

func (b *Broker) finishDelivery(ctx context.Context, scope Scope, key string, state DeliveryState, detail string) error {
	detail = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, detail)
	if utf8.RuneCountInString(detail) > 256 {
		detail = string([]rune(detail)[:256])
	}
	// Persist the outcome even when the runner request was cancelled after the
	// side effect; the intent is already durable and must not stay "sending".
	// The timeout is enforced here as well as on the context so a journal
	// implementation that ignores cancellation cannot pin the run.
	finishCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), finishDeliveryTimeout)
	defer cancel()
	done := make(chan error, 1)
	go func() {
		done <- b.journal.Finish(finishCtx, scope, key, state, strings.TrimSpace(detail))
	}()
	select {
	case err := <-done:
		return err
	case <-finishCtx.Done():
		return fmt.Errorf("finish mail delivery journal: %w", finishCtx.Err())
	}
}

func (b *Broker) mailSubject(scope Scope) string {
	subject := b.subjectPrefix + strings.TrimSpace(scope.Topic)
	runes := []rune(subject)
	if len(runes) > 200 {
		runes = runes[:199]
		subject = string(runes) + "…"
	}
	return subject
}

func mailStatus(status string) ([]byte, error) {
	return marshal(struct {
		Status string `json:"status"`
	}{Status: status})
}

func validMailbox(raw string) bool {
	if raw == "" || len(raw) > 320 || strings.IndexFunc(raw, unicode.IsControl) >= 0 {
		return false
	}
	address, err := mail.ParseAddress(raw)
	return err == nil && address.Name == "" && address.Address == raw
}
