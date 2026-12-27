package main

import (
	"imageworkbench/internal/core"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// 视频卡片 on the canvas (0.9.18; internal/core/canvas_gencard_video.go). The
// states of its requests are CanvasClipStates, a download that failed is fetched
// again with RetryClipDownload.

// PlanCardClip is free: what the card would send and what it would cost.
func (a *App) PlanCardClip(canvasID, cardID string) (core.CardClipPlan, error) {
	answer, e := a.service.PlanCardClip(canvasID, cardID)
	return shown(a, answer), e
}

// GenerateCardClip queues the paid request the person confirmed; token is the
// plan's.
func (a *App) GenerateCardClip(canvasID, cardID, requestID, token string) error {
	return a.service.GenerateCardClip(canvasID, cardID, requestID, token)
}

// ChooseClipPath asks where to save a video ("" when the person cancels).
func (a *App) ChooseClipPath(name string) (string, error) {
	return runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{
		Title:           a.msg("genVideo.dialog.save"),
		DefaultFilename: sanitizeExportFilename(name, ".mp4"),
		Filters:         []runtime.FileFilter{{DisplayName: a.msg("app.filter.film"), Pattern: "*.mp4"}},
	})
}

func (a *App) ExportClipToPath(clipID, path string) error {
	return a.service.ExportClipToPath(clipID, path)
}
