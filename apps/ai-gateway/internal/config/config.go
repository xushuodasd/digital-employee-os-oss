package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	KindOpenAI = "openai"
	KindMock   = "mock"

	BillingOff     = "off"
	BillingShadow  = "shadow"
	BillingEnforce = "enforce"
)

// Billing configures the control-plane ledger calls used for reserve/settle
// and release. Shadow mode records what would happen without blocking traffic.
type Billing struct {
	Mode             string `json:"mode"`
	ControlPlaneURL  string `json:"control_plane_url,omitempty"`
	InternalTokenEnv string `json:"internal_token_env,omitempty"`
	TimeoutMS        int    `json:"timeout_ms,omitempty"`

	InternalToken string `json:"-"`
	DisabledCause string `json:"-"`
}

func (b Billing) Timeout() time.Duration {
	if b.TimeoutMS <= 0 {
		return time.Second
	}
	if b.TimeoutMS > 5000 {
		return 5 * time.Second
	}
	return time.Duration(b.TimeoutMS) * time.Millisecond
}

// PromptInjection configures prompt-injection detection for user messages.
// Patterns are literal, case-insensitive phrases; mode is block or monitor.
type PromptInjection struct {
	Enabled  bool     `json:"enabled"`
	Mode     string   `json:"mode,omitempty"`
	Patterns []string `json:"patterns,omitempty"`
}

// Watermark configures provenance marking for model output. Enabled adds a
// watermark field to the response metadata and an X-Deos-Watermark header;
// InjectContent additionally appends the text to the completion.
type Watermark struct {
	Enabled       bool   `json:"enabled"`
	Text          string `json:"text,omitempty"`
	InjectContent bool   `json:"inject_content,omitempty"`
}

// Safety configures input/output content checks. Keywords are matched
// case-insensitively; PII redaction covers phone, ID card and email.
type Safety struct {
	Enabled         bool             `json:"enabled"`
	BlockedKeywords []string         `json:"blocked_keywords,omitempty"`
	PIIRedaction    bool             `json:"pii_redaction,omitempty"`
	PromptInjection *PromptInjection `json:"prompt_injection,omitempty"`
}

// Upstream is one model provider deployment. API keys are resolved from the
// environment at load time and never stored in the config file.
type Upstream struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	BaseURL   string `json:"base_url,omitempty"`
	APIKeyEnv string `json:"api_key_env,omitempty"`
	TimeoutMS int    `json:"timeout_ms,omitempty"`
	LatencyMS int    `json:"latency_ms,omitempty"`

	APIKey        string `json:"-"`
	Enabled       bool   `json:"-"`
	DisabledCause string `json:"-"`
}

func (u Upstream) Timeout() time.Duration {
	if u.TimeoutMS <= 0 {
		return 20 * time.Second
	}
	return time.Duration(u.TimeoutMS) * time.Millisecond
}

// Candidate is a model deployment on one upstream, with its own price so the
// same logical model can be routed across providers with different margins.
// Upstream prices are optional; when both are zero the deployment is treated
// as cost-unknown and excluded from margin reporting.
type Candidate struct {
	Upstream          string `json:"upstream"`
	Model             string `json:"model"`
	InputMicrosPer1K  int64  `json:"input_micros_per_1k"`
	OutputMicrosPer1K int64  `json:"output_micros_per_1k"`

	UpstreamInputMicrosPer1K  int64 `json:"upstream_input_micros_per_1k,omitempty"`
	UpstreamOutputMicrosPer1K int64 `json:"upstream_output_micros_per_1k,omitempty"`
}

type Model struct {
	ID              string      `json:"id"`
	DisplayName     string      `json:"display_name"`
	MaxOutputTokens int         `json:"max_output_tokens,omitempty"`
	Candidates      []Candidate `json:"candidates"`
}

type Retry struct {
	MaxAttemptsPerUpstream int `json:"max_attempts_per_upstream"`
	BackoffMS              int `json:"backoff_ms"`
}

type Config struct {
	Currency       string
	RequestTimeout time.Duration
	Retry          Retry
	Upstreams      []Upstream
	Models         []Model
	Billing        Billing
	Safety         Safety
	Offline        bool
	Watermark      Watermark
	JWTSecret      string

	// InternalAPIToken is retained for compatibility and resolves to the gateway
	// boundary token (GATEWAY_INTERNAL_TOKEN, falling back to
	// INTERNAL_API_TOKEN).
	InternalAPIToken string `json:"-"`
	// GatewayInternalToken is the dedicated control-plane/worker gateway token.
	GatewayInternalToken string `json:"-"`
	// RequireSplitInternalTokens fails parsing unless GATEWAY_INTERNAL_TOKEN is
	// set independently of INTERNAL_API_TOKEN. Enabled by
	// DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS for production deployments.
	RequireSplitInternalTokens bool `json:"-"`
	ModelAdapters              *ModelAdapters
	OfficialModels             *OfficialStore
}

