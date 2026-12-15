package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/mail"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"github.com/deos/control-plane/internal/nodeagent"
	"github.com/deos/control-plane/internal/workspace"
)

// Worker modes. ModeBoth is the original process and keeps the V0 plan/run
// execution path alongside conversational runs. ModeDialog runs only the
// conversational worker so a same-stack deployment does not need a container
// runtime, execution image, or platform JWT secret.
const (
	ModeBoth   = "both"
	ModeDialog = "dialog"
)

const (
	defaultAIGatewayURL = "http://127.0.0.1:8082"
	defaultAgentRuntime = "nerdctl"
	defaultAgentMode    = ModeBoth
	modelRouteLegacy    = "legacy"
	modelRouteOfficial  = "official"
	maxAgentSources     = 8
	maxAgentSourceName  = 80
)

// Source is one permitted RSS/Atom feed. DEOS_CLOUD_AGENT_SOURCES uses the
// same JSON shape as the daily brief sources so operators configure both
// features the same way.
type Source struct {
	Name string `json:"name"`
	URL  string `json:"url"`
}

// SMTPConfig reuses the daily brief delivery settings. It is empty when the
// deployment has not configured delivery.
type SMTPConfig struct {
	Address       string
	From          string
	Username      string
	Password      string
	AllowInsecure bool
}

// Config describes the trusted cloud-agent worker process. In both mode the
// worker claims queued plan runs, starts one short-lived execution container
// per run, and also serves conversational turns. Dialog mode serves only
// conversational turns through the node-agent volume API. The control-plane
// API never receives the container runtime, the owner database connection, or
// the worker's long-lived credentials.
type Config struct {
	// SchedulerDatabaseURL is the table-owner connection used to claim runs
	// across tenants. It bypasses RLS by design and must never be the API role.
	SchedulerDatabaseURL string
	// Mode selects the durable workers this process runs: ModeBoth (default,
	// backward compatible) or ModeDialog.
	Mode string
	// NodeAgentURL is the internal node-agent endpoint used for workspace
	// operations on the same node.
	NodeAgentURL string
	// InternalAPIToken is the legacy shared internal token. GatewayInternalToken
	// and NodeAgentToken are the boundary-specific replacements; both fall back
	// to InternalAPIToken when unset.
	InternalAPIToken     string
	GatewayInternalToken string
	NodeAgentToken       string
	// RequireSplitInternalTokens fails startup unless both boundary tokens are
	// set independently of INTERNAL_API_TOKEN. Enabled by
	// DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS for production deployments.
	RequireSplitInternalTokens bool
	JWTSecret                  string
	AIGatewayURL               string
	ModelID                    string
	ModelRoute                 string
	// AIProxyURL is the OpenAI-compatible endpoint injected into workspace and
	// program containers. Empty disables AI injection in this worker.
	AIProxyURL string
	// AIDefaultModel is the optional default model the proxy advertises.
	AIDefaultModel string
	// WorkspaceAIKeyMasterKey seals workspace AI tokens. It is required when
	// AIProxyURL is set so this worker can decrypt the default token.
	WorkspaceAIKeyMasterKey string
	// DialogModelID optionally pins the official chat model used for
	// conversational turns. Empty discovers the enabled official default
	// through the trusted internal gateway or the managed public account.
	DialogModelID string
	// DialogAccountFile, when set, selects the direct public Qiyao official
	// route for this worker. The file is the managed JSON binding written by
	// the approved desktop PKCE pairing flow on the node's non-workspace state
	// volume. Empty keeps the trusted internal AI_GATEWAY_URL route; there is
	// no fallback between the two.
	DialogAccountFile string
	// RetryScheduledModelOnUnavailable is the explicit operator opt-in for one
	// gateway retry after an explicit upstream HTTP 503 on an approved
	// daily-brief run. The default is off: a relay can return 503 after it has
	// accepted and billed real work, so enabling this requires prior
	// certification that the selected relay rejects before acceptance. It is
	// accepted only with the already-configured both-mode official scheduled
	// model route. CSV, dialog, public, and media invocations never use it.
	RetryScheduledModelOnUnavailable bool
	// PilotEnforced mirrors QIYAO_PILOT_ENFORCE. When true, a conversational
	// turn requires an active 七曜 pilot seat before any paid model call.
	PilotEnforced bool
	// PlansAPIEnabled mirrors the control-plane flag exposing plan/run management.
	PlansAPIEnabled bool
	Image           string
	// Runtime is the container CLI on the node, nerdctl by default. Parsing
	// only checks the value; it does not probe the installed runtime.
	Runtime string
	// Sources are operator-selected feeds available to read-only skills.
	Sources []Source
	// WorkspaceEgress is the deployment allowlist for private RSS destinations.
	WorkspaceEgress *nodeagent.NetworkPolicy
	// AllowHTTP permits plain-HTTP sources for isolated local fixtures only.
	AllowHTTP bool
	SMTP      SMTPConfig
}

