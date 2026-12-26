//go:build cliprewriteprobe

// Clip rewrite probe (milestone 8, 0.9.9): one real, paid run of the clip prompt
// rewrite. It never runs in the normal test suite. It reads two saved connections
// of the canvas test data directory (the 语言模型 and the video connection; keys
// decrypted in-process, never printed), makes a fresh data directory under
// <root>/probe/, adds them there, and drives the program's own code path:
//
//   - three shots (Chinese narration, English narration, a 画面说明 with a quoted
//     on-screen text) are planned with PlanClips;
//   - the English shot is rewritten only (the language model, nothing for video);
//   - the other two are queued with GenerateClips, prepared by the program's own
//     prepare loop (the real rewrite), sent to H3 (h3-enhanced-fast, 5 s, 768p),
//     polled and downloaded like any clip.
//
// Results are in <root>/probe/m8-<run>-*: the rewritten prompts, the clips, a run
// summary and one ledger line per request (language model asks and video
// requests alike, in ledger.jsonl). Nothing secret is written anywhere.
//
//	IW_PROBE_ROOT   data directory (the canvas test copy, never the real one)
//	IW_PROBE_CONN   video connection name (default: the first video connection with a key)
//	IW_PROBE_LLM    language model connection name (default: the first one with a key)
//	IW_PROBE_DRY    "1": stop after the plan (nothing is asked, nothing is spent)
//	IW_PROBE_DIAG   "1": one language model ask for the English shot, its first reply
//	                saved and checked as it is; nothing goes to video
//
//	.tools/go/bin/go.exe test -tags cliprewriteprobe -run TestClipRewriteProbe -v -timeout 40m ./internal/core
package core

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

// What this ticket may spend, and the day's limit (yuan).
const (
	rewriteProbeBudget   = 3.0
	rewriteProbeDayLimit = 20.0
	// Assumed prices of the language model, yuan per million tokens (the real price
	// of the connection is not known to the program).
	rewriteProbeYuanPerMInput  = 4.0
	rewriteProbeYuanPerMOutput = 16.0
)

