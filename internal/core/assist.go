package core

// The 协作助手 on the canvas (0.9.18), Go side: its settings, one step of the
// conversation with the language model, and stopping what is under way. The
// conversation loop runs in the page (frontend/src/assist); it keeps the turns
// and carries out the tool calls. The JSON here matches
// frontend/src/assist/contract.ts field for field. Speech is in speech.go.
//
// Privacy: no message, canvas state, tool argument, transcript, picture or sound
// is written to logs, monitor rows or errors, and nothing of the conversation is
// stored.

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// ---- what the page sends and gets ------------------------------------------------

// AssistPrefs is what the person chose for the assistant (preferences "assist").
type AssistPrefs struct {
	// LineID is the language model chosen in the panel; "" takes the first usable.
	LineID string `json:"lineID"`
	// Voice is "" (the service's own), "stella" or "tide".
	Voice string `json:"voice"`
	// Speak reads the assistant's words aloud.
	Speak bool `json:"speak"`
	// Consent: the person has read what is sent to the model and agreed.
	Consent bool `json:"consent"`
}

type AssistLine struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Model string `json:"model"`
}

type AssistSettings struct {
	// Available is false without a usable language model or when the licence does
	// not allow it; Blocked then says why.
	Available bool   `json:"available"`
	Blocked   string `json:"blocked"`
	// Hosted: the edition has no assistant at all (hosted_edition.go), so the
	// page shows none of it.
	Hosted bool         `json:"hosted,omitempty"`
	Lines  []AssistLine `json:"lines"`
	LineID string       `json:"lineID"`
	// Speech is "unknown" (not tried), "yes" or "no" for the line's service.
	Speech  string `json:"speech"`
	Voice   string `json:"voice"`
	Speak   bool   `json:"speak"`
	Consent bool   `json:"consent"`
	// Sees says whether the chosen line takes pictures, so that the page makes
	// none for a line that would not be shown them.
	Sees bool `json:"sees"`
}

type AssistToolResult struct {
	ID      string `json:"id"`
	Content string `json:"content"`
	// Image is a picture to show the model with the result: an asset of the
	// library, or one kept by AssistKeepPicture.
	Image string `json:"image,omitempty"`
}

// AssistTurn is one turn: {"user", Text}, {"assistant", Blocks} or
// {"tool", Results}.
type AssistTurn struct {
	Role    string             `json:"role"`
	Text    string             `json:"text,omitempty"`
	Blocks  []map[string]any   `json:"blocks,omitempty"`
	Results []AssistToolResult `json:"results,omitempty"`
}

type AssistStepInput struct {
	RequestID string       `json:"requestID"`
	CanvasID  string       `json:"canvasID"`
	Turns     []AssistTurn `json:"turns"`
	// Observation is the canvas as it is now, JSON text made by the page.
	Observation string `json:"observation"`
}

type AssistCall struct {
	ID    string         `json:"id"`
	Name  string         `json:"name"`
	Input map[string]any `json:"input"`
}

type AssistReply struct {
	// Blocks are the content blocks as the model returned them; they go back
	// unchanged in the history.
	Blocks []map[string]any `json:"blocks"`
	// Text is the text blocks joined: what the assistant says.
	Text         string       `json:"text"`
	Calls        []AssistCall `json:"calls"`
	StopReason   string       `json:"stopReason"`
	InputTokens  int64        `json:"inputTokens"`
	OutputTokens int64        `json:"outputTokens"`
}

// AssistDelta is a piece of the reply's text while it arrives (event assist:delta).
type AssistDelta struct {
	RequestID string `json:"requestID"`
	Text      string `json:"text"`
}

// ---- limits -----------------------------------------------------------------------

const (
	assistMaxTurns       = 40
	assistMaxMessage     = 2000
	assistMaxToolResult  = 8000
	assistMaxObservation = 24_000
	assistMaxBlockBytes  = 256 << 10
	assistMaxTokens      = 4096
	// assistMaxPictures is how many of the pictures looked at go with a request:
	// the newest ones. assistPictureBytes bounds each of them.
	assistMaxPictures  = 4
	assistPictureBytes = 1 << 20
	// assistKeptMax pictures that are not in the library are kept in memory, the
	// oldest dropped first; each is a JPEG of at most assistKeptBytes and
	// assistKeptSide pixels on a side.
	assistKeptMax   = 8
	assistKeptBytes = 2 << 20
	assistKeptSide  = 4096
)

