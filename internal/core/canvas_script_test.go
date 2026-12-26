package core

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// ---- card kinds and links -----------------------------------------------------------

func TestCanvasCardKindsAreValidated(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "卡片种类")
	a := NewID()
	base := func(f func(*Canvas)) Canvas {
		d := c
		d.Cards = []CanvasCard{imageCard("c1", a), scriptCard("s1", "稿"), shotCard("h1", "s1", 1)}
		d.Links = []CanvasLink{{ID: "l1", From: "c1", To: "s1", Role: "character"}, {ID: "l2", From: "c1", To: "h1", Role: "reference"}}
		f(&d)
		return d
	}
	if saved, e := s.SaveCanvas(base(func(*Canvas) {})); e != nil || len(saved.Cards) != 3 {
		t.Fatal("a valid canvas was refused", e)
	}
	s2 := testService(t)
	c = newCanvas(t, s2, "卡片种类")
	s = s2
	bad := map[string]Canvas{
		"script with an asset":    base(func(d *Canvas) { d.Cards[1].AssetID = a }),
		"image with text":         base(func(d *Canvas) { d.Cards[0].Text = "x" }),
		"image with a look":       base(func(d *Canvas) { d.Cards[0].Look = "x" }),
		"image with a visual":     base(func(d *Canvas) { d.Cards[0].Visual = "x" }),
		"script with a narration": base(func(d *Canvas) { d.Cards[1].Narration = "x" }),
		"script with candidates":  base(func(d *Canvas) { d.Cards[1].Candidates = []string{a} }),
		"shot with a text":        base(func(d *Canvas) { d.Cards[2].Text = "x" }),
		"shot with an asset":      base(func(d *Canvas) { d.Cards[2].AssetID = a }),
		"shot with a split mark":  base(func(d *Canvas) { d.Cards[2].SplitAt = "1:00000000" }),
		"script too long":         base(func(d *Canvas) { d.Cards[1].Text = strings.Repeat("字", 3001) }),
		"look too long":           base(func(d *Canvas) { d.Cards[1].Look = strings.Repeat("字", 1001) }),
		"bad split mark":          base(func(d *Canvas) { d.Cards[1].SplitAt = "abc" }),
		"bad pace":                base(func(d *Canvas) { d.Cards[1].Pace = "fast" }),
		"shot with a pace":        base(func(d *Canvas) { d.Cards[2].Pace = "compact" }),
		"image with a pace":       base(func(d *Canvas) { d.Cards[0].Pace = "relaxed" }),
		"shot without script":     base(func(d *Canvas) { d.Cards[2].ScriptID = "nowhere" }),
		"shot of an image":        base(func(d *Canvas) { d.Cards[2].ScriptID = "c1" }),
		"shot number zero":        base(func(d *Canvas) { d.Cards[2].Order = 0 }),
		"shot number 31":          base(func(d *Canvas) { d.Cards[2].Order = 31 }),
		"seconds 2":               base(func(d *Canvas) { d.Cards[2].Seconds = 2 }),
		"seconds 16":              base(func(d *Canvas) { d.Cards[2].Seconds = 16 }),
		"empty narration":         base(func(d *Canvas) { d.Cards[2].Narration = "" }),
		"empty visual":            base(func(d *Canvas) { d.Cards[2].Visual = "" }),
		"visual too long":         base(func(d *Canvas) { d.Cards[2].Visual = strings.Repeat("a", 1001) }),
		"nine candidates": base(func(d *Canvas) {
			d.Cards[2].Candidates = []string{"a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9"}
		}),
		"repeated candidate":        base(func(d *Canvas) { d.Cards[2].Candidates = []string{"a1", "a1"} }),
		"candidate with a slash":    base(func(d *Canvas) { d.Cards[2].Candidates = []string{"a/1"} }),
		"chosen is not a candidate": base(func(d *Canvas) { d.Cards[2].Candidates, d.Cards[2].Chosen = []string{"a1"}, "a2" }),
		"chosen without candidates": base(func(d *Canvas) { d.Cards[2].Chosen = "a1" }),
		"nine requests":             base(func(d *Canvas) { d.Cards[2].Requests = []string{"r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8", "r9"} }),
		"repeated request":          base(func(d *Canvas) { d.Cards[2].Requests = []string{"r1", "r1"} }),
		"character from a script":   base(func(d *Canvas) { d.Links[0].From = "s1" }),
		"character to a shot":       base(func(d *Canvas) { d.Links[0].To = "h1" }),
		"character to an image":     base(func(d *Canvas) { d.Cards = append(d.Cards, imageCard("c2", a)); d.Links[0].To = "c2" }),
		"reference to a script":     base(func(d *Canvas) { d.Links[1].To = "s1" }),
		"reference from a shot":     base(func(d *Canvas) { d.Links[1].From = "h1"; d.Links[1].To = "c1" }),
		"two shots with one number": base(func(d *Canvas) { d.Cards = append(d.Cards, shotCard("h2", "s1", 1)) }),
		"the same link twice": base(func(d *Canvas) {
			d.Links = append(d.Links, CanvasLink{ID: "l3", From: "c1", To: "s1", Role: "character"})
		}),
		"image with a split job":    base(func(d *Canvas) { d.Cards[0].SplitJob = "j1" }),
		"shot with a split job":     base(func(d *Canvas) { d.Cards[2].SplitJob = "j1" }),
		"split job with a slash":    base(func(d *Canvas) { d.Cards[1].SplitJob = "a/b" }),
		"split job too long":        base(func(d *Canvas) { d.Cards[1].SplitJob = strings.Repeat("j", 65) }),
		"script with missed":        base(func(d *Canvas) { d.Cards[1].Missed = 1 }),
		"negative missed":           base(func(d *Canvas) { d.Cards[2].Missed = -1 }),
		"more missed than drawn":    base(func(d *Canvas) { d.Cards[2].Missed = 17 }),
		"image line with a control": base(func(d *Canvas) { d.ImageModel = "gpt\nimage" }),
		"image service id too long": base(func(d *Canvas) { d.ImageConnectionID = strings.Repeat("x", 65) }),
		"six scripts": base(func(d *Canvas) {
			d.Cards = append(d.Cards, scriptCard("s2", ""), scriptCard("s3", ""), scriptCard("s4", ""), scriptCard("s5", ""), scriptCard("s6", ""))
		}),
		"thirty-one shots in one":    base(func(d *Canvas) { d.Cards = append(d.Cards, manyShots("s1", 30, 100)...) }),
		"shot number in the middle ": base(func(d *Canvas) { d.Cards[2].Order = 99 }),
	}
	for name, doc := range bad {
		if _, e := s.SaveCanvas(doc); e == nil {
			t.Error(name, "was accepted")
		}
	}
	if got, _ := s.GetCanvas(c.ID); got.Revision != 1 {
		t.Fatal("a refused save changed the canvas")
	}
	// Five scripts and thirty shots are the limits, and they fit.
	ok := base(func(d *Canvas) {
		d.Cards = []CanvasCard{scriptCard("s1", "稿"), scriptCard("s2", ""), scriptCard("s3", ""), scriptCard("s4", ""), scriptCard("s5", "")}
		d.Cards = append(d.Cards, manyShots("s1", 30, 0)...)
		d.Links = nil
	})
	if _, e := s.SaveCanvas(ok); e != nil {
		t.Fatal("five scripts and thirty shots refused:", e)
	}
	// An empty script (a card nobody has written in yet) can be saved.
	empty := base(func(d *Canvas) { d.Cards = []CanvasCard{scriptCard("s1", "")}; d.Links = nil })
	empty.Revision = 2
	if _, e := s.SaveCanvas(empty); e != nil {
		t.Fatal("an empty script refused:", e)
	}
}

func manyShots(script string, n, from int) []CanvasCard {
	out := []CanvasCard{}
	for i := 1; i <= n; i++ {
		card := shotCard(fmt.Sprintf("h-%s-%d", script, from+i), script, min(i, 30))
		out = append(out, card)
	}
	return out
}

