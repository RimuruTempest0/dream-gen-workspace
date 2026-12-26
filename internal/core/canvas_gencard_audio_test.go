package core

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

// ---- helpers --------------------------------------------------------------------------------

// sayWAV answers a reading the way the service streams it.
func sayWAV(w http.ResponseWriter, samples int) {
	w.Header().Set("Content-Type", "audio/wav")
	w.Write(streamedWAV(samples))
}

func readingFake(t *testing.T) *assistFake {
	return newAssistFake(t, func(_ int, w http.ResponseWriter, _ *http.Request) { sayWAV(w, 12000) })
}

func audioCardOf(id, prompt string, requests ...string) CanvasCard {
	return CanvasCard{ID: id, Kind: cardAudioGen, W: 340, H: 150, Prompt: prompt, AudioRequests: requests}
}

func scriptCardOf(id, text string) CanvasCard {
	return CanvasCard{ID: id, Kind: cardScript, X: 400, W: 240, H: 280, Text: text}
}

// putCards saves the canvas with these cards and links.
func putCards(t *testing.T, s *Service, canvasID string, links []CanvasLink, cards ...CanvasCard) {
	t.Helper()
	c, e := s.GetCanvas(canvasID)
	if e != nil {
		t.Fatal(e)
	}
	c.Cards, c.Links = cards, links
	if _, e = s.SaveCanvas(c); e != nil {
		t.Fatal(e)
	}
}

func planAudio(t *testing.T, s *Service, canvasID, cardID string) CardAudioPlan {
	t.Helper()
	p, e := s.PlanCardAudio(canvasID, cardID)
	if e != nil {
		t.Fatal(e)
	}
	return p
}

// read plans, sends and waits for one request of the card "a".
func read(t *testing.T, s *Service, canvasID, requestID string) CardAudioState {
	t.Helper()
	p := planAudio(t, s, canvasID, "a")
	if p.Blocked != "" {
		t.Fatal(p.Blocked)
	}
	if e := s.GenerateCardAudio(canvasID, "a", requestID, p.Token); e != nil {
		t.Fatal(e)
	}
	s.readings.wg.Wait()
	return audioState(t, s, requestID)
}

func audioState(t *testing.T, s *Service, requestID string) CardAudioState {
	t.Helper()
	out, e := s.CanvasAudioStates([]string{requestID})
	if e != nil || len(out) != 1 || out[0].RequestID != requestID {
		t.Fatal(out, e)
	}
	return out[0]
}

// audioService is a service with a speech line at base and a canvas holding the
// card "a" with these request ids.
func audioService(t *testing.T, base string, requests ...string) (*Service, string) {
	t.Helper()
	s, _, canvasID := assistService(t, base)
	putCards(t, s, canvasID, nil, audioCardOf("a", "你好，world", requests...))
	return s, canvasID
}

func audioRecords(t *testing.T, s *Service) []CardAudio {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	all, e := List[CardAudio](s.store, audioKind)
	if e != nil {
		t.Fatal(e)
	}
	return all
}

// ---- planning and sending ---------------------------------------------------------------------

