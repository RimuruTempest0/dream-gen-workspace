package core

// 文字稿 and 镜头 on the canvas (0.9.1). The customer writes or pastes a 文字稿;
// the AI 模型 only cuts it into 镜头 and writes a 画面说明 for each and one
// 人物与画风 for the whole script. The 旁白 of the shots is the script itself:
// this file makes sure, in code, that the AI changed no character of it.
//
// The request runs here, in the program, as a job that outlives the page: the
// result waits in the store (kind "canvas_split") until a page picks it up and
// puts the cards on the canvas in one undoable step (see docs/canvas/spec.md).

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"math"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const splitTimeout = 5 * time.Minute

// ---- the fingerprint of a script's text ---------------------------------------

// normalizeScript makes the line breaks of a pasted text the same everywhere.
func normalizeScript(text string) string {
	return strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n")
}

// ScriptFingerprint says which text the shots were cut from: the number of
// characters and an FNV-1a hash of the UTF-8 text, "12:9f8e7d6c". The page makes
// the same value (frontend/src/canvas/script.ts) to tell that the text changed.
func ScriptFingerprint(text string) string {
	text = normalizeScript(text)
	h := fnv.New32a()
	h.Write([]byte(text))
	return fmt.Sprintf("%d:%08x", utf8.RuneCountInString(text), h.Sum32())
}

var fingerprintForm = regexp.MustCompile(`^[0-9]{1,5}:[0-9a-f]{8}$`)

func validFingerprint(f string) bool { return f == "" || fingerprintForm.MatchString(f) }

// ---- how long a narration takes ------------------------------------------------

const (
	cjkPerSecond   = 4.5  // Chinese, Japanese and Korean characters
	wordsPerSecond = 2.5  // words of other scripts
	strongPause    = 0.5  // seconds: a sentence end or a line break
	weakPause      = 0.25 // seconds: a comma or a colon
)

func isCJK(r rune) bool {
	return unicode.Is(unicode.Han, r) || unicode.Is(unicode.Hiragana, r) || unicode.Is(unicode.Katakana, r) || unicode.Is(unicode.Hangul, r)
}

const (
	strongPunct = "。！？.!?；;…\n"
	weakPunct   = "，、,：:—–-"
)

// narrationSeconds is the time a narration takes to say aloud: about 4.5
// characters a second for Chinese (and Japanese, Korean), 2.5 words a second
// for other languages, and a pause for each piece of punctuation.
func narrationSeconds(text string) float64 {
	var cjk, words, strong, weak float64
	inWord := false
	runes := []rune(text)
	for i, r := range runes {
		switch {
		case inNumber(runes, i):
			// the point in 3.5 or the comma in 1,200 is no pause
		case isCJK(r):
			cjk++
			inWord = false
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			if !inWord {
				words++
			}
			inWord = true
		case (r == '\'' || r == '’') && inWord:
			// don't, it's: one word
		case strings.ContainsRune(strongPunct, r):
			strong++
			inWord = false
		case strings.ContainsRune(weakPunct, r):
			weak++
			inWord = false
		default:
			inWord = false
		}
	}
	return cjk/cjkPerSecond + words/wordsPerSecond + strong*strongPause + weak*weakPause
}

// inNumber is true for a point or comma between two digits.
func inNumber(runes []rune, i int) bool {
	return (runes[i] == '.' || runes[i] == ',') && i > 0 && i+1 < len(runes) && unicode.IsDigit(runes[i-1]) && unicode.IsDigit(runes[i+1])
}

// shotSeconds is the estimate kept on a shot: whole seconds between 3 and 15.
func shotSeconds(text string) int {
	return min(maxShotSeconds, max(minShotSeconds, int(math.Ceil(narrationSeconds(text)-1e-9))))
}

// ---- cutting a narration that is too long ----------------------------------------

