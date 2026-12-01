package core

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// ---- a fake 视频服务 ----------------------------------------------------------------------

// videoFake is a stand-in for the provider: it records what it is asked and
// answers as it is told to.
type videoFake struct {
	mu    sync.Mutex
	posts []map[string]any
	sizes []int
	auth  []string
	// mode says how the n-th POST (from 0) is answered: "" accepts it, "drop" closes the
	// connection without an answer, "noid" answers 200 without a task id, "refuse"
	// answers 400, "boom" answers 500.
	mode func(n int) string
	// processing keeps every task unfinished while true.
	processing bool
	// pollCode, when not 0, answers every look at a task with that status.
	pollCode int
	// times are the moments the POSTs came.
	times []time.Time
	// failTask makes the poll of these task ids say "failed".
	failTask map[string]bool
	// contentFails is how many downloads are answered with a 500 first.
	contentFails int
	contents     int
	polls        map[string]int
	clip         []byte
}

func newVideoFake(t *testing.T) (*videoFake, *httptest.Server) {
	t.Helper()
	clip, e := os.ReadFile(filepath.Join("testdata", "clip.mp4"))
	if e != nil {
		t.Fatal(e)
	}
	f := &videoFake{clip: clip, polls: map[string]int{}, failTask: map[string]bool{}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		path := strings.TrimPrefix(r.URL.Path, "/v1")
		switch {
		case path == "/models":
			io.WriteString(w, `{"data":[{"id":"h3-enhanced-fast"},{"id":"h3-turbo"},{"id":"gpt-image-2"},{"id":"claude-sonnet-5"}]}`)
		case path == "/videos" && r.Method == http.MethodPost:
			raw, _ := io.ReadAll(r.Body)
			var body map[string]any
			json.Unmarshal(raw, &body)
			n := len(f.posts)
			f.posts, f.sizes, f.auth = append(f.posts, body), append(f.sizes, len(raw)), append(f.auth, r.Header.Get("Authorization"))
			f.times = append(f.times, time.Now())
			mode := ""
			if f.mode != nil {
				mode = f.mode(n)
			}
			switch mode {
			case "drop":
				conn, _, _ := w.(http.Hijacker).Hijack()
				conn.Close()
			case "noid":
				io.WriteString(w, `{"status":"queued"}`)
			case "errbody":
				io.WriteString(w, `{"error":{"message":"quota exceeded"}}`)
			case "gateway":
				w.WriteHeader(504)
				io.WriteString(w, `{"error":{"message":"gateway timeout"}}`)
			case "refuse":
				w.WriteHeader(400)
				io.WriteString(w, `{"error":{"message":"bad prompt"}}`)
			case "boom":
				w.WriteHeader(500)
				io.WriteString(w, `{"error":{"message":"upstream down"}}`)
			default:
				fmt.Fprintf(w, `{"id":"video_%d","status":"queued"}`, n)
			}
		case strings.HasSuffix(path, "/content"):
			f.contents++
			if f.contents <= f.contentFails {
				w.WriteHeader(500)
				return
			}
			w.Header().Set("Content-Type", "video/mp4")
			w.Write(f.clip)
		case strings.HasPrefix(path, "/videos/") && r.Method == http.MethodGet:
			id := strings.TrimPrefix(path, "/videos/")
			f.polls[id]++
			switch {
			case f.pollCode != 0:
				w.WriteHeader(f.pollCode)
			case f.failTask[id]:
				io.WriteString(w, `{"id":"`+id+`","status":"failed","error":{"message":"content refused"}}`)
			case f.processing:
				io.WriteString(w, `{"id":"`+id+`","status":"processing"}`)
			default:
				io.WriteString(w, `{"id":"`+id+`","status":"completed","video_url":"https://signed.example/secret?sig=abc"}`)
			}
		default:
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(server.Close)
	return f, server
}

func (f *videoFake) postCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.posts)
}

// fastVideo shortens the queue's times for a test.
func fastVideo(t *testing.T) {
	t.Helper()
	a, b, c, d := videoFirstPoll, videoPollEvery, videoTick, autoDownloadDelays
	g, h, i, j, k := videoGiveUp, videoResendWait, videoLostPollEvery, videoCheckBackoffMax, videoWatchMax
	videoFirstPoll, videoPollEvery, videoTick, videoGiveUp = 20*time.Millisecond, 20*time.Millisecond, 10*time.Millisecond, 30*time.Minute
	videoResendWait, videoLostPollEvery, videoCheckBackoffMax = 20*time.Millisecond, 20*time.Millisecond, 40*time.Millisecond
	autoDownloadDelays = []time.Duration{30 * time.Millisecond, 30 * time.Millisecond, 30 * time.Millisecond}
	t.Cleanup(func() {
		videoFirstPoll, videoPollEvery, videoTick, autoDownloadDelays, videoGiveUp = a, b, c, d, g
		videoResendWait, videoLostPollEvery, videoCheckBackoffMax, videoWatchMax = h, i, j, k
	})
}

func saveVideoService(t *testing.T, s *Service, base string) Connection {
	t.Helper()
	c, e := s.SaveConnection(ConnectionInput{Kind: "video", Name: "测试视频服务", BaseURL: base, Key: "video-key-123"})
	if e != nil {
		t.Fatal(e)
	}
	return c
}

// clipCanvas saves a canvas with one script and the given number of shots, each
// with a candidate image (the first shot also has a character image on the script
// and a reference image of its own), and a request recorded on every shot.
func clipCanvas(t *testing.T, s *Service, shots int, conn Connection) (Canvas, []string) {
	t.Helper()
	c := newCanvas(t, s, "片段")
	character := importPNG(t, s, "角色.png", tinyPNG())
	scene := importPNG(t, s, "场景.png", tinyPNG())
	script := scriptCard("s1", "清晨的海边。")
	script.Look = "短发女孩，暖色调"
	c.Cards = []CanvasCard{script, imageCard("i1", character.ID), imageCard("i2", scene.ID)}
	c.Links = []CanvasLink{{ID: "l1", From: "i1", To: "s1", Role: "character"}}
	requests := []string{}
	for i := 1; i <= shots; i++ {
		pic := importPNG(t, s, fmt.Sprintf("镜头%d.png", i), tinyPNG())
		card := shotCard(fmt.Sprintf("h%d", i), "s1", i)
		card.Narration = fmt.Sprintf("第%d句旁白。", i)
		card.Visual = fmt.Sprintf("画面%d，海边", i)
		card.Seconds = 4
		card.Candidates = []string{pic.ID}
		req := fmt.Sprintf("clip-req-%d", i)
		card.ClipRequests = []string{req}
		requests = append(requests, req)
		c.Cards = append(c.Cards, card)
	}
	c.Links = append(c.Links, CanvasLink{ID: "l2", From: "i2", To: "h1", Role: "reference"})
	c.VideoConnectionID = conn.ID
	saved, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	return saved, requests
}

