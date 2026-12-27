package core

// Paths that spent the provider's language model, or cut off the person's own
// video line, without looking at the licence (closed in 0.9.20).

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"imageworkbench/internal/i18n"
	"imageworkbench/internal/license"
)

// blockedLicences are the states in which nothing of the provider's is spent.
func blockedLicences() map[string]licenseState {
	past := time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)
	return map[string]licenseState{
		"expired":  {mode: "active", profile: &license.Profile{SoftwareID: "T-EXPIRED", ExpiresAt: past}},
		"invalid":  {mode: "invalid", message: i18n.Msg("license.file.invalidHosted")},
		"mismatch": {mode: "mismatch", message: i18n.Msg("license.dataOfOther", "id", "OTHER")},
	}
}

// blockLicence puts the licence into a blocked state and returns its message;
// the returned func takes the licence away again (开源版, 自用本机版).
func blockLicence(t *testing.T, s *Service, state licenseState) (string, func()) {
	t.Helper()
	s.mu.Lock()
	s.lic = state
	message := s.licenseBlockMessageLocked()
	s.mu.Unlock()
	if message == "" {
		t.Fatal("this state blocks nothing")
	}
	return message, func() {
		s.mu.Lock()
		s.lic = licenseState{}
		s.mu.Unlock()
	}
}

// countingAgent stands in for the agent program, which spends the language
// model; it fails at once, so the run can be continued.
func countingAgent(s *Service) *atomic.Int32 {
	runs := &atomic.Int32{}
	s.agentRunner = func(context.Context, agentInvocation) error {
		runs.Add(1)
		return errors.New("stand-in")
	}
	return runs
}

func TestABlockedLicenceStartsAndContinuesNoAgentRun(t *testing.T) {
	for name, state := range blockedLicences() {
		t.Run(name, func(t *testing.T) {
			isolateLicenseState(t)
			s := testService(t)
			llm := saveLLM(t, s, "https://example.com/v1")
			images := saveConnection(t, s, "https://example.com/v1")
			runs := countingAgent(s)

			smart, e := s.StartSmartGeneration(agentInput(llm, images), "smart-start")
			if e != nil {
				t.Fatal(e)
			}
			s.waitAgent()
			analysis, e := s.StartAgentAnalysis(agentInput(llm, images))
			if e != nil {
				t.Fatal(e)
			}
			s.waitAgent()
			stored := func() int {
				list, e := List[AgentRun](s.store, "agent_run")
				if e != nil {
					t.Fatal(e)
				}
				return len(list)
			}
			spent, kept := runs.Load(), stored()

			message, free := blockLicence(t, s, state)
			refused := func(what string, e error) {
				t.Helper()
				s.waitAgent()
				if e == nil || e.Error() != message {
					t.Error(what, " was not refused: ", e)
				}
				if runs.Load() != spent || stored() != kept {
					t.Error(what, " started something")
				}
				// Each call is judged on its own.
				spent, kept = runs.Load(), stored()
			}
			_, e = s.ContinueSmartGeneration(AgentContinuation{RunID: smart}, "smart-continue")
			refused("继续 of a smart generation", e)
			_, e = s.StartAgentAnalysis(agentInput(llm, images))
			refused("starting an analysis", e)
			refused("continuing an analysis", s.ContinueAgentAnalysis(AgentContinuation{RunID: analysis, Instruction: "再来"}))

			// Without a licence (开源版, 自用本机版) the same calls run.
			free()
			if _, e = s.ContinueSmartGeneration(AgentContinuation{RunID: smart}, "smart-continue-2"); e != nil {
				t.Fatal(e)
			}
			s.waitAgent()
			if e = s.ContinueAgentAnalysis(AgentContinuation{RunID: analysis, Instruction: "再来"}); e != nil {
				t.Fatal(e)
			}
			s.waitAgent()
			if _, e = s.StartAgentAnalysis(agentInput(llm, images)); e != nil {
				t.Fatal(e)
			}
			s.waitAgent()
			if runs.Load() < spent+3 {
				t.Fatal("runs:", runs.Load(), "before:", spent)
			}
		})
	}
}

