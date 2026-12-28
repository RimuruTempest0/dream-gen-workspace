package core

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

// testWAV is a real 16-bit PCM WAV with the given number of samples a channel.
func testWAV(rate, channels, samples int) []byte {
	data := make([]byte, samples*channels*2)
	b := []byte("RIFF\x00\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00")
	b = binary.LittleEndian.AppendUint16(b, uint16(channels))
	b = binary.LittleEndian.AppendUint32(b, uint32(rate))
	b = binary.LittleEndian.AppendUint32(b, uint32(rate*channels*2))
	b = binary.LittleEndian.AppendUint16(b, uint16(channels*2))
	b = binary.LittleEndian.AppendUint16(b, 16)
	b = append(b, "data"...)
	b = binary.LittleEndian.AppendUint32(b, uint32(len(data)))
	b = append(b, data...)
	binary.LittleEndian.PutUint32(b[4:8], uint32(len(b)-8))
	return b
}

// streamedWAV is testWAV as the service streams it: both sizes unknown.
func streamedWAV(samples int) []byte {
	b := testWAV(24000, 1, samples)
	binary.LittleEndian.PutUint32(b[4:8], 0xFFFFFFFF)
	binary.LittleEndian.PutUint32(b[40:44], 0xFFFFFFFF)
	return b
}

func TestWAVHeaders(t *testing.T) {
	whole, e := repairWAV(streamedWAV(12000))
	if e != nil || !bytes.Equal(whole, testWAV(24000, 1, 12000)) {
		t.Fatal(e)
	}
	if n, e := wavSeconds(whole); e != nil || n != 0.5 {
		t.Fatal(n, e)
	}
	// A header with its sizes already in it is left as it is.
	if again, e := repairWAV(testWAV(16000, 2, 160)); e != nil || !bytes.Equal(again, testWAV(16000, 2, 160)) {
		t.Fatal(e)
	}
	eightBit := testWAV(16000, 1, 100)
	eightBit[34] = 8
	floats := testWAV(16000, 1, 100)
	floats[20] = 3
	for name, b := range map[string][]byte{
		"empty":                 nil,
		"a header only":         streamedWAV(0),
		"not RIFF":              []byte(strings.Repeat("x", 100)),
		"announces more":        testWAV(16000, 1, 100)[:200],
		"half a sample":         streamedWAV(100)[:243],
		"8 bits":                eightBit,
		"floating point":        floats,
		"an error page":         []byte(`{"error":{"message":"busy, please try again later, thank you"}}`),
		"three channels":        testWAV(16000, 3, 100),
		"streamed, not 44 long": append(streamedWAV(100)[:36], []byte("LIST\xff\xff\xff\xffmore data here")...),
	} {
		if _, e := repairWAV(b); e == nil {
			t.Error(name, "was taken")
		}
	}
}

func TestBilledCharactersAndSpeechOrigin(t *testing.T) {
	for text, want := range map[string]int{"": 0, "ab c1。": 6, "你好": 4, "你好 ok": 7, "こんにちは": 5, "안녕": 2} {
		if got := billedCharacters(text); got != want {
			t.Error(text, got, want)
		}
	}
	for base, want := range map[string]string{
		"https://example.com/anthropic":    "https://example.com",
		"https://example.com/anthropic/v1": "https://example.com",
		"http://127.0.0.1:8080/v1":         "http://127.0.0.1:8080",
	} {
		if got, e := speechOrigin(Connection{BaseURL: base}); e != nil || got != want {
			t.Error(base, got, e)
		}
	}
	if _, e := speechOrigin(Connection{BaseURL: "not an address"}); e == nil {
		t.Error("taken")
	}
}

// ---- the two calls -----------------------------------------------------------------

func speechServer(t *testing.T, handle http.HandlerFunc) (Connection, *atomic.Int32) {
	t.Helper()
	hits := &atomic.Int32{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		handle(w, r)
	}))
	t.Cleanup(server.Close)
	return Connection{ID: "line", Kind: "llm", BaseURL: server.URL + "/anthropic", AuthMode: "api-key"}, hits
}

