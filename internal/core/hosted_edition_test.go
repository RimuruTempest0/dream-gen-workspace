package core

import (
	"encoding/base64"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"imageworkbench/internal/i18n"
	"imageworkbench/internal/license"
)

// The hosted edition runs on the provider's language model and speech keys, and
// nothing in the program limits their use: until it does, that edition has no
// assistant, no speech and no 音频卡片 readings.

// speakingFake answers a step, a reading and a recognition.
func speakingFake(t *testing.T) *assistFake {
	return newAssistFake(t, func(_ int, w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/tools/tts":
			sayWAV(w, 12000)
		case "/v1/tools/asr":
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"text":"听到了"}`))
		default:
			sseSaying(w, "好")
		}
	})
}

// licensedLine is a service whose language model is the licence's main line, so
// that only the edition decides whether it may be used.
func licensedLine(t *testing.T, base string) (*Service, string) {
	t.Helper()
	s, own, canvasID := assistService(t, base)
	changeConnection(t, s, own.ID, func(c *Connection) { c.Managed = "llm-1" })
	putCards(t, s, canvasID, nil, audioCardOf("a", "你好，world", "req-1"))
	return s, canvasID
}

func TestHostedEditionHasNoAssistantSpeechOrReadings(t *testing.T) {
	past := time.Now().Add(-time.Hour).Format(time.RFC3339)
	for name, state := range map[string]licenseState{
		"trial":    {mode: "trial"},
		"active":   {mode: "active"},
		"expired":  {mode: "active", profile: &license.Profile{ExpiresAt: past}},
		"invalid":  {mode: "invalid", message: invalidHostedFile},
		"mismatch": {mode: "mismatch", message: invalidHostedFile},
	} {
		t.Run(name, func(t *testing.T) {
			fake := newAssistFake(t, func(_ int, w http.ResponseWriter, r *http.Request) {
				t.Errorf("the hosted edition called %s", r.URL.Path)
				sseSaying(w, "好")
			})
			s, canvasID := licensedLine(t, fake.URL)
			massMarket(t)
			s.mu.Lock()
			s.lic = state
			s.mu.Unlock()

			got := s.AssistSettings()
			if got.Available || !got.Hosted || got.Blocked != s.msg("assist.err.hosted") || len(got.Lines) != 0 || got.LineID != "" {
				t.Errorf("settings: %+v", got)
			}
			_, step := s.AssistStep(stepInput(canvasID, "hi"))
			if step == nil || step.Error() != s.msg("assist.err.hosted") {
				t.Error("step:", step)
			}
			_, speak := s.AssistSpeak(NewID(), "你好", "")
			_, listen := s.AssistTranscribe(NewID(), base64.StdEncoding.EncodeToString(testWAV(16000, 1, 1600)))
			for _, e := range []error{speak, listen} {
				if e == nil || e.Error() != s.msg("speech.err.hosted") {
					t.Error("speech:", e)
				}
			}
			_, kept := s.AssistKeepPicture(base64.StdEncoding.EncodeToString(testJPEG(t, 32, 18, 10)))
			if kept == nil || kept.Error() != s.msg("assist.err.hosted") || len(s.assist.pictures) != 0 {
				t.Error("picture:", kept)
			}
			plan := planAudio(t, s, canvasID, "a")
			if plan.Blocked != s.msg("genAudio.err.hosted") || plan.Token != "" || plan.Line != (CardAudioLine{}) {
				t.Errorf("plan: %+v", plan)
			}
			// A token of a plan made before the licence came is no way round it.
			for _, token := range []string{plan.Token, "0123456789abcdef"} {
				if e := s.GenerateCardAudio(canvasID, "a", "req-1", token); e == nil || e.Error() != s.msg("genAudio.err.hosted") {
					t.Error("generate:", e)
				}
			}
			s.readings.wg.Wait()
			if records := audioRecords(t, s); len(records) != 0 {
				t.Errorf("records: %+v", records)
			}
			if state := audioState(t, s, "req-1"); state.State != "unsent" {
				t.Errorf("state: %+v", state)
			}
			if fake.hits() != 0 {
				t.Error("calls:", fake.hits())
			}
		})
	}
}

func TestOtherEditionsKeepTheAssistantSpeechAndReadings(t *testing.T) {
	for name, edition := range map[string]struct {
		massMarket bool
		mode       string
	}{
		"open":                    {massMarket: true},
		"self-use":                {},
		"self-use with a licence": {mode: "active"},
	} {
		t.Run(name, func(t *testing.T) {
			fake := speakingFake(t)
			s, canvasID := licensedLine(t, fake.URL)
			if edition.massMarket {
				massMarket(t)
			}
			s.mu.Lock()
			s.lic = licenseState{mode: edition.mode}
			s.mu.Unlock()

			if got := s.AssistSettings(); !got.Available || got.Hosted || got.Blocked != "" || len(got.Lines) != 1 {
				t.Fatalf("settings: %+v", got)
			}
			if reply, e := s.AssistStep(stepInput(canvasID, "hi")); e != nil || reply.Text != "好" {
				t.Fatal("step:", reply, e)
			}
			if sound, e := s.AssistSpeak(NewID(), "你好", ""); e != nil || sound.WAV == "" {
				t.Fatal("speak:", e)
			}
			if text, e := s.AssistTranscribe(NewID(), base64.StdEncoding.EncodeToString(testWAV(16000, 1, 1600))); e != nil || text != "听到了" {
				t.Fatal("listen:", text, e)
			}
			if state := read(t, s, canvasID, "req-1"); state.State != "done" {
				t.Fatalf("reading: %+v", state)
			}
			if fake.hits() != 4 {
				t.Fatal("calls:", fake.hits())
			}
		})
	}
}

// A card that was on the canvas before the licence came keeps its recordings.
func TestHostedEditionKeepsTheRecordingsOfAnAudioCard(t *testing.T) {
	fake := speakingFake(t)
	s, canvasID := licensedLine(t, fake.URL)
	id := read(t, s, canvasID, "req-1").AudioID
	massMarket(t)
	s.mu.Lock()
	s.lic = licenseState{mode: "active"}
	s.mu.Unlock()

	if state := audioState(t, s, "req-1"); state.State != "done" || state.AudioID != id {
		t.Fatalf("%+v", state)
	}
	if r := getAudio(s, "GET", "/media/audio/"+id, ""); r.Code != 200 || r.Body.Len() == 0 {
		t.Fatal(r.Code)
	}
	if e := s.ExportAudioToPath(id, filepath.Join(t.TempDir(), "a.wav")); e != nil {
		t.Fatal(e)
	}
	// The card can be deleted like any other.
	putCards(t, s, canvasID, nil)
	if fake.hits() != 1 {
		t.Fatal("calls:", fake.hits())
	}
}

// A hosted customer has no console of a video model to look into: a clip's
// stored reason sends them to the provider, whatever language and whatever
// edition it was stored in.
func TestHostedClipReasonsSendToTheProvider(t *testing.T) {
	// The words that send somebody to a console, per language.
	console := map[string]string{
		i18n.ZhCN: "后台", i18n.En: "console", i18n.Vi: "trang quản trị",
		i18n.Ja: "管理画面", i18n.Ko: "콘솔",
	}
	provider := map[string]string{
		i18n.ZhCN: "提供方", i18n.En: "your provider", i18n.Vi: "nhà cung cấp",
		i18n.Ja: "提供元", i18n.Ko: "제공업체",
	}
	reasons := func(lang string) []string {
		interrupted := i18n.T(lang, "video.err.interrupted")
		return []string{
			interrupted,
			i18n.T(lang, "video.err.refusedMaybe", "status", 502, "error", "bad gateway"),
			i18n.T(lang, "video.err.checkGaveUp", "hours", 24, "reason", "no network"),
			i18n.T(lang, "video.err.watchEnded", "hours", 24),
			i18n.T(lang, "video.err.trialResendStopped", "reason", interrupted),
		}
	}
	s := testService(t)
	ids := []string{}
	stored := map[string]string{}
	s.mu.Lock()
	for _, lang := range i18n.Languages {
		for n, reason := range reasons(lang) {
			id := "req-" + lang + "-" + string(rune('a'+n))
			ids = append(ids, id)
			stored[id] = reason
			task := VideoTask{ID: id, RequestID: id, Status: "unknown", Error: reason, CreatedAt: Now()}
			if e := s.store.Put("video_task", id, task); e != nil {
				s.mu.Unlock()
				t.Fatal(e)
			}
		}
	}
	// And a request whose first attempt's reason is told beside the resend.
	first := VideoTask{ID: "first", RequestID: "resent", Status: "unknown", Error: i18n.T(i18n.ZhCN, "video.err.interrupted"), CreatedAt: Now()}
	second := VideoTask{ID: "second", RequestID: "resent", Status: "failed", Error: "refused", Attempt: 1, CreatedAt: Now()}
	for _, task := range []VideoTask{first, second} {
		if e := s.store.Put("video_task", task.ID, task); e != nil {
			s.mu.Unlock()
			t.Fatal(e)
		}
	}
	s.mu.Unlock()

	states := func() (map[string]string, string) {
		t.Helper()
		out, e := s.CanvasClipStates(append(ids, "resent"))
		if e != nil {
			t.Fatal(e)
		}
		reasons, last := map[string]string{}, ""
		for _, st := range out {
			if st.RequestID == "resent" {
				last = st.LastUnknown
				continue
			}
			reasons[st.RequestID] = st.Error
		}
		return reasons, last
	}
	// The other editions read what was stored.
	got, last := states()
	for id, reason := range stored {
		if got[id] != reason {
			t.Errorf("%s: %q", id, got[id])
		}
	}
	if last != first.Error {
		t.Error(last)
	}

	massMarket(t)
	s.mu.Lock()
	s.lic = licenseState{mode: "active"}
	s.mu.Unlock()
	got, last = states()
	for _, lang := range i18n.Languages {
		for n := range reasons(lang) {
			id := "req-" + lang + "-" + string(rune('a'+n))
			text := got[id]
			if strings.Contains(strings.ToLower(text), console[lang]) || !strings.Contains(text, provider[lang]) {
				t.Errorf("%s: %q", id, text)
			}
		}
	}
	if strings.Contains(last, "后台") || !strings.Contains(last, "提供方") {
		t.Error(last)
	}
}