// pieces cuts text after every character of marks (and the closing quotes and
// spaces that follow it), keeping every byte: the pieces joined are the text.
func pieces(text, marks string) []string {
	out := []string{}
	start := 0
	runes := []rune(text)
	bytePos := make([]int, len(runes)+1)
	pos := 0
	for i, r := range runes {
		bytePos[i] = pos
		pos += utf8.RuneLen(r)
	}
	bytePos[len(runes)] = pos
	for i := 0; i < len(runes); i++ {
		if !strings.ContainsRune(marks, runes[i]) || inNumber(runes, i) {
			continue
		}
		j := i + 1
		for j < len(runes) && (strings.ContainsRune(marks, runes[j]) || strings.ContainsRune("”’\"')）」』 \t", runes[j])) {
			j++
		}
		out = append(out, text[start:bytePos[j]])
		start, i = bytePos[j], j-1
	}
	if start < len(text) {
		out = append(out, text[start:])
	}
	return out
}

// packPieces joins neighbouring pieces while the result still fits in the limit.
func packPieces(parts []string) []string {
	out := []string{}
	cur := ""
	for _, p := range parts {
		if cur != "" && narrationSeconds(cur+p) > maxShotSeconds {
			out = append(out, cur)
			cur = ""
		}
		cur += p
	}
	if cur != "" {
		out = append(out, cur)
	}
	return out
}

// breakLong cuts a narration that takes longer than 15 seconds: at sentence
// ends, and a sentence that is still too long at commas. The parts joined are
// the narration (up to the white space around them); ok is false when some part
// cannot be cut any more.
func breakLong(text string) (parts []string, ok bool) {
	ok = true
	for _, sentence := range packPieces(pieces(text, strongPunct)) {
		if narrationSeconds(sentence) <= maxShotSeconds {
			parts = append(parts, sentence)
			continue
		}
		for _, clause := range packPieces(pieces(sentence, weakPunct)) {
			if narrationSeconds(clause) > maxShotSeconds {
				ok = false
			}
			parts = append(parts, clause)
		}
	}
	trimmed := parts[:0]
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" {
			trimmed = append(trimmed, p)
		}
	}
	return trimmed, ok
}

// ---- checking that the narrations are the script ------------------------------------

type splitProblemKind string

const (
	problemJSON     splitProblemKind = "json"
	problemEmpty    splitProblemKind = "empty"
	problemNotFound splitProblemKind = "notFound"
	problemGap      splitProblemKind = "gap"
	problemTail     splitProblemKind = "tail"
	problemVisual   splitProblemKind = "visual"
	problemTooMany  splitProblemKind = "tooMany"
	problemTooLong  splitProblemKind = "tooLong"
	problemCount    splitProblemKind = "count"
)

// splitProblem is what is wrong with a reply: it goes back to the AI 模型 as the
// reason to try again, and to the customer when the second reply is wrong too.
type splitProblem struct {
	Kind    splitProblemKind
	N       int    // shot number from 1 (for problemCount: the number of shots asked for)
	Got     int    // problemCount: the number of shots in the reply
	Excerpt string // the script text around the problem
}

func excerpt(text string, n int) string {
	text = strings.TrimSpace(text)
	if utf8.RuneCountInString(text) <= n {
		return text
	}
	return string([]rune(text)[:n]) + "…"
}

// invisible are the characters that show nothing: a byte order mark a text
// brings from a file, and the zero-width characters of a copy from a web page.
// They count as nothing in a gap between shots, and a narration may leave them out.
func invisible(r rune) bool {
	return r == '\uFEFF' || r == '\u200B' || r == '\u200C' || r == '\u200D' || r == '\u2060'
}

// blank is white space or an invisible character.
func blank(r rune) bool { return unicode.IsSpace(r) || invisible(r) }

const (
	// wsChars is the inside of a character class of white space (Go's \s is ASCII only).
	wsChars = `\s\p{Z}\x{85}\x0B`
	// invisChars are the characters of invisible.
	invisChars = `\x{FEFF}\x{200B}\x{200C}\x{200D}\x{2060}`
	invisibles = `[` + invisChars + `]*`
)

