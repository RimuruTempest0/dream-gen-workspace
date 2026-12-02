package core

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
)

// ---- pure functions ------------------------------------------------------------------

func TestClipQuotedTextTakesWhatIsWrittenInQuotes(t *testing.T) {
	cases := map[string][]string{
		"招牌上写着“营业中”，门口有一只猫":         {"营业中"},
		"门上贴着「请勿打扰」和\"OPEN\"两张纸":    {"请勿打扰", "OPEN"},
		"“营业中”的灯亮着，“营业中”的灯闪了一下":     {"营业中"},
		"海边，她望向远方。":                 {},
		"空引号“”和只有空格的“ ”不算":          {},
		"  “  Hello  ” 前后空格不属于引号文字": {"Hello"},
	}
	for visual, want := range cases {
		got := clipQuotedText(visual)
		if len(got) != len(want) || (len(want) > 0 && !slices.Equal(got, want)) {
			t.Errorf("clipQuotedText(%q) = %q, want %q", visual, got, want)
		}
	}
}

func TestClipNegativePromptFollowsTheQuotedText(t *testing.T) {
	if got := clipNegativePromptFor(nil); got != clipNegativePrompt {
		t.Errorf("no quoted text must keep the old value, got %q", got)
	}
	got := clipNegativePromptFor([]string{"营业中"})
	if got != "字幕, 标题, 水印, subtitles, captions, watermark" {
		t.Errorf("quoted text: %q", got)
	}
	if strings.Contains(got, "文字") || strings.Contains(got, "text") {
		t.Errorf("the quoted text must be allowed on screen: %q", got)
	}
}

func TestClipLabelsFollowTheOrderTheyAreSent(t *testing.T) {
	got := clipLabels([]clipRefKind{refShot, refCharacter, refCharacter, refExtra})
	want := []clipLabel{
		{Picture: "<Picture 1>", Name: "<Picture 1>", Retention: "fully_preserved"},
		{Picture: "<Picture 2>", Subject: "<Subject 1>", Name: "<Subject 1>", Retention: "fully_preserved"},
		{Picture: "<Picture 3>", Subject: "<Subject 2>", Name: "<Subject 2>", Retention: "fully_preserved"},
		{Picture: "<Picture 4>", Name: "<Picture 4>", Retention: "partially_preserved"},
	}
	if !slices.Equal(got, want) {
		t.Errorf("labels:\n got %+v\nwant %+v", got, want)
	}
}

func sampleRewriteInput() clipRewriteInput {
	return clipRewriteInput{
		Look:      "短发女孩，暖色调，胶片质感",
		Visual:    "海边，她沿着沙滩慢慢走，镜头缓缓跟随",
		Narration: "清晨的海边，风很轻。",
		Voice:     voiceFemale,
		Seconds:   6,
		Refs: []clipRewriteRef{
			{Kind: refShot, Asset: "asset-shot"},
			{Kind: refCharacter, Asset: "asset-girl"},
		},
	}
}

func TestClipRewriteKeyChangesWithEveryInputAndTheInstruction(t *testing.T) {
	base := sampleRewriteInput()
	key := clipRewriteKey(base)
	if key == "" || key != clipRewriteKey(sampleRewriteInput()) {
		t.Fatal("the key must be the same for the same input:", key)
	}
	change := map[string]func(*clipRewriteInput){
		"look":      func(in *clipRewriteInput) { in.Look += "。" },
		"visual":    func(in *clipRewriteInput) { in.Visual += "。" },
		"narration": func(in *clipRewriteInput) { in.Narration += "。" },
		"voice":     func(in *clipRewriteInput) { in.Voice = voiceMale },
		"seconds":   func(in *clipRewriteInput) { in.Seconds++ },
		"asset":     func(in *clipRewriteInput) { in.Refs[1].Asset = "asset-other" },
		"purpose":   func(in *clipRewriteInput) { in.Refs[1].Kind = refExtra },
		"order":     func(in *clipRewriteInput) { in.Refs[0], in.Refs[1] = in.Refs[1], in.Refs[0] },
		"more": func(in *clipRewriteInput) {
			in.Refs = append(in.Refs, clipRewriteRef{Kind: refExtra, Asset: "asset-3"})
		},
		"fewer": func(in *clipRewriteInput) { in.Refs = in.Refs[:1] },
	}
	for name, edit := range change {
		in := sampleRewriteInput()
		edit(&in)
		if clipRewriteKey(in) == key {
			t.Errorf("the key did not change with %s", name)
		}
	}
	// What the model is only shown about an image does not make a new key.
	in := sampleRewriteInput()
	in.Refs[0].Note, in.Refs[0].Image = "a beach", []byte{1, 2, 3}
	if clipRewriteKey(in) != key {
		t.Error("a note or image bytes changed the key")
	}
	// A new version of the instruction invalidates every earlier prompt.
	old := clipRewriteVersion
	clipRewriteVersion = old + "-next"
	defer func() { clipRewriteVersion = old }()
	if clipRewriteKey(base) == key {
		t.Error("the key did not change with the instruction version")
	}
}