// Load reads the worker configuration from the process environment.
func Load() (Config, error) {
	return parseConfig(os.Getenv)
}

// parseConfig is pure so tests can supply an environment lookup without
// touching process state or the container runtime.
func parseConfig(getenv func(string) string) (Config, error) {
	mode := strings.TrimSpace(getenv("DEOS_CLOUD_AGENT_MODE"))
	if mode == "" {
		mode = defaultAgentMode
	}
	if mode != ModeBoth && mode != ModeDialog {
		return Config{}, errors.New("DEOS_CLOUD_AGENT_MODE must be both or dialog")
	}
	modelRoute := envValue(getenv, "DEOS_CLOUD_AGENT_MODEL_ROUTE", modelRouteLegacy)
	if modelRoute != modelRouteLegacy && modelRoute != modelRouteOfficial {
		return Config{}, errors.New("DEOS_CLOUD_AGENT_MODEL_ROUTE must be legacy or official")
	}
	gatewayURL := strings.TrimSpace(getenv("AI_GATEWAY_URL"))
	if gatewayURL == "" {
		// A dialog-only process must be explicitly pointed at the same-stack
		// internal gateway; silently using a loopback default would hide a
		// missing deployment setting until the first paid turn.
		if mode == ModeDialog {
			return Config{}, errors.New("AI_GATEWAY_URL is required in dialog mode")
		}
		if modelRoute == modelRouteOfficial {
			return Config{}, errors.New("AI_GATEWAY_URL is required for the official scheduled model route")
		}
		gatewayURL = defaultAIGatewayURL
	}
	legacyInternalToken := getenv("INTERNAL_API_TOKEN")
	gatewayInternalToken := getenv("GATEWAY_INTERNAL_TOKEN")
	nodeAgentToken := getenv("NODE_AGENT_TOKEN")
	cfg := Config{
		SchedulerDatabaseURL:    envValue(getenv, "SCHEDULER_DATABASE_URL", getenv("MIGRATION_DATABASE_URL")),
		Mode:                    mode,
		NodeAgentURL:            strings.TrimSpace(getenv("NODE_AGENT_URL")),
		InternalAPIToken:        legacyInternalToken,
		GatewayInternalToken:    internalTokenOrFallback(gatewayInternalToken, legacyInternalToken),
		NodeAgentToken:          internalTokenOrFallback(nodeAgentToken, legacyInternalToken),
		JWTSecret:               getenv("JWT_SECRET"),
		AIGatewayURL:            gatewayURL,
		ModelID:                 strings.TrimSpace(getenv("DEOS_CLOUD_AGENT_MODEL_ID")),
		ModelRoute:              modelRoute,
		Image:                   strings.TrimSpace(getenv("DEOS_CLOUD_AGENT_IMAGE")),
		Runtime:                 envValue(getenv, "DEOS_CLOUD_AGENT_RUNTIME", defaultAgentRuntime),
		AIProxyURL:              strings.TrimSpace(getenv("AI_PROXY_URL")),
		AIDefaultModel:          strings.TrimSpace(getenv("AI_DEFAULT_MODEL")),
		WorkspaceAIKeyMasterKey: strings.TrimSpace(getenv("WORKSPACE_AI_KEY_MASTER_KEY")),
	}
	cfg.DialogModelID = strings.TrimSpace(getenv("DEOS_DIALOG_MODEL_ID"))
	rawAccountFile := getenv("DEOS_DIALOG_ACCOUNT_FILE")
	cfg.DialogAccountFile = strings.TrimSpace(rawAccountFile)
	retryScheduledModel, err := envBool(getenv, "DEOS_CLOUD_AGENT_MODEL_RETRY_503_BEFORE_ACCEPTANCE")
	if err != nil {
		return Config{}, err
	}
	cfg.RetryScheduledModelOnUnavailable = retryScheduledModel
	if cfg.PlansAPIEnabled, err = envBool(getenv, "DEOS_CLOUD_AGENT_ENABLED"); err != nil {
		return Config{}, err
	}
	if cfg.RequireSplitInternalTokens, err = envBool(getenv, "DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS"); err != nil {
		return Config{}, err
	}

	if cfg.SchedulerDatabaseURL == "" {
		return Config{}, errors.New("SCHEDULER_DATABASE_URL or MIGRATION_DATABASE_URL is required")
	}
	if cfg.NodeAgentURL == "" {
		return Config{}, errors.New("NODE_AGENT_URL is required")
	}
	if err := validateHTTPURL("NODE_AGENT_URL", cfg.NodeAgentURL); err != nil {
		return Config{}, err
	}
	if cfg.InternalAPIToken == "" && cfg.GatewayInternalToken == "" && cfg.NodeAgentToken == "" {
		return Config{}, errors.New("INTERNAL_API_TOKEN is required")
	}
	for _, token := range []struct {
		name  string
		value string
	}{
		{"INTERNAL_API_TOKEN", cfg.InternalAPIToken},
		{"GATEWAY_INTERNAL_TOKEN", cfg.GatewayInternalToken},
		{"NODE_AGENT_TOKEN", cfg.NodeAgentToken},
	} {
		if token.value == "" {
			continue
		}
		if len(token.value) > 4096 || strings.ContainsFunc(token.value, unicode.IsSpace) {
			return Config{}, fmt.Errorf("%s must be a token without whitespace", token.name)
		}
	}
	if cfg.RequireSplitInternalTokens {
		if err := requireSplitInternalTokens(gatewayInternalToken, nodeAgentToken, legacyInternalToken); err != nil {
			return Config{}, err
		}
	}
	// The legacy plan/run execution adapter mints platform gateway tokens. The
	// dialog-only mode never does, so it must not require the JWT factory.
	if cfg.Mode == ModeBoth && cfg.ModelRoute == modelRouteLegacy && cfg.JWTSecret == "" {
		return Config{}, errors.New("JWT_SECRET is required")
	}
	if err := validateHTTPURL("AI_GATEWAY_URL", cfg.AIGatewayURL); err != nil {
		return Config{}, err
	}
	if cfg.Mode == ModeBoth {
		pattern := modelIDPattern
		if cfg.ModelRoute == modelRouteOfficial {
			pattern = dialogModelIDPattern
		}
		if !pattern.MatchString(cfg.ModelID) {
			return Config{}, errors.New("DEOS_CLOUD_AGENT_MODEL_ID must identify a configured model")
		}
	}
	// The retry is only meaningful for scheduled daily-brief jobs on an already
	// configured official model. Reject every other explicit opt-in instead of
	// silently ignoring an operator's intent.
	if cfg.RetryScheduledModelOnUnavailable &&
		(cfg.Mode != ModeBoth || cfg.ModelRoute != modelRouteOfficial) {
		return Config{}, errors.New("DEOS_CLOUD_AGENT_MODEL_RETRY_503_BEFORE_ACCEPTANCE requires the both-mode official scheduled model route")
	}
	if cfg.DialogModelID != "" && !dialogModelIDPattern.MatchString(cfg.DialogModelID) {
		return Config{}, errors.New("DEOS_DIALOG_MODEL_ID must identify an official chat model")
	}
	// The optional managed public account binding is kept only for the legacy
	// both-mode worker. Same-stack dialog deployments always use the trusted
	// internal official gateway and must not select a public route.
	if cfg.Mode == ModeDialog && rawAccountFile != "" {
		return Config{}, errors.New("DEOS_DIALOG_ACCOUNT_FILE is not supported in dialog mode")
	}
	if rawAccountFile != "" && cfg.DialogAccountFile == "" {
		return Config{}, errors.New("DEOS_DIALOG_ACCOUNT_FILE must name an absolute account file")
	}
	if cfg.DialogAccountFile != "" && (!filepath.IsAbs(cfg.DialogAccountFile) ||
		len(cfg.DialogAccountFile) > 4096 || strings.ContainsAny(cfg.DialogAccountFile, "\x00\r\n")) {
		return Config{}, errors.New("DEOS_DIALOG_ACCOUNT_FILE must name an absolute account file")
	}
	// The legacy plan/run path starts one execution container per run, so only
	// it needs an installed image. Dialog turns use the node's volume API and
	// the trusted internal official gateway, never a local execution image or a
	// public account binding.
	if cfg.Mode == ModeBoth && !imagePattern.MatchString(cfg.Image) {
		return Config{}, errors.New("DEOS_CLOUD_AGENT_IMAGE must identify an installed container image")
	}

	runtime := strings.TrimSpace(cfg.Runtime)
	if len(runtime) > 256 || !runtimePattern.MatchString(runtime) {
		return Config{}, errors.New("DEOS_CLOUD_AGENT_RUNTIME must name an installed runtime command")
	}
	cfg.Runtime = runtime

	// AI injection into workspace and program containers is optional. Enabling
	// it requires the same literal endpoint and sealing key the control plane
	// uses; a partial configuration fails closed instead of silently disabling
	// injection.
	if cfg.AIProxyURL != "" {
		if err := validateWorkerAIProxyURL(cfg.AIProxyURL); err != nil {
			return Config{}, err
		}
		if err := validateWorkerAIKeyMasterKey(cfg.WorkspaceAIKeyMasterKey); err != nil {
			return Config{}, err
		}
	}

	allowHTTP, err := envBool(getenv, "DEOS_CLOUD_AGENT_ALLOW_HTTP")
	if err != nil {
		return Config{}, err
	}
	cfg.AllowHTTP = allowHTTP
	if cfg.PilotEnforced, err = envBool(getenv, "QIYAO_PILOT_ENFORCE"); err != nil {
		return Config{}, err
	}
	if cfg.Sources, err = parseAgentSources(getenv("DEOS_CLOUD_AGENT_SOURCES"), allowHTTP); err != nil {
		return Config{}, err
	}
	if len(cfg.Sources) != 0 {
		cfg.WorkspaceEgress, err = workspace.NetworkPolicyFromConfig(getenv("WORKSPACE_NETWORK_MODE"), getenv("WORKSPACE_EGRESS_ALLOWLIST"))
		if err != nil {
			return Config{}, err
		}
	}
	if cfg.SMTP, err = parseSMTPConfig(getenv); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

var (
	modelIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$`)
	// dialogModelIDPattern mirrors the official gateway client's identity
	// pattern. DEOS_DIALOG_MODEL_ID may also be empty to discover the enabled
	// official default.
	dialogModelIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`)
	imagePattern         = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}$`)
	runtimePattern       = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/\\:-]*$`)
)

