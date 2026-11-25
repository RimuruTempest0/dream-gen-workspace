package core

// Several attempts of one request (after review): the request stands at all of
// its attempts together, and a clip that exists is never paid for twice.

import (
	"strings"
	"testing"
	"time"
)

// taskOf puts a task of a request in the store (as an attempt in a given status).
func taskOf(t *testing.T, s *Service, c Canvas, request string, attempt int, status string, edit func(*VideoTask)) VideoTask {
	t.Helper()
	id := request
	if attempt > 0 {
		id = NewID()
	}
	v := VideoTask{ID: id, RequestID: request, CanvasID: c.ID, CardID: "h1", Model: "h3-enhanced-fast", Resolution: "768p", Ratio: "9:16", Seconds: 5,
		Status: status, Attempt: attempt, RemoteID: "r-" + id, AcceptedAt: Now(), CreatedAt: Now(), UpdatedAt: Now(), EstimateYuan: 0.32}
	if edit != nil {
		edit(&v)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if e := s.store.Put("video_task", v.ID, v); e != nil {
		t.Fatal(e)
	}
	return v
}

func TestARequestStandsAtAllOfItsAttempts(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "attempts")
	lost := func(v *VideoTask) { v.Lost, v.Error = true, "no answer in time" }
	cases := []struct {
		name  string
		build func(r string) []VideoTask
		check func(ClipState, []VideoTask) string
	}{
		{"a resend that failed for free does not hide an attempt still asked about", func(r string) []VideoTask {
			return []VideoTask{taskOf(t, s, c, r, 0, "polling", lost), taskOf(t, s, c, r, 1, "failed", func(v *VideoTask) { v.Error = "refused"; v.AcceptedAt = "" })}
		}, func(st ClipState, _ []VideoTask) string {
			if st.State != "unknown" || !st.Watching || !strings.Contains(st.Error, "no answer") {
				return "want unknown and watching"
			}
			return ""
		}},
		{"a clip of the first attempt while a resend is under way", func(r string) []VideoTask {
			return []VideoTask{taskOf(t, s, c, r, 0, "succeeded", nil), taskOf(t, s, c, r, 1, "polling", nil)}
		}, func(st ClipState, ts []VideoTask) string {
			if st.State != "done" || !st.Watching || len(st.ClipIDs) != 1 || st.ClipIDs[0] != ts[0].ID {
				return "want done with one clip, still watching"
			}
			return ""
		}},
		{"two clips: all of them are given", func(r string) []VideoTask {
			return []VideoTask{taskOf(t, s, c, r, 1, "succeeded", nil), taskOf(t, s, c, r, 0, "succeeded", nil)}
		}, func(st ClipState, ts []VideoTask) string {
			if st.State != "done" || st.Watching || len(st.ClipIDs) != 2 || st.ClipID != ts[1].ID || st.ClipIDs[0] != ts[1].ID || st.ClipIDs[1] != ts[0].ID {
				return "want both clips, the earliest first"
			}
			return ""
		}},
		{"an earlier attempt that is downloading is the state of the request", func(r string) []VideoTask {
			return []VideoTask{taskOf(t, s, c, r, 0, "downloading", nil), taskOf(t, s, c, r, 1, "queued", nil)}
		}, func(st ClipState, _ []VideoTask) string {
			if st.State != "waiting" || st.Stage != "downloading" {
				return "want waiting, downloading"
			}
			return ""
		}},
		{"a finished video that could not be downloaded is that, not a failure", func(r string) []VideoTask {
			return []VideoTask{taskOf(t, s, c, r, 0, "download_failed", func(v *VideoTask) { v.Error = "cut" }), taskOf(t, s, c, r, 1, "failed", nil)}
		}, func(st ClipState, _ []VideoTask) string {
			if st.State != "failed" || st.Stage != "downloadFailed" {
				return "want a failed download"
			}
			return ""
		}},
		{"over: the newest attempt says it", func(r string) []VideoTask {
			return []VideoTask{taskOf(t, s, c, r, 0, "unknown", func(v *VideoTask) { v.RemoteID = ""; v.AcceptedAt = "" }), taskOf(t, s, c, r, 1, "failed", nil)}
		}, func(st ClipState, _ []VideoTask) string {
			if st.State != "failed" || st.Watching {
				return "want failed, nothing watched"
			}
			return ""
		}},
	}
	for i, tc := range cases {
		r := "req-" + string(rune('a'+i))
		ts := tc.build(r)
		states, e := s.CanvasClipStates([]string{r})
		if e != nil || len(states) != 1 {
			t.Fatal(tc.name, e)
		}
		if msg := tc.check(states[0], ts); msg != "" {
			t.Errorf("%s: %s: %+v", tc.name, msg, states[0])
		}
	}
}

// A task given up on that is found finished while its download is slow or fails:
// the resend that was waiting is cancelled in that very step, so the clip is not
// paid for twice.
func TestAFinishedTaskCancelsTheWaitingResendEvenIfItsDownloadFails(t *testing.T) {
	fastVideo(t)
	videoGiveUp = 50 * time.Millisecond
	videoResendWait = 500 * time.Millisecond
	s := testService(t)
	fake, server := newVideoFake(t)
	fake.processing = true
	fake.contentFails = 100
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	waitFor(t, "the resend is queued", func() bool { return clipState(t, s, requests[0]).Resends == 1 })
	fake.mu.Lock()
	fake.processing = false
	fake.mu.Unlock()
	st := waitClip(t, s, requests[0], "failed")
	if st.Stage != "downloadFailed" {
		t.Fatal(st)
	}
	time.Sleep(700 * time.Millisecond)
	if n := fake.postCount(); n != 1 {
		t.Fatal("the resend went out although the clip exists:", n)
	}
}

