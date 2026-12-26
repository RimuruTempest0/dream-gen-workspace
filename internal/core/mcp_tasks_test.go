package core

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// mcpTaskRelay is a counting fake upstream. answer decides the reply to the n-th
// image request (from 1): "ok", "cut" (result unknown), "bad" (refused, no
// result), "policy" (content check), "balance", "rate" (429), "auth" (401),
// "link" (a result to download).
// While hold is not nil every image request waits for it to be closed.
type mcpTaskRelay struct {
	hits     atomic.Int32
	pictures atomic.Int32
	// pictureDown makes a "link" result fail to download.
	pictureDown atomic.Bool
	answer      func(n int32) string
	hold        chan struct{}
	mu          sync.Mutex
	prompts     []string
	bodies      [][]byte
	server      *httptest.Server
}

func newMCPTaskRelay(t *testing.T, answer func(n int32) string) *mcpTaskRelay {
	t.Helper()
	r := &mcpTaskRelay{answer: answer}
	r.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		body, _ := io.ReadAll(req.Body)
		if strings.HasSuffix(req.URL.Path, "/picture.png") {
			r.pictures.Add(1)
			if r.pictureDown.Load() {
				w.WriteHeader(500)
				return
			}
			w.Header().Set("Content-Type", "image/png")
			w.Write(tinyPNG())
			return
		}
		if !strings.Contains(req.URL.Path, "/images/") {
			w.WriteHeader(404)
			return
		}
		var in struct {
			Prompt string `json:"prompt"`
		}
		_ = json.Unmarshal(body, &in)
		r.mu.Lock()
		r.prompts = append(r.prompts, in.Prompt)
		r.bodies = append(r.bodies, body)
		hold := r.hold
		r.mu.Unlock()
		n := r.hits.Add(1)
		if hold != nil {
			select {
			case <-hold:
			case <-req.Context().Done():
				return
			}
		}
		kind := "ok"
		if r.answer != nil {
			kind = r.answer(n)
		}
		w.Header().Set("Content-Type", "application/json")
		refuse := func(status int, message string) {
			w.WriteHeader(status)
			json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"message": message}})
		}
		switch kind {
		case "cut":
			w.Header().Set("Content-Length", "4096")
			w.Write([]byte(`{"data":[{"b64_json":"AAAA`))
			w.(http.Flusher).Flush()
			if c, _, e := w.(http.Hijacker).Hijack(); e == nil {
				c.Close()
			}
		case "bad":
			refuse(400, "unsupported size, see "+r.server.URL+"/v1/help with key test-key")
		case "policy":
			refuse(400, "Your request was rejected by the safety system")
		case "balance":
			refuse(402, "insufficient balance")
		case "rate":
			refuse(429, "too many requests")
		case "auth":
			refuse(401, "invalid api key")
		case "link":
			json.NewEncoder(w).Encode(map[string]any{"data": []map[string]string{{"url": r.server.URL + "/picture.png"}}})
		default:
			json.NewEncoder(w).Encode(map[string]any{"data": []map[string]string{{"b64_json": base64.StdEncoding.EncodeToString(tinyPNG())}}})
		}
	}))
	t.Cleanup(r.server.Close)
	return r
}

// openMCPTasks is a Service on dir with its queue running when start is set; the
// returned close is what a restart does.
func openMCPTasks(t *testing.T, dir string, start bool) (*Service, func()) {
	t.Helper()
	s, e := NewService(dir)
	if e != nil {
		t.Fatal(e)
	}
	var once sync.Once
	stop := func() {
		once.Do(func() {
			if start {
				s.Close()
			} else {
				s.Dispose()
			}
		})
	}
	t.Cleanup(stop)
	if start {
		s.Start(nil)
	}
	return s, stop
}

func mcpTaskSetup(t *testing.T, relay *mcpTaskRelay) (*Service, Connection) {
	t.Helper()
	s, _ := openMCPTasks(t, t.TempDir(), true)
	return s, saveConnection(t, s, relay.server.URL+"/v1")
}

func mcpTaskTool(t *testing.T, name string) mcpTool {
	t.Helper()
	for _, tool := range mcpTaskTools() {
		if tool.name == name {
			return tool
		}
	}
	t.Fatal("no tool", name)
	return mcpTool{}
}

func mcpTaskRun[T any](ctx context.Context, t *testing.T, s *Service, name string, args map[string]any) (T, *mcpError) {
	var zero T
	raw, e := json.Marshal(args)
	if e != nil {
		t.Error(e)
		return zero, nil
	}
	reply, e := mcpTaskTool(t, name).run(ctx, s, raw)
	if e != nil {
		var known *mcpError
		if !errors.As(e, &known) {
			t.Errorf("%s: an error without a code: %v", name, e)
			known = &mcpError{Code: mcpInternal, Message: e.Error()}
		}
		return zero, known
	}
	v, ok := reply.data.(T)
	if !ok {
		t.Errorf("%s answered %T", name, reply.data)
	}
	return v, nil
}

func mcpTaskOK[T any](t *testing.T, s *Service, name string, args map[string]any) T {
	t.Helper()
	v, e := mcpTaskRun[T](context.Background(), t, s, name, args)
	if e != nil {
		t.Fatalf("%s: %s %s", name, e.Code, e.Message)
	}
	return v
}

func mcpTaskRefused(t *testing.T, s *Service, name, code string, args map[string]any) *mcpError {
	t.Helper()
	_, e := mcpTaskRun[any](context.Background(), t, s, name, args)
	if e == nil || e.Code != code {
		t.Fatalf("%s %v: want %s, got %+v", name, args, code, e)
	}
	if e.Message == "" || e.NextStep == "" {
		t.Fatalf("%s: error without message or next step: %+v", name, e)
	}
	return e
}

func mcpTaskGen(id string, more ...any) map[string]any {
	args := map[string]any{"requestID": id, "prompts": []string{"a fox"}}
	for i := 0; i+1 < len(more); i += 2 {
		args[more[i].(string)] = more[i+1]
	}
	return args
}

func mcpTaskFinished(t *testing.T, s *Service, batch string) mcpBatchView {
	t.Helper()
	v := mcpTaskOK[mcpBatchView](t, s, "get_batch", map[string]any{"batchID": batch, "waitSeconds": 30})
	if !v.Done {
		t.Fatalf("batch not finished: %+v", v)
	}
	return v
}

func mcpTaskCount(s *Service) int { return len(tasksWhere(s, func(Task) bool { return true })) }

func mcpTaskUsed(t *testing.T, s *Service) int {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	n, e := s.mcpUsedTodayLocked(time.Now())
	if e != nil {
		t.Fatal(e)
	}
	return n
}

func TestMCPGenerateAndRead(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, c := mcpTaskSetup(t, relay)
	prompts := []string{"  a fox, kept as typed \n", "a crane"}
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("one", "prompts", prompts, "countPerPrompt", 2, "size", "999x777", "quality", "ultra"))
	if g.Reused || g.BatchID == "" || len(g.Images) != 4 || g.Service.ID != c.ID || g.Model != "test-image" || g.Size != "999x777" || g.Quality != "ultra" || g.UsedToday != 4 {
		t.Fatalf("%+v", g)
	}
	if g.Estimate.Images != 4 || g.Estimate.Cost != nil || g.Estimate.CostUnit != "" || g.Estimate.SecondsPerImage != nil {
		t.Fatalf("estimate = %+v", g.Estimate)
	}
	for i, image := range g.Images {
		if image.PromptIndex != i/2 || image.Status != "queued" || image.TaskID == "" {
			t.Fatalf("image %d = %+v", i, image)
		}
	}
	v := mcpTaskFinished(t, s, g.BatchID)
	if v.Counts != (mcpCounts{Succeeded: 4}) || len(v.Images) != 4 {
		t.Fatalf("%+v", v)
	}
	for i, image := range v.Images {
		if image.TaskID != g.Images[i].TaskID || image.PromptIndex != i/2 || image.SentPrompt != prompts[i/2] || image.Attempts != 1 || image.Error != nil || len(image.AssetIDs) != 1 || image.Width != 16 || image.Height != 12 {
			t.Fatalf("image %d = %+v", i, image)
		}
	}
	// Prompts reach the service exactly as given.
	if !slices.Contains(relay.prompts, prompts[0]) {
		t.Fatalf("prompts sent: %q", relay.prompts)
	}
	for _, task := range tasksWhere(s, func(Task) bool { return true }) {
		if task.Origin != originMCP {
			t.Fatal("task without the mcp origin")
		}
		var a Asset
		if e := s.store.Get("asset", task.AssetIDs[0], &a); e != nil || a.Origin != originMCP {
			t.Fatal("asset without the mcp origin", e)
		}
	}
	// Exactly the fields of the spec.
	b, _ := json.Marshal(v.Images[0])
	var fields map[string]any
	_ = json.Unmarshal(b, &fields)
	if len(fields) != 10 || fields["error"] != nil {
		t.Fatalf("fields = %s", b)
	}
}