func envValue(getenv func(string) string, key, fallback string) string {
	if value := getenv(key); value != "" {
		return value
	}
	return fallback
}

// internalTokenOrFallback returns a boundary-specific internal token when it is
// set, so deployments that only provide INTERNAL_API_TOKEN keep working
// unchanged.
func internalTokenOrFallback(token, fallback string) string {
	if token != "" {
		return token
	}
	return fallback
}

// requireSplitInternalTokens enforces the fail-closed split-token boundary:
// each boundary token must be set independently and differ from the other
// boundary token and from the legacy shared INTERNAL_API_TOKEN. Errors name the
// environment variables only; token values are never included.
func requireSplitInternalTokens(gateway, nodeAgent, legacy string) error {
	if gateway == "" {
		return errors.New("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS requires GATEWAY_INTERNAL_TOKEN to be set")
	}
	if nodeAgent == "" {
		return errors.New("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS requires NODE_AGENT_TOKEN to be set")
	}
	if gateway == nodeAgent {
		return errors.New("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS requires GATEWAY_INTERNAL_TOKEN and NODE_AGENT_TOKEN to differ")
	}
	if gateway == legacy || nodeAgent == legacy {
		return errors.New("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS requires GATEWAY_INTERNAL_TOKEN and NODE_AGENT_TOKEN to differ from INTERNAL_API_TOKEN")
	}
	return nil
}

