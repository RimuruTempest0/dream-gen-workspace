package core

import (
	"strings"

	"imageworkbench/internal/i18n"
)

// What the hosted edition (托管版: hostedLocked, in any state of its licence)
// does without, and says differently.
//
// It runs on the provider's keys and its customer sees nothing behind them. The
// assistant, reading aloud, speech recognition and 音频卡片 would spend the
// provider's language model and speech keys, and nothing in the program limits
// that use: until it is metered, the hosted edition has none of them. Every way
// to such a request passes assistLineLocked, speechLineLocked or
// planAudioLocked, and each refuses there, before anything is sent.

// askProviderLocked puts the stored reasons of clip requests into the hosted
// edition's words: its customer has no console of the video model to look into,
// so the provider looks. It is done on reading, because a reason may have been
// written before the licence was there (at start, or before it was imported).
func (s *Service) askProviderLocked(tasks map[string][]VideoTask) {
	if !s.hostedLocked() {
		return
	}
	for _, list := range tasks {
		for i := range list {
			list[i].Error = askProvider(list[i].Error)
		}
	}
}

// askProvider swaps the video model's console for the provider, in whatever
// language the reason was stored.
func askProvider(text string) string {
	for _, lang := range i18n.Languages {
		provider := i18n.T(lang, "video.check.provider")
		text = strings.ReplaceAll(text, i18n.T(lang, "video.check.console"), provider)
		text = strings.ReplaceAll(text, i18n.T(lang, "video.check.ownConsole"), provider)
	}
	return text
}
