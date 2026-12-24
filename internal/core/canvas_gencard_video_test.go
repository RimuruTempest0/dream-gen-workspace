package core

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// solidPNG is a small picture of one colour, so the order pictures are sent in
// can be told apart in what the service received.
func solidPNG(c color.RGBA) []byte {
	img := image.NewRGBA(image.Rect(0, 0, 32, 32))
	for y := range 32 {
		for x := range 32 {
			img.SetRGBA(x, y, c)
		}
	}
	var b bytes.Buffer
	if e := png.Encode(&b, img); e != nil {
		panic(e)
	}
	return b.Bytes()
}

func videoGenCard(id string, requests ...string) CanvasCard {
	return CanvasCard{ID: id, Kind: cardVideoGen, W: 320, H: 300, ClipRequests: requests}
}

// genClipCanvas saves a canvas with a 视频卡片 "v" (request "gen-req-1" on it)
// that takes, in this order, the pictures of an 出图卡片 and of an image card and
// the words of a 文字稿. No 语言模型 is set up.
func genClipCanvas(t *testing.T, s *Service, conn Connection) Canvas {
	t.Helper()
	c := newCanvas(t, s, "视频卡片")
	green := importPNG(t, s, "green.png", solidPNG(color.RGBA{0, 200, 0, 255}))
	red := importPNG(t, s, "red.png", solidPNG(color.RGBA{220, 0, 0, 255}))
	blue := importPNG(t, s, "blue.png", solidPNG(color.RGBA{0, 0, 220, 255}))
	maker := CanvasCard{ID: "m", Kind: cardImageGen, W: 320, H: 300, Candidates: []string{blue.ID, green.ID}, Chosen: green.ID}
	card := videoGenCard("v", "gen-req-1")
	card.Prompt, card.Seconds, card.Ratio = "镜头从 @1 推到 @2", 8, "16:9"
	c.Cards = []CanvasCard{imageCard("i", red.ID), maker, scriptCard("t", "清晨的海边。"), card}
	// The links, not the cards, give the order: the 出图卡片 first.
	c.Links = []CanvasLink{inputLink("m", "v"), inputLink("t", "v"), inputLink("i", "v")}
	c.VideoConnectionID = conn.ID
	saved, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	return saved
}

// editCard saves the canvas with one card changed.
func editCard(t *testing.T, s *Service, c Canvas, id string, change func(*CanvasCard)) Canvas {
	t.Helper()
	c, e := s.GetCanvas(c.ID)
	if e != nil {
		t.Fatal(e)
	}
	for i := range c.Cards {
		if c.Cards[i].ID == id {
			change(&c.Cards[i])
		}
	}
	saved, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	return saved
}

func videoTaskCount(t *testing.T, s *Service) int {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	all, e := s.listVideoTasks()
	if e != nil {
		t.Fatal(e)
	}
	return len(all)
}

// pixelOf decodes the data: address of a 参考图 and reads its middle pixel.
func pixelOf(t *testing.T, ref any) (r, g, b uint32) {
	t.Helper()
	m, _ := ref.(map[string]any)
	if m["role"] != "reference_image" {
		t.Fatalf("role: %v", m["role"])
	}
	url, _ := m["url"].(string)
	data, e := base64.StdEncoding.DecodeString(strings.TrimPrefix(url, "data:image/jpeg;base64,"))
	if e != nil {
		t.Fatal(e)
	}
	img, _, e := image.Decode(bytes.NewReader(data))
	if e != nil {
		t.Fatal(e)
	}
	r, g, b, _ = img.At(16, 16).RGBA()
	return r >> 8, g >> 8, b >> 8
}

