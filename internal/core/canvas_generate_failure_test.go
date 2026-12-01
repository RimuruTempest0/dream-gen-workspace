package core

// 生成图片 when it does not go well (0.9.8 ticket 03): a failure says why and a
// retry is a new request; what was recorded on the canvas is found again after
// the program was closed; no image model, a short quota and an expired licence are
// refused with the reason; and the images count in the progress ring either way.

import (
	"strings"
	"testing"
	"time"
)

// recordGeneration saves a canvas that has the requests written on it, as the page
// does before it sends them.
func recordGeneration(t *testing.T, s *Service, c Canvas, g ...CanvasGeneration) Canvas {
	t.Helper()
	c.Generations = append(c.Generations, g...)
	saved, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	return saved
}

func imageStates(t *testing.T, s *Service, id string) ShotImageState {
	t.Helper()
	states, e := s.CanvasImageStates([]string{id})
	if e != nil || len(states) != 1 {
		t.Fatal(states, e)
	}
	return states[0]
}

func TestFailedGenerationSaysWhyAndARetryIsANewRequest(t *testing.T) {
	s := testService(t)
	fake, server := newImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	s.Start(nil)
	c := newCanvas(t, s, "失败")
	c.ImageConnectionID, c.ImageModel = conn.ID, "test-image"
	fake.fail = "额度用完了"
	c = recordGeneration(t, s, c, generation("g-bad", "海边的清晨", 2, "1:1"))
	if e := s.GenerateCanvasImage(c.ID, "g-bad"); e != nil {
		t.Fatal(e)
	}
	waitFor(t, "the failure", func() bool { return imageStates(t, s, "g-bad").State == "failed" })
	bad := imageStates(t, s, "g-bad")
	if bad.Failed != 2 || len(bad.AssetIDs) != 0 || !strings.Contains(bad.Error, "额度用完了") || bad.Paused != "" {
		t.Fatal("a failed request says why:", bad)
	}
	// Retrying is a new request with the same words; the failed one stays as it was.
	fake.mu.Lock()
	fake.fail = ""
	fake.mu.Unlock()
	c = recordGeneration(t, s, c, generation("g-again", "海边的清晨", 2, "1:1"))
	if e := s.GenerateCanvasImage(c.ID, "g-again"); e != nil {
		t.Fatal(e)
	}
	waitFor(t, "the retry", func() bool {
		st := imageStates(t, s, "g-again")
		return st.State == "done" && len(st.AssetIDs) == 2
	})
	if st := imageStates(t, s, "g-bad"); st.State != "failed" || st.Failed != 2 {
		t.Fatal("the failed request changed:", st)
	}
}

func TestPartlyFailedGenerationKeepsTheReasonOfTheFailedImages(t *testing.T) {
	s := testService(t)
	_, server := newImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	c := newCanvas(t, s, "一半")
	c.ImageConnectionID, c.ImageModel = conn.ID, "test-image"
	c = recordGeneration(t, s, c, generation("g-half", "x", 2, "1:1"))
	if e := s.GenerateCanvasImage(c.ID, "g-half"); e != nil {
		t.Fatal(e)
	}
	tasks, _ := listTasksWhere(s.store, `json_extract(body,'$.projectID')=?`, c.ProjectID)
	if len(tasks) != 2 {
		t.Fatal(len(tasks))
	}
	tasks[0].Status, tasks[0].AssetIDs = "succeeded", []string{"asset-ok"}
	tasks[1].Status, tasks[1].Error = "failed", "内容审核没通过"
	for _, task := range tasks {
		if e := s.store.Put("task", task.ID, task); e != nil {
			t.Fatal(e)
		}
	}
	st := imageStates(t, s, "g-half")
	if st.State != "done" || st.Failed != 1 || st.Error != "内容审核没通过" || len(st.AssetIDs) != 1 {
		t.Fatal("the page can say how many did not come and why:", st)
	}
}