// ---- the checks ----------------------------------------------------------------------

// goodReply is a reply that passes every check for sampleRewriteInput (plus the
// quoted words when given): six sections, the narration in <d>, the labels
// defined and judged, nothing but English around the narration and the quoted text.
func goodReply(quoted ...string) string {
	filler := strings.Repeat("The camera drifts slowly while soft light moves across the wet sand and the quiet water. ", 28)
	screen := "No subtitles, captions, titles or watermarks appear anywhere on screen, and no other text is visible."
	if len(quoted) > 0 {
		screen = "The only words visible in the frame are"
		for _, q := range quoted {
			screen += " \"" + q + "\""
		}
		screen += ", copied exactly as written. No subtitles, captions, titles or watermarks appear anywhere on screen."
	}
	return strings.Join([]string{
		"subject_definitions:\n<Picture 1> is the composition anchor of [Shot 1], a beach at dawn.\n<Subject 1> is the girl shown in <Picture 2>, with the short hair and the clothes she wears there.",
		"summary:\n[reference generation] One continuous shot that develops from the composition of <Picture 1>, with <Subject 1> keeping her appearance.",
		"retention_analysis:\n<Picture 1> ([Shot 1] composition): fully_preserved.\n<Subject 1> (appears in [Shot 1]): fully_preserved.",
		"detailed_description:\nWarm film look with soft colours.\n[Shot 1] <Picture 1> opens the frame. " + filler +
			"A calm adult female narrator speaking standard Mandarin (S1) says in an off-screen voiceover: <d>[Chinese] 清晨的海边，风很轻。</d> while every on-screen character's lips remain completely closed. " + screen,
		"overall_soundscape:\nGentle waves and a light breeze, quieter than the narration.",
		"non_diegetic_music:\nN/A",
	}, "\n\n")
}

func goodSpec(quoted ...string) clipPromptSpec {
	in := sampleRewriteInput()
	kinds := []clipRefKind{in.Refs[0].Kind, in.Refs[1].Kind}
	return clipPromptSpec{Tag: "[Chinese] ", Narration: "[Chinese] " + in.Narration, Labels: clipLabels(kinds), Quoted: quoted}
}

func TestCheckClipPromptAcceptsAGoodReply(t *testing.T) {
	prompt, p := checkClipPrompt(goodReply(), goodSpec())
	if p != nil || !strings.HasPrefix(prompt, "subject_definitions:\n") || !strings.HasSuffix(prompt, "non_diegetic_music:\nN/A") {
		t.Fatal(p, prompt)
	}
	// Quoted text in English double quotes, word for word.
	if _, p = checkClipPrompt(goodReply("营业中", "OPEN"), goodSpec("营业中", "OPEN")); p != nil {
		t.Fatal(p)
	}
	// Markdown dressing around the section names is tolerated and removed.
	dressed := strings.NewReplacer("subject_definitions:", "**subject_definitions:**", "summary:", "## summary:").Replace(goodReply())
	prompt, p = checkClipPrompt("Here is the prompt.\n\n"+dressed, goodSpec())
	if p != nil || !strings.HasPrefix(prompt, "subject_definitions:\n") || strings.Contains(prompt, "**") || strings.Contains(prompt, "Here is") {
		t.Fatal(p, prompt)
	}
}