// assistKeptPrefix begins the id of a kept picture. An asset's id is hexadecimal
// (NewID), which has no "k", "p", "t" or "-", so the two can never be the same.
const assistKeptPrefix = "kept-"

// Variables so that tests need not wait.
var (
	assistStepTimeout      = 90 * time.Second
	assistFirstByteTimeout = 45 * time.Second
)

// ---- state ------------------------------------------------------------------------

// assistState is what the assistant keeps in memory; guarded by Service.mu
// (the WaitGroup apart).
type assistState struct {
	// client is kept for connection reuse; proxy is the system proxy it was made
	// for.
	client *http.Client
	proxy  string
	// jobs are the running steps, readings and recognitions by request id;
	// cancelled remembers for a moment the ones stopped before they started.
	jobs      map[string]context.CancelCauseFunc
	cancelled map[string]time.Time
	wg        sync.WaitGroup
	// noThinking marks lines that refused the "thinking" field; speech is
	// "yes"/"no" per line once known (speech.go).
	noThinking map[string]bool
	speech     map[string]string
	// noReading marks lines whose last reading found no such endpoint. speech
	// says "no" for a missing recognition too, which must not stop an 音频卡片.
	noReading map[string]bool
	// answered marks the speech endpoints (kind and line) that have answered in
	// this run: a page in their place later is a failed request, not a line
	// without speech.
	answered map[string]bool
	sink     func(AssistDelta)
	// pictures are the kept pictures, oldest first: frames of a video the page
	// made (keepAssistPicture). Only here, never on disk.
	pictures []assistKeptPicture
}

type assistKeptPicture struct {
	id   string
	jpeg []byte
}

var (
	errAssistStopped = errors.New("assist: stopped")
	errAssistSilent  = errors.New("assist: no first byte")
)

// assistCancelledKeep is how long a stop that came before its request is kept.
const assistCancelledKeep = time.Minute

// SetAssistSink sets where the pieces of a reply's text go while it arrives.
func (s *Service) SetAssistSink(sink func(AssistDelta)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.assist.sink = sink
}

// assistClientLocked is the one HTTP client of the assistant and of speech. It is
// made again when the system proxy changes.
func (s *Service) assistClientLocked() *http.Client {
	server, bypass := systemProxyConfig()
	if proxy := server + "\x00" + bypass; s.assist.client == nil || s.assist.proxy != proxy {
		if s.assist.client != nil {
			s.assist.client.CloseIdleConnections()
		}
		s.assist.client, s.assist.proxy = llmHTTPClient(), proxy
	}
	return s.assist.client
}

// assistBeginLocked registers a request that CancelAssist can stop. done must be
// called (without s.mu) when it is over.
func (s *Service) assistBeginLocked(requestID string, limit time.Duration) (context.Context, func(), error) {
	switch {
	case s.ctx.Err() != nil:
		return nil, nil, s.fail("assist.canceled")
	case !validMediaID(requestID):
		return nil, nil, s.fail("assist.err.request")
	case s.assist.jobs[requestID] != nil:
		return nil, nil, s.fail("assist.err.running")
	}
	if at, was := s.assist.cancelled[requestID]; was {
		delete(s.assist.cancelled, requestID)
		if time.Since(at) < assistCancelledKeep {
			return nil, nil, s.fail("assist.canceled")
		}
	}
	job, stop := context.WithCancelCause(s.langCtx(s.ctx))
	ctx, release := context.WithTimeout(job, limit)
	if s.assist.jobs == nil {
		s.assist.jobs = map[string]context.CancelCauseFunc{}
	}
	s.assist.jobs[requestID] = stop
	s.assist.wg.Add(1)
	return ctx, func() {
		release()
		stop(nil)
		s.mu.Lock()
		delete(s.assist.jobs, requestID)
		s.mu.Unlock()
		// Last: the program waits for this before it closes the store.
		s.assist.wg.Done()
	}, nil
}

// assistStopped reports that a request ended because the person stopped it, or
// because the program is closing.
func (s *Service) assistStopped(ctx context.Context) bool {
	return s.ctx.Err() != nil || errors.Is(context.Cause(ctx), errAssistStopped)
}