type fileConfig struct {
	Currency         string     `json:"currency"`
	RequestTimeoutMS int        `json:"request_timeout_ms"`
	Retry            Retry      `json:"retry"`
	Upstreams        []Upstream `json:"upstreams"`
	Models           []Model    `json:"models"`
	Billing          Billing    `json:"billing"`
	Safety           Safety     `json:"safety"`
	Offline          bool       `json:"offline"`
	Watermark        *Watermark `json:"watermark"`
}

// Load reads the gateway config file and the environment. AI_GATEWAY_CONFIG
// defaults to config/gateway.json relative to the process working directory.
func Load() (Config, error) {
	path := os.Getenv("AI_GATEWAY_CONFIG")
	if path == "" {
		path = "config/gateway.json"
	}
	raw, err := os.ReadFile(path) // #nosec G703 -- path comes from the operator's AI_GATEWAY_CONFIG setting
	if err != nil {
		return Config{}, fmt.Errorf("read gateway config %q: %w", path, err)
	}
	cfg, err := Parse(raw, os.Getenv)
	if err != nil {
		return Config{}, fmt.Errorf("parse gateway config %q: %w", path, err)
	}
	cfg.JWTSecret = os.Getenv("JWT_SECRET")
	if cfg.JWTSecret == "" {
		return Config{}, errors.New("JWT_SECRET is required")
	}
	if path := strings.TrimSpace(os.Getenv("AI_GATEWAY_MODEL_ADAPTERS_FILE")); path != "" {
		cfg.ModelAdapters, err = OpenModelAdapters(path, cfg.Upstreams)
		if err != nil {
			return Config{}, err
		}
	}
	if path := strings.TrimSpace(os.Getenv("AI_GATEWAY_OFFICIAL_MODELS_FILE")); path != "" && !cfg.Offline {
		vault, err := VaultConfigFromEnv(os.Getenv)
		if err != nil {
			return Config{}, err
		}
		cfg.OfficialModels, err = OpenOfficialStoreWithVault(path, os.Getenv("AI_GATEWAY_OFFICIAL_MODEL_MASTER_KEY"), vault)
		if err != nil {
			return Config{}, err
		}
	}
	return cfg, nil
}

