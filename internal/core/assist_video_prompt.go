package core

// The check of the form of a 视频卡片's prompt (0.9.22). A card's prompt is sent
// to the video model as written, and the models of the H3 family were trained on
// prompts of a fixed form, which assist_skills/video-h3.md teaches the
// 协作助手: form A for a card without pictures, form B for a card with pictures
// linked in. The clip prompts of 镜头 are another matter, checked by
// clip_rewrite.go. Nothing of a prompt is kept or logged here.

import (
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// The fields of form A, and the two names that the check needs apart from the
// lists. The sections of form B are clipSections.
const (
	cardMainFieldA = "integrated_multimodal_description"
	cardMainFieldB = "detailed_description"
	cardSoundField = "overall_soundscape"
	cardMusicField = "non_diegetic_music"
)

var cardFieldsA = []string{cardMainFieldA, cardSoundField, cardMusicField}

const (
	// The fewest words the main field of each form has.
	minCardMainWordsA = 40
	minCardMainWordsB = 100
)

var (
	cardHeadingPattern  = regexp.MustCompile(`^\s*#{1,6}(\s|$)`)
	cardShotPattern     = regexp.MustCompile(`\[Shot (\d+)\]`)
	cardShotTimePattern = regexp.MustCompile(`^ At (\d{2}):([0-5]\d)\.(\d{3}),`)
	// cardCameraPattern finds a sentence of a shot that is about the camera:
	// "The camera " at the start of the shot's text, after the end of a
	// sentence or on a new line. cardSentenceEnd is where such a sentence ends.
	cardCameraPattern = regexp.MustCompile(`(?:^|[.!?] |\n)\s*(The camera )`)
	cardSentenceEnd   = regexp.MustCompile(`[.!?](?:\s|$)|\n`)
	// cardFirstShotTimed finds a time at the start of a shot: MM:SS or
	// MM:SS.mmm, perhaps after "At", perhaps in a bracket. An aspect ratio
	// (16:9, 2.35:1) is none.
	cardFirstShotTimed  = regexp.MustCompile(`^[\s,]*(?:(?i:at)\s+)?[(\[]?\s*(?:(?i:at)\s+)?\d{2}:[0-5]\d(?:\.\d{3})?(?:[\s,)\]\-–—]|$)`)
	cardMentionPattern  = regexp.MustCompile(`@\d+`)
	cardSpeechTag       = regexp.MustCompile(`^\s*\[[A-Za-z][^\]\n]*\]`)
	cardMediaLabel      = regexp.MustCompile(`<(?:Video|Audio) \d+>`)
	cardTaskPattern     = regexp.MustCompile(`^\[(reference generation|keyframe completion)(?: \+ (reference generation|keyframe completion))?\]`)
	cardSpeakerPattern  = regexp.MustCompile(`\(S\d+\)`)
	cardRetentionMarker = regexp.MustCompile(`\b(fully_preserved|partially_preserved|attribute_transfer|weak_reference)\b`)
)

// cardPrompt is a prompt cut into its fields.
type cardPrompt struct {
	// form is "A" or "B", by the number of pictures; names are its fields.
	form     string
	names    []string
	main     string
	pictures int
	seconds  int
	// body is the text of each field, trimmed.
	body map[string]string
}

// checkCardVideoPrompt returns "" for a prompt that has the form video-h3.md
// teaches for a card with this many pictures linked in and this many seconds,
// else one sentence in English, written for the model, about the first thing that
// is wrong.
func checkCardVideoPrompt(prompt string, pictures, seconds int) string {
	p := cardPrompt{form: "A", names: cardFieldsA, main: cardMainFieldA, pictures: max(pictures, 0), seconds: seconds}
	if p.pictures > 0 {
		p.form, p.names, p.main = "B", clipSections, cardMainFieldB
	}
	if p.seconds <= 0 {
		p.seconds = cardClipSeconds
	}
	text := strings.ReplaceAll(prompt, "\r\n", "\n")
	if problem := p.split(text); problem != "" {
		return problem
	}
	checks := []func() string{p.empty, p.shots, p.camera, p.mentions, p.speech, p.language, func() string { return p.length(text) }}
	if p.form == "A" {
		checks = append(checks, p.noLabels)
	} else {
		checks = append(checks, p.labels, p.placed, p.task, p.retention)
	}
	for _, check := range checks {
		if problem := check(); problem != "" {
			return problem
		}
	}
	return ""
}

// split cuts text into the fields of the form (rules 1 and 2: nothing around the
// fields, each field name once, at the start of a line, in order).
func (p *cardPrompt) split(text string) string {
	start := "write the " + p.fieldList() + ", each on a line that starts with its name and a colon"
	if strings.TrimSpace(text) == "" {
		return "The prompt is empty: " + start + "."
	}
	if strings.Contains(text, "```") || strings.Contains(text, "~~~") {
		return "The prompt holds a code fence: remove the fence lines and " + start + "."
	}
	lines := strings.Split(text, "\n")
	for i, line := range lines {
		if cardHeadingPattern.MatchString(line) {
			return fmt.Sprintf("Line %d is a Markdown heading (%s): write no headings, only the fields, each on a line that starts with its name and a colon.", i+1, cardSnippet(line))
		}
	}
	// The field names of either form, so that a prompt in the other one is told so.
	all := append([]string{cardMainFieldA}, clipSections...)
	var found []string
	var at []int
	for i, line := range lines {
		for _, name := range all {
			if strings.HasPrefix(line, name+":") {
				found, at = append(found, name), append(at, i)
				break
			}
		}
	}
	if len(found) == 0 {
		return "The prompt has none of the field names of form " + p.form + ": " + start + "."
	}
	if before := strings.TrimSpace(strings.Join(lines[:at[0]], "\n")); before != "" {
		return fmt.Sprintf("There is text before the first field name (%s): the prompt must start with `%s:`.", cardSnippet(before), p.names[0])
	}
	body := map[string]string{}
	for k, name := range found {
		end := len(lines)
		if k+1 < len(found) {
			end = at[k+1]
		}
		rest := append([]string{strings.TrimPrefix(lines[at[k]], name+":")}, lines[at[k]+1:end]...)
		body[name] = strings.TrimSpace(strings.Join(rest, "\n"))
	}
	if found[len(found)-1] == cardMusicField {
		if after := textAfterMusic(body[cardMusicField]); after != "" {
			return fmt.Sprintf("There is text after the text of `%s` (%s): remove it, nothing may follow the last field.", cardMusicField, cardSnippet(after))
		}
	}
	if problem := p.fields(found); problem != "" {
		return problem
	}
	p.body = body
	return ""
}

// textAfterMusic is what follows the text of the last field: its text is one
// line (one to three sentences, or N/A), after the name or under it. A second
// line would go to the video model with the prompt.
func textAfterMusic(body string) string {
	_, after, _ := strings.Cut(body, "\n")
	return strings.TrimSpace(after)
}

// fields checks the field names found against those of the form.
func (p *cardPrompt) fields(found []string) string {
	hasA := slices.Contains(found, cardMainFieldA)
	hasB := slices.ContainsFunc(found, func(name string) bool { return slices.Contains(clipSections[:4], name) })
	switch {
	case p.form == "A" && hasB && !hasA:
		return "No picture is linked into this card, so the prompt needs the three fields of form A; this one is form B, which is for a card with pictures linked in. If pictures are meant to be linked, link them now and keep this prompt."
	case p.form == "B" && hasA && !hasB:
		linked := "1 picture is"
		if p.pictures > 1 {
			linked = fmt.Sprintf("%d pictures are", p.pictures)
		}
		return linked + " linked into this card, so the prompt needs the six sections of form B; this one is form A, which is for a card without pictures. If the shot does not need them, unlink them and keep this prompt."
	}
	for _, name := range found {
		if !slices.Contains(p.names, name) {
			return fmt.Sprintf("`%s` is not a field of form %s: remove it and write only the %s, in that order.", name, p.form, p.fieldList())
		}
	}
	times := map[string]int{}
	for _, name := range found {
		times[name]++
	}
	for _, name := range p.names {
		switch n := times[name]; {
		case n == 0:
			return fmt.Sprintf("The field `%s` is missing: start a line with `%s:`, with nothing before it on that line.", name, name)
		case n > 1:
			return fmt.Sprintf("The field `%s` appears %d times: write it exactly once.", name, n)
		}
	}
	if !slices.Equal(found, p.names) {
		return fmt.Sprintf("The fields are out of order: write them as %s.", strings.Join(p.names, ", "))
	}
	return ""
}

func (p *cardPrompt) fieldList() string {
	count := "three fields of form A "
	if p.form == "B" {
		count = "six sections of form B "
	}
	return count + "(" + strings.Join(p.names, ", ") + ")"
}

// empty is rule 3: every field has text; N/A is text only for the two sound ones.
func (p *cardPrompt) empty() string {
	for _, name := range p.names {
		switch body := p.body[name]; {
		case body == "":
			return fmt.Sprintf("`%s` has no text: write it after the colon.", name)
		case (body == "N/A" || body == "N/A.") && name != cardSoundField && name != cardMusicField:
			return fmt.Sprintf("`%s` needs real text: N/A is allowed only in %s and %s.", name, cardSoundField, cardMusicField)
		}
	}
	return ""
}

// shots is rule 4.
func (p *cardPrompt) shots() string {
	body := p.body[p.main]
	marks := cardShotPattern.FindAllStringSubmatchIndex(body, -1)
	if len(marks) == 0 {
		return fmt.Sprintf("`%s` has no [Shot 1]: write the shot after the marker [Shot 1].", p.main)
	}
	previous := 0.0
	for i, m := range marks {
		if n, _ := strconv.Atoi(body[m[2]:m[3]]); n != i+1 {
			return fmt.Sprintf("`%s` has %s where [Shot %d] is expected: number the shots 1, 2, 3 in order and write each marker once.", p.main, body[m[0]:m[1]], i+1)
		}
		after := body[m[1]:]
		if i == 0 {
			if cardFirstShotTimed.MatchString(after) {
				return fmt.Sprintf("[Shot 1] in `%s` has a time: the first shot has none, so remove it.", p.main)
			}
			continue
		}
		t := cardShotTimePattern.FindStringSubmatch(after)
		if t == nil {
			return fmt.Sprintf("[Shot %d] in `%s` must be followed by ` At MM:SS.mmm,`, as in `[Shot 2] At 00:03.000, the camera cuts to ...`.", i+1, p.main)
		}
		minutes, _ := strconv.Atoi(t[1])
		secs, _ := strconv.Atoi(t[2])
		millis, _ := strconv.Atoi(t[3])
		when := float64(minutes*60+secs) + float64(millis)/1000
		stamp := t[1] + ":" + t[2] + "." + t[3]
		switch {
		case when >= float64(p.seconds):
			return fmt.Sprintf("[Shot %d] in `%s` starts at %s, but the clip is %d seconds long: give it a time inside the clip.", i+1, p.main, stamp, p.seconds)
		case when <= previous:
			return fmt.Sprintf("[Shot %d] in `%s` starts at %s, which is not later than the shot before it: the times must grow.", i+1, p.main, stamp)
		}
		previous = when
	}
	switch before := strings.TrimSpace(body[:marks[0][0]]); {
	case p.form == "A" && before != "":
		return fmt.Sprintf("`%s` must start with [Shot 1]: move the text before it (%s) into the shot.", p.main, cardSnippet(before))
	case p.form == "B" && before == "":
		return fmt.Sprintf("`%s` needs one or two sentences on the visual style before [Shot 1].", p.main)
	}
	return ""
}

// camera: a shot has one camera sentence at most, one move or a static shot.
// It comes after shots, which has seen to the markers. Spoken words and words
// on screen are not looked at.
func (p *cardPrompt) camera() string {
	body := p.body[p.main]
	marks := cardShotPattern.FindAllStringIndex(body, -1)
	for i, m := range marks {
		end := len(body)
		if i+1 < len(marks) {
			end = marks[i+1][0]
		}
		// What is left out leaves a mark that ends no sentence, so what follows
		// it is judged as it was.
		const leftOut = "…"
		lines := strings.Split(voicePattern.ReplaceAllString(body[m[1]:end], leftOut), "\n")
		for k := range lines {
			lines[k], _ = cardOutsideQuotes(lines[k], leftOut)
		}
		shot := strings.Join(lines, "\n")
		found := cardCameraPattern.FindAllStringSubmatchIndex(shot, -1)
		if len(found) < 2 {
			continue
		}
		var first [2]string
		for k := range first {
			sentence := shot[found[k][2]:]
			if stop := cardSentenceEnd.FindStringIndex(sentence); stop != nil {
				sentence = sentence[:stop[0]+1]
			}
			first[k] = cardSnippet(sentence)
		}
		return fmt.Sprintf("[Shot %d] in `%s` gives the camera %d instructions (%s; %s): write one camera sentence per shot, one move or a static shot.", i+1, p.main, len(found), first[0], first[1])
	}
	return ""
}

// mentions is rule 5: @1 belongs to the prompts of pictures.
func (p *cardPrompt) mentions() string {
	use := "describe what you mean in words"
	if p.form == "B" {
		use = "name the picture by its label, <Picture N> or <Subject N>"
	}
	for _, name := range p.names {
		if found := cardMentionPattern.FindString(p.body[name]); found != "" {
			return fmt.Sprintf("`%s` writes %s, which this video model does not know: %s.", name, found, use)
		}
	}
	return ""
}

// speech is the first half of rule 6: every <d> is closed and begins with the
// language of its words.
func (p *cardPrompt) speech() string {
	for _, name := range p.names {
		rest := p.body[name]
		for {
			open, end := strings.Index(rest, "<d>"), strings.Index(rest, "</d>")
			if open < 0 && end < 0 {
				break
			}
			if end >= 0 && (open < 0 || end < open) {
				return fmt.Sprintf("`%s` has a </d> with no <d> before it: put <d> and the language tag before the spoken words.", name)
			}
			words := rest[open+len("<d>"):]
			end = strings.Index(words, "</d>")
			if next := strings.Index(words, "<d>"); end < 0 || (next >= 0 && next < end) {
				return fmt.Sprintf("A <d> in `%s` is not closed (%s): end the spoken words with </d>.", name, cardSnippet(rest[open:]))
			}
			if !cardSpeechTag.MatchString(words[:end]) {
				return fmt.Sprintf("A <d> in `%s` has no language tag (%s): start the words with one, such as <d>[English] or <d>[Chinese].", name, cardSnippet(words[:end]))
			}
			rest = words[end+len("</d>"):]
		}
	}
	return ""
}

// language is the second half of rule 6: English, except for what is spoken and
// what is written on screen.
func (p *cardPrompt) language() string {
	for _, name := range p.names {
		for _, line := range strings.Split(voicePattern.ReplaceAllString(p.body[name], " "), "\n") {
			outside, lone := cardOutsideQuotes(line, " ")
			switch found := foreignScript(outside); {
			case found == "":
			case lone:
				return fmt.Sprintf("`%s` has a line where a straight double quote is opened and not closed, so %s there counts as outside the quotes: close that quote or remove it, and write an inch mark as the word inch.", name, cardSnippet(found))
			default:
				return fmt.Sprintf("`%s` has Chinese, Japanese or Korean text outside <d>...</d> and double quotes (%s): write it in English; only spoken words go inside <d> and only words seen on screen inside straight double quotes.", name, cardSnippet(found))
			}
		}
	}
	return ""
}

// cardOutsideQuotes is a line without what stands in straight double quotes,
// each quoted piece and its quotes replaced by mark. A quote directly after a
// digit opens none: it is an inch mark (6"). lone says that a quote which opens
// has no partner.
func cardOutsideQuotes(line, mark string) (outside string, lone bool) {
	var out strings.Builder
	// kept bytes of line are dealt with; open is where a quote is open, or -1.
	kept, open := 0, -1
	var before rune
	for i, r := range line {
		if r == '"' {
			switch {
			case open >= 0:
				out.WriteString(line[kept:open])
				out.WriteString(mark)
				kept, open = i+1, -1
			case !unicode.IsDigit(before):
				open = i
			}
		}
		before = r
	}
	out.WriteString(line[kept:])
	return out.String(), open >= 0
}

// length is rule 7.
func (p *cardPrompt) length(text string) string {
	least := minCardMainWordsA
	if p.form == "B" {
		least = minCardMainWordsB
	}
	if words := len(strings.Fields(p.body[p.main])); words < least {
		return fmt.Sprintf("`%s` has only %d words and needs at least %d: describe the composition, the subjects, the action as beats, the camera, the light and the sounds.", p.main, words, least)
	}
	if n := utf8.RuneCountInString(strings.TrimSpace(text)); n > maxVideoPromptRunes {
		return fmt.Sprintf("The prompt has %d characters and may have at most %d: shorten it, starting with `%s`.", n, maxVideoPromptRunes, p.main)
	}
	return ""
}

// noLabels: a card without pictures has nothing a label could name.
func (p *cardPrompt) noLabels() string {
	for _, name := range p.names {
		found := labelPattern.FindString(p.body[name])
		if found == "" {
			found = cardMediaLabel.FindString(p.body[name])
		}
		if found != "" {
			return fmt.Sprintf("`%s` uses %s, but no picture is linked into this card: describe what is there in words instead.", name, found)
		}
	}
	return ""
}

// labels checks the <Picture N> and <Subject N> of form B.
func (p *cardPrompt) labels() string {
	definitions := p.body[clipSections[0]]
	own := ownLabels(definitions)
	linked := "1 picture is linked into this card, so use only <Picture 1>"
	if p.pictures > 1 {
		linked = fmt.Sprintf("%d pictures are linked into this card, so use only <Picture 1> to <Picture %d>", p.pictures, p.pictures)
	}
	for _, name := range p.names {
		for _, label := range labelPattern.FindAllString(p.body[name], -1) {
			digits, isPicture := strings.CutPrefix(strings.TrimSuffix(label, ">"), "<Picture ")
			if !isPicture {
				continue
			}
			if n, _ := strconv.Atoi(digits); n < 1 || n > p.pictures {
				return fmt.Sprintf("`%s` uses %s, but %s.", name, label, linked)
			}
		}
	}
	for n := 1; n <= p.pictures; n++ {
		if label := fmt.Sprintf("<Picture %d>", n); !pictureHasJob(definitions, label) {
			return fmt.Sprintf("%s is linked into this card but has no job in `%s`: give it a line of its own that starts with %s, or name it in a subject's line, or unlink the picture.", label, clipSections[0], label)
		}
	}
	for _, name := range p.names {
		for _, label := range labelPattern.FindAllString(p.body[name], -1) {
			if strings.HasPrefix(label, "<Subject ") && !slices.Contains(own, label) {
				return fmt.Sprintf("`%s` uses %s, but `%s` has no line that starts with %s: add that line.", name, label, clipSections[0], label)
			}
		}
	}
	for _, line := range strings.Split(definitions, "\n") {
		if subject := subjectOfLine(line); subject != "" && !strings.Contains(line, "<Picture ") {
			return fmt.Sprintf("The `%s` line of %s names no linked picture: name the picture it comes from, such as <Picture 1>, in that line, or drop the label and describe it in plain words inside the shot.", clipSections[0], subject)
		}
	}
	for _, name := range p.names {
		if found := cardMediaLabel.FindString(p.body[name]); found != "" {
			return fmt.Sprintf("`%s` uses %s, but only pictures can be linked into this card: use only <Picture N> and <Subject N>.", name, found)
		}
	}
	return ""
}

// placed: what has a line of its own in the definitions has a place in the shot.
func (p *cardPrompt) placed() string {
	for _, label := range ownLabels(p.body[clipSections[0]]) {
		if !strings.Contains(p.body[p.main], label) {
			return fmt.Sprintf("%s is defined in `%s` but never appears in `%s`: name it at the place where it is seen (for a first frame write \"The shot begins from %s\"), or remove its lines, and unlink the picture if nothing else uses it.", label, clipSections[0], p.main, label)
		}
	}
	return ""
}

// subjectOfLine is the <Subject N> a definition line starts with, or "".
func subjectOfLine(line string) string {
	line = strings.TrimSpace(line)
	if m := labelPattern.FindStringIndex(line); m != nil && m[0] == 0 && strings.HasPrefix(line, "<Subject ") {
		return line[:m[1]]
	}
	return ""
}

// pictureHasJob reports whether a picture has a line of its own in the
// definitions or is named in a subject's line. A loose sentence about it is
// neither.
func pictureHasJob(definitions, picture string) bool {
	for _, line := range strings.Split(definitions, "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), picture) || (subjectOfLine(line) != "" && strings.Contains(line, picture)) {
			return true
		}
	}
	return false
}

