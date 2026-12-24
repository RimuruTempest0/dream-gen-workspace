package core

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// cardRequestSent is one request as the fake image service received it.
type cardRequestSent struct {
	path   string
	fields map[string]string
	files  [][]byte // the reference pictures, in the order of the parts
	names  []string // the names of the file fields, in order
}

type cardImageFake struct {
	mu   sync.Mutex
	sent []cardRequestSent
}

func (f *cardImageFake) got() []cardRequestSent {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.sent)
}

func newCardImageFake(t *testing.T) (*cardImageFake, *httptest.Server) {
	f := &cardImageFake{}
	drawn := base64.StdEncoding.EncodeToString(tinyPNG())
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/models") {
			io.WriteString(w, `{"data":[{"id":"test-image"}]}`)
			return
		}
		sent := cardRequestSent{path: r.URL.Path, fields: map[string]string{}}
		if strings.HasSuffix(r.URL.Path, "/edits") {
			reader, e := r.MultipartReader()
			if e != nil {
				t.Error(e)
				return
			}
			for {
				part, e := reader.NextPart()
				if e != nil {
					break
				}
				data, _ := io.ReadAll(part)
				if part.FileName() != "" {
					sent.files = append(sent.files, data)
					sent.names = append(sent.names, part.FormName())
				} else {
					sent.fields[part.FormName()] = string(data)
				}
			}
		} else {
			var body map[string]any
			if e := json.NewDecoder(r.Body).Decode(&body); e != nil {
				t.Error(e)
			}
			for k, v := range body {
				b, _ := json.Marshal(v)
				sent.fields[k] = strings.Trim(string(b), `"`)
				if s, ok := v.(string); ok {
					sent.fields[k] = s
				}
			}
		}
		f.mu.Lock()
		f.sent = append(f.sent, sent)
		f.mu.Unlock()
		json.NewEncoder(w).Encode(map[string]any{"data": []Output{{Base64: drawn}}})
	}))
	t.Cleanup(server.Close)
	return f, server
}

// cardCanvas saves a canvas with the given cards and links, the fake's image
// line in its 出图设置.
func cardCanvas(t *testing.T, s *Service, conn Connection, cards []CanvasCard, links []CanvasLink) Canvas {
	t.Helper()
	c := newCanvas(t, s, "出图卡片")
	c.ImageConnectionID, c.ImageModel, c.Ratio = conn.ID, "test-image", "9:16"
	c.Cards, c.Links = cards, links
	saved, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	return saved
}

func allTasks(t *testing.T, s *Service) []Task {
	t.Helper()
	tasks, e := List[Task](s.store, "task")
	if e != nil {
		t.Fatal(e)
	}
	return tasks
}

func imageStateOf(t *testing.T, s *Service, request string) ShotImageState {
	t.Helper()
	states, e := s.CanvasImageStates([]string{request})
	if e != nil || len(states) != 1 {
		t.Fatal(states, e)
	}
	return states[0]
}

