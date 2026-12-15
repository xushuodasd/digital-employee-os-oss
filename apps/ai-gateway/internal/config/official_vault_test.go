package config

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestVaultConfigFromEnv(t *testing.T) {
	env := func(values map[string]string) func(string) string {
		return func(key string) string { return values[key] }
	}
	base := map[string]string{
		"AI_GATEWAY_VAULT_ADDR":        "https://vault.internal:8200/",
		"AI_GATEWAY_VAULT_TOKEN":       "s.test",
		"AI_GATEWAY_VAULT_TRANSIT_KEY": "official-models",
	}

	t.Run("disabled", func(t *testing.T) {
		cfg, err := VaultConfigFromEnv(env(nil))
		if err != nil || cfg != nil {
			t.Fatalf("empty env = %+v, %v; want nil, nil", cfg, err)
		}
	})

	t.Run("enabled", func(t *testing.T) {
		cfg, err := VaultConfigFromEnv(env(base))
		if err != nil || cfg == nil || cfg.Addr != "https://vault.internal:8200" || cfg.Timeout != 5e9 {
			t.Fatalf("config = %+v, %v", cfg, err)
		}
	})

	t.Run("token file", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "vault-token")
		if err := os.WriteFile(path, []byte("  file-token\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		values := map[string]string{
			"AI_GATEWAY_VAULT_ADDR":        base["AI_GATEWAY_VAULT_ADDR"],
			"AI_GATEWAY_VAULT_TRANSIT_KEY": base["AI_GATEWAY_VAULT_TRANSIT_KEY"],
			"AI_GATEWAY_VAULT_TOKEN_FILE":  path,
		}
		cfg, err := VaultConfigFromEnv(env(values))
		if err != nil || cfg == nil || cfg.Token != "file-token" {
			t.Fatalf("token file config = %+v, %v", cfg, err)
		}
	})

	for name, values := range map[string]map[string]string{
		"address only":   {"AI_GATEWAY_VAULT_ADDR": base["AI_GATEWAY_VAULT_ADDR"]},
		"missing key":    {"AI_GATEWAY_VAULT_ADDR": base["AI_GATEWAY_VAULT_ADDR"], "AI_GATEWAY_VAULT_TOKEN": "s.test"},
		"missing token":  {"AI_GATEWAY_VAULT_ADDR": base["AI_GATEWAY_VAULT_ADDR"], "AI_GATEWAY_VAULT_TRANSIT_KEY": "key"},
		"token and file": {"AI_GATEWAY_VAULT_ADDR": base["AI_GATEWAY_VAULT_ADDR"], "AI_GATEWAY_VAULT_TOKEN": "s.test", "AI_GATEWAY_VAULT_TOKEN_FILE": "/tmp/token", "AI_GATEWAY_VAULT_TRANSIT_KEY": "key"},
		"bad address":    {"AI_GATEWAY_VAULT_ADDR": "vault.internal:8200", "AI_GATEWAY_VAULT_TOKEN": "s.test", "AI_GATEWAY_VAULT_TRANSIT_KEY": "key"},
		"address query":  {"AI_GATEWAY_VAULT_ADDR": "https://vault.internal:8200/?x=1", "AI_GATEWAY_VAULT_TOKEN": "s.test", "AI_GATEWAY_VAULT_TRANSIT_KEY": "key"},
		"bad timeout":    {"AI_GATEWAY_VAULT_ADDR": base["AI_GATEWAY_VAULT_ADDR"], "AI_GATEWAY_VAULT_TOKEN": "s.test", "AI_GATEWAY_VAULT_TRANSIT_KEY": "key", "AI_GATEWAY_VAULT_TIMEOUT": "-1s"},
		"stray token":    {"AI_GATEWAY_VAULT_TOKEN": "s.test"},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := VaultConfigFromEnv(env(values)); err == nil {
				t.Fatal("expected a configuration error")
			}
		})
	}
}

type vaultStub struct {
	token       string
	namespace   string
	encryptions int
	decryptions int
}

func newVaultStub(t *testing.T) (*httptest.Server, *vaultStub) {
	t.Helper()
	stub := &vaultStub{token: "vault-token", namespace: "team-a"}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.Header.Get("X-Vault-Token") != stub.token ||
			r.Header.Get("X-Vault-Namespace") != stub.namespace {
			http.Error(w, "denied", http.StatusForbidden)
			return
		}
		switch {
		case strings.HasPrefix(r.URL.Path, "/v1/transit/encrypt/"):
			if strings.TrimPrefix(r.URL.Path, "/v1/transit/encrypt/") != "official-models" {
				http.NotFound(w, r)
				return
			}
			var body struct {
				Plaintext string `json:"plaintext"`
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil {
				http.Error(w, "bad body", http.StatusBadRequest)
				return
			}
			raw, err := base64.StdEncoding.DecodeString(body.Plaintext)
			if err != nil {
				http.Error(w, "bad plaintext", http.StatusBadRequest)
				return
			}
			stub.encryptions++
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]string{"ciphertext": vaultCipherPrefix + "v1:" + base64.RawURLEncoding.EncodeToString(raw)},
			})
		case strings.HasPrefix(r.URL.Path, "/v1/transit/decrypt/"):
			var body struct {
				Ciphertext string `json:"ciphertext"`
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || !strings.HasPrefix(body.Ciphertext, vaultCipherPrefix+"v1:") {
				http.Error(w, "bad ciphertext", http.StatusBadRequest)
				return
			}
			raw, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(body.Ciphertext, vaultCipherPrefix+"v1:"))
			if err != nil {
				http.Error(w, "bad ciphertext", http.StatusBadRequest)
				return
			}
			stub.decryptions++
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]string{"plaintext": base64.StdEncoding.EncodeToString(raw)},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)
	return server, stub
}

