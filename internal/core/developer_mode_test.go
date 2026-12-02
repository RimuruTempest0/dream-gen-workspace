package core

import (
	"encoding/json"
	"strings"
	"testing"
)

// The developer mode switch is kept in the preferences, and only a build without
// a licence file (licence mode "developer") honours it.

func TestDeveloperModeIsOffByDefaultAndKeptAcrossRestarts(t *testing.T) {
	s, root := newOnboardingService(t)
	defer func() { s.Dispose() }()
	if st := s.DeveloperMode(); !st.Available || st.On {
		t.Fatalf("a new developer build: %+v", st)
	}
	st, e := s.SetDeveloperMode(true)
	if e != nil || !st.Available || !st.On {
		t.Fatalf("switched on: %+v %v", st, e)
	}
	s = restartOnboarding(t, s, root)
	if st = s.DeveloperMode(); !st.On {
		t.Fatalf("after a restart: %+v", st)
	}
	if st, e = s.SetDeveloperMode(false); e != nil || st.On {
		t.Fatalf("switched off: %+v %v", st, e)
	}
	s = restartOnboarding(t, s, root)
	if st = s.DeveloperMode(); st.On {
		t.Fatalf("off after a restart: %+v", st)
	}
}

func TestACustomerBuildIgnoresTheSavedSwitchAndCannotSetIt(t *testing.T) {
	s := testService(t)
	if _, e := s.SetDeveloperMode(true); e != nil {
		t.Fatal(e)
	}
	for _, mode := range []string{"trial", "active", "expired"} {
		s.mu.Lock()
		s.lic.mode = mode
		s.mu.Unlock()
		if st := s.DeveloperMode(); st.Available || st.On {
			t.Fatalf("%s: a saved switch must not count: %+v", mode, st)
		}
		if st, e := s.SetDeveloperMode(true); e == nil || st.On {
			t.Fatalf("%s: the switch was set (%+v)", mode, st)
		}
	}
}

// ---- the prompt of a clip ---------------------------------------------------------------------

func TestADeveloperBuildReadsTheDetailsOfAClipPrompt(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	fake, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	llm := useClipLLM(t, s)
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	waitClip(t, s, requests[0], "done")

	got, e := s.ClipPromptDetail(requests[0])
	if e != nil {
		t.Fatal(e)
	}
	task := latestTask(t, s, requests[0])
	sent, _ := fake.post(t, 0)["prompt"].(string)
	if got.Prompt != sent || got.Prompt != task.Prompt || got.Prompt == "" {
		t.Errorf("the prompt shown is not the prompt sent:\n%s\n--\n%s", got.Prompt, sent)
	}
	if got.NegativePrompt != clipNegativePrompt || got.Connection != "片段提示词模型" || got.Model != "test-llm" || got.Reused || got.Legacy || got.Version != clipRewriteVersion {
		t.Errorf("detail: %+v", got)
	}

	// A finished clip is known by its clip id (the shot card no longer holds the
	// request once the clip is on it): the same details.
	byClip, e := s.ClipPromptDetail(task.ID)
	if e != nil || byClip != got {
		t.Errorf("by clip id: %+v %v", byClip, e)
	}

	// The same shot again reuses the prompt, and the detail says so.
	retry := askAgain(t, s, c, "h1", "clip-req-detail-retry")
	waitClip(t, s, retry, "done")
	if llm.count() != 1 {
		t.Fatalf("the model was asked again (%d)", llm.count())
	}
	again, e := s.ClipPromptDetail(retry)
	if e != nil || !again.Reused || again.Prompt != got.Prompt || again.Connection != got.Connection || again.Model != got.Model {
		t.Errorf("the reused one: %+v %v", again, e)
	}
}

func TestAClipMadeBeforeThePromptWasRewrittenIsReadAsTheOldWay(t *testing.T) {
	s := testService(t)
	old := VideoTask{ID: "old-task", RequestID: "old-request", CanvasID: "c", CardID: "h1", clipPromptRecord: clipPromptRecord{Prompt: "短发女孩在雨中跑步"}, Status: "succeeded", CreatedAt: Now(), UpdatedAt: Now()}
	if e := s.store.Put("video_task", old.ID, old); e != nil {
		t.Fatal(e)
	}
	got, e := s.ClipPromptDetail("old-request")
	if e != nil {
		t.Fatal(e)
	}
	if !got.Legacy || got.Prompt != old.Prompt || got.NegativePrompt != clipNegativePrompt || got.Connection != "" || got.Model != "" || got.Reused || got.Version != "" {
		t.Errorf("an old clip: %+v", got)
	}
}

