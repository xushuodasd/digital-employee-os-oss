package config

import (
	"bytes"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	vaultCipherPrefix     = "vault:"
	vaultMaxResponseBytes = 1 << 20
	vaultTokenMaxBytes    = 4096
)

// VaultConfig points at a Vault Transit key used to protect provider API keys.
// Address, token and key are all required together; an empty address disables
// Vault and keeps the local AES-GCM file format.
type VaultConfig struct {
	Addr      string
	Token     string
	Key       string
	Namespace string
	Timeout   time.Duration
	// HTTPClient is injectable for tests; production builds use a no-redirect
	// client so the token cannot be forwarded to another host.
	HTTPClient *http.Client
}

func VaultConfigFromEnv(getenv func(string) string) (*VaultConfig, error) {
	addr := strings.TrimSpace(getenv("AI_GATEWAY_VAULT_ADDR"))
	token := strings.TrimSpace(getenv("AI_GATEWAY_VAULT_TOKEN"))
	tokenFile := strings.TrimSpace(getenv("AI_GATEWAY_VAULT_TOKEN_FILE"))
	key := strings.TrimSpace(getenv("AI_GATEWAY_VAULT_TRANSIT_KEY"))
	namespace := strings.TrimSpace(getenv("AI_GATEWAY_VAULT_NAMESPACE"))
	if addr == "" {
		if token != "" || tokenFile != "" || key != "" || namespace != "" {
			return nil, errors.New("AI_GATEWAY_VAULT_ADDR is required when other Vault settings are present")
		}
		return nil, nil
	}
	parsed, err := url.Parse(addr)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") ||
		parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return nil, errors.New("AI_GATEWAY_VAULT_ADDR must be an http(s) origin")
	}
	if key == "" {
		return nil, errors.New("AI_GATEWAY_VAULT_TRANSIT_KEY is required")
	}
	if token != "" && tokenFile != "" {
		return nil, errors.New("set only one of AI_GATEWAY_VAULT_TOKEN or AI_GATEWAY_VAULT_TOKEN_FILE")
	}
	if tokenFile != "" {
		raw, readErr := os.ReadFile(tokenFile)
		if readErr != nil || len(raw) > vaultTokenMaxBytes {
			return nil, errors.New("could not read AI_GATEWAY_VAULT_TOKEN_FILE")
		}
		token = strings.TrimSpace(string(raw))
	}
	if token == "" {
		return nil, errors.New("AI_GATEWAY_VAULT_TOKEN or AI_GATEWAY_VAULT_TOKEN_FILE is required")
	}
	timeout := 5 * time.Second
	if raw := strings.TrimSpace(getenv("AI_GATEWAY_VAULT_TIMEOUT")); raw != "" {
		timeout, err = time.ParseDuration(raw)
		if err != nil || timeout <= 0 || timeout > time.Minute {
			return nil, errors.New("AI_GATEWAY_VAULT_TIMEOUT must be a positive duration up to 1m")
		}
	}
	return &VaultConfig{
		Addr: strings.TrimRight(addr, "/"), Token: token, Key: key,
		Namespace: namespace, Timeout: timeout,
	}, nil
}

type vaultCredentialCipher struct {
	addr      string
	token     string
	key       string
	namespace string
	client    *http.Client
}

func newVaultCredentialCipher(cfg VaultConfig) (*vaultCredentialCipher, error) {
	if cfg.Addr == "" || cfg.Token == "" || cfg.Key == "" {
		return nil, errors.New("vault address, token and transit key are required")
	}
	client := cfg.HTTPClient
	if client == nil {
		timeout := cfg.Timeout
		if timeout <= 0 {
			timeout = 5 * time.Second
		}
		client = &http.Client{
			Timeout: timeout,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
	}
	return &vaultCredentialCipher{
		addr: strings.TrimRight(cfg.Addr, "/"), token: cfg.Token, key: cfg.Key,
		namespace: cfg.Namespace, client: client,
	}, nil
}

// Seal encrypts binding and plaintext together because Transit does not take
// associated data; Open verifies the binding before returning the secret.
func (c *vaultCredentialCipher) Seal(binding, plaintext string) (string, error) {
	if binding == "" {
		return "", errors.New("invalid credential binding")
	}
	envelope := strconv.Itoa(len(binding)) + ":" + binding + plaintext
	var response struct {
		Data struct {
			Ciphertext string `json:"ciphertext"`
		} `json:"data"`
	}
	if err := c.call("/v1/transit/encrypt/"+url.PathEscape(c.key), map[string]string{
		"plaintext": base64.StdEncoding.EncodeToString([]byte(envelope)),
	}, &response); err != nil {
		return "", err
	}
	if !strings.HasPrefix(response.Data.Ciphertext, vaultCipherPrefix) {
		return "", errors.New("vault transit returned an invalid ciphertext")
	}
	return response.Data.Ciphertext, nil
}

func (c *vaultCredentialCipher) Open(binding, stored string) (string, error) {
	if !strings.HasPrefix(stored, vaultCipherPrefix) {
		return "", ErrOfficialCredential
	}
	var response struct {
		Data struct {
			Plaintext string `json:"plaintext"`
		} `json:"data"`
	}
	if err := c.call("/v1/transit/decrypt/"+url.PathEscape(c.key), map[string]string{
		"ciphertext": stored,
	}, &response); err != nil {
		return "", err
	}
	raw, err := base64.StdEncoding.DecodeString(response.Data.Plaintext)
	if err != nil {
		return "", ErrOfficialCredential
	}
	separator := bytes.IndexByte(raw, ':')
	if separator <= 0 {
		return "", ErrOfficialCredential
	}
	length, err := strconv.Atoi(string(raw[:separator]))
	if err != nil || length <= 0 || length > len(raw)-separator-1 {
		return "", ErrOfficialCredential
	}
	start := separator + 1
	if subtle.ConstantTimeCompare(raw[start:start+length], []byte(binding)) != 1 {
		return "", ErrOfficialCredential
	}
	return string(raw[start+length:]), nil
}

func (c *vaultCredentialCipher) call(path string, payload, out any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return errors.New("could not encode vault request")
	}
	req, err := http.NewRequest(http.MethodPost, c.addr+path, bytes.NewReader(body))
	if err != nil {
		return errors.New("could not build vault request")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Vault-Token", c.token)
	if c.namespace != "" {
		req.Header.Set("X-Vault-Namespace", c.namespace)
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return fmt.Errorf("vault transit unavailable: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("vault transit rejected the request with status %d", resp.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, vaultMaxResponseBytes)).Decode(out); err != nil {
		return errors.New("vault transit returned an invalid response")
	}
	return nil
}