func TestVaultCredentialCipherBindsTheCredential(t *testing.T) {
	server, stub := newVaultStub(t)
	cipher, err := newVaultCredentialCipher(VaultConfig{
		Addr: server.URL, Token: stub.token, Key: "official-models",
		Namespace: stub.namespace, HTTPClient: server.Client(),
	})
	if err != nil {
		t.Fatal(err)
	}
	stored, err := cipher.Seal("credential@v1", "sk-test")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(stored, vaultCipherPrefix) || stored == "sk-test" {
		t.Fatalf("stored value = %q, want Vault ciphertext", stored)
	}
	plain, err := cipher.Open("credential@v1", stored)
	if err != nil || plain != "sk-test" {
		t.Fatalf("open = %q, %v", plain, err)
	}
	if _, err := cipher.Open("other@v1", stored); !errors.Is(err, ErrOfficialCredential) {
		t.Fatalf("wrong binding error = %v, want ErrOfficialCredential", err)
	}
	if stub.encryptions != 1 || stub.decryptions != 2 {
		t.Fatalf("vault calls = %d/%d", stub.encryptions, stub.decryptions)
	}
}

func TestOfficialStoreMovesCredentialsToVault(t *testing.T) {
	path := filepath.Join(t.TempDir(), "models.json")
	masterKey := base64.StdEncoding.EncodeToString(make([]byte, 32))
	local, err := OpenOfficialStore(path, masterKey)
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := local.Save(upstreamSourceConfiguration())
	if err != nil {
		t.Fatal(err)
	}
	if err := local.SetCredential("credential", "legacy-secret", snapshot.Revision); err != nil {
		t.Fatal(err)
	}

	server, stub := newVaultStub(t)
	vault := &VaultConfig{
		Addr: server.URL, Token: stub.token, Key: "official-models",
		Namespace: stub.namespace, HTTPClient: server.Client(),
	}
	store, err := OpenOfficialStoreWithVault(path, masterKey, vault)
	if err != nil {
		t.Fatal(err)
	}
	if _, target, err := store.Route("mapping-route"); err != nil || target.APIKey != "legacy-secret" {
		t.Fatalf("legacy credential = %q, %v", target.APIKey, err)
	}

	snapshot = store.Snapshot()
	if err := store.SetCredential("credential", "vault-secret", snapshot.Revision); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var persisted officialState
	if err := json.Unmarshal(raw, &persisted); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(persisted.Secrets["credential"], vaultCipherPrefix) {
		t.Fatalf("persisted credential = %q, want Vault ciphertext", persisted.Secrets["credential"])
	}

	// Vault-only startup does not need the local master key once no legacy
	// ciphertext remains.
	reopened, err := OpenOfficialStoreWithVault(path, "", vault)
	if err != nil {
		t.Fatal(err)
	}
	if _, target, err := reopened.Route("mapping-route"); err != nil || target.APIKey != "vault-secret" {
		t.Fatalf("vault credential = %q, %v", target.APIKey, err)
	}
	if _, err := os.Stat(path + ".journal-key"); err != nil {
		t.Fatalf("journal key was not wrapped: %v", err)
	}
	journal, err := reopened.OpenJournal()
	if err != nil {
		t.Fatal(err)
	}
	entryName := "settlement-" + strings.Repeat("a", 32)
	if err := journal.Write(entryName, []byte("entry")); err != nil {
		t.Fatal(err)
	}
	again, err := OpenOfficialStoreWithVault(path, "", vault)
	if err != nil {
		t.Fatal(err)
	}
	againJournal, err := again.OpenJournal()
	if err != nil {
		t.Fatal(err)
	}
	entries, err := againJournal.Read()
	if err != nil || string(entries[entryName]) != "entry" {
		t.Fatalf("journal entry = %q, %v", entries[entryName], err)
	}

	// Without the master key a legacy value fails closed instead of being
	// silently treated as plaintext.
	legacyPath := filepath.Join(t.TempDir(), "legacy.json")
	legacy, err := OpenOfficialStore(legacyPath, masterKey)
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err = legacy.Save(upstreamSourceConfiguration())
	if err != nil {
		t.Fatal(err)
	}
	if err := legacy.SetCredential("credential", "legacy-secret", snapshot.Revision); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenOfficialStoreWithVault(legacyPath, "", vault); err == nil {
		t.Fatal("legacy ciphertext should require the local master key")
	}

	if _, err := OpenOfficialStoreWithVault(legacyPath, "", nil); err == nil {
		t.Fatal("storage without any cipher should be rejected")
	}
}
