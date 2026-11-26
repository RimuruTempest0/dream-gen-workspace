//go:build windows

package core

import (
	"os/exec"
	"syscall"
)

// configureHiddenCommand keeps a console program from opening a window.
func configureHiddenCommand(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
}
