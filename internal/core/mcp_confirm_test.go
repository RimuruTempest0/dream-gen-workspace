package core

// 每次生成前在软件里确认 (mcp_confirm.go). Everything here guards one thing:
// nothing is sent without the user's yes, and one yes sends at most once.

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

// mcpConfirmOn is a Service with the connection and the confirmation switched on.
func mcpConfirmOn(t *testing.T, relay *mcpTaskRelay, dir string) (*Service, Connection, func()) {
	t.Helper()
	s, stop := openMCPTasks(t, dir, true)
	c := saveConnection(t, s, relay.server.URL+"/v1")
	if e := s.SetMCPEnabled(true); e != nil {
		t.Fatal(e)
	}
	if e := s.SetMCPConfirm(true); e != nil {
		t.Fatal(e)
	}
	return s, c, stop
}

func mcpHeldOK(t *testing.T, s *Service, name string, args map[string]any) mcpAwaiting {
	t.Helper()
	v := mcpTaskOK[mcpAwaiting](t, s, name, args)
	if v.Status != "awaiting_confirmation" || v.RequestID != args["requestID"] || v.Note == "" {
		t.Fatalf("%+v", v)
	}
	return v
}

func mcpPendingOf(t *testing.T, s *Service) []MCPPendingRequest {
	t.Helper()
	v, e := s.MCPPending()
	if e != nil || v == nil {
		t.Fatal(v, e)
	}
	return v
}

// mcpAnswer answers a request as it is shown at this moment.
func mcpAnswer(s *Service, requestID string, approve bool) error {
	rev := ""
	pending, _ := s.MCPPending()
	for _, p := range pending {
		if p.RequestID == requestID {
			rev = p.Rev
		}
	}
	return s.AnswerMCPRequest(requestID, rev, approve)
}

// mcpNothingSent: no task, no request at the upstream, nothing counted.
func mcpNothingSent(t *testing.T, relay *mcpTaskRelay, s *Service) {
	t.Helper()
	if relay.hits.Load() != 0 || mcpTaskCount(s) != 0 || mcpTaskUsed(t, s) != 0 {
		t.Fatalf("sent: %d requests, %d tasks, %d used", relay.hits.Load(), mcpTaskCount(s), mcpTaskUsed(t, s))
	}
}

func TestMCPConfirmIsOffByDefault(t *testing.T) {
	s := newMCPService(t)
	if v, e := s.MCPSettings(); e != nil || v.Confirm {
		t.Fatal(v, e)
	}
	if e := s.SetMCPConfirm(true); e != nil {
		t.Fatal(e)
	}
	if v, _ := s.MCPSettings(); !v.Confirm {
		t.Fatal("not saved")
	}
	s.lic.mode = "active"
	if s.SetMCPConfirm(false) == nil {
		t.Fatal("a customer changes it")
	}
}