// narrationPattern matches a narration in the script the way the narration
// reads: the same characters in the same order, where any run of white space in
// the narration matches any run of white space in the script (so a line break
// the AI joined or kept inside a sentence does not matter), and invisible
// characters of the script are skipped. A space that is not in the script is
// not matched: the words are the customer's.
func narrationPattern(n string) *regexp.Regexp {
	var b strings.Builder
	first, inRun := true, false
	for _, r := range n {
		switch {
		case unicode.IsSpace(r):
			if !inRun {
				b.WriteString(invisibles + `[` + wsChars + `][` + wsChars + invisChars + `]*`)
			}
			inRun = true
		case invisible(r):
			// the narration's own invisible characters say nothing
		default:
			if !first && !inRun {
				b.WriteString(invisibles)
			}
			b.WriteString(regexp.QuoteMeta(string(r)))
			inRun = false
		}
		first = false
	}
	return regexp.MustCompile(b.String())
}

// matchNarrations finds the narrations in the script, one after the other. Only
// white space may lie between them (or before the first, after the last): a
// word the AI left out, added, changed or moved makes the match fail. White
// space inside a narration may differ from the script's (see narrationPattern).
// What is returned for each is the script's own text.
func matchNarrations(script string, narrations []string) ([]string, *splitProblem) {
	out := make([]string, 0, len(narrations))
	pos := 0
	for i, n := range narrations {
		n = strings.TrimFunc(n, blank)
		if n == "" {
			return nil, &splitProblem{Kind: problemEmpty, N: i + 1}
		}
		loc := narrationPattern(n).FindStringIndex(script[pos:])
		if loc == nil {
			return nil, &splitProblem{Kind: problemNotFound, N: i + 1, Excerpt: excerpt(script[pos:], 40)}
		}
		if gap := script[pos : pos+loc[0]]; strings.TrimFunc(gap, blank) != "" {
			return nil, &splitProblem{Kind: problemGap, N: i + 1, Excerpt: excerpt(gap, 40)}
		}
		out = append(out, script[pos+loc[0]:pos+loc[1]])
		pos += loc[1]
	}
	if tail := script[pos:]; strings.TrimFunc(tail, blank) != "" {
		return nil, &splitProblem{Kind: problemTail, N: len(narrations), Excerpt: excerpt(tail, 40)}
	}
	return out, nil
}

// ---- the request ------------------------------------------------------------------

// splitInstruction is the request to the AI 模型 (the script and the language
// line follow it).
const splitInstruction = `你是视频分镜助手。下面是顾客写好的一段文字稿，它就是这条视频的旁白。请把它切成若干个镜头，为整条视频写一份“人物与画风”，并为每个镜头写画面说明。

规则：
1. 切分：只在句子或意思的自然停顿处切开。把各镜头的 narration 按顺序连起来，必须与原文逐字相同：一个字、一个标点都不能改、不能增、不能删、不能调换顺序；不润色、不翻译、不纠正错字，也不要在 narration 里加引号或序号。
2. 每个镜头的旁白念出来不超过 15 秒（中文约每秒 4.5 个字，英文约每秒 2.5 个词，标点算停顿），也不要切得太碎：{PACE}镜头最多 30 个。
3. look（人物与画风）：这条视频所有镜头共用的说明，两到四句。写主要人物的长相、年龄、发型、穿着（没有人物就写主体和场景的特征），再写整体画风、色调和光线。要具体、可以画出来，不要写“好看”“高级”这类空话。
4. visual（画面说明）：这个镜头里看到什么、怎么动，一到两句。写清景别、主体、动作、环境和镜头运动；人物按 look 里写的样子出现，但每条 visual 都要能单独看懂，不写“同上”“如前”。不写字幕，不写画面里出现的任何文字、标题或水印；不要复述旁白的话。
5. 只输出一个 JSON 对象，不要解释，不要代码块：{"look":"…","shots":[{"narration":"…","visual":"…"}]}
`