// Parse validates the config and resolves API keys through getenv. Tests use
// it with a fake environment.
func Parse(raw []byte, getenv func(string) string) (Config, error) {
	var file fileConfig
	if err := json.Unmarshal(raw, &file); err != nil {
		return Config{}, fmt.Errorf("decode json: %w", err)
	}

	rawGatewayInternalToken := getenv("GATEWAY_INTERNAL_TOKEN")
	legacyInternalToken := getenv("INTERNAL_API_TOKEN")
	gatewayInternalToken := rawGatewayInternalToken
	if gatewayInternalToken == "" {
		gatewayInternalToken = legacyInternalToken
	}
	cfg := Config{
		Currency:       file.Currency,
		RequestTimeout: time.Duration(file.RequestTimeoutMS) * time.Millisecond,
		Retry:          file.Retry,
		Upstreams:      file.Upstreams,
		Models:         file.Models,
		Billing:        file.Billing,
		Safety:         file.Safety,
		Offline:        file.Offline,

		InternalAPIToken:     gatewayInternalToken,
		GatewayInternalToken: gatewayInternalToken,
	}
	requireSplit, err := envBoolValue(getenv, "DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS")
	if err != nil {
		return Config{}, err
	}
	cfg.RequireSplitInternalTokens = requireSplit
	if requireSplit {
		if err := requireSplitGatewayToken(rawGatewayInternalToken, legacyInternalToken); err != nil {
			return Config{}, err
		}
	}
	if cfg.Currency == "" {
		cfg.Currency = "CNY"
	}
	if cfg.RequestTimeout <= 0 {
		cfg.RequestTimeout = 60 * time.Second
	}
	if cfg.RequestTimeout > 10*time.Minute {
		cfg.RequestTimeout = 10 * time.Minute
	}
	if cfg.Retry.MaxAttemptsPerUpstream <= 0 {
		cfg.Retry.MaxAttemptsPerUpstream = 2
	}
	if cfg.Retry.MaxAttemptsPerUpstream > 5 {
		cfg.Retry.MaxAttemptsPerUpstream = 5
	}
	if cfg.Retry.BackoffMS < 0 {
		cfg.Retry.BackoffMS = 0
	}
	if cfg.Retry.BackoffMS > 5000 {
		cfg.Retry.BackoffMS = 5000
	}

	if len(cfg.Upstreams) == 0 {
		return Config{}, errors.New("at least one upstream is required")
	}
	upstreams := make(map[string]struct{}, len(cfg.Upstreams))
	for i := range cfg.Upstreams {
		u := &cfg.Upstreams[i]
		u.ID = strings.TrimSpace(u.ID)
		if u.ID == "" {
			return Config{}, errors.New("upstream id is required")
		}
		if _, exists := upstreams[u.ID]; exists {
			return Config{}, fmt.Errorf("duplicate upstream id %q", u.ID)
		}
		upstreams[u.ID] = struct{}{}
		switch u.Kind {
		case KindOpenAI:
			u.BaseURL = strings.TrimRight(strings.TrimSpace(u.BaseURL), "/")
			if u.BaseURL == "" {
				return Config{}, fmt.Errorf("upstream %q: base_url is required", u.ID)
			}
			if u.APIKeyEnv == "" {
				return Config{}, fmt.Errorf("upstream %q: api_key_env is required", u.ID)
			}
			u.APIKey = getenv(u.APIKeyEnv)
			u.Enabled = u.APIKey != ""
			if !u.Enabled {
				u.DisabledCause = "environment variable " + u.APIKeyEnv + " is empty"
			}
		case KindMock:
			u.Enabled = true
		default:
			return Config{}, fmt.Errorf("upstream %q: unsupported kind %q", u.ID, u.Kind)
		}
		if cfg.Offline && u.Kind == KindOpenAI && !isLocalBaseURL(u.BaseURL) {
			return Config{}, fmt.Errorf(
				"offline mode requires upstream %q base_url to be localhost or a private IP address", u.ID)
		}
	}

	if len(cfg.Models) == 0 {
		return Config{}, errors.New("at least one model is required")
	}
	models := make(map[string]struct{}, len(cfg.Models))
	for i := range cfg.Models {
		m := &cfg.Models[i]
		m.ID = strings.TrimSpace(m.ID)
		if m.ID == "" {
			return Config{}, errors.New("model id is required")
		}
		if _, exists := models[m.ID]; exists {
			return Config{}, fmt.Errorf("duplicate model id %q", m.ID)
		}
		models[m.ID] = struct{}{}
		if m.DisplayName == "" {
			m.DisplayName = m.ID
		}
		if m.MaxOutputTokens < 0 {
			return Config{}, fmt.Errorf("model %q: max_output_tokens must be >= 0", m.ID)
		}
		if len(m.Candidates) == 0 {
			return Config{}, fmt.Errorf("model %q: at least one candidate is required", m.ID)
		}
		for _, c := range m.Candidates {
			if _, ok := upstreams[c.Upstream]; !ok {
				return Config{}, fmt.Errorf("model %q: unknown upstream %q", m.ID, c.Upstream)
			}
			if strings.TrimSpace(c.Model) == "" {
				return Config{}, fmt.Errorf("model %q: candidate model is required", m.ID)
			}
			if c.InputMicrosPer1K < 0 || c.OutputMicrosPer1K < 0 {
				return Config{}, fmt.Errorf("model %q: price must be >= 0", m.ID)
			}
			if c.UpstreamInputMicrosPer1K < 0 || c.UpstreamOutputMicrosPer1K < 0 {
				return Config{}, fmt.Errorf("model %q: upstream price must be >= 0", m.ID)
			}
		}
	}

	billing := &cfg.Billing
	if billing.Mode == "" {
		billing.Mode = BillingOff
	}
	switch billing.Mode {
	case BillingOff:
		billing.InternalToken = ""
	case BillingShadow, BillingEnforce:
		billing.ControlPlaneURL = strings.TrimRight(strings.TrimSpace(billing.ControlPlaneURL), "/")
		if billing.ControlPlaneURL == "" {
			return Config{}, fmt.Errorf("billing.control_plane_url is required when mode is %q", billing.Mode)
		}
		if cfg.Offline && !isLocalBaseURL(billing.ControlPlaneURL) {
			return Config{}, errors.New("offline mode requires billing.control_plane_url to be localhost or a private IP address")
		}
		if billing.InternalTokenEnv == "" {
			billing.InternalTokenEnv = "INTERNAL_API_TOKEN"
		}
		// The control-plane billing endpoints are part of the gateway trust
		// boundary. When the legacy shared variable is requested, prefer the
		// dedicated gateway token so a split deployment authenticates both
		// directions with it; an explicit custom variable is honored as-is.
		if billing.InternalTokenEnv == "INTERNAL_API_TOKEN" {
			billing.InternalToken = cfg.GatewayInternalToken
		} else {
			billing.InternalToken = getenv(billing.InternalTokenEnv)
		}
		if billing.InternalToken == "" {
			if billing.Mode == BillingEnforce {
				return Config{}, fmt.Errorf("billing.mode is enforce but %s is empty", billing.InternalTokenEnv)
			}
			billing.DisabledCause = "environment variable " + billing.InternalTokenEnv + " is empty"
			billing.Mode = BillingOff
		}
	default:
		return Config{}, fmt.Errorf("billing.mode %q is not supported", billing.Mode)
	}

	if cfg.Safety.PromptInjection != nil && cfg.Safety.PromptInjection.Enabled {
		mode := strings.ToLower(strings.TrimSpace(cfg.Safety.PromptInjection.Mode))
		if mode == "" {
			mode = "block"
		}
		if mode != "block" && mode != "monitor" {
			return Config{}, errors.New("safety.prompt_injection.mode must be block or monitor")
		}
		patterns := make([]string, 0, len(cfg.Safety.PromptInjection.Patterns))
		seen := make(map[string]struct{}, len(cfg.Safety.PromptInjection.Patterns))
		for _, pattern := range cfg.Safety.PromptInjection.Patterns {
			pattern = strings.TrimSpace(pattern)
			if pattern == "" {
				continue
			}
			if len([]rune(pattern)) > 200 {
				return Config{}, errors.New("safety.prompt_injection.patterns entries must be at most 200 characters")
			}
			key := strings.ToLower(pattern)
			if _, exists := seen[key]; exists {
				continue
			}
			seen[key] = struct{}{}
			patterns = append(patterns, pattern)
		}
		if len(patterns) == 0 {
			return Config{}, errors.New("safety.prompt_injection.enabled requires at least one pattern")
		}
		if len(patterns) > 100 {
			return Config{}, errors.New("safety.prompt_injection supports at most 100 patterns")
		}
		cfg.Safety.PromptInjection.Mode = mode
		cfg.Safety.PromptInjection.Patterns = patterns
		cfg.Safety.Enabled = true
	}

	if cfg.Safety.Enabled {
		keywords := make([]string, 0, len(cfg.Safety.BlockedKeywords))
		for _, keyword := range cfg.Safety.BlockedKeywords {
			keyword = strings.TrimSpace(keyword)
			if keyword == "" {
				continue
			}
			if len([]rune(keyword)) > 64 {
				return Config{}, errors.New("safety.blocked_keywords entries must be at most 64 characters")
			}
			keywords = append(keywords, keyword)
		}
		if len(keywords) > 50 {
			return Config{}, errors.New("safety.blocked_keywords supports at most 50 entries")
		}
		if len(keywords) == 0 && !cfg.Safety.PIIRedaction &&
			(cfg.Safety.PromptInjection == nil || !cfg.Safety.PromptInjection.Enabled) {
			return Config{}, errors.New("safety.enabled requires blocked_keywords, pii_redaction or prompt_injection")
		}
		cfg.Safety.BlockedKeywords = keywords
	} else {
		cfg.Safety.BlockedKeywords = nil
	}

	if file.Watermark != nil {
		watermark := *file.Watermark
		watermark.Text = strings.TrimSpace(watermark.Text)
		if watermark.Enabled {
			if watermark.Text == "" {
				return Config{}, errors.New("watermark.text is required when watermark is enabled")
			}
			if len([]rune(watermark.Text)) > 64 {
				return Config{}, errors.New("watermark.text must be at most 64 characters")
			}
		} else {
			watermark.InjectContent = false
		}
		cfg.Watermark = watermark
	}

	return cfg, nil
}