func TestMCPSameRequestNeverPaysTwice(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, _ := mcpTaskSetup(t, relay)
	reference, e := s.saveImage(tinyPNG(), "ref.png", "reference", "", "", "ref-1")
	if e != nil {
		t.Fatal(e)
	}
	args := mcpTaskGen("same", "references", []string{reference.ID}, "countPerPrompt", 2)
	var fresh atomic.Int32
	batches := sync.Map{}
	var wg sync.WaitGroup
	for range 25 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			g, e := mcpTaskRun[mcpGenerated](context.Background(), t, s, "generate_images", args)
			if e != nil {
				t.Error(e.Code, e.Message)
				return
			}
			if !g.Reused {
				fresh.Add(1)
			}
			batches.Store(g.BatchID, true)
		}()
	}
	wg.Wait()
	n := 0
	batches.Range(func(any, any) bool { n++; return true })
	if fresh.Load() != 1 || n != 1 {
		t.Fatalf("%d fresh submissions in %d batches", fresh.Load(), n)
	}
	first := mcpTaskOK[mcpGenerated](t, s, "generate_images", args)
	mcpTaskFinished(t, s, first.BatchID)
	if relay.hits.Load() != 2 || mcpTaskCount(s) != 2 {
		t.Fatalf("%d requests, %d tasks", relay.hits.Load(), mcpTaskCount(s))
	}
	// Defaults written out are the same request.
	same := mcpTaskGen("same", "references", []string{reference.ID}, "countPerPrompt", 2, "size", "auto", "quality", "auto", "dryRun", false)
	if g := mcpTaskOK[mcpGenerated](t, s, "generate_images", same); !g.Reused || g.BatchID != first.BatchID || len(g.Images) != 2 || g.Images[0].Status != "succeeded" {
		t.Fatalf("%+v", g)
	}
	for name, other := range map[string]map[string]any{
		"prompt":  mcpTaskGen("same", "prompts", []string{"a wolf"}, "references", []string{reference.ID}, "countPerPrompt", 2),
		"count":   mcpTaskGen("same", "references", []string{reference.ID}),
		"size":    mcpTaskGen("same", "references", []string{reference.ID}, "countPerPrompt", 2, "size", "1x1"),
		"project": mcpTaskGen("same", "references", []string{reference.ID}, "countPerPrompt", 2, "projectName", "p"),
		"model":   mcpTaskGen("same", "references", []string{reference.ID}, "countPerPrompt", 2, "model", "test-image"),
	} {
		t.Log(name)
		mcpTaskRefused(t, s, "generate_images", mcpRequestConflict, other)
	}
	// The same ID in the other tool.
	mcpTaskRefused(t, s, "retry_image", mcpRequestConflict, map[string]any{"taskID": first.Images[0].TaskID, "requestID": "same"})
	// Still the first batch with the limit reached, the reference gone and
	// another service as the default.
	if e = s.SetMCPLimits(1, 1); e != nil {
		t.Fatal(e)
	}
	if e = s.store.Delete("asset", reference.ID); e != nil {
		t.Fatal(e)
	}
	other := gatewayConnection(t, s, "other", relay.server.URL+"/other/v1")
	if e = s.SetDraft(GenerateInput{ConnectionID: other.ID}); e != nil {
		t.Fatal(e)
	}
	if g := mcpTaskOK[mcpGenerated](t, s, "generate_images", args); !g.Reused || g.BatchID != first.BatchID {
		t.Fatalf("%+v", g)
	}
	if relay.hits.Load() != 2 || mcpTaskCount(s) != 2 {
		t.Fatalf("%d requests, %d tasks", relay.hits.Load(), mcpTaskCount(s))
	}
}

func TestMCPRepeatAndLimitsSurviveARestart(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	dir := t.TempDir()
	// Submitted and never sent: the queue of the next start sends it, once.
	s, stop := openMCPTasks(t, dir, false)
	saveConnection(t, s, relay.server.URL+"/v1")
	if e := s.SetMCPLimits(4, 3); e != nil {
		t.Fatal(e)
	}
	first := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("kept", "countPerPrompt", 3))
	stop()
	s, stop = openMCPTasks(t, dir, true)
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("kept", "countPerPrompt", 3))
	if !g.Reused || g.BatchID != first.BatchID {
		t.Fatalf("%+v", g)
	}
	mcpTaskFinished(t, s, g.BatchID)
	mcpTaskRefused(t, s, "generate_images", mcpDailyLimit, mcpTaskGen("more"))
	stop()
	s, _ = openMCPTasks(t, dir, true)
	if g = mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("kept", "countPerPrompt", 3)); !g.Reused || g.UsedToday != 3 {
		t.Fatalf("%+v", g)
	}
	mcpTaskRefused(t, s, "generate_images", mcpRequestConflict, mcpTaskGen("kept", "countPerPrompt", 2))
	mcpTaskRefused(t, s, "generate_images", mcpDailyLimit, mcpTaskGen("more"))
	if relay.hits.Load() != 3 || mcpTaskCount(s) != 3 {
		t.Fatalf("%d requests, %d tasks", relay.hits.Load(), mcpTaskCount(s))
	}
}

func TestMCPRepeatAfterACrashDuringTheRequest(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	dir := t.TempDir()
	s, stop := openMCPTasks(t, dir, false)
	saveConnection(t, s, relay.server.URL+"/v1")
	first := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("flying"))
	// What a crash leaves behind: the image was being sent.
	task := tasksWhere(s, func(Task) bool { return true })[0]
	task.Status, task.Diagnostic.StartedAt = "submitting", Now()
	if e := s.store.Put("task", task.ID, task); e != nil {
		t.Fatal(e)
	}
	stop()
	s, _ = openMCPTasks(t, dir, true)
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("flying"))
	if !g.Reused || g.BatchID != first.BatchID || g.UsedToday != 1 {
		t.Fatalf("%+v", g)
	}
	v := mcpTaskFinished(t, s, g.BatchID)
	if image := v.Images[0]; image.Status != "unknown" || image.Error == nil || image.Error.Code != mcpUpstreamError || !strings.Contains(image.Error.Message, "再次收费") {
		t.Fatalf("%+v %+v", image, image.Error)
	}
	if relay.hits.Load() != 0 || mcpTaskCount(s) != 1 {
		t.Fatal("sent again:", relay.hits.Load())
	}
}

func TestMCPLimitsHoldUnderConcurrency(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, _ := mcpTaskSetup(t, relay)
	if e := s.SetMCPLimits(3, 7); e != nil {
		t.Fatal(e)
	}
	mcpTaskRefused(t, s, "generate_images", mcpRequestLimit, mcpTaskGen("big", "countPerPrompt", 4))
	mcpTaskRefused(t, s, "generate_images", mcpRequestLimit, mcpTaskGen("big", "prompts", []string{"a", "b"}, "countPerPrompt", 2))
	// A count that would wrap around when multiplied.
	mcpTaskRefused(t, s, "generate_images", mcpRequestLimit, mcpTaskGen("big", "prompts", []string{"a", "b", "c", "d"}, "countPerPrompt", int64(1)<<62))
	var accepted atomic.Int32
	var wg sync.WaitGroup
	for range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, e := mcpTaskRun[mcpGenerated](context.Background(), t, s, "generate_images", mcpTaskGen(NewID(), "countPerPrompt", 2))
			switch {
			case e == nil:
				accepted.Add(1)
			case e.Code != mcpDailyLimit:
				t.Error(e.Code, e.Message)
			}
		}()
	}
	wg.Wait()
	waitFor(t, "the images", func() bool {
		return len(tasksWhere(s, func(x Task) bool { return x.Status == "succeeded" })) == 6
	})
	if accepted.Load() != 3 || relay.hits.Load() != 6 || mcpTaskCount(s) != 6 || mcpTaskUsed(t, s) != 6 {
		t.Fatalf("accepted %d, requests %d, tasks %d", accepted.Load(), relay.hits.Load(), mcpTaskCount(s))
	}
	mcpTaskRefused(t, s, "generate_images", mcpDailyLimit, mcpTaskGen("two", "countPerPrompt", 2))
	mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("last"))
	mcpTaskRefused(t, s, "generate_images", mcpDailyLimit, mcpTaskGen("over"))
}

