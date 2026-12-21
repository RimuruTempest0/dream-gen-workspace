package core

// 帮我写旁白 (0.9.15): in the step 写旁白 of a 文字稿 card the customer says in a
// sentence what the video is about, and the 语言模型 writes a narration for it.
// This file is the whole of that request. Unlike the split it is not a job that
// outlives the page: the page asks, waits (it can cancel) and gets the text
// back, and nothing is stored here. The card is only changed when the customer
// presses 用这段旁白, and then it is the page that changes it.
//
// It follows the split (canvas_script.go) in everything a customer can feel:
// the same choice of 语言模型 and the same licence and trial rules, the same
// wording of errors, and logs that say only that a narration was drafted (never
// the idea, never the text). The key stays in Go.

import (
	"context"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	// draftIdeaMax is how many characters the idea may have (the page counts the same).
	draftIdeaMax = 200
	// draftTimeout is how long the request may take before it is given up.
	draftTimeout = 3 * time.Minute
	// draftOvershoot is how much longer than asked a narration may take to say before
	// it is cut at a sentence end: the model counts characters, and the pauses of
	// the punctuation (narrationSeconds) come on top.
	draftOvershoot = 1.3
)

// draftLengths are the three 长度 of a narration the customer can choose, as the
// seconds it takes to say aloud. "medium" is the default of the page.
var draftLengths = map[string]int{"short": 15, "medium": 30, "long": 60}

// draftCharacters is what the length asks for in the unit a language counts in:
// characters for Chinese, Japanese and Korean (cjkPerSecond a second) and words
// for the rest (wordsPerSecond), the same speeds the canvas estimates a shot with
// (narrationSeconds). words says which of the two it is.
func draftCharacters(seconds int, idea string) (n int, words bool) {
	switch narrationLanguage(idea) {
	case "zh", "Japanese", "Korean":
		return int(math.Round(float64(seconds) * cjkPerSecond)), false
	}
	return int(math.Round(float64(seconds) * wordsPerSecond)), true
}

// draftInstruction is the request to the 语言模型 (the length, the language line
// and the idea follow it).
const draftInstruction = `你是视频旁白撰稿助手。顾客只用一句话说了想做一条什么样的视频。请为这条视频写一段旁白，也就是视频里被念出来的话。

规则：
1. 只写旁白：整段话要能直接念出来，用自然、简单、口语化的完整句子，有开头、有展开、有结尾，用标点分句。
2. 不要标题，不要“旁白：”“解说：”这样的标签，不要说话人，不要镜头、画面或音乐的提示，不要括号里的说明，不要序号和项目符号，不要 Markdown，不要用引号把整段包起来，也不要复述这些要求。
3. 不要写顾客没有提到、又无法确定的具体事实（人名、地名、数字）；需要时用泛指。
4. 只输出旁白本身，不要解释，不要代码块。
`

// draftLengthRule is the line that says how long the narration is.
func draftLengthRule(seconds int, idea string) string {
	n, words := draftCharacters(seconds, idea)
	if words {
		return fmt.Sprintf("长度：念出来约 %d 秒，约 %d 个词（每秒约 %.1f 个词）；绝不超过 %d 个字符。", seconds, n, wordsPerSecond, maxScriptRunes)
	}
	return fmt.Sprintf("长度：念出来约 %d 秒，约 %d 个字（每秒约 %.1f 个字）；绝不超过 %d 个字符。", seconds, n, cjkPerSecond, maxScriptRunes)
}

// draftLanguageRule says the narration is written in the language of the idea.
func draftLanguageRule(idea string) string {
	rule := "语言：用顾客写这句想法所用的语言写旁白，不要翻译成别的语言。"
	switch lang := narrationLanguage(idea); lang {
	case "":
	case "zh":
		rule += "这句想法是中文。"
	default:
		rule += "这句想法是" + lang + "。"
	}
	return rule
}

// draftRequest is the whole request: the instruction, the length, the language
// and then the idea.
func draftRequest(idea string, seconds int) string {
	return draftInstruction + draftLengthRule(seconds, idea) + "\n" + draftLanguageRule(idea) + "\n\n视频的想法：\n" + idea
}

// ---- checking the answer ----------------------------------------------------------

type draftProblemKind string

const (
	draftEmpty  draftProblemKind = "empty"
	draftMarkup draftProblemKind = "markup"
	draftLong   draftProblemKind = "tooLong"
)

type draftProblem struct{ Kind draftProblemKind }

