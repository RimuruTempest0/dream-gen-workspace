package core

// The 音频卡片 (0.9.18): planning a reading (free), asking for it, and how each
// request stands. A reading is one call to the language model service's speech
// endpoint (speech.go). It is billed, so it is made once: nothing here ever
// sends a request a second time, and one whose answer did not come back is
// "unknown", not failed. The records and files are in audio_store.go.

import (
	"context"
	"errors"
	"fmt"
	"hash/fnv"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// audioJobLimit bounds one reading: the service makes up to half an hour of
// sound in one request.
var audioJobLimit = 10 * time.Minute

// audioJobs are the readings being asked for now; the maps are guarded by
// Service.mu.
type audioJobs struct {
	running map[string]bool // by record id
	// unsaved are ended readings whose record could not be written, by record id:
	// what is told, played and saved until it can be (settleAudiosLocked).
	unsaved map[string]CardAudio
	wg      sync.WaitGroup
}

// CardAudioLine is the language model service a reading goes to.
type CardAudioLine struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Model string `json:"model"`
	// Managed is set for a line of the customer licence (its name is shown
	// translated).
	Managed string `json:"managed"`
}

// CardAudioPlan is what sending an 音频卡片 would do, for the composer and the
// confirmation. Blocked says why it cannot be sent; Token goes back to
// GenerateCardAudio.
type CardAudioPlan struct {
	Line CardAudioLine `json:"line"`
	// Characters of the words to read aloud; Billed counts them the way the
	// service does (a Chinese character twice).
	Characters int    `json:"characters"`
	Billed     int    `json:"billed"`
	Voice      string `json:"voice"`
	Blocked    string `json:"blocked"`
	Token      string `json:"token"`
	// Repeat: the card's newest request was made of exactly this.
	Repeat bool `json:"repeat"`
}

// CardAudioState is how a request stands: "waiting", "done" (AudioID, Seconds),
// "failed", "unknown" (may have been charged) or "unsent" (never queued).
type CardAudioState struct {
	RequestID string  `json:"requestID"`
	State     string  `json:"state"`
	AudioID   string  `json:"audioID,omitempty"`
	Seconds   float64 `json:"seconds,omitempty"`
	Error     string  `json:"error,omitempty"`
	StartedAt string  `json:"startedAt,omitempty"`
}

func (s *Service) audioCardLocked(canvasID, cardID string) (Canvas, CanvasCard, error) {
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		return c, CanvasCard{}, e
	}
	for _, card := range c.Cards {
		if card.ID == cardID && card.Kind == cardAudioGen {
			return c, card, nil
		}
	}
	return c, CanvasCard{}, s.fail("genAudio.err.card")
}

// planAudioLocked works out a reading of the saved canvas: the plan, the line it
// goes to and the words.
func (s *Service) planAudioLocked(c Canvas, card CanvasCard) (CardAudioPlan, assistLine, string) {
	text := s.genSentText(c, card)
	plan := CardAudioPlan{Characters: utf8.RuneCountInString(text), Billed: billedCharacters(text), Voice: card.Voice}
	if s.hostedLocked() {
		plan.Blocked = s.msg("genAudio.err.hosted")
		return plan, assistLine{}, text
	}
	// The line of the 协作助手 when usable, else the first usable one.
	conn, key, e := s.speechLineLocked()
	if e != nil {
		plan.Blocked = e.Error()
		return plan, assistLine{}, text
	}
	plan.Line = CardAudioLine{ID: conn.ID, Name: conn.Name, Model: conn.Model, Managed: conn.Managed}
	_, texts := c.genInputs(card.ID)
	// The service also takes at most 64 KiB in a request; speechMaxBilled
	// characters stay under that however they are escaped.
	switch {
	case strings.TrimSpace(text) == "":
		plan.Blocked = s.msg("genAudio.block.empty")
	case slices.ContainsFunc(texts, func(t CanvasCard) bool { return strings.TrimSpace(t.Text) == "" }):
		plan.Blocked = s.msg("genAudio.block.emptyRef")
	case plan.Billed > speechMaxBilled:
		plan.Blocked = s.msg("genAudio.block.long", "max", speechMaxBilled, "billed", plan.Billed)
	case s.assist.noReading[speechKey(conn)]:
		plan.Blocked = s.msg("genAudio.err.noSpeech")
	default:
		h := fnv.New64a()
		fmt.Fprintf(h, "%s\x00%s\x00%s\x00%s", conn.ID, conn.BaseURL, card.Voice, text)
		plan.Token = fmt.Sprintf("%016x", h.Sum64())
	}
	return plan, assistLine{conn, key}, text
}

