// Package containerruntime adapts an OCI container CLI (nerdctl) to the
// node-agent workload lifecycle. It is intentionally CLI-based for the PoC;
// the interface can be backed by the containerd API later.
package containerruntime

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// BrowserSnapshotOwnerLabel is the reserved container label the node agent
// attaches to disposable browser captures. Its value is the canonical
// qy-browser-<uuid> workload ID. It is deliberately not part of the public
// workload spec: callers cannot supply arbitrary labels that would let a
// foreign container masquerade as a managed capture.
const BrowserSnapshotOwnerLabel = "deos.internal.browser-snapshot.owner"

// Mount is a bind mount for a container workload.
type Mount struct {
	Source   string
	Target   string
	ReadOnly bool
}

// Spec is a container workload definition.
type Spec struct {
	Name           string
	Image          string
	Args           []string
	Env            map[string]string
	Network        string
	ReadOnlyRootfs bool
	Hardened       bool
	BrowserSeccomp string
	// BrowserOwnerID is the canonical browser workload ID recorded in the
	// reserved ownership label. It is only set by the manager after the
	// capture spec has passed canonical identity validation.
	BrowserOwnerID string
	Tmpfs          []string
	Mounts         []Mount
	User           string
	MemoryMB       int
	CPUMillis      int
	PidsMax        int
}

// State is the observable state of a container.
type State struct {
	Name     string
	ID       string
	Status   string
	Running  bool
	Paused   bool
	ExitCode int
	PID      int
	Mounts   []Mount
	// Labels mirrors Docker's Config.Labels for the inspected container.
	Labels map[string]string
	// Address is the first non-empty container IPv4 address reported by the
	// runtime. It is only used by the node-internal web entry proxy and is never
	// returned to tenants.
	Address string
}

// ExecOptions describes one non-interactive command inside a running
// container. Stdin, when set, is streamed to the command and closed at EOF.
type ExecOptions struct {
	User    string
	WorkDir string
	Command []string
	Stdin   io.Reader
}

// ExecSession is a streaming handle to a command running inside a container.
// Writes go to the command's stdin, reads come from its stdout and Wait reports
// its exit.
type ExecSession interface {
	io.Writer
	io.Reader
	Close() error
	Wait() error
}

// Runtime manages containers for node-agent.
type Runtime interface {
	Start(ctx context.Context, spec Spec) (State, error)
	List(ctx context.Context) ([]State, error)
	Inspect(ctx context.Context, name string) (State, error)
	Stop(ctx context.Context, name string, timeout time.Duration) error
	Remove(ctx context.Context, name string) error
	Pause(ctx context.Context, name string) error
	Unpause(ctx context.Context, name string) error
	Exec(ctx context.Context, name string, opts ExecOptions) (ExecSession, error)
}

// Nerdctl is a Runtime backed by the nerdctl CLI.
type Nerdctl struct {
	bin string
	run func(ctx context.Context, args ...string) ([]byte, error)
}

// NewNerdctl creates a CLI runtime. bin defaults to "nerdctl".
func NewNerdctl(bin string) *Nerdctl {
	if strings.TrimSpace(bin) == "" {
		bin = "nerdctl"
	}
	return &Nerdctl{bin: bin, run: func(ctx context.Context, args ...string) ([]byte, error) {
		command := exec.CommandContext(ctx, bin, args...)
		output, err := command.Output()
		if err != nil {
			var exitErr *exec.ExitError
			if errors.As(err, &exitErr) && len(exitErr.Stderr) > 0 {
				return output, fmt.Errorf("%w: %s", err, strings.TrimSpace(string(exitErr.Stderr)))
			}
		}
		return output, err
	}}
}

func newWithCommand(bin string, run func(ctx context.Context, args ...string) ([]byte, error)) *Nerdctl {
	return &Nerdctl{bin: bin, run: run}
}