// splitLanguageRule says which language look and visual are written in.
func splitLanguageRule(lang string) string {
	if zhPrompt(lang) {
		return "语言：look 和 visual 用中文写。narration 保持原文的语言和文字，不翻译。"
	}
	return "语言：look 和 visual 用英文（English）写。narration 保持原文的语言和文字，不翻译。"
}

// splitRequest is the whole request. count > 0 (the 镜头数 the customer asked
// for, 0.9.8) takes the place of what the pace says about how long a shot
// usually is: the rule is then the number of shots.
func splitRequest(lang, script string, pace ShotPace, count int) string {
	rule := paceBounds(pace).Rule
	if count > 0 {
		rule = fmt.Sprintf("正好切成 %d 个镜头，不能多也不能少。", count)
	}
	return strings.Replace(splitInstruction, "{PACE}", rule, 1) + splitLanguageRule(lang) + "\n\n文字稿：\n" + script
}

// ---- the 镜头节奏 (0.9.8) ---------------------------------------------------------

// ShotPace is a 镜头节奏: how long the shots of a split script usually run.
type ShotPace string

// The three 镜头节奏 a script can be split at. "" (a script nobody chose for) is
// the same as paceModerate.
const (
	paceCompact  ShotPace = "compact"  // 紧凑
	paceModerate ShotPace = "moderate" // 适中, the default
	paceRelaxed  ShotPace = "relaxed"  // 舒缓
)

// paceBound says what one 镜头节奏 asks for: the seconds one shot usually takes
// (the estimate and the rule given to the 语言模型 both come from these), and
// the sentence of the splitting rule.
type paceBound struct {
	Min, Max int
	Rule     string
}

func validPace(pace ShotPace) bool {
	return pace == "" || pace == paceCompact || pace == paceModerate || pace == paceRelaxed
}

// paceBounds is the bounds of a pace; an empty or unknown pace is 适中.
func paceBounds(pace ShotPace) paceBound {
	switch pace {
	case paceCompact:
		return paceBound{3, 6, "通常一句话、3 到 6 秒一个镜头。"}
	case paceRelaxed:
		return paceBound{8, 15, "通常两三句话、8 到 15 秒一个镜头。"}
	}
	return paceBound{5, 12, "通常一两句话、5 到 12 秒一个镜头。"}
}

// shotEstimate is the least and the most shots a script is likely to be cut
// into at a pace, from the time the whole text takes to say aloud (the same
// narrationSeconds the shots are measured with), held to the range the text can
// be cut into at all (shotRange, so between 1 and 30). ok is false for a text
// with nothing in it. The page makes the same numbers (estimateShots in
// frontend/src/canvas/script.ts); it calls no 语言模型.
func shotEstimate(text string, pace ShotPace) (lo, hi int, ok bool) {
	text = normalizeScript(text)
	rlo, rhi, ok := shotRange(text)
	if !ok {
		return 0, 0, false
	}
	b, total := paceBounds(pace), narrationSeconds(text)
	clamp := func(n int) int { return min(rhi, max(rlo, n)) }
	lo = clamp(int(math.Ceil(total/float64(b.Max) - 1e-9)))
	hi = clamp(int(math.Floor(total/float64(b.Min) + 1e-9)))
	return lo, max(lo, hi), true
}

// shotRange is the least and the most shots a script can be cut into (0.9.8),
// for the 镜头数 a customer may ask for. The least is how many parts the text
// falls into when it is cut only as much as the 15 seconds of a shot need (at
// sentence ends, and a sentence that is still too long at commas: breakLong).
// The most is how many pieces it has when it is cut at every sentence end and
// every comma, and never more than 30. ok is false for a text with nothing in
// it. The page makes the same numbers (shotRange in frontend/src/canvas/script.ts).
func shotRange(text string) (lo, hi int, ok bool) {
	text = normalizeScript(text)
	if strings.TrimFunc(text, blank) == "" {
		return 0, 0, false
	}
	parts, _ := breakLong(text)
	fine := 0
	for _, p := range pieces(text, strongPunct+weakPunct) {
		if strings.TrimFunc(p, blank) != "" {
			fine++
		}
	}
	lo = min(maxShotsPerScript, max(1, len(parts)))
	return lo, max(lo, min(maxShotsPerScript, fine)), true
}