func TestCancelCanvasImageStopsTheImagesNotSentYet(t *testing.T) {
	s := testService(t)
	_, server := newImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	c := newCanvas(t, s, "停下")
	c.ImageConnectionID, c.ImageModel = conn.ID, "test-image"
	c = recordGeneration(t, s, c, generation("g-stop", "x", 3, "1:1"), generation("g-other", "y", 1, "1:1"))
	for _, id := range []string{"g-stop", "g-other"} {
		if e := s.GenerateCanvasImage(c.ID, id); e != nil {
			t.Fatal(e)
		}
	}
	// A request that is not on the canvas is not for this call to touch.
	if e := s.CancelCanvasImage(c.ID, "not-recorded"); e == nil {
		t.Fatal("cancelled a request that is not on the canvas")
	}
	if e := s.CancelCanvasImage(c.ID, "g-stop"); e != nil {
		t.Fatal(e)
	}
	if st := imageStates(t, s, "g-stop"); st.State != "failed" || st.Failed != 3 {
		t.Fatal("the unsent images are stopped:", st)
	}
	if st := imageStates(t, s, "g-other"); st.State != "waiting" {
		t.Fatal("another request was touched:", st)
	}
	// Asking again, or about a request that never got to the queue, is no error.
	if e := s.CancelCanvasImage(c.ID, "g-stop"); e != nil {
		t.Fatal(e)
	}
	c = recordGeneration(t, s, c, generation("g-unsent", "z", 1, "1:1"))
	if e := s.CancelCanvasImage(c.ID, "g-unsent"); e != nil {
		t.Fatal(e)
	}
}

// What the program finds again after it was closed: done images are there, an
// image that was waiting was paused at exit (never sent, so it costs nothing and
// the page can say so), and an image that was being sent has an unknown result.
func TestGenerationsAreFoundAgainAfterARestart(t *testing.T) {
	s := testService(t)
	_, server := newImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	s.Start(nil)
	c := newCanvas(t, s, "重启")
	c.ImageConnectionID, c.ImageModel = conn.ID, "test-image"
	c = recordGeneration(t, s, c, generation("g-done", "a", 2, "1:1"))
	if e := s.GenerateCanvasImage(c.ID, "g-done"); e != nil {
		t.Fatal(e)
	}
	waitFor(t, "the first request", func() bool { return imageStates(t, s, "g-done").State == "done" })
	done := imageStates(t, s, "g-done")
	// The next requests are only queued: the queue is stopped.
	s.mu.Lock()
	s.paused = true
	s.mu.Unlock()
	c = recordGeneration(t, s, c, generation("g-wait", "b", 2, "1:1"), generation("g-sent", "c", 1, "1:1"))
	for _, id := range []string{"g-wait", "g-sent"} {
		if e := s.GenerateCanvasImage(c.ID, id); e != nil {
			t.Fatal(e)
		}
	}
	if st := imageStates(t, s, "g-wait"); st.State != "waiting" || st.Paused != "" {
		t.Fatal("a queued image is waiting, not paused:", st)
	}
	all, _ := listTasksWhere(s.store, `json_extract(body,'$.projectID')=?`, c.ProjectID)
	sent := ""
	for _, task := range all {
		if task.Prompt == "c" {
			task.Status = "running"
			if e := s.store.Put("task", task.ID, task); e != nil {
				t.Fatal(e)
			}
			sent = task.ID
		}
	}
	if sent == "" {
		t.Fatal("the task of g-sent was not found")
	}
	root := s.Root()
	s.StopAllQueued()
	s.store.Close()
	again, e := NewService(root)
	if e != nil {
		t.Fatal(e)
	}
	defer again.Dispose()
	if st := imageStates(t, again, "g-done"); st.State != "done" || len(st.AssetIDs) != 2 || st.AssetIDs[0] != done.AssetIDs[0] {
		t.Fatal("finished images are found again:", st)
	}
	wait := imageStates(t, again, "g-wait")
	if wait.State != "waiting" || wait.Paused == "" || len(wait.AssetIDs) != 0 {
		t.Fatal("images paused when the program closed say so:", wait)
	}
	if st := imageStates(t, again, "g-sent"); st.State != "failed" || st.Error == "" {
		t.Fatal("an image that was being sent says its result is unknown:", st)
	}
	// The paused ones can be given up, so they are never sent by mistake later.
	if e = again.CancelCanvasImage(c.ID, "g-wait"); e != nil {
		t.Fatal(e)
	}
	if st := imageStates(t, again, "g-wait"); st.State != "failed" || st.Paused != "" {
		t.Fatal("given up:", st)
	}
}