func TestCardImageSendsTextAndPicturesInLinkOrder(t *testing.T) {
	s := testService(t)
	fake, server := newCardImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	s.Start(nil)
	second := importPNG(t, s, "b.png", gradientPNG(40, 20, 255))
	first := importPNG(t, s, "a.png", gradientPNG(20, 40, 255))
	request := NewID()
	card := genCard("g1", cardImageGen)
	card.Prompt, card.Count, card.Ratio, card.Requests = "a cat like @1", 2, "3:2", []string{request}
	c := cardCanvas(t, s, conn, []CanvasCard{
		card,
		imageCard("i2", second.ID), imageCard("i1", first.ID),
		scriptCard("t1", "first words"), scriptCard("t2", "second words"),
	}, []CanvasLink{
		inputLink("t1", "g1"), inputLink("i1", "g1"),
		inputLink("i2", "g1"), inputLink("t2", "g1"),
	})

	plan, e := s.PlanCardImage(c.ID, "g1")
	if e != nil {
		t.Fatal(e)
	}
	if plan.Blocked != "" || !plan.Line.Ready || plan.Line.ConnectionID != conn.ID || plan.Line.ConnectionName != conn.Name ||
		plan.Line.Model != "test-image" || plan.Size != "1536x1024" || plan.Images != 2 || plan.Estimate.Images != 2 {
		t.Fatal(plan)
	}
	refs := []CardImageRef{{CardID: "i1", AssetID: first.ID}, {CardID: "i2", AssetID: second.ID}}
	if !reflect.DeepEqual(plan.References, refs) || !slices.Equal(plan.Texts, []string{"t1", "t2"}) {
		t.Fatal(plan.References, plan.Texts)
	}
	if len(fake.got()) != 0 || len(allTasks(t, s)) != 0 {
		t.Fatal("planning asked the service or queued something")
	}

	if e = s.GenerateCardImage(c.ID, "g1", request); e != nil {
		t.Fatal(e)
	}
	var state ShotImageState
	waitFor(t, "two pictures", func() bool {
		state = imageStateOf(t, s, request)
		return state.State == "done"
	})
	if len(state.AssetIDs) != 2 || state.Failed != 0 || state.Unknown != 0 || state.Undownloaded != 0 {
		t.Fatal(state)
	}
	sent := fake.got()
	if len(sent) != 2 {
		t.Fatal("one request a picture:", len(sent))
	}
	wantPrompt := "a cat like @1\n\n" + s.msg("canvas.gen.sentRef", "n", 1) + "\nfirst words\n\n" + s.msg("canvas.gen.sentRef", "n", 2) + "\nsecond words"
	a, _ := readOwned(s.store.Root, first.Path)
	b, _ := readOwned(s.store.Root, second.Path)
	for _, r := range sent {
		if r.path != "/v1/images/edits" || !reflect.DeepEqual(r.fields, map[string]string{"model": "test-image", "prompt": wantPrompt, "n": "1", "size": "1536x1024"}) {
			t.Fatalf("%s %#v", r.path, r.fields)
		}
		if !slices.Equal(r.names, []string{"image[]", "image[]"}) || !bytes.Equal(r.files[0], a) || !bytes.Equal(r.files[1], b) {
			t.Fatal("the pictures, in the order of the links:", r.names)
		}
	}
	for _, task := range allTasks(t, s) {
		if task.Origin != originCanvas || task.ProjectID != c.ProjectID || task.Quality != "auto" {
			t.Fatal(task)
		}
	}

	// Sent again: nothing more, also when the card says something else by then.
	c.Cards[0].Prompt = "a dog"
	c, e = s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	if e = s.GenerateCardImage(c.ID, "g1", request); e != nil {
		t.Fatal(e)
	}
	if n := len(allTasks(t, s)); n != 2 {
		t.Fatal("a repeat queued more:", n)
	}
}

func TestCardImageWithoutPicturesSendsAPlainRequest(t *testing.T) {
	s := testService(t)
	fake, server := newCardImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	s.Start(nil)
	request := NewID()
	card := genCard("g1", cardImageGen)
	card.Prompt, card.Requests = "  一只白猫  ", []string{request}
	c := cardCanvas(t, s, conn, []CanvasCard{card}, nil)
	plan, e := s.PlanCardImage(c.ID, "g1")
	// No ratio of its own: the canvas's; no count: one.
	if e != nil || plan.Blocked != "" || plan.Size != "1024x1792" || plan.Images != 1 || len(plan.References) != 0 || plan.Texts == nil {
		t.Fatal(plan, e)
	}
	if e = s.GenerateCardImage(c.ID, "g1", request); e != nil {
		t.Fatal(e)
	}
	waitFor(t, "a picture", func() bool { return imageStateOf(t, s, request).State == "done" })
	sent := fake.got()
	if len(sent) != 1 || sent[0].path != "/v1/images/generations" ||
		!reflect.DeepEqual(sent[0].fields, map[string]string{"model": "test-image", "prompt": "一只白猫", "n": "1", "size": "1024x1792"}) {
		t.Fatalf("%#v", sent)
	}
}

