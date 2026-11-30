//go:build desktopqa

package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"imageworkbench/internal/admin"
	"imageworkbench/internal/packcheck"
)

func TestQABuilderProducesPackcheckCleanCreativeAndHostedVideoPackages(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/models"):
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"data":[{"id":"mock-agent"},{"id":"h3-enhanced-fast"}]}`))
		default:
			var body struct {
				Stream   bool `json:"stream"`
				Messages []struct {
					Content any `json:"content"`
				} `json:"messages"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body.Stream {
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = w.Write([]byte("event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"m\",\"type\":\"message\",\"role\":\"assistant\",\"model\":\"mock-agent\",\"content\":[],\"usage\":{\"input_tokens\":1,\"output_tokens\":0}}}\n\n"))
				_, _ = w.Write([]byte("event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n"))
				_, _ = w.Write([]byte("event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"OK\"}}\n\n"))
				_, _ = w.Write([]byte("event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n"))
				_, _ = w.Write([]byte("event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":1}}\n\n"))
				_, _ = w.Write([]byte("event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"))
				return
			}
			w.Header().Set("Content-Type", "application/json")
			if len(body.Messages) > 0 {
				if first, ok := body.Messages[0].Content.(string); ok && strings.HasPrefix(first, "Call capability_echo with nonce ") {
					nonce := strings.TrimPrefix(first, "Call capability_echo with nonce ")
					_, _ = w.Write([]byte(`{"id":"m","type":"message","role":"assistant","model":"mock-agent","content":[{"type":"tool_use","id":"t1","name":"capability_echo","input":{"nonce":` + mustJSON(nonce) + `}}],"stop_reason":"tool_use","usage":{"input_tokens":1,"output_tokens":1}}`))
					return
				}
				if parts, ok := body.Messages[0].Content.([]any); ok {
					_, _ = w.Write([]byte(`{"id":"m","type":"message","role":"assistant","model":"mock-agent","content":[{"type":"text","text":` + mustJSON(fakeVisionAnswer(parts)) + `}],"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":1}}`))
					return
				}
			}
			_, _ = w.Write([]byte(`{"id":"m","type":"message","role":"assistant","model":"mock-agent","content":[{"type":"text","text":"OK"}],"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":1}}`))
		}
	}))
	defer srv.Close()

	repo := t.TempDir()
	if e := os.MkdirAll(filepath.Join(repo, "scripts"), 0o755); e != nil {
		t.Fatal(e)
	}
	if e := os.MkdirAll(filepath.Join(repo, "docs"), 0o755); e != nil {
		t.Fatal(e)
	}
	_ = os.WriteFile(filepath.Join(repo, "scripts", "build.ps1"), []byte("# qa"), 0o644)
	_ = os.WriteFile(filepath.Join(repo, "wails.json"), []byte(`{"info":{"productVersion":"0.9.4"}}`), 0o644)
	_ = os.WriteFile(filepath.Join(repo, "docs", "CHANGELOG.md"), []byte("## 0.9.4\n\nQA notes\n"), 0o644)
	_ = os.WriteFile(filepath.Join(repo, ".gitignore"), []byte("release/\n"), 0o644)
	for _, args := range [][]string{
		{"init", "-q", "-b", admin.CreativeBranch},
		{"add", "-A"},
		{"-c", "user.name=qa", "-c", "user.email=qa@example.invalid", "commit", "-q", "-m", "qa"},
	} {
		if out, e := exec.Command("git", append([]string{"-C", repo}, args...)...).CombinedOutput(); e != nil {
			t.Fatalf("git %v: %v (%s)", args, e, out)
		}
	}

	a, e := admin.Open(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	if _, e = a.EnsureSigningKey(); e != nil {
		t.Fatal(e)
	}
	if e = a.SetRepoRoot(repo); e != nil {
		t.Fatal(e)
	}
	rel, e := a.BuildCreative(context.Background(), "0.9.4", "QA notes", "QA notes EN", qaBuilder{}, "", func(string) {})
	if e != nil {
		t.Fatalf("BuildCreative: %v", e)
	}
	if findings, e := packcheck.Check(rel.FullZip, packcheck.Options{}); e != nil || len(findings) > 0 {
		t.Fatalf("full zip packcheck: err=%v findings=%v", e, findings)
	}

	imgUp, e := a.SaveUpstream(admin.Upstream{Name: "QA Img", Kind: "image", BaseURL: srv.URL + "/v1", Model: "m"})
	if e != nil {
		t.Fatal(e)
	}
	llmUp, e := a.SaveUpstream(admin.Upstream{Name: "QA LLM", Kind: "llm", BaseURL: srv.URL + "/v1", Model: "mock-agent", Mode: "claude"})
	if e != nil {
		t.Fatal(e)
	}
	vidUp, e := a.SaveUpstream(admin.Upstream{Name: "QA Vid", Kind: "video", BaseURL: srv.URL + "/v1", Model: "h3-enhanced-fast", Resolution: "768p"})
	if e != nil {
		t.Fatal(e)
	}
	if _, e = a.ImportKeys(imgUp.ID, "primary", "sk-qa-img-p-0123456789", ""); e != nil {
		t.Fatal(e)
	}
	if _, e = a.ImportKeys(imgUp.ID, "backup", "sk-qa-img-b-0123456789", ""); e != nil {
		t.Fatal(e)
	}
	if _, e = a.ImportKeys(llmUp.ID, "primary", "sk-qa-llm-p-0123456789", ""); e != nil {
		t.Fatal(e)
	}
	if _, e = a.ImportKeys(vidUp.ID, "primary", "sk-qa-vid-p-0123456789", ""); e != nil {
		t.Fatal(e)
	}
	for _, k := range a.State().Keys {
		if k.Kind == "llm" && !k.Verified {
			if _, e = a.VerifyLLM(k.ID); e != nil {
				t.Fatalf("VerifyLLM: %v", e)
			}
		}
	}
	cust, e := a.CreateCustomer("QA Hosted", 10, 2)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = a.AutoAssign(cust.ID); e != nil {
		t.Fatal(e)
	}
	if _, e = a.AutoAssignVideo(cust.ID); e != nil {
		t.Fatal(e)
	}
	deliv, e := a.BuildPackage(context.Background(), cust.ID, "0.9.4", "", func(string) {})
	if e != nil {
		t.Fatalf("BuildPackage: %v", e)
	}
	if findings, e := packcheck.Check(deliv.Zip, packcheck.Options{CustomerFile: true}); e != nil || len(findings) > 0 {
		t.Fatalf("customer zip packcheck: err=%v findings=%v", e, findings)
	}
	r, e := zip.OpenReader(deliv.Zip)
	if e != nil {
		t.Fatal(e)
	}
	defer r.Close()
	hasFFmpeg := false
	for _, f := range r.File {
		if f.Name == "ffmpeg/ffmpeg.exe" {
			hasFFmpeg = true
		}
	}
	if !hasFFmpeg {
		t.Fatal("customer zip missing ffmpeg/ffmpeg.exe")
	}
}

// fakeVisionAnswer plays a language model that really looks at the image: the
// capability probe sends a solid RED or BLUE square (picked at random per run)
// and expects that exact word back, so the fake must read the pixel instead of
// always answering one colour.
func fakeVisionAnswer(parts []any) string {
	for _, p := range parts {
		part, _ := p.(map[string]any)
		source, _ := part["source"].(map[string]any)
		data, _ := source["data"].(string)
		raw, err := base64.StdEncoding.DecodeString(data)
		if err != nil {
			continue
		}
		img, err := png.Decode(bytes.NewReader(raw))
		if err != nil {
			continue
		}
		red, _, blue, _ := img.At(0, 0).RGBA()
		if red > blue {
			return "RED"
		}
		return "BLUE"
	}
	return "UNKNOWN"
}

func mustJSON(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}