func TestClipRewriteProbe(t *testing.T) {
	root := os.Getenv("IW_PROBE_ROOT")
	if root == "" || !strings.Contains(strings.ToLower(root), "canvas-data") {
		t.Fatal("IW_PROBE_ROOT must be the canvas test data directory")
	}
	videoName := os.Getenv("IW_PROBE_CONN")
	out := filepath.Join(root, "probe")
	dayBefore := rewriteProbeLedgerToday(out)
	if dayBefore > rewriteProbeDayLimit-rewriteProbeBudget {
		t.Fatalf("the day's budget is nearly used: ¥%.2f", dayBefore)
	}

	// The two saved connections, read only.
	st, e := Open(root)
	if e != nil {
		t.Fatal(e)
	}
	conns, e := List[Connection](st, "connection")
	st.Close()
	if e != nil {
		t.Fatal(e)
	}
	secret := func(c Connection) string {
		sealed, e := readOwned(root, "secrets/"+c.Credential+".bin")
		if e != nil {
			t.Fatal(e)
		}
		plain, e := Unprotect(sealed)
		if e != nil {
			t.Fatal("a key could not be decrypted")
		}
		return strings.TrimSpace(string(plain))
	}
	var video, llm *Connection
	wantLLM := os.Getenv("IW_PROBE_LLM")
	for i := range conns {
		c := normalizeConnection(conns[i])
		c.Credential = conns[i].Credential
		if video == nil && c.Kind == kindVideo && c.Credential != "" && (videoName == "" || c.Name == videoName) {
			video = &c
		}
		if llm == nil && c.Kind == "llm" && c.Model != "" && c.Credential != "" && (wantLLM == "" || c.Name == wantLLM) {
			llm = &c
		}
	}
	if video == nil {
		t.Fatalf("no video connection with a key (name asked for: %q)", videoName)
	}
	videoName = video.Name
	if llm == nil {
		t.Fatal("no language model connection with a key")
	}
	t.Logf("language model: %q, model %q, mode %s, vision verified: %v", llm.Name, llm.Model, llm.Mode, takesImages(*llm))

	// A fresh data directory for this run, inside the probe folder.
	runID := time.Now().Format("20060102-150405")
	dir := filepath.Join(out, "m8-data-"+runID)
	s, e := NewService(dir)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	s.Start(nil)
	llmKey := secret(*llm)
	saved, e := s.SaveConnection(ConnectionInput{Kind: "llm", Name: llm.Name, BaseURL: llm.BaseURL, Model: llm.Model, Mode: llm.Mode, AuthMode: llm.AuthMode, MaxOutputTokens: llm.MaxOutputTokens, Key: llmKey})
	if e != nil {
		t.Fatal(e)
	}
	// What the customer's connection has verified (it sees images) is carried over to
	// this copy, so the rewrite is asked the way the program would ask it.
	s.mu.Lock()
	var stored Connection
	if e = s.store.Get("connection", saved.ID, &stored); e == nil {
		stored.Capabilities = llm.Capabilities
		e = s.store.Put("connection", saved.ID, stored)
	}
	s.mu.Unlock()
	if e != nil {
		t.Fatal(e)
	}
	vc, e := s.SaveConnection(ConnectionInput{Kind: "video", Name: videoName, BaseURL: video.BaseURL, Key: secret(*video)})
	if e != nil {
		t.Fatal(e)
	}
	t.Logf("video service saved: base %s, line %s, %s", vc.BaseURL, vc.Model, vc.Resolution)

	importRef := func(file string) Asset {
		raw, e := os.ReadFile(filepath.Join(out, file))
		if e != nil {
			t.Fatal(e)
		}
		a, e := s.ImportImage(file, base64.StdEncoding.EncodeToString(raw))
		if e != nil {
			t.Fatal(e)
		}
		return a
	}
	refA, refC := importRef("m8-ref-a.png"), importRef("m8-ref-c.png")

	// One script, three shots. The seconds are what makes a 5 second clip.
	type shotSpec struct {
		id, name, narration, visual string
		ref                         Asset
		send                        bool // also asked from H3
	}
	specs := []shotSpec{
		{"h1", "中文旁白", "清晨的石阶上，他一步一步向上走，阳光落在肩头。", "中景，男子沿着洒满阳光的古老石阶缓缓向上走，光线穿过树叶，镜头从后方平稳跟随", refA, true},
		{"h2", "英文旁白", "He climbs slowly, as if every step were a memory.", "近景，男子走到石阶转角处停下，回头望向身后的光，目光平静，镜头缓缓推近", refA, false},
		{"h3", "引号文字", "这家小店，终于开门了。", "中景，晨雾中一座安静的混凝土小屋，门口挂着一块木招牌，招牌上写着“营业中”，门缓缓打开，镜头缓缓推近", refC, true},
	}
	canvas, e := s.CreateCanvas("改写实测 " + runID)
	if e != nil {
		t.Fatal(e)
	}
	script := scriptCard("s1", "清晨的石阶上，他一步一步向上走，阳光落在肩头。He climbs slowly, as if every step were a memory. 这家小店，终于开门了。")
	script.Look = "一位穿深色风衣的中年男子，神情沉静，电影感，写实风格，清晨柔光，偏暖的色调"
	canvas.Cards = []CanvasCard{script}
	requestOf := map[string]string{}
	var sendIDs, sendRequests []string
	for i, sp := range specs {
		shot := shotCard(sp.id, "s1", i+1)
		shot.Narration, shot.Visual, shot.Seconds = sp.narration, sp.visual, 4
		shot.Candidates = []string{sp.ref.ID}
		req := fmt.Sprintf("m8-%s-%d", runID, i+1)
		shot.ClipRequests = []string{req}
		requestOf[sp.id] = req
		if sp.send {
			sendIDs, sendRequests = append(sendIDs, sp.id), append(sendRequests, req)
		}
		canvas.Cards = append(canvas.Cards, shot)
	}
	canvas.VideoConnectionID = vc.ID
	if canvas, e = s.SaveCanvas(canvas); e != nil {
		t.Fatal(e)
	}

	// The plan the customer would confirm (free): for the two clips that are sent.
	plan, e := s.PlanClips(canvas.ID, sendIDs)
	if e != nil {
		t.Fatal(e)
	}
	if !plan.Line.Ready || plan.Clips != 2 || plan.Seconds != 10 || plan.EstimateYuan <= 0 || plan.EstimateYuan > rewriteProbeBudget-0.5 {
		t.Fatalf("unexpected plan: %+v", plan)
	}
	if plan.Line.Model != "h3-enhanced-fast" || plan.Line.Resolution != "768p" {
		t.Fatalf("unexpected line: %s %s", plan.Line.Model, plan.Line.Resolution)
	}
	t.Logf("plan: %d clips, %d seconds, estimate ¥%.3f on %s %s", plan.Clips, plan.Seconds, plan.EstimateYuan, plan.Line.Model, plan.Line.Resolution)
	if os.Getenv("IW_PROBE_DRY") == "1" {
		t.Skip("dry run: stopped after the plan")
	}

	started := time.Now()
	files := map[string]string{}
	save := func(name, text string) {
		f := filepath.Join(out, fmt.Sprintf("m8-%s-%s", runID, name))
		os.WriteFile(f, []byte(text), 0o644)
		files[name] = f
	}

	// The English shot: the rewrite alone, from the input the program makes for it.
	s.mu.Lock()
	c, e := s.loadCanvas(canvas.ID)
	var jobs []clipJob
	var useLLM Connection
	var useKey string
	var ok bool
	if e == nil {
		jobs, _, e = s.clipJobsLocked(c, s.videoLineLocked(c), []string{"h2"})
		useLLM, useKey, ok = s.usableLLMLocked(Task{})
	}
	s.mu.Unlock()
	if e != nil || len(jobs) != 1 || !ok {
		t.Fatalf("shot 2 input: %v, %d jobs, language model usable %v", e, len(jobs), ok)
	}
	if os.Getenv("IW_PROBE_DIAG") == "1" {
		// One ask of the language model, to see a first reply as it is (the rewrite
		// itself keeps only the checked prompt): the reply and the problem found in it.
		in := jobs[0].input.rewriteInput(jobs[0].seconds, jobs[0].refs, nil)
		var kinds []clipRefKind
		for _, r := range in.Refs {
			kinds = append(kinds, r.Kind)
		}
		spec := clipPromptSpec{Tag: narrationTag(in.Narration), Narration: narrationTag(in.Narration) + narrationWords(in.Narration), Labels: clipLabels(kinds), Quoted: clipQuotedText(in.Visual)}
		request := clipRewriteRequest(in, spec, make([]bool, len(in.Refs)))
		var reply string
		var problem *clipProblem
		ctx, cancel := context.WithTimeout(context.Background(), clipRewriteTimeout)
		_, _ = s.llmAsk(ctx, useLLM, useKey, "clip", "diag", request, func(text string) error {
			reply = text
			_, problem = checkClipPrompt(text, spec)
			return nil
		})
		cancel()
		save("diag-reply.txt", reply)
		if problem != nil {
			t.Logf("first reply: problem %s: %s", problem.Kind, problem.Detail)
		} else {
			t.Log("first reply: no problem")
		}
		rewriteProbeLedgerLLM(t, s, out, runID)
		t.Skip("diagnosis: one language model ask, nothing sent to video")
	}
	ctx, cancel := context.WithTimeout(context.Background(), clipRewriteTimeout)
	rewritten, e := s.rewriteClipPrompt(ctx, useLLM, useKey, jobs[0].input.rewriteInput(jobs[0].seconds, jobs[0].refs, nil))
	cancel()
	if e != nil {
		t.Errorf("shot 2 (%s): the rewrite failed: %s", specs[1].name, s.redact(e.Error(), useKey))
	} else {
		save("h2-prompt.txt", rewritten.Prompt+"\n\n--- negative_prompt ---\n"+rewritten.NegativePrompt+"\n")
		t.Logf("shot 2 (%s): rewrite passed, %d characters, negative_prompt %q", specs[1].name, len(rewritten.Prompt), rewritten.NegativePrompt)
	}
	rewriteProbeLedgerLLM(t, s, out, runID)

	// The two clips: confirm, then the program prepares (the real rewrite), sends,
	// polls and downloads.
	reqs := []ClipRequest{{CardID: sendIDs[0], RequestID: sendRequests[0]}, {CardID: sendIDs[1], RequestID: sendRequests[1]}}
	sent, e := s.GenerateClips(canvas.ID, reqs, plan.Token)
	if e != nil {
		t.Fatal(e)
	}
	for _, r := range sent {
		if r.Error != "" {
			t.Fatal("not queued:", r.Error)
		}
	}
	deadline := time.Now().Add(30 * time.Minute)
	final := map[string]ClipState{}
	ledgered := map[string]bool{}
	for time.Now().Before(deadline) && len(final) < len(sendRequests) {
		time.Sleep(10 * time.Second)
		states, e := s.CanvasClipStates(sendRequests)
		if e != nil {
			t.Fatal(e)
		}
		parts := []string{}
		for _, state := range states {
			parts = append(parts, fmt.Sprintf("%s/%s resends=%d", state.State, state.Stage, state.Resends))
			if state.State != "waiting" && state.State != "unsent" {
				final[state.RequestID] = state
			}
			// A resend would be a second paid request: stop at the first one.
			if state.Resends > 0 {
				t.Errorf("%s: an automatic resend started (resends=%d); stopping", state.RequestID, state.Resends)
				deadline = time.Time{}
			}
		}
		// Every accepted request gets its ledger line the moment it is accepted.
		s.mu.Lock()
		tasks, _ := s.listVideoTasks()
		s.mu.Unlock()
		for _, task := range tasks {
			if task.AcceptedAt != "" && !ledgered[task.ID] {
				ledgered[task.ID] = true
				rewriteProbeLedgerVideo(out, runID, task)
			}
		}
		if rewriteProbeLedgerToday(out)-dayBefore > rewriteProbeBudget {
			t.Errorf("the ticket's budget of ¥%.0f is used; stopping", rewriteProbeBudget)
			deadline = time.Time{}
		}
		t.Logf("%s: %s", time.Since(started).Round(time.Second), strings.Join(parts, "; "))
	}

	// Results: the prompts the program wrote, the files, the states without anything secret.
	s.mu.Lock()
	tasks, _ := s.listVideoTasks()
	s.mu.Unlock()
	sort.Slice(tasks, func(i, j int) bool { return tasks[i].RequestID < tasks[j].RequestID })
	type taskInfo struct {
		Request, Status, Error, RewriteModel string
		Attempt, Seconds                     int
		Estimate                             float64
		Accepted, Finished                   string
		Bytes                                int64
		PromptChars                          int
		NegativePrompt                       string
	}
	report := []taskInfo{}
	for _, sp := range specs {
		if !sp.send {
			continue
		}
		for _, task := range tasks {
			if task.RequestID != requestOf[sp.id] {
				continue
			}
			report = append(report, taskInfo{task.RequestID, task.Status, task.Error, task.RewriteModel, task.Attempt, task.Seconds, task.EstimateYuan, task.AcceptedAt, task.FinishedAt, task.Bytes, len(task.Prompt), task.NegativePrompt})
			if task.Prompt != "" {
				save(fmt.Sprintf("%s-prompt.txt", sp.id), task.Prompt+"\n\n--- negative_prompt ---\n"+task.NegativePrompt+"\n")
			}
		}
	}
	callSummary := rewriteProbeLedgerLLM(t, s, out, runID)
	b, _ := json.MarshalIndent(map[string]any{"plan": plan, "tasks": report, "rewriteCalls": callSummary, "waited": time.Since(started).Round(time.Second).String()}, "", "  ")
	os.WriteFile(filepath.Join(out, "m8-"+runID+"-run.json"), b, 0o644)

	for i, sp := range specs {
		if !sp.send {
			continue
		}
		st, ok := final[requestOf[sp.id]]
		if !ok || st.State != "done" {
			t.Errorf("shot %d (%s) did not finish: %+v", i+1, sp.name, st)
			continue
		}
		data, e := os.ReadFile(filepath.Join(dir, "videos", st.ClipID+".mp4"))
		if e != nil {
			t.Errorf("shot %d: %v", i+1, e)
			continue
		}
		target := filepath.Join(out, fmt.Sprintf("m8-%s-%s.mp4", runID, sp.id))
		os.WriteFile(target, data, 0o644)
		t.Logf("shot %d (%s): clip %d bytes, resends %d -> %s", i+1, sp.name, len(data), st.Resends, target)
	}
}

