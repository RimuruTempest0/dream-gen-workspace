//go:build !windows

package core

import (
	"errors"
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
