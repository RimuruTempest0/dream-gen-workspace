//go:build assistprobe

// Assist probe (0.9.18): a few real, cheap calls that show how the saved
// language model connection answers what the canvas assistant needs. It never
// runs in the normal test suite. The key is decrypted in-process and never
// printed; nothing is written to the data directory.
//
//   - one Messages request with two tools, streamed, asked with thinking
//     switched off first and, if that is refused, the way the program asks
//     today (compatible mode strips the field);
//
//   - the tool result sent back, to see the second turn;
//
//   - one sentence to the speech endpoint (text to speech), then that sound
//     sent to speech recognition.
//
//     IW_PROBE_ROOT  the canvas test data directory (default ../../.local/canvas-data)
//     IW_PROBE_LLM   language model connection name (default "deepseek")
//     IW_PROBE_OUT   optional folder for the spoken WAV
//
//     .tools/go/bin/go.exe test -tags assistprobe -run TestAssistProbe -v -timeout 5m ./internal/core
package core

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// assistProbeLine is the language model connection a probe asks, with its key,
// read from the canvas test data. Nothing is written there and neither is shown.
func assistProbeLine(t *testing.T) (Connection, string) {
	t.Helper()
	root := os.Getenv("IW_PROBE_ROOT")
	if root == "" {
		root = filepath.Join("..", "..", ".local", "canvas-data")
	}
	if !strings.Contains(strings.ToLower(root), "canvas-data") {
		t.Fatal("IW_PROBE_ROOT must be the canvas test data directory")
	}
	want := os.Getenv("IW_PROBE_LLM")
	if want == "" {
		want = "deepseek"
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
	var llm *Connection
	for i := range conns {
		c := normalizeConnection(conns[i])
		c.Credential = conns[i].Credential
		if c.Kind == "llm" && c.Name == want && c.Credential != "" {
			llm = &c
			break
		}
	}
	if llm == nil {
		t.Fatalf("no language model connection named %q with a key", want)
	}
	sealed, e := readOwned(root, "secrets/"+llm.Credential+".bin")
	if e != nil {
		t.Fatal(e)
	}
	plain, e := Unprotect(sealed)
	if e != nil {
		t.Fatal("the key could not be decrypted")
	}
	key := strings.TrimSpace(string(plain))
	t.Logf("connection %q, model %q, mode %s, auth %s", llm.Name, llm.Model, llm.Mode, llm.AuthMode)
	return *llm, key
}

func TestAssistProbe(t *testing.T) {
	llm, key := assistProbeLine(t)

	client := llmHTTPClient()
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()

	tools := []any{
		map[string]any{"name": "add_card", "description": "Add a card to the canvas.", "input_schema": map[string]any{
			"type": "object", "additionalProperties": false, "required": []string{"kind"},
			"properties": map[string]any{"kind": map[string]any{"type": "string", "enum": []string{"script", "image_gen", "video_gen", "audio_gen"}}, "text": map[string]any{"type": "string"}},
		}},
		map[string]any{"name": "ask_user", "description": "Ask the person a question.", "input_schema": map[string]any{
			"type": "object", "additionalProperties": false, "required": []string{"question"},
			"properties": map[string]any{"question": map[string]any{"type": "string"}},
		}},
	}
	system := "You are an assistant working with a person on a canvas. Reply in the person's language, one short sentence, then use a tool when the task needs one."
	first := []any{map[string]any{"role": "user", "content": "帮我加一张文字稿卡片，内容写：清晨的海边，一只小狗在追浪花。"}}

	ask := func(label string, messages []any, thinkingOff bool) (blocks []map[string]any, stop string, status int) {
		body := map[string]any{"model": llm.Model, "max_tokens": 2048, "system": system, "messages": messages, "tools": tools, "stream": true}
		if thinkingOff {
			body["thinking"] = map[string]any{"type": "disabled"}
		}
		started := time.Now()
		resp, e := messagesRequest(ctx, client, llm, key, body)
		if e != nil {
			t.Fatalf("%s: no answer: %v", label, redactIn("en", e.Error(), key))
		}
		defer resp.Body.Close()
		status = resp.StatusCode
		if status != 200 {
			raw, _ := io.ReadAll(io.LimitReader(resp.Body, 2000))
			t.Logf("%s: HTTP %d: %s", label, status, redactIn("en", string(raw), key))
			return nil, "", status
		}
		var firstByte, firstText time.Duration
		types := map[string]int{}
		var cur map[string]any
		var partial strings.Builder
		var usage json.RawMessage
		e = readSSE(ctx, resp.Body, func(frame []byte) error {
			if firstByte == 0 {
				firstByte = time.Since(started)
			}
			var ev struct {
				Type         string          `json:"type"`
				ContentBlock map[string]any  `json:"content_block"`
				Delta        map[string]any  `json:"delta"`
				Usage        json.RawMessage `json:"usage"`
			}
			data := ""
			for _, line := range strings.Split(string(frame), "\n") {
				if strings.HasPrefix(line, "data:") {
					data += strings.TrimSpace(strings.TrimPrefix(line, "data:"))
				}
			}
			if json.Unmarshal([]byte(data), &ev) != nil {
				return nil
			}
			types[ev.Type]++
			switch ev.Type {
			case "content_block_start":
				cur = ev.ContentBlock
				partial.Reset()
			case "content_block_delta":
				kind, _ := ev.Delta["type"].(string)
				types["delta:"+kind]++
				switch kind {
				case "text_delta":
					if firstText == 0 {
						firstText = time.Since(started)
					}
					s, _ := ev.Delta["text"].(string)
					old, _ := cur["text"].(string)
					cur["text"] = old + s
				case "thinking_delta":
					s, _ := ev.Delta["thinking"].(string)
					old, _ := cur["thinking"].(string)
					cur["thinking"] = old + s
				case "signature_delta":
					s, _ := ev.Delta["signature"].(string)
					old, _ := cur["signature"].(string)
					cur["signature"] = old + s
				case "input_json_delta":
					s, _ := ev.Delta["partial_json"].(string)
					partial.WriteString(s)
				}
			case "content_block_stop":
				if cur != nil {
					if cur["type"] == "tool_use" {
						var in map[string]any
						if json.Unmarshal([]byte(partial.String()), &in) != nil {
							in = map[string]any{}
						}
						cur["input"] = in
					}
					blocks = append(blocks, cur)
					cur = nil
				}
			case "message_delta":
				if s, ok := ev.Delta["stop_reason"].(string); ok {
					stop = s
				}
				if len(ev.Usage) > 0 {
					usage = ev.Usage
				}
			}
			return nil
		})
		if e != nil {
			t.Logf("%s: stream ended with: %v", label, redactIn("en", e.Error(), key))
		}
		t.Logf("%s: first byte %v, first text %v, whole %v, stop %q, events %v, usage %s", label, firstByte.Round(time.Millisecond), firstText.Round(time.Millisecond), time.Since(started).Round(time.Millisecond), stop, types, usage)
		for _, b := range blocks {
			switch b["type"] {
			case "text":
				t.Logf("  text: %v", b["text"])
			case "thinking":
				s, _ := b["thinking"].(string)
				sig, _ := b["signature"].(string)
				t.Logf("  thinking: %d runes, signature %d bytes", len([]rune(s)), len(sig))
			case "tool_use":
				in, _ := json.Marshal(b["input"])
				t.Logf("  tool_use: %v id=%v input=%s", b["name"], b["id"], in)
			default:
				t.Logf("  block %v", b["type"])
			}
		}
		return blocks, stop, status
	}

	blocks, stop, status := ask("thinking off", first, true)
	thinkingOff := status == 200
	if !thinkingOff {
		blocks, stop, status = ask("thinking as the provider chooses", first, false)
	}
	if status != 200 {
		t.Fatal("the language model refused both requests")
	}
	if stop == "tool_use" {
		assistant := make([]any, 0, len(blocks))
		var results []any
		for _, b := range blocks {
			assistant = append(assistant, b)
			if b["type"] == "tool_use" {
				results = append(results, map[string]any{"type": "tool_result", "tool_use_id": b["id"], "content": `{"ok":true,"card":"script-1"}`})
			}
		}
		second := append(append([]any{}, first...), map[string]any{"role": "assistant", "content": assistant}, map[string]any{"role": "user", "content": results})
		ask("after the tool result", second, thinkingOff)
	}

	// Speech: the endpoints live on the service's origin, not under the Messages base.
	u, e := url.Parse(llm.BaseURL)
	if e != nil {
		t.Fatal("the connection address could not be read")
	}
	origin := u.Scheme + "://" + u.Host
	speak := func(text string) []byte {
		b, _ := json.Marshal(map[string]any{"text": text, "format": "wav"})
		r, _ := http.NewRequestWithContext(ctx, "POST", origin+"/v1/tools/tts", bytes.NewReader(b))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Authorization", "Bearer "+key)
		started := time.Now()
		resp, e := client.Do(r)
		if e != nil {
			t.Logf("tts: no answer: %v", redactIn("en", e.Error(), key))
			return nil
		}
		defer resp.Body.Close()
		first := make([]byte, 1)
		_, _ = io.ReadFull(resp.Body, first)
		firstByte := time.Since(started)
		rest, _ := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
		wav := append(first, rest...)
		if resp.StatusCode != 200 {
			t.Logf("tts: HTTP %d: %s", resp.StatusCode, redactIn("en", string(wav[:min(len(wav), 600)]), key))
			return nil
		}
		t.Logf("tts: %d runes -> %d bytes, type %q, first byte %v, whole %v", len([]rune(text)), len(wav), resp.Header.Get("Content-Type"), firstByte.Round(time.Millisecond), time.Since(started).Round(time.Millisecond))
		if len(wav) > 44 {
			t.Logf("tts: header %q %q, riff size %#x, format %d, channels %d, rate %d, bits %d, %q, data size %#x",
				wav[0:4], wav[8:12], binary.LittleEndian.Uint32(wav[4:8]), binary.LittleEndian.Uint16(wav[20:22]), binary.LittleEndian.Uint16(wav[22:24]),
				binary.LittleEndian.Uint32(wav[24:28]), binary.LittleEndian.Uint16(wav[34:36]), wav[36:40], binary.LittleEndian.Uint32(wav[40:44]))
		}
		return wav
	}
	wav := speak("好的，我来加一张文字稿卡片。")
	speak("One short English sentence.")
	if len(wav) <= 44 {
		t.Fatal("no speech came back")
	}
	if out := os.Getenv("IW_PROBE_OUT"); out != "" {
		_ = os.MkdirAll(out, 0o755)
		_ = os.WriteFile(filepath.Join(out, "assist-probe.wav"), wav, 0o644)
	}
	// The stream leaves the two sizes unknown; recognition wants a real header.
	if len(wav) > 44 && binary.LittleEndian.Uint32(wav[4:8]) == 0xFFFFFFFF {
		binary.LittleEndian.PutUint32(wav[4:8], uint32(len(wav)-8))
		binary.LittleEndian.PutUint32(wav[40:44], uint32(len(wav)-44))
	}
	var form bytes.Buffer
	mw := multipart.NewWriter(&form)
	part, _ := mw.CreateFormFile("file", "speech.wav")
	_, _ = part.Write(wav)
	_ = mw.Close()
	r, _ := http.NewRequestWithContext(ctx, "POST", origin+"/v1/tools/asr", &form)
	r.Header.Set("Content-Type", mw.FormDataContentType())
	r.Header.Set("Authorization", "Bearer "+key)
	started := time.Now()
	resp, e := client.Do(r)
	if e != nil {
		t.Fatalf("asr: no answer: %v", redactIn("en", e.Error(), key))
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	t.Logf("asr: HTTP %d in %v: %s", resp.StatusCode, time.Since(started).Round(time.Millisecond), redactIn("en", string(raw), key))
}