// confirmAndGenerate plans, then asks for the clips of the shots with the requests they hold.
func confirmAndGenerate(t *testing.T, s *Service, c Canvas, cardIDs, requests []string) []ClipSubmitted {
	t.Helper()
	plan, e := s.PlanClips(c.ID, cardIDs)
	if e != nil {
		t.Fatal(e)
	}
	reqs := []ClipRequest{}
	for i, id := range cardIDs {
		reqs = append(reqs, ClipRequest{CardID: id, RequestID: requests[i]})
	}
	out, e := s.GenerateClips(c.ID, reqs, plan.Token)
	if e != nil {
		t.Fatal(e)
	}
	return out
}

func clipState(t *testing.T, s *Service, request string) ClipState {
	t.Helper()
	states, e := s.CanvasClipStates([]string{request})
	if e != nil || len(states) != 1 {
		t.Fatal(states, e)
	}
	return states[0]
}

func waitClip(t *testing.T, s *Service, request, state string) ClipState {
	t.Helper()
	var st ClipState
	waitFor(t, "clip "+request+" to be "+state, func() bool {
		st = clipState(t, s, request)
		return st.State == state
	})
	return st
}

// ---- the connection --------------------------------------------------------------------------

func TestVideoServiceConnection(t *testing.T) {
	s := testService(t)
	_, server := newVideoFake(t)
	c, e := s.SaveConnection(ConnectionInput{Kind: "video", Name: "视频", BaseURL: server.URL + "/v1/videos/", Key: "secret-video-key"})
	if e != nil {
		t.Fatal(e)
	}
	// The address may be given ending in /videos; that is not part of the API prefix.
	if c.Kind != "video" || c.BaseURL != server.URL+"/v1" || c.Model != "h3-enhanced-fast" || c.Resolution != "768p" || !c.HasKey || c.Credential != "" || c.PerSecond != 0 {
		t.Fatalf("%+v", c)
	}
	list, _ := s.ListConnections()
	raw, _ := json.Marshal(list)
	if strings.Contains(string(raw), "secret-video-key") {
		t.Fatal("key exposed")
	}
	// Editing keeps the kind, takes a price and a resolution; the kind cannot change.
	c, e = s.SaveConnection(ConnectionInput{ID: c.ID, Kind: "video", Name: "视频 2", BaseURL: server.URL + "/v1", Model: "h3-turbo", Resolution: "480p", PerSecond: 0.07})
	if e != nil || c.Name != "视频 2" || c.Model != "h3-turbo" || c.Resolution != "480p" || c.PerSecond != 0.07 || !c.HasKey {
		t.Fatalf("%+v %v", c, e)
	}
	if _, e = s.SaveConnection(ConnectionInput{ID: c.ID, Kind: "image", Name: "x", BaseURL: server.URL + "/v1"}); e == nil {
		t.Fatal("the kind of a connection changed")
	}
	for name, in := range map[string]ConnectionInput{
		"resolution": {Kind: "video", Name: "x", BaseURL: server.URL, Resolution: "high"},
		"price":      {Kind: "video", Name: "x", BaseURL: server.URL, PerSecond: -1},
		"huge price": {Kind: "video", Name: "x", BaseURL: server.URL, PerSecond: 101},
	} {
		if _, e = s.SaveConnection(in); e == nil {
			t.Error(name, "accepted")
		}
	}
	// The test reads only the model list (free) and shows the video lines.
	res, e := s.TestConnection(ConnectionInput{ID: c.ID, Kind: "video", BaseURL: server.URL + "/v1/videos"})
	if e != nil || strings.Join(res.IDs, ",") != "h3-enhanced-fast,h3-turbo" || !strings.Contains(res.Models, "2") {
		t.Fatalf("%+v %v", res, e)
	}
	// A video service is not an image service or an AI model.
	if cs, _ := s.ListConnections(); len(cs) != 1 {
		t.Fatal(cs)
	}
	if _, e = s.Submit(GenerateInput{RequestID: NewID(), ConnectionID: c.ID, Model: "x", Prompts: []string{"a"}, Count: 1}); e == nil {
		t.Fatal("an image was asked of a video service")
	}
	s.mu.Lock()
	diag, _, _, e := s.collectDiagnosticsLocked("")
	s.mu.Unlock()
	if e != nil || len(diag.ImageLines) != 0 || len(diag.LLMLines) != 0 || len(diag.Health) != 0 {
		t.Fatal("a video service counted as an image line", diag, e)
	}
	if e = s.DeleteConnection(c.ID); e != nil {
		t.Fatal(e)
	}
}

// ---- the request ------------------------------------------------------------------------------

func TestClipRequestBodyPromptSecondsAndReferences(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 2, conn)
	// A longer shot: seconds + 1; the 15-second ceiling holds.
	c.Cards[4].Seconds = 15
	c.Cards[4].Narration = "He said: \"it is fine\" and left."
	c.Voice = "male"
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	plan, e := s.PlanClips(c.ID, []string{"h1", "h2"})
	// 5 + 15 seconds on h3-enhanced-fast 768p (0.064 yuan a second).
	if e != nil || plan.Clips != 2 || plan.Seconds != 20 || !plan.Priced || plan.EstimateYuan != 1.28 || plan.Resends != 2 || len(plan.Skipped) != 0 || plan.Line.Model != "h3-enhanced-fast" || plan.Line.Resolution != "768p" || plan.Line.Voice != "male" {
		t.Fatalf("%+v %v", plan, e)
	}
	got := confirmAndGenerate(t, s, c, []string{"h1", "h2"}, requests)
	if len(got) != 2 || got[0].Error != "" || got[1].Error != "" {
		t.Fatal(got)
	}
	for _, r := range requests {
		waitClip(t, s, r, "done")
	}
	fake.mu.Lock()
	defer fake.mu.Unlock()
	byPrompt := map[string]map[string]any{}
	for _, p := range fake.posts {
		byPrompt[p["prompt"].(string)] = p
	}
	for _, p := range fake.posts {
		if p["model"] != "h3-enhanced-fast" || p["resolution"] != "768p" || p["ratio"] != "9:16" || p["negative_prompt"] != "字幕, 文字, 标题, 水印, subtitles, captions, text" {
			t.Fatal(p)
		}
		if _, bad := p["input_reference"]; bad {
			t.Fatal("input_reference sent")
		}
		if _, bad := p["generate_audio"]; bad {
			t.Fatal("generate_audio sent")
		}
	}
	zh := map[string]any{}
	en := map[string]any{}
	for _, p := range fake.posts {
		if p["seconds"].(float64) == 5 {
			zh = p
		} else {
			en = p
		}
	}
	if zp := zh["prompt"].(string); !strings.HasPrefix(zp, "subject_definitions:\n<Picture 1> is the composition anchor") || !strings.Contains(zp, "\n短发女孩，暖色调\n[Shot 1] The shot develops from the composition of <Picture 1>. 画面1，海边 A calm adult male narrator speaking standard Mandarin with a clear, steady voice (S1) says in an off-screen voiceover: <d>[Chinese] 第1句旁白。</d>") || zh["seconds"].(float64) != 5 {
		t.Fatal("Chinese prompt:", zh["prompt"], zh["seconds"])
	}
	if !strings.Contains(en["prompt"].(string), "says in an off-screen voiceover: <d>[English] He said: \"it is fine\" and left.</d>") || en["seconds"].(float64) != 15 {
		t.Fatal("English prompt:", en["prompt"], en["seconds"])
	}
	// Reference images: the shot's picture, the character image, then the shot's own reference (only the
	// first shot has one); data URIs of JPEGs of about 100 KB at most, each with its role.
	refs := func(p map[string]any) []any {
		return p["extra"].(map[string]any)["reference_images"].([]any)
	}
	if n := len(refs(zh)); n != 3 {
		t.Fatal("references of shot 1:", n)
	}
	if n := len(refs(en)); n != 2 {
		t.Fatal("references of shot 2:", n)
	}
	for _, r := range refs(zh) {
		m := r.(map[string]any)
		url := m["url"].(string)
		if m["role"] != "reference_image" || !strings.HasPrefix(url, "data:image/jpeg;base64,") {
			t.Fatal(m["role"], url[:30])
		}
		b, e := base64.StdEncoding.DecodeString(strings.TrimPrefix(url, "data:image/jpeg;base64,"))
		if _, err := jpeg.DecodeConfig(bytes.NewReader(b)); e != nil || err != nil || len(b) > clipRefMaxBytes {
			t.Fatal("reference is not a small JPEG", e, err, len(b))
		}
	}
	// Every call carried the key of the service, and no log line has it.
	for _, a := range fake.auth {
		if a != "Bearer video-key-123" {
			t.Fatal(a)
		}
	}
	logs, _ := s.ListLogs("", "", "", 0, 100)
	for _, l := range logs.Items {
		if strings.Contains(l.Message, "video-key-123") || strings.Contains(l.Message, "signed.example") {
			t.Fatal("secret in a log line:", l.Message)
		}
	}
	// The accepted requests are in the ledger with their estimate.
	ledger, e := os.ReadFile(filepath.Join(s.Root(), "videos", "video-ledger.jsonl"))
	if e != nil || strings.Count(string(ledger), "\n") != 2 || !strings.Contains(string(ledger), `"estimatedYuan":0.32`) {
		t.Fatal(string(ledger), e)
	}
}