func TestSavingCanvasKeepsEveryCardField(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "字段")
	shot := shotCard("h1", "s1", 2)
	shot.Check, shot.Candidates, shot.Chosen, shot.Requests, shot.Missed = true, []string{"a1", "a2"}, "a2", []string{"r1"}, 1
	script := scriptCard("s1", "你好\n世界")
	script.Look, script.SplitAt, script.SplitJob = "短发的女孩，暖色调", ScriptFingerprint("你好\n世界"), "job-1"
	c.Cards, c.ImageConnectionID, c.ImageModel = []CanvasCard{script, shot}, "conn-1", "gpt-image"
	saved, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	got, _ := s.GetCanvas(c.ID)
	if got.Cards[1].Chosen != "a2" || !got.Cards[1].Check || len(got.Cards[1].Candidates) != 2 || got.Cards[1].Requests[0] != "r1" ||
		got.Cards[1].Missed != 1 || got.Cards[0].SplitJob != "job-1" || got.Cards[0].Look != script.Look || got.Cards[0].SplitAt != script.SplitAt || got.Cards[0].Text != "你好\n世界" ||
		got.ImageConnectionID != "conn-1" || got.ImageModel != "gpt-image" || got.Revision != saved.Revision {
		t.Fatal("fields lost:", got)
	}
}

func TestEachScriptKeepsItsOwnPace(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "节奏")
	a, b, plain := scriptCard("s1", "稿一"), scriptCard("s2", "稿二"), scriptCard("s3", "稿三")
	a.Pace, b.Pace = "compact", "relaxed"
	c.Cards = []CanvasCard{a, b, plain}
	if _, e := s.SaveCanvas(c); e != nil {
		t.Fatal(e)
	}
	got, _ := s.GetCanvas(c.ID)
	if got.Cards[0].Pace != "compact" || got.Cards[1].Pace != "relaxed" || got.Cards[2].Pace != "" {
		t.Fatal("pace lost:", got.Cards)
	}
	// A change of pace alone is a change: the canvas is saved again.
	got.Cards[2].Pace = "moderate"
	if saved, e := s.SaveCanvas(got); e != nil || saved.Revision == got.Revision {
		t.Fatal("a pace change was not saved", e)
	}
	// A canvas saved before 0.9.8 has no pace on its scripts and still opens.
	var old Canvas
	if e := json.Unmarshal([]byte(`{"id":"x","cards":[{"id":"s1","kind":"script","x":0,"y":0,"w":380,"h":480,"text":"稿","splitAt":"1:00000000"}]}`), &old); e != nil || old.Cards[0].Pace != "" {
		t.Fatal(old, e)
	}
	if paceBounds("").Max != 12 || paceBounds("bogus").Max != 12 {
		t.Fatal("an empty (or unknown) pace is 适中")
	}
}

func TestSplitRequestTellsTheModelThePace(t *testing.T) {
	// 适中 is the request as it was before 0.9.8.
	const moderate = "通常一两句话、5 到 12 秒一个镜头。镜头最多 30 个。"
	for pace, want := range map[ShotPace]string{
		"":         moderate,
		"moderate": moderate,
		"compact":  "通常一句话、3 到 6 秒一个镜头。镜头最多 30 个。",
		"relaxed":  "通常两三句话、8 到 15 秒一个镜头。镜头最多 30 个。",
	} {
		req := splitRequest("zh-CN", "一段稿。", pace, 0)
		if !strings.Contains(req, want) {
			t.Errorf("pace %q: the rule is missing %q in:\n%s", pace, want, req)
		}
		// The rest of the rules do not change with the pace.
		for _, kept := range []string{"逐字相同", "不超过 15 秒", "最多 30 个", "文字稿：\n一段稿。"} {
			if !strings.Contains(req, kept) {
				t.Errorf("pace %q lost %q", pace, kept)
			}
		}
	}
	if strings.Contains(splitRequest("zh-CN", "稿", "compact", 0), "5 到 12 秒") || strings.Contains(splitRequest("zh-CN", "稿", "relaxed", 0), "5 到 12 秒") {
		t.Fatal("two pace rules in one request")
	}
}

func TestStartSplitSendsThePaceToTheModel(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "节奏拆")
	llm := newSplitLLM(t, s, splitReply("画风", [2]string{"一段稿。", "画面"}))
	for pace, want := range map[ShotPace]string{"compact": "3 到 6 秒", "relaxed": "8 到 15 秒", "": "5 到 12 秒", "moderate": "5 到 12 秒"} {
		before := llm.count()
		if _, e := s.StartSplit(c.ID, "s1", "一段稿。", pace, 0); e != nil {
			t.Fatal(pace, e)
		}
		waitFor(t, "split "+string(pace), func() bool { j, _ := s.ListSplits(c.ID); return len(j) == 1 && j[0].State == "done" })
		// The job says which pace it was cut at, so the page can put the setting on
		// the card in the same step as the shots.
		if j, _ := s.ListSplits(c.ID); j[0].Pace != pace {
			t.Errorf("pace %q: the job says %q", pace, j[0].Pace)
		}
		llm.mu.Lock()
		req := llm.requests[before]
		llm.mu.Unlock()
		if !strings.Contains(req, want) {
			t.Errorf("pace %q: the model was not given %q:\n%s", pace, want, req)
		}
	}
	if _, e := s.StartSplit(c.ID, "s1", "一段稿。", "fast", 0); e == nil {
		t.Fatal("an unknown pace was accepted")
	}
}

func TestViewOnlySaveStillKeepsUpdatedAtWithTextCards(t *testing.T) {
	s := testService(t)
	steppedClock(s)
	c := newCanvas(t, s, "视口")
	shot := shotCard("h1", "s1", 1)
	shot.Candidates, shot.Requests = []string{"a1"}, []string{"r1"}
	c.Cards = []CanvasCard{scriptCard("s1", "稿"), shot}
	saved, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	// The same cards (the slices are copies) and only another view: the time stays.
	moved := saved
	moved.Cards = []CanvasCard{scriptCard("s1", "稿"), shot}
	moved.Cards[1].Candidates, moved.Cards[1].Requests = []string{"a1"}, []string{"r1"}
	moved.Viewport = CanvasViewport{X: 5, Y: 6, K: 2}
	after, e := s.SaveCanvas(moved)
	if e != nil || after.UpdatedAt != saved.UpdatedAt {
		t.Fatal("a view change moved the time", after.UpdatedAt, saved.UpdatedAt, e)
	}
	// Any field of a card counts as a change.
	changes := map[string]func(*Canvas){
		"text":       func(d *Canvas) { d.Cards[0].Text = "稿二" },
		"look":       func(d *Canvas) { d.Cards[0].Look = "新的画风" },
		"visual":     func(d *Canvas) { d.Cards[1].Visual = "另一个画面" },
		"candidate":  func(d *Canvas) { d.Cards[1].Candidates = []string{"a1", "a2"} },
		"chosen":     func(d *Canvas) { d.Cards[1].Candidates, d.Cards[1].Chosen = []string{"a1", "a2"}, "a2" },
		"request":    func(d *Canvas) { d.Cards[1].Requests = []string{"r1", "r2"} },
		"check":      func(d *Canvas) { d.Cards[1].Check = true },
		"image line": func(d *Canvas) { d.ImageModel = "other-model" },
	}
	cur := after
	for name, f := range changes {
		next := after
		next.Revision = cur.Revision
		next.Cards = append([]CanvasCard(nil), after.Cards...)
		f(&next)
		got, e := s.SaveCanvas(next)
		if e != nil || !earlier(cur.UpdatedAt, got.UpdatedAt) {
			t.Error(name, "did not count as a change", e)
		}
		cur = got
	}
}

// ---- fingerprint, time, matching ---------------------------------------------------------