// countingLLM is a language model that only counts what it is asked.
func countingLLM(t *testing.T) (*atomic.Int32, *httptest.Server) {
	t.Helper()
	hits := &atomic.Int32{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		json.NewEncoder(w).Encode(map[string]any{"content": []map[string]any{{"type": "text", "text": "改写后的提示词"}}, "usage": map[string]any{"input_tokens": 3, "output_tokens": 8}})
	}))
	t.Cleanup(server.Close)
	return hits, server
}

func TestABlockedLicenceDoesNotCheckALanguageModel(t *testing.T) {
	for name, state := range blockedLicences() {
		t.Run(name, func(t *testing.T) {
			isolateLicenseState(t)
			s := testService(t)
			hits, server := countingLLM(t)
			llm := saveLLM(t, s, server.URL)
			message, free := blockLicence(t, s, state)
			if _, e := s.ValidateLLMCapabilities(llm.ID, "check"); e == nil || e.Error() != message || hits.Load() != 0 {
				t.Fatal("checked all the same:", e, hits.Load())
			}
			free()
			_, _ = s.ValidateLLMCapabilities(llm.ID, "check-2")
			if hits.Load() == 0 {
				t.Fatal("not checked without a licence")
			}
		})
	}
}

// A refused image held for rewording asks the language model nothing once
// nothing more may be sent: after expiry, with an invalid licence, or with the
// trial used up.
func TestNoPromptIsRewrittenWhenNothingMoreIsSent(t *testing.T) {
	states := blockedLicences()
	states["trial used up"] = licenseState{mode: "trial", profile: &license.Profile{SoftwareID: "T-USEDUP", TrialImages: 0}}
	for name, state := range states {
		t.Run(name, func(t *testing.T) {
			isolateLicenseState(t)
			s := testService(t)
			hits, server := countingLLM(t)
			saveLLM(t, s, server.URL)
			images := saveConnection(t, s, "http://127.0.0.1:1/v1")
			held := Task{ID: NewID(), BatchID: "b", CreatedAt: Now(), UpdatedAt: Now(), Status: "queued", Prompt: "p", Model: "m", Connection: images, References: []string{}, AssetIDs: []string{}, PolicyStep: 2, Rewording: true}
			if e := s.store.Put("task", held.ID, held); e != nil {
				t.Fatal(e)
			}
			s.mu.Lock()
			s.lic = state
			s.mu.Unlock()
			task := func() Task {
				var x Task
				if e := s.store.Get("task", held.ID, &x); e != nil {
					t.Fatal(e)
				}
				return x
			}

			// The way the other callers ask (a refusal that has just come back).
			s.reword(held.ID)
			if hits.Load() != 0 || task().Status != "queued" {
				t.Error("rewritten: ", hits.Load(), " ", task().Status)
			}
			if e := s.store.Put("task", held.ID, held); e != nil {
				t.Fatal(e)
			}
			hits.Store(0)
			// The queue holds it back, unsent.
			if s.claimTask(false) {
				t.Fatal("claimed for sending")
			}
			s.workers.Wait()
			if got := task(); hits.Load() != 0 || got.Status != "blocked" || !got.Rewording || got.Prompt != "p" {
				t.Fatal("calls:", hits.Load(), got.Status, got.Rewording, got.Error)
			}

			// Without a licence the held prompt is rewritten as before.
			s.mu.Lock()
			s.lic = licenseState{}
			s.mu.Unlock()
			if e := s.store.Put("task", held.ID, held); e != nil {
				t.Fatal(e)
			}
			s.claimTask(false)
			s.workers.Wait()
			if hits.Load() != 1 || task().Prompt != "改写后的提示词" {
				t.Fatal("not rewritten:", hits.Load(), task().Prompt)
			}
		})
	}
}