func TestMCPDryRunKeepsNothing(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, c := mcpTaskSetup(t, relay)
	args := mcpTaskGen("look", "countPerPrompt", 2, "dryRun", true, "projectName", "Characters")
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", args)
	b, _ := json.Marshal(g)
	if g.BatchID != "" || strings.Contains(string(b), "batchID") || len(g.Images) != 0 || g.Estimate.Images != 2 || g.UsedToday != 0 || g.Service.ID != c.ID || !strings.Contains(string(b), `"cost":null`) || !strings.Contains(string(b), `"secondsPerImage":null`) {
		t.Fatalf("%s", b)
	}
	projects, _ := s.ListProjects()
	var request mcpRequest
	if mcpTaskCount(s) != 0 || len(projects) != 0 || s.store.Get(mcpRequestKind, "look", &request) == nil || relay.hits.Load() != 0 {
		t.Fatal("a dry run left something behind")
	}
	// It did not use up the request ID.
	if g = mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("look")); g.Reused {
		t.Fatal("reused after a dry run")
	}
	mcpTaskFinished(t, s, g.BatchID)
	// The measured time is used once there is one.
	if g = mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("look2", "dryRun", true)); g.Estimate.SecondsPerImage == nil {
		t.Fatalf("%+v", g.Estimate)
	}
	if e := s.SetMCPLimits(4, 1); e != nil {
		t.Fatal(e)
	}
	mcpTaskRefused(t, s, "generate_images", mcpDailyLimit, mcpTaskGen("look3", "dryRun", true))
}

func TestMCPGenerateRefusals(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, _ := openMCPTasks(t, t.TempDir(), true)
	mcpTaskRefused(t, s, "generate_images", mcpNotReady, mcpTaskGen("x"))
	llm, e := s.SaveConnection(ConnectionInput{Kind: "llm", Name: "L", BaseURL: relay.server.URL + "/v1", Model: "m", Key: "k"})
	if e != nil {
		t.Fatal(e)
	}
	mcpTaskRefused(t, s, "generate_images", mcpNotReady, mcpTaskGen("x"))
	saveConnection(t, s, relay.server.URL+"/v1")
	for name, args := range map[string]map[string]any{
		"no requestID":   mcpTaskGen(""),
		"long requestID": mcpTaskGen(strings.Repeat("号", 129)),
		"no prompts":     mcpTaskGen("x", "prompts", []string{}),
		"blank prompt":   mcpTaskGen("x", "prompts", []string{" \n"}),
		"long prompt":    mcpTaskGen("x", "prompts", []string{strings.Repeat("a", 32001)}),
		"zero count":     mcpTaskGen("x", "countPerPrompt", 0),
		"five refs":      mcpTaskGen("x", "references", []string{"a", "b", "c", "d", "e"}),
		"long size":      mcpTaskGen("x", "size", strings.Repeat("a", 65)),
		"llm service":    mcpTaskGen("x", "serviceID", llm.ID),
		"no service":     mcpTaskGen("x", "serviceID", "nothing"),
		"unknown field":  mcpTaskGen("x", "seed", 1),
	} {
		t.Log(name)
		mcpTaskRefused(t, s, "generate_images", mcpInvalidArgument, args)
	}
	mcpTaskRefused(t, s, "generate_images", mcpNotFound, mcpTaskGen("x", "references", []string{"nothing"}, "projectName", "Never"))
	projects, _ := s.ListProjects()
	if mcpTaskCount(s) != 0 || len(projects) != 0 || relay.hits.Load() != 0 {
		t.Fatal("a refused request left something behind")
	}
	// 128 characters of any script are accepted.
	mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen(strings.Repeat("号", 128)))
}

func TestMCPProjectByName(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, _ := mcpTaskSetup(t, relay)
	a := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("a", "projectName", "Characters"))
	b := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("b", "projectName", "Characters"))
	mcpTaskFinished(t, s, a.BatchID)
	mcpTaskFinished(t, s, b.BatchID)
	projects, _ := s.ListProjects()
	if len(projects) != 1 || projects[0].Name != "Characters" {
		t.Fatalf("%+v", projects)
	}
	if n := len(tasksWhere(s, func(x Task) bool { return x.ProjectID == projects[0].ID })); n != 2 {
		t.Fatal("tasks in the project:", n)
	}
}

func TestMCPAutomaticAttemptsAreOneImage(t *testing.T) {
	relay := newMCPTaskRelay(t, func(n int32) string {
		if n == 1 {
			return "cut"
		}
		return "ok"
	})
	s, _ := mcpTaskSetup(t, relay)
	if e := s.SetMCPLimits(1, 1); e != nil {
		t.Fatal(e)
	}
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("auto"))
	v := mcpTaskFinished(t, s, g.BatchID)
	image := v.Images[0]
	if len(v.Images) != 1 || v.Counts != (mcpCounts{Succeeded: 1}) || image.Attempts != 2 || image.Status != "succeeded" || image.Error != nil || image.TaskID == g.Images[0].TaskID {
		t.Fatalf("%+v", v)
	}
	// The automatic attempt went out past the limit and counts towards it.
	if relay.hits.Load() != 2 || mcpTaskUsed(t, s) != 2 {
		t.Fatal(relay.hits.Load(), mcpTaskUsed(t, s))
	}
	mcpTaskRefused(t, s, "generate_images", mcpDailyLimit, mcpTaskGen("next"))
	// A repeated request reports the newest attempt.
	if again := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("auto")); again.Images[0].TaskID != image.TaskID || again.Images[0].Status != "succeeded" {
		t.Fatalf("%+v", again)
	}
	// The first attempt's ID still names the image: it has succeeded.
	mcpTaskRefused(t, s, "retry_image", mcpNotRetryable, map[string]any{"taskID": g.Images[0].TaskID, "requestID": "r"})
	// The app exited between saving the attempt and the link to it.
	var first Task
	if e := s.store.Get("task", g.Images[0].TaskID, &first); e != nil {
		t.Fatal(e)
	}
	first.AutoRetriedAs = ""
	if e := s.store.Put("task", first.ID, first); e != nil {
		t.Fatal(e)
	}
	if v = mcpTaskFinished(t, s, g.BatchID); v.Images[0].TaskID != image.TaskID || v.Images[0].Attempts != 2 {
		t.Fatalf("%+v", v.Images[0])
	}
}

func TestMCPFailuresSayWhyWithoutAddresses(t *testing.T) {
	var kind atomic.Value
	relay := newMCPTaskRelay(t, func(int32) string { return kind.Load().(string) })
	s, _ := mcpTaskSetup(t, relay)
	host := strings.TrimPrefix(relay.server.URL, "http://")
	check := func(id, code string, attempts int) *mcpError {
		t.Helper()
		g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen(id))
		v := mcpTaskFinished(t, s, g.BatchID)
		image := v.Images[0]
		if image.Status != "failed" || image.Attempts != attempts || image.Error == nil || image.Error.Code != code || v.Counts.Failed != 1 {
			t.Fatalf("%s: %+v %+v", id, image, image.Error)
		}
		b, _ := json.Marshal(v)
		for _, bad := range []string{host, "test-key", "http://"} {
			if strings.Contains(string(b), bad) {
				t.Fatalf("%s: %q in %s", id, bad, b)
			}
		}
		return image.Error
	}
	kind.Store("bad")
	if e := check("bad", mcpUpstreamError, 1); e.Retryable || !strings.Contains(e.Message, "unsupported size") {
		t.Fatalf("%+v", e)
	}
	kind.Store("balance")
	check("balance", mcpUpstreamError, 1)
	// Refused, resent once unchanged, and refused again: one image, two attempts.
	kind.Store("policy")
	if e := check("policy", mcpContentRefused, 2); e.Retryable {
		t.Fatalf("%+v", e)
	}
}