func TestCardAudioSendsOnceWhatWasPlannedAndKeepsTheSound(t *testing.T) {
	fake := readingFake(t)
	s, connection, canvasID := assistService(t, fake.URL)
	card := audioCardOf("a", "开场白 one", "req-1")
	card.Voice = cardVoiceTide
	putCards(t, s, canvasID, []CanvasLink{inputLink("t1", "a"), inputLink("t2", "a")},
		card, scriptCardOf("t1", "海边的早晨。"), scriptCardOf("t2", "Then noon."))
	want := "开场白 one\n\n海边的早晨。\n\nThen noon."

	plan := planAudio(t, s, canvasID, "a")
	if plan.Blocked != "" || plan.Token == "" || plan.Voice != cardVoiceTide {
		t.Fatalf("%+v", plan)
	}
	if plan.Characters != utf8.RuneCountInString(want) || plan.Billed != billedCharacters(want) || plan.Billed <= plan.Characters {
		t.Fatalf("%d %d", plan.Characters, plan.Billed)
	}
	if plan.Line.ID != connection.ID || plan.Line.Name != "助手模型" || plan.Line.Model != "test-llm" || plan.Line.Managed != "" {
		t.Fatalf("%+v", plan.Line)
	}
	if fake.hits() != 0 {
		t.Fatal("planning called the service")
	}
	if e := s.GenerateCardAudio(canvasID, "a", "req-1", plan.Token); e != nil {
		t.Fatal(e)
	}
	// The same request again is the same reading.
	if e := s.GenerateCardAudio(canvasID, "a", "req-1", plan.Token); e != nil {
		t.Fatal(e)
	}
	s.readings.wg.Wait()
	if e := s.GenerateCardAudio(canvasID, "a", "req-1", plan.Token); e != nil {
		t.Fatal(e)
	}
	s.readings.wg.Wait()
	if fake.hits() != 1 {
		t.Fatal("sent", fake.hits(), "times")
	}

	// Exactly what the service is asked.
	call := fake.call(0)
	if call.path != "/v1/tools/tts" || call.header.Get("Authorization") != "Bearer "+assistTestKey ||
		call.header.Get("x-api-key") != "" || call.header.Get("Content-Type") != "application/json" {
		t.Fatal(call.path, call.header)
	}
	if !reflect.DeepEqual(call.body, map[string]any{"text": want, "format": "wav", "voice_id": "tide"}) {
		t.Fatalf("%q", call.raw)
	}

	state := audioState(t, s, "req-1")
	if state.State != "done" || state.AudioID == "" || state.Seconds != 0.5 || state.Error != "" {
		t.Fatalf("%+v", state)
	}
	stored, e := os.ReadFile(filepath.Join(s.Root(), "audio", state.AudioID+".wav"))
	if e != nil || !bytes.Equal(stored, testWAV(24000, 1, 12000)) {
		t.Fatal("the header was not repaired", e)
	}
	records := audioRecords(t, s)
	if len(records) != 1 {
		t.Fatal(records)
	}
	a := records[0]
	if a.ID != state.AudioID || a.CanvasID != canvasID || a.CardID != "a" || a.RequestID != "req-1" || a.File != "audio/"+a.ID+".wav" ||
		a.Bytes != int64(len(stored)) || a.Seconds != 0.5 || a.Voice != cardVoiceTide || a.Status != "done" || a.CreatedAt == "" || a.FinishedAt == "" {
		t.Fatalf("%+v", a)
	}
	// One monitor row, without the words or the key.
	calls := assistCalls(t, s)
	if len(calls) != 1 || calls[0].Kind != "tts" || calls[0].Status != "completed" {
		t.Fatalf("%+v", calls)
	}
	raw, _ := json.Marshal(calls)
	logs, _ := s.ListLogs("", "", "", 0, 100)
	logged, _ := json.Marshal(logs)
	for _, secret := range []string{"海边", "Then noon", assistTestKey} {
		if strings.Contains(string(raw)+string(logged), secret) {
			t.Fatal("kept", secret)
		}
	}
}

func TestCardAudioLeavesTheDefaultVoiceToTheService(t *testing.T) {
	fake := readingFake(t)
	s, canvasID := audioService(t, fake.URL, "req-1")
	if state := read(t, s, canvasID, "req-1"); state.State != "done" {
		t.Fatalf("%+v", state)
	}
	if !reflect.DeepEqual(fake.call(0).body, map[string]any{"text": "你好，world", "format": "wav"}) {
		t.Fatal(fake.call(0).raw)
	}
}

func TestCardAudioPlanSaysWhyItCannotBeSent(t *testing.T) {
	fake := readingFake(t)
	s, connection, canvasID := assistService(t, fake.URL)
	blocked := func(links []CanvasLink, cards ...CanvasCard) CardAudioPlan {
		t.Helper()
		putCards(t, s, canvasID, links, cards...)
		p := planAudio(t, s, canvasID, "a")
		if p.Blocked == "" || p.Token != "" {
			t.Fatalf("not blocked: %+v", p)
		}
		return p
	}
	if p := blocked(nil, audioCardOf("a", " \n ")); p.Blocked != s.msg("genAudio.block.empty") {
		t.Fatal(p.Blocked)
	}
	link := []CanvasLink{inputLink("t1", "a")}
	if p := blocked(link, audioCardOf("a", "说点什么"), scriptCardOf("t1", "  ")); p.Blocked != s.msg("genAudio.block.emptyRef") {
		t.Fatal(p.Blocked)
	}
	// 10 000 billed characters go, one more does not.
	putCards(t, s, canvasID, link, audioCardOf("a", strings.Repeat("字", 2999)), scriptCardOf("t1", strings.Repeat("字", 1999)+"ab"))
	p := planAudio(t, s, canvasID, "a")
	if p.Blocked != "" || p.Billed != 10000 {
		t.Fatal(p.Billed, p.Blocked)
	}
	p = blocked(link, audioCardOf("a", strings.Repeat("字", 2999)), scriptCardOf("t1", strings.Repeat("字", 1999)+"abc"))
	if p.Billed != 10001 || p.Blocked != s.msg("genAudio.block.long", "max", 10000, "billed", 10001) {
		t.Fatal(p.Billed, p.Blocked)
	}

	putCards(t, s, canvasID, nil, audioCardOf("a", "你好", "req-1"))
	s.lic = licenseState{mode: "invalid", message: missingCustomerFile}
	if p = planAudio(t, s, canvasID, "a"); p.Blocked != s.text(missingCustomerFile) || p.Token != "" {
		t.Fatal(p.Blocked)
	}
	// The trial may use the main line only; this one is not it.
	s.lic = licenseState{mode: "trial"}
	if p = planAudio(t, s, canvasID, "a"); p.Blocked == "" {
		t.Fatal("the trial read with a backup line")
	}
	s.lic = licenseState{}

	// A line that answered a reading with 404 once is known to have none.
	s.mu.Lock()
	var c Connection
	_ = s.store.Get("connection", connection.ID, &c)
	s.mu.Unlock()
	s.speechDone(speechTTS, normalizeConnection(c), time.Now(), &speechError{Stage: speechRefused, Status: 404})
	if p = planAudio(t, s, canvasID, "a"); p.Blocked != s.msg("genAudio.err.noSpeech") || p.Line.ID != connection.ID {
		t.Fatal(p.Blocked)
	}
	s.assist.noReading = nil

	if e := s.DeleteConnection(connection.ID); e != nil {
		t.Fatal(e)
	}
	if p = planAudio(t, s, canvasID, "a"); p.Blocked != s.msg("assist.err.noLine") {
		t.Fatal(p.Blocked)
	}
	if fake.hits() != 0 {
		t.Fatal("called")
	}
}