// envBoolValue reads a boolean environment value through getenv; an unset
// value is false and an invalid value names the variable but never its content.
func envBoolValue(getenv func(string) string, key string) (bool, error) {
	raw := strings.TrimSpace(getenv(key))
	if raw == "" {
		return false, nil
	}
	value, err := strconv.ParseBool(raw)
	if err != nil {
		return false, fmt.Errorf("%s must be a boolean", key)
	}
	return value, nil
}

// requireSplitGatewayToken enforces the fail-closed gateway boundary:
// GATEWAY_INTERNAL_TOKEN must be set independently of INTERNAL_API_TOKEN.
// Errors name the variables only; token values are never included.
func requireSplitGatewayToken(gateway, legacy string) error {
	if gateway == "" {
		return errors.New("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS requires GATEWAY_INTERNAL_TOKEN to be set")
	}
	if gateway == legacy {
		return errors.New("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS requires GATEWAY_INTERNAL_TOKEN to differ from INTERNAL_API_TOKEN")
	}
	return nil
}

// isLocalBaseURL reports whether raw points at localhost or a private IP
// literal. Hostnames are intentionally not resolved: offline deployments must
// not depend on DNS or reach a public endpoint.
func isLocalBaseURL(raw string) bool {
	parsed, err := url.Parse(raw)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return false
	}
	host := parsed.Hostname()
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return false
	}
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast()
}
