package core

// Money safety of the clip queue after review (0.9.2): what is and is not an
// unknown result, what is never sent again, and what is not sent at all.

import (
	"archive/zip"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A look at a request that fails (no network, a bad answer) says nothing about
// the request: it is asked about again later and never sent again; when the
// provider answers at last, the clip comes through.
func TestFailedChecksNeverMakeAResult(t *testing.T) {
	fastVideo(t)
	videoGiveUp = 40 * time.Millisecond
	s := testService(t)
	fake, server := newVideoFake(t)
	fake.pollCode = 503
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	waitFor(t, "failed checks are recorded", func() bool {
		st := clipState(t, s, requests[0])
		return st.State == "waiting" && st.Problem != ""
	})
	// Far past the time the program gives up on a result, and still nothing is resent.
	time.Sleep(300 * time.Millisecond)
	if st := clipState(t, s, requests[0]); st.State != "waiting" || st.Resends != 0 || !strings.Contains(st.Problem, "503") {
		t.Fatal(st)
	}
	if n := fake.postCount(); n != 1 {
		t.Fatal("sent again after failed checks:", n)
	}
	tasks, _ := s.listVideoTasks()
	if len(tasks) != 1 || tasks[0].CheckErrors < 2 {
		t.Fatal(tasks)
	}
	logs, _ := s.ListLogs("", "video", "", 0, 100)
	text := ""
	for _, l := range logs.Items {
		text += l.Message + "\n"
	}
	if !strings.Contains(text, "查询失败") || !strings.Contains(text, "不会重发") {
		t.Fatal(text)
	}
	// The network is back: the clip comes through, and the request was sent once.
	fake.mu.Lock()
	fake.pollCode = 0
	fake.mu.Unlock()
	waitClip(t, s, requests[0], "done")
	if n := fake.postCount(); n != 1 {
		t.Fatal(n)
	}
}

// After a day of checks that fail, the program stops asking, says the result is
// unknown, and still does not send it again.
func TestChecksThatFailForADayGiveUpWithoutAResend(t *testing.T) {
	fastVideo(t)
	videoWatchMax = 80 * time.Millisecond
	s := testService(t)
	fake, server := newVideoFake(t)
	fake.pollCode = 500
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	st := waitClip(t, s, requests[0], "unknown")
	if !strings.Contains(st.Error, "不会自动重发") || st.Resends != 0 {
		t.Fatal(st)
	}
	time.Sleep(150 * time.Millisecond)
	if n := fake.postCount(); n != 1 {
		t.Fatal(n)
	}
}

// The original task is still asked about after a resend (free): when it turns
// out finished, its clip is the clip of the request, and a resend not sent yet
// is not needed any more.
func TestAGivenUpTaskThatFinishesLaterIsKept(t *testing.T) {
	fastVideo(t)
	videoGiveUp = 50 * time.Millisecond
	videoResendWait = 600 * time.Millisecond
	s := testService(t)
	fake, server := newVideoFake(t)
	fake.processing = true
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	st := waitClip(t, s, requests[0], "waiting")
	waitFor(t, "the result counts as unknown and a resend is queued", func() bool {
		st = clipState(t, s, requests[0])
		return st.Resends == 1 && st.LastUnknown != ""
	})
	// The first task finishes before the resend is sent.
	fake.mu.Lock()
	fake.processing = false
	fake.mu.Unlock()
	st = waitClip(t, s, requests[0], "done")
	if st.ClipID != requests[0] {
		t.Fatal("the clip is not the one of the first attempt:", st)
	}
	time.Sleep(700 * time.Millisecond)
	if n := fake.postCount(); n != 1 {
		t.Fatal("the resend was sent although the clip was there:", n)
	}
	tasks, _ := s.videoTasksOf([]string{requests[0]})
	failed := 0
	for _, x := range tasks[requests[0]] {
		if x.Status == "failed" && strings.Contains(x.Error, "不需要") {
			failed++
		}
	}
	if failed != 1 {
		t.Fatal(tasks)
	}
	// Counted once: the ledger has the one accepted request.
	ledger, _ := os.ReadFile(filepath.Join(s.Root(), "videos", "video-ledger.jsonl"))
	if strings.Count(string(ledger), `"accepted":true`) != 1 {
		t.Fatal(string(ledger))
	}
}

// A resend waits, and a request that never left (no network) is no unknown result.
func TestResendsWaitAndANetworkThatIsDownIsNoUnknownResult(t *testing.T) {
	fastVideo(t)
	videoResendWait = 300 * time.Millisecond
	s := testService(t)
	fake, server := newVideoFake(t)
	fake.mode = func(n int) string {
		if n == 0 {
			return "drop"
		}
		return ""
	}
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	waitClip(t, s, requests[0], "done")
	fake.mu.Lock()
	gap := fake.times[1].Sub(fake.times[0])
	fake.mu.Unlock()
	if gap < 280*time.Millisecond {
		t.Fatal("the resend came after only", gap)
	}
	// Nothing is listening: the connection is refused. Nothing was sent, so nothing
	// was charged, and nothing is sent again by itself.
	dead := httptest.NewServer(nil)
	address := dead.URL
	dead.Close()
	s2 := testService(t)
	conn2 := saveVideoService(t, s2, address+"/v1")
	s2.Start(nil)
	c2, requests2 := clipCanvas(t, s2, 1, conn2)
	confirmAndGenerate(t, s2, c2, []string{"h1"}, requests2)
	st := waitClip(t, s2, requests2[0], "failed")
	if !strings.Contains(st.Error, "请求没有发出") || !strings.Contains(st.Error, "没有扣费") || st.Resends != 0 {
		t.Fatal(st)
	}
	time.Sleep(200 * time.Millisecond)
	tasks, _ := s2.listVideoTasks()
	if len(tasks) != 1 {
		t.Fatal("sent again:", len(tasks))
	}
	ledger, _ := os.ReadFile(filepath.Join(s2.Root(), "videos", "video-ledger.jsonl"))
	if !strings.Contains(string(ledger), `"accepted":false`) {
		t.Fatal("the unsent request is not in the ledger:", string(ledger))
	}
}

func TestNotSentRecognisesFailuresBeforeAnythingLeft(t *testing.T) {
	dead := httptest.NewServer(nil)
	address := dead.URL
	dead.Close()
	s := testService(t)
	_, _, err := s.videoRequest(t.Context(), "POST", address+"/videos", "k", []byte("{}"))
	if !notSent(err) {
		t.Fatal("a refused connection is not 'not sent':", err)
	}
	if notSent(nil) {
		t.Fatal("no error")
	}
	if notSent(errTest("EOF")) || notSent(errTest("context deadline exceeded")) {
		t.Fatal("a dropped or slow connection may have been received")
	}
	if !notSent(errTest("net/http: TLS handshake timeout")) {
		t.Fatal("a handshake that did not finish sent nothing")
	}
}

type errTest string

func (e errTest) Error() string { return string(e) }

// A 2xx answer that carries an error and no task id is a refusal. A gateway
// answer says the request may have been received. Neither is sent again.
func TestRefusalsInTheBodyAndFromGateways(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	fake.mode = func(n int) string { return []string{"errbody", "gateway", "refuse"}[n] }
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 3, conn)
	confirmAndGenerate(t, s, c, []string{"h1", "h2", "h3"}, requests)
	byText := map[string]ClipState{}
	for _, r := range requests {
		st := waitClip(t, s, r, "failed")
		if st.Resends != 0 {
			t.Fatal(st)
		}
		for _, k := range []string{"quota exceeded", "gateway timeout", "bad prompt"} {
			if strings.Contains(st.Error, k) {
				byText[k] = st
			}
		}
	}
	if len(byText) != 3 {
		t.Fatal(byText)
	}
	if e := byText["gateway timeout"].Error; !strings.Contains(e, "有可能已经被接收并扣费") || !strings.Contains(e, "后台") || strings.Contains(e, "不扣费") {
		t.Fatal(e)
	}
	if e := byText["bad prompt"].Error; !strings.Contains(e, "这类拒绝不扣费") {
		t.Fatal(e)
	}
	if e := byText["quota exceeded"].Error; !strings.Contains(e, "不扣费") {
		t.Fatal(e)
	}
	time.Sleep(150 * time.Millisecond)
	if n := fake.postCount(); n != 3 {
		t.Fatal(n)
	}
}