func TestCardAudioGenerateRefusesWithoutSending(t *testing.T) {
	fake := readingFake(t)
	s, canvasID := audioService(t, fake.URL, "req-1")
	putCards(t, s, canvasID, nil, audioCardOf("a", "你好", "req-1"), scriptCardOf("t", "字"))
	token := planAudio(t, s, canvasID, "a").Token
	refused := func(card, request, token, want string) {
		t.Helper()
		if e := s.GenerateCardAudio(canvasID, card, request, token); e == nil || e.Error() != want {
			t.Fatal(e, "want", want)
		}
	}
	refused("a", "req-2", token, s.msg("genAudio.err.notRecorded"))
	refused("a", "../req", token, s.msg("genAudio.err.notRecorded"))
	refused("t", "req-1", token, s.msg("genAudio.err.card"))
	refused("gone", "req-1", token, s.msg("genAudio.err.card"))
	refused("a", "req-1", "stale", s.msg("genAudio.err.changed"))
	refused("a", "req-1", "", s.msg("genAudio.err.changed"))
	// The words or the voice changed since the confirmation.
	card := audioCardOf("a", "你好吗", "req-1")
	putCards(t, s, canvasID, nil, card)
	refused("a", "req-1", token, s.msg("genAudio.err.changed"))
	card.Prompt, card.Voice = "你好", cardVoiceStella
	putCards(t, s, canvasID, nil, card)
	refused("a", "req-1", token, s.msg("genAudio.err.changed"))
	// A blocked plan is refused with its reason.
	putCards(t, s, canvasID, nil, audioCardOf("a", "", "req-1"))
	refused("a", "req-1", token, s.msg("genAudio.block.empty"))
	if _, e := s.PlanCardAudio("nothing", "a"); e == nil {
		t.Fatal("planned on no canvas")
	}
	if fake.hits() != 0 || len(audioRecords(t, s)) != 0 {
		t.Fatal(fake.hits(), audioRecords(t, s))
	}
	// A request id another card already used is not that card's.
	putCards(t, s, canvasID, nil, audioCardOf("a", "你好", "req-1"), audioCardOf("b", "再见", "req-1"))
	if state := read(t, s, canvasID, "req-1"); state.State != "done" {
		t.Fatalf("%+v", state)
	}
	refused("b", "req-1", planAudio(t, s, canvasID, "b").Token, s.msg("genAudio.err.notRecorded"))
	if fake.hits() != 1 {
		t.Fatal(fake.hits())
	}
}

func TestCardAudioIsBlockedByAMissingReadingOnly(t *testing.T) {
	tts, asr := 200, 404
	fake := newAssistFake(t, func(_ int, w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/v1/tools/tts" && tts == 200:
			sayWAV(w, 2400)
		case r.URL.Path == "/v1/tools/asr" && asr == 200:
			io.WriteString(w, `{"text":"好"}`)
		default:
			w.WriteHeader(404)
		}
	})
	s, canvasID := audioService(t, fake.URL, "req-1")
	heard := base64.StdEncoding.EncodeToString(testWAV(16000, 1, 1600))
	check := func(step string, blocked bool) {
		t.Helper()
		want := ""
		if blocked {
			want = s.msg("genAudio.err.noSpeech")
		}
		if p := planAudio(t, s, canvasID, "a"); p.Blocked != want {
			t.Fatalf("%s: blocked %q, want %q", step, p.Blocked, want)
		}
	}
	// The service writes nothing down, and reads all the same.
	if _, e := s.AssistTranscribe("r1", heard); e == nil {
		t.Fatal("heard")
	}
	if got := s.AssistSettings().Speech; got != "no" {
		t.Fatal(got)
	}
	check("no recognition", false)
	// A reading the assistant asked for found none: a card's would not either,
	// also after something was written down.
	tts, asr = 404, 200
	if _, e := s.AssistSpeak("r2", "好", ""); e == nil {
		t.Fatal("read")
	}
	check("no reading", true)
	if _, e := s.AssistTranscribe("r3", heard); e != nil {
		t.Fatal(e)
	}
	check("recognition works", true)
	tts = 200
	if _, e := s.AssistSpeak("r4", "好", ""); e != nil {
		t.Fatal(e)
	}
	check("reading works again", false)
}

