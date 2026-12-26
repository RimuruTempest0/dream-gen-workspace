package core

import (
	"context"
	"strings"
	"testing"
)

// The vectors of "the range of shots a script can be cut into is the same as the program's" in
// frontend/tests/canvas-script.spec.ts: change both together.
func TestShotRange(t *testing.T) {
	sentence := strings.Repeat("字", 30) // 6.67 seconds
	cases := []struct {
		name, text string
		lo, hi     int
	}{
		{"one word", "好", 1, 1},
		{"two short sentences fit in one shot", "第一句。第二句。", 1, 2},
		{"36 sentences of 2.5 seconds, five to a shot", strings.Repeat("清晨的海边，风很轻。", 36), 8, 30},
		{"36 sentences without a comma, six to a shot", strings.Repeat("清晨的海边风很轻。", 36), 6, 30},
		{"40 two-word sentences", strings.Repeat("好。", 40), 2, 30},
		{"a long sentence is cut at its commas", strings.Repeat(sentence+"，", 3) + "完。", 2, 4},
		{"nothing to cut at: one piece", strings.Repeat("字", 3000), 1, 1},
		{"English words, no end", strings.Repeat("word ", 250) + ".", 1, 1},
		{"a decimal point is no cut", "It costs 3.5 million.", 1, 1},
		{"hardly any text, a few commas", "一，二，三，四。", 1, 4},
		{"line breaks cut too", "第一行\n第二行\n第三行", 1, 3},
		{"closing quotes stay with the sentence", "“好。”“好。”“好。”", 1, 3},
	}
	for _, c := range cases {
		lo, hi, ok := shotRange(c.text)
		if !ok || lo != c.lo || hi != c.hi {
			t.Errorf("%s: %d–%d (ok %v), want %d–%d", c.name, lo, hi, ok, c.lo, c.hi)
		}
	}
	for _, blank := range []string{"", "  \n ", "\uFEFF\u200B"} {
		if _, _, ok := shotRange(blank); ok {
			t.Errorf("%q has a range", blank)
		}
	}
	// The least never passes the most, the most is never over 30, and the least is
	// never over the number of shots a script of that length is estimated to need
	// at the loosest pace.
	for n := 1; n <= 3000; n += 11 {
		text := strings.Repeat("字，", n/2) + strings.Repeat("好。", n/6)
		lo, hi, ok := shotRange(text)
		if !ok && strings.TrimSpace(text) != "" {
			t.Fatal(n, "no range")
		}
		if ok && (lo < 1 || lo > hi || hi > maxShotsPerScript) {
			t.Fatalf("%d characters: %d–%d", n, lo, hi)
		}
	}
}

func TestClampShotCountGoesToTheNearestPossibleNumber(t *testing.T) {
	text := strings.Repeat("清晨的海边，风很轻。", 36) // 8–30
	cases := []struct {
		n     int
		want  int
		moved string
	}{
		{0, 0, ""},   // not asked for
		{8, 8, ""},   // the least
		{12, 12, ""}, // inside
		{30, 30, ""}, // the most
		{3, 8, "low"},
		{1, 8, "low"},
		{31, 30, "high"},
		{500, 30, "high"},
	}
	for _, c := range cases {
		got, moved, lo, hi := clampShotCount(text, c.n)
		if got != c.want || moved != c.moved {
			t.Errorf("%d: got %d (%q), want %d (%q)", c.n, got, moved, c.want, c.moved)
		}
		if c.moved != "" && (lo != 8 || hi != 30) {
			t.Errorf("%d: range %d–%d", c.n, lo, hi)
		}
	}
	// A short text can be cut into few: 12 is too many for two sentences.
	if got, moved, _, hi := clampShotCount("第一句。第二句。", 12); got != 2 || moved != "high" || hi != 2 {
		t.Fatal(got, moved, hi)
	}
	// Nothing written: there is no range to move into, only the 1–30 of any script.
	if got, moved, _, _ := clampShotCount("", 40); got != 30 || moved != "high" {
		t.Fatal(got, moved)
	}
}

func TestSplitRequestWithAShotCountSaysExactlyThatMany(t *testing.T) {
	req := splitRequest("zh-CN", "一段稿。", "relaxed", 12)
	for _, want := range []string{"正好切成 12 个镜头", "不超过 15 秒", "镜头最多 30 个", "逐字相同", "文字稿：\n一段稿。"} {
		if !strings.Contains(req, want) {
			t.Errorf("the request lost %q:\n%s", want, req)
		}
	}
	// The count replaces what the pace says about how long a shot usually is.
	for _, gone := range []string{"8 到 15 秒", "5 到 12 秒", "3 到 6 秒", "通常"} {
		if strings.Contains(req, gone) {
			t.Errorf("the request still says %q", gone)
		}
	}
	// No count: as before.
	if req = splitRequest("zh-CN", "一段稿。", "", 0); !strings.Contains(req, "5 到 12 秒") || strings.Contains(req, "正好切成") {
		t.Fatal(req)
	}
}