// rewriteProbeLedgerLLM writes a ledger line for every language model ask this
// run made that is not in the ledger yet (the program's own log has them), and
// returns a short account of them for the run summary.
func rewriteProbeLedgerLLM(t *testing.T, s *Service, out, runID string) []map[string]any {
	calls, _ := List[LLMCall](s.store, "llm_call")
	sort.Slice(calls, func(i, j int) bool { return calls[i].At < calls[j].At })
	known := rewriteProbeLedgerIDs(out)
	summary := []map[string]any{}
	for _, call := range calls {
		if call.Kind != "clip" {
			continue
		}
		yuan := float64(call.InputTokens)/1e6*rewriteProbeYuanPerMInput + float64(call.OutputTokens)/1e6*rewriteProbeYuanPerMOutput
		item := map[string]any{"at": call.At, "model": call.Model, "stage": call.Stage, "status": call.Status, "httpStatus": call.HTTPStatus, "inputTokens": call.InputTokens, "outputTokens": call.OutputTokens, "totalMS": call.TotalMS, "retry": call.Retry, "estimatedYuan": yuan}
		if call.Error != "" {
			item["error"] = call.Error
		}
		summary = append(summary, item)
		if known[call.ID] {
			continue
		}
		rewriteProbeLedgerWrite(out, map[string]any{
			"at": time.Now().Format(time.RFC3339), "case": "m8-" + runID, "kind": "llm", "callID": call.ID, "model": call.Model,
			"inputTokens": call.InputTokens, "outputTokens": call.OutputTokens, "status": call.Status, "estimatedYuan": yuan,
			"note": fmt.Sprintf("estimate at an assumed %.0f / %.0f yuan per million input / output tokens", rewriteProbeYuanPerMInput, rewriteProbeYuanPerMOutput),
		})
		t.Logf("language model ask: %s, %d in / %d out tokens, %d ms, about ¥%.4f (assumed prices)", call.Status, call.InputTokens, call.OutputTokens, call.TotalMS, yuan)
	}
	return summary
}