// Importing the first licence file cuts the person's own video line off, even
// for the free look at a clip it was already asked for: it waits for the clips.
func TestALicenceIsNotImportedWhileClipsAreUnderWay(t *testing.T) {
	isolateLicenseState(t)
	_, relay := newKeyRelay(t)
	c := writeCustomer(t, relay.URL, 2, 1, "line-image-1", nil)
	massMarket(t)
	program := t.TempDir()
	s := testService(t)
	if e := s.LoadLicense(program); e != nil {
		t.Fatal(e)
	}
	own := saveVideoService(t, s, "http://127.0.0.1:1/v1")
	source := filepath.Join(c.dir, license.FileName)

	put := func(v VideoTask) {
		t.Helper()
		v.ID, v.RequestID, v.CreatedAt, v.UpdatedAt = "clip", "clip", Now(), Now()
		if e := s.store.Put("video_task", v.ID, v); e != nil {
			t.Fatal(e)
		}
	}
	refused := func(what string, v VideoTask) {
		t.Helper()
		put(v)
		if _, e := s.ImportCustomerFile(source); e == nil || !strings.Contains(e.Error(), "片段") {
			t.Fatal(what, "did not hold the import back:", e)
		}
		if _, e := os.Stat(filepath.Join(program, license.FileName)); e == nil || s.LicenseStatus().Hosted {
			t.Fatal(what, "the licence file was taken all the same")
		}
	}
	for _, status := range []string{"preparing", "queued", "submitting", "polling", "downloading"} {
		refused(status, VideoTask{Status: status, ConnectionID: own.ID})
	}
	refused("a check that failed, on the person's own line", VideoTask{Status: "polling", CheckErrors: 3, ConnectionID: own.ID})
	imported := func(what string, v VideoTask) {
		t.Helper()
		put(v)
		if st, e := s.ImportCustomerFile(source); e != nil || !st.Hosted {
			t.Fatal(what, "held the import back:", e)
		}
	}
	// Over, or given up on: nothing left to wait for.
	imported("a finished clip", VideoTask{Status: "succeeded", ConnectionID: own.ID})
	imported("a failed clip", VideoTask{Status: "failed", ConnectionID: own.ID})
	imported("a result given up on", VideoTask{Status: "polling", Lost: true, ConnectionID: own.ID})

	// Now hosted, with a clip on the provider's line: waited for while its checks
	// answer, not while they fail, when a new licence may be what mends them.
	var provided Connection
	lines, e := List[Connection](s.store, "connection")
	if e != nil {
		t.Fatal(e)
	}
	for _, x := range lines {
		if x.Managed != "" {
			provided = x
		}
	}
	if provided.ID == "" {
		t.Fatal("no line of the provider's")
	}
	refusedRenewal := func(v VideoTask) {
		t.Helper()
		put(v)
		if _, e := s.ImportCustomerFile(source); e == nil || !strings.Contains(e.Error(), "片段") {
			t.Fatal("did not hold the renewal back:", v.Status, e)
		}
	}
	refusedRenewal(VideoTask{Status: "polling", ConnectionID: provided.ID})
	imported("a check that keeps failing", VideoTask{Status: "polling", CheckErrors: 1, ConnectionID: provided.ID})
	imported("a clip whose line is gone", VideoTask{Status: "polling", CheckErrors: 1, ConnectionID: "no such line"})
	// Already hosted (a delivery package put over the program brings customer.dat
	// without an import): a clip on the person's own line can no longer be asked
	// about, so waiting for it protects nothing and would hold a corrected licence
	// back for a day.
	imported("hosted already, a clip on the person's own line", VideoTask{Status: "polling", ConnectionID: own.ID})
	imported("hosted already, a clip being prepared for the person's own line", VideoTask{Status: "preparing", ConnectionID: own.ID})
}