func TestCardClipSendsTheCardAsPlannedWithoutALanguageModel(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	c := genClipCanvas(t, s, conn)

	plan, e := s.PlanCardClip(c.ID, "v")
	if e != nil || plan.Blocked != "" || plan.Token == "" {
		t.Fatalf("plan: %+v %v", plan, e)
	}
	if !plan.Line.Ready || plan.Line.ConnectionID != conn.ID || plan.Line.Model != "h3-enhanced-fast" || plan.Line.Resolution != "768p" {
		t.Fatalf("line: %+v", plan.Line)
	}
	if plan.Seconds != 8 || plan.Ratio != "16:9" || plan.Texts != 1 || len(plan.Refs) != 2 {
		t.Fatalf("plan: %+v", plan)
	}
	if !plan.Priced || plan.EstimateYuan != 0.512 || plan.Resends != maxVideoResends || plan.Trial {
		t.Fatalf("cost: %+v", plan)
	}
	if videoTaskCount(t, s) != 0 || fake.postCount() != 0 {
		t.Fatal("planning must not queue or send anything")
	}

	s.Start(nil)
	if e = s.GenerateCardClip(c.ID, "v", "gen-req-1", plan.Token); e != nil {
		t.Fatal(e)
	}
	st := waitClip(t, s, "gen-req-1", "done")
	if st.ClipID != "gen-req-1" || len(st.ClipIDs) != 1 || st.Seconds != 8 {
		t.Fatalf("state: %+v", st)
	}
	// Asked again, the same request is not queued or sent again.
	if e = s.GenerateCardClip(c.ID, "v", "gen-req-1", plan.Token); e != nil {
		t.Fatal(e)
	}
	time.Sleep(100 * time.Millisecond)
	if fake.postCount() != 1 || videoTaskCount(t, s) != 1 {
		t.Fatal("sent", fake.postCount(), "tasks", videoTaskCount(t, s))
	}

	fake.mu.Lock()
	body := fake.posts[0]
	fake.mu.Unlock()
	if want := "镜头从 @1 推到 @2\n\n参考 1：\n清晨的海边。"; body["prompt"] != want {
		t.Fatalf("prompt: %q", body["prompt"])
	}
	if body["seconds"] != float64(8) || body["ratio"] != "16:9" || body["model"] != "h3-enhanced-fast" || body["resolution"] != "768p" {
		t.Fatalf("body: %v %v %v %v", body["seconds"], body["ratio"], body["model"], body["resolution"])
	}
	if body["negative_prompt"] != clipNegativePrompt {
		t.Fatal(body["negative_prompt"])
	}
	extra, _ := body["extra"].(map[string]any)
	refs, _ := extra["reference_images"].([]any)
	if len(refs) != 2 {
		t.Fatal("references:", len(refs))
	}
	// The 出图卡片's chosen (green) picture first, then the image card's (red).
	if r, g, _ := pixelOf(t, refs[0]); g < 150 || r > 80 {
		t.Fatal("first reference is not the green one:", r, g)
	}
	if r, g, _ := pixelOf(t, refs[1]); r < 150 || g > 80 {
		t.Fatal("second reference is not the red one:", r, g)
	}

	// The finished video can be saved to the computer, the backup keeps it.
	dest := filepath.Join(t.TempDir(), "out")
	if e = s.ExportClipToPath("gen-req-1", dest); e != nil {
		t.Fatal(e)
	}
	got, e := os.ReadFile(dest + ".mp4")
	if e != nil || !bytes.Equal(got, fake.clip) {
		t.Fatal("exported file:", len(got), e)
	}
	if e = s.ExportClipToPath("nothing", dest); e == nil {
		t.Fatal("an unknown clip was exported")
	}
	held, e := heldClipTasks(s.store)
	if e != nil || !held["gen-req-1"] {
		t.Fatal("the card's clip is not held:", held, e)
	}
}

func TestCardClipPromptWithQuotedWordsLetsThemBeDrawn(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	c := genClipCanvas(t, s, conn)
	c = editCard(t, s, c, "v", func(card *CanvasCard) { card.Prompt = "招牌上写着“开业大吉”" })
	plan, e := s.PlanCardClip(c.ID, "v")
	if e != nil {
		t.Fatal(e)
	}
	s.Start(nil)
	if e = s.GenerateCardClip(c.ID, "v", "gen-req-1", plan.Token); e != nil {
		t.Fatal(e)
	}
	waitClip(t, s, "gen-req-1", "done")
	fake.mu.Lock()
	defer fake.mu.Unlock()
	if fake.posts[0]["negative_prompt"] != clipNegativePromptWithText {
		t.Fatal(fake.posts[0]["negative_prompt"])
	}
}

