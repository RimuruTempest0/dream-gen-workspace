package core

import "golang.org/x/sys/windows"

// volumeFreeBytes is how much this user may still write on dir's volume.
func volumeFreeBytes(dir string) (uint64, bool) {
	path, e := windows.UTF16PtrFromString(dir)
	if e != nil {
		return 0, false
	}
	var free, total, totalFree uint64
	if windows.GetDiskFreeSpaceEx(path, &free, &total, &totalFree) != nil {
		return 0, false
	}
	return free, true
}
