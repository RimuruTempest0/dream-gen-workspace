//go:build windows

package core

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

var errNotLocalPath = errors.New("not a local absolute path")

// localPath reports whether path is a plain absolute path on a drive: no UNC or
// device path (\\server, \\?\, \\.\) and no colon after the drive (a file's
// alternate stream).
func localPath(path string) bool {
	path = filepath.FromSlash(path)
	return filepath.IsAbs(path) && len(path) >= 3 && path[1] == ':' && path[2] == '\\' && !strings.Contains(path[2:], ":") && !strings.ContainsRune(path, 0)
}

// realPath is the path Windows really opens for an existing file or folder:
// symbolic links, junctions, substituted drives and short names are followed.
// filepath.EvalSymlinks does not follow junctions (since Go 1.23), so it cannot
// decide whether a path stays inside a folder.
func realPath(path string) (string, error) {
	if !localPath(path) {
		return "", errNotLocalPath
	}
	name, e := windows.UTF16PtrFromString(filepath.Clean(path))
	if e != nil {
		return "", e
	}
	h, e := windows.CreateFile(name, 0, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if e != nil {
		return "", e
	}
	defer windows.CloseHandle(h)
	return handlePath(h)
}

// holdPath opens an existing file or folder so that until release neither it nor
// a folder above it can be renamed or deleted, and returns its real path. Files
// inside a folder held this way are written as usual.
func holdPath(path string) (string, func(), error) {
	name, e := windows.UTF16PtrFromString(path)
	if e != nil {
		return "", nil, e
	}
	h, e := windows.CreateFile(name, windows.FILE_LIST_DIRECTORY, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if e != nil {
		return "", nil, e
	}
	real, e := handlePath(h)
	if e != nil {
		windows.CloseHandle(h)
		return "", nil, e
	}
	return real, func() { windows.CloseHandle(h) }, nil
}

// handlePath is the real path of an open file, so the file that is read is the
// one that was checked.
func handlePath(h windows.Handle) (string, error) {
	buf := make([]uint16, 512)
	for {
		n, e := windows.GetFinalPathNameByHandle(h, &buf[0], uint32(len(buf)), 0)
		if e != nil {
			return "", e
		}
		if int(n) < len(buf) {
			break
		}
		buf = make([]uint16, n+1)
	}
	path := strings.TrimPrefix(windows.UTF16ToString(buf), `\\?\`)
	if !localPath(path) { // a network share behind a drive letter: \\?\UNC\…
		return "", errNotLocalPath
	}
	return path, nil
}

// openedPath is the real path of an open file or folder.
func openedPath(f *os.File) (string, error) { return handlePath(windows.Handle(f.Fd())) }

var compareStringOrdinal = windows.NewLazySystemDLL("kernel32.dll").NewProc("CompareStringOrdinal")

// samePath reports whether two names are the same to the file system: case is
// ignored the way Windows ignores it (strings.EqualFold also equates letters NTFS
// keeps apart, such as the Kelvin sign and k).
func samePath(a, b string) bool {
	x, e := windows.UTF16FromString(a)
	if e != nil {
		return false
	}
	y, e := windows.UTF16FromString(b)
	if e != nil {
		return false
	}
	r, _, _ := compareStringOrdinal.Call(uintptr(unsafe.Pointer(&x[0])), uintptr(len(x)-1), uintptr(unsafe.Pointer(&y[0])), uintptr(len(y)-1), 1)
	return r == 2 // CSTR_EQUAL
}

// renameNew renames from to to and fails when to already exists.
func renameNew(from, to string) error {
	f, e := windows.UTF16PtrFromString(from)
	if e != nil {
		return e
	}
	t, e := windows.UTF16PtrFromString(to)
	if e != nil {
		return e
	}
	return windows.MoveFileEx(f, t, 0)
}