// clampShotCount moves a 镜头数 that cannot be done to the nearest that can:
// moved is "low" when it was under the least, "high" when over the most, and ""
// when it stays. lo and hi are the range it was held to. 0 (not asked) stays 0.
func clampShotCount(text string, n int) (value int, moved string, lo, hi int) {
	if n <= 0 {
		return 0, "", 0, 0
	}
	lo, hi, ok := shotRange(text)
	if !ok {
		lo, hi = 1, maxShotsPerScript
	}
	switch {
	case n < lo:
		return lo, "low", lo, hi
	case n > hi:
		return hi, "high", lo, hi
	}
	return n, "", lo, hi
}

// splitRetryNote is added to the request when the first reply did not do.
func splitRetryNote(p splitProblem) string {
	why := ""
	switch p.Kind {
	case problemJSON:
		why = "你的回复不是要求的 JSON 对象。"
	case problemEmpty:
		why = fmt.Sprintf("第 %d 个镜头的 narration 是空的。", p.N)
	case problemNotFound:
		why = fmt.Sprintf("第 %d 个镜头的 narration 在原文里对不上（被改了字、标点或顺序）。原文这一处是：%s", p.N, p.Excerpt)
	case problemGap:
		why = fmt.Sprintf("第 %d 个镜头之前，原文的这一段没有出现在任何镜头里（被漏掉或改写了）：%s", p.N, p.Excerpt)
	case problemTail:
		why = fmt.Sprintf("原文末尾的这一段没有出现在任何镜头里：%s", p.Excerpt)
	case problemVisual:
		why = fmt.Sprintf("第 %d 个镜头的 visual 是空的。", p.N)
	case problemTooMany:
		why = "镜头超过了 30 个，请合并成不超过 30 个。"
	case problemCount:
		why = fmt.Sprintf("镜头个数不对：要求正好 %d 个镜头，你切成了 %d 个。", p.N, p.Got)
	case problemTooLong:
		why = fmt.Sprintf("第 %d 个镜头的 narration 念出来超过 15 秒，又没有句号或逗号可以切开：%s。请在句子的自然停顿处把它切成更短的镜头。", p.N, p.Excerpt)
	}
	return "\n\n你上一次的回复有问题：" + why + "\n请重新输出完整的 JSON：narration 逐字取自原文（连起来必须等于原文），其余要求不变。"
}

// SplitShot is one shot of a split script.
type SplitShot struct {
	Narration string `json:"narration"`
	Visual    string `json:"visual"`
	Seconds   int    `json:"seconds"`
	// Check marks a 画面说明 shared by the parts of a shot that was too long.
	Check bool `json:"check,omitempty"`
}

// SplitResult is a script cut into shots.
type SplitResult struct {
	Look  string      `json:"look"`
	Shots []SplitShot `json:"shots"`
}

func clipRunes(s string, n int) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

