package config

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
)

const journalKeyBinding = "official-journal-key-v1"

// openVaultJournalKey unwraps (or creates) a local AES key through Vault so
// frequent journal writes stay local. The wrapped key is all that rests on the
// gateway volume; without Vault it cannot be recovered.
func openVaultJournalKey(path string, vault *vaultCredentialCipher) (cipher.AEAD, error) {
	if vault == nil {
		return nil, errors.New("official journal needs a master key or Vault Transit")
	}
	keyPath := path + ".journal-key"
	raw, err := os.ReadFile(keyPath) // #nosec G703 -- derived from the operator-configured official store path
	var key []byte
	switch {
	case err == nil:
		if len(raw) > 4096 {
			return nil, errors.New("official journal key file is invalid")
		}
		plain, openErr := vault.Open(journalKeyBinding, strings.TrimSpace(string(raw)))
		if openErr != nil {
			return nil, errors.New("could not unwrap the official journal key")
		}
		key, err = base64.StdEncoding.DecodeString(plain)
		if err != nil {
			return nil, errors.New("official journal key file is invalid")
		}
	case errors.Is(err, os.ErrNotExist):
		generated := make([]byte, 32)
		if _, readErr := rand.Read(generated); readErr != nil {
			return nil, errors.New("could not generate the official journal key")
		}
		sealed, sealErr := vault.Seal(journalKeyBinding, base64.StdEncoding.EncodeToString(generated))
		if sealErr != nil {
			return nil, sealErr
		}
		if err := writeJournalKey(keyPath, sealed); err != nil {
			return nil, err
		}
		key = generated
	default:
		return nil, errors.New("official journal key file is unavailable")
	}
	if len(key) != 32 {
		return nil, errors.New("official journal key must be 32 bytes")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func writeJournalKey(path, sealed string) error {
	file, err := os.CreateTemp(filepath.Dir(path), ".journal-key-*")
	if err != nil {
		return errors.New("could not persist the official journal key")
	}
	defer os.Remove(file.Name())
	_, writeErr := file.WriteString(sealed)
	syncErr := file.Sync()
	closeErr := file.Close()
	if err := errors.Join(writeErr, syncErr, closeErr); err != nil {
		return errors.New("could not persist the official journal key")
	}
	if err := os.Rename(file.Name(), path); err != nil { // #nosec G703 -- derived from the operator-configured official store path
		return errors.New("could not persist the official journal key")
	}
	return syncOfficialJournalDir(filepath.Dir(path))
}
