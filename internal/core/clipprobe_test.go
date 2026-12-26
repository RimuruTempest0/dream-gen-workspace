//go:build clipprobe

// Clip probe (milestone 3, 0.9.2): one real, paid run of the program's own clip
// code. It never runs in the normal test suite. It reads one saved connection of
// the canvas test data directory (key decrypted in-process, never printed), makes
// a fresh data directory under <root>/probe/, adds the key as a 视频服务 there,
// and asks for the clips of two shots of one short Chinese script through the
// same plan, request, queue, polling and download code the program uses (nothing
// is copied from the h3 probe). Results: <root>/probe/m3-*.
//
//	IW_PROBE_ROOT   data directory (the canvas test copy, never the real one)
//	IW_PROBE_CONN   connection name (default "TOKEN 源头")
//	IW_PROBE_IMAGE  reference image (default <root>/probe/ref-dog.jpg)
//
//	.tools/go/bin/go.exe test -tags clipprobe -run TestClipProbe -v -timeout 40m ./internal/core
package core

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestClipProbe(t *testing.T) {
	root := os.Getenv("IW_PROBE_ROOT")
	if root == "" || !strings.Contains(strings.ToLower(root), "canvas-data") {
		t.Fatal("IW_PROBE_ROOT must be the canvas test data directory")
	}
	name := os.Getenv("IW_PROBE_CONN")
	if name == "" {
		name = "TOKEN 源头"
	}
	out := filepath.Join(root, "probe")
	if spent := ledgerToday(out); spent > 15 {
		t.Fatalf("the day's budget is nearly used: ¥%.2f", spent)
	}
	st, e := Open(root)
	if e != nil {
		t.Fatal(e)
	}
	conns, e := List[Connection](st, "connection")
	st.Close()
	if e != nil {
		t.Fatal(e)
	}
	var c *Connection
	for i := range conns {
		if conns[i].Name == name {
			c = &conns[i]
		}
	}
	if c == nil || c.Credential == "" {
		t.Fatalf("connection %q with a key not found", name)
	}
	sealed, e := readOwned(root, "secrets/"+c.Credential+".bin")
	if e != nil {
		t.Fatal(e)
	}
	plain, e := Unprotect(sealed)
	if e != nil {
		t.Fatal("key could not be decrypted")
	}
	key := strings.TrimSpace(string(plain))

	// A fresh data directory for this run, inside the probe folder.
	runID := time.Now().Format("20060102-150405")
	dir := filepath.Join(out, "m3-data-"+runID)
	s, e := NewService(dir)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	s.Start(nil)
	conn, e := s.SaveConnection(ConnectionInput{Kind: "video", Name: name, BaseURL: c.BaseURL, Key: key})
	if e != nil {
		t.Fatal(e)
	}
	t.Logf("video service saved: base %s, line %s, %s", conn.BaseURL, conn.Model, conn.Resolution)

	imagePath := os.Getenv("IW_PROBE_IMAGE")
	if imagePath == "" {
		imagePath = filepath.Join(out, "ref-dog.jpg")
	}
	raw, e := os.ReadFile(imagePath)
	if e != nil {
		t.Fatal(e)
	}
	ref, e := s.ImportImage("ref-dog.jpg", base64.StdEncoding.EncodeToString(raw))
	if e != nil {
		t.Fatal(e)
	}

	// One short script, two shots; the seconds are what the program's own estimate gives.
	narrations := []string{"清晨的海边，一只小狗在沙滩上奔跑。", "它回头望向远方，尾巴摇得很快。"}
	canvas, e := s.CreateCanvas("片段实测 " + runID)
	if e != nil {
		t.Fatal(e)
	}
	script := scriptCard("s1", strings.Join(narrations, ""))
	script.Look = "一只金色的小狗，毛发蓬松，暖色调，清晨柔光，写实风格"
	canvas.Cards = []CanvasCard{script}
	requests := []string{}
	ids := []string{}
	for i, n := range narrations {
		shot := shotCard(fmt.Sprintf("h%d", i+1), "s1", i+1)
		shot.Narration = n
		shot.Visual = []string{"中景，小狗在海边的沙滩上欢快地奔跑，浪花在身后涌起，镜头平行跟随", "近景，小狗停下来回头望向远方，尾巴快速摇动，海风吹动毛发，镜头缓缓推近"}[i]
		shot.Seconds = shotSeconds(n)
		shot.Candidates = []string{ref.ID}
		req := fmt.Sprintf("m3-%s-%d", runID, i+1)
		shot.ClipRequests = []string{req}
		requests = append(requests, req)
		ids = append(ids, shot.ID)
		canvas.Cards = append(canvas.Cards, shot)
	}
	canvas.VideoConnectionID = conn.ID
	if canvas, e = s.SaveCanvas(canvas); e != nil {
		t.Fatal(e)
	}
	plan, e := s.PlanClips(canvas.ID, ids)
	if e != nil {
		t.Fatal(e)
	}
	if !plan.Line.Ready || plan.Clips != 2 || plan.EstimateYuan <= 0 || plan.EstimateYuan > 3 {
		t.Fatalf("unexpected plan: %+v", plan)
	}
	t.Logf("plan: %d clips, %d seconds, estimate ¥%.3f on %s %s", plan.Clips, plan.Seconds, plan.EstimateYuan, plan.Line.Model, plan.Line.Resolution)
	reqs := []ClipRequest{{CardID: ids[0], RequestID: requests[0]}, {CardID: ids[1], RequestID: requests[1]}}
	sent, e := s.GenerateClips(canvas.ID, reqs, plan.Token)
	if e != nil {
		t.Fatal(e)
	}
	for _, r := range sent {
		if r.Error != "" {
			t.Fatal("not queued:", r.Error)
		}
	}
	started := time.Now()
	deadline := started.Add(30 * time.Minute)
	final := map[string]ClipState{}
	for time.Now().Before(deadline) && len(final) < len(requests) {
		time.Sleep(10 * time.Second)
		states, e := s.CanvasClipStates(requests)
		if e != nil {
			t.Fatal(e)
		}
		for _, st := range states {
			if st.State != "waiting" && st.State != "unsent" {
				final[st.RequestID] = st
			}
		}
		t.Logf("%s: %s", time.Since(started).Round(time.Second), summarize(states))
	}

	// Results: the files, the states without anything secret, the ledger.
	s.mu.Lock()
	tasks, _ := s.listVideoTasks()
	s.mu.Unlock()
	type taskInfo struct {
		Request, Status, Error string
		Attempt, Seconds       int
		Estimate               float64
		Accepted, Finished     string
		Bytes                  int64
	}
	report := []taskInfo{}
	for _, task := range tasks {
		report = append(report, taskInfo{task.RequestID, task.Status, task.Error, task.Attempt, task.Seconds, task.EstimateYuan, task.AcceptedAt, task.FinishedAt, task.Bytes})
		if task.AcceptedAt != "" {
			ledgerLine(out, runID, task)
		}
	}
	b, _ := json.MarshalIndent(map[string]any{"plan": plan, "tasks": report, "waited": time.Since(started).Round(time.Second).String()}, "", "  ")
	os.WriteFile(filepath.Join(out, "m3-"+runID+"-run.json"), b, 0o644)
	ffprobe := filepath.Join("..", "..", ".tools", "ffmpeg", "bin", "ffprobe.exe")
	for i, req := range requests {
		st, ok := final[req]
		if !ok || st.State != "done" {
			t.Errorf("shot %d did not finish: %+v", i+1, st)
			continue
		}
		data, e := os.ReadFile(filepath.Join(dir, "videos", st.ClipID+".mp4"))
		if e != nil {
			t.Errorf("shot %d: %v", i+1, e)
			continue
		}
		target := filepath.Join(out, fmt.Sprintf("m3-%s-%d.mp4", runID, i+1))
		os.WriteFile(target, data, 0o644)
		t.Logf("shot %d: clip %d bytes, resends %d -> %s", i+1, len(data), st.Resends, filepath.Base(target))
		if info, e := exec.Command(ffprobe, "-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,duration", "-of", "compact", target).CombinedOutput(); e == nil {
			t.Logf("ffprobe shot %d:\n%s", i+1, strings.TrimSpace(string(info)))
			os.WriteFile(target+".ffprobe.txt", info, 0o644)
		}
	}
}

func summarize(states []ClipState) string {
	parts := []string{}
	for _, st := range states {
		parts = append(parts, fmt.Sprintf("%s/%s resends=%d", st.State, st.Stage, st.Resends))
	}
	return strings.Join(parts, "; ")
}

// ledgerLine records the estimated cost of an accepted request (the estimate of
// the program's own price list) in the same ledger the h3 probe uses.
func ledgerLine(out, runID string, task VideoTask) {
	f, e := os.OpenFile(filepath.Join(out, "ledger.jsonl"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if e != nil {
		return
	}
	defer f.Close()
	line, _ := json.Marshal(map[string]any{"at": time.Now().Format(time.RFC3339), "case": "m3-" + runID, "request": task.RequestID, "attempt": task.Attempt, "model": task.Model, "seconds": task.Seconds, "resolution": task.Resolution, "estimatedYuan": task.EstimateYuan})
	fmt.Fprintln(f, string(line))
}

// ledgerToday adds up the estimates written today (the day's limit is ¥20).
func ledgerToday(out string) float64 {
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