func TestSpeechSynthesizeAsksTheOriginWithBearer(t *testing.T) {
	c, _ := speechServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/v1/tools/tts" || r.Header.Get("Authorization") != "Bearer k-1" || r.Header.Get("x-api-key") != "" || r.Header.Get("anthropic-version") != "" || r.Header.Get("Content-Type") != "application/json" {
			t.Error(r.Method, r.URL.Path, r.Header)
		}
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		voice, has := body["voice_id"]
		if body["format"] != "wav" || (body["text"] == "有声音" && voice != "tide") || (body["text"] == "默认 <b>" && has) {
			t.Error(body)
		}
		w.Header().Set("Content-Type", "audio/wav")
		w.Write(streamedWAV(2400))
	})
	for text, voice := range map[string]string{"有声音": "tide", "默认 <b>": ""} {
		got, e := speechSynthesize(context.Background(), llmHTTPClient(), c, "k-1", text, voice)
		if e != nil || !bytes.Equal(got, testWAV(24000, 1, 2400)) {
			t.Fatal(text, e)
		}
	}
}

func TestSpeechFailuresSayWhetherAnythingMayBeCharged(t *testing.T) {
	answer := func(status int, body string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			io.Copy(io.Discard, r.Body)
			w.WriteHeader(status)
			io.WriteString(w, body)
		}
	}
	cut := func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		conn, buffered, _ := w.(http.Hijacker).Hijack()
		buffered.WriteString("HTTP/1.1 200 OK\r\nContent-Type: audio/wav\r\nTransfer-Encoding: chunked\r\n\r\n40\r\n")
		buffered.Write(streamedWAV(100)[:64])
		buffered.Flush()
		conn.Close()
	}
	silent := func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		conn, _, _ := w.(http.Hijacker).Hijack()
		conn.Close()
	}
	ctx := context.Background()
	for name, c := range map[string]struct {
		handle http.HandlerFunc
		stage  speechStage
		status int
		say    string
	}{
		"not there":       {answer(404, "no"), speechRefused, 404, "没有朗读功能"},
		"not allowed":     {answer(405, "no"), speechRefused, 405, "没有朗读功能"},
		"nothing to read": {answer(400, `{"error":"nothing to read"}`), speechRefused, 400, "读不了"},
		"bad key":         {answer(401, `{"error":{"message":"bad k-1"}}`), speechRefused, 401, "拒绝了这个 Key"},
		"busy":            {answer(429, ""), speechRefused, 429, "太忙（HTTP 429）"},
		"service":         {answer(504, ""), speechRefused, 504, "暂时出错（HTTP 504）"},
		"other":           {answer(418, `{"message":"teapot k-1"}`), speechRefused, 418, "teapot"},
		"redirect":        {answer(302, ""), speechRefused, 302, "HTTP 302"},
		"cut stream":      {cut, speechCut, 200, "可能已经计费"},
		"no reply at all": {silent, speechCut, 0, "可能已经计费"},
		"not a sound":     {answer(200, `{"error":"later"}`), speechCut, 200, "可能已经计费"},
		"too large": {func(w http.ResponseWriter, r *http.Request) {
			io.Copy(io.Discard, r.Body)
			w.Write(streamedWAV(speechMaxSound / 2))
		}, speechCut, 200, "可能已经计费"},
	} {
		t.Run(name, func(t *testing.T) {
			conn, hits := speechServer(t, c.handle)
			_, e := speechSynthesize(ctx, llmHTTPClient(), conn, "k-1", "你好", "")
			var se *speechError
			if !errors.As(e, &se) || se.Stage != c.stage || se.Status != c.status || hits.Load() != 1 {
				t.Fatalf("%v %+v hits %d", e, se, hits.Load())
			}
			said := testService(t).speechFailText(speechTTS, e)
			if !strings.Contains(said, c.say) || strings.Contains(said, "k-1") {
				t.Fatal(said)
			}
			if speechMissing(e) != (c.status == 404 || c.status == 405) {
				t.Fatal("missing:", speechMissing(e))
			}
		})
	}

	// Nothing left the computer: a service that is not there, text that may not be
	// sent, a stop before the request.
	gone, hits := speechServer(t, func(w http.ResponseWriter, r *http.Request) {})
	stopped, stop := context.WithCancel(ctx)
	stop()
	long := strings.Repeat("长", speechMaxBilled/2+1)
	for name, call := range map[string]func() error{
		"no service": func() error {
			_, e := speechSynthesize(ctx, llmHTTPClient(), Connection{BaseURL: "http://127.0.0.1:1"}, "k", "你好", "")
			return e
		},
		"no text":  func() error { _, e := speechSynthesize(ctx, llmHTTPClient(), gone, "k", "  ", ""); return e },
		"too long": func() error { _, e := speechSynthesize(ctx, llmHTTPClient(), gone, "k", long, ""); return e },
		"no voice": func() error { _, e := speechSynthesize(ctx, llmHTTPClient(), gone, "k", "你好", "robot"); return e },
		"stopped":  func() error { _, e := speechSynthesize(stopped, llmHTTPClient(), gone, "k", "你好", ""); return e },
	} {
		var se *speechError
		if e := call(); !errors.As(e, &se) || se.Stage != speechUnsent {
			t.Error(name, e)
		}
	}
	if hits.Load() != 0 {
		t.Fatal(hits.Load())
	}
}

