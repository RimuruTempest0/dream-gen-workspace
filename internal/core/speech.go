package core

// Speech (0.9.18): reading text aloud and writing down what was said, through
// the language model service's own endpoints. The 协作助手 uses it (AssistSpeak,
// AssistTranscribe below), and so does the 音频卡片.
//
// The endpoints live on the service's origin, not under the Messages address:
//
//	POST <origin>/v1/tools/tts  {"text","format":"wav","voice_id"?}  -> audio/wav
//	POST <origin>/v1/tools/asr  multipart "file"                     -> {"text"}
//
// Both take the key as Authorization: Bearer, also for a line that sends
// x-api-key to the language model. Every request may be billed, so a failure
// says which of three it was (speechStage): nothing sent, refused, or cut after
// sending. Text, sound and transcripts never reach logs, monitor rows or errors.

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptrace"
	"net/textproto"
	"net/url"
	"slices"
	"strings"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"

	"imageworkbench/internal/i18n"
)

const (
	speechTTS = "tts"
	speechASR = "asr"

	// What one reading may ask of the service: at most speechMaxBilled billed
	// characters (see billedCharacters) in a request of at most speechMaxBody.
	speechMaxBilled = 10_000
	speechMaxBody   = 64 << 10
	// The sound one reading may bring back.
	speechMaxSound = 16 << 20
	// The sound a reading of an 音频卡片 may bring back: the service makes up to
	// half an hour in one request (24 kHz mono 16-bit, about 83 MiB), and a
	// reading thrown away for its size would be paid for all the same.
	speechMaxReading = 96 << 20
	// One recording to write down.
	speechMaxRecording        = 8 << 20
	speechMaxRecordingSeconds = 120
	// The largest reply of the recognition endpoint that is read.
	speechMaxTranscript = 256 << 10
)

// speechVoices are the voices of the service; "" leaves it to the service.
var speechVoices = []string{"", "stella", "tide"}

// The sample rates the recognition endpoint takes.
var speechRates = []uint32{8000, 16000, 22050, 24000, 32000, 44100, 48000}

// speechStage says how far a speech request got before it failed: it decides
// what the person is told about money.
type speechStage int

const (
	// speechUnsent: nothing reached the service; nothing is billed.
	speechUnsent speechStage = iota
	// speechRefused: the service answered with an HTTP status instead of a result.
	speechRefused
	// speechCut: the request was sent and no usable result came back (cut,
	// timed out, stopped, or unreadable): it may have been billed.
	speechCut
)

// The things that are wrong with a request or a result before or after the
// service, so that the right sentence can be chosen.
var (
	errSpeechInput    = errors.New("speech: the request is not allowed")
	errSpeechAudio    = errors.New("speech: not a 16-bit WAV")
	errSpeechTooLong  = errors.New("speech: the recording is too long")
	errSpeechTooLarge = errors.New("speech: the recording is too large")
	errSpeechReply    = errors.New("speech: the reply is not usable")
	errSpeechNotHere  = errors.New("speech: a web page answered")
)

// speechError is the error of speechSynthesize and speechRecognize (errors.As).
type speechError struct {
	Stage speechStage
	// Status is the HTTP status when the service answered with one.
	Status int
	// Detail is what the service said, with the key hidden, or why it could not
	// be reached; "" when there is neither. The service's words may repeat what
	// was sent, so it goes to the person only, never to a log or a monitor row.
	Detail string
	cause  error
}

func (e *speechError) Error() string {
	stage := [...]string{"not sent", "refused", "cut after sending"}[e.Stage]
	if e.Status != 0 && e.Status != 200 {
		return fmt.Sprintf("speech: %s (HTTP %d)", stage, e.Status)
	}
	switch {
	case e.cause == nil:
		return "speech: " + stage
	case errors.Is(e.cause, errSpeechInput) || errors.Is(e.cause, errSpeechAudio) || errors.Is(e.cause, errSpeechTooLong) || errors.Is(e.cause, errSpeechTooLarge) || errors.Is(e.cause, errSpeechReply) || errors.Is(e.cause, errSpeechNotHere):
		return "speech: " + stage + ": " + e.cause.Error()
	}
	// A network error's own words hold the service's address.
	return "speech: " + stage + ": " + netFailureOf(e.cause).record
}