// parseSplit reads the AI 模型's reply and checks it against the script.
func parseSplit(reply, script string) (SplitResult, *splitProblem) {
	start, end := strings.Index(reply, "{"), strings.LastIndex(reply, "}")
	var v struct {
		Look  string `json:"look"`
		Shots []struct {
			Narration string `json:"narration"`
			Visual    string `json:"visual"`
		} `json:"shots"`
	}
	if start < 0 || end < start || json.Unmarshal([]byte(reply[start:end+1]), &v) != nil || len(v.Shots) == 0 {
		return SplitResult{}, &splitProblem{Kind: problemJSON}
	}
	if len(v.Shots) > maxShotsPerScript*2 {
		return SplitResult{}, &splitProblem{Kind: problemTooMany}
	}
	narrations := make([]string, len(v.Shots))
	for i, sh := range v.Shots {
		narrations[i] = sh.Narration
	}
	exact, problem := matchNarrations(script, narrations)
	if problem != nil {
		return SplitResult{}, problem
	}
	res := SplitResult{Look: clipRunes(v.Look, maxLookRunes)}
	for i, sh := range v.Shots {
		visual := clipRunes(sh.Visual, maxVisualRunes)
		if visual == "" {
			return SplitResult{}, &splitProblem{Kind: problemVisual, N: i + 1}
		}
		if narrationSeconds(exact[i]) <= maxShotSeconds {
			res.Shots = append(res.Shots, SplitShot{Narration: exact[i], Visual: visual, Seconds: shotSeconds(exact[i])})
			continue
		}
		// Too long for one clip: cut it ourselves, the parts share the 画面说明.
		parts, ok := breakLong(exact[i])
		if !ok {
			return SplitResult{}, &splitProblem{Kind: problemTooLong, N: i + 1, Excerpt: excerpt(exact[i], 40)}
		}
		for _, part := range parts {
			res.Shots = append(res.Shots, SplitShot{Narration: part, Visual: visual, Seconds: shotSeconds(part), Check: true})
		}
	}
	if len(res.Shots) > maxShotsPerScript {
		return SplitResult{}, &splitProblem{Kind: problemTooMany}
	}
	return res, nil
}

// problemText is the reason in the interface language, for the customer.
func (s *Service) problemText(p splitProblem) string {
	switch p.Kind {
	case problemJSON:
		return s.msg("canvas.split.problem.json")
	case problemEmpty:
		return s.msg("canvas.split.problem.empty", "n", p.N)
	case problemNotFound:
		return s.msg("canvas.split.problem.notFound", "n", p.N)
	case problemGap:
		return s.msg("canvas.split.problem.gap", "n", p.N)
	case problemVisual:
		return s.msg("canvas.split.problem.visual", "n", p.N)
	case problemTooLong:
		return s.msg("canvas.split.problem.tooLong", "n", p.N)
	case problemTail:
		return s.msg("canvas.split.problem.tail")
	case problemCount:
		return s.msg("canvas.split.problem.count", "want", p.N, "got", p.Got)
	}
	return s.msg("canvas.split.problem.tooMany", "max", maxShotsPerScript)
}

// splitScript sends the script to the AI 模型 and returns the shots. The first
// reply that does not match the script (or is not the JSON asked for) is sent
// back once with the reason; a second one fails and nothing is returned.
// With a count (the 镜头数 asked for) a reply whose words are right but whose
// number of shots is not is sent back once as well; if the number is still not
// the one asked for, that reply is taken (the page says what was asked for and
// what came out), and so is the first one when the second is wrong in words.
func (s *Service) splitScript(ctx context.Context, c Connection, key, lang, script string, pace ShotPace, count int) (SplitResult, error) {
	script = normalizeScript(script)
	request := splitRequest(lang, script, pace, count)
	note := ""
	var last splitProblem
	var spare *SplitResult
	for attempt := 0; attempt < 2; attempt++ {
		var result SplitResult
		var problem *splitProblem
		_, e := s.llmAsk(ctx, c, key, "split", s.msg("canvas.split.llmStage"), request+note, func(reply string) error {
			var p *splitProblem
			if result, p = parseSplit(reply, script); p != nil {
				problem = p
				return s.fail("canvas.split.badReply", "reason", s.problemText(*p))
			}
			if count > 0 && len(result.Shots) != count {
				problem = &splitProblem{Kind: problemCount, N: count, Got: len(result.Shots)}
				return s.fail("canvas.split.badReply", "reason", s.problemText(*problem))
			}
			return nil
		})
		if e == nil {
			return result, nil
		}
		if problem == nil {
			return SplitResult{}, e
		}
		if problem.Kind == problemCount {
			kept := result
			spare = &kept
		}
		last, note = *problem, splitRetryNote(*problem)
	}
	if spare != nil {
		return *spare, nil
	}
	return SplitResult{}, s.fail("canvas.split.failed", "reason", s.problemText(last))
}