// CancelAssist stops a step, a reading or a recognition. A stop that arrives
// before its request has started is kept, and the request is then not sent.
func (s *Service) CancelAssist(requestID string) {
	s.mu.Lock()
	stop := s.assist.jobs[requestID]
	if stop == nil && validMediaID(requestID) {
		if s.assist.cancelled == nil {
			s.assist.cancelled = map[string]time.Time{}
		}
		for id, at := range s.assist.cancelled {
			if time.Since(at) >= assistCancelledKeep {
				delete(s.assist.cancelled, id)
			}
		}
		s.assist.cancelled[requestID] = time.Now()
	}
	s.mu.Unlock()
	if stop != nil {
		stop(errAssistStopped)
	}
}

// waitAssist waits for the requests in flight when the program closes; the
// service's context is already canceled then. The kept pictures go with it.
func (s *Service) waitAssist() {
	// A request that took the lock first has counted itself; a later one sees the
	// canceled context and does not start.
	s.mu.Lock()
	s.mu.Unlock() //nolint:staticcheck // the empty section is the barrier
	s.assist.wg.Wait()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.assist.pictures = nil
}

// ---- settings and the line --------------------------------------------------------

const assistPrefKey = "assist"

func (s *Service) assistPrefsLocked() AssistPrefs {
	var p AssistPrefs
	if s.store.Get("preferences", assistPrefKey, &p) != nil {
		return AssistPrefs{Speak: true}
	}
	return p
}

type assistLine struct {
	c   Connection
	key string
}

// assistLinesLocked are the language models the assistant may use, in the order
// of usableLLMLocked: the licence's main line first. The hosted edition has only
// the provider's lines, a trial only the main one.
func (s *Service) assistLinesLocked() []assistLine {
	out := []assistLine{}
	all, _ := List[Connection](s.store, "connection")
	for _, managed := range []bool{true, false} {
		for _, c := range all {
			if (c.Managed == "llm-1") != managed {
				continue
			}
			c = normalizeConnection(c)
			if c.Kind != "llm" || c.Model == "" || (s.hostedLocked() && c.Managed == "") || (s.trialLocked() && !mainLine(c)) {
				continue
			}
			if key, e := s.key(c.Credential); e == nil && key != "" {
				out = append(out, assistLine{c, key})
			}
		}
	}
	return out
}

// pickAssistLine is the chosen line when usable, else the first.
func pickAssistLine(lines []assistLine, id string) assistLine {
	for _, l := range lines {
		if l.c.ID == id {
			return l
		}
	}
	return lines[0]
}

func (s *Service) assistNoLineLocked() string {
	if s.hostedLocked() {
		return s.msg("assist.err.noLineHosted")
	}
	return s.msg("assist.err.noLine")
}

// assistLineLocked is the line the next request goes to; the error says why
// there is none.
func (s *Service) assistLineLocked() (assistLine, error) {
	if s.hostedLocked() {
		return assistLine{}, s.fail("assist.err.hosted")
	}
	if msg := s.licenseBlockMessageLocked(); msg != "" {
		return assistLine{}, errors.New(msg)
	}
	lines := s.assistLinesLocked()
	if len(lines) == 0 {
		return assistLine{}, errors.New(s.assistNoLineLocked())
	}
	return pickAssistLine(lines, s.assistPrefsLocked().LineID), nil
}

// AssistSettings is what the panel shows.
func (s *Service) AssistSettings() AssistSettings {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.assistSettingsLocked()
}

func (s *Service) assistSettingsLocked() AssistSettings {
	p := s.assistPrefsLocked()
	out := AssistSettings{Lines: []AssistLine{}, Speech: "unknown", Voice: p.Voice, Speak: p.Speak, Consent: p.Consent}
	if s.hostedLocked() {
		out.Hosted, out.Blocked = true, s.msg("assist.err.hosted")
		return out
	}
	if msg := s.licenseBlockMessageLocked(); msg != "" {
		out.Blocked = msg
		return out
	}
	lines := s.assistLinesLocked()
	if len(lines) == 0 {
		out.Blocked = s.assistNoLineLocked()
		return out
	}
	for _, l := range lines {
		out.Lines = append(out.Lines, AssistLine{ID: l.c.ID, Name: l.c.Name, Model: l.c.Model})
	}
	chosen := pickAssistLine(lines, p.LineID).c
	out.Available, out.LineID, out.Sees = true, chosen.ID, takesImages(chosen)
	if v := s.assist.speech[speechKey(chosen)]; v != "" {
		out.Speech = v
	}
	return out
}

