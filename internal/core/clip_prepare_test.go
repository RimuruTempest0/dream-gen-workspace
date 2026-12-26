package core

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

// ---- a fake 语言模型 that writes a good clip prompt for whatever it is asked ----------------

// clipLLM is a stand-in for the 语言模型 that prepares the prompt of a clip. It
// reads the request the program makes (the narration for <d>, the labels, the
// words written on screen) and answers with a prompt that passes every check;
// bad(n) makes the n-th request (from 0) get a reply that fails one.
type clipLLM struct {
	mu        sync.Mutex
	texts     []string   // the written part of every request
	images    []int      // how many images came with it
	imageData [][]string // their data (base64), in the order they came
	bad       func(n int) bool
	hold      chan struct{} // when set, every request waits until it is closed
	inFlight  int
	peak      int
	connID    string
}

var (
	clipLLMs        sync.Map // *Service -> *clipLLM
	toWordsPattern  = regexp.MustCompile(`(?m)^Paste exactly: <d>(.*)</d>$`)
	labelDefPattern = regexp.MustCompile(`define (<(?:Picture|Subject) \d+>)`)
	onScreenPattern = regexp.MustCompile(`(?m)^  "(.*)"$`)
)

// useClipLLM gives the service a 语言模型 that prepares clip prompts (once per service).
func useClipLLM(t testing.TB, s *Service) *clipLLM {
	t.Helper()
	if known, ok := clipLLMs.Load(s); ok {
		return known.(*clipLLM)
	}
	f := &clipLLM{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Content json.RawMessage `json:"content"`
			} `json:"messages"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		text, images := splitContent(body.Messages[0].Content)
		f.mu.Lock()
		n := len(f.texts)
		f.texts, f.images, f.imageData = append(f.texts, text), append(f.images, len(images)), append(f.imageData, images)
		f.inFlight++
		f.peak = max(f.peak, f.inFlight)
		hold, bad := f.hold, f.bad
		f.mu.Unlock()
		if hold != nil {
			<-hold
		}
		reply := clipReplyFor(text)
		if bad != nil && bad(n) {
			reply = strings.Replace(reply, "non_diegetic_music:\nN/A", "non_diegetic_music:\nA soft piano.", 1)
		}
		f.mu.Lock()
		f.inFlight--
		f.mu.Unlock()
		json.NewEncoder(w).Encode(map[string]any{"content": []map[string]any{{"type": "text", "text": reply}}, "usage": map[string]any{"input_tokens": 900, "output_tokens": 700}})
	}))
	t.Cleanup(server.Close)
	// A hosted edition has only the lines of its customer file: its language model
	// is pointed at the fake instead of a model of the customer's.
	s.mu.Lock()
	hosted := s.hostedLocked() || s.lic.mode != ""
	s.mu.Unlock()
	if hosted {
		all, _ := List[Connection](s.store, "connection")
		for _, c := range all {
			if c.Kind == "llm" && c.Managed == "llm-1" {
				c.BaseURL = server.URL
				if e := s.store.Put("connection", c.ID, c); e != nil {
					t.Fatal(e)
				}
				f.connID = c.ID
			}
		}
		if f.connID == "" {
			t.Fatal("the hosted edition has no language model line")
		}
	} else {
		c, e := s.SaveConnection(ConnectionInput{Kind: "llm", Name: "片段提示词模型", BaseURL: server.URL, Model: "test-llm", Key: "llm-key"})
		if e != nil {
			t.Fatal(e)
		}
		f.connID = c.ID
	}
	clipLLMs.Store(s, f)
	t.Cleanup(func() { clipLLMs.Delete(s) })
	return f
}

// splitContent is the written part of a request's content and the data of the images it carries.
func splitContent(raw json.RawMessage) (string, []string) {
	var plain string
	if json.Unmarshal(raw, &plain) == nil {
		return plain, nil
	}
	var blocks []map[string]any
	json.Unmarshal(raw, &blocks)
	text := ""
	var images []string
	for _, b := range blocks {
		if b["type"] == "text" {
			text += b["text"].(string)
		} else if source, ok := b["source"].(map[string]any); ok {
			images = append(images, source["data"].(string))
		}
	}
	return text, images
}

// clipReplyFor is a prompt that passes the checks for the request text.
func clipReplyFor(request string) string {
	words := ""
	if m := toWordsPattern.FindStringSubmatch(request); m != nil {
		words = m[1]
	}
	var labels []string
	for _, m := range labelDefPattern.FindAllStringSubmatch(request, -1) {
		labels = append(labels, m[1])
	}
	var quoted []string
	for _, m := range onScreenPattern.FindAllStringSubmatch(request, -1) {
		quoted = append(quoted, m[1])
	}
	var defs, keep []string
	for _, l := range labels {
		defs = append(defs, l+" is a reference of the clip.")
		keep = append(keep, l+" ([Shot 1]): fully_preserved.")
	}
	screen := "No subtitles, captions, titles or watermarks appear anywhere on screen, and no other text is visible."
	if len(quoted) > 0 {
		screen = "The only words visible in the frame are"
		for _, q := range quoted {
			screen += " \"" + q + "\""
		}
		screen += ", copied exactly as written. No subtitles, captions, titles or watermarks appear anywhere on screen."
	}
	filler := strings.Repeat("The camera drifts slowly while soft light moves across the wet sand and the quiet water. ", 28)
	return strings.Join([]string{
		"subject_definitions:\n" + strings.Join(defs, "\n"),
		"summary:\n[reference generation] One continuous shot, prepared by the fake language model.",
		"retention_analysis:\n" + strings.Join(keep, "\n"),
		"detailed_description:\nSoft film look.\n[Shot 1] " + filler + "A calm adult narrator (S1) says in an off-screen voiceover: <d>" + words + "</d> while every on-screen character's lips remain completely closed. " + screen,
		"overall_soundscape:\nGentle waves and a light breeze, quieter than the narration.",
		"non_diegetic_music:\nN/A",
	}, "\n\n")
}

func (f *clipLLM) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.texts)
}

func (f *clipLLM) text(n int) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.texts[n]
}

// ---- helpers for the posts the 视频服务 fake received --------------------------------------

func (f *videoFake) post(t *testing.T, n int) map[string]any {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	if n >= len(f.posts) {
		t.Fatalf("the video service got %d requests, wanted request %d", len(f.posts), n)
	}
	return f.posts[n]
}

func latestTask(t *testing.T, s *Service, request string) VideoTask {
	t.Helper()
	tasks, e := s.videoTasksOf([]string{request})
	if e != nil || len(tasks[request]) == 0 {
		t.Fatal("no task for", request, e)
	}
	latest, _ := latestVideoTask(tasks[request])
	return latest
}

// ---- the flow ---------------------------------------------------------------------------

func TestConfirmedClipsArePreparedFirstAndSentWithTheRewrittenPrompt(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	llm := useClipLLM(t, s)
	llm.hold = make(chan struct{})
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	if got := confirmAndGenerate(t, s, c, []string{"h1"}, requests); got[0].Error != "" {
		t.Fatal(got)
	}
	// Preparing: the card says so, and nothing has gone to the video service.
	waitFor(t, "the language model to be asked", func() bool { return llm.count() == 1 })
	if st := clipState(t, s, requests[0]); st.State != "waiting" || st.Stage != "preparing" || !st.Watching {
		t.Fatalf("while preparing: %+v", st)
	}
	if fake.postCount() != 0 {
		t.Fatal("sent before the prompt was ready")
	}
	if task := latestTask(t, s, requests[0]); task.Status != "preparing" || task.Prompt != "" {
		t.Fatalf("task while preparing: %+v", task)
	}
	close(llm.hold)
	waitClip(t, s, requests[0], "done")
	post := fake.post(t, 0)
	prompt, _ := post["prompt"].(string)
	if !strings.Contains(prompt, "prepared by the fake language model") || !strings.Contains(prompt, "<d>[Chinese] 第1句旁白。</d>") || strings.Contains(prompt, "短发女孩") {
		t.Fatalf("the video service must get the rewritten prompt, got:\n%s", prompt)
	}
	// What was sent is what was stored, with the record of how it was made.
	task := latestTask(t, s, requests[0])
	if task.Prompt != prompt || task.NegativePrompt != clipNegativePrompt || post["negative_prompt"] != clipNegativePrompt {
		t.Errorf("stored prompt or negative prompt differs: %+v / %v", task, post["negative_prompt"])
	}
	if task.RewriteConnection != "片段提示词模型" || task.RewriteModel != "test-llm" || task.RewriteReused || task.RewriteVersion != clipRewriteVersion || task.RewriteKey == "" {
		t.Errorf("rewrite record: %+v", task)
	}
}

// ---- more of the fake 语言模型 and the flow -----------------------------------------------

// holdRequests makes every request of the model wait until release is called
// (at the latest when the test ends).
func (f *clipLLM) holdRequests(t *testing.T) (release func()) {
	t.Helper()
	gate := make(chan struct{})
	var once sync.Once
	release = func() { once.Do(func() { close(gate) }) }
	f.mu.Lock()
	f.hold = gate
	f.mu.Unlock()
	t.Cleanup(release)
	return release
}

// seesImages tells the service that the model takes images.
func (f *clipLLM) seesImages(t *testing.T, s *Service) {
	t.Helper()
	var c Connection
	if e := s.store.Get("connection", f.connID, &c); e != nil {
		t.Fatal(e)
	}
	c.Capabilities = LLMCapabilities{Model: c.Model, Text: true, Vision: true, Streaming: true, Tools: true}
	if e := s.store.Put("connection", c.ID, c); e != nil {
		t.Fatal(e)
	}
}

// editShot changes a shot of the canvas and saves it.
func editShot(t *testing.T, s *Service, canvasID, shotID string, edit func(*CanvasCard)) Canvas {
	t.Helper()
	c, e := s.GetCanvas(canvasID)
	if e != nil {
		t.Fatal(e)
	}
	for i := range c.Cards {
		if c.Cards[i].ID == shotID {
			edit(&c.Cards[i])
		}
	}
	if c, e = s.SaveCanvas(c); e != nil {
		t.Fatal(e)
	}
	return c
}

// askAgain records one more request on the shot and asks for it (a retry or
// "再生成一个": a new request of the same shot).
func askAgain(t *testing.T, s *Service, c Canvas, shotID, request string) string {
	t.Helper()
	c = editShot(t, s, c.ID, shotID, func(card *CanvasCard) { card.ClipRequests = append(card.ClipRequests, request) })
	confirmAndGenerate(t, s, c, []string{shotID}, []string{request})
	return request
}

func TestQuotedWordsOnScreenGiveTheOtherNegativePrompt(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	llm := useClipLLM(t, s)
	s.Start(nil)
	c, requests := clipCanvas(t, s, 2, conn)
	c = editShot(t, s, c.ID, "h1", func(card *CanvasCard) { card.Visual = "招牌上写着“营业中”，她走过门口" })
	confirmAndGenerate(t, s, c, []string{"h1", "h2"}, requests)
	for _, r := range requests {
		waitClip(t, s, r, "done")
	}
	if !strings.Contains(llm.text(0)+llm.text(1), "\"营业中\"") {
		t.Error("the words written on screen did not reach the model")
	}
	withText, without := latestTask(t, s, requests[0]), latestTask(t, s, requests[1])
	if withText.NegativePrompt != clipNegativePromptWithText || without.NegativePrompt != clipNegativePrompt {
		t.Fatalf("stored: %q / %q", withText.NegativePrompt, without.NegativePrompt)
	}
	// What the 视频服务 got is what is stored, whatever the order they went in.
	for i := 0; i < 2; i++ {
		post := fake.post(t, i)
		prompt := post["prompt"].(string)
		want := clipNegativePrompt
		if strings.Contains(prompt, "\"营业中\"") {
			want = clipNegativePromptWithText
		}
		if post["negative_prompt"] != want {
			t.Errorf("post %d: negative_prompt %v, want %q", i, post["negative_prompt"], want)
		}
	}
}

func TestAClipWhoseRewriteFailsTwiceIsNeverSentAndCostsNothing(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	llm := useClipLLM(t, s)
	llm.bad = func(int) bool { return true }
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	st := waitClip(t, s, requests[0], "failed")
	if llm.count() != 2 || fake.postCount() != 0 {
		t.Fatalf("the model was asked %d times, the video service %d times", llm.count(), fake.postCount())
	}
	if !strings.Contains(st.Error, "提示词准备失败") || !strings.Contains(st.Error, "non_diegetic_music") || st.Watching {
		t.Errorf("state: %+v", st)
	}
	if task := latestTask(t, s, requests[0]); task.Prompt != "" || task.AcceptedAt != "" || task.PromptInput != nil {
		t.Errorf("task: %+v", task)
	}
	if _, e := os.Stat(filepath.Join(s.Root(), "videos", "video-ledger.jsonl")); e == nil {
		t.Error("a request that was never sent is in the money ledger")
	}
	// A request that is being prepared is pending in a trial, one that failed is not counted at all.
	s.mu.Lock()
	defer s.mu.Unlock()
	s.store.Put("video_task", "p1", VideoTask{ID: "p1", RequestID: "p1", Status: "preparing", Trial: true, CreatedAt: Now(), UpdatedAt: Now()})
	s.store.Put("video_task", "f1", VideoTask{ID: "f1", RequestID: "f1", Status: "failed", Trial: true, CreatedAt: Now(), UpdatedAt: Now()})
	if used, pending, inFlight := s.videoTrialUsageLocked(); used != 0 || pending != 1 || inFlight != 0 {
		t.Errorf("trial usage: used %d, pending %d, in flight %d", used, pending, inFlight)
	}
}

func TestTheSameInputIsNotRewrittenAgain(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	// The first request is refused by the 视频服务: a retry asks again.
	fake.mode = func(n int) string {
		if n == 0 {
			return "refuse"
		}
		return ""
	}
	conn := saveVideoService(t, s, server.URL+"/v1")
	llm := useClipLLM(t, s)
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	waitClip(t, s, requests[0], "failed")
	first := latestTask(t, s, requests[0])

	// A retry: the same shot, nothing changed.
	retry := askAgain(t, s, c, "h1", "clip-req-retry")
	waitClip(t, s, retry, "done")
	if llm.count() != 1 {
		t.Fatalf("a retry asked the model again (%d requests)", llm.count())
	}
	second := latestTask(t, s, retry)
	if !second.RewriteReused || second.Prompt != first.Prompt || second.RewriteConnection != first.RewriteConnection || second.RewriteKey != first.RewriteKey {
		t.Errorf("retry: %+v", second)
	}
	if fake.post(t, 1)["prompt"] != first.Prompt {
		t.Error("the retry did not send the earlier prompt")
	}

	// "再生成一个" of the same shot reuses it too; another sentence of the scene does not.
	askAgain(t, s, c, "h1", "clip-req-another")
	waitClip(t, s, "clip-req-another", "done")
	if llm.count() != 1 {
		t.Fatalf("another clip of the same shot asked the model again (%d requests)", llm.count())
	}
	c = editShot(t, s, c.ID, "h1", func(card *CanvasCard) { card.Visual += "，镜头慢慢推近" })
	askAgain(t, s, c, "h1", "clip-req-changed")
	waitClip(t, s, "clip-req-changed", "done")
	if llm.count() != 2 {
		t.Fatalf("a changed scene description must be rewritten (%d requests)", llm.count())
	}
	if task := latestTask(t, s, "clip-req-changed"); task.RewriteReused {
		t.Errorf("a new rewrite is marked as reused: %+v", task)
	}

	// A new version of the instruction: nothing written by the old one is used again.
	old := clipRewriteVersion
	clipRewriteVersion = old + "-next"
	defer func() { clipRewriteVersion = old }()
	askAgain(t, s, c, "h1", "clip-req-new-version")
	waitClip(t, s, "clip-req-new-version", "done")
	if llm.count() != 3 {
		t.Fatalf("a new instruction version must rewrite again (%d requests)", llm.count())
	}
	if task := latestTask(t, s, "clip-req-new-version"); task.RewriteVersion != clipRewriteVersion || task.RewriteReused {
		t.Errorf("task: %+v", task)
	}
}

func TestARequestWhoseResultIsUnknownIsSentAgainWithTheSamePrompt(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	fake.mode = func(n int) string {
		if n < 2 {
			return "drop"
		}
		return ""
	}
	conn := saveVideoService(t, s, server.URL+"/v1")
	llm := useClipLLM(t, s)
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	st := waitClip(t, s, requests[0], "done")
	if st.Resends != 2 || fake.postCount() != 3 || llm.count() != 1 {
		t.Fatalf("resends %d, posts %d, model asked %d times", st.Resends, fake.postCount(), llm.count())
	}
	for i := 1; i < 3; i++ {
		if fake.post(t, i)["prompt"] != fake.post(t, 0)["prompt"] || fake.post(t, i)["negative_prompt"] != fake.post(t, 0)["negative_prompt"] {
			t.Errorf("resend %d is not the request it repeats", i)
		}
	}
}

func TestOnlyAModelThatSeesImagesGetsTheReferencePictures(t *testing.T) {
	fastVideo(t)
	for _, vision := range []bool{false, true} {
		s := testService(t)
		fake, server := newVideoFake(t)
		conn := saveVideoService(t, s, server.URL+"/v1")
		llm := useClipLLM(t, s)
		if vision {
			llm.seesImages(t, s)
		}
		s.Start(nil)
		c, requests := clipCanvas(t, s, 1, conn)
		confirmAndGenerate(t, s, c, []string{"h1"}, requests)
		waitClip(t, s, requests[0], "done")
		text := llm.text(0)
		if !vision {
			if llm.images[0] != 0 || !strings.Contains(text, "cannot see") || !strings.Contains(text, "scene description: 画面1，海边") || !strings.Contains(text, "style and characters: 短发女孩，暖色调") {
				t.Errorf("a model that cannot see got %d images and:\n%s", llm.images[0], text)
			}
			continue
		}
		// The shot's picture, the character image and the shot's own reference: the
		// same three compressed copies the video model gets.
		if llm.images[0] != 3 || !strings.Contains(text, "attached") || strings.Contains(text, "cannot see") {
			t.Fatalf("a model that sees got %d images and:\n%s", llm.images[0], text)
		}
		sent := fake.post(t, 0)["extra"].(map[string]any)["reference_images"].([]any)
		llm.mu.Lock()
		got := llm.imageData[0]
		llm.mu.Unlock()
		for i, r := range sent {
			url := r.(map[string]any)["url"].(string)
			if strings.TrimPrefix(url, "data:image/jpeg;base64,") != got[i] {
				t.Errorf("image %d of the model is not the copy the video model got", i)
			}
		}
	}
}

func TestWithoutALanguageModelClipsAreRefusedBeforeAnythingIsAsked(t *testing.T) {
	s := testService(t)
	_, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	llm := useClipLLM(t, s)
	c, requests := clipCanvas(t, s, 1, conn)
	plan, e := s.PlanClips(c.ID, []string{"h1"})
	if e != nil {
		t.Fatal(e)
	}
	if e := s.DeleteConnection(llm.connID); e != nil {
		t.Fatal(e)
	}
	_, e = s.PlanClips(c.ID, []string{"h1"})
	if e == nil || !errors.Is(e, ErrNeedsLLM) || !strings.HasPrefix(e.Error(), CanvasNeedsLLMMarker) || !strings.Contains(e.Error(), "语言模型") {
		t.Fatalf("PlanClips: %v", e)
	}
	_, e = s.GenerateClips(c.ID, []ClipRequest{{CardID: "h1", RequestID: requests[0]}}, plan.Token)
	if e == nil || !errors.Is(e, ErrNeedsLLM) || !strings.HasPrefix(e.Error(), CanvasNeedsLLMMarker) {
		t.Fatalf("GenerateClips: %v", e)
	}
	if tasks, _ := s.listVideoTasks(); len(tasks) != 0 {
		t.Errorf("a request was made without a language model: %+v", tasks)
	}
}

func TestClosingWhileAPromptIsBeingPreparedCountsAsNotSent(t *testing.T) {
	fastVideo(t)
	root := filepath.Join(t.TempDir(), "数据")
	s, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	fake, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	llm := useClipLLM(t, s)
	llm.holdRequests(t)
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	waitFor(t, "the model to be asked", func() bool { return llm.count() == 1 })
	if s.videoUnsentLocked() != 1 {
		t.Error("a request being prepared is not counted as one that would be lost")
	}
	s.Close()
	s2, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(s2.Close)
	s2.Start(nil)
	st := waitClip(t, s2, requests[0], "failed")
	if !strings.Contains(st.Error, "没有发出请求") || fake.postCount() != 0 {
		t.Errorf("state %+v, posts %d", st, fake.postCount())
	}
}

func TestDeletingACanvasVoidsTheClipsBeingPrepared(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	llm := useClipLLM(t, s)
	release := llm.holdRequests(t)
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	waitFor(t, "the model to be asked", func() bool { return llm.count() == 1 })
	if e := s.DeleteCanvas(c.ID); e != nil {
		t.Fatal(e)
	}
	if st := clipState(t, s, requests[0]); st.State != "failed" || !strings.Contains(st.Error, "画布已删除") {
		t.Fatalf("state: %+v", st)
	}
	// The prompt arrives later: it is thrown away, nothing is sent.
	release()
	time.Sleep(200 * time.Millisecond)
	if task := latestTask(t, s, requests[0]); task.Status != "failed" || task.Prompt != "" || fake.postCount() != 0 {
		t.Errorf("task %+v, posts %d", task, fake.postCount())
	}
}

func TestAtMostThreePromptsArePreparedAtOnce(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	_, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	llm := useClipLLM(t, s)
	release := llm.holdRequests(t)
	s.Start(nil)
	c, requests := clipCanvas(t, s, 5, conn)
	ids := []string{"h1", "h2", "h3", "h4", "h5"}
	confirmAndGenerate(t, s, c, ids, requests)
	waitFor(t, "three prompts under way", func() bool { return llm.count() == 3 })
	time.Sleep(200 * time.Millisecond)
	if llm.count() != 3 {
		t.Fatalf("the model was asked %d times at once", llm.count())
	}
	for _, r := range requests {
		if st := clipState(t, s, r); st.Stage != "preparing" {
			t.Errorf("%s: %+v", r, st)
		}
	}
	release()
	for _, r := range requests {
		waitClip(t, s, r, "done")
	}
	if llm.peak != 3 || llm.count() != 5 {
		t.Errorf("peak %d, requests %d", llm.peak, llm.count())
	}
}

func TestAChangeAfterTheConfirmationIsRefusedWhateverIsChanged(t *testing.T) {
	s := testService(t)
	_, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	c, requests := clipCanvas(t, s, 1, conn)
	for name, edit := range map[string]func(*CanvasCard){
		"scene description": func(card *CanvasCard) { card.Visual += "，下雨了" },
		"narration":         func(card *CanvasCard) { card.Narration += "好" },
	} {
		plan, e := s.PlanClips(c.ID, []string{"h1"})
		if e != nil {
			t.Fatal(e)
		}
		c = editShot(t, s, c.ID, "h1", edit)
		_, e = s.GenerateClips(c.ID, []ClipRequest{{CardID: "h1", RequestID: requests[0]}}, plan.Token)
		if e == nil || !strings.Contains(e.Error(), "重新确认") {
			t.Errorf("%s: a changed canvas was accepted: %v", name, e)
		}
	}
	if tasks, _ := s.listVideoTasks(); len(tasks) != 0 {
		t.Errorf("tasks: %+v", tasks)
	}
}

func TestATaskOfAnOlderVersionStillSendsTheOldNegativePrompt(t *testing.T) {
	body, e := videoBody(VideoTask{Model: "m", clipPromptRecord: clipPromptRecord{Prompt: "p"}, Seconds: 5, Resolution: "768p", Ratio: "9:16"}, nil)
	if e != nil || !strings.Contains(string(body), `"negative_prompt":"字幕, 文字, 标题, 水印, subtitles, captions, text"`) {
		t.Fatal(string(body), e)
	}
	body, _ = videoBody(VideoTask{clipPromptRecord: clipPromptRecord{Prompt: "p", NegativePrompt: clipNegativePromptWithText}}, nil)
	if !strings.Contains(string(body), `"negative_prompt":"字幕, 标题, 水印, subtitles, captions, watermark"`) {
		t.Fatal(string(body))
	}
}

// ---- the review fixes of 0.9.9 ----------------------------------------------------------

// Two requests of the same shot that are prepared at once spend one rewrite: the
// second waits for the first and uses its prompt.
func TestTwoRequestsWithTheSameKeyArePreparedAtOnceAndAskTheModelOnce(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	_, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	llm := useClipLLM(t, s)
	release := llm.holdRequests(t)
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	waitFor(t, "the model to be asked", func() bool { return llm.count() == 1 })
	// 再生成一个 while the first is still being prepared.
	another := askAgain(t, s, c, "h1", "clip-req-while-preparing")
	time.Sleep(300 * time.Millisecond)
	if llm.count() != 1 {
		t.Fatalf("the model was asked %d times for the same input", llm.count())
	}
	if st := clipState(t, s, another); st.Stage != "preparing" {
		t.Errorf("the second request while it waits: %+v", st)
	}
	release()
	waitClip(t, s, requests[0], "done")
	waitClip(t, s, another, "done")
	if llm.count() != 1 {
		t.Fatalf("the model was asked %d times for the same input", llm.count())
	}
	first, second := latestTask(t, s, requests[0]), latestTask(t, s, another)
	if first.RewriteReused || !second.RewriteReused || second.Prompt != first.Prompt {
		t.Errorf("first %+v\nsecond %+v", first.clipPromptRecord, second.clipPromptRecord)
	}
}

// When the first of two equal requests fails to get a prompt, the second tries for itself.
func TestTheSecondRequestPreparesItselfWhenTheFirstOneFailed(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	_, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	llm := useClipLLM(t, s)
	llm.bad = func(n int) bool { return n < 2 } // the first request's two asks fail
	release := llm.holdRequests(t)
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	waitFor(t, "the model to be asked", func() bool { return llm.count() == 1 })
	another := askAgain(t, s, c, "h1", "clip-req-second")
	release()
	waitClip(t, s, requests[0], "failed")
	waitClip(t, s, another, "done")
	if llm.count() != 3 {
		t.Errorf("the model was asked %d times, want 3 (two failed asks, one that worked)", llm.count())
	}
}

// A prompt that arrives while the program is paused (a backup, an update) is not
// written; the request is prepared again afterwards.
func TestAPromptThatArrivesWhilePausedIsNotWritten(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	_, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	llm := useClipLLM(t, s)
	release := llm.holdRequests(t)
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	waitFor(t, "the model to be asked", func() bool { return llm.count() == 1 })
	s.mu.Lock()
	s.paused = true
	s.mu.Unlock()
	release()
	waitFor(t, "the preparation to end", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return !s.videoBusy[requests[0]]
	})
	if task := latestTask(t, s, requests[0]); task.Status != "preparing" || task.Prompt != "" || task.PromptInput == nil {
		t.Fatalf("a prompt was written while paused: %+v", task)
	}
	s.mu.Lock()
	s.paused = false
	s.mu.Unlock()
	s.wakeVideo()
	waitClip(t, s, requests[0], "done")
}

// A task that has nothing to prepare the prompt from says so, not "no language model".
func TestAPreparingTaskWithoutItsInputFailsWithItsOwnReason(t *testing.T) {
	s := testService(t)
	_, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	useClipLLM(t, s)
	c, requests := clipCanvas(t, s, 1, conn)
	task := VideoTask{ID: "no-input", RequestID: requests[0], CanvasID: c.ID, CardID: "h1", Status: "preparing", CreatedAt: Now(), UpdatedAt: Now()}
	if e := s.store.Put("video_task", task.ID, task); e != nil {
		t.Fatal(e)
	}
	s.clipPrepare(task.ID)
	got := latestTask(t, s, requests[0])
	if got.Status != "failed" || strings.Contains(got.Error, "语言模型") || !strings.Contains(got.Error, "提示词准备失败") {
		t.Errorf("task: %+v", got)
	}
}

// A preparing clip holds a trial slot (so a trial cannot over-submit); a failed
// preparation gives it back.
func TestAFailedPreparationGivesTheTrialSlotBack(t *testing.T) {
	isolateLicenseState(t)
	_, relay := newKeyRelay(t)
	_, videoSrv := newVideoFake(t)
	cust := writeVideoCustomer(t, relay.URL, videoSrv.URL+"/v1", "", 5, 1, true, nil)
	s := testService(t)
	if e := s.LoadLicense(cust.dir); e != nil {
		t.Fatal(e)
	}
	llm := useClipLLM(t, s)
	llm.bad = func(int) bool { return true }
	canvas, cardIDs, reqs := seedCanvasWithShots(t, s, 1)
	plan, e := s.PlanClips(canvas.ID, cardIDs)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.GenerateClips(canvas.ID, reqs, plan.Token); e != nil {
		t.Fatal(e)
	}
	pending := func() int {
		s.mu.Lock()
		defer s.mu.Unlock()
		_, pending, _ := s.videoTrialUsageLocked()
		return pending
	}
	if pending() != 1 {
		t.Fatalf("a preparing clip must hold a trial slot, pending %d", pending())
	}
	s.clipPrepare(reqs[0].RequestID)
	if task := latestTask(t, s, reqs[0].RequestID); task.Status != "failed" {
		t.Fatalf("task: %+v", task)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if used, pending, _ := s.videoTrialUsageLocked(); used != 0 || pending != 0 {
		t.Errorf("a failed preparation kept its slot: used %d, pending %d", used, pending)
	}
	if s.videoTrialStopLocked() {
		t.Error("the trial stops although nothing was sent")
	}
}

// The record of how a prompt was made keeps the names stored tasks already have.
func TestAStoredTaskKeepsItsPromptRecordFieldNames(t *testing.T) {
	var task VideoTask
	stored := `{"id":"a","requestID":"r","prompt":"P","negativePrompt":"N","rewriteKey":"K","rewriteVersion":"2","rewriteConnection":"C","rewriteModel":"M","rewriteReused":true,"status":"queued"}`
	if e := json.Unmarshal([]byte(stored), &task); e != nil {
		t.Fatal(e)
	}
	want := clipPromptRecord{Prompt: "P", NegativePrompt: "N", RewriteKey: "K", RewriteVersion: "2", RewriteConnection: "C", RewriteModel: "M", RewriteReused: true}
	if task.clipPromptRecord != want {
		t.Fatalf("record: %+v", task.clipPromptRecord)
	}
	raw, _ := json.Marshal(task)
	var back map[string]any
	json.Unmarshal(raw, &back)
	for _, field := range []string{"prompt", "negativePrompt", "rewriteKey", "rewriteVersion", "rewriteConnection", "rewriteModel", "rewriteReused"} {
		if _, ok := back[field]; !ok {
			t.Errorf("field %q is not stored at the top of the task: %s", field, raw)
		}
	}
	if (clipPromptRecord{}).negativeOrDefault() != clipNegativePrompt || want.negativeOrDefault() != "N" {
		t.Error("the negative prompt fallback")
	}
}

// Ending a task that is not going on ends it the same way everywhere.
func TestEndingAnUnsentTaskDropsItsInput(t *testing.T) {
	task := VideoTask{Status: "preparing", PromptInput: &clipPromptInput{Narration: "x"}}
	task.end("failed", "because")
	if task.Status != "failed" || task.Error != "because" || task.PromptInput != nil || task.FinishedAt == "" || task.UpdatedAt == "" {
		t.Errorf("task: %+v", task)
	}
}
