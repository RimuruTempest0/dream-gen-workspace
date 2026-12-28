package core

import (
	"testing"
	"time"
)

// The 画布 item of the left rail asks for CanvasProgress: one round of canvas
// work (出图, 片段, 成片) at a time, from the first canvas task while nothing else
// ran to the moment none of the three is under way.

// startRound is what the canvas calls do when they queue work: it marks where
// the round begins, so work that finishes before the first look still counts.
func startRound(s *Service) {
	s.mu.Lock()
	s.noteCanvasWorkLocked()
	s.mu.Unlock()
}

// nextStamp waits until the stored clock has moved on, so that what is stamped
// after it is later than what was stamped before. (Windows' clock stands still for
// up to a millisecond or more: a round begun in the same instant as the last
// finished image would count that image as its own.)
func nextStamp() {
	for at := Now(); Now() == at; {
		time.Sleep(time.Millisecond)
	}
}

func seedImage(t *testing.T, s *Service, id, status string, canvas bool) {
	t.Helper()
	putSeededImage(t, s, id, status, canvas, Now())
}

// seedImageAt is seedImage queued at a given time (the row the queue reads by its
// creation time is made so too).
func seedImageAt(t *testing.T, s *Service, id, status string, canvas bool, created string) {
	t.Helper()
	putSeededImage(t, s, id, status, canvas, created)
	if _, e := s.store.db.Exec(`UPDATE objects SET created=? WHERE kind='task' AND id=?`, created, id); e != nil {
		t.Fatal(e)
	}
}

func putSeededImage(t *testing.T, s *Service, id, status string, canvas bool, created string) {
	t.Helper()
	task := Task{ID: id, Status: status, CreatedAt: created, UpdatedAt: Now(), AssetIDs: []string{}}
	if canvas {
		task.Origin = originCanvas
	}
	if e := s.store.Put("task", id, task); e != nil {
		t.Fatal(e)
	}
}

func seedClip(t *testing.T, s *Service, id, status string) {
	t.Helper()
	if e := s.store.Put("video_task", id, VideoTask{ID: id, RequestID: id, Status: status, CreatedAt: Now(), UpdatedAt: Now()}); e != nil {
		t.Fatal(e)
	}
}

func seedFilm(t *testing.T, s *Service, id, status string) {
	t.Helper()
	if e := s.store.Put("film", id, Film{ID: id, Status: status, CreatedAt: Now(), UpdatedAt: Now()}); e != nil {
		t.Fatal(e)
	}
}

func progress(t *testing.T, s *Service) CanvasProgress {
	t.Helper()
	p, e := s.CanvasProgress()
	if e != nil {
		t.Fatal(e)
	}
	return p
}

func TestCanvasProgressIsIdleWithoutCanvasWork(t *testing.T) {
	s := testService(t)
	if p := progress(t, s); p.State != "idle" {
		t.Fatal(p)
	}
	// An image that does not come from the canvas is not the canvas's.
	seedImage(t, s, "pro-1", "running", false)
	seedImage(t, s, "pro-2", "queued", false)
	if p := progress(t, s); p.State != "idle" || p.Images.Total != 0 {
		t.Fatal("images of other pages counted:", p)
	}
}

