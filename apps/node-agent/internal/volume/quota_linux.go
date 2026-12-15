//go:build linux

package volume

import (
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
)

func applyQuota(path string, projectID uint32, byteLimit, inodeLimit int64) (hard bool, mode string) {
	if err := tryXFSQuota(path, projectID, byteLimit, inodeLimit); err != nil {
		return false, "soft"
	}
	return true, "xfs-project"
}

func tryXFSQuota(path string, projectID uint32, byteLimit, inodeLimit int64) error {
	if _, err := exec.LookPath("xfs_quota"); err != nil {
		return err
	}
	projectFile := "/etc/projects"
	projidFile := "/etc/projid"
	name := fmt.Sprintf("deos-%d", projectID)
	if err := upsertLine(projectFile, strconv.FormatUint(uint64(projectID), 10)+":"+path); err != nil {
		return err
	}
	if err := upsertLine(projidFile, name+":"+strconv.FormatUint(uint64(projectID), 10)); err != nil {
		return err
	}
	mount := findMount(path)
	if mount == "" {
		return fmt.Errorf("no mount for %s", path)
	}
	script := fmt.Sprintf(
		"project -s -p %s %d\nlimit -p bhard=%d ihard=%d %d\n",
		path, projectID, byteLimit, inodeLimit, projectID,
	)
	cmd := exec.Command("xfs_quota", "-x", "-c", script, mount)
	output, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("xfs_quota: %w: %s", err, strings.TrimSpace(string(output)))
	}
	return nil
}

func upsertLine(path, line string) error {
	existing, _ := os.ReadFile(path)
	prefix := strings.SplitN(line, ":", 2)[0] + ":"
	lines := strings.Split(string(existing), "\n")
	out := make([]string, 0, len(lines)+1)
	replaced := false
	for _, current := range lines {
		trimmed := strings.TrimSpace(current)
		if trimmed == "" {
			continue
		}
		if strings.HasPrefix(trimmed, prefix) {
			out = append(out, line)
			replaced = true
			continue
		}
		out = append(out, trimmed)
	}
	if !replaced {
		out = append(out, line)
	}
	return os.WriteFile(path, []byte(strings.Join(out, "\n")+"\n"), 0o644)
}

func findMount(path string) string {
	raw, err := os.ReadFile("/proc/mounts")
	if err != nil {
		return ""
	}
	best := ""
	for _, line := range strings.Split(string(raw), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 3 || fields[2] != "xfs" {
			continue
		}
		mount := fields[1]
		if strings.HasPrefix(path, mount) && len(mount) > len(best) {
			best = mount
		}
	}
	return best
}

func chownWorkspace(path string) error {
	return syscall.Chown(path, workspaceUID, workspaceGID)
}

func chownWorkspaceEntry(root *os.Root, name string) error {
	return root.Lchown(name, workspaceUID, workspaceGID)
}
