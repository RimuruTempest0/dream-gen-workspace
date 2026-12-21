package core

import (
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"imageworkbench/internal/i18n"
)

// ---- the request ------------------------------------------------------------------

func TestDraftRequestCarriesTheIdeaTheLengthAndTheLanguage(t *testing.T) {
	// The three lengths ask for the seconds, and for as many characters (or words)
	// as the canvas's own reading speed says take that long.
	for length, want := range map[string][2]string{
		"short":  {"约 15 秒，约 68 个字", "约 15 秒，约 38 个词"},
		"medium": {"约 30 秒，约 135 个字", "约 30 秒，约 75 个词"},
		"long":   {"约 60 秒，约 270 个字", "约 60 秒，约 150 个词"},
	} {
		seconds := draftLengths[length]
		zh := draftRequest("一只流浪猫找到家", seconds)
		en := draftRequest("A stray cat finds a home", seconds)
		if !strings.Contains(zh, want[0]) || !strings.Contains(en, want[1]) {
			t.Errorf("%s: the length is not asked for:\n%s\n%s", length, zh, en)
		}
		if !strings.HasSuffix(zh, "视频的想法：\n一只流浪猫找到家") || !strings.HasSuffix(en, "视频的想法：\nA stray cat finds a home") {
			t.Errorf("%s: the idea is not the end of the request", length)
		}
		if !strings.Contains(zh, "这句想法是中文") || !strings.Contains(en, "这句想法是English") || !strings.Contains(zh, "不要翻译") {
			t.Errorf("%s: the language of the idea is not named", length)
		}
	}
	// What the narration may not have, and the limit of a 文字稿.
	req := draftRequest("一只流浪猫找到家", 30)
	for _, rule := range []string{"不要标题", "不要 Markdown", "不要镜头、画面或音乐的提示", "绝不超过 3000 个字符", "只输出旁白本身"} {
		if !strings.Contains(req, rule) {
			t.Errorf("the request lost %q", rule)
		}
	}
	// A Japanese or Korean idea counts in characters, as a Chinese one does.
	if !strings.Contains(draftRequest("海辺の朝の一分間", 30), "约 135 个字") || !strings.Contains(draftRequest("바닷가의 아침 1분", 30), "约 135 个字") {
		t.Error("Japanese and Korean count characters")
	}
	if len(draftLengths) != 3 || draftLengths["medium"] != 30 {
		t.Error("the three lengths are 15, 30 and 60 seconds", draftLengths)
	}
}

// ---- checking the answer -----------------------------------------------------------

func TestFinishDraftKeepsPlainSentencesAndRefusesTheRest(t *testing.T) {
	plain := "清晨的海边很安静。她沿着沙滩慢慢走，风吹过来。\n\n每个清晨，都是重新开始。"
	if got, p := finishDraft("\n  "+plain+"  \n", 30); p != nil || got != plain {
		t.Fatal(got, p)
	}
	// One pair of quotation marks around the whole answer is taken off; quotes
	// inside a sentence stay.
	if got, p := finishDraft("“清晨的海边很安静。”", 30); p != nil || got != "清晨的海边很安静。" {
		t.Fatal(got, p)
	}
	if got, p := finishDraft("“她说：“早安。””", 30); p != nil || !strings.Contains(got, "她说") {
		t.Fatal(got, p)
	}
	if got, p := finishDraft("The tide rose to 3.5 metres. Boats rocked in the harbour.", 30); p != nil || !strings.HasPrefix(got, "The tide rose to 3.5") {
		t.Fatal("a number is not a list item:", got, p)
	}
	for name, reply := range map[string]string{
		"a heading":        "# 海边的早晨\n清晨的海边很安静。",
		"a bold title":     "**海边的早晨**\n清晨的海边很安静。",
		"a list":           "- 清晨的海边很安静。\n- 她沿着沙滩走。",
		"numbering":        "1. 清晨的海边很安静。\n2. 她沿着沙滩走。",
		"a label":          "旁白：清晨的海边很安静。",
		"a speaker":        "Narrator: The sea was calm.",
		"a scene note":     "清晨的海边很安静。\n（画面：远景，海边）\n她沿着沙滩走。",
		"a bracket note":   "【镜头 1】清晨的海边很安静。",
		"a code fence":     "```\n清晨的海边很安静。\n```",
		"a tag":            "<p>清晨的海边很安静。</p>",
		"the instructions": "视频的想法：一只流浪猫。\n清晨的海边很安静。",
	} {
		if got, p := finishDraft(reply, 30); p == nil || p.Kind != draftMarkup {
			t.Errorf("%s was accepted: %q %v", name, got, p)
		}
	}
	if _, p := finishDraft(" \n\u200b ", 30); p == nil || p.Kind != draftEmpty {
		t.Error("an empty answer was accepted")
	}
}