func TestCanvasProgressCountsEachClassOfARound(t *testing.T) {
	s := testService(t)
	startRound(s)
	seedImage(t, s, "i1", "succeeded", true)
	seedImage(t, s, "i2", "failed", true)
	seedImage(t, s, "i3", "canceled", true)
	seedImage(t, s, "i4", "running", true)
	seedImage(t, s, "i5", "queued", true)
	seedImage(t, s, "i6", "blocked", true)
	seedClip(t, s, "c1", "succeeded")
	seedClip(t, s, "c2", "polling")
	seedFilm(t, s, "f1", "running")
	s.film.setProgress("f1", filmProgress{Fraction: 0.45, Stage: "x"})
	p := progress(t, s)
	if p.State != "running" || p.Round == "" {
		t.Fatal(p)
	}
	// A paused image (blocked) waits for the customer's 重试 or 忽略: it does not
	// keep the round open, so it counts as finished.
	if p.Images != (ProgressCount{Done: 4, Total: 6}) || p.Clips != (ProgressCount{Done: 1, Total: 2}) {
		t.Fatal(p)
	}
	if p.Films.Done != 0 || p.Films.Total != 1 || p.Films.Fraction != 0.45 {
		t.Fatal(p.Films)
	}
	// An image of another page does not change it.
	seedImage(t, s, "pro-1", "queued", false)
	if q := progress(t, s); q.Images != p.Images || q.Round != p.Round {
		t.Fatal("another page's image counted:", q)
	}
}

func TestCanvasProgressTreatsUnknownAndLostAsFinished(t *testing.T) {
	s := testService(t)
	startRound(s)
	seedImage(t, s, "i1", "unknown", true)
	seedImage(t, s, "i2", "running", true)
	seedClip(t, s, "c1", "failed")
	seedClip(t, s, "c2", "download_failed")
	seedClip(t, s, "c3", "unknown")
	lost := VideoTask{ID: "c4", RequestID: "c4", Status: "polling", Lost: true, CreatedAt: Now(), UpdatedAt: Now()}
	s.store.Put("video_task", "c4", lost)
	seedClip(t, s, "c5", "queued")
	p := progress(t, s)
	if p.Images != (ProgressCount{Done: 1, Total: 2}) || p.Clips != (ProgressCount{Done: 4, Total: 5}) {
		t.Fatal(p)
	}
}

func TestCanvasProgressCountsAClipRequestOnceWhateverItsAttempts(t *testing.T) {
	s := testService(t)
	startRound(s)
	s.store.Put("video_task", "a0", VideoTask{ID: "a0", RequestID: "r1", Status: "failed", Attempt: 0, ResentAs: "a1", CreatedAt: Now(), UpdatedAt: Now()})
	s.store.Put("video_task", "a1", VideoTask{ID: "a1", RequestID: "r1", Status: "polling", Attempt: 1, ResendOf: "a0", CreatedAt: Now(), UpdatedAt: Now()})
	seedClip(t, s, "r2", "succeeded")
	p := progress(t, s)
	if p.Clips != (ProgressCount{Done: 1, Total: 2}) {
		t.Fatal(p.Clips)
	}
}

func TestCanvasProgressDoesNotCountAnImageThatWasSentAgain(t *testing.T) {
	s := testService(t)
	startRound(s)
	s.store.Put("task", "old", Task{ID: "old", Origin: originCanvas, Status: "unknown", AutoRetriedAs: "new", CreatedAt: Now(), UpdatedAt: Now()})
	seedImage(t, s, "new", "running", true)
	if p := progress(t, s); p.Images != (ProgressCount{Done: 0, Total: 1}) {
		t.Fatal(p.Images)
	}
}

func TestCanvasProgressAveragesTheFilmsInTheMaking(t *testing.T) {
	s := testService(t)
	startRound(s)
	seedFilm(t, s, "f1", "running")
	s.film.setProgress("f1", filmProgress{Fraction: 0.5})
	seedFilm(t, s, "f2", "queued")
	seedFilm(t, s, "f3", "succeeded")
	seedFilm(t, s, "f4", "failed")
	p := progress(t, s)
	// (0.5 + 0 + 1 + 1) / 4
	if p.Films.Total != 4 || p.Films.Done != 2 || p.Films.Fraction != 0.625 {
		t.Fatal(p.Films)
	}
}