// ---- a record that cannot be written ------------------------------------------------------------

// refuseAudioRecords makes the database refuse to write the audio records, as a
// full disk would, until the returned function is called.
func refuseAudioRecords(t *testing.T, s *Service) func() {
	t.Helper()
	exec := func(q string) {
		t.Helper()
		s.mu.Lock()
		defer s.mu.Unlock()
		if _, e := s.store.db.Exec(q); e != nil {
			t.Fatal(e)
		}
	}
	exec(`CREATE TRIGGER refuse_audio BEFORE INSERT ON objects WHEN NEW.kind='audio' BEGIN SELECT RAISE(ABORT,'refused'); END`)
	return func() { exec(`DROP TRIGGER refuse_audio`) }
}

// readUnrecorded sends "req-1" of the card "a" and lets it end while its record
// cannot be written.
func readUnrecorded(t *testing.T, s *Service, canvasID string, arrived, release chan struct{}) (string, func()) {
	t.Helper()
	token := planAudio(t, s, canvasID, "a").Token
	if e := s.GenerateCardAudio(canvasID, "a", "req-1", token); e != nil {
		t.Fatal(e)
	}
	<-arrived
	allow := refuseAudioRecords(t, s)
	close(release)
	s.readings.wg.Wait()
	if records := audioRecords(t, s); len(records) != 1 || records[0].Status != audioRunning {
		t.Fatal("the record was written:", records)
	}
	return token, allow
}

func TestCardAudioIsNotLostWhenItsRecordCannotBeWritten(t *testing.T) {
	fake, arrived, release := held(t)
	s, canvasID := audioService(t, fake.URL, "req-1")
	before, _ := s.Dashboard()
	token, allow := readUnrecorded(t, s, canvasID, arrived, release)

	state := audioState(t, s, "req-1")
	if state.State != "done" || state.AudioID == "" || state.Seconds != 0.1 {
		t.Fatalf("%+v", state)
	}
	if after, _ := s.Dashboard(); after.Active != before.Active {
		t.Fatal(after.Active)
	}
	if w := getAudio(s, "GET", "/media/audio/"+state.AudioID, ""); w.Code != 200 || !bytes.Equal(w.Body.Bytes(), testWAV(24000, 1, 2400)) {
		t.Fatal(w.Code)
	}
	if e := s.ExportAudioToPath(state.AudioID, filepath.Join(t.TempDir(), "a.wav")); e != nil {
		t.Fatal(e)
	}
	if e := s.GenerateCardAudio(canvasID, "a", "req-1", token); e != nil || fake.hits() != 1 {
		t.Fatal(e, fake.hits())
	}
	logs, _ := s.ListLogs("", "", "", 0, 100)
	logged, _ := json.Marshal(logs)
	if !strings.Contains(string(logged), "refused") {
		t.Fatal("nothing was logged")
	}

	// A backup made once the database works has the recording.
	allow()
	backup := filepath.Join(t.TempDir(), "b.zip")
	if e := s.CreateBackup(backup); e != nil {
		t.Fatal(e)
	}
	other := testService(t)
	if e := other.RestoreBackup(backup); e != nil {
		t.Fatal(e)
	}
	if w := getAudio(other, "GET", "/media/audio/"+state.AudioID, ""); w.Code != 200 {
		t.Fatal(w.Code)
	}
	if records := audioRecords(t, s); len(records) != 1 || records[0].Status != audioDone || records[0].ID != state.AudioID {
		t.Fatal(records)
	}
}

func TestCardAudioRecordIsWrittenWhenTheProgramCloses(t *testing.T) {
	fake, arrived, release := held(t)
	root := filepath.Join(t.TempDir(), "data")
	s, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	saveAssistLLM(t, s, "line", fake.URL+"/anthropic")
	canvas, e := s.CreateCanvas("画布")
	if e != nil {
		t.Fatal(e)
	}
	putCards(t, s, canvas.ID, nil, audioCardOf("a", "你好", "req-1"))
	_, allow := readUnrecorded(t, s, canvas.ID, arrived, release)
	allow()
	s.Dispose()
	st, e := Open(root)
	if e != nil {
		t.Fatal(e)
	}
	defer st.Close()
	records, e := List[CardAudio](st, audioKind)
	if e != nil || len(records) != 1 || records[0].Status != audioDone {
		t.Fatal(records, e)
	}
}

