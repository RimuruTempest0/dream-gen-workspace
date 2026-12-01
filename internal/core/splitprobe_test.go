//go:build splitprobe

// Split probe: a few real, cheap requests to the AI 模型 connection already set
// up in the canvas test data directory, to see whether SplitScript's core
// logic keeps the narration word for word and how good the 画面说明 and 人物与
// 画风 are. It never runs in the normal test suite. The data directory is
// copied first (database and secrets) so nothing in it is changed; the key is
// decrypted in-process and never printed. Results go to <root>/probe/:
// split-<n>.json for each script and one line per run in ledger.jsonl.
//
//	IW_PROBE_ROOT  data directory (the canvas test copy, never the real one)
//	IW_PROBE_CONN  name of the AI 模型 connection to use (default: the first one with a key)
//
//	.tools/go/bin/go.exe test -tags splitprobe -run TestSplitProbe -v -timeout 20m ./internal/core
package core

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Assumed prices for the estimate, in yuan per million tokens (the real price
// of the connection is not known to the program).
const (
	probeYuanPerMInput  = 4.0
	probeYuanPerMOutput = 16.0
)

var splitProbeScripts = []struct{ name, lang, text string }{
	{"zh-morning", "zh-CN", "每一个清晨，都是重新开始的机会。昨天的疲惫和遗憾，已经留在了昨天。\n\n起床，推开窗，让第一缕阳光落在脸上。慢慢地煮一杯咖啡，给自己十分钟，什么也不想。\n\n你不需要一下子变得很好，只需要比昨天多走一小步。慢一点也没关系，你一直在往前走。"},
	{"en-harbour", "en", "The harbour wakes before the town does. Fishermen carry crates down to the boats while the lamps are still on. By six, the first boat is out past the lighthouse, and the water turns from grey to gold.\n\nA girl in a yellow raincoat counts the gulls from the pier. \"Seven,\" she whispers. Then, a moment later, \"Eight.\" She is certain that today will be a good day."},
	{"zh-shop", "zh-CN", "这是我们工作室新做的一款手工陶瓷杯。杯身用的是本地高岭土，每一只都由师傅手工拉坯，釉色在不同光线下会有细微的变化。\n\n杯口的弧度是反复试过二十几次才定下来的，端起来刚好贴合嘴唇。容量三百五十毫升，早上一杯咖啡，下午一杯茶，刚刚好。\n\n买回家用一用，你会发现，好的日子是从一只好杯子开始的。"},
}

func TestSplitProbe(t *testing.T) {
	root := os.Getenv("IW_PROBE_ROOT")
	if root == "" || !strings.Contains(strings.ToLower(root), "canvas-data") {
		t.Fatal("IW_PROBE_ROOT must be the canvas test data directory")
	}
	// A copy, so the canvas test data stays as it is.
	st, e := Open(root)
	if e != nil {
		t.Fatal(e)
	}
	work := t.TempDir()
	if e = st.Snapshot(filepath.Join(work, "app.db")); e != nil {
		t.Fatal(e)
	}
	st.Close()
	if e = os.CopyFS(filepath.Join(work, "secrets"), os.DirFS(filepath.Join(root, "secrets"))); e != nil {
		t.Fatal(e)
	}
	s, e := NewService(work)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Dispose()
	var c Connection
	var key string
	want := os.Getenv("IW_PROBE_CONN")
	s.mu.Lock()
	conns, _ := List[Connection](s.store, "connection")
	for _, conn := range conns {
		conn = normalizeConnection(conn)
		if conn.Kind != "llm" || conn.Model == "" || (want != "" && conn.Name != want) {
			continue
		}
		if k, e := s.key(conn.Credential); e == nil && k != "" {
			c, key = conn, k
			break
		}
	}
	s.mu.Unlock()
	if key == "" {
		t.Skip("no AI model connection with a key in", root)
	}
	t.Logf("AI model connection: %q, model %q", c.Name, c.Model)
	out := filepath.Join(root, "probe")
	if e = os.MkdirAll(out, 0o755); e != nil {
		t.Fatal(e)
	}
	for i, sc := range splitProbeScripts {
		started := time.Now()
		ctx, cancel := context.WithTimeout(context.Background(), splitTimeout)
		res, err := s.splitScript(ctx, c, key, sc.lang, sc.text, "", 0)
		cancel()
		file := map[string]any{"name": sc.name, "lang": sc.lang, "script": sc.text, "seconds": time.Since(started).Seconds()}
		if err != nil {
			file["error"] = s.redact(err.Error(), key)
			t.Errorf("%s: %v", sc.name, file["error"])
		} else {
			joined := ""
			for _, sh := range res.Shots {
				joined += sh.Narration
			}
			strip := func(v string) string { return strings.Join(strings.Fields(v), "") }
			file["verbatim"] = strip(joined) == strip(sc.text)
			file["result"] = res
			t.Logf("%s: %d shots, verbatim=%v, %.1fs, look: %s", sc.name, len(res.Shots), file["verbatim"], time.Since(started).Seconds(), res.Look)
			for _, sh := range res.Shots {
				t.Logf("   [%ds check=%v] %s\n      -> %s", sh.Seconds, sh.Check, sh.Narration, sh.Visual)
			}
		}
		b, _ := json.MarshalIndent(file, "", "  ")
		if e = os.WriteFile(filepath.Join(out, fmt.Sprintf("split-%d.json", i+1)), b, 0o644); e != nil {
			t.Fatal(e)
		}
	}
	// The cost: tokens of this run's calls at assumed prices.
	calls, _ := List[LLMCall](s.store, "llm_call")
	var in, outTok int64
	n := 0
	for _, call := range calls {
		if call.Kind == "split" {
			in, outTok, n = in+call.InputTokens, outTok+call.OutputTokens, n+1
		}
	}
	yuan := float64(in)/1e6*probeYuanPerMInput + float64(outTok)/1e6*probeYuanPerMOutput
	f, e := os.OpenFile(filepath.Join(out, "ledger.jsonl"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	line, _ := json.Marshal(map[string]any{
		"at": time.Now().Format(time.RFC3339), "case": "split-probe", "model": c.Model, "requests": n,
		"inputTokens": in, "outputTokens": outTok, "estimatedYuan": yuan,
		"note": fmt.Sprintf("estimate at an assumed %.0f / %.0f yuan per million input / output tokens", probeYuanPerMInput, probeYuanPerMOutput),
	})
	fmt.Fprintln(f, string(line))
	t.Logf("%d requests, %d input and %d output tokens, about %.4f yuan (assumed prices)", n, in, outTok, yuan)
}