func TestCompressReferenceKeepsToTheSizeBound(t *testing.T) {
	// A noisy photo: JPEG cannot make it small by quality alone.
	rng := rand.New(rand.NewSource(7))
	img := image.NewNRGBA(image.Rect(0, 0, 2400, 1800))
	for i := range img.Pix {
		img.Pix[i] = byte(rng.Intn(256))
	}
	for i := 3; i < len(img.Pix); i += 4 {
		img.Pix[i] = 255
	}
	var big bytes.Buffer
	if e := png.Encode(&big, img); e != nil {
		t.Fatal(e)
	}
	if big.Len() < 3<<20 {
		t.Fatal("the test image is not large", big.Len())
	}
	out, e := compressReference(big.Bytes())
	if e != nil || len(out) > clipRefMaxBytes {
		t.Fatal(len(out), e)
	}
	cfg, e := jpeg.DecodeConfig(bytes.NewReader(out))
	if e != nil || max(cfg.Width, cfg.Height) > clipRefLongEdge || cfg.Width*3 != cfg.Height*4 && cfg.Width*4 != cfg.Height*3 && absDiff(cfg.Width*3, cfg.Height*4) > 8 {
		t.Fatal(cfg, e)
	}
	// A small image is not scaled up, and one with transparency gets a white ground.
	small := image.NewNRGBA(image.Rect(0, 0, 40, 30))
	small.Set(1, 1, color.NRGBA{255, 0, 0, 255})
	var sb bytes.Buffer
	png.Encode(&sb, small)
	out, e = compressReference(sb.Bytes())
	if e != nil {
		t.Fatal(e)
	}
	if cfg, _ = jpeg.DecodeConfig(bytes.NewReader(out)); cfg.Width != 40 || cfg.Height != 30 {
		t.Fatal(cfg)
	}
	decoded, _ := jpeg.Decode(bytes.NewReader(out))
	if r, g, b, _ := decoded.At(30, 20).RGBA(); r>>8 < 240 || g>>8 < 240 || b>>8 < 240 {
		t.Fatal("transparent area is not white", r, g, b)
	}
	if _, e = compressReference([]byte("not an image")); e == nil {
		t.Fatal("garbage compressed")
	}
}

func absDiff(a, b int) int {
	if a > b {
		return a - b
	}
	return b - a
}

func TestClipSecondsPromptAndPriceRules(t *testing.T) {
	for in, want := range map[int]int{1: 3, 2: 3, 3: 4, 10: 11, 14: 15, 15: 15} {
		if got := clipSeconds(in); got != want {
			t.Errorf("clipSeconds(%d) = %d, want %d", in, got, want)
		}
	}
	for text, want := range map[string]string{"清晨的海边。": "zh", "朝の海辺です。": "Japanese", "아침 바다": "Korean", "Buổi sáng ở bờ biển": "Vietnamese", "The sea at dawn.": "English", "Bonjour à tous": "", "Une forêt, très épaisse": "", "Ô Canada, côté près du château": "", "Não há ninguém aqui, é verdade": "", "Chào bạn, hôm nay thế nào": "Vietnamese"} {
		if got := narrationLanguage(text); got != want {
			t.Errorf("narrationLanguage(%q) = %q, want %q", text, got, want)
		}
	}
	// The narration goes in word for word inside <d> (a line break becomes a
	// space, so the sections stay one to a line).
	p := clipPrompt("", "海边", "第一行\n第二行“好”", "", []clipRefKind{refShot})
	if !strings.Contains(p, "<d>[Chinese] 第一行 第二行“好”</d>") || !strings.Contains(p, "female narrator speaking standard Mandarin") || strings.Contains(p, "\n\n\n") {
		t.Fatal(p)
	}
	if p := clipPrompt("look", "visual", "Bonjour à tous", voiceFemale, []clipRefKind{refShot}); !strings.Contains(p, "says in an off-screen voiceover: <d>Bonjour à tous</d>") {
		t.Fatal(p)
	}
	if p := clipPrompt("look", "visual", "He left.", voiceMale, []clipRefKind{refShot}); !strings.Contains(p, "A calm adult male narrator with a clear, steady voice (S1) says in an off-screen voiceover: <d>[English] He left.</d>") {
		t.Fatal(p)
	}
}