func TestMCPWaitingHoldsNoLockAndEndsOnCancel(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	relay.hold = make(chan struct{})
	s, _ := mcpTaskSetup(t, relay)
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("slow"))
	waitFor(t, "the request", func() bool { return relay.hits.Load() == 1 })
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	got := make(chan mcpBatchView, 1)
	wait := func(ctx context.Context) {
		v, e := mcpTaskRun[mcpBatchView](ctx, t, s, "get_batch", map[string]any{"batchID": g.BatchID, "waitSeconds": 50})
		if e != nil {
			t.Error(e.Message)
		}
		got <- v
	}
	go wait(ctx)
	time.Sleep(2 * mcpWaitPoll)
	select {
	case v := <-got:
		t.Fatalf("did not wait: %+v", v)
	default:
	}
	// Other work goes on while it waits.
	started := time.Now()
	mcpTaskOK[mcpRecent](t, s, "list_recent_batches", nil)
	mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("meanwhile", "dryRun", true))
	if time.Since(started) > 3*time.Second {
		t.Fatal("blocked by a waiting get_batch")
	}
	cancel()
	select {
	case v := <-got:
		if v.Done || v.Counts.Active != 1 {
			t.Fatalf("%+v", v)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("still waiting after the call was cancelled")
	}
	// Without waitSeconds it answers at once.
	if v := mcpTaskOK[mcpBatchView](t, s, "get_batch", map[string]any{"batchID": g.BatchID}); v.Done {
		t.Fatalf("%+v", v)
	}
	go wait(context.Background())
	time.Sleep(mcpWaitPoll)
	close(relay.hold)
	select {
	case v := <-got:
		if !v.Done || v.Counts.Succeeded != 1 {
			t.Fatalf("%+v", v)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("did not return when the batch ended")
	}
	mcpTaskRefused(t, s, "get_batch", mcpInvalidArgument, map[string]any{"batchID": g.BatchID, "waitSeconds": 51})
	mcpTaskRefused(t, s, "get_batch", mcpInvalidArgument, map[string]any{"batchID": ""})
}

func TestMCPOnlyItsOwnBatches(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, c := mcpTaskSetup(t, relay)
	batch, e := s.Submit(request(c))
	if e != nil {
		t.Fatal(e)
	}
	own := tasksWhere(s, func(x Task) bool { return x.BatchID == batch })[0]
	mcpTaskRefused(t, s, "get_batch", mcpNotFound, map[string]any{"batchID": batch})
	mcpTaskRefused(t, s, "cancel_batch", mcpNotFound, map[string]any{"batchID": batch})
	mcpTaskRefused(t, s, "retry_image", mcpNotFound, map[string]any{"taskID": own.ID, "requestID": "a"})
	mcpTaskRefused(t, s, "retry_image", mcpNotFound, map[string]any{"taskID": "nothing", "requestID": "a"})
	if v := mcpTaskOK[mcpRecent](t, s, "list_recent_batches", nil); len(v.Batches) != 0 {
		t.Fatalf("%+v", v)
	}
}

func TestMCPCancelBatch(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	relay.hold = make(chan struct{})
	s, _ := mcpTaskSetup(t, relay)
	if e := s.SetImageConcurrency(1); e != nil {
		t.Fatal(e)
	}
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("stop", "countPerPrompt", 3))
	waitFor(t, "the request", func() bool { return relay.hits.Load() == 1 })
	out := mcpTaskOK[mcpCancelled](t, s, "cancel_batch", map[string]any{"batchID": g.BatchID})
	if out.Canceled != 2 || out.Aborted != 1 || out.TooLate != 0 || !strings.Contains(out.Note, "收费") {
		t.Fatalf("%+v", out)
	}
	v := mcpTaskFinished(t, s, g.BatchID)
	for _, image := range v.Images {
		if image.Status != "canceled" {
			t.Fatalf("%+v", image)
		}
	}
	close(relay.hold)
	if out = mcpTaskOK[mcpCancelled](t, s, "cancel_batch", map[string]any{"batchID": g.BatchID}); out.Canceled != 0 || out.Aborted != 0 || out.TooLate != 0 || out.AlreadyEnded != 3 {
		t.Fatalf("%+v", out)
	}
	// The two that were never sent no longer count.
	if relay.hits.Load() != 1 || mcpTaskUsed(t, s) != 1 {
		t.Fatal(relay.hits.Load(), mcpTaskUsed(t, s))
	}
}

// An async job accepted before a restart waits as "queued" but was sent.
func TestMCPCancelOfAnAcceptedJobSaysItWasSent(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, _ := openMCPTasks(t, t.TempDir(), false)
	saveConnection(t, s, relay.server.URL+"/v1")
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("job"))
	task := tasksWhere(s, func(Task) bool { return true })[0]
	task.Diagnostic.StartedAt, task.Diagnostic.UpstreamJobID = Now(), "job-1"
	if e := s.store.Put("task", task.ID, task); e != nil {
		t.Fatal(e)
	}
	out := mcpTaskOK[mcpCancelled](t, s, "cancel_batch", map[string]any{"batchID": g.BatchID})
	if out.Aborted != 1 || out.Canceled != 0 || mcpTaskUsed(t, s) != 1 {
		t.Fatalf("%+v", out)
	}
}

// While a refused prompt is being rewritten, what was sent is still the old one.
func TestMCPSentPromptOfAHeldAttempt(t *testing.T) {
	s := testService(t)
	chain := []Task{{ID: "a", Status: "failed", Prompt: "sent"}, {ID: "b", Status: "queued", Prompt: "not sent yet", Rewording: true}}
	if v := s.mcpImageLocked(chain, 0, nil); v.SentPrompt != "sent" || v.TaskID != "b" || v.Attempts != 2 || v.AssetIDs == nil {
		t.Fatalf("%+v", v)
	}
	chain[1].Rewording = false
	if v := s.mcpImageLocked(chain, 0, nil); v.SentPrompt != "not sent yet" {
		t.Fatalf("%+v", v)
	}
}