func rewriteProbeLedgerVideo(out, runID string, task VideoTask) {
	rewriteProbeLedgerWrite(out, map[string]any{"at": time.Now().Format(time.RFC3339), "case": "m8-" + runID, "kind": "video", "request": task.RequestID, "attempt": task.Attempt, "model": task.Model, "seconds": task.Seconds, "resolution": task.Resolution, "estimatedYuan": task.EstimateYuan})
}

func rewriteProbeLedgerWrite(out string, line map[string]any) {
	f, e := os.OpenFile(filepath.Join(out, "ledger.jsonl"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if e != nil {
		return
	}
	defer f.Close()
	b, _ := json.Marshal(line)
	fmt.Fprintln(f, string(b))
}

// rewriteProbeLedgerIDs are the language model asks already in the ledger.
func rewriteProbeLedgerIDs(out string) map[string]bool {
	ids := map[string]bool{}
	b, _ := os.ReadFile(filepath.Join(out, "ledger.jsonl"))
	for _, l := range strings.Split(string(b), "\n") {
		var v struct {
			CallID string `json:"callID"`
		}
		if json.Unmarshal([]byte(l), &v) == nil && v.CallID != "" {
			ids[v.CallID] = true
		}
	}
	return ids
}

// rewriteProbeLedgerToday adds up the estimates written today (the day's limit is ¥20).
func rewriteProbeLedgerToday(out string) float64 {
	b, e := os.ReadFile(filepath.Join(out, "ledger.jsonl"))
	if e != nil {
		return 0
	}
	today := time.Now().Format("2006-01-02")
	sum := 0.0
	for _, l := range strings.Split(string(b), "\n") {
		var v struct {
			At   string  `json:"at"`
			Yuan float64 `json:"estimatedYuan"`
		}
		if json.Unmarshal([]byte(l), &v) == nil && strings.HasPrefix(v.At, today) {
			sum += v.Yuan
		}
	}
	return sum
}