// The clip prompt follows MiniMax's H3 full-reference format: six sections in
// order, the 参考图 labelled in the order they are sent, the 旁白 as an off-screen
// voiceover, no on-screen text and no background music (the film adds its own).
func TestClipPromptH3Format(t *testing.T) {
	p := clipPrompt("短发女孩，暖色调", "海边，镜头缓缓推进", "第1句旁白。", voiceFemale, []clipRefKind{refShot, refCharacter, refCharacter, refExtra})
	want := `subject_definitions:
<Picture 1> is the composition anchor of [Shot 1]: its subjects, setting, framing, lighting and visual style.
<Subject 1> is the character or subject shown in <Picture 2>, with the face, hair, body and clothing it has there.
<Subject 2> is the character or subject shown in <Picture 3>, with the face, hair, body and clothing it has there.
<Picture 4> is an additional reference for [Shot 1]: its subjects, setting and visual style.

summary:
[reference generation] One continuous shot that develops from the composition of <Picture 1>, with <Subject 1> and <Subject 2> keeping their appearance, while an off-screen narrator (S1) speaks the narration.

retention_analysis:
<Picture 1> ([Shot 1] composition): fully_preserved - its subjects, setting, framing, lighting and visual style are kept.
<Subject 1> (appears in [Shot 1]): fully_preserved - its face, hair, body and clothing are kept.
<Subject 2> (appears in [Shot 1]): fully_preserved - its face, hair, body and clothing are kept.
<Picture 4> ([Shot 1] reference): partially_preserved - its subjects, setting and visual style guide the shot.

detailed_description:
短发女孩，暖色调
[Shot 1] The shot develops from the composition of <Picture 1>. 海边，镜头缓缓推进 A calm adult female narrator speaking standard Mandarin with a clear, steady voice (S1) says in an off-screen voiceover: <d>[Chinese] 第1句旁白。</d> while every on-screen character's lips remain completely closed. No subtitles, captions, titles, watermarks or any other text appear anywhere on screen.

overall_soundscape:
Soft natural ambience that fits the scene stays low beneath the narration.

non_diegetic_music:
N/A`
	if p != want {
		t.Fatalf("got:\n%s", p)
	}
	// Only the shot's own picture: no subjects, no "and".
	p = clipPrompt("", "海边", "Hi.", voiceMale, []clipRefKind{refShot})
	if strings.Contains(p, "<Subject") || !strings.Contains(p, "summary:\n[reference generation] One continuous shot that develops from the composition of <Picture 1>, while an off-screen narrator (S1) speaks the narration.") || !strings.HasPrefix(p, "subject_definitions:\n<Picture 1>") || !strings.Contains(p, "detailed_description:\n[Shot 1] The shot develops") {
		t.Fatal(p)
	}
}

func TestClipReferenceKinds(t *testing.T) {
	c := Canvas{
		Cards: []CanvasCard{
			{ID: "s", Kind: cardScript},
			{ID: "h", Kind: cardShot, ScriptID: "s", Candidates: []string{"pic"}},
			{ID: "r1", Kind: cardImage, AssetID: "role"},
			{ID: "r2", Kind: cardImage, AssetID: "pic"},
			{ID: "x", Kind: cardImage, AssetID: "last"},
		},
		Links: []CanvasLink{
			{From: "r1", To: "s", Role: canvasRoleCharacter},
			{From: "r2", To: "s", Role: canvasRoleCharacter},
			{From: "x", To: "h", Role: canvasRoleReference},
		},
	}
	assets, kinds, cut := clipReferences(c, c.Cards[1])
	if strings.Join(assets, ",") != "pic,role,last" || len(kinds) != 3 || kinds[0] != refShot || kinds[1] != refCharacter || kinds[2] != refExtra || cut != 0 {
		t.Fatal(assets, kinds, cut)
	}
	if v, ok := builtinVideoPrice("h3-enhanced-fast", "480p"); !ok || v != 0.05 {
		t.Fatal(v, ok)
	}
	if v, ok := builtinVideoPrice("h3-enhanced-fast", "768p"); !ok || v != 0.064 {
		t.Fatal(v, ok)
	}
	if v, ok := builtinVideoPrice("h3-turbo", "608p"); !ok || v != 0.03 {
		t.Fatal(v, ok)
	}
	if _, ok := builtinVideoPrice("h3-audio-fast", "768p"); ok {
		t.Fatal("a line without a price has one")
	}
	if v, ok := videoPrice(Connection{PerSecond: 0.1}, "unknown-line", "768p"); !ok || v != 0.1 {
		t.Fatal("the connection's own price is not used", v, ok)
	}
}

// ---- the plan and what is sent ------------------------------------------------------------------

func TestPlanClipsSkipsShotsWithoutAPictureAndTokenGuardsTheRequest(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 3, conn)
	c.Cards[5].Candidates = nil // shot 3 has no picture
	c.Cards[5].ClipRequests = nil
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	plan, e := s.PlanClips(c.ID, []string{"h1", "h2", "h3"})
	if e != nil || plan.Clips != 2 || len(plan.Skipped) != 1 || plan.Skipped[0].CardID != "h3" || plan.Skipped[0].Order != 3 || plan.Seconds != 10 {
		t.Fatalf("%+v %v", plan, e)
	}
	// No line: only the seconds can be shown.
	unpriced, _ := s.SaveConnection(ConnectionInput{ID: conn.ID, Kind: "video", Name: "x", BaseURL: server.URL, Model: "h3-audio-fast", Resolution: "768p"})
	c.VideoModel = ""
	plan2, e := s.PlanClips(c.ID, []string{"h1"})
	if e != nil || plan2.Priced || plan2.EstimateYuan != 0 || plan2.Seconds != 5 || plan2.Line.Model != "h3-audio-fast" {
		t.Fatalf("%+v %v", plan2, e)
	}
	if _, e = s.SaveConnection(ConnectionInput{ID: unpriced.ID, Kind: "video", Name: "x", BaseURL: server.URL, Model: "h3-enhanced-fast", Resolution: "768p"}); e != nil {
		t.Fatal(e)
	}
	plan, _ = s.PlanClips(c.ID, []string{"h1", "h2"})
	reqs := []ClipRequest{{CardID: "h1", RequestID: requests[0]}, {CardID: "h2", RequestID: requests[1]}}
	// A plan that is no longer the plan (the 画面说明 was changed after confirming) sends nothing.
	changed, _ := s.GetCanvas(c.ID)
	changed.Cards[3].Visual = "改过的画面"
	if changed, e = s.SaveCanvas(changed); e != nil {
		t.Fatal(e)
	}
	if _, e = s.GenerateClips(c.ID, reqs, plan.Token); e == nil || !strings.Contains(e.Error(), "重新确认") {
		t.Fatal("the stale plan was sent", e)
	}
	// Seconds, line or voice changing also changes the token.
	voice, _ := s.GetCanvas(changed.ID)
	voice.Voice = "male"
	if voice, e = s.SaveCanvas(voice); e != nil {
		t.Fatal(e)
	}
	if again, _ := s.PlanClips(c.ID, []string{"h1", "h2"}); again.Token == plan.Token {
		t.Fatal("the token ignores the voice")
	}
	// A request that is not on its shot is not sent; the one that is, is.
	plan, _ = s.PlanClips(c.ID, []string{"h1", "h2"})
	got, e := s.GenerateClips(c.ID, []ClipRequest{{CardID: "h1", RequestID: requests[0]}, {CardID: "h2", RequestID: "never-written"}}, plan.Token)
	if e != nil || got[0].Error != "" || got[1].Error == "" {
		t.Fatalf("%+v %v", got, e)
	}
	waitClip(t, s, requests[0], "done")
	if st := clipState(t, s, "never-written"); st.State != "unsent" {
		t.Fatal(st)
	}
	if fake.postCount() != 1 {
		t.Fatal("posts:", fake.postCount())
	}
	// A shot twice in one call, a shot without a picture and a nonsense card are refused.
	if _, e = s.GenerateClips(c.ID, []ClipRequest{{CardID: "h2", RequestID: requests[1]}, {CardID: "h2", RequestID: "x"}}, plan.Token); e == nil {
		t.Fatal("two requests for a shot")
	}
	if _, e = s.PlanClips(c.ID, []string{"i1"}); e == nil {
		t.Fatal("an image card was planned")
	}
	if _, e = s.PlanClips(c.ID, nil); e == nil {
		t.Fatal("an empty plan")
	}
	// A line is needed.
	if e = s.DeleteConnection(conn.ID); e != nil {
		t.Fatal(e)
	}
	if plan, _ = s.PlanClips(c.ID, []string{"h1"}); plan.Line.Ready {
		t.Fatal("a deleted service is the line")
	}
	if _, e = s.GenerateClips(c.ID, reqs[:1], plan.Token); e == nil {
		t.Fatal("no video service, and a request went")
	}
}