func TestMCPRetryGeneratesOnce(t *testing.T) {
	var kind atomic.Value
	kind.Store("bad")
	relay := newMCPTaskRelay(t, func(int32) string { return kind.Load().(string) })
	dir := t.TempDir()
	s, stop := openMCPTasks(t, dir, true)
	saveConnection(t, s, relay.server.URL+"/v1")
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g", "prompts", []string{"a", "b"}, "projectName", "Gone"))
	mcpTaskFinished(t, s, g.BatchID)
	old := g.Images[1].TaskID
	projects, _ := s.ListProjects()
	if e := s.DeleteProject(projects[0].ID); e != nil {
		t.Fatal(e)
	}
	if e := s.SetMCPLimits(4, 2); e != nil {
		t.Fatal(e)
	}
	mcpTaskRefused(t, s, "retry_image", mcpDailyLimit, map[string]any{"taskID": old, "requestID": "r"})
	if e := s.SetMCPLimits(4, 3); e != nil {
		t.Fatal(e)
	}
	kind.Store("ok")
	args := map[string]any{"taskID": old, "requestID": "r"}
	var wg sync.WaitGroup
	answers := sync.Map{}
	for range 15 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			out, e := mcpTaskRun[mcpRetried](context.Background(), t, s, "retry_image", args)
			if e != nil {
				t.Error(e.Code, e.Message)
			}
			answers.Store(out, true)
		}()
	}
	wg.Wait()
	n := 0
	answers.Range(func(any, any) bool { n++; return true })
	out := mcpTaskOK[mcpRetried](t, s, "retry_image", args)
	if n != 1 || !out.Charged || out.BatchID == g.BatchID || out.TaskID == old {
		t.Fatalf("%d different answers; %+v", n, out)
	}
	v := mcpTaskFinished(t, s, out.BatchID)
	if len(v.Images) != 1 || v.Images[0].TaskID != out.TaskID || v.Images[0].Status != "succeeded" || v.Images[0].PromptIndex != 1 || v.Images[0].SentPrompt != "b" || v.Images[0].Attempts != 1 {
		t.Fatalf("%+v", v)
	}
	if relay.hits.Load() != 3 || mcpTaskCount(s) != 3 || mcpTaskUsed(t, s) != 3 {
		t.Fatal(relay.hits.Load(), mcpTaskCount(s), mcpTaskUsed(t, s))
	}
	stop()
	s, _ = openMCPTasks(t, dir, true)
	if again := mcpTaskOK[mcpRetried](t, s, "retry_image", args); again != out {
		t.Fatalf("after a restart: %+v", again)
	}
	mcpTaskRefused(t, s, "retry_image", mcpRequestConflict, map[string]any{"taskID": g.Images[0].TaskID, "requestID": "r"})
	mcpTaskRefused(t, s, "generate_images", mcpRequestConflict, mcpTaskGen("r"))
	// The old ID under a new request ID is the same image, which has succeeded.
	if e := s.SetMCPLimits(4, 20); e != nil {
		t.Fatal(e)
	}
	mcpTaskRefused(t, s, "retry_image", mcpNotRetryable, map[string]any{"taskID": old, "requestID": "r2"})
	if relay.hits.Load() != 3 || mcpTaskCount(s) != 3 {
		t.Fatal(relay.hits.Load(), mcpTaskCount(s))
	}
	// A cancelled or unknown image is generated again too.
	for _, status := range []string{"canceled", "unknown"} {
		var task Task
		if e := s.store.Get("task", out.TaskID, &task); e != nil {
			t.Fatal(e)
		}
		task.Status = status
		if e := s.store.Put("task", task.ID, task); e != nil {
			t.Fatal(e)
		}
		next := mcpTaskOK[mcpRetried](t, s, "retry_image", map[string]any{"taskID": old, "requestID": status})
		if !next.Charged || next.TaskID == out.TaskID {
			t.Fatalf("%s: %+v", status, next)
		}
		mcpTaskFinished(t, s, next.BatchID)
		out = next
	}
	if relay.hits.Load() != 5 {
		t.Fatal(relay.hits.Load())
	}
}

func TestMCPRetryOfAFailedDownloadOnlyDownloads(t *testing.T) {
	delays := autoDownloadDelays
	autoDownloadDelays = nil
	t.Cleanup(func() { autoDownloadDelays = delays })
	relay := newMCPTaskRelay(t, func(int32) string { return "link" })
	relay.pictureDown.Store(true)
	s, _ := mcpTaskSetup(t, relay)
	if e := s.SetMCPLimits(1, 1); e != nil {
		t.Fatal(e)
	}
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("d"))
	v := mcpTaskFinished(t, s, g.BatchID)
	image := v.Images[0]
	if image.Status != "download_failed" || image.Error == nil || v.Counts.Failed != 1 || strings.Contains(image.Error.Message, "picture.png") {
		t.Fatalf("%+v %+v", image, image.Error)
	}
	relay.pictureDown.Store(false)
	// The limit is used up: a download costs nothing and goes ahead.
	args := map[string]any{"taskID": image.TaskID, "requestID": "again"}
	out := mcpTaskOK[mcpRetried](t, s, "retry_image", args)
	if out.Charged || out.BatchID != g.BatchID || out.TaskID != image.TaskID {
		t.Fatalf("%+v", out)
	}
	if v = mcpTaskFinished(t, s, g.BatchID); v.Images[0].Status != "succeeded" {
		t.Fatalf("%+v", v)
	}
	if again := mcpTaskOK[mcpRetried](t, s, "retry_image", args); again != out {
		t.Fatalf("%+v", again)
	}
	if relay.hits.Load() != 1 || mcpTaskCount(s) != 1 {
		t.Fatal("generated again:", relay.hits.Load())
	}
}

func TestMCPRetryOfAPausedImageContinuesIt(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	dir := t.TempDir()
	s, stop := openMCPTasks(t, dir, false)
	saveConnection(t, s, relay.server.URL+"/v1")
	if e := s.SetMCPLimits(1, 1); e != nil {
		t.Fatal(e)
	}
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("p"))
	s.StopAllQueued()
	v := mcpTaskOK[mcpBatchView](t, s, "get_batch", map[string]any{"batchID": g.BatchID, "waitSeconds": 30})
	if image := v.Images[0]; !v.Done || v.Counts.Blocked != 1 || image.Status != "blocked" || image.Error == nil || !strings.Contains(image.Error.Message, "retry_image") {
		t.Fatalf("%+v", v)
	}
	args := map[string]any{"taskID": g.Images[0].TaskID, "requestID": "go"}
	out := mcpTaskOK[mcpRetried](t, s, "retry_image", args)
	if out.Charged || out.BatchID != g.BatchID || out.TaskID != g.Images[0].TaskID {
		t.Fatalf("%+v", out)
	}
	stop()
	s, _ = openMCPTasks(t, dir, true)
	if v = mcpTaskFinished(t, s, g.BatchID); v.Images[0].Status != "succeeded" {
		t.Fatalf("%+v", v)
	}
	if again := mcpTaskOK[mcpRetried](t, s, "retry_image", args); again != out {
		t.Fatalf("%+v", again)
	}
	if relay.hits.Load() != 1 || mcpTaskCount(s) != 1 {
		t.Fatal(relay.hits.Load(), mcpTaskCount(s))
	}
}

func TestMCPRecentBatches(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, c := mcpTaskSetup(t, relay)
	if _, e := s.Submit(request(c)); e != nil {
		t.Fatal(e)
	}
	long := strings.Repeat("长", 100)
	first := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("1", "prompts", []string{long}))
	mcpTaskFinished(t, s, first.BatchID)
	time.Sleep(20 * time.Millisecond)
	second := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("2", "countPerPrompt", 2))
	mcpTaskFinished(t, s, second.BatchID)
	v := mcpTaskOK[mcpRecent](t, s, "list_recent_batches", nil)
	if len(v.Batches) != 2 || v.Batches[0].BatchID != second.BatchID || v.Batches[1].Prompt != strings.Repeat("长", 80) || v.Batches[0].Counts.Succeeded != 2 || len(v.Batches[0].AssetIDs) != 2 {
		t.Fatalf("%+v", v)
	}
	if _, e := time.Parse(time.RFC3339, v.Batches[0].CreatedAt); e != nil {
		t.Fatal(e)
	}
	if v = mcpTaskOK[mcpRecent](t, s, "list_recent_batches", map[string]any{"limit": 1}); len(v.Batches) != 1 || v.Batches[0].BatchID != second.BatchID {
		t.Fatalf("%+v", v)
	}
	for _, limit := range []int{0, 51} {
		mcpTaskRefused(t, s, "list_recent_batches", mcpInvalidArgument, map[string]any{"limit": limit})
	}
}

func TestMCPRequestsFollowTheDataFolder(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, _ := mcpTaskSetup(t, relay)
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("moved"))
	mcpTaskFinished(t, s, g.BatchID)
	target := t.TempDir()
	if e := s.ChangeDataDirectory(target, func(string) error { return nil }); e != nil {
		t.Fatal(e)
	}
	if again := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("moved")); !again.Reused || again.BatchID != g.BatchID || again.UsedToday != 1 {
		t.Fatalf("%+v", again)
	}
	mcpTaskFinished(t, s, g.BatchID)
	if relay.hits.Load() != 1 {
		t.Fatal(relay.hits.Load())
	}
}

func TestMCPTaskToolAnnotations(t *testing.T) {
	want := map[string][2]bool{"generate_images": {false, true}, "get_batch": {true, false}, "cancel_batch": {false, false}, "retry_image": {false, true}, "list_recent_batches": {true, false}}
	tools := mcpTaskTools()
	if len(tools) != len(want) {
		t.Fatal(len(tools))
	}
	for _, tool := range tools {
		if got := [2]bool{tool.readOnly, tool.openWorld}; got != want[tool.name] || tool.schema["additionalProperties"] != false {
			t.Errorf("%s: %v", tool.name, got)
		}
		if tool.openWorld && !strings.Contains(tool.description, "费用") {
			t.Errorf("%s does not say it costs money", tool.name)
		}
	}
}

