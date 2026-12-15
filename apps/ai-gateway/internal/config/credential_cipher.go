package config

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"strings"
)

// credentialCipher protects provider API keys at rest. Stored values carry no
// scheme prefix for the legacy local AES-GCM format; Vault Transit ciphertext
// starts with "vault:" and needs no local master key.
type credentialCipher interface {
	Seal(binding, plaintext string) (string, error)
	Open(binding, stored string) (string, error)
}

type localCredentialCipher struct {
	aead cipher.AEAD
}

func newLocalCredentialCipher(masterKey string) (*localCredentialCipher, error) {
	key, err := base64.StdEncoding.DecodeString(masterKey)
	if err != nil || len(key) != 32 {
		return nil, errors.New("official model master key must be a base64-encoded 32-byte key")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &localCredentialCipher{aead: aead}, nil
}

func (c *localCredentialCipher) Seal(binding, plaintext string) (string, error) {
	nonce := make([]byte, c.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", errors.New("could not encrypt official credential")
	}
	sealed := c.aead.Seal(nonce, nonce, []byte(plaintext), []byte(binding))
	return base64.StdEncoding.EncodeToString(sealed), nil
}

func (c *localCredentialCipher) Open(binding, stored string) (string, error) {
	data, err := base64.StdEncoding.DecodeString(stored)
	if err != nil || len(data) < c.aead.NonceSize()+c.aead.Overhead() {
		return "", ErrOfficialCredential
	}
	nonce := data[:c.aead.NonceSize()]
	plaintext, err := c.aead.Open(nil, nonce, data[c.aead.NonceSize():], []byte(binding))
	if err != nil {
		return "", ErrOfficialCredential
	}
	return string(plaintext), nil
}

// cipherSet writes new credentials with Vault when configured and still reads
// legacy local ciphertext so enabling Vault does not require re-entering keys.
type cipherSet struct {
	local *localCredentialCipher
	vault *vaultCredentialCipher
}

func (c cipherSet) Seal(binding, plaintext string) (string, error) {
	if c.vault != nil {
		return c.vault.Seal(binding, plaintext)
	}
	return c.local.Seal(binding, plaintext)
}

func (c cipherSet) Open(binding, stored string) (string, error) {
	if strings.HasPrefix(stored, vaultCipherPrefix) {
		if c.vault == nil {
			return "", errors.New("official credential is managed by Vault but Vault is not configured")
		}
		return c.vault.Open(binding, stored)
	}
	if c.local == nil {
		return "", errors.New("official credential needs the local master key to decrypt")
	}
	return c.local.Open(binding, stored)
}

// journal returns the AEAD for the local invocation journal. The local master
// key keeps the existing format; a Vault-only deployment unwraps a data key.
func (c cipherSet) journal(path string) (cipher.AEAD, error) {
	if c.local != nil {
		return c.local.aead, nil
	}
	return openVaultJournalKey(path, c.vault)
}