func TestGenerationWithoutAnImageModelIsRefusedBeforeAnythingIsQueued(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "没有模型")
	plan, e := s.PlanCanvasImage(c.ID, CanvasImageInput{Count: 2, Ratio: "1:1"})
	if e != nil || plan.Line.Ready || plan.Blocked != "" {
		t.Fatal("no line is the page's own case, not a refusal:", plan, e)
	}
	c = recordGeneration(t, s, c, generation("g-none", "x", 2, "1:1"))
	e = s.GenerateCanvasImage(c.ID, "g-none")
	if e == nil || !strings.Contains(e.Error(), "图片模型") {
		t.Fatal(e)
	}
	if tasks, _ := List[Task](s.store, "task"); len(tasks) != 0 {
		t.Fatal("images were queued without a model:", len(tasks))
	}
	if st := imageStates(t, s, "g-none"); st.State != "unsent" {
		t.Fatal(st)
	}
}

// A hosted edition draws on its provider's lines and quota (the same refusals as
// the other pages): a request over the trial's images is refused with the reason,
// by the plan (so the window can say so) and by the request itself.
func TestHostedGenerationIsRefusedWithTheReasonWhenTheQuotaIsShort(t *testing.T) {
	isolateLicenseState(t)
	_, relay := newKeyRelay(t)
	cust := writeCustomer(t, relay.URL, 2, 1, "line-image-1", nil)
	massMarket(t)
	s := testService(t)
	if e := s.LoadLicense(cust.dir); e != nil {
		t.Fatal(e)
	}
	if st := s.LicenseStatus(); st.Mode != "trial" || !st.Hosted || st.TrialRemaining != 2 {
		t.Fatalf("%+v", st)
	}
	c := newCanvas(t, s, "托管")
	plan, e := s.PlanCanvasImage(c.ID, CanvasImageInput{Count: 2, Ratio: "1:1"})
	if e != nil || !plan.Line.Ready || plan.Blocked != "" {
		t.Fatal("two images fit the trial, on the provider's line:", plan, e)
	}
	if !strings.HasPrefix(plan.Line.ConnectionName, "图片线路") {
		t.Fatal("the hosted edition draws on the provider's line:", plan.Line)
	}
	over, e := s.PlanCanvasImage(c.ID, CanvasImageInput{Count: 3, Ratio: "1:1"})
	if e != nil || over.Blocked == "" || !strings.Contains(over.Blocked, "2") {
		t.Fatal("the plan says the quota is short and how much is left:", over, e)
	}
	c = recordGeneration(t, s, c, generation("g-over", "x", 3, "1:1"))
	e = s.GenerateCanvasImage(c.ID, "g-over")
	if e == nil || e.Error() != over.Blocked {
		t.Fatal("the request is refused with the plan's reason:", e, over.Blocked)
	}
	if tasks, _ := List[Task](s.store, "task"); len(tasks) != 0 {
		t.Fatal("images were queued over the quota:", len(tasks))
	}
}

func TestExpiredHostedGenerationIsRefusedWithTheReason(t *testing.T) {
	isolateLicenseState(t)
	_, relay := newKeyRelay(t)
	testExpiresAt = time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)
	t.Cleanup(func() { testExpiresAt = "" })
	cust := writeCustomer(t, relay.URL, 2, 1, "line-image-1", nil)
	massMarket(t)
	s := testService(t)
	if e := s.LoadLicense(cust.dir); e != nil {
		t.Fatal(e)
	}
	c := newCanvas(t, s, "过期")
	plan, e := s.PlanCanvasImage(c.ID, CanvasImageInput{Count: 1, Ratio: "1:1"})
	if e != nil || !strings.Contains(plan.Blocked, "续费") {
		t.Fatal("an expired licence is refused with the reason to renew:", plan, e)
	}
}

func TestFinishedGenerationsAreFinishedInTheRingWhetherTheyWorkedOrNot(t *testing.T) {
	s := testService(t)
	fake, server := newImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	s.Start(nil)
	c := newCanvas(t, s, "进度")
	c.ImageConnectionID, c.ImageModel = conn.ID, "test-image"
	fake.fail = "出错了"
	c = recordGeneration(t, s, c, generation("g-ring", "x", 2, "1:1"))
	if e := s.GenerateCanvasImage(c.ID, "g-ring"); e != nil {
		t.Fatal(e)
	}
	waitFor(t, "the failure", func() bool { return imageStates(t, s, "g-ring").State == "failed" })
	waitFor(t, "the round to end", func() bool { return progress(t, s).State == "done" })
	if p := progress(t, s); p.Images != (ProgressCount{Done: 2, Total: 2}) {
		t.Fatal("failed images are finished in the ring:", p)
	}
}