func TestScriptFingerprint(t *testing.T) {
	// The page computes the same value (frontend/src/canvas/script.ts); these
	// vectors are checked there too.
	for text, want := range map[string]string{"": "0:811c9dc5", "a": "1:e40c292c", "你好，世界": "5:e57e15b6", "line1\nline2": "11:42270570", "Hello 😀 world": "13:33c044d0"} {
		if got := ScriptFingerprint(text); got != want {
			t.Errorf("%q: %s, want %s", text, got, want)
		}
	}
	if ScriptFingerprint("a\r\nb") != ScriptFingerprint("a\nb") || ScriptFingerprint("a\rb") != ScriptFingerprint("a\nb") {
		t.Fatal("line endings change the fingerprint")
	}
	if ScriptFingerprint("a b") == ScriptFingerprint("a  b") || ScriptFingerprint("你好") == ScriptFingerprint("你们") {
		t.Fatal("different texts share a fingerprint")
	}
	for _, f := range []string{"", ScriptFingerprint("x"), ScriptFingerprint(strings.Repeat("字", 3000))} {
		if !validFingerprint(f) {
			t.Error(f, "is not valid")
		}
	}
	for _, f := range []string{"x", "1:2", "1:ABCDEF12", "123456:00000000", "1:0000000g"} {
		if validFingerprint(f) {
			t.Error(f, "is valid")
		}
	}
}

func TestNarrationSeconds(t *testing.T) {
	cases := []struct {
		text string
		want int
	}{
		{"好", 3}, // very short is still 3 seconds
		{"每一个清晨，都是重新开始的机会。", 4},                          // 14 characters, a comma and a stop
		{strings.Repeat("字", 45), 10},                    // 4.5 characters a second
		{strings.Repeat("字", 200), 15},                   // never more than 15
		{"Every morning is a chance to start again.", 4}, // 8 words, a stop
		{"It costs 3.5 million, or 1,200 each.", 4},      // the point and comma in numbers are no pauses
		{"don't stop", 3},
	}
	for _, c := range cases {
		if got := shotSeconds(c.text); got != c.want {
			t.Errorf("%q: %d seconds (%.2f), want %d", c.text, got, narrationSeconds(c.text), c.want)
		}
	}
	if narrationSeconds("一，二。") <= narrationSeconds("一二") {
		t.Fatal("punctuation adds no pause")
	}
	if narrationSeconds("一二三四五六七八九十一二三四五六七八") < 3.99 || narrationSeconds("一二三四五六七八九十一二三四五六七八") > 4.01 {
		t.Fatal("about 4.5 characters a second expected")
	}
}

// The vectors of "the shot estimate is the same as the program's" in
// frontend/tests/canvas-script.spec.ts: change both together.
func TestShotEstimate(t *testing.T) {
	long := strings.Repeat("字", 450) + "。"        // 100.5 seconds, nothing to cut at
	sea := strings.Repeat("清晨的海边，风很轻。", 36)       // 91 seconds, 8–30 shots can be done
	piece := strings.Repeat("字", 30)              // 6.67 seconds
	commas := strings.Repeat(piece+"，", 3) + "完。" // 21.5 seconds, 2–4 shots can be done
	cases := []struct {
		name, text string
		pace       ShotPace
		lo, hi     int
	}{
		{"one word", "好", "", 1, 1},
		{"short, 适中", "每一个清晨，都是重新开始的机会。", "", 1, 1}, // 3.9 seconds
		{"91 seconds, 适中", sea, "", 8, 18},
		{"91 seconds, empty is 适中", sea, "moderate", 8, 18},
		{"91 seconds, 紧凑", sea, "compact", 16, 30},
		{"91 seconds, 舒缓 (7 shots would be too few: the least is 8)", sea, "relaxed", 8, 11},
		{"a long text with nothing to cut at is one shot", long, "", 1, 1},
		{"a long text with nothing to cut at, 紧凑", long, "compact", 1, 1},
		{"the longest script, 舒缓", strings.Repeat("字", 3000), "relaxed", 1, 1},
		{"a few commas cannot make 7 shots", commas, "compact", 4, 4},
		{"a few commas, 适中", commas, "", 2, 4},
		{"a few commas, 舒缓", commas, "relaxed", 2, 2},
		{"an English text", strings.Repeat("word ", 250) + ".", "", 1, 1}, // 100.5 seconds, one sentence
		{"a text the pace cannot cut", "第一句。第二句。", "relaxed", 1, 1},
	}
	for _, c := range cases {
		lo, hi, ok := shotEstimate(c.text, c.pace)
		if !ok || lo != c.lo || hi != c.hi {
			t.Errorf("%s: %d–%d (ok %v), want %d–%d", c.name, lo, hi, ok, c.lo, c.hi)
		}
	}
	for _, blank := range []string{"", "  \n "} {
		if _, _, ok := shotEstimate(blank, ""); ok {
			t.Errorf("%q has an estimate", blank)
		}
	}
	// Every pace stays inside the range the text can be cut into (inside 1–30) and
	// lo never passes hi, for any length.
	for n := 1; n <= 3000; n += 7 {
		text := strings.Repeat("字，", n/2) + strings.Repeat("好。", n/6) + "字"
		rlo, rhi, _ := shotRange(text)
		for _, pace := range []ShotPace{"", "compact", "relaxed"} {
			lo, hi, _ := shotEstimate(text, pace)
			if lo < rlo || hi > rhi || lo < 1 || hi > maxShotsPerScript || lo > hi {
				t.Fatalf("%d characters, %q: %d–%d, outside %d–%d", n, pace, lo, hi, rlo, rhi)
			}
		}
	}
}

func TestMatchNarrations(t *testing.T) {
	script := "第一句。第二句，很长。\n\n第三句！"
	got, p := matchNarrations(script, []string{"第一句。", " 第二句，很长。 ", "第三句！"})
	if p != nil || len(got) != 3 || got[1] != "第二句，很长。" {
		t.Fatal(got, p)
	}
	for name, narrations := range map[string][]string{
		"a character changed": {"第一句。", "第二句，很长。", "第三句。"},
		"a sentence dropped":  {"第一句。", "第三句！"},
		"the tail dropped":    {"第一句。", "第二句，很长。"},
		"the order changed":   {"第二句，很长。", "第一句。", "第三句！"},
		"an empty shot":       {"第一句。", "  ", "第二句，很长。", "第三句！"},
		"text added":          {"第一句。", "第二句，很长。", "第三句！", "再加一句"},
		"inner space changed": {"第一 句。", "第二句，很长。", "第三句！"},
	} {
		if _, p := matchNarrations(script, narrations); p == nil {
			t.Error(name, "was accepted")
		}
	}
	// The same sentence twice is found in order.
	if got, p := matchNarrations("好。好。", []string{"好。", "好。"}); p != nil || len(got) != 2 {
		t.Fatal(got, p)
	}
	if _, p := matchNarrations("好。好。", []string{"好。"}); p == nil || p.Kind != problemTail {
		t.Fatal("a missing tail went unnoticed", p)
	}
}