// The program was killed (or the record never written) after the recording was
// put in place.
func TestCardAudioFindsItsRecordingAfterTheRestart(t *testing.T) {
	root := filepath.Join(t.TempDir(), "data")
	s, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	canvas, e := s.CreateCanvas("画布")
	if e != nil {
		t.Fatal(e)
	}
	sound := testWAV(24000, 1, 12000)
	for id, file := range map[string][]byte{"whole": sound, "half": sound[:len(sound)/2]} {
		if e = os.WriteFile(filepath.Join(root, "audio", id+".wav"), file, 0600); e != nil {
			t.Fatal(e)
		}
		s.mu.Lock()
		e = s.store.Put(audioKind, id, CardAudio{ID: id, CanvasID: canvas.ID, CardID: "a", RequestID: "req-" + id, Status: audioRunning, CreatedAt: Now()})
		s.mu.Unlock()
		if e != nil {
			t.Fatal(e)
		}
	}
	s.Dispose()
	s, e = NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(s.Dispose)
	if state := audioState(t, s, "req-whole"); state.State != "done" || state.AudioID != "whole" || state.Seconds != 0.5 {
		t.Fatalf("%+v", state)
	}
	if w := getAudio(s, "GET", "/media/audio/whole", ""); w.Code != 200 || !bytes.Equal(w.Body.Bytes(), sound) {
		t.Fatal(w.Code)
	}
	// A file that is not a whole recording is none.
	if state := audioState(t, s, "req-half"); state.State != "unknown" || state.Error != s.msg("genAudio.err.interrupted") {
		t.Fatalf("%+v", state)
	}
}

// ---- how a request ends ---------------------------------------------------------------------------

func TestCardAudioStates(t *testing.T) {
	status := func(code int, body string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(code)
			io.WriteString(w, body)
		}
	}
	// The answer ends early.
	cut := func(w http.ResponseWriter, r *http.Request) {
		conn, buffered, _ := w.(http.Hijacker).Hijack()
		buffered.WriteString("HTTP/1.1 200 OK\r\nContent-Type: audio/wav\r\nTransfer-Encoding: chunked\r\n\r\n40\r\n")
		buffered.Write(streamedWAV(100)[:64])
		buffered.Flush()
		conn.Close()
	}
	silent := func(w http.ResponseWriter, r *http.Request) {
		conn, _, _ := w.(http.Hijacker).Hijack()
		conn.Close()
	}
	notSound := status(200, `{"error":{"message":"not sound"}}`)
	for name, v := range map[string]struct {
		answer http.HandlerFunc
		state  string
		key    string
		args   []any
	}{
		"no speech 404":    {status(404, "not found"), "failed", "genAudio.err.noSpeech", nil},
		"no speech 405":    {status(405, ""), "failed", "genAudio.err.noSpeech", nil},
		"unreadable":       {status(400, "{}"), "failed", "speech.err.unreadable", []any{"status", 400}},
		"key":              {status(401, "{}"), "failed", "speech.err.key", []any{"status", 401}},
		"busy":             {status(429, "{}"), "failed", "speech.err.busy", []any{"status", 429}},
		"server error":     {status(503, "{}"), "failed", "speech.err.later", []any{"status", 503}},
		"gateway 502":      {status(502, "bad gateway"), "unknown", "genAudio.err.gateway", []any{"status", 502}},
		"gateway 504":      {status(504, ""), "unknown", "genAudio.err.gateway", []any{"status", 504}},
		"cut":              {cut, "unknown", "genAudio.err.cut", nil},
		"closed":           {silent, "unknown", "genAudio.err.cut", nil},
		"not sound at 200": {notSound, "unknown", "genAudio.err.cut", nil},
	} {
		fake := newAssistFake(t, func(_ int, w http.ResponseWriter, r *http.Request) { v.answer(w, r) })
		s, canvasID := audioService(t, fake.URL, "req-1")
		state := read(t, s, canvasID, "req-1")
		want := s.msg(v.key, v.args...)
		if state.State != v.state || state.Error != want || state.AudioID != "" || fake.hits() != 1 {
			t.Errorf("%s: %+v (%d), want %s %q", name, state, fake.hits(), v.state, want)
		}
		if entries, _ := os.ReadDir(filepath.Join(s.Root(), "audio")); len(entries) != 0 {
			t.Errorf("%s: left files", name)
		}
	}
}

