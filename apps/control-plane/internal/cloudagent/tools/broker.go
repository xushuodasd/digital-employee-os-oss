// Package tools is the trusted tool broker for 七曜巡星 (Xunxing) cloud agent
// runs. The broker accepts only a frozen, validated Scope from the control
// plane and a bounded tool request from the runner; it never accepts URLs,
// recipients, volume IDs, credentials, or other authority from the runner.
package tools

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/deos/control-plane/internal/briefworker"
	"github.com/deos/control-plane/internal/cloudagent/dialogofficial"
	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/workspace"
)

const (
	// maxContentBytes bounds source, file, and summary content crossing the
	// broker boundary.
	maxContentBytes = 64 << 10
	// maxMarkdownBytes bounds an artifact or message produced by the model.
	maxMarkdownBytes = 64 << 10
	// maxArgsBytes bounds the raw JSON before decoding.
	maxArgsBytes = 256 << 10
	// maxResponseBytes bounds the encoded JSON envelope. Content itself is
	// capped by maxContentBytes; JSON escaping can expand it.
	maxResponseBytes = 512 << 10

	defaultMaxOutputTokens = 1200
	maxOutputTokensLimit   = 4096
	defaultSubjectPrefix   = "七曜巡星 · "
)

// Config wires the broker to trusted, out-of-container capabilities. Only
// CheckLease is required; individual tools report ErrToolUnavailable when their
// dependency was not configured.
type Config struct {
	// CheckLease is the live authorization guard. It must verify that scope still
	// matches a leased run and is called before every tool and again immediately
	// before external side effects.
	CheckLease func(ctx context.Context, scope Scope) error
	// NetworkMode reads the current workspace policy using the validated scope.
	// External tools fail closed if this callback is unavailable.
	NetworkMode func(ctx context.Context, scope Scope) (workspace.NetworkMode, error)

	// SourcesJSON is the operator-controlled DEOS_BRIEF_SOURCES format. The
	// broker parses and validates it with briefworker.ParseSources, so runners
	// can never add or change a feed URL.
	SourcesJSON string
	// PrivateEgress is the administrator's isolated workspace allowlist. The
	// broker applies the workspace's private destination restrictions to it.
	PrivateEgress *nodeagent.NetworkPolicy
	// AllowHTTP mirrors DEOS_BRIEF_ALLOW_HTTP for local fixtures only.
	AllowHTTP bool

	// GatewayURL is the existing AI Gateway origin, such as
	// http://127.0.0.1:8082. No provider credentials live here.
	GatewayURL string
	// GatewayModel is the configured logical model ID.
	GatewayModel string
	// GatewayToken mints or fetches a short-lived, run-scoped gateway capability
	// outside the container.
	GatewayToken func(ctx context.Context, scope Scope) (string, error)
	// OfficialModel uses the trusted official gateway instead of legacy credentials.
	OfficialModel *dialogofficial.Client
	// MaxOutputTokens bounds legacy model output. Defaults to 1200; the
	// official route uses the model catalog's configured maximum.
	MaxOutputTokens int

	// Volumes is the existing node-agent volume surface. The trusted integration
	// resolves scope.VolumeID; it is never accepted from the runner.
	Volumes nodeagent.Volumes

	// Mailer is the existing dailybrief mailer or a narrow fake.
	Mailer Mailer
	// Journal is the durable send-intent journal owned by the control plane.
	Journal Journal
	// Recipient is the only address mail.send may use. scope.Recipient must
	// match it.
	Recipient string
	// MailSubjectPrefix precedes the trusted scope.Topic. Defaults to
	// "七曜巡星 · ".
	MailSubjectPrefix string

	// Logger records tool names and states only; it never receives content or
	// recipients. Defaults to slog.Default().
	Logger *slog.Logger
	// HTTPClient is optional. Redirects are always disabled by the broker.
	HTTPClient *http.Client
}

type Broker struct {
	checkLease      func(ctx context.Context, scope Scope) error
	networkMode     func(ctx context.Context, scope Scope) (workspace.NetworkMode, error)
	sources         []briefworker.Source
	privateFeeds    *privateFeedNetwork
	gatewayURL      string
	gatewayModel    string
	gatewayToken    func(ctx context.Context, scope Scope) (string, error)
	officialModel   *dialogofficial.Client
	maxOutputTokens int
	volumes         nodeagent.Volumes
	mailer          Mailer
	journal         Journal
	recipient       string
	subjectPrefix   string
	logger          *slog.Logger
	client          *http.Client
}

