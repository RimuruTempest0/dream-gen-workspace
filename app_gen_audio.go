package main

import "imageworkbench/internal/core"

// The 音频卡片 on the canvas (0.9.18; internal/core/canvas_gencard_audio.go). A
// finished recording is played from /media/audio/<id>.

// PlanCardAudio is free: what reading the saved card aloud would send.
func (a *App) PlanCardAudio(canvasID, cardID string) (core.CardAudioPlan, error) {
	answer, e := a.service.PlanCardAudio(canvasID, cardID)
	return shown(a, answer), e
}

// GenerateCardAudio asks for the reading the customer confirmed. An error means
// nothing was sent.
func (a *App) GenerateCardAudio(canvasID, cardID, requestID, token string) error {
	return a.service.GenerateCardAudio(canvasID, cardID, requestID, token)
}

func (a *App) CanvasAudioStates(requestIDs []string) ([]core.CardAudioState, error) {
	answer, e := a.service.CanvasAudioStates(requestIDs)
	return shown(a, answer), e
}

// ExportAudioToPath saves a recording to the .wav file the customer chose.
func (a *App) ExportAudioToPath(id, path string) error {
	return a.service.ExportAudioToPath(id, path)
}
