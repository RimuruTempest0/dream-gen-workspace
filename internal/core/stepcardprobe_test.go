//go:build stepcardprobe

// Step card smoke test, setup half (0.9.13, ticket 05): the real-service smoke of
// the stepped 文字稿 card. It never runs in the normal test suite and it makes no
// request to any model service. It reads the connections of the canvas test data
// directory the way the 2026-12-02 clip rewrite probe does (a copy of the
// database is opened, the sealed keys are read from the real folder and decrypted
// in this process, nothing is written there), makes a fresh data directory
// <root>/probe/m9-data-<run> and saves into it:
//
//   - one language model connection (the one the 12-02 probe used if it is
//     there, else the first with a key),
//   - the image connection and model the developer's canvases use (the canvas
//     settings of the newest canvas that has them; else the draft of 专业模式; else
//     the first image connection with a key),
//   - one video connection (H3 if present, else the first with a key; on the
//     program's default line h3-enhanced-fast, 768p, as the 12-02 probe),
//
// each with its key, its saved capabilities and its saved line / price, as the
// program would have them. The driver (.scratch/canvas-0.9.13/probe/smoke.mjs)
// then runs the QA program on that directory. Only names, models and ids are
// printed and written (m9-<run>-setup.json); a key never is.
//
//	IW_PROBE_ROOT       data directory (the canvas test copy, never the real one)
//	IW_PROBE_RUN        run id (default: the time now); the data directory must not exist yet
//	IW_PROBE_LLM        language model connection name
//	IW_PROBE_IMAGE      image connection name
//	IW_PROBE_VIDEO      video connection name
//	IW_PROBE_INVENTORY  "1": print the connections (kind, name, model, key yes/no) and stop
//
//	.tools/go/bin/go.exe test -tags stepcardprobe -run TestStepCardProbeSetup -v ./internal/core
package core

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type stepProbePick struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Model    string `json:"model"`
	Resolved string `json:"resolvedBy"`
}

func stepProbeCopy(t *testing.T, from, to string) {
	in, e := os.Open(from)
	if errors.Is(e, os.ErrNotExist) {
		return
	}
	if e != nil {
		t.Fatal(e)
	}
	defer in.Close()
	out, e := os.Create(to)
	if e != nil {
		t.Fatal(e)
	}
	defer out.Close()
	if _, e = io.Copy(out, in); e != nil {
		t.Fatal(e)
	}
}