func TestCheckClipPromptRejectsEachKindOfBadReply(t *testing.T) {
	edit := func(from, to string) func(string) string {
		return func(r string) string {
			if !strings.Contains(r, from) {
				t.Fatalf("test setup: %q is not in the reply", from)
			}
			return strings.Replace(r, from, to, 1)
		}
	}
	cases := []struct {
		name  string
		spec  clipPromptSpec
		reply func(string) string
		kind  clipProblemKind
	}{
		{"empty", goodSpec(), func(string) string { return "" }, clipProblemLength},
		{"cut off", goodSpec(), func(r string) string { return r[:len(r)/2] }, clipProblemSections},
		{"too short", goodSpec(), func(string) string {
			return "subject_definitions:\nx\n\nsummary:\nx\n\nretention_analysis:\nx\n\ndetailed_description:\nx\n\noverall_soundscape:\nx\n\nnon_diegetic_music:\nN/A"
		}, clipProblemLength},
		{"missing section", goodSpec(), edit("summary:\n[reference generation] One continuous shot that develops from the composition of <Picture 1>, with <Subject 1> keeping her appearance.\n\n", ""), clipProblemSections},
		{"sections out of order", goodSpec(), edit("overall_soundscape:", "retention_analysis:"), clipProblemSections},
		{"a section twice", goodSpec(), func(r string) string { return r + "\n\nnon_diegetic_music:\nN/A" }, clipProblemSections},
		{"empty section", goodSpec(), edit("overall_soundscape:\nGentle waves and a light breeze, quieter than the narration.", "overall_soundscape:\n"), clipProblemSections},
		{"narration reworded", goodSpec(), edit("清晨的海边，风很轻。</d>", "清晨的海边，风很轻柔。</d>"), clipProblemVoiceover},
		{"narration translated", goodSpec(), edit("[Chinese] 清晨的海边，风很轻。</d>", "[Chinese] At dawn by the sea, the wind is light.</d>"), clipProblemVoiceover},
		{"wrong language tag", goodSpec(), edit("<d>[Chinese] ", "<d>[English] "), clipProblemVoiceover},
		{"no <d>", goodSpec(), edit("<d>[Chinese] 清晨的海边，风很轻。</d>", "清晨的海边，风很轻。"), clipProblemVoiceover},
		{"label missing from definitions", goodSpec(), edit("<Subject 1> is the girl shown in <Picture 2>, with", "She is the girl shown in <Picture 2>, with"), clipProblemLabels},
		{"label missing from retention", goodSpec(), edit("<Subject 1> (appears in [Shot 1]): fully_preserved.", "She appears in [Shot 1]: fully_preserved."), clipProblemLabels},
		{"label made up", goodSpec(), edit("<Picture 1> opens the frame.", "<Picture 1> opens the frame, with <Picture 7> behind it."), clipProblemLabels},
		{"unknown subject", goodSpec(), edit("<Picture 1> opens the frame.", "<Subject 4> opens the frame."), clipProblemLabels},
		{"music is not N/A", goodSpec(), edit("non_diegetic_music:\nN/A", "non_diegetic_music:\nA soft piano melody."), clipProblemMusic},
		{"quoted text missing", goodSpec("营业中"), func(r string) string { return goodReply() }, clipProblemQuoted},
		{"quoted text translated", goodSpec("营业中"), func(string) string { return goodReply("OPEN") }, clipProblemQuoted},
		{"quoted text not in quotes", goodSpec("OPEN"), edit("\"OPEN\"", "OPEN"), clipProblemQuoted},
		{"quoted text only in curly quotes", goodSpec("OPEN"), edit("\"OPEN\"", "“OPEN”"), clipProblemQuoted},
		{"no ban on subtitles", goodSpec(), edit("No subtitles, captions, titles or watermarks appear anywhere on screen, and no other text is visible.", "Nothing else is added."), clipProblemNoSubtitles},
		{"ban misses watermarks", goodSpec(), edit("No subtitles, captions, titles or watermarks", "No subtitles, captions or titles"), clipProblemNoSubtitles},
		{"ban misses titles (subtitle is not title)", goodSpec(), edit("No subtitles, captions, titles or watermarks", "No subtitles, captions or watermarks"), clipProblemNoSubtitles},
		{"chinese in the description", goodSpec(), edit("Warm film look with soft colours.", "暖色调，Warm film look."), clipProblemLanguage},
		{"japanese in the description", goodSpec(), edit("Warm film look", "Warm ひらがな film look"), clipProblemLanguage},
		{"korean in the soundscape", goodSpec(), edit("Gentle waves", "Gentle 파도 waves"), clipProblemLanguage},
		{"unquoted chinese beside quoted text", goodSpec("营业中"), edit("Warm film look with soft colours.", "Warm film look with the sign 营业中."), clipProblemLanguage},
	}
	for _, c := range cases {
		_, p := checkClipPrompt(c.reply(goodReply(c.spec.Quoted...)), c.spec)
		if p == nil || p.Kind != c.kind {
			t.Errorf("%s: want a %q problem, got %+v", c.name, c.kind, p)
		}
	}
	// <d> is there exactly once.
	twice := strings.Replace(goodReply(), "Warm film look", "<d>[Chinese] 清晨的海边，风很轻。</d> Warm film look", 1)
	if _, p := checkClipPrompt(twice, goodSpec()); p == nil || p.Kind != clipProblemVoiceover {
		t.Errorf("two <d>: %+v", p)
	}
}

