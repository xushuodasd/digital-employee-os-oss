package runtime

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

const (
	playwrightSeccompPath   = "/etc/deos/playwright-seccomp-v1.65.1.json"
	playwrightSeccompDigest = "cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849"
	browserSeccompFilename  = "browser-seccomp-v1.65.1.json"
)

func prepareBrowserSeccomp(stateDir string) (string, error) {
	info, err := os.Lstat(playwrightSeccompPath)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", errors.New("browser seccomp source must be a regular file")
	}
	input, err := os.Open(playwrightSeccompPath)
	if err != nil {
		return "", err
	}
	defer input.Close()
	profile, err := io.ReadAll(io.LimitReader(input, 64<<10))
	if err != nil {
		return "", err
	}
	if fmt.Sprintf("%x", sha256.Sum256(profile)) != playwrightSeccompDigest {
		return "", errors.New("browser seccomp source digest does not match the pinned Playwright profile")
	}
	var document map[string]json.RawMessage
	if err := json.Unmarshal(profile, &document); err != nil {
		return "", err
	}
	var syscalls []json.RawMessage
	if err := json.Unmarshal(document["syscalls"], &syscalls); err != nil {
		return "", err
	}
	// Chrome chroots its zygote inside the unprivileged user namespace. The
	// container still drops every capability in its parent namespace.
	syscalls = append(syscalls, json.RawMessage(`{"names":["chroot"],"action":"SCMP_ACT_ALLOW"}`))
	document["syscalls"], err = json.Marshal(syscalls)
	if err != nil {
		return "", err
	}
	output, err := json.Marshal(document)
	if err != nil {
		return "", err
	}
	filename, err := filepath.Abs(filepath.Join(stateDir, browserSeccompFilename))
	if err != nil {
		return "", err
	}
	file, err := os.CreateTemp(stateDir, "browser-seccomp-*.tmp")
	if err != nil {
		return "", err
	}
	defer os.Remove(file.Name())
	if _, err := file.Write(output); err != nil {
		file.Close()
		return "", err
	}
	if err := file.Close(); err != nil {
		return "", err
	}
	if err := os.Rename(file.Name(), filename); err != nil {
		return "", err
	}
	return filename, nil
}