func TestCardClipStartIsRefusedWhenTheCardChangedAfterPlanning(t *testing.T) {
	s := testService(t)
	_, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	c := genClipCanvas(t, s, conn)
	other := importPNG(t, s, "other.png", solidPNG(color.RGBA{9, 9, 9, 255}))
	changes := map[string]struct {
		card   string
		change func(*CanvasCard)
	}{
		"prompt":      {"v", func(card *CanvasCard) { card.Prompt += "，慢一点" }},
		"seconds":     {"v", func(card *CanvasCard) { card.Seconds = 9 }},
		"ratio":       {"v", func(card *CanvasCard) { card.Ratio = "1:1" }},
		"linked text": {"t", func(card *CanvasCard) { card.Text = "傍晚的海边。" }},
		"picture":     {"i", func(card *CanvasCard) { card.AssetID = other.ID }},
	}
	for name, ch := range changes {
		plan, e := s.PlanCardClip(c.ID, "v")
		if e != nil || plan.Token == "" {
			t.Fatal(name, plan, e)
		}
		c = editCard(t, s, c, ch.card, ch.change)
		e = s.GenerateCardClip(c.ID, "v", "gen-req-1", plan.Token)
		if e == nil || !strings.Contains(e.Error(), "有变化") {
			t.Fatal(name, "was not refused:", e)
		}
	}
	// The 生成设置 too: the 清晰度 changes the price and what is made.
	plan, e := s.PlanCardClip(c.ID, "v")
	if e != nil {
		t.Fatal(e)
	}
	c, _ = s.GetCanvas(c.ID)
	c.VideoResolution = "480p"
	if c, e = s.SaveCanvas(c); e != nil {
		t.Fatal(e)
	}
	if e = s.GenerateCardClip(c.ID, "v", "gen-req-1", plan.Token); e == nil || !strings.Contains(e.Error(), "有变化") {
		t.Fatal("resolution was not refused:", e)
	}
	if videoTaskCount(t, s) != 0 {
		t.Fatal("something was queued")
	}
}

func TestCardClipRefusals(t *testing.T) {
	s := testService(t)
	_, server := newVideoFake(t)
	c := newCanvas(t, s, "没有视频模型")
	card := videoGenCard("v", "gen-req-1")
	card.Prompt = "一只猫"
	c.Cards = []CanvasCard{card, scriptCard("t", "")}
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	blocked := func(want string) {
		t.Helper()
		plan, e := s.PlanCardClip(c.ID, "v")
		if e != nil || !strings.Contains(plan.Blocked, want) || plan.Token != "" {
			t.Fatalf("want %q, got %q token %q err %v", want, plan.Blocked, plan.Token, e)
		}
		if e = s.GenerateCardClip(c.ID, "v", "gen-req-1", "x"); e == nil || !strings.Contains(e.Error(), want) {
			t.Fatalf("generate: want %q, got %v", want, e)
		}
	}
	blocked("还没有可用的视频模型")
	saveVideoService(t, s, server.URL+"/v1")
	plan, e := s.PlanCardClip(c.ID, "v")
	if e != nil || plan.Blocked != "" {
		t.Fatal(plan.Blocked, e)
	}
	// A request that is not on the card is not sent.
	if e = s.GenerateCardClip(c.ID, "v", "not-on-the-card", plan.Token); e == nil || !strings.Contains(e.Error(), "没有记在") {
		t.Fatal(e)
	}
	// Only a 视频卡片 has videos.
	if e = s.GenerateCardClip(c.ID, "t", "gen-req-1", plan.Token); e == nil || !strings.Contains(e.Error(), "不在了") {
		t.Fatal(e)
	}
	if p, e := s.PlanCardClip(c.ID, "gone"); e != nil || !strings.Contains(p.Blocked, "不在了") {
		t.Fatal(p.Blocked, e)
	}
	// Nothing to send, and linked cards that hold nothing yet.
	c = editCard(t, s, c, "v", func(card *CanvasCard) { card.Prompt = " " })
	blocked("先写下提示词")
	c = editCard(t, s, c, "v", func(card *CanvasCard) { card.Prompt = "一只猫" })
	c, _ = s.GetCanvas(c.ID)
	c.Links = []CanvasLink{inputLink("t", "v")}
	if c, e = s.SaveCanvas(c); e != nil {
		t.Fatal(e)
	}
	blocked("引用的卡片还没有内容")
	c, _ = s.GetCanvas(c.ID)
	c.Cards = append(c.Cards, CanvasCard{ID: "m", Kind: cardImageGen, W: 320, H: 300})
	c.Links = []CanvasLink{inputLink("m", "v")}
	if c, e = s.SaveCanvas(c); e != nil {
		t.Fatal(e)
	}
	blocked("引用的卡片还没有内容")
	// A linked picture that is no longer there.
	c, _ = s.GetCanvas(c.ID)
	c.Cards = append(c.Cards, imageCard("lost", "0123456789abcdef"))
	c.Links = []CanvasLink{inputLink("lost", "v")}
	if c, e = s.SaveCanvas(c); e != nil {
		t.Fatal(e)
	}
	blocked("读不出来")
	// An invalid license blocks before anything else.
	old := productLine
	productLine = "creative"
	s.lic.mode, s.lic.message = "invalid", invalidHostedFile
	t.Cleanup(func() { productLine = old })
	blocked("customer.dat")
	if videoTaskCount(t, s) != 0 {
		t.Fatal("something was queued")
	}
}

