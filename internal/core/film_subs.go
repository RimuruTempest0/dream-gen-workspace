package core

// 字幕 of a 成片 (0.9.3): the 旁白 of every 镜头 is cut into short lines taken
// word for word from it, the lines are given times inside the speech of the
// clip, and the result is written twice: as an ASS file that ffmpeg lays over the
// picture, and as the .srt the customer can take away. Both are made from the
// same list, so their times and texts are the same.

import (
	"fmt"
	"math"
	"strings"
	"unicode"
)

// A line of 字幕 is at most this wide: 16 Chinese, Japanese or Korean characters
// (a letter or digit counts half), or 42 characters of any other writing (a wide
// character counts two).
const (
	captionWideLimit   = 16.0
	captionNarrowLimit = 42.0
	// captionMin is the least time a line stays on the screen.
	captionMin = 0.8
	// A clip without a speech that could be told from silence is spoken between
	// these: after captionLead and until captionTail before its end.
	captionLead = 0.2
	captionTail = 0.6
)

// Caption is one line of 字幕 on the timeline of the 成片, in milliseconds
// (always a multiple of ten: ASS has centiseconds, and the .srt has to agree).
type Caption struct {
	Start int
	End   int
	Text  string
}

// isWide says whether a character is as wide as a Chinese one.
func isWide(r rune) bool {
	switch {
	case unicode.Is(unicode.Han, r), unicode.Is(unicode.Hiragana, r), unicode.Is(unicode.Katakana, r), unicode.Is(unicode.Hangul, r):
		return true
	case r >= 0x3000 && r <= 0x303F, r >= 0xFF00 && r <= 0xFFEF, r >= 0x2E80 && r <= 0x2FFF:
		return true // CJK punctuation, full-width forms, radicals
	case r == '…' || r == '—' || r == '“' || r == '”' || r == '‘' || r == '’':
		return false
	}
	return false
}

// wideMode says whether a text is written in a wide script (more than half of
// its letters are Chinese, Japanese or Korean).
func wideMode(text string) bool {
	wide, letters := 0, 0
	for _, r := range text {
		if isWide(r) && unicode.IsLetter(r) {
			wide++
		}
		if unicode.IsLetter(r) {
			letters++
		}
	}
	return letters > 0 && wide*2 >= letters
}

// captionWidth is the width of a line in the unit of its limit.
func captionWidth(text string, wide bool) float64 {
	w := 0.0
	for _, r := range text {
		switch {
		case wide && isWide(r):
			w++
		case wide:
			w += 0.5
		case isWide(r):
			w += 2
		default:
			w++
		}
	}
	return w
}

func captionLimit(wide bool) float64 {
	if wide {
		return captionWideLimit
	}
	return captionNarrowLimit
}

const (
	sentenceEnds  = "。！？!?…\n"
	closingMarks  = "”’」』）)\"'》】"
	clauseMarks   = "，,、；;：:"
	trailingMarks = "。，,、；;：:.．"
)

// sentenceBreak says whether the sentence ends after the character at i.
func sentenceBreak(rs []rune, i int) bool {
	r := rs[i]
	if strings.ContainsRune(sentenceEnds, r) {
		// A group of ends (“?!”, “……”) and the quote after it stay together.
		return !(i+1 < len(rs) && (strings.ContainsRune(sentenceEnds[:len(sentenceEnds)-1], rs[i+1]) || strings.ContainsRune(closingMarks, rs[i+1])))
	}
	if strings.ContainsRune(closingMarks, r) && i > 0 {
		// A closing quote after an end finishes the sentence.
		j := i
		for j > 0 && strings.ContainsRune(closingMarks, rs[j]) {
			j--
		}
		if strings.ContainsRune(sentenceEnds, rs[j]) && !(i+1 < len(rs) && strings.ContainsRune(closingMarks, rs[i+1])) {
			return true
		}
	}
	if r == '.' || r == '．' {
		// An English full stop ends a sentence at the end or before a space; a
		// point inside a number or a name does not.
		return i+1 == len(rs) || unicode.IsSpace(rs[i+1]) || (strings.ContainsRune(closingMarks, rs[i+1]) && (i+2 >= len(rs) || unicode.IsSpace(rs[i+2])))
	}
	return false
}

