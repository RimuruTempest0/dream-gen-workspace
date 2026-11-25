//go:build h3probe

// H3 probe: a handful of real, paid video requests to settle the canvas design
// (docs/adr/0006). It never runs in the normal test suite. It reads one saved
// connection of a data directory (key decrypted in-process, never printed) and
// writes each case's responses and video under <root>/probe/.
//
//	IW_PROBE_ROOT   data directory (the canvas test copy, never the real one)
//	IW_PROBE_CONN   connection name (default "TOKEN 源头")
//	IW_PROBE_CASES  comma list of case ids to run, e.g. "1,2,4,5"
//	IW_PROBE_IMAGE  reference image file for the image cases
//	IW_PROBE_AUDIO  reference audio file for case 6
//
//	.tools/go/bin/go.exe test -tags h3probe -run TestH3Probe -v -timeout 90m ./internal/core
package core

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type probeCase struct {
	id, model, note string
	seconds         int
	resolution      string
	extra           func(t *testing.T) map[string]any // fields merged into the request
	perSecond       float64                            // yuan, lowest tier, for the ledger
}

const (
	probeLine1 = "竖屏画面：清晨的海边，一位穿白色毛衣的年轻女子沿着沙滩慢慢走，镜头缓缓跟随。画外有一位女声旁白，用普通话清楚、平稳地说：“每一个清晨，都是重新开始的机会。”"
	probeLine2 = "竖屏画面：以参考图的画面为准，镜头缓缓推进，画面里的主体轻微动起来。画外有一位女声旁白，用普通话清楚、平稳地说：“慢一点也没关系，你一直在往前走。”"
	probeLine6 = "竖屏画面：傍晚的城市天台，一位年轻女子望向远处的灯光，微风吹动头发。画外有一位女声旁白，声音和参考音频里的人一样，用普通话清楚、平稳地说：“慢一点也没关系，你一直在往前走。”"
)

func dataURI(t *testing.T, env string) string {
	t.Helper()
	p := os.Getenv(env)
	if p == "" {
		t.Fatalf("%s is not set", env)
	}
	b, e := os.ReadFile(p)
	if e != nil {
		t.Fatal(e)
	}
	mime := http.DetectContentType(b)
	if strings.HasSuffix(strings.ToLower(p), ".mp3") {
		mime = "audio/mpeg"
	}
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(b)
}

func probeCases() []probeCase {
	return []probeCase{
		{id: "1", model: "h3-enhanced-fast", note: "text only, Chinese narration in prompt", seconds: 5, resolution: "480p", perSecond: 0.05,
			extra: func(*testing.T) map[string]any { return map[string]any{"prompt": probeLine1} }},
		{id: "2a", model: "h3-enhanced-fast", note: "reference image as data URI in input_reference", seconds: 5, resolution: "480p", perSecond: 0.05,
			extra: func(t *testing.T) map[string]any {
				return map[string]any{"prompt": probeLine2, "input_reference": dataURI(t, "IW_PROBE_IMAGE")}
			}},
		{id: "2b", model: "h3-enhanced-fast", note: "reference image as data URI in extra.reference_images", seconds: 5, resolution: "480p", perSecond: 0.05,
			extra: func(t *testing.T) map[string]any {
				return map[string]any{"prompt": probeLine2, "extra": map[string]any{"reference_images": []any{map[string]any{"url": dataURI(t, "IW_PROBE_IMAGE"), "role": "reference_image"}}}}
			}},
		{id: "4", model: "h3-turbo", note: "same as case 1 on the cheapest line", seconds: 5, resolution: "480p", perSecond: 0.03,
			extra: func(*testing.T) map[string]any { return map[string]any{"prompt": probeLine1} }},
		{id: "5", model: "h3-enhanced-fast", note: "case 1 with generate_audio=false", seconds: 5, resolution: "480p", perSecond: 0.05,
			extra: func(*testing.T) map[string]any { return map[string]any{"prompt": probeLine1, "generate_audio": false} }},
		{id: "7", model: "h3-nosub", note: "same as case 1 on the no-subtitle line", seconds: 5, resolution: "480p", perSecond: 0.07,
			extra: func(*testing.T) map[string]any { return map[string]any{"prompt": probeLine1} }},
		{id: "8", model: "h3-enhanced-fast", note: "case 1 asking for no on-screen text (prompt + negative_prompt)", seconds: 5, resolution: "480p", perSecond: 0.05,
			extra: func(*testing.T) map[string]any {
				return map[string]any{"prompt": probeLine1 + "画面里不要出现字幕、标题或任何文字，旁白只用声音表达。", "negative_prompt": "字幕, 文字, 标题, 水印, subtitles, captions, text"}
			}},
		{id: "6", model: "h3-audio-fast", note: "reference audio (voice from case 1) as data URI", seconds: 5, resolution: "480p", perSecond: 0.05,
			extra: func(t *testing.T) map[string]any {
				return map[string]any{"prompt": probeLine6, "extra": map[string]any{"reference_audios": []any{map[string]any{"url": dataURI(t, "IW_PROBE_AUDIO")}}}}
			}},
	}
}