func (e *speechError) Unwrap() error { return e.cause }

// speechMissing reports that the service has no speech at this address.
func speechMissing(e error) bool {
	var se *speechError
	return errors.As(e, &se) && se.Stage == speechRefused && (se.Status == 404 || se.Status == 405 || errors.Is(se.cause, errSpeechNotHere))
}

// speechOrigin is the scheme and host of a connection's address: the speech
// endpoints are not under the Messages base, which may have a path.
func speechOrigin(c Connection) (string, error) {
	u, e := url.Parse(c.BaseURL)
	if e != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return "", &speechError{Stage: speechUnsent, cause: errSpeechInput}
	}
	return u.Scheme + "://" + u.Host, nil
}

// billedCharacters counts text the way the reading is billed: a Chinese
// character counts 2, everything else 1.
func billedCharacters(text string) int {
	n := 0
	for _, r := range text {
		n++
		if unicode.Is(unicode.Han, r) {
			n++
		}
	}
	return n
}

// speechSynthesize reads text aloud with the line c and returns a whole WAV
// (16-bit PCM) with true sizes in its header. voice is "", "stella" or "tide".
// The caller's ctx bounds and stops it.
func speechSynthesize(ctx context.Context, client *http.Client, c Connection, key, text, voice string) ([]byte, error) {
	return speechSynthesizeUpTo(ctx, client, c, key, text, voice, speechMaxSound)
}

// speechSynthesizeUpTo is speechSynthesize for a sound of at most limit bytes.
func speechSynthesizeUpTo(ctx context.Context, client *http.Client, c Connection, key, text, voice string, limit int64) ([]byte, error) {
	input := func() ([]byte, error) {
		return nil, &speechError{Stage: speechUnsent, cause: errSpeechInput}
	}
	if strings.TrimSpace(text) == "" || !utf8.ValidString(text) || !slices.Contains(speechVoices, voice) || billedCharacters(text) > speechMaxBilled {
		return input()
	}
	request := map[string]any{"text": text, "format": "wav"}
	if voice != "" {
		request["voice_id"] = voice
	}
	// Without HTML escaping, so that the size limit counts the text as it is.
	var body bytes.Buffer
	encoder := json.NewEncoder(&body)
	encoder.SetEscapeHTML(false)
	if e := encoder.Encode(request); e != nil || body.Len() > speechMaxBody {
		return input()
	}
	sound, e := speechPost(ctx, client, c, key, "/v1/tools/tts", "application/json", body.Bytes(), limit)
	if e != nil {
		return nil, e
	}
	whole, err := repairWAV(sound)
	if err != nil {
		return nil, &speechError{Stage: speechCut, Status: 200, cause: errSpeechReply}
	}
	return whole, nil
}

// speechRecognize writes down what a 16-bit WAV says. An empty text is not an
// error: nothing was said.
func speechRecognize(ctx context.Context, client *http.Client, c Connection, key string, wav []byte) (string, error) {
	if e := checkRecording(wav); e != nil {
		return "", &speechError{Stage: speechUnsent, cause: e}
	}
	var form bytes.Buffer
	w := multipart.NewWriter(&form)
	header := textproto.MIMEHeader{}
	header.Set("Content-Disposition", `form-data; name="file"; filename="speech.wav"`)
	header.Set("Content-Type", "audio/wav")
	part, e := w.CreatePart(header)
	if e == nil {
		_, e = part.Write(wav)
	}
	if e == nil {
		e = w.Close()
	}
	if e != nil {
		return "", &speechError{Stage: speechUnsent, cause: e}
	}
	raw, e := speechPost(ctx, client, c, key, "/v1/tools/asr", w.FormDataContentType(), form.Bytes(), speechMaxTranscript)
	if e != nil {
		return "", e
	}
	var v struct {
		Text *string `json:"text"`
	}
	if json.Unmarshal(raw, &v) != nil || v.Text == nil {
		return "", &speechError{Stage: speechCut, Status: 200, cause: errSpeechReply}
	}
	return strings.TrimSpace(*v.Text), nil
}