// A request whose shot no longer holds it is not sent, and not sent again.
func TestARequestNoLongerOnItsShotIsNotSent(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	c, requests := clipCanvas(t, s, 2, conn)
	confirmAndGenerate(t, s, c, []string{"h1", "h2"}, requests)
	// Before the queue starts: the first request is forgotten on its card, the second shot is deleted.
	c, _ = s.GetCanvas(c.ID)
	cards := []CanvasCard{}
	for _, card := range c.Cards {
		switch card.ID {
		case "h1":
			card.ClipRequests = nil
		case "h2":
			continue
		}
		cards = append(cards, card)
	}
	c.Cards = cards
	c.Links = c.Links[:1]
	if _, e := s.SaveCanvas(c); e != nil {
		t.Fatal(e)
	}
	s.Start(nil)
	for _, r := range requests {
		st := waitClip(t, s, r, "failed")
		if !strings.Contains(st.Error, "不在了") || !strings.Contains(st.Error, "没有扣费") {
			t.Fatal(st)
		}
	}
	time.Sleep(100 * time.Millisecond)
	if fake.postCount() != 0 {
		t.Fatal("something was sent")
	}
}

// An unknown result of a request whose shot is gone is not resent; one whose
// resend is waiting is not sent when the shot goes meanwhile.
func TestAResendOfAVanishedShotIsNotSent(t *testing.T) {
	fastVideo(t)
	videoResendWait = 500 * time.Millisecond
	s := testService(t)
	fake, server := newVideoFake(t)
	fake.mode = func(int) string { return "drop" }
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	waitFor(t, "the first send", func() bool { return fake.postCount() == 1 })
	waitFor(t, "the resend is queued", func() bool {
		return clipState(t, s, requests[0]).Resends == 1
	})
	c, _ = s.GetCanvas(c.ID)
	for i := range c.Cards {
		if c.Cards[i].ID == "h1" {
			c.Cards[i].ClipRequests = nil
		}
	}
	if _, e := s.SaveCanvas(c); e != nil {
		t.Fatal(e)
	}
	st := waitClip(t, s, requests[0], "failed")
	if !strings.Contains(st.Error, "不在了") {
		t.Fatal(st)
	}
	time.Sleep(700 * time.Millisecond)
	if n := fake.postCount(); n != 1 {
		t.Fatal("the resend of a vanished shot was sent:", n)
	}
}

