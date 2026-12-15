package config

import (
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

type Config struct {
	HTTPAddr         string
	DatabaseURL      string
	JWTSecret        string
	TokenTTL         time.Duration
	InternalAPIToken string
	// GatewayInternalToken authenticates calls between the control plane (or
	// cloud-agent worker) and ai-gateway. It falls back to InternalAPIToken.
	GatewayInternalToken string
	// NodeAgentToken authenticates calls between the control plane (or
	// cloud-agent worker) and node-agent. It falls back to InternalAPIToken.
	NodeAgentToken string
	// RequireSplitInternalTokens fails Load unless both boundary tokens are set
	// independently of INTERNAL_API_TOKEN. Enabled by
	// DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS for production deployments.
	RequireSplitInternalTokens bool
	MarginAlertPercent         float64
	AIGatewayURL               string
	PortalDownloadURL          string
	// SchedulerDatabaseURL 为员工调度提供跨租户扫描连接（表所有者，绕过 RLS）。
	// 为空时控制面不启动内置调度器，可通过独立部署的调度进程运行。
	SchedulerDatabaseURL string
	SchedulerInterval    time.Duration
	// DesktopWebhookAllowPrivate 允许事件回调指向内网/回环地址，仅用于本地开发与测试。
	DesktopWebhookAllowPrivate bool
	DesktopOffline             time.Duration
	PilotEnforced              bool
	PilotOperatorIDs           []string
	// BillingTopUpMode gates manual wallet top-ups: operators (default, only
	// BillingOperatorIDs), tenant_admins (org billing.write holders), or disabled.
	BillingTopUpMode string
	// BillingOperatorIDs is the allowlist of user IDs allowed to top up wallets
	// when BillingTopUpMode is operators.
	BillingOperatorIDs map[string]struct{}
	// NodeAgentURL 为空时工作区列表报告 runtimeConfigured=false，启停返回 409 WORKSPACE_RUNTIME_UNAVAILABLE 且不写状态。
	NodeAgentURL             string
	WorkspaceImage           string
	WorkspaceTerminalEnabled bool
	WorkspaceNodeID          string
	// WorkspaceWebOrigin 是工作区 Web 入口的独立来源模板，必须包含 {id}。
	// 为空时 /web-sessions 返回 WEB_ENTRY_DISABLED。
	WorkspaceWebOrigin         string
	PersonalProgramFrameOrigin string
	// WorkspaceNetworkMode selects isolated per-workspace networking or the
	// deployment-provided shared network.
	WorkspaceNetworkMode string
	// WorkspaceEgressAllowlist is CIDR[:protocol[:port[-port]]] entries.
	WorkspaceEgressAllowlist string
	// AIEngineMode selects where the per-user AI engine runs: off, worker, or
	// workspace. DEOS_QIYAO_AI_ENGINE_MODE wins; when it is unset the legacy
	// DEOS_QIYAO_AI_ENGINE_ENABLED switch selects worker or off.
	AIEngineMode string
	// WebAccessDisabled 是部署级网页访问总开关，为 true 时所有抓取请求返回 503。
	WebAccessDisabled bool
	// WebFetchAllowHTTP 允许抓取明文 HTTP，仅用于本地联调。
	WebFetchAllowHTTP bool
	// WebFetchAllowedPorts 是目标 URL 允许的端口集合。
	WebFetchAllowedPorts []int
	// WebFetchMaxBytes 是单次响应体的字节上限。
	WebFetchMaxBytes int64
	// WebFetchTimeout 是单次抓取（含连接与读取）超时。
	WebFetchTimeout time.Duration
	// WebFetchConcurrency 是进程内同时进行的抓取数量上限。
	WebFetchConcurrency int
	// WebFetchDailyBytesPerWorkspace 是单工作区每个 UTC 日的抓取字节预算。
	WebFetchDailyBytesPerWorkspace int64
	// WebSaveMaxBytes 是保存到工作区单文件的最终字节上限。
	WebSaveMaxBytes int64
	// WebFetchUserAgent 是抓取请求使用的 User-Agent。
	WebFetchUserAgent string
	// AIProxyAddr 是 /ai/v1 独立监听地址，不复用管理 API 端口；为空时关闭工作区 AI 代理。
	AIProxyAddr string
	// AIProxyURL 是注入工作区的 OpenAI 兼容基地址，必须是
	// http://<IPv4>:<port>/ai/v1 字面量。AIProxyAddr 非空时必填。
	AIProxyURL string
	// AIDefaultModel 是代理在模型目录中标记为默认的可选模型。
	AIDefaultModel string
	// WorkspaceAIKeyMasterKey 是 base64 编码的 32 字节 AES-256 主密钥，
	// 仅在 AIProxyAddr 非空时必填。
	WorkspaceAIKeyMasterKey string
}

func Load() (Config, error) {
	legacyInternalToken := os.Getenv("INTERNAL_API_TOKEN")
	gatewayInternalToken := os.Getenv("GATEWAY_INTERNAL_TOKEN")
	nodeAgentToken := os.Getenv("NODE_AGENT_TOKEN")
	cfg := Config{
		HTTPAddr:             envOr("HTTP_ADDR", ":8081"),
		DatabaseURL:          os.Getenv("DATABASE_URL"),
		JWTSecret:            os.Getenv("JWT_SECRET"),
		TokenTTL:             15 * time.Minute,
		InternalAPIToken:     legacyInternalToken,
		GatewayInternalToken: internalTokenOrFallback(gatewayInternalToken, legacyInternalToken),
		NodeAgentToken:       internalTokenOrFallback(nodeAgentToken, legacyInternalToken),
		MarginAlertPercent:   12,
		AIGatewayURL:         envOr("AI_GATEWAY_URL", "http://127.0.0.1:8082"),
		PortalDownloadURL:    strings.TrimSpace(os.Getenv("DEOS_PORTAL_DESKTOP_DOWNLOAD_URL")),
		SchedulerDatabaseURL: envOr(
			"SCHEDULER_DATABASE_URL", os.Getenv("MIGRATION_DATABASE_URL"),
		),
		SchedulerInterval:          30 * time.Second,
		DesktopOffline:             24 * time.Hour,
		PilotOperatorIDs:           strings.FieldsFunc(os.Getenv("QIYAO_PILOT_OPERATOR_USER_IDS"), func(r rune) bool { return r == ',' || r == ' ' }),
		BillingTopUpMode:           strings.ToLower(strings.TrimSpace(envOr("DEOS_BILLING_TOPUP_MODE", "operators"))),
		NodeAgentURL:               strings.TrimSpace(os.Getenv("NODE_AGENT_URL")),
		WorkspaceImage:             envOr("WORKSPACE_IMAGE", "deos/linux-workspace:local"),
		WorkspaceNodeID:            strings.TrimSpace(os.Getenv("WORKSPACE_NODE_ID")),
		WorkspaceWebOrigin:         strings.TrimSpace(os.Getenv("WORKSPACE_WEB_ORIGIN")),
		PersonalProgramFrameOrigin: strings.TrimSpace(os.Getenv("PERSONAL_PROGRAM_FRAME_ORIGIN")),
		WorkspaceNetworkMode: strings.ToLower(envOr(
			"WORKSPACE_NETWORK_MODE", "isolated",
		)),
		WorkspaceEgressAllowlist:       strings.TrimSpace(os.Getenv("WORKSPACE_EGRESS_ALLOWLIST")),
		WebFetchAllowedPorts:           []int{80, 443},
		WebFetchMaxBytes:               2 << 20,
		WebFetchTimeout:                10 * time.Second,
		WebFetchConcurrency:            4,
		WebFetchDailyBytesPerWorkspace: 50 << 20,
		WebSaveMaxBytes:                20 << 20,
		WebFetchUserAgent:              defaultWebFetchUserAgent,
		AIProxyAddr:                    strings.TrimSpace(os.Getenv("AI_PROXY_ADDR")),
		AIProxyURL:                     strings.TrimSpace(os.Getenv("AI_PROXY_URL")),
		AIDefaultModel:                 strings.TrimSpace(os.Getenv("AI_DEFAULT_MODEL")),
		WorkspaceAIKeyMasterKey:        strings.TrimSpace(os.Getenv("WORKSPACE_AI_KEY_MASTER_KEY")),
	}
	var err error
	if cfg.RequireSplitInternalTokens, err = parseBoolEnv("DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS", false); err != nil {
		return Config{}, err
	}
	if cfg.RequireSplitInternalTokens {
		if err := requireSplitInternalTokens(gatewayInternalToken, nodeAgentToken, legacyInternalToken); err != nil {
			return Config{}, err
		}
	}
	switch cfg.BillingTopUpMode {
	case "operators", "tenant_admins", "disabled":
	default:
		return Config{}, errors.New("DEOS_BILLING_TOPUP_MODE must be operators, tenant_admins, or disabled")
	}
	if cfg.BillingOperatorIDs, err = parseBillingOperatorIDs(os.Getenv("DEOS_BILLING_OPERATOR_IDS")); err != nil {
		return Config{}, err
	}
	if cfg.WebAccessDisabled, err = parseBoolEnv("WEB_ACCESS_DISABLED", false); err != nil {
		return Config{}, err
	}
	if cfg.WebFetchAllowHTTP, err = parseBoolEnv("WEB_FETCH_ALLOW_HTTP", false); err != nil {
		return Config{}, err
	}
	if cfg.WebFetchAllowedPorts, err = parsePortList("WEB_FETCH_ALLOWED_PORTS", cfg.WebFetchAllowedPorts); err != nil {
		return Config{}, err
	}
	if cfg.WebFetchMaxBytes, err = parsePositiveBytes("WEB_FETCH_MAX_BYTES", cfg.WebFetchMaxBytes); err != nil {
		return Config{}, err
	}
	if cfg.WebFetchDailyBytesPerWorkspace, err = parsePositiveBytes("WEB_FETCH_DAILY_BYTES_PER_WORKSPACE", cfg.WebFetchDailyBytesPerWorkspace); err != nil {
		return Config{}, err
	}
	if cfg.WebSaveMaxBytes, err = parsePositiveBytes("WEB_SAVE_MAX_BYTES", cfg.WebSaveMaxBytes); err != nil {
		return Config{}, err
	}
	if cfg.WebFetchTimeout, err = parsePositiveDuration("WEB_FETCH_TIMEOUT", cfg.WebFetchTimeout); err != nil {
		return Config{}, err
	}
	if cfg.WebFetchConcurrency, err = parseConcurrency("WEB_FETCH_CONCURRENCY", cfg.WebFetchConcurrency); err != nil {
		return Config{}, err
	}
	if ua := strings.TrimSpace(os.Getenv("WEB_FETCH_USER_AGENT")); ua != "" {
		cfg.WebFetchUserAgent = ua
	}
	terminalEnabled, err := strconv.ParseBool(envOr("WORKSPACE_TERMINAL_ENABLED", "true"))
	if err != nil {
		return Config{}, errors.New("WORKSPACE_TERMINAL_ENABLED must be a boolean")
	}
	cfg.WorkspaceTerminalEnabled = terminalEnabled
	if raw := os.Getenv("QIYAO_PILOT_ENFORCE"); raw != "" {
		var err error
		cfg.PilotEnforced, err = strconv.ParseBool(raw)
		if err != nil {
			return Config{}, errors.New("QIYAO_PILOT_ENFORCE must be a boolean")
		}
	}
	if cfg.PortalDownloadURL != "" {
		download, err := url.Parse(cfg.PortalDownloadURL)
		if err != nil || download.Scheme != "https" || download.Hostname() == "" || download.User != nil {
			return Config{}, errors.New("DEOS_PORTAL_DESKTOP_DOWNLOAD_URL must be an absolute HTTPS URL without credentials")
		}
	}
	if cfg.WorkspaceWebOrigin != "" {
		scheme, rest, found := strings.Cut(cfg.WorkspaceWebOrigin, "://")
		if !found || (scheme != "http" && scheme != "https") || rest == "" ||
			strings.ContainsAny(rest, "/?#@") || !strings.Contains(rest, "{id}") {
			return Config{}, errors.New("WORKSPACE_WEB_ORIGIN must be an absolute http(s) origin without a path, containing {id}, such as http://ws-{id}.localhost:15375")
		}
	}
	switch cfg.WorkspaceNetworkMode {
	case "isolated", "shared":
	default:
		return Config{}, errors.New("WORKSPACE_NETWORK_MODE must be isolated or shared")
	}
	if cfg.AIEngineMode, err = AIEngineModeFromEnv(); err != nil {
		return Config{}, err
	}
	if raw := os.Getenv("DEOS_DESKTOP_OFFLINE_HOURS"); raw != "" {
		hours, err := strconv.Atoi(raw)
		if err != nil || hours < 0 || hours > 24 {
			return Config{}, errors.New("DEOS_DESKTOP_OFFLINE_HOURS must be an integer between 0 and 24")
		}
		cfg.DesktopOffline = time.Duration(hours) * time.Hour
	}
	if raw := os.Getenv("WEBHOOK_ALLOW_PRIVATE"); raw != "" {
		value, err := strconv.ParseBool(raw)
		if err != nil {
			return Config{}, fmt.Errorf("WEBHOOK_ALLOW_PRIVATE must be a boolean")
		}
		cfg.DesktopWebhookAllowPrivate = value
	}
	if raw := os.Getenv("MARGIN_ALERT_PERCENT"); raw != "" {
		value, err := strconv.ParseFloat(raw, 64)
		if err != nil || value < 0 || value > 100 {
			return Config{}, fmt.Errorf("MARGIN_ALERT_PERCENT must be between 0 and 100")
		}
		cfg.MarginAlertPercent = value
	}
	if raw := os.Getenv("SCHEDULER_INTERVAL"); raw != "" {
		value, err := time.ParseDuration(raw)
		if err != nil || value < 5*time.Second {
			return Config{}, fmt.Errorf("SCHEDULER_INTERVAL must be a duration >= 5s")
		}
		cfg.SchedulerInterval = value
	}
	if cfg.AIProxyAddr != "" {
		if err := validateAIProxyAddr(cfg.AIProxyAddr); err != nil {
			return Config{}, err
		}
		if cfg.AIProxyURL == "" {
			return Config{}, errors.New("AI_PROXY_URL is required when AI_PROXY_ADDR is set")
		}
		if err := validateAIProxyURL(cfg.AIProxyURL); err != nil {
			return Config{}, err
		}
		if cfg.WorkspaceAIKeyMasterKey == "" {
			return Config{}, errors.New("WORKSPACE_AI_KEY_MASTER_KEY is required when AI_PROXY_ADDR is set")
		}
		if err := validateWorkspaceAIKeyMasterKey(cfg.WorkspaceAIKeyMasterKey); err != nil {
			return Config{}, err
		}
	}
	if cfg.DatabaseURL == "" {
		return Config{}, errors.New("DATABASE_URL is required")
	}
	if cfg.JWTSecret == "" {
		return Config{}, errors.New("JWT_SECRET is required")
	}
	return cfg, nil
}

// AIEngineModeFromEnv resolves where the per-user AI engine runs. An explicit
// DEOS_QIYAO_AI_ENGINE_MODE wins after trimming and lowercasing; when it is
// empty the legacy DEOS_QIYAO_AI_ENGINE_ENABLED switch selects worker or off.
//
// Rollout note: a non-boolean legacy value aborts startup. Older builds treated
// an invalid switch as disabled, so upgrade checks must fix or remove the value
// before deploying.
func AIEngineModeFromEnv() (string, error) {
	mode := strings.ToLower(strings.TrimSpace(os.Getenv("DEOS_QIYAO_AI_ENGINE_MODE")))
	if mode != "" {
		switch mode {
		case "off", "worker", "workspace":
			return mode, nil
		default:
			return "", errors.New("DEOS_QIYAO_AI_ENGINE_MODE must be off, worker, or workspace")
		}
	}
	enabled, err := parseBoolEnv("DEOS_QIYAO_AI_ENGINE_ENABLED", false)
	if err != nil {
		return "", err
	}
	if enabled {
		return "worker", nil
	}
	return "off", nil
}

// AIEngineEnabled reports whether the resolved mode registers and runs the
// per-user AI engine. The off mode is disabled; worker and workspace are
// enabled.
func AIEngineEnabled(mode string) bool {
	return mode == "worker" || mode == "workspace"
}

func MigrationDatabaseURL() (string, error) {
	if value := os.Getenv("MIGRATION_DATABASE_URL"); value != "" {
		return value, nil
	}
	if value := os.Getenv("DATABASE_URL"); value != "" {
		return value, nil
	}
	return "", errors.New("MIGRATION_DATABASE_URL or DATABASE_URL is required")
}

func envOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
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

const defaultWebFetchUserAgent = "DeosWebReader/1.0 (+https://deos.local/web-reader)"

// parseBoolEnv 读取布尔环境变量；空值回落默认值，非法值报错并指明变量名。
func parseBoolEnv(key string, fallback bool) (bool, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback, nil
	}
	value, err := strconv.ParseBool(raw)
	if err != nil {
		return false, fmt.Errorf("%s must be a boolean", key)
	}
	return value, nil
}