func TestCardAudioThatNeverReachesTheServiceFailsFree(t *testing.T) {
	server := httptest.NewServer(http.NotFoundHandler())
	server.Close()
	s, canvasID := audioService(t, server.URL, "req-1")
	state := read(t, s, canvasID, "req-1")
	if state.State != "failed" || !strings.HasPrefix(state.Error, strings.Split(s.msg("speech.err.unsent", "error", "|"), "|")[0]) {
		t.Fatalf("%+v", state)
	}
	if strings.Contains(state.Error, "127.0.0.1") {
		t.Fatal("the address is shown:", state.Error)
	}
	if unsent := audioState(t, s, "nobody"); unsent.State != "unsent" || unsent.Error != "" {
		t.Fatalf("%+v", unsent)
	}
}

// held is a speech service that answers only when released.
func held(t *testing.T) (*assistFake, chan struct{}, chan struct{}) {
	arrived, release := make(chan struct{}, 8), make(chan struct{})
	fake := newAssistFake(t, func(_ int, w http.ResponseWriter, r *http.Request) {
		arrived <- struct{}{}
		select {
		case <-release:
			sayWAV(w, 2400)
		case <-r.Context().Done():
		}
	})
	return fake, arrived, release
}

func TestCardAudioWaitingBlocksAFolderMoveAndCountsAsWork(t *testing.T) {
	fake, arrived, release := held(t)
	s, canvasID := audioService(t, fake.URL, "req-1")
	before, _ := s.Dashboard()
	if e := s.GenerateCardAudio(canvasID, "a", "req-1", planAudio(t, s, canvasID, "a").Token); e != nil {
		t.Fatal(e)
	}
	<-arrived
	if state := audioState(t, s, "req-1"); state.State != "waiting" || state.StartedAt == "" || state.AudioID != "" {
		t.Fatalf("%+v", state)
	}
	if during, _ := s.Dashboard(); during.Active != before.Active+1 {
		t.Fatal("closing would not ask:", during.Active)
	}
	move := filepath.Join(t.TempDir(), "elsewhere")
	if e := s.ChangeDataDirectory(move, func(string) error { return nil }); e == nil || e.Error() != s.msg("data.location.busy") {
		t.Fatal("moved:", e)
	}
	backup := filepath.Join(t.TempDir(), "b.zip")
	if e := s.CreateBackup(backup); e != nil {
		t.Fatal(e)
	}
	if e := s.RestoreBackup(backup); e == nil || e.Error() != s.msg("data.restore.busy") {
		t.Fatal("restored:", e)
	}
	// Deleting the canvas does not stop a request that was sent: it finishes and
	// keeps its file, like a clip.
	if e := s.DeleteCanvas(canvasID); e != nil {
		t.Fatal(e)
	}
	close(release)
	s.readings.wg.Wait()
	state := audioState(t, s, "req-1")
	if state.State != "done" {
		t.Fatalf("%+v", state)
	}
	if after, _ := s.Dashboard(); after.Active != before.Active {
		t.Fatal(after.Active)
	}
	if _, e := os.Stat(filepath.Join(s.Root(), "audio", state.AudioID+".wav")); e != nil {
		t.Fatal(e)
	}
	if e := s.ChangeDataDirectory(move, func(string) error { return nil }); e != nil {
		t.Fatal(e)
	}
	// The recording went with the data folder.
	if w := getAudio(s, "GET", "/media/audio/"+state.AudioID, ""); w.Code != 200 || s.Root() == "" {
		t.Fatal(w.Code)
	}
	if _, e := os.Stat(filepath.Join(move, "audio", state.AudioID+".wav")); e != nil {
		t.Fatal(e)
	}
}

func TestCardAudioCutByTheProgramClosingIsUnknownAfterTheRestart(t *testing.T) {
	fake, arrived, _ := held(t)
	root := filepath.Join(t.TempDir(), "data")
	s, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	saveAssistLLM(t, s, "line", fake.URL+"/anthropic")
	canvas, e := s.CreateCanvas("画布")
	if e != nil {
		t.Fatal(e)
	}
	putCards(t, s, canvas.ID, nil, audioCardOf("a", "你好", "req-1", "req-2"))
	token := planAudio(t, s, canvas.ID, "a").Token
	if e = s.GenerateCardAudio(canvas.ID, "a", "req-1", token); e != nil {
		t.Fatal(e)
	}
	<-arrived
	s.StopForExit()
	if e = s.GenerateCardAudio(canvas.ID, "a", "req-2", token); e == nil {
		t.Fatal("sent while closing")
	}
	// Dispose waits for the reading before it closes the store.
	s.Dispose()

	// And one the program was killed with: the record still says running.
	s, e = NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	s.mu.Lock()
	e = s.store.Put(audioKind, "killed", CardAudio{ID: "killed", CanvasID: canvas.ID, CardID: "a", RequestID: "req-2", Status: audioRunning, CreatedAt: Now()})
	s.mu.Unlock()
	if e != nil {
		t.Fatal(e)
	}
	half := filepath.Join(root, "audio", ".partial-123")
	if e = os.WriteFile(half, []byte("half"), 0600); e != nil {
		t.Fatal(e)
	}
	s.Dispose()
	s, e = NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(s.Dispose)
	for _, id := range []string{"req-1", "req-2"} {
		if state := audioState(t, s, id); state.State != "unknown" || state.Error != s.msg("genAudio.err.interrupted") {
			t.Fatalf("%s: %+v", id, state)
		}
	}
	if _, e = os.Stat(half); !os.IsNotExist(e) {
		t.Fatal("the half file stayed", e)
	}
	// Never sent again by itself.
	if fake.hits() != 1 {
		t.Fatal(fake.hits())
	}
}

