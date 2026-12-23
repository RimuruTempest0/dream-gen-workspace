//go:build !windows

package core

import (
	"errors"
	"os"
	"path/filepath"
)

var errNotLocalPath = errors.New("not a local absolute path")

func localPath(path string) bool { return filepath.IsAbs(path) }

func realPath(path string) (string, error) {
	if !localPath(path) {
		return "", errNotLocalPath
	}
	return filepath.EvalSymlinks(path)
}

func openedPath(f *os.File) (string, error) { return realPath(f.Name()) }

func samePath(a, b string) bool { return a == b }

// renameNew renames from to to and fails when to already exists.
func renameNew(from, to string) error {
	if e := os.Link(from, to); e != nil {
		return e
	}
	return os.Remove(from)
}