func envBool(getenv func(string) string, key string) (bool, error) {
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

func validateHTTPURL(name, raw string) error {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil ||
		(parsed.Scheme != "http" && parsed.Scheme != "https") {
		return fmt.Errorf("%s must be an absolute http(s) URL without credentials", name)
	}
	return nil
}

// validateWorkerAIProxyURL mirrors the control-plane AI_PROXY_URL contract:
// http://<IPv4>:<port>/ai/v1 so the program egress rule is an exact /32.
func validateWorkerAIProxyURL(raw string) error {
	const format = "AI_PROXY_URL must be http://<IPv4>:<port>/ai/v1"
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "http" || parsed.User != nil || parsed.RawQuery != "" ||
		parsed.Fragment != "" || parsed.Path != "/ai/v1" {
		return errors.New(format)
	}
	host := parsed.Hostname()
	if ip := net.ParseIP(host); ip == nil || ip.To4() == nil || strings.Contains(host, ":") {
		return errors.New(format + " with a literal IPv4 address")
	}
	port, err := strconv.Atoi(parsed.Port())
	if err != nil || port < 1 || port > 65535 {
		return errors.New(format + " with a valid port")
	}
	return nil
}

func validateWorkerAIKeyMasterKey(raw string) error {
	key, err := base64.StdEncoding.DecodeString(raw)
	if err != nil || len(key) != 32 {
		return errors.New("WORKSPACE_AI_KEY_MASTER_KEY must be base64-encoded 32 bytes")
	}
	return nil
}

// parseAgentSources accepts the daily brief JSON source format. The operator,
// not a plan author, chooses the network destinations.
func parseAgentSources(raw string, allowHTTP bool) ([]Source, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	var sources []Source
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&sources); err != nil || decoder.Decode(new(any)) != io.EOF ||
		len(sources) == 0 || len(sources) > maxAgentSources {
		return nil, fmt.Errorf("DEOS_CLOUD_AGENT_SOURCES must contain 1 to %d named RSS/Atom URLs", maxAgentSources)
	}
	seen := make(map[string]bool, len(sources))
	for i := range sources {
		source := &sources[i]
		source.Name = strings.TrimSpace(source.Name)
		source.URL = strings.TrimSpace(source.URL)
		parsed, err := url.Parse(source.URL)
		if err != nil || parsed.Hostname() == "" || parsed.User != nil ||
			(parsed.Scheme != "http" && parsed.Scheme != "https") ||
			source.Name == "" || len([]rune(source.Name)) > maxAgentSourceName ||
			strings.ContainsFunc(source.Name, unicode.IsControl) ||
			len(source.URL) > 2048 || seen[source.URL] {
			return nil, errors.New("DEOS_CLOUD_AGENT_SOURCES contains an invalid or duplicated source")
		}
		if parsed.Scheme == "http" && !allowHTTP {
			return nil, errors.New("HTTP sources require DEOS_CLOUD_AGENT_ALLOW_HTTP=1 for isolated local fixtures")
		}
		seen[source.URL] = true
	}
	return sources, nil
}