// Start creates and starts a detached container, replacing a stale one with the
// same name.
func (n *Nerdctl) Start(ctx context.Context, spec Spec) (State, error) {
	if spec.Name == "" || spec.Image == "" {
		return State{}, errors.New("container name and image are required")
	}
	if spec.BrowserSeccomp != "" && (!spec.Hardened || !filepath.IsAbs(spec.BrowserSeccomp) ||
		filepath.Base(spec.BrowserSeccomp) != "browser-seccomp-v1.65.1.json") {
		return State{}, errors.New("invalid hardened browser seccomp profile")
	}
	// An ownership label without the hardened browser profile would let a
	// non-browser container advertise itself as a disposable capture.
	if spec.BrowserOwnerID != "" && spec.BrowserSeccomp == "" {
		return State{}, errors.New("browser owner label requires a hardened browser profile")
	}
	_ = n.Remove(ctx, spec.Name)
	args := []string{"run", "-d", "--name", spec.Name}
	if spec.Hardened {
		args = append(args, "--pull=never", "--cap-drop", "ALL", "--security-opt", "no-new-privileges")
	}
	if spec.BrowserSeccomp != "" {
		args = append(args, "--security-opt", "seccomp="+spec.BrowserSeccomp)
	}
	if spec.MemoryMB > 0 {
		memory := fmt.Sprintf("%dm", spec.MemoryMB)
		args = append(args, "--memory", memory, "--memory-swap", memory)
	}
	if spec.CPUMillis > 0 {
		cpus := strconv.FormatFloat(float64(spec.CPUMillis)/1000, 'f', -1, 64)
		args = append(args, "--cpus", cpus)
	}
	if spec.PidsMax > 0 {
		args = append(args, "--pids-limit", strconv.Itoa(spec.PidsMax))
	}
	if spec.Network != "" {
		args = append(args, "--network", spec.Network)
	}
	if spec.ReadOnlyRootfs {
		args = append(args, "--read-only")
	}
	for _, tmpfs := range spec.Tmpfs {
		args = append(args, "--tmpfs", tmpfs)
	}
	for _, mount := range spec.Mounts {
		value := mount.Source + ":" + mount.Target
		if mount.ReadOnly {
			value += ":ro"
		}
		args = append(args, "-v", value)
	}
	if spec.User != "" {
		args = append(args, "--user", spec.User)
	}
	envKeys := make([]string, 0, len(spec.Env))
	for key := range spec.Env {
		envKeys = append(envKeys, key)
	}
	sort.Strings(envKeys)
	for _, key := range envKeys {
		args = append(args, "--env", key+"="+spec.Env[key])
	}
	if spec.BrowserOwnerID != "" {
		args = append(args, "--label", BrowserSnapshotOwnerLabel+"="+spec.BrowserOwnerID)
	}
	args = append(args, spec.Image)
	args = append(args, spec.Args...)
	output, err := n.run(ctx, args...)
	if err != nil {
		return State{}, fmt.Errorf("nerdctl run: %w: %s", err, strings.TrimSpace(string(output)))
	}
	state := State{Name: spec.Name, ID: strings.TrimSpace(string(output)), Status: "running", Running: true}
	if inspected, err := n.Inspect(ctx, spec.Name); err == nil {
		state = inspected
	}
	if state.ID == "" {
		state.ID = strings.TrimSpace(string(output))
	}
	return state, nil
}

// List returns all containers in the current nerdctl namespace.
func (n *Nerdctl) List(ctx context.Context) ([]State, error) {
	output, err := n.run(ctx, "ps", "-a", "--format", "{{json .}}")
	if err != nil {
		return nil, fmt.Errorf("nerdctl ps: %w: %s", err, strings.TrimSpace(string(output)))
	}
	states := []State{}
	for index, line := range strings.Split(string(output), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var row struct {
			ID     string `json:"ID"`
			Names  string `json:"Names"`
			Status string `json:"Status"`
		}
		if err := json.Unmarshal([]byte(line), &row); err != nil {
			return nil, fmt.Errorf("parse container inventory line %d: %w", index+1, err)
		}
		if row.Names == "" {
			return nil, fmt.Errorf("container inventory line %d has no name", index+1)
		}
		state := State{ID: row.ID, Name: row.Names, Status: row.Status}
		switch {
		case strings.HasPrefix(row.Status, "Up"):
			state.Running = true
		case row.Status == "Paused":
			state.Paused = true
		}
		if strings.HasPrefix(row.Status, "Exited") {
			state.ExitCode = parseExitCode(row.Status)
		}
		states = append(states, state)
	}
	return states, nil
}

