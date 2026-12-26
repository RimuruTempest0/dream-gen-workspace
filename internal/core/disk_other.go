//go:build !windows

package core

// volumeFreeBytes is not asked outside Windows.
func volumeFreeBytes(string) (uint64, bool) { return 0, false }