// ---- the job ------------------------------------------------------------------------

// CanvasSplit is one request to cut a script into shots. It is kept in the
// store until the page that asked (or another page of the same canvas) has put
// the result on the canvas and dismissed it, so a result is never lost with the
// page. State is running, done or failed.
type CanvasSplit struct {
	ID         string `json:"id"`
	CanvasID   string `json:"canvasID"`
	CardID     string `json:"cardID"`
	State      string `json:"state"`
	StartedAt  string `json:"startedAt"`
	FinishedAt string `json:"finishedAt,omitempty"`
	// SplitAt is the fingerprint of the text that was split.
	SplitAt string `json:"splitAt"`
	// Wanted is the 镜头数 the script was asked to be split into (0 = none): after
	// the work is done the page compares it with the number of Shots.
	Wanted int `json:"wanted,omitempty"`
	// Pace is the 镜头节奏 it was cut at: the page puts it on the script card in the
	// same step as the shots (empty for a job from before 0.9.8: the card keeps its own).
	Pace  ShotPace    `json:"pace,omitempty"`
	Look  string      `json:"look,omitempty"`
	Shots []SplitShot `json:"shots,omitempty"`
	Error string      `json:"error,omitempty"`
}

// CanvasModels tells which kinds of model a canvas can work with now: the page
// shows "先添加一个…模型" for the kind that is missing. LLM follows the rule of
// StartSplit (a usable 语言模型; in a trial only the main line), Image and Video
// the lines a canvas would draw and make clips with.
type CanvasModels struct {
	LLM   bool `json:"llm"`
	Image bool `json:"image"`
	Video bool `json:"video"`
}

func (s *Service) CanvasModelsReady() CanvasModels {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, _, llm := s.usableLLMLocked(Task{})
	return CanvasModels{
		LLM:   llm,
		Image: s.imageLineLocked(Canvas{}).Ready,
		Video: s.videoLineLocked(Canvas{}).Ready,
	}
}

// StartSplit starts cutting the script text of card cardID on a canvas into
// shots, and returns at once. It is the first of the three confirmed steps: it
// costs a little AI 模型 money and draws no images. The text is what the page
// shows now (it may not be saved yet); the shots are cut from exactly that.
func (s *Service) StartSplit(canvasID, cardID, text string, pace ShotPace, count int) (CanvasSplit, error) {
	text = normalizeScript(text)
	if !validCanvasID(canvasID) || !validCanvasID(cardID) {
		return CanvasSplit{}, s.fail("canvas.card.id")
	}
	if !validPace(pace) {
		return CanvasSplit{}, s.fail("canvas.script.pace")
	}
	if count < 0 {
		return CanvasSplit{}, s.fail("canvas.script.shotCount")
	}
	switch n := utf8.RuneCountInString(strings.TrimSpace(text)); {
	case n < 1:
		return CanvasSplit{}, s.fail("canvas.script.empty")
	case utf8.RuneCountInString(text) > maxScriptRunes:
		return CanvasSplit{}, s.fail("canvas.script.long", "max", maxScriptRunes)
	}
	// A number the script cannot be cut into is moved to the nearest that it can
	// (the page has done the same and told the customer why).
	count, _, _, _ = clampShotCount(text, count)
	lang := s.Language()
	s.mu.Lock()
	defer s.mu.Unlock()
	// Same licence rule as the concept stage: an expired or invalid licence
	// blocks the AI 模型, and a trial only uses the main line. Without a usable
	// AI 模型 nothing is cut (there is no template to fall back to).
	if msg := s.licenseBlockMessageLocked(); msg != "" {
		return CanvasSplit{}, errors.New(msg)
	}
	c, key, ok := s.usableLLMLocked(Task{})
	if !ok {
		return CanvasSplit{}, s.fail("canvas.split.noLLM")
	}
	if _, e := s.loadCanvas(canvasID); e != nil {
		return CanvasSplit{}, e
	}
	jobs, e := List[CanvasSplit](s.store, "canvas_split")
	if e != nil {
		return CanvasSplit{}, e
	}
	for _, j := range jobs {
		if j.CanvasID != canvasID || j.CardID != cardID {
			continue
		}
		if j.State == "running" && s.splits[j.ID] {
			return CanvasSplit{}, s.fail("canvas.split.running")
		}
		// An earlier result nobody took is replaced by this one.
		if e = s.store.Delete("canvas_split", j.ID); e != nil {
			return CanvasSplit{}, e
		}
	}
	job := CanvasSplit{ID: NewID(), CanvasID: canvasID, CardID: cardID, State: "running", StartedAt: Now(), SplitAt: ScriptFingerprint(text), Wanted: count, Pace: pace}
	if e = s.store.Put("canvas_split", job.ID, job); e != nil {
		return CanvasSplit{}, e
	}
	if s.splits == nil {
		s.splits = map[string]bool{}
	}
	s.splits[job.ID] = true
	_ = s.store.appendLog("info", "image", "", s.msg("canvas.log.splitStarted"))
	s.workers.Add(1)
	go s.runSplit(job, c, key, lang, text, pace, count)
	return job, nil
}