func TestCardClipCountsAgainstTheVideoTrial(t *testing.T) {
	isolateLicenseState(t)
	_, relay := newKeyRelay(t)
	_, videoSrv := newVideoFake(t)
	customer := writeVideoCustomer(t, relay.URL, videoSrv.URL+"/v1", "", 5, 1, true, nil)
	s := testService(t)
	if e := s.LoadLicense(customer.dir); e != nil {
		t.Fatal(e)
	}
	c := newCanvas(t, s, "试用")
	a, b := videoGenCard("v1", "gen-req-1"), videoGenCard("v2", "gen-req-2")
	a.Prompt, b.Prompt = "海", "山"
	b.X = 400
	c.Cards = []CanvasCard{a, b}
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	plan, e := s.PlanCardClip(c.ID, "v1")
	if e != nil || plan.Blocked != "" || !plan.Trial || plan.TrialLeft != 1 || plan.Priced {
		t.Fatalf("%+v %v", plan, e)
	}
	second, e := s.PlanCardClip(c.ID, "v2")
	if e != nil {
		t.Fatal(e)
	}
	if e = s.GenerateCardClip(c.ID, "v1", "gen-req-1", plan.Token); e != nil {
		t.Fatal(e)
	}
	s.mu.Lock()
	var task VideoTask
	e = s.store.Get("video_task", "gen-req-1", &task)
	s.mu.Unlock()
	if e != nil || !task.Trial || task.Status != "queued" {
		t.Fatalf("%+v %v", task, e)
	}
	// The one trial video is taken.
	if e = s.GenerateCardClip(c.ID, "v2", "gen-req-2", second.Token); e == nil {
		t.Fatal("a second video was queued in the trial")
	}
	again, e := s.PlanCardClip(c.ID, "v2")
	if e != nil || again.Blocked == "" || again.Token != "" {
		t.Fatalf("%+v %v", again, e)
	}
	if videoTaskCount(t, s) != 1 {
		t.Fatal(videoTaskCount(t, s))
	}
}

// A request of a card that was deleted, or that no longer holds it, is not sent.
func TestCardClipNoLongerOnItsCardIsNotSent(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	c := newCanvas(t, s, "删掉")
	a, b := videoGenCard("v1", "gen-req-1"), videoGenCard("v2", "gen-req-2")
	a.Prompt, b.Prompt = "海", "山"
	b.X = 400
	c.Cards = []CanvasCard{a, b}
	c.VideoConnectionID = conn.ID
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	for card, request := range map[string]string{"v1": "gen-req-1", "v2": "gen-req-2"} {
		plan, e := s.PlanCardClip(c.ID, card)
		if e != nil {
			t.Fatal(e)
		}
		if e = s.GenerateCardClip(c.ID, card, request, plan.Token); e != nil {
			t.Fatal(e)
		}
	}
	// Before the queue starts: the first card forgets its request, the second goes.
	c, _ = s.GetCanvas(c.ID)
	c.Cards = c.Cards[:1]
	c.Cards[0].ClipRequests = nil
	if _, e = s.SaveCanvas(c); e != nil {
		t.Fatal(e)
	}
	s.Start(nil)
	for _, r := range []string{"gen-req-1", "gen-req-2"} {
		st := waitClip(t, s, r, "failed")
		if !strings.Contains(st.Error, "没有扣费") {
			t.Fatal(st)
		}
	}
	time.Sleep(100 * time.Millisecond)
	if fake.postCount() != 0 {
		t.Fatal("something was sent")
	}
}