// What the hosted edition says about a line that is not the licence's is true
// now: it has had video lines since 0.9.4.
func TestTheHostedRefusalOfAnotherVideoLineIsTrue(t *testing.T) {
	isolateLicenseState(t)
	_, relay := newKeyRelay(t)
	c := writeCustomer(t, relay.URL, 2, 1, "line-image-1", nil)
	massMarket(t)
	s := testService(t)
	own := saveVideoService(t, s, "http://127.0.0.1:1/v1")
	if e := s.LoadLicense(c.dir); e != nil {
		t.Fatal(e)
	}
	for lang, words := range map[string][2]string{
		"zh-CN": {"以后的版本", "提供方"},
		"en":    {"later version", "provider"},
		"vi":    {"phiên bản sau", "nhà cung cấp"},
		"ja":    {"今後", "提供元"},
		"ko":    {"이후 버전", "제공업체"},
	} {
		if e := s.SetLanguage(lang); e != nil {
			t.Fatal(e)
		}
		s.mu.Lock()
		_, _, e := s.videoConnKeyLocked(own.ID)
		s.mu.Unlock()
		if e == nil || strings.Contains(e.Error(), words[0]) || !strings.Contains(e.Error(), words[1]) {
			t.Fatal(lang, e)
		}
	}
}

// recordingLLM is a language model that counts what it is asked and answers
// with the given text; then, when set, runs while the request is being answered.
func recordingLLM(t *testing.T, reply string, then func()) (*atomic.Int32, *httptest.Server) {
	t.Helper()
	hits := &atomic.Int32{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		hits.Add(1)
		if then != nil {
			then()
		}
		json.NewEncoder(w).Encode(map[string]any{"content": []map[string]any{{"type": "text", "text": reply}}, "usage": map[string]any{"input_tokens": 3, "output_tokens": 8}})
	}))
	t.Cleanup(server.Close)
	return hits, server
}

// The check at the request itself: a job that asks more than once stops asking
// when the licence becomes blocked between two of its requests.
func TestABlockedLicenceStopsAJobBetweenItsRequests(t *testing.T) {
	for name, state := range blockedLicences() {
		t.Run(name, func(t *testing.T) {
			isolateLicenseState(t)
			s := testService(t)
			var block atomic.Bool
			// A reply the split cannot use, so it asks again.
			hits, server := recordingLLM(t, "not the shots", func() {
				if block.Load() {
					s.mu.Lock()
					s.lic = state
					s.mu.Unlock()
				}
			})
			saveLLM(t, s, server.URL)
			c := newCanvas(t, s, "拆分")
			c.Cards = []CanvasCard{scriptCard("s1", "清晨的海边。")}
			if _, e := s.SaveCanvas(c); e != nil {
				t.Fatal(e)
			}
			split := func() CanvasSplit {
				t.Helper()
				job, e := s.StartSplit(c.ID, "s1", "清晨的海边。", paceModerate, 0)
				if e != nil {
					t.Fatal(e)
				}
				s.workers.Wait()
				if e = s.store.Get("canvas_split", job.ID, &job); e != nil {
					t.Fatal(e)
				}
				return job
			}
			// Without a licence it asks again as before.
			if job := split(); job.State != "failed" || hits.Load() < 2 {
				t.Fatal("without a licence:", job.State, hits.Load())
			}
			hits.Store(0)
			block.Store(true)
			job := split()
			s.mu.Lock()
			message := s.licenseBlockMessageLocked()
			s.mu.Unlock()
			if job.State != "failed" || hits.Load() != 1 || !strings.Contains(job.Error, message) {
				t.Fatal("asked:", hits.Load(), job.State, job.Error)
			}
		})
	}
}

