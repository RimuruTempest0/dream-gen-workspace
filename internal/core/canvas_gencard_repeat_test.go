package core

import (
	"slices"
	"testing"
)

// A plan says repeat only when the card's newest request was made of exactly the
// same (0.9.22). Nothing is started in the image and video tests: the requests
// stay queued.

// changeCanvas saves the canvas with its cards and links changed.
func changeCanvas(t *testing.T, s *Service, id string, f func(c *Canvas)) Canvas {
	t.Helper()
	c, e := s.GetCanvas(id)
	if e != nil {
		t.Fatal(e)
	}
	f(&c)
	saved, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	return saved
}

// cardAt is the card with this id, to be changed in place.
func cardAt(c *Canvas, id string) *CanvasCard {
	return &c.Cards[slices.IndexFunc(c.Cards, func(card CanvasCard) bool { return card.ID == id })]
}

// swapLinks changes the order of two links: the order of what they bring.
func swapLinks(c *Canvas, i, j int) { c.Links[i], c.Links[j] = c.Links[j], c.Links[i] }

// repeats checks that each change makes the plan a new request, and that taking
// it back makes it the same one again.
func repeats(t *testing.T, s *Service, canvasID string, plan func() bool, changes map[string]func(c *Canvas)) {
	t.Helper()
	before, e := s.GetCanvas(canvasID)
	if e != nil {
		t.Fatal(e)
	}
	cards, links := slices.Clone(before.Cards), slices.Clone(before.Links)
	for name, f := range changes {
		changeCanvas(t, s, canvasID, f)
		if plan() {
			t.Error("repeat after a change of", name)
		}
		changeCanvas(t, s, canvasID, func(c *Canvas) {
			c.Cards, c.Links = slices.Clone(cards), slices.Clone(links)
			c.Ratio, c.ImageModel, c.VideoConnectionID = before.Ratio, before.ImageModel, before.VideoConnectionID
		})
		if !plan() {
			t.Error("no repeat after taking back the change of", name)
		}
	}
}

func TestCardImagePlanSaysRepeat(t *testing.T) {
	s := testService(t)
	_, server := newCardImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	red := importPNG(t, s, "a.png", gradientPNG(20, 40, 255))
	blue := importPNG(t, s, "b.png", gradientPNG(40, 20, 255))
	card := genCard("g1", cardImageGen)
	card.Prompt, card.Requests = "a cat", []string{"req-1", "req-2"}
	c := cardCanvas(t, s, conn, []CanvasCard{
		card, imageCard("i1", red.ID), imageCard("i2", blue.ID), scriptCard("t1", "words"),
	}, []CanvasLink{inputLink("i1", "g1"), inputLink("i2", "g1"), inputLink("t1", "g1")})
	plan := func() bool {
		t.Helper()
		p, e := s.PlanCardImage(c.ID, "g1")
		if e != nil || p.Blocked != "" {
			t.Fatal(p.Blocked, e)
		}
		return p.Repeat
	}
	if plan() {
		t.Fatal("a repeat before any request")
	}
	if e := s.GenerateCardImage(c.ID, "g1", "req-1"); e != nil {
		t.Fatal(e)
	}
	if !plan() {
		t.Fatal("the same card, queued, is no repeat")
	}
	repeats(t, s, c.ID, plan, map[string]func(c *Canvas){
		"the prompt":  func(c *Canvas) { cardAt(c, "g1").Prompt = "a dog" },
		"the words":   func(c *Canvas) { cardAt(c, "t1").Text = "other words" },
		"a picture":   func(c *Canvas) { c.Links = c.Links[1:] },
		"their order": func(c *Canvas) { swapLinks(c, 0, 1) },
		"the count":   func(c *Canvas) { cardAt(c, "g1").Count = 2 },
		"the ratio":   func(c *Canvas) { cardAt(c, "g1").Ratio = "3:4" },
		"the model":   func(c *Canvas) { c.ImageModel = "other-image" },
	})

	// Whatever became of the request: it was made.
	for _, status := range []string{"succeeded", "failed", "unknown", "blocked"} {
		for _, task := range allTasks(t, s) {
			task.Status = status
			if e := s.store.Put("task", task.ID, task); e != nil {
				t.Fatal(e)
			}
		}
		if !plan() {
			t.Error("no repeat of a request that is", status)
		}
	}
	// Cancelled by the person while its request was in flight: it went out. (Either
	// mark of that is enough.)
	for _, sent := range []GenerationDiagnostic{{StartedAt: Now()}, {UpstreamJobID: "job-1"}} {
		for _, task := range allTasks(t, s) {
			task.Status, task.Diagnostic = "canceled", sent
			if e := s.store.Put("task", task.ID, task); e != nil {
				t.Fatal(e)
			}
		}
		if !plan() {
			t.Error("no repeat of a request cancelled after it was sent", sent)
		}
	}
	// An attempt the program made on its own is the same request.
	resent := Task{ID: "resent", AutoRetryOf: "x", CanvasID: c.ID, CardID: "g1", Status: "queued", CreatedAt: Now(), UpdatedAt: Now()}
	if e := s.store.Put("task", resent.ID, resent); e != nil {
		t.Fatal(e)
	}
	if !plan() {
		t.Fatal("a resend took the request's place")
	}
	// Stopped before anything was sent: that one was not made.
	changeCanvas(t, s, c.ID, func(c *Canvas) { cardAt(c, "g1").Prompt = "a bird" })
	if e := s.GenerateCardImage(c.ID, "g1", "req-2"); e != nil {
		t.Fatal(e)
	}
	if !plan() {
		t.Fatal("the newest request")
	}
	if e := s.ReleaseCardImage(c.ID, "g1", "req-2"); e != nil {
		t.Fatal(e)
	}
	if plan() {
		t.Fatal("a repeat of a request that was never sent")
	}
	// A request of an earlier version, newer than the rest, has no token.
	old := Task{ID: "old", CanvasID: c.ID, CardID: "g1", Status: "succeeded", CreatedAt: Now(), UpdatedAt: Now()}
	if e := s.store.Put("task", old.ID, old); e != nil {
		t.Fatal(e)
	}
	if plan() {
		t.Fatal("a repeat of a record without a token")
	}
}

