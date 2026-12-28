package core

import (
	"net/http"
	"strings"
	"testing"
	"testing/fstest"
	"unicode/utf8"

	"imageworkbench/internal/i18n"
)

func TestAssistSkillIsTheBodyOfItsFile(t *testing.T) {
	files := fstest.MapFS{
		"assist_skills/fine.md":   {Data: []byte("---\r\nname: fine\r\nwhen: always\r\n---\r\n\r\n## A\r\nb\r\n\r\n")},
		"assist_skills/bare.md":   {Data: []byte("## A\nb\n")},
		"assist_skills/open.md":   {Data: []byte("---\nname: open\nwhen: always\n## A\n")},
		"assist_skills/noname.md": {Data: []byte("---\nwhen: always\n---\nb\n")},
		"assist_skills/nowhen.md": {Data: []byte("---\nname: nowhen\nwhen:\n---\nb\n")},
	}
	if got := assistSkill(files, "fine"); got != "## A\nb" {
		t.Fatalf("%q", got)
	}
	for _, name := range []string{"bare", "open", "noname", "nowhen", "gone"} {
		func() {
			defer func() {
				if recover() == nil {
					t.Error(name, "was accepted")
				}
			}()
			assistSkill(files, name)
		}()
	}
	// The four that ship: bodies only.
	for name, body := range map[string]string{"playbook": assistSkillPlaybook, "directing": assistSkillDirecting, "video-h3": assistSkillVideoH3, "video-plain": assistSkillVideoPlain} {
		if !strings.HasPrefix(body, "## ") || strings.Contains(body, "\r") || strings.Contains(body, "\nwhen:") {
			t.Errorf("%s: %q", name, body[:60])
		}
	}
}

const (
	playbookHeading   = "## Playbook: choose the route first"
	directingHeading  = "## Directing: what one clip can hold"
	videoH3Heading    = "## The video prompt form of this canvas's video model"
	videoPlainHeading = "## The video prompt for this canvas's video model"
	sizePlanHeading   = "## Directing: the size plan"
)

func TestAssistSystemFollowsWhatTheCanvasUses(t *testing.T) {
	none := assistPromptContext{lang: i18n.ZhCN, sees: true}
	h3 := assistPromptContext{lang: i18n.ZhCN, sees: true, videoModel: "H3-multimode-fast", videoResolution: "768p", pictureModel: "gpt-image-2"}
	other := assistPromptContext{lang: i18n.ZhCN, sees: true, videoModel: "seedance-video", videoResolution: "480p"}

	has := func(where, prompt string, want bool, parts ...string) {
		t.Helper()
		for _, part := range parts {
			if strings.Contains(prompt, part) != want {
				t.Errorf("%s: %q should be there: %v", where, part, want)
			}
		}
	}
	prompt := assistSystem(h3)
	has("H3", prompt, true, playbookHeading, directingHeading, sizePlanHeading, videoH3Heading, "### Form A", "### Form B",
		"## This canvas's services\n- Video model: H3-multimode-fast at 768p. A video generation card makes one clip of 3 to 15 seconds.\n- Picture model: gpt-image-2. An image generation card makes 1 to 4 pictures per request.\n\n"+playbookHeading)
	has("H3", prompt, false, videoPlainHeading, "name: video-h3", "no video service", "no picture service")
	if !strings.HasSuffix(prompt, assistSkillPlaybook+"\n\n"+assistSkillDirecting+"\n\n"+assistSkillVideoH3) {
		t.Error("the skills are not in their order at the end")
	}

	prompt = assistSystem(other)
	has("another model", prompt, true, playbookHeading, directingHeading, sizePlanHeading, videoPlainHeading, "- Video model: seedance-video at 480p.",
		"- Pictures: no picture service is set up, so image generation cards cannot be generated; the person adds one under System, Connections.")
	has("another model", prompt, false, videoH3Heading, "### Form A", "### Form B")
	if !strings.HasSuffix(prompt, assistSkillDirecting+"\n\n"+assistSkillVideoPlain) {
		t.Error("the skills are not in their order at the end")
	}

	prompt = assistSystem(none)
	has("no video service", prompt, true, playbookHeading,
		"- Video: no video service is set up, so video generation cards cannot be generated; the person adds one under System, Connections.")
	has("no video service", prompt, false, directingHeading, videoH3Heading, videoPlainHeading)
	if !strings.HasSuffix(prompt, assistSkillPlaybook) {
		t.Error("the playbook is the only skill")
	}

	// The reply language and the program's own words, in each interface language.
	for _, lang := range []string{i18n.ZhCN, i18n.En, i18n.Vi, i18n.Ja, i18n.Ko} {
		c := h3
		c.lang = lang
		has(lang, assistSystem(c), true,
			"- Always reply in "+assistLanguageNames[lang]+", the language of the program",
			"use exactly these: "+i18n.T(lang, "assist.prompt.words")+".\n")
	}
	has("a model that cannot see", assistSystem(assistPromptContext{lang: i18n.En}), true, "cannot see pictures")
	has("a model that sees", assistSystem(h3), true, "You can see a picture only by calling look_at_image, and a finished video only as frames from look_at_video.")
}

// The budget: what every step pays for and reads. A skill that grows past it is
// looked at, not let in unnoticed.
func TestAssistSystemStaysInItsBudget(t *testing.T) {
	const budget = 27_000
	longest := 0
	for _, lang := range []string{i18n.ZhCN, i18n.En, i18n.Vi, i18n.Ja, i18n.Ko} {
		prompt := assistSystem(assistPromptContext{lang: lang, videoModel: "h3-multimode-fast", videoResolution: "768p", pictureModel: "gpt-image-2"})
		n := utf8.RuneCountInString(prompt)
		t.Log(lang, n)
		longest = max(longest, n)
	}
	if longest > budget {
		t.Fatalf("the system prompt has %d characters, the budget is %d", longest, budget)
	}
}

// The step tells the model which models the canvas uses, and nothing else of
// the connections they belong to.
func TestAssistStepSaysTheCanvassModelsAndNoConnection(t *testing.T) {
	fake := newAssistFake(t, func(n int, w http.ResponseWriter, r *http.Request) { sseSaying(w, "好") })
	s, _, canvas := assistService(t, fake.URL)
	system := func() string {
		t.Helper()
		if _, e := s.AssistStep(stepInput(canvas, "hi")); e != nil {
			t.Fatal(e)
		}
		text, _ := fake.call(fake.hits() - 1).body["system"].(string)
		return text
	}
	if got := system(); !strings.Contains(got, "- Video: no video service is set up") || !strings.Contains(got, "- Pictures: no picture service is set up") || strings.Contains(got, directingHeading) {
		t.Fatal(got)
	}
	for _, in := range []ConnectionInput{
		{Kind: "image", Name: "SECRETNAME", BaseURL: "https://relay.example.com/v1", Model: "test-image", Key: assistTestKey},
		{Kind: kindVideo, Name: "SECRETNAME", BaseURL: "https://relay.example.com/v1", Model: "h3-turbo", Resolution: "480p", Key: assistTestKey},
	} {
		if _, e := s.SaveConnection(in); e != nil {
			t.Fatal(e)
		}
	}
	got := system()
	for _, want := range []string{"- Video model: h3-turbo at 480p.", "- Picture model: test-image.", videoH3Heading} {
		if !strings.Contains(got, want) {
			t.Errorf("the system prompt lacks %q", want)
		}
	}
	for _, private := range []string{"SECRETNAME", "relay.example.com", assistTestKey} {
		if strings.Contains(got, private) {
			t.Errorf("the system prompt shows %q", private)
		}
	}
}
