package runtime

import (
	"errors"
	"io"
	"os"
	"os/exec"
	"sort"
	"strings"
	"syscall"
)

// buildCommand prepares an OS process for a workload in its own process group so
// that signals reach the whole tree.
func buildCommand(spec Spec) *exec.Cmd {
	cmd := exec.Command(spec.Command[0], spec.Command[1:]...)
	cmd.Env = mergeEnv(spec.Env)
	cmd.Dir = spec.WorkDir
	cmd.Stdout = io.Discard
	cmd.Stderr = io.Discard
	attr := &syscall.SysProcAttr{Setpgid: true}
	setParentDeathSignal(attr)
	cmd.SysProcAttr = attr
	return cmd
}

// inheritedEnvKeys lists the non-sensitive host variables that workloads may
// inherit from the node process. Everything else, including the internal API
// token and provider secrets, stays out of the workload environment.
var inheritedEnvKeys = map[string]struct{}{
	"PATH":   {},
	"HOME":   {},
	"TERM":   {},
	"TMPDIR": {},
	"TEMP":   {},
	"TMP":    {},
	"LANG":   {},
	"LC_ALL": {},
	"TZ":     {},
}

func mergeEnv(extra map[string]string) []string {
	overridden := make(map[string]struct{}, len(extra))
	for key := range extra {
		overridden[strings.ToUpper(key)] = struct{}{}
	}
	env := make([]string, 0, len(inheritedEnvKeys)+len(extra))
	for _, item := range os.Environ() {
		key := item
		if idx := strings.IndexByte(item, '='); idx >= 0 {
			key = item[:idx]
		}
		upper := strings.ToUpper(key)
		if _, overridden := overridden[upper]; overridden {
			continue
		}
		if _, inherited := inheritedEnvKeys[upper]; !inherited {
			continue
		}
		env = append(env, item)
	}
	keys := make([]string, 0, len(extra))
	for key := range extra {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		env = append(env, key+"="+extra[key])
	}
	return env
}

func signalProcessGroup(pid int, signal syscall.Signal) error {
	if pid <= 0 {
		return nil
	}
	err := syscall.Kill(-pid, signal)
	if err != nil && !errors.Is(err, syscall.ESRCH) {
		return err
	}
	return nil
}
