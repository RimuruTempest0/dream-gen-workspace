package core

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// ---- text on screen -------------------------------------------------------------------

// clipNegativePromptWithText is the negative_prompt of a clip whose 画面说明 has
// words in quotation marks: those words are drawn on screen, so "text" is not
// forbidden any more (subtitles, titles and watermarks still are).
const clipNegativePromptWithText = "字幕, 标题, 水印, subtitles, captions, watermark"

// clipNegativePromptFor is the negative_prompt of a clip: the old one when there
// is no quoted text, else the one that lets that text be drawn.
func clipNegativePromptFor(quoted []string) string {
	if len(quoted) == 0 {
		return clipNegativePrompt
	}
	return clipNegativePromptWithText
}

var quotedTextPattern = regexp.MustCompile("“([^”]*)”|「([^」]*)」|\"([^\"]*)\"")

// clipQuotedText is what a 画面说明 puts in quotation marks (“…”, 「…」 or "…"):
// the words that are drawn on screen. Each is trimmed, an empty one is left
// out and a repeat is kept once; the order is the order of the text.
func clipQuotedText(visual string) []string {
	var out []string
	for _, m := range quotedTextPattern.FindAllStringSubmatch(visual, -1) {
		text := strings.TrimSpace(m[1] + m[2] + m[3])
		if text != "" && !slices.Contains(out, text) {
			out = append(out, text)
		}
	}
	return out
}

// ---- the labels -----------------------------------------------------------------------

// clipLabel is how one 参考图 of a clip is named in its prompt, as the program
// decided it (the model may use these labels and no others).
type clipLabel struct {
	// Picture is <Picture N>: the Nth image sent along.
	Picture string
	// Subject is <Subject M> for a 角色图, "" for the others.
	Subject string
	// Name is the label the prompt defines and judges the image by: the Subject
	// of a 角色图, else the Picture.
	Name string
	// Retention is the marker of retention_analysis.
	Retention string
}

// clipLabels names the 参考图 of a clip in the order they are sent, the same
// way as the 0.9.7 template: every image is a <Picture N>, a 角色图 is also a
// <Subject M>. The shot's picture and the 角色图 are fully_preserved, the
// shot's own 参考图 partially_preserved.
func clipLabels(kinds []clipRefKind) []clipLabel {
	out := make([]clipLabel, 0, len(kinds))
	subjects := 0
	for i, k := range kinds {
		l := clipLabel{Picture: fmt.Sprintf("<Picture %d>", i+1), Retention: "fully_preserved"}
		l.Name = l.Picture
		switch k {
		case refCharacter:
			subjects++
			l.Subject = fmt.Sprintf("<Subject %d>", subjects)
			l.Name = l.Subject
		case refExtra:
			l.Retention = "partially_preserved"
		}
		out = append(out, l)
	}
	return out
}

// ---- the input and its key ------------------------------------------------------------

// clipRewriteRef is one 参考图 of a clip as the rewrite sees it.
type clipRewriteRef struct {
	Kind  clipRefKind
	Asset string
	// Note is what is known about the image in words (the prompt it was drawn
	// from, say); it is shown to a model that cannot see images.
	Note string
	// Image is the image as sent to the video model (the compressed copy); it is
	// shown to a model that can see images and ignored by one that cannot.
	Image []byte
}

// clipRewriteInput is everything the rewrite of one clip's prompt is made from.
type clipRewriteInput struct {
	Look      string // 人物与画风
	Visual    string // 画面说明
	Narration string // 旁白
	Voice     string // voiceFemale or voiceMale
	Seconds   int
	Refs      []clipRewriteRef // in the order they are sent
}

