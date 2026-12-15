//go:build !linux && !darwin

package procstat

// MaxRSSBytes is unavailable on this platform.
func MaxRSSBytes() int64 {
	return 0
}