func TestCardImageSendsTheShownPictureOfALinkedCard(t *testing.T) {
	s := testService(t)
	fake, server := newCardImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	s.Start(nil)
	old := importPNG(t, s, "old.png", gradientPNG(30, 10, 255))
	newest := importPNG(t, s, "new.png", gradientPNG(10, 30, 255))
	for _, tc := range []struct {
		chosen string
		want   Asset
	}{{old.ID, old}, {"", newest}} {
		request := NewID()
		from := genCard("a", cardImageGen)
		from.Candidates, from.Chosen = []string{old.ID, newest.ID}, tc.chosen
		card := genCard("b", cardImageGen)
		card.Prompt, card.Requests = "again", []string{request}
		c := cardCanvas(t, s, conn, []CanvasCard{from, card}, []CanvasLink{inputLink("a", "b")})
		if e := s.GenerateCardImage(c.ID, "b", request); e != nil {
			t.Fatal(e)
		}
		waitFor(t, "a picture", func() bool { return imageStateOf(t, s, request).State == "done" })
		sent := fake.got()
		want, _ := readOwned(s.store.Root, tc.want.Path)
		last := sent[len(sent)-1]
		if !slices.Equal(last.names, []string{"image"}) || !bytes.Equal(last.files[0], want) {
			t.Fatal("chosen", tc.chosen, last.names)
		}
	}
}

func TestCardImageRefusals(t *testing.T) {
	s := testService(t)
	fake, server := newCardImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	picture := importPNG(t, s, "a.png", tinyPNG())
	gone := importPNG(t, s, "gone.png", gradientPNG(12, 12, 255))
	if e := s.store.Delete("asset", gone.ID); e != nil {
		t.Fatal(e)
	}

	// refused: the plan says why, and the request is refused in the same words
	// with nothing queued.
	refused := func(name, want string, card CanvasCard, cards []CanvasCard, links []CanvasLink, line Connection) {
		t.Helper()
		request := NewID()
		card.Requests = []string{request}
		c := cardCanvas(t, s, line, append([]CanvasCard{card}, cards...), links)
		plan, e := s.PlanCardImage(c.ID, card.ID)
		if e != nil || plan.Blocked != want {
			t.Fatalf("%s: plan %q %v, want %q", name, plan.Blocked, e, want)
		}
		if e = s.GenerateCardImage(c.ID, card.ID, request); e == nil || e.Error() != want {
			t.Fatalf("%s: send %v, want %q", name, e, want)
		}
		if len(allTasks(t, s)) != 0 || imageStateOf(t, s, request).State != "unsent" {
			t.Fatal(name, "queued something")
		}
	}
	plain := genCard("g1", cardImageGen)
	plain.Prompt = "一只猫"
	empty := genCard("g1", cardImageGen)
	empty.Prompt = "  \n "

	refused("no words", s.msg("genImage.err.empty"), empty, nil, nil, conn)
	refused("an empty 文字稿 alone", s.msg("genImage.err.empty"), empty,
		[]CanvasCard{scriptCard("t", " ")}, []CanvasLink{inputLink("t", "g1")}, conn)
	refused("an empty 文字稿 beside a prompt", s.msg("genImage.err.emptyRef"), plain,
		[]CanvasCard{scriptCard("t", "")}, []CanvasLink{inputLink("t", "g1")}, conn)
	refused("a card with no picture yet", s.msg("genImage.err.emptyRef"), plain,
		[]CanvasCard{genCard("a", cardImageGen)}, []CanvasLink{inputLink("a", "g1")}, conn)
	refused("a picture that is gone", s.msg("genImage.err.refGone", "n", 2), plain,
		[]CanvasCard{imageCard("i1", picture.ID), imageCard("i2", gone.ID)},
		[]CanvasLink{inputLink("i1", "g1"), inputLink("i2", "g1")}, conn)
	long := []CanvasCard{}
	links := []CanvasLink{}
	for _, id := range []string{"t1", "t2", "t3"} {
		long = append(long, scriptCard(id, strings.Repeat("长", maxScriptRunes)))
		links = append(links, inputLink(id, "g1"))
	}
	wordy := plain
	wordy.Prompt = strings.Repeat("长", 2000)
	refused("more than the queue takes", s.msg("genImage.err.tooLong"), wordy, long, links, conn)

	s.mu.Lock()
	s.lic.mode = "trial"
	s.mu.Unlock()
	refused("a trial outside the main line", s.text(trialLinesOnly), plain, nil, nil, conn)
	s.mu.Lock()
	s.lic = licenseState{mode: "invalid", message: missingCustomerFile}
	blocked := s.licenseBlockMessageLocked()
	s.mu.Unlock()
	refused("no licence", blocked, plain, nil, nil, conn)
	s.mu.Lock()
	s.lic = licenseState{}
	s.mu.Unlock()
	if e := s.DeleteConnection(conn.ID); e != nil {
		t.Fatal(e)
	}
	refused("no image model", s.msg("canvas.images.noLine"), plain, nil, nil, Connection{})
	if len(fake.got()) != 0 {
		t.Fatal("a refused request reached the service")
	}
}