// speechPost sends one speech request and returns the body of a 200 reply of at
// most limit bytes. Redirects are not followed (the client refuses them), so
// the key goes to the service's own host only.
func speechPost(ctx context.Context, client *http.Client, c Connection, key, path, contentType string, body []byte, limit int64) ([]byte, error) {
	origin, e := speechOrigin(c)
	if e != nil {
		return nil, e
	}
	// How far the request got decides what a failure may have cost. The hooks run
	// on the transport's own goroutines, also after Do has returned.
	var headers, whole atomic.Bool
	traced := httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{
		WroteHeaders: func() { headers.Store(true) },
		WroteRequest: func(i httptrace.WroteRequestInfo) {
			if i.Err == nil {
				whole.Store(true)
			}
		},
	})
	r, e := http.NewRequestWithContext(traced, "POST", origin+path, bytes.NewReader(body))
	if e != nil {
		return nil, &speechError{Stage: speechUnsent, cause: e}
	}
	r.Header.Set("Content-Type", contentType)
	r.Header.Set("Authorization", "Bearer "+key)
	resp, e := client.Do(r)
	if e != nil {
		stage := speechUnsent
		// Stopped or out of time once the request was on its way: there is no
		// telling how much of it arrived.
		if whole.Load() || (headers.Load() && ctx.Err() != nil) {
			stage = speechCut
		}
		return nil, &speechError{Stage: stage, Detail: i18n.T(i18n.FromContext(ctx), netFailureOf(e).text), cause: e}
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<10))
		return nil, &speechError{Stage: speechRefused, Status: resp.StatusCode, Detail: speechDetail(raw, key, i18n.FromContext(ctx))}
	}
	// A web page where the sound or the words belong: no speech at this address,
	// so nothing was read and nothing is billed.
	if strings.HasPrefix(strings.ToLower(resp.Header.Get("Content-Type")), "text/html") {
		return nil, &speechError{Stage: speechRefused, Status: resp.StatusCode, cause: errSpeechNotHere}
	}
	out, e := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if e != nil {
		// A reply that ends early is a failed reading, not a short one.
		return nil, &speechError{Stage: speechCut, Status: 200, cause: e}
	}
	if int64(len(out)) > limit {
		return nil, &speechError{Stage: speechCut, Status: 200, cause: errSpeechReply}
	}
	return out, nil
}

// speechDetail is the service's own error message, when it sent one.
func speechDetail(raw []byte, key, lang string) string {
	var v struct {
		Error   json.RawMessage `json:"error"`
		Message string          `json:"message"`
	}
	if json.Unmarshal(raw, &v) != nil {
		return ""
	}
	var nested struct {
		Message string `json:"message"`
	}
	var plain string
	switch {
	case json.Unmarshal(v.Error, &nested) == nil && nested.Message != "":
		plain = nested.Message
	case json.Unmarshal(v.Error, &plain) == nil && plain != "":
	default:
		plain = v.Message
	}
	return redactIn(lang, plain, key)
}

// ---- WAV -----------------------------------------------------------------------

type wavData struct {
	channels uint16
	rate     uint32
	// size of the sound itself, in bytes.
	size int
}