const shotCountScript = "清晨的海边，风很轻。她沿着沙滩慢慢走。\n\n“每一个清晨，都是重新开始的机会。”"

func shotCountThree() string {
	return splitReply("画风", [2]string{"清晨的海边，风很轻。", "远景"}, [2]string{"她沿着沙滩慢慢走。", "中景"}, [2]string{"“每一个清晨，都是重新开始的机会。”", "特写"})
}
func shotCountTwo() string {
	return splitReply("画风", [2]string{"清晨的海边，风很轻。她沿着沙滩慢慢走。", "远景"}, [2]string{"“每一个清晨，都是重新开始的机会。”", "特写"})
}

func TestSplitScriptWithAShotCountAsksAgainOnceWhenTheNumberIsWrong(t *testing.T) {
	s := testService(t)
	llm := newSplitLLM(t, s, shotCountThree(), shotCountTwo())
	res, e := s.splitScript(context.Background(), s.mustLLM(t), "llm-key", "zh-CN", shotCountScript, "", 2)
	if e != nil || len(res.Shots) != 2 {
		t.Fatal(res, e)
	}
	if llm.count() != 2 {
		t.Fatal("asked", llm.count(), "times")
	}
	first, second := llm.requests[0], llm.requests[1]
	if !strings.Contains(first, "正好切成 2 个镜头") || strings.Contains(first, "你上一次") {
		t.Fatal("the first request:", first)
	}
	if !strings.Contains(second, "你上一次的回复有问题") || !strings.Contains(second, "正好 2 个") || !strings.Contains(second, "3 个") {
		t.Fatal("the second request does not say what was wrong with the number:", second)
	}
	// A reply with the right number the first time is the only request.
	s2 := testService(t)
	llm2 := newSplitLLM(t, s2, shotCountTwo())
	if res, e = s2.splitScript(context.Background(), s2.mustLLM(t), "llm-key", "zh-CN", shotCountScript, "", 2); e != nil || len(res.Shots) != 2 || llm2.count() != 1 {
		t.Fatal(res, e, llm2.count())
	}
	// No count: any number does, and nobody asks again.
	s3 := testService(t)
	llm3 := newSplitLLM(t, s3, shotCountThree())
	if res, e = s3.splitScript(context.Background(), s3.mustLLM(t), "llm-key", "zh-CN", shotCountScript, "", 0); e != nil || len(res.Shots) != 3 || llm3.count() != 1 {
		t.Fatal(res, e, llm3.count())
	}
}

func TestSplitScriptAcceptsTheWrongNumberAfterTheRetry(t *testing.T) {
	s := testService(t)
	llm := newSplitLLM(t, s, shotCountThree())
	res, e := s.splitScript(context.Background(), s.mustLLM(t), "llm-key", "zh-CN", shotCountScript, "", 2)
	if e != nil || len(res.Shots) != 3 || llm.count() != 2 {
		t.Fatal("the reply that is still not 2 shots is taken:", res, e, llm.count())
	}
	// The retry's reply is wrong in another way (a word changed): the first,
	// whose words are right, is the one taken.
	changed := splitReply("画风", [2]string{"清晨的海边，风很轻。", "远景"}, [2]string{"她沿着沙滩走。", "中景"})
	s2 := testService(t)
	llm2 := newSplitLLM(t, s2, shotCountThree(), changed)
	res, e = s2.splitScript(context.Background(), s2.mustLLM(t), "llm-key", "zh-CN", shotCountScript, "", 2)
	if e != nil || len(res.Shots) != 3 || llm2.count() != 2 {
		t.Fatal(res, e, llm2.count())
	}
	// Words wrong both times is still a failure.
	s3 := testService(t)
	newSplitLLM(t, s3, changed)
	if _, e = s3.splitScript(context.Background(), s3.mustLLM(t), "llm-key", "zh-CN", shotCountScript, "", 2); e == nil {
		t.Fatal("changed words accepted")
	}
}