func TestMCPConfirmHoldsUntilTheUserSaysYes(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, c, _ := mcpConfirmOn(t, relay, t.TempDir())
	asset, e := s.ImportImage("参考.png", base64.StdEncoding.EncodeToString(tinyPNG()))
	if e != nil {
		t.Fatal(e)
	}
	args := mcpTaskGen("ask", "prompts", []string{" a fox ", "a crow"}, "countPerPrompt", 2, "references", []string{asset.ID}, "size", "1536x1024", "quality", "high", "projectName", "Held")
	held := mcpHeldOK(t, s, "generate_images", args)
	if held.Service.ID != c.ID || held.Model != "test-image" || held.Size != "1536x1024" || held.Quality != "high" || held.Estimate.Images != 4 || held.UsedToday != 0 {
		t.Fatalf("%+v", held)
	}
	if b, _ := json.Marshal(held); strings.Contains(string(b), "batchID") || !strings.Contains(string(b), `"status":"awaiting_confirmation"`) {
		t.Fatal(string(b))
	}
	// The same call again is the same answer and no second request.
	if again := mcpHeldOK(t, s, "generate_images", args); again != held {
		t.Fatalf("%+v", again)
	}
	mcpNothingSent(t, relay, s)
	if projects, _ := s.ListProjects(); len(projects) != 0 {
		t.Fatal("the project was made before the yes")
	}
	pending := mcpPendingOf(t, s)
	if len(pending) != 1 {
		t.Fatal(pending)
	}
	p := pending[0]
	if p.RequestID != "ask" || p.Retry || !slices.Equal(p.Prompts, []string{" a fox ", "a crow"}) || p.Images != 4 || p.CountPerPrompt != 2 || p.ServiceName != c.Name || p.Model != "test-image" ||
		p.Size != "1536x1024" || p.Quality != "high" || !slices.Equal(p.ReferenceIDs, []string{asset.ID}) || p.ProjectName != "Held" || p.UsedToday != 0 || p.DailyLimit != 20 || p.Cost != nil || p.CreatedAt == "" {
		t.Fatalf("%+v", p)
	}
	// Another fingerprint under the same ID, from either tool.
	mcpTaskRefused(t, s, "generate_images", mcpRequestConflict, mcpTaskGen("ask"))
	mcpTaskRefused(t, s, "retry_image", mcpRequestConflict, map[string]any{"taskID": "x", "requestID": "ask"})

	if e = mcpAnswer(s, "ask", true); e != nil {
		t.Fatal(e)
	}
	if len(mcpPendingOf(t, s)) != 0 {
		t.Fatal("still waiting")
	}
	if mcpAnswer(s, "ask", true) == nil || mcpAnswer(s, "ask", false) == nil {
		t.Fatal("answered twice")
	}
	out := mcpTaskOK[mcpGenerated](t, s, "generate_images", args)
	if !out.Reused || out.BatchID == "" || len(out.Images) != 4 || out.UsedToday != 4 {
		t.Fatalf("%+v", out)
	}
	mcpTaskFinished(t, s, out.BatchID)
	if relay.hits.Load() != 4 || mcpTaskCount(s) != 4 {
		t.Fatal(relay.hits.Load(), mcpTaskCount(s))
	}
	projects, _ := s.ListProjects()
	if len(projects) != 1 || projects[0].Name != "Held" {
		t.Fatal(projects)
	}
	// Neither the prompts nor anything secret is in the log.
	logs, e := s.ListLogs("", "mcp", "", 0, 50)
	if e != nil || len(logs.Items) < 2 {
		t.Fatal(logs, e)
	}
	if b, _ := json.Marshal(logs.Items); strings.Contains(string(b), "fox") || !strings.Contains(string(b), out.BatchID) {
		t.Fatal(string(b))
	}
}

func TestMCPConfirmOneYesOneSubmission(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, _, _ := mcpConfirmOn(t, relay, t.TempDir())
	args := mcpTaskGen("once")
	mcpHeldOK(t, s, "generate_images", args)
	var wg sync.WaitGroup
	var yes atomic.Int32
	batches := sync.Map{}
	for range 12 {
		wg.Add(2)
		go func() {
			defer wg.Done()
			if mcpAnswer(s, "once", true) == nil {
				yes.Add(1)
			}
		}()
		go func() {
			defer wg.Done()
			raw, _ := json.Marshal(args)
			reply, e := mcpTaskTool(t, "generate_images").run(context.Background(), s, raw)
			if e != nil {
				t.Error(e)
				return
			}
			if g, ok := reply.data.(mcpGenerated); ok {
				batches.Store(g.BatchID, true)
			}
		}()
	}
	wg.Wait()
	if yes.Load() != 1 {
		t.Fatalf("%d approvals went through", yes.Load())
	}
	out := mcpTaskOK[mcpGenerated](t, s, "generate_images", args)
	batches.Range(func(k, _ any) bool {
		if k != out.BatchID {
			t.Error("a second batch", k)
		}
		return true
	})
	mcpTaskFinished(t, s, out.BatchID)
	if relay.hits.Load() != 1 || mcpTaskCount(s) != 1 || len(mcpPendingOf(t, s)) != 0 {
		t.Fatal(relay.hits.Load(), mcpTaskCount(s))
	}
}