// The detail sample of a set is checked by the language model, also when the
// check is taken up again at start.
func TestABlockedLicenceChecksNoSample(t *testing.T) {
	for name, state := range blockedLicences() {
		t.Run(name, func(t *testing.T) {
			isolateLicenseState(t)
			s := testService(t)
			hits, server := recordingLLM(t, `{"pass":true,"problems":[]}`, nil)
			saveLLM(t, s, server.URL)
			picture := importPNG(t, s, "sample.png", tinyPNG())
			sample := Task{ID: NewID(), BatchID: "b", AgentRunID: "run", CreatedAt: Now(), UpdatedAt: Now(), Status: "succeeded", Sample: true, SampleCheck: "checking", Prompt: "p", References: []string{}, AssetIDs: []string{picture.ID}}
			put := func() {
				t.Helper()
				if e := s.store.Put("task", sample.ID, sample); e != nil {
					t.Fatal(e)
				}
			}
			// The queue takes the unfinished check up, as after a start.
			pass := func() Task {
				t.Helper()
				s.claimTask(false)
				s.workers.Wait()
				var x Task
				if e := s.store.Get("task", sample.ID, &x); e != nil {
					t.Fatal(e)
				}
				return x
			}
			message, free := blockLicence(t, s, state)
			put()
			got := pass()
			if hits.Load() != 0 || got.SampleCheck != "skipped" || !strings.Contains(got.SampleProblems, strings.TrimRight(message, "。")) || got.Status != "succeeded" || !slices.Equal(got.AssetIDs, sample.AssetIDs) {
				t.Fatal("asked:", hits.Load(), got.SampleCheck, got.SampleProblems, got.Status)
			}
			// Not tried over and over.
			if again := pass(); hits.Load() != 0 || again.UpdatedAt != got.UpdatedAt {
				t.Fatal("tried again:", hits.Load(), again.UpdatedAt, got.UpdatedAt)
			}
			free()
			put()
			if got := pass(); hits.Load() != 1 || got.SampleCheck != "passed" {
				t.Fatal("not checked without a licence:", hits.Load(), got.SampleCheck, got.SampleProblems)
			}
		})
	}
}

// A clip still being prepared when the licence becomes blocked ends with the
// licence's reason, like one refused at submit; no prompt is asked for.
func TestABlockedLicenceWritesNoClipPrompt(t *testing.T) {
	for name, state := range blockedLicences() {
		t.Run(name, func(t *testing.T) {
			isolateLicenseState(t)
			s := testService(t)
			video, server := newVideoFake(t)
			conn := saveVideoService(t, s, server.URL+"/v1")
			c, requests := clipCanvas(t, s, 2, conn)
			model := useClipLLM(t, s)
			asked := func() int {
				model.mu.Lock()
				defer model.mu.Unlock()
				return len(model.texts)
			}
			// Confirmed, not yet prepared (the queue does not run here).
			confirmAndGenerate(t, s, c, []string{"h1", "h2"}, requests)
			task := func(id string) VideoTask {
				t.Helper()
				var x VideoTask
				if e := s.store.Get("video_task", id, &x); e != nil {
					t.Fatal(e)
				}
				return x
			}
			message, free := blockLicence(t, s, state)
			s.clipPrepare(requests[0])
			if got := task(requests[0]); asked() != 0 || got.Status != "failed" || got.Error != message || got.Prompt != "" || got.PromptInput != nil {
				t.Fatal("asked:", asked(), got.Status, got.Error)
			}
			if st := clipState(t, s, requests[0]); st.State != "failed" || st.Watching || video.postCount() != 0 {
				t.Fatal(st, video.postCount())
			}
			free()
			s.clipPrepare(requests[1])
			if got := task(requests[1]); asked() != 1 || got.Status != "queued" || got.Prompt == "" {
				t.Fatal("not prepared without a licence:", asked(), got.Status, got.Error)
			}
		})
	}
}

