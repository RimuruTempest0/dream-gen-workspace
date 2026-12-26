//go:build desktopqa

package main

import (
	"imageworkbench/internal/core"
	"path/filepath"
)

// StartTestBlockedUpgradeCopy switches the QA instance to the data folder of an
// older program whose copy before the update fails, as a first start of this
// version would find it. The page says so once, after it is loaded again.
func (a *App) StartTestBlockedUpgradeCopy() error {
	if e := a.ResetDesktopQA(); e != nil {
		return e
	}
	root := filepath.Join(filepath.Dir(a.service.Root()), "qa-data-"+core.NewID())
	if e := core.WriteTestBlockedDataFolder(root); e != nil {
		return e
	}
	next, e := core.NewService(root)
	if e != nil {
		return e
	}
	next.InheritProductBrowser(a.service)
	a.mcp.Stop()
	a.service.Close()
	a.service = next
	a.service.SetAgentExecutable(filepath.Join(a.configRoot, "agent", "claude-code", "claude.exe"))
	if e = a.service.LoadLicense(a.configRoot); e != nil {
		return e
	}
	a.startup(a.ctx)
	return nil
}