func TestStartSplitBringsBackWhatWasAskedFor(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "镜头数")
	llm := newSplitLLM(t, s, shotCountThree())
	job, e := s.StartSplit(c.ID, "s1", shotCountScript, "", 2)
	if e != nil || job.Wanted != 2 {
		t.Fatal(job, e)
	}
	waitFor(t, "split", func() bool { j, _ := s.ListSplits(c.ID); return len(j) == 1 && j[0].State == "done" })
	jobs, _ := s.ListSplits(c.ID)
	if jobs[0].Wanted != 2 || len(jobs[0].Shots) != 3 || llm.count() != 2 {
		t.Fatal("the job does not say 要求 2 个，拆出 3 个:", jobs[0].Wanted, len(jobs[0].Shots), llm.count())
	}
	if e = s.DismissSplit(jobs[0].ID); e != nil {
		t.Fatal(e)
	}
	// No count: nothing was asked for.
	job, e = s.StartSplit(c.ID, "s1", shotCountScript, "", 0)
	if e != nil || job.Wanted != 0 {
		t.Fatal(job, e)
	}
	waitFor(t, "split again", func() bool { j, _ := s.ListSplits(c.ID); return len(j) == 1 && j[0].State == "done" })
}

func TestStartSplitMovesACountThatCannotBeDoneAndAsksForThat(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "镜头数范围")
	llm := newSplitLLM(t, s, splitReply("画风", [2]string{"第一句。", "画面"}, [2]string{"第二句。", "画面"}))
	// Two sentences can be two shots at the most: 12 becomes 2.
	job, e := s.StartSplit(c.ID, "s1", "第一句。第二句。", "", 12)
	if e != nil || job.Wanted != 2 {
		t.Fatal(job, e)
	}
	waitFor(t, "split", func() bool { j, _ := s.ListSplits(c.ID); return len(j) == 1 && j[0].State == "done" })
	if !strings.Contains(llm.requests[0], "正好切成 2 个镜头") {
		t.Fatal("the model was asked for the number that was asked, not the one that can be done:", llm.requests[0])
	}
	if _, e = s.StartSplit(c.ID, "s1", "第一句。第二句。", "", -1); e == nil {
		t.Fatal("a negative count was accepted")
	}
}

func TestEachScriptKeepsItsOwnShotCount(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "镜头数保存")
	a, b, plain := scriptCard("s1", "稿一"), scriptCard("s2", "稿二"), scriptCard("s3", "稿三")
	a.ShotCount, b.ShotCount, b.ShotGot = 12, 5, 4
	c.Cards = []CanvasCard{a, b, plain}
	if _, e := s.SaveCanvas(c); e != nil {
		t.Fatal(e)
	}
	got, _ := s.GetCanvas(c.ID)
	if got.Cards[0].ShotCount != 12 || got.Cards[1].ShotCount != 5 || got.Cards[1].ShotGot != 4 || got.Cards[2].ShotCount != 0 || got.Cards[0].ShotGot != 0 {
		t.Fatal("shot count lost:", got.Cards)
	}
	// A change of the count alone is a change: the canvas is saved again.
	got.Cards[2].ShotCount = 7
	if saved, e := s.SaveCanvas(got); e != nil || saved.Revision == got.Revision {
		t.Fatal("a shot count change was not saved", e)
	}
	got, _ = s.GetCanvas(c.ID)
	got.Cards[1].ShotGot = 0
	if saved, e := s.SaveCanvas(got); e != nil || saved.Revision == got.Revision {
		t.Fatal("a change of the number that was made was not saved", e)
	}
}

func TestShotCountOfACardIsValidated(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "镜头数校验")
	base := func(f func(*Canvas)) Canvas {
		d := c
		d.Cards = []CanvasCard{imageCard("c1", NewID()), scriptCard("s1", "稿"), shotCard("h1", "s1", 1)}
		f(&d)
		return d
	}
	for name, doc := range map[string]Canvas{
		"negative count":         base(func(d *Canvas) { d.Cards[1].ShotCount = -1 }),
		"31 shots":               base(func(d *Canvas) { d.Cards[1].ShotCount = 31 }),
		"negative number made":   base(func(d *Canvas) { d.Cards[1].ShotGot = -1 }),
		"31 made":                base(func(d *Canvas) { d.Cards[1].ShotGot = 31 }),
		"a shot with a count":    base(func(d *Canvas) { d.Cards[2].ShotCount = 3 }),
		"an image with a count":  base(func(d *Canvas) { d.Cards[0].ShotCount = 3 }),
		"an image with a number": base(func(d *Canvas) { d.Cards[0].ShotGot = 3 }),
		"a shot with a number":   base(func(d *Canvas) { d.Cards[2].ShotGot = 3 }),
	} {
		if _, e := s.SaveCanvas(doc); e == nil {
			t.Error(name, "was accepted")
		}
	}
	for _, n := range []int{0, 1, 30} {
		doc := base(func(d *Canvas) { d.Cards[1].ShotCount = n })
		cur, _ := s.GetCanvas(c.ID)
		doc.Revision = cur.Revision
		if _, e := s.SaveCanvas(doc); e != nil {
			t.Error(n, "was refused:", e)
		}
	}
}