// markupPattern finds what a narration read aloud does not have: a heading, a
// list, a label ("旁白：", "Narrator:"), a direction for a scene or the music in
// brackets, a tag or a link, a line made of dashes, a code fence.
var markupPattern = regexp.MustCompile(`(?im)` +
	`^\s*(#{1,6}\s|>\s|[-*•·]\s|-{3,}\s*$|\d{1,2}[.)）、．]\s*[^\d\s])` +
	`|^\s*(旁白|解说|解說|配音|画面|镜头|場景|场景|标题|標題|ナレーション|내레이션|narrator|narration|voice-?over|scene|shot|title)\s*\d*\s*[:：]` +
	"|\\*\\*|__|```|\\]\\(|</?[a-z][^>]*>" +
	`|[\[【（(]\s*(画面|镜头|场景|音乐|配乐|bgm|music|scene|shot|sfx)[^\]】）)]*[\]】）)]`)

// echoPattern finds words of the instruction given back instead of a narration.
var echoPattern = regexp.MustCompile(`视频的想法：|只写旁白|你是视频旁白撰稿助手`)

// looksLikeMarkup is true for an answer that is not plain sentences to be read.
func looksLikeMarkup(text string) bool {
	return markupPattern.MatchString(text) || echoPattern.MatchString(text)
}

// tidyDraft makes the answer's line breaks and the white space around it plain
// (and takes off one pair of quotation marks that wraps the whole answer).
func tidyDraft(reply string) string {
	text := strings.TrimFunc(normalizeScript(reply), blank)
	for _, q := range [][2]string{{"“", "”"}, {"\"", "\""}, {"「", "」"}, {"『", "』"}} {
		if inner, ok := strings.CutPrefix(text, q[0]); ok {
			if inner, ok = strings.CutSuffix(inner, q[1]); ok && !strings.ContainsAny(inner, q[0]+q[1]) {
				text = strings.TrimFunc(inner, blank)
			}
			break
		}
	}
	lines := strings.Split(text, "\n")
	for i, l := range lines {
		lines[i] = strings.TrimRightFunc(l, blank)
	}
	text = strings.Join(lines, "\n")
	for strings.Contains(text, "\n\n\n") {
		text = strings.ReplaceAll(text, "\n\n\n", "\n\n")
	}
	return text
}

// trimDraft cuts a narration at a sentence end: it keeps whole sentences while
// fits says they do, and at least the first one. ok is false when even that
// sentence does not fit.
func trimDraft(text string, fits func(string) bool) (string, bool) {
	kept := ""
	for _, p := range pieces(text, strongPunct) {
		if kept != "" && !fits(kept+p) {
			break
		}
		kept += p
	}
	kept = strings.TrimFunc(kept, blank)
	return kept, kept != "" && fits(kept)
}

// finishDraft checks the answer and makes it the narration: plain sentences, not
// over the limit of a 文字稿 (cut at a sentence end if it is) and not much over
// the seconds asked for (also cut at a sentence end). A problem is returned for
// an answer that is nothing to read aloud.
func finishDraft(reply string, seconds int) (string, *draftProblem) {
	text := tidyDraft(reply)
	switch {
	case text == "":
		return "", &draftProblem{draftEmpty}
	case looksLikeMarkup(text):
		return "", &draftProblem{draftMarkup}
	}
	if utf8.RuneCountInString(text) > maxScriptRunes {
		var ok bool
		if text, ok = trimDraft(text, func(s string) bool { return utf8.RuneCountInString(s) <= maxScriptRunes }); !ok {
			return "", &draftProblem{draftLong}
		}
	}
	if limit := float64(seconds) * draftOvershoot; narrationSeconds(text) > limit {
		// A single sentence that is long stays: it is all there is to cut at.
		text, _ = trimDraft(text, func(s string) bool { return narrationSeconds(s) <= limit })
	}
	return text, nil
}

// draftRetryNote is added to the request when the first answer did not do.
func draftRetryNote(p draftProblem) string {
	why := ""
	switch p.Kind {
	case draftEmpty:
		why = "回复是空的。"
	case draftMarkup:
		why = "回复里有标题、标签、序号、括号里的提示或其他说明，不是可以直接念出来的话。"
	case draftLong:
		why = fmt.Sprintf("回复超过了 %d 个字符，又没有句号可以截短。", maxScriptRunes)
	}
	return "\n\n你上一次的回复有问题：" + why + "\n请重新写：只输出可以直接念出来的旁白，其余要求不变。"
}