// SetAssistSettings saves the person's choices (all four) and returns the
// settings as they are now.
func (s *Service) SetAssistSettings(p AssistPrefs) (AssistSettings, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !slices.Contains(speechVoices, p.Voice) {
		return AssistSettings{}, s.fail("speech.err.voice")
	}
	// A saved line that cannot be used just now does not stop the other choices
	// from being saved.
	if p.LineID != "" && p.LineID != s.assistPrefsLocked().LineID &&
		!slices.ContainsFunc(s.assistLinesLocked(), func(l assistLine) bool { return l.c.ID == p.LineID }) {
		return AssistSettings{}, s.fail("assist.err.line")
	}
	if e := s.store.Put("preferences", assistPrefKey, p); e != nil {
		return AssistSettings{}, e
	}
	return s.assistSettingsLocked(), nil
}

// ---- the history ------------------------------------------------------------------

// checkAssistInput refuses what is too large or not a well formed conversation:
// it begins with the person, every tool call is answered by the turn right after
// it, and it ends with something to reply to.
func (s *Service) checkAssistInput(in AssistStepInput) error {
	if len(in.Turns) == 0 {
		return s.fail("assist.err.history")
	}
	if len(in.Turns) > assistMaxTurns {
		return s.fail("assist.err.turns", "max", assistMaxTurns)
	}
	if utf8.RuneCountInString(in.Observation) > assistMaxObservation {
		return s.fail("assist.err.observation")
	}
	bad := s.fail("assist.err.history")
	previous := ""
	// The tool calls of the last assistant turn that wait for their results.
	open := map[string]bool{}
	bytes := 0
	for _, t := range in.Turns {
		if len(open) > 0 && t.Role != "tool" {
			return bad
		}
		switch t.Role {
		case "user":
			if strings.TrimSpace(t.Text) == "" {
				return bad
			}
			if utf8.RuneCountInString(t.Text) > assistMaxMessage {
				return s.fail("assist.err.message", "max", assistMaxMessage)
			}
		case "assistant":
			if previous != "user" && previous != "tool" {
				return bad
			}
			b, e := json.Marshal(t.Blocks)
			if e != nil {
				return bad
			}
			if bytes += len(b); bytes > assistMaxBlockBytes {
				return s.fail("assist.err.tooBig")
			}
			for _, block := range t.Blocks {
				switch block["type"] {
				case "text", "thinking", "redacted_thinking":
				case "tool_use":
					id, _ := block["id"].(string)
					name, _ := block["name"].(string)
					if id == "" || name == "" || open[id] {
						return bad
					}
					open[id] = true
				default:
					return bad
				}
			}
		case "tool":
			if len(open) == 0 || len(t.Results) != len(open) {
				return bad
			}
			for _, r := range t.Results {
				if !open[r.ID] {
					return bad
				}
				delete(open, r.ID)
				if utf8.RuneCountInString(r.Content) > assistMaxToolResult {
					return s.fail("assist.err.toolResult")
				}
			}
		default:
			return bad
		}
		previous = t.Role
	}
	if previous == "assistant" {
		return bad
	}
	return nil
}

// assistExchange is where the person's newest message stands. A picture is sent
// only in the exchange in which the assistant looked at it: what the person
// agreed to says it goes when the assistant looks. (The answer to ask_user is a
// tool result, so it does not end the exchange.)
func assistExchange(turns []AssistTurn) int {
	for i := len(turns) - 1; i > 0; i-- {
		if turns[i].Role == "user" {
			return i
		}
	}
	return 0
}

// assistForgetPicturesLocked drops the kept pictures that no result of this
// exchange names: they are not sent again.
func (s *Service) assistForgetPicturesLocked(turns []AssistTurn) {
	named := map[string]bool{}
	for _, t := range turns[assistExchange(turns):] {
		for _, r := range t.Results {
			named[r.Image] = true
		}
	}
	s.assist.pictures = slices.DeleteFunc(s.assist.pictures, func(p assistKeptPicture) bool { return !named[p.id] })
}

