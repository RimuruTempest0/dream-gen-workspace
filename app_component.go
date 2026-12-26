package main

import "imageworkbench/internal/core"

// 成片组件: the ffmpeg of the 成片, downloaded when the program has none (see
// internal/core/component.go). DownloadComponent returns at once; the page
// watches it with ComponentStatus.
func (a *App) ComponentStatus() core.ComponentStatus { return a.service.ComponentStatus() }
func (a *App) DownloadComponent() (core.ComponentStatus, error) {
	return a.service.DownloadComponent()
}
func (a *App) CancelComponentDownload() core.ComponentStatus {
	return a.service.CancelComponentDownload()
}