// PlanCardAudio says what reading a card aloud would send. It is free and reads
// the saved canvas, so the page saves first.
func (s *Service) PlanCardAudio(canvasID, cardID string) (CardAudioPlan, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, card, e := s.audioCardLocked(canvasID, cardID)
	if e != nil {
		return CardAudioPlan{}, e
	}
	plan, _, _ := s.planAudioLocked(c, card)
	if plan.Blocked == "" {
		plan.Repeat, e = s.repeatLocked(cardAudioRecords, c.ID, card.ID, plan.Token)
	}
	return plan, e
}

// GenerateCardAudio asks for the reading the customer confirmed (token). The
// request id must be on the card of the saved canvas already. An error means
// nothing was sent; how the request then goes is told by CanvasAudioStates. The
// same request id twice is one reading.
func (s *Service) GenerateCardAudio(canvasID, cardID, requestID, token string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx.Err() != nil {
		return s.fail("genAudio.err.closing")
	}
	if !validCanvasID(requestID) {
		return s.fail("genAudio.err.notRecorded")
	}
	found, e := s.audiosByRequest([]string{requestID})
	if e != nil {
		return e
	}
	if a, ok := found[requestID]; ok {
		if a.CanvasID != canvasID || a.CardID != cardID {
			return s.fail("genAudio.err.notRecorded")
		}
		return nil
	}
	c, card, e := s.audioCardLocked(canvasID, cardID)
	if e != nil {
		return e
	}
	if !slices.Contains(card.AudioRequests, requestID) {
		return s.fail("genAudio.err.notRecorded")
	}
	plan, line, text := s.planAudioLocked(c, card)
	if plan.Blocked != "" {
		return errors.New(plan.Blocked)
	}
	if plan.Token != token {
		return s.fail("genAudio.err.changed")
	}
	// The record first: if the program ends from here on, the request is known.
	a := CardAudio{ID: NewID(), CanvasID: c.ID, CardID: card.ID, RequestID: requestID, Status: audioRunning, Voice: card.Voice, PlanToken: token, CreatedAt: Now()}
	if e = s.store.Put(audioKind, a.ID, a); e != nil {
		return e
	}
	if s.readings.running == nil {
		s.readings.running = map[string]bool{}
	}
	s.readings.running[a.ID] = true
	s.readings.wg.Add(1)
	ctx, cancel := context.WithTimeout(s.langCtx(s.ctx), audioJobLimit)
	// The folder cannot be moved or replaced while a reading is running.
	go s.readCardAloud(ctx, cancel, a, s.assistClientLocked(), line, text, s.store, s.media.epoch.Load())
	return nil
}