// Stopped while the request is still on its way out: the service may have it,
// so it is not "nothing was sent".
func TestSpeechStoppedWhileSendingMayBeCharged(t *testing.T) {
	arrived := make(chan struct{}, 1)
	release := make(chan struct{})
	c, _ := speechServer(t, func(w http.ResponseWriter, r *http.Request) {
		arrived <- struct{}{}
		<-release // the body is not read, so it cannot all be written
	})
	t.Cleanup(func() { close(release) })
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	go func() { <-arrived; stop() }()
	_, e := speechPost(ctx, llmHTTPClient(), c, "k", "/v1/tools/asr", "application/octet-stream", make([]byte, 64<<20), 1<<10)
	var se *speechError
	if !errors.As(e, &se) || se.Stage != speechCut || !errors.Is(e, context.Canceled) {
		t.Fatal(e)
	}
}

func TestSpeechRecognize(t *testing.T) {
	reply := `{"request_id":"r1","text":"  上海天气怎么样？\n","duration_ms":3200}`
	wav := testWAV(16000, 1, 16000)
	c, hits := speechServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/tools/asr" || r.Header.Get("Authorization") != "Bearer k-1" || r.Header.Get("x-api-key") != "" {
			t.Error(r.URL.Path, r.Header)
		}
		file, header, e := r.FormFile("file")
		if e != nil {
			t.Error(e)
			return
		}
		got, _ := io.ReadAll(file)
		if header.Filename != "speech.wav" || header.Header.Get("Content-Type") != "audio/wav" || !bytes.Equal(got, wav) || len(r.MultipartForm.Value) != 0 {
			t.Error(header.Filename, header.Header, len(got), r.MultipartForm.Value)
		}
		io.WriteString(w, reply)
	})
	recognize := func(wav []byte) (string, error) {
		return speechRecognize(context.Background(), llmHTTPClient(), c, "k-1", wav)
	}
	if text, e := recognize(wav); e != nil || text != "上海天气怎么样？" {
		t.Fatal(text, e)
	}
	reply = `{"text":""}`
	if text, e := recognize(wav); e != nil || text != "" {
		t.Fatal(text, e)
	}
	for _, bad := range []string{`{"duration_ms":1}`, `not json`} {
		reply = bad
		var se *speechError
		if _, e := recognize(wav); !errors.As(e, &se) || se.Stage != speechCut {
			t.Fatal(bad, e)
		}
	}
	sent := hits.Load()
	for name, c := range map[string]struct {
		wav  []byte
		want error
	}{
		"not a WAV":    {[]byte("OggS and so on"), errSpeechAudio},
		"truncated":    {wav[:1000], errSpeechAudio},
		"unknown rate": {testWAV(12345, 1, 100), errSpeechAudio},
		"streamed":     {streamedWAV(100), errSpeechAudio},
		"over 120 s":   {testWAV(8000, 1, 8000*120+1), errSpeechTooLong},
		"over 8 MiB":   {testWAV(48000, 2, speechMaxRecording/4), errSpeechTooLarge},
	} {
		var se *speechError
		if _, e := recognize(c.wav); !errors.Is(e, c.want) || !errors.As(e, &se) || se.Stage != speechUnsent {
			t.Error(name, e)
		}
	}
	if hits.Load() != sent {
		t.Fatal("a recording that is not allowed was sent")
	}
	if e := checkRecording(testWAV(8000, 1, 8000*120)); e != nil {
		t.Fatal("120 seconds are allowed:", e)
	}
}