// An automatic run that ends without a plan continues by itself; not once the
// licence is blocked.
func TestABlockedLicenceDoesNotContinueAnAutomaticRun(t *testing.T) {
	for name, state := range blockedLicences() {
		t.Run(name, func(t *testing.T) {
			isolateLicenseState(t)
			s := testService(t)
			llm := saveLLM(t, s, "https://example.com/v1")
			images := saveConnection(t, s, "https://example.com/v1")
			runs := &atomic.Int32{}
			var block atomic.Bool
			s.agentRunner = func(context.Context, agentInvocation) error {
				runs.Add(1)
				if block.Load() {
					s.mu.Lock()
					s.lic = state
					s.mu.Unlock()
				}
				return errors.New("stand-in")
			}
			run := func(request string) AgentRun {
				t.Helper()
				in := agentInput(llm, images)
				in.AutoMode = true
				id, e := s.StartSmartGeneration(in, request)
				if e != nil {
					t.Fatal(e)
				}
				s.waitAgent()
				r, e := s.GetAgentRun(id)
				if e != nil {
					t.Fatal(e)
				}
				return r
			}
			// Without a licence it goes on by itself.
			if r := run("auto-1"); runs.Load() != 1+maxAutoContinues || r.Status != "failed" {
				t.Fatal("without a licence:", runs.Load(), r.Status)
			}
			runs.Store(0)
			block.Store(true)
			r := run("auto-2")
			s.mu.Lock()
			message := s.licenseBlockMessageLocked()
			s.mu.Unlock()
			if runs.Load() != 1 || r.Status != "failed" || r.Error != message {
				t.Fatal("continued:", runs.Load(), r.Status, r.Error)
			}
		})
	}
}

// Every request of a run under way passes the bridge: none goes out once the
// licence is blocked.
func TestABlockedLicenceForwardsNothingOfARunUnderWay(t *testing.T) {
	for name, state := range blockedLicences() {
		t.Run(name, func(t *testing.T) {
			isolateLicenseState(t)
			s := testService(t)
			hits, server := recordingLLM(t, "OK", nil)
			llm := saveLLM(t, s, server.URL)
			var line Connection
			if e := s.store.Get("connection", llm.ID, &line); e != nil {
				t.Fatal(e)
			}
			r := AgentRun{ID: NewID(), CreatedAt: Now(), UpdatedAt: Now(), Status: "analyzing", LLMConnection: line, Input: AgentInput{LLMConnectionID: llm.ID}}
			if e := s.store.Put("agent_run", r.ID, r); e != nil {
				t.Fatal(e)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			base, token, stop, e := startAgentBridge(ctx, s, r, "llm-secret-456")
			if e != nil {
				t.Fatal(e)
			}
			defer stop()
			ask := func(method, path string) (int, string) {
				t.Helper()
				req, e := http.NewRequestWithContext(ctx, method, base+path, strings.NewReader(`{"messages":[]}`))
				if e != nil {
					t.Fatal(e)
				}
				req.Header.Set("Authorization", "Bearer "+token)
				resp, e := http.DefaultClient.Do(req)
				if e != nil {
					t.Fatal(e)
				}
				defer resp.Body.Close()
				b, _ := io.ReadAll(resp.Body)
				return resp.StatusCode, string(b)
			}
			// Without a licence it is passed on.
			if status, body := ask("POST", "/v1/messages"); status != 200 || hits.Load() != 1 {
				t.Fatal("not passed on:", status, body, hits.Load())
			}
			hits.Store(0)
			message, _ := blockLicence(t, s, state)
			for _, call := range [][2]string{{"POST", "/v1/messages"}, {"POST", "/v1/messages/count_tokens"}, {"GET", "/v1/models"}} {
				// 403: Claude Code does not send such a request again.
				status, body := ask(call[0], call[1])
				var reply struct {
					Error struct{ Type, Message string }
				}
				if status != 403 || json.Unmarshal([]byte(body), &reply) != nil || reply.Error.Message != message || reply.Error.Type != "permission_error" {
					t.Fatal(call, status, body)
				}
			}
			if hits.Load() != 0 {
				t.Fatal("forwarded:", hits.Load())
			}
		})
	}
}