// A narration may differ from the script in white space only: the AI model joins
// or keeps the line breaks of a text pasted from a PDF as it likes. The narration
// kept is always the script's own text.
func TestMatchNarrationsToleratesWhiteSpaceInsideAndInvisibleCharacters(t *testing.T) {
	// PDF-style: a line break and spaces in the middle of a sentence.
	script := "The sea was calm\nthis morning, and the\n  light was low.\n\nShe walked on."
	got, p := matchNarrations(script, []string{"The sea was calm this morning, and the light was low.", "She walked on."})
	if p != nil || len(got) != 2 || got[0] != "The sea was calm\nthis morning, and the\n  light was low." || got[1] != "She walked on." {
		t.Fatal(got, p)
	}
	// Narrations that keep the breaks, or the text has other white space.
	got, p = matchNarrations("清晨的海边，\u3000风很轻。\n她走了。", []string{"清晨的海边，\n风很轻。", "她走了。"})
	if p != nil || len(got) != 2 || got[0] != "清晨的海边，\u3000风很轻。" {
		t.Fatal(got, p)
	}
	// A byte order mark at the start, zero-width characters in the gaps and at the end.
	got, p = matchNarrations("\uFEFF第一句。\u200B\n第二句。\u2060", []string{"第一句。", "第二句。"})
	if p != nil || len(got) != 2 || got[0] != "第一句。" || got[1] != "第二句。" {
		t.Fatal(got, p)
	}
	// A zero-width character inside a word of the text does not keep it from matching.
	if got, p = matchNarrations("再\u200D见。", []string{"再见。"}); p != nil || got[0] != "再\u200D见。" {
		t.Fatal(got, p)
	}
	// Still word for word: a word lost, or white space where the text has none.
	for name, c := range map[string]struct {
		script     string
		narrations []string
	}{
		"a word lost":        {"one two three", []string{"one three"}},
		"a space added":      {"onetwo", []string{"one two"}},
		"zero-width is gap":  {"a\u200Bb", []string{"a b"}},
		"only invisible gap": {"第一句。\u200B第二句", []string{"第一句。"}},
		"changed word":       {"The sea\nwas calm.", []string{"The sea was cold."}},
	} {
		if _, p := matchNarrations(c.script, c.narrations); p == nil {
			t.Error(name, "was accepted")
		}
	}
}

func TestSplitRetryNoteHasAReasonForEveryProblem(t *testing.T) {
	blank := splitRetryNote(splitProblem{Kind: "nothing"})
	for _, kind := range []splitProblemKind{problemJSON, problemEmpty, problemNotFound, problemGap, problemTail, problemVisual, problemTooMany, problemTooLong} {
		if note := splitRetryNote(splitProblem{Kind: kind, N: 2, Excerpt: "摘录"}); note == blank {
			t.Error(kind, "has no reason")
		}
	}
	if note := splitRetryNote(splitProblem{Kind: problemTooLong, N: 3}); !strings.Contains(note, "第 3 个镜头") {
		t.Fatal(note)
	}
}

func TestBreakLongCutsAtSentenceEndsThenCommas(t *testing.T) {
	sentence := strings.Repeat("字", 30) + "。" // 7.2 seconds
	text := strings.Repeat(sentence, 4)       // 28.8 s
	parts, ok := breakLong(text)
	if !ok || len(parts) < 2 {
		t.Fatal(parts, ok)
	}
	for _, p := range parts {
		if narrationSeconds(p) > maxShotSeconds || !strings.HasSuffix(p, "。") {
			t.Fatalf("part %q takes %.1f s", p, narrationSeconds(p))
		}
	}
	if strings.Join(parts, "") != text {
		t.Fatal("the parts are not the text")
	}
	// One sentence too long for a clip is cut at its commas.
	long := strings.Repeat(strings.Repeat("字", 30)+"，", 3) + "完。"
	parts, ok = breakLong(long)
	if !ok || strings.Join(parts, "") != long || len(parts) < 2 {
		t.Fatal(parts, ok)
	}
	// With no punctuation at all it cannot be cut.
	if _, ok = breakLong(strings.Repeat("字", 100)); ok {
		t.Fatal("cut where there is nothing to cut at")
	}
	// English, with a decimal point that is not a sentence end.
	en := strings.Repeat("The tide rose to 3.5 metres and the boats rocked in the harbour. ", 3)
	parts, ok = breakLong(en)
	if !ok || len(parts) < 2 {
		t.Fatal(parts, ok)
	}
	for _, p := range parts {
		if strings.HasSuffix(p, "3.") {
			t.Fatal("cut inside a number:", p)
		}
	}
}

// ---- splitting a script with a fake AI model ---------------------------------------------------

// splitLLM answers each request with the next reply of the list (the last one
// repeats) and records the request texts.
type splitFake struct {
	mu       sync.Mutex
	requests []string
	replies  []string
	delay    time.Duration
	// before, when set, runs for each request (n is its number from 0) before it
	// is answered; set it before the first request.
	before func(n int)
}