// clipRewriteKey identifies a rewrite: the same key means the same prompt can
// be used again without asking the model. It covers the text inputs, the
// seconds, which assets are used for what, and the instruction version.
func clipRewriteKey(in clipRewriteInput) string {
	h := sha256.New()
	fmt.Fprintf(h, "%s\x00%s\x00%s\x00%s\x00%s\x00%d\x00%d", clipRewriteVersion, in.Look, in.Visual, in.Narration, in.Voice, in.Seconds, len(in.Refs))
	for _, r := range in.Refs {
		fmt.Fprintf(h, "\x00%d:%s", r.Kind, r.Asset)
	}
	return hex.EncodeToString(h.Sum(nil))[:32]
}

// clipRewriteVersion is the version of the rewrite instruction. Raise it with
// every change of the instruction's wording or rules: prompts written by an
// older one are not used again. (A variable so that a test can play a new
// version; nothing else assigns it.)
var clipRewriteVersion = "2"

// ---- the checks -----------------------------------------------------------------------

// The six sections of a clip prompt, in order (the full-reference form of the
// H3 prompt guide).
var clipSections = []string{"subject_definitions", "summary", "retention_analysis", "detailed_description", "overall_soundscape", "non_diegetic_music"}

// clipProblemKind says which rule a reply broke.
type clipProblemKind string

// The kinds of problem a reply can have.
const (
	clipProblemLength      clipProblemKind = "length"      // empty, cut off or far too long
	clipProblemSections    clipProblemKind = "sections"    // a section missing, repeated, empty or out of order
	clipProblemVoiceover   clipProblemKind = "voiceover"   // <d> is not there once, or its words are not the narration
	clipProblemLabels      clipProblemKind = "labels"      // a given label missing or one that was not given
	clipProblemMusic       clipProblemKind = "music"       // non_diegetic_music is not N/A
	clipProblemQuoted      clipProblemKind = "quoted"      // quoted words not written word for word in English double quotes
	clipProblemNoSubtitles clipProblemKind = "nosubtitles" // no sentence that forbids subtitles, titles and watermarks
	clipProblemLanguage    clipProblemKind = "language"    // Chinese, Japanese or Korean outside <d> and the quoted words
)

// clipProblem is what is wrong with a reply: Kind says which rule, Detail (in
// English, for the model) says where.
type clipProblem struct {
	Kind   clipProblemKind
	Detail string
}

// clipPromptSpec is what a reply is checked against.
type clipPromptSpec struct {
	// Narration is what <d> must hold: the language tag and the 旁白 with line
	// breaks turned to spaces.
	Narration string
	// Tag is the language tag at the start of Narration ("" when the language has
	// no tag). A <d> that holds the narration without it is repaired, not refused.
	Tag    string
	Labels []clipLabel
	// Quoted are the words of the 画面说明 in quotation marks.
	Quoted []string
}

// A reply shorter than this cannot hold six sections and a description of the
// asked length; one longer than the other limit is not a prompt. (The words are
// not counted: this only tells a cut-off or empty answer from a real one.)
const (
	minClipPromptRunes = 1200
	maxClipPromptRunes = 12000
)

var (
	labelPattern    = regexp.MustCompile(`<(?:Picture|Subject) \d+>`)
	voicePattern    = regexp.MustCompile(`(?s)<d>.*?</d>`)
	sentenceEnd     = regexp.MustCompile(`[.!?\n]+`)
	negationPattern = regexp.MustCompile(`(?i)\b(no|not|never|without|nor|neither|free of)\b`)
	subtitleWord    = regexp.MustCompile(`\b(subtitles?|captions?)\b`)
	titleWord       = regexp.MustCompile(`\btitles?\b`)
	watermarkWord   = regexp.MustCompile(`\bwatermarks?\b`)
)