// Right before a resend the earlier attempts are looked at once more, for free:
// one that has finished means no resend; one that cannot be asked about means
// the resend waits.
func TestAResendLooksAtTheEarlierAttemptsFirst(t *testing.T) {
	fastVideo(t)
	videoGiveUp = 50 * time.Millisecond
	videoResendWait = 500 * time.Millisecond
	videoLostPollEvery = time.Hour // the given-up task is not asked about by its own timer
	s := testService(t)
	fake, server := newVideoFake(t)
	fake.processing = true
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	waitFor(t, "the resend is queued", func() bool { return clipState(t, s, requests[0]).Resends == 1 })
	// The first try finishes now; nobody has asked about it yet.
	fake.mu.Lock()
	fake.processing = false
	fake.mu.Unlock()
	st := waitClip(t, s, requests[0], "done")
	if st.ClipID != requests[0] {
		t.Fatal(st)
	}
	time.Sleep(700 * time.Millisecond)
	if n := fake.postCount(); n != 1 {
		t.Fatal("the resend went out although the first try had finished:", n)
	}
}

func TestAResendWaitsWhileTheEarlierAttemptCannotBeAskedAbout(t *testing.T) {
	fastVideo(t)
	videoGiveUp = 50 * time.Millisecond
	videoResendWait = 300 * time.Millisecond
	videoLostPollEvery = time.Hour
	videoCheckBackoffMax = 600 * time.Millisecond
	s := testService(t)
	fake, server := newVideoFake(t)
	fake.processing = true
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	waitFor(t, "the resend is queued", func() bool { return clipState(t, s, requests[0]).Resends == 1 })
	fake.mu.Lock()
	fake.pollCode = 503
	fake.mu.Unlock()
	time.Sleep(900 * time.Millisecond)
	if n := fake.postCount(); n != 1 {
		t.Fatal("the resend went out blind:", n)
	}
	// Asking works again, and the first try is still running: now the resend goes.
	fake.mu.Lock()
	fake.pollCode = 0
	fake.mu.Unlock()
	waitFor(t, "the resend is sent", func() bool { return fake.postCount() == 2 })
}

// The program stopped in the middle of a send: not resent by itself.
func TestUpdateWaitsForClipsNotSentYet(t *testing.T) {
	s := testService(t)
	conn := saveVideoService(t, s, "http://127.0.0.1:1/v1")
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	s.mu.Lock()
	s.upd.status.Stage, s.upd.staged = "ready", t.TempDir()
	s.mu.Unlock()
	e := s.StartUpdate()
	var busy updateBusy
	if e == nil || !strings.Contains(e.Error(), "视频片段") {
		t.Fatal("the update did not wait for the clip:", e)
	}
	_ = busy
}

func TestGivenUpTasksAreStillCountedAndAskedAboutSlowly(t *testing.T) {
	fastVideo(t)
	videoLostPollEvery = 300 * time.Millisecond
	s := testService(t)
	conn := saveVideoService(t, s, "http://127.0.0.1:1/v1")
	c, _ := clipCanvas(t, s, 1, conn)
	v := taskOf(t, s, c, "lost-one", 0, "polling", func(v *VideoTask) { v.Lost, v.ConnectionID = true, conn.ID })
	// The service cannot be deleted while a task of it is still asked about.
	if e := s.DeleteConnection(conn.ID); e == nil {
		t.Fatal("the service of a task still asked about was deleted")
	}
	// A failed check of a given-up task waits at least its own interval.
	s.videoCheckFailed(v.ID, "no network")
	var got VideoTask
	s.mu.Lock()
	s.store.Get("video_task", v.ID, &got)
	s.mu.Unlock()
	next, _ := time.Parse(time.RFC3339Nano, got.NextPollAt)
	if time.Until(next) < 250*time.Millisecond {
		t.Fatal("the next look comes too soon:", time.Until(next))
	}
}

func TestTheDayEndsWithItsOwnWords(t *testing.T) {
	fastVideo(t)
	videoGiveUp = time.Hour
	videoWatchMax = 80 * time.Millisecond
	s := testService(t)
	fake, server := newVideoFake(t)
	fake.processing = true
	conn := saveVideoService(t, s, server.URL+"/v1")
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	st := waitClip(t, s, requests[0], "unknown")
	if !strings.Contains(st.Error, "不再查询") || strings.Contains(st.Error, "分钟") || st.Resends != 0 {
		t.Fatal(st)
	}
}

func TestABackupMakesAQueuedClipAFreeFailure(t *testing.T) {
	s := testService(t)
	conn := saveVideoService(t, s, "http://127.0.0.1:1/v1")
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	s.mu.Lock()
	e := sanitizeBackup(s.store, "zh-CN")
	s.mu.Unlock()
	if e != nil {
		t.Fatal(e)
	}
	st := clipState(t, s, requests[0])
	if st.State != "failed" || !strings.Contains(st.Error, "没有扣费") {
		t.Fatal(st)
	}
}