func TestFinishDraftCutsAtASentenceEndWhenTheAnswerIsTooLong(t *testing.T) {
	sentence := strings.Repeat("字", 20) + "。" // 20 characters: about 4.9 seconds
	// Asked for 15 seconds, the model wrote far more: it stops at a sentence end,
	// at about the longest that is not much over the 15 seconds.
	got, p := finishDraft(strings.Repeat(sentence, 12), 15)
	if p != nil || !strings.HasSuffix(got, "。") || narrationSeconds(got) > 15*draftOvershoot || strings.Count(got, "。") < 3 {
		t.Fatal(narrationSeconds(got), got, p)
	}
	// Near the length asked for it is left alone.
	near := strings.Repeat(sentence, 3)
	if got, _ = finishDraft(near, 15); got != near {
		t.Error("an answer of about the right length was cut")
	}
	// One long sentence with nothing to cut at is kept: it is all there is.
	one := strings.Repeat("字", 200) + "。"
	if got, p = finishDraft(one, 15); p != nil || got != one {
		t.Error("a single sentence was lost", p)
	}
	// Over the limit of a 文字稿 it is cut at a sentence end, whatever the seconds.
	big := strings.Repeat(sentence, 200) // 4200 characters
	if got, p = finishDraft(big, 100000); p != nil || utf8.RuneCountInString(got) > maxScriptRunes || !strings.HasSuffix(got, "。") || utf8.RuneCountInString(got) < maxScriptRunes-len([]rune(sentence)) {
		t.Fatal(utf8.RuneCountInString(got), p)
	}
	// ... and when there is no sentence end to cut at, it cannot be used.
	if _, p = finishDraft(strings.Repeat("字", maxScriptRunes+1), 100000); p == nil || p.Kind != draftLong {
		t.Fatal("an answer over the limit with no full stop was accepted")
	}
}

// ---- the call, with a fake language model ---------------------------------------------

const draftReply = "清晨的海边很安静。她沿着沙滩慢慢走，风轻轻吹过来。每一个清晨，都是重新开始。"

func draftCanvas(t *testing.T, s *Service, replies ...string) (Canvas, *splitFake) {
	t.Helper()
	c := newCanvas(t, s, "写旁白")
	return c, newSplitLLM(t, s, replies...)
}

func TestDraftNarrationReturnsTheTextAndChangesNothing(t *testing.T) {
	s := testService(t)
	c, llm := draftCanvas(t, s, " \n"+draftReply+"\n")
	before, _ := s.GetCanvas(c.ID)
	got, e := s.DraftNarration(c.ID, "  一只流浪猫找到家\r\n", "short", "req-1")
	if e != nil || got != draftReply {
		t.Fatal(got, e)
	}
	if llm.count() != 1 {
		t.Fatal("asked", llm.count(), "times")
	}
	req := llm.requests[0]
	if !strings.HasSuffix(req, "视频的想法：\n一只流浪猫找到家") || !strings.Contains(req, "约 15 秒，约 68 个字") {
		t.Fatal("the request carries the idea and the length:", req)
	}
	// Nothing is stored: the canvas is as it was and no job is kept.
	after, _ := s.GetCanvas(c.ID)
	if after.Revision != before.Revision || len(after.Cards) != 0 {
		t.Fatal("the canvas was changed", after)
	}
	// The call is in the model status under its own kind, with its tokens.
	calls, _ := List[LLMCall](s.store, "llm_call")
	if len(calls) != 1 || calls[0].Kind != "draft" || calls[0].InputTokens != 400 || calls[0].Status != "completed" {
		t.Fatal("monitor:", calls)
	}
	// The request is forgotten when it is done: the same name can be used again.
	if _, e = s.DraftNarration(c.ID, "一只流浪猫找到家", "medium", "req-1"); e != nil {
		t.Fatal(e)
	}
	if s.drafts["req-1"] != nil {
		t.Fatal("a finished request is still held")
	}
}

