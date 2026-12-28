package main

import (
	"github.com/wailsapp/wails/v2/pkg/runtime"

	"imageworkbench/internal/core"
)

// The 协作助手 on the canvas and speech (0.9.18; internal/core/assist.go,
// speech.go). The text of a reply also arrives as assist:delta events while it
// is being written (attached in startup).

func (a *App) AssistSettings() core.AssistSettings { return shown(a, a.service.AssistSettings()) }

// SetAssistSettings also tells the page: the line chosen here reads the
// 音频卡片 too, so an open composer asks again.
func (a *App) SetAssistSettings(prefs core.AssistPrefs) (core.AssistSettings, error) {
	settings, e := a.service.SetAssistSettings(prefs)
	if e == nil && a.ctx != nil {
		runtime.EventsEmit(a.ctx, "assist:settings")
	}
	return shown(a, settings), e
}

// AssistStep is one request to the language model; CancelAssist stops it, and a
// reading or a recognition, by the request id the page made.
func (a *App) AssistStep(in core.AssistStepInput) (core.AssistReply, error) {
	answer, e := a.service.AssistStep(in)
	return shown(a, answer), e
}
func (a *App) CancelAssist(requestID string) { a.service.CancelAssist(requestID) }

func (a *App) AssistSpeak(requestID, text, voice string) (core.AssistSound, error) {
	answer, e := a.service.AssistSpeak(requestID, text, voice)
	return shown(a, answer), e
}
func (a *App) AssistTranscribe(requestID, wavBase64 string) (string, error) {
	return a.service.AssistTranscribe(requestID, wavBase64)
}

// AssistKeepPicture takes a picture the page made (frames of a video) for the
// language model; a tool result names it by the id returned (assist.go).
func (a *App) AssistKeepPicture(dataBase64 string) (string, error) {
	return a.service.AssistKeepPicture(dataBase64)
}

// AssistCheckVideoPrompt says what is wrong with the form of a 视频卡片's prompt
// for the video model the canvas uses, "" when nothing is or there is nothing to
// check (internal/core/assist_video_prompt.go).
func (a *App) AssistCheckVideoPrompt(canvasID, prompt string, pictures, seconds int) (string, error) {
	answer, e := a.service.AssistCheckVideoPrompt(canvasID, prompt, pictures, seconds)
	return shown(a, answer), e
}

// 历史对话: what the panel showed of a canvas's conversations, kept in this
// computer's data (internal/core/assist_chat.go).
func (a *App) AssistChats(canvasID string) ([]core.AssistChatSummary, error) {
	list, e := a.service.AssistChats(canvasID)
	return shown(a, list), e
}
func (a *App) AssistChat(canvasID, id string) (core.AssistChat, error) {
	chat, e := a.service.AssistChat(canvasID, id)
	return shown(a, chat), e
}
func (a *App) SaveAssistChat(chat core.AssistChat) (core.AssistChatSummary, error) {
	kept, e := a.service.SaveAssistChat(chat)
	return shown(a, kept), e
}
func (a *App) DeleteAssistChat(canvasID, id string) error {
	return a.service.DeleteAssistChat(canvasID, id)
}

// AssistToolNames lets a test compare the model's tools with the page's.
func (a *App) AssistToolNames() []string { return a.service.AssistToolNames() }