// parseWAV reads the header of a 16-bit PCM WAV and checks that all the sound it
// announces is there.
func parseWAV(b []byte) (wavData, error) {
	var w wavData
	if len(b) < 12 || string(b[0:4]) != "RIFF" || string(b[8:12]) != "WAVE" {
		return w, errSpeechAudio
	}
	format := false
	for at := 12; at+8 <= len(b); {
		id, size := string(b[at:at+4]), int64(binary.LittleEndian.Uint32(b[at+4:at+8]))
		at += 8
		if size > int64(len(b)-at) {
			return w, errSpeechAudio
		}
		switch id {
		case "fmt ":
			if size < 16 || binary.LittleEndian.Uint16(b[at:]) != 1 || binary.LittleEndian.Uint16(b[at+14:]) != 16 {
				return w, errSpeechAudio
			}
			w.channels, w.rate = binary.LittleEndian.Uint16(b[at+2:]), binary.LittleEndian.Uint32(b[at+4:])
			format = w.channels >= 1 && w.channels <= 2 && w.rate >= 1
			if !format {
				return w, errSpeechAudio
			}
		case "data":
			if !format || size == 0 || size%(2*int64(w.channels)) != 0 {
				return w, errSpeechAudio
			}
			w.size = int(size)
			return w, nil
		}
		at += int(size + size&1)
	}
	return w, errSpeechAudio
}

// repairWAV fills in the two sizes a streamed reading leaves unknown
// (0xFFFFFFFF) and checks the result.
func repairWAV(b []byte) ([]byte, error) {
	if len(b) <= 44 {
		return nil, errSpeechAudio
	}
	const unknown = 0xFFFFFFFF
	if binary.LittleEndian.Uint32(b[4:8]) == unknown && binary.LittleEndian.Uint32(b[40:44]) == unknown &&
		string(b[12:22]) == "fmt \x10\x00\x00\x00\x01\x00" && string(b[36:40]) == "data" {
		b = slices.Clone(b)
		binary.LittleEndian.PutUint32(b[4:8], uint32(len(b)-8))
		binary.LittleEndian.PutUint32(b[40:44], uint32(len(b)-44))
	}
	if _, e := parseWAV(b); e != nil {
		return nil, e
	}
	return b, nil
}

// wavSeconds is how long a 16-bit WAV plays.
func wavSeconds(wav []byte) (float64, error) {
	w, e := parseWAV(wav)
	if e != nil {
		return 0, e
	}
	return float64(w.size) / (float64(w.rate) * float64(w.channels) * 2), nil
}

// checkRecording is what the recognition endpoint takes: 16-bit mono or stereo
// WAV at a known rate, at most 120 seconds and 8 MiB.
func checkRecording(wav []byte) error {
	if len(wav) > speechMaxRecording {
		return errSpeechTooLarge
	}
	w, e := parseWAV(wav)
	if e != nil {
		return e
	}
	if !slices.Contains(speechRates, w.rate) {
		return errSpeechAudio
	}
	if float64(w.size) > float64(speechMaxRecordingSeconds)*float64(w.rate)*float64(w.channels)*2 {
		return errSpeechTooLong
	}
	return nil
}

// ---- the service's side ----------------------------------------------------------

// speechLineLocked is the language model service that reads aloud and listens:
// the line of the 协作助手 when usable, else the first usable one. The error says
// why there is none, in the interface language.
func (s *Service) speechLineLocked() (Connection, string, error) {
	if s.hostedLocked() {
		return Connection{}, "", s.fail("speech.err.hosted")
	}
	line, e := s.assistLineLocked()
	return line.c, line.key, e
}