func TestCardAudioKeepsAReadingLongerThanTheAssistantsLimit(t *testing.T) {
	// The service makes up to half an hour of sound in one request.
	const samples = speechMaxSound/2 + 24000
	fake := newAssistFake(t, func(_ int, w http.ResponseWriter, _ *http.Request) { sayWAV(w, samples) })
	s, canvasID := audioService(t, fake.URL, "req-1")
	if state := read(t, s, canvasID, "req-1"); state.State != "done" || state.Seconds != float64(samples)/24000 {
		t.Fatalf("%+v", state)
	}
}

// ---- playing and saving -----------------------------------------------------------------------------

func getAudio(s *Service, method, path, rng string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "http://wails.localhost"+path, nil)
	if rng != "" {
		r.Header.Set("Range", rng)
	}
	w := httptest.NewRecorder()
	s.ServeMedia(w, r)
	return w
}

func TestCardAudioIsServedWithRanges(t *testing.T) {
	fake := readingFake(t)
	s, canvasID := audioService(t, fake.URL, "req-1")
	id := read(t, s, canvasID, "req-1").AudioID
	whole := testWAV(24000, 1, 12000)
	path := "/media/audio/" + id
	w := getAudio(s, "GET", path, "")
	if w.Code != 200 || !bytes.Equal(w.Body.Bytes(), whole) || w.Header().Get("Content-Type") != "audio/wav" ||
		w.Header().Get("X-Content-Type-Options") != "nosniff" || w.Header().Get("Accept-Ranges") != "bytes" || w.Header().Get("ETag") != `"audio-`+id+`"` {
		t.Fatal(w.Code, w.Header())
	}
	for rng, want := range map[string][]byte{
		"bytes=0-9":   whole[:10],
		"bytes=44-99": whole[44:100],
		"bytes=1000-": whole[1000:],
		"bytes=-16":   whole[len(whole)-16:],
	} {
		if w = getAudio(s, "GET", path, rng); w.Code != 206 || !bytes.Equal(w.Body.Bytes(), want) || !strings.HasPrefix(w.Header().Get("Content-Range"), "bytes ") {
			t.Fatal(rng, w.Code, w.Body.Len())
		}
	}
	for _, rng := range []string{"bytes=999999-", "bytes=abc", "bytes=9-1", "chars=0-1"} {
		if w = getAudio(s, "GET", path, rng); w.Code != 416 {
			t.Fatal(rng, w.Code)
		}
	}
	if w = getAudio(s, "HEAD", path, ""); w.Code != 200 || w.Body.Len() != 0 {
		t.Fatal(w.Code)
	}
	if w = getAudio(s, "POST", path, ""); w.Code != 405 {
		t.Fatal(w.Code)
	}

	// Records that are not finished, or name another file, are not served.
	s.mu.Lock()
	for _, a := range []CardAudio{
		{ID: "running", Status: audioRunning, File: "audio/running.wav"},
		{ID: "failed", Status: audioFailed, File: "audio/failed.wav"},
		{ID: "database", Status: audioDone, File: "app.db"},
		{ID: "climbing", Status: audioDone, File: "audio/../app.db"},
		{ID: "other", Status: audioDone, File: "audio/" + id + ".wav"},
		{ID: "lost", Status: audioDone, File: "audio/lost.wav"},
	} {
		if e := s.store.Put(audioKind, a.ID, a); e != nil {
			t.Fatal(e)
		}
	}
	s.mu.Unlock()
	for _, bad := range []string{"running", "failed", "database", "climbing", "other", "lost", "nobody", "", "..%2Fapp.db", "..%5Capp.db", id + ".wav", id + "/x", "../app.db"} {
		if w = getAudio(s, "GET", "/media/audio/"+bad, ""); w.Code != 404 {
			t.Fatal(bad, w.Code)
		}
	}
}