func TestMCPConfirmNoIsFinal(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	dir := t.TempDir()
	s, _, stop := mcpConfirmOn(t, relay, dir)
	args := mcpTaskGen("no")
	mcpHeldOK(t, s, "generate_images", args)
	if e := mcpAnswer(s, "no", false); e != nil {
		t.Fatal(e)
	}
	if len(mcpPendingOf(t, s)) != 0 || mcpAnswer(s, "no", true) == nil {
		t.Fatal("a refused request can still be approved")
	}
	check := func(s *Service) {
		t.Helper()
		declined := mcpTaskRefused(t, s, "generate_images", "declined", args)
		if declined.Retryable || !strings.Contains(declined.NextStep, "requestID") {
			t.Fatalf("%+v", declined)
		}
		mcpTaskRefused(t, s, "generate_images", mcpRequestConflict, mcpTaskGen("no", "size", "1024x1024"))
		mcpNothingSent(t, relay, s)
	}
	check(s)
	// Not even with the switch off, and not after a restart.
	if e := s.SetMCPConfirm(false); e != nil {
		t.Fatal(e)
	}
	check(s)
	stop()
	s, _ = openMCPTasks(t, dir, true)
	check(s)
	// A new ID is a new question.
	if e := s.SetMCPConfirm(true); e != nil {
		t.Fatal(e)
	}
	mcpHeldOK(t, s, "generate_images", mcpTaskGen("another"))
}

func TestMCPConfirmChecksAgainAtTheYes(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, c, _ := mcpConfirmOn(t, relay, t.TempDir())
	asset, e := s.ImportImage("ref.png", base64.StdEncoding.EncodeToString(tinyPNG()))
	if e != nil {
		t.Fatal(e)
	}
	args := mcpTaskGen("later", "countPerPrompt", 2, "references", []string{asset.ID})
	mcpHeldOK(t, s, "generate_images", args)
	refused := func(want string) {
		t.Helper()
		e := mcpAnswer(s, "later", true)
		if e == nil || !strings.Contains(e.Error(), want) {
			t.Fatalf("want %q, got %v", want, e)
		}
		if len(mcpPendingOf(t, s)) != 1 {
			t.Fatal("the request is gone")
		}
		mcpNothingSent(t, relay, s)
		mcpHeldOK(t, s, "generate_images", args)
	}
	if e = s.SetMCPLimits(4, 1); e != nil {
		t.Fatal(e)
	}
	refused("每天上限")
	if e = s.SetMCPLimits(1, 20); e != nil {
		t.Fatal(e)
	}
	refused("单次上限")
	if e = s.SetMCPLimits(4, 20); e != nil {
		t.Fatal(e)
	}
	path := filepath.Join(s.store.Root, asset.Path)
	data, e := os.ReadFile(path)
	if e != nil {
		t.Fatal(e)
	}
	if e = os.Remove(path); e != nil {
		t.Fatal(e)
	}
	refused(asset.ID)
	if e = os.WriteFile(path, data, 0600); e != nil {
		t.Fatal(e)
	}
	// The image model that was shown is gone: no other one is used instead.
	saveConnection(t, s, relay.server.URL+"/v1")
	if e = s.DeleteConnection(c.ID); e != nil {
		t.Fatal(e)
	}
	refused("已经删除")
	if e = mcpAnswer(s, "later", false); e != nil {
		t.Fatal(e)
	}
}

// What was shown is what is sent, whatever is selected when the answer comes.
func TestMCPConfirmKeepsTheShownServiceAndModel(t *testing.T) {
	first, second := newMCPTaskRelay(t, nil), newMCPTaskRelay(t, nil)
	s, c, _ := mcpConfirmOn(t, first, t.TempDir())
	mcpHeldOK(t, s, "generate_images", mcpTaskGen("pinned"))
	other := saveConnection(t, s, second.server.URL+"/v1")
	if e := s.store.Put("draft", "workbench", GenerateInput{ConnectionID: other.ID}); e != nil {
		t.Fatal(e)
	}
	var saved Connection
	if e := s.store.Get("connection", c.ID, &saved); e != nil {
		t.Fatal(e)
	}
	saved.Model = "another-model"
	if e := s.store.Put("connection", c.ID, saved); e != nil {
		t.Fatal(e)
	}
	if e := mcpAnswer(s, "pinned", true); e != nil {
		t.Fatal(e)
	}
	out := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("pinned"))
	if out.Service.ID != c.ID || out.Model != "test-image" {
		t.Fatalf("%+v", out)
	}
	mcpTaskFinished(t, s, out.BatchID)
	if first.hits.Load() != 1 || second.hits.Load() != 0 {
		t.Fatal(first.hits.Load(), second.hits.Load())
	}
}