// checkClipPrompt checks a reply to the rewrite request, in the order of the
// rules. It returns the prompt in its plain form (sections with their names
// on a line of their own, anything around them dropped), or the first problem.
func checkClipPrompt(reply string, spec clipPromptSpec) (string, *clipProblem) {
	reply = strings.TrimSpace(reply)
	if n := utf8.RuneCountInString(reply); n < minClipPromptRunes || n > maxClipPromptRunes {
		return "", &clipProblem{Kind: clipProblemLength, Detail: fmt.Sprintf("the reply has %d characters", n)}
	}
	bodies, p := splitClipSections(reply)
	if p != nil {
		return "", p
	}
	bodies[3] = repairVoiceTag(bodies[3], spec)
	parts := make([]string, len(clipSections))
	for i, name := range clipSections {
		parts[i] = name + ":\n" + bodies[i]
	}
	prompt := strings.Join(parts, "\n\n")
	detail := bodies[3]

	voices := voicePattern.FindAllString(prompt, -1)
	if strings.Count(prompt, "<d>") != 1 || strings.Count(prompt, "</d>") != 1 || len(voices) != 1 || !strings.Contains(detail, voices[0]) {
		return "", &clipProblem{Kind: clipProblemVoiceover, Detail: "the narration must appear exactly once, inside detailed_description, as <d>...</d>"}
	}
	if got := strings.TrimSuffix(strings.TrimPrefix(voices[0], "<d>"), "</d>"); got != spec.Narration {
		return "", &clipProblem{Kind: clipProblemVoiceover, Detail: fmt.Sprintf("the words inside <d>...</d> must be exactly %q (the language tag and the narration, untranslated and unchanged), but they are %q", spec.Narration, got)}
	}

	given := map[string]bool{}
	for _, l := range spec.Labels {
		given[l.Picture] = true
		if l.Subject != "" {
			given[l.Subject] = true
		}
	}
	for _, found := range labelPattern.FindAllString(prompt, -1) {
		if !given[found] {
			return "", &clipProblem{Kind: clipProblemLabels, Detail: found + " was not given; use only the labels listed in the input"}
		}
	}
	for _, l := range spec.Labels {
		for _, section := range []int{0, 2} {
			if !strings.Contains(bodies[section], l.Name) {
				return "", &clipProblem{Kind: clipProblemLabels, Detail: l.Name + " is missing from " + clipSections[section]}
			}
		}
	}

	if bodies[5] != "N/A" {
		return "", &clipProblem{Kind: clipProblemMusic, Detail: "non_diegetic_music must be exactly N/A"}
	}

	for _, q := range spec.Quoted {
		if !strings.Contains(prompt, `"`+q+`"`) {
			return "", &clipProblem{Kind: clipProblemQuoted, Detail: fmt.Sprintf("the on-screen words %q must appear exactly like that inside straight English double quotation marks", q)}
		}
	}

	if !forbidsOnScreenCaptions(detail) {
		return "", &clipProblem{Kind: clipProblemNoSubtitles, Detail: "detailed_description must say that no subtitles, captions, titles or watermarks appear on screen"}
	}

	outside := voicePattern.ReplaceAllString(prompt, "")
	for _, q := range spec.Quoted {
		outside = strings.ReplaceAll(outside, `"`+q+`"`, "")
	}
	if snippet := foreignScript(outside); snippet != "" {
		return "", &clipProblem{Kind: clipProblemLanguage, Detail: fmt.Sprintf("Chinese, Japanese or Korean text outside the narration and the quoted words: %q", snippet)}
	}
	return prompt, nil
}

// repairVoiceTag puts the language tag in front of the narration inside <d> when
// the model left it out (the words are right, only the tag the program owns is
// missing). Anything else is left for the check to refuse.
func repairVoiceTag(detail string, spec clipPromptSpec) string {
	if spec.Tag == "" || !strings.HasPrefix(spec.Narration, spec.Tag) {
		return detail
	}
	voices := voicePattern.FindAllString(detail, -1)
	if len(voices) != 1 {
		return detail
	}
	if strings.TrimSuffix(strings.TrimPrefix(voices[0], "<d>"), "</d>") != strings.TrimPrefix(spec.Narration, spec.Tag) {
		return detail
	}
	return strings.Replace(detail, voices[0], "<d>"+spec.Narration+"</d>", 1)
}