func TestCardAudioIsSavedToAWavFile(t *testing.T) {
	fake := readingFake(t)
	s, canvasID := audioService(t, fake.URL, "req-1")
	id := read(t, s, canvasID, "req-1").AudioID
	folder := t.TempDir()
	for dest, want := range map[string]string{"我的声音": "我的声音.wav", "b.WAV": "b.WAV", "c.mp3": "c.mp3.wav"} {
		if e := s.ExportAudioToPath(id, filepath.Join(folder, dest)); e != nil {
			t.Fatal(e)
		}
		got, e := os.ReadFile(filepath.Join(folder, want))
		if e != nil || !bytes.Equal(got, testWAV(24000, 1, 12000)) {
			t.Fatal(want, e)
		}
	}
	// A file that is there is replaced (the save dialog asked).
	target := filepath.Join(folder, "old.wav")
	if e := os.WriteFile(target, []byte("old"), 0600); e != nil {
		t.Fatal(e)
	}
	if e := s.ExportAudioToPath(id, target); e != nil {
		t.Fatal(e)
	}
	if got, _ := os.ReadFile(target); len(got) <= 3 {
		t.Fatal("not replaced")
	}
	if entries, _ := os.ReadDir(folder); len(entries) != 4 {
		t.Fatal(entries)
	}
	if e := s.ExportAudioToPath(id, "  "); e == nil || e.Error() != s.msg("genAudio.err.noPath") {
		t.Fatal(e)
	}
	for _, bad := range []string{"nobody", "../app.db"} {
		if e := s.ExportAudioToPath(bad, target); e == nil || e.Error() != s.msg("genAudio.err.notReady") {
			t.Fatal(bad, e)
		}
	}
}

// ---- backup ----------------------------------------------------------------------------------------

func TestCardAudioBackupKeepsWhatTheCardsHold(t *testing.T) {
	fake := readingFake(t)
	s, canvasID := audioService(t, fake.URL, "req-1")
	held := read(t, s, canvasID, "req-1").AudioID
	putCards(t, s, canvasID, nil, audioCardOf("a", "别的", "req-2"))
	dropped := read(t, s, canvasID, "req-2").AudioID
	// The card holds the first recording (also as the chosen one) and two requests
	// without a result yet.
	card := audioCardOf("a", "你好", "req-3", "req-4")
	card.Audios, card.ChosenAudio = []string{held}, held
	putCards(t, s, canvasID, nil, card)
	s.mu.Lock()
	for _, a := range []CardAudio{
		{ID: "r3", CanvasID: canvasID, CardID: "a", RequestID: "req-3", Status: audioRunning, CreatedAt: Now()},
		{ID: "r4", CanvasID: canvasID, CardID: "a", RequestID: "req-4", Status: audioFailed, Error: "没做成的原因", CreatedAt: Now()},
	} {
		if e := s.store.Put(audioKind, a.ID, a); e != nil {
			t.Fatal(e)
		}
	}
	s.mu.Unlock()
	if e := os.WriteFile(filepath.Join(s.Root(), "audio", ".partial-1"), []byte("x"), 0600); e != nil {
		t.Fatal(e)
	}
	backup := filepath.Join(t.TempDir(), "b.zip")
	if e := s.CreateBackup(backup); e != nil {
		t.Fatal(e)
	}
	// The live folder keeps every paid recording.
	for _, id := range []string{held, dropped} {
		if _, e := os.Stat(filepath.Join(s.Root(), "audio", id+".wav")); e != nil {
			t.Fatal(e)
		}
	}

	other := testService(t)
	if e := other.RestoreBackup(backup); e != nil {
		t.Fatal(e)
	}
	entries, _ := os.ReadDir(filepath.Join(other.Root(), "audio"))
	if len(entries) != 1 || entries[0].Name() != held+".wav" {
		t.Fatal(entries)
	}
	if w := getAudio(other, "GET", "/media/audio/"+held, ""); w.Code != 200 || !bytes.Equal(w.Body.Bytes(), testWAV(24000, 1, 12000)) {
		t.Fatal(w.Code)
	}
	ids := map[string]bool{}
	for _, a := range audioRecords(t, other) {
		ids[a.ID] = true
	}
	if !reflect.DeepEqual(ids, map[string]bool{held: true, "r3": true, "r4": true}) {
		t.Fatal(ids)
	}
	if state := audioState(t, other, "req-3"); state.State != "unknown" || state.Error != other.msg("genAudio.err.backupInterrupted") {
		t.Fatalf("%+v", state)
	}
	if state := audioState(t, other, "req-4"); state.State != "failed" || state.Error != "没做成的原因" {
		t.Fatalf("%+v", state)
	}
}
