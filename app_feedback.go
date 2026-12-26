package main

import (
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"
	"imageworkbench/internal/core"
)

// 问题反馈 on a 套图 and its 反馈包 (#14).

func (a *App) GetSuiteFeedback(runID string) (core.SuiteFeedback, error) {
	answer, e := a.service.GetSuiteFeedback(runID)
	return shown(a, answer), e
}
func (a *App) SaveSuiteFeedback(v core.SuiteFeedback) (core.SuiteFeedback, error) {
	answer, e := a.service.SaveSuiteFeedback(v)
	return shown(a, answer), e
}

// GetFeedbackImages lists the suite's cards and versions for 逐张核验.
func (a *App) GetFeedbackImages(runID string) ([]core.FeedbackImage, error) {
	answer, e := a.service.GetFeedbackImages(runID)
	return shown(a, answer), e
}
func (a *App) PreviewFeedbackPackage(runID string) (core.FeedbackPackagePreview, error) {
	answer, e := a.service.PreviewFeedbackPackage(runID)
	return shown(a, answer), e
}

// ChooseFeedbackPath asks where to save the 反馈包: the desktop by default.
func (a *App) ChooseFeedbackPath() (string, error) {
	name := a.msg("app.feedback.filename", "time", time.Now().Format("20060102-1504"))
	return runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{Title: a.msg("app.dialog.feedback"), DefaultDirectory: desktopDir(), DefaultFilename: name, Filters: []runtime.FileFilter{{DisplayName: a.msg("app.filter.feedback"), Pattern: "*.zip"}}})
}

// ExportFeedbackPackageToPath writes the suite's 反馈包 (no keys or line
// addresses), sending "feedback:progress" as each image is packed. The image
// queue keeps running meanwhile.
func (a *App) ExportFeedbackPackageToPath(runID, path string) error {
	return a.service.ExportFeedbackPackageWithProgress(runID, path, func(p core.FeedbackPackageProgress) {
		runtime.EventsEmit(a.ctx, "feedback:progress", p)
	})
}