// splitClipSections cuts a reply into the bodies of its six sections. A line
// that starts with a section name and a colon begins the section (heading
// marks such as ## or ** around it are ignored); whatever comes before the first
// one is dropped.
func splitClipSections(reply string) ([]string, *clipProblem) {
	var names, bodies []string
	for _, line := range strings.Split(strings.ReplaceAll(reply, "\r\n", "\n"), "\n") {
		plain := strings.TrimLeft(strings.TrimSpace(line), "#*` ")
		heading := ""
		for _, name := range clipSections {
			if strings.HasPrefix(plain, name+":") || strings.HasPrefix(plain, name+"**:") {
				heading = name
				plain = strings.TrimSpace(strings.Trim(strings.TrimPrefix(strings.TrimPrefix(plain, name), "**"), ":*` "))
				break
			}
		}
		switch {
		case heading != "":
			names, bodies = append(names, heading), append(bodies, plain)
		case len(bodies) > 0:
			bodies[len(bodies)-1] += "\n" + line
		}
	}
	for i := range bodies {
		bodies[i] = strings.TrimSpace(bodies[i])
	}
	if !slices.Equal(names, clipSections) {
		return nil, &clipProblem{Kind: clipProblemSections, Detail: fmt.Sprintf("the sections found are [%s]; they must be exactly [%s], each once, in that order", strings.Join(names, ", "), strings.Join(clipSections, ", "))}
	}
	for i, b := range bodies {
		if b == "" {
			return nil, &clipProblem{Kind: clipProblemSections, Detail: clipSections[i] + " is empty"}
		}
	}
	return bodies, nil
}

// forbidsOnScreenCaptions reports whether a sentence of text says there are no
// subtitles (or captions), titles and watermarks on screen. The words are
// matched whole: "subtitle" does not count as "title".
func forbidsOnScreenCaptions(text string) bool {
	for _, sentence := range sentenceEnd.Split(strings.ToLower(text), -1) {
		if subtitleWord.MatchString(sentence) && titleWord.MatchString(sentence) && watermarkWord.MatchString(sentence) && negationPattern.MatchString(sentence) {
			return true
		}
	}
	return false
}

// foreignScript returns a few characters around the first Chinese, Japanese or
// Korean character of text, "" when there is none.
func foreignScript(text string) string {
	runes := []rune(text)
	for i, r := range runes {
		if unicode.Is(unicode.Han, r) || unicode.Is(unicode.Hiragana, r) || unicode.Is(unicode.Katakana, r) || unicode.Is(unicode.Hangul, r) {
			return string(runes[max(0, i-10):min(len(runes), i+11)])
		}
	}
	return ""
}

// ---- the instruction ------------------------------------------------------------------

