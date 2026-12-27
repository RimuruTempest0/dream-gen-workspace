package main

import (
	"github.com/wailsapp/wails/v2/pkg/runtime"
	"imageworkbench/internal/core"
)

// 外部工具连接 (0.9.17; internal/core/mcp.go). Every change answers with the settings
// as they are now, including whether the port could be opened.
func (a *App) MCPSettings() (core.MCPSettings, error) {
	answer, e := a.mcp.Settings()
	return shown(a, answer), e
}

func (a *App) changedMCP(e error) (core.MCPSettings, error) {
	if e != nil {
		return core.MCPSettings{}, e
	}
	a.mcp.Sync()
	return a.mcp.Settings()
}
func (a *App) SetMCPEnabled(on bool) (core.MCPSettings, error) {
	answer, e := a.changedMCP(a.service.SetMCPEnabled(on))
	return shown(a, answer), e
}
func (a *App) SetMCPPort(port int) (core.MCPSettings, error) {
	answer, e := a.changedMCP(a.service.SetMCPPort(port))
	return shown(a, answer), e
}
func (a *App) SetMCPLimits(perRequest, daily int) (core.MCPSettings, error) {
	answer, e := a.changedMCP(a.service.SetMCPLimits(perRequest, daily))
	return shown(a, answer), e
}

// SetMCPConfirm turns “ask before each generation” on or off; MCPPending is what
// waits for the user and AnswerMCPRequest the yes or no (core/mcp_confirm.go).
func (a *App) SetMCPConfirm(on bool) (core.MCPSettings, error) {
	answer, e := a.changedMCP(a.service.SetMCPConfirm(on))
	return shown(a, answer), e
}
func (a *App) MCPPending() ([]core.MCPPendingRequest, error) {
	answer, e := a.service.MCPPending()
	return shown(a, answer), e
}
func (a *App) AnswerMCPRequest(requestID, rev string, approve bool) error {
	return a.service.AnswerMCPRequest(requestID, rev, approve)
}

// ChooseMCPFolder asks for a folder to allow; empty when the dialog is closed.
func (a *App) ChooseMCPFolder() (string, error) {
	return runtime.OpenDirectoryDialog(a.ctx, runtime.OpenDialogOptions{Title: a.msg("mcp.dialog.folder")})
}
func (a *App) AddMCPFolder(path string) (core.MCPSettings, error) {
	answer, e := a.changedMCP(a.service.AddMCPFolder(path))
	return shown(a, answer), e
}
func (a *App) RemoveMCPFolder(path string) (core.MCPSettings, error) {
	answer, e := a.changedMCP(a.service.RemoveMCPFolder(path))
	return shown(a, answer), e
}

// MCPToken is the token in plain text, asked for only to show or copy it.
func (a *App) MCPToken() (string, error) { return a.service.MCPToken() }
func (a *App) RegenerateMCPToken() (core.MCPSettings, error) {
	answer, e := a.changedMCP(a.service.RegenerateMCPToken())
	return shown(a, answer), e
}