func newSplitLLM(t *testing.T, s *Service, replies ...string) *splitFake {
	f := &splitFake{replies: replies}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Content string `json:"content"`
			} `json:"messages"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		f.mu.Lock()
		n := len(f.requests)
		f.requests = append(f.requests, body.Messages[0].Content)
		reply := f.replies[min(n, len(f.replies)-1)]
		delay := f.delay
		before := f.before
		f.mu.Unlock()
		if before != nil {
			before(n)
		}
		time.Sleep(delay)
		json.NewEncoder(w).Encode(map[string]any{"content": []map[string]any{{"type": "text", "text": reply}}, "usage": map[string]any{"input_tokens": 400, "output_tokens": 200}})
	}))
	t.Cleanup(server.Close)
	if _, e := s.SaveConnection(ConnectionInput{Kind: "llm", Name: "拆镜头模型", BaseURL: server.URL, Model: "test-llm", Key: "llm-key"}); e != nil {
		t.Fatal(e)
	}
	return f
}

func (f *splitFake) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.requests)
}

func splitReply(look string, shots ...[2]string) string {
	type shot struct {
		Narration string `json:"narration"`
		Visual    string `json:"visual"`
	}
	out := struct {
		Look  string `json:"look"`
		Shots []shot `json:"shots"`
	}{Look: look}
	for _, s := range shots {
		out.Shots = append(out.Shots, shot{s[0], s[1]})
	}
	b, _ := json.Marshal(out)
	return string(b)
}

const zhScript = "清晨的海边，风很轻。她沿着沙滩慢慢走。\n\n“每一个清晨，都是重新开始的机会。”"

func TestSplitScriptKeepsTheScriptWordForWord(t *testing.T) {
	s := testService(t)
	llm := newSplitLLM(t, s, "```json\n"+splitReply("二十多岁的女孩，白色毛衣，长发；暖色胶片感", [2]string{"清晨的海边，风很轻。", "远景，清晨的海边，浪很小"}, [2]string{"她沿着沙滩慢慢走。", "中景，她沿着沙滩慢慢走，镜头缓缓跟随"}, [2]string{"“每一个清晨，都是重新开始的机会。”", "特写，她望向海面，微微一笑"})+"\n```")
	res, e := s.splitScript(context.Background(), s.mustLLM(t), "llm-key", "zh-CN", zhScript, "", 0)
	if e != nil || len(res.Shots) != 3 || res.Look == "" {
		t.Fatal(res, e)
	}
	joined := ""
	for _, sh := range res.Shots {
		joined += sh.Narration
		if sh.Seconds < 3 || sh.Seconds > 15 || sh.Visual == "" || sh.Check {
			t.Fatal(sh)
		}
	}
	if joined != strings.Join(strings.Fields(zhScript), "") {
		t.Fatalf("the shots are not the script: %q", joined)
	}
	if llm.count() != 1 {
		t.Fatal("asked", llm.count(), "times")
	}
	// The request names the script, the language for the descriptions, and the rules.
	req := llm.requests[0]
	if !strings.Contains(req, zhScript) || !strings.Contains(req, "look 和 visual 用中文写") || !strings.Contains(req, "逐字相同") || !strings.Contains(req, "不写字幕") {
		t.Fatal("request:", req)
	}
	// The call is in the model status under its own kind, with its tokens.
	calls, _ := List[LLMCall](s.store, "llm_call")
	if len(calls) != 1 || calls[0].Kind != "split" || calls[0].InputTokens != 400 || calls[0].Status != "completed" {
		t.Fatal("monitor:", calls)
	}
}

func (s *Service) mustLLM(t *testing.T) Connection {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	c, _, ok := s.rewordLLMLocked(Task{})
	if !ok {
		t.Fatal("no LLM")
	}
	return c
}

func TestSplitScriptAsksForEnglishDescriptionsInOtherLanguages(t *testing.T) {
	s := testService(t)
	llm := newSplitLLM(t, s, splitReply("A woman in a white sweater", [2]string{"Every morning is a new start.", "Wide shot of a beach at dawn"}))
	res, e := s.splitScript(context.Background(), s.mustLLM(t), "llm-key", "en", "Every morning is a new start.", "", 0)
	if e != nil || len(res.Shots) != 1 {
		t.Fatal(res, e)
	}
	if !strings.Contains(llm.requests[0], "look 和 visual 用英文（English）写") {
		t.Fatal(llm.requests[0])
	}
	if res.Shots[0].Seconds != 3 {
		t.Fatal(res.Shots[0].Seconds)
	}
}

func TestSplitScriptAsksOnceMoreWithTheReason(t *testing.T) {
	s := testService(t)
	changed := splitReply("画风", [2]string{"清晨的海边，风很轻。", "远景"}, [2]string{"她沿着沙滩走。", "中景"}, [2]string{"“每一个清晨，都是重新开始的机会。”", "特写"})
	fixed := splitReply("画风", [2]string{"清晨的海边，风很轻。", "远景"}, [2]string{"她沿着沙滩慢慢走。", "中景"}, [2]string{"“每一个清晨，都是重新开始的机会。”", "特写"})
	llm := newSplitLLM(t, s, changed, fixed)
	res, e := s.splitScript(context.Background(), s.mustLLM(t), "llm-key", "zh-CN", zhScript, "", 0)
	if e != nil || len(res.Shots) != 3 || res.Shots[1].Narration != "她沿着沙滩慢慢走。" {
		t.Fatal(res, e)
	}
	if llm.count() != 2 || !strings.Contains(llm.requests[1], "你上一次的回复有问题") || !strings.Contains(llm.requests[1], "第 2 个镜头") || strings.Contains(llm.requests[0], "你上一次") {
		t.Fatal("the second request does not carry the reason:", llm.requests)
	}
}

func TestSplitScriptFailsWhenTheSecondReplyChangesWordsToo(t *testing.T) {
	s := testService(t)
	changed := splitReply("画风", [2]string{"清晨的海边，风很轻。", "远景"}, [2]string{"她沿着沙滩走。", "中景"})
	llm := newSplitLLM(t, s, changed)
	_, e := s.splitScript(context.Background(), s.mustLLM(t), "llm-key", "zh-CN", zhScript, "", 0)
	if e == nil || !strings.Contains(e.Error(), "画布没有改动") {
		t.Fatal("a changed narration was accepted:", e)
	}
	if llm.count() != 2 {
		t.Fatal("asked", llm.count(), "times; one retry only")
	}
	calls, _ := List[LLMCall](s.store, "llm_call")
	for _, c := range calls {
		if c.Kind != "split" || c.Status != "error" {
			t.Fatal("rejected replies are recorded as errors", c)
		}
	}
}

func TestSplitScriptRejectsBadReplies(t *testing.T) {
	good := [2]string{"清晨的海边，风很轻。她沿着沙滩慢慢走。\n\n“每一个清晨，都是重新开始的机会。”", "远景"}
	for name, reply := range map[string]string{
		"not json":        "我拆好了：第一镜……",
		"no shots":        `{"look":"x","shots":[]}`,
		"empty visual":    splitReply("x", [2]string{good[0], " "}),
		"a sentence lost": splitReply("x", [2]string{"清晨的海边，风很轻。", "远景"}),
	} {
		s := testService(t)
		llm := newSplitLLM(t, s, reply)
		if _, e := s.splitScript(context.Background(), s.mustLLM(t), "llm-key", "zh-CN", zhScript, "", 0); e == nil {
			t.Error(name, "was accepted")
		}
		if llm.count() != 2 {
			t.Error(name, "asked", llm.count(), "times")
		}
	}
	// Too many shots: more than thirty, even after merging nothing.
	script := strings.Repeat("好。", 40)
	shots := [][2]string{}
	for i := 0; i < 40; i++ {
		shots = append(shots, [2]string{"好。", "画面"})
	}
	s := testService(t)
	newSplitLLM(t, s, splitReply("x", shots...))
	if _, e := s.splitScript(context.Background(), s.mustLLM(t), "llm-key", "zh-CN", script, "", 0); e == nil {
		t.Fatal("forty shots accepted")
	}
}

func TestSplitScriptCutsAShotThatIsTooLong(t *testing.T) {
	s := testService(t)
	sentence := strings.Repeat("字", 40) + "。" // about 9.4 seconds
	script := sentence + sentence + sentence
	llm := newSplitLLM(t, s, splitReply("画风", [2]string{script, "同一个画面说明"}))
	res, e := s.splitScript(context.Background(), s.mustLLM(t), "llm-key", "zh-CN", script, "", 0)
	if e != nil || len(res.Shots) < 2 {
		t.Fatal(res, e)
	}
	joined := ""
	for _, sh := range res.Shots {
		joined += sh.Narration
		if sh.Seconds > 15 || !sh.Check || sh.Visual != "同一个画面说明" {
			t.Fatal("a cut shot shares the description and is marked:", sh)
		}
	}
	if joined != script || llm.count() != 1 {
		t.Fatal("the cut lost words", joined)
	}
	// Nothing to cut at: an error, nothing written.
	s2 := testService(t)
	flat := strings.Repeat("字", 120)
	newSplitLLM(t, s2, splitReply("x", [2]string{flat, "画面"}))
	if _, e = s2.splitScript(context.Background(), s2.mustLLM(t), "llm-key", "zh-CN", flat, "", 0); e == nil {
		t.Fatal("an uncuttable shot was accepted")
	}
}

func TestStartSplitNeedsAnAIModel(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "无模型")
	_, e := s.StartSplit(c.ID, "s1", "一段稿", "", 0)
	if e == nil || !strings.Contains(e.Error(), "系统 → 连接") {
		t.Fatal("no hint to add an AI model:", e)
	}
	if jobs, _ := s.ListSplits(c.ID); len(jobs) != 0 {
		t.Fatal("a job was made")
	}
	newSplitLLM(t, s, splitReply("x", [2]string{"一段稿", "画面"}))
	for _, bad := range []string{"", "  \n ", strings.Repeat("字", 3001)} {
		if _, e = s.StartSplit(c.ID, "s1", bad, "", 0); e == nil {
			t.Error("accepted a script of", len(bad), "bytes")
		}
	}
	if _, e = s.StartSplit(NewID(), "s1", "稿", "", 0); e == nil {
		t.Fatal("split for a canvas that does not exist")
	}
	if _, e = s.StartSplit(c.ID, "a/b", "稿", "", 0); e == nil {
		t.Fatal("bad card id")
	}
}

func TestSplitJobFinishesWithoutThePageAndWaitsToBeTaken(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "拆")
	llm := newSplitLLM(t, s, splitReply("画风", [2]string{"一段稿。", "画面"}))
	llm.delay = 150 * time.Millisecond
	notified := make(chan struct{}, 4)
	s.emit = func() { notified <- struct{}{} }
	job, e := s.StartSplit(c.ID, "s1", "一段稿。", "", 0)
	if e != nil || job.State != "running" || job.SplitAt != ScriptFingerprint("一段稿。") {
		t.Fatal(job, e)
	}
	// A second request for the same script while it runs is refused.
	if _, e = s.StartSplit(c.ID, "s1", "一段稿。", "", 0); e == nil {
		t.Fatal("two jobs for one script")
	}
	if jobs, _ := s.ListSplits(c.ID); len(jobs) != 1 || jobs[0].State != "running" {
		t.Fatal(jobs)
	}
	select {
	case <-notified:
	case <-time.After(5 * time.Second):
		t.Fatal("the page was not told")
	}
	jobs, _ := s.ListSplits(c.ID)
	if len(jobs) != 1 || jobs[0].State != "done" || jobs[0].Look != "画风" || len(jobs[0].Shots) != 1 || jobs[0].Shots[0].Narration != "一段稿。" || jobs[0].FinishedAt == "" {
		t.Fatal(jobs)
	}
	if other, _ := s.ListSplits(NewID()); len(other) != 0 {
		t.Fatal("another canvas sees the job")
	}
	// Still there for a page that opens later; gone once dismissed.
	if again, _ := s.ListSplits(c.ID); len(again) != 1 {
		t.Fatal("the result was lost")
	}
	if e = s.DismissSplit(jobs[0].ID); e != nil {
		t.Fatal(e)
	}
	if after, _ := s.ListSplits(c.ID); len(after) != 0 {
		t.Fatal("not dismissed")
	}
	// Splitting again after a result nobody took replaces that result.
	if _, e = s.StartSplit(c.ID, "s1", "一段稿。", "", 0); e != nil {
		t.Fatal(e)
	}
	waitFor(t, "second job", func() bool { j, _ := s.ListSplits(c.ID); return len(j) == 1 && j[0].State == "done" })
	if _, e = s.StartSplit(c.ID, "s1", "一段稿。", "", 0); e != nil {
		t.Fatal("a result nobody took blocked the next split:", e)
	}
	waitFor(t, "third job", func() bool { j, _ := s.ListSplits(c.ID); return len(j) == 1 && j[0].State == "done" })
	// Deleting the canvas takes its jobs with it.
	if e = s.DeleteCanvas(c.ID); e != nil {
		t.Fatal(e)
	}
	if left, _ := List[CanvasSplit](s.store, "canvas_split"); len(left) != 0 {
		t.Fatal("jobs of a deleted canvas stay", left)
	}
}

func TestSplitJobFailureIsKeptAndAJobCutByAShutdownSaysSo(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "失败")
	newSplitLLM(t, s, "这不是 JSON")
	if _, e := s.StartSplit(c.ID, "s1", "一段稿。", "", 0); e != nil {
		t.Fatal(e)
	}
	waitFor(t, "failure", func() bool { j, _ := s.ListSplits(c.ID); return len(j) == 1 && j[0].State == "failed" })
	jobs, _ := s.ListSplits(c.ID)
	if jobs[0].Error == "" || len(jobs[0].Shots) != 0 || strings.Contains(jobs[0].Error, "llm-key") {
		t.Fatal(jobs[0])
	}
	// A job left "running" by a program that closed is reported as interrupted.
	stale := CanvasSplit{ID: NewID(), CanvasID: c.ID, CardID: "s2", State: "running", StartedAt: Now()}
	if e := s.store.Put("canvas_split", stale.ID, stale); e != nil {
		t.Fatal(e)
	}
	jobs, _ = s.ListSplits(c.ID)
	found := false
	for _, j := range jobs {
		if j.ID == stale.ID {
			found = j.State == "failed" && strings.Contains(j.Error, "打断")
		}
	}
	if !found {
		t.Fatal("a stale running job is not reported", jobs)
	}
}

// ---- images --------------------------------------------------------------------------------------

func TestSizeForRatio(t *testing.T) {
	for ratio, want := range map[string]string{"9:16": "1024x1792", "16:9": "1792x1024", "1:1": "1024x1024", "3:4": "1024x1536", "4:3": "1536x1024", "2:3": "1024x1536", "3:2": "1536x1024", "bad": "1024x1024"} {
		if got := sizeForRatio(ratio); got != want {
			t.Errorf("%s: %s, want %s", ratio, got, want)
		}
	}
}

func TestShotImagePromptAndReferenceOrder(t *testing.T) {
	zh := shotImagePrompt("zh-CN", " 短发女孩，暖色调 ", "远景，海边")
	if zh != "短发女孩，暖色调\n远景，海边\n画面里不要出现字幕、标题或任何文字。" {
		t.Fatal(zh)
	}
	if en := shotImagePrompt("en", "a girl", "wide shot"); en != "a girl\nwide shot\nNo subtitles, titles or any text anywhere in the picture." {
		t.Fatal(en)
	}
	if noLook := shotImagePrompt("ja", "", "wide shot"); noLook != "wide shot\nNo subtitles, titles or any text anywhere in the picture." {
		t.Fatal(noLook)
	}
	c := Canvas{Cards: []CanvasCard{
		scriptCard("s1", "x"), scriptCard("s2", "y"), shotCard("h1", "s1", 1), shotCard("h2", "s2", 1),
		imageCard("i1", "asset-1"), imageCard("i2", "asset-2"), imageCard("i3", "asset-3"), imageCard("i4", "asset-4"), imageCard("i5", "asset-5"),
	}}
	c.Links = []CanvasLink{
		{ID: "l1", From: "i3", To: "h1", Role: "reference"},
		{ID: "l2", From: "i1", To: "s1", Role: "character"},
		{ID: "l3", From: "i2", To: "s1", Role: "character"},
		{ID: "l4", From: "i4", To: "s2", Role: "character"},
		{ID: "l5", From: "i1", To: "h1", Role: "reference"}, // already a character image: once
	}
	refs, cut := shotReferences(c, c.Cards[2])
	if strings.Join(refs, ",") != "asset-1,asset-2,asset-3" || cut != 0 {
		t.Fatal("the character images come first, then the shot's own:", refs, cut)
	}
	if refs, _ = shotReferences(c, c.Cards[3]); strings.Join(refs, ",") != "asset-4" {
		t.Fatal(refs)
	}
	c.Links = append(c.Links, CanvasLink{ID: "l6", From: "i5", To: "h1", Role: "reference"}, CanvasLink{ID: "l7", From: "i4", To: "h1", Role: "reference"})
	refs, cut = shotReferences(c, c.Cards[2])
	if len(refs) != 4 || cut != 1 || refs[3] != "asset-5" && refs[3] != "asset-4" {
		t.Fatal("at most four go along:", refs, cut)
	}
}

// imageFake is an image service that records what it is asked and draws a tiny picture.
type imageFake struct {
	mu      sync.Mutex
	prompts []string
	sizes   []string
	edits   int
	fail    string
}

func newImageFake(t *testing.T) (*imageFake, *httptest.Server) {
	f := &imageFake{}
	pngData := base64.StdEncoding.EncodeToString(tinyPNG())
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/models") {
			io.WriteString(w, `{"data":[{"id":"test-image"}]}`)
			return
		}
		f.mu.Lock()
		defer f.mu.Unlock()
		if strings.HasSuffix(r.URL.Path, "/edits") {
			r.ParseMultipartForm(8 << 20)
			f.edits += len(r.MultipartForm.File["image"]) + len(r.MultipartForm.File["image[]"])
			f.prompts = append(f.prompts, r.FormValue("prompt"))
			f.sizes = append(f.sizes, r.FormValue("size"))
		} else {
			var m map[string]any
			json.NewDecoder(r.Body).Decode(&m)
			f.prompts = append(f.prompts, m["prompt"].(string))
			f.sizes = append(f.sizes, m["size"].(string))
		}
		if f.fail != "" {
			w.WriteHeader(400)
			io.WriteString(w, `{"error":{"message":"`+f.fail+`"}}`)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"data": []Output{{Base64: pngData}}})
	}))
	t.Cleanup(server.Close)
	return f, server
}

// shotCanvas saves a canvas with one script, one shot (with a request on it),
// a character image on the script and a reference image on the shot.
func shotCanvas(t *testing.T, s *Service, request string) (Canvas, Asset, Asset) {
	t.Helper()
	c := newCanvas(t, s, "出图")
	character := importPNG(t, s, "角色.png", tinyPNG())
	scene := importPNG(t, s, "场景.png", tinyPNG())
	script := scriptCard("s1", "清晨的海边。")
	script.Look = "短发女孩，暖色调"
	shot := shotCard("h1", "s1", 1)
	shot.Visual = "远景，海边，浪很小"
	shot.Requests = []string{request}
	c.Cards = []CanvasCard{script, shot, imageCard("i1", character.ID), imageCard("i2", scene.ID)}
	c.Links = []CanvasLink{{ID: "l1", From: "i1", To: "s1", Role: "character"}, {ID: "l2", From: "i2", To: "h1", Role: "reference"}}
	saved, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	return saved, character, scene
}

func TestGenerateShotImagesDrawsTwoWithTheCanvasLine(t *testing.T) {
	s := testService(t)
	fake, server := newImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	s.Start(nil)
	request := NewID()
	c, character, scene := shotCanvas(t, s, request)
	c.ImageConnectionID, c.ImageModel, c.Ratio = conn.ID, "test-image", "9:16"
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	plan, e := s.PlanShotImages(c.ID, []string{"h1"})
	if e != nil || plan.Images != 2 || plan.Shots != 1 || plan.Cut != 0 || plan.Line.ConnectionID != conn.ID || plan.Line.Size != "1024x1792" || !plan.Line.Ready {
		t.Fatal(plan, e)
	}
	got, e := s.GenerateShotImages(c.ID, []ShotImageRequest{{CardID: "h1", RequestID: request}})
	if e != nil || len(got) != 1 || got[0].Error != "" {
		t.Fatal(got, e)
	}
	var state ShotImageState
	waitFor(t, "two images", func() bool {
		states, e := s.CanvasImageStates([]string{request})
		if e != nil || len(states) != 1 {
			return false
		}
		state = states[0]
		return state.State == "done" && len(state.AssetIDs) == 2
	})
	fake.mu.Lock()
	defer fake.mu.Unlock()
	if len(fake.prompts) != 2 || fake.prompts[0] != "短发女孩，暖色调\n远景，海边，浪很小\n画面里不要出现字幕、标题或任何文字。" || fake.sizes[0] != "1024x1792" {
		t.Fatal("what the service was asked:", fake.prompts, fake.sizes)
	}
	if fake.edits != 4 { // two images, each sent the character image and the scene image
		t.Fatal("reference images sent:", fake.edits)
	}
	// The images belong to the canvas's project, and the references are the two linked.
	for _, id := range state.AssetIDs {
		var a Asset
		if s.store.Get("asset", id, &a) != nil || a.ProjectID != c.ProjectID {
			t.Fatal("asset not in the canvas project", a)
		}
	}
	tasks, _ := listTasksWhere(s.store, `json_extract(body,'$.projectID')=?`, c.ProjectID)
	if len(tasks) != 2 || strings.Join(tasks[0].References, ",") != character.ID+","+scene.ID {
		t.Fatal("references of the task:", tasks[0].References)
	}
	// The same request again changes nothing (the queue knows the request).
	if _, e = s.GenerateShotImages(c.ID, []ShotImageRequest{{CardID: "h1", RequestID: request}}); e != nil {
		t.Fatal(e)
	}
	if again, _ := listTasksWhere(s.store, `json_extract(body,'$.projectID')=?`, c.ProjectID); len(again) != 2 {
		t.Fatal("drawn twice", len(again))
	}
}

func TestGenerateShotImagesChecksTheRequest(t *testing.T) {
	s := testService(t)
	c, _, _ := shotCanvas(t, s, "r-one")
	// No image service at all.
	if _, e := s.GenerateShotImages(c.ID, []ShotImageRequest{{CardID: "h1", RequestID: "r-one"}}); e == nil || !strings.Contains(e.Error(), "图片模型") {
		t.Fatal("no hint about the image service:", e)
	}
	_, server := newImageFake(t)
	saveConnection(t, s, server.URL+"/v1")
	got, e := s.GenerateShotImages(c.ID, []ShotImageRequest{
		{CardID: "h1", RequestID: "not-on-the-card"},
		{CardID: "s1", RequestID: "r-one"},
		{CardID: "nowhere", RequestID: "r-one"},
	})
	if e != nil || len(got) != 3 || got[0].Error == "" || got[1].Error == "" || got[2].Error == "" {
		t.Fatal(got, e)
	}
	if tasks, _ := List[Task](s.store, "task"); len(tasks) != 0 {
		t.Fatal("images were queued for refused requests")
	}
	if _, e = s.GenerateShotImages(c.ID, nil); e == nil {
		t.Fatal("an empty request")
	}
	if _, e = s.PlanShotImages(c.ID, []string{"s1"}); e == nil {
		t.Fatal("a script planned as a shot")
	}
}

func TestPlanShotImagesCountsShotsWithTooManyReferences(t *testing.T) {
	s := testService(t)
	_, server := newImageFake(t)
	saveConnection(t, s, server.URL+"/v1")
	c, _, _ := shotCanvas(t, s, "r1")
	more := []CanvasCard{}
	links := append([]CanvasLink(nil), c.Links...)
	for _, id := range []string{"x1", "x2", "x3"} {
		a := importPNG(t, s, id+".png", tinyPNG())
		more = append(more, imageCard(id, a.ID))
		links = append(links, CanvasLink{ID: "l-" + id, From: id, To: "h1", Role: "reference"})
	}
	c.Cards, c.Links = append(c.Cards, more...), links
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	plan, e := s.PlanShotImages(c.ID, []string{"h1"})
	if e != nil || plan.Cut != 1 || plan.Images != 2 {
		t.Fatal(plan, e)
	}
}

func TestCanvasImageStatesFindFinishedFailedAndUnsentRequests(t *testing.T) {
	s := testService(t)
	fake, server := newImageFake(t)
	conn := saveConnection(t, s, server.URL+"/v1")
	s.Start(nil)
	c, _, _ := shotCanvas(t, s, "r-fail")
	c.ImageConnectionID = conn.ID
	c, _ = s.SaveCanvas(c)
	fake.mu.Lock()
	fake.fail = "bad prompt"
	fake.mu.Unlock()
	if _, e := s.GenerateShotImages(c.ID, []ShotImageRequest{{CardID: "h1", RequestID: "r-fail"}}); e != nil {
		t.Fatal(e)
	}
	waitFor(t, "failure", func() bool {
		st, _ := s.CanvasImageStates([]string{"r-fail"})
		return len(st) == 1 && st[0].State == "failed"
	})
	st, _ := s.CanvasImageStates([]string{"r-fail", "never-sent"})
	if st[0].Failed != 2 || len(st[0].AssetIDs) != 0 || !strings.Contains(st[0].Error, "bad prompt") || st[0].StartedAt == "" {
		t.Fatal("failed:", st[0])
	}
	if st[1].State != "unsent" || len(st[1].AssetIDs) != 0 {
		t.Fatal("unknown request:", st[1])
	}
	// A retry is a new request in the place of the failed one.
	fake.mu.Lock()
	fake.fail = ""
	fake.mu.Unlock()
	c, _ = s.GetCanvas(c.ID)
	c.Cards[1].Requests = []string{"r-fail", "r-again"}
	c, _ = s.SaveCanvas(c)
	if _, e := s.GenerateShotImages(c.ID, []ShotImageRequest{{CardID: "h1", RequestID: "r-again", Replaces: "r-fail"}}); e != nil {
		t.Fatal(e)
	}
	waitFor(t, "retry", func() bool {
		st, _ := s.CanvasImageStates([]string{"r-again"})
		return len(st) == 1 && st[0].State == "done" && len(st[0].AssetIDs) == 2
	})
	// While images are being made the state says so.
	slow := make(chan struct{})
	hold := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-slow
		json.NewEncoder(w).Encode(map[string]any{"data": []Output{{Base64: base64.StdEncoding.EncodeToString(tinyPNG())}}})
	}))
	t.Cleanup(hold.Close)
	t.Cleanup(func() { close(slow) })
	slowConn := saveConnection(t, s, hold.URL+"/v1")
	c, _ = s.GetCanvas(c.ID)
	c.ImageConnectionID = slowConn.ID
	c.Cards[1].Requests = []string{"r-slow"}
	c, _ = s.SaveCanvas(c)
	if _, e := s.GenerateShotImages(c.ID, []ShotImageRequest{{CardID: "h1", RequestID: "r-slow"}}); e != nil {
		t.Fatal(e)
	}
	waitFor(t, "waiting", func() bool {
		st, _ := s.CanvasImageStates([]string{"r-slow"})
		return len(st) == 1 && st[0].State == "waiting" && st[0].StartedAt != ""
	})
}

// A request is kept as a batch of tasks; the states look at all of them in a few
// queries, whatever the number of requests, up to what a canvas can hold.
func TestCanvasImageStatesLooksUpAWholeCanvasAndCountsPausedImagesAsWaiting(t *testing.T) {
	s := testService(t)
	put := func(request, batch string, tasks ...Task) {
		t.Helper()
		if _, e := s.store.db.Exec(`INSERT INTO submissions(id,batch) VALUES(?,?)`, request, batch); e != nil {
			t.Fatal(e)
		}
		for i, task := range tasks {
			task.ID, task.BatchID, task.CreatedAt = fmt.Sprintf("%s-%d", batch, i), batch, fmt.Sprintf("2026-11-25T10:00:0%dZ", i)
			if e := s.store.Put("task", task.ID, task); e != nil {
				t.Fatal(e)
			}
		}
	}
	put("r-done-one-failed", "b1", Task{Status: "succeeded", AssetIDs: []string{"a1"}}, Task{Status: "failed", Error: "审核没过"})
	put("r-paused", "b2", Task{Status: "succeeded", AssetIDs: []string{"a2"}}, Task{Status: "blocked"})
	put("r-failed", "b3", Task{Status: "failed", Error: "x"}, Task{Status: "canceled", Error: "y"})
	ids := make([]string, 0, maxStateRequests)
	for i := 0; i < maxStateRequests-3; i++ {
		ids = append(ids, fmt.Sprintf("never-%d", i))
	}
	ids = append(ids[:700], append([]string{"r-done-one-failed", "r-paused", "r-failed"}, ids[700:]...)...)
	got, e := s.CanvasImageStates(ids)
	if e != nil || len(got) != maxStateRequests {
		t.Fatal(len(got), e)
	}
	if st := got[700]; st.State != "done" || len(st.AssetIDs) != 1 || st.Failed != 1 {
		t.Fatal("a request with one image failed is done and counts the failure:", st)
	}
	if st := got[701]; st.State != "waiting" || len(st.AssetIDs) != 1 {
		t.Fatal("a paused image is still being made:", st)
	}
	if st := got[702]; st.State != "failed" || st.Failed != 2 || st.Error != "x" {
		t.Fatal(st)
	}
	for _, i := range []int{0, 699, 703, maxStateRequests - 1} {
		if got[i].State != "unsent" || got[i].RequestID != ids[i] {
			t.Fatal("unknown request", i, got[i])
		}
	}
	if _, e = s.CanvasImageStates(append(ids, "one-too-many")); e == nil {
		t.Fatal("more requests than a canvas can hold were looked up")
	}
	if got, e = s.CanvasImageStates(nil); e != nil || len(got) != 0 {
		t.Fatal(got, e)
	}
}

func TestGenerateShotImagesOnlyReplacesARequestOfThatShot(t *testing.T) {
	s := testService(t)
	_, server := newImageFake(t)
	saveConnection(t, s, server.URL+"/v1")
	c, _, _ := shotCanvas(t, s, "r-one")
	other := shotCard("h2", "s1", 2)
	other.Requests = []string{"r-two"}
	c.Cards = append(c.Cards, other)
	c, e := s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	// A queued image of the other shot, which must not be cancelled by h1.
	if _, e = s.store.db.Exec(`INSERT INTO submissions(id,batch) VALUES('r-two','b-two')`); e != nil {
		t.Fatal(e)
	}
	task := Task{ID: "t-two", BatchID: "b-two", Status: "queued", CreatedAt: Now(), ProjectID: c.ProjectID}
	if e = s.store.Put("task", task.ID, task); e != nil {
		t.Fatal(e)
	}
	got, e := s.GenerateShotImages(c.ID, []ShotImageRequest{
		{CardID: "h1", RequestID: "r-one", Replaces: "r-two"},
		{CardID: "h1", RequestID: "r-one", Replaces: "r-one"},
	})
	if e != nil || len(got) != 2 || got[0].Error == "" || got[1].Error == "" {
		t.Fatal(got, e)
	}
	var kept Task
	if s.store.Get("task", "t-two", &kept) != nil || kept.Status != "queued" {
		t.Fatal("the other shot's image was cancelled:", kept.Status)
	}
	if tasks, _ := listTasksWhere(s.store, `json_extract(body,'$.batchID')<>?`, "b-two"); len(tasks) != 0 {
		t.Fatal("images were queued for a refused request")
	}
}

func TestResolveCanvasImageLine(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "线路")
	if line, e := s.ResolveCanvasImageLine(c.ID); e != nil || line.Ready || line.Size != "1024x1792" {
		t.Fatal("no service yet:", line, e)
	}
	first := saveConnection(t, s, "http://127.0.0.1:1/v1")
	time.Sleep(5 * time.Millisecond)
	second, e := s.SaveConnection(ConnectionInput{Name: "第二个", BaseURL: "http://127.0.0.1:2/v1", Model: "model-two", Key: "k2"})
	if e != nil {
		t.Fatal(e)
	}
	// Nothing chosen: the oldest service with a key.
	if line, _ := s.ResolveCanvasImageLine(c.ID); !line.Ready || line.ConnectionID != first.ID || line.Model != "test-image" || line.FromSettings {
		t.Fatal(line)
	}
	// The line last used in 专业模式 wins over that.
	if e = s.SetDraft(GenerateInput{ConnectionID: second.ID, Model: "model-two-x", Count: 1}); e != nil {
		t.Fatal(e)
	}
	if line, _ := s.ResolveCanvasImageLine(c.ID); line.ConnectionID != second.ID || line.Model != "model-two-x" || line.FromSettings {
		t.Fatal(line)
	}
	// The canvas's own settings win over both; a model left empty is the service's.
	c.ImageConnectionID, c.Ratio = first.ID, "16:9"
	c, e = s.SaveCanvas(c)
	if e != nil {
		t.Fatal(e)
	}
	if line, _ := s.ResolveCanvasImageLine(c.ID); line.ConnectionID != first.ID || line.Model != "test-image" || !line.FromSettings || line.Size != "1792x1024" {
		t.Fatal(line)
	}
	// A service that was deleted falls back to the others.
	if e = s.DeleteConnection(first.ID); e != nil {
		t.Fatal(e)
	}
	if line, _ := s.ResolveCanvasImageLine(c.ID); line.ConnectionID != second.ID || line.FromSettings {
		t.Fatal(line)
	}
	if _, e = s.ResolveCanvasImageLine(NewID()); e == nil {
		t.Fatal("an unknown canvas")
	}
}

func TestCanvasModelsReadyTellsWhichKindsOfModelCanWork(t *testing.T) {
	s := testService(t)
	if m := s.CanvasModelsReady(); m.LLM || m.Image || m.Video {
		t.Fatal("no model yet:", m)
	}
	llm := saveLLM(t, s, "http://127.0.0.1:1/v1")
	if m := s.CanvasModelsReady(); !m.LLM || m.Image || m.Video {
		t.Fatal("only a language model:", m)
	}
	saveConnection(t, s, "http://127.0.0.1:2/v1")
	if m := s.CanvasModelsReady(); !m.LLM || !m.Image || m.Video {
		t.Fatal("language and image model:", m)
	}
	saveVideoService(t, s, "http://127.0.0.1:3/v1")
	if m := s.CanvasModelsReady(); !m.LLM || !m.Image || !m.Video {
		t.Fatal("all three:", m)
	}
	// The same rule as the split: a trial uses only the main line, so a language
	// model of the customer's own does not count.
	s.mu.Lock()
	s.lic.mode = "trial"
	s.mu.Unlock()
	if m := s.CanvasModelsReady(); m.LLM {
		t.Fatal("a trial split would be refused:", m)
	}
	s.mu.Lock()
	s.lic.mode = ""
	s.mu.Unlock()
	if e := s.DeleteConnection(llm.ID); e != nil {
		t.Fatal(e)
	}
	if m := s.CanvasModelsReady(); m.LLM || !m.Image || !m.Video {
		t.Fatal("the language model is gone:", m)
	}
}