func TestCardImageNeedsTheSavedCardAndItsRequest(t *testing.T) {
	s := testService(t)
	_, server := newCardImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	card := genCard("g1", cardImageGen)
	card.Prompt, card.Requests = "猫", []string{"r1"}
	other := genCard("g2", cardImageGen)
	other.Prompt, other.Requests = "狗", []string{"r2"}
	video := genCard("v1", cardVideoGen)
	c := cardCanvas(t, s, conn, []CanvasCard{card, other, video}, nil)
	for name, call := range map[string]func(cardID, request string) error{
		"send":    func(card, r string) error { return s.GenerateCardImage(c.ID, card, r) },
		"release": func(card, r string) error { return s.ReleaseCardImage(c.ID, card, r) },
		"recover": func(card, r string) error { return s.RecoverCardImage(c.ID, card, r) },
	} {
		for _, bad := range [][2]string{{"g1", "r-not-on-it"}, {"g1", "r2"}, {"g1", ""}} {
			if e := call(bad[0], bad[1]); e == nil || e.Error() != s.msg("canvas.generate.notRecorded") {
				t.Fatal(name, bad, e)
			}
		}
		for _, id := range []string{"v1", "nothing"} {
			if e := call(id, "r1"); e == nil || e.Error() != s.msg("genImage.err.gone") {
				t.Fatal(name, id, e)
			}
		}
	}
	if _, e := s.PlanCardImage(c.ID, "v1"); e == nil {
		t.Fatal("a 视频卡片 was planned as pictures")
	}
	if len(allTasks(t, s)) != 0 {
		t.Fatal("something was queued")
	}
}

func TestReleaseCardImageStopsOnlyWhatIsNotSent(t *testing.T) {
	s := testService(t)
	_, server := newCardImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	card := genCard("g1", cardImageGen)
	card.Prompt, card.Count, card.Requests = "猫", 3, []string{"r1"}
	other := genCard("g2", cardImageGen)
	other.Prompt, other.Requests = "狗", []string{"r2"}
	// The service is not started: the images wait in the queue.
	c := cardCanvas(t, s, conn, []CanvasCard{card, other}, nil)
	for _, p := range [][2]string{{"g1", "r1"}, {"g2", "r2"}} {
		if e := s.GenerateCardImage(c.ID, p[0], p[1]); e != nil {
			t.Fatal(e)
		}
	}
	// One of the first request's is paused, one already sent.
	tasks := []Task{}
	for _, task := range allTasks(t, s) {
		if task.Prompt == "猫" {
			tasks = append(tasks, task)
		}
	}
	tasks[0].Status, tasks[0].Error = "blocked", "paused"
	tasks[1].Status = "running"
	for _, task := range tasks[:2] {
		if e := s.store.Put("task", task.ID, task); e != nil {
			t.Fatal(e)
		}
	}
	if e := s.ReleaseCardImage(c.ID, "g1", "r1"); e != nil {
		t.Fatal(e)
	}
	status := map[string][]string{}
	for _, task := range allTasks(t, s) {
		status[task.Prompt] = append(status[task.Prompt], task.Status)
	}
	slices.Sort(status["猫"])
	if !slices.Equal(status["猫"], []string{"canceled", "canceled", "running"}) || !slices.Equal(status["狗"], []string{"queued"}) {
		t.Fatal(status)
	}
	// Nothing left to stop is no error.
	if e := s.ReleaseCardImage(c.ID, "g1", "r1"); e != nil {
		t.Fatal(e)
	}
}