// clipRewriteInstruction is the request sent to the 语言模型 that writes the
// prompt of one clip. It is our own wording of the rules of MiniMax's H3 prompt
// guide for the full-reference mode (Ref2VA): the six sections and their order,
// English throughout except for speech and text that is on screen, labels
// <Picture N> and <Subject N>, speaker IDs like (S1) with the words in
// <d>[Language] ...</d>, "says in an off-screen voiceover", and on-screen text
// in English double quotation marks. Sources (commit a107547fa669c509b8e6363fe18378d46ab3066c, the
// latest one that touched skills/h3-prompt-writing when this was written on
// 2026-12-02; not copied, not shipped; see ADR 0009): github.com/MiniMax-AI/MiniMax-H3, directory
// skills/h3-prompt-writing, files SKILL.md, references/ref-en.txt and
// references/base-en.txt, and docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md on
// huggingface.co/MiniMaxAI/MiniMax-H3. The guide has no rule against subtitles
// or a background song; those two sentences are ours. Raise clipRewriteVersion
// when anything below changes.
const clipRewriteInstruction = `You write the final prompt for a video generation model (MiniMax H3, reference-to-video mode). Below you get the pieces of ONE clip, which is ONE continuous shot. Turn them into a prompt made of exactly six plain-text sections, in this order, each starting on a line of its own with its name and a colon:

subject_definitions:
summary:
retention_analysis:
detailed_description:
overall_soundscape:
non_diegetic_music:

Language. Write everything in English: translate the style notes and the scene description into English yourself. Two things stay exactly as they are and are never translated: the narration inside <d>...</d>, and the words listed under "Words written on screen" if there are any. No Chinese, Japanese or Korean character may appear anywhere else. Reply with the six sections only: no greeting, no code fence, no comments, no markdown marks.

Labels. The input gives every reference picture a fixed label such as <Picture 1> or <Subject 1>. Use these labels exactly as given and never make up another one. A <Picture N> is one image the video model receives; the picture chosen for the shot is the composition anchor of [Shot 1]. A <Subject N> is a character who is shown in one of the pictures and has to keep the look it has there. Do not mention any label that is not in the list.

The sections.
1. subject_definitions: one line for every label marked "define" in the input. Each line gives the label, what it is, the role it plays in the clip, and the features that must stay the same. For a character, say which picture shows it, for example "<Subject 1> is the character shown in <Picture 2>".
2. summary: one short English paragraph that begins with the bracketed task type "[reference generation]". Say that the clip is one continuous shot, which labelled pictures and characters it builds on, and that an off-screen narrator (S1) speaks the narration. Use only labels that subject_definitions has defined.
3. retention_analysis: one line for every label marked "define", in the same order. Each line gives the label, where it appears in [Shot 1], and the retention marker the input assigns to it (fully_preserved or partially_preserved), followed by a few words on what is kept. Speaker IDs such as (S1) do not belong in this section.
4. detailed_description: the shot in playback order, 350 to 500 English words, built like this.
   - First one or two sentences that set the visual style (from the style notes). They come before the line that starts with [Shot 1].
   - Then a paragraph that starts with [Shot 1], without a timestamp. There is exactly one shot: no cuts, no second shot, no time codes.
   - In that paragraph describe the composition and framing, how each subject looks and where it is, the environment, the lighting, the actions and their pace, the camera movement, and the sounds. Name each label where the thing it stands for first appears.
   - Only develop what the scene description already says: you may add shot size, appearance, light, the rhythm of the movement, camera movement and sound, but never a new character, a new story event, a new important object or a change of shot.
   - The narration comes in as a speech line, written as: a short description of the narrator (calm adult voice, using the voice and language given in the input), then (S1), then "says in an off-screen voiceover:", then the token the input gives after "Paste exactly:", and then a statement that every on-screen character's lips remain completely closed. The token is finished: copy it character for character, from <d> to </d>. The bracketed language tag at its start, such as [Chinese], is part of <d> and must stay; there is no translation, no correction, no shortening and no added word. <d> appears exactly once in the whole prompt.
   - Text on the screen. If the input says there are no words written on screen, state that no text of any kind appears anywhere in the frame. If it lists words, state that the only readable text in the frame is those words, written in straight English double quotation marks exactly as listed (never translated, never reworded), and say where they appear, for example on a sign. In both cases also state that no subtitles, captions, titles or watermarks appear on screen, in one sentence that uses the words "no", "subtitles", "titles" and "watermarks".
5. overall_soundscape: one to four sentences on the ambient and physical sounds that fit the scene, clearly quieter than the narration. No speech and no music in this section.
6. non_diegetic_music: write N/A and nothing else (the finished film gets its own music).

Seeing the pictures. If the input says the pictures are attached, look at them and describe appearance from what you see. If it says the images are not available to you, do not invent any appearance: no hair colour, no clothing, no colours or objects that the input does not tell you. Write that the look of a picture or character is "as shown in <Subject N>" or "as shown in <Picture N>" instead, and use the known notes of the input where there are any.
`