// assistMessages turns a checked history into Messages API messages. Turns the
// API counts as the person's (their words and tool results) that follow each
// other become one message, results first. The canvas state goes at the end of
// the last one. picture returns the image block of an asset; nil means the line
// takes no pictures.
func assistMessages(turns []AssistTurn, observation string, picture func(string) (map[string]any, error)) []map[string]any {
	// Only the newest pictures of this exchange are sent (assistExchange); a
	// place is a turn and a result in it.
	shown := map[[2]int]bool{}
	for i, left := len(turns)-1, assistMaxPictures; i >= assistExchange(turns); i-- {
		for j := len(turns[i].Results) - 1; j >= 0 && turns[i].Role == "tool"; j-- {
			if turns[i].Results[j].Image != "" && left > 0 {
				shown[[2]int{i, j}], left = true, left-1
			}
		}
	}
	messages := []map[string]any{}
	add := func(role string, blocks ...any) {
		if len(blocks) == 0 {
			return
		}
		if n := len(messages); n > 0 && messages[n-1]["role"] == role {
			messages[n-1]["content"] = append(messages[n-1]["content"].([]any), blocks...)
			return
		}
		messages = append(messages, map[string]any{"role": role, "content": blocks})
	}
	text := func(t string) map[string]any { return map[string]any{"type": "text", "text": t} }
	for i, t := range turns {
		switch t.Role {
		case "user":
			add("user", text(t.Text))
		case "assistant":
			blocks := make([]any, len(t.Blocks))
			for i, b := range t.Blocks {
				blocks[i] = b
			}
			add("assistant", blocks...)
		case "tool":
			for j, r := range t.Results {
				content := r.Content
				if strings.TrimSpace(content) == "" {
					content = "(no result)"
				}
				result := map[string]any{"type": "tool_result", "tool_use_id": r.ID, "content": content}
				switch {
				case r.Image == "":
				case picture == nil:
					result["content"] = content + "\nThis language model cannot see pictures."
				case !shown[[2]int{i, j}]:
					result["content"] = content + "\n(This picture was shown earlier and is not sent again.)"
				default:
					if image, e := picture(r.Image); e == nil {
						result["content"] = []any{text(content), image}
					} else {
						result["content"] = content + "\nThe picture could not be read."
					}
				}
				add("user", result)
			}
		}
	}
	if observation != "" {
		// Nothing on a card can close the tag: "<\/" is the same text in JSON.
		add("user", text("<canvas_state>\n"+strings.ReplaceAll(observation, "</", `<\/`)+"\n</canvas_state>"))
	}
	return messages
}

// AssistKeepPicture takes a JPEG the page made to show the language model (base64)
// and returns the id a tool result names it by.
func (s *Service) AssistKeepPicture(dataBase64 string) (string, error) {
	if len(dataBase64) > base64.StdEncoding.EncodedLen(assistKeptBytes) {
		return "", s.fail("assist.err.picture")
	}
	data, e := base64.StdEncoding.DecodeString(dataBase64)
	if e != nil {
		return "", s.fail("assist.err.picture")
	}
	return s.keepAssistPicture(data)
}

// keepAssistPicture keeps the newest assistKeptMax pictures in memory. Neither a
// picture nor its id is logged, recorded or stored.
func (s *Service) keepAssistPicture(data []byte) (string, error) {
	config, format, e := image.DecodeConfig(bytes.NewReader(data))
	if e != nil || format != "jpeg" || len(data) > assistKeptBytes || config.Width > assistKeptSide || config.Height > assistKeptSide {
		return "", s.fail("assist.err.picture")
	}
	if _, e = jpeg.Decode(bytes.NewReader(data)); e != nil {
		return "", s.fail("assist.err.picture")
	}
	id := assistKeptPrefix + NewID()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.hostedLocked() {
		return "", s.fail("assist.err.hosted")
	}
	if s.ctx.Err() != nil {
		return "", s.fail("assist.canceled")
	}
	s.assist.pictures = append(s.assist.pictures, assistKeptPicture{id, bytes.Clone(data)})
	if over := len(s.assist.pictures) - assistKeptMax; over > 0 {
		s.assist.pictures = slices.Delete(s.assist.pictures, 0, over)
	}
	return id, nil
}

