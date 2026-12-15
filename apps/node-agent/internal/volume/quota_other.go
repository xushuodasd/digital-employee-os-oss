//go:build !linux

package volume

import "os"

func applyQuota(path string, projectID uint32, byteLimit, inodeLimit int64) (hard bool, mode string) {
	return false, "soft"
}

func chownWorkspace(path string) error {
	return nil
}

func chownWorkspaceEntry(root *os.Root, name string) error {
	return nil
}