// Closing: requests not sent yet or being sent count as running (the question is
// asked); a request that was only queued when the program stopped is not sent
// when it starts again (it fails, free); one that was accepted is asked about.
func TestClosingAndRestartingWithRequestsNotSent(t *testing.T) {
	root := filepath.Join(t.TempDir(), "数据")
	s, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	conn := saveVideoService(t, s, "http://127.0.0.1:1/v1")
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	if d, _ := s.Dashboard(); d.Active != 1 {
		t.Fatal("the queued clip is not counted as running:", d.Active)
	}
	s.Dispose()
	s2, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(s2.Dispose)
	st := clipState(t, s2, requests[0])
	if st.State != "failed" || !strings.Contains(st.Error, "没有发出请求") {
		t.Fatal(st)
	}
	if d, _ := s2.Dashboard(); d.Active != 0 {
		t.Fatal(d.Active)
	}
}

// The ledger also has the requests that were sent and not clearly accepted.
func TestLedgerHasUnacceptedRequests(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	fake.mode = func(n int) string {
		if n == 0 {
			return "noid"
		}
		return ""
	}
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	waitClip(t, s, requests[0], "done")
	ledger, _ := os.ReadFile(filepath.Join(s.Root(), "videos", "video-ledger.jsonl"))
	lines := strings.Split(strings.TrimSpace(string(ledger)), "\n")
	if len(lines) != 2 || !strings.Contains(lines[0], `"accepted":false`) || !strings.Contains(lines[0], "no task id") || !strings.Contains(lines[1], `"accepted":true`) {
		t.Fatal(string(ledger))
	}
}

// A backup stores the videos (no deflating) and carries only the clips a card
// holds; the rest stay in the live folder.
func TestBackupStoresHeldClipsOnly(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	_, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 2, conn)
	confirmAndGenerate(t, s, c, []string{"h1", "h2"}, requests)
	st1 := waitClip(t, s, requests[0], "done")
	st2 := waitClip(t, s, requests[1], "done")
	// The page took clip 1 onto its shot; shot 2 still holds its request; and a clip nobody holds.
	c, _ = s.GetCanvas(c.ID)
	for i := range c.Cards {
		if c.Cards[i].ID == "h1" {
			c.Cards[i].Clips, c.Cards[i].ClipRequests = []string{st1.ClipID}, nil
		}
	}
	if _, e := s.SaveCanvas(c); e != nil {
		t.Fatal(e)
	}
	orphan := VideoTask{ID: "orphan", RequestID: "orphan", CanvasID: c.ID, CardID: "h1", Status: "succeeded", File: clipFile("orphan"), CreatedAt: Now(), UpdatedAt: Now()}
	s.mu.Lock()
	s.store.Put("video_task", orphan.ID, orphan)
	s.mu.Unlock()
	os.WriteFile(filepath.Join(s.Root(), "videos", "orphan.mp4"), []byte("xxxxxxxx"), 0o600)
	backup := filepath.Join(t.TempDir(), "b.zip")
	if e := s.CreateBackup(backup); e != nil {
		t.Fatal(e)
	}
	z, e := zip.OpenReader(backup)
	if e != nil {
		t.Fatal(e)
	}
	defer z.Close()
	got := map[string]uint16{}
	for _, f := range z.File {
		if strings.HasSuffix(f.Name, ".mp4") {
			got[f.Name] = f.Method
		}
	}
	if len(got) != 2 || got["videos/"+st1.ClipID+".mp4"] != zip.Store || got["videos/"+st2.ClipID+".mp4"] != zip.Store {
		t.Fatal(got)
	}
	// The live folder keeps everything.
	if _, e = os.Stat(filepath.Join(s.Root(), "videos", "orphan.mp4")); e != nil {
		t.Fatal(e)
	}
}

func TestPlanTokenFollowsThePrice(t *testing.T) {
	line := CanvasVideoLine{ConnectionID: "c", Model: "m", Resolution: "768p", Voice: "female", PerSecond: 0.064, Priced: true}
	other := line
	other.PerSecond = 0.07
	jobs := []clipJob{{shot: CanvasCard{ID: "h1"}, seconds: 5, prompt: "p", refs: []string{"a"}}}
	if planToken(line, "9:16", jobs) == planToken(other, "9:16", jobs) {
		t.Fatal("the token does not change with the price")
	}
	if planToken(line, "9:16", jobs) != planToken(line, "9:16", jobs) {
		t.Fatal("the token is not stable")
	}
}
