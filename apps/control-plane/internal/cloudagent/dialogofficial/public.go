package dialogofficial

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
	"unicode"
)

const (
	desktopClientID  = "qiyao-desktop"
	refreshGrantType = "refresh_token"
	// maxAccountBytes bounds the managed binding file. A rotated pair is a few
	// kilobytes at most; anything larger is not a binding written by the
	// approved desktop PKCE flow.
	maxAccountBytes = 64 << 10
	// maxAccessTokenBytes bounds the desktop JWT, which can carry a large
	// permission set, without allowing an unbounded Authorization header.
	maxAccessTokenBytes = 16 << 10
)

// accountBinding is the exact managed account file written by the approved
// desktop PKCE pairing flow. It binds one local worker owner to one Qiyao
// remote identity and carries the rotating desktop credential pair.
type accountBinding struct {
	Origin       string    `json:"origin"`
	LocalOrgID   string    `json:"localOrgId"`
	LocalOwnerID string    `json:"localOwnerId"`
	RemoteOrgID  string    `json:"remoteOrgId"`
	RemoteUserID string    `json:"remoteUserId"`
	AccessToken  string    `json:"accessToken"`
	RefreshToken string    `json:"refreshToken"`
	ExpiresAt    time.Time `json:"expiresAt"`
}

// String keeps an accidental log of the binding from exposing credentials or
// identity. JSON encoding for the managed file is unaffected.
func (accountBinding) String() string {
	return "dialogofficial.accountBinding"
}

// tokenResponse is the subset of the control plane's desktop token response
// that the worker needs to rotate and verify the pair.
type tokenResponse struct {
	Token        string    `json:"token"`
	ExpiresAt    time.Time `json:"expiresAt"`
	RefreshToken string    `json:"refreshToken"`
	User         struct {
		ID    string `json:"id"`
		OrgID string `json:"orgId"`
	} `json:"user"`
}

// PublicClient invokes the public Qiyao official model route using a managed
// desktop account binding instead of the trusted internal gateway. It is safe
// for concurrent use.
//
// It shares the catalog selection, non-streaming invocation, idempotency,
// timeout, and sanitized error contract with Client. Every call is scoped to
// the binding's local organization and owner, so a worker that claims another
// local tenant fails closed before any fetch or send.
type PublicClient struct {
	accountFile     string
	localOrgID      string
	localOwnerID    string
	remoteOrgID     string
	remoteUserID    string
	origin          *url.URL
	configuredModel string
	http            *http.Client
	logger          *slog.Logger
	now             func() time.Time

	mu           sync.Mutex
	accessToken  string
	refreshToken string
	expiresAt    time.Time
}

// NewPublic loads the managed account binding and builds a client for the
// public Qiyao official route. It never falls back to the trusted internal
// gateway, and it performs no network request; the first paid turn is only
// attempted after the binding has been validated.
func NewPublic(accountFile, configuredModel string, logger *slog.Logger) (*PublicClient, error) {
	return newPublic(accountFile, configuredModel, logger, nil, time.Now)
}

// newPublic is the testable constructor. A nil httpClient uses the shared
// bounded default transport; tests inject a TLS-aware client.
func newPublic(
	accountFile, configuredModel string, logger *slog.Logger, httpClient *http.Client, now func() time.Time,
) (*PublicClient, error) {
	path := strings.TrimSpace(accountFile)
	if path == "" {
		return nil, newError(CodeInvalidConfig, "the official account file is required")
	}
	if !filepath.IsAbs(path) {
		return nil, newError(CodeInvalidConfig, "the official account file must be absolute")
	}
	configuredModel = strings.TrimSpace(configuredModel)
	if configuredModel != "" && !identityPattern.MatchString(configuredModel) {
		return nil, newError(CodeInvalidConfig, "the configured dialog model identifier is invalid")
	}
	binding, origin, err := readAccountBinding(path)
	if err != nil {
		return nil, err
	}
	if logger == nil {
		logger = slog.Default()
	}
	if now == nil {
		now = time.Now
	}
	if httpClient == nil {
		var transport http.RoundTripper = http.DefaultTransport
		if base, ok := http.DefaultTransport.(*http.Transport); ok {
			transport = base.Clone()
		}
		httpClient = &http.Client{Transport: transport}
	}
	client := &http.Client{
		Transport:     httpClient.Transport,
		Jar:           httpClient.Jar,
		Timeout:       httpClient.Timeout,
		CheckRedirect: denyRedirect,
	}
	if client.Timeout == 0 {
		client.Timeout = requestTimeout
	}
	return &PublicClient{
		accountFile:     path,
		localOrgID:      binding.LocalOrgID,
		localOwnerID:    binding.LocalOwnerID,
		remoteOrgID:     binding.RemoteOrgID,
		remoteUserID:    binding.RemoteUserID,
		origin:          origin,
		configuredModel: configuredModel,
		http:            client,
		logger:          logger,
		now:             now,
		accessToken:     binding.AccessToken,
		refreshToken:    binding.RefreshToken,
		expiresAt:       binding.ExpiresAt,
	}, nil
}