func TestH3Probe(t *testing.T) {
	root := os.Getenv("IW_PROBE_ROOT")
	if root == "" || !strings.Contains(strings.ToLower(root), "canvas-data") {
		t.Fatal("IW_PROBE_ROOT must be the canvas test data directory")
	}
	name := os.Getenv("IW_PROBE_CONN")
	if name == "" {
		name = "TOKEN 源头"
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
	key := string(plain)
	base := strings.TrimSuffix(strings.TrimRight(c.BaseURL, "/"), "/videos")
	if !strings.HasSuffix(base, "/v1") {
		base += "/v1"
	}
	out := filepath.Join(root, "probe")
	if e := os.MkdirAll(out, 0o755); e != nil {
		t.Fatal(e)
	}
	want := map[string]bool{}
	for _, id := range strings.Split(os.Getenv("IW_PROBE_CASES"), ",") {
		if id = strings.TrimSpace(id); id != "" {
			want[id] = true
		}
	}
	client := &http.Client{Timeout: 3 * time.Minute}
	if want["0"] {
		// Free: model list (H3 lines only) and balance.
		for _, path := range []string{"/models", "/balance", "/videos?limit=10"} {
			req, _ := http.NewRequest("GET", base+path, nil)
			req.Header.Set("Authorization", "Bearer "+key)
			res, e := client.Do(req)
			if e != nil {
				t.Logf("GET %s network error: %v", path, e)
				continue
			}
			b, _ := io.ReadAll(res.Body)
			res.Body.Close()
			if path == "/models" {
				var m struct {
					Data []struct {
						ID string `json:"id"`
					} `json:"data"`
				}
				json.Unmarshal(b, &m)
				var h3 []string
				for _, d := range m.Data {
					if strings.HasPrefix(d.ID, "h3-") {
						h3 = append(h3, d.ID)
					}
				}
				t.Logf("GET /models HTTP %d: %d models, H3 lines: %v", res.StatusCode, len(m.Data), h3)
			} else {
				t.Logf("GET %s HTTP %d: %s", path, res.StatusCode, clip(b))
			}
		}
	}
	for _, pc := range probeCases() {
		if !want[pc.id] {
			continue
		}
		t.Run(pc.id, func(t *testing.T) { runProbeCase(t, client, base, key, out, pc) })
	}
}

func runProbeCase(t *testing.T, client *http.Client, base, key, out string, pc probeCase) {
	body := map[string]any{"model": pc.model, "seconds": pc.seconds, "resolution": pc.resolution, "ratio": "9:16"}
	for k, v := range pc.extra(t) {
		body[k] = v
	}
	raw, _ := json.Marshal(body)
	logf := func(format string, a ...any) {
		line := fmt.Sprintf("%s case %s: %s", time.Now().Format(time.RFC3339), pc.id, fmt.Sprintf(format, a...))
		t.Log(line)
		f, e := os.OpenFile(filepath.Join(out, "probe.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
		if e == nil {
			fmt.Fprintln(f, line)
			f.Close()
		}
	}
	call := func(method, url string, payload []byte) (int, []byte) {
		req, _ := http.NewRequest(method, url, bytes.NewReader(payload))
		req.Header.Set("Authorization", "Bearer "+key)
		if payload != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		res, e := client.Do(req)
		if e != nil {
			logf("%s %s network error: %v", method, strings.TrimPrefix(url, base), e)
			return 0, nil
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return res.StatusCode, b
	}
	logf("create model=%s %s (request %d bytes)", pc.model, pc.note, len(raw))
	code, b := call("POST", base+"/videos", raw)
	os.WriteFile(filepath.Join(out, pc.id+"-create.json"), b, 0o644)
	logf("create HTTP %d: %s", code, clip(b))
	var job struct {
		ID     string `json:"id"`
		Status string `json:"status"`
	}
	if code/100 != 2 || json.Unmarshal(b, &job) != nil || job.ID == "" {
		return
	}
	ledger(out, pc)
	deadline := time.Now().Add(20 * time.Minute)
	var last []byte
	for time.Now().Before(deadline) {
		time.Sleep(10 * time.Second)
		code, last = call("GET", base+"/videos/"+job.ID, nil)
		var st struct {
			Status   string `json:"status"`
			Progress any    `json:"progress"`
			VideoURL string `json:"video_url"`
		}
		json.Unmarshal(last, &st)
		logf("poll HTTP %d status=%s progress=%v", code, st.Status, st.Progress)
		if st.Status == "completed" || st.Status == "failed" || st.Status == "cancelled" {
			break
		}
	}
	os.WriteFile(filepath.Join(out, pc.id+"-final.json"), last, 0o644)
	logf("final: %s", clip(last))
	code, video := call("GET", base+"/videos/"+job.ID+"/content", nil)
	if code == 200 && len(video) > 1000 {
		os.WriteFile(filepath.Join(out, pc.id+".mp4"), video, 0o644)
		logf("saved %s.mp4 (%d bytes, %s)", pc.id, len(video), http.DetectContentType(video))
	} else {
		logf("content HTTP %d: %s", code, clip(video))
	}
}

// ledger records the estimated cost of an accepted paid request (lowest tier).
func ledger(out string, pc probeCase) {
	f, e := os.OpenFile(filepath.Join(out, "ledger.jsonl"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if e != nil {
		return
	}
	defer f.Close()
	b, _ := json.Marshal(map[string]any{"at": time.Now().Format(time.RFC3339), "case": pc.id, "model": pc.model, "seconds": pc.seconds, "resolution": pc.resolution, "estimatedYuan": pc.perSecond * float64(pc.seconds)})
	fmt.Fprintln(f, string(b))
}

func clip(b []byte) string {
	s := string(b)
	if len(s) > 600 {
		s = s[:600] + "…"
	}
	return s
}