// assistCompress is a picture as the model is sent it: a JPEG of at most about
// 1 MB.
func assistCompress(data []byte) ([]byte, error) {
	jpg, e := makePreview(data)
	if e == nil && len(jpg) > assistPictureBytes {
		jpg, e = compressReference(data)
	}
	return jpg, e
}

func assistImageBlock(jpg []byte) map[string]any {
	return map[string]any{"type": "image", "source": map[string]any{"type": "base64", "media_type": "image/jpeg", "data": base64.StdEncoding.EncodeToString(jpg)}}
}

// assistPicture is a picture as an image block: a kept one, else an asset's
// preview.
func (s *Service) assistPicture(assetID string) (map[string]any, error) {
	if !validMediaID(assetID) {
		return nil, errAssistPicture
	}
	s.mu.Lock()
	if i := slices.IndexFunc(s.assist.pictures, func(p assistKeptPicture) bool { return p.id == assetID }); i >= 0 {
		jpg := s.assist.pictures[i].jpeg
		s.mu.Unlock()
		if len(jpg) > assistPictureBytes {
			var e error
			if jpg, e = assistCompress(jpg); e != nil {
				return nil, e
			}
		}
		return assistImageBlock(jpg), nil
	}
	var a Asset
	e := s.store.Get("asset", assetID, &a)
	root := s.store.Root
	epoch := s.media.epoch.Load()
	s.mu.Unlock()
	if e != nil || !assetFileOK(a.Path, "images", "references") {
		return nil, errAssistPicture
	}
	data, e := func() ([]byte, error) {
		s.media.fs.RLock()
		defer s.media.fs.RUnlock()
		if s.media.epoch.Load() != epoch {
			return nil, errAssistPicture
		}
		return readOwned(root, a.Path)
	}()
	if e != nil {
		return nil, e
	}
	jpg, e := assistCompress(data)
	if e != nil {
		return nil, e
	}
	return assistImageBlock(jpg), nil
}

var errAssistPicture = errors.New("assist: no such picture")

// ---- one step ---------------------------------------------------------------------

// assistFailure is why one attempt of a step gave no reply.
type assistFailure struct {
	// text is for the person and may quote the service.
	text string
	// noAnswer: the connection failed before any HTTP answer.
	noAnswer bool
	// thinking: the service refused the "thinking" field.
	thinking bool
}

type assistRun struct {
	line      assistLine
	requestID string
	sink      func(AssistDelta)
	client    *http.Client
	// afterTools: the step follows tool results, not words of the person.
	afterTools bool
}

// AssistStep sends the conversation and the canvas state to the language model
// and returns its reply; its text also goes to the sink as it arrives. A request
// that got no HTTP answer at all is sent once more. CancelAssist(requestID)
// stops it.
func (s *Service) AssistStep(in AssistStepInput) (AssistReply, error) {
	s.mu.Lock()
	line, e := s.assistLineLocked()
	if e == nil {
		e = s.checkAssistInput(in)
	}
	if e == nil && !validCanvasID(in.CanvasID) {
		e = s.fail("assist.err.request")
	}
	var canvas Canvas
	if e == nil {
		canvas, e = s.loadCanvas(in.CanvasID)
	}
	if e != nil {
		s.mu.Unlock()
		return AssistReply{}, e
	}
	ctx, done, e := s.assistBeginLocked(in.RequestID, assistStepTimeout)
	if e != nil {
		s.mu.Unlock()
		return AssistReply{}, e
	}
	s.assistForgetPicturesLocked(in.Turns)
	run := assistRun{line: line, requestID: in.RequestID, sink: s.assist.sink, client: s.assistClientLocked(), afterTools: in.Turns[len(in.Turns)-1].Role == "tool"}
	lineKey := line.c.ID + "|" + line.c.BaseURL + "|" + line.c.Model
	thinkingOff := !s.assist.noThinking[lineKey]
	// What the canvas makes its videos and pictures with, for the system prompt:
	// model ids and the resolution only.
	prompt := assistPromptContext{lang: s.Language()}
	if video := s.videoLineLocked(canvas); video.Ready {
		prompt.videoModel, prompt.videoResolution = video.Model, video.Resolution
	}
	if pictures := s.imageLineLocked(canvas); pictures.Ready {
		prompt.pictureModel = pictures.Model
	}
	s.mu.Unlock()
	defer done()

	sees := takesImages(line.c)
	prompt.sees = sees
	picture := s.assistPicture
	if !sees {
		picture = nil
	}
	body := map[string]any{
		"model":      line.c.Model,
		"max_tokens": min(LLMOutputLimit(line.c.MaxOutputTokens), assistMaxTokens),
		"system":     assistSystem(prompt),
		"tools":      assistTools,
		"messages":   assistMessages(in.Turns, in.Observation, picture),
		"stream":     true,
	}
	// Without thinking a step answers in about a second. A service that leaves
	// thinking on spends the output limit on it first. The field is sent in
	// compatible mode too: a service that refuses it says so.
	if thinkingOff {
		body["thinking"] = map[string]any{"type": "disabled"}
	}

	retried, resent := false, false
	for {
		if ctx.Err() != nil {
			// Stopped or out of time between the attempts, or while the pictures
			// were read.
			return AssistReply{}, errors.New(s.assistCtxText(ctx))
		}
		reply, failure := s.assistAsk(ctx, run, body, retried)
		switch {
		case failure == nil:
			if _, sent := body["thinking"]; !sent && thinkingOff {
				s.mu.Lock()
				if s.assist.noThinking == nil {
					s.assist.noThinking = map[string]bool{}
				}
				s.assist.noThinking[lineKey] = true
				s.mu.Unlock()
			}
			return reply, nil
		case failure.thinking && body["thinking"] != nil:
			delete(body, "thinking")
		case failure.noAnswer && !resent && ctx.Err() == nil:
			resent = true
		default:
			return AssistReply{}, errors.New(failure.text)
		}
		retried = true
	}
}