// parseSMTPConfig mirrors the daily brief mailer validation without creating
// a mailer, so configuration remains side-effect free.
func parseSMTPConfig(getenv func(string) string) (SMTPConfig, error) {
	cfg := SMTPConfig{
		Address:       strings.TrimSpace(getenv("DEOS_BRIEF_SMTP_ADDR")),
		From:          strings.TrimSpace(getenv("DEOS_BRIEF_SMTP_FROM")),
		Username:      getenv("DEOS_BRIEF_SMTP_USERNAME"),
		Password:      getenv("DEOS_BRIEF_SMTP_PASSWORD"),
		AllowInsecure: getenv("DEOS_BRIEF_SMTP_ALLOW_INSECURE") == "1",
	}
	if cfg.Address == "" && cfg.From == "" && cfg.Username == "" && cfg.Password == "" {
		return SMTPConfig{}, nil
	}
	host, port, err := net.SplitHostPort(cfg.Address)
	if err != nil || host == "" || port == "" || !validMailbox(cfg.From) ||
		(cfg.Username == "") != (cfg.Password == "") {
		return SMTPConfig{}, errors.New("daily brief SMTP settings require host:port, a sender email, and an optional username/password pair")
	}
	return cfg, nil
}

func validMailbox(value string) bool {
	if len(value) > 254 || strings.ContainsAny(value, "\r\n\x00") {
		return false
	}
	address, err := mail.ParseAddress(value)
	return err == nil && address.Address == value
}