func TestAClipWhosePromptIsNotThereYetShowsNoPromptAndNoOldWay(t *testing.T) {
	s := testService(t)
	task := VideoTask{ID: "p-task", RequestID: "p-request", Status: "preparing", CreatedAt: Now(), UpdatedAt: Now()}
	if e := s.store.Put("video_task", task.ID, task); e != nil {
		t.Fatal(e)
	}
	got, e := s.ClipPromptDetail("p-request")
	if e != nil || got.Prompt != "" || got.Legacy || got.Status != "preparing" {
		t.Errorf("a clip being prepared: %+v %v", got, e)
	}
	if _, e = s.ClipPromptDetail("nobody"); e == nil {
		t.Error("an unknown request must be an error")
	}
}

func TestACustomerBuildNeverHandsOutAClipPrompt(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	_, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	useClipLLM(t, s)
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	waitClip(t, s, requests[0], "done")
	task := latestTask(t, s, requests[0])

	// Even with the switch saved, a customer authorisation is refused.
	if _, e := s.SetDeveloperMode(true); e != nil {
		t.Fatal(e)
	}
	for _, mode := range []string{"trial", "active", "expired", "invalid", "mismatch"} {
		s.mu.Lock()
		s.lic.mode = mode
		s.mu.Unlock()
		got, e := s.ClipPromptDetail(requests[0])
		if e == nil {
			t.Fatalf("%s: the call was not refused", mode)
		}
		if got.Prompt != "" || strings.Contains(e.Error(), task.Prompt) {
			t.Errorf("%s: the refusal carries the prompt: %+v / %v", mode, got, e)
		}
	}
}

// What the page gets about a clip in the ordinary way carries no prompt.
func TestTheClipStatesTheCanvasGetsCarryNoPrompt(t *testing.T) {
	fastVideo(t)
	s := testService(t)
	_, server := newVideoFake(t)
	conn := saveVideoService(t, s, server.URL+"/v1")
	useClipLLM(t, s)
	s.Start(nil)
	c, requests := clipCanvas(t, s, 1, conn)
	confirmAndGenerate(t, s, c, []string{"h1"}, requests)
	waitClip(t, s, requests[0], "done")
	task := latestTask(t, s, requests[0])
	states, e := s.CanvasClipStates(requests)
	if e != nil {
		t.Fatal(e)
	}
	raw, _ := json.Marshal(states)
	body := string(raw)
	for _, secret := range []string{task.Prompt, task.NegativePrompt, task.RewriteKey} {
		if secret != "" && strings.Contains(body, secret) {
			t.Fatalf("the clip states carry %q: %s", secret, body)
		}
	}
	if strings.Contains(strings.ToLower(body), "prompt") {
		t.Fatalf("the clip states have a prompt field: %s", body)
	}
}

// The first attempt of a request has the request's own id as its task id: asking
// with the request id still gives the newest attempt after a resend.
func TestAClipPromptDetailByRequestIdIsTheNewestAttempt(t *testing.T) {
	s := testService(t)
	first := VideoTask{ID: "req-1", RequestID: "req-1", Attempt: 0, ResentAs: "req-1-b", clipPromptRecord: clipPromptRecord{Prompt: "first prompt", RewriteVersion: "2"}, Status: "unknown", CreatedAt: "2026-12-02T10:00:00Z", UpdatedAt: Now()}
	second := VideoTask{ID: "req-1-b", RequestID: "req-1", Attempt: 1, ResendOf: "req-1", clipPromptRecord: clipPromptRecord{Prompt: "second prompt", RewriteVersion: "2"}, Status: "polling", CreatedAt: "2026-12-02T10:05:00Z", UpdatedAt: Now()}
	for _, task := range []VideoTask{first, second} {
		if e := s.store.Put("video_task", task.ID, task); e != nil {
			t.Fatal(e)
		}
	}
	got, e := s.ClipPromptDetail("req-1")
	if e != nil || got.Prompt != "second prompt" || got.Status != "polling" {
		t.Errorf("by request id: %+v %v", got, e)
	}
	// A clip id of a later attempt is read as that very task.
	got, e = s.ClipPromptDetail("req-1-b")
	if e != nil || got.Prompt != "second prompt" {
		t.Errorf("by task id of the resend: %+v %v", got, e)
	}
}