func TestCanvasProgressRoundEndsWithATickThenGoesIdleAndRestartsFromZero(t *testing.T) {
	s := testService(t)
	now := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	s.progressClock = func() time.Time { return now }
	startRound(s)
	seedImage(t, s, "i1", "running", true)
	seedImage(t, s, "i2", "running", true)
	first := progress(t, s)
	if first.State != "running" || first.Images.Total != 2 {
		t.Fatal(first)
	}
	// Both finish (one of them failed): the round is over, the tick shows.
	seedImage(t, s, "i1", "succeeded", true)
	seedImage(t, s, "i2", "failed", true)
	done := progress(t, s)
	if done.State != "done" || done.Round != first.Round || done.Images != (ProgressCount{Done: 2, Total: 2}) {
		t.Fatal(done)
	}
	if again := progress(t, s); again.State != "done" || again.Round != first.Round {
		t.Fatal("the tick went at once:", again)
	}
	// Later nothing shows, and the finished images are not counted again.
	now = now.Add(canvasProgressTail + time.Second)
	if idle := progress(t, s); idle.State != "idle" || idle.Images.Total != 0 {
		t.Fatal(idle)
	}
	// The next round counts from zero: the old images are not in it.
	nextStamp()
	startRound(s)
	seedImage(t, s, "i3", "running", true)
	next := progress(t, s)
	if next.State != "running" || next.Round == first.Round || next.Images != (ProgressCount{Done: 0, Total: 1}) {
		t.Fatal(next)
	}
}

// A paused image (blocked) is not sent and waits for the customer, however long:
// the round ends when the images that are being made are done.
func TestCanvasProgressRoundEndsWhileAnImageIsPaused(t *testing.T) {
	s := testService(t)
	startRound(s)
	seedImage(t, s, "i1", "running", true)
	seedImage(t, s, "i2", "blocked", true)
	if p := progress(t, s); p.State != "running" || p.Images != (ProgressCount{Done: 1, Total: 2}) {
		t.Fatal(p)
	}
	seedImage(t, s, "i1", "succeeded", true)
	if p := progress(t, s); p.State != "done" || p.Images != (ProgressCount{Done: 2, Total: 2}) {
		t.Fatal("the paused image kept the ring from finishing:", p)
	}
}

// After a restart the images that were paused are still in the store: with
// nothing else under way they are no round at all, and the ring does not show a
// tick again and again.
func TestCanvasProgressPausedImagesFromBeforeARestartAreNoRound(t *testing.T) {
	s := testService(t)
	seedImage(t, s, "i1", "blocked", true)
	for i := 0; i < 3; i++ {
		if p := progress(t, s); p.State != "idle" {
			t.Fatal("poll", i, p)
		}
	}
}

func TestCanvasProgressNewWorkAfterATickStartsANewRound(t *testing.T) {
	s := testService(t)
	startRound(s)
	seedImage(t, s, "i1", "succeeded", true)
	if p := progress(t, s); p.State != "done" || p.Images != (ProgressCount{Done: 1, Total: 1}) {
		t.Fatal("work that finished before the first look:", p)
	}
	nextStamp()
	startRound(s)
	seedImage(t, s, "i2", "queued", true)
	p := progress(t, s)
	if p.State != "running" || p.Images != (ProgressCount{Done: 0, Total: 1}) {
		t.Fatal(p)
	}
}

func TestCanvasProgressWithoutAMarkStartsAtTheFirstUnfinishedTask(t *testing.T) {
	s := testService(t)
	earlier := time.Now().UTC().Add(-time.Hour)
	seedImageAt(t, s, "old", "succeeded", true, earlier.Format(storedTime))
	seedImageAt(t, s, "i1", "running", true, earlier.Add(time.Second).Format(storedTime))
	if p := progress(t, s); p.State != "running" || p.Images != (ProgressCount{Done: 0, Total: 1}) {
		t.Fatal(p)
	}
}