func TestDraftNarrationSaysNothingOfTheCustomersWordsInTheLogs(t *testing.T) {
	const idea = "秘密想法七七七"
	s := testService(t)
	c, _ := draftCanvas(t, s, "独一无二的旁白九九九。很短。")
	if _, e := s.DraftNarration(c.ID, idea, "short", "req-log"); e != nil {
		t.Fatal(e)
	}
	// A failed one too: the model only gives markup.
	s2 := testService(t)
	c2, _ := draftCanvas(t, s2, "# 独一无二的标题九九九")
	if _, e := s2.DraftNarration(c2.ID, idea, "short", "req-log"); e == nil {
		t.Fatal("markup was accepted")
	}
	for _, svc := range []*Service{s, s2} {
		logs, e := svc.ListLogs("", "", "", 0, 200)
		if e != nil || len(logs.Items) == 0 {
			t.Fatal("nothing was logged", e)
		}
		for _, l := range logs.Items {
			if strings.Contains(l.Message, "七七七") || strings.Contains(l.Message, "九九九") || strings.Contains(l.Message, "llm-key") {
				t.Fatal("the log has the customer's words or the key:", l.Message)
			}
		}
		// The failure said why to the customer, not to the log.
		calls, _ := List[LLMCall](svc.store, "llm_call")
		for _, call := range calls {
			if strings.Contains(call.Error, "九九九") || strings.Contains(call.Error, "七七七") {
				t.Fatal("the model status has the words:", call.Error)
			}
		}
	}
	logs, _ := s.ListLogs("", "", "旁白", 0, 50)
	if len(logs.Items) != 1 || !strings.Contains(logs.Items[0].Message, "写了一段旁白") {
		t.Fatal("a draft is logged as one line:", logs.Items)
	}
}

func TestDraftNarrationAsksOnceMoreWhenTheAnswerIsNotANarration(t *testing.T) {
	s := testService(t)
	c, llm := draftCanvas(t, s, "# 海边\n- 清晨很安静。", draftReply)
	got, e := s.DraftNarration(c.ID, "海边的清晨", "medium", "req-retry")
	if e != nil || got != draftReply {
		t.Fatal(got, e)
	}
	if llm.count() != 2 || !strings.Contains(llm.requests[1], "你上一次的回复有问题") || !strings.Contains(llm.requests[1], "标题") || strings.Contains(llm.requests[0], "你上一次") {
		t.Fatal("the second request does not carry the reason:", llm.requests)
	}
	// Markup twice: it fails, says why, and asked only twice.
	s2 := testService(t)
	c2, llm2 := draftCanvas(t, s2, "# 海边\n- 清晨很安静。")
	_, e = s2.DraftNarration(c2.ID, "海边的清晨", "medium", "req-retry")
	if e == nil || !strings.Contains(e.Error(), "文字稿没有改动") || !strings.Contains(e.Error(), "标题") || llm2.count() != 2 {
		t.Fatal("a second bad answer was accepted:", e, llm2.count())
	}
	calls, _ := List[LLMCall](s2.store, "llm_call")
	for _, call := range calls {
		if call.Kind != "draft" || call.Status != "error" {
			t.Fatal("rejected answers are recorded as errors", call)
		}
	}
	// An empty answer is an error of its own (the model has nothing to retry).
	s3 := testService(t)
	c3, _ := draftCanvas(t, s3, " ")
	if _, e = s3.DraftNarration(c3.ID, "海边的清晨", "medium", "req-empty"); e == nil {
		t.Fatal("an empty answer was accepted")
	}
}

func TestDraftNarrationCutsAnAnswerThatIsTooLong(t *testing.T) {
	sentence := strings.Repeat("字", 20) + "。"
	s := testService(t)
	c, _ := draftCanvas(t, s, strings.Repeat(sentence, 30))
	got, e := s.DraftNarration(c.ID, "海边的清晨", "short", "req-long")
	if e != nil || !strings.HasSuffix(got, "。") || narrationSeconds(got) > 15*draftOvershoot || utf8.RuneCountInString(got) >= 30*21 {
		t.Fatal(utf8.RuneCountInString(got), e)
	}
}

func TestDraftNarrationRefusesWhatCannotBeAsked(t *testing.T) {
	s := testService(t)
	c := newCanvas(t, s, "没有模型")
	// No language model: the same words as the split, and nothing is asked.
	if _, e := s.DraftNarration(c.ID, "海边的清晨", "medium", "r1"); e == nil || !strings.Contains(e.Error(), "系统 → 连接") || !strings.Contains(e.Error(), "语言模型") {
		t.Fatal("no hint to add a language model:", e)
	}
	llm := newSplitLLM(t, s, draftReply)
	for name, in := range map[string][4]string{
		"an empty idea":    {c.ID, "  \n ", "medium", "r1"},
		"a long idea":      {c.ID, strings.Repeat("字", draftIdeaMax+1), "medium", "r1"},
		"an unknown size":  {c.ID, "海边的清晨", "huge", "r1"},
		"no size":          {c.ID, "海边的清晨", "", "r1"},
		"a bad canvas id":  {"a/b", "海边的清晨", "medium", "r1"},
		"a missing canvas": {NewID(), "海边的清晨", "medium", "r1"},
		"no request id":    {c.ID, "海边的清晨", "medium", ""},
		"a bad request":    {c.ID, "海边的清晨", "medium", "a/b"},
	} {
		if _, e := s.DraftNarration(in[0], in[1], in[2], in[3]); e == nil {
			t.Error(name, "was accepted")
		}
	}
	if llm.count() != 0 {
		t.Fatal("a refused request was sent to the model", llm.count())
	}
	// The longest idea is accepted.
	if _, e := s.DraftNarration(c.ID, strings.Repeat("字", draftIdeaMax), "medium", "r1"); e != nil {
		t.Fatal(e)
	}
}