// parseBillingOperatorIDs parses a comma-separated operator allowlist, trims
// whitespace, ignores empty items, and rejects anything that is not a user UUID.
func parseBillingOperatorIDs(raw string) (map[string]struct{}, error) {
	ids := make(map[string]struct{})
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		parsed, err := uuid.Parse(part)
		if err != nil {
			return nil, errors.New("DEOS_BILLING_OPERATOR_IDS must be a comma-separated list of user UUIDs")
		}
		ids[parsed.String()] = struct{}{}
	}
	return ids, nil
}

// parsePortList 解析逗号分隔的端口列表，去空白、去重，端口须在 1–65535。
func parsePortList(key string, fallback []int) ([]int, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return append([]int(nil), fallback...), nil
	}
	seen := make(map[int]struct{})
	ports := make([]int, 0, len(fallback))
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		port, err := strconv.Atoi(part)
		if err != nil || port < 1 || port > 65535 {
			return nil, fmt.Errorf("%s must be a comma-separated list of ports between 1 and 65535", key)
		}
		if _, ok := seen[port]; ok {
			continue
		}
		seen[port] = struct{}{}
		ports = append(ports, port)
	}
	if len(ports) == 0 {
		return nil, fmt.Errorf("%s must contain at least one port", key)
	}
	return ports, nil
}