// ---- money safety -----------------------------------------------------------------------------

func TestOneRequestIsNeverSentTwice(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	// The same confirmation arriving again (a second click, a retried call) changes nothing.
	for i := 0; i < 3; i++ {
		confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	}
	waitClip(t, s, requests[0], "done")
	for i := 0; i < 2; i++ {
		confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	}
	time.Sleep(100 * time.Millisecond)
	if n := fake.postCount(); n != 1 {
		t.Fatal("the request was sent", n, "times")
	}
	tasks, _ := s.listVideoTasks()
	if len(tasks) != 1 || tasks[0].ID != requests[0] {
		t.Fatal(tasks)
	}
	// The same request id for a shot of another canvas is refused.
	other := newCanvas(t, s, "别的画布")
	other.Cards = []CanvasCard{scriptCard("s1", "稿")}
	card := shotCard("h1", "s1", 1)
	card.Candidates, card.ClipRequests = []string{"a1"}, []string{requests[0]}
	other.Cards = append(other.Cards, card)
	other.VideoConnectionID = conn.ID
	if other, e := s.SaveCanvas(other); e != nil {
		t.Fatal(e)
	} else {
		plan, _ := s.PlanClips(other.ID, []string{"h1"})
		got, e := s.GenerateClips(other.ID, []ClipRequest{{CardID: "h1", RequestID: requests[0]}}, plan.Token)
		if e != nil || got[0].Error == "" {
			t.Fatal("a request of another canvas was taken over", got, e)
		}
	}
}

func TestAtMostSixRequestsAreUnderWayAtOnce(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	fake.processing = true
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 8, conn)
	ids := []string{}
	for i := 1; i <= 8; i++ {
		ids = append(ids, fmt.Sprintf("h%d", i))
	}
	confirmAndGenerate(t, s, c, ids, requests)
	waitFor(t, "six requests sent", func() bool { return fake.postCount() == 6 })
	time.Sleep(200 * time.Millisecond)
	if n := fake.postCount(); n != 6 {
		t.Fatal("requests sent while six were under way:", n)
	}
	queued := 0
	for _, r := range requests {
		if st := clipState(t, s, r); st.State == "waiting" && st.Stage == "queued" {
			queued++
		}
	}
	if queued != 2 {
		t.Fatal("queued:", queued)
	}
	fake.mu.Lock()
	fake.processing = false
	fake.mu.Unlock()
	for _, r := range requests {
		waitClip(t, s, r, "done")
	}
	if n := fake.postCount(); n != 8 {
		t.Fatal(n)
	}
}

func TestUnknownResultsAreSentAgainAtMostTwice(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	// The connection drops without a task id, three times in a row.
	fake.mode = func(int) string { return "drop" }
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	st := waitClip(t, s, requests[0], "unknown")
	if n := fake.postCount(); n != 3 || st.Resends != 2 || !strings.Contains(st.Error, "任务号") {
		t.Fatal("sent", n, "times;", st)
	}
	time.Sleep(100 * time.Millisecond)
	if n := fake.postCount(); n != 3 {
		t.Fatal("sent again after the second resend:", n)
	}
	tasks, _ := s.listVideoTasks()
	if len(tasks) != 3 {
		t.Fatal(len(tasks))
	}
	logs, _ := s.ListLogs("", "video", "", 0, 100)
	text := ""
	for _, l := range logs.Items {
		text += l.Message + "\n"
	}
	if !strings.Contains(text, "已自动重发第 1 次，可能重复扣费") || !strings.Contains(text, "已自动重发第 2 次，可能重复扣费") || !strings.Contains(text, "不再重发") {
		t.Fatal(text)
	}
	// A manual retry is a new request (the page records it first), asked for again with a confirmation.
	c, _ = s.GetCanvas(c.ID)
	c.Cards[3].ClipRequests = []string{"clip-req-retry"}
	if c, e := s.SaveCanvas(c); e != nil {
		t.Fatal(e)
	} else {
		fake.mu.Lock()
		fake.mode = nil
		fake.mu.Unlock()
		confirmAndGenerate(t, s, c, []string{"h1"}, []string{"clip-req-retry"})
	}
	waitClip(t, s, "clip-req-retry", "done")
	if n := fake.postCount(); n != 4 {
		t.Fatal(n)
	}
}

func TestOtherUnknownCasesAndClearFailures(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 4, conn)
	// 1: a 2xx without a task id is unknown (sent again, then fine); 2: a 400 is refused and not sent
	// again; 3: a 500 is a clear failure too; 4: the task itself fails.
	posts := map[string]int{}
	fake.mode = func(n int) string {
		prompt := fake.posts[n]["prompt"].(string)
		key := ""
		for _, k := range []string{"画面1", "画面2", "画面3", "画面4"} {
			if strings.Contains(prompt, k) {
				key = k
			}
		}
		posts[key]++
		switch key {
		case "画面1":
			if posts[key] == 1 {
				return "noid"
			}
		case "画面2":
			return "refuse"
		case "画面3":
			return "boom"
		}
		return ""
	}
	confirmAndGenerate(t, s, c, []string{"h1", "h2", "h3", "h4"}, requests)
	if st := waitClip(t, s, requests[1], "failed"); !strings.Contains(st.Error, "bad prompt") || !strings.Contains(st.Error, "400") || st.Resends != 0 {
		t.Fatal(st)
	}
	if st := waitClip(t, s, requests[2], "failed"); !strings.Contains(st.Error, "upstream down") || st.Resends != 0 {
		t.Fatal(st)
	}
	st := waitClip(t, s, requests[0], "done")
	if st.Resends != 1 || st.LastUnknown == "" {
		t.Fatal("the resend is not shown:", st)
	}
	fake.mu.Lock()
	fake.failTask["video_"+fmt.Sprint(len(fake.posts)-1)] = true
	fake.mu.Unlock()
	waitFor(t, "every request has an end", func() bool {
		for _, r := range requests {
			if s := clipState(t, s, r).State; s == "waiting" {
				return false
			}
		}
		return true
	})
	failedRemote := 0
	for _, r := range requests {
		if st := clipState(t, s, r); st.State == "failed" && strings.Contains(st.Error, "content refused") {
			failedRemote++
			if st.Resends != 0 {
				t.Fatal("a failed task was sent again", st)
			}
		}
	}
	if posts["画面2"] != 1 || posts["画面3"] != 1 || posts["画面1"] != 2 {
		t.Fatal("posts per shot:", posts)
	}
}

