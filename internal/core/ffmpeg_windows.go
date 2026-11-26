//go:build windows

package core

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
)

// configureHiddenCommand keeps a console program from opening a window.
func configureHiddenCommand(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
}

// systemFontsDir is where Windows keeps its fonts.
func systemFontsDir() string {
	root := os.Getenv("SystemRoot")
	if root == "" {
		root = os.Getenv("WINDIR")
	}
	if root == "" {
		root = `C:\Windows`
	}
	return filepath.Join(root, "Fonts")
}