// A first try whose result could not be learned is still told when the resend that
// followed did not go through, whether it was refused or never left: the card must
// not call the request failed (genVideoState.ts reads LastUnknown).
func TestCardClipUnknownThenResendNotSentKeepsTheUnknownReason(t *testing.T) {
	for _, closed := range []bool{false, true} {
		name := "resend refused"
		if closed {
			name = "program closed before the resend"
		}
		t.Run(name, func(t *testing.T) {
			fastVideo(t)
			if closed {
				videoResendWait = time.Hour
			}
			root := filepath.Join(t.TempDir(), "data")
			s, e := NewService(root)
			if e != nil {
				t.Fatal(e)
			}
			fake, server := newVideoFake(t)
			fake.mode = func(n int) string {
				if n == 0 {
					return "drop"
				}
				return "refuse"
			}
			c := genClipCanvas(t, s, saveVideoService(t, s, server.URL+"/v1"))
			plan, e := s.PlanCardClip(c.ID, "v")
			if e != nil {
				t.Fatal(e)
			}
			s.Start(nil)
			if e = s.GenerateCardClip(c.ID, "v", "gen-req-1", plan.Token); e != nil {
				t.Fatal(e)
			}
			if closed {
				waitFor(t, "the resend to be queued", func() bool {
					st := clipState(t, s, "gen-req-1")
					return st.Resends == 1 && st.LastUnknown != ""
				})
				s.Close()
				if s, e = NewService(root); e != nil {
					t.Fatal(e)
				}
				s.Start(nil)
			}
			t.Cleanup(s.Close)
			st := waitClip(t, s, "gen-req-1", "failed")
			if st.Watching || st.Resends != 1 || st.LastUnknown == "" || st.Error == "" {
				t.Fatalf("state: %+v", st)
			}
			posts := 2
			if closed {
				posts = 1
			}
			if n := fake.postCount(); n != posts {
				t.Fatal("posts:", n)
			}
		})
	}
}

// A first try that was given up on and that the service later calls failed is not
// unknown any more.
func TestCardClipLostAttemptThatFailedIsNotStillUnknown(t *testing.T) {
	fastVideo(t)
	videoGiveUp = 60 * time.Millisecond
	s := testService(t)
	fake, server := newVideoFake(t)
	fake.processing = true
	fake.mode = func(n int) string {
		if n == 0 {
			return ""
		}
		return "refuse"
	}
	c := genClipCanvas(t, s, saveVideoService(t, s, server.URL+"/v1"))
	plan, e := s.PlanCardClip(c.ID, "v")
	if e != nil {
		t.Fatal(e)
	}
	s.Start(nil)
	if e = s.GenerateCardClip(c.ID, "v", "gen-req-1", plan.Token); e != nil {
		t.Fatal(e)
	}
	waitFor(t, "the resend to be refused while the first is asked about", func() bool {
		st := clipState(t, s, "gen-req-1")
		return fake.postCount() == 2 && st.Watching && st.State == "unknown" && st.LastUnknown != ""
	})
	fake.mu.Lock()
	fake.failTask["video_0"] = true
	fake.mu.Unlock()
	waitFor(t, "the first to end", func() bool { return !clipState(t, s, "gen-req-1").Watching })
	if st := clipState(t, s, "gen-req-1"); st.State != "failed" || st.LastUnknown != "" {
		t.Fatalf("state: %+v", st)
	}
}

// A long reason in a script of several bytes a character is cut by characters.
func TestClipStateCutsALongReasonByCharacters(t *testing.T) {
	s := testService(t)
	for id, length := range map[string]int{"short": 250, "long": 700} {
		task := VideoTask{ID: id, RequestID: id, Status: "failed", Error: strings.Repeat("错", length), CreatedAt: Now(), UpdatedAt: Now()}
		if e := s.store.Put("video_task", id, task); e != nil {
			t.Fatal(e)
		}
		want := task.Error
		if length > 600 {
			want = strings.Repeat("错", 600) + "…"
		}
		if st := clipState(t, s, id); st.Error != want {
			t.Fatalf("%s: %d characters", id, len([]rune(st.Error)))
		}
	}
}

// A reason that carries Go's network error is shown without the service's address.
func TestClipStateHidesTheServiceAddress(t *testing.T) {
	s := testService(t)
	task := VideoTask{ID: "cut", RequestID: "cut", Status: "unknown", CreatedAt: Now(), UpdatedAt: Now(),
		Error: `提交后连接断开或超时，没有拿到任务号：Post "http://127.0.0.1:57882/vid/v1/videos": EOF`}
	if e := s.store.Put("video_task", task.ID, task); e != nil {
		t.Fatal(e)
	}
	st := clipState(t, s, "cut")
	if strings.Contains(st.Error, "127.0.0.1") || strings.Contains(st.Error, "/vid/v1") || !strings.Contains(st.Error, "没有拿到任务号") {
		t.Fatalf("reason: %q", st.Error)
	}
}