func TestStepCardProbeSetup(t *testing.T) {
	root := os.Getenv("IW_PROBE_ROOT")
	if root == "" || !strings.Contains(strings.ToLower(root), "canvas-data") {
		t.Fatal("IW_PROBE_ROOT must be the canvas test data directory")
	}
	run := os.Getenv("IW_PROBE_RUN")
	if run == "" {
		run = time.Now().Format("20060102-150405")
	}
	out := filepath.Join(root, "probe")
	dir := filepath.Join(out, "m9-data-"+run)

	// The real directory is only read: its database is copied and the copy opened.
	tmp := t.TempDir()
	for _, name := range []string{"app.db", "app.db-wal", "app.db-shm"} {
		stepProbeCopy(t, filepath.Join(root, name), filepath.Join(tmp, name))
	}
	st, e := Open(tmp)
	if e != nil {
		t.Fatal(e)
	}
	conns, e := List[Connection](st, "connection")
	if e != nil {
		st.Close()
		t.Fatal(e)
	}
	canvases, e := List[Canvas](st, "canvas")
	if e != nil {
		st.Close()
		t.Fatal(e)
	}
	var draft GenerateInput
	hasDraft := st.Get("draft", "workbench", &draft) == nil
	st.Close()
	for i := range conns {
		keep := conns[i].Credential
		conns[i] = normalizeConnection(conns[i])
		conns[i].Credential = keep
	}

	if os.Getenv("IW_PROBE_INVENTORY") == "1" {
		for _, c := range conns {
			t.Logf("connection: kind=%s name=%q model=%q key=%v managed=%q", c.Kind, c.Name, c.Model, c.Credential != "", c.Managed)
		}
		for _, c := range canvases {
			if c.ImageConnectionID != "" {
				for _, k := range conns {
					if k.ID == c.ImageConnectionID {
						t.Logf("canvas image settings: connection %q, model %q, ratio %q", k.Name, c.ImageModel, c.Ratio)
					}
				}
			}
		}
		t.Logf("draft of 专业模式: %v", hasDraft)
		t.Skip("inventory only")
	}
	if _, e := os.Stat(dir); e == nil {
		t.Fatalf("%s exists already: a run never reuses a data directory", dir)
	}

	keyed := func(c Connection) bool { return c.Credential != "" && c.Managed == "" }
	byID := func(id string) (Connection, bool) {
		for _, c := range conns {
			if c.ID == id {
				return c, true
			}
		}
		return Connection{}, false
	}

	// Language model: asked for by name, else the one the 12-02 probe used, else the first with a key.
	var llm *Connection
	wantLLM := os.Getenv("IW_PROBE_LLM")
	llmHow := "first with a key"
	for pass := 0; pass < 3 && llm == nil; pass++ {
		for i := range conns {
			c := conns[i]
			if c.Kind != "llm" || c.Model == "" || !keyed(c) {
				continue
			}
			switch {
			case pass == 0 && wantLLM != "" && c.Name == wantLLM:
				llmHow = "asked for by name"
			case pass == 1 && wantLLM == "" && c.Name == "deepseek-flash":
				llmHow = "the connection the 12-02 probe used"
			case pass == 2 && wantLLM == "":
			default:
				continue
			}
			llm = &conns[i]
			break
		}
	}
	if llm == nil {
		t.Fatal("no language model connection with a key")
	}

	// Image: the canvas settings of the newest canvas that has them.
	var image *Connection
	imageModel, imageHow := "", ""
	if want := os.Getenv("IW_PROBE_IMAGE"); want != "" {
		for i := range conns {
			if conns[i].Kind == "image" && keyed(conns[i]) && conns[i].Name == want {
				image, imageModel, imageHow = &conns[i], conns[i].Model, "asked for by name"
				break
			}
		}
	}
	for _, c := range canvases { // newest first
		if image != nil {
			break
		}
		if k, ok := byID(c.ImageConnectionID); ok && k.Kind == "image" && keyed(k) {
			kk := k
			image, imageModel, imageHow = &kk, c.ImageModel, "the image settings of the newest canvas that has them"
			if imageModel == "" {
				imageModel = k.Model
			}
		}
	}
	if image == nil && hasDraft {
		if k, ok := byID(draft.ConnectionID); ok && k.Kind == "image" && keyed(k) {
			kk := k
			image, imageModel, imageHow = &kk, draft.Model, "the draft of 专业模式"
			if imageModel == "" {
				imageModel = k.Model
			}
		}
	}
	for i := range conns {
		if image == nil && conns[i].Kind == "image" && keyed(conns[i]) {
			image, imageModel, imageHow = &conns[i], conns[i].Model, "first image connection with a key"
		}
	}
	if image == nil {
		t.Fatal("no image connection with a key")
	}
	if imageModel == "" {
		imageModel = image.Model
	}

	// Video: H3 if present.
	var video *Connection
	videoHow := "first with a key"
	wantVideo := os.Getenv("IW_PROBE_VIDEO")
	for pass := 0; pass < 2 && video == nil; pass++ {
		for i := range conns {
			c := conns[i]
			if c.Kind != kindVideo || !keyed(c) {
				continue
			}
			isH3 := strings.Contains(strings.ToLower(c.Name), "h3") || strings.Contains(strings.ToLower(c.Model), "h3")
			switch {
			case pass == 0 && wantVideo != "" && c.Name == wantVideo:
				videoHow = "asked for by name"
			case pass == 0 && wantVideo == "" && isH3:
				videoHow = "H3"
			case pass == 1 && wantVideo == "":
			default:
				continue
			}
			video = &conns[i]
			break
		}
	}
	if video == nil {
		t.Fatal("no video connection with a key")
	}

	secret := func(c Connection) string {
		sealed, e := readOwned(root, "secrets/"+c.Credential+".bin")
		if e != nil {
			t.Fatal("a key could not be read")
		}
		plain, e := Unprotect(sealed)
		if e != nil {
			t.Fatal("a key could not be decrypted")
		}
		return strings.TrimSpace(string(plain))
	}

	s, e := NewService(dir)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	s.Start(nil)
	// SaveConnection only writes the record and the sealed key: no request is made.
	keep := func(saved Connection, from Connection) {
		s.mu.Lock()
		var stored Connection
		e := s.store.Get("connection", saved.ID, &stored)
		if e == nil {
			stored.Capabilities = from.Capabilities
			e = s.store.Put("connection", saved.ID, stored)
		}
		s.mu.Unlock()
		if e != nil {
			t.Fatal(e)
		}
	}
	savedLLM, e := s.SaveConnection(ConnectionInput{Kind: "llm", Name: llm.Name, BaseURL: llm.BaseURL, Model: llm.Model, Mode: llm.Mode, AuthMode: llm.AuthMode, MaxOutputTokens: llm.MaxOutputTokens, Key: secret(*llm)})
	if e != nil {
		t.Fatal(e)
	}
	keep(savedLLM, *llm)
	savedImage, e := s.SaveConnection(ConnectionInput{Kind: "image", Name: image.Name, BaseURL: image.BaseURL, Model: imageModel, Protocol: image.Protocol, Key: secret(*image)})
	if e != nil {
		t.Fatal(e)
	}
	keep(savedImage, *image)
	// As in the 12-02 probe the line is the program's default (h3-enhanced-fast, 768p),
	// the one its price list knows (the saved line of the real connection may have no
	// price in it); IW_PROBE_VIDEO_MODEL asks for another.
	savedVideo, e := s.SaveConnection(ConnectionInput{Kind: kindVideo, Name: video.Name, BaseURL: video.BaseURL, Model: os.Getenv("IW_PROBE_VIDEO_MODEL"), PerSecond: video.PerSecond, Key: secret(*video)})
	if e != nil {
		t.Fatal(e)
	}
	keep(savedVideo, *video)

	setup := map[string]any{
		"run":                run,
		"dataDir":            dir,
		"llm":                stepProbePick{savedLLM.ID, savedLLM.Name, savedLLM.Model, llmHow},
		"image":              stepProbePick{savedImage.ID, savedImage.Name, imageModel, imageHow},
		"video":              stepProbePick{savedVideo.ID, savedVideo.Name, savedVideo.Model, videoHow},
		"videoResolution":    savedVideo.Resolution,
		"videoPerSecond":     savedVideo.PerSecond,
		"llmMaxOutputTokens": LLMOutputLimit(savedLLM.MaxOutputTokens),
		"note":               "no key and no address in this file; nothing was sent to any service",
	}
	b, _ := json.MarshalIndent(setup, "", "  ")
	if e = os.WriteFile(filepath.Join(out, "m9-"+run+"-setup.json"), b, 0o644); e != nil {
		t.Fatal(e)
	}
	t.Logf("data directory: %s", dir)
	t.Logf("language model: %q (model %q), %s", savedLLM.Name, savedLLM.Model, llmHow)
	t.Logf("image: %q (model %q), %s", savedImage.Name, imageModel, imageHow)
	t.Logf("video: %q (line %q, %s), %s", savedVideo.Name, savedVideo.Model, savedVideo.Resolution, videoHow)
}