// draftProblemText is the problem in the interface language, for the customer.
func (s *Service) draftProblemText(p draftProblem) string {
	switch p.Kind {
	case draftEmpty:
		return s.msg("canvas.draft.problem.empty")
	case draftLong:
		return s.msg("canvas.draft.problem.tooLong")
	}
	return s.msg("canvas.draft.problem.markup")
}

// draftScript asks the 语言模型 for the narration. An answer that is no
// narration (empty, with markup, too long to cut) is sent back once with the
// reason; a second one fails and nothing is returned.
func (s *Service) draftScript(ctx context.Context, c Connection, key, idea string, seconds int) (string, error) {
	request := draftRequest(idea, seconds)
	note := ""
	var last draftProblem
	for attempt := 0; attempt < 2; attempt++ {
		var text string
		var problem *draftProblem
		_, e := s.llmAsk(ctx, c, key, "draft", s.msg("canvas.draft.llmStage"), request+note, func(reply string) error {
			var p *draftProblem
			if text, p = finishDraft(reply, seconds); p != nil {
				problem = p
				return s.fail("canvas.draft.badReply", "reason", s.draftProblemText(*p))
			}
			return nil
		})
		if e == nil {
			return text, nil
		}
		if problem == nil {
			return "", e
		}
		last, note = *problem, draftRetryNote(*problem)
	}
	return "", s.fail("canvas.draft.failed", "reason", s.draftProblemText(last))
}

// ---- the call --------------------------------------------------------------------------

// DraftNarration has the 语言模型 write a narration for a video about idea, of
// the length "short", "medium" or "long", and returns it. Nothing is stored and
// the canvas is not changed: canvasID only has to be a canvas that exists, and
// the page puts the text on a card when the customer says so. It costs a little
// 语言模型 money and makes no picture or video. requestID names this request so
// CancelDraftNarration can stop it; a request is refused while another with the
// same name is running.
func (s *Service) DraftNarration(canvasID, idea, length, requestID string) (string, error) {
	idea = strings.TrimSpace(normalizeScript(idea))
	seconds, known := draftLengths[length]
	switch {
	case !validCanvasID(canvasID) || !validMediaID(requestID):
		return "", s.fail("canvas.draft.invalid")
	case !known:
		return "", s.fail("canvas.draft.length.invalid")
	case idea == "":
		return "", s.fail("canvas.draft.idea.empty")
	case utf8.RuneCountInString(idea) > draftIdeaMax:
		return "", s.fail("canvas.draft.idea.long", "max", draftIdeaMax)
	}
	s.mu.Lock()
	// Same licence rule as the split: an expired or invalid licence blocks the
	// 语言模型, and a trial only uses the main line.
	if msg := s.licenseBlockMessageLocked(); msg != "" {
		s.mu.Unlock()
		return "", errors.New(msg)
	}
	c, key, ok := s.usableLLMLocked(Task{})
	if !ok {
		s.mu.Unlock()
		return "", s.fail("canvas.draft.noLLM")
	}
	if _, e := s.loadCanvas(canvasID); e != nil {
		s.mu.Unlock()
		return "", e
	}
	if _, busy := s.drafts[requestID]; busy {
		s.mu.Unlock()
		return "", s.fail("canvas.draft.running")
	}
	ctx, cancel := context.WithTimeout(s.ctx, draftTimeout)
	if s.drafts == nil {
		s.drafts = map[string]context.CancelFunc{}
	}
	s.drafts[requestID] = cancel
	s.mu.Unlock()
	defer func() {
		cancel()
		s.mu.Lock()
		delete(s.drafts, requestID)
		s.mu.Unlock()
	}()

	text, e := s.draftScript(ctx, c, key, idea, seconds)
	s.mu.Lock()
	defer s.mu.Unlock()
	if e == nil {
		// The idea and the text are not logged.
		_ = s.store.appendLog("info", "image", "", s.msg("canvas.draft.log.done", "count", utf8.RuneCountInString(text)))
		return text, nil
	}
	switch {
	case s.ctx.Err() != nil:
		// The program is closing: nobody is waiting for the answer.
	case errors.Is(ctx.Err(), context.Canceled):
		return "", s.fail("canvas.draft.canceled")
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		e = s.fail("canvas.draft.timeout")
	}
	_ = s.store.appendLog("warn", "image", "", s.msg("canvas.draft.log.failed"))
	return "", errors.New(s.redact(e.Error(), key))
}

// CancelDraftNarration stops the request of that name, if it is still running.
// The customer is not charged for what the 语言模型 had not yet answered.
func (s *Service) CancelDraftNarration(requestID string) {
	s.mu.Lock()
	cancel := s.drafts[requestID]
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}