// sentencesOf cuts a text after its sentence ends (and at every line break).
func sentencesOf(text string) []string {
	rs := []rune(strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n"))
	var out []string
	from := 0
	for i := range rs {
		if sentenceBreak(rs, i) {
			out = append(out, string(rs[from:i+1]))
			from = i + 1
		}
	}
	if from < len(rs) {
		out = append(out, string(rs[from:]))
	}
	return out
}

// cleanCaption trims a line: spaces and line breaks off both ends and the
// stop (full stop, comma, and the like) off the end; a question mark, an
// exclamation mark or an ellipsis stays.
func cleanCaption(s string) string {
	s = strings.TrimSpace(strings.ReplaceAll(s, "\n", " "))
	for {
		t := strings.TrimRightFunc(s, func(r rune) bool { return strings.ContainsRune(trailingMarks, r) || unicode.IsSpace(r) })
		// A single full stop is dropped, but not the dots of an ellipsis.
		if t == s {
			break
		}
		if strings.HasSuffix(s, "...") || strings.HasSuffix(s, "..") {
			break
		}
		s = t
	}
	return strings.TrimSpace(s)
}

// clausesOf cuts a sentence after its commas and the like.
func clausesOf(s string) []string {
	var out []string
	rs := []rune(s)
	from := 0
	for i, r := range rs {
		if strings.ContainsRune(clauseMarks, r) {
			// A comma inside a number ("1,000") is no clause end.
			if (r == ',' || r == ':') && i > 0 && i+1 < len(rs) && unicode.IsDigit(rs[i-1]) && unicode.IsDigit(rs[i+1]) {
				continue
			}
			out = append(out, string(rs[from:i+1]))
			from = i + 1
		}
	}
	if from < len(rs) {
		out = append(out, string(rs[from:]))
	}
	return out
}

// hardSplit cuts a text that has no mark to cut at: at spaces for a script that
// has them, and between any two characters when a word is too long as well.
func hardSplit(s string, limit float64, wide bool) []string {
	var out []string
	var cur []rune
	width := 0.0
	flush := func() {
		if t := strings.TrimSpace(string(cur)); t != "" {
			out = append(out, t)
		}
		cur, width = nil, 0
	}
	rs := []rune(s)
	for i := 0; i < len(rs); i++ {
		r := rs[i]
		w := captionWidth(string(r), wide)
		if width+w > limit && len(cur) > 0 {
			// Back up to the last space when there is one in this line.
			cut := -1
			for j := len(cur) - 1; j > 0; j-- {
				if unicode.IsSpace(cur[j]) {
					cut = j
					break
				}
			}
			if cut > 0 && !unicode.IsSpace(r) {
				rest := append([]rune(nil), cur[cut:]...)
				cur = cur[:cut]
				flush()
				cur = []rune(strings.TrimLeftFunc(string(rest), unicode.IsSpace))
				width = captionWidth(string(cur), wide)
			} else {
				flush()
			}
		}
		cur = append(cur, r)
		width += w
	}
	flush()
	return out
}

// captionsOf cuts a 旁白 into the lines of 字幕: sentence by sentence; a sentence
// that is too long is cut at its commas into lines packed as full as the limit
// lets them be, and what has no comma is cut at spaces or by length. The words
// are the narration's own; only the spaces and stops at the ends of a line go.
func captionsOf(narration string) []string {
	wide := wideMode(narration)
	limit := captionLimit(wide)
	var out []string
	for _, sentence := range sentencesOf(narration) {
		if strings.TrimSpace(sentence) == "" {
			continue
		}
		if cleaned := cleanCaption(sentence); captionWidth(cleaned, wide) <= limit {
			if cleaned != "" {
				out = append(out, cleaned)
			}
			continue
		}
		// Pack clauses into lines.
		var line string
		emit := func() {
			if c := cleanCaption(line); c != "" {
				out = append(out, c)
			}
			line = ""
		}
		for _, clause := range clausesOf(sentence) {
			if captionWidth(cleanCaption(clause), wide) > limit {
				emit()
				for _, piece := range hardSplit(strings.TrimSpace(clause), limit, wide) {
					if c := cleanCaption(piece); c != "" {
						out = append(out, c)
					}
				}
				continue
			}
			if line != "" && captionWidth(cleanCaption(line+clause), wide) > limit {
				emit()
			}
			line += clause
		}
		emit()
	}
	return out
}

// speechSpan is where the speech of a clip of the given length is: between the
// moments silencedetect found, or between the fixed lead and tail when it found
// nothing usable.
func speechSpan(info clipInfo, length float64) (from, to float64) {
	from, to = captionLead, length-captionTail
	if info.SpeechOn >= 0 {
		from = info.SpeechOn
	}
	if info.SpeechOff >= 0 {
		to = info.SpeechOff
	}
	if to > length {
		to = length
	}
	if to-from < 0.5 {
		from, to = captionLead, length-captionTail
	}
	if to-from < 0.3 {
		from, to = 0, length
	}
	return from, to
}

// shareTimes gives every line a time inside [from, to] in proportion to its
// number of characters; none is shorter than captionMin (when the span cannot
// hold that many, they share it equally). The lines follow each other.
func shareTimes(lines []string, from, to float64) []float64 {
	n := len(lines)
	if n == 0 {
		return nil
	}
	span := to - from
	if span <= 0 {
		span = 0.1
	}
	if float64(n)*captionMin >= span {
		out := make([]float64, n)
		for i := range out {
			out[i] = span / float64(n)
		}
		return out
	}
	weight := make([]float64, n)
	for i, l := range lines {
		weight[i] = math.Max(1, float64(len([]rune(strings.Join(strings.Fields(l), "")))))
	}
	fixed := make([]bool, n)
	out := make([]float64, n)
	for {
		free, spent := 0.0, 0.0
		for i := range lines {
			if fixed[i] {
				spent += captionMin
			} else {
				free += weight[i]
			}
		}
		again := false
		for i := range lines {
			if fixed[i] {
				out[i] = captionMin
				continue
			}
			out[i] = (span - spent) * weight[i] / free
			if out[i] < captionMin {
				fixed[i], again = true, true
			}
		}
		if !again {
			return out
		}
	}
}

// centi rounds seconds to a multiple of ten milliseconds.
func centi(seconds float64) int { return int(math.Round(seconds*100)) * 10 }

// captionsOfShot gives the lines of one shot their times on the timeline of the
// film; offset is where the shot's clip starts there, length its length. When
// fade is true, captions stay outside the 0.3 s fade-in and fade-out.
func captionsOfShot(narration string, info clipInfo, offset, length float64, fade bool) []Caption {
	lines := captionsOf(narration)
	if len(lines) == 0 {
		return nil
	}
	from, to := speechSpan(info, length)
	if fade {
		f := math.Min(fadeSeconds, length/3)
		if length-2*f >= 0.3 {
			if from < f {
				from = f
			}
			if to > length-f {
				to = length - f
			}
			if to-from < 0.3 {
				from, to = f, length-f
			}
		}
	}
	times := shareTimes(lines, from, to)
	out := make([]Caption, 0, len(lines))
	at := from
	end := centi(offset + length)
	for i, l := range lines {
		s, e := centi(offset+at), centi(offset+at+times[i])
		if e > end {
			e = end
		}
		if s >= e {
			// Rounding must never leave a line with no time.
			if e = s + 10; e > end {
				s, e = end-10, end
			}
		}
		out = append(out, Caption{Start: s, End: e, Text: l})
		at += times[i]
	}
	// Rounding made neighbours overlap by a hair: the later one starts when the earlier ends.
	for i := 1; i < len(out); i++ {
		if out[i].Start < out[i-1].End {
			out[i].Start = out[i-1].End
			if out[i].End <= out[i].Start {
				out[i].End = min(end, out[i].Start+10)
			}
		}
	}
	return out
}

// ---- the files ----------------------------------------------------------------------

func srtTime(ms int) string {
	return fmt.Sprintf("%02d:%02d:%02d,%03d", ms/3600000, ms/60000%60, ms/1000%60, ms%1000)
}

func assTime(ms int) string {
	return fmt.Sprintf("%d:%02d:%02d.%02d", ms/3600000, ms/60000%60, ms/1000%60, ms%1000/10)
}

// writeSRT is the .srt file: UTF-8 with BOM, numbered lines with their times.
func writeSRT(caps []Caption) string {
	var b strings.Builder
	b.WriteString("\xef\xbb\xbf")
	for i, c := range caps {
		fmt.Fprintf(&b, "%d\r\n%s --> %s\r\n%s\r\n\r\n", i+1, srtTime(c.Start), srtTime(c.End), c.Text)
	}
	return b.String()
}

// fontForText picks a Windows system font suited to the script of text; libass
// uses DirectWrite so any characters of another script fall back cleanly.
func fontForText(text string) string {
	kana, hangul, han := 0, 0, 0
	for _, r := range text {
		switch {
		case unicode.Is(unicode.Hiragana, r), unicode.Is(unicode.Katakana, r):
			kana++
		case unicode.Is(unicode.Hangul, r):
			hangul++
		case unicode.Is(unicode.Han, r):
			han++
		}
	}
	switch {
	case kana > 0:
		return "Yu Gothic"
	case hangul > 0 && hangul*2 >= han:
		return "Malgun Gothic"
	case han > 0:
		return "Microsoft YaHei"
	default:
		return "Segoe UI"
	}
}

// titleFontSize is the size of the 片头标题: 7% of the height, smaller when the
// title would be wider than 90% of the picture.
func titleFontSize(title string, width, height int) int {
	size := int(math.Round(float64(height) * titleSizeRatio))
	em := 0.0
	for _, r := range title {
		switch {
		case isWide(r):
			em++
		case unicode.IsSpace(r):
			em += 0.35
		default:
			em += 0.62
		}
	}
	if em > 0 {
		if fit := int(math.Floor(float64(width) * titleBox / em)); fit < size {
			size = fit
		}
	}
	return max(12, size)
}

// The look of the 字幕: white with a black outline, at the foot of the picture.
const (
	captionFont       = "Microsoft YaHei"
	captionSizeRatio  = 0.045
	captionFootRatio  = 0.08
	captionSideRatio  = 0.05
	captionOutlineDiv = 15.0
	// A Chinese character is about this much of the font size wide in libass;
	// a narrow one about 0.55 of that.
	captionGlyph = 0.8
)

// captionRows is how many rows a line of 字幕 takes on a picture of the given
// size (it is laid out by hand: libass breaks only at spaces).
func captionBreaks(text string, width, height int) string {
	size := math.Round(float64(height) * captionSizeRatio)
	room := float64(width) * (1 - 2*captionSideRatio)
	em := size * captionGlyph
	capacity := room / em
	total := 0.0
	for _, r := range text {
		total += glyphEm(r)
	}
	if total <= capacity {
		return text
	}
	rows := int(math.Ceil(total / capacity))
	return balanceRows([]rune(text), rows, total, capacity)
}

// glyphEm is the width of a character in units of a Chinese character.
func glyphEm(r rune) float64 {
	switch {
	case isWide(r):
		return 1
	case unicode.IsSpace(r):
		return 0.3
	case unicode.IsUpper(r):
		return 0.62
	case unicode.IsLetter(r) || unicode.IsDigit(r):
		return 0.55
	}
	return 0.35
}

// balanceRows breaks a line into rows of about equal width, at a space or between
// wide characters (not before a closing mark or after an opening one). A break
// right after a comma is preferred when it is near the middle and both rows fit.
func balanceRows(rs []rune, rows int, total, capacity float64) string {
	const closing = "。，、！？；：）」』”’》】,.!?;:)\"'…"
	const opening = "（「『“‘《【(\"'"
	ok := func(i int) bool { // may a row begin at rs[i]?
		if i <= 0 || i >= len(rs) {
			return false
		}
		prev, next := rs[i-1], rs[i]
		if unicode.IsSpace(prev) {
			return true
		}
		if unicode.IsSpace(next) || strings.ContainsRune(closing, next) || strings.ContainsRune(opening, prev) {
			return false
		}
		if unicode.Is(unicode.Hangul, prev) && unicode.Is(unicode.Hangul, next) {
			return false
		}
		return isWide(prev) || isWide(next)
	}
	var cuts []int
	acc := 0.0
	last := 0
	for j := 1; j < rows; j++ {
		target := total * float64(j) / float64(rows)
		acc = 0
		best, bestDist := -1, math.MaxFloat64
		for i := range rs {
			if i > last && ok(i) {
				d := math.Abs(acc - target)
				if rows == 2 && strings.ContainsRune(clauseMarks, rs[i-1]) && acc <= capacity && total-acc <= capacity && d <= 3 {
					d -= 2.5
				}
				if d < bestDist {
					best, bestDist = i, d
				}
			}
			acc += glyphEm(rs[i])
		}
		if best < 0 {
			// Nothing to cut at (a long word): cut where the width says.
			acc = 0
			for i := range rs {
				if acc >= target && i > last {
					best = i
					break
				}
				acc += glyphEm(rs[i])
			}
		}
		if best < 0 || best <= last {
			break
		}
		cuts = append(cuts, best)
		last = best
	}
	var b strings.Builder
	prev := 0
	for _, c := range cuts {
		b.WriteString(strings.TrimRight(string(rs[prev:c]), " "))
		b.WriteString(`\N`)
		prev = c
	}
	b.WriteString(strings.TrimLeft(string(rs[prev:]), " "))
	return b.String()
}

// assText makes a line safe inside an ASS dialogue: braces and backslashes
// would be read as commands.
func assText(s string) string {
	return strings.NewReplacer("{", "｛", "}", "｝", "\\", "＼", "\n", " ").Replace(s)
}

// writeASS is the ASS file that is laid over the picture of the given size:
// the 字幕 in Default style at the foot and, when title is non-empty, the 片头标题
// in Title style near the top with a 0.3 s fade in and out.
func writeASS(caps []Caption, title string, width, height int) string {
	size := int(math.Round(float64(height) * captionSizeRatio))
	outline := math.Max(2, math.Round(float64(size)/captionOutlineDiv))
	foot := int(math.Round(float64(height) * captionFootRatio))
	side := int(math.Round(float64(width) * captionSideRatio))
	capFont := captionFont
	if len(caps) > 0 {
		var joined strings.Builder
		for _, c := range caps {
			joined.WriteString(c.Text)
		}
		capFont = fontForText(joined.String())
	}
	var b strings.Builder
	b.WriteString("[Script Info]\r\nScriptType: v4.00+\r\n")
	fmt.Fprintf(&b, "PlayResX: %d\r\nPlayResY: %d\r\nWrapStyle: 2\r\nScaledBorderAndShadow: yes\r\n\r\n", width, height)
	b.WriteString("[V4+ Styles]\r\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\r\n")
	fmt.Fprintf(&b, "Style: Default,%s,%d,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,%g,0,2,%d,%d,%d,1\r\n", capFont, size, outline, side, side, foot)
	if title != "" {
		titleFont := fontForText(title)
		titleSize := titleFontSize(title, width, height)
		titleOutline := math.Max(2, math.Round(float64(titleSize)/14.0))
		titleTop := max(16, (height/3-titleSize)/2)
		fmt.Fprintf(&b, "Style: Title,%s,%d,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,%g,0,8,%d,%d,%d,1\r\n", titleFont, titleSize, titleOutline, side, side, titleTop)
	}
	b.WriteString("\r\n[Events]\r\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\r\n")
	if title != "" {
		fadeMs := int(math.Round(titleFade * 1000))
		end := assTime(int(math.Round(titleSeconds * 1000)))
		fmt.Fprintf(&b, "Dialogue: 1,0:00:00.00,%s,Title,,0,0,0,,{\\fad(%d,%d)}%s\r\n", end, fadeMs, fadeMs, assText(title))
	}
	for _, c := range caps {
		fmt.Fprintf(&b, "Dialogue: 0,%s,%s,Default,,0,0,0,,%s\r\n", assTime(c.Start), assTime(c.End), captionBreaks(assText(c.Text), width, height))
	}
	return b.String()
}