func TestCardImageStatesTellUnknownAndUndownloadedApart(t *testing.T) {
	s := testService(t)
	_, server := newCardImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	card := genCard("g1", cardImageGen)
	card.Prompt, card.Count, card.Requests = "猫", 4, []string{"r1"}
	c := cardCanvas(t, s, conn, []CanvasCard{card}, nil)
	if e := s.GenerateCardImage(c.ID, "g1", "r1"); e != nil {
		t.Fatal(e)
	}
	tasks := allTasks(t, s)
	set := func(i int, status, words string, results []Output) {
		tasks[i].Status, tasks[i].Error, tasks[i].Results = status, words, results
		if e := s.store.Put("task", tasks[i].ID, tasks[i]); e != nil {
			t.Fatal(e)
		}
	}
	link := []Output{{URL: "http://127.0.0.1:9/x.png"}}
	set(0, "failed", "refused", nil)
	set(1, "unknown", "no answer", nil)
	set(2, "download_failed", "no download", link)
	set(3, "download_failed", "nothing to download", nil)
	st := imageStateOf(t, s, "r1")
	if st.State != "failed" || st.Failed != 4 || st.Unknown != 1 || st.Undownloaded != 1 {
		t.Fatal(st)
	}

	// Recovering fetches what was made; the others stay as they are.
	if e := s.RecoverCardImage(c.ID, "g1", "r1"); e != nil {
		t.Fatal(e)
	}
	after := map[string]string{}
	for _, task := range allTasks(t, s) {
		after[task.ID] = task.Status
	}
	for i, want := range []string{"failed", "unknown", "downloading", "download_failed"} {
		if after[tasks[i].ID] != want {
			t.Fatal(i, after[tasks[i].ID], want)
		}
	}
	// One that is being fetched is left alone.
	if e := s.RecoverCardImage(c.ID, "g1", "r1"); e != nil {
		t.Fatal(e)
	}
	if st = imageStateOf(t, s, "r1"); st.State != "waiting" {
		t.Fatal(st)
	}
}

// cardChainFake answers each POST with the next of answers: "drop" closes the
// connection without a reply, "hold" answers only when the request is given up,
// anything else is a refusal with that HTTP status (200 draws a picture).
func cardChainFake(t *testing.T, answers ...string) (*httptest.Server, <-chan struct{}) {
	var mu sync.Mutex
	arrived := make(chan struct{}, 8)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		mu.Lock()
		how := "200"
		if len(answers) > 0 {
			how, answers = answers[0], answers[1:]
		}
		mu.Unlock()
		arrived <- struct{}{}
		switch how {
		case "drop":
			panic(http.ErrAbortHandler)
		case "hold":
			select {
			case <-r.Context().Done():
			case <-time.After(10 * time.Second):
			}
		case "200":
			json.NewEncoder(w).Encode(map[string]any{"data": []Output{{Base64: base64.StdEncoding.EncodeToString(tinyPNG())}}})
		case "402":
			w.WriteHeader(402)
			io.WriteString(w, `{"error":{"message":"insufficient balance"}}`)
		case "401":
			w.WriteHeader(401)
			io.WriteString(w, `{"error":{"message":"bad key"}}`)
		default:
			w.WriteHeader(400)
			io.WriteString(w, `{"error":{"message":"QA refused this picture, see https://upstream.example.com/v1/why"}}`)
		}
	}))
	t.Cleanup(server.Close)
	return server, arrived
}

// oneCardRequest queues one picture of an 出图卡片 (the queue is not running).
func oneCardRequest(t *testing.T, s *Service, server *httptest.Server) Canvas {
	t.Helper()
	conn := saveConnection(t, s, server.URL+"/v1")
	card := genCard("g1", cardImageGen)
	card.Prompt, card.Requests = "猫", []string{"r1"}
	c := cardCanvas(t, s, conn, []CanvasCard{card}, nil)
	if e := s.GenerateCardImage(c.ID, "g1", "r1"); e != nil {
		t.Fatal(e)
	}
	return c
}

