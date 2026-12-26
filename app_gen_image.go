package main

import "imageworkbench/internal/core"

// 出图卡片 on the canvas (0.9.18; internal/core/canvas_gencard_image.go). The
// states of its requests are CanvasImageStates.

func (a *App) PlanCardImage(canvasID, cardID string) (core.CardImagePlan, error) {
	answer, e := a.service.PlanCardImage(canvasID, cardID)
	return shown(a, answer), e
}

// GenerateCardImage sends a request that is on the saved card, after the person
// confirmed it.
func (a *App) GenerateCardImage(canvasID, cardID, requestID string) error {
	return a.service.GenerateCardImage(canvasID, cardID, requestID)
}

// ReleaseCardImage stops what of a request is not sent yet.
func (a *App) ReleaseCardImage(canvasID, cardID, requestID string) error {
	return a.service.ReleaseCardImage(canvasID, cardID, requestID)
}

// RecoverCardImage downloads made pictures again; nothing is charged.
func (a *App) RecoverCardImage(canvasID, cardID, requestID string) error {
	return a.service.RecoverCardImage(canvasID, cardID, requestID)
}
