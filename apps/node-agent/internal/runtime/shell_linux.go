//go:build linux

package runtime

import (
	"fmt"
	"os/exec"
	"strings"

	"github.com/creack/pty"
)

func startShell(backend, containerBin, containerName, workDir string) (Shell, error) {
	cmd, err := buildShellCommand(backend, containerBin, containerName, workDir)
	if err != nil {
		return nil, err
	}
	ptmx, err := pty.Start(cmd)
	if err != nil {
		return nil, fmt.Errorf("start pty: %w", err)
	}
	return &shellSession{cmd: cmd, pty: ptmx, closed: make(chan struct{})}, nil
}

// buildShellCommand prepares the interactive shell with the same minimal host
// environment as workloads. The node never hands its internal token or other
// host secrets to a tenant terminal.
func buildShellCommand(backend, containerBin, containerName, workDir string) (*exec.Cmd, error) {
	var cmd *exec.Cmd
	switch backend {
	case "nerdctl":
		if strings.TrimSpace(containerName) == "" {
			return nil, fmt.Errorf("%w: container name missing", ErrInvalid)
		}
		bin := containerBin
		if bin == "" {
			bin = "nerdctl"
		}
		cmd = exec.Command(bin, "exec", "-i", "-t", "-u", "65532:65532", "-w", "/workspace", containerName, "/bin/bash", "-l")
	default:
		shell := "/bin/bash"
		cmd = exec.Command(shell, "-l")
		if workDir != "" {
			cmd.Dir = workDir
		}
	}
	cmd.Env = mergeEnv(nil)
	return cmd, nil
}

func (s *shellSession) Resize(cols, rows uint16) error {
	if cols < 1 || rows < 1 || cols > 512 || rows > 512 {
		return fmt.Errorf("%w: terminal size out of range", ErrInvalid)
	}
	return pty.Setsize(s.pty, &pty.Winsize{Cols: cols, Rows: rows})
}