// parsePositiveBytes 读取正整数字节数；空值回落默认值。
func parsePositiveBytes(key string, fallback int64) (int64, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback, nil
	}
	value, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || value <= 0 {
		return 0, fmt.Errorf("%s must be a positive integer", key)
	}
	return value, nil
}

// parsePositiveDuration 读取正时长；空值回落默认值。
func parsePositiveDuration(key string, fallback time.Duration) (time.Duration, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback, nil
	}
	value, err := time.ParseDuration(raw)
	if err != nil || value <= 0 {
		return 0, fmt.Errorf("%s must be a positive duration", key)
	}
	return value, nil
}

// parseConcurrency 读取 1–16 的并发数；空值回落默认值。
func parseConcurrency(key string, fallback int) (int, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback, nil
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < 1 || value > 16 {
		return 0, fmt.Errorf("%s must be an integer between 1 and 16", key)
	}
	return value, nil
}

// validateAIProxyAddr 要求 AI 代理监听地址是字面量 IPv4:port，且主机非空。
// 只监听内网地址，因此拒绝未指定地址（0.0.0.0）、组播地址和 IPv6。
func validateAIProxyAddr(raw string) error {
	const format = "AI_PROXY_ADDR must be a literal IPv4:port with a non-empty host"
	host, portText, err := net.SplitHostPort(raw)
	if err != nil || strings.TrimSpace(host) == "" {
		return errors.New(format)
	}
	if !validProxyIPv4(host) {
		return errors.New(format)
	}
	port, err := strconv.Atoi(portText)
	if err != nil || port < 1 || port > 65535 {
		return errors.New(format)
	}
	return nil
}