// Inspect returns the current state of one container.
func (n *Nerdctl) Inspect(ctx context.Context, name string) (State, error) {
	output, err := n.run(ctx, "inspect", name)
	if err != nil {
		return State{}, fmt.Errorf("nerdctl inspect %s: %w: %s", name, err, strings.TrimSpace(string(output)))
	}
	var records []struct {
		ID     string `json:"Id"`
		Name   string `json:"Name"`
		Mounts []struct {
			Source      string `json:"Source"`
			Destination string `json:"Destination"`
			ReadWrite   *bool  `json:"RW"`
		} `json:"Mounts"`
		State struct {
			Status   string `json:"Status"`
			Running  bool   `json:"Running"`
			Paused   bool   `json:"Paused"`
			ExitCode int    `json:"ExitCode"`
			PID      int    `json:"Pid"`
		} `json:"State"`
		Config struct {
			Labels map[string]string `json:"Labels"`
		} `json:"Config"`
		NetworkSettings struct {
			IPAddress string `json:"IPAddress"`
			Networks  map[string]struct {
				IPAddress string `json:"IPAddress"`
			} `json:"Networks"`
		} `json:"NetworkSettings"`
	}
	if err := json.Unmarshal(output, &records); err != nil {
		return State{}, fmt.Errorf("parse inspect: %w", err)
	}
	if len(records) == 0 {
		return State{}, errors.New("container not found")
	}
	record := records[0]
	mounts := make([]Mount, 0, len(record.Mounts))
	for _, mount := range record.Mounts {
		mounts = append(mounts, Mount{
			Source:   mount.Source,
			Target:   mount.Destination,
			ReadOnly: mount.ReadWrite != nil && !*mount.ReadWrite,
		})
	}
	return State{
		Name:     strings.TrimPrefix(record.Name, "/"),
		ID:       record.ID,
		Status:   record.State.Status,
		Running:  record.State.Running,
		Paused:   record.State.Paused,
		ExitCode: record.State.ExitCode,
		PID:      record.State.PID,
		Mounts:   mounts,
		Labels:   record.Config.Labels,
		Address:  containerAddress(record.NetworkSettings.IPAddress, record.NetworkSettings.Networks),
	}, nil
}

// containerAddress picks a deterministic container IPv4 address. nerdctl keeps
// the address under NetworkSettings.Networks; legacy output also reports a flat
// IPAddress. Sorted keys avoid flapping when a container joins several networks.
func containerAddress(flat string, networks map[string]struct {
	IPAddress string `json:"IPAddress"`
}) string {
	names := make([]string, 0, len(networks))
	for name := range networks {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		if address := strings.TrimSpace(networks[name].IPAddress); address != "" && address != "<nil>" {
			return address
		}
	}
	if address := strings.TrimSpace(flat); address != "" && address != "<nil>" {
		return address
	}
	return ""
}

// Stop gracefully stops a container and removes it.
func (n *Nerdctl) Stop(ctx context.Context, name string, timeout time.Duration) error {
	seconds := int(timeout.Seconds())
	if seconds < 0 {
		seconds = 0
	}
	output, err := n.run(ctx, "stop", "--time", strconv.Itoa(seconds), name)
	if err != nil && !isMissing(err.Error()+" "+string(output)) {
		return fmt.Errorf("nerdctl stop %s: %w: %s", name, err, strings.TrimSpace(string(output)))
	}
	return n.Remove(ctx, name)
}

// Remove force-removes a container; missing containers are ignored.
func (n *Nerdctl) Remove(ctx context.Context, name string) error {
	output, err := n.run(ctx, "rm", "-f", name)
	if err != nil && !isMissing(err.Error()+" "+string(output)) {
		return fmt.Errorf("nerdctl rm %s: %w: %s", name, err, strings.TrimSpace(string(output)))
	}
	return nil
}