func TestResultNotFinishedAfterThirtyMinutesIsUnknown(t *testing.T) {
	fastVideo(t)
	videoGiveUp = 60 * time.Millisecond
	s := testService(t)
	fake, server := newVideoFake(t)
	fake.processing = true
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	st := waitClip(t, s, requests[0], "unknown")
	if n := fake.postCount(); n != 3 || !strings.Contains(st.Error, "分钟仍没有结果") && !strings.Contains(st.Error, "minutes") {
		t.Fatal(n, st)
	}
}

// ---- restart ------------------------------------------------------------------------------------

func TestRestartKeepsPollingAcceptedRequestsAndNeverSendsThemAgain(t *testing.T) {
	fastVideo(t)
	videoFirstPoll, videoPollEvery = time.Hour, time.Hour // the first program never gets to ask
	root := filepath.Join(t.TempDir(), "数据")
	s, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	fake, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 2, conn)
	confirmAndGenerate(t, s, c, []string{"h1", "h2"}, requests)
	waitFor(t, "both accepted", func() bool {
		for _, r := range requests {
			if st := clipState(t, s, r); st.Stage != "making" {
				return false
			}
		}
		return true
	})
	s.Close()
	if n := fake.postCount(); n != 2 {
		t.Fatal(n)
	}
	// A third request is left half sent: written as "submitting" without a task id.
	st, _ := Open(root)
	// The half-sent request is on its shot, as every request is.
	var saved Canvas
	st.Get("canvas", c.ID, &saved)
	for i := range saved.Cards {
		if saved.Cards[i].ID == "h1" {
			saved.Cards[i].ClipRequests = append(saved.Cards[i].ClipRequests, "stuck")
		}
	}
	st.Put("canvas", saved.ID, saved)
	stuck := VideoTask{ID: "stuck", RequestID: "stuck", CanvasID: c.ID, CardID: "h1", ConnectionID: conn.ID, Model: "h3-enhanced-fast", Resolution: "768p", Ratio: "9:16", Seconds: 5, Prompt: "p", Status: "submitting", CreatedAt: Now(), UpdatedAt: Now()}
	st.Put("video_task", stuck.ID, stuck)
	st.Close()
	videoFirstPoll, videoPollEvery = 20*time.Millisecond, 20*time.Millisecond
	s2, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(s2.Close)
	s2.Start(nil)
	for _, r := range requests {
		waitClip(t, s2, r, "done")
	}
	// The accepted ones were asked for, not sent; the half-sent one is unknown and is
	// NOT sent again by itself (it may have been taken and charged).
	got := waitClip(t, s2, "stuck", "unknown")
	if got.Resends != 0 || !strings.Contains(got.Error, "后台") {
		t.Fatal(got)
	}
	time.Sleep(200 * time.Millisecond)
	if n := fake.postCount(); n != 2 {
		t.Fatal("posts after the restart:", n)
	}
}

// ---- downloading --------------------------------------------------------------------------------

func TestFailedDownloadsAreRetriedWithoutGeneratingAgain(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	fake.contentFails = 2
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	st := waitClip(t, s, requests[0], "done")
	if fake.postCount() != 1 || fake.contents != 3 {
		t.Fatal("posts", fake.postCount(), "downloads", fake.contents)
	}
	data, e := os.ReadFile(filepath.Join(s.Root(), "videos", st.ClipID+".mp4"))
	if e != nil || !bytes.Equal(data, fake.clip) {
		t.Fatal("the clip file", e)
	}
	// All the automatic tries fail: the customer can ask again, free of charge.
	s2 := testService(t)
	fake2, server2 := newVideoFake(t)
	fake2.contentFails = 100
	conn2 := saveVideoService(t, s2, server2.URL+"/v1")
	s2.Start(nil)
	c2, requests2 := clipCanvas(t, s2, 1, conn2)
	confirmAndGenerate(t, s2, c2, []string{"h1"}, requests2)
	failed := waitClip(t, s2, requests2[0], "failed")
	if failed.Stage != "downloadFailed" || fake2.contents != 4 {
		t.Fatal(failed, fake2.contents)
	}
	fake2.mu.Lock()
	fake2.contentFails = 0
	fake2.mu.Unlock()
	if e = s2.RetryClipDownload(requests2[0]); e != nil {
		t.Fatal(e)
	}
	waitClip(t, s2, requests2[0], "done")
	if fake2.postCount() != 1 {
		t.Fatal("generated again", fake2.postCount())
	}
	if e = s2.RetryClipDownload(requests2[0]); e == nil {
		t.Fatal("nothing to download, and it said yes")
	}
	// A body that is no video is not kept.
	s3 := testService(t)
	fake3, server3 := newVideoFake(t)
	fake3.clip = []byte(strings.Repeat("<html>not a video</html>", 100))
	conn3 := saveVideoService(t, s3, server3.URL+"/v1")
	s3.Start(nil)
	c3, requests3 := clipCanvas(t, s3, 1, conn3)
	confirmAndGenerate(t, s3, c3, []string{"h1"}, requests3)
	if st := waitClip(t, s3, requests3[0], "failed"); st.Stage != "downloadFailed" || !strings.Contains(st.Error, "不是视频") {
		t.Fatal(st)
	}
}

// ---- the media address -----------------------------------------------------------------------------

