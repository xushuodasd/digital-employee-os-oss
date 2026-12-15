//go:build !linux && !darwin

package runtime

import (
	"fmt"
	"syscall"
)

func setParentDeathSignal(attr *syscall.SysProcAttr) {}

func readRSSBytes(pid int) (int64, error) {
	return 0, fmt.Errorf("rss sampling is unsupported on this platform")
}