// ---- the request ----------------------------------------------------------------------

// clipRewriteRequest is the written part of the request for one clip: the
// instruction, then the input. attached says, for each of the in.Refs, whether
// its image goes along with the request.
func clipRewriteRequest(in clipRewriteInput, spec clipPromptSpec, attached []bool) string {
	var b strings.Builder
	b.WriteString(clipRewriteInstruction)
	b.WriteString("\n--- INPUT ---\n")
	fmt.Fprintf(&b, "Style and characters (any language; use it in English): %s\n", orNone(in.Look))
	fmt.Fprintf(&b, "Scene description (any language; use it in English): %s\n", orNone(in.Visual))
	fmt.Fprintf(&b, "Paste exactly: <d>%s</d>\n", spec.Narration)
	who := "female"
	if in.Voice == voiceMale {
		who = "male"
	}
	voice := "Narrator voice: a calm adult " + who + " voice"
	switch lang := narrationLanguage(in.Narration); lang {
	case "":
	case "zh":
		voice += " speaking standard Mandarin"
	default:
		voice += " speaking " + lang
	}
	fmt.Fprintf(&b, "%s\n", voice)
	fmt.Fprintf(&b, "Clip length: %d seconds\n", in.Seconds)
	if len(spec.Quoted) == 0 {
		b.WriteString("Words written on screen: none (there are no words written on screen)\n")
	} else {
		b.WriteString("Words written on screen (draw exactly these, in straight double quotation marks):\n")
		for _, q := range spec.Quoted {
			fmt.Fprintf(&b, "  \"%s\"\n", q)
		}
	}
	anyAttached := slices.Contains(attached, true)
	if anyAttached {
		b.WriteString("Reference pictures (the images marked attached follow this text, in this order):\n")
	} else {
		b.WriteString("Reference pictures (you cannot see the images; only the notes below are known):\n")
	}
	for i, l := range spec.Labels {
		r := in.Refs[i]
		line := "- " + l.Picture
		switch r.Kind {
		case refShot:
			line += ": the picture chosen for this shot, the composition anchor of [Shot 1]"
		case refCharacter:
			line += " (also " + l.Subject + "): a character that appears in the shot"
		default:
			line += ": an additional reference for this shot"
		}
		line += fmt.Sprintf("; define %s; retention %s", l.Name, l.Retention)
		switch {
		case attached[i]:
			line += "; image attached"
		case strings.TrimSpace(r.Note) != "":
			line += "; known note: " + strings.TrimSpace(r.Note)
		default:
			line += "; no note known"
		}
		b.WriteString(line + "\n")
	}
	return b.String()
}

func orNone(s string) string {
	if s = strings.TrimSpace(s); s != "" {
		return s
	}
	return "(none)"
}

// clipRewriteRetryNote is appended to the request when the first reply had a problem.
func clipRewriteRetryNote(p clipProblem) string {
	return "\n--- PROBLEM ---\nYour previous reply could not be used: " + p.Detail + ".\nWrite the complete prompt again, all six sections, with that fixed and every other rule unchanged."
}

// ---- asking ---------------------------------------------------------------------------

// clipRewrite is the result of rewriting one clip's prompt.
type clipRewrite struct {
	// Prompt is the checked prompt in its six sections.
	Prompt string
	// NegativePrompt goes with it in the request to the video model.
	NegativePrompt string
	// Key is clipRewriteKey of the input: the same key, the same prompt.
	Key string
}

// takesImages reports whether a connection is known to take images (its
// capabilities were verified for the model it has now).
func takesImages(c Connection) bool {
	return c.Capabilities.Vision && c.Capabilities.Model == c.Model
}