// String keeps an accidental log of the client from exposing the account file,
// rotating credentials, or remote identity.
func (c *PublicClient) String() string {
	return "dialogofficial.PublicClient"
}

// GoString extends the redaction to fmt's Go-syntax (%#v) form.
func (c *PublicClient) GoString() string {
	return "dialogofficial.PublicClient"
}

// ForRun creates the model selector and completion function for one run
// using the managed public Qiyao account.
func (c *PublicClient) ForRun(orgID, ownerID, runID string) RunCompletion {
	var model runModel
	return func(ctx context.Context, step int, messages []Message) (string, error) {
		return c.complete(ctx, orgID, ownerID, runID, step, messages, &model)
	}
}

// Complete performs a standalone turn. Multi-turn callers use ForRun.
func (c *PublicClient) Complete(
	ctx context.Context, orgID, ownerID, runID string, step int, messages []Message,
) (string, error) {
	return c.ForRun(orgID, ownerID, runID)(ctx, step, messages)
}

func (c *PublicClient) complete(
	ctx context.Context, orgID, ownerID, runID string, step int, messages []Message, selected *runModel,
) (string, error) {
	if c == nil {
		return "", newError(CodeInvalidConfig, "the official dialog client is not configured")
	}
	if ctx == nil {
		return "", newError(CodeInvalidInput, "a context is required")
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if err := validateInput(orgID, ownerID, runID, step, messages); err != nil {
		return "", err
	}
	catalog, err := c.discover(ctx, orgID, ownerID, "")
	if err != nil {
		return "", err
	}
	model, maxTokens, err := selected.selectFrom(catalog, c.configuredModel)
	if err != nil {
		return "", err
	}
	return c.invoke(ctx, model, maxTokens, idempotencyKey(orgID, ownerID, runID, step), messages)
}

func (c *PublicClient) discover(ctx context.Context, orgID, ownerID, _ string) ([]catalogModel, error) {
	// The binding is scoped to one local owner. A worker must never spend the
	// bound Qiyao quota on another local tenant, so reject before any request.
	if orgID != c.localOrgID || ownerID != c.localOwnerID {
		return nil, newError(CodeInvalidConfig, "the official account binding is scoped to a different local owner")
	}
	resp, err := c.authorized(ctx, func(token string) (*http.Request, error) {
		return c.newRequest(ctx, http.MethodGet, "models", nil, token, "")
	})
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	return decodeCatalogResponse(resp)
}

func (c *PublicClient) invoke(
	ctx context.Context, model string, maxTokens int, key string, messages []Message,
) (string, error) {
	body, err := json.Marshal(invocationRequest{
		Model:      model,
		Capability: "chat",
		Stream:     false,
		Input: invocationInput{
			Messages:  messages,
			MaxTokens: maxTokens,
		},
	})
	if err != nil {
		return "", newError(CodeInvalidInput, "could not encode the dialog request")
	}
	resp, err := c.authorized(ctx, func(token string) (*http.Request, error) {
		return c.newRequest(ctx, http.MethodPost, "model-invocations", body, token, key)
	})
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	result, err := decodeChatResponse(resp, true)
	if err != nil {
		return "", err
	}
	c.logSettlement(model, result.modelAttribution)
	content, _ := result.content()
	return content, nil
}

func (c *PublicClient) invokeToolTurn(ctx context.Context, orgID, ownerID, model, key, _ string, input toolInvocationInput) (ToolTurn, error) {
	body, err := encodeToolRequest(model, input)
	if err != nil {
		return ToolTurn{}, err
	}
	resp, err := c.authorized(ctx, func(token string) (*http.Request, error) {
		return c.newRequest(ctx, http.MethodPost, "model-invocations", body, token, key)
	})
	if err != nil {
		return ToolTurn{}, err
	}
	defer resp.Body.Close()
	return decodeToolTurn(resp, model, c.logSettlement)
}

// authorized attaches the current desktop access token, and refreshes it once
// if the official route rejects it with 401. The request is rebuilt from the
// captured body, so a retried paid invocation reuses the same Idempotency-Key.
func (c *PublicClient) authorized(
	ctx context.Context, build func(token string) (*http.Request, error),
) (*http.Response, error) {
	token, err := c.currentAccessToken(ctx)
	if err != nil {
		return nil, err
	}
	req, err := build(token)
	if err != nil {
		return nil, err
	}
	resp, err := doRequest(c.http, req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusUnauthorized {
		return resp, nil
	}
	discardResponse(resp)
	token, err = c.refreshAccess(ctx, token)
	if err != nil {
		return nil, err
	}
	req, err = build(token)
	if err != nil {
		return nil, err
	}
	return doRequest(c.http, req)
}

// currentAccessToken returns the cached token while it is unexpired. Refresh
// happens only after expiration or after an explicit 401.
func (c *PublicClient) currentAccessToken(ctx context.Context) (string, error) {
	c.mu.Lock()
	if c.now().Before(c.expiresAt) {
		token := c.accessToken
		c.mu.Unlock()
		return token, nil
	}
	c.mu.Unlock()
	return c.refreshAccess(ctx, "")
}

// refreshAccess serializes rotation across concurrent turns. stale is the
// access token that produced a 401, or empty when the cached token expired.
// If another call already rotated the pair, the winner's token is returned.
func (c *PublicClient) refreshAccess(ctx context.Context, stale string) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.accessToken != stale && (stale != "" || c.now().Before(c.expiresAt)) {
		return c.accessToken, nil
	}
	return c.requestRefresh(ctx)
}

// requestRefresh performs the rotating refresh_token grant and durably persists
// the new pair before it is used. The caller must hold c.mu.
func (c *PublicClient) requestRefresh(ctx context.Context) (string, error) {
	body, err := json.Marshal(struct {
		ClientID     string `json:"client_id"`
		GrantType    string `json:"grant_type"`
		RefreshToken string `json:"refresh_token"`
	}{
		ClientID:     desktopClientID,
		GrantType:    refreshGrantType,
		RefreshToken: c.refreshToken,
	})
	if err != nil {
		return "", newError(CodeInvalidConfig, "could not encode the official account refresh")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		c.origin.JoinPath("v1", "auth", "desktop", "token").String(), bytes.NewReader(body))
	if err != nil {
		return "", newError(CodeUnavailable, "could not create the official account refresh request")
	}
	// The token endpoint is public: no bearer, tenant, subject, or internal
	// credential may be attached to the refresh grant.
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Content-Type", "application/json")
	resp, err := doRequest(c.http, req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", refreshStatusError(resp)
	}
	if err := requireJSONResponse(resp); err != nil {
		return "", err
	}
	var token tokenResponse
	if err := decodeJSON(resp.Body, maxResponseBytes, &token); err != nil {
		if failure := readFailure(err); failure != nil {
			return "", failure
		}
		return "", newError(CodeInvalidResponse, "the official account refresh response is invalid")
	}
	if !validRefreshToken(token.RefreshToken) || token.ExpiresAt.IsZero() {
		return "", newError(CodeInvalidResponse, "the official account refresh response is invalid")
	}
	if !validAccessToken(token.Token) {
		return "", newError(CodeInvalidResponse, "the official account refresh response is invalid")
	}
	if !token.ExpiresAt.After(c.now()) {
		return "", newError(CodeInvalidResponse, "the official account refresh response is already expired")
	}
	subject, org, ok := accessTokenIdentity(token.Token)
	if !ok || subject != c.remoteUserID || org != c.remoteOrgID ||
		token.User.ID != c.remoteUserID || token.User.OrgID != c.remoteOrgID {
		return "", newError(CodeForbidden, "the official account refresh response belongs to a different remote identity")
	}
	next := accountBinding{
		Origin:       c.origin.String(),
		LocalOrgID:   c.localOrgID,
		LocalOwnerID: c.localOwnerID,
		RemoteOrgID:  c.remoteOrgID,
		RemoteUserID: c.remoteUserID,
		AccessToken:  token.Token,
		RefreshToken: token.RefreshToken,
		ExpiresAt:    token.ExpiresAt,
	}
	if err := writeAccountBinding(c.accountFile, next); err != nil {
		return "", newError(CodeInvalidConfig, "the official account credentials could not be persisted")
	}
	c.accessToken = next.AccessToken
	c.refreshToken = next.RefreshToken
	c.expiresAt = next.ExpiresAt
	return c.accessToken, nil
}

func (c *PublicClient) newRequest(
	ctx context.Context, method, resource string, body []byte, token, idempotency string,
) (*http.Request, error) {
	u := c.origin.JoinPath("v1", "orgs", c.remoteOrgID, "qiyao", resource)
	req, err := http.NewRequestWithContext(ctx, method, u.String(), bytes.NewReader(body))
	if err != nil {
		return nil, newError(CodeUnavailable, "could not create the official model request")
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/json")
	if len(body) > 0 {
		req.Header.Set("Content-Type", "application/json")
	}
	if idempotency != "" {
		req.Header.Set("Idempotency-Key", idempotency)
	}
	return req, nil
}

// logSettlement records only the official model id, token usage, and settled
// points. Message content, credentials, and upstream detail are never logged.
func (c *PublicClient) logSettlement(selected string, result modelAttribution) {
	attrs := []any{
		"model", selected,
		"prompt_tokens", result.Usage.PromptTokens,
		"completion_tokens", result.Usage.CompletionTokens,
		"total_tokens", result.Usage.TotalTokens,
	}
	if result.Model != "" && identityPattern.MatchString(result.Model) && result.Model != selected {
		attrs = append(attrs, "response_model", result.Model)
	}
	if result.Deos != nil {
		attrs = append(attrs, "points_micros", result.Deos.PointsMicros, "points_settled", true)
	} else {
		attrs = append(attrs, "points_settled", false)
	}
	c.logger.Info("official dialog invocation settled", attrs...)
}

func refreshStatusError(resp *http.Response) *Error {
	var failure *Error
	switch {
	case resp.StatusCode == http.StatusRequestTimeout || resp.StatusCode == http.StatusGatewayTimeout:
		failure = newError(CodeTimeout, "the official account refresh timed out")
		failure.Retryable = true
	case resp.StatusCode == http.StatusTooManyRequests:
		failure = newError(CodeRateLimited, "the official account refresh is rate limited")
		failure.Retryable = true
	case resp.StatusCode >= 500:
		failure = newError(CodeUnavailable, "the official account service is unavailable")
		failure.Retryable = true
	default:
		failure = newError(CodeUnauthorized, "the official account refresh credential was rejected")
	}
	failure.HTTPStatus = resp.StatusCode
	return failure
}

func discardResponse(resp *http.Response) {
	if resp == nil || resp.Body == nil {
		return
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxErrorBytes))
	_ = resp.Body.Close()
}

// readAccountBinding validates the managed file before any request is sent:
// it must be an owner-only regular file, a plain HTTPS origin, and a binding
// whose access token already belongs to the configured remote identity.
func readAccountBinding(path string) (accountBinding, *url.URL, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return accountBinding{}, nil, newError(CodeInvalidConfig, "the official account file is unavailable")
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return accountBinding{}, nil, newError(CodeInvalidConfig, "the official account file must be a regular file")
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		return accountBinding{}, nil, newError(CodeInvalidConfig,
			"the official account file must be owner-only (0600)")
	}
	file, err := os.Open(path)
	if err != nil {
		return accountBinding{}, nil, newError(CodeInvalidConfig, "the official account file is unavailable")
	}
	defer file.Close()
	raw, err := io.ReadAll(io.LimitReader(file, maxAccountBytes+1))
	if err != nil || len(raw) > maxAccountBytes {
		return accountBinding{}, nil, newError(CodeInvalidConfig, "the official account file is invalid")
	}
	var binding accountBinding
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&binding); err != nil {
		return accountBinding{}, nil, newError(CodeInvalidConfig, "the official account file is invalid")
	}
	if err := decoder.Decode(new(any)); !errors.Is(err, io.EOF) {
		return accountBinding{}, nil, newError(CodeInvalidConfig, "the official account file is invalid")
	}
	binding.Origin = strings.TrimSpace(binding.Origin)
	binding.LocalOrgID = strings.TrimSpace(binding.LocalOrgID)
	binding.LocalOwnerID = strings.TrimSpace(binding.LocalOwnerID)
	binding.RemoteOrgID = strings.TrimSpace(binding.RemoteOrgID)
	binding.RemoteUserID = strings.TrimSpace(binding.RemoteUserID)
	origin, err := parsePublicOrigin(binding.Origin)
	if err != nil {
		return accountBinding{}, nil, err
	}
	if !identityPattern.MatchString(binding.LocalOrgID) || !identityPattern.MatchString(binding.LocalOwnerID) ||
		!identityPattern.MatchString(binding.RemoteOrgID) || !identityPattern.MatchString(binding.RemoteUserID) {
		return accountBinding{}, nil, newError(CodeInvalidConfig, "the official account binding identity is invalid")
	}
	if !validAccessToken(binding.AccessToken) || !validRefreshToken(binding.RefreshToken) {
		return accountBinding{}, nil, newError(CodeInvalidConfig, "the official account credentials are invalid")
	}
	if binding.ExpiresAt.IsZero() {
		return accountBinding{}, nil, newError(CodeInvalidConfig, "the official account credential expiry is invalid")
	}
	subject, org, ok := accessTokenIdentity(binding.AccessToken)
	if !ok || subject != binding.RemoteUserID || org != binding.RemoteOrgID {
		return accountBinding{}, nil, newError(CodeInvalidConfig,
			"the official account access token belongs to a different remote identity")
	}
	return binding, origin, nil
}