// ---- interface retries, earlier charges, dead ends --------------------------

// mcpTaskKinds is a relay answering kinds in turn and "ok" after them.
func mcpTaskKinds(t *testing.T, kinds ...string) *mcpTaskRelay {
	return newMCPTaskRelay(t, func(n int32) string {
		if int(n) <= len(kinds) {
			return kinds[n-1]
		}
		return "ok"
	})
}

func mcpTaskNewest(v mcpImageView, out mcpRetried) bool {
	b, _ := json.Marshal(v.Error.Details)
	return !v.Error.Retryable && strings.Contains(v.Error.NextStep, "get_batch") && string(b) == `{"batchID":"`+out.BatchID+`","taskID":"`+out.TaskID+`"}`
}

func TestMCPInterfaceRetryIsSeenByTheTools(t *testing.T) {
	relay := mcpTaskKinds(t, "ok", "cut", "bad")
	s, _ := mcpTaskSetup(t, relay)
	if e := s.SetImageConcurrency(1); e != nil {
		t.Fatal(e)
	}
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g", "prompts", []string{"a", "b"}))
	// Which of the two is sent first is not fixed: take the one that failed.
	before := mcpTaskFinished(t, s, g.BatchID)
	at := slices.IndexFunc(before.Images, func(i mcpImageView) bool { return i.Status == "failed" })
	if at < 0 || before.Images[at].Attempts != 2 {
		t.Fatalf("%+v", before)
	}
	old, first, prompt := before.Images[at], g.Images[at].TaskID, []string{"a", "b"}[at]
	// 重新生成 on the first attempt in the interface: the link starts at the newest.
	batch, e := s.Retry(first)
	if e != nil {
		t.Fatal(e)
	}
	v := mcpTaskFinished(t, s, batch)
	if len(v.Images) != 1 || v.Images[0].Status != "succeeded" || v.Images[0].PromptIndex != at || v.Images[0].SentPrompt != prompt {
		t.Fatalf("%+v", v)
	}
	fresh := mcpRetried{BatchID: batch, TaskID: v.Images[0].TaskID}
	if n := len(tasksWhere(s, func(x Task) bool { return x.BatchID == batch && x.Origin == originMCP })); n != 1 || mcpTaskUsed(t, s) != 4 {
		t.Fatal("origin lost or not counted", n, mcpTaskUsed(t, s))
	}
	if image := mcpTaskFinished(t, s, g.BatchID).Images[at]; image.Status != "failed" || image.Error == nil || !mcpTaskNewest(image, fresh) {
		t.Fatalf("%+v %+v", image, image.Error)
	}
	for _, id := range []string{first, old.TaskID} {
		refused := mcpTaskRefused(t, s, "retry_image", mcpNotRetryable, map[string]any{"taskID": id, "requestID": "r-" + id})
		if b, _ := json.Marshal(refused.Details); string(b) != `{"batchID":"`+batch+`","taskID":"`+fresh.TaskID+`"}` {
			t.Fatalf("%s", b)
		}
	}
	if recent := mcpTaskOK[mcpRecent](t, s, "list_recent_batches", nil); len(recent.Batches) != 2 || recent.Batches[0].BatchID != batch {
		t.Fatalf("%+v", recent)
	}
	// Once more in the interface, on an image that now exists: another picture of
	// its own, readable, and the current attempt stays the one that succeeded.
	again, e := s.Retry(old.TaskID)
	if e != nil {
		t.Fatal(e)
	}
	mcpTaskFinished(t, s, again)
	mcpTaskRefused(t, s, "retry_image", mcpNotRetryable, map[string]any{"taskID": old.TaskID, "requestID": "still"})
	if relay.hits.Load() != 5 || mcpTaskCount(s) != 5 {
		t.Fatal(relay.hits.Load(), mcpTaskCount(s))
	}
}

// An interface retry that fails too is what retry_image then works on.
func TestMCPRetryAfterAFailedInterfaceRetry(t *testing.T) {
	relay := mcpTaskKinds(t, "bad", "bad")
	s, _ := mcpTaskSetup(t, relay)
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g"))
	mcpTaskFinished(t, s, g.BatchID)
	batch, e := s.Retry(g.Images[0].TaskID)
	if e != nil {
		t.Fatal(e)
	}
	second := mcpTaskFinished(t, s, batch).Images[0]
	out := mcpTaskOK[mcpRetried](t, s, "retry_image", map[string]any{"taskID": g.Images[0].TaskID, "requestID": "r"})
	mcpTaskFinished(t, s, out.BatchID)
	var link mcpRetryLink
	if e = s.store.Get(mcpRetryKind, second.TaskID, &link); e != nil || link.TaskID != out.TaskID {
		t.Fatal("not linked from the newest attempt", e, link)
	}
	if relay.hits.Load() != 3 {
		t.Fatal(relay.hits.Load())
	}
}

func TestMCPEarlierChargeIsReported(t *testing.T) {
	const charged = "可能已经扣费"
	t.Run("failed after unknown", func(t *testing.T) {
		s, _ := mcpTaskSetup(t, mcpTaskKinds(t, "cut", "bad"))
		g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g"))
		image := mcpTaskFinished(t, s, g.BatchID).Images[0]
		if image.Status != "failed" || image.Attempts != 2 || !strings.Contains(image.Error.Message, charged) || !strings.Contains(image.Error.Message, "unsupported size") || image.Error.Retryable || !strings.Contains(image.Error.NextStep, "扣费记录") || !strings.Contains(image.Error.NextStep, "原样重试") {
			t.Fatalf("%+v %+v", image, image.Error)
		}
	})
	t.Run("refused after unknown", func(t *testing.T) {
		s, _ := mcpTaskSetup(t, mcpTaskKinds(t, "cut", "policy", "policy"))
		g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g"))
		image := mcpTaskFinished(t, s, g.BatchID).Images[0]
		if image.Error.Code != mcpContentRefused || !strings.Contains(image.Error.Message, charged) || !strings.Contains(image.Error.NextStep, "扣费记录") || !strings.Contains(image.Error.NextStep, "改写") {
			t.Fatalf("%+v %+v", image, image.Error)
		}
	})
	for _, how := range []string{"canceled", "blocked"} {
		t.Run("unsent attempt "+how+" after unknown", func(t *testing.T) {
			relay := mcpTaskKinds(t, "cut")
			s, _ := openMCPTasks(t, t.TempDir(), false)
			saveConnection(t, s, relay.server.URL+"/v1")
			g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g"))
			s.stepNext()
			if mcpTaskCount(s) != 2 {
				t.Fatal("no automatic attempt")
			}
			if how == "blocked" {
				s.StopAllQueued()
			} else {
				out := mcpTaskOK[mcpCancelled](t, s, "cancel_batch", map[string]any{"batchID": g.BatchID})
				if out.Canceled != 1 || out.Aborted != 0 || !strings.Contains(out.Note, charged) || strings.Contains(out.Note, "不收费") {
					t.Fatalf("%+v", out)
				}
			}
			image := mcpTaskOK[mcpBatchView](t, s, "get_batch", map[string]any{"batchID": g.BatchID}).Images[0]
			if image.Status != how || image.Error == nil || !strings.Contains(image.Error.Message, charged) || image.Error.Retryable {
				t.Fatalf("%+v %+v", image, image.Error)
			}
		})
	}
	t.Run("cancelled in flight", func(t *testing.T) {
		relay := newMCPTaskRelay(t, nil)
		relay.hold = make(chan struct{})
		defer close(relay.hold)
		s, _ := mcpTaskSetup(t, relay)
		g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g"))
		waitFor(t, "the request", func() bool { return relay.hits.Load() == 1 })
		mcpTaskOK[mcpCancelled](t, s, "cancel_batch", map[string]any{"batchID": g.BatchID})
		image := mcpTaskFinished(t, s, g.BatchID).Images[0]
		if image.Status != "canceled" || image.Error == nil || strings.Count(image.Error.Message, charged) != 1 || image.Error.Retryable || !strings.Contains(image.Error.NextStep, "扣费记录") {
			t.Fatalf("%+v %+v", image, image.Error)
		}
	})
}

