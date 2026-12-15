//go:build darwin

package procstat

import "syscall"

// MaxRSSBytes returns the peak resident set size of the current process.
// Darwin reports ru_maxrss in bytes.
func MaxRSSBytes() int64 {
	var usage syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &usage); err != nil {
		return 0
	}
	return usage.Maxrss
}