// speechFailText is the sentence for a failed reading (speechTTS) or
// recognition (speechASR). It may quote the service, so it is shown to the
// person and never stored in a log or a monitor row.
func (s *Service) speechFailText(kind string, e error) string {
	var se *speechError
	if !errors.As(e, &se) {
		return s.redact(e.Error(), "")
	}
	switch {
	case errors.Is(e, errSpeechTooLong):
		return s.msg("speech.err.recording.long", "seconds", speechMaxRecordingSeconds)
	case errors.Is(e, errSpeechTooLarge):
		return s.msg("speech.err.recording.large", "max", speechMaxRecording>>20)
	case errors.Is(e, errSpeechAudio) && se.Stage == speechUnsent:
		return s.msg("speech.err.recording.format")
	case errors.Is(e, errSpeechInput):
		return s.msg("speech.err.input")
	case se.Stage == speechUnsent:
		return s.msg("speech.err.unsent", "error", se.Detail)
	case se.Stage == speechCut && kind == speechTTS:
		return s.msg("speech.err.cut.tts")
	case se.Stage == speechCut:
		return s.msg("speech.err.cut.asr")
	}
	switch {
	case speechMissing(e):
		if kind == speechTTS {
			return s.msg("speech.err.missing.tts")
		}
		return s.msg("speech.err.missing.asr")
	case se.Status == 400 || se.Status == 413 || se.Status == 422:
		if kind == speechTTS {
			return s.msg("speech.err.unreadable", "status", se.Status)
		}
		return s.msg("speech.err.unheard", "status", se.Status)
	case se.Status == 401 || se.Status == 402 || se.Status == 403:
		return s.msg("speech.err.key", "status", se.Status)
	case se.Status == 429:
		return s.msg("speech.err.busy", "status", se.Status)
	case se.Status == 408 || se.Status >= 500:
		return s.msg("speech.err.later", "status", se.Status)
	}
	return s.msg("speech.err.refused", "status", se.Status, "error", s.providerWords(se.Detail))
}

// speechDone records one speech request for the model monitor and remembers
// whether the line has speech. A request that never left the computer is not
// recorded. Call it without s.mu held.
func (s *Service) speechDone(kind string, c Connection, started time.Time, e error) {
	var se *speechError
	errors.As(e, &se)
	// Stopped by the person or by closing: the HTTP client reports the cause.
	stopped := errors.Is(e, context.Canceled) || errors.Is(e, errAssistStopped)
	if se != nil && se.Stage == speechUnsent && (stopped || errors.Is(e, errSpeechInput) || errors.Is(e, errSpeechAudio) || errors.Is(e, errSpeechTooLong) || errors.Is(e, errSpeechTooLarge)) {
		return
	}
	stage := s.msg("assist.llmStage.tts")
	if kind == speechASR {
		stage = s.msg("assist.llmStage.asr")
	}
	call := LLMCall{ID: NewID(), At: Now(), Kind: kind, ConnectionID: c.ID, ConnectionName: c.Name, Stage: stage, Status: "completed"}
	switch {
	case e == nil:
		call.HTTPStatus = 200
	case stopped:
		call.Stage = s.msg("assist.llmStage.stopped", "stage", stage)
	default:
		call.Status = "error"
		if se != nil {
			call.HTTPStatus = se.Status
			// The service's own words are left out: they may repeat what was sent.
			// What is kept is what went wrong with the connection, or the status.
			switch {
			case se.Stage == speechRefused:
				call.Error = fmt.Sprintf("HTTP %d", se.Status)
			case errors.Is(se, errSpeechReply):
				call.Error = errSpeechReply.Error()
			case se.cause != nil:
				call.Status, call.Error = "dropped", netRecord(c, se.cause)
			}
		}
	}
	s.saveLLMCall(call, started)
	if e == nil || speechMissing(e) {
		s.mu.Lock()
		defer s.mu.Unlock()
		// An endpoint that has answered in this run is there. A page in its place
		// later (a gateway fault, the sign-in page of a network) fails that one
		// request and leaves the line its speech: since a failed step is said
		// aloud, a reading can be asked for while the network is down.
		worked := kind + "|" + speechKey(c)
		if e != nil && s.assist.answered[worked] {
			return
		}
		if e == nil {
			if s.assist.answered == nil {
				s.assist.answered = map[string]bool{}
			}
			s.assist.answered[worked] = true
		}
		if s.assist.speech == nil {
			s.assist.speech = map[string]string{}
		}
		value := "yes"
		if e != nil {
			value = "no"
		}
		s.assist.speech[speechKey(c)] = value
		if kind == speechTTS {
			if s.assist.noReading == nil {
				s.assist.noReading = map[string]bool{}
			}
			s.assist.noReading[speechKey(c)] = e != nil
		}
	}
}