func TestMCPWhatIsWorthRetrying(t *testing.T) {
	for kind, want := range map[string]struct {
		status    string
		retryable bool
		next      string
	}{
		"cut":     {"unknown", false, "扣费记录"},
		"bad":     {"failed", false, "原样重试"},
		"rate":    {"failed", true, "retry_image"},
		"balance": {"failed", true, "余额"},
		"auth":    {"failed", true, "Key"},
	} {
		s, _ := mcpTaskSetup(t, newMCPTaskRelay(t, func(int32) string { return kind }))
		g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g"))
		image := mcpTaskFinished(t, s, g.BatchID).Images[0]
		if image.Status != want.status || image.Error == nil || image.Error.Retryable != want.retryable || !strings.Contains(image.Error.NextStep, want.next) {
			t.Errorf("%s: %s %+v", kind, image.Status, image.Error)
		}
	}
}

// The resend after a content refusal is saved with its link and its rewording in
// one commit: nothing is left to a second write.
func TestMCPRewordedResend(t *testing.T) {
	relay := mcpTaskKinds(t, "policy", "policy")
	s, _ := mcpTaskSetup(t, relay)
	rewordingLLM(t, s, "a painted fox")
	if _, e := s.store.db.Exec(`CREATE TABLE inserted(body TEXT); CREATE TRIGGER inserted_task AFTER INSERT ON objects WHEN new.kind='task' BEGIN INSERT INTO inserted VALUES(new.body); END`); e != nil {
		t.Fatal(e)
	}
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g"))
	v := mcpTaskFinished(t, s, g.BatchID)
	image := v.Images[0]
	if len(v.Images) != 1 || image.Status != "succeeded" || image.Attempts != 3 || image.SentPrompt != "a painted fox" || image.Error != nil {
		t.Fatalf("%+v %+v", image, image.Error)
	}
	rows, e := s.store.db.Query(`SELECT body FROM inserted`)
	if e != nil {
		t.Fatal(e)
	}
	defer rows.Close()
	inserted := []Task{}
	for rows.Next() {
		var body string
		var task Task
		if e = rows.Scan(&body); e != nil {
			t.Fatal(e)
		}
		if e = json.Unmarshal([]byte(body), &task); e != nil {
			t.Fatal(e)
		}
		inserted = append(inserted, task)
	}
	if len(inserted) != 3 || inserted[1].PolicyRetryOf != inserted[0].ID || inserted[1].PolicyStep != 1 || inserted[1].Rewording || inserted[2].PolicyRetryOf != inserted[1].ID || inserted[2].PolicyStep != 2 || !inserted[2].Rewording {
		t.Fatalf("%+v", inserted)
	}
}

func TestMCPChainFollowsEitherLink(t *testing.T) {
	for name, tasks := range map[string][]Task{
		"policy link":     {{ID: "a", PolicyRetriedAs: "b"}, {ID: "b"}},
		"policy fallback": {{ID: "a"}, {ID: "b", PolicyRetryOf: "a"}},
		"auto link":       {{ID: "a", AutoRetriedAs: "b"}, {ID: "b"}},
		"auto fallback":   {{ID: "a"}, {ID: "b", AutoRetryOf: "a"}},
	} {
		chain := mcpChain(map[string]Task{"a": tasks[0], "b": tasks[1]}, "a")
		if len(chain) != 2 || chain[1].ID != "b" {
			t.Errorf("%s: %+v", name, chain)
		}
	}
}

func TestMCPElapsedSeconds(t *testing.T) {
	s := testService(t)
	done := Task{ID: "a", Status: "succeeded", Diagnostic: GenerationDiagnostic{ElapsedMS: 31900}}
	if v := s.mcpImageLocked([]Task{done}, 0, nil); v.ElapsedSeconds != 31 {
		t.Fatal(v.ElapsedSeconds)
	}
	running := Task{ID: "b", Status: "running", Diagnostic: GenerationDiagnostic{StartedAt: time.Now().Add(-90 * time.Second).UTC().Format(storedTime)}}
	if v := s.mcpImageLocked([]Task{running}, 0, nil); v.ElapsedSeconds < 90 || v.ElapsedSeconds > 100 {
		t.Fatal(v.ElapsedSeconds)
	}
}

func TestMCPRetryOfAPausedImageThatCannotContinue(t *testing.T) {
	for _, how := range []string{"deleted", "moved"} {
		relay := newMCPTaskRelay(t, nil)
		s, _ := openMCPTasks(t, t.TempDir(), false)
		c := saveConnection(t, s, relay.server.URL+"/v1")
		g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g"))
		s.StopAllQueued()
		var e error
		if how == "deleted" {
			e = s.store.Delete("connection", c.ID)
		} else {
			_, e = s.SaveConnection(ConnectionInput{ID: c.ID, Name: c.Name, BaseURL: relay.server.URL + "/moved/v1", Model: c.Model, Key: "test-key"})
		}
		if e != nil {
			t.Fatal(e)
		}
		image := mcpTaskOK[mcpBatchView](t, s, "get_batch", map[string]any{"batchID": g.BatchID}).Images[0]
		if image.Status != "blocked" || image.Error.Retryable || !strings.Contains(image.Error.NextStep, "cancel_batch") || strings.Contains(image.Error.Message, "retry_image") {
			t.Fatalf("%s: %+v", how, image.Error)
		}
		refused := mcpTaskRefused(t, s, "retry_image", mcpNotRetryable, map[string]any{"taskID": image.TaskID, "requestID": "go"})
		if !strings.Contains(refused.NextStep, "cancel_batch") {
			t.Fatalf("%s: %+v", how, refused)
		}
	}
}

// A resume that fails is not remembered: the same requestID then really resumes.
func TestMCPAFailedResumeIsNotRemembered(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, _ := openMCPTasks(t, t.TempDir(), false)
	c := saveConnection(t, s, relay.server.URL+"/v1")
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g"))
	s.StopAllQueued()
	var saved Connection
	if e := s.store.Get("connection", c.ID, &saved); e != nil {
		t.Fatal(e)
	}
	secret := filepath.Join(s.store.Root, "secrets", saved.Credential+".bin")
	sealed, e := os.ReadFile(secret)
	if e != nil {
		t.Fatal(e)
	}
	if e = os.Remove(secret); e != nil {
		t.Fatal(e)
	}
	args := map[string]any{"taskID": g.Images[0].TaskID, "requestID": "go"}
	mcpTaskRefused(t, s, "retry_image", mcpNotReady, args)
	if e = os.WriteFile(secret, sealed, 0o600); e != nil {
		t.Fatal(e)
	}
	mcpTaskOK[mcpRetried](t, s, "retry_image", args)
	if got := tasksWhere(s, func(Task) bool { return true })[0].Status; got != "queued" {
		t.Fatal("not resumed:", got)
	}
}

func TestMCPFailedDownloadWithoutLinks(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, _ := openMCPTasks(t, t.TempDir(), false)
	saveConnection(t, s, relay.server.URL+"/v1")
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g"))
	task := tasksWhere(s, func(Task) bool { return true })[0]
	task.Status, task.Error = "download_failed", "disk full"
	if e := s.store.Put("task", task.ID, task); e != nil {
		t.Fatal(e)
	}
	image := mcpTaskOK[mcpBatchView](t, s, "get_batch", map[string]any{"batchID": g.BatchID}).Images[0]
	if image.Error.Retryable || strings.Contains(image.Error.Message, "只重新下载") || !strings.Contains(image.Error.NextStep, "generate_images") || !strings.Contains(image.Error.NextStep, "收费") {
		t.Fatalf("%+v", image.Error)
	}
	refused := mcpTaskRefused(t, s, "retry_image", mcpNotRetryable, map[string]any{"taskID": task.ID, "requestID": "again"})
	if !strings.Contains(refused.NextStep, "generate_images") {
		t.Fatalf("%+v", refused)
	}
}

func TestMCPNeverConnectedDoesNotCount(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, _ := mcpTaskSetup(t, relay)
	relay.server.Close()
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g"))
	image := mcpTaskFinished(t, s, g.BatchID).Images[0]
	if image.Status != "failed" || !strings.Contains(image.Error.Message, "没有发出") || mcpTaskUsed(t, s) != 0 {
		t.Fatalf("%+v %+v, used %d", image, image.Error, mcpTaskUsed(t, s))
	}
}