// readCardAloud makes the one call of a reading and writes down how it went.
func (s *Service) readCardAloud(ctx context.Context, cancel context.CancelFunc, a CardAudio, client *http.Client, line assistLine, text string, st *Store, epoch int64) {
	defer s.readings.wg.Done()
	defer cancel()
	started := time.Now()
	sound, e := speechSynthesizeUpTo(ctx, client, line.c, line.key, text, a.Voice, speechMaxReading)
	s.speechDone(speechTTS, line.c, started, e)
	var problem error
	if e == nil {
		var seconds float64
		if seconds, problem = wavSeconds(sound); problem == nil {
			problem = s.writeAudio(st.Root, audioFile(a.ID), sound, epoch)
		}
		if problem == nil {
			a.Status, a.File, a.Bytes, a.Seconds = audioDone, audioFile(a.ID), int64(len(sound)), seconds
		} else {
			a.Status, a.Error = audioFailed, s.msg("genAudio.err.save")
		}
	} else {
		a.Status, a.Error = s.audioFailure(e)
	}
	a.FinishedAt = Now()
	s.mu.Lock()
	if problem != nil {
		_ = st.appendLog("error", "app", a.RequestID, s.msg("genAudio.log.save", "error", s.errText(problem)))
	}
	// The request may be paid for: how it ended is not let go of.
	if err := st.Put(audioKind, a.ID, a); err != nil {
		if s.readings.unsaved == nil {
			s.readings.unsaved = map[string]CardAudio{}
		}
		s.readings.unsaved[a.ID] = a
		_ = st.appendLog("error", "app", a.RequestID, s.msg("genAudio.log.record", "error", s.errText(err)))
	}
	delete(s.readings.running, a.ID)
	s.mu.Unlock()
	if s.emit != nil {
		s.emit()
	}
}

// audioFailure is the state and the sentence of a reading that did not come.
func (s *Service) audioFailure(e error) (string, string) {
	var se *speechError
	refused := errors.As(e, &se) && se.Stage == speechRefused
	switch {
	case refused && maybeAccepted(se.Status):
		// A gateway may have answered for a service that took the request.
		return audioUnknown, s.msg("genAudio.err.gateway", "status", se.Status)
	case refused && speechMissing(e):
		return audioFailed, s.msg("genAudio.err.noSpeech")
	case refused:
		return audioFailed, s.speechFailText(speechTTS, e)
	case s.ctx.Err() != nil:
		// The program is closing: how far the request got is not to be trusted.
		return audioUnknown, s.msg("genAudio.err.interrupted")
	case se != nil && se.Stage == speechUnsent:
		return audioFailed, s.speechFailText(speechTTS, e)
	}
	return audioUnknown, s.msg("genAudio.err.cut")
}

// writeAudio puts a recording in the data folder it was asked for in.
func (s *Service) writeAudio(root, file string, sound []byte, epoch int64) error {
	s.media.fs.RLock()
	defer s.media.fs.RUnlock()
	if s.media.epoch.Load() != epoch {
		return errMediaStale
	}
	path, e := owned(root, file)
	if e != nil {
		return e
	}
	if e = os.MkdirAll(filepath.Dir(path), 0700); e != nil {
		return e
	}
	return atomicWrite(path, sound)
}

// CanvasAudioStates says how requests stand; the page asks by the ids on its
// cards.
func (s *Service) CanvasAudioStates(requestIDs []string) ([]CardAudioState, error) {
	if len(requestIDs) > maxCanvasCards {
		return nil, s.fail("genAudio.err.notRecorded")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	found, e := s.audiosByRequest(requestIDs)
	if e != nil {
		return nil, e
	}
	out := make([]CardAudioState, 0, len(requestIDs))
	for _, id := range requestIDs {
		state := CardAudioState{RequestID: id, State: "unsent"}
		if a, ok := found[id]; ok {
			switch a.Status {
			case audioRunning:
				state.State, state.StartedAt = "waiting", a.CreatedAt
			case audioDone:
				state.State, state.AudioID, state.Seconds = "done", a.ID, a.Seconds
			case audioFailed:
				state.State, state.Error = "failed", a.Error
			default:
				state.State, state.Error = "unknown", a.Error
			}
		}
		out = append(out, state)
	}
	return out, nil
}

// audioBusyLocked says whether a reading is being asked for (the data folder
// cannot be moved or replaced meanwhile, and closing now would lose it).
func (s *Service) audioBusyLocked() bool { return len(s.readings.running) > 0 }

// waitAudio waits for the readings being asked for when the program closes; the
// service's context is already canceled then.
func (s *Service) waitAudio() {
	// A reading that took the lock first has counted itself; a later one sees the
	// canceled context and does not start.
	s.mu.Lock()
	s.mu.Unlock() //nolint:staticcheck // the empty section is the barrier
	s.readings.wg.Wait()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.settleAudiosLocked()
}