// parsePublicOrigin accepts only a plain HTTPS origin. Credentials, paths,
// queries, fragments, and opaque forms are rejected before any request.
func parsePublicOrigin(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.Hostname() == "" ||
		u.User != nil || u.Opaque != "" || u.RawQuery != "" || u.ForceQuery ||
		u.Fragment != "" || u.RawFragment != "" || u.RawPath != "" ||
		(u.Path != "" && u.Path != "/") {
		return nil, newError(CodeInvalidConfig, "the official account origin must be a plain https origin")
	}
	u.Path = ""
	u.RawPath = ""
	return u, nil
}

func validAccessToken(value string) bool {
	return value != "" && len(value) <= maxAccessTokenBytes &&
		!strings.ContainsAny(value, "\x00\r\n") && !strings.ContainsFunc(value, unicode.IsSpace)
}

func validRefreshToken(value string) bool {
	return validToken(value) && !strings.ContainsFunc(value, unicode.IsSpace)
}

// accessTokenIdentity decodes the JWT payload without verifying it. The
// control plane remains the authority on the signature; this check only
// prevents a binding or refresh response from spending another identity's
// quota.
func accessTokenIdentity(token string) (string, string, bool) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return "", "", false
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return "", "", false
	}
	var claims struct {
		Subject string `json:"sub"`
		OrgID   string `json:"org"`
	}
	if err := json.Unmarshal(payload, &claims); err != nil || claims.Subject == "" || claims.OrgID == "" {
		return "", "", false
	}
	return claims.Subject, claims.OrgID, true
}

// writeAccountBinding atomically replaces the managed file with the rotated
// pair. The temporary file is created owner-only in the same directory, synced,
// and renamed, so a crash never leaves a partially written credential.
func writeAccountBinding(path string, binding accountBinding) error {
	raw, err := json.Marshal(binding)
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	temp, err := os.CreateTemp(dir, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return err
	}
	tempName := temp.Name()
	defer os.Remove(tempName)
	if err := temp.Chmod(0o600); err != nil {
		_ = temp.Close()
		return err
	}
	if _, err := temp.Write(raw); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Sync(); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tempName, path); err != nil {
		return err
	}
	if directory, err := os.Open(dir); err == nil {
		_ = directory.Sync()
		_ = directory.Close()
	}
	return nil
}