// assistCtxText says why a step's context ended.
func (s *Service) assistCtxText(ctx context.Context) string {
	switch {
	case s.assistStopped(ctx):
		return s.msg("assist.canceled")
	case errors.Is(context.Cause(ctx), errAssistSilent):
		return s.msg("assist.err.silent", "seconds", int(assistFirstByteTimeout.Seconds()))
	}
	return s.msg("assist.err.timeout", "seconds", int(assistStepTimeout.Seconds()))
}

// assistLimitRecord is the monitor's wording for a step that ran out of time.
func assistLimitRecord(ctx context.Context) string {
	if errors.Is(context.Cause(ctx), errAssistSilent) {
		return fmt.Sprintf("timeout: no answer within %d s", int(assistFirstByteTimeout.Seconds()))
	}
	return fmt.Sprintf("timeout: not finished within %d s", int(assistStepTimeout.Seconds()))
}

// assistAsk is one attempt of a step, recorded for the model monitor. The
// record holds the status and, in fixed words, what went wrong with the
// connection: never the service's address, nor what it wrote, which may repeat
// the conversation.
func (s *Service) assistAsk(ctx context.Context, run assistRun, body map[string]any, retry bool) (AssistReply, *assistFailure) {
	c, key := run.line.c, run.line.key
	actx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	watchdog := time.AfterFunc(assistFirstByteTimeout, func() { cancel(errAssistSilent) })
	defer watchdog.Stop()

	stage := s.msg("assist.llmStage")
	call := s.startLLMCall("assist", "", c, nil)
	call.Stage, call.Stream, call.Retry = stage, true, retry
	started := time.Now()
	// failed records the attempt: status "dropped" for a connection that broke,
	// "error" for an answer that says no.
	failed := func(status, record string, f assistFailure) (AssistReply, *assistFailure) {
		if s.assistStopped(actx) {
			// Stopping is the person's choice, not the service's failure.
			call.Status, call.Error, call.Stage = "completed", "", s.msg("assist.llmStage.stopped", "stage", stage)
			f = assistFailure{text: s.msg("assist.canceled")}
		} else {
			if actx.Err() != nil {
				// The monitor reads "timeout" in any language; the person gets the
				// sentence in theirs.
				status, record = "dropped", assistLimitRecord(actx)
				f = assistFailure{text: s.assistCtxText(actx)}
			}
			call.Status, call.Error = status, record
		}
		s.saveLLMCall(call, started)
		return AssistReply{}, &f
	}

	resp, e := messagesRequest(actx, run.client, c, key, body)
	if e != nil {
		return failed("dropped", netRecord(c, e), assistFailure{text: s.msg("assist.err.connect", "error", s.msg(netFailureOf(e).text)), noAnswer: true})
	}
	defer resp.Body.Close()
	call.HTTPStatus = resp.StatusCode
	call.RequestID = resp.Header.Get("request-id")
	if call.RequestID == "" {
		call.RequestID = resp.Header.Get("x-request-id")
	}
	if resp.StatusCode != 200 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<10))
		f := assistFailure{text: s.assistStatusText(resp.StatusCode, apiMessage(raw, key, s.Language()))}
		f.thinking = (resp.StatusCode == 400 || resp.StatusCode == 422) && strings.Contains(strings.ToLower(string(raw)), "thinking")
		return failed("error", fmt.Sprintf("HTTP %d", resp.StatusCode), f)
	}

	var emit func(string)
	if run.sink != nil {
		emit = func(text string) { run.sink(AssistDelta{RequestID: run.requestID, Text: text}) }
	}
	build := newAssistBuild(emit)
	if strings.Contains(resp.Header.Get("Content-Type"), "text/event-stream") {
		e = readSSE(actx, resp.Body, func(frame []byte) error {
			if call.FirstByteMS == 0 {
				watchdog.Stop()
				call.FirstByteMS = max(time.Since(started).Milliseconds(), 1)
			}
			call.readStreamUsage(frame)
			return build.frame(frame)
		})
		if e != nil && build.foreign && !build.messages {
			e = errAssistNotMessages
		}
	} else {
		// A relay that ignores "stream" answers with one JSON message.
		watchdog.Stop()
		call.Stream = false
		var raw []byte
		if raw, e = io.ReadAll(io.LimitReader(resp.Body, 4<<20)); e == nil {
			call.FirstByteMS = max(time.Since(started).Milliseconds(), 1)
			call.readBodyUsage(raw)
			e = build.message(raw)
		}
	}
	var said assistProviderError
	switch {
	case errors.As(e, &said):
		return failed("error", s.msg("assist.err.providerRecord"), assistFailure{text: s.msg("assist.err.provider", "error", s.providerWords(s.redact(said.message, key)))})
	case errors.Is(e, errAssistNotMessages):
		// Trying again would not help, so it is not told as a cut.
		wrong := s.msg("assist.err.notCompatible")
		return failed("error", wrong, assistFailure{text: wrong})
	case e != nil:
		return failed("dropped", s.msg("assist.err.cut"), assistFailure{text: s.msg("assist.err.cut")})
	}
	reply := build.reply()
	reply.InputTokens, reply.OutputTokens = call.InputTokens, call.OutputTokens
	// After tool results a model may end its turn without a word (it said
	// end_turn itself): the task is done, not failed.
	done := run.afterTools && build.stop == "end_turn"
	if len(reply.Blocks) == 0 && reply.StopReason != "max_tokens" && !done {
		return failed("error", s.msg("assist.err.empty"), assistFailure{text: s.msg("assist.err.empty")})
	}
	call.Status = "completed"
	s.saveLLMCall(call, started)
	// Read what is left of the stream so the connection can be used again; a
	// service that keeps it open is not waited for.
	leave := time.AfterFunc(200*time.Millisecond, func() { cancel(nil) })
	defer leave.Stop()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 8<<10))
	return reply, nil
}

// providerWords is what a service wrote, fit to show: it may quote an address,
// and in a hosted edition that is the provider's. Call it without s.mu held.
func (s *Service) providerWords(text string) string {
	s.mu.Lock()
	scrub := s.mcpScrubberLocked()
	s.mu.Unlock()
	return scrub.message(text)
}

// assistStatusText is the sentence for an HTTP status of the language model.
func (s *Service) assistStatusText(status int, detail string) string {
	switch {
	case status == 400 || status == 422:
		return s.msg("assist.err.http.input", "status", status, "error", s.providerWords(detail))
	case status == 401 || status == 402 || status == 403:
		return s.msg("assist.err.http.key", "status", status)
	case status == 404 || status == 405:
		return s.msg("assist.err.http.address", "status", status)
	case status == 429:
		return s.msg("assist.err.http.busy", "status", status)
	case status == 408 || status >= 500:
		return s.msg("assist.err.http.later", "status", status)
	}
	return s.msg("assist.err.http.other", "status", status, "error", s.providerWords(detail))
}