func TestDraftNarrationFollowsTheLicenceAndTrialRulesOfTheSplit(t *testing.T) {
	s := testService(t)
	c, llm := draftCanvas(t, s, draftReply)
	// A trial only uses the main line, so a language model of the customer's own
	// does not count (the page says to add one).
	s.mu.Lock()
	s.lic.mode = "trial"
	s.mu.Unlock()
	if _, e := s.DraftNarration(c.ID, "海边的清晨", "medium", "r1"); e == nil || !strings.Contains(e.Error(), "系统 → 连接") {
		t.Fatal("a trial used a language model of its own:", e)
	}
	// An invalid licence refuses with the licence's own words.
	s.mu.Lock()
	s.lic.mode, s.lic.message = "invalid", invalidHostedFile
	s.mu.Unlock()
	if _, e := s.DraftNarration(c.ID, "海边的清晨", "medium", "r1"); e == nil || !strings.Contains(e.Error(), "customer.dat") {
		t.Fatal("an invalid licence was not refused:", e)
	}
	if llm.count() != 0 {
		t.Fatal("a refused request reached the model")
	}
	s.mu.Lock()
	s.lic.mode, s.lic.message = "", i18n.Message{}
	s.mu.Unlock()
	if _, e := s.DraftNarration(c.ID, "海边的清晨", "medium", "r1"); e != nil {
		t.Fatal(e)
	}
}

func TestDraftNarrationCanBeCanceledAndANameIsUsedOnce(t *testing.T) {
	s := testService(t)
	c, llm := draftCanvas(t, s, draftReply)
	llm.delay = 1500 * time.Millisecond
	type result struct {
		text string
		e    error
	}
	done := make(chan result, 1)
	go func() {
		text, e := s.DraftNarration(c.ID, "海边的清晨", "medium", "r-cancel")
		done <- result{text, e}
	}()
	waitFor(t, "the request to be running", func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.drafts["r-cancel"] != nil && llm.count() == 1
	})
	// The same name while it runs is refused.
	if _, e := s.DraftNarration(c.ID, "海边的清晨", "medium", "r-cancel"); e == nil || !strings.Contains(e.Error(), "正在写") {
		t.Fatal("two requests of one name:", e)
	}
	started := time.Now()
	s.CancelDraftNarration("r-cancel")
	select {
	case r := <-done:
		if r.text != "" || r.e == nil || !strings.Contains(r.e.Error(), "已取消") {
			t.Fatal("a canceled request answered:", r)
		}
		if time.Since(started) > time.Second {
			t.Fatal("the cancel did not stop the wait")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the request was not stopped")
	}
	if s.drafts["r-cancel"] != nil {
		t.Fatal("a canceled request is still held")
	}
	// Nothing was asked a second time, and the card's words were not touched.
	if llm.count() != 1 {
		t.Fatal("asked", llm.count(), "times")
	}
	// Canceling a name nobody uses is no error.
	s.CancelDraftNarration("nobody")
	s.CancelDraftNarration("")
	// A canceled name can be used again.
	llm.mu.Lock()
	llm.delay = 0
	llm.mu.Unlock()
	if got, e := s.DraftNarration(c.ID, "海边的清晨", "medium", "r-cancel"); e != nil || got != draftReply {
		t.Fatal(got, e)
	}
}

func TestDraftNarrationRunsSeveralRequestsAtOnce(t *testing.T) {
	s := testService(t)
	c, _ := draftCanvas(t, s, draftReply)
	var wg sync.WaitGroup
	errs := make(chan error, 4)
	for _, id := range []string{"a1", "a2", "a3", "a4"} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, e := s.DraftNarration(c.ID, "海边的清晨", "medium", id); e != nil {
				errs <- e
			}
		}()
	}
	wg.Wait()
	close(errs)
	for e := range errs {
		t.Fatal(e)
	}
}