func noAddress(t *testing.T, server *httptest.Server, words string) {
	t.Helper()
	port := server.URL[strings.LastIndex(server.URL, ":")+1:]
	for _, part := range []string{"://", "127.0.0.1", port, "example.com", "10.1.2.3"} {
		if strings.Contains(words, part) {
			t.Fatalf("an address in what the card says (%q): %s", part, words)
		}
	}
}

// The program's own resend of an unknown image fails for a definite reason: the
// first one reached the service all the same, so it may have been charged.
func TestCardImageUnknownStaysUnknownWhenItsResendFails(t *testing.T) {
	for _, tc := range []struct{ second, resend string }{
		{"gone", "other"}, {"402", "balance"}, {"401", "auth"}, {"400", "other"},
	} {
		t.Run(tc.second, func(t *testing.T) {
			s := testService(t)
			server, _ := cardChainFake(t, "drop", tc.second)
			oneCardRequest(t, s, server)
			s.stepNext()
			if st := imageStateOf(t, s, "r1"); st.State != "waiting" {
				t.Fatal("the resend is queued:", st)
			}
			if tc.second == "gone" {
				server.Close()
			}
			s.stepNext()
			st := imageStateOf(t, s, "r1")
			if st.State != "failed" || st.Failed != 1 || st.Unknown != 1 || st.Resend != tc.resend || st.Reason == "" {
				t.Fatalf("%#v", st)
			}
			noAddress(t, server, st.Reason)
		})
	}
}

func TestCardImageNeverConnectedLeavesNoAddress(t *testing.T) {
	s := testService(t)
	server, _ := cardChainFake(t)
	oneCardRequest(t, s, server)
	server.Close()
	s.stepNext()
	st := imageStateOf(t, s, "r1")
	if st.State != "failed" || st.Unknown != 0 || st.Resend != "" || st.Reason != s.msg("genImage.reason.notConnected") {
		t.Fatalf("%#v", st)
	}
	noAddress(t, server, st.Reason)
}

// The service's words of refusal stay; an address it quotes does not.
func TestCardImageReasonKeepsTheRefusalWithoutAddresses(t *testing.T) {
	s := testService(t)
	server, _ := cardChainFake(t, "400")
	oneCardRequest(t, s, server)
	s.stepNext()
	st := imageStateOf(t, s, "r1")
	if st.State != "failed" || st.Unknown != 0 || st.Resend != "" || !strings.Contains(st.Reason, "QA refused this picture") {
		t.Fatalf("%#v", st)
	}
	noAddress(t, server, st.Reason)
}

// 生成记录 can cancel a picture that is being made: it was sent already.
func TestCardImageCanceledInFlightMayBeCharged(t *testing.T) {
	s := testService(t)
	server, arrived := cardChainFake(t, "hold")
	oneCardRequest(t, s, server)
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.stepNext()
	}()
	<-arrived
	if e := s.CancelTask(allTasks(t, s)[0].ID); e != nil {
		t.Fatal(e)
	}
	<-done
	st := imageStateOf(t, s, "r1")
	if allTasks(t, s)[0].Status != "canceled" || st.State != "failed" || st.Unknown != 1 || st.Resend != "" {
		t.Fatalf("%#v", st)
	}
}

