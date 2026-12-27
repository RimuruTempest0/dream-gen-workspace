package core

import (
	"encoding/json"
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

// Nor does the hosted edition show an address of one of those lines anywhere.
// Stored texts carry them (Go's network errors quote the whole URL, services
// name themselves in their refusals), and so does what a task keeps of its
// request. The page is served them through OnPage and OnPageText, the files
// written from them through hideLines, all by the log's rule
// (providerAddresses, logs.go), so that what was stored before is hidden too.

// OnPage is v as the page may be served it. In the hosted edition every text in
// it has the addresses of the provider's lines replaced by the log's words;
// otherwise, and where it names none, it is v itself. v is not changed: it may
// be what the program works with.
func OnPage[T any](s *Service, v T) T {
	hide := s.lineAddresses()
	if len(hide.hosts) == 0 {
		return v
	}
	b, e := json.Marshal(v)
	if e != nil || !hide.finds(b) {
		return v
	}
	// A record that cannot be copied is not served rather than served as it is.
	var out, none T
	plain, e := hide.value(json.RawMessage(b))
	if e != nil {
		return none
	}
	if b, e = json.Marshal(plain); e != nil || json.Unmarshal(b, &out) != nil {
		return none
	}
	return out
}

// OnPageText is OnPage for the text of a refused call.
func (s *Service) OnPageText(text string) string { return s.lineAddresses().known(text) }

// hideLines is OnPage for the rows of a file the program writes.
func (s *Service) hideLines(rows [][]string) {
	hide := s.lineAddresses()
	for _, row := range rows {
		for i := range row {
			row[i] = hide.known(row[i])
		}
	}
}

// lineAddresses is providerAddresses for a caller that does not hold the lock.
func (s *Service) lineAddresses() mcpScrubber {
	if productLine == "" {
		return mcpScrubber{}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.store.providerAddresses(s.Language())
}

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