// rewriteClipPrompt has the 语言模型 c (with its key) write the prompt of one
// clip from in, checks the reply by the rules of checkClipPrompt, and on a
// reply that fails asks once more with the problem. It returns the prompt or an
// error whose text can be shown to the customer. A model that is known to see
// images gets the Image of every reference; any other gets the Note instead.
// The caller picks the connection and makes ctx; nothing is stored here.
func (s *Service) rewriteClipPrompt(ctx context.Context, c Connection, key string, in clipRewriteInput) (clipRewrite, error) {
	kinds := make([]clipRefKind, len(in.Refs))
	for i, r := range in.Refs {
		kinds[i] = r.Kind
	}
	quoted := clipQuotedText(in.Visual)
	tag := narrationTag(in.Narration)
	spec := clipPromptSpec{Narration: tag + narrationWords(in.Narration), Tag: tag, Labels: clipLabels(kinds), Quoted: quoted}

	// The images that go along, as content blocks in the order of in.Refs.
	attached := make([]bool, len(in.Refs))
	var blocks []any
	if takesImages(c) {
		for i, r := range in.Refs {
			if len(r.Image) == 0 {
				continue
			}
			if block, e := messagesImageBlock(r.Image); e == nil {
				attached[i], blocks = true, append(blocks, block)
			}
		}
	}
	request := clipRewriteRequest(in, spec, attached)

	note := ""
	var last clipProblem
	for attempt := 0; attempt < 2; attempt++ {
		var content any = request + note
		if len(blocks) > 0 {
			content = append([]any{map[string]any{"type": "text", "text": request + note}}, blocks...)
		}
		var prompt string
		var problem *clipProblem
		_, e := s.llmAsk(ctx, c, key, "rewrite", s.msg("canvas.clip.rewrite.llmStage"), content, func(reply string) error {
			var p *clipProblem
			if prompt, p = checkClipPrompt(reply, spec); p != nil {
				problem = p
				return s.fail("canvas.clip.rewrite.badReply", "reason", s.clipProblemText(*p))
			}
			return nil
		})
		if e == nil {
			return clipRewrite{Prompt: prompt, NegativePrompt: clipNegativePromptFor(quoted), Key: clipRewriteKey(in)}, nil
		}
		if problem == nil {
			return clipRewrite{}, s.fail("canvas.clip.rewrite.error", "reason", e.Error())
		}
		last, note = *problem, clipRewriteRetryNote(*problem)
	}
	return clipRewrite{}, s.fail("canvas.clip.rewrite.failed", "reason", s.clipProblemText(last))
}

// narrationTag is the language tag put before the narration inside <d> ("" when
// the language cannot be named).
func narrationTag(narration string) string {
	switch lang := narrationLanguage(narration); lang {
	case "":
		return ""
	case "zh":
		return "[Chinese] "
	default:
		return "[" + lang + "] "
	}
}

// narrationWords is the narration as it is spoken: line breaks become spaces.
func narrationWords(narration string) string {
	return strings.TrimSpace(strings.NewReplacer("\r\n", " ", "\n", " ", "\r", " ").Replace(narration))
}

// clipProblemText is the problem in the interface language, for the customer.
func (s *Service) clipProblemText(p clipProblem) string {
	switch p.Kind {
	case clipProblemLength:
		return s.msg("canvas.clip.rewrite.problem.length")
	case clipProblemSections:
		return s.msg("canvas.clip.rewrite.problem.sections")
	case clipProblemVoiceover:
		return s.msg("canvas.clip.rewrite.problem.voiceover")
	case clipProblemLabels:
		return s.msg("canvas.clip.rewrite.problem.labels")
	case clipProblemMusic:
		return s.msg("canvas.clip.rewrite.problem.music")
	case clipProblemQuoted:
		return s.msg("canvas.clip.rewrite.problem.quoted")
	case clipProblemNoSubtitles:
		return s.msg("canvas.clip.rewrite.problem.noSubtitles")
	case clipProblemLanguage:
		return s.msg("canvas.clip.rewrite.problem.language")
	}
	// A kind added without a message of its own says what the check found.
	return p.Detail
}