// validProxyIPv4 reports whether host is a usable unicast IPv4 literal. Names,
// IPv6, 0.0.0.0 and multicast addresses are rejected because the proxy is only
// meant to listen on a concrete internal address.
func validProxyIPv4(host string) bool {
	if host == "" || strings.Contains(host, ":") {
		return false
	}
	ip := net.ParseIP(host)
	if ip == nil || ip.To4() == nil {
		return false
	}
	return !ip.IsUnspecified() && !ip.IsMulticast()
}

// validateAIProxyURL 要求注入工作区的基地址是 http://<IPv4>:<port>/ai/v1 字面量：
// 只接受明文 http、点分十进制 IPv4、合法端口和固定路径，拒绝主机名、https、
// 其他路径、查询串和结尾斜杠。
func validateAIProxyURL(raw string) error {
	const format = "AI_PROXY_URL must be http://<IPv4>:<port>/ai/v1"
	parsed, err := url.Parse(raw)
	if err != nil {
		return errors.New(format)
	}
	if parsed.Scheme != "http" || parsed.User != nil || parsed.RawQuery != "" ||
		parsed.Fragment != "" || parsed.Path != "/ai/v1" {
		return errors.New(format)
	}
	host := parsed.Hostname()
	if !validProxyIPv4(host) {
		return errors.New(format + " with a literal IPv4 address")
	}
	port, err := strconv.Atoi(parsed.Port())
	if err != nil || port < 1 || port > 65535 {
		return errors.New(format + " with a valid port")
	}
	return nil
}

// validateWorkspaceAIKeyMasterKey 要求主密钥是 base64 编码的 32 字节 AES-256 密钥。
func validateWorkspaceAIKeyMasterKey(raw string) error {
	key, err := base64.StdEncoding.DecodeString(raw)
	if err != nil || len(key) != 32 {
		return errors.New("WORKSPACE_AI_KEY_MASTER_KEY must be base64-encoded 32 bytes")
	}
	return nil
}
