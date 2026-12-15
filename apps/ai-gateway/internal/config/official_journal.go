package config

import (
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

const OfficialJournalLimit = 4096

const maxOfficialJournalBytes = (48 << 20) + (OfficialJournalLimit << 14)

var officialJournalName = regexp.MustCompile("^(media|settlement|probe)-[0-9a-f]{32}$")

// OfficialJournal stores encrypted, short-lived invocation records alongside
// the official configuration, on the same single-writer gateway volume.
type OfficialJournal struct {
	dir  string
	aead cipher.AEAD
}

func (s *OfficialStore) OpenJournal() (*OfficialJournal, error) {
	dir := s.path + ".invocations"
	if err := os.Mkdir(dir, 0700); err == nil {
		if err := syncOfficialJournalDir(filepath.Dir(dir)); err != nil {
			return nil, err
		}
	} else if !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || (runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0) {
		return nil, errors.New("official invocation journal directory is unavailable or unprotected")
	}
	return &OfficialJournal{dir: dir, aead: s.journal}, nil
}

func (j *OfficialJournal) Read() (map[string][]byte, error) {
	entries, err := os.ReadDir(j.dir)
	if err != nil {
		return nil, err
	}
	result := make(map[string][]byte)
	remaining := int64(maxOfficialJournalBytes)
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".pending-") {
			// Unpublished temporary files cannot describe accepted work.
			if err := os.Remove(filepath.Join(j.dir, name)); err != nil {
				return nil, err
			}
			continue
		}
		if !officialJournalName.MatchString(name) || !entry.Type().IsRegular() || len(result) >= OfficialJournalLimit {
			return nil, errors.New("invalid official invocation journal entry")
		}
		file, err := os.Open(filepath.Join(j.dir, name))
		if err != nil {
			return nil, err
		}
		encrypted, err := io.ReadAll(io.LimitReader(file, remaining+1))
		file.Close()
		remaining -= int64(len(encrypted))
		if err != nil || remaining < 0 || len(encrypted) < j.aead.NonceSize()+j.aead.Overhead() {
			return nil, errors.New("could not read official invocation journal entry")
		}
		nonce := encrypted[:j.aead.NonceSize()]
		raw, err := j.aead.Open(nil, nonce, encrypted[j.aead.NonceSize():], journalBinding(name))
		if err != nil {
			return nil, err
		}
		result[name] = raw
	}
	return result, nil
}

func journalBinding(name string) []byte {
	return []byte("official-invocation-v1\x00" + name)
}

func (j *OfficialJournal) Write(name string, raw []byte) error {
	if !officialJournalName.MatchString(name) || len(raw) > maxOfficialJournalBytes {
		return errors.New("invalid official invocation journal entry")
	}
	nonce := make([]byte, j.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return err
	}
	encrypted := j.aead.Seal(nonce, nonce, raw, journalBinding(name))
	file, err := os.CreateTemp(j.dir, ".pending-")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, writeErr := file.Write(encrypted)
	syncErr := file.Sync()
	closeErr := file.Close()
	if err := errors.Join(writeErr, syncErr, closeErr); err != nil {
		return err
	}
	if err := os.Rename(file.Name(), filepath.Join(j.dir, name)); err != nil {
		return err
	}
	// Ensure the rename itself survives an abrupt Linux host restart.
	return syncOfficialJournalDir(j.dir)
}

func syncOfficialJournalDir(path string) error {
	if runtime.GOOS == "windows" {
		return nil
	}
	dir, err := os.Open(path) // #nosec G703 -- journal directory is derived from the operator-configured store path
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func (j *OfficialJournal) Remove(name string) error {
	if !officialJournalName.MatchString(name) {
		return errors.New("invalid official invocation journal entry")
	}
	err := os.Remove(filepath.Join(j.dir, name))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}
