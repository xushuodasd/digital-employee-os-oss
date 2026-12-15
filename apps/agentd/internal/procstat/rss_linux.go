//go:build linux

package procstat

import "syscall"

// MaxRSSBytes returns the peak resident set size of the current process.
func MaxRSSBytes() int64 {
	var usage syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &usage); err != nil {
		return 0
	}
	return usage.Maxrss * 1024
}