func TestMCPConfirmAtMostTenWait(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, _, _ := mcpConfirmOn(t, relay, t.TempDir())
	for i := range 10 {
		mcpHeldOK(t, s, "generate_images", mcpTaskGen(fmt.Sprint("n", i)))
	}
	full := mcpTaskRefused(t, s, "generate_images", mcpNotReady, mcpTaskGen("n10"))
	if !strings.Contains(full.NextStep, "等待中") {
		t.Fatalf("%+v", full)
	}
	mcpHeldOK(t, s, "generate_images", mcpTaskGen("n3"))
	pending := mcpPendingOf(t, s)
	if len(pending) != 10 || pending[0].RequestID != "n0" || pending[9].RequestID != "n9" {
		t.Fatalf("%+v", pending)
	}
	if e := mcpAnswer(s, "n0", false); e != nil {
		t.Fatal(e)
	}
	mcpHeldOK(t, s, "generate_images", mcpTaskGen("n10"))
	mcpNothingSent(t, relay, s)
}

func TestMCPConfirmForgetsWithoutCharging(t *testing.T) {
	cases := map[string]func(t *testing.T, s *Service, stop func(), dir string) *Service{
		"restart": func(t *testing.T, _ *Service, stop func(), dir string) *Service {
			stop()
			s, _ := openMCPTasks(t, dir, true)
			return s
		},
		"another data folder": func(t *testing.T, s *Service, _ func(), _ string) *Service {
			if e := s.ChangeDataDirectory(t.TempDir(), func(string) error { return nil }); e != nil {
				t.Fatal(e)
			}
			return s
		},
		"restore": func(t *testing.T, s *Service, _ func(), _ string) *Service {
			backup := filepath.Join(t.TempDir(), "b.zip")
			if e := s.CreateBackup(backup); e != nil {
				t.Fatal(e)
			}
			if e := s.RestoreBackup(backup); e != nil {
				t.Fatal(e)
			}
			// A backup has no keys and no switched-on connection.
			if e := s.SetMCPEnabled(true); e != nil {
				t.Fatal(e)
			}
			return s
		},
		// Off and on again at once, without a look at the list in between.
		"connection switched off": func(t *testing.T, s *Service, _ func(), _ string) *Service {
			for _, on := range []bool{false, true} {
				if e := s.SetMCPEnabled(on); e != nil {
					t.Fatal(e)
				}
			}
			return s
		},
	}
	for name, lose := range cases {
		t.Run(name, func(t *testing.T) {
			relay := newMCPTaskRelay(t, nil)
			dir := filepath.Join(t.TempDir(), "data")
			s, _, stop := mcpConfirmOn(t, relay, dir)
			mcpHeldOK(t, s, "generate_images", mcpTaskGen("lost"))
			s = lose(t, s, stop, dir)
			if v := mcpPendingOf(t, s); len(v) != 0 {
				t.Fatalf("%+v", v)
			}
			if mcpAnswer(s, "lost", true) == nil {
				t.Fatal("approved after it was gone")
			}
			mcpNothingSent(t, relay, s)
		})
	}
}

func TestMCPConfirmSwitchedOffWhileOneWaits(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, _, _ := mcpConfirmOn(t, relay, t.TempDir())
	args := mcpTaskGen("direct")
	mcpHeldOK(t, s, "generate_images", args)
	if e := s.SetMCPConfirm(false); e != nil {
		t.Fatal(e)
	}
	mcpNothingSent(t, relay, s)
	out := mcpTaskOK[mcpGenerated](t, s, "generate_images", args)
	if out.Reused || out.BatchID == "" {
		t.Fatalf("%+v", out)
	}
	if len(mcpPendingOf(t, s)) != 0 || mcpAnswer(s, "direct", true) == nil {
		t.Fatal("still waiting after it was submitted")
	}
	mcpTaskFinished(t, s, out.BatchID)
	if relay.hits.Load() != 1 || mcpTaskCount(s) != 1 {
		t.Fatal(relay.hits.Load(), mcpTaskCount(s))
	}
}

func TestMCPConfirmDryRunAndReplayDoNotWait(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, _, _ := mcpConfirmOn(t, relay, t.TempDir())
	if v := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("dry", "dryRun", true)); v.BatchID != "" {
		t.Fatal(v)
	}
	if len(mcpPendingOf(t, s)) != 0 {
		t.Fatal("a dry run waits")
	}
	if e := s.SetMCPConfirm(false); e != nil {
		t.Fatal(e)
	}
	done := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("before"))
	if e := s.SetMCPConfirm(true); e != nil {
		t.Fatal(e)
	}
	if again := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("before")); !again.Reused || again.BatchID != done.BatchID {
		t.Fatal(again)
	}
	// A request that fails a check is refused at once, never shown to the user.
	mcpTaskRefused(t, s, "generate_images", mcpRequestLimit, mcpTaskGen("big", "countPerPrompt", 9))
	mcpTaskRefused(t, s, "generate_images", mcpNotFound, mcpTaskGen("missing", "references", []string{"nothing"}))
	if len(mcpPendingOf(t, s)) != 0 {
		t.Fatal(mcpPendingOf(t, s))
	}
}