// speechKey names a line for what is remembered about its speech: a changed
// address or key is tried afresh.
func speechKey(c Connection) string { return c.ID + "|" + c.BaseURL + "|" + c.Credential }

// ---- the 协作助手's voice ----------------------------------------------------------

const (
	assistSpeechRunes = 500
	assistSpeakLimit  = 60 * time.Second
	assistListenLimit = 60 * time.Second
)

// AssistSound is one reading: a whole WAV file (16-bit PCM), base64.
type AssistSound struct {
	WAV     string  `json:"wav"`
	Seconds float64 `json:"seconds"`
}

// AssistSpeak reads up to 500 characters aloud. CancelAssist(requestID) stops it.
func (s *Service) AssistSpeak(requestID, text, voice string) (AssistSound, error) {
	text = strings.TrimSpace(text)
	if n := utf8.RuneCountInString(text); n < 1 || n > assistSpeechRunes {
		return AssistSound{}, s.fail("speech.err.text", "max", assistSpeechRunes)
	}
	if !slices.Contains(speechVoices, voice) {
		return AssistSound{}, s.fail("speech.err.voice")
	}
	s.mu.Lock()
	c, key, e := s.speechLineLocked()
	if e != nil {
		s.mu.Unlock()
		return AssistSound{}, e
	}
	ctx, done, e := s.assistBeginLocked(requestID, assistSpeakLimit)
	client := s.assistClientLocked()
	s.mu.Unlock()
	if e != nil {
		return AssistSound{}, e
	}
	defer done()
	started := time.Now()
	sound, e := speechSynthesize(ctx, client, c, key, text, voice)
	s.speechDone(speechTTS, c, started, e)
	if e != nil {
		if s.assistStopped(ctx) {
			return AssistSound{}, s.fail("assist.canceled")
		}
		return AssistSound{}, errors.New(s.speechFailText(speechTTS, e))
	}
	seconds, e := wavSeconds(sound)
	if e != nil {
		return AssistSound{}, s.fail("speech.err.cut.tts")
	}
	return AssistSound{WAV: base64.StdEncoding.EncodeToString(sound), Seconds: seconds}, nil
}

// AssistTranscribe writes down one utterance (base64 of a 16-bit WAV, at most
// 120 seconds and 8 MiB). "" means nothing was said. CancelAssist(requestID)
// stops it.
func (s *Service) AssistTranscribe(requestID, wavBase64 string) (string, error) {
	if len(wavBase64) > base64.StdEncoding.EncodedLen(speechMaxRecording) {
		return "", s.fail("speech.err.recording.large", "max", speechMaxRecording>>20)
	}
	wav, e := base64.StdEncoding.DecodeString(wavBase64)
	if e != nil {
		return "", s.fail("speech.err.recording.format")
	}
	// A recording that cannot be sent is refused before anything else happens.
	if e = checkRecording(wav); e != nil {
		return "", errors.New(s.speechFailText(speechASR, &speechError{Stage: speechUnsent, cause: e}))
	}
	s.mu.Lock()
	c, key, e := s.speechLineLocked()
	if e != nil {
		s.mu.Unlock()
		return "", e
	}
	ctx, done, e := s.assistBeginLocked(requestID, assistListenLimit)
	client := s.assistClientLocked()
	s.mu.Unlock()
	if e != nil {
		return "", e
	}
	defer done()
	started := time.Now()
	text, e := speechRecognize(ctx, client, c, key, wav)
	s.speechDone(speechASR, c, started, e)
	if e != nil {
		if s.assistStopped(ctx) {
			return "", s.fail("assist.canceled")
		}
		return "", errors.New(s.speechFailText(speechASR, e))
	}
	return text, nil
}