// New validates the trusted configuration. Invalid configuration (including a
// malformed source list, gateway origin, or mail setup) fails closed.
func New(cfg Config) (*Broker, error) {
	if cfg.CheckLease == nil {
		return nil, fmt.Errorf("cloud agent tools require CheckLease")
	}
	b := &Broker{
		checkLease:      cfg.CheckLease,
		networkMode:     cfg.NetworkMode,
		volumes:         cfg.Volumes,
		mailer:          cfg.Mailer,
		journal:         cfg.Journal,
		recipient:       strings.TrimSpace(cfg.Recipient),
		subjectPrefix:   cfg.MailSubjectPrefix,
		logger:          cfg.Logger,
		maxOutputTokens: cfg.MaxOutputTokens,
		officialModel:   cfg.OfficialModel,
	}
	if b.logger == nil {
		b.logger = slog.Default()
	}
	if b.subjectPrefix == "" {
		b.subjectPrefix = defaultSubjectPrefix
	}
	if len([]rune(b.subjectPrefix)) > 80 || strings.IndexFunc(b.subjectPrefix, unicode.IsControl) >= 0 {
		return nil, fmt.Errorf("cloud agent mail subject prefix is invalid")
	}
	if b.maxOutputTokens == 0 {
		b.maxOutputTokens = defaultMaxOutputTokens
	}
	if b.maxOutputTokens < 1 || b.maxOutputTokens > maxOutputTokensLimit {
		return nil, fmt.Errorf("cloud agent MaxOutputTokens must be between 1 and %d", maxOutputTokensLimit)
	}

	if strings.TrimSpace(cfg.SourcesJSON) != "" {
		sources, err := briefworker.ParseSources(cfg.SourcesJSON, cfg.AllowHTTP)
		if err != nil {
			return nil, fmt.Errorf("cloud agent tools: %w", err)
		}
		b.sources = sources
		b.privateFeeds, err = newPrivateFeedNetwork(cfg.PrivateEgress)
		if err != nil {
			return nil, fmt.Errorf("cloud agent tools: %w", err)
		}
	}

	if cfg.GatewayURL != "" || cfg.GatewayModel != "" || cfg.GatewayToken != nil {
		if cfg.OfficialModel != nil {
			return nil, fmt.Errorf("cloud agent model routes are mutually exclusive")
		}
		if cfg.GatewayURL == "" || cfg.GatewayModel == "" || cfg.GatewayToken == nil {
			return nil, fmt.Errorf("cloud agent gateway requires URL, model, and run-scoped token callback")
		}
		origin, err := gatewayOrigin(cfg.GatewayURL)
		if err != nil {
			return nil, err
		}
		if cfg.GatewayModel == "" || len(cfg.GatewayModel) > 160 || strings.IndexFunc(cfg.GatewayModel, unicode.IsControl) >= 0 {
			return nil, fmt.Errorf("cloud agent gateway model ID is invalid")
		}
		b.gatewayURL = origin
		b.gatewayModel = cfg.GatewayModel
		b.gatewayToken = cfg.GatewayToken
	}

	mailWired := cfg.Mailer != nil || cfg.Journal.Acquire != nil || cfg.Journal.Finish != nil
	if mailWired && (cfg.Mailer == nil || !cfg.Journal.configured()) {
		return nil, fmt.Errorf("cloud agent mail requires both a mailer and a delivery journal")
	}
	if b.recipient != "" && !validMailbox(b.recipient) {
		return nil, fmt.Errorf("cloud agent mail recipient is invalid")
	}

	transport := http.RoundTripper(nil)
	if cfg.HTTPClient != nil {
		transport = cfg.HTTPClient.Transport
	}
	if transport == nil {
		cloned := http.DefaultTransport.(*http.Transport).Clone()
		cloned.Proxy = nil
		transport = cloned
	}
	b.client = &http.Client{
		Transport:     transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Timeout:       gatewayTimeout,
	}
	return b, nil
}