// ownLabels are the labels that have a line of their own: one that starts with it.
func ownLabels(definitions string) []string {
	var out []string
	for _, line := range strings.Split(definitions, "\n") {
		line = strings.TrimSpace(line)
		if m := labelPattern.FindStringIndex(line); m != nil && m[0] == 0 && !slices.Contains(out, line[:m[1]]) {
			out = append(out, line[:m[1]])
		}
	}
	return out
}

// task: summary says in square brackets what the pictures are used for.
func (p *cardPrompt) task() string {
	if m := cardTaskPattern.FindStringSubmatch(p.body[clipSections[1]]); m == nil || m[1] == m[2] {
		return fmt.Sprintf("`%s` must start with the task in square brackets: [reference generation], [keyframe completion] or [keyframe completion + reference generation].", clipSections[1])
	}
	return ""
}

// retention: retention_analysis judges every label that has a line of its own.
func (p *cardPrompt) retention() string {
	body := p.body[clipSections[2]]
	lines := strings.Split(body, "\n")
	// The markers the skill explains; cardRetentionMarker takes one more.
	const markers = "fully_preserved, partially_preserved or weak_reference"
	for _, label := range ownLabels(p.body[clipSections[0]]) {
		judged, marked := false, true
		for _, line := range lines {
			if strings.HasPrefix(strings.TrimSpace(line), label) {
				judged, marked = true, marked && cardRetentionMarker.MatchString(line)
			}
		}
		switch {
		case !judged:
			return fmt.Sprintf("`%s` has no line that starts with %s: add one with %s.", clipSections[2], label, markers)
		case !marked:
			return fmt.Sprintf("The `%s` line of %s has no marker: write %s in it.", clipSections[2], label, markers)
		}
	}
	if found := cardSpeakerPattern.FindString(body); found != "" {
		return fmt.Sprintf("`%s` holds the speaker id %s: speaker ids belong where the words are spoken, so remove it there.", clipSections[2], found)
	}
	return ""
}

// cardSnippet quotes the start of a piece of the prompt, on one line.
func cardSnippet(text string) string {
	runes := []rune(strings.Join(strings.Fields(text), " "))
	if len(runes) > 40 {
		return strconv.Quote(string(runes[:40])) + "..."
	}
	return strconv.Quote(string(runes))
}

// AssistCheckVideoPrompt checks the prompt of a 视频卡片 with this many pictures
// linked in and this many seconds: "" when the canvas's video model is not of the
// H3 family or there is no video service (nothing to check) or the prompt has the
// form, else what checkCardVideoPrompt says. It keeps and logs nothing of the
// prompt.
func (s *Service) AssistCheckVideoPrompt(canvasID, prompt string, pictures, seconds int) (string, error) {
	s.mu.Lock()
	c, e := s.loadCanvas(canvasID)
	if e != nil {
		s.mu.Unlock()
		return "", e
	}
	line := s.videoLineLocked(c)
	s.mu.Unlock()
	if !line.Ready || !h3Model(line.Model) {
		return "", nil
	}
	return checkCardVideoPrompt(prompt, pictures, seconds), nil
}