func (s *Service) runSplit(job CanvasSplit, c Connection, key, lang, text string, pace ShotPace, count int) {
	defer s.workers.Done()
	ctx, cancel := context.WithTimeout(s.ctx, splitTimeout)
	result, e := s.splitScript(ctx, c, key, lang, text, pace, count)
	cancel()
	if s.ctx.Err() != nil {
		return // closing: the job is shown as interrupted when the program starts again
	}
	s.mu.Lock()
	var stored CanvasSplit
	if _, gone := s.loadCanvas(job.CanvasID); gone != nil {
		// The canvas was deleted meanwhile: nobody is waiting for the result.
		_ = s.store.Delete("canvas_split", job.ID)
	} else if s.store.Get("canvas_split", job.ID, &stored) == nil {
		stored.FinishedAt = Now()
		if e != nil {
			stored.State, stored.Error = "failed", s.redact(e.Error(), key)
			_ = s.store.appendLog("warn", "image", "", s.msg("canvas.log.splitFailed"))
		} else {
			stored.State, stored.Look, stored.Shots = "done", result.Look, result.Shots
			_ = s.store.appendLog("info", "image", "", s.msg("canvas.log.splitDone", "count", len(result.Shots)))
		}
		_ = s.store.Put("canvas_split", stored.ID, stored)
	}
	delete(s.splits, job.ID)
	s.mu.Unlock()
	if s.emit != nil {
		s.emit()
	}
}

// ListSplits lists the split jobs of a canvas that nobody has dismissed yet. A
// job that was running when the program last closed is shown as failed.
func (s *Service) ListSplits(canvasID string) ([]CanvasSplit, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	jobs, e := List[CanvasSplit](s.store, "canvas_split")
	if e != nil {
		return nil, e
	}
	out := []CanvasSplit{}
	for _, j := range jobs {
		if j.CanvasID != canvasID {
			continue
		}
		if j.State == "running" && !s.splits[j.ID] {
			j.State, j.FinishedAt, j.Error = "failed", Now(), s.msg("canvas.split.interrupted")
			_ = s.store.Put("canvas_split", j.ID, j)
		}
		out = append(out, j)
	}
	return out, nil
}

// DismissSplit forgets a split job once its result is on the canvas (and saved)
// or its failure has been shown. A running job stays.
func (s *Service) DismissSplit(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.splits[id] {
		return nil
	}
	return s.store.Delete("canvas_split", id)
}

// forgetSplitsLocked removes the split jobs of a canvas that is deleted.
func (s *Service) forgetSplitsLocked(canvasID string) {
	jobs, _ := List[CanvasSplit](s.store, "canvas_split")
	for _, j := range jobs {
		if j.CanvasID == canvasID && !s.splits[j.ID] {
			_ = s.store.Delete("canvas_split", j.ID)
		}
	}
}