func gatewayOrigin(raw string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Hostname() == "" || parsed.User != nil ||
		(parsed.Scheme != "http" && parsed.Scheme != "https") ||
		(parsed.Path != "" && parsed.Path != "/") || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", fmt.Errorf("cloud agent gateway URL must be an http(s) origin")
	}
	return parsed.Scheme + "://" + parsed.Host, nil
}

// Call executes one allowlisted tool for the frozen scope. key is the durable
// step identity; mail.send requires a stable non-empty key and records it in
// the delivery journal. Neither args nor key may widen scope.
func (b *Broker) Call(ctx context.Context, scope Scope, name, key string, args json.RawMessage) (json.RawMessage, error) {
	if err := scope.Validate(); err != nil {
		return nil, err
	}
	if !Allowed(scope.Skill, name) {
		return nil, fmt.Errorf("%w: %s", ErrToolNotAllowed, name)
	}
	if len(args) > maxArgsBytes {
		return nil, fmt.Errorf("%w: request exceeds the size limit", ErrInvalidArgs)
	}
	if err := b.ensureLease(ctx, scope); err != nil {
		return nil, err
	}
	b.logger.Debug("cloud agent tool start", "tool", name, "run_id", scope.RunID)

	var result []byte
	var err error
	switch name {
	case ToolSourcesRead:
		if err = requireNoArgs(args); err == nil {
			result, err = b.sourcesRead(ctx, scope)
		}
	case ToolFilesRead:
		if err = requireNoArgs(args); err == nil {
			result, err = b.filesRead(ctx, scope)
		}
	case ToolModelSummarize:
		var decoded summarizeArgs
		if err = decodeArgs(args, &decoded); err == nil {
			result, err = b.summarize(ctx, scope, key, decoded)
		}
	case ToolFilesWrite:
		var decoded struct {
			Markdown string `json:"markdown"`
		}
		if err = decodeArgs(args, &decoded); err == nil {
			err = validateMarkdown(decoded.Markdown)
			if err == nil {
				result, err = b.filesWrite(ctx, scope, decoded.Markdown)
			}
		}
	case ToolMailSend:
		var decoded struct {
			Markdown string `json:"markdown"`
		}
		if err = decodeArgs(args, &decoded); err == nil {
			err = validateMarkdown(decoded.Markdown)
			if err == nil {
				result, err = b.mailSend(ctx, scope, key, decoded.Markdown)
			}
		}
	}
	if err != nil {
		// Never log args, content, recipient, or dependency error text here.
		b.logger.Warn("cloud agent tool failed", "tool", name, "run_id", scope.RunID)
		return nil, err
	}
	b.logger.Debug("cloud agent tool finish", "tool", name, "run_id", scope.RunID)
	return result, nil
}

func (b *Broker) ensureLease(ctx context.Context, scope Scope) error {
	if err := b.checkLease(ctx, scope); err != nil {
		return fmt.Errorf("run lease is not live: %w", err)
	}
	return nil
}

func requireNoArgs(args json.RawMessage) error {
	trimmed := bytes.TrimSpace(args)
	if len(trimmed) == 0 {
		return nil
	}
	var value map[string]json.RawMessage
	decoder := json.NewDecoder(bytes.NewReader(trimmed))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&value); err != nil || decoder.Decode(new(any)) != io.EOF || value == nil || len(value) != 0 {
		return fmt.Errorf("%w: this tool takes no arguments", ErrInvalidArgs)
	}
	return nil
}

func decodeArgs[T any](args json.RawMessage, out *T) error {
	if len(bytes.TrimSpace(args)) == 0 {
		args = json.RawMessage("{}")
	}
	decoder := json.NewDecoder(bytes.NewReader(args))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(out); err != nil || decoder.Decode(new(any)) != io.EOF {
		return fmt.Errorf("%w: malformed or unknown fields", ErrInvalidArgs)
	}
	return nil
}

func validateMarkdown(markdown string) error {
	if strings.TrimSpace(markdown) == "" || len(markdown) > maxMarkdownBytes ||
		!utf8.ValidString(markdown) || strings.ContainsRune(markdown, '\x00') {
		return fmt.Errorf("%w: markdown", ErrInvalidArgs)
	}
	return nil
}