func TestClipMediaIsServedWithRangesAndOnlyForFinishedClips(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	st := waitClip(t, s, requests[0], "done")
	full := getMedia(s, "GET", "/media/clip/"+st.ClipID)
	if full.Code != 200 || !bytes.Equal(full.Body.Bytes(), fake.clip) || full.Header().Get("Content-Type") != "video/mp4" || full.Header().Get("Accept-Ranges") != "bytes" ||
		!strings.Contains(full.Header().Get("Cache-Control"), "immutable") || full.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal(full.Code, full.Header())
	}
	part := getMedia(s, "GET", "/media/clip/"+st.ClipID, "Range", "bytes=100-199")
	if part.Code != 206 || !bytes.Equal(part.Body.Bytes(), fake.clip[100:200]) || !strings.HasPrefix(part.Header().Get("Content-Range"), "bytes 100-199/") {
		t.Fatal(part.Code, part.Header(), part.Body.Len())
	}
	if head := getMedia(s, "HEAD", "/media/clip/"+st.ClipID); head.Code != 200 || head.Body.Len() != 0 {
		t.Fatal(head.Code)
	}
	if post := getMedia(s, "POST", "/media/clip/"+st.ClipID); post.Code != 405 {
		t.Fatal(post.Code)
	}
	// Whatever is not a finished clip of the database is a 404.
	s.mu.Lock()
	bad := map[string]VideoTask{
		"not-done":  {ID: "not-done", Status: "polling", File: clipFile("not-done")},
		"elsewhere": {ID: "elsewhere", Status: "succeeded", File: "images/elsewhere.mp4"},
		"secrets":   {ID: "secrets", Status: "succeeded", File: "secrets/x.bin"},
		"dotdot":    {ID: "dotdot", Status: "succeeded", File: "videos/../app.db"},
		"other":     {ID: "other", Status: "succeeded", File: clipFile(st.ClipID)},
	}
	for id, v := range bad {
		s.store.Put("video_task", id, v)
	}
	s.mu.Unlock()
	for _, target := range []string{"/media/clip/unknown", "/media/clip/", "/media/clip/../app.db", "/media/clip/a/b", "/media/clip/not-done", "/media/clip/elsewhere", "/media/clip/secrets", "/media/clip/dotdot", "/media/clip/other", "/media/clip/" + strings.Repeat("a", 70)} {
		if r := getMedia(s, "GET", target); r.Code != 404 {
			t.Errorf("%s answered %d", target, r.Code)
		}
	}
	// A restore or a move of the data folder makes the request start over in the new one.
	backup := filepath.Join(t.TempDir(), "backup.zip")
	if e := s.CreateBackup(backup); e != nil {
		t.Fatal(e)
	}
	z, e := zip.OpenReader(backup)
	if e != nil {
		t.Fatal(e)
	}
	defer z.Close()
	found := false
	for _, f := range z.File {
		found = found || f.Name == "videos/"+st.ClipID+".mp4"
	}
	if !found {
		t.Fatal("the clip is not in the backup")
	}
}

// ---- the rest of the canvas side --------------------------------------------------------------------

func TestVideoSettingsAndClipFieldsOfACanvas(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "设置")
	base := func(f func(*Canvas)) Canvas {
		d := c
		d.Cards = []CanvasCard{scriptCard("s1", "稿"), shotCard("h1", "s1", 1)}
		f(&d)
		return d
	}
	ok := base(func(d *Canvas) {
		d.VideoConnectionID, d.VideoModel, d.VideoResolution, d.Voice = "svc", "h3-turbo", "480p", "male"
		d.Cards[1].Clips, d.Cards[1].ChosenClip, d.Cards[1].ClipRequests = []string{"k1", "k2"}, "k2", []string{"r1"}
	})
	saved, e := s.SaveCanvas(ok)
	if e != nil || saved.Voice != "male" || saved.VideoModel != "h3-turbo" || saved.VideoResolution != "480p" || saved.Cards[1].ChosenClip != "k2" {
		t.Fatal(e)
	}
	bad := map[string]Canvas{
		"voice":                base(func(d *Canvas) { d.Voice = "robot" }),
		"resolution":           base(func(d *Canvas) { d.VideoResolution = "big" }),
		"service id too long":  base(func(d *Canvas) { d.VideoConnectionID = strings.Repeat("x", 65) }),
		"model with a control": base(func(d *Canvas) { d.VideoModel = "h3\nx" }),
		"seven clips":          base(func(d *Canvas) { d.Cards[1].Clips = []string{"a", "b", "c", "d", "e", "f", "g"} }),
		"repeated clip":        base(func(d *Canvas) { d.Cards[1].Clips = []string{"a", "a"} }),
		"clip with a slash":    base(func(d *Canvas) { d.Cards[1].Clips = []string{"a/b"} }),
		"chosen not a clip":    base(func(d *Canvas) { d.Cards[1].Clips, d.Cards[1].ChosenClip = []string{"a"}, "b" }),
		"chosen without clips": base(func(d *Canvas) { d.Cards[1].ChosenClip = "a" }),
		"nine clip requests":   base(func(d *Canvas) { d.Cards[1].ClipRequests = []string{"1", "2", "3", "4", "5", "6", "7", "8", "9"} }),
		"repeated request":     base(func(d *Canvas) { d.Cards[1].ClipRequests = []string{"1", "1"} }),
		"clips on a script":    base(func(d *Canvas) { d.Cards[0].Clips = []string{"a"} }),
		"clip request on an image": base(func(d *Canvas) {
			d.Cards = append(d.Cards, imageCard("i1", "a1"))
			d.Cards[2].ClipRequests = []string{"a"}
		}),
	}
	for name, doc := range bad {
		doc.Revision = saved.Revision
		if _, e := s.SaveCanvas(doc); e == nil {
			t.Error(name, "was accepted")
		}
	}
	// Changing only the clips or the video settings is a change of the canvas (it moves it to the top).
	steppedClock(s)
	before, _ := s.GetCanvas(c.ID)
	view := before
	view.VideoModel = "h3-enhanced-fast"
	after, e := s.SaveCanvas(view)
	if e != nil || after.UpdatedAt == before.UpdatedAt {
		t.Fatal("a change of the video line did not count", e)
	}
	view2 := after
	view2.Cards = append([]CanvasCard{}, after.Cards...)
	view2.Cards[1].ClipRequests = nil
	later, e := s.SaveCanvas(view2)
	if e != nil || later.UpdatedAt == after.UpdatedAt {
		t.Fatal("a change of the clip requests did not count", e)
	}
}

func TestVideoLineOfACanvas(t *testing.T) {
	s := testService(t)
	_, server := newVideoFake(t)
	c := newCanvas(t, s, "线路")
	if line, _ := s.ResolveCanvasVideoLine(c.ID); line.Ready {
		t.Fatal("a line without a service", line)
	}
	first := saveVideoService(t, s, server.URL+"/v1")
	second, e := s.SaveConnection(ConnectionInput{Kind: "video", Name: "第二个", BaseURL: server.URL, Key: "k2", Model: "h3-turbo", Resolution: "480p"})
	if e != nil {
		t.Fatal(e)
	}
	// Without a choice the first service; its model and resolution are its own.
	line, _ := s.ResolveCanvasVideoLine(c.ID)
	if !line.Ready || line.ConnectionID != first.ID || line.Model != "h3-enhanced-fast" || line.Resolution != "768p" || line.Voice != "female" || line.FromSettings {
		t.Fatalf("%+v", line)
	}
	// The canvas's own settings come first, with its own model and resolution.
	c.VideoConnectionID, c.VideoModel, c.VideoResolution = second.ID, "h3-turbo", "608p"
	c, _ = s.SaveCanvas(c)
	line, _ = s.ResolveCanvasVideoLine(c.ID)
	if line.ConnectionID != second.ID || line.Resolution != "608p" || !line.FromSettings || !line.Priced || line.PerSecond != 0.03 {
		t.Fatalf("%+v", line)
	}
	// A service that is gone: the last used (none yet), then the first.
	if e = s.DeleteConnection(second.ID); e != nil {
		t.Fatal(e)
	}
	line, _ = s.ResolveCanvasVideoLine(c.ID)
	if line.ConnectionID != first.ID || line.FromSettings || line.Model != "h3-enhanced-fast" {
		t.Fatalf("%+v", line)
	}
}