func TestShotImagesAreMarkedAsFromTheCanvas(t *testing.T) {
	s := testService(t)
	_, server := newImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	c, _, _ := shotCanvas(t, s, "r-prog")
	c.ImageConnectionID = conn.ID
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	// The queue is not started: the two images stay queued.
	got, e := s.GenerateShotImages(c.ID, []ShotImageRequest{{CardID: "h1", RequestID: "r-prog"}})
	if e != nil || len(got) != 1 || got[0].Error != "" {
		t.Fatal(got, e)
	}
	tasks, _ := listTasksWhere(s.store, `json_extract(body,'$.projectID')=?`, c.ProjectID)
	if len(tasks) != 2 || tasks[0].Origin != originCanvas || tasks[1].Origin != originCanvas {
		t.Fatal("origin of the images:", tasks)
	}
	if p := progress(t, s); p.State != "running" || p.Images != (ProgressCount{Done: 0, Total: 2}) {
		t.Fatal(p)
	}
	// The same call from the workbench is not the canvas's.
	other := request(conn)
	if _, e = s.Submit(other); e != nil {
		t.Fatal(e)
	}
	if p := progress(t, s); p.Images.Total != 2 {
		t.Fatal("a workbench image counted:", p)
	}
}

// The images of 生成图片 are the canvas's too: they join the 出图 count of the ring.
func TestGeneratedCanvasImagesJoinTheProgressRing(t *testing.T) {
	s := testService(t)
	_, server := newImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	c := newCanvas(t, s, "生成进度")
	c.ImageConnectionID, c.ImageModel = conn.ID, "test-image"
	c.Generations = []CanvasGeneration{generation("g-prog", "a red bicycle", 3, "1:1")}
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	if p := progress(t, s); p.State != "idle" {
		t.Fatal(p)
	}
	// The queue is not started: the three images stay queued.
	if e = s.GenerateCanvasImage(c.ID, "g-prog"); e != nil {
		t.Fatal(e)
	}
	if p := progress(t, s); p.State != "running" || p.Images != (ProgressCount{Done: 0, Total: 3}) {
		t.Fatal("generated images are not in the ring:", p)
	}
}

func TestCanvasProgressCountsAClipBeingPreparedAsUnderWay(t *testing.T) {
	s := testService(t)
	startRound(s)
	seedClip(t, s, "c1", "preparing")
	seedClip(t, s, "c2", "failed")
	p := progress(t, s)
	if p.State != "running" || p.Clips != (ProgressCount{Done: 1, Total: 2}) {
		t.Fatal("a clip whose prompt is being prepared is not unfinished:", p)
	}
	// Once its prompt could not be had it is over like any failed clip.
	seedClip(t, s, "c1", "failed")
	if p = progress(t, s); p.State != "done" || p.Clips != (ProgressCount{Done: 2, Total: 2}) {
		t.Fatal(p)
	}
}

// ---- the numbers of one script (0.9.13) ----------------------------------------------

// seedScriptImage is a canvas image of one script's shot (script "" is an image of
// 生成图片, which no script owns).
func seedScriptImage(t *testing.T, s *Service, id, status, script string) {
	t.Helper()
	task := Task{ID: id, Status: status, Origin: originCanvas, ScriptID: script, CreatedAt: Now(), UpdatedAt: Now(), AssetIDs: []string{}}
	if e := s.store.Put("task", id, task); e != nil {
		t.Fatal(e)
	}
}

// seedShotClip is a clip request of a shot of the canvas.
func seedShotClip(t *testing.T, s *Service, c Canvas, id, shot, status string) {
	t.Helper()
	v := VideoTask{ID: id, RequestID: id, CanvasID: c.ID, CardID: shot, Status: status, CreatedAt: Now(), UpdatedAt: Now()}
	if e := s.store.Put("video_task", id, v); e != nil {
		t.Fatal(e)
	}
}

func twoScriptCanvas(t *testing.T, s *Service) Canvas {
	t.Helper()
	c := newCanvas(t, s, "两篇文字稿")
	c.Cards = []CanvasCard{scriptCard("s1", "一"), shotCard("h1", "s1", 1), scriptCard("s2", "二"), shotCard("h2", "s2", 1)}
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	return c
}