// ---- asking the model (fake language model) --------------------------------------------

// rewriteFake answers each request with the next reply of its list (the last
// one repeats) and keeps the content of every request as it was sent: a string,
// or a list of content blocks when images went along.
type rewriteFake struct {
	mu       sync.Mutex
	contents []json.RawMessage
	replies  []string
}

func newRewriteLLM(t *testing.T, s *Service, replies ...string) *rewriteFake {
	f := &rewriteFake{replies: replies}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Content json.RawMessage `json:"content"`
			} `json:"messages"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		f.mu.Lock()
		n := len(f.contents)
		f.contents = append(f.contents, body.Messages[0].Content)
		reply := f.replies[min(n, len(f.replies)-1)]
		f.mu.Unlock()
		json.NewEncoder(w).Encode(map[string]any{"content": []map[string]any{{"type": "text", "text": reply}}, "usage": map[string]any{"input_tokens": 900, "output_tokens": 700}})
	}))
	t.Cleanup(server.Close)
	if _, e := s.SaveConnection(ConnectionInput{Kind: "llm", Name: "片段提示词模型", BaseURL: server.URL, Model: "test-llm", Key: "llm-key"}); e != nil {
		t.Fatal(e)
	}
	return f
}

func (f *rewriteFake) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.contents)
}

// text is the written part of request n, and images the image blocks that came with it.
func (f *rewriteFake) request(t *testing.T, n int) (text string, images []map[string]any) {
	t.Helper()
	f.mu.Lock()
	defer f.mu.Unlock()
	var plain string
	if json.Unmarshal(f.contents[n], &plain) == nil {
		return plain, nil
	}
	var blocks []map[string]any
	if e := json.Unmarshal(f.contents[n], &blocks); e != nil {
		t.Fatal("request content is neither text nor blocks:", string(f.contents[n]))
	}
	for _, b := range blocks {
		if b["type"] == "text" {
			text += b["text"].(string)
		} else {
			images = append(images, b)
		}
	}
	return text, images
}

func withVision(c Connection) Connection {
	c.Capabilities = LLMCapabilities{Model: c.Model, Text: true, Vision: true, Streaming: true, Tools: true}
	return c
}

func TestRewriteClipPromptAsksWithEverythingTheModelNeeds(t *testing.T) {
	s := testService(t)
	llm := newRewriteLLM(t, s, goodReply("营业中"))
	in := sampleRewriteInput()
	in.Visual = "招牌上写着“营业中”，她沿着沙滩慢慢走"
	in.Refs[0].Note = "a beach at dawn"
	got, e := s.rewriteClipPrompt(context.Background(), s.mustLLM(t), "llm-key", in)
	if e != nil {
		t.Fatal(e)
	}
	text, images := llm.request(t, 0)
	for _, want := range []string{
		"清晨的海边，风很轻。",           // the narration, word for word
		"[Chinese] 清晨的海边，风很轻。", // what goes in <d>
		"female",    // the voice
		"6 seconds", // the length
		"短发女孩，暖色调，胶片质感", // 人物与画风
		in.Visual, // 画面说明
		"营业中",     // the words written on screen
		"Paste exactly: <d>[Chinese] 清晨的海边，风很轻。</d>",
		"<Picture 1>", "<Subject 1>", "<Picture 2>",
		"fully_preserved",
		"a beach at dawn", // what is known about an image
		"cannot see",      // no vision: say so
	} {
		if !strings.Contains(text, want) {
			t.Errorf("the request does not contain %q:\n%s", want, text)
		}
	}
	if len(images) != 0 {
		t.Error("a connection that cannot see images was sent images")
	}
	if got.Prompt != strings.TrimSpace(goodReply("营业中")) || got.NegativePrompt != clipNegativePromptWithText || got.Key != clipRewriteKey(in) {
		t.Errorf("result: %+v", got)
	}
	// The call is in the model status.
	calls, _ := List[LLMCall](s.store, "llm_call")
	if len(calls) != 1 || calls[0].Kind != "rewrite" || calls[0].Status != "completed" || calls[0].Stage != "准备片段提示词" {
		t.Errorf("monitor: %+v", calls)
	}
}

func TestRewriteClipPromptWithoutQuotedTextKeepsTheOldNegativePrompt(t *testing.T) {
	s := testService(t)
	llm := newRewriteLLM(t, s, goodReply())
	got, e := s.rewriteClipPrompt(context.Background(), s.mustLLM(t), "llm-key", sampleRewriteInput())
	if e != nil || got.NegativePrompt != clipNegativePrompt {
		t.Fatal(got, e)
	}
	if text, _ := llm.request(t, 0); !strings.Contains(text, "no words written on screen") {
		t.Errorf("the request must say there is no on-screen text:\n%s", text)
	}
}

func TestRewriteClipPromptSendsTheImagesToAModelThatSees(t *testing.T) {
	s := testService(t)
	llm := newRewriteLLM(t, s, goodReply())
	in := sampleRewriteInput()
	in.Refs[0].Image = tinyPNG()
	in.Refs[1].Image = tinyPNG()
	in.Refs[1].Note = "this note is not needed when the image is there"
	if _, e := s.rewriteClipPrompt(context.Background(), withVision(s.mustLLM(t)), "llm-key", in); e != nil {
		t.Fatal(e)
	}
	text, images := llm.request(t, 0)
	if len(images) != 2 || images[0]["type"] != "image" {
		t.Fatalf("images: %v", images)
	}
	if source, _ := images[0]["source"].(map[string]any); source["type"] != "base64" || source["data"] == "" {
		t.Errorf("image block: %v", images[0])
	}
	if strings.Contains(text, "cannot see") || !strings.Contains(text, "attached") {
		t.Errorf("the request must say that the images are attached:\n%s", text)
	}
	// A model that is not known to see images is sent none, whatever the input holds.
	llm2 := newRewriteLLM(t, s, goodReply())
	if _, e := s.rewriteClipPrompt(context.Background(), s.mustLLM(t), "llm-key", in); e != nil {
		t.Fatal(e)
	}
	if _, images = llm2.request(t, 0); len(images) != 0 {
		t.Error("images went to a connection that cannot see them")
	}
}

func TestRewriteClipPromptAsksOnceMoreWithTheProblem(t *testing.T) {
	s := testService(t)
	bad := strings.Replace(goodReply(), "<d>[Chinese] 清晨的海边，风很轻。</d>", "<d>[Chinese] 清晨的海边，风很轻柔。</d>", 1)
	llm := newRewriteLLM(t, s, bad, goodReply())
	got, e := s.rewriteClipPrompt(context.Background(), s.mustLLM(t), "llm-key", sampleRewriteInput())
	if e != nil || got.Prompt != strings.TrimSpace(goodReply()) {
		t.Fatal(got, e)
	}
	first, _ := llm.request(t, 0)
	second, _ := llm.request(t, 1)
	if llm.count() != 2 || strings.Contains(first, "previous reply") || !strings.Contains(second, "previous reply") || !strings.Contains(second, "清晨的海边，风很轻柔。") || !strings.HasPrefix(second, first) {
		t.Fatalf("the second request does not carry the problem (%d requests):\n%s", llm.count(), second)
	}
}

func TestRewriteClipPromptFailsWithAReasonTheCustomerCanRead(t *testing.T) {
	s := testService(t)
	bad := strings.Replace(goodReply(), "non_diegetic_music:\nN/A", "non_diegetic_music:\nA soft piano.", 1)
	llm := newRewriteLLM(t, s, bad)
	got, e := s.rewriteClipPrompt(context.Background(), s.mustLLM(t), "llm-key", sampleRewriteInput())
	if e == nil || got.Prompt != "" || llm.count() != 2 {
		t.Fatal("a bad prompt was accepted or asked for again too often:", got, e, llm.count())
	}
	if !strings.Contains(e.Error(), "提示词准备失败") || !strings.Contains(e.Error(), "non_diegetic_music") || strings.Contains(e.Error(), "{") {
		t.Errorf("reason: %v", e)
	}
	calls, _ := List[LLMCall](s.store, "llm_call")
	if len(calls) != 2 || calls[0].Status != "error" {
		t.Errorf("monitor: %+v", calls)
	}
}

func TestRewriteClipPromptReportsAConnectionFailureAsFailedPreparation(t *testing.T) {
	s := testService(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "boom", 500) }))
	defer server.Close()
	c := normalizeConnection(Connection{Kind: "llm", Name: "x", BaseURL: server.URL, Model: "test-llm"})
	_, e := s.rewriteClipPrompt(context.Background(), c, "llm-key", sampleRewriteInput())
	if e == nil || !strings.Contains(e.Error(), "提示词准备失败") {
		t.Errorf("error: %v", e)
	}
}

func TestClipRewriteRequestNamesEveryReferenceWithItsPurposeAndRetention(t *testing.T) {
	in := sampleRewriteInput()
	in.Refs = append(in.Refs, clipRewriteRef{Kind: refExtra, Asset: "asset-extra", Note: "last frame of the shot before"})
	kinds := []clipRefKind{refShot, refCharacter, refExtra}
	spec := clipPromptSpec{Narration: "[Chinese] " + in.Narration, Labels: clipLabels(kinds)}
	text := clipRewriteRequest(in, spec, []bool{false, false, false})
	for _, want := range []string{
		"- <Picture 1>: the picture chosen for this shot, the composition anchor of [Shot 1]; define <Picture 1>; retention fully_preserved",
		"- <Picture 2> (also <Subject 1>): a character that appears in the shot; define <Subject 1>; retention fully_preserved",
		"- <Picture 3>: an additional reference for this shot; define <Picture 3>; retention partially_preserved; known note: last frame of the shot before",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("the request does not contain %q:\n%s", want, text)
		}
	}
	// With images, the pictures that go along say so, in the order they come.
	text = clipRewriteRequest(in, spec, []bool{true, false, true})
	if !strings.Contains(text, "retention fully_preserved; image attached") || strings.Contains(text, "you cannot see") {
		t.Errorf("attached images:\n%s", text)
	}
}

// A <d> that holds the narration without the language tag the program owns is
// repaired (the tag is put in) instead of being sent back to the model.
func TestCheckClipPromptRepairsAMissingLanguageTag(t *testing.T) {
	dropped := strings.Replace(goodReply(), "<d>[Chinese] ", "<d>", 1)
	prompt, p := checkClipPrompt(dropped, goodSpec())
	if p != nil {
		t.Fatal(p)
	}
	if !strings.Contains(prompt, "<d>[Chinese] 清晨的海边，风很轻。</d>") || strings.Contains(prompt, "<d>清晨") || strings.Count(prompt, "<d>") != 1 {
		t.Errorf("the tag was not put in:\n%s", prompt)
	}
	// Only the tag is repaired: other words in <d> are still a problem.
	reworded := strings.Replace(dropped, "风很轻。</d>", "风很轻柔。</d>", 1)
	if _, p = checkClipPrompt(reworded, goodSpec()); p == nil || p.Kind != clipProblemVoiceover {
		t.Errorf("a reworded narration without the tag: %+v", p)
	}
	// A language without a tag is left alone.
	spec := goodSpec()
	spec.Tag, spec.Narration = "", "清晨的海边，风很轻。"
	if _, p = checkClipPrompt(dropped, spec); p != nil {
		t.Errorf("no tag expected: %+v", p)
	}
}

func TestOnScreenCaptionBanNeedsWholeWords(t *testing.T) {
	for text, want := range map[string]bool{
		"No subtitles, captions, titles or watermarks appear on screen.":     true,
		"There are no subtitles, titles or watermarks.":                      true,
		"Without captions, titles or watermarks.":                            true,
		"No subtitles or watermarks appear.":                                 false, // titles missing
		"No subtitle or watermark appears, only a subtitled film.":           false,
		"Subtitles, titles and watermarks are visible.":                      false, // no negation
		"The film has subtitles. No titles. Watermarks are absent, no less.": false, // not one sentence
	} {
		if got := forbidsOnScreenCaptions(text); got != want {
			t.Errorf("forbidsOnScreenCaptions(%q) = %v, want %v", text, got, want)
		}
	}
}

func TestClipRewriteRequestGivesTheFinishedVoiceToken(t *testing.T) {
	text := clipRewriteRequest(sampleRewriteInput(), goodSpec(), []bool{false, false})
	if !strings.Contains(text, "Paste exactly: <d>[Chinese] 清晨的海边，风很轻。</d>\n") {
		t.Errorf("the finished token is not in the request:\n%s", text)
	}
	if strings.Contains(text, "Narration (stays as it is)") || strings.Contains(text, "Text for the <d> tags") {
		t.Errorf("the bare narration line is still there:\n%s", text)
	}
	if !strings.Contains(clipRewriteInstruction, "bracketed") {
		t.Error("the instruction must say that the bracketed tag is part of <d>")
	}
	if clipRewriteVersion != "2" {
		t.Errorf("the instruction changed: clipRewriteVersion = %q", clipRewriteVersion)
	}
}

func TestNarratorVoiceNamesEveryDetectedLanguage(t *testing.T) {
	for narration, want := range map[string]string{
		"清晨的海边。":              "speaking standard Mandarin",
		"The sea at dawn.":    "speaking English",
		"朝の海辺です。":             "speaking Japanese",
		"아침 바다":               "speaking Korean",
		"Buổi sáng ở bờ biển": "speaking Vietnamese",
		"Bonjour à tous":      "", // unknown: no language named
	} {
		in := sampleRewriteInput()
		in.Narration = narration
		tag := narrationTag(narration)
		spec := clipPromptSpec{Tag: tag, Narration: tag + narrationWords(narration), Labels: clipLabels([]clipRefKind{refShot, refCharacter})}
		line := ""
		for _, l := range strings.Split(clipRewriteRequest(in, spec, []bool{false, false}), "\n") {
			if strings.HasPrefix(l, "Narrator voice:") {
				line = l
			}
		}
		if want == "" && strings.Contains(line, "speaking") || want != "" && !strings.Contains(line, want) {
			t.Errorf("%q: voice line %q, want %q", narration, line, want)
		}
	}
}