func TestHostedEditionHasNoVideoLineYet(t *testing.T) {
	s := testService(t)
	_, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	c, _ := clipCanvas(t, s, 1, conn)
	old := productLine
	productLine = "creative"
	s.lic.mode = "active"
	t.Cleanup(func() { productLine = old })
	line, _ := s.ResolveCanvasVideoLine(c.ID)
	if line.Ready || !line.Hosted {
		t.Fatalf("%+v", line)
	}
	if _, e := s.GenerateClips(c.ID, []ClipRequest{{CardID: "h1", RequestID: "clip-req-1"}}, "x"); e == nil || !strings.Contains(e.Error(), "不含视频线路") {
		t.Fatal(e)
	}
	plan, e := s.PlanClips(c.ID, []string{"h1"})
	if e != nil || plan.Line.Ready || !plan.Line.Hosted || plan.Clips != 0 {
		t.Fatalf("%+v %v", plan, e)
	}
}

func TestHostedEditionWithVideoLine(t *testing.T) {
	s := testService(t)
	_, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	// Mark conn as managed video-1 with a per-second price to verify hosted mode hides pricing.
	s.mu.Lock()
	var stored Connection
	if e := s.store.Get("connection", conn.ID, &stored); e != nil {
		s.mu.Unlock()
		t.Fatal(e)
	}
	stored.Managed = "video-1"
	stored.PerSecond = 0.25
	if e := s.store.Put("connection", stored.ID, stored); e != nil {
		s.mu.Unlock()
		t.Fatal(e)
	}
	s.mu.Unlock()

	c, reqIDs := clipCanvas(t, s, 1, conn)
	c.VideoConnectionID = ""
	c.VideoModel = ""
	c.VideoResolution = ""
	c, _ = s.SaveCanvas(c)

	old := productLine
	productLine = "creative"
	s.lic.mode = "active"
	t.Cleanup(func() { productLine = old })

	// Default model/resolution from managed video-1; priced forced false.
	line, e := s.ResolveCanvasVideoLine(c.ID)
	if e != nil || !line.Hosted || !line.Ready || line.ConnectionID != conn.ID || line.Model != "h3-enhanced-fast" || line.Resolution != "768p" || line.Priced || line.PerSecond != 0 {
		t.Fatalf("hosted video line: %+v %v", line, e)
	}

	// Model and resolution overrides apply even without VideoConnectionID.
	c.VideoModel = "h3-turbo"
	c.VideoResolution = "608p"
	c, _ = s.SaveCanvas(c)
	line, e = s.ResolveCanvasVideoLine(c.ID)
	if e != nil || line.Model != "h3-turbo" || line.Resolution != "608p" || line.Priced || line.PerSecond != 0 {
		t.Fatalf("hosted overrides: %+v %v", line, e)
	}

	// PlanClips builds full ClipPlan with Priced: false, EstimateYuan: 0, valid Token.
	plan, e := s.PlanClips(c.ID, []string{"h1"})
	if e != nil || !plan.Line.Hosted || !plan.Line.Ready || plan.Clips != 1 || plan.Priced || plan.EstimateYuan != 0 || plan.Token == "" {
		t.Fatalf("hosted plan: %+v %v", plan, e)
	}

	// GenerateClips queues the clip when active.
	res, e := s.GenerateClips(c.ID, []ClipRequest{{CardID: "h1", RequestID: reqIDs[0]}}, plan.Token)
	if e != nil || len(res) != 1 || res[0].Error != "" {
		t.Fatalf("hosted generate: %+v %v", res, e)
	}

	// License block (e.g. invalid) takes precedence over hostedNoVideo/noLine.
	s.mu.Lock()
	s.lic.mode = "invalid"
	s.lic.message = invalidHostedFile
	s.mu.Unlock()
	if _, e := s.GenerateClips(c.ID, []ClipRequest{{CardID: "h1", RequestID: "clip-req-hosted-2"}}, plan.Token); e == nil || !strings.Contains(e.Error(), "customer.dat") {
		t.Fatalf("expected license block error, got: %v", e)
	}
}

func TestSaveClipFrameKeepsAJPEGInTheCanvasProject(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "末帧")
	img := image.NewRGBA(image.Rect(0, 0, 90, 160))
	for i := range img.Pix {
		img.Pix[i] = byte(i)
	}
	var b bytes.Buffer
	jpeg.Encode(&b, img, nil)
	a, e := s.SaveClipFrame(c.ID, 2, "data:image/jpeg;base64,"+base64.StdEncoding.EncodeToString(b.Bytes()))
	if e != nil || a.ProjectID != c.ProjectID || a.Width != 90 || a.Height != 160 || !strings.Contains(a.Name, "2") || !strings.HasSuffix(a.Name, ".jpg") {
		t.Fatalf("%+v %v", a, e)
	}
	if r := getMedia(s, "GET", "/media/"+a.ID+"?size=full"); r.Code != 200 {
		t.Fatal(r.Code)
	}
	for name, data := range map[string]string{"empty": "", "not base64": "@@@", "not an image": base64.StdEncoding.EncodeToString([]byte("hello")), "png": base64.StdEncoding.EncodeToString(tinyPNG())} {
		if _, e = s.SaveClipFrame(c.ID, 1, data); e == nil {
			t.Error(name, "was kept")
		}
	}
	if _, e = s.SaveClipFrame("nowhere", 1, base64.StdEncoding.EncodeToString(b.Bytes())); e == nil {
		t.Fatal("a frame of a missing canvas was kept")
	}
}

func TestDeletingACanvasFailsItsUnsentClipsOnly(t *testing.T) {
	// The queue is not started: nothing is sent, so the request stays queued.
	s := testService(t)
	conn := saveVideoService(t, s, "http://127.0.0.1:1/v1")
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	if st := clipState(t, s, requests[0]); st.State != "waiting" || st.Stage != "queued" {
		t.Fatal(st)
	}
	if e := s.DeleteConnection(conn.ID); e == nil {
		t.Fatal("a service with a request under way was deleted")
	}
	if e := s.DeleteCanvas(c.ID); e != nil {
		t.Fatal(e)
	}
	if st := clipState(t, s, requests[0]); st.State != "failed" {
		t.Fatal(st)
	}
	if e := s.DeleteConnection(conn.ID); e != nil {
		t.Fatal(e)
	}
}

func TestBackupDoesNotCarryOnClipRequestsUnderWay(t *testing.T) {
	s := testService(t)
	conn := saveVideoService(t, s, "http://127.0.0.1:1/v1")
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	backup := filepath.Join(t.TempDir(), "b.zip")
	if e := s.CreateBackup(backup); e == nil {
		// The live data is untouched: the request is still queued here.
		if st := clipState(t, s, requests[0]); st.Stage != "queued" {
			t.Fatal(st)
		}
	} else {
		t.Fatal(e)
	}
	// A restore or a move of the data folder waits for the requests under way.
	if e := s.RestoreBackup(backup); e == nil {
		t.Fatal("restored while a clip request was under way")
	}
	if e := s.ChangeDataDirectory(filepath.Join(t.TempDir(), "elsewhere"), func(string) error { return nil }); e == nil {
		t.Fatal("moved while a clip request was under way")
	}
}