func TestCardClipPlanSaysRepeat(t *testing.T) {
	s := testService(t)
	_, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	other, e := s.SaveConnection(ConnectionInput{Kind: "video", Name: "另一个视频服务", BaseURL: server.URL + "/v1", Key: "video-key-456"})
	if e != nil {
		t.Fatal(e)
	}
	c := genClipCanvas(t, s, conn)
	plan := func() bool {
		t.Helper()
		p, e := s.PlanCardClip(c.ID, "v")
		if e != nil || p.Blocked != "" {
			t.Fatal(p.Blocked, e)
		}
		return p.Repeat
	}
	if plan() {
		t.Fatal("a repeat before any request")
	}
	p, e := s.PlanCardClip(c.ID, "v")
	if e != nil {
		t.Fatal(e)
	}
	if e = s.GenerateCardClip(c.ID, "v", "gen-req-1", p.Token); e != nil {
		t.Fatal(e)
	}
	if !plan() {
		t.Fatal("the same card, queued, is no repeat")
	}
	repeats(t, s, c.ID, plan, map[string]func(c *Canvas){
		"the prompt":  func(c *Canvas) { cardAt(c, "v").Prompt = "镜头从 @2 推到 @1" },
		"the words":   func(c *Canvas) { cardAt(c, "t").Text = "傍晚的海边。" },
		"a picture":   func(c *Canvas) { c.Links = c.Links[1:] },
		"their order": func(c *Canvas) { swapLinks(c, 0, 2) },
		"the seconds": func(c *Canvas) { cardAt(c, "v").Seconds = 9 },
		"the ratio":   func(c *Canvas) { cardAt(c, "v").Ratio = "9:16" },
		"the line":    func(c *Canvas) { c.VideoConnectionID = other.ID },
	})
	for _, status := range []string{"succeeded", "failed", "unknown"} {
		s.updateVideo("gen-req-1", func(task *VideoTask) bool { task.Status = status; return true })
		if !plan() {
			t.Error("no repeat of a request that is", status)
		}
	}
	put := func(task VideoTask) {
		t.Helper()
		task.CanvasID, task.CardID, task.CreatedAt, task.UpdatedAt = c.ID, "v", Now(), Now()
		if e := s.store.Put("video_task", task.ID, task); e != nil {
			t.Fatal(e)
		}
	}
	put(VideoTask{ID: "resent", RequestID: "gen-req-1", ResendOf: "gen-req-1", Status: "failed"})
	if !plan() {
		t.Fatal("a resend took the request's place")
	}
	put(VideoTask{ID: "old", RequestID: "old", Status: "succeeded"})
	if plan() {
		t.Fatal("a repeat of a record without a token")
	}
}

func TestCardAudioPlanSaysRepeat(t *testing.T) {
	fake := readingFake(t)
	s, _, canvasID := assistService(t, fake.URL)
	card := audioCardOf("a", "开场白", "req-1")
	putCards(t, s, canvasID, []CanvasLink{inputLink("t1", "a"), inputLink("t2", "a")},
		card, scriptCardOf("t1", "海边的早晨。"), scriptCardOf("t2", "Then noon."))
	plan := func() bool {
		t.Helper()
		p := planAudio(t, s, canvasID, "a")
		if p.Blocked != "" {
			t.Fatal(p.Blocked)
		}
		return p.Repeat
	}
	if plan() {
		t.Fatal("a repeat before any request")
	}
	if state := read(t, s, canvasID, "req-1"); state.State != "done" {
		t.Fatalf("%+v", state)
	}
	if !plan() {
		t.Fatal("the same card is no repeat")
	}
	repeats(t, s, canvasID, plan, map[string]func(c *Canvas){
		"the words":   func(c *Canvas) { cardAt(c, "a").Prompt = "结束语" },
		"a text":      func(c *Canvas) { c.Links = c.Links[1:] },
		"their order": func(c *Canvas) { swapLinks(c, 0, 1) },
		"the voice":   func(c *Canvas) { cardAt(c, "a").Voice = cardVoiceTide },
	})
	old := CardAudio{ID: "old", CanvasID: canvasID, CardID: "a", RequestID: "old", Status: audioDone, CreatedAt: Now()}
	if e := s.store.Put(audioKind, old.ID, old); e != nil {
		t.Fatal(e)
	}
	if plan() {
		t.Fatal("a repeat of a record without a token")
	}
}