// The window is told as soon as something waits.
func TestMCPConfirmTellsTheWindow(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, e := NewService(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	var told atomic.Int32
	s.emit = func() { told.Add(1) }
	t.Cleanup(s.Dispose)
	saveConnection(t, s, relay.server.URL+"/v1")
	if e = s.SetMCPEnabled(true); e == nil {
		e = s.SetMCPConfirm(true)
	}
	if e != nil {
		t.Fatal(e)
	}
	for _, step := range []func(){
		func() { mcpHeldOK(t, s, "generate_images", mcpTaskGen("a")) },
		func() {
			if e := mcpAnswer(s, "a", false); e != nil {
				t.Fatal(e)
			}
		},
		func() { mcpHeldOK(t, s, "generate_images", mcpTaskGen("b")) },
		func() {
			if e := s.SetMCPEnabled(false); e != nil {
				t.Fatal(e)
			}
		},
	} {
		before := told.Load()
		step()
		if told.Load() == before {
			t.Fatal("not told")
		}
	}
	// Switched off, a call still on its way takes nothing on.
	if e = s.SetMCPConfirm(true); e != nil {
		t.Fatal(e)
	}
	mcpTaskRefused(t, s, "generate_images", mcpNotReady, mcpTaskGen("c"))
}

func TestMCPConfirmRetry(t *testing.T) {
	var kind atomic.Value
	kind.Store("bad")
	relay := newMCPTaskRelay(t, func(int32) string { return kind.Load().(string) })
	s, c, _ := mcpConfirmOn(t, relay, t.TempDir())
	mcpHeldOK(t, s, "generate_images", mcpTaskGen("g"))
	if e := mcpAnswer(s, "g", true); e != nil {
		t.Fatal(e)
	}
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g"))
	mcpTaskFinished(t, s, g.BatchID)
	kind.Store("ok")
	failed := g.Images[0].TaskID
	args := map[string]any{"taskID": failed, "requestID": "r"}
	held := mcpHeldOK(t, s, "retry_image", args)
	if held.Service.ID != c.ID || held.Model != "test-image" || held.UsedToday != 1 {
		t.Fatalf("%+v", held)
	}
	mcpHeldOK(t, s, "retry_image", args)
	mcpTaskRefused(t, s, "generate_images", mcpRequestConflict, mcpTaskGen("r"))
	p := mcpPendingOf(t, s)
	if len(p) != 1 || !p[0].Retry || p[0].MayChargeTwice || p[0].Images != 1 || p[0].Prompts[0] != "a fox" || relay.hits.Load() != 1 {
		t.Fatalf("%+v %d", p, relay.hits.Load())
	}
	// A second question about the same image, and only one of the two yeses
	// generates.
	mcpHeldOK(t, s, "retry_image", map[string]any{"taskID": failed, "requestID": "r2"})
	if e := mcpAnswer(s, "r", true); e != nil {
		t.Fatal(e)
	}
	out := mcpTaskOK[mcpRetried](t, s, "retry_image", args)
	if !out.Charged || out.TaskID == failed || out.BatchID == g.BatchID {
		t.Fatalf("%+v", out)
	}
	mcpTaskFinished(t, s, out.BatchID)
	if e := mcpAnswer(s, "r2", true); e == nil || !strings.Contains(e.Error(), "succeeded") {
		t.Fatal(e)
	}
	if relay.hits.Load() != 2 || mcpTaskCount(s) != 2 || len(mcpPendingOf(t, s)) != 1 {
		t.Fatal(relay.hits.Load(), mcpTaskCount(s))
	}
	if e := mcpAnswer(s, "r2", false); e != nil {
		t.Fatal(e)
	}
	mcpTaskRefused(t, s, "retry_image", "declined", map[string]any{"taskID": failed, "requestID": "r2"})
}

// A newer attempt with another prompt is shown before it can be approved.
func TestMCPConfirmRetryShowsANewerAttemptFirst(t *testing.T) {
	relay := newMCPTaskRelay(t, func(n int32) string {
		if n == 1 {
			return "bad"
		}
		return "ok"
	})
	s, _, _ := mcpConfirmOn(t, relay, t.TempDir())
	mcpHeldOK(t, s, "generate_images", mcpTaskGen("g"))
	if e := mcpAnswer(s, "g", true); e != nil {
		t.Fatal(e)
	}
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g"))
	mcpTaskFinished(t, s, g.BatchID)
	failed := g.Images[0].TaskID
	mcpHeldOK(t, s, "retry_image", map[string]any{"taskID": failed, "requestID": "r"})
	// Meanwhile the image got another attempt with a rewritten prompt that failed
	// too, its result unknown.
	var old Task
	if e := s.store.Get("task", failed, &old); e != nil {
		t.Fatal(e)
	}
	next := old
	next.ID, next.Prompt, next.Status, next.AutoRetryOf = NewID(), "a rewritten fox", "unknown", old.ID
	old.AutoRetriedAs = next.ID
	for _, task := range []Task{old, next} {
		if e := s.store.Put("task", task.ID, task); e != nil {
			t.Fatal(e)
		}
	}
	if e := mcpAnswer(s, "r", true); e == nil {
		t.Fatal("sent what was never shown")
	}
	p := mcpPendingOf(t, s)
	if len(p) != 1 || p[0].Prompts[0] != "a rewritten fox" || !p[0].MayChargeTwice || relay.hits.Load() != 1 {
		t.Fatalf("%+v", p)
	}
	if e := mcpAnswer(s, "r", true); e != nil {
		t.Fatal(e)
	}
	out := mcpTaskOK[mcpRetried](t, s, "retry_image", map[string]any{"taskID": failed, "requestID": "r"})
	mcpTaskFinished(t, s, out.BatchID)
	if relay.hits.Load() != 2 || relay.prompts[1] != "a rewritten fox" {
		t.Fatal(relay.hits.Load(), relay.prompts)
	}
}

// Carrying an image on without generating it again needs no yes.
func TestMCPConfirmLeavesFreeRetriesAlone(t *testing.T) {
	delays := autoDownloadDelays
	autoDownloadDelays = nil
	t.Cleanup(func() { autoDownloadDelays = delays })
	relay := newMCPTaskRelay(t, func(int32) string { return "link" })
	relay.pictureDown.Store(true)
	s, _, _ := mcpConfirmOn(t, relay, t.TempDir())
	mcpHeldOK(t, s, "generate_images", mcpTaskGen("g"))
	if e := mcpAnswer(s, "g", true); e != nil {
		t.Fatal(e)
	}
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g"))
	v := mcpTaskFinished(t, s, g.BatchID)
	relay.pictureDown.Store(false)
	out := mcpTaskOK[mcpRetried](t, s, "retry_image", map[string]any{"taskID": v.Images[0].TaskID, "requestID": "d"})
	if out.Charged || len(mcpPendingOf(t, s)) != 0 {
		t.Fatalf("%+v", out)
	}
	mcpTaskFinished(t, s, g.BatchID)
	if relay.hits.Load() != 1 {
		t.Fatal(relay.hits.Load())
	}
}

// Over HTTP, as the client sees it.
func TestMCPConfirmOverHTTP(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	c := startMCP(t)
	saveConnection(t, c.s, relay.server.URL+"/v1")
	if e := c.s.SetMCPConfirm(true); e != nil {
		t.Fatal(e)
	}
	args := `{"requestID":"h","prompts":["a fox"]}`
	data, _, failed := c.call("generate_images", args)
	if failed || data["status"] != "awaiting_confirmation" || data["requestID"] != "h" || data["batchID"] != nil || data["estimate"] == nil {
		t.Fatal(failed, data)
	}
	if e := mcpAnswer(c.s, "h", false); e != nil {
		t.Fatal(e)
	}
	data, _, failed = c.call("generate_images", args)
	if !failed || data["code"] != "declined" || data["retryable"] != false || data["nextStep"] == "" {
		t.Fatal(failed, data)
	}
	mcpNothingSent(t, relay, c.s)
}

// An attempt before the newest one may have been paid for: the window says so.
func TestMCPConfirmRetryWarnsOfAnEarlierCharge(t *testing.T) {
	relay := newMCPTaskRelay(t, func(int32) string { return "bad" })
	s, _, _ := mcpConfirmOn(t, relay, t.TempDir())
	mcpHeldOK(t, s, "generate_images", mcpTaskGen("g"))
	if e := mcpAnswer(s, "g", true); e != nil {
		t.Fatal(e)
	}
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g"))
	mcpTaskFinished(t, s, g.BatchID)
	var first Task
	if e := s.store.Get("task", g.Images[0].TaskID, &first); e != nil {
		t.Fatal(e)
	}
	next := first // the automatic resend, refused
	next.ID, next.AutoRetryOf = NewID(), first.ID
	first.Status, first.AutoRetriedAs = "unknown", next.ID
	for _, task := range []Task{first, next} {
		if e := s.store.Put("task", task.ID, task); e != nil {
			t.Fatal(e)
		}
	}
	mcpHeldOK(t, s, "retry_image", map[string]any{"taskID": first.ID, "requestID": "r"})
	if p := mcpPendingOf(t, s); len(p) != 1 || !p[0].MayChargeTwice {
		t.Fatalf("%+v", p)
	}
}

// A paused image goes on only with a yes: it would be sent, and charged.
func TestMCPConfirmAsksBeforeAPausedImageGoesOn(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	dir := t.TempDir()
	s, stop := openMCPTasks(t, dir, false)
	saveConnection(t, s, relay.server.URL+"/v1")
	if e := s.SetMCPEnabled(true); e != nil {
		t.Fatal(e)
	}
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g"))
	s.StopAllQueued()
	stop()
	s, _ = openMCPTasks(t, dir, true)
	if e := s.SetMCPConfirm(true); e != nil {
		t.Fatal(e)
	}
	no := map[string]any{"taskID": g.Images[0].TaskID, "requestID": "no"}
	mcpHeldOK(t, s, "retry_image", no)
	if p := mcpPendingOf(t, s); len(p) != 1 || !p[0].Resume || !p[0].Retry || p[0].Prompts[0] != "a fox" {
		t.Fatalf("%+v", p)
	}
	if e := mcpAnswer(s, "no", false); e != nil {
		t.Fatal(e)
	}
	mcpTaskRefused(t, s, "retry_image", "declined", no)
	v := mcpTaskOK[mcpBatchView](t, s, "get_batch", map[string]any{"batchID": g.BatchID})
	if v.Images[0].Status != "blocked" || relay.hits.Load() != 0 {
		t.Fatal("sent without a yes", v.Images[0].Status, relay.hits.Load())
	}
	yes := map[string]any{"taskID": g.Images[0].TaskID, "requestID": "yes"}
	mcpHeldOK(t, s, "retry_image", yes)
	if e := mcpAnswer(s, "yes", true); e != nil {
		t.Fatal(e)
	}
	if out := mcpTaskOK[mcpRetried](t, s, "retry_image", yes); out.BatchID != g.BatchID {
		t.Fatalf("%+v", out)
	}
	if v = mcpTaskFinished(t, s, g.BatchID); v.Images[0].Status != "succeeded" || relay.hits.Load() != 1 {
		t.Fatal(v.Images[0].Status, relay.hits.Load())
	}
}

// An answer is for the content that was on screen, not for whatever has the same
// requestID by now.
func TestMCPConfirmAnswersOnlyWhatWasShown(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, _, _ := mcpConfirmOn(t, relay, t.TempDir())
	mcpHeldOK(t, s, "generate_images", mcpTaskGen("x"))
	seen := mcpPendingOf(t, s)[0].Rev
	for _, on := range []bool{false, true} {
		if e := s.SetMCPEnabled(on); e != nil {
			t.Fatal(e)
		}
	}
	mcpHeldOK(t, s, "generate_images", mcpTaskGen("x", "prompts", []string{"never shown"}, "countPerPrompt", 4))
	for _, approve := range []bool{true, false} {
		if s.AnswerMCPRequest("x", seen, approve) == nil || len(mcpPendingOf(t, s)) != 1 {
			t.Fatal("answered what was never shown")
		}
	}
	mcpNothingSent(t, relay, s)
	if e := mcpAnswer(s, "x", true); e != nil {
		t.Fatal(e)
	}
}

// Several waiting requests cannot pass the daily limit together, and the count in
// a repeated answer is the one of now.
func TestMCPConfirmLimitAcrossWaitingRequests(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, _, _ := mcpConfirmOn(t, relay, t.TempDir())
	if e := s.SetMCPLimits(2, 5); e != nil {
		t.Fatal(e)
	}
	args := func(id string) map[string]any { return mcpTaskGen(id, "countPerPrompt", 2) }
	for _, id := range []string{"a", "b", "c"} {
		mcpHeldOK(t, s, "generate_images", args(id))
	}
	for _, id := range []string{"a", "b"} {
		if e := mcpAnswer(s, id, true); e != nil {
			t.Fatal(e)
		}
	}
	if mcpAnswer(s, "c", true) == nil || len(mcpPendingOf(t, s)) != 1 {
		t.Fatal("past the limit, or gone")
	}
	if again := mcpHeldOK(t, s, "generate_images", args("c")); again.UsedToday != 4 {
		t.Fatal(again.UsedToday)
	}
	for _, id := range []string{"a", "b"} {
		mcpTaskFinished(t, s, mcpTaskOK[mcpGenerated](t, s, "generate_images", args(id)).BatchID)
	}
	if relay.hits.Load() != 4 {
		t.Fatal(relay.hits.Load())
	}
}

// With the switch turned off a waiting retry goes out directly and leaves the list;
// a customer licence empties it.
func TestMCPConfirmListEmptiesItself(t *testing.T) {
	relay := newMCPTaskRelay(t, func(int32) string { return "bad" })
	s, _, _ := mcpConfirmOn(t, relay, t.TempDir())
	mcpHeldOK(t, s, "generate_images", mcpTaskGen("g"))
	if e := mcpAnswer(s, "g", true); e != nil {
		t.Fatal(e)
	}
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g"))
	mcpTaskFinished(t, s, g.BatchID)
	args := map[string]any{"taskID": g.Images[0].TaskID, "requestID": "r"}
	mcpHeldOK(t, s, "retry_image", args)
	if e := s.SetMCPConfirm(false); e != nil {
		t.Fatal(e)
	}
	if out := mcpTaskOK[mcpRetried](t, s, "retry_image", args); !out.Charged || len(mcpPendingOf(t, s)) != 0 {
		t.Fatalf("%+v, %d waiting", out, len(mcpPendingOf(t, s)))
	}
	if e := s.SetMCPConfirm(true); e != nil {
		t.Fatal(e)
	}
	mcpHeldOK(t, s, "generate_images", mcpTaskGen("h"))
	s.mu.Lock()
	s.lic.mode = "active"
	s.mu.Unlock()
	if len(mcpPendingOf(t, s)) != 0 || mcpAnswer(s, "h", true) == nil {
		t.Fatal("a customer is asked")
	}
}

// Restoring a backup turns the connection off, and must not lift the limits or
// stop the asking.
func TestMCPRestoreKeepsLimitsAndConfirm(t *testing.T) {
	s := newMCPService(t)
	backup := filepath.Join(t.TempDir(), "b.zip")
	if e := s.CreateBackup(backup); e != nil {
		t.Fatal(e)
	}
	if e := s.SetMCPEnabled(true); e != nil {
		t.Fatal(e)
	}
	if e := s.SetMCPConfirm(true); e != nil {
		t.Fatal(e)
	}
	if e := s.SetMCPLimits(2, 3); e != nil {
		t.Fatal(e)
	}
	if e := s.RestoreBackup(backup); e != nil {
		t.Fatal(e)
	}
	v, e := s.MCPSettings()
	if e != nil || v.Enabled || v.HasToken || !v.Confirm || v.MaxImagesPerRequest != 2 || v.DailyLimit != 3 || len(v.Folders) != 0 {
		t.Fatalf("%+v %v", v, e)
	}
}

// Settings that cannot be read do not switch the asking off.
func TestMCPConfirmUnreadableSettingsAsk(t *testing.T) {
	s := newMCPService(t)
	if loadMCPPreferences(s.store).Confirm {
		t.Fatal("on without a record")
	}
	if e := s.SetMCPEnabled(true); e != nil {
		t.Fatal(e)
	}
	if _, e := s.store.db.Exec(`UPDATE objects SET body='{"confirm":1' WHERE kind='preferences' AND id=?`, mcpPrefKey); e != nil {
		t.Fatal(e)
	}
	if p := loadMCPPreferences(s.store); !p.Confirm || p.Enabled {
		t.Fatalf("%+v", p)
	}
}