// Every error text is scrubbed, also of a service that has been deleted since.
func TestMCPErrorsHideAddressesAndGoneServices(t *testing.T) {
	s, _ := openMCPTasks(t, t.TempDir(), false)
	c := saveConnection(t, s, "http://relay.example.com/v1")
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g", "prompts", []string{"see http://relay.example.com/v1 with test-key"}))
	preview := mcpTaskOK[mcpRecent](t, s, "list_recent_batches", nil).Batches[0].Prompt
	if strings.Contains(preview, "relay.example.com") || strings.Contains(preview, "test-key") {
		t.Fatal(preview)
	}
	task := tasksWhere(s, func(Task) bool { return true })[0]
	check := func(status string, results []Output) {
		t.Helper()
		task.Status, task.Error, task.Results = status, "relay.example.com said see http://cdn.example.net/x.png", results
		if e := s.store.Put("task", task.ID, task); e != nil {
			t.Fatal(e)
		}
		image := mcpTaskOK[mcpBatchView](t, s, "get_batch", map[string]any{"batchID": g.BatchID}).Images[0]
		if image.Error == nil || strings.Contains(image.Error.Message, "example.") || !strings.Contains(image.Error.Message, "said see") {
			t.Fatalf("%s: %+v", status, image.Error)
		}
	}
	all := func() {
		t.Helper()
		for _, status := range []string{"failed", "unknown", "blocked", "download_failed"} {
			check(status, nil)
		}
		check("download_failed", []Output{{URL: "http://cdn.example.net/x.png"}})
	}
	all()
	// And of a service that is gone, whose address only the task still has.
	if e := s.store.Delete("connection", c.ID); e != nil {
		t.Fatal(e)
	}
	all()
}

func TestMCPReferencesKeepTheirOrderAndAreChecked(t *testing.T) {
	relay := mcpTaskKinds(t, "bad")
	s, _ := mcpTaskSetup(t, relay)
	files := [][]byte{tinyPNG(), append(tinyPNG(), "second"...)}
	ids := []string{}
	for i, data := range files {
		a, e := s.saveImage(data, "ref.png", "reference", "", "", "ref-"+strconv.Itoa(i))
		if e != nil {
			t.Fatal(e)
		}
		if files[i], e = readOwned(s.store.Root, a.Path); e != nil {
			t.Fatal(e)
		}
		ids = append(ids, a.ID)
	}
	slices.Reverse(ids)
	g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("g", "references", ids))
	mcpTaskFinished(t, s, g.BatchID)
	out := mcpTaskOK[mcpRetried](t, s, "retry_image", map[string]any{"taskID": g.Images[0].TaskID, "requestID": "r"})
	mcpTaskFinished(t, s, out.BatchID)
	for _, task := range tasksWhere(s, func(Task) bool { return true }) {
		if !slices.Equal(task.References, ids) {
			t.Fatal(task.References)
		}
	}
	for _, body := range relay.bodies {
		second, first := bytes.Index(body, files[1]), bytes.LastIndex(body, []byte(`name="image[]"`))
		if second < 0 || second > first {
			t.Fatal("references sent in another order", second, first)
		}
	}
	// A reference deleted since: retry_image refuses before anything is paid for.
	if e := s.store.Delete("asset", ids[0]); e != nil {
		t.Fatal(e)
	}
	task := tasksWhere(s, func(x Task) bool { return x.ID == out.TaskID })[0]
	task.Status = "failed"
	if e := s.store.Put("task", task.ID, task); e != nil {
		t.Fatal(e)
	}
	mcpTaskRefused(t, s, "retry_image", mcpNotFound, map[string]any{"taskID": out.TaskID, "requestID": "gone"})
	if relay.hits.Load() != 2 || mcpTaskCount(s) != 2 {
		t.Fatal(relay.hits.Load(), mcpTaskCount(s))
	}
}

func TestMCPAFailedSubmitLeavesNoProject(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, _ := mcpTaskSetup(t, relay)
	// The submission is taken but its request record is gone: nothing is saved.
	if _, e := s.store.db.Exec(`INSERT INTO submissions(id,batch) VALUES(?,?)`, mcpSubmissionID("x"), "old"); e != nil {
		t.Fatal(e)
	}
	mcpTaskRefused(t, s, "generate_images", mcpInternal, mcpTaskGen("x", "projectName", "Never"))
	if projects, _ := s.ListProjects(); len(projects) != 0 || mcpTaskCount(s) != 0 {
		t.Fatal(projects)
	}
}

// ---- what runs under the lock reads no more than it needs ---------------------

func mcpTaskPlan(t *testing.T, s *Service, query string, args ...any) {
	t.Helper()
	rows, e := s.store.db.Query("EXPLAIN QUERY PLAN "+query, args...)
	if e != nil {
		t.Fatal(e)
	}
	defer rows.Close()
	plan := []string{}
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if e = rows.Scan(&id, &parent, &unused, &detail); e != nil {
			t.Fatal(e)
		}
		plan = append(plan, detail)
	}
	searched := 0
	for _, step := range plan {
		if strings.Contains(step, "SCAN objects") || strings.HasSuffix(step, "(kind=?)") {
			t.Fatalf("reads every task: %q", plan)
		}
		if strings.HasPrefix(step, "SEARCH objects") {
			searched++
		}
	}
	if searched == 0 {
		t.Fatalf("plan: %q", plan)
	}
}

func TestMCPQueriesUseTheIndexes(t *testing.T) {
	s := testService(t)
	mcpTaskPlan(t, s, mcpUsedTodaySQL, Now(), originMCP)
	mcpTaskPlan(t, s, mcpEstimateSQL, mcpEstimateTasks)
}

func TestMCPEstimateIsBoundedAndNeverRefuses(t *testing.T) {
	relay := newMCPTaskRelay(t, nil)
	s, _ := openMCPTasks(t, t.TempDir(), false)
	saveConnection(t, s, relay.server.URL+"/v1")
	put := func(id, model string, at time.Time) {
		t.Helper()
		stamp := at.UTC().Format(storedTime)
		task := Task{ID: id, Status: "succeeded", Model: model, Size: "auto", CreatedAt: stamp, UpdatedAt: stamp, Diagnostic: GenerationDiagnostic{ElapsedMS: 30000}}
		if _, e := s.store.db.Exec(`INSERT INTO objects(kind,id,body,created) VALUES('task',?,?,?)`, id, mcpTaskJSON(t, task), stamp); e != nil {
			t.Fatal(e)
		}
	}
	dry := func() mcpEstimate {
		t.Helper()
		return mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen("e", "dryRun", true)).Estimate
	}
	put("old", "test-image", time.Now().Add(-48*time.Hour))
	if got := dry(); got.SecondsPerImage == nil || *got.SecondsPerImage != 30 {
		t.Fatalf("%+v", got)
	}
	// Only the newest finished images are read.
	for i := range mcpEstimateTasks {
		put("new"+strconv.Itoa(i), "other-image", time.Now().Add(-time.Hour))
	}
	if got := dry(); got.SecondsPerImage != nil {
		t.Fatalf("read further back: %+v", got)
	}
	// LLM calls are not read at all, and a record that cannot be read only
	// leaves the estimate empty.
	for _, kind := range []string{"llm_call", "task"} {
		body := "{"
		if kind == "task" {
			body = `{"id":"broken","status":"succeeded","model":1,"updatedAt":"2000-01-01T00:00:00Z"}`
		}
		if _, e := s.store.db.Exec(`INSERT INTO objects(kind,id,body,created) VALUES(?,?,?,?)`, kind, "broken", body, Now()); e != nil {
			t.Fatal(e)
		}
		g := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen(kind))
		if g.Estimate.Images != 1 || g.Estimate.SecondsPerImage != nil {
			t.Fatalf("%s: %+v", kind, g.Estimate)
		}
		if again := mcpTaskOK[mcpGenerated](t, s, "generate_images", mcpTaskGen(kind)); !again.Reused {
			t.Fatalf("%s: %+v", kind, again)
		}
	}
}

func mcpTaskJSON(t *testing.T, v any) string {
	t.Helper()
	b, e := json.Marshal(v)
	if e != nil {
		t.Fatal(e)
	}
	return string(b)
}