// The ring counts the whole round; a script's card counts only its own work, by
// the same rule (same round, same done and total).
func TestCanvasProgressCountsEachScriptOnItsOwn(t *testing.T) {
	s := testService(t)
	c := twoScriptCanvas(t, s)
	startRound(s)
	seedScriptImage(t, s, "i1", "succeeded", "s1")
	seedScriptImage(t, s, "i2", "running", "s1")
	seedScriptImage(t, s, "i3", "running", "s2")
	seedScriptImage(t, s, "i4", "failed", "s2")
	seedScriptImage(t, s, "i5", "queued", "s2")
	seedScriptImage(t, s, "g1", "running", "") // 生成图片
	seedShotClip(t, s, c, "c1", "h1", "succeeded")
	seedShotClip(t, s, c, "c2", "h2", "polling")
	seedShotClip(t, s, c, "c3", "h2", "polling")
	p := progress(t, s)
	if p.Images != (ProgressCount{Done: 2, Total: 6}) || p.Clips != (ProgressCount{Done: 1, Total: 3}) {
		t.Fatal("the ring:", p)
	}
	one, two := p.Scripts["s1"], p.Scripts["s2"]
	if one.Images != (ProgressCount{Done: 1, Total: 2}) || one.Clips != (ProgressCount{Done: 1, Total: 1}) {
		t.Fatal("script 1:", one)
	}
	if two.Images != (ProgressCount{Done: 1, Total: 3}) || two.Clips != (ProgressCount{Done: 0, Total: 2}) {
		t.Fatal("script 2:", two)
	}
}

// When only one script is working, its numbers are the ring's.
func TestCanvasProgressOfTheOnlyScriptAtWorkIsTheRing(t *testing.T) {
	s := testService(t)
	c := twoScriptCanvas(t, s)
	startRound(s)
	seedScriptImage(t, s, "i1", "succeeded", "s1")
	seedScriptImage(t, s, "i2", "running", "s1")
	seedShotClip(t, s, c, "c1", "h1", "queued")
	p := progress(t, s)
	one := p.Scripts["s1"]
	if one.Images != p.Images || one.Clips != p.Clips {
		t.Fatal("the card and the ring differ:", one, p)
	}
	if _, ok := p.Scripts["s2"]; ok {
		t.Fatal("a script with no work in the round:", p.Scripts)
	}
	// An image sent again stands in the place of the one it replaces, here too.
	s.store.Put("task", "old", Task{ID: "old", Origin: originCanvas, ScriptID: "s1", Status: "unknown", AutoRetriedAs: "i2", CreatedAt: Now(), UpdatedAt: Now()})
	if q := progress(t, s); q.Scripts["s1"].Images != q.Images {
		t.Fatal(q)
	}
	// The tick of a round that has ended keeps the numbers of the scripts.
	seedScriptImage(t, s, "i2", "succeeded", "s1")
	seedShotClip(t, s, c, "c1", "h1", "succeeded")
	done := progress(t, s)
	if done.State != "done" || done.Scripts["s1"].Images != (ProgressCount{Done: 2, Total: 2}) || done.Scripts["s1"].Clips != (ProgressCount{Done: 1, Total: 1}) {
		t.Fatal(done)
	}
}

// The images of a shot carry the script they were drawn for, so a script's count
// does not depend on the shot still holding the request.
func TestShotImagesCarryTheirScript(t *testing.T) {
	s := testService(t)
	_, server := newImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	c, _, _ := shotCanvas(t, s, "r-script")
	c.ImageConnectionID = conn.ID
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	got, e := s.GenerateShotImages(c.ID, []ShotImageRequest{{CardID: "h1", RequestID: "r-script"}})
	if e != nil || len(got) != 1 || got[0].Error != "" {
		t.Fatal(got, e)
	}
	if p := progress(t, s); p.Scripts["s1"].Images != (ProgressCount{Done: 0, Total: 2}) {
		t.Fatal(p.Scripts)
	}
}