// ---- through the service -----------------------------------------------------------

func TestAssistSpeakAndTranscribe(t *testing.T) {
	var status atomic.Int32
	const heard, read = "PRIVATE-TRANSCRIPT-91", "PRIVATE-READING-92"
	fake := newAssistFake(t, func(n int, w http.ResponseWriter, r *http.Request) {
		if code := int(status.Load()); code != 0 {
			w.WriteHeader(code)
			io.WriteString(w, `{"error":{"message":"`+read+`"}}`)
			return
		}
		switch r.URL.Path {
		case "/v1/tools/tts":
			w.Write(streamedWAV(24000))
		case "/v1/tools/asr":
			io.WriteString(w, `{"text":"`+heard+`","duration_ms":1000}`)
		default:
			w.WriteHeader(500)
		}
	})
	s, conn, _ := assistService(t, fake.URL)
	recording := base64.StdEncoding.EncodeToString(testWAV(16000, 1, 16000))

	// A service without speech: said so, and remembered for the line.
	status.Store(404)
	if _, e := s.AssistSpeak(NewID(), read, ""); e == nil || e.Error() != "这个语言模型服务没有朗读功能" {
		t.Fatal(e)
	}
	if got := s.AssistSettings().Speech; got != "no" {
		t.Fatal(got)
	}
	// Another failure says nothing about whether the line has speech.
	status.Store(429)
	if _, e := s.AssistTranscribe(NewID(), recording); e == nil || !strings.Contains(e.Error(), "HTTP 429") {
		t.Fatal(e)
	}
	if got := s.AssistSettings().Speech; got != "no" {
		t.Fatal(got)
	}
	status.Store(0)
	sound, e := s.AssistSpeak(NewID(), "  "+read+"  ", "stella")
	if e != nil || sound.Seconds != 1 {
		t.Fatal(sound.Seconds, e)
	}
	if wav, e := base64.StdEncoding.DecodeString(sound.WAV); e != nil || !bytes.Equal(wav, testWAV(24000, 1, 24000)) {
		t.Fatal("the sound is not the repaired WAV", e)
	}
	if got := s.AssistSettings().Speech; got != "yes" {
		t.Fatal(got)
	}
	if text, e := s.AssistTranscribe(NewID(), recording); e != nil || text != heard {
		t.Fatal(text, e)
	}
	if fake.call(2).header.Get("Authorization") != "Bearer "+assistTestKey || fake.call(2).header.Get("x-api-key") != "" {
		t.Fatal(fake.call(2).header)
	}

	// Refused before anything is sent.
	sent := fake.hits()
	for name, call := range map[string]func() error{
		"no text":    func() error { _, e := s.AssistSpeak(NewID(), "   ", ""); return e },
		"501 runes":  func() error { _, e := s.AssistSpeak(NewID(), strings.Repeat("长", 501), ""); return e },
		"no voice":   func() error { _, e := s.AssistSpeak(NewID(), "你好", "robot"); return e },
		"no id":      func() error { _, e := s.AssistSpeak("", "你好", ""); return e },
		"not base64": func() error { _, e := s.AssistTranscribe(NewID(), "@@@"); return e },
		"not WAV":    func() error { _, e := s.AssistTranscribe(NewID(), "aGVsbG8="); return e },
		"huge":       func() error { _, e := s.AssistTranscribe(NewID(), strings.Repeat("A", 12<<20)); return e },
		"stopped": func() error {
			id := NewID()
			s.CancelAssist(id)
			_, e := s.AssistSpeak(id, "你好", "")
			return e
		},
	} {
		if e := call(); e == nil {
			t.Error(name, "was accepted")
		}
	}
	if fake.hits() != sent {
		t.Fatal("something was sent")
	}

	// Monitor rows: kinds tts and asr, no tokens, nothing said or heard.
	calls := assistCalls(t, s)
	kinds := []string{}
	for _, call := range calls {
		kinds = append(kinds, call.Kind+" "+call.Status)
		if call.InputTokens != 0 || call.OutputTokens != 0 || call.ConnectionID != conn.ID || call.Model != "" || strings.Contains(call.Error+call.Stage, "PRIVATE") {
			t.Errorf("%+v", call)
		}
	}
	if strings.Join(kinds, ",") != "tts error,asr error,tts completed,asr completed" {
		t.Fatal(kinds)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, e := s.store.db.Query(`SELECT body FROM objects UNION ALL SELECT message FROM app_logs`)
	if e != nil {
		t.Fatal(e)
	}
	defer rows.Close()
	for rows.Next() {
		var text string
		if rows.Scan(&text); strings.Contains(text, "PRIVATE") {
			t.Error("kept:", text)
		}
	}
}

// A failed step is said aloud, so a reading can be asked for while the network
// is down. A page in the place of an endpoint that has answered in this run
// fails that request and does not turn the line's speech off.
func TestAnEndpointThatAnsweredKeepsItsSpeech(t *testing.T) {
	var status atomic.Int32
	fake := newAssistFake(t, func(n int, w http.ResponseWriter, r *http.Request) {
		if code := int(status.Load()); code != 0 {
			w.WriteHeader(code)
			return
		}
		switch r.URL.Path {
		case "/v1/tools/tts":
			w.Write(streamedWAV(24000))
		case "/v1/tools/asr":
			io.WriteString(w, `{"text":"好","duration_ms":1000}`)
		}
	})
	s, _, _ := assistService(t, fake.URL)
	recording := base64.StdEncoding.EncodeToString(testWAV(16000, 1, 16000))
	if _, e := s.AssistSpeak(NewID(), "你好", ""); e != nil {
		t.Fatal(e)
	}
	status.Store(404)
	if _, e := s.AssistSpeak(NewID(), "出了点问题", ""); e == nil {
		t.Fatal("the failed reading was accepted")
	}
	if got := s.AssistSettings(); got.Speech != "yes" {
		t.Fatal("a reading that worked before was marked as missing:", got.Speech)
	}
	s.mu.Lock()
	missing := false
	for _, v := range s.assist.noReading {
		missing = missing || v
	}
	s.mu.Unlock()
	if missing {
		t.Fatal("the line was marked as having no reading")
	}
	// The recognition has not answered yet in this run: a 404 still says that it
	// is not there.
	if _, e := s.AssistTranscribe(NewID(), recording); e == nil {
		t.Fatal("the failed recognition was accepted")
	}
	if got := s.AssistSettings().Speech; got != "no" {
		t.Fatal(got)
	}
}

func TestAssistReadingCanBeStopped(t *testing.T) {
	arrived := make(chan struct{}, 1)
	release := make(chan struct{})
	fake := newAssistFake(t, func(n int, w http.ResponseWriter, r *http.Request) {
		arrived <- struct{}{}
		select {
		case <-r.Context().Done():
		case <-release:
		}
	})
	t.Cleanup(func() { close(release) })
	s, _, _ := assistService(t, fake.URL)
	id := NewID()
	go func() { <-arrived; s.CancelAssist(id) }()
	if _, e := s.AssistSpeak(id, "你好", ""); e == nil || e.Error() != "已停下。" {
		t.Fatal(e)
	}
	if calls := assistCalls(t, s); len(calls) != 1 || calls[0].Status != "completed" || calls[0].Stage != "朗读 · 已停下" || calls[0].Error != "" {
		t.Fatalf("%+v", calls)
	}
}