// Pause freezes all processes in the container.
func (n *Nerdctl) Pause(ctx context.Context, name string) error {
	output, err := n.run(ctx, "pause", name)
	if err != nil {
		return fmt.Errorf("nerdctl pause %s: %w: %s", name, err, strings.TrimSpace(string(output)))
	}
	return nil
}

// Unpause resumes a paused container.
func (n *Nerdctl) Unpause(ctx context.Context, name string) error {
	output, err := n.run(ctx, "unpause", name)
	if err != nil {
		return fmt.Errorf("nerdctl unpause %s: %w: %s", name, err, strings.TrimSpace(string(output)))
	}
	return nil
}

// Exec starts a non-interactive command in a running container. The returned
// session streams stdin/stdout; Close terminates the command.
func (n *Nerdctl) Exec(ctx context.Context, name string, opts ExecOptions) (ExecSession, error) {
	if strings.TrimSpace(name) == "" {
		return nil, errors.New("container name is required")
	}
	if len(opts.Command) == 0 {
		return nil, errors.New("exec command is required")
	}
	args := []string{"exec", "-i"}
	if opts.User != "" {
		args = append(args, "--user", opts.User)
	}
	if opts.WorkDir != "" {
		args = append(args, "--workdir", opts.WorkDir)
	}
	args = append(args, name)
	args = append(args, opts.Command...)

	cmd := exec.CommandContext(ctx, n.bin, args...)
	var stdin io.WriteCloser
	if opts.Stdin != nil {
		cmd.Stdin = opts.Stdin
	} else {
		pipe, err := cmd.StdinPipe()
		if err != nil {
			return nil, fmt.Errorf("nerdctl exec %s stdin: %w", name, err)
		}
		stdin = pipe
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		if stdin != nil {
			_ = stdin.Close()
		}
		return nil, fmt.Errorf("nerdctl exec %s stdout: %w", name, err)
	}
	cmd.Stderr = io.Discard
	if err := cmd.Start(); err != nil {
		if stdin != nil {
			_ = stdin.Close()
		}
		return nil, fmt.Errorf("nerdctl exec %s: %w", name, err)
	}
	return &execSession{cmd: cmd, stdin: stdin, stdout: stdout}, nil
}

type execSession struct {
	cmd    *exec.Cmd
	stdin  io.WriteCloser
	stdout io.ReadCloser

	waitOnce  sync.Once
	waitErr   error
	closeOnce sync.Once
}

func (s *execSession) Write(p []byte) (int, error) {
	if s.stdin == nil {
		return 0, errors.New("exec session stdin is not writable")
	}
	return s.stdin.Write(p)
}

func (s *execSession) Read(p []byte) (int, error) { return s.stdout.Read(p) }

func (s *execSession) Wait() error {
	s.waitOnce.Do(func() { s.waitErr = s.cmd.Wait() })
	return s.waitErr
}

// Close closes the streams and terminates the command. It is safe to call
// after Wait and more than once. Cleanup errors are not surfaced because the
// process may already have exited.
func (s *execSession) Close() error {
	s.closeOnce.Do(func() {
		if s.stdin != nil {
			_ = s.stdin.Close()
		}
		_ = s.stdout.Close()
		if s.cmd.Process != nil {
			_ = s.cmd.Process.Kill()
		}
		s.Wait()
	})
	return nil
}

func parseExitCode(status string) int {
	open := strings.IndexByte(status, '(')
	closeIndex := strings.IndexByte(status, ')')
	if open < 0 || closeIndex <= open {
		return 0
	}
	value, err := strconv.Atoi(strings.TrimSpace(status[open+1 : closeIndex]))
	if err != nil {
		return 0
	}
	return value
}

func isMissing(text string) bool {
	lower := strings.ToLower(text)
	return strings.Contains(lower, "no such container") || strings.Contains(lower, "not found")
}