// The chain of attempts, and what is held back: stored as the queue leaves them.
func TestCardImageStatesOfResendChainsAndPauses(t *testing.T) {
	s := testService(t)
	server, _ := cardChainFake(t)
	oneCardRequest(t, s, server)
	first := allTasks(t, s)[0]
	put := func(task Task) {
		t.Helper()
		if e := s.store.Put("task", task.ID, task); e != nil {
			t.Fatal(e)
		}
	}
	second, third := first, first
	second.ID, second.AutoRetryOf = NewID(), first.ID
	third.ID, third.PolicyRetryOf = NewID(), second.ID
	first.Status, first.AutoRetriedAs = "unknown", second.ID
	second.Status, second.PolicyRetriedAs = "failed", third.ID
	words := `图片模型暂时不可用（Get "https://relay.example.com:8443/v1/models": dial tcp 10.1.2.3:8443: i/o timeout）`
	state := func(status string) ShotImageState {
		t.Helper()
		third.Status, third.Error = status, words
		put(first)
		put(second)
		put(third)
		return imageStateOf(t, s, "r1")
	}

	// Held back: unsent itself, but the first attempt may have been charged.
	st := state("blocked")
	if st.State != "waiting" || st.Paused == "" || st.Unknown != 1 || st.Failed != 0 || !strings.Contains(st.Reason, "图片模型暂时不可用") {
		t.Fatalf("%#v", st)
	}
	noAddress(t, server, st.Reason)
	// Released (canceled unsent), two links away from the unknown one.
	if st = state("canceled"); st.State != "failed" || st.Unknown != 1 {
		t.Fatalf("%#v", st)
	}
	// It came after all: done, and nothing to warn about.
	third.AssetIDs = []string{"a1"}
	if st = state("succeeded"); st.State != "done" || st.Unknown != 0 || st.Reason != "" {
		t.Fatalf("%#v", st)
	}
	// Made and not saved: both to be said.
	third.AssetIDs, third.Results = []string{}, []Output{{URL: "https://files.example.com/x.png?token=1"}}
	st = state("download_failed")
	if st.State != "failed" || st.Unknown != 1 || st.Undownloaded != 1 || st.Reason != s.msg("genImage.reason.download") {
		t.Fatalf("%#v", st)
	}

	// An image never sent and held back says only that.
	first.Status, first.AutoRetriedAs, first.Error = "blocked", "", words
	put(first)
	for _, id := range []string{second.ID, third.ID} {
		if e := s.store.Delete("task", id); e != nil {
			t.Fatal(e)
		}
	}
	if st = imageStateOf(t, s, "r1"); st.Unknown != 0 || st.Paused == "" {
		t.Fatalf("%#v", st)
	}
	noAddress(t, server, st.Reason)
}

// A request id written twice (not by the page): no card stops or sends another's.
func TestCardImageRefusesARequestIDThatIsNotOnlyItsOwn(t *testing.T) {
	s := testService(t)
	_, server := newCardImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	card := genCard("g1", cardImageGen)
	card.Prompt, card.Requests = "猫", []string{"r1", "r2"}
	twin := genCard("g2", cardImageGen)
	twin.Prompt, twin.Requests = "狗", []string{"r1"}
	c := newCanvas(t, s, "出图卡片")
	c.ImageConnectionID, c.ImageModel, c.Ratio = conn.ID, "test-image", "9:16"
	c.Cards = []CanvasCard{card, twin}
	c.Generations = []CanvasGeneration{{ID: "r2", Prompt: "海", Count: 1, Ratio: "1:1", Slots: []CanvasSlot{{W: 100, H: 100}}}}
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	// Both ids are queued, as the other owners would have done.
	for _, id := range []string{"r1", "r2"} {
		if _, e = s.submit(GenerateInput{RequestID: id, ConnectionID: conn.ID, Model: "test-image", Prompts: []string{"狗"}, Count: 1, ProjectID: c.ProjectID, Size: "auto", Quality: "auto"}); e != nil {
			t.Fatal(e)
		}
	}
	want := s.msg("canvas.generate.notRecorded")
	for _, p := range [][2]string{{"g1", "r1"}, {"g2", "r1"}, {"g1", "r2"}} {
		for name, call := range map[string]func(string, string, string) error{
			"send": s.GenerateCardImage, "release": s.ReleaseCardImage, "recover": s.RecoverCardImage,
		} {
			if e := call(c.ID, p[0], p[1]); e == nil || e.Error() != want {
				t.Fatal(name, p, e)
			}
		}
	}
	for _, task := range allTasks(t, s) {
		if task.Status != "queued" {
			t.Fatal("another's picture was stopped:", task.Status)
		}
	}
}
